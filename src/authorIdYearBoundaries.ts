import chalk from 'chalk';
import { iterateBooks, getDatabase } from './storage.ts';
import type { CachedBook } from './storage.ts';

const formatNum = (n: number): string => n.toLocaleString('en-US');

export const DEFAULT_MIN_YEAR = 2007;
export const DEFAULT_WINDOW = 200;
export const DEFAULT_THRESHOLD = 0.9;

export interface ParsedPubDate {
  year: number;
  month: number | null; // 1-12, null if unknown
  raw: string;
}

export function parsePubDate(published: string | undefined | null): ParsedPubDate | null {
  if (!published) return null;
  const s = String(published).trim();
  const m = s.match(/^(\d{4})(?:[.\-/](\d{1,2}))?(?:[.\-/](\d{1,2}))?/);
  if (!m) return null;
  const year = Number(m[1]);
  if (year < 1000 || year > 2100) return null;
  let month: number | null = null;
  if (m[2] != null) {
    const mm = Number(m[2]);
    if (mm >= 1 && mm <= 12) month = mm;
  }
  return { year, month, raw: s };
}

// Compare two proxy dates: earlier is "smaller". Unknown month sorts after known month within same year
// ONLY when comparing for "earliest"? No - for earliest pub date, an unknown-month date in same year
// is not more specific; we should prefer a known month if same year? Actually "earliest" means earliest in time.
// A date with only year could be any month that year. For boundary detection, prefer known month as more precise,
// but treat year-only as year with month null.
// We'll compare by year, then month (null treated as 13 so known months come first as "earlier/more specific"?).
// Better: earliest in time = smallest year, then smallest month; null month means unknown - treat as 1? No, that biases.
// Simpler: compare year first; if different year, smaller wins. If same year, known month beats null, and smaller month beats larger.
export function isEarlierPubDate(a: ParsedPubDate, b: ParsedPubDate): boolean {
  if (a.year !== b.year) return a.year < b.year;
  if (a.month == null && b.month == null) return false;
  if (a.month == null) return false; // b has month, a doesn't - don't replace known? keep null as "unknown"
  if (b.month == null) return true;  // a has month, b doesn't - prefer known month
  return a.month < b.month;
}

export function pubDateKey(d: ParsedPubDate): string {
  const mm = d.month == null ? '' : String(d.month).padStart(2, '0');
  return `${d.year}-${mm}`;
}

export interface AuthorProxy {
  authorId: number;
  earliest: ParsedPubDate;
  representativeBookId: string;
  representativeTitle: string;
}

export interface BoundaryRow {
  period: string; // "YYYY" or "YYYY-MM"
  authorId: number;
  authorName: string;
  authorSlug: string;
  authorLink: string;
  proxyMonthYear: string; // "YYYY-MM" or "YYYY" or ""
  representativeBookId: string;
  representativeTitle: string;
  representativeBookLink: string;
  confidence: number; // 0-1
  windowN: number;
  sameInWindow: number;
  possibleIds: number | null; // next boundary id - this boundary id
  inDb: number | null;        // author rows in DB in [this, next)
  readableInDb: number | null; // in DB and not in author_scrape_failures
}

export interface BoundaryResult {
  minYear: number;
  window: number;
  threshold: number;
  totalReadableAuthors: number;
  totalReadableWithProxy: number;
  yearBoundaries: BoundaryRow[];
  monthBoundaries: BoundaryRow[];
}

