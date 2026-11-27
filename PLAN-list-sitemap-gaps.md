# PLAN-list-sitemap-gaps

A report of Goodreads lists that are **not in the latest complete list sitemap**
but are still reachable, plus a polite checker that refreshes their metadata and
records the outcome. Modeled on `PLAN-list-sitemap-monitor.md` and the existing
`lists/most-recently-updated.html` report.

## Goal (the user's words, condensed)

- Generate a list of lists not on the list site map.
- Record a **last sitemap date** per list (the current shard generation has
  `index_lastmod` on 2026-11-21).
- Otherwise match the `most-recently-updated.html` columns: `Changes`, `List`,
  `Books`, `Voters`, `Likes`, `Created`, `Creator`.
- A list only really counts if it is still reachable and we re-read it since the
  sitemap snapshot; record that read/check date and show a `Last verified`
  column in the report.
- To know what still needs checking, we must persist per-list read errors. Today
  we do not — failures only go to `listSitemapMonitor.log`.

## Decisions (confirmed 2026-11-22)

1. **Report scope**: verified reachable only, plus a "no errors past a
   threshold" rule — at most 3 failure outcomes in the trailing 30 days
   (configurable via `--maxRecentErrors` / `--recentErrorWindowDays`).
   Unchecked, failed, and `gone` lists stay in the checker queue. A `Last
   verified` column shows the freshness of each published row.
2. **Check depth**: page-1 metadata read only (`/list/show/<id>?page=1`). A full
   book crawl is not part of this checker and remains an explicit follow-up.
3. **Gap set**: include both dropped lists and lists never seen in any sitemap;
   the latter are distinguishable by a blank `Last sitemap` cell.

## Estimate (2026-11-22, from DB + monitor log; no new network reads)

- Known list ids (union of `list_scrapes`, `list_meta`, `list_tags`): **123,091**.
- Latest complete snapshot (`DATE(index_lastmod)=2026-11-14`, shards 399–401):
  **119,151 unique ids**. The log shows 0 duplicates, 0 unparseable, 0 missing
  `lastmod`, 0 failed, and **`new_ids=0` in all three shards** — every sitemap
  id was already in our DB when the pass ran.
- Therefore **~3,940 known lists are not in the latest complete sitemap**
  (123,091 − 119,151). Against the in-progress 11/21 snapshot (119,290 entries;
  133 already-new ids from shards 406/407) it is ~3,800–3,850.
- Of the ~3,940, **486** are already `meta_missing=1` (404/410) and will drop as
  `gone`, leaving **~3,450 potentially publishable** after page-1 verification
  and the trailing-window error rule (realistically ~3,200–3,450 rows, so the
  fixed 2000 cap will bite). Page-1 checking ~3,450 lists at 1–3 s pacing is
  roughly **2–3 hours** of polite crawling.

Why "not scraped since 2026-11-07" (55,701 lists) is not the gap:

- The 11/07 shards 394–396 downloaded **0 entries**; that generation is not a
  usable sitemap snapshot.
- 119,013 of 119,151 sitemap entries (99.9%) were classified `unchanged` and
  skipped on purpose — they are in the sitemap with an old `lastmod`, so an old
  `last_scraped` says nothing about membership.
- All 55,701 of those lists have `list_meta.last_seen >= 2026-11-07` (the
  metadata backfill started 11/08), so they were observed recently even though
  their full book crawl is old.
- A 90-day window is even less useful: all 123,088 scrapes and all 123,091
  `last_seen` values fall inside it. Scrape history starts 2026-09-09, only
  74 days back, so "not scraped in 90 days" returns **0**.

An exact per-id count requires re-downloading the three shards (~3.2 MB gz),
which was deliberately not done here because the monitor is currently active on
shard 405.

## Verified facts this plan relies on

- `list_scrapes(list_id, first_scraped, last_scraped, num_scraped,
  num_books_scraped)` already records **completed full crawls**. It is written by
  `upsertListScrape()`; `list_sitemap_monitor` only advances it on `completed` or
  404/410.
- `list_meta(list_id, num_books, num_voters, last_changed, num_changed,
  last_seen, ...)` already records page-1 header metadata on **every** read,
  including partial crawls and `listMetaBackfill`. `last_seen` is observation
  time; `last_changed`/`num_changed` are the report-facing change ledger.
