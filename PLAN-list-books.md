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

Per the owner's 2026/11/26 correction, only `most-lists` and
`most-list-votes` were initially split by cached ratings. On 2026/11/28 the
owner added `highest-list-rating-ratio` to the split set, and later that day
refined all three families into three buckets: `<1k` ratings
(`books/<report>-under-1000-ratings`), `1k–99,999` ratings
(`books/<report>-1000-99999-ratings`), and `100k+` ratings
(`books/<report>-100000-plus-ratings`). For the first two families, NULL
ratings are treated as 0 and land in the under bucket; the ratio pages exclude
missing and zero ratings because they have no denominator. The old
`books/<report>-1000-plus-ratings` URLs stay published for bookmarks with their
original `>=1000` meaning, but are no longer in the nav. The original combined
URLs for `most-lists`/`most-list-votes` are likewise bookmarks-only.
`books/highest-list-score` is deliberately unchanged and remains in the nav.

The nine split pages add a sortable `List rating ratio` column:
`100 × list count ÷ cached Goodreads ratings`, rendered to two decimals (e.g.
`0.36` or `14.38`) and `—` when ratings are missing or zero. The full-precision
value is stored in `data-list-rating-ratio` so sorting is not tied to display
rounding. All three ratio pages lead with this column and default-sort by it
descending; the combined legacy pages, the old `1k+` URLs, and the
creator-only unreviewed page keep their original columns.

A Creator-only personal variant, `unreviewed-most-lists-1000-plus-ratings.html`,
loads the already-limited `most-lists-1000-plus-ratings` rows and removes books
whose ids or normalized title/author match entries with written review text in
the downloaded library export. The title/author fallback handles Goodreads'
different edition ids for the same book. It reuses the same intro/table/sort
script, states how many books were removed, and is
linked only from `docs/CREATOR.md`; it never refills the ranking below rank
1,000.

- `books/most-lists` (plus the three rating-bucketed variants) — `GROUP BY
  book_id` over active rows (`gone_at IS NULL`), ordered by list count desc,
  then book_id; show title (from `books`), count, and cached `#ratings`. Both
  numeric columns are click-to-sort client side. Answers "which books are
  curated most broadly?"
- `books/most-list-votes` (plus the three rating-bucketed variants) — `SUM(votes)
  AS total_votes` grouped by book over
  active rows with `votes IS NOT NULL`, ordered by total desc, then book_id;
  show book title, total votes, how many lists contributed, and cached
  `#ratings`. Votes, lists, and ratings are click-to-sort client side. Answers "which
  books got the most votes across all tracked lists". Caveat to state in the
  report intro: this sums per-list vote counts, so the same voter on two lists
  counts twice — it is votes cast across lists, not unique voters.
- `books/highest-list-rating-ratio` (plus the three rating-bucketed variants) —
  group active memberships by book over rows with `books.ratings > 0`, then
  order by `100 × COUNT(*) / ratings` descending (ties: list count desc, numeric
  book id). Show the ratio first, then list count and cached ratings; all three
  columns are click-to-sort and the page defaults to ratio descending. Buckets
  are ratings 1–999, 1,000–99,999, and ≥ 100,000; missing/zero ratings are
  excluded entirely because no ratio exists. Intro must state that cached
  ratings may be stale and each membership counts once.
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

The nav groups the split pages into three compact labelled rows:
`Most Lists: <1k, 1k-100k, 100k+`, `Most List Votes: <1k, 1k-100k, 100k+`, and
`Highest List/Rating: <1k, 1k-100k, 100k+`, followed by an `other:` row with
`highest-list-score`, `highest-vote-share`, `votes-vs-ratings`, and
`high-rank-on-popular-lists`; `publishSite.test.ts` fixtures cover the rating
split, a row with `votes > num_voters` that must be excluded, and tied
scores/vote shares that must break deterministically. The bucket filters are
`COALESCE(books.ratings, 0) < 1000`, `>= 1000 AND < 100000`, and `>= 100000` in
the report SQL (plus the legacy `>= 1000` URLs); share is still derived in SQL
and never stored. Every report intro should note the population it covers,
including whether the source lists ended at Goodreads' reachable cap.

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

### Memory/speed investigation (2026/11/28)