function parseAuthorId(authorId: string | undefined | null): number | null {
  if (authorId == null) return null;
  const s = String(authorId).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

export interface AuthorAccum {
  authorId: number;
  earliest: ParsedPubDate;
  bookId: string;
  title: string;
}

export function collectAuthorProxies(books: Iterable<CachedBook>, minYear: number = DEFAULT_MIN_YEAR): Map<number, AuthorAccum> {
  const map = new Map<number, AuthorAccum>();
  for (const book of books) {
    if (book.isBad) continue;
    const authorId = parseAuthorId(book.authorId);
    if (authorId == null) continue;
    const pub = parsePubDate(book.published);
    if (pub == null || pub.year < minYear) continue;
    const prev = map.get(authorId);
    if (!prev || isEarlierPubDate(pub, prev.earliest)) {
      map.set(authorId, { authorId, earliest: pub, bookId: String(book.id), title: book.title || '' });
    }
  }
  return map;
}

export function loadBrokenAuthorIds(db: any): Set<number> {
  const rows = db.prepare('SELECT author_id FROM author_scrape_failures').all() as Array<{ author_id: string }>;
  const out = new Set<number>();
  for (const r of rows) {
    const n = parseAuthorId(r.author_id);
    if (n != null) out.add(n);
  }
  return out;
}

export function loadAuthorInfo(db: any, ids: number[]): Map<number, { name: string; slug: string | null }> {
  const out = new Map<number, { name: string; slug: string | null }>();
  if (ids.length === 0) return out;
  const stmt = db.prepare('SELECT id, name, slug FROM authors WHERE id = ?');
  for (const id of ids) {
    const row = stmt.get(String(id)) as { id: string; name: string; slug: string | null } | undefined;
    if (row) out.set(id, { name: row.name || '', slug: row.slug || null });
  }
  return out;
}

export function preferEnglishRepresentative(
  db: any,
  authorId: number,
  fallback: { bookId: string; title: string }
): { bookId: string; title: string } {
  // If the fallback already has an English book_page, keep it.
  const fallbackLang = db.prepare('SELECT language FROM book_page WHERE book_id = ?').get(String(fallback.bookId)) as { language: string | null } | undefined;
  if (fallbackLang?.language === 'English') return fallback;

  // Otherwise prefer any English book by this author (highest-rated as a stable pick).
  const row = db.prepare(`
    SELECT b.id, b.title
    FROM books b
    JOIN book_page bp ON bp.book_id = b.id
    WHERE b.author_id = ? AND b.is_bad = 0 AND bp.language = 'English'
    ORDER BY b.ratings DESC
    LIMIT 1
  `).get(String(authorId)) as { id: string; title: string } | undefined;
  if (row) return { bookId: String(row.id), title: row.title || fallback.title };
  return fallback;
}

function authorLink(slug: string | null, authorId: number): string {
  if (slug) return `https://www.goodreads.com/author/show/${slug}`;
  return `https://www.goodreads.com/author/show/${authorId}`;
}

function bookLink(bookId: string): string {
  return `https://www.goodreads.com/book/show/${bookId}`;
}

function formatProxy(d: ParsedPubDate): string {
  if (d.month == null) return String(d.year);
  return `${d.year}-${String(d.month).padStart(2, '0')}`;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[idx];
}

function findBoundaries(
  proxies: AuthorAccum[],
  periodOf: (p: AuthorAccum) => string,
  periods: string[],
  window: number = DEFAULT_WINDOW,
  threshold: number = DEFAULT_THRESHOLD
): Array<{ period: string; proxy: AuthorAccum; confidence: number; windowN: number; sameInWindow: number }> {
  // proxies must be sorted by authorId asc.
  // Guess a boundary for EVERY requested period. Since author IDs increase over time,
  // use the 10th-percentile author_id among authors in that period as the "first" guess,
  // then enforce monotonic non-decreasing boundaries across periods.
  // Confidence = share of nearby readable authors (window around boundary) that are in the same period.
  const byPeriod = new Map<string, AuthorAccum[]>();
  for (const p of proxies) {
    const period = periodOf(p);
    let arr = byPeriod.get(period);
    if (!arr) { arr = []; byPeriod.set(period, arr); }
    arr.push(p);
  }

  // Build sorted index of proxies by authorId for window confidence checks.
  const sorted = proxies; // already sorted
  const idIndex = new Map<number, number>();
  for (let i = 0; i < sorted.length; i++) idIndex.set(sorted[i].authorId, i);

  const result: Array<{ period: string; proxy: AuthorAccum; confidence: number; windowN: number; sameInWindow: number }> = [];
  let lastBoundaryId = -1;

  for (const period of periods) {
    const group = byPeriod.get(period);
    if (!group || group.length === 0) continue;
    // 10th percentile by author_id within this period (robust "early" guess).
    const ids = group.map(g => g.authorId).sort((a, b) => a - b);
    let guessId = percentile(ids, 0.10);
    // Enforce monotonicity (IDs only increase over time).
    if (guessId <= lastBoundaryId) {
      // pick the next author in this period above lastBoundaryId
      const next = ids.find(id => id > lastBoundaryId);
      if (next != null) guessId = next;
      else guessId = lastBoundaryId + 1;
    }
    // Find the representative proxy for this boundary (closest in group).
    let rep = group[0];
    for (const g of group) {
      if (g.authorId === guessId) { rep = g; break; }
      if (Math.abs(g.authorId - guessId) < Math.abs(rep.authorId - guessId)) rep = g;
    }
    // Enforce monotonicity on the representative too.
    if (rep.authorId <= lastBoundaryId) {
      const next = group.filter(g => g.authorId > lastBoundaryId).sort((a,b)=>a.authorId-b.authorId)[0];
      if (next) rep = next;
    }

    // Confidence: share of [pos, pos+window) in same period, where pos is this rep's position in the full list.
    let pos = 0;
    let lo = 0, hi = sorted.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid].authorId < rep.authorId) lo = mid + 1; else hi = mid; }
    pos = lo;
    // Ensure pos points to rep or nearest
    if (sorted[pos]?.authorId !== rep.authorId) {
      // fallback: linear scan nearby (shouldn't happen)
      const idx = idIndex.get(rep.authorId);
      if (idx != null) pos = idx;
    }

    const end = Math.min(sorted.length, pos + window);
    const windowN = end - pos;
    let same = 0;
    for (let j = pos; j < end; j++) {
      if (periodOf(sorted[j]) === period) same++;
    }
    const confidence = windowN > 0 ? same / windowN : 0;

    // Use rep consistently (author/book/proxy all belong to same author).
    result.push({ period, proxy: rep, confidence, windowN, sameInWindow: same });
    lastBoundaryId = rep.authorId;
  }

  return result;
}