- The monitor currently writes **no per-list sitemap membership**: only
  `list_sitemap_files` shard-level cursors/counters. There is no way today to ask
  "when was this list last in the sitemap?"
- Sitemap shard ids drift. Current DB has old 394–396 rows (0 entries) and:
  - 399/400/401: `index_lastmod` 2026-11-14, `status=done`, 119,151 entries,
    completed 2026-11-21.
  - 405/406/407: `index_lastmod` **2026-11-21**, entries 47,363 / 45,284 /
    26,643; 406+407 are `done`, **405 is still `in_progress`** at cursor #652.
  - Therefore the 2026-11-21 snapshot is *not complete yet*. The latest complete
    snapshot by `index_lastmod` is 2026-11-14. Snapshot date must come from
    `DATE(index_lastmod)`, not from `pass_completed_at`.
- Per-list fetch failures are currently ephemeral:
  - `scrapeListBooksDetailed()` returns `{ completed, lastStatus, error }`;
    the monitor writes failures to JSONL only.
  - `listMetaBackfill` marks terminal 404/410 as `list_meta.meta_missing=1` but
    does not persist transient throttles/errors.
- Report plumbing is reusable: `loadListUpdatedRows()` /
  `renderListUpdatedTable()` / `LIST_UPDATED_SORT_SCRIPT` already implement the
  exact columns and client-side sorting. The fixed cap is 1000.
- Do **not** write the `lists` table: `saveState()` deletes and rebuilds it.
- New tables must be declared in `EXPORT_TABLES ∪ EXCLUDED_TABLES`
  (`exportData.ts`) and `REPORTED_TABLES ∪ IGNORED_TABLES` (`fieldCoverage.ts`).

## Definitions

- **Sitemap snapshot**: the set of shards sharing one `DATE(index_lastmod)`.
  A snapshot is complete only when every shard discovered for that date has
  `status='done'`. Shard ids are always read from the index, never hard-coded.
- **Sitemap-gap list**: a list whose `last_sitemap_date` is older than the latest
  complete snapshot, or which has no sitemap row at all (known only from
  `list_scrapes` / `list_tags` / `list_meta`).
- **Verified reachable**: last check outcome `ok` (HTTP 200 and parseable page),
  from either the gap checker, the sitemap monitor, or the metadata backfill.
  Each `ok` stamps a **Last verified** date (`list_checks.last_verified_at`).
- **Needs checking**: sitemap-gap list whose last successful read is older than
  the snapshot completion time, or whose last check was a transient failure.
- **Publishable verified gap**: a sitemap-gap list that (a) has been verified
  reachable, (b) whose latest check is not `gone`, and (c) has no more than
  `--maxRecentErrors` (default 3) failure outcomes (`error` / `throttled` /
  `gone`) in the trailing `--recentErrorWindowDays` (default 30). This is the
  "no errors past a threshold" rule: flaky lists are held back and return
  automatically once the errors age out. `Last verified` lets readers judge
  freshness.
- **Verified gap report**: publishable verified gaps. The report persists after
  checking; the "needs checking" set is the checker's work queue, not the
  published report.

## Data model

### 1. Snapshot ledger (operational)

Extend `list_sitemap_files` with `snapshot_date TEXT` and add one small table:

```sql
CREATE TABLE IF NOT EXISTS list_sitemap_snapshots (
  snapshot_date TEXT PRIMARY KEY,   -- DATE(index_lastmod), e.g. 2026-11-21
  shard_count   INTEGER NOT NULL,
  entries       INTEGER,
  first_seen_at TEXT NOT NULL,
  completed_at  TEXT,
  status        TEXT NOT NULL       -- in_progress | done
);
```

`beginListSitemapPass()` registers the shard's snapshot; `completeListSitemapPass()`
marks the snapshot `done` only when all shards for that date are done. The
2026-11-21 snapshot stays `in_progress` until shard 405 finishes.

### 2. Per-list sitemap membership (report-facing, exported)

```sql
CREATE TABLE IF NOT EXISTS list_sitemap_lists (
  list_id              TEXT PRIMARY KEY,
  first_sitemap_date   TEXT NOT NULL,
  last_sitemap_date    TEXT NOT NULL,
  last_sitemap_lastmod TEXT
);
```

