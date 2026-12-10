import * as cheerio from 'cheerio';
import chalk from 'chalk';
import * as readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import fs from 'fs-extra';
import path from 'path';
import { delay, fetchWithRetry, formatDate, httpCallInfo, isConnectivityError, isDbLockError, parseDelayRange } from './utils.ts';
import { loadConfig, syncAuthorsToCache, getAuthor, getAuthorById, upsertAuthorById, upsertAuthorSlug, updateAuthorStats, mergeBooksFromAuthorPage, upsertTagBooks, recordAuthorScrapeFailure, clearAuthorScrapeFailure, loadAuthorScrapeFailure, AUTHOR_FAIL_LIMIT, persistShelfPageCount, upsertListTags, upsertListMeta } from './storage.ts';
import type { AuthorStats, AuthorCredit, ListMeta } from './storage.ts';
import { globalListPosition, markListBooksReconciled, reconcileListBooks, upsertListBooks } from './listBooks.ts';
import { parseListPagination } from './listPagination.ts';
import { parseListTitle } from './listPageTitle.ts';
import type { AxiosResponse } from 'axios';

let structuralWarningIssued = false;

// A single-book lookup (scrapeBookByAuthorPage) only reads the author's catalog
// page 1 — that page's contents (all books on it) are cached per authorId so
// later lookups for a different book by the same author skip the network entirely.
const authorPage1Cache = new Map<string, AuthorListBook[]>();

// Author ids that failed with a permanent error (e.g. HTTP 400) earlier in this
// run. A permanent failure won't change seconds later, so every book by the
// same author is skipped instead of re-fetching the same doomed author page.
const failedAuthorPagesRun = new Set<string>();

// A permanent 4xx (but not throttle-class 429, which is transient) means the
// author page will not work on retry — only these count toward the persisted
// three-strikes skip. 202/403/429/5xx/timeouts/redirect loops do not.
//
// This deliberately INCLUDES 400/404/410 (dead author pages). A dead page burns
// a strike like any other permanent failure, so after AUTHOR_FAIL_LIMIT (3) runs
// the author is filtered out of the queue for good and stops costing requests and
// log lines. Permanent retirement was tried via an `authors.page_gone` column and
// reverted: routing dead pages to it recorded NO strike, so nothing was ever
// filtered out and the same authors re-404'd on every run forever.
export function isPermanentAuthorPageFailure(error: any): boolean {
  const status = error?.response?.status;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 429;
}

async function handleStructuralWarning(message: string) {
  if (structuralWarningIssued) {
    console.log(chalk.yellow(`   ⚠️ ${message}`));
    return;
  }
  structuralWarningIssued = true;

  console.log('\n' + chalk.bgRed.white.bold(' 🛑 CRITICAL SITE STRUCTURE WARNING '));
  console.log(chalk.red.bold(`   ${message}`));
  console.log(chalk.yellow('\n   Goodreads may have changed its page format. Continuing may result in incorrect data being cached.'));
  
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question(chalk.cyan.bold('   Press ENTER to continue anyway, or "q" then ENTER to quit: '));
    if (answer.toLowerCase() === 'q') {
      console.log(chalk.red.bold('\n   🛑 Aborting run due to site structure concerns.'));
      process.exit(1);
    }
  } finally {
    rl.close();
  }
}

export interface ListMetadata {
  id: string;
  title: string;
  bookCount: number;
  discoveryPage: number;
  url: string;
}

// Goodreads list/votes markup embeds line breaks and indentation inside title
// and author anchors. Browsers collapse that whitespace when rendering; do the
// same here so extracted text never carries internal whitespace runs.
export function cleanScrapedText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

// The vote line can sit outside the title cell's .greyText.smallText element,
// so read it from the whole list row (same approach as the browser parser).
export function parseListBookVoteMetrics(rowText: string): { votes?: number; score?: number } {
  const votesMatch = rowText.match(/(\d[\d,]*)\s+(?:people|person)\s+voted/i);
  const scoreMatch = rowText.match(/score:\s*(\d[\d,]*)/i);
  const votesNum = votesMatch ? parseInt(votesMatch[1].replace(/,/g, ''), 10) : NaN;
  const scoreNum = scoreMatch ? parseInt(scoreMatch[1].replace(/,/g, ''), 10) : NaN;
  return {
    votes: Number.isFinite(votesNum) ? votesNum : undefined,
    score: Number.isFinite(scoreNum) ? scoreNum : undefined,
  };
}

export interface BookMetadata {
  id: string;
  title: string;
  author: string;
  authorId?: string;
  authorSlug?: string; // e.g. "1077326.J_K_Rowling"
  // Counted row ordinal on this page (1-based), not the displayed td.number.
  position: number;
  reportedRank?: number;
  votes?: number;
  score?: number;
  ratings: string;
  avgRating?: string;
  published: string;
  pages?: string;
  tagCount?: number;
  page?: number;
  requiresAuth?: boolean;
  // Groups all editions of a work under one key (from the book page's
  // /work/editions/ link). Absent on list/shelf/author-page rows.
  workId?: string;
}

// Each list row renders two .bookTitle anchors (cover link + text link), so
// iterating anchors counts every book twice and produces overlapping counted
// positions. Resolve one book per itemscope row and take the first title anchor.
// Browser walks use the same row model (see parseListBooks in listPageParse.ts).
export function parseListBookPage(html: string, page: number): BookMetadata[] {
  // Convenience wrapper for callers that only have HTML. The list walker uses
  // parseListBookRows with its already-loaded DOM so each page is parsed once.
  return parseListBookRows(cheerio.load(html), page);
}

