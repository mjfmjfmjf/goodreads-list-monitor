#!/bin/bash
# Vote on the annual Goodreads "Best Books of <year>" lists, in Top Rated by
# Year report order (English works by ratings count, one edition per work).
#
# Default is DRY RUN (reads lists via HTTP, computes plan, no mutations).
# Pass --apply to perform Playwright mutations (logged-in profile required).
#
# Usage:
#   ./voteYearLists.sh --year 2026 --dryRun
#   ./voteYearLists.sh --years 2010-2020 --dryRun
#   ./voteYearLists.sh --years 1942,1947,1949 --apply
#   caffeinate -is ./voteYearLists.sh --all --apply

date
echo "starting voteYearLists.sh"
npm run vote-year-lists -- "$@"
echo "ended voteYearLists.sh"
date
