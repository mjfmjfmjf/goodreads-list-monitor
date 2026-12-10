import chalk from 'chalk';
import { iterateBooks } from './storage.ts';
import type { CachedBook } from './storage.ts';

const formatNum = (n: number): string => n.toLocaleString('en-US');

export const DEFAULT_RANGE_SIZE = 500_000;
export const DEFAULT_MIN_YEAR = 2007;

export interface AuthorIdRangeYearStat {
  rangeStart: number;
  rangeEnd: number; // inclusive
  authors: number;
  medianEarliestYear: number | null;
  modeEarliestYear: number | null;
  modeCount: number;
  minEarliestYear: number | null;
  maxEarliestYear: number | null;
}

export interface AuthorIdRangeYearStatsResult {
  rangeSize: number;
  minYear: number;
  totalAuthors: number;
  ranges: AuthorIdRangeYearStat[];
}

function parseAuthorId(authorId: string | undefined | null): number | null {
  if (authorId == null) return null;
  const s = String(authorId).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

// Extract a plausible publication year from a scraped date string ("1945",
// "2013.05.07", "2012.06.20"). Returns null when there's no valid 4-digit year.
export function extractYear(published: string | undefined | null): number | null {
  if (!published) return null;
  const m = String(published).match(/(\d{4})/);
  if (!m) return null;
  const y = Number(m[1]);
  if (y >= 1000 && y <= 2100) return y;
  return null;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export function mode(values: number[]): { value: number | null; count: number } {
  if (values.length === 0) return { value: null, count: 0 };
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
  let bestValue = values[0];
  let bestCount = 0;
  for (const [value, count] of counts) {
    // Tie-break: prefer the smaller year so the result is deterministic.
    if (count > bestCount || (count === bestCount && value < bestValue)) {
      bestValue = value;
      bestCount = count;
    }
  }
  return { value: bestValue, count: bestCount };
}

// For each author (by numeric author_id), find the earliest publication year
// among their cached books, ignoring books with year < minYear (default 2007)
// or missing/invalid years. Authors with no qualifying year are excluded.
// Then bucket authors by author_id range of size rangeSize (default 500,000)
// and compute median and mode of the earliest-year values in each range.
export function computeAuthorIdRangeYearStats(
  books: Iterable<CachedBook>,
  opts: { rangeSize?: number; minYear?: number } = {}
): AuthorIdRangeYearStatsResult {
  const rangeSize = opts.rangeSize ?? DEFAULT_RANGE_SIZE;
  const minYear = opts.minYear ?? DEFAULT_MIN_YEAR;
  if (!Number.isFinite(rangeSize) || rangeSize <= 0) {
    throw new Error(`rangeSize must be a positive number (got ${rangeSize})`);
  }

  // author_id -> earliest qualifying year
  const earliestByAuthor = new Map<number, number>();
  for (const book of books) {
    if (book.isBad) continue;
    const authorId = parseAuthorId(book.authorId);
    if (authorId == null) continue;
    const year = extractYear(book.published);
    if (year == null || year < minYear) continue;
    const prev = earliestByAuthor.get(authorId);
    if (prev == null || year < prev) earliestByAuthor.set(authorId, year);
  }

  const byRange = new Map<number, number[]>();
  for (const [authorId, earliestYear] of earliestByAuthor) {
    const rangeStart = Math.floor(authorId / rangeSize) * rangeSize;
    let arr = byRange.get(rangeStart);
    if (!arr) {
      arr = [];
      byRange.set(rangeStart, arr);
    }
    arr.push(earliestYear);
  }

  const ranges: AuthorIdRangeYearStat[] = [...byRange.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rangeStart, years]) => {
      const m = mode(years);
      const sorted = [...years].sort((a, b) => a - b);
      return {
        rangeStart,
        rangeEnd: rangeStart + rangeSize - 1,
        authors: years.length,
        medianEarliestYear: median(sorted),
        modeEarliestYear: m.value,
        modeCount: m.count,
        minEarliestYear: sorted.length ? sorted[0] : null,
        maxEarliestYear: sorted.length ? sorted[sorted.length - 1] : null,
      };
    });

  return {
    rangeSize,
    minYear,
    totalAuthors: earliestByAuthor.size,
    ranges,
  };
}

