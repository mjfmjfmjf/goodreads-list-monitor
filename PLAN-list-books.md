# PLAN: list ↔ book membership (`list_books`)

Created 2026/11/25. Stages 1–2 are implemented: schema, shared
upsert/reconcile helper, both existing list readers, and six static reports
(the four originally specified, plus `books/votes-vs-ratings` after the owner
clarified that the intended ratio was votes ÷ book ratings, plus
`books/high-rank-on-popular-lists` for books placed unusually high on many
large, well-voted lists). The paced `list-book-backfill` walker is implemented;
the normal entry point is the `listBookBackfill.sh` wrapper, with npm
`list-book-backfill` underneath it. The live backfill remains owner-run (the AI
does not run the scraper).
Offline unit suite passes; live verification is owner-run.

## Goal

Track which books appear on which Goodreads lists, with first/last observation,
a disappearance marker, and the per-book metadata shown on the list page:
votes, score, counted position, and the displayed (tie-aware) rank. Then publish
six fixed top-1000 reports: books on the most lists, books with the most votes
summed across lists, books with the highest score on a list, books with the
highest vote share on a list, books whose list votes exceed their Goodreads
rating count (a candidate coordinated-voting signal), and books holding top
ranks on many large, well-voted lists. A new paced "all lists" walker populates
the data;
it also refreshes the metadata/tags a list page exposes, but is not a book-detail
crawl.

## Facts established before planning

- `list_meta`: 123,367 list rows, 122,881 with `num_books`, sum = **11,714,835**
  books (avg 95/list, max 80,324). 486 rows have no count.
- `list_scrapes`: 123,364 lists, 44,224 with `num_books_scraped`, sum 5,919,866.
- `list_walk`: 2,913 lists, 607,199 declared / 584,240 walkable books.
- `lists.seen_book_ids`: 359 lists, 69,939 ids — the only existing book↔list
  data, but it has no timestamps or votes, so it is not a usable seed.
- Live 200 fetch of `/list/show/35177` (2026/11/25): all 100 parsed rows contain
  `<td valign="top" class="number">N</td>` (the displayed, score-based
  competition rank — global, not a page-local row index),
  `<a id="loading_link_…">N people voted</a>`, and `<a …>score: N</a>`.
  Row 1 was: counted position 1, reported rank 1, 32 people voted, score 3,070.
- Live 200 fetch of the user's tied-score list page 9
  (`/list/show/165313…?page=9`, 2026/11/25): 100 rows, counted positions
  801–900, but reported ranks 788, then 14×802, then 13×816, 12×829, 16×841,
  15×857, 15×872, 13×887, 900 — one score per group (133 down to 125), votes
  varying *within* a group (1/2/3). Goodreads uses competition ranking: a new
  group's rank = previous rank + previous group's row count. So `td.number` is
  NOT a row index. `#all_votes` rows also carry
  `<a onclick="…/list/list_book/<list_book_id>">`; that membership id is not
  needed for this feature.
- Goodreads exposes only the first 100 pages (~10,000 books) of any list
  (`PLAN-list-walk-harvest.md`). Reconciliation must be scoped to the *reachable*
  span; a list advertising 79k books can never be fully observed.

## Schema (new table)

```sql
CREATE TABLE IF NOT EXISTS list_books (
  list_id    TEXT    NOT NULL,
  book_id    TEXT    NOT NULL,
  first_seen TEXT    NOT NULL,   -- earliest observation, ISO UTC
  last_seen  TEXT    NOT NULL,   -- latest observation, ISO UTC
  gone_at    TEXT,               -- NULL = believed present; set = FIRST confirmed absent (cleared on reappearance)
  votes      INTEGER,            -- "N people voted" as of last_seen; NULL = never parsed/unknown
  score      INTEGER,            -- displayed "score: N" as of last_seen
  position   INTEGER,            -- counted row ordinal across the walk: (page-1)*100 + row index
  reported_rank INTEGER,         -- displayed td.number (score-based competition rank, tied books share it)
  PRIMARY KEY (list_id, book_id)
);
CREATE INDEX IF NOT EXISTS idx_list_books_active_book ON list_books(book_id) WHERE gone_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_list_books_votes_by_book ON list_books(book_id, votes) WHERE gone_at IS NULL AND votes IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_list_books_score_by_book ON list_books(book_id, score) WHERE gone_at IS NULL AND score IS NOT NULL;
```

