#!/bin/bash
# Vote on Goodreads highest-rated-by-year lists (ISBN pass 1).
#
# Default is DRY RUN (reads list via HTTP, computes plan, no mutations).
# Pass --apply to perform Playwright mutations (logged-in profile required).
#
# Usage:
#   ./voteLists.sh --year 2026 --dryRun
#   ./voteLists.sh --year 2026 --apply
#   ./voteLists.sh --all --dryRun

date
echo "starting voteLists.sh"
npm run vote-lists -- "$@"
echo "ended voteLists.sh"
date
