import chalk from 'chalk';
import { getDb } from './db.ts';
import { isThrottleError } from './listMetaBackfill.ts';
import { recordListCheck, type ListCheckOutcome } from './listChecks.ts';
import {
  scrapeListBooksDetailed,
  type ListCompletionReason,
  type ScrapeListBooksOptions,
  type ScrapeListBooksResult,
} from './scraper.ts';
import { delay, isConnectivityError, parseDelayRange, withConnectivityProbe } from './utils.ts';

export type ListBookBackfillOrder = 'discovery' | 'id' | 'size' | 'stale';

export interface SelectListBookBackfillOptions {
  onlyWalked?: boolean;
  freshDays?: number;
  order?: ListBookBackfillOrder;
  now?: Date;
}

export interface ListBookBackfillOptions extends SelectListBookBackfillOptions {
  limit?: number;
  maxPages?: number;
  dryRun?: boolean;
  // Test hooks. Production uses the real list-page reader and conservative
  // waits; hooks exist so unit tests never touch the network or sleep.
  wait?: () => Promise<void>;
  waitBetweenPages?: () => Promise<void>;
  scrapeList?: (
    listId: string,
    maxPages: number,
    source: string,
    options: ScrapeListBooksOptions,
  ) => Promise<ScrapeListBooksResult>;
}

export interface ListBookBackfillResult {
  listId: string;
  listName?: string;
  pagesRead: number;
  books: number;
  completionReason: ListCompletionReason;
  reconcileEligible: boolean;
  outcome: ListCheckOutcome;
  elapsedMs: number;
}

const SOURCE = 'list_book_backfill';
const DEFAULT_FRESH_DAYS = 30;
const DEFAULT_MAX_PAGES = 100; // Goodreads' reachable cap; the scraper enforces it too.
const GONE_SKIP_DAYS = 30;
const ORDERS: ReadonlySet<string> = new Set(['discovery', 'id', 'size', 'stale']);

// The volume here is ~117k page reads, so the default is deliberately above
// delay()'s 0.1s lower bound. Both ranges are env-configurable, and tests inject
// no-op waits explicitly instead of relying on env parsing.
const pageDelayRange = (): [number, number] =>
  parseDelayRange(process.env.GOODREADS_LIST_BOOK_BACKFILL_PAGE_DELAY_MS, 1000, 2000);
const listDelayRange = (): [number, number] =>
  parseDelayRange(process.env.GOODREADS_LIST_BOOK_BACKFILL_DELAY_MS, 1000, 2000);

const positiveInt = (value: number | undefined, fallback: number): number =>
  value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;

const cutoffIso = (now: Date, days: number): string =>
  new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

const fmtDuration = (ms: number): string => {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
};

const listLabel = (listId: string, listName?: string): string =>
  listName ? `${chalk.cyan(listName)} (${chalk.gray(listId)})` : chalk.cyan(listId);

const outcomeLabel = (outcome: ListCheckOutcome): string => {
  if (outcome === 'ok') return chalk.green(outcome);
  if (outcome === 'gone') return chalk.yellow(outcome);
  if (outcome === 'error' || outcome === 'throttled') return chalk.red(outcome);
  return chalk.yellow(outcome); // capped
};

const errorMessage = (error: unknown): string | undefined => {
  if (error === undefined || error === null) return undefined;
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 500);
};

const resultStatus = (result: ScrapeListBooksResult): number | undefined =>
  result.lastStatus ?? (result.error as any)?.response?.status ?? undefined;

function throttleFromResult(result: ScrapeListBooksResult): unknown | undefined {
  const status = resultStatus(result);
  if (status === 202 || status === 403 || status === 429) {
    return Object.assign(new Error(`Goodreads throttled (HTTP ${status}) on list page`), {
      response: { status },
    });
  }
  // scrapeListBooksDetailed catches fetch errors and returns them; rethrow here
  // so withConnectivityProbe sees connectivity failures and throttles abort.
  if (isThrottleError(result.error)) return result.error;
  if (typeof result.error === 'string' && /throttl|202 \(accepted\)/i.test(result.error)) {
    return new Error(result.error);
  }
  return undefined;
}

function outcomeFromResult(result: ScrapeListBooksResult): {
  outcome: ListCheckOutcome;
  error?: string;
} {
  const status = resultStatus(result);
  if (status === 404 || status === 410) return { outcome: 'gone' };
  if (result.completionReason === 'site-cap') return { outcome: 'capped' };
  if (result.reconcileEligible || result.completionReason === 'natural') return { outcome: 'ok' };
  if (result.completionReason === 'user-cap') {
    return { outcome: 'error', error: 'partial walk stopped at --max-pages (no reconciliation)' };
  }
  if (result.completionReason === 'empty-page') {
    return { outcome: 'error', error: 'list page contained no books; no reconciliation' };
  }
  if (result.completionReason === 'repeat-page') {
    return { outcome: 'error', error: 'Goodreads repeated a list page; no reconciliation' };
  }
  return {
    outcome: 'error',
    error: errorMessage(result.error) ?? `list walk failed (${result.completionReason})`,
  };
}