export function findYearBoundaries(
  proxies: AuthorAccum[],
  window: number = DEFAULT_WINDOW,
  threshold: number = DEFAULT_THRESHOLD,
  minYear: number = DEFAULT_MIN_YEAR,
  maxYear: number = new Date().getFullYear()
): Array<{ period: string; proxy: AuthorAccum; confidence: number; windowN: number; sameInWindow: number }> {
  const periods: string[] = [];
  for (let y = minYear; y <= maxYear; y++) periods.push(String(y));
  return findBoundaries(proxies, p => String(p.earliest.year), periods, window, threshold);
}

export function findMonthBoundaries(
  proxies: AuthorAccum[],
  window: number = DEFAULT_WINDOW,
  threshold: number = DEFAULT_THRESHOLD,
  minYear: number = DEFAULT_MIN_YEAR,
  maxYear: number = new Date().getFullYear()
): Array<{ period: string; proxy: AuthorAccum; confidence: number; windowN: number; sameInWindow: number }> {
  // Month boundaries are interpolated within yearly boundary ranges for consistency.
  // (Per-month earliest-pub proxies are too noisy/biased to align with yearly boundaries.)
  const yearBs = findYearBoundaries(proxies, window, threshold, minYear, maxYear);
  const yearStart = new Map<number, number>();
  for (const b of yearBs) yearStart.set(Number(b.period), b.proxy.authorId);
  const maxId = proxies.length ? proxies[proxies.length - 1].authorId : Number.MAX_SAFE_INTEGER;

  const sorted = proxies;
  const result: Array<{ period: string; proxy: AuthorAccum; confidence: number; windowN: number; sameInWindow: number }> = [];
  let lastBoundaryId = -1;

  for (let y = minYear; y <= maxYear; y++) {
    const yStart = yearStart.get(y) ?? (lastBoundaryId + 1);
    const yEnd = yearStart.get(y + 1) ?? (maxId + 1);
    for (let m = 1; m <= 12; m++) {
      const period = `${y}-${String(m).padStart(2, '0')}`;
      const frac = (m - 1) / 12;
      let guessId = Math.floor(yStart + (yEnd - yStart) * frac);
      if (guessId <= lastBoundaryId) guessId = lastBoundaryId + 1;
      if (guessId >= yEnd) guessId = Math.max(lastBoundaryId + 1, yEnd - 1);

      // Representative: nearest real proxy at/after guessId.
      let lo = 0, hi = sorted.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid].authorId < guessId) lo = mid + 1; else hi = mid; }
      let rep = sorted[lo] || sorted[sorted.length - 1];
      if (!rep) continue;
      if (rep.authorId <= lastBoundaryId) {
        const next = sorted.find(p => p.authorId > lastBoundaryId);
        if (next) rep = next; else continue;
      }
      rep = { ...rep, earliest: { year: y, month: m, raw: `${y}-${String(m).padStart(2,'0')}` } };

      // Confidence: share of next window proxies in this same year-month (proxy signal; may be low).
      let pos = lo;
      const endW = Math.min(sorted.length, pos + window);
      const windowN = endW - pos;
      let same = 0;
      for (let j = pos; j < endW; j++) {
        if (formatProxy(sorted[j].earliest) === period) same++;
      }
      const confidence = windowN > 0 ? same / windowN : 0;

      result.push({ period, proxy: rep, confidence, windowN, sameInWindow: same });
      lastBoundaryId = rep.authorId;
    }
  }

  return result;
}

