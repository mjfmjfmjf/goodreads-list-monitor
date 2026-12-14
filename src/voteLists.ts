import chalk from 'chalk';
import path from 'node:path';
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
  ANNUAL_LIST_ID_CACHE_FILE,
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
// One retry after a cooldown is allowed for a stalled page (Goodreads hang or
// aborted navigation). Interstitials (202/403/429) and a closed browser are not
// retried — those need a human/state change, and retrying would be ruder.
const RETRY_COOLDOWN_MS = 65_000;

function errorText(error: unknown): string {
  return String((error as any)?.message ?? error);
}

export function isBrowserClosedError(error: unknown): boolean {
  return /Target page, context or browser has been closed|Target closed|browser has been closed|Opening in existing browser session|kill EPERM/i.test(errorText(error));
}

export function isRetryableNavError(error: unknown): boolean {
  const text = errorText(error);
  if (isBrowserClosedError(error)) return false;
  if (/interstitial/.test(text) || /Received (202|403|429)/.test(text)) return false;
  return /hung|Timeout|timed out|ERR_ABORTED|net::|ECONNRESET|socket hang up|ECONNREFUSED/i.test(text);
}

function listPathLabel(url: string): string {
  return url.replace('https://www.goodreads.com', '');
}

// Navigate to a list page, retrying a transient stall once after a cooldown.
// Throws the original error when it is not retryable (202/403/429 interstitial,
// closed browser) or when the single retry also fails.
async function gotoListPageWithRetry(page: Page, url: string): Promise<void> {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    return;
  } catch (err) {
    if (!isRetryableNavError(err)) throw err;
    console.log(chalk.yellow(`   navigation ${listPathLabel(url)} failed (${errorText(err).slice(0, 120)})`));
    console.log(chalk.yellow(`   cooling down ${RETRY_COOLDOWN_MS / 1000}s, then retrying once...`));
  }
  await sleep(RETRY_COOLDOWN_MS);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
}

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

async function readListNormallyHttp(listId: string): Promise<{ title: string; pagesRead: number; booksSeen: number; myVotedBookIds: Set<string>; votesDetected: boolean }> {
  const cookie = loadConfig()?.cookie;
  let pagesRead = 0;
  let booksSeen = 0;
  let title = '';
  const myVotedBookIds = new Set<string>();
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
    // With the session cookie the page renders a visible
    // `list_book_voted_<id>` span only for books this user voted for.
    for (const id of detectMyVotedBookIdsFromHtml(html)) myVotedBookIds.add(id);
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
  return { title, pagesRead, booksSeen, myVotedBookIds, votesDetected: Boolean(cookie) };
}