Live owner diagnostics showed the run is network-bound, not CPU- or
SQLite-bound. Normal list pages take ~4–6s; occasional ~40s pages are a 30s
`ECONNABORTED` (`timeout of 30000ms exceeded`) followed by one successful retry,
now visible as `↻ retry list=… page=… attempt=… code=… err=… willRetry=true`.
Per-list breakdowns confirm `fetch=` dominates while `parse=` and `db=` are
usually well under 2s. `fetchWithRetry` actually backs off 6s/12s/24s/48s
(despite a stale `// 3s, 6s, 12s` comment). **Do not change retry counts,
backoff, timeout, or pacing to "fix" slowness**; the priority is avoiding an
OOM/crash, and politeness is non-negotiable.

Instrumentation added: `[mem …]` snapshots every `MEMORY_LOG_EVERY = 25` lists,
per-list `fetch=… parse=… db=… wait=…`, and retry lines through
`fetchWithRetry`'s `onFailure` hook. The snapshot logs heap, old space, large
object space, RSS/maxRSS, external memory, buffers, and allocated memory.

Measurements from the owner's live run restarted Sat Nov 28 13:54:14 PST 2026
(queue 113,350 lists; new code confirmed by `[gc …]` and retry lines):

- `[mem 0/113,350]`: `heap=80.5MiB`, `old=39.7MiB`, `large=22.3MiB`,
  `rss=624.1MiB`, `maxRSS=624.1MiB`, `ext=3.8MiB`, `bufs=0.1MiB`,
  `malloc=1.0MiB`, `peak=9.9MiB`, `contexts=1`.
- `[mem 25/113,350]`: `heap=168.5MiB (+88.0MiB)`, `old=66.1MiB`,
  `large=84.1MiB`, `rss=220.5MiB`, `maxRSS=670.4MiB`.
- `[mem 50/113,350]`: `heap=222.2MiB (+53.7MiB)`, `old=72.0MiB`,
  `large=139.4MiB`, `rss=214.5MiB`, `maxRSS=670.4MiB`.
- `[mem 300/113,350]`: `heap=777.7MiB (+58.1MiB)`, `old=77.1MiB`,
  `large=680.9MiB`, `rss=310.8MiB`, `maxRSS=670.4MiB`.
- `[mem 325/113,350]`: `heap=817.7MiB (+40.0MiB)`, `old=72.1MiB`,
  `large=733.3MiB`, `rss=374.7MiB`, `maxRSS=670.4MiB`.
- `[mem 375/113,350]`: `heap=970.2MiB (+36.5MiB)`, `old=106.1MiB`,
  `large=845.5MiB`, `rss=242.4MiB`, `maxRSS=670.4MiB`.
- `[mem 475/113,350]`: `heap=1196.1MiB (+29.0MiB)`, `old=122.5MiB`,
  `large=1063.8MiB`, `rss=312.1MiB`, `maxRSS=670.4MiB`.
- At `[482/113,350]`: `[gc 25 list(s) / 74 page(s)]` `heap=1170.2 → 1123.4MiB`,
  `large=1082.5 → 1078.0MiB`.
- GC samples: `10 lists / 100 pages` `heap=189.3 → 96.1MiB`,
  `large=53.3 → 51.0MiB`; `13 lists / 115 pages` `171.5 → 123.0MiB`,
  `83.0 → 78.1MiB`; `14 lists / 102 pages` `196.7 → 154.7MiB`,
  `112.4 → 110.0MiB`; `14 lists / 107 pages` `240.5 → 185.5MiB`,
  `142.8 → 140.5MiB`; `25 lists / 96 pages` `757.9 → 688.3MiB`,
  `647.4 → 642.9MiB`; `25 lists / 99 pages` `845.8 → 738.8MiB`,
  `698.9 → 693.4MiB`; `25 lists / 97 pages` `848.6 → 796.6MiB`,
  `753.7 → 751.4MiB`; `25 lists / 74 pages` `1170.2 → 1123.4MiB`,
  `1082.5 → 1078.0MiB`.