function toBoundaryRow(
  b: { period: string; proxy: AuthorAccum; confidence: number; windowN: number; sameInWindow: number },
  info: Map<number, { name: string; slug: string | null }>,
  counts?: { possibleIds: number | null; inDb: number | null; readableInDb: number | null }
): BoundaryRow {
  const a = info.get(b.proxy.authorId);
  const slug = a?.slug ?? null;
  return {
    period: b.period,
    authorId: b.proxy.authorId,
    authorName: a?.name || '',
    authorSlug: slug || '',
    authorLink: authorLink(slug, b.proxy.authorId),
    proxyMonthYear: formatProxy(b.proxy.earliest),
    representativeBookId: b.proxy.bookId,
    representativeTitle: b.proxy.title,
    representativeBookLink: bookLink(b.proxy.bookId),
    confidence: b.confidence,
    windowN: b.windowN,
    sameInWindow: b.sameInWindow,
    possibleIds: counts?.possibleIds ?? null,
    inDb: counts?.inDb ?? null,
    readableInDb: counts?.readableInDb ?? null,
  };
}

export function computeAuthorIdYearBoundaries(opts: {
  minYear?: number;
  window?: number;
  threshold?: number;
} = {}): BoundaryResult {
  const minYear = opts.minYear ?? DEFAULT_MIN_YEAR;
  const window = opts.window ?? DEFAULT_WINDOW;
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;

  const db = getDatabase();
  const broken = loadBrokenAuthorIds(db);

  // Collect proxies from books (full scan).
  const proxiesMap = collectAuthorProxies(iterateBooks(), minYear);

  // Keep readable only, sorted by numeric author_id.
  const readable: AuthorAccum[] = [];
  for (const [authorId, proxy] of proxiesMap) {
    if (broken.has(authorId)) continue;
    readable.push(proxy);
  }
  readable.sort((a, b) => a.authorId - b.authorId);

  const maxYear = new Date().getFullYear();
  const yearBs = findYearBoundaries(readable, window, threshold, minYear, maxYear);
  const monthBs = findMonthBoundaries(readable, window, threshold, minYear, maxYear);

  const ids = [...new Set([...yearBs, ...monthBs].map(b => b.proxy.authorId))];
  const info = loadAuthorInfo(db, ids);

  // Best-effort: prefer an English representative book for boundary rows.
  for (const b of [...yearBs, ...monthBs]) {
    const preferred = preferEnglishRepresentative(db, b.proxy.authorId, { bookId: b.proxy.bookId, title: b.proxy.title });
    b.proxy.bookId = preferred.bookId;
    b.proxy.title = preferred.title;
  }

  // Counts: possible IDs in range vs in DB / readable in DB.
  const allAuthorIds = (db.prepare("SELECT id FROM authors WHERE id GLOB '[0-9]*'").all() as Array<{id: string}>)
    .map(r => Number(r.id)).filter(n => Number.isFinite(n)).sort((a,b) => a-b);
  const lowerBound = (arr: number[], v: number) => { let lo=0,hi=arr.length; while(lo<hi){const mid=(lo+hi)>>1; if(arr[mid]<v) lo=mid+1; else hi=mid;} return lo; };
  const countRange = (arr: number[], start: number, end: number) => Math.max(0, lowerBound(arr, end) - lowerBound(arr, start));
  const brokenSorted = [...broken].sort((a,b)=>a-b);

  function addCounts(rows: Array<{ period: string; proxy: AuthorAccum; confidence: number; windowN: number; sameInWindow: number }>) {
    return rows.map((b, i) => {
      const start = b.proxy.authorId;
      const next = rows[i + 1]?.proxy.authorId;
      const end = next ?? null;
      const possibleIds = end != null ? Math.max(0, end - start) : null;
      const inDb = end != null ? countRange(allAuthorIds, start, end) : null;
      const brokenInRange = end != null ? countRange(brokenSorted, start, end) : null;
      const readableInDb = (inDb != null && brokenInRange != null) ? Math.max(0, inDb - brokenInRange) : null;
      return toBoundaryRow(b, info, { possibleIds, inDb, readableInDb });
    });
  }

  return {
    minYear,
    window,
    threshold,
    totalReadableAuthors: readable.length, // readable authors that also have a proxy
    totalReadableWithProxy: readable.length,
    yearBoundaries: addCounts(yearBs),
    monthBoundaries: addCounts(monthBs),
  };
}