Upserted in **batched single statements** (500 ids per `INSERT ... VALUES ...
ON CONFLICT`) as each shard is parsed; never one `.run()` per list inside a read
iterator, never a wrapping `db.transaction`. `first_sitemap_date` only moves
backwards if an older snapshot is replayed; `last_sitemap_date` only moves
forwards; `last_sitemap_lastmod` keeps the newest `lastmod`. Idempotent for lock
retries and re-walks.

Add to `EXPORT_TABLES` and `importData.ts` with monotonic merge (earliest first,
latest last, newest lastmod; never re-stamp first). This keeps the report
reproducible from a sanitized export.

### 3. Per-list check outcomes (operational, excluded/ignored)

```sql
-- Latest state: drives the checker's work queue and the report's Last verified.
CREATE TABLE IF NOT EXISTS list_checks (
  list_id          TEXT PRIMARY KEY,
  checked_at       TEXT NOT NULL,
  source           TEXT NOT NULL,   -- sitemap_gap_checker | list_sitemap_monitor | list_meta_backfill
  outcome          TEXT NOT NULL,   -- ok | gone | throttled | error | capped
  http_status      INTEGER,
  error            TEXT,
  last_verified_at TEXT             -- newest outcome='ok' timestamp
);

-- Append-only outcome events: lets the report compute the trailing-window
-- error count exactly, without a counter/window-reset state machine. Writes
-- are paced (1-3 s apart), so volume stays small.
CREATE TABLE IF NOT EXISTS list_check_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  list_id     TEXT NOT NULL,
  checked_at  TEXT NOT NULL,
  source      TEXT NOT NULL,
  outcome     TEXT NOT NULL,
  http_status INTEGER,
  error       TEXT
);
CREATE INDEX IF NOT EXISTS idx_list_check_events_list_time
  ON list_check_events(list_id, checked_at);
```

Single-statement autocommit upsert for `list_checks`; plain autocommit insert for
events. Written by all three read paths so "still reachable" and "last failed
attempt" are durable. `ok` also implies `upsertListMeta()` ran, so
`list_meta.last_seen` and the change ledger advance. Add both tables to
`EXCLUDED_TABLES` and `IGNORED_TABLES`.

## Checker flow (`src/listSitemapGapCheck.ts`, command `list-sitemap-gap-check`)

1. Resolve the latest **complete** snapshot (default: auto; `--snapshot
   YYYY-MM-DD` to pin one, `--allow-incomplete` to override with a warning).
2. Build the candidate queue with a bounded SQL query (not a full-table load):
   - known list ids from `list_scrapes`, `list_meta`, `list_tags`;
   - `last_sitemap_date < snapshot_date` OR no `list_sitemap_lists` row;
   - not already verified since `snapshot.completed_at`
     (`list_scrapes.last_scraped` or `list_meta.last_seen` newer → skip);
   - last check is `NULL`, older than the snapshot, or `error`/`throttled`.
3. For each candidate, read **page 1 only** (`/list/show/<id>?page=1`) with the
   configured cookie, reusing the fetch helper extracted from
   `listMetaBackfill`. Page 1 is enough for reachability and the metadata
   columns; a full book crawl is a separate, much more expensive decision.
4. Record `list_checks` (latest state) **and** an append-only
   `list_check_events` row for every attempt:
   - HTTP 200 + parseable meta → `ok`, set `last_verified_at`, call
     `upsertListMeta()`, optionally tags;
   - 404/410 → `gone`, also set `list_meta.meta_missing=1`;
   - 202/403/429 → `throttled`, **abort the run** (same rule as
     `listMetaBackfill`: no marching into a block, no unbounded retry);
   - connectivity error → connectivity probe/wait, save progress, exit with
     cursor/queue state intact;
   - other failure → `error`, continue.
5. Pace every path with 1–3 s between lists, reusing `delay()` and
   `withConnectivityProbe()`. No new hammering; `--dryRun`, `--limit`,
   `--maxMinutes`, `--maxRecentErrors` (3), `--recentErrorWindowDays` (30),
   resumable checkpoint.

The monitor and backfill should call the same `listChecks` upsert so a list
successfully scraped by `list_sitemap_monitor` is not re-checked by the gap
checker.

## Static report

- Id: `lists/missing-from-sitemap`, title `Lists — Missing From Sitemap`,
  nav label `Missing From Sitemap`, inserted after `Most Recently Updated`.