Interpretation: forced GC is doing its job on regular heap (40–107MiB reclaimed
per sample, with the heap now sawtoothing around 690–1196MiB) and old space/RSS
look stable. The remaining risk is `large_object_space`: it only drops 2–5.5MiB
per GC and still grows about 2.2MiB/list (~0.33MiB/page). From lists 50 to 475
it rose 139.4 → 1063.8MiB (+924.4MiB over 425 lists); the 375 → 475 window
(845.5 → 1063.8MiB over 100 lists) is +2.18MiB/list, and 475 → 482 post-GC
(1063.8 → 1078.0MiB over 7 lists) is +2.03MiB/list. If that trend held, the
~4GiB heap ceiling would be reached around 1,850–1,950 lists, well short of
113,350; at list 482 the remaining headroom in this process is only
~1,350–1,450 lists.

Ruled out by the above: parse time, SQLite writes, per-vote allocations,
retained book arrays (`results` stores only tiny summaries), and native
buffers/external memory. The book/list xref did not add a second leak:
`upsertListBooks` uses one cached autocommit statement and per-page observation
objects that go out of scope, while `allBooks` is local to one list walk and is
released on return. The leak is in the long-lived process: growth tracks page
content retained in V8's large object space, so a fresh process resets it.

### Memory-leak investigation log

Keep hypotheses and results here so they are not re-tested. No live scraper was
run for any experiment below; both string tests were offline Node scripts.

- **Xref writer retains page data** — inspected `src/listBooks.ts` and
  `src/listBookBackfill.ts`: `upsertListBooks()` uses one cached autocommit
  statement, per-page observation objects go out of scope, and `results.push()`
  stores only tiny per-list summaries. **Verdict: not the source.**
- **Module-level author cache retains list books** — `authorPage1Cache` and
  `failedAuthorPagesRun` are used only by the single-book author-page path; the
  list walker calls `syncAuthorsToCache(uniqueBooks, {}, source)` with a fresh
  per-call memo. **Verdict: not the source.**
- **`fetchWithRetry` retains Axios responses** — `response`/`lastError` are
  locals; `caughtError` is set only on a non-fatal error and is not copied into
  the retained `results` summaries. **Verdict: not a cumulative source for the
  normal `ok`/`capped` lists that dominate the growth.**
- **`parseListTitle` regex capture pins the 1.1MB HTML body as a V8 sliced
  string** — an early offline `large_object_space` check appeared to reject
  this, but that check only compared total space before/after release and did
  not inspect parent edges. The heap snapshots below **confirm** this is the
  leak. **Verdict: confirmed source.**
- **Cheerio `.text()`/`.attr()` values pin the HTML body as slices** — offline
  test: 200 iterations over a synthetic 1.1MB parent, retaining `title`,
  `href`, and `itemprop=name` values at 20, 200, and 2000 characters.
  `large_object_space` stayed **0.3MiB retained/released** in all three cases.
  **Verdict: rejected.**

Owner observation (2026/11/28): months of other scrapers have not OOMed; only
this script does, and only since the parser changed in `ab8d538`. The diff shows
`ab8d538` replaced the inline `.tableList .bookTitle` loop with
`parseListBookPage()`/`cheerio.load()` and added the xref writer. Our uncommitted
change removed the duplicate `cheerio.load()` (one shared DOM per page) and the
growth continued, so the retained object is **not simply the extra DOM per
page**.

### Heap snapshots: exact leak confirmed

With owner approval, the Node inspector was attached to the running PID with
`SIGUSR1` and two heap snapshots were taken offline via CDP (progress 514 → 540):
`heap-1.heapsnapshot` and `heap-2.heapsnapshot` in the opencode temp dir. No code
change and no restart was needed. The first analyzer had two schema bugs — V8's
`to_node` is a flattened **node-field offset** (divide by `node_fields.length`),
and the edge label key is `name_or_index` — which made arrays look like page-body
retainers. With those fixed:

- 26 new large strings between snapshots: **58.1MiB over 26 lists (~2.2MiB/list)**.
- Those strings are full Goodreads HTML bodies (`<!DOCTYPE html>…`).
- Retainer chain, repeated for every new body:

  ```text
  string "<!DOCTYPE html>…"  (~2.3MiB, UTF-16)
    <- internal "parent" from sliced string
      <- property "listName" from object
        <- element "519" from object "Array" id=463001
          <- context "results" from object "system / Context" id=296463
  ```

