import chalk from 'chalk';
import { BrowserContext, Page } from 'playwright';
import { getDb } from './db.ts';
import { launchBrowserProfile, checkBrowserLogin } from './browserSession.ts';
import { upsertListBooks, globalListPosition } from './listBooks.ts';
import { parseListPage, MAX_LIST_PAGE_NUMBER } from './listPageParse.ts';
import { isCaptchaPage, listHtmlUsable, waitForEnter } from './listWalker.ts';
import { upsertListMeta, upsertListTags, loadConfig } from './storage.ts';
import * as cheerio from 'cheerio';
import { parseListMeta, parseListTags, USER_AGENT } from './scraper.ts';
import { withDbLockRetry, httpCallInfo, fetchWithRetry, delay } from './utils.ts';
import {
  HIGHEST_RATED_YEAR_LISTS,
  buildVoteActionPlan,
  reasonTextForBook,
  selectTargetBooksForYear,
  selectAnnualTargetBooksForYears,
  type ExistingListBook,
  type TargetBook,
} from './listVotePlan.ts';
import {
  loadAnnualListEntries,
  parseYearSelection,
  resolveAnnualListTargets,
} from './annualLists.ts';

export interface VoteListsOptions {
  year?: string | number;
  years?: string;
  list?: string;
  dryRun?: boolean;
  apply?: boolean;
  all?: boolean;
  annualLists?: boolean;
  minAvg?: string | number;
  minRatings?: string | number;
}

const NAV_TIMEOUT_MS = 45_000;

function listUrl(listId: string, pageNum: number): string {
  const base = `https://www.goodreads.com/list/show/${listId}`;
  return pageNum > 1 ? `${base}?page=${pageNum}` : base;
}

interface ListFetch {
  status?: number;
  html: string;
  error?: string;
}

async function fetchListPage(page: Page, listId: string, pageNum: number): Promise<ListFetch> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const started = Date.now();
  const attempt = (async () => {
    const response = await page.goto(listUrl(listId, pageNum), { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await page.waitForTimeout(1200);
    const html = await page.content();
    const status = response?.status();
    console.log(chalk.gray(`   ${httpCallInfo(status ?? 200, html.length, Date.now() - started, ['listId', listId])} page=${pageNum}`));
    if (status === 202 || status === 403 || status === 429) return { status, html: '', error: `Received ${status} interstitial` };
    return { status, html };
  })();
  try {
    return await Promise.race<Promise<ListFetch>>([
      attempt,
      new Promise<ListFetch>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`fetchListPage hung > ${NAV_TIMEOUT_MS / 1000}s (Goodreads page hang)`)), NAV_TIMEOUT_MS);
      }),
    ]) as ListFetch;
  } catch (error: any) {
    return { html: '', error: String(error?.message || error) };
  } finally {
    if (timer) clearTimeout(timer);
    attempt.catch(() => {});
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pagePauseMs(): number {
  // Normal polite pause between list page reads.
  return 1000 + Math.floor(Math.random() * 1500);
}

function parseListInput(list: string): string {
  if (/^\d+$/.test(list)) return list;
  const m = list.match(/[\/=]list\/show\/(\d+)/) ?? list.match(/(\d+)/);
  if (!m) throw new Error(`Cannot parse a list id from: ${list}`);
  return m[1];
}

function loadExistingListBooks(listId: string): ExistingListBook[] {
  const rows = getDb()
    .prepare(`
      SELECT lb.book_id, b.title, b.work_id, lb.votes, lb.position, lb.reported_rank,
             bp.isbn13, bp.isbn10
      FROM list_books lb
      LEFT JOIN books b ON b.id = lb.book_id
      LEFT JOIN book_page bp ON bp.book_id = lb.book_id
      WHERE lb.list_id = ? AND lb.gone_at IS NULL
      ORDER BY lb.position ASC, lb.book_id ASC
    `)
    .all(listId) as any[];
  return rows.map((row) => ({
    bookId: String(row.book_id),
    title: row.title ?? undefined,
    workId: row.work_id == null ? null : String(row.work_id),
    votes: row.votes == null ? null : Number(row.votes),
    position: row.position == null ? null : Number(row.position),
    reportedRank: row.reported_rank == null ? null : Number(row.reported_rank),
    isbn13: row.isbn13 == null ? null : String(row.isbn13),
    isbn10: row.isbn10 == null ? null : String(row.isbn10),
  }));
}

async function fetchListPageHttp(listId: string, pageNum: number, cookie?: string): Promise<ListFetch> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
  if (cookie) headers['Cookie'] = cookie;
  const started = Date.now();
  try {
    const response = await fetchWithRetry(listUrl(listId, pageNum), { headers, timeout: NAV_TIMEOUT_MS }, 5);
    const html = typeof response.data === 'string' ? response.data : String(response.data);
    console.log(chalk.gray(`   ${httpCallInfo(response.status, html.length, Date.now() - started, ['listId', listId])} page=${pageNum}`));
    if (response.status === 202 || response.status === 403 || response.status === 429) {
      return { status: response.status, html: '', error: `Received ${response.status} interstitial` };
    }
    return { status: response.status, html };
  } catch (error: any) {
    return { html: '', error: String(error?.message || error) };
  }
}