- Prefer `gone_at` over a boolean: it answers "when" and derives
  `currently_present = (gone_at IS NULL)` without a second column.
- Reappearance clears `gone_at` (per request) and refreshes all four metrics,
  but only when the incoming sighting is strictly newer than the stored
  `last_seen`. An older replay cannot resurrect a book or overwrite newer data.
- `first_seen` is never re-stamped; `last_seen` is monotone (`MAX`). Because
  reconciliation uses `last_seen < @walkStartedAt`, callers must also clamp
  `@seenAt` to at least the newest `last_seen` for that list, or use a per-walk
  observed marker, so a future-dated row cannot escape reconciliation.
- `score` and `reported_rank` come straight from the displayed row. `position`
  is the *counted* ordinal: `(page - 1) * 100 + rowIndex` (1-based within page).
  These are different on lists with tied scores — see the live example below.
  All five per-observation fields describe the latest sighting; none is part of
  the primary key.
- Operational freshness ledger: add `last_reconciled_at TEXT` and
  `reachable_capped INTEGER NOT NULL DEFAULT 0` to `list_walk` (browser path)
  and `list_scrapes` (axios path). `reachable_capped` marks a walk that ended at
  Goodreads' 100-page cap. Both tables are already excluded from the sanitized
  export, so no new ledger table is needed.

## Writers and upsert semantics

Shared helper in a new `src/listBooks.ts`:

```sql
INSERT INTO list_books (list_id, book_id, first_seen, last_seen, gone_at, votes, score, position, reported_rank)
VALUES (@listId, @bookId, @seenAt, @seenAt, NULL, @votes, @score, @position, @reportedRank)
ON CONFLICT(list_id, book_id) DO UPDATE SET
  first_seen = MIN(list_books.first_seen, excluded.first_seen),
  last_seen  = MAX(list_books.last_seen, excluded.last_seen),
  -- Only a strictly newer sighting may change current-state fields. Replayed
  -- older HTML must not clear gone_at or overwrite newer metrics.
  gone_at = CASE
    WHEN excluded.last_seen > list_books.last_seen THEN NULL
    ELSE list_books.gone_at
  END,
  votes = CASE
    WHEN excluded.last_seen > list_books.last_seen
      THEN COALESCE(excluded.votes, list_books.votes)
    ELSE list_books.votes
  END,
  score = CASE
    WHEN excluded.last_seen > list_books.last_seen
      THEN COALESCE(excluded.score, list_books.score)
    ELSE list_books.score
  END,
  position = CASE
    WHEN excluded.last_seen > list_books.last_seen
      THEN COALESCE(excluded.position, list_books.position)
    ELSE list_books.position
  END,
  reported_rank = CASE
    WHEN excluded.last_seen > list_books.last_seen
      THEN COALESCE(excluded.reported_rank, list_books.reported_rank)
    ELSE list_books.reported_rank
  END;
```

- One autocommit `stmt.run()` per row, wrapped in `withDbLockRetry` — never a
  `db.transaction`, never inside a read iterator (SQLITE_NOTES.md).
- Missing/unparseable vote/score/position text stores NULL, not 0; an explicit
  "0 people voted" stores 0. A NULL metric never erases a previously known
  count. Callers pass the 1-based page number so `position` can be globalized.
- Call sites (both must upsert **every parsed book on the page before** the
  existing `shouldSkipBook` check, otherwise skipped-but-present books would be
  falsely marked gone):
  - `src/listWalker.ts` — browser walk, uses `parseListPage()`.
  - `src/scraper.ts` `scrapeListBooksDetailed()` — axios/cheerio path used by
    `list-tag-walk`, `list-tag-backfill`, `harvest-list`, `best-of-year`, audits,
    and sitemap checks. Add an explicit `reconcile` option (default false).
- `listSitemapMonitor` is the existing incremental driver: it calls
  `scrapeListBooksDetailed(id, Infinity, 'list_sitemap_monitor')` for entries
  classified `new`/`stale` (sitemap `lastmod > list_scrapes.last_scraped`, with
  the last scrape at least `--minAge` old). With this plan implemented it becomes
  the ongoing `list_books` updater; pass `reconcile = result.reconcileEligible`
  there, not `result.completed` (see the completion-signal note below).
  `--minAge 1` still skips `recent`, `unchanged`, `unknown`, and lists absent
  from the sitemap.
