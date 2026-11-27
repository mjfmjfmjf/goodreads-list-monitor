#!/bin/bash
# Goodreads list-sitemap gap checker.
#
# Re-reads page 1 of lists that are missing from the latest complete list
# sitemap, recording each outcome in list_checks / list_check_events so the
# static "Missing From Sitemap" report only publishes reachable lists without
# a recent run of failures.
#
# One polite GET per list (2-4s pacing), resumable with --after. Throttling
# (202/403/429) aborts the run immediately; connectivity loss saves progress.
#
# Usage:
#   ./listSitemapGapCheck.sh --dryRun --limit 20
#   ./listSitemapGapCheck.sh --limit 100 --maxMinutes 30
#   ./listSitemapGapCheck.sh --snapshot 2026-11-14 --after 12345678

date
echo "starting listSitemapGapCheck.sh"
npm run list-sitemap-gap-check -- "$@"
echo "ended listSitemapGapCheck.sh"
date
