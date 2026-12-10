#!/bin/bash
# Walk whole Goodreads Listopia lists to populate the list/book xref.
#
# Finds every list id the DB knows about (list_meta, list_scrapes, lists,
# list_tags, list_walk, list_sitemap_lists) whose membership walk has not been
# reconciled within --fresh-days (default 30), skips ids recently confirmed gone,
# and reads each list page by page at a conservative configured pace. Page 1
# refreshes header metadata and sidebar tags; every parsed book row is upserted
# into list_books before dedupe/skip/author work.
#
# Reconciliation is deliberately gated: only a natural end or Goodreads' 100-page
# cap marks unseen memberships gone and stamps last_reconciled_at. A user-imposed
# --max-pages cap, throttle, error, empty page, or repeated page never reconciles.
# Completed lists leave the queue through the watermark, so re-running resumes.
#
# A throttle or sustained connectivity outage stops the run with progress saved.
# Do not run this alongside other heavy crawlers (one WAL writer).
#
# The npm script enables --expose-gc so the walker can force a full collection
# after every 100 pages (or 25 short/error-only lists), keeping V8 large-object
# churn from accumulating across this very long queue.
#
# Usage:
#   ./listBookBackfill.sh --dryRun                    # show the queue, read nothing
#   ./listBookBackfill.sh --only-walked --limit 100   # rollout: walked lists first
#   ./listBookBackfill.sh --order size --limit 500    # largest lists first
#   ./listBookBackfill.sh --fresh-days 60 --limit 500 # skip recently reconciled
#   ./listBookBackfill.sh --help                      # full command help from the CLI
#   bash ./listBookBackfill.sh ...                    # if this checkout lacks +x
if [ "$1" = "--help" ] || [ "$1" = "-h" ]; then
  sed -n '2,25p' "$0"
  exit 0
fi
# 2026/11/28: reduce both backfill pacing ranges by 25% (1000-2000ms ->
# 750-1500ms). Still above delay()'s 0.1s floor, and explicit env values win.
export GOODREADS_LIST_BOOK_BACKFILL_PAGE_DELAY_MS="${GOODREADS_LIST_BOOK_BACKFILL_PAGE_DELAY_MS:-750,1500}"
export GOODREADS_LIST_BOOK_BACKFILL_DELAY_MS="${GOODREADS_LIST_BOOK_BACKFILL_DELAY_MS:-750,1500}"
date
echo starting listBookBackfill.sh
npm run list-book-backfill -- "$@"
echo ended listBookBackfill.sh
date