- Shallow page-1 freshness reads (`listMetaBackfill`, sitemap checks) may upsert
  the rows they actually see, but must NEVER reconcile.

## Reconciliation (marking absences)

Only after a *complete* read of the list's reachable span:

```sql
UPDATE list_books
   SET gone_at = @now
 WHERE list_id = @listId
   AND gone_at IS NULL
   AND last_seen < @walkStartedAt;
```

Gate — reconcile only when ALL are true:

1. fresh walk from page 1 (not a `status='started'` resume);
2. no budget/`--limit`/consecutive-throttle cap, no fetch error, no CAPTCHA bail;
3. page 1 parsed > 0 books and pagination ended naturally or at the 100-page cap;
4. the page parser did not produce an anomalous empty page mid-walk.

Completion signal — `scrapeListBooksDetailed()` must grow an explicit
`completionReason` (`natural`, `site-cap`, `user-cap`, `empty-page`, `repeat-page`, `error`)
and a `reconcileEligible` boolean. The existing `completed` flag stays as-is for
`list_scrapes` compatibility: today it is also set on an empty page or a
repeated page, and is left false when `--max-pages` stops a crawl. Reconciliation
uses **only** `reconcileEligible`. `--max-pages`/`--limit` are user budgets and
never reconcile; the Goodreads 100-page cap is a `site-cap` and may reconcile.

Do NOT reconcile on: partial `--list-max-pages` crawls, page-1-only reads, HTTP
202/403/429, hangs, empty/repeated pages, or `dryRun`. On capped-at-100 lists,
reconcile only rows we have ever seen (all rows are inside the reachable span),
set `reachable_capped = 1` in the ledger, and label the report as "reachable
span only".

Semantics — on a list longer than 100 pages, `gone_at` means "not observed in
the reachable top ~10,000", not necessarily "removed by the curator". The
ledger flag lets report intros and future filters distinguish that case.

`gone_at` is set only on the **first** confirmed absence (the `gone_at IS NULL`
predicate already enforces this) and is never re-stamped on later walks where
the book is still absent. Reappearance clears it, so a later disappearance gets
a new first date. Freshness of absence checks is kept separately in the ledger's
`last_reconciled_at`, not on the row.

One `UPDATE` per list touches at most ~10k rows, acceptable as a single
autocommit statement under WAL. Stamp `last_reconciled_at` in the same call
site's ledger update.

## Parsing changes

- `src/listPageParse.ts`: extend `ListBook` with `votes?: number`,
  `score?: number`, `reportedRank?: number`. Change `position` to mean the
  1-based row index on the page, computed from parse order — NOT `td.number`.
  Parse `reportedRank` from `td.number`, votes with
  `/([\d,]+)\s+(?:people|person)\s+voted/i`, and score with
  `/score:\s*([\d,]+)/i`; missing text stays undefined. Extend `ROW()` fixture
  in `listPageParse.test.ts` with a tied-rank page (e.g. counted positions 1–4
  with reported ranks 788/802/802/802, scores 133/132/132/132, votes 2/2/3/2),
  plus cases for 1 person / no votes / no score.
- `src/scraper.ts`: in the `.tableList .bookTitle` loop, read the enclosing
  `tr`'s `smallText` for votes/score and `td.number` for `reportedRank`; derive
  the row ordinal from loop order. Pass `page` into the upsert to globalize
  position.
- **Existing bug surfaced by this observation:** `listWalker.ts` resume uses
  `book.position` (currently `td.number`) as a row index
  (`globalOffset + book.position`, `effectiveResume`). On tied-score lists that
  number is 788–900 on page 9, so resume silently skips nothing and reprocesses
  rows. Switching `position` to the counted row index in the parser fixes the
  resume math; add a regression test for a tied-rank page.
- `src/listPagination.ts`: one real-anchor pagination rule shared by the browser
  walker and `scrapeListBooksDetailed()` (2026/11/25). The axios reader used to
  follow any `.next_page` element, including decorative last-page labels; that
  phantom page 2 then produced an `empty-page` outcome in `list-book-backfill`.
  Both readers now require a non-disabled `<a>` inside `.pagination` with an
  explicit `page=N` href (or `rel="next"`), so a one-page list finishes
  `natural` and reconciles normally. A genuinely empty page reached mid-walk
  remains non-reconcilable by design.