// Candidate selection is one row per known list id. `first_discovery` is only
// an ordering hint; the freshness test is the COALESCE of the two reconciliation
// watermarks. list_walk is created lazily by the browser walker, so it and its
// watermark columns are included only when present on this DB.
export function selectListBookBackfillCandidates(
  options: SelectListBookBackfillOptions = {},
): string[] {
  const db = getDb();
  const order = options.order ?? 'discovery';
  if (!ORDERS.has(order)) {
    throw new Error(`Unknown list-book-backfill order: ${order}`);
  }
  const now = options.now ?? new Date();
  const freshDays = positiveInt(options.freshDays, DEFAULT_FRESH_DAYS);
  const params = {
    cutoff: cutoffIso(now, freshDays),
    goneCutoff: cutoffIso(now, GONE_SKIP_DAYS),
    onlyWalked: options.onlyWalked ? 1 : 0,
    order,
  };

  const walkTable = db
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='list_walk'")
    .get() as { present: number } | undefined;
  const walkCols = walkTable
    ? (db.prepare('PRAGMA table_info(list_walk)').all() as { name: string }[])
    : [];
  const hasWalkWatermark = walkCols.some((col) => col.name === 'last_reconciled_at');
  const walkWatermark = hasWalkWatermark ? 'w.last_reconciled_at' : 'NULL';

  const sources = [
    `SELECT list_id, first_seen AS first_discovery, 0 AS walked
       FROM list_meta
      WHERE list_id IS NOT NULL AND list_id <> ''`,
    `SELECT list_id, first_scraped AS first_discovery, 0 AS walked
       FROM list_scrapes
      WHERE list_id IS NOT NULL AND list_id <> ''`,
    `SELECT list_id, NULL AS first_discovery, 0 AS walked
       FROM lists
      WHERE list_id IS NOT NULL AND list_id <> ''`,
    `SELECT list_id, MIN(first_seen) AS first_discovery, 0 AS walked
       FROM list_tags
      WHERE list_id IS NOT NULL AND list_id <> ''
      GROUP BY list_id`,
    `SELECT list_id, first_sitemap_date AS first_discovery, 0 AS walked
       FROM list_sitemap_lists
      WHERE list_id IS NOT NULL AND list_id <> ''`,
  ];
  if (walkTable) {
    sources.push(
      `SELECT list_id, MIN(scraped_at) AS first_discovery, 1 AS walked
         FROM list_walk
        WHERE list_id IS NOT NULL AND list_id <> ''
        GROUP BY list_id`,
    );
  }

  const rows = db.prepare(`
    WITH known AS (
      ${sources.join('\n      UNION ALL\n      ')}
    ),
    ids AS (
      SELECT list_id,
             MIN(first_discovery) AS first_discovery,
             MAX(walked) AS walked
        FROM known
       GROUP BY list_id
    ),
    selected AS (
      SELECT ids.list_id,
             ids.first_discovery,
             ids.walked,
             m.num_books AS num_books,
             COALESCE(s.last_reconciled_at, ${walkWatermark}) AS reconciled_at
        FROM ids
        LEFT JOIN list_meta m ON m.list_id = ids.list_id
        LEFT JOIN list_scrapes s ON s.list_id = ids.list_id
        ${walkTable ? 'LEFT JOIN list_walk w ON w.list_id = ids.list_id' : ''}
    )
    SELECT list_id
      FROM selected
     WHERE (@onlyWalked = 0 OR COALESCE(walked, 0) = 1)
       AND (reconciled_at IS NULL OR reconciled_at < @cutoff)
       AND NOT EXISTS (
         SELECT 1 FROM list_checks c
          WHERE c.list_id = selected.list_id
            AND c.outcome = 'gone'
            AND c.checked_at >= @goneCutoff
       )
     ORDER BY
       CASE WHEN @order = 'discovery' THEN (first_discovery IS NULL) END ASC,
       CASE WHEN @order = 'discovery' THEN first_discovery END ASC,
       CASE WHEN @order = 'stale' THEN (reconciled_at IS NULL) END DESC,
       CASE WHEN @order = 'stale' THEN reconciled_at END ASC,
       CASE WHEN @order = 'size' THEN (num_books IS NULL) END ASC,
       CASE WHEN @order = 'size' THEN num_books END DESC,
       CASE WHEN @order = 'id' THEN CAST(list_id AS INTEGER) END ASC,
       list_id ASC
  `).all(params) as { list_id: string }[];
  return rows.map((row) => row.list_id).filter((id) => !!id);
}