- Columns: `#`, **`Last sitemap`**, **`Last verified`**, `Changes`, `List`,
  `Books`, `Voters`, `Likes`, `Created`, `Creator`. `Last sitemap` replaces
  `Last changed`; `Last verified` is added so readers can see how fresh the
  reachability check is. All other columns and Goodreads links match the
  updated-lists report. Blank `Last sitemap` means "never seen in any sitemap".
- Loader: join `list_meta` + `list_scrapes` + `list_sitemap_lists` +
  `list_checks`; filter to the gap predicate above, `outcome != 'gone'`,
  `last_verified_at IS NOT NULL`, and a trailing-window error count
  (`list_check_events` where outcome in `error`/`throttled`/`gone` and
  `checked_at` within the window) `<= --maxRecentErrors`; order by
  `last_sitemap_date DESC, list_id ASC`; fixed 2000 cap.
- Unlike `most-recently-updated`, do **not** exclude `num_changed=0` lists: a
  newly discovered gap can legitimately have no observed change yet.
- Reuse/generalize `LIST_UPDATED_SORT_SCRIPT` for sortable columns:
  `Last sitemap`, `Last verified`, `Changes`, `Books`, `Voters`, `Likes`
  (ties by list id).
- Intro copy should name the snapshot date ("against the 2026-11-14 sitemap"
  until 405 completes), the verification window/threshold, and the count of
  withheld flaky lists so a stale or over-filtered snapshot is obvious.

## Code changes

- `src/db.ts`: four table additions (`list_sitemap_snapshots`,
  `list_sitemap_lists`, `list_checks`, `list_check_events`) + migrations above.
- `src/listSitemap.ts`: `snapshotDateOf(shard)`, snapshot completeness helper.
- `src/listSitemapStore.ts`: batched membership upsert, snapshot accessors.
- `src/listSitemapMonitor.ts`: write snapshot_date, membership rows, and
  `list_checks`/events outcomes; keep existing cursor/resume behavior.
- `src/listMetaBackfill.ts`: extract shared page-1 fetch; record check outcomes.
- `src/listChecks.ts` (new): durable outcome/event upserts + shared status
  constants.
- `src/listSitemapGapCheck.ts`, `src/index.ts`, `package.json`,
  `listSitemapGapCheck.sh`: new CLI.
- `src/publishSite.ts`, `src/publishSite.test.ts`: report + nav + sort tests.
- `src/exportData.ts`, `src/importData.ts`, `src/fieldCoverage.ts` (+ tests):
  table-declaration invariants and import merge.
- Do not modify `saveState()`/`lists`, existing scrapers' cookie behavior, or
  the sitemap monitor's completion rules.

## Tests (unit, offline)

- Snapshot date from `index_lastmod`, not `pass_completed_at`; 11-21 incomplete
  while 405 is `in_progress`; 11-14 chosen as latest complete.
- Batched membership upsert is idempotent and monotonic across re-walks.
- Candidate query: includes dropped + never-seen; excludes present-in-latest,
  already-scraped-since-snapshot, and `ok` checks; includes `error`/`throttled`.
- Checker: 200 updates meta + `ok` + `last_verified_at` + event; 404 sets gone +
  `meta_missing`; 202 aborts; connectivity saves progress; throttle never
  retried; pace asserted; exactly one event written per attempt.
- Report loader/renderer: exact columns including `Last verified`, 2000 cap,
  default order, client sort, nav placement; excludes `gone`, unverified, and
  lists exceeding the trailing-window error threshold; blank `Last sitemap`
  rows included.
- Schema invariant tests stay green; full `./runUnitTests.sh` gate.

## Backfill / rollout

1. Land schema + stores + tests; existing DB has no per-list sitemap history.
2. Re-walk current shards once (downloads only, ~3.2 MB gz) to seed
   `list_sitemap_lists` for 2026-11-14 and 2026-11-21. Old shard rows with 0
   entries cannot be reconstructed from the DB.
3. Run gap checker with `--dryRun --limit 20`, inspect candidates, then a small
   live batch; tune `--maxRecentErrors` / `--recentErrorWindowDays` if the
   withheld count is surprising.
4. Generate the static page only when asked; do not publish/upload implicitly.

## Effort

Moderate: roughly **1–2 focused days**. The report is a few hours because the
updated-lists renderer is reusable. The real work is snapshot definition,
per-list sitemap membership (and its backfill), and durable check outcomes
including the trailing-window error rule. Page-1-only checks were confirmed,
which keeps this from ballooning; a full-crawl variant would be substantially
more expensive.