- `src/listPageTitle.ts`: shared `<title>` parser so `scrapeListBooksDetailed()`
  can return `listName` on page 1. `list-book-backfill` logs the cyan list name
  beside the id and colors the outcome (green ok, yellow capped/gone, red
  error/throttled); no schema change is needed.

## Reports

Add fixed-limit pages to `src/publishSite.ts` (limit 1000, like
`TAG_BOOK_REPORT_LIMIT`, not tied to `--limit`). Define constants
`LIST_BOOK_MIN_VOTERS = 50`, `LIST_BOOK_MIN_VOTES = 1`, and
`LIST_BOOK_RATING_SPLIT = 1000` next to the report definitions so the share
reports and rating buckets can be tuned in one place.

Per the owner's 2026/11/26 correction, **only** `most-lists` and
`most-list-votes` are split by cached ratings. Each now has a nav page for
fewer than 1000 ratings (`books/<report>-under-1000-ratings`) and one for 1000
or more (`books/<report>-1000-plus-ratings`); NULL ratings are treated as 0 and
land in the under bucket. Their original combined URLs are still published for
bookmarks but are not in the nav. `books/highest-list-score` is deliberately
unchanged and remains in the nav.

- `books/most-lists` (plus the two rating-bucketed variants) — `GROUP BY
  book_id` over active rows (`gone_at IS NULL`), ordered by list count desc,
  then book_id; show title (from `books`), count, and cached `#ratings`. Both
  numeric columns are click-to-sort client side. Answers "which books are
  curated most broadly?"
- `books/most-list-votes` (plus the two rating-bucketed variants) — `SUM(votes)
  AS total_votes` grouped by book over
  active rows with `votes IS NOT NULL`, ordered by total desc, then book_id;
  show book title, total votes, how many lists contributed, and cached
  `#ratings`. Votes, lists, and ratings are click-to-sort client side. Answers "which
  books got the most votes across all tracked lists". Caveat to state in the
  report intro: this sums per-list vote counts, so the same voter on two lists
  counts twice — it is votes cast across lists, not unique voters.
- `books/highest-list-score` — per book, its highest observed `score` on any
  active list (with the list that produced it, plus that row's votes, **vote
  share** — same join/guards as the share report below, NULL when unusable,
  reported rank, position, `last_seen`). One row per book. Deterministic order:
  `score DESC, votes DESC, list_id ASC, book_id ASC`. Caveat to state in the
  intro: Goodreads scores are list-relative (they depend on list size/voters),
  so this is the highest *raw observed* score, not a cross-list normalized
  ranking; `books/highest-vote-share` is the comparable alternative.
- `books/highest-vote-share` — per `(book, list)` entry, sorted by share desc,
  then votes desc, then book_id, then list_id. Derived, never stored:

  ```sql
  SELECT b.book_id, b.list_id, b.votes, m.num_voters,
         1.0 * b.votes / NULLIF(m.num_voters, 0) AS vote_share
  FROM list_books b
  JOIN list_meta m ON m.list_id = b.list_id
  WHERE b.gone_at IS NULL
    AND b.votes >= LIST_BOOK_MIN_VOTES
    AND m.num_voters >= LIST_BOOK_MIN_VOTERS
    AND b.votes <= m.num_voters                 -- reject stale/impossible ratios
    AND m.last_seen >= b.last_seen              -- denominator at least as fresh
  ORDER BY vote_share DESC, b.votes DESC, b.book_id, b.list_id
  LIMIT 1000;
  ```

  Intro must state: share = voters for this book on this list ÷ the list's total
  voters; voters can back multiple books so shares do **not** sum to 100%, and
  the same book may appear on several rows. Real examples: 32/177 = 18% on list
  35177; 2–3/125 = 1.6–2.4% on list 165313. The join uses `list_meta`'s primary
  key; however, `ORDER BY vote_share` sorts a computed ratio over every eligible
  row, so benchmark on the full DB before publishing. If too slow, use a bounded
  top-N pass in JS rather than assuming a covering index solves it.