function printTable(title: string, rows: BoundaryRow[]): void {
  console.log(chalk.cyan.bold(`\n${title}`));
  if (rows.length === 0) {
    console.log(chalk.gray('  (none)'));
    return;
  }
  const header = {
    period: 'PERIOD',
    authorId: 'AUTHOR ID',
    possible: 'POSSIBLE',
    inDb: 'IN_DB',
    pct: 'IN_DB_%',
    author: 'AUTHOR',
  };
  console.log(chalk.gray('-'.repeat(150)));
  console.log(chalk.white(
    `${header.period.padEnd(10)} | ${header.authorId.padStart(10)} | ${header.possible.padStart(9)} | ${header.inDb.padStart(8)} | ${header.pct.padStart(7)} | ${header.author.padEnd(28)} | REP BOOK`
  ));
  console.log(chalk.gray('-'.repeat(150)));
  for (const r of rows) {
    const author = r.authorName.length > 28 ? r.authorName.slice(0, 27) + '…' : r.authorName;
    const book = `${r.representativeTitle} (${r.representativeBookId})`.slice(0, 55);
    const possible = r.possibleIds == null ? '-' : formatNum(r.possibleIds);
    const inDb = r.readableInDb == null ? '-' : formatNum(r.readableInDb);
    const pct = (r.readableInDb == null || r.possibleIds == null || r.possibleIds <= 0)
      ? '-'
      : `${((r.readableInDb / r.possibleIds) * 100).toFixed(1)}%`;
    console.log(
      `${chalk.white(r.period.padEnd(10))} | ${chalk.yellow(String(r.authorId).padStart(10))} | ${chalk.gray(possible.padStart(9))} | ${chalk.gray(inDb.padStart(8))} | ${chalk.green(pct.padStart(7))} | ${chalk.white(author.padEnd(28))} | ${chalk.gray(book)}`
    );
    console.log(chalk.gray(`             ${r.authorLink}`));
    console.log(chalk.gray(`             ${r.representativeBookLink}`));
  }
  console.log(chalk.gray('-'.repeat(150)));
  console.log(chalk.cyan(`Rows: ${rows.length}`));
}

export async function runAuthorIdYearBoundaries(opts: {
  minYear?: number;
  window?: number;
  threshold?: number;
} = {}): Promise<void> {
  const result = computeAuthorIdYearBoundaries(opts);
  console.log(chalk.cyan.bold('\n📍 Author ID Year/Month Boundaries (proxy)'));
  console.log(chalk.gray(`   Readable authors with proxy date (>= ${result.minYear}): ${formatNum(result.totalReadableWithProxy)}`));
  console.log(chalk.gray(`   Method: 10th-percentile author_id per period (earliest-pub proxy), enforced monotonic increasing.`));
  console.log(chalk.gray(`   POSSIBLE = next boundary author_id minus this boundary author_id. IN_DB = readable (non-broken) author rows in that ID range. IN_DB_% = IN_DB / POSSIBLE.`));

  printTable('Year boundaries (guessed first author_id per year, monotonic)', result.yearBoundaries);
  printTable('Year-month boundaries (guessed first author_id per year-month; month-known only, monotonic)', result.monthBoundaries);
}
