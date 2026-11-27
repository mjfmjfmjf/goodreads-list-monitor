import chalk from 'chalk';
import * as cheerio from 'cheerio';
import { getDb } from './db.ts';
import { loadConfig, upsertListMeta, upsertListTags } from './storage.ts';
import { parseListMeta, parseListTags } from './scraper.ts';
import { delay, isConnectivityError, withConnectivityProbe } from './utils.ts';
import { fetchListPageOnce, isThrottleError } from './listMetaBackfill.ts';
import { recordListCheck, type ListCheckOutcome } from './listChecks.ts';
import {
  getLatestCompleteListSitemapSnapshot,
  getListSitemapSnapshot,
  type ListSitemapSnapshotRow,
} from './listSitemapStore.ts';

export interface ListSitemapGapCheckOptions {
  dryRun?: boolean;
  snapshot?: string;
  allowIncomplete?: boolean;
  limit?: string | number;
  after?: string;
  maxMinutes?: string | number;
  maxRecentErrors?: string | number;
  recentErrorWindowDays?: string | number;
}

export interface ListSitemapGapCheckDeps {
  fetchPage?: (listId: string) => Promise<string>;
  probe?: <T>(fn: () => Promise<T>, opts?: { label?: string }) => Promise<T>;
  sleep?: () => Promise<void>;
  now?: () => number;
}

export interface ListSitemapGapCheckResult {
  snapshotDate: string;
  candidates: number;
  checked: number;
  ok: number;
  gone: number;
  failed: number;
  throttled: number;
  stoppedForConnectivity: boolean;
  stoppedForThrottle: boolean;
  stoppedForBudget: boolean;
  stoppedForTime: boolean;
  lastListId: string | null;
}

const positiveInt = (value: string | number | undefined, fallback: number, name: string): number => {
  const raw = value ?? fallback;
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) throw new Error(`${name} must be a positive integer`);
  return parsed;
};