- `books/votes-vs-ratings` — **one row per book** (revised 2026/11/25 at the
   owner's request). Count active lists where `votes >= 1`, `books.ratings > 0`,
   and `votes > books.ratings`; sum those votes; sort by list count desc,
   summed votes desc, then book id. Show cached ratings, that list count, and
   the summed votes; no list, reported rank, or position. Ratings, list count,
   and summed votes are click-to-sort client side (shared `BOOK_LIST_SORT_SCRIPT`).
   Intro must state that votes are summed per list (same voter on two lists
   counts twice), cached ratings may be stale, and this is a candidate flag for
   coordinated Listopia voting, not proof. Originally implemented as a per-list
   ratio report after the owner clarified that the intended "ratio" was votes ÷
   book ratings, not votes ÷ list voters.

- `books/high-rank-on-popular-lists` — group active memberships by book and
  count lists where `list_meta.num_books >= 1000`, `num_voters >= 1000`,
  `list_meta.last_seen >= list_books.last_seen`, and the displayed
  `reported_rank` is in the top 1% of that list's books. Require at
  least two qualifying lists, then sort by count desc, best rank percentage
  asc, summed votes desc, ids. Show the best rank, its percentage, total votes
  on qualifying lists, cached ratings, votes/ratings, one example list, and its
  voters. All numeric columns plus last seen are click-to-sort client side via
  the shared `BOOK_LIST_SORT_SCRIPT`; the page defaults to votes/ratings desc
  (applied on load), and ratios display at three significant digits so small
  values are not flattened to `0.00×`. Added 2026/11/25 after `A Story of
  Yesterday` (book 58913358) was found at #1/#2 on many lists with 10k–300k
  voters. Important limitation: membership rows exist only for lists re-read
  since tracking began; lists scraped earlier (e.g. 11/15–11/22) have no rows
  and cannot be reconstructed, so this report undercounts until those lists are
  walked again. The intro must say so, and must contrast the count of lists
  whose loaded metadata meets both popular thresholds with the smaller count
  that has fresh metadata and tracked top-1% memberships actually feeding the
  report.

The nav exposes the two bucketed variants of the first two reports unchanged
plus `highest-list-score`, `highest-vote-share`, `votes-vs-ratings`, and
`high-rank-on-popular-lists`; `publishSite.test.ts` fixtures cover the rating
split, a row with `votes > num_voters` that must be excluded, and tied
scores/vote shares that must break deterministically. The bucket filter is
`COALESCE(books.ratings, 0) < 1000` or `>= 1000` in the report SQL; share is
still derived in SQL and never stored. Every report intro should note the
population it covers, including whether the source lists ended at Goodreads'
reachable cap.

## Export / import

`list_books` is shareable data like `list_tags`/`tag_books`, so add it to
`EXPORT_TABLES` in `src/exportData.ts` (the schema-completeness unit test
requires every table to be in `EXPORT_TABLES` or `EXCLUDED_TABLES`). Add an
importer in `src/importData.ts` using the shared RFC 4180 `CsvRecordParser`:

- `first_seen` = min(existing, incoming); `last_seen` = max.
- For `votes`, `score`, `position`, and `reported_rank`, a **strictly newer**
  incoming `last_seen` wins. An older import never overwrites a newer metric,
  and a NULL incoming metric preserves the existing value.
- `gone_at`: keep the earliest non-NULL date when both sides have one (first
  confirmed disappearance wins). A strictly newer incoming active row
  (`gone_at IS NULL`) means reappearance and clears it; an older incoming active
  row must not clear it, and an older incoming gone row must not re-gone a
  resurrected book.
- Upserts remain idempotent; round-trip test in `exportData.test.ts`.
- A full export is ~11.7M gzipped CSV rows; the existing 500k-row progress tick
  covers it.

## Rollout / backfill

Existing readers add **no new requests**: they will write membership rows from
pages they already fetch. The new backfill walker intentionally adds paced
list-page requests. Rollout:

1. Schema, parsers, helper, unit tests; add table to export/import.
2. Wire both list readers (upsert + gated reconciliation), no backfill run.
3. Backfill the 2,913 `list_walk` lists first: ~607k books ≈ 6.1k page reads at
   existing 1.5–3.5s pacing (hours, not days). Reconcile only completed lists.
4. Later: run `./listBookBackfill.sh` (see below) over all known lists in a
   chosen order, with `--limit`/`--fresh-days` rather than one unbounded pass.
   Keep it off while other heavy crawlers are running.
5. Publish the reports once a meaningful subset is populated.

Throttling posture: existing readers add no new requests; the backfill adds only
list-page requests at the existing polite pace. No new retries, no bypass of
1/min add-book limit; follow GOODREADS_NOTES.md.

## All-lists walker (`list-book-backfill`)

Implemented 2026/11/25: `runListBookBackfill()` selects the candidate queue,
paces lists and pages, reuses `scrapeListBooksDetailed()` with its
`waitBetweenPages` hook, records `list_checks` outcomes, and leaves all
reconciliation/ledger stamping to the scraper's `reconcileEligible` gate. Pure
unit tests cover queue selection/order, dry run, multi-page reads, the
natural/site-cap/user-cap/throttle/gone paths, and pacing. No live run has been
performed by the AI.

The existing `list-meta-backfill` is deliberately page-1-only, and its queue is
"lists missing metadata" — once a list's header is filled it drops out, so it
can never backfill memberships. Keep it unchanged. Add a new wrapper and command
(`listBookBackfill.sh` as the normal entry point, npm `list-book-backfill`
underneath, `src/listBookBackfill.ts`)
that reuses its infrastructure: `fetchListPageOnce`, `withConnectivityProbe`,
`isThrottleError`, `recordListCheck`, `parseListMeta`/`upsertListMeta`,
`parseListTags`/`upsertListTags`, `parseListPage`, and `delay()`. It reads list
pages only — no `/book/show` fetches, no `browser_scrape` checkpoints.

Candidate selection — one row per known list id from the UNION of `list_meta`,
`list_scrapes`, `lists`, `list_tags`, `list_walk`, and `list_sitemap_lists`
(non-empty ids), LEFT JOINed to both `list_scrapes` and `list_walk` for the
watermark:

- eligible when `COALESCE(list_scrapes.last_reconciled_at,
  list_walk.last_reconciled_at) IS NULL` or older than `--fresh-days N` (default
  30), and no `list_checks` row with `outcome = 'gone'` and `checked_at` in the
  trailing 30 days (field names verified in `src/listChecks.ts`, so dead ids are
  not retried forever);
- `--only-walked` restricts to ids in `list_walk` (rollout step 3);
- `--order discovery|id|size|stale` — **default `discovery`** (earliest
  `first_scraped`, then list id, like today's metadata backfill); `id` = numeric
  list id asc; `size` = `list_meta.num_books` desc (highest-value lists first);
  `stale` = oldest `COALESCE(list_scrapes.last_reconciled_at,
  list_walk.last_reconciled_at)` first. All are deterministic; completed lists
  leave the queue through the freshness watermark, so re-runs resume.
- `--limit N` lists, `--max-pages N` (default 100 = Goodreads cap), `--dryRun`,
  and `--source list_book_backfill` for `list_checks` rows.

Per list: read page 1, write metadata + tags + page-1 `list_books` rows; then
read pages 2..N with the walker's configured minimum inter-page delay (never
`delay()`'s 0.1s lower bound), upserting each page's rows.
At the end, reconcile absences and stamp `last_reconciled_at` **only** when
`reconcileEligible` is true: a natural end or the Goodreads 100-page cap
(`completionReason = 'site-cap'`). Never reconcile on a throttle, error,
CAPTCHA, empty/repeated page, or a user-imposed `--limit`/`--max-pages` cutoff.
Set `reachable_capped = 1` on a `site-cap` finish. Call `upsertListScrape` only
when the crawl should count as a full scrape; otherwise update the ledger
timestamp directly so reconciliation does not inflate `num_scraped`. Every
failure path is paced; a throttle stops the run with progress saved, exactly
like `list-meta-backfill`.

Volume: ~123k lists / ~11.7M books ≈ 117k page reads. Do **not** use `delay()`'s
0.1s lower bound for this volume; expose a configurable minimum inter-page delay
at least as conservative as the existing crawlers, and stop the run on the first
throttle. `--limit` + `--fresh-days` are the normal mode; do not run this
alongside other heavy crawlers (one WAL writer).

## Tests / verification

- Pure unit tests only (no network): vote parsing, newer-only upsert merge
  (`first_seen` min, `last_seen` max, an older replay cannot clear `gone_at` or
  overwrite metrics, NULL metrics preserved), reconcile gate (natural vs
  `site-cap` vs empty/repeated page vs partial/resumed/failed), walker candidate
  selection/ordering and COALESCE freshness watermark, all four report SQL
  queries plus deterministic tie-breakers against an in-memory DB.
- `./runUnitTests.sh > /tmp/unit.out 2>&1`, then `tail -n 40 /tmp/unit.out`.
- Integration suite only on request, with all crawlers off (AGENTS.md).

## Files in scope

- New: `src/listBooks.ts`, `src/listBooks.test.ts`, `src/listBookBackfill.ts`,
  `src/listBookBackfill.test.ts`, `listBookBackfill.sh`, `PLAN-list-books.md`.
- Edit: `src/listPageParse.ts` + test, `src/scraper.ts` (add
  `completionReason`/`reconcileEligible`), `src/listWalker.ts`, `src/db.ts` /
  `src/storage.ts` (ledger columns), `src/exportData.ts`, `src/importData.ts` +
  tests, `src/publishSite.ts` + test, `src/index.ts`, `package.json`.
- Audit all `ListBook.position` consumers when redefining it from `td.number` to
  a counted row ordinal: `src/listWalker.ts`, `src/auditor.ts`, `src/dumpList.ts`,
  and their tests.

## Decisions (resolved items struck through; recommendations in bold)

1. ~~Re-stamp `gone_at` on each confirmed absence vs keep the first date.~~
   **Resolved: keep the first confirmed-disappearance date** (decided
   2026/11/25); it is cleared only on reappearance.
2. ~~Votes only vs also store score/position.~~ **Resolved: store** `score`,
   counted `position`, and `reported_rank` (decided 2026/11/25 after the tied-rank
   observation on list 165313 page 9).
3. ~~"Most votes" = highest on a single list vs per-book rollup.~~ **Resolved:
   sum votes across lists**, one row per book (decided 2026/11/25), plus a third
   report for the highest single-list score and a fourth for vote share.
4. ~~Static publish pages vs CLI-only reports.~~ **Resolved: static pages,
   fixed 1000 rows** (recommendation accepted 2026/11/25).
5. ~~Backfill scope: walked lists first vs all 123k.~~ **Resolved: `list_walk`
   lists first**, then all known lists incrementally (accepted 2026/11/25).
6. ~~Should page-1-only freshness checks update `last_seen`?~~ **Resolved: yes**,
   for books actually seen, but never reconcile.
7. ~~Whether to add a vote-share percentage.~~ **Resolved: add it as a fourth
   report** (`books/highest-vote-share`), derived from `votes / num_voters`, with
   `num_voters >= 50`, `votes >= 1`, `votes <= num_voters`, and denominator
   freshness at least as recent as the row (decided 2026/11/25).
8. ~~Default order for the all-lists walker.~~ **Resolved: `discovery`**
   (earliest first), with `id`/`size`/`stale` as flags (accepted 2026/11/25).
9. Reconciliation ledger write: update `last_reconciled_at` directly rather
   than calling `upsertListScrape`, so `num_scraped` is not inflated by
   reconciliation-only passes.
10. All-lists walker pacing: configurable minimum inter-page delay with a
    **1.5s floor** (1.5–3.5s like `list-walk`), and stop on the first throttle.
11. Indexes: start with the PK plus the three partial indexes in the schema
    section. Add `idx_list_books_active_votes_global(votes DESC, book_id,
    list_id)` only if the vote-share report benchmark requires a bounded top-N
    candidate scan.
12. ~~Does the intended "ratio" mean votes ÷ list voters?~~ **Resolved: no** —
    the owner clarified it is votes ÷ book ratings, used to flag books with
    more list votes than reader ratings. Implemented as a fifth report,
    `books/votes-vs-ratings` (2026/11/25); the original `highest-vote-share`
    report keeps its votes ÷ voters meaning.
13. ~~What signal captures books that are too high on too many popular lists?~~
    **Resolved for now: a static report from `list_books` + `list_meta`** —
    `books/high-rank-on-popular-lists` (2026/11/25). It intentionally
    undercounts until large lists are re-read. **Future work:** add a separate,
    paced `/list/book/<book_id>` reader for candidate books (for example, the
    books already surfaced by the other five reports). One page gives every
    list containing that book with its rank, list size, and voter count, which
    would complete the per-book picture book 58913358 demonstrates. No new
    scraper has been added or run; per `GOODREADS_NOTES.md`, keep the existing
    1.5s+ inter-request floor, never loop retries on 202/403, and have the
    owner run live verification.