async function readListNormally(context: BrowserContext, listId: string): Promise<{ title: string; pagesRead: number; booksSeen: number; myVotedBookIds: Set<string> }> {
  let page = await context.newPage();
  let pagesRead = 0;
  let booksSeen = 0;
  let title = '';
  const myVotedBookIds = new Set<string>();
  try {
    page.setDefaultTimeout(30000);
    for (let pageNum = 1; pageNum <= MAX_LIST_PAGE_NUMBER; pageNum++) {
      let fetched = await fetchListPage(page, listId, pageNum);
      if (fetched.error && isRetryableNavError(fetched.error)) {
        // A stalled page can leave the current tab unusable; retry on a fresh
        // page so the half-finished navigation cannot race the retry.
        console.log(chalk.yellow(`   list ${listId} page ${pageNum}: ${fetched.error.slice(0, 140)}`));
        console.log(chalk.yellow(`   cooling down ${RETRY_COOLDOWN_MS / 1000}s, then retrying once with a fresh page...`));
        await sleep(RETRY_COOLDOWN_MS);
        await page.close().catch(() => {});
        page = await context.newPage();
        page.setDefaultTimeout(30000);
        fetched = await fetchListPage(page, listId, pageNum);
      }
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

// Goodreads' list page posts the whole #voteForm to /list/vote/<list> from
// removeBook(), addBook()/submit_votes(), changeNumber(), and the comments
// onchange handler. Those posts are asynchronous: navigating to the next book
// before the request finishes cancels it, leaving the UI looking changed while
// the server never saved it. Every mutation must await this POST.
async function clickAndAwaitVotePost(
  page: Page,
  click: () => Promise<boolean | void>,
  timeoutMs = 25_000,
): Promise<boolean> {
  const wait = page.waitForResponse(
    (response) => response.request().method() === 'POST' && /\/list\/vote\//.test(response.url()),
    { timeout: timeoutMs },
  ).then((response) => response.ok()).catch(() => false);
  let clicked = false;
  try {
    clicked = (await click()) !== false;
  } catch {
    clicked = false;
  }
  if (!clicked) {
    void wait; // nothing was clicked; let the waiter settle in the background
    return false;
  }
  return await wait;
}

// The list vote form always renders 100 `books[n]` slots; the order of the
// slots is the vote order, and the first empty one is where addBook() writes.
export function nextVoteSlot(bookIdsInSlotOrder: Array<string | null | undefined>, cap = 100): number | null {
  const limit = Math.min(cap, 100);
  for (let i = 0; i < limit; i++) {
    if (i >= bookIdsInSlotOrder.length) return i;
    if (!String(bookIdsInSlotOrder[i] ?? '').trim()) return i;
  }
  return null;
}

// `/list/vote/350755.Best_Books_of_2026` — keep the list's slug when the
// current URL has one; fall back to the numeric id.
export function listVotePath(listPageUrl: string, listId: string): string {
  const match = String(listPageUrl).match(/\/list\/show\/([^/?#]+)/);
  return `/list/vote/${match?.[1] ?? String(listId)}`;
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
      const persisted = await clickAndAwaitVotePost(page, async () => { await byVotedSpan.click(); return true; });
      await mutationDelay();
      return persisted;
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
      const persisted = await clickAndAwaitVotePost(page, async () => { await byOnclick.click(); return true; });
      await mutationDelay();
      return persisted;
    }
  }

  // Fallback: "remove" link in the book row itself. Do NOT click generic "x/×"
  // controls (those can be the right-nav/sidebar remove control).
  const byRow = page.locator(
    `tr[id="book_${bookId}"] a:has-text("remove"), tr.bookalike:has(a[href*="/book/show/${bookId}"]) a:has-text("remove")`
  ).first();
  if ((await byRow.count()) > 0 && await byRow.isVisible().catch(() => false)) {
    const persisted = await clickAndAwaitVotePost(page, async () => { await byRow.click(); return true; });
    await mutationDelay();
    return persisted;
  }

  // Last resort: JS click, scoped to the book's own voted span / row.
  const persisted = await clickAndAwaitVotePost(page, () => page.evaluate((id) => {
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
  }, String(bookId)).catch(() => false));
  await mutationDelay();
  return persisted;
}

async function ensureOnAddBooksSearchTab(page: Page, listId: string): Promise<void> {
  const onList = page.url().includes(`/list/show/${listId}`);
  if (!onList) {
    await gotoListPageWithRetry(page, listUrl(listId, 1));
    await page.waitForTimeout(1500);
  }
  // The Add Books panel (and its Search form) is rendered in the initial HTML;
  // only open the tab if it is genuinely missing (avoids a navigation per add).
  if ((await page.locator('#list_add_books_form').count()) === 0) {
    const addTab = page.locator('#Add_Books_To_This_ListLink');
    if ((await addTab.count()) > 0) {
      await addTab.click().catch(() => {});
      await page.waitForTimeout(1500);
    }
  }
}

// Goodreads gates the add-search on the *work's* publication date. When that
// date is missing, the search result says "not published during this year" and
// omits the vote button, even though the edition itself is published in-year.
// The vote endpoint accepts the same book, so fall back to posting the vote
// form directly — exactly what addBook()/submit_votes() do in the browser.
async function addBookDirect(
  page: Page,
  listId: string,
  bookId: string,
  reasonText: string,
): Promise<{ ok: boolean; reason: string }> {
  if (!page.url().includes(`/list/show/${listId}`) || (await page.locator('#voteForm').count()) === 0) {
    try {
      await gotoListPageWithRetry(page, listUrl(listId, 1));
      await page.waitForTimeout(1500);
    } catch (err) {
      if (isBrowserClosedError(err)) throw err;
      return { ok: false, reason: `direct add: list page unavailable (${errorText(err).slice(0, 100)})` };
    }
  }

  const slots = await page.evaluate(() => {
    const byIndex: string[] = [];
    for (const input of Array.from(document.querySelectorAll('#voteForm input[name^="books["]')) as HTMLInputElement[]) {
      const match = (input.name || '').match(/books\[(\d+)\]/);
      if (!match) continue;
      byIndex[Number(match[1])] = input.value || '';
    }
    return byIndex;
  }).catch(() => null);
  if (!slots) return { ok: false, reason: 'voteForm not found' };

  const target = String(bookId);
  if (slots.some((value) => String(value ?? '').trim() === target)) {
    return { ok: true, reason: 'already in vote form' };
  }
  const slot = nextVoteSlot(slots);
  if (slot === null) return { ok: false, reason: 'vote cap reached (100 slots full)' };

  const votePath = listVotePath(page.url(), listId);
  const result = await page.evaluate(async ({ votePath, slot, bookId, reasonText }) => {
    const form = document.querySelector('#voteForm') as HTMLFormElement | null;
    if (!form) return { status: 0, error: 'voteForm not found' };
    const body = new URLSearchParams();
    for (const el of Array.from(form.elements) as HTMLInputElement[]) {
      if (!el.name || el.disabled) continue;
      if (el.type === 'checkbox' || el.type === 'radio') {
        if (el.checked) body.append(el.name, el.value);
        continue;
      }
      body.append(el.name, el.value ?? '');
    }
    body.set(`books[${slot}]`, String(bookId));
    body.set(`comments[${slot}]`, reasonText);
    const response = await fetch(votePath, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'text/javascript, text/html, application/xml, text/xml, */*',
      },
      body,
    });
    return { status: response.status };
  }, { votePath, slot, bookId: target, reasonText }).catch((err: any) => ({ status: 0, error: String(err?.message || err) }));

  if (result.status !== 200) {
    return { ok: false, reason: `direct add POST failed (${result.status || result.error || 'no response'})` };
  }

  // Mirror the add in the page's form state so the next direct add uses the next
  // slot and a later submit never drops this book.
  await page.evaluate(({ slot, bookId, reasonText }) => {
    const form = document.querySelector('#voteForm');
    const input = form?.querySelector(`input[name="books[${slot}]"]`) as HTMLInputElement | null;
    const comment = form?.querySelector(`#comments_${slot}`) as HTMLTextAreaElement | null;
    if (input) input.value = String(bookId);
    if (comment) comment.value = reasonText;
    const pageWindow = window as any;
    if (typeof pageWindow.num_books === 'number' && pageWindow.num_books <= slot) pageWindow.num_books = slot + 1;
  }, { slot, bookId: target, reasonText }).catch(() => {});
  return { ok: true, reason: 'added via direct vote POST (work date missing from Goodreads search)' };
}

async function addBookByIsbn(
  page: Page,
  listId: string,
  isbn: string,
  target: { bookId: string; reasonText: string },
): Promise<{ ok: boolean; reason: string }> {
  await ensureOnAddBooksSearchTab(page, listId);
  const query = page.locator('#searchTabQuery');
  if ((await query.count()) === 0) return addBookDirect(page, listId, target.bookId, target.reasonText);
  // The search form lives in a hidden tab panel, so fill via JS when needed.
  const filled = await query.fill(isbn, { timeout: 3000 }).then(() => true).catch(() => false);
  if (!filled) {
    await page.evaluate((value) => {
      const q = document.querySelector('#searchTabQuery') as HTMLInputElement | null;
      if (q) { q.value = value; q.dispatchEvent(new Event('input', { bubbles: true })); }
    }, isbn);
  }

  // Submit and wait for the search POST instead of guessing a delay.
  const searched = page.waitForResponse(
    (response) => response.request().method() === 'POST' && /\/list\/book_search\//.test(response.url()),
    { timeout: 25_000 },
  ).then((response) => response.ok()).catch(() => false);
  const submit = page.locator('#list_add_books_form input[type="submit"]');
  if ((await submit.count()) > 0 && await submit.isVisible().catch(() => false)) {
    await submit.click().catch(() => {});
  } else {
    await page.evaluate(() => {
      const form = document.querySelector('#list_add_books_form') as HTMLFormElement | null;
      if (form) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  }
  if (!(await searched)) return addBookDirect(page, listId, target.bookId, target.reasonText);
  await page.waitForTimeout(400);

  // find a vote button in search results
  const voteBtn = page.locator('#searchResults a[id^="search_vote_link_"], #searchResults a.gr-button:has-text("Vote For This Book")').first();
  if ((await voteBtn.count()) === 0) {
    const resultsText = await page.locator('#searchResults').innerText().catch(() => '');
    if (/added to your list/i.test(resultsText)) return { ok: true, reason: 'already added (search result indicates added)' };
    // Covers "not published during this year" (missing work publication date).
    return addBookDirect(page, listId, target.bookId, target.reasonText);
  }
  const targetBookId = await voteBtn.evaluate((el) => {
    const id = (el.getAttribute('id') || '').match(/search_vote_link_(\d+)/);
    return id ? id[1] : '';
  }).catch(() => '');

  const alreadyListed = targetBookId
    ? await page.evaluate((bookId) => {
        const remove = document.querySelector(`#search_remove_link_${bookId}`) as HTMLElement | null;
        if (!remove) return false;
        const style = getComputedStyle(remove);
        return style.display !== 'none' && style.visibility !== 'hidden';
      }, targetBookId).catch(() => false)
    : false;
  if (alreadyListed) return { ok: true, reason: 'already added (search result shows added to your list)' };

  const persisted = await clickAndAwaitVotePost(page, async () => {
    const visible = await voteBtn.isVisible().catch(() => false);
    if (visible) { await voteBtn.click(); return true; }
    // Fallback: element exists but may be considered not visible by Playwright.
    return await page.evaluate(() => {
      const el = document.querySelector('#searchResults a[id^="search_vote_link_"]') as HTMLElement | null
        || Array.from(document.querySelectorAll('#searchResults a.gr-button')).find(a => (a.textContent||'').includes('Vote For This Book')) as HTMLElement | null;
      if (!el) return false;
      el.click();
      return true;
    });
  });

  // Verify: Goodreads typically swaps vote link for remove link / shows added state.
  let confirmed = '';
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(500);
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
  if (persisted && confirmed) return { ok: true, reason: `voted via search result (${confirmed})` };
  if (persisted) return { ok: true, reason: 'voted via search result (saved, no UI confirmation)' };
  return { ok: false, reason: 'clicked vote but no confirmation (save POST did not complete)' };
}

async function setReasonsForTargetsOnList(
  page: Page,
  listId: string,
  targets: Array<{ bookId: string; reasonText: string; title: string; targetRank: number }>
): Promise<{ set: number; already: number; missing: number; errors: number }> {
  const stats = { set: 0, already: 0, missing: 0, errors: 0 };
  try {
    await gotoListPageWithRetry(page, listUrl(listId, 1));
    await page.waitForTimeout(1500);
  } catch (err: any) {
    if (isBrowserClosedError(err)) throw err;
    console.log(chalk.yellow(`    reason pass: could not load list page (${errorText(err).slice(0, 120)})`));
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
          // Do NOT dispatch change here: the textarea's onchange fires
          // submit_votes() per book. Set every reason, then save once below.
          ta.value = reason;
          return { status: 'set', reason: `comments[${n}]` };
        }
        return { status: 'missing', reason: 'book not found in voteForm' };
      }, { bookId: target.bookId, reason: target.reasonText });

      if (result.status === 'set') {
        stats.set++;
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

  if (stats.set > 0) {
    const persisted = await clickAndAwaitVotePost(page, () => page.evaluate(() => {
      const submitVotes = (window as any).submit_votes;
      if (typeof submitVotes !== 'function') return false;
      submitVotes();
      return true;
    }));
    if (persisted) {
      console.log(chalk.green(`    [ok] saved ${stats.set} reason(s)`));
    } else {
      stats.errors++;
      console.log(chalk.yellow('    [warn] reason pass: save POST did not complete; reasons may not persist'));
    }
    await mutationDelay();
  }
  return stats;
}

async function reorderVotesOnPage(page: Page, listId: string, desiredBookIdsInOrder: string[]): Promise<{ moved: number; missing: string[] }> {
  // Reorder by setting rank inputs in voteForm. Only for books present in form.
  try {
    if (!page.url().includes(`/list/show/${listId}`) || (await page.locator('#voteForm').count()) === 0) {
      await gotoListPageWithRetry(page, listUrl(listId, 1));
      await page.waitForTimeout(1500);
    }
  } catch (err) {
    if (isBrowserClosedError(err)) throw err;
    // Reorder is cosmetic relative to the saved votes: keep them and report.
    console.log(chalk.yellow(`    reorder: could not load list page (${errorText(err).slice(0, 120)}); skipping reorder (votes are saved)`));
    return { moved: 0, missing: [] };
  }

  const missing: string[] = [];
  let moved = 0;
  const desiredPos = new Map<string, number>();
  desiredBookIdsInOrder.forEach((id, i) => desiredPos.set(String(id), i + 1));

  for (const bookId of desiredBookIdsInOrder) {
    const target = desiredPos.get(String(bookId));
    if (!target) continue;

    // Read-only probe: locate the slot and current rank without triggering a
    // submit, so books that are already in place do not wait for a POST.
    const probe = await page.evaluate(({ bookId }) => {
      const form = document.querySelector('#voteForm');
      if (!form) return { status: 'no-form' as const };
      const bookInputs = Array.from(form.querySelectorAll('input[name^="books["]')) as HTMLInputElement[];
      for (const inp of bookInputs) {
        if ((inp.value || '').trim() !== String(bookId)) continue;
        const m = inp.name.match(/books\[(\d+)\]/);
        if (!m) continue;
        const rank = form.querySelector(`#book_number_field_${m[1]}`) as HTMLInputElement | null;
        if (!rank) return { status: 'no-rank' as const };
        return { status: 'ok' as const, index: m[1], current: parseInt(rank.value, 10) };
      }
      return { status: 'missing' as const };
    }, { bookId: String(bookId) });

    if (probe.status === 'missing') { missing.push(bookId); continue; }
    if (probe.status !== 'ok' || probe.current === target) continue;

    // changeNumber() swaps the vote order and calls submit_votes(); wait for
    // that POST or the reorder is lost on the next navigation.
    const persisted = await clickAndAwaitVotePost(page, () => page.evaluate(({ index, target }) => {
      const field = document.getElementById(`book_number_field_${index}`) as HTMLInputElement | null;
      const changeNumber = (window as any).changeNumber;
      if (!field || typeof changeNumber !== 'function') return false;
      field.value = String(target);
      changeNumber(field, index);
      return true;
    }, { index: probe.index, target }));
    if (persisted) moved++;
    await page.waitForTimeout(300);
    await mutationDelay();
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
    // List pages install `window.onbeforeunload = confirmExit`, which prompts
    // when a save is pending. Accept the dialog so navigation is never blocked.
    page.on('dialog', (dialog) => { dialog.accept().catch(() => {}); });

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
        await gotoListPageWithRetry(page, listUrl(listId, pageNum));
        await page.waitForTimeout(1200);
        let ok = await removeVoteForBook(page, removal.bookId);
        if (!ok && pageNum !== 1) {
          // Fallback: try page 1 in case position is stale.
          await gotoListPageWithRetry(page, listUrl(listId, 1));
          await page.waitForTimeout(1200);
          ok = await removeVoteForBook(page, removal.bookId);
        }
        const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(2);
        if (ok) { removedCount++; console.log(chalk.green(`    [ok] removed ${removal.bookId} (${elapsedS}s)`)); }
        else console.log(chalk.yellow(`    [skip] could not remove ${removal.bookId} (not found/visible on page ${pageNum}, ${elapsedS}s)`));
      } catch (err: any) {
        if (isBrowserClosedError(err)) throw err;
        const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(2);
        console.log(chalk.yellow(`    [error] remove failed for ${removal.bookId}, continuing: ${errorText(err).slice(0, 160)} (${elapsedS}s)`));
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
        const result = await addBookByIsbn(page, listId, addition.preferredIsbn, {
          bookId: addition.bookId,
          reasonText: addition.reasonText,
        });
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
        if (isBrowserClosedError(err)) throw err;
        addErrors++;
        consecutiveAddFailures++;
        const elapsedS = ((Date.now() - startedAt) / 1000).toFixed(2);
        console.log(chalk.yellow(`    [error] ${errorText(err).slice(0, 160)} (${elapsedS}s)`));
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

    // 5) Verification: the #voteForm on page 1 holds every one of my votes, so
    // the number of filled `books[n]` slots is the server-side total after the
    // mutations above. Compare against the intended target set.
    const expectedVotes = plan.votableTargets.length;
    const filledVotes = await page.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll('#voteForm input[name^="books["]')) as HTMLInputElement[];
      return inputs.filter((input) => (input.value || '').trim() !== '').length;
    }).catch(() => -1);
    if (filledVotes === expectedVotes) {
      console.log(chalk.green(`    verification: ${filledVotes}/${expectedVotes} vote(s) saved`));
    } else {
      console.log(chalk.yellow(`    verification: ${filledVotes === -1 ? 'could not read voteForm' : `${filledVotes}/${expectedVotes} vote(s) saved`} — rerun if this differs`));
    }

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
  let read: { title: string; pagesRead: number; booksSeen: number; myVotedBookIds?: Set<string>; votesDetected?: boolean };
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
  // My votes: collected during the read (Playwright in apply, HTTP+cookie in dry-run).
  const myVotedBookIds = read.myVotedBookIds ?? new Set<string>();
  const votesDetected = apply || read.votesDetected === true;
  if (votesDetected) {
    console.log(chalk.gray(`   Detected ${myVotedBookIds.size} my-voted book(s) on this list.`));
  }

  const plan = buildVoteActionPlan({
    year,
    listId,
    targetBooks,
    existingBooks,
    myVotedBookIds,
    myVotesDetected: votesDetected,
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
    const aliasFailures: string[] = [];
    const targets = await resolveAnnualListTargets(entries, years, {
      cacheFile: path.resolve(process.cwd(), ANNUAL_LIST_ID_CACHE_FILE),
      strict: false,
      onError: (year, error) => {
        aliasFailures.push(`${year}: ${errorText(error).slice(0, 140)}`);
        console.log(chalk.yellow(`   year ${year}: could not resolve its list (${errorText(error).slice(0, 140)}); skipping this year`));
      },
    });
    if (aliasFailures.length > 0) {
      console.log(chalk.yellow(`   Skipping ${aliasFailures.length} year(s) whose list could not be resolved. Rerun to retry them.`));
    }
    if (targets.length === 0) {
      throw new Error(`Could not resolve any of the requested annual lists: ${aliasFailures.join(' | ')}`);
    }
    mappings = targets.map((target) => ({ year: target.year, listId: target.listId }));
    console.log(chalk.gray('   Selecting English works in Top Rated by Year order (ratings desc, ISBN-only pass)...'));
    // Select only for the years that actually resolved; skipped years get no plan.
    annualTargets = selectAnnualTargetBooksForYears(mappings.map((mapping) => mapping.year));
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

    const failures: Array<{ year: number; listId: string; error: string }> = [];
    for (const mapping of mappings) {
      try {
        await runOne(context, mapping.year, mapping.listId, { ...options, dryRun, apply }, annualTargets?.get(mapping.year));
      } catch (err) {
        const message = errorText(err);
        failures.push({ year: mapping.year, listId: mapping.listId, error: message });
        console.log(chalk.red(`\n❌ year=${mapping.year} list=${mapping.listId} failed: ${message.slice(0, 220)}`));
        if (isBrowserClosedError(err)) {
          console.log(chalk.red('   Browser/context is gone; stopping this run.'));
          break;
        }
        console.log(chalk.yellow('   Continuing with the next list (this list can be rerun).'));
      }
    }
    if (failures.length > 0) {
      console.log(chalk.red(`\n${failures.length} list(s) failed: ${failures.map((f) => `${f.year}:${f.listId}`).join(', ')}. Rerun to retry them.`));
      throw new Error(`${failures.length} list(s) failed: ${failures.map((f) => `${f.year}:${f.listId}`).join(', ')}`);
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