- `results` is the `ListBookBackfillResult[]` declared in
  `src/listBookBackfill.ts` and returned at the end of the run. Each
  `results.push({ listId, listName: result.listName, … })` stores the sliced
  `<title>` capture returned by `parseListTitle(response.data)`
  (`src/scraper.ts:907`, returned at `src/scraper.ts:1053`). Because a V8 sliced
  string keeps its parent, **one small `listName` pins one full ~2.2MiB page
  body per list** for the entire process lifetime. That is the OOM.
- The earlier "~2.2MiB ≈ two page bodies" estimate was a units error: Goodreads
  reports ~1.1MB characters, which V8 stores as ~2.2MiB UTF-16. It is one body
  per list.
- Secondary slices such as `nextPageHref` appear in generator contexts, but
  they are transient and are not the cumulative growth.
- The 113,353-element arrays `id=296449`/`id=462993` are `candidates` and
  `queue` holding short list-ID strings. They are **not** page-body retainers;
  that ambiguity is resolved.

Offline two-byte reproduction (100 iterations, each a ~2.2MiB UTF-16 parent):

| returned value | `large_object_space` retained |
| --- | ---: |
| raw regex capture | 104.9MiB |
| `s.split('').join('')` | 0.0MiB |
| `Array.from(s).join('')` | 0.0MiB |
| `s.normalize()` | 103.9MiB |
| `JSON.parse(JSON.stringify(s))` | 0.0MiB |

This also explains why the earlier one-byte offline test was misleading: V8
copies short captures from one-byte parents but slices from two-byte parents.

Fix applied: `parseListTitle()` now returns `cleaned.split('').join('')`, a
fresh flat copy with identical UTF-16 code units. This keeps
`listPageTitle.ts` browser-safe; a Node `Buffer` copy would not. A narrower fix
at `results.push()` would have stopped the backfill leak but left other
`parseListTitle()` callers exposed.

`src/listPageTitle.test.ts` adds a regression check: it spawns a child Node
process with `--expose-gc`, retains 50 regex-captured titles from two-byte
1.1M-character parents (raw control) and 50 `parseListTitle()` results, and
asserts the parser retains less than one fifth of the control's
`large_object_space`. It also checks suffix/count stripping and exact Unicode
preservation.

Verified 2026/11/28 after the patch: `./runUnitTests.sh` passed
`105 test files / 1,420 tests`, `tsc --noEmit` clean, offline CLI smoke `2/2`.
Focused `src/listPageTitle.test.ts` passed `3/3` (including the memory check in
461ms). `git diff --check` has only the pre-existing trailing-blank-line
warning in `docs/report-notes/works-en-highest-variance-min-100k.md`.

The old backfill process has been stopped by the owner. Restarting the backfill
with the patched code is the remaining step; the running process cannot pick up
the fix without a restart.

Implemented mitigations: `parseListBookRows($, page)` reuses one Cheerio DOM
per page rather than repeatedly parsing rows; `global.gc()` runs every
`GC_EVERY_PAGES = 100` pages or `GC_EVERY_LISTS = 25` short/error-only lists;
`--expose-gc` is enabled only in the `list-book-backfill` npm script. No retry,
timeout, or backoff behavior was changed.

At the owner's request on 2026/11/28, pacing defaults were reduced 25% in
`listBookBackfill.sh`: `GOODREADS_LIST_BOOK_BACKFILL_PAGE_DELAY_MS` and
`GOODREADS_LIST_BOOK_BACKFILL_DELAY_MS` default to `750,1500` instead of
`1000,2000`. Explicit env values still win, and the range remains well above
`delay()`'s 0.1s floor. This takes effect only on the next start.

The earlier decision to restart in ~250-list chunks is superseded by the
flat-string fix: `results[].listName` no longer pins page bodies, so
`large_object_space` should stay flat and a fresh process is no longer needed
to reset it. Chunk restarts remain safe but are no longer the primary
mitigation. Lowering `GC_EVERY_PAGES` from 100 to 50 is also unnecessary.

Pace estimate from the 363–378 window (16 lists, 452s, 70 pages, 6,049 books =
28.25s/list, 4.38 pages/list, 378 books/list): at list 482 there are 112,868
lists left, or ~494k page fetches and ~42.7M book sightings. That is ~36.9 days
continuous 24/7 at the observed rate (range ~26.1 days at 20s/list to ~45.7 days
at 35s/list); double for 12h/day. This estimate predates the 25% pacing
reduction and the flat-string fix; chunk restarts add only minutes, not days.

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
