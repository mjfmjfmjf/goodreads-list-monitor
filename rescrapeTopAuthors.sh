#!/bin/bash
if [ "$1" = "--help" ] || [ "$1" = "-h" ]; then
  echo "Usage: bash rescrapeTopAuthors.sh [options]  (or: npm run rescrape-top-authors -- [options])"
  echo "Rescrapes the union of the top N authors by ratings, reviews, shelves, catalog pages,"
  echo "and average rating (average-rating list requires a ratings floor)."
  echo "Default: page 1 (the author's most popular books) + stats. --multiPage crawls the back catalog."
  echo "Authors are scraped least-recently-scraped first; those scraped within 7 days are skipped."
  echo "Override the recency window with --minAge <days> (0 = rescrape everything)."
  echo ""
  echo "Examples:"
  echo "  ./rescrapeTopAuthors.sh --dryRun                 (show the union, no network or writes)"
  echo "  ./rescrapeTopAuthors.sh                          (page 1 + stats; N=2000/metric, minAvgRatings=100)"
  echo "  ./rescrapeTopAuthors.sh --multiPage              (full back catalog)"
  echo "  ./rescrapeTopAuthors.sh --minAge 0               (ignore the 7-day recency skip)"
  echo "  ./rescrapeTopAuthors.sh -n 500 --minAvgRatings 1000 --minAge 7"
  echo "  ./rescrapeTopAuthors.sh --help                   (verbose command help from the CLI itself)"
  exit 0
fi
date
echo starting rescrapeTopAuthors.sh
npm run rescrape-top-authors -- "$@"
echo ended rescrapeTopAuthors.sh
date