const nonNegativeInt = (value: string | number | undefined, fallback: number, name: string): number => {
  const raw = value ?? fallback;
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${name} must be a non-negative integer`);
  return parsed;
};

function resolveSnapshot(options: ListSitemapGapCheckOptions): ListSitemapSnapshotRow {
  const snapshot = options.snapshot
    ? getListSitemapSnapshot(options.snapshot)
    : getLatestCompleteListSitemapSnapshot();
  if (!snapshot) {
    throw new Error(options.snapshot
      ? `Unknown sitemap snapshot ${options.snapshot} — re-walk the sitemap shards first`
      : 'No complete list sitemap snapshot found — re-walk the sitemap shards first');
  }
  if (snapshot.status !== 'done' && !options.allowIncomplete) {
    throw new Error(
      `Snapshot ${snapshot.snapshotDate} is still in_progress (${snapshot.shardCount} shards). `
      + 'Use --allowIncomplete to check against it anyway.',
    );
  }
  return snapshot;
}

// Bounded query with keyset resume. Candidate = a list we know about that is
// absent from (or older than) the snapshot and has not already been verified
// since that snapshot finished. One query per batch, never a full-table load.
export function selectGapCandidates(options: {
  snapshotDate: string;
  snapshotCompletedAt: string;
  after?: string;
  limit: number;
  maxRecentErrors?: number;
  recentErrorWindowDays?: number;
  now?: number;
}): string[] {
  const windowDays = options.recentErrorWindowDays ?? 30;
  const cutoff = new Date((options.now ?? Date.now()) - windowDays * 86_400_000).toISOString();
  const rows = getDb().prepare(`
    WITH known AS (
      SELECT list_id, MIN(first_scraped) AS first_seen FROM list_scrapes
       WHERE list_id IS NOT NULL AND list_id <> '' GROUP BY list_id
      UNION ALL
      SELECT list_id, NULL FROM list_meta
       WHERE list_id IS NOT NULL AND list_id <> ''
      UNION ALL
      SELECT DISTINCT list_id, NULL FROM list_tags
       WHERE list_id IS NOT NULL AND list_id <> ''
    ),
    grouped AS (
      SELECT list_id, MIN(first_seen) AS first_seen FROM known GROUP BY list_id
    ),
    recent_errors AS (
      SELECT list_id, COUNT(*) AS n
      FROM list_check_events
      WHERE checked_at >= @errorCutoff
        AND outcome IN ('error', 'throttled', 'gone')
      GROUP BY list_id
    )
    SELECT g.list_id
    FROM grouped g
    LEFT JOIN list_sitemap_lists l ON l.list_id = g.list_id
    LEFT JOIN list_checks c ON c.list_id = g.list_id
    LEFT JOIN list_scrapes s ON s.list_id = g.list_id
    LEFT JOIN list_meta m ON m.list_id = g.list_id
    LEFT JOIN recent_errors e ON e.list_id = g.list_id
    WHERE (l.list_id IS NULL OR l.last_sitemap_date < @snapshotDate)
      AND COALESCE(m.meta_missing, 0) = 0
      AND COALESCE(c.outcome, '') <> 'gone'
      AND (c.last_verified_at IS NULL OR c.last_verified_at < @snapshotCompletedAt)
      AND (s.last_scraped IS NULL OR s.last_scraped < @snapshotCompletedAt)
      AND COALESCE(e.n, 0) <= @maxRecentErrors
      AND g.list_id > @after
    ORDER BY g.list_id ASC
    LIMIT @limit
  `).all({
    snapshotDate: options.snapshotDate,
    snapshotCompletedAt: options.snapshotCompletedAt,
    after: options.after ?? '',
    limit: options.limit,
    errorCutoff: cutoff,
    maxRecentErrors: options.maxRecentErrors ?? 3,
  }) as { list_id: string }[];
  return rows.map((row) => row.list_id);
}

export async function runListSitemapGapCheck(
  options: ListSitemapGapCheckOptions = {},
  deps: ListSitemapGapCheckDeps = {},
): Promise<ListSitemapGapCheckResult> {
  const dryRun = !!options.dryRun;
  const limit = nonNegativeInt(options.limit, 0, '--limit');
  const maxMinutes = nonNegativeInt(options.maxMinutes, 0, '--maxMinutes');
  const maxRecentErrors = nonNegativeInt(options.maxRecentErrors, 3, '--maxRecentErrors');
  const recentErrorWindowDays = nonNegativeInt(options.recentErrorWindowDays, 30, '--recentErrorWindowDays');
  const fetchPage = deps.fetchPage ?? (async (listId: string) => {
    const cookie = (await loadConfig()).cookie;
    return fetchListPageOnce(listId, cookie);
  });
  const probe = deps.probe ?? withConnectivityProbe;
  const sleep = deps.sleep ?? delay;
  const now = deps.now ?? Date.now;
  const started = now();

  const snapshot = resolveSnapshot(options);
  const snapshotCompletedAt = snapshot.completedAt ?? new Date(now()).toISOString();
  const result: ListSitemapGapCheckResult = {
    snapshotDate: snapshot.snapshotDate,
    candidates: 0, checked: 0, ok: 0, gone: 0, failed: 0, throttled: 0,
    stoppedForConnectivity: false, stoppedForThrottle: false,
    stoppedForBudget: false, stoppedForTime: false,
    lastListId: options.after ?? null,
  };

  console.log(chalk.cyan.bold(dryRun ? '\nList sitemap gap check (dry run)' : '\nList sitemap gap check (apply)'));
  console.log(chalk.gray(
    `   snapshot=${snapshot.snapshotDate} (${snapshot.status}, ${snapshot.shardCount} shards, ${snapshot.entries ?? 0} entries) completed=${snapshotCompletedAt}`,
  ));

  const queue = selectGapCandidates({
    snapshotDate: snapshot.snapshotDate,
    snapshotCompletedAt,
    after: options.after,
    limit: limit > 0 ? limit : -1,
    // 0 means "no error filter" on the CLI; use an effectively unbounded
    // ceiling rather than dropping the bound from the SQL.
    maxRecentErrors: maxRecentErrors === 0 ? 1_000_000 : maxRecentErrors,
    recentErrorWindowDays,
    now: started,
  });
  result.candidates = queue.length;
  console.log(chalk.gray(`   ${queue.length.toLocaleString()} candidate list(s)`));

  if (dryRun) {
    queue.slice(0, 50).forEach((id, i) => console.log(chalk.gray(`   ${i + 1}. ${id}`)));
    if (queue.length > 50) console.log(chalk.gray(`   … and ${queue.length - 50} more`));
    console.log(chalk.yellow('\n   Dry run — no pages read, no outcomes recorded.'));
    return result;
  }

  console.log(chalk.gray('------------------------------------------'));

  for (let i = 0; i < queue.length; i++) {
    if (maxMinutes > 0 && now() - started >= maxMinutes * 60_000) {
      result.stoppedForTime = true;
      break;
    }
    const listId = queue[i];
    let html: string;
    try {
      html = await probe(() => fetchPage(listId), { label: `list ${listId}` });
    } catch (error: any) {
      if (isConnectivityError(error)) {
        result.stoppedForConnectivity = true;
        break;
      }
      const status = error?.response?.status;
      const throttled = isThrottleError(error);
      const isGone = status === 404 || status === 410;
      const outcome: ListCheckOutcome = throttled ? 'throttled' : isGone ? 'gone' : 'error';
      if (isGone) {
        try {
          upsertListMeta(listId, { metaMissing: true });
        } catch {
          // The durable outcome still matters even if the meta write lost a
          // lock race; a later pass will retry the flag.
        }
      }
      recordListCheck({
        listId, source: 'list_sitemap_gap_checker', outcome,
        httpStatus: status, error: String(error?.message ?? error).slice(0, 500),
      });
      if (throttled) {
        result.throttled++;
        result.lastListId = listId; // retry this one on resume
        result.stoppedForThrottle = true;
        console.log(chalk.red.bold(`\n   🛑 Goodreads throttled on list ${listId} — stopping. Progress is saved.`));
        break;
      }
      if (outcome === 'gone') result.gone++;
      else result.failed++;
      result.checked++;
      result.lastListId = listId;
      console.log(chalk.gray(`   ⏭  [${i + 1}/${queue.length}] list ${listId} — ${error?.message ?? 'failed'}`));
      if (i < queue.length - 1) await sleep();
      continue;
    }

    const $ = cheerio.load(html);
    const meta = parseListMeta($);
    const hasMeta = meta.numBooks != null || meta.numVoters != null || meta.numLikes != null
      || meta.createdAt != null || meta.createdAtRaw != null
      || meta.creatorId != null || meta.creatorName != null;
    let itemOutcome: ListCheckOutcome = 'ok';
    if (!hasMeta) {
      itemOutcome = 'error';
      recordListCheck({
        listId, source: 'list_sitemap_gap_checker', outcome: 'error',
        error: 'no parseable list metadata on page 1',
      });
    } else {
      try {
        upsertListMeta(listId, meta);
        const tags = parseListTags($);
        if (tags.length > 0) upsertListTags(listId, tags);
        recordListCheck({ listId, source: 'list_sitemap_gap_checker', outcome: 'ok' });
      } catch (error: any) {
        itemOutcome = 'error';
        recordListCheck({
          listId, source: 'list_sitemap_gap_checker', outcome: 'error',
          error: String(error?.message ?? error).slice(0, 500),
        });
      }
    }
    if (itemOutcome === 'ok') result.ok++;
    else result.failed++;
    result.checked++;
    result.lastListId = listId;
    console.log(chalk.gray(`   [${i + 1}/${queue.length}] list ${listId} — ${itemOutcome}`));
    if (i < queue.length - 1) await sleep();
  }

  if (result.checked >= queue.length && queue.length > 0 && limit > 0 && queue.length >= limit) {
    result.stoppedForBudget = true;
  }

  console.log(chalk.cyan.bold('\n🏁 List sitemap gap check complete'));
  console.log(chalk.gray(
    `   ${result.checked} checked · ${result.ok} ok · ${result.gone} gone · ${result.failed} failed · ${result.throttled} throttled`,
  ));
  if (result.lastListId) {
    console.log(chalk.gray(`   Resume with --after ${result.lastListId}`));
  }
  return result;
}