export async function runListBookBackfill(
  options: ListBookBackfillOptions = {},
): Promise<ListBookBackfillResult[]> {
  const dryRun = !!options.dryRun;
  console.log(chalk.cyan.bold('\n📚 List book backfill'));

  const candidates = selectListBookBackfillCandidates(options);
  console.log(
    chalk.gray(`   ${candidates.length.toLocaleString()} known list(s) need a full membership walk`),
  );
  if (candidates.length === 0) {
    console.log(chalk.green('   ✅ Every known list was reconciled recently — nothing to do.'));
    return [];
  }

  const limit = positiveInt(options.limit, candidates.length);
  const maxPages = positiveInt(options.maxPages, DEFAULT_MAX_PAGES);
  const queue = candidates.slice(0, limit);
  console.log(
    chalk.gray(
      `   Walking ${queue.length.toLocaleString()} list(s), up to ${maxPages} page(s) each${
        dryRun ? ' (DRY RUN — reading nothing)' : ''
      }`,
    ),
  );
  console.log(chalk.gray('------------------------------------------'));

  if (dryRun) {
    queue.slice(0, 50).forEach((id, i) => console.log(chalk.gray(`   ${i + 1}. ${id}`)));
    if (queue.length > 50) console.log(chalk.gray(`   … and ${queue.length - 50} more`));
    console.log(chalk.yellow(`\n   Dry run — ${queue.length} list(s) would be walked. Pass without --dryRun to backfill.`));
    return [];
  }

  const waitForList = options.wait ?? (() => delay(...listDelayRange()));
  const waitForPage = options.waitBetweenPages ?? (() => delay(...pageDelayRange()));
  const scrapeList = options.scrapeList ?? scrapeListBooksDetailed;
  const pace = async (index: number): Promise<void> => {
    if (index < queue.length - 1) await waitForList();
  };

  const results: ListBookBackfillResult[] = [];
  const runStart = Date.now();
  let ok = 0;
  let capped = 0;
  let gone = 0;
  let partial = 0;
  let failed = 0;

  for (let i = 0; i < queue.length; i++) {
    const listId = queue[i];
    const started = Date.now();

    let result: ScrapeListBooksResult;
    try {
      result = await withConnectivityProbe(async () => {
        const walked = await scrapeList(listId, maxPages, SOURCE, {
          waitBetweenPages: waitForPage,
        });
        const throttle = throttleFromResult(walked);
        if (throttle) throw throttle;
        if (isConnectivityError(walked.error)) throw walked.error;
        return walked;
      }, { label: `list ${listId}` });
    } catch (error) {
      if (isConnectivityError(error)) throw error;
      if (isThrottleError(error)) {
        recordListCheck({
          listId,
          source: SOURCE,
          outcome: 'throttled',
          httpStatus: (error as any)?.response?.status,
          error: errorMessage(error),
        });
        console.log(
          chalk.red.bold(
            `\n   🛑 Goodreads throttled on list ${listId} — stopping. Progress is saved; re-run later to continue.`,
          ),
        );
        throw error;
      }
      failed++;
      recordListCheck({
        listId,
        source: SOURCE,
        outcome: 'error',
        httpStatus: (error as any)?.response?.status,
        error: errorMessage(error),
      });
      console.log(
        `   ⏭  [${i + 1}/${queue.length}] ${listLabel(listId)} — ${chalk.red(errorMessage(error) ?? 'failed')}`,
      );
      await pace(i);
      continue;
    }

    const { outcome, error: outcomeError } = outcomeFromResult(result);
    const status = resultStatus(result);
    recordListCheck({
      listId,
      source: SOURCE,
      outcome,
      httpStatus: status,
      error: outcomeError,
    });

    if (outcome === 'gone') gone++;
    else if (outcome === 'error') {
      if (result.completionReason === 'user-cap' || result.completionReason === 'empty-page' || result.completionReason === 'repeat-page') partial++;
      else failed++;
    } else if (outcome === 'capped') capped++;
    else ok++;

    if (outcome === 'ok' || outcome === 'capped') {
      results.push({
        listId,
        listName: result.listName,
        pagesRead: result.pagesRead,
        books: result.books.length,
        completionReason: result.completionReason,
        reconcileEligible: result.reconcileEligible,
        outcome,
        elapsedMs: Date.now() - started,
      });
    }
    console.log(
      `   [${i + 1}/${queue.length}] ${listLabel(listId, result.listName)} — ${outcomeLabel(outcome)} · ${result.pagesRead} page(s) · ${result.books.length} book(s) · ${fmtDuration(Date.now() - started)}`,
    );
    await pace(i);
  }

  console.log(chalk.cyan.bold('\n🏁 List book backfill complete'));
  console.log(
    chalk.gray(
      `   ${ok.toLocaleString()} complete · ${capped.toLocaleString()} capped · ${partial.toLocaleString()} partial · ${gone.toLocaleString()} gone · ${failed.toLocaleString()} failed · ${fmtDuration(Date.now() - runStart)}`,
    ),
  );
  const remaining = selectListBookBackfillCandidates(options).length;
  if (remaining > 0) {
    console.log(
      chalk.gray(`   Still queued: ${remaining.toLocaleString()} list(s). Re-run the same command to continue.`),
    );
  } else {
    console.log(chalk.gray('   Queue empty — re-running now finds nothing to do.'));
  }
  console.log(chalk.gray('------------------------------------------'));
  return results;
}
