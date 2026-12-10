#!/bin/bash
# ratingsCoverageHistogram.sh — wrapper for `ratings-coverage-histogram`
#
# Coarse offline histogram of the book cache by number of ratings, split by
# coverage subset: ALL cached books vs books with a work id vs distinct works
# vs books present in the book_page field-coverage cache, plus distinct works
# that also have field coverage (WORK+F, % of the WORKS subset), plus work-id
# books whose own row has field coverage (%WORKID+F, % of the WORK-ID subset),
# with within-bracket coverage %.
#
# Usage:
#   ./ratingsCoverageHistogram.sh
set -euo pipefail
cd "$(dirname "$0")"

time npm run ratings-coverage-histogram -- "$@"
date