export function parseListBookRows($: cheerio.CheerioAPI, page: number): BookMetadata[] {
  const $votesRows = $('#all_votes tr[itemscope]');
  const $rows = $votesRows.length > 0 ? $votesRows : $('.tableList tr[itemscope]');
  const pageBooks: BookMetadata[] = [];

  $rows.each((_, row) => {
    const $row = $(row);
    const $a = $row.find('.bookTitle').first();
    const title = cleanScrapedText($a.find('span[itemprop="name"]').text()) || cleanScrapedText($a.text());
    const href = $a.attr('href') || '';
    const match = href.match(/\/book\/show\/(\d+)/);
    const id = match ? match[1] : '';
    if (!id) return;

    const parentTd = $a.closest('td');
    const $authorA = parentTd.find('.authorName');
    const author = cleanScrapedText($authorA.text()) || 'Unknown Author';
    const authorHref = $authorA.attr('href') || '';
    const authorMatch = authorHref.match(/\/author\/show\/([^?#\s/]+)/);
    const authorSlug = authorMatch ? authorMatch[1] : undefined;
    const authorId = authorSlug ? authorSlug.split('.')[0] : undefined;

    // Counted row ordinal (1-based) is parse order; td.number is Goodreads'
    // displayed score-based competition rank, which can tie or jump.
    const position = pageBooks.length + 1;
    const rankText = $row.find('td.number').text().trim();
    const rankNum = parseInt(rankText.replace(/,/g, ''), 10);
    const reportedRank = Number.isFinite(rankNum) ? rankNum : undefined;
    const { votes, score } = parseListBookVoteMetrics($row.text());

    const metaLine = parentTd.find('.greyText.smallText').text();
    const staticRatings = metaLine.match(/([\d,]+) rating/);
    let ratings = staticRatings ? staticRatings[1] : '0';
    let avgRating: string | undefined;
    const avgRatingMatch = metaLine.match(/(\d\.\d{2}) avg rating/);
    if (avgRatingMatch) avgRating = avgRatingMatch[1];

    if (ratings === '0') {
      const minirating = parentTd.find('.minirating').text().trim();
      const ratingsMatch = minirating.match(/([\d,]+) rating/);
      if (ratingsMatch) ratings = ratingsMatch[1];
      if (!avgRating) {
        const avgMatch = minirating.match(/(\d\.\d{2}) avg rating/);
        if (avgMatch) avgRating = avgMatch[1];
      }
    }

    // Extract year from Listopia metadata.
    const metaText = metaLine.trim();
    const yearMatch = metaText.match(/(?:published|publication).*?(\d{4})/i) || metaText.match(/\b(?:18|19|20)\d{2}\b/);
    const published = yearMatch ? (yearMatch[1] || yearMatch[0]) : 'Unknown';
    const finalTitle = title || `Unknown Title [ID: ${id}]`;

    pageBooks.push({ id, title: finalTitle, author, authorId, authorSlug, position, reportedRank, votes, score, ratings, avgRating, published, page });
  });

  return pageBooks;
}

// Extract the Goodreads work id from a book page HTML. List/shelf/author
// pages do not carry it, so this only sees what scrapeBookDetails downloads.
export function extractWorkId(html: string): string | undefined {
  if (!html) return undefined;
  return (
    html.match(/work\/editions\/(\d+)/)?.[1] ||
    html.match(/["']workId["']\s*:\s*["']?(\d+)/)?.[1]
  );
}

export const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const TIMEOUT = 30000; // 30 seconds

// --- Discovery page fetching -------------------------------------
// The discovery walker (scrapeAllUserLists) used to run the default 5x30s
// fetchWithRetry loop: a Goodreads page hang meant ~3 minutes of silent dead
// air before a fatal banner — indistinguishable from a hang that a user (or the
// OS) eventually kills. Mirror the list walker's patience instead: a per-attempt
// timeout with a heartbeat line so slow pages stay visible, and ONE patient hang
// retry before aborting with a clear message. GOODREADS_HANG_RETRY_MS is the
// same env var listWalker.ts honors (default 60s).
const DISCOVERY_TIMEOUT_MS = 45_000; // patient, like listWalker's NAV_TIMEOUT_MS
const DISCOVERY_HANG_RETRY_MS = Math.max(1000, parseInt(process.env.GOODREADS_HANG_RETRY_MS ?? '60000', 10) || 60_000);
const DISCOVERY_HEARTBEAT_MS = 15_000;

async function fetchDiscoveryPage(url: string, headers: Record<string, string>, pageNum: number): Promise<AxiosResponse> {
  const call = (): Promise<AxiosResponse> => {
    const start = Date.now();
    let heartbeat: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
      heartbeat = setTimeout(() => {
        console.log(chalk.gray(`      …still waiting on discovery page ${pageNum} (${((Date.now() - start) / 1000).toFixed(0)}s)…`));
        tick();
      }, DISCOVERY_HEARTBEAT_MS);
    };
    tick();
    const fetchP = fetchWithRetry(url, { headers, timeout: DISCOVERY_TIMEOUT_MS }, 2);
    // If the hang-guard timer wins the race the underlying request is left
    // running; swallow its eventual settle so it can't crash the process later.
    fetchP.catch(() => {});
    // The hang-guard MUST be cleared on a normal settle too: an armed timer
    // keeps the Node event loop alive ~45s after the crawl ends, so the run
    // would look finished but the shell wouldn't return until it fired.
    let guard: ReturnType<typeof setTimeout> | undefined;
    const hang = new Promise<AxiosResponse>((_, reject) => {
      guard = setTimeout(() => {
        reject(new Error(`discovery page ${pageNum} hung > ${DISCOVERY_TIMEOUT_MS / 1000}s (Goodreads page hang)`));
      }, DISCOVERY_TIMEOUT_MS);
    });
    return Promise.race<AxiosResponse>([fetchP, hang]).finally(() => {
      if (heartbeat) clearTimeout(heartbeat);
      if (guard) clearTimeout(guard);
    });
  };

  try {
    return await call();
  } catch (error) {
    const msg = String((error as any)?.message || error);
    // Non-hang failures (throttling, redirect loops, 404...) pass through to
    // the walker's fatal banner unchanged — only a hang is worth retrying.
    if (!/hung >|ECONNABORTED|timeout/i.test(msg)) throw error;
    console.log(chalk.yellow(`   ⏳ discovery page ${pageNum} hung or timed out — one patient ${(DISCOVERY_HANG_RETRY_MS / 1000).toFixed(0)}s retry, then aborting...`));
    await new Promise(resolve => setTimeout(resolve, DISCOVERY_HANG_RETRY_MS));
    return await call();
  }
}

export async function scrapeAllUserLists(userId: string): Promise<ListMetadata[]> {
  const configData = await loadConfig();
  let allLists: ListMetadata[] = [];
  let page = 1;
  let hasNext = true;

  while (hasNext) {
    console.log(chalk.cyan.bold(`🌐 Scraping discovery page ${page}...`));
    const url = `https://www.goodreads.com/list/created/${userId}?page=${page}`;
    
    try {
      const headers: any = { 'User-Agent': USER_AGENT };
      if (configData.cookie) headers['Cookie'] = configData.cookie;

      const start = Date.now();
      const response = await fetchDiscoveryPage(url, headers, page);
      const duration = Date.now() - start;
      const bodyLen = typeof response.data === 'string' ? response.data.length : 0;

      console.log(chalk.gray(`   ${httpCallInfo(response.status, bodyLen, duration, ['page', page])}`));

      const $ = cheerio.load(response.data);
      const pageLists: ListMetadata[] = [];

      $('.listTitle').each((_, element) => {
        const $a = $(element);
        const title = cleanScrapedText($a.text());
        const href = $a.attr('href') || '';
        const match = href.match(/\/list\/show\/(\d+)\./);
        const id = match ? match[1] : '';

        if (id) {
          const detailsText = $a.nextAll('.listFullDetails').first().text().trim();
          const countMatch = detailsText.match(/([\d,]+) books/);
          const bookCount = countMatch ? parseInt(countMatch[1].replace(/,/g, ''), 10) : 0;
          const fullUrl = `https://www.goodreads.com${href.split('?')[0]}`;
          pageLists.push({ id, title, bookCount, discoveryPage: page, url: fullUrl });
        }
      });

      allLists = allLists.concat(pageLists);

      const nextBtn = $('.next_page');
      if (nextBtn.length > 0 && !nextBtn.hasClass('disabled') && pageLists.length > 0) {
        page++;
        await delay();
      } else {
        hasNext = false;
      }
    } catch (error) {
      console.error(chalk.red.bold(`   ❌ Fatal error fetching discovery page ${page}:`), (error as any).message);
      throw error;
    }
  }

  return allLists;
}

export async function scrapeTopShelves(page = 1): Promise<string[]> {
  const configData = await loadConfig();
  const url = `https://www.goodreads.com/shelf${page > 1 ? `?page=${page}` : ''}`;
  const headers: any = { 'User-Agent': USER_AGENT };
  if (configData.cookie) headers['Cookie'] = configData.cookie;

  const start = Date.now();
  const response = await fetchWithRetry(url, { headers, timeout: TIMEOUT });
  const $ = cheerio.load(response.data);

  const tags: string[] = [];
  $('a[href*="/shelf/show/"]').each((_, element) => {
    const href = $(element).attr('href') || '';
    const match = href.match(/\/shelf\/show\/([^?#]+)/);
    if (match) {
      const tag = decodeURIComponent(match[1].trim());
      if (tag && !tags.includes(tag)) {
        tags.push(tag);
      }
    }
  });

  console.log(chalk.dim(`   📚 ${httpCallInfo(response.status, String(response.data).length, Date.now() - start, ['shelfList', page])}: ${tags.length} tags on page`));
  return tags;
}

export interface GenreListEntry {
  name: string;      // Goodreads genre shelf name, e.g. "science-fiction"
  memberCount: number; // the "# books" reported next to the genre
}

// Scrape a single page of the genre-shelf list (/genres/list?page=N).
// Each genre is a `div.shelfStat` with a `a[href^="/genres/"]` name link and a
// `div.smallText.greyText` "N books" count.
export function parseGenreListPage($: cheerio.CheerioAPI, html: string): { genres: GenreListEntry[]; hasNext: boolean } {
  const genres: GenreListEntry[] = [];
  $('div.shelfStat').each((_, element) => {
    const link = $(element).find('a[href^="/genres/"]').first();
    const href = link.attr('href') || '';
    const rawName = (href.split('/genres/')[1] || '').split('?')[0].trim();
    if (!rawName) return;
    // Names can be percent-encoded (e.g. "%E6%BC%AB%E7%94%BB" = 漫画); decode.
    let name = decodeURIComponent(rawName);
    try { name = decodeURIComponent(name); } catch { /* already plain */ }
    const countEl = $(element).find('div.smallText.greyText').first().text();
    const countMatch = countEl.match(/([\d,]+)\s*books/);
    const memberCount = countMatch ? parseInt(countMatch[1].replace(/,/g, ''), 10) || 0 : 0;
    genres.push({ name, memberCount });
  });
  const nextBtn = $('.next_page');
  const hasNext = nextBtn.length > 0 && !nextBtn.hasClass('disabled');
  return { genres, hasNext };
}

// Crawl the full /genres/list catalog (about 17 pages, ~100 genres/page).
export async function scrapeGenreList(maxPages = 30): Promise<GenreListEntry[]> {
  const configData = await loadConfig();
  const all: GenreListEntry[] = [];
  const seen = new Set<string>();

  for (let page = 1; page <= maxPages; page++) {
    const url = `https://www.goodreads.com/genres/list?page=${page}`;
    const headers: any = { 'User-Agent': USER_AGENT };
    if (configData.cookie) headers['Cookie'] = configData.cookie;

    const response = await fetchWithRetry(url, { headers, timeout: TIMEOUT });
    const $ = cheerio.load(response.data);
    const { genres, hasNext } = parseGenreListPage($, String(response.data));

    let added = 0;
    for (const g of genres) {
      if (!seen.has(g.name)) {
        seen.add(g.name);
        all.push(g);
        added++;
      }
    }
    console.log(chalk.gray(`   Page ${page}: ${genres.length} genres (${added} new, ${all.length} cumulative).`));

    if (!hasNext) break;
    await delay(2000, 6000);
  }

  return all;
}

/**
 * Extract the page numbers Goodreads itself renders in the shelf pagination
 * footer (e.g. `<a href="/shelf/show/tag?page=21">21</a>`). The last element is
 * the shelf's true final page for a logged-in scrape; an empty array means the
 * footer was absent (logged-out/blocked page), in which case the caller falls
 * back to its maxPages bound.
 */
export function extractShelfPageLinks($: cheerio.CheerioAPI, tag: string): number[] {
  const pages: number[] = [];
  $('a[href*="/shelf/show/' + tag + '?page="]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    const match = href.match(/[?&]page=(\d+)(?:[&#]|$)/);
    if (match) {
      const n = parseInt(match[1], 10);
      if (Number.isFinite(n) && n > 0) pages.push(n);
    }
  });
  return [...new Set(pages)].sort((a, b) => a - b);
}

// A tail read aimed past a shelf that has since SHRUNK (our xref's max position
// is stale, e.g. books were removed from the tag) must not simply bail: the
// shelf's real last page is exactly where new books show up. So fall back to the
// last page the footer admits exists. One shot only — if THAT page is refused
// too, the footers disagree with each other and the caller should bail.
export function reanchorShelfPage(startPage: number, totalPages: number | null, alreadyReanchored: boolean): number | null {
  if (totalPages === null || startPage <= totalPages) return null;
  if (alreadyReanchored || totalPages < 1) return null;
  return totalPages;
}

export async function scrapeShelfBooks(tag: string, minTags = 0, maxPages = 25, startPage = 1, opts?: { skipAuthorSync?: boolean; source?: string }): Promise<BookMetadata[]> {
  const configData = await loadConfig();
  let allBooks: BookMetadata[] = [];
  let thresholdReached = false;
  let lastPageFirstId = '';
  let reanchored = false;
  // Position is 1-based global shelf order. When reading a partial shelf that
  // doesn't start at page 1, assume 50 books per unread preceding page.
  let bookPos = Math.max(0, (startPage - 1) * 50);
  // Follow the pagination links Goodreads renders instead of guessing page
  // URLs: reusing the anchor hrefs keeps the crawl browser-like, and the last
  // advertised page tells us when to stop before hitting the roll-over pages.
  let totalPages: number | null = null;
  let nextHref: string | null = null;

  const shelfPageDelay = async (): Promise<void> => {
    await delay(configData.cookie ? 4000 : 2000, configData.cookie ? 10000 : 5000);
  };

  for (let page = startPage; page <= maxPages; page++) {
    if (thresholdReached) break;
    // Never request a page past the shelf's true last page (short shelves).
    if (totalPages !== null && page > totalPages) break;

    const url = nextHref ?? `https://www.goodreads.com/shelf/show/${tag}?page=${page}`;
    
    try {
      const axiosConfig: any = {
        headers: { 
          'User-Agent': USER_AGENT,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
          'Referer': `https://www.goodreads.com/shelf/show/${tag}${page > 1 ? `?page=${page - 1}` : ''}`
        },
        timeout: TIMEOUT
      };

      if (configData.cookie) {
        axiosConfig.headers['Cookie'] = configData.cookie;
      }

      const pageStart = Date.now();
      const response = await fetchWithRetry(url, axiosConfig);
      const shelfPageCall = httpCallInfo(response.status, String(response.data).length, Date.now() - pageStart, ['tag', `"${tag}"`], 'ok');
      const $ = cheerio.load(response.data);

      // Honor the pagination footer Goodreads actually rendered for this page.
      const footerPages = extractShelfPageLinks($, tag);
      if (footerPages.length > 0) {
        const newTotal = footerPages[footerPages.length - 1];
        totalPages = Math.max(totalPages ?? 0, newTotal);
      }
      const reanchorTo = reanchorShelfPage(startPage, totalPages, reanchored);
      if (reanchorTo !== null) {
        console.log(chalk.yellow(`   ⚠️ Requested scan starts at page ${startPage}, but shelf "${tag}" advertises only ${totalPages} page(s) — re-anchoring the scan to its last page.`));
        reanchored = true;
        bookPos = (reanchorTo - 1) * 50; // positions are page-relative
        page = reanchorTo - 1;           // the loop's page++ lands on reanchorTo
        await shelfPageDelay();
        continue;
      }
      if (totalPages !== null && startPage > totalPages) {
        console.log(chalk.yellow(`   ⚠️ Requested scan starts at page ${startPage}, but shelf "${tag}" only has ${totalPages} page(s). Nothing to scan.`));
        break;
      }
      const nextAnchor = $('a[rel="next"][href]').first();
      let relNext: string | null = nextAnchor.attr('href') ?? null;
      if (relNext) {
        const nextPageMatch = relNext.match(/[?&]page=(\d+)/);
        // Only follow the immediate next page's link; never let a stale/anomalous
        // anchor jump the crawl forward or off the shelf URL.
        if (!nextPageMatch || parseInt(nextPageMatch[1], 10) !== page + 1) relNext = null;
      }
      nextHref = relNext ? (relNext.startsWith('http') ? relNext : `https://www.goodreads.com${relNext}`) : null;

      const pageBooks: BookMetadata[] = [];
      const items = $('.elementList');
      const spanNote = totalPages !== null ? ` · shelf spans ~${totalPages} page${totalPages === 1 ? '' : 's'}` : '';

      if (items.length === 0) {
        console.log(chalk.dim(`   📚 ${shelfPageCall} page=${page}: no books on page${spanNote}`));
        if (page === 1) {
          console.log(chalk.red.bold(`   ⚠️  Shelf "${tag}" returned no books on page 1 — the tag shelf may not exist (check spelling), or the tag/listId arguments may be swapped.`));
        } else {
          console.log(chalk.gray(`   (No more books found on shelf. Stopping at page ${page}.)`));
        }
        break;
      }

      let firstIdOnThisPage = '';
      let parsedThisPage = 0;
      let topTitle = '';
      let topTagCount: number | null = null;
      let bottomTitle = '';
      let bottomTagCount: number | null = null;

      items.each((i, element) => {
        if (thresholdReached) return;

        const $el = $(element);
        const $title = $el.find('.bookTitle');
        const title = cleanScrapedText($title.find('span[itemprop="name"]').text()) || cleanScrapedText($title.text());
        const href = $title.attr('href') || '';
        const match = href.match(/\/book\/show\/(\d+)/);
        const id = match ? match[1] : '';

        if (id) {
          if (i === 0) firstIdOnThisPage = id;

          const $authorA = $el.find('.authorName');
          const author = cleanScrapedText($authorA.text()) || 'Unknown Author';
          const authorHref = $authorA.attr('href') || '';
          const authorMatch = authorHref.match(/\/author\/show\/([^?#\s/]+)/);
          const authorSlug = authorMatch ? authorMatch[1] : undefined;
          const authorId = authorSlug ? authorSlug.split('.')[0] : undefined;

          const metaText = $el.find('.greyText.smallText').text().trim();
          
          const ratingsMatch = metaText.match(/([\d,]+) rating/);
          const ratings = ratingsMatch ? ratingsMatch[1] : '0';

// mjf 
//console.log(`metaText=${metaText}`);

// list         const avgRatingMatch = metaText.match(/(\d\.\d{2}) avg rating/);
//          const avgRating = avgRatingMatch ? avgRatingMatch[1] : undefined;

// tag const avgRatingMatch = metaText.match(/avg rating (\d\.\d{2})/);
// const avgRating = avgRatingMatch ? avgRatingMatch[1] : undefined;

//const regexRating = /(?:avg rating (\d\.\d{2}))|(?:(\d\.\d{2}) avg rating)/;
//const avgRating = match ? (regexRating[1] || regexRating[2]) : undefined;

// Matches a decimal number that is either right after or right before "avg rating"
const regexRating = /(?:avg rating\s+(\d\.\d{2}))|(?:(\d\.\d{2})\s+avg rating)/;
const match = metaText.match(regexRating);

// Still requires the OR check because of the two capture groups
const avgRating = match ? (match[1] || match[2]) : undefined;

          const yearMatch = metaText.match(/(?:published|publication).*?(\d{4})/i) || metaText.match(/\b(?:18|19|20)\d{2}\b/);
          const published = yearMatch ? (yearMatch[1] || yearMatch[0]) : 'Unknown';

          const fullText = $el.text().replace(/\s+/g, ' ');
          const tagMatch = fullText.match(/shelved ([\d,]+) times?/i);
          const tagCount = tagMatch ? parseInt(tagMatch[1].replace(/,/g, ''), 10) : null;

          if (minTags > 0 && tagCount !== null && tagCount < minTags) {
            console.log(chalk.yellow.bold(`   🛑 Threshold reached at book "${title}": ${tagCount} tags < ${minTags}.`));
            thresholdReached = true;
            return;
          }

          if (parsedThisPage === 0) {
            topTitle = title;
            topTagCount = tagCount;
          }
          bottomTitle = title;
          bottomTagCount = tagCount;
          parsedThisPage++;
          bookPos++;
          pageBooks.push({ id, title, author, authorId, authorSlug, position: bookPos, ratings, avgRating, published, tagCount: tagCount ?? 0 });
        }
      });

      // A `.elementList` row is not always a book (ad/"read more" chrome), so
      // report the parsed book count next to the raw row count.
      console.log(chalk.dim(`   📚 ${shelfPageCall} page=${page}: ${parsedThisPage} book(s) from ${items.length} shelf row(s)${spanNote}`));
      if (topTitle) console.log(chalk.gray(`      [Top] "${topTitle.substring(0, 30)}..." has ${topTagCount ?? '??'} tags.`));
      if (bottomTitle) console.log(chalk.gray(`      [Bottom] "${bottomTitle.substring(0, 30)}..." has ${bottomTagCount ?? '??'} tags.`));

      if (page > 1 && firstIdOnThisPage === lastPageFirstId) {
        console.log(chalk.red.bold(`   ⚠️ Warning: Goodreads is returning Page 1 content for Page ${page}.`));
        console.log(chalk.red.bold(`   (Ensure your config.json cookie is fresh and valid.)`));
        break;
      }
      lastPageFirstId = firstIdOnThisPage;

      allBooks = allBooks.concat(pageBooks);

      // Short shelf: stop at the last page Goodreads advertises instead of
      // crawling the roll-over pages. (There is no delay or further fetch.)
      if (totalPages !== null && page >= totalPages) {
        if (totalPages < maxPages) {
          console.log(chalk.gray(`   (Shelf "${tag}" has only ${totalPages} real page${totalPages === 1 ? '' : 's'} — stopping instead of crawling to page ${maxPages}.)`));
        }
        break;
      }

      if (!thresholdReached && page < maxPages) {
        await shelfPageDelay();
      }
    } catch (error) {
      console.error(chalk.red.bold(`   ❌ Error fetching shelf page ${page}:`), (error as any).message);
      // A connectivity failure (DNS, connection refused/reset, timeouts) means
      // the whole network path is down — continuing would only produce more
      // empty shelves. Propagate so the harness can abort instead of treating
      // this as a legitimately empty shelf.
      if (isConnectivityError(error)) {
        throw error;
      }
      break;
    }
  }

  // Deduplicate by ID
  const uniqueBooks: BookMetadata[] = [];
  const seenIds = new Set<string>();
  for (const book of allBooks) {
    if (!seenIds.has(book.id)) {
      uniqueBooks.push(book);
      seenIds.add(book.id);
    }
  }

  // Record each book's position on this tag shelf so future lookups can
  // resolve tag memberships without re-reading Goodreads. Upsert by (tag, book)
  // refreshes position/timestamp on re-read; position is intentionally not part
  // of the key so a given position can hold different books over time.
  try {
    upsertTagBooks(tag, uniqueBooks.map(b => ({ id: b.id, position: b.position, shelved: b.tagCount })));
  } catch (error) {
    // Ignore tag-membership persistence errors in scraper
  }

  // Persist the shelf's real last page (from its pagination footer) so future
  // runs know the actual page count instead of trusting maxPages/estimates.
  if (totalPages !== null) {
    try {
      persistShelfPageCount(tag, totalPages);
    } catch (error) {
      // Ignore page-count persistence errors in scraper
    }
  }

  // Automatically sync authors to cache
  if (!opts?.skipAuthorSync) {
    try {
      // Empty run-scoped memo: syncAuthorsToCache does one indexed primary-key
      // lookup per author on a miss, so there is no reason to materialize the
      // whole ~960k-row authors table first (loadAuthorCache = ~1.3s + 390MB).
      await syncAuthorsToCache(uniqueBooks, {}, opts?.source ?? 'tag_shelf');
    } catch (error) {
      // Ignore cache sync errors in scraper
    }
  }

  return uniqueBooks;
}

// The "Tags:" block in a list's right-hand stacked sidebar. Goodreads renders
// each tag as `<a class="actionLinkLite" href="/list/show_tag/<tag>">`.
//
// The block is repeated on EVERY page of a list (verified live: pages 1 and 2 of
// list/show/35080 serve a byte-identical tag set), so this is cheap to run per
// page — the caller parses on each read and persists once, on page 1.
//
// Pure + unit-testable: takes the loaded page, returns the tag names in document
// order with blanks/duplicates dropped.
export function parseListTags($: cheerio.CheerioAPI): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  $('a.actionLinkLite[href*="/list/show_tag/"]').each((_, el) => {
    const $a = $(el);
    const href = $a.attr('href') || '';
    // Prefer the slug in the URL: it is the canonical, already-normalized form
    // ("1000000", "goodreads-statistics"). The anchor text is a display string
    // and can carry different casing or spacing.
    const match = href.match(/\/list\/show_tag\/([^?#]+)/);
    if (!match) return;
    const slug = decodeURIComponent(match[1]).trim().replace(/\s+/g, '-').toLowerCase();
    if (!slug || seen.has(slug)) return;
    seen.add(slug);
    tags.push(slug);
  });
  return tags;
}

// "May 1st, 2013" -> "2013-05-01". The ordinal suffix is optional, and so is
// the year: Goodreads omits it for lists created in the CURRENT calendar year
// ("list created January 17th by …"), so a missing year means the year of the
// read. Callers keep the raw text so a wrong assumption can be audited later.
function ordinalMonthDateToIso(raw: string, now: Date): string | undefined {
  const m = raw.match(/([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})?/i);
  if (!m) return undefined;
  const month = new Date(`${m[1]} 1, 2000`).getMonth();
  const day = parseInt(m[2], 10);
  const year = m[3] ? parseInt(m[3], 10) : now.getFullYear();
  if (Number.isNaN(month) || day < 1 || day > 31) return undefined;
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// The right-hand list sidebar repeats on every page and holds the header meta:
//   <div class="stacked">
//     <div>1,137 books · 164 voters · list created May 1st, 2013
//          by <a href="/user/show/970632-mitchell-friedman">Mitchell Friedman</a> (votes) .</div>
//     <div>Tags: …</div>
//   </div>
//   <span class="likeItContainer"><span class="likesCount">80 likes</span> …</span>
//
// Pure + unit-testable. Missing pieces are simply omitted (never fabricated), so
// a layout change yields a partial object rather than wrong data.
export function parseListMeta($: cheerio.CheerioAPI, now = new Date()): ListMeta {
  const meta: ListMeta = {};

  // The meta line is the sidebar div that carries the book count (the next
  // sibling is the Tags block).
  const $meta = $('.stacked > div')
    .filter((_, el) => /[\d,]\s*books?\b/i.test($(el).text()))
    .first();
  const text = cleanScrapedText($meta.text());

  const books = text.match(/([\d,]+)\s+books?\b/i);
  if (books) meta.numBooks = parseInt(books[1].replace(/,/g, ''), 10);

  const voters = text.match(/([\d,]+)\s+voters?\b/i);
  if (voters) meta.numVoters = parseInt(voters[1].replace(/,/g, ''), 10);

  const created = text.match(/list created\s+([A-Za-z]+\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s*\d{4})?)/i);
  if (created) {
    meta.createdAtRaw = created[1];
    const iso = ordinalMonthDateToIso(created[1], now);
    if (iso) meta.createdAt = iso;
  }

  const $creator = $meta.find('a[href*="/user/show/"]').first();
  if ($creator.length) {
    const name = cleanScrapedText($creator.text());
    if (name) meta.creatorName = name;
    const href = $creator.attr('href') || '';
    const match = href.match(/\/user\/show\/([^/?#]+)/);
    if (match) meta.creatorId = match[1].split('-')[0] || match[1];
  } else {
    // A deleted creator has no /user/show/ link; the meta line still names them
    // as plain text ("list created <date> by deleted user.").
    const by = text.match(/\bby\s+(.+?)\s*(?:\(votes\))?\s*\.?\s*$/i);
    if (by) {
      const name = cleanScrapedText(by[1].replace(/\(votes\)/i, '')).trim();
      if (name) meta.creatorName = name;
    }
  }

  // A list with zero likes renders only the "Like" button (no likesCount span),
  // so an empty like container means 0, not unknown.
  const $like = $('.likeItContainer').first();
  if ($like.length) {
    const likes = $like.find('.likesCount').text().match(/([\d,]+)\s+likes?\b/i);
    meta.numLikes = likes ? parseInt(likes[1].replace(/,/g, ''), 10) : 0;
  }

  // Goodreads marks some lists as static ("This is a static list."); they often
  // have no voter/like sidebar metadata, so we record the flag explicitly.
  if (/This is a static list\.?/i.test($.root().text())) {
    meta.isStatic = true;
  }

  return meta;
}

export type ListCompletionReason = 'natural' | 'site-cap' | 'user-cap' | 'empty-page' | 'repeat-page' | 'error';

export interface ScrapeListBooksResult {
  books: BookMetadata[];
  // Human-readable title from page 1's <title>, for caller logs.
  listName?: string;
  pagesRead: number;
  // Legacy flag: kept for list_scrapes compatibility. It is also set on empty
  // and repeated pages, so list_books reconciliation must use reconcileEligible.
  completed: boolean;
  completionReason: ListCompletionReason;
  reconcileEligible: boolean;
  lastStatus?: number;
  error?: unknown;
}

export interface ScrapeListBooksOptions {
  // Replaces the default inter-page delay. Backfills pass a conservative,
  // configurable wait; existing callers keep the historical delay() behavior.
  waitBetweenPages?: () => Promise<void>;
}

// Goodreads exposes only the first 100 pages of any list, whatever the declared
// book count says. A walk that stops here can still reconcile the reachable span.
const GOODREADS_LIST_PAGE_CAP = 100;

// Log-only breakdown for slow backfill runs. Timings are accumulated per list
// and printed on the existing summary line; they do not affect pacing/retries.
const fmtTiming = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

export async function scrapeListBooks(listId: string, maxPages = Infinity, source = 'list_page'): Promise<BookMetadata[]> {
  return (await scrapeListBooksDetailed(listId, maxPages, source)).books;
}

export async function scrapeListBooksDetailed(
  listId: string,
  maxPages = Infinity,
  source = 'list_page',
  options: ScrapeListBooksOptions = {},
): Promise<ScrapeListBooksResult> {
  const configData = await loadConfig();
  // One stable observation timestamp for the whole walk: rows seen in this
  // pass are never eligible for reconciliation against their own walk start.
  const walkStartedAt = new Date().toISOString();
  let allBooks: BookMetadata[] = [];
  let page = 1;
  let hasNext = true;
  let lastPageFirstId = '';
  let completed = false;
  let completionReason: ListCompletionReason = 'error';
  let reconcileEligible = false;
  let lastStatus: number | undefined;
  let caughtError: unknown;
  let listName: string | undefined;
  const timings = { fetch: 0, parse: 0, persist: 0, wait: 0 };

  // Observation only: fetchWithRetry still owns every retry/backoff decision.
  const logFetchFailure: NonNullable<Parameters<typeof fetchWithRetry>[3]> = (error, attempt, willRetry) => {
    const err = error as any;
    const status = err?.response?.status ?? err?.status;
    const code = err?.code ? String(err.code) : undefined;
    const rawMessage = err?.message ? String(err.message) : String(error);
    const message = rawMessage.slice(0, 160);
    const detail = [
      status === undefined ? undefined : `http=${status}`,
      code ? `code=${code}` : undefined,
      message ? `err=${message}` : undefined,
    ].filter(Boolean).join(' ');
    const line = `   ${willRetry ? '↻ retry' : '✗ giving up'} list=${listId} page=${page} attempt=${attempt + 1} ${detail} willRetry=${willRetry}`;
    if (willRetry) console.log(chalk.yellow(line));
    else console.log(chalk.red(line));
  };

  while (hasNext) {
    // Accept either a numeric/named list id ("4893", "1.Best_Books_Ever")
    // or a full path under /list/ ("best_of_year/2021").
    const listPath = listId.includes('/') ? listId : `show/${listId}`;
    const url = `https://www.goodreads.com/list/${listPath}?page=${page}`;
    
    try {
      const headers: any = { 'User-Agent': USER_AGENT };
      if (configData.cookie) headers['Cookie'] = configData.cookie;

      const start = Date.now();
      const response = await fetchWithRetry(url, {
        headers,
        timeout: TIMEOUT
      }, undefined, logFetchFailure);
      const duration = Date.now() - start;
      timings.fetch += duration;
      const bodyLen = typeof response.data === 'string' ? response.data.length : 0;
      lastStatus = response.status;

      console.log(chalk.gray(`   ${httpCallInfo(response.status, bodyLen, duration, ['listId', listId])} page=${page}`));

      const parseStart = Date.now();
      const $ = cheerio.load(response.data);

      // List tags repeat identically on every page, so persist exactly once —
      // on the first page of the read. Still parsed on every page so a caller
      // inspecting a later page sees the list's tags.
      const listTags = parseListTags($);
      timings.parse += Date.now() - parseStart;
      if (page === 1 && listTags.length > 0) {
        const persistStart = Date.now();
        try {
          upsertListTags(listId, listTags);
        } catch (error) {
          // Never fail a crawl over the optional tag record.
          console.log(chalk.gray(`   (could not persist list tags for ${listId}: ${(error as any)?.message})`));
        } finally {
          timings.persist += Date.now() - persistStart;
        }
      }

      // Header metadata repeats on every page too. Record it on page 1 of every
      // read — including a partial/capped crawl — so it is not gated on the
      // list_scrapes "completed crawl" ledger.
      if (page === 1) {
        const metaParseStart = Date.now();
        const pageTitle = parseListTitle(response.data);
        if (pageTitle !== 'Unknown List') listName = pageTitle;
        const listMeta = parseListMeta($);
        timings.parse += Date.now() - metaParseStart;

        const persistStart = Date.now();
        try {
          upsertListMeta(listId, listMeta);
        } catch (error) {
          console.log(chalk.gray(`   (could not persist list meta for ${listId}: ${(error as any)?.message})`));
        } finally {
          timings.persist += Date.now() - persistStart;
        }
      }

      // Try to show total page count on first page
      if (page === 1) {
        // Look for "Page X of Y" or similar pagination text
        const pageCountParseStart = Date.now();
        const pageText = $('.pagination a, .pagination span, .listPager').text();
        const totalPagesMatch = pageText.match(/of\s+(\d+)/);
        timings.parse += Date.now() - pageCountParseStart;
        if (totalPagesMatch) {
          console.log(chalk.gray(`   (${totalPagesMatch[1]} pages total)`));
        }
      }

      const booksParseStart = Date.now();
      const pageBooks = parseListBookRows($, page);
      timings.parse += Date.now() - booksParseStart;

      // Record membership for EVERY parsed row before dedupe/skip/author-sync.
      // Skipped-but-present books must never later look absent during
      // reconciliation. Page-local positions are globalized here.
      const membershipStart = Date.now();
      upsertListBooks(pageBooks.map((book) => ({
        listId,
        bookId: book.id,
        seenAt: walkStartedAt,
        votes: book.votes,
        score: book.score,
        position: globalListPosition(page, book.position),
        reportedRank: book.reportedRank,
      })));
      timings.persist += Date.now() - membershipStart;

      if (pageBooks.length === 0) {
        completed = true;
        completionReason = 'empty-page';
        reconcileEligible = false;
        hasNext = false;
        break;
      }

      const firstIdOnThisPage = pageBooks[0].id;
      if (page > 1 && firstIdOnThisPage === lastPageFirstId) {
        console.log(chalk.red.bold(`   ⚠️ Warning: Goodreads is returning Page 1 content for Page ${page}.`));
        completed = true;
        completionReason = 'repeat-page';
        reconcileEligible = false;
        hasNext = false;
        break;
      }
      lastPageFirstId = firstIdOnThisPage;

      allBooks = allBooks.concat(pageBooks);

      // Use the same real-anchor rule as the browser walker. A decorative
      // .next_page span/label on a one-page list must not trigger a phantom
      // page 2 that later looks like an untrustworthy empty page.
      const paginationParseStart = Date.now();
      const pagination = parseListPagination(response.data);
      timings.parse += Date.now() - paginationParseStart;
      if (pagination.hasNextPage) {
        if (page >= GOODREADS_LIST_PAGE_CAP) {
          // Goodreads hides deeper pages regardless of the declared book count.
          // This is the reachable-span end, not a user budget.
          hasNext = false;
          completionReason = 'site-cap';
          reconcileEligible = true;
        } else if (maxPages !== Infinity && page >= maxPages) {
          hasNext = false;
          completionReason = 'user-cap';
          reconcileEligible = false;
        } else {
          page++;
          const waitStart = Date.now();
          await (options.waitBetweenPages ?? delay)();
          timings.wait += Date.now() - waitStart;
        }
      } else {
        completed = true;
        // A list ending exactly at page 100 is capped too, so callers can stamp
        // reachable_capped even when there is no disabled next link to inspect.
        completionReason = page >= GOODREADS_LIST_PAGE_CAP ? 'site-cap' : 'natural';
        reconcileEligible = true;
        hasNext = false;
      }
    } catch (error) {
      caughtError = error;
      const status = (error as any)?.response?.status;
      if (typeof status === 'number') lastStatus = status;
      console.error(chalk.red.bold(`   ❌ Non-fatal error fetching list ${listId} page ${page}:`), (error as any).message);
      if (page === 1 && (status === 404 || status === 410)) {
        console.log(chalk.yellow(`   ⚠️  List "${listId}" doesn't exist (HTTP ${status}) — is that a real list id, and in the right position? Expects <tag> <listId>, e.g. "space-opera 78971".`));
      }
      break;
    }
  }

  // Deduplicate by ID
  const uniqueBooks: BookMetadata[] = [];
  const seenIds = new Set<string>();
  for (const book of allBooks) {
    if (!seenIds.has(book.id)) {
      uniqueBooks.push(book);
      seenIds.add(book.id);
    }
  }

  // Reconcile only on a natural end or Goodreads' 100-page cap. Empty/repeated
  // pages, user budgets, and errors are ambiguous and leave gone_at untouched;
  // reconcileEligible is the single source of truth.
  const finalPersistStart = Date.now();
  if (reconcileEligible) {
    reconcileListBooks(listId, { now: walkStartedAt, walkStartedAt });
    markListBooksReconciled(listId, {
      at: walkStartedAt,
      reachableCapped: completionReason === 'site-cap',
    });
  }

  // Automatically sync authors to cache
  try {
    // Empty run-scoped memo — see the same note in scrapeShelfBooks: a miss is
    // resolved by one indexed PK lookup, not a full-table load.
    syncAuthorsToCache(uniqueBooks, {}, source);
  } catch (error) {
    // Ignore cache sync errors in scraper
  }
  timings.persist += Date.now() - finalPersistStart;

  console.log(chalk.gray(`   ✅ List ${listId}: ${uniqueBooks.length} unique books across ${page} page${page === 1 ? '' : 's'}. fetch=${fmtTiming(timings.fetch)} parse=${fmtTiming(timings.parse)} db=${fmtTiming(timings.persist)} wait=${fmtTiming(timings.wait)}`));

  return {
    books: uniqueBooks,
    listName,
    pagesRead: page,
    completed,
    completionReason,
    reconcileEligible,
    lastStatus,
    error: caughtError,
  };
}

export interface TagListEntry {
  id: string;
  slug: string;
  url: string;
  // Which Listopia by-tag directory page this list was enumerated on and its
  // 1-based position within that page (set by scrapeListsByTag). Lets walkers
  // report "tag page 3 · list 17/100" progress instead of a single flat index.
  page?: number;
  pagePos?: number;
  pageTotal?: number;
}

// Parse one page of the Listopia by-tag index (e.g. https://www.goodreads.com/list/tag/2024).
// Lists are linked as /list/show/<id>.<slug>; pagination is a bare .next_page
// chain (same pattern as list/show pages), so the function returns the next
// page number (or null on the last page) rather than a full page footer.
// Pure + unit-testable.
export function parseTagListPage($: cheerio.CheerioAPI, tag: string): { lists: TagListEntry[]; nextPage: number | null } {
  const lists: TagListEntry[] = [];
  const seen = new Set<string>();

  $('a[href*="/list/show/"]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const match = href.match(/\/list\/show\/([^?#]+)/);
    if (!match) return;
    let segment = decodeURIComponent(match[1]);
    try { segment = decodeURIComponent(segment); } catch { /* already plain */ }
    const idMatch = segment.match(/^(\d+)/);
    if (!idMatch || seen.has(idMatch[1])) return;
    seen.add(idMatch[1]);
    lists.push({
      id: idMatch[1],
      slug: segment.slice(idMatch[1].length).replace(/^\./, ''),
      url: href.split('?')[0],
    });
  });

  let nextPage: number | null = null;
  const nextAnchor = $('a.next_page[href]').first();
  const nextHref = nextAnchor.attr('href') || '';
  const nextMatch = nextHref.match(/[?&]page=(\d+)/);
  if (nextMatch && !nextAnchor.hasClass('disabled')) {
    const n = parseInt(nextMatch[1], 10);
    if (Number.isFinite(n) && n > 0) nextPage = n;
  }
  return { lists, nextPage };
}

export interface ListsByTagOptions {
  startPage?: number;
  maxPages?: number;
}

// Walk the Listopia by-tag index, following the pagination links until the
// last real page ("process all the lists paged at the bottom" by default).
// Dedupes lists by id across pages. Adds politeness delays between pages.
export async function scrapeListsByTag(tag: string, options: ListsByTagOptions = {}): Promise<TagListEntry[]> {
  const configData = await loadConfig();
  const startPage = options.startPage ?? 1;
  const maxPages = options.maxPages ?? Infinity;
  const all: TagListEntry[] = [];
  const seenIds = new Set<string>();
  let page = startPage;

  for (;;) {
    if (page > maxPages) break;
    const url = `https://www.goodreads.com/list/tag/${encodeURIComponent(tag)}${page === 1 ? '' : `?page=${page}`}`;
    const headers: any = { 'User-Agent': USER_AGENT };
    if (configData.cookie) headers['Cookie'] = configData.cookie;

    try {
      const start = Date.now();
      const response = await fetchWithRetry(url, { headers, timeout: TIMEOUT });
      const $ = cheerio.load(response.data);
      const parsed = parseTagListPage($, tag);
      let added = 0;
      const pageTotal = parsed.lists.length;
      parsed.lists.forEach((l, idx) => {
        if (!seenIds.has(l.id)) {
          seenIds.add(l.id);
          all.push({ ...l, page, pagePos: idx + 1, pageTotal });
          added++;
        }
      });
      console.log(chalk.cyan.bold(`🔖 ${httpCallInfo(response.status, String(response.data).length, Date.now() - start, ['tag', tag])} page=${page}: ${parsed.lists.length} lists (${added} new)${parsed.nextPage !== null ? ` · next → page ${parsed.nextPage}` : ' · last page'}. Cumulative: ${all.length} unique lists.`));

      if (parsed.nextPage === null || (maxPages !== Infinity && page >= maxPages)) break;
      page = parsed.nextPage;
      await delay(1500, 5000);
    } catch (error) {
      if (isConnectivityError(error)) throw error;
      console.error(chalk.red.bold(`   ❌ Error fetching tag index page ${page}:`), (error as any).message);
      break;
    }
  }

  return all;
}

export interface PopularListsPageOptions {
  page?: number;
}

// Scrape ONE page of the Listopia popular-lists directory
// (https://www.goodreads.com/list/popular_lists?page=N&ref=ls_pl_seeall),
// returning the lists on that page plus the next directory page number (or
// null on the last page). Unlike scrapeListsByTag this reads a SINGLE page —
// the caller (runListPopularWalker) drives pagination itself so it can
// interleave enumeration with per-list crawling instead of reading all ~100
// directory pages up front. The directory uses the same .tableList markup as
// the by-tag index, so parsing reuses parseTagListPage.
export async function scrapePopularListsPage(page = 1): Promise<{ lists: TagListEntry[]; nextPage: number | null }> {
  const configData = await loadConfig();
  const baseUrl = 'https://www.goodreads.com/list/popular_lists';
  const url = `${baseUrl}?page=${page}&ref=ls_pl_seeall`;

  try {
    const headers: any = { 'User-Agent': USER_AGENT };
    if (configData.cookie) headers['Cookie'] = configData.cookie;

    const start = Date.now();
    const response = await fetchWithRetry(url, { headers, timeout: TIMEOUT });
    const $ = cheerio.load(response.data);
    const parsed = parseTagListPage($, 'popular');
    console.log(chalk.cyan.bold(`🔖 ${httpCallInfo(response.status, String(response.data).length, Date.now() - start, ['popular', page])} page=${page}: ${parsed.lists.length} lists${parsed.nextPage !== null ? ` · next → page ${parsed.nextPage}` : ' · last page'}`));
    return parsed;
  } catch (error) {
    if (isConnectivityError(error)) throw error;
    console.error(chalk.red.bold(`   ❌ Error fetching popular-lists directory page ${page}:`), (error as any).message);
    return { lists: [], nextPage: page + 1 };
  }
}

export interface UserVoteEntry {
  position: number;
  bookId: string;
  title: string;
  author: string;
  authorSlug?: string;
  authorId?: string;
}

// Scrapes a Listopia "user votes" page, e.g.
//   https://www.goodreads.com/list/user_vote/10400982
// Accepts either the trailing id or the full URL. The page renders the same
// .tableList markup as list/show pages, so the parsing mirrors scrapeListBooks.
export async function scrapeUserVoteBooks(userVoteRef: string): Promise<UserVoteEntry[]> {
  const configData = await loadConfig();
  const baseUrl = /^\d+$/.test(userVoteRef)
    ? `https://www.goodreads.com/list/user_vote/${userVoteRef}`
    : userVoteRef;

  const allVotes: UserVoteEntry[] = [];
  let page = 1;
  let hasNext = true;

  while (hasNext) {
    const url = page === 1 ? baseUrl : `${baseUrl}?page=${page}`;

    try {
      const headers: any = { 'User-Agent': USER_AGENT };
      if (configData.cookie) headers['Cookie'] = configData.cookie;

      const start = Date.now();
      const response = await fetchWithRetry(url, {
        headers,
        timeout: TIMEOUT
      });
      const duration = Date.now() - start;
      const bodyLen = typeof response.data === 'string' ? response.data.length : 0;

      console.log(chalk.gray(`   ${httpCallInfo(response.status, bodyLen, duration, ['page', page])}`));

      const $ = cheerio.load(response.data);
      const pageVotes: UserVoteEntry[] = [];

      $('.tableList tr').each((_, row) => {
        const $row = $(row);
        const $a = $row.find('.bookTitle').first();
        if ($a.length === 0) return;

        const title = cleanScrapedText($a.find('span[itemprop="name"]').text()) || cleanScrapedText($a.text());
        const hrefMatch = ($a.attr('href') || '').match(/\/book\/show\/(\d+)/);
        const bookId = hrefMatch ? hrefMatch[1] : '';
        if (!bookId) return;

        const $authorA = $row.find('.authorName').first();
        const author = cleanScrapedText($authorA.text()) || 'Unknown Author';
        const authorSlug = ($authorA.attr('href') || '').match(/\/author\/show\/([^?#\s/]+)/)?.[1];
        const authorId = authorSlug ? authorSlug.split('.')[0] : undefined;

        const position = parseInt($row.find('td.number').text().trim(), 10) || 0;

        pageVotes.push({ position, bookId, title, author, authorSlug, authorId });
      });

      if (pageVotes.length === 0) break;
      allVotes.push(...pageVotes);

      const nextBtn = $('.next_page');
      if (nextBtn.length > 0 && !nextBtn.hasClass('disabled')) {
        page++;
        await delay();
      } else {
        hasNext = false;
      }
    } catch (error) {
      console.error(chalk.red.bold(`   ❌ Error fetching user votes page ${page}:`), (error as any).message);
      throw error;
    }
  }

  // Deduplicate by book id, keeping the lowest position seen
  const byBookId = new Map<string, UserVoteEntry>();
  for (const vote of allVotes) {
    const existing = byBookId.get(vote.bookId);
    if (!existing || vote.position < existing.position) {
      byBookId.set(vote.bookId, vote);
    }
  }
  return [...byBookId.values()].sort((a, b) => a.position - b.position);
}

export async function scrapeListDescription(listId: string): Promise<string> {
  const configData = await loadConfig();
  const url = `https://www.goodreads.com/list/show/${listId}`;
  try {
    const headers: any = { 'User-Agent': USER_AGENT };
    if (configData.cookie) headers['Cookie'] = configData.cookie;

    const response = await fetchWithRetry(url, {
      headers,
      timeout: TIMEOUT
    });
    const $ = cheerio.load(response.data);
    return $('.listDescription').html() || $('.u-paddingBottomMedium.mediumText').html() || '';
  } catch (error) {
    console.error(chalk.yellow(`   ⚠️ List description fetch failed: ${(error as any).code || (error as any).message || error}`));
    return '';
  }
}
export async function scrapeTagCount(bookId: string, tag: string): Promise<number> {
  const configData = await loadConfig();
  const url = `https://www.goodreads.com/work/shelves/${bookId}`;
  try {
    const headers: any = { 'User-Agent': USER_AGENT };
    if (configData.cookie) headers['Cookie'] = configData.cookie;

    const response = await fetchWithRetry(url, {
      headers,
      timeout: TIMEOUT
    });
    const $ = cheerio.load(response.data);
    

    let count = 0;
    $('.shelfStat').each((_, el) => {
      const shelfName = $(el).find('.actionLinkLite').text().trim();
      if (shelfName.toLowerCase() === tag.toLowerCase()) {
        const countText = $(el).find('a.smallText').text().trim();
        const match = countText.match(/([\d,]+)/);
        if (match) {
          count = parseInt(match[1].replace(/,/g, ''), 10);
        }
      }
    });
    return count;
  } catch (error) {
    console.error(chalk.yellow(`   ⚠️ Shelf count fetch failed for book ${bookId}: ${(error as any).code || (error as any).message || error}`));
    return 0;
  }
}

export interface WorkShelfEntry {
  tag: string;      // normalized (lowercase, trimmed)
  shelved: number;
}

export async function scrapeWorkShelves(bookId: string): Promise<WorkShelfEntry[]> {
  const configData = await loadConfig();
  const url = `https://www.goodreads.com/work/shelves/${bookId}`;
  try {
    const headers: any = { 'User-Agent': USER_AGENT };
    if (configData.cookie) headers['Cookie'] = configData.cookie;

    const response = await fetchWithRetry(url, {
      headers,
      timeout: TIMEOUT
    });
    const $ = cheerio.load(response.data);

    const entries: WorkShelfEntry[] = [];
    $('.shelfStat').each((_, el) => {
      const shelfName = $(el).find('.actionLinkLite').text().trim();
      if (!shelfName) return;
      const countText = $(el).find('a.smallText').text().trim();
      const match = countText.match(/([\d,]+)/);
      const shelved = match ? parseInt(match[1].replace(/,/g, ''), 10) : 0;
      // Normalize: lowercase, collapse whitespace
      const tag = shelfName.toLowerCase().replace(/\s+/g, ' ').trim();
      if (!tag) return;
      entries.push({ tag, shelved });
    });
    return entries;
  } catch (error) {
    console.error(chalk.yellow(`   ⚠️ Work shelves fetch failed for book ${bookId}: ${(error as any).code || (error as any).message || error}`));
    return [];
  }
}

export interface WorkShelvesSafeResult {
  ok: boolean;
  protected: boolean;
  entries: WorkShelfEntry[];
}

export async function scrapeWorkShelvesSafe(bookId: string): Promise<WorkShelvesSafeResult> {
  const configData = await loadConfig();
  const url = `https://www.goodreads.com/work/shelves/${bookId}`;
  const start = Date.now();
  try {
    const headers: any = { 'User-Agent': USER_AGENT };
    if (configData.cookie) headers['Cookie'] = configData.cookie;

    const response = await fetchWithRetry(url, {
      headers,
      timeout: TIMEOUT
    });
    const durationMs = Date.now() - start;
    const bodyLen = typeof response.data === 'string' ? response.data.length : Buffer.byteLength(JSON.stringify(response.data) || '');

    // Check for protection/throttling
    if (response.status === 403 || response.status === 429) {
      console.log(chalk.gray(`     [work/shelves] ${response.status} in ${durationMs}ms, ${bodyLen} bytes`));
      return { ok: false, protected: true, entries: [] };
    }
    if (response.status === 202) {
      const body = String(response.data || '');
      console.log(chalk.gray(`     [work/shelves] 202 in ${durationMs}ms, ${body.length} bytes`));
      if (body.length < 1000) {
        return { ok: false, protected: true, entries: [] };
      }
    }

    const body = String(response.data || '');
    const bodyLower = body.toLowerCase();
    // Detect challenge/captcha
    if (bodyLower.includes('captcha') || bodyLower.includes('cf-challenge') ||
        bodyLower.includes('cloudflare') || bodyLower.includes('checking your browser') ||
        bodyLower.includes('verify you are human') || bodyLower.includes('ray id')) {
      console.log(chalk.gray(`     [work/shelves] challenge-like in ${durationMs}ms, ${body.length} bytes`));
      return { ok: false, protected: true, entries: [] };
    }

    const $ = cheerio.load(response.data);
    const entries: WorkShelfEntry[] = [];
    $('.shelfStat').each((_, el) => {
      const shelfName = $(el).find('.actionLinkLite').text().trim();
      if (!shelfName) return;
      const countText = $(el).find('a.smallText').text().trim();
      const match = countText.match(/([\d,]+)/);
      const shelved = match ? parseInt(match[1].replace(/,/g, ''), 10) : 0;
      const tag = shelfName.toLowerCase().replace(/\s+/g, ' ').trim();
      if (!tag) return;
      entries.push({ tag, shelved });
    });

    console.log(chalk.gray(`     [work/shelves] ${response.status} in ${durationMs}ms, ${body.length} bytes, ${entries.length} shelves`));

    // If we got a response but no shelfStat and it looks like a challenge page
    if (entries.length === 0 && body.length < 5000 && (bodyLower.includes('login') || bodyLower.includes('sign in'))) {
      return { ok: false, protected: true, entries: [] };
    }

    return { ok: true, protected: false, entries };
  } catch (error: any) {
    const durationMs = Date.now() - start;
    const status = error?.response?.status;
    // Check if error indicates protection
    if (status === 403 || status === 429) {
      console.log(chalk.gray(`     [work/shelves] ${status} in ${durationMs}ms (error)`));
      return { ok: false, protected: true, entries: [] };
    }
    if (status) {
      console.log(chalk.gray(`     [work/shelves] ${status} in ${durationMs}ms (error)`));
    } else if (error?.code) {
      console.log(chalk.gray(`     [work/shelves] err ${error.code} in ${durationMs}ms`));
    }
    console.error(chalk.yellow(`   ⚠️ Work shelves fetch failed for book ${bookId}: ${error?.code || error?.message || error}`));
    return { ok: false, protected: false, entries: [] };
  }
}

// Helper to internalize the logic of scraping from a loaded Cheerio instance
async function extractBookFromCheerio(id: string, $: cheerio.CheerioAPI): Promise<Partial<BookMetadata>> {
  // 1. Try to extract from the Next.js data blob (most reliable)
  const nextDataJson = $('#__NEXT_DATA__').html();
  if (nextDataJson) {
    try {
      const nextData = JSON.parse(nextDataJson);
      const apolloState = nextData.props?.pageProps?.apolloState || {};
      
      // Match bookKey robustly by legacyId
      const bookKey = Object.keys(apolloState).find(k => {
        if (!k.startsWith('Book:')) return false;
        const bookData = apolloState[k];
        return bookData && (bookData.legacyId === parseInt(id, 10) || bookData.legacyId === id);
      });
      const bookData = bookKey ? apolloState[bookKey] : null;
      
      if (bookData) {
        const title = bookData.title || bookData.titleComplete;
        if (!title) await handleStructuralWarning(`Could not find title in JSON blob for book ${id}. Site structure may have changed.`);
        
        let ratings = '0';
        let rawRatings = 0;
        let avgRating: string | undefined;

        // Resolve stats object directly or from work
        let statsObj = null;
        if (bookData.stats?.__ref) {
          statsObj = apolloState[bookData.stats.__ref];
        } else if (bookData.stats) {
          statsObj = bookData.stats;
        }

        if (!statsObj && bookData.work?.__ref) {
          const workData = apolloState[bookData.work.__ref];
          if (workData) {
            if (workData.stats?.__ref) {
              statsObj = apolloState[workData.stats.__ref];
            } else if (workData.stats) {
              statsObj = workData.stats;
            }
          }
        }

        if (statsObj && statsObj.ratingsCount !== undefined) {
          rawRatings = statsObj.ratingsCount;
          if (statsObj.averageRating !== undefined) {
            avgRating = statsObj.averageRating.toFixed(2);
          }
        } else {          await handleStructuralWarning(`Could not find ratings count in JSON blob for book ${id}.`);
        }
        
        if (rawRatings > 0) {
          ratings = rawRatings.toLocaleString('en-US');
        }

        let author = 'Unknown Author';
        const contribEdge = bookData.primaryContributorEdge;
        if (contribEdge && contribEdge.node?.__ref) {
          author = apolloState[contribEdge.node.__ref]?.name || author;
        } else {
          await handleStructuralWarning(`Could not find author in JSON blob for book ${id}.`);
        }
        
        let published = 'Unknown';
        
        // 1. Try work details first (usually original publication date - best for classics)
        if (bookData.work?.__ref) {
          const workData = apolloState[bookData.work.__ref];
          if (workData && workData.details?.publicationTime) {
            const date = new Date(workData.details.publicationTime);
            published = `${date.getFullYear()}.${(date.getMonth() + 1).toString().padStart(2, '0')}.${date.getDate().toString().padStart(2, '0')}`;
          }
        }
        
        // 2. Try specific book details second (if work date was null, e.g. for some newer titles/webtoons)
        if (published === 'Unknown' && bookData.details?.publicationTime) {
          const date = new Date(bookData.details.publicationTime);
          published = `${date.getFullYear()}.${(date.getMonth() + 1).toString().padStart(2, '0')}.${date.getDate().toString().padStart(2, '0')}`;
        }

        // 3. Page count from the specific book's details (ref or inline)
        let pages: string | undefined;
        const detailsRef = bookData.details?.__ref;
        const detailsObj = detailsRef ? apolloState[detailsRef] : bookData.details;
        if (detailsObj) {
          const numPages = detailsObj.numPages ?? detailsObj.pageCount;
          if (numPages !== undefined && numPages !== null) pages = String(numPages);
        }

        // If we found everything including a valid date, return it
        if (title && published !== 'Unknown') return { id, title, author, ratings, avgRating, published, pages };
        
        // If date is still unknown but we have a JSON title, keep note of it and proceed to DOM fallback
        if (title) {
           console.log(chalk.gray(`   (JSON found title but missing date for ${id}. Checking DOM...)`));
        }
      } else {
        await handleStructuralWarning(`Found JSON blob but could not locate book data for ID ${id}. Site structure may have changed.`);
      }
    } catch (e) {
      await handleStructuralWarning(`Failed to parse JSON blob for book ${id}: ${(e as any).message}`);
    }
  }

  // 2. Fallback to selectors (more surgical now)
  const titleEl = $('h1[data-testid="bookTitle"], h1.bookTitle, h1#bookTitle');
  const domTitle = titleEl.first().text().trim() || undefined;
  
  const authorEl = $('.ContributorLink, .authorName').first();
  const domAuthor = authorEl.text().trim() || undefined;
  
  const ratingsEl = $('[data-testid="ratingsCount"], .ratingCount');
  const ratingsCount = ratingsEl.text().trim();
  const ratingsMatch = ratingsCount.match(/([\d,]+)/);
  const domRatings = ratingsMatch ? ratingsMatch[1] : undefined;

  const avgRatingEl = $('[data-testid="averageRating"], .RatingStatistics__rating');
  const domAvgRating = avgRatingEl.first().text().trim() || undefined;

  // Find the block that actually contains the word "published"
  let publishedRaw = '';
  const pubInfoEl = $('[data-testid="publicationInfo"], .FeaturedDetails, #details .row');
  
  pubInfoEl.each((_, el) => {
    const cleanText = $(el).text().trim();
    if (/published/i.test(cleanText)) {
      // Look for Month Day, Year (e.g. "November 30, 2022")
      const monthRegex = /(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+\d{4}/i;
      const match = cleanText.match(monthRegex);
      if (match) {
        publishedRaw = match[0];
        return false; // break
      }
      
      // Fallback: look for "published YYYY"
      const yearMatch = cleanText.match(/published\s+(\d{4})/i);
      if (yearMatch) {
        publishedRaw = yearMatch[0];
        return false; // break
      }

      // Final fallback: use the text block directly
      publishedRaw = cleanText;
    }
  });

  const domPublished = formatDate(publishedRaw, domTitle);

  // Page count from the details section (e.g. "Hardcover, 849 pages")
  let domPages: string | undefined;
  const detailsEl = $('[data-testid="details"], .FeaturedDetails, #details .row');
  detailsEl.each((_, el) => {
    const cleanText = $(el).text().trim();
    const pagesMatch = cleanText.match(/(\d[\d,]*)\s+pages?/);
    if (pagesMatch) {
      domPages = pagesMatch[1];
      return false; // break
    }
  });

  return { 
    id, 
    title: domTitle, 
    author: domAuthor, 
    ratings: domRatings, 
    avgRating: domAvgRating,
    published: domPublished,
    pages: domPages
  };
}

export async function scrapeBookBySearch(id: string, title: string, author: string): Promise<Partial<BookMetadata>> {
  const query = encodeURIComponent(`${title} ${author}`);
  const url = `https://www.goodreads.com/search?q=${query}`;
  const config = await loadConfig();

  try {
    const headers: any = { 'User-Agent': USER_AGENT };
    if (config.cookie) headers['Cookie'] = config.cookie;

    const response = await fetchWithRetry(url, { headers, timeout: TIMEOUT });
    const $ = cheerio.load(response.data);

    let foundDetails: Partial<BookMetadata> = { id };

    $('.tableList tr').each((_, el) => {
      const $el = $(el);
      const $title = $el.find('.bookTitle');
      const href = $title.attr('href') || '';
      const match = href.match(/\/book\/show\/(\d+)/);
      const entryId = match ? match[1] : '';

      if (entryId === id) {
        const entryTitle = $title.find('span[itemprop="name"]').text().trim() || $title.text().trim();
        const entryAuthor = $el.find('.authorName span[itemprop="name"]').text().trim() || $el.find('.authorName').text().trim();
        const metaText = $el.find('.greyText.smallText').first().text().trim();

        const ratingsMatch = metaText.match(/([\d,]+) rating/);
        const ratings = ratingsMatch ? ratingsMatch[1] : '0';

        const avgRatingMatch = metaText.match(/(\d\.\d{2}) avg rating/);
        const avgRating = avgRatingMatch ? avgRatingMatch[1] : undefined;

        const yearMatch = metaText.match(/(?:published|publication).*?(\d{4})/i) || metaText.match(/\b(?:18|19|20)\d{2}\b/);
        const published = yearMatch ? (yearMatch[1] || yearMatch[0]) : 'Unknown';

        foundDetails = { id, title: entryTitle, author: entryAuthor, ratings, avgRating, published };        return false; // break
      }
    });

    return foundDetails;
  } catch (error) {
    console.error(chalk.yellow(`   ⚠️ Book search failed for ${id}: ${(error as any).code || (error as any).message || error}`));
    return { id };
  }
}

export interface AuthorListBook {
  id: string;
  title: string;
  author: string;
  authorId?: string;
  authorSlug?: string;
  ratings: string;
  avgRating?: string;
  published: string;
  workId?: string;
  credits?: AuthorCredit[];
}

export function parseAuthorStats($: cheerio.CheerioAPI): AuthorStats {
  // New layout: the stats live in an aggregate block keyed by itemprop; the
  // author's own name link is no longer rendered on the page.
  const $aggregate = $('.hreview-aggregate').first();
  const avgNew = $aggregate.find('span.average[itemprop="ratingValue"]').first().text().trim();
  const ratingsNew = $aggregate.find('span.votes .value-title[itemprop="ratingCount"]').first().attr('title');
  const reviewsNew = $aggregate.find('span.count .value-title[itemprop="reviewCount"]').first().attr('title');
  // Old layout: the same numbers sat next to the author's name link. The new
  // layout's slug comes from the canonical link instead.
  const $authorLink = $('a.authorName[href*="/author/show/"]').first();
  const name = $authorLink.text().trim() || $aggregate.find('.item.fn').first().text().trim() || undefined;
  const href = $authorLink.attr('href') || '';
  const slugMatch = href.match(/\/author\/show\/([^?#\s/]+)/);
  const canonicalMatch = $('link[rel="canonical"]').attr('href')?.match(/\/author\/show\/([^?#\s/]+)/);
  const slug = (slugMatch ? slugMatch[1] : undefined) || (canonicalMatch ? canonicalMatch[1] : undefined);
  const statsText = $('.leftContainer a.authorName[href*="/author/show/"]').first().parent().text();
  if (!statsText.trim() && !avgNew && !ratingsNew && !reviewsNew) return { name, slug };
  // Counts use plural-safe regexes: the list page writes "1 rating"/"1 review"
  // in the singular (Goodreads drops the 's' at exactly 1).
  const avgMatch = statsText.match(/Average rating:?\s+([\d.]+)/);
  const ratingsMatch = statsText.match(/([\d,]+)\s+ratings?/);
  const reviewsMatch = statsText.match(/([\d,]+)\s+reviews?/);
  const shelvesMatch = statsText.match(/shelved\s+([\d,]+)\s+times?/);
  return {
    averageRating: avgNew || (avgMatch ? avgMatch[1] : undefined),
    numRatings: ratingsNew || (ratingsMatch ? ratingsMatch[1] : undefined),
    numReviews: reviewsNew || (reviewsMatch ? reviewsMatch[1] : undefined),
    numShelves: shelvesMatch ? shelvesMatch[1] : undefined,
    name,
    slug
  };
}

async function updateAuthorStatsFromPage($: cheerio.CheerioAPI, authorSlug: string): Promise<void> {
  const stats = parseAuthorStats($);
  if (!stats.averageRating && !stats.numRatings && !stats.numReviews && !stats.numShelves) return;
  // Prefer the canonical slug that the page itself carries (robust even when we
  // arrived via an id-only ref); the passed ref is just a fallback.
  const slugForLookup = stats.slug || authorSlug;
  // Single-row read/merge/write: no full-cache snapshot involved.
  const id = extractAuthorId(slugForLookup);
  const entry = getAuthorById(id) ?? {
    id,
    name: stats.name,
    slug: slugForLookup,
    lastSeen: new Date().toISOString(),
    source: 'author_page_lookup',
  };
  updateAuthorStats(entry, stats);
  // Persist the page's canonical name/slug; ids can outlive their slugs.
  if (stats.name) entry.name = stats.name;
  if (stats.slug) entry.slug = stats.slug;
  upsertAuthorById(id, entry);
  upsertAuthorSlug(id, entry.slug, entry.name);
}

export function parseAuthorListBooks($: cheerio.CheerioAPI, authorSlug?: string): AuthorListBook[] {
  const books: AuthorListBook[] = [];
  $('.tableList tr, tr[itemscope][itemtype="http://schema.org/Book"]').each((_, el) => {
    const $el = $(el);
    const $title = $el.find('.bookTitle');
    const href = $title.attr('href') || '';
    const match = href.match(/\/book\/show\/(\d+)/);
    const entryId = match ? match[1] : '';
    if (!entryId) return;

    const entryTitle = $title.find('span[itemprop="name"]').text().trim() || $title.text().trim();
    // Every credited author, not just the first: a multi-author edition links
    // each one, and the merge path mints them so `books.author_id` always
    // resolves in `authors`. Kept separate from `author` (which stays the
    // page's existing run-together display string) so names are clean.
    const credits: AuthorCredit[] = [];
    $el.find('a.authorName[href*="/author/show/"]').each((_, link) => {
      const $link = $(link);
      const name = $link.text().trim();
      const authorHref = $link.attr('href') || '';
      const authorMatch = authorHref.match(/\/author\/show\/([^?#\s/]+)/);
      if (!authorMatch) return;
      const slug = authorMatch[1];
      const id = slug.split('.')[0];
      if (!id || credits.some((credit) => credit.id === id)) return;
      credits.push({ id, name: name || undefined, slug });
    });
    const $authorLink = $el.find('a.authorName[href*="/author/show/"]');
    const entryAuthor = $authorLink.text().trim() || 'Unknown Author';
    const authorHref = $authorLink.attr('href') || '';
    const authorMatch = authorHref.match(/\/author\/show\/([^?#\s/]+)/);
    const entryAuthorId = authorMatch ? authorMatch[1].split('.')[0] : undefined;

    const metaText = $el.find('.greyText.smallText').first().text().trim();
    const ratingsMatch = metaText.match(/([\d,]+) rating/);
    const ratings = ratingsMatch ? ratingsMatch[1] : '0';
    const avgRatingMatch = metaText.match(/(\d\.\d{2}) avg rating/);
    const avgRating = avgRatingMatch ? avgRatingMatch[1] : undefined;
    const yearMatch = metaText.match(/(?:published|publication).*?(\d{4})/i) || metaText.match(/\b(?:18|19|20)\d{2}\b/);
    const published = yearMatch ? (yearMatch[1] || yearMatch[0]) : 'Unknown';

    const editionsHref = $el.find('a[href*="/work/editions/"]').attr('href') || '';
    const workIdMatch = editionsHref.match(/\/work\/editions\/(\d+)/);

    books.push({ id: entryId, title: entryTitle, author: entryAuthor, authorId: entryAuthorId, authorSlug, ratings, avgRating, published, workId: workIdMatch?.[1], credits });
  });
  return books;
}

export async function scrapeBookByAuthorPage(id: string, authorSlug: string, titleHint?: string): Promise<Partial<BookMetadata>> {
  // Call Goodreads by authorId; the slug is kept only as a write-back/fallback
  // identity (the page also carries the canonical slug, handled below).
  const authorId = extractAuthorId(authorSlug);
  const url = buildAuthorListUrl(authorId);

  const exactTitleHint = titleHint ? titleHint.trim().toLowerCase() : null;

  // If we already fetched this author's catalog page 1 this run, the target
  // cannot be on it unless it's already in that cached list — so search the
  // cache directly and skip the network entirely (avoids re-reading the same
  // author for every one of their volumes in a batch).
  const cachedBooks = authorPage1Cache.get(authorId);
  if (cachedBooks) {
    const cachedMatch = findOnAuthorPage(id, exactTitleHint, cachedBooks);
    if (cachedMatch) return cachedMatch;
    return { id };
  }

  // Skip author pages that already proved to be a dead end — either earlier in
  // this run (permanant failure) or across runs (enough persisted strikes).
  if (failedAuthorPagesRun.has(authorId)) {
    console.log(chalk.gray(`   ⏭️ Skipping author page ${authorId} — it failed with a permanent error earlier this run.`));
    return { id };
  }
  const priorFailure = loadAuthorScrapeFailure(authorId);
  if (priorFailure && (priorFailure.failCount ?? 0) >= AUTHOR_FAIL_LIMIT) {
    console.log(chalk.gray(`   ⏭️ Skipping author page ${authorId} — ${priorFailure.failCount} consecutive scrape failures (last: ${priorFailure.lastError ?? 'n/a'}).`));
    return { id };
  }

  try {
    const config = await loadConfig();
    const headers: any = { 'User-Agent': USER_AGENT };
    if (config.cookie) headers['Cookie'] = config.cookie;

    const response = await fetchWithRetry(url, { headers, timeout: TIMEOUT });
    const $ = cheerio.load(response.data);

    // Capture/refresh the author's overall stats whenever we scrape their page
    await updateAuthorStatsFromPage($, authorSlug);

    const books = parseAuthorListBooks($, authorSlug);
    authorPage1Cache.set(authorId, books);
    clearAuthorScrapeFailure(authorId);

    const match = findOnAuthorPage(id, exactTitleHint, books);
    if (match) return match;

    const totalPages = parseCatalogPageCount(String(response.data));
    console.log(
      chalk.gray(
        `      🔎 "${titleHint || id}" not on catalog page 1 of ${totalPages} for author ${authorSlug}; ` +
        `giving up (single-book lookup only reads page 1).`
      )
    );

    return { id };
  } catch (error) {
    console.error(chalk.yellow(`   ⚠️ Author page fetch failed for book ${id} (author ${authorSlug}): ${(error as any).code || (error as any).message || error}`));
    if (isPermanentAuthorPageFailure(error)) {
      recordAuthorScrapeFailure(authorId, String((error as any).code || `HTTP ${(error as any).response?.status}`));
      failedAuthorPagesRun.add(authorId);
      console.log(chalk.gray(`      ↳ Permanent failure — recorded strike ${((loadAuthorScrapeFailure(authorId)?.failCount) ?? '?')}/${AUTHOR_FAIL_LIMIT} for author ${authorId}; skipped for the rest of this run.`));
    } else {
      console.log(chalk.gray(`      ↳ Transient failure — not counted as a strike (may clear with a cooldown).`));
    }
    return { id };
  }
}

// A single-book lookup matches the target against a cached author-page-1 book
// list by id first, then by exact lowercased title.
export function findOnAuthorPage(id: string, exactTitleHint: string | null, books: AuthorListBook[]): AuthorListBook | null {
  const idMatch = books.find(b => b.id === id) || null;
  if (idMatch) return idMatch;
  if (exactTitleHint) {
    return books.find(b => b.title.trim().toLowerCase() === exactTitleHint) || null;
  }
  return null;
}

export interface AuthorStatsResult {
  stats: AuthorStats;
  booksInserted: number;
  booksEnriched: number;
  catalogPages?: number;
  books?: AuthorListBook[];
}

export function parseCatalogPageCount(html: string): number {
  const pages = [...String(html).matchAll(/[?&]page=(\d+)/g)].map(m => parseInt(m[1], 10));
  if (pages.length === 0) return 1;
  return Math.max(1, Math.max(...pages));
}

// Author identity is the numeric authorId. A ref may arrive as a bare id
// ("630") or a full slug ("630.Dan_Brown"); either way we call Goodreads by the
// id only, keeping the slug purely as a fallback/write-back identity.
export function extractAuthorId(authorRef: string): string {
  const first = (authorRef || '').trim().split('.')[0];
  return first || authorRef;
}

// The reference to hand the author scraper: the author ID, always.
//
// Our `authors.slug` is DISPLAY ONLY, so it must never go into a URL. Goodreads
// resolves the slug itself — `/author/list/<id>` 301-redirects to
// `/author/list/<id>.<Canonical_Slug>` — so the id-only form is both canonical
// and one failure mode cheaper:
//
//   * a stale/wrong/degenerate stored slug 404s immediately with no redirect to
//     save us. The live table has real examples (`16470125._`), plus "Last, First"
//     and "(Editor)" forms carried over from book pages.
//   * verified live: the 301 preserves `?page=` and `?sort=` (so multi-page and
//     sorted crawls are unaffected) and returns 200 for live authors.
//
// This mirrors the redesign's core rule — ID is identity, name/slug are display.
export function authorScrapeRef(slug: string | undefined | null, id: string): string {
  return id;
}

// A trustworthy label for a log line. The author ID is the identity and the only
// field guaranteed present; the name is a human hint that may be absent (a
// mint-only row), or wrong (a book-page "Last, First" / "(Editor)" string), so it
// goes in parentheses and never stands in for the id.
export function describeAuthorId(id: string, name?: string | null): string {
  return name ? `authorId=${id} (${name})` : `authorId=${id}`;
}

export function buildAuthorListUrl(authorRef: string, sort?: string, page?: number): string {
  // Tolerates an "<id>.<slug>" ref so legacy callers still work, but only the
  // numeric id ever reaches the URL — see authorScrapeRef.
  const id = extractAuthorId(authorRef);
  // An empty/null/non-numeric ref would silently become `/author/list/null` — a
  // guaranteed 404 that reads like a real scrape failure and burns the author's
  // strike budget. Fail loudly instead so the caller records a self-inflicted
  // error. Goodreads author ids are numeric (verified: 0 exceptions across the
  // live table), so this rejects nothing real.
  if (!id || !/^\d+$/.test(id)) {
    throw new Error(`bad author reference ${JSON.stringify(authorRef)} (resolved id ${JSON.stringify(id)})`);
  }
  const params: string[] = [];
  if (sort) params.push(`sort=${sort}`);
  if (page && page > 1) params.push(`page=${page}`);
  return `https://www.goodreads.com/author/list/${id}${params.length ? '?' + params.join('&') : ''}`;
}

export async function scrapeAuthorStats(
  authorSlug: string,
  onError?: (reason: string) => void,
  crawlAllPages = false,
  sort?: string,
  useCookie = false
): Promise<AuthorStatsResult | undefined> {
  const url = buildAuthorListUrl(authorSlug, sort);
  const config = await loadConfig();
  // Author pages are public; send the login cookie only when explicitly opted in
  // (CLI --withCookie or GR_USE_COOKIE=1) so our long crawls stay anonymous.
  const sendCookie = useCookie || process.env.GR_USE_COOKIE === '1';
  try {
    const headers: any = { 'User-Agent': USER_AGENT };
    if (sendCookie && config.cookie) headers['Cookie'] = config.cookie;

    const start = Date.now();
    const response = await fetchWithRetry(url, { headers, timeout: TIMEOUT });
    const bodyLen = String(response.data).length;
    const authorPageCall = httpCallInfo(response.status, bodyLen, Date.now() - start, ['authorId', authorSlug]);
    const $ = cheerio.load(response.data);
    const stats = parseAuthorStats($);
    if (!stats.averageRating && !stats.numRatings && !stats.numReviews && !stats.numShelves) {
      // A 200 with a plausible page but no stats block is usually NOT a parser
      // miss: Goodreads redirects a non-author id to a /user/show/ profile (or
      // serves a throttle/interstitial). Surface the final URL after redirects
      // and the page title so the cause is obvious instead of looking like a
      // parse failure.
      const finalUrl = (response.request as any)?.res?.responseUrl as string | undefined;
      const title = $('title').text().trim().replace(/\s+/g, ' ').slice(0, 80);
      const redirectNote = finalUrl && finalUrl !== url ? ` redirects→${finalUrl}` : '';
      const titleNote = title ? ` title="${title}"` : '';
      console.log(chalk.yellow(`   ⚠️ No stats line parsed (${authorPageCall}) for ${describeAuthorId(extractAuthorId(authorSlug))}${redirectNote}${titleNote}`));
      onError?.('no_stats_line');
      return undefined;
    }

    const works = parseAuthorListBooks($, authorSlug);
    let booksInserted = 0;
    let booksEnriched = 0;
    const catalogPages = parseCatalogPageCount(String(response.data));
    if (works.length) {
      const res = mergeBooksFromAuthorPage(works);
      booksInserted = res.inserted;
      booksEnriched = res.updated;
      const catalogNote = catalogPages ? `, catalog spans ~${catalogPages} page${catalogPages === 1 ? '' : 's'}` : '';
      console.log(chalk.dim(`   📚 ${authorPageCall} page=1: ${booksInserted} new / ${booksEnriched} enriched of ${works.length} on page${catalogNote}`));
    }

    if (crawlAllPages && catalogPages > 1) {
      // Anonymous crawls stay polite but far faster than cookie-authenticated
      // ones; GR_PAGE_DELAY_MS overrides either profile ("min,max").
      const [pageDelayMin, pageDelayMax] = parseDelayRange(
        process.env.GR_PAGE_DELAY_MS,
        sendCookie ? 2000 : 900,
        sendCookie ? 4000 : 1700
      );
      for (let page = 2; page <= catalogPages; page++) {
        await delay(pageDelayMin, pageDelayMax);
        // A "database is locked" (SQLITE_BUSY) comes from another process holding
        // the write lock — transient, worth retrying a few times with backoff.
        // Only a real network/Goodreads/4xx failure should abort the crawl.
        const retriesForLock = 3;
        for (let attempt = 1; attempt <= retriesForLock; attempt++) {
          try {
            const pageStart = Date.now();
            const pageResponse = await fetchWithRetry(buildAuthorListUrl(authorSlug, sort, page), { headers, timeout: TIMEOUT });
            const pageCall = httpCallInfo(pageResponse.status, String(pageResponse.data).length, Date.now() - pageStart, ['authorId', authorSlug]);
            const pageBooks = parseAuthorListBooks(cheerio.load(pageResponse.data), authorSlug);
            if (pageBooks.length) {
              const res = mergeBooksFromAuthorPage(pageBooks);
              booksInserted += res.inserted;
              booksEnriched += res.updated;
              console.log(chalk.dim(`   📚 ${pageCall} page=${page}: +${res.inserted} new / ${res.updated} enriched of ${pageBooks.length}`));
            }
            break; // success (or no books) — move on
          } catch (e) {
            // Connectivity problems (DNS, refused, reset, network down) apply to
            // EVERY remaining author — abort the whole crawl so callers can stop
            // instead of grinding doomed requests through every catalog page.
            if (isConnectivityError(e)) throw e;
            const msg = String((e as any).message || e);
            if (isDbLockError(e) && attempt < retriesForLock) {
              console.error(chalk.yellow(`   ⚠️ DB locked on page ${page} (attempt ${attempt}/${retriesForLock}), retrying...`));
              await delay(3000, 5000);
              continue;
            }
            console.error(chalk.yellow(`   ⚠️ Failed page ${page} for ${authorSlug}: ${msg}`));
            break;
          }
        }
      }
    }

    return { stats, booksInserted, booksEnriched, catalogPages, books: works };
  } catch (error) {
    // A connectivity failure (DNS, ECONNRESET, network down) will hit EVERY
    // author, not just this one. Rethrow so the caller's loop can abort cleanly
    // (and avoid marking the author as a "failure" — the author isn't at fault,
    // the network is). Mirrors how scrapeTopShelves surfaces these to the walkers.
    if (isConnectivityError(error)) throw error;
    // Carry the HTTP status into the reason. axios labels EVERY 4xx as
    // `ERR_BAD_REQUEST`, so the code alone cannot tell a definitive "no such
    // author" 404/410 (which outranks the throttling-vs-defect question and is
    // worth a heavier strike) from a 403 that may just be a block. The status is
    // also what the log line already shows, so ledger and log now agree.
    const status = (error as any)?.response?.status;
    const reason = status
      ? `HTTP ${status} ${String((error as any).code || (error as any).message || error)}`
      : String((error as any).code || (error as any).message || error);
    console.error(
      chalk.yellow(
        // `reason` already carries the status (it has to, so strikeWeight can
        // tell a 404 from a 403), so it is not repeated here.
        `   ⚠️ Author stats fetch failed for ${describeAuthorId(extractAuthorId(authorSlug))}: ${reason}`
      )
    );
    onError?.(reason);
    return undefined;
  }
}

async function updateSuccessMetric(method: 'id' | 'search' | 'author', success: boolean) {
  const metricPath = path.join(process.cwd(), 'lastSuccessGetBookByNumber.json');
  try {
    const metric = await fs.readJson(metricPath);
    if (success) {
      metric.lastSuccess = new Date().toISOString();
      metric.successCount++;
      metric.lastMethod = method;
    } else {
      metric.failureCount++;
    }
    await fs.writeJson(metricPath, metric, { spaces: 2 });
  } catch (e) {
    // Ignore metric update errors
  }
}

// Decide whether an author-list result is a confirmed hit for the book we were
// looking up. scrapeBookByAuthorPage returns a title ONLY when it found an
// id/title match on the author's works page; a miss returns { id } with no
// title. A confirmed identity match counts as success even when the row's
// auxiliary stats (ratings / published year) weren't parsed — e.g. a
// combined-editions row often lacks a parseable publication year.
export function acceptAuthorListMatch(details: { title?: string } & Record<string, unknown>): boolean {
  return !!details.title;
}

export async function scrapeBookDetails(bookId: string, titleHint?: string, authorHint?: string, authorSlugHint?: string): Promise<Partial<BookMetadata> & { isFailed?: boolean }> {
  const url = `https://www.goodreads.com/book/show/${bookId}`;
  const config = await loadConfig();

  async function fetchAndParse(useCookie: boolean): Promise<Partial<BookMetadata>> {
    const headers: any = { 
      'User-Agent': USER_AGENT,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
      'Accept-Language': 'en-US,en;q=0.9',
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache',
      'Referer': 'https://www.goodreads.com/',
      'Sec-Ch-Ua': '"Google Chrome";v="125", "Chromium";v="125", "Not.A/Brand";v="24"',
      'Sec-Ch-Ua-Mobile': '?0',
      'Sec-Ch-Ua-Platform': '"macOS"',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
      'Upgrade-Insecure-Requests': '1'
    };
    if (useCookie && config.cookie) headers['Cookie'] = config.cookie;

    const response = await fetchWithRetry(url, { headers, timeout: TIMEOUT });

    if (response.status !== 200) {
      throw { status: response.status, data: response.data };
    }

    // Check if the body contains the "page not found" error despite a 200 status
    if (typeof response.data === 'string' && response.data.includes('couldn’t find the page you were looking for')) {
      throw { isNotFoundErrorPage: true, status: 404 };
    }

    const $ = cheerio.load(response.data);
    const parsed = await extractBookFromCheerio(bookId, $);
    const workId = extractWorkId(typeof response.data === 'string' ? response.data : '');
    return workId ? { ...parsed, workId } : parsed;
  }

  // Determine effective author slug
  let effectiveSlug = authorSlugHint;
  if (!effectiveSlug && authorHint) {
    // Resolve name → slug in SQL (name = ? ORDER BY last_seen DESC LIMIT 1)
    // instead of building a ~960k-entry object just to linear-scan it.
    effectiveSlug = getAuthor(authorHint)?.slug;
  }

  // 1. Try Author Page first if we have a slug - very reliable summary view
  if (effectiveSlug) {
    const start = Date.now();
    try {
      console.log(chalk.gray(`   👤 [Method: Author List] Attempting for book ${bookId}${titleHint ? ` "${titleHint}"` : ''} (Author: ${effectiveSlug})...`));
      const authorDetails = await scrapeBookByAuthorPage(bookId, effectiveSlug, titleHint);
      const duration = ((Date.now() - start) / 1000).toFixed(2);
      if (acceptAuthorListMatch(authorDetails)) {
        const hasYear = !!authorDetails.published && authorDetails.published !== 'Unknown';
        console.log(chalk.gray(hasYear
          ? `      ✅ Success via Author List (${duration}s)`
          : `      ✅ Found on author page via Author List (${duration}s) — no publication year available`));
        await updateSuccessMetric('author', true);
        return authorDetails;
      }
      console.log(chalk.gray(`      ❌ Failed via Author List (${duration}s)`));
    } catch (e) {
      const duration = ((Date.now() - start) / 1000).toFixed(2);
      console.log(chalk.gray(`      ❌ Error via Author List (${duration}s): ${(e as any).message}`));
    }
  }
 
/*
  // 2026-06-14 comment out mjf
 
  // 2. Try Search Fallback next
  if (titleHint && authorHint) {
    const start = Date.now();
    try {
      console.log(chalk.gray(`   🔍 [Method: Search] Attempting for book ${bookId} ("${titleHint.substring(0, 20)}")...`));
      const searchDetails = await scrapeBookBySearch(bookId, titleHint, authorHint);
      const duration = ((Date.now() - start) / 1000).toFixed(2);
      if (searchDetails.title && searchDetails.published !== 'Unknown') {
        console.log(chalk.gray(`      ✅ Success via Search (${duration}s)`));
        await updateSuccessMetric('search', true);
        return searchDetails;
      }
      console.log(chalk.gray(`      ❌ Failed via Search (${duration}s)`));
    } catch (e) {
      const duration = ((Date.now() - start) / 1000).toFixed(2);
      console.log(chalk.gray(`      ❌ Error via Search (${duration}s): ${(e as any).message}`));
    }
  }

  // 3. Try direct fetch
  const idStart = Date.now();
  try {
    console.log(chalk.gray(`   🆔 [Method: Direct ID] Attempting for book ${bookId} (Unauthenticated)...`));
    const details = await fetchAndParse(false);
    const duration = ((Date.now() - idStart) / 1000).toFixed(2);
    console.log(chalk.gray(`      ✅ Success via Direct ID Unauth (${duration}s)`));
    await updateSuccessMetric('id', true);
    return details;
  } catch (error: any) {
    const status = error.status || error.response?.status;
    const isRestricted = error.isNotFoundErrorPage || status === 404 || status === 202;
    const duration = ((Date.now() - idStart) / 1000).toFixed(2);

    if (isRestricted && config.cookie) {
      console.log(chalk.yellow(`      🔒 Restricted (Status ${status}) after ${duration}s. Retrying with authentication...`));
      const authStart = Date.now();
      await delay(1000, 3000);
      try {
        const details = await fetchAndParse(true);
        const authDuration = ((Date.now() - authStart) / 1000).toFixed(2);
        console.log(chalk.gray(`      ✅ Success via Direct ID Auth (${authDuration}s)`));
        details.requiresAuth = true;
        await updateSuccessMetric('id', true);
        return details;
      } catch (authError) {
        const authDuration = ((Date.now() - authStart) / 1000).toFixed(2);
        console.log(chalk.gray(`      ❌ Failed via Direct ID Auth (${authDuration}s)`));
      }
    } else {
      console.log(chalk.gray(`      ❌ Failed via Direct ID Unauth (${duration}s, Status: ${status || 'Err'})`));
    }
  }
*/

  await updateSuccessMetric('id', false);
  return { id: bookId, isFailed: true };
}