export function formatRangeLabel(rangeStart: number, rangeSize: number): string {
  const end = rangeStart + rangeSize - 1;
  const fmt = (n: number) => {
    if (n % 1_000_000 === 0) return `${n / 1_000_000}M`;
    if (n % 1_000 === 0) return `${n / 1_000}k`;
    return String(n);
  };
  // Use a readable "3,000,000-3,499,999" style with commas for clarity.
  return `${formatNum(rangeStart)}-${formatNum(end)}`;
}

export async function runAuthorIdRangeYearStats(opts: { rangeSize?: number; minYear?: number } = {}): Promise<void> {
  const result = computeAuthorIdRangeYearStats(iterateBooks(), opts);
  const { rangeSize, minYear, totalAuthors, ranges } = result;

  console.log(chalk.cyan.bold('\n📊 Author ID Range — Earliest Publication Year Stats'));
  console.log(chalk.gray(`   Per author (by author_id): earliest cached publication year, ignoring years < ${minYear}.`));
  console.log(chalk.gray(`   Range size: ${formatNum(rangeSize)} author IDs. Qualifying authors: ${formatNum(totalAuthors)}.`));

  const header = {
    range: 'AUTHOR ID RANGE',
    authors: 'AUTHORS',
    median: 'MEDIAN',
    mode: 'MODE',
    modeCount: 'MODE N',
    min: 'MIN',
    max: 'MAX',
  };
  const rows = ranges.map(r => ({
    range: formatRangeLabel(r.rangeStart, rangeSize),
    authors: formatNum(r.authors),
    median: r.medianEarliestYear == null ? '-' : String(r.medianEarliestYear),
    mode: r.modeEarliestYear == null ? '-' : String(r.modeEarliestYear),
    modeCount: r.modeEarliestYear == null ? '-' : formatNum(r.modeCount),
    min: r.minEarliestYear == null ? '-' : String(r.minEarliestYear),
    max: r.maxEarliestYear == null ? '-' : String(r.maxEarliestYear),
  }));

  const w = {
    range: Math.max(header.range.length, ...rows.map(r => r.range.length)),
    authors: Math.max(header.authors.length, ...rows.map(r => r.authors.length)),
    median: Math.max(header.median.length, ...rows.map(r => r.median.length)),
    mode: Math.max(header.mode.length, ...rows.map(r => r.mode.length)),
    modeCount: Math.max(header.modeCount.length, ...rows.map(r => r.modeCount.length)),
    min: Math.max(header.min.length, ...rows.map(r => r.min.length)),
    max: Math.max(header.max.length, ...rows.map(r => r.max.length)),
  };

  const rule = '-'.repeat(w.range + w.authors + w.median + w.mode + w.modeCount + w.min + w.max + 18);
  console.log(chalk.gray(rule));
  console.log(chalk.white(
    `${header.range.padEnd(w.range)} | ${header.authors.padStart(w.authors)} | ${header.median.padStart(w.median)} | ${header.mode.padStart(w.mode)} | ${header.modeCount.padStart(w.modeCount)} | ${header.min.padStart(w.min)} | ${header.max.padStart(w.max)}`
  ));
  console.log(chalk.gray(rule));

  for (const r of rows) {
    console.log(
      `${chalk.white(r.range.padEnd(w.range))} | ${chalk.yellow(r.authors.padStart(w.authors))} | ${chalk.cyan(r.median.padStart(w.median))} | ${chalk.green(r.mode.padStart(w.mode))} | ${chalk.gray(r.modeCount.padStart(w.modeCount))} | ${chalk.gray(r.min.padStart(w.min))} | ${chalk.gray(r.max.padStart(w.max))}`
    );
  }

  console.log(chalk.gray(rule));
  console.log(chalk.cyan.bold(`Ranges: ${formatNum(ranges.length)}   Authors: ${formatNum(totalAuthors)}`));
}