function upsertListPageFromHtml(listId: string, html: string, pageNum: number): { title: string; booksCount: number; totalPages: number; hasNextPage: boolean; walkablePages: number } {
  const parsed = parseListPage(html);
  withDbLockRetry(() => {
    getDb().prepare(`
      INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped, num_scraped, num_books_scraped)
      VALUES (@listId, @title, @now, @now, 1, @numBooks)
      ON CONFLICT(list_id) DO UPDATE SET
        list_name=COALESCE(excluded.list_name, list_scrapes.list_name),
        last_scraped=excluded.last_scraped,
        num_scraped=COALESCE(list_scrapes.num_scraped, 0) + 1,
        num_books_scraped=COALESCE(excluded.num_books_scraped, list_scrapes.num_books_scraped)
    `).run({ listId, title: parsed.title || null, now: new Date().toISOString(), numBooks: parsed.books.length || null });
  });
  try {
    const $ = cheerio.load(html);
    const meta = parseListMeta($);
    upsertListMeta(listId, meta);
    const tags = parseListTags($);
    if (tags.length > 0) upsertListTags(listId, tags);
  } catch {
    // metadata/tag parse/storage is best-effort during read
  }
  const seenAt = new Date().toISOString();
  upsertListBooks(parsed.books.map((book) => ({
    listId,
    bookId: book.bookId,
    seenAt,
    votes: book.votes ?? null,
    score: book.score ?? null,
    position: globalListPosition(pageNum, book.position),
    reportedRank: book.reportedRank ?? null,
  })));
  return { title: parsed.title, booksCount: parsed.books.length, totalPages: parsed.totalPages, hasNextPage: parsed.hasNextPage, walkablePages: parsed.walkablePages };
}

async function readListNormallyHttp(listId: string): Promise<{ title: string; pagesRead: number; booksSeen: number }> {
  const cookie = loadConfig()?.cookie;
  let pagesRead = 0;
  let booksSeen = 0;
  let title = '';
  for (let pageNum = 1; pageNum <= MAX_LIST_PAGE_NUMBER; pageNum++) {
    const fetched = await fetchListPageHttp(listId, pageNum, cookie);
    if (fetched.error) {
      throw new Error(`Failed to read list ${listId} page ${pageNum}: ${fetched.error}`);
    }
    const html = fetched.html;
    if (!listHtmlUsable(html)) {
      throw new Error(`List ${listId} page ${pageNum} returned unusable HTML`);
    }
    if (isCaptchaPage(html)) {
      throw new Error(`CAPTCHA / human-verification detected on list ${listId} page ${pageNum} (HTTP read). Re-run with browser mode or solve manually.`);
    }
    const parsed = upsertListPageFromHtml(listId, html, pageNum);
    title = parsed.title || title;
    pagesRead++;
    booksSeen += parsed.booksCount;
    if (parsed.booksCount === 0) break;
    if (!parsed.hasNextPage) break;
    if (pageNum >= parsed.walkablePages) break;
    const pMs = pagePauseMs();
    console.log(chalk.gray(`   (Waiting ${(pMs / 1000).toFixed(2)}s...)`));
    await sleep(pMs);
  }
  return { title, pagesRead, booksSeen };
}

async function readListNormally(context: BrowserContext, listId: string): Promise<{ title: string; pagesRead: number; booksSeen: number; myVotedBookIds: Set<string> }> {
  const page = await context.newPage();
  let pagesRead = 0;
  let booksSeen = 0;
  let title = '';
  const myVotedBookIds = new Set<string>();
  try {
    page.setDefaultTimeout(30000);
    for (let pageNum = 1; pageNum <= MAX_LIST_PAGE_NUMBER; pageNum++) {
      const fetched = await fetchListPage(page, listId, pageNum);
      if (fetched.error) {
        throw new Error(`Failed to read list ${listId} page ${pageNum}: ${fetched.error}`);
      }
      const html = fetched.html;
      if (!listHtmlUsable(html)) {
        throw new Error(`List ${listId} page ${pageNum} returned unusable HTML`);
      }
      if (isCaptchaPage(html)) {
        console.log(chalk.yellow(`\n⚠️  CAPTCHA / human-verification detected on list ${listId} page ${pageNum}.`));
        console.log(chalk.yellow('   Solve it in the browser window, then press Enter to continue...'));
        await waitForEnter();
        pageNum -= 1; // retry same page
        continue;
      }

      const parsed = parseListPage(html);
      title = parsed.title || title;
      pagesRead++;
      booksSeen += parsed.books.length;

      // collect my votes while we already have the page loaded
      try {
        const foundDom = await detectMyVotedBookIds(page);
        const foundHtml = detectMyVotedBookIdsFromHtml(html);
        // Only keep IDs that are actually books on this list page (avoids sidebar/right-nav leakage).
        const pageBookIds = new Set(parsed.books.map((b) => String(b.bookId)));
        let added = 0;
        for (const id of foundDom) { if (pageBookIds.has(id)) { myVotedBookIds.add(id); added++; } }
        for (const id of foundHtml) { if (pageBookIds.has(id)) { myVotedBookIds.add(id); added++; } }
        if (foundDom.size === 0 && foundHtml.size > 0) {
          console.log(chalk.gray(`   (vote detection: DOM=0 HTML=${foundHtml.size} on page ${pageNum}; using HTML fallback, ${[...foundHtml].filter((id)=>pageBookIds.has(id)).length} on-page)`));
        }
      } catch {
        // best-effort
      }

      // Normal list metadata/book updates.
      withDbLockRetry(() => {
        getDb().prepare(`
          INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped, num_scraped, num_books_scraped)
          VALUES (@listId, @title, @now, @now, 1, @numBooks)
          ON CONFLICT(list_id) DO UPDATE SET
            list_name=COALESCE(excluded.list_name, list_scrapes.list_name),
            last_scraped=excluded.last_scraped,
            num_scraped=COALESCE(list_scrapes.num_scraped, 0) + 1,
            num_books_scraped=COALESCE(excluded.num_books_scraped, list_scrapes.num_books_scraped)
        `).run({ listId, title: parsed.title || null, now: new Date().toISOString(), numBooks: parsed.books.length || null });
      });

      try {
        const $ = cheerio.load(html);
        const meta = parseListMeta($);
        upsertListMeta(listId, meta);
        const tags = parseListTags($);
        if (tags.length > 0) upsertListTags(listId, tags);
      } catch {
        // metadata/tag parse/storage is best-effort during read
      }

      const seenAt = new Date().toISOString();
      upsertListBooks(parsed.books.map((book) => ({
        listId,
        bookId: book.bookId,
        seenAt,
        votes: book.votes ?? null,
        score: book.score ?? null,
        position: globalListPosition(pageNum, book.position),
        reportedRank: book.reportedRank ?? null,
      })));

      if (parsed.books.length === 0) break;
      if (!parsed.hasNextPage) break;
      if (pageNum >= parsed.walkablePages) break;
      const pMs = pagePauseMs();
      console.log(chalk.gray(`   (Waiting ${(pMs / 1000).toFixed(2)}s...)`));
      await sleep(pMs);
    }
  } finally {
    await page.close().catch(() => {});
  }
  return { title, pagesRead, booksSeen, myVotedBookIds };
}

function mutationDelayMs(): number {
  return 500 + Math.floor(Math.random() * 1001); // 500-1500ms
}

async function mutationDelay(): Promise<void> {
  const ms = mutationDelayMs();
  console.log(chalk.gray(`    (sleep ${(ms/1000).toFixed(2)}s)`));
  await sleep(ms);
}

// Goodreads renders <span id="list_book_voted_<id>" style="display:none"> for
// EVERY book; the span is only shown when the logged-in user has voted for it.
// Only visible spans (no inline display:none) count as votes.
export function detectMyVotedBookIdsFromHtml(html: string): Set<string> {
  const ids = new Set<string>();
  let spans = 0;
  for (const m of html.matchAll(/<span\b[^>]*\bid=["']list_book_voted_(\d+)["'][^>]*>/gi)) {
    spans++;
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(m[0])) continue;
    ids.add(m[1]);
  }
  // Older markup has no voted-state span; fall back to explicit remove links.
  if (spans === 0) {
    for (const m of html.matchAll(/removeBookById\((\d+)\)/g)) ids.add(m[1]);
  }
  return ids;
}

async function detectMyVotedBookIds(page: Page): Promise<Set<string>> {
  // Main list page: voted books show "added to your list ..." with a visible "remove" link,
  // and/or a removeBookById onclick, and/or a hidden #list_book_vote_<id> button.
  return await page.evaluate(() => {
    const ids = new Set<string>();

    // Strongest signal: the "added to your list" span is visible. The same
    // span exists hidden for unvoted books, so visibility is required.
    for (const span of Array.from(document.querySelectorAll('span[id^="list_book_voted_"]'))) {
      const m = (span.id || '').match(/^list_book_voted_(\d+)$/);
      if (!m) continue;
      const style = getComputedStyle(span as HTMLElement);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      ids.add(m[1]);
    }

    // Hidden vote button means already voted.
    for (const el of Array.from(document.querySelectorAll('[id^="list_book_vote_"]'))) {
      const m = (el.id || '').match(/^list_book_vote_(\d+)$/);
      if (!m) continue;
      const style = getComputedStyle(el as HTMLElement);
      if (style.display === 'none' || style.visibility === 'hidden') ids.add(m[1]);
    }

    // Row-based fallback (older/alternate markup).
    const rows = Array.from(document.querySelectorAll('tr.bookalike, tr[id^="book_"], tr[itemtype="http://schema.org/Book"]'));
    for (const row of rows) {
      const bookAnchor = row.querySelector('a[href*="/book/show/"]') as HTMLAnchorElement | null;
      const href = bookAnchor?.getAttribute('href') || '';
      const idMatch = href.match(/\/book\/show\/(\d+)/);
      const anchorId = (row.querySelector('div.u-anchorTarget[id]') as HTMLElement | null)?.id || '';
      const bookId = idMatch?.[1] || (/\d+/.test(anchorId) ? anchorId : '');
      if (!bookId) continue;

      const anchors = Array.from(row.querySelectorAll('a,button')) as HTMLElement[];
      const isRemoveControl = (a: HTMLElement) => {
        const txt = (a.textContent || '').trim().toLowerCase();
        const onclick = (a.getAttribute('onclick') || '');
        const label = ((a.getAttribute('aria-label') || '') + ' ' + (a.getAttribute('title') || '')).toLowerCase();
        return onclick.includes(`removeBookById(${bookId})`)
          || onclick.includes('removeBookById(')
          || txt === 'remove'
          || txt === 'x'
          || txt === '×'
          || label.includes('remove');
      };
      const removeLink = anchors.find(isRemoveControl) || null;
      const removeVisible = !!removeLink && (removeLink as HTMLElement).offsetParent !== null
        && getComputedStyle(removeLink).display !== 'none'
        && getComputedStyle(removeLink).visibility !== 'hidden';
      // Do not use row text: the hidden voted span's "added to your list"
      // text is present in textContent even when the book is not voted.
      if (removeVisible) ids.add(bookId);
    }

    // Defensive: visible removeBookById links anywhere on page.
    for (const a of Array.from(document.querySelectorAll('a[onclick*="removeBookById("]'))) {
      const m = (a.getAttribute('onclick') || '').match(/removeBookById\((\d+)\)/);
      if (!m) continue;
      const el = a as HTMLElement;
      if (el.offsetParent !== null && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden') ids.add(m[1]);
    }
    return Array.from(ids);
  }).then((arr) => new Set(arr.map(String)));
}

async function removeVoteForBook(page: Page, bookId: string): Promise<boolean> {
  // Known modern markup: <span id="list_book_voted_<id>"> ... <a ...>remove</a> ...</span>
  // This is the in-book-row "remove" link (not the right-nav X).
  const byVotedSpan = page.locator(`#list_book_voted_${bookId} a`).filter({ hasText: /^remove$/i }).first();
  if ((await byVotedSpan.count()) > 0) {
    const visible = await byVotedSpan.isVisible().catch(() => false);
    if (visible) {
      await byVotedSpan.click();
      await mutationDelay();
      return true;
    }
  }

  // Prefer specific onclick (older markup), scoped to the book row to avoid
  // matching a right-nav/sidebar control.
  const byOnclick = page.locator(
    `tr[id="book_${bookId}"] a[onclick*="removeBookById(${bookId})"], tr.bookalike:has(a[href*="/book/show/${bookId}"]) a[onclick*="removeBookById(${bookId})"]`
  ).first();
  if ((await byOnclick.count()) > 0) {
    const visible = await byOnclick.isVisible().catch(() => false);
    if (visible) {
      await byOnclick.click();
      await mutationDelay();
      return true;
    }
  }

  // Fallback: "remove" link in the book row itself. Do NOT click generic "x/×"
  // controls (those can be the right-nav/sidebar remove control).
  const byRow = page.locator(
    `tr[id="book_${bookId}"] a:has-text("remove"), tr.bookalike:has(a[href*="/book/show/${bookId}"]) a:has-text("remove")`
  ).first();
  if ((await byRow.count()) > 0 && await byRow.isVisible().catch(() => false)) {
    await byRow.click();
    await mutationDelay();
    return true;
  }

  // Last resort: JS click, scoped to the book's own voted span / row.
  const clicked = await page.evaluate((id) => {
    const isRemoveLink = (el: Element): boolean => {
      const txt = (el.textContent || '').trim().toLowerCase();
      const onclick = (el.getAttribute('onclick') || '');
      const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '')).toLowerCase();
      return txt === 'remove' || onclick.includes(`removeBookById(${id})`) || (onclick.includes('removeBookById(') && label.includes('remove'));
    };
    const isVisible = (el: Element): boolean => {
      const node = el as HTMLElement;
      if (node.offsetParent === null) return false;
      const style = getComputedStyle(node);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    // The voted span is hidden for unvoted books, so never click inside it
    // unless it is actually visible.
    const span = document.querySelector(`#list_book_voted_${id}`);
    if (span && isVisible(span)) {
      const a = Array.from(span.querySelectorAll('a,button')).find(isRemoveLink) as HTMLElement | undefined;
      if (a && isVisible(a)) { a.click(); return true; }
    }
    const row = document.querySelector(`tr[id="book_${id}"]`)
      || Array.from(document.querySelectorAll('tr.bookalike, tr[itemtype="http://schema.org/Book"]')).find((tr) => tr.querySelector(`a[href*="/book/show/${id}"]`) || tr.querySelector(`div.u-anchorTarget[id="${id}"]`));
    if (!row) return false;
    const a = Array.from(row.querySelectorAll('a,button')).find(isRemoveLink) as HTMLElement | undefined;
    if (!a || !isVisible(a)) return false;
    a.click();
    return true;
  }, String(bookId)).catch(() => false);
  if (!clicked) return false;
  await mutationDelay();
  return true;
}

async function ensureOnAddBooksSearchTab(page: Page, listId: string): Promise<void> {
  const onList = page.url().includes(`/list/show/${listId}`);
  if (!onList) {
    await page.goto(listUrl(listId, 1), { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await page.waitForTimeout(1500);
  }
  const searchTab = page.locator('#SearchLink');
  if (await searchTab.count() > 0) {
    await searchTab.click().catch(() => {});
    await page.waitForTimeout(1000);
  }
}

async function addBookByIsbn(page: Page, listId: string, isbn: string): Promise<{ ok: boolean; reason: string }> {
  await ensureOnAddBooksSearchTab(page, listId);
  // Fill search query (may be hidden by tab CSS; use JS as fallback)
  let query = page.locator('#searchTabQuery');
  if (await query.count() === 0) {
    // Recovery: page may be stuck after a timeout; reload list page and reopen Search tab once.
    try {
      await page.goto(listUrl(listId, 1), { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      await page.waitForTimeout(1500);
      const searchTab = page.locator('#SearchLink');
      if (await searchTab.count() > 0) await searchTab.click().catch(() => {});
      await page.waitForTimeout(1000);
    } catch {
      // fall through to check below
    }
    query = page.locator('#searchTabQuery');
  }
  if (await query.count() === 0) return { ok: false, reason: 'searchTabQuery not found' };
  const filled = await query.fill(isbn, { timeout: 3000 }).then(() => true).catch(() => false);
  if (!filled) {
    await page.evaluate((value) => {
      const q = document.querySelector('#searchTabQuery') as HTMLInputElement | null;
      if (q) { q.value = value; q.dispatchEvent(new Event('input', { bubbles: true })); }
    }, isbn);
  }
  // submit search
  const submit = page.locator('#list_add_books_form input[type="submit"]');
  if (await submit.count() > 0 && await submit.isVisible().catch(() => false)) {
    await submit.click();
  } else {
    await page.evaluate(() => {
      const form = document.querySelector('#list_add_books_form') as HTMLFormElement | null;
      if (form) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }
  await page.waitForTimeout(2500);

  // find a vote button in search results
  const voteBtn = page.locator('#searchResults a[id^="search_vote_link_"], #searchResults a.gr-button:has-text("Vote For This Book")').first();
  if (await voteBtn.count() === 0) {
    // maybe already added / different text
    const already = await page.locator('#searchResults').innerText().catch(() => '');
    if (/added to your list/i.test(already)) return { ok: true, reason: 'already added (search result indicates added)' };
    return { ok: false, reason: 'no vote button in search results' };
  }
  const targetBookId = await voteBtn.evaluate((el) => {
    const id = (el.getAttribute('id') || '').match(/search_vote_link_(\d+)/);
    return id ? id[1] : '';
  }).catch(() => '');

  const visible = await voteBtn.isVisible().catch(() => false);
  if (visible) {
    await voteBtn.click();
  } else {
    // Fallback: element exists but may be considered not visible by Playwright; click via JS.
    const clicked = await page.evaluate(() => {
      const el = document.querySelector('#searchResults a[id^="search_vote_link_"]') as HTMLElement | null
        || Array.from(document.querySelectorAll('#searchResults a.gr-button')).find(a => (a.textContent||'').includes('Vote For This Book')) as HTMLElement | null;
      if (!el) return false;
      el.click();
      return true;
    });
    if (!clicked) return { ok: false, reason: 'vote button found but could not click' };
  }
  // Verify: Goodreads typically swaps vote link for remove link / shows added state.
  let confirmed = '';
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(750);
    confirmed = await page.evaluate((bookId) => {
      if (bookId) {
        const remove = document.querySelector(`#search_remove_link_${bookId}`) as HTMLElement | null;
        if (remove) {
          const style = getComputedStyle(remove);
          if (style.display !== 'none' && style.visibility !== 'hidden') return 'remove-link-visible';
        }
        const vote = document.querySelector(`#search_vote_link_${bookId}`) as HTMLElement | null;
        if (vote) {
          const style = getComputedStyle(vote);
          if (style.display === 'none' || style.visibility === 'hidden') return 'vote-link-hidden';
        }
      }
      return '';
    }, targetBookId).catch(() => '');
    if (confirmed) break;
  }

  await mutationDelay();
  if (confirmed) return { ok: true, reason: `voted via search result (${confirmed})` };
  return { ok: false, reason: 'clicked vote but no confirmation in search results (not counted as added)' };
}

async function setReasonsForTargetsOnList(
  page: Page,
  listId: string,
  targets: Array<{ bookId: string; reasonText: string; title: string; targetRank: number }>
): Promise<{ set: number; already: number; missing: number; errors: number }> {
  const stats = { set: 0, already: 0, missing: 0, errors: 0 };
  try {
    await page.goto(listUrl(listId, 1), { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await page.waitForTimeout(1500);
  } catch (err: any) {
    console.log(chalk.yellow(`    reason pass: could not load list page (${String(err?.message || err).slice(0, 120)})`));
    stats.errors = targets.length;
    return stats;
  }
  const hasForm = await page.locator('#voteForm').count();
  if (hasForm === 0) {
    console.log(chalk.yellow('    reason pass: #voteForm not found on list page'));
    stats.errors = targets.length;
    return stats;
  }

  for (const target of targets) {
    try {
      const result = await page.evaluate(({ bookId, reason }) => {
        const form = document.querySelector('#voteForm');
        if (!form) return { status: 'error', reason: 'voteForm not found' };
        const bookInputs = Array.from(form.querySelectorAll('input[name^="books["]')) as HTMLInputElement[];
        for (const inp of bookInputs) {
          if ((inp.value || '').trim() !== String(bookId)) continue;
          const m = inp.name.match(/books\[(\d+)\]/);
          if (!m) continue;
          const n = m[1];
          const ta = form.querySelector(`#comments_${n}, textarea[name="comments[${n}]"]`) as HTMLTextAreaElement | null;
          if (!ta) return { status: 'error', reason: `comment textarea not found for index ${n}` };
          const existing = (ta.value || '').trim();
          if (existing === reason) return { status: 'already', reason: `comments[${n}]` };
          ta.value = reason;
          ta.dispatchEvent(new Event('change', { bubbles: true }));
          return { status: 'set', reason: `comments[${n}]` };
        }
        return { status: 'missing', reason: 'book not found in voteForm' };
      }, { bookId: target.bookId, reason: target.reasonText });

      if (result.status === 'set') {
        stats.set++;
        console.log(chalk.green(`    [ok] reason set #${target.targetRank} [${target.bookId}]`));
        await mutationDelay();
      } else if (result.status === 'already') {
        stats.already++;
      } else if (result.status === 'missing') {
        stats.missing++;
      } else {
        stats.errors++;
        console.log(chalk.yellow(`    [warn] reason ${result.status} #${target.targetRank} [${target.bookId}]: ${result.reason}`));
      }
    } catch (err: any) {
      stats.errors++;
      console.log(chalk.yellow(`    [warn] reason error #${target.targetRank} [${target.bookId}]: ${String(err?.message || err).slice(0, 120)}`));
    }
  }
  return stats;
}

async function reorderVotesOnPage(page: Page, listId: string, desiredBookIdsInOrder: string[]): Promise<{ moved: number; missing: string[] }> {
  // Reorder by setting rank inputs in voteForm. Only for books present in form.
  if (!page.url().includes(`/list/show/${listId}`)) {
    await page.goto(listUrl(listId, 1), { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await page.waitForTimeout(1500);
  }
  if ((await page.locator('#voteForm').count()) === 0) {
    await page.goto(listUrl(listId, 1), { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    await page.waitForTimeout(1500);
  }

  const missing: string[] = [];
  let moved = 0;
  // Apply desired positions in reverse? safer to set explicit target positions one by one.
  // We'll compute desired rank for each bookId present.
  const desiredPos = new Map<string, number>();
  desiredBookIdsInOrder.forEach((id, i) => desiredPos.set(String(id), i + 1));

  // Iterate desired order and set each book's position field to its target rank.
  for (const bookId of desiredBookIdsInOrder) {
    const target = desiredPos.get(String(bookId));
    if (!target) continue;
    const res = await page.evaluate(({ bookId, target }) => {
      const form = document.querySelector('#voteForm');
      if (!form) return { ok: false, reason: 'no form' };
      const bookInputs = Array.from(form.querySelectorAll('input[name^="books["]')) as HTMLInputElement[];
      for (const inp of bookInputs) {
        if ((inp.value || '').trim() !== String(bookId)) continue;
        const m = inp.name.match(/books\[(\d+)\]/);
        if (!m) continue;
        const n = m[1];
        const rank = form.querySelector(`#book_number_field_${n}`) as HTMLInputElement | null;
        if (!rank) return { ok: false, reason: 'no rank input' };
        const current = parseInt(rank.value, 10);
        if (current === target) return { ok: true, changed: false, reason: 'already' };
        rank.focus();
        rank.value = String(target);
        rank.dispatchEvent(new Event('change', { bubbles: true }));
        // also try Enter keypress which the page hooks
        rank.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', bubbles: true }));
        return { ok: true, changed: true, reason: `set ${current}->${target}` };
      }
      return { ok: false, reason: 'book not found in voteForm' };
    }, { bookId: String(bookId), target });

    if (!res.ok && res.reason === 'book not found in voteForm') {
      missing.push(bookId);
      continue;
    }
    if (res.ok && (res as any).changed) {
      moved++;
      await page.waitForTimeout(800); // let page reorder settle
      await mutationDelay();
    }
  }
  return { moved, missing };
}

function printPlanReport(args: {
  year: number;
  listId: string;
  listTitle: string;
  pagesRead: number;
  booksSeen: number;
  plan: ReturnType<typeof buildVoteActionPlan>;
  apply?: boolean;
}): void {
  const { plan } = args;
  console.log(chalk.cyan.bold(`\n=== Vote Plan (${args.apply ? 'apply' : 'dry-run'}) ===`));
  console.log(chalk.white(`List: ${args.listId} (${args.listTitle || 'unknown title'}) year=${args.year}`));
  console.log(chalk.gray(`Read: ${args.pagesRead} page(s), ${args.booksSeen} book row(s) seen this run`));
  console.log(chalk.gray(`Target qualifying works: ${plan.targetBooks.length}`));
  console.log(chalk.gray(`Votes planned (across additions + kept votes): ${plan.votableTargets.length}/100`));
  console.log(chalk.gray(`Missing ISBN (skipped candidates): ${plan.skippedMissingIsbn.length}`));
  console.log(chalk.gray(`Existing active list books in DB: ${plan.existingById.size}`));
  console.log(chalk.gray(`Planned additions: ${plan.additions.length}`));
  console.log(chalk.gray(`Planned removals (my-vote candidates): ${plan.removals.length}`));
  console.log(chalk.gray(`Kept existing votes (reordered): ${plan.reorders.length}`));

  if (plan.notes.length > 0) {
    console.log(chalk.yellow('\nNotes:'));
    for (const note of plan.notes) console.log(chalk.yellow(` - ${note}`));
  }

  console.log(chalk.cyan('\nTarget (votable, in desired order):'));
  for (let i = 0; i < plan.votableTargets.length; i++) {
    const b = plan.votableTargets[i];
    const existing = plan.existingById.get(b.bookId);
    const status = existing ? `on-list pos=${existing.position ?? '?'} votes=${existing.votes ?? '?'}` : 'MISSING';
    console.log(` ${String(i + 1).padStart(3, ' ')}. [${b.bookId}] ${b.title} — ${b.author} | ${reasonTextForBook(b)} | isbn=${b.preferredIsbn} | ${status}`);
  }

  if (plan.skippedMissingIsbn.length > 0) {
    console.log(chalk.yellow('\nSkipped (missing ISBN, pass 1):'));
    for (const s of plan.skippedMissingIsbn.slice(0, 50)) {
      const b = s.book;
      console.log(` - [${b.bookId}] ${b.title} — ${b.author} | ${reasonTextForBook(b)}`);
    }
    if (plan.skippedMissingIsbn.length > 50) console.log(chalk.yellow(` ... and ${plan.skippedMissingIsbn.length - 50} more`));
  }

  if (plan.additions.length > 0) {
    console.log(chalk.cyan('\nPlanned additions (ISBN search):'));
    for (const a of plan.additions) {
      const via = a.source === 'listed_edition' ? ' | via=listed-edition' : '';
      console.log(` + #${a.targetRank} [${a.bookId}] ${a.title} | isbn=${a.preferredIsbn}${via} | ${a.reasonText}`);
    }
  }

  if (plan.removals.length > 0) {
    console.log(chalk.cyan('\nPlanned removals (only if safe; my-vote only):'));
    for (const r of plan.removals) {
      console.log(` - [${r.bookId}] ${r.title ?? ''} | votes=${r.currentVotes ?? '?'} | safe=${r.safeToRemove} | ${r.reason}`);
    }
  }
}

async function applyMutations(context: BrowserContext, listId: string, plan: ReturnType<typeof buildVoteActionPlan>): Promise<void> {
  const page = await context.newPage();
  try {
    page.setDefaultTimeout(30000);
    console.log(chalk.cyan.bold('\n=== APPLYING VOTE MUTATIONS ==='));
    console.log(chalk.yellow('Safety: 500-1500ms delay after each add/remove/reorder command. Removals only when safe (would not leave 0 votes).'));

    // 1) Removals (safe only), bottom-up so positions stay stable.
    const myVoteCount = plan.myVotedBookIds.size;
    const maxRemovals = myVoteCount > 0 ? myVoteCount - 1 : 0;
    const removalPosition = (bookId: string): number => {
      const position = plan.existingById.get(bookId)?.position;
      return position == null || !Number.isFinite(position) ? -1 : position;
    };
    // Bottom-up: removing a later row does not shift the page/position of the
    // earlier rows we still need to remove.
    const safeRemovals = plan.removals
      .filter((r) => r.safeToRemove)
      .sort((a, b) => removalPosition(b.bookId) - removalPosition(a.bookId));
    const unsafeRemovals = plan.removals.filter((r) => !r.safeToRemove);
    if (unsafeRemovals.length > 0) {
      console.log(chalk.yellow(`Skipping ${unsafeRemovals.length} unsafe removal(s) (would leave 0 votes): ${unsafeRemovals.map((r) => r.bookId).join(', ')}`));
    }
    let removedCount = 0;
    for (const removal of safeRemovals) {
      if (myVoteCount > 0 && removedCount >= maxRemovals) {
        console.log(chalk.yellow(`  Stopping removals: keeping at least one of your ${myVoteCount} vote(s) on the list.`));
        break;
      }
      const startedAt = Date.now();
      const pos = plan.existingById.get(removal.bookId)?.position;
      const pageNum = pos && pos > 0 ? Math.ceil(pos / 100) : 1;
      console.log(chalk.gray(`  remove [${removal.bookId}] ${removal.title ?? ''} (votes=${removal.currentVotes ?? '?'}, page=${pageNum})`));
      try {
        await page.goto(listUrl(listId, pageNum), { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
        await page.waitForTimeout(1200);
        let ok = await removeVoteForBook(page, removal.bookId);
        if (!ok && pageNum !== 1) {
          // Fallback: try page 1 in case position is stale.
          await page.goto(listUrl(listId, 1), { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
          await page.waitForTimeout(1200);
          ok = await removeVoteForBook(page, removal.bookId);
        }
        const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(2);
        if (ok) { removedCount++; console.log(chalk.green(`    [ok] removed ${removal.bookId} (${elapsedS}s)`)); }
        else console.log(chalk.yellow(`    [skip] could not remove ${removal.bookId} (not found/visible on page ${pageNum}, ${elapsedS}s)`));
      } catch (err: any) {
        const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(2);
        console.log(chalk.yellow(`    [error] remove failed for ${removal.bookId}, continuing: ${String(err?.message || err).slice(0, 160)} (${elapsedS}s)`));
      }
    }

    // Guard: Goodreads caps at 100 votes/list. If no slots freed and list is full, adding will fail.
    if (plan.additions.length > 0 && myVoteCount >= 100 && removedCount === 0) {
      console.log(chalk.red(`\n❌ Aborting additions: detected ${myVoteCount} of your votes (>=100) and removed 0. Goodreads will not accept adds when at 100 votes. Fix vote detection / remove manually, then rerun.`));
      return;
    }

    // 2) Additions (ISBN pass 1), in target order.
    let addedCount = 0;
    let addSkipped = 0;
    let addErrors = 0;
    let consecutiveAddFailures = 0;
    for (const addition of plan.additions) {
      const startedAt = Date.now();
      console.log(chalk.gray(`  add #${addition.targetRank} [${addition.bookId}] ${addition.title} isbn=${addition.preferredIsbn}`));
      try {
        const result = await addBookByIsbn(page, listId, addition.preferredIsbn);
        const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(2);
        if (result.ok) {
          addedCount++;
          consecutiveAddFailures = 0;
          console.log(chalk.green(`    [ok] added (${result.reason}, ${elapsedS}s)`));
        } else {
          addSkipped++;
          consecutiveAddFailures++;
          console.log(chalk.yellow(`    [skip] ${result.reason} (${elapsedS}s)`));
          const noConfirm = /no confirmation/i.test(result.reason);
          if (noConfirm || consecutiveAddFailures >= 2) {
            console.log(chalk.red(`    ⛔ Stopping additions: ${noConfirm ? 'vote click was not confirmed (possible 100-vote cap / Goodreads rejected add)' : `${consecutiveAddFailures} consecutive add failures`}. Verify list state before rerunning.`));
            break;
          }
        }
      } catch (err: any) {
        addErrors++;
        consecutiveAddFailures++;
        const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(2);
        console.log(chalk.yellow(`    [error] ${String(err?.message || err).slice(0, 160)} (${elapsedS}s)`));
        if (consecutiveAddFailures >= 2) {
          console.log(chalk.red(`    ⛔ Stopping additions after ${consecutiveAddFailures} consecutive failures. Verify list state before rerunning.`));
          break;
        }
      }
    }
    console.log(chalk.cyan(`  additions: ok=${addedCount} skipped=${addSkipped} errors=${addErrors}`));

    // 3) Set reasons for votable targets present in voteForm (one page load, backfills missing reasons).
    console.log(chalk.gray(`  setting reasons for ${plan.votableTargets.length} votable target(s) (one pass)...`));
    const reasonTargets = plan.votableTargets.map((b, i) => ({
      bookId: b.bookId,
      title: b.title,
      targetRank: i + 1,
      reasonText: reasonTextForBook(b),
    }));
    const reasonStats = await setReasonsForTargetsOnList(page, listId, reasonTargets);
    console.log(chalk.green(`    reasons: set=${reasonStats.set} already=${reasonStats.already} missing=${reasonStats.missing} errors=${reasonStats.errors}`));

    // 4) Reorder to target order for books present in voteForm.
    const desired = plan.votableTargets.map((b) => b.bookId);
    console.log(chalk.gray(`  reorder ${desired.length} target book(s) by position...`));
    const reorder = await reorderVotesOnPage(page, listId, desired);
    console.log(chalk.green(`    reorder done: moved=${reorder.moved} missingFromVoteForm=${reorder.missing.length}`));
    if (reorder.missing.length > 0) console.log(chalk.yellow(`    missing from voteForm: ${reorder.missing.join(', ')}`));

    console.log(chalk.cyan.bold('=== APPLY COMPLETE (verify manually in browser) ==='));
  } finally {
    await page.close().catch(() => {});
  }
}

async function runOne(
  context: BrowserContext | null,
  year: number,
  listId: string,
  options: VoteListsOptions,
  annualTargets?: TargetBook[],
): Promise<void> {
  const apply = options.apply === true;
  const dryRun = !apply;
  const label = options.annualLists ? 'vote-year-lists' : 'vote-lists';
  console.log(chalk.cyan.bold(`\n📋 ${label}: year=${year} list=${listId} ${apply ? 'APPLY' : 'dryRun=true'}`));

  // Read list (HTTP for dry-run, Playwright for apply).
  let read: { title: string; pagesRead: number; booksSeen: number; myVotedBookIds?: Set<string> };
  if (apply) {
    if (!context) throw new Error('Browser context required for --apply');
    read = await readListNormally(context, listId);
  } else {
    read = await readListNormallyHttp(listId);
  }
  console.log(chalk.green(`   ✅ List ${listId}: ${read.booksSeen} book(s) across ${read.pagesRead} page(s) (${read.title || listId})`));

  const existingBooks = loadExistingListBooks(listId);
  console.log(chalk.gray(`   Loaded ${existingBooks.length} existing list book(s) from DB; selecting ${year} targets...`));
  const targetBooks = annualTargets ?? selectTargetBooksForYear({
    year,
    minAvg: options.minAvg !== undefined ? Number(options.minAvg) : 4.5,
    minRatings: options.minRatings !== undefined ? Number(String(options.minRatings).replace(/,/g, '')) : 1000,
  });
  // My votes: collected during Playwright read in apply mode.
  const myVotedBookIds = apply ? (read.myVotedBookIds ?? new Set<string>()) : new Set<string>();
  if (apply) {
    console.log(chalk.gray(`   Detected ${myVotedBookIds.size} my-voted book(s) on this list.`));
  }

  const plan = buildVoteActionPlan({
    year,
    listId,
    targetBooks,
    existingBooks,
    myVotedBookIds,
    myVotesDetected: apply,
    voteBudget: 100,
    annualEligibility: options.annualLists === true,
  });
  printPlanReport({ year, listId, listTitle: read.title, pagesRead: read.pagesRead, booksSeen: read.booksSeen, plan, apply });

  if (apply && context) {
    await applyMutations(context, listId, plan);
  } else {
    console.log(chalk.gray('\nDry-run only. No vote mutations performed. Use --apply to mutate (Playwright, logged-in).'));
  }
}

export async function runVoteLists(options: VoteListsOptions = {}): Promise<void> {
  const apply = options.apply === true;
  const dryRun = !apply;
  const started = Date.now();
  let mappings: Array<{ year: number; listId: string }>;
  let annualTargets: Map<number, TargetBook[]> | null = null;

  if (options.annualLists) {
    if (options.list) throw new Error('--list is not supported with the annual-list voter');
    if (options.years !== undefined && options.year !== undefined) {
      throw new Error('Use either --year or --years, not both');
    }
    const entries = loadAnnualListEntries();
    const yearSpec = options.years ?? (options.year !== undefined ? String(options.year) : undefined);
    const years = parseYearSelection(yearSpec, options.all === true, entries);
    console.log(chalk.gray(`   Annual lists: ${years.length} year(s) (${years[0]}..${years[years.length - 1]})`));
    const targets = await resolveAnnualListTargets(entries, years);
    mappings = targets.map((target) => ({ year: target.year, listId: target.listId }));
    console.log(chalk.gray('   Selecting English works in Top Rated by Year order (ratings desc, ISBN-only pass)...'));
    annualTargets = selectAnnualTargetBooksForYears(years);
  } else {
    mappings = options.all
      ? [...HIGHEST_RATED_YEAR_LISTS].sort((a, b) => a.year - b.year)
      : (() => {
          if (options.year !== undefined) {
            const year = Number(options.year);
            const found = HIGHEST_RATED_YEAR_LISTS.find((m) => m.year === year);
            if (!found) throw new Error(`No configured list mapping for year ${year}`);
            return [found];
          }
          if (options.list) {
            const listId = parseListInput(String(options.list));
            const found = HIGHEST_RATED_YEAR_LISTS.find((m) => m.listId === listId);
            return [{ year: found?.year ?? 0, listId }];
          }
          throw new Error('Provide --year <YYYY>, --list <id|url>, or --all');
        })();
  }

  console.log(chalk.cyan.bold(`\n🗳️  ${options.annualLists ? 'vote-year-lists (annual Best Books, ratings order)' : 'vote-lists (ISBN pass 1)'} (${dryRun ? 'DRY RUN' : 'APPLY'})`));
  console.log(chalk.gray(dryRun
    ? `   Reads list pages via HTTP (no Playwright), refreshes DB metadata/books, then computes target + vote plan${options.annualLists ? ' in ratings order' : ''}.`
    : '   Uses Playwright (logged-in profile) to read list, detect your votes, and apply add/remove/reorder mutations.'));

  let context: BrowserContext | null = null;
  let hadError = false;
  try {
    if (apply) {
      console.log(chalk.gray('   Launching Playwright browser profile...'));
      context = await launchBrowserProfile();
      console.log(chalk.gray('   Checking Goodreads login...'));
      const login = await checkBrowserLogin(context);
      if (login.checked && !login.loggedIn) {
        console.log(chalk.yellow('⚠️  Not logged in (profile). Voting requires login. Run `npm run browser-login`.'));
      } else if (login.loggedIn) {
        console.log(chalk.green(`   Logged in as ${login.profileHref ?? 'Goodreads user'}`));
      } else {
        console.log(chalk.yellow('   Login status unknown (continuing).'));
      }
    }

    for (const mapping of mappings) {
      await runOne(context, mapping.year, mapping.listId, { ...options, dryRun, apply }, annualTargets?.get(mapping.year));
    }
  } catch (err) {
    hadError = true;
    throw err;
  } finally {
    if (context) await context.close().catch(() => {});
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    const msg = `\n⏱️  Total run time: ${elapsed}s`;
    if (hadError) console.log(chalk.red(msg));
    else console.log(chalk.green(msg));
  }
}
