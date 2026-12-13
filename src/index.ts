import { Command } from 'commander';
import chalk from 'chalk';
import { checkUpdates, performIngest } from './monitor.ts';
import { runAudit, runTagAudit } from './auditor.ts';
import { generateTagConfig } from './tagConfig.ts';
import { runTagDiscovery, runBulkTagDiscovery } from './discovery.ts';
import { runGapGenreTagDiscovery } from './gapGenreDiscovery.ts';
import { runNewTagWalker } from './newTagWalker.ts';
import { runShelfTagDirectory } from './shelfTagDirectory.ts';
import { computeGenrePairings } from './genrePairings.ts';
import { computeTagPairings } from './tagPairings.ts';
import { runQueueDiscovery } from './queueDiscovery.ts';
import { generateBulkConfig } from './bulkConfig.ts';
import { runBulkAudit } from './bulkAudit.ts';
import { scrapeAndCacheBook } from './singleBook.ts';
import { addBookFromBuffer } from './addBook.ts';
import { removeBookFromCache } from './removeBook.ts';
import { runCheckQueue } from './checkQueue.ts';
import { runSummaryByYear } from './summary.ts';
import { runSummaryRatings } from './summaryRatings.ts';
import { runRatingsHistogram, runRatingsCoverageHistogram, runRatingsScopeHistogram } from './summaryHistogram.ts';
import { runBooksAddedHistogram } from './booksAddedHistogram.ts';
import { runRatingsByDateHistogram } from './ratingsByDateHistogram.ts';
import { runSummarySeriesPos } from './summarySeriesPos.ts';
import { runDumpList } from './dumpList.ts';
import { runBestOfYear } from './bestOfYear.ts';
import { runGenBestOfYearConfig } from './bestOfYearConfig.ts';
import { runFieldCoverage } from './fieldCoverage.ts';
import { runBookPageGaps } from './bookPageGaps.ts';
import { runGenreList } from './genreList.ts';
import { runGenreStats } from './genreStats.ts';
import { runRescrapeTopWorks } from './rescrapeTopWorks.ts';
import { runRescrapeTopAuthors } from './rescrapeTopAuthors.ts';
import { runMonitorYearlyHighlyRatedLists } from './monitorYearlyHighlyRatedLists.ts';
import { runMonitorTopRatedList } from './monitorTopRatedList.ts';
import { runMonitorTopStandalones } from './monitorTopStandalones.ts';
import { runDbReadBook } from './dbReadBook.ts';
import { exportBooksAndAuthors, printExportResult } from './exportData.ts';
import { importData, printImportResult } from './importData.ts';
import { analyzeCsv, printAnalysis } from './csvAnalyze.ts';
import { runAuthorHarvestStatus } from './authorHarvestStatus.ts';
import { runTitleCharHistogram } from './titleCharHistogram.ts';
import { runTitleFirstWordHistogram } from './titleFirstWordHistogram.ts';
import { runTagHistogram } from './tagHistogram.ts';
import { runTagYearHistogram } from './tagYearHistogram.ts';
import { runTagCoverage } from './tagCoverage.ts';
import { runTagRecentMonitor } from './tagRecentMonitor.ts';
import { runTagFirstPagePicks } from './tagFirstPagePicks.ts';
import { runBackfillSeriesPos } from './backfillSeriesPos.ts';
import { runBackfillPages } from './backfillPages.ts';
import { runBackfillRatingsStats } from './backfillRatingsStats.ts';
import { runAvgHistogram } from './summaryAvgHistogram.ts';
import { runWorkShelves } from './workShelves.ts';
import { runAuthorTopBooks } from './authorTopBooks.ts';
import { runAuthorTopStats } from './authorTopStats.ts';
import { runAuthorTopBookHistogram } from './authorTopBookHistogram.ts';
import { runAuthorNewestYearHistogram } from './authorNewestYearHistogram.ts';
import { runAuthorIdRangeYearStats } from './authorIdRangeYearStats.ts';
import { runAuthorIdYearBoundaries } from './authorIdYearBoundaries.ts';
import { runAuthorGapHistogram } from './authorGapHistogram.ts';
import { runAuthorOrphans } from './authorOrphans.ts';
import { runAuthorRoles } from './authorRoles.ts';
import { runAuthorRekey } from './authorRekey.ts';
import { runAuthorMint, reportAuthorMint } from './authorMint.ts';
import { runAuthorListDiff } from './authorListDiff.ts';
import { runAuthorRescan } from './authorRescan.ts';
import { runAuthorRecent } from './authorRecent.ts';
import { runAuthorOne, runAuthorOneFile } from './authorOne.ts';
import { runAuthorSitemapMonitor } from './authorSitemapMonitor.ts';
import { AUTHOR_SITEMAP_INDEX_URL } from './authorSitemap.ts';
import { runListSitemapMonitor } from './listSitemapMonitor.ts';
import { runListSitemapGapCheck } from './listSitemapGapCheck.ts';
import { LIST_SITEMAP_INDEX_URL } from './listSitemap.ts';
import { runAuthorDedupe } from './authorDedupe.ts';
import { runBrowserBookScrape } from './browserBookScrape.ts';
import { runBrowserLogin } from './browserSession.ts';
import { runListWalker } from './listWalker.ts';
import { runListTagWalker } from './listTagWalker.ts';
import { runListPopularWalker } from './listPopularWalker.ts';
import { runListTagBackfill } from './listTagBackfill.ts';
import { runListMetaBackfill } from './listMetaBackfill.ts';
import { runVoteLists } from './voteLists.ts';
import { runListBookBackfill, type ListBookBackfillOrder } from './listBookBackfill.ts';
import { runListTagStats } from './listTagStats.ts';
import { runListTags } from './listTags.ts';
import { runNextTagWalk } from './nextTagWalk.ts';
import { runListTagHarvest } from './listTagHarvest.ts';
import { runPopularByDate } from './popularByDate.ts';
import { runGiveaways } from './giveaways.ts';
import { runLibrarianRecentEdits } from './librarianRecentEdits.ts';
import { runTagWalkBooks } from './tagWalkBooks.ts';
import { runSummaryTop, runSummaryBottom } from './summaryTopRated.ts';
import { runBooks } from './books.ts';
import { runLibraryQuery } from './library.ts';
import { runYearInBooks } from './yearInBooks.ts';
import { runLifeInBooks } from './lifeInBooks.ts';
import { runFavoriteAuthors } from './favoriteAuthors.ts';
import { runPublisherStats } from './publisherStats.ts';
import { runPublisherCatalog } from './publisherCatalog.ts';
import { runPublisherTopBooks } from './publisherTopBooks.ts';
import { runBooksWithoutWorkId } from './booksWithoutWorkId.ts';
import { runPublishSite } from './publishSite.ts';
import { runFacetCatalog, isFacetName } from './facetCatalog.ts';
import { runAuthorLedgerMigrate } from './authorLedgerMigrate.ts';
import { runShelfStats } from './shelfStats.ts';
import { runCommonMonitoredBooks } from './commonMonitoredBooks.ts';
import { runCommonUnreviewedMonitoredBooks } from './commonUnreviewedMonitoredBooks.ts';
import { runTagGaps, runCacheGaps } from './tagGaps.ts';
import { runNextBooks } from './nextBooks.ts';
import { runBookSweep } from './bookSweep.ts';
import { runReadme, runColorLegend } from './readme.ts';
import { loadState, saveState, loadConfig } from './storage.ts';
import { backupDb, getDb } from './db.ts';

const program = new Command();

program
  .name('goodreads-monitor')
  .description('Monitor Goodreads Listopia lists for new additions')
  .version('1.0.0')
  .showHelpAfterError();

program
  .command('summary-year')
  .description('Show a chronological summary of books in the cache by publication year')
  .action(async () => {
    try {
      await runSummaryByYear();
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate summary:'), (error as any).message);
    }
  });

program
  .command('summary-top')
  .description('Show a numbered list of top-rated books from the cache, sorted by average rating')
  .option('--minAvg <number>', 'Minimum average rating (e.g. 4.3)', '0')
  .option('--maxAvg <number>', 'Maximum average rating (e.g. 4.8)')
  .option('--minRatings <number>', 'Minimum number of ratings (e.g. 10000)', '0')
  .option('--limit <number>', 'Limit output to top N books')
  .action(async (options) => {
    try {
      await runSummaryTop(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate top-rated summary:'), (error as any).message);
    }
  });

program
  .command('summary-bottom')
  .description('Show a numbered list of lowest-rated books from the cache, sorted by average rating')
  .option('--minAvg <number>', 'Minimum average rating (e.g. 3.0)', '0')
  .option('--maxAvg <number>', 'Maximum average rating (e.g. 3.8)')
  .option('--minRatings <number>', 'Minimum number of ratings (e.g. 10000)', '0')
  .option('--limit <number>', 'Limit output to bottom N books')
  .action(async (options) => {
    try {
      await runSummaryBottom(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate lowest-rated summary:'), (error as any).message);
    }
  });

program
  .command('summary-ratings')
  .description('Show a ratings count histogram of books in the cache')
  .option('--hideZero', 'Hide categories with 0 books')
  .action(async (options) => {
    try {
      await runSummaryRatings(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate ratings summary:'), (error as any).message);
    }
  });

program
  .command('ratings-histogram')
  .description('Show a coarse histogram of the number of books in the cache by number of ratings')
  .option('--onlyWorkId', 'Restrict the histogram to books that have a work id', false)
  .action(async (options: any) => {
    try {
      await runRatingsHistogram({ onlyWorkId: options.onlyWorkId });
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate ratings histogram:'), (error as any).message);
    }
  });

program
  .command('ratings-coverage-histogram')
  .description('Ratings histogram split by coverage subset: ALL cached books vs books with a work id vs distinct works vs books present in the book_page field-coverage cache, plus distinct works that also have field coverage (WORK+F, % of the WORKS subset) and work-id books with field coverage (%WORKID+F, % of the WORK-ID subset), with within-bracket coverage %')
  .action(async () => {
    try {
      await runRatingsCoverageHistogram();
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate ratings coverage histogram:'), (error as any).message);
    }
  });

program
  .command('ratings-scope-histogram')
  .description('Ratings histogram across three scopes (ALL cached books, WORK-ID books, WORKS distinct works); for each scope shows #, % of that scope, ROLLUP (this bracket and above) and ROLLDOWN (this bracket and below)')
  .option('--reddit', 'Compact table for a Reddit post: drops the % and ROLLDOWN columns (fits under 10k characters)', false)
  .action(async (options: any) => {
    try {
      await runRatingsScopeHistogram({ reddit: options.reddit });
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate ratings scope histogram:'), (error as any).message);
    }
  });

program
  .command('books-added-histogram')
  .description('Show how many books were added to the DB in each of the last N days/weeks/months, with the cumulative total in the DB per period (driven by the first_seen column)')
  .option('--days <number>', 'Last N days (default when no period flag is given)')
  .option('--weeks <number>', 'Last N weeks (mutually exclusive with --days/--months)')
  .option('--months <number>', 'Last N months (mutually exclusive with --days/--weeks)')
  .action(async (options: any) => {
    try {
      const weeks = options.weeks != null ? parseInt(options.weeks, 10) : undefined;
      const months = options.months != null ? parseInt(options.months, 10) : undefined;
      const days = (weeks == null && months == null)
        ? (options.days != null ? parseInt(options.days, 10) : 7)
        : (options.days != null ? parseInt(options.days, 10) : undefined);
      runBooksAddedHistogram({ days, weeks, months });
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate books-added histogram:'), (error as any).message);
    }
  });

program
  .command('ratings-by-date-histogram')
  .description('Pivot of the ratings histogram: rows stay the rating brackets, columns become the last N days/weeks/months, and each cell shows how many books were in the DB in that rating range as of that period (driven by the first_seen column)')
  .option('--days <number>', 'Last N days (default when no period flag is given)')
  .option('--weeks <number>', 'Last N weeks (mutually exclusive with --days/--months)')
  .option('--months <number>', 'Last N months (mutually exclusive with --days/--weeks)')
  .action(async (options: any) => {
    try {
      const weeks = options.weeks != null ? parseInt(options.weeks, 10) : undefined;
      const months = options.months != null ? parseInt(options.months, 10) : undefined;
      const days = (weeks == null && months == null)
        ? (options.days != null ? parseInt(options.days, 10) : 7)
        : (options.days != null ? parseInt(options.days, 10) : undefined);
      runRatingsByDateHistogram({ days, weeks, months });
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate ratings-by-date histogram:'), (error as any).message);
    }
  });

program
  .command('dump-list <listIdOrUrl>')
  .description('Dump a Goodreads list to the screen in order: page, global position, title, author. Paginates the whole list politely.')
  .addHelpText('after', `
Examples:
  $ ./dumpList.sh 4893
  $ ./dumpList.sh "https://www.goodreads.com/list/show/4893.Best_Science_Fiction_of_the_21st_Century"
  $ ./dumpList.sh 4893 --grep penumbra
  $ ./dumpList.sh 4893 --maxPages 3`)
  .option('--grep <text>', 'Only print rows whose title or author contains this text (case-insensitive)')
  .option('--maxPages <number>', 'Stop after this many pages (default: whole list)')
  .option('--delaySeconds <number>', 'Seconds between page fetches (default 2)')
  .action(async (listArg, options) => {
    try {
      await runDumpList(listArg, options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to dump list:'), (error as any).message);
    }
  });

program
  .command('scrape-best-of-year')
  .description('Scrape Goodreads best-of-year lists (https://www.goodreads.com/list/best_of_year/<year>) into the book cache. Defaults to every year from 1980 through the current year; books without Listopia pub metadata inherit the list year. Max 100 pages per year.')
  .addHelpText('after', `
Examples:
  $ ./scrapeBestOfYear.sh
  $ ./scrapeBestOfYear.sh --minYear 2020
  $ ./scrapeBestOfYear.sh --minYear 1980 --maxYear 1999`)
  .option('--minYear <year>', 'First year to scrape (default 1980)')
  .option('--maxYear <year>', 'Last year to scrape (default: current year)')
  .option('--delaySeconds <number>', 'Seconds between yearly lists (default 2)')
  .action(async (options) => {
    try {
      await runBestOfYear(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to scrape best-of-year lists:'), (error as any).message);
    }
  });

program
  .command('gen-best-of-year-config')
  .description('Walk the "By year" cross-links on the Best Books of <year> list family (seeds: list/show/34595 and list/best_of_year/2026) and write one bulk-audit entry per year to bulkBestBooksOfYear.json, with criteria.minYear = criteria.maxYear = the list year.')
  .addHelpText('after', `
Examples:
  $ ./genBestOfYearConfig.sh
  $ ./genBestOfYearConfig.sh --out myYears.json`)
  .option('--out <file>', 'Output config path (default bulkBestBooksOfYear.json)')
  .option('--delaySeconds <number>', 'Seconds between page fetches (default 2)')
  .action(async (options) => {
    try {
      await runGenBestOfYearConfig(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate best-of-year config:'), (error as any).message);
    }
  });

program
  .command('author-harvest-status')
  .description('Offline report: which authors have harvested stats, how fresh they are, and the top never-harvested authors by best book ratings')
  .addHelpText('after', `
Examples:
  $ ./authorHarvestStatus.sh`)
  .action(async () => {
    try {
      await runAuthorHarvestStatus();
    } catch (error) {
      console.error(chalk.red.bold('Failed to compute author harvest status:'), (error as any).message);
    }
  });

program
  .command('field-coverage')
  .description('Show per-field population counts and percentages for the books and authors tables')
  .addHelpText('after', `
Examples:
  $ ./fieldCoverage.sh`)
  .action(async () => {
    try {
      await runFieldCoverage();
    } catch (error) {
      console.error(chalk.red.bold('Failed to compute field coverage:'), (error as any).message);
    }
  });

program
  .command('book-page-gaps')
  .description('Show how many of the top-N books by ratings are missing from the browser book-page field coverage, and list the top missing books to decide what to scrape next')
  .addHelpText('after', `
Examples:
  $ npm run book-page-gaps -- --top 100000 --limit 50
  $ ./bookPageGaps.sh --top 100000 --limit 25`)
  .option('--top <number>', 'Pool size: the top-N books by ratings to inspect (default 100000)', '100000')
  .option('--limit <number>', 'How many top missing books to list (default 50)', '50')
  .action(async (options) => {
    try {
      await runBookPageGaps({
        top: parseInt(options.top, 10),
        limit: parseInt(options.limit, 10),
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to compute book-page gaps:'), (error as any).message);
    }
  });

program
  .command('genre-list')
  .description('List the Goodreads genre catalog and compare it to captured tags. Use --scrape to harvest /genres/list (name + # books) into the genres table, tracking first_seen and last_updated. Use --compare to see which genres are already exact tag matches, which have no tag yet, and which tags are not genres. Use --seed-xref to populate the genre_tag_xref normalization table (exact matches + curated spelling-variant cognates like sf/scifi/sci-fi/sff → science-fiction).')
  .addHelpText('after', `
Examples:
  $ ./genreList.sh                    # show the catalog (default: first 50 by name)
  $ ./genreList.sh --limit 200        # show more
  $ ./genreList.sh --scrape           # harvest /genres/list (network, ~17 pages)
  $ ./genreList.sh --compare          # goal 2: genres vs tags (exact / no-tag / tags-not-genres)
  $ ./genreList.sh --compare --sortBy alpha --limit 40
  $ ./genreList.sh --seed-xref        # goal 3: populate genre_tag_xref (exact + cognate aliases)
  $ ./genreList.sh --xref             # view the xref table
  $ ./genreList.sh --xref --cognateOnly  # view just the curated spelling-variant families
  $ ./genreList.sh --compare --sortBy member`)
  .option('--limit <number>', 'Number of rows to show in report/compare/xref mode (default 50)')
  .option('--scrape', 'Scrape /genres/list into the genres table. Network + polite rate limiting.')
  .option('--compare', 'Compare the genre catalog to captured tags (exact matches / no-tag / tags-not-genres). Offline.')
  .option('--sortBy <field>', 'For --compare: sort by count (default), member, or alpha')
  .option('--seed-xref', 'Seed the genre_tag_xref normalization table with exact matches + curated cognate aliases. Offline.')
  .option('--xref', 'Show the genre_tag_xref rows grouped by genre.')
  .option('--cognateOnly', 'With --xref, show only the curated spelling-variant (cognate) families.')
  .action(async (options) => {
    try {
      await runGenreList(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run genre-list:'), (error as any).message);
    }
  });

program
  .command('genre-stats')
  .description('Prototype: aggregate per-genre book counts, position-weighted points, summed ratings, and position-weighted ratings for works above a ratings threshold (default 1,000,000). One row per work, genres ranked by their order in books.genres. Offline; prints each genre\'s /shelf/show and /genres links.')
  .addHelpText('after', `
Examples:
  $ npm run genre-stats --                            # top 20 genres, works >1M ratings
  $ npm run genre-stats -- --minRatings 1000 --limit 2000 --sortBy ratings
  $ npm run genre-stats -- --sortBy weightedRatings`)
  .option('--minRatings <number>', 'Only works with more than this many ratings (default 1000000)')
  .option('--limit <number>', 'Number of genre rows to print (default 20)')
  .option('--sortBy <field>', 'Rank by books, points, ratings, or weightedRatings (default points)')
  .action(async (options) => {
    try {
      runGenreStats({
        minRatings: options.minRatings,
        limit: options.limit,
        sortBy: options.sortBy,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run genre-stats:'), (error as any).message);
    }
  });

program
  .command('monitor-yearly-highly-rated-lists')
  .description('Per year (2012-2026), show distinct eligible works at 4.4+/4.5+/4.6+ avg rating vs the current list size')
  .addHelpText('after', `
Examples:
  $ ./monitorYearlyHighlyRatedLists.sh`)
  .action(async () => {
    try {
      await runMonitorYearlyHighlyRatedLists();
    } catch (error) {
      console.error(chalk.red.bold('Failed to compute yearly highly-rated list monitor:'), (error as any).message);
    }
  });

program
  .command('monitor-top-rated-list')
  .description('Compute the top-N highest-rated books (>=minRatings, no box sets, one book per series) and diff against your Listopia votes')
  .addHelpText('after', `
Examples:
  $ ./monitorTopRatedList.sh
  $ npm run monitor-top-rated-list -- --min 10000 --limit 100
  $ npm run monitor-top-rated-list -- --votes https://www.goodreads.com/list/user_vote/7700658`)
  .option('--votes <ref>', 'Listopia user-votes page id or URL (default 7700658)', '7700658')
  .option('--limit <number>', 'Number of top books to show/compare (default 100)', '100')
  .option('--min <number>', 'Minimum ratings a book must have (default 10000)', '10000')
  .action(async (options) => {
    try {
      await runMonitorTopRatedList({ voteRef: options.votes, limit: options.limit, minRatings: options.min });
    } catch (error) {
      console.error(chalk.red.bold('Failed to monitor top-rated list:'), (error as any).message);
    }
  });

program
  .command('monitor-top-standalones')
  .description('Reorder your Listopia votes for a standalones list: keep only standalone books, highest avg rating first (# ratings as tiebreaker)')
  .addHelpText('after', `
Examples:
  $ ./monitorTopStandalones.sh
  $ npm run monitor-top-standalones
  $ npm run monitor-top-standalones -- --votes https://www.goodreads.com/list/user_vote/9695567`)
  .option('--votes <ref>', 'Listopia user-votes page id or URL (default 9695567)', '9695567')
  .option('--min <number>', 'Minimum ratings a voted book must have to stay (default 10000)', '10000')
  .action(async (options) => {
    try {
      await runMonitorTopStandalones({ voteRef: options.votes, minRatings: options.min });
    } catch (error) {
      console.error(chalk.red.bold('Failed to monitor top standalones list:'), (error as any).message);
    }
  });

program
  .command('series-pos-histogram')
  .description('Show a histogram of the number of books in the cache by series position')
  .option('--byCount', 'Sort positions from most books to least (standalone/multi-volume stay as bookends)')
  .action(async (options) => {
    try {
      await runSummarySeriesPos({ byCount: !!options.byCount });
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate series position histogram:'), (error as any).message);
    }
  });

program
  .command('title-first-word-histogram')
  .description('Show a histogram of the first word of book titles in the cache')
  .option('--limit <number>', 'number of top words to show (default 100)', '100')
  .action(async (options) => {
    try {
      await runTitleFirstWordHistogram({ limit: parseInt(options.limit, 10) });
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate title first word histogram:'), (error as any).message);
    }
  });

program
  .command('title-char-histogram')
  .description('Show a histogram of the first and last character of book titles in the cache (including punctuation like ? ! . ,)')
  .action(async () => {
    try {
      await runTitleCharHistogram();
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate title character histogram:'), (error as any).message);
    }
  });

program
  .command('tag-histogram')
  .description('Show a histogram of tag_books tags: share of books shelved under one tag, and under one or two tags')
  .option('--limit <number>', 'Show only the top N tags (default 50)', '50')
  .option('--min <number>', 'Minimum number of books per tag (default 1000)', '1000')
  .option('--asc', 'Sort ascending (default desc for magnitude; percentages still default ascending)')
  .option('--sortBy <key>', 'Sort key: pct (default), pct2, single, upTo2, total, ratings, shelves, tag', 'pct')
  .action(async (options) => {
    try {
      await runTagHistogram({ limit: options.limit, min: options.min, asc: options.asc, sortBy: options.sortBy });
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate tag histogram:'), (error as any).message);
    }
  });

program
  .command('tag-year-histogram <tag>')
  .description('Show books per year for a specific tag from tag_books xref')
  .option('--min-tags <number>', 'Minimum total number of tags per book (default 1)', '1')
  .option('--by-decade', 'Group by decade instead of year')
  .action(async (tag, options) => {
    try {
      await runTagYearHistogram({
        tag,
        minTags: parseInt(options.minTags, 10),
        byDecade: !!options.byDecade,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate tag-year histogram:'), (error as any).message);
    }
  });

program
  .command('tag-coverage')
  .description('Least number of tags (greedy set-cover) that cover the most books: cumulative unique books and % coverage, with a limit')
  .addHelpText('after', `
Examples:
  $ ./tagCoverage.sh                   # top 20 tags (or until 100%)
  $ ./tagCoverage.sh --limit 50        # show up to 50 tags
  $ ./tagCoverage.sh --limit 1000      # show up to 1000 tags`)
  .option('--limit <number>', 'max number of tags to show (default 20)', '20')
  .action(async (options) => {
    try {
      await runTagCoverage({ limit: options.limit });
    } catch (error) {
      console.error(chalk.red.bold('Failed to compute tag coverage:'), (error as any).message);
    }
  });

program
  .command('tag-first-page-picks')
  .description('Find books that appear on the most tag "first pages" (position 1-50 on a tag\'s shelf) that you have NOT reviewed, and print their cached book info. Uses the cached library import; pass --export/--import to refresh.')
  .addHelpText('after', `
Examples:
  $ npm run tag-first-page-picks -- --limit 20
  $ npm run tag-first-page-picks -- --limit 50
  $ npm run tag-first-page-picks -- --terse --limit 50  # one line per book
  $ npm run tag-first-page-picks -- --includeReviewed  # include books you've already reviewed
  $ npm run tag-first-page-picks -- --library friend --export ~/Downloads/friends_library_export.csv  # someone else's export
  $ ./tagFirstPagePicks.sh --limit 20`)
  .option('--limit <number>', 'Number of top books to show (default 20)', '20')
  .option('--terse', 'One line per book (book link, author, publish year, tag count)')
  .option('--includeReviewed', 'Include books you have already reviewed (default: exclude reviewed)')
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .action(async (options) => {
    try {
      await runTagFirstPagePicks(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to find tag first-page picks:'), (error as any).message);
    }
  });

program
  .command('backfill-series-pos')
  .description('Recompute seriesPos for every cached book from its title and save the cache (fixes stale/incorrect values)')
  .action(async () => {
    try {
      await runBackfillSeriesPos();
    } catch (error) {
      console.error(chalk.red.bold('Failed to backfill series positions:'), (error as any).message);
    }
  });

program
  .command('backfill-pages')
  .description('Copy page counts from the cached library export into booksCache.json where the cache has none')
  .option('--library <name>', 'Named libraries are skipped — only your own export can backfill the shared book cache')
  .action(async (options) => {
    try {
      await runBackfillPages(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to backfill book pages:'), (error as any).message);
    }
  });

program
  .command('backfill-ratings-stats')
  .description('Offline one-time backfill: recompute the derived book_page ratings statistics (mean/median/mode/variance/stddev/skewness/kurtosis/total) from each row\'s stored ratings_dist. Rows without a distribution are left untouched.')
  .action(async () => {
    try {
      await runBackfillRatingsStats();
    } catch (error) {
      console.error(chalk.red.bold('Failed to backfill ratings stats:'), (error as any).message);
    }
  });

program
  .command('avg-histogram')
  .description('Show a histogram of books by average rating, skipping buckets with no books')
  .option('--step <number>', 'Grouping step (default 0.01; 0.01 or less = no grouping)', '0.01')
  .option('--minRatings <number>', 'Only include books with at least this many ratings')
  .option('--maxRatings <number>', 'Only include books with at most this many ratings')
  .option('--hasDetails', 'Only include books that have a scraped details page (a book_page row) — ~282k of 14M books')
  .action(async (options) => {
    try {
      await runAvgHistogram(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate average rating histogram:'), (error as any).message);
    }
  });

program
  .command('work-shelves')
  .description('Scrape all shelves from https://www.goodreads.com/work/shelves/<workId> (page 1 only) for top-rated books not recently scraped')
  .option('--limit <number>', 'Maximum number of books to scrape (default 100)', '100')
  .option('--minRatings <number>', 'Only include books with at least this many ratings (default 1000)', '1000')
  .option('--maxAgeDays <number>', 'Re-scrape books not scraped in this many days (default 30)', '30')
  .option('--dryRun', 'Show what would be scraped without making requests')
  .action(async (options) => {
    try {
      await runWorkShelves(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to scrape work shelves:'), (error as any).message);
    }
  });

program
  .command('author-top-books <n>')
  .description('For the top N books by ratings (from the book cache, filtered by ratings range), scrape each distinct author once to capture their overall stats (avg rating, ratings, reviews, shelves) into the author cache')
  .addHelpText('after', `
Examples:
  $ npm run author-top-books -- 100
  $ npm run author-top-books -- 100 --minRatings 100000 --maxRatings 500000
  $ ./authorTopBooks.sh 100 --skip`)
  .option('--minRatings <number>', 'Only consider books with at least this many ratings')
  .option('--maxRatings <number>', 'Only consider books with at most this many ratings')
  .option('--skip', 'Skip authors whose stats are already captured in the author cache')
  .option('--minAge <number>', 'Re-scrape only authors whose stats are older than N days (skips fresher ones)')
  .option('--withCookie', 'Send the login cookie on author-page requests. Author pages need no auth, so crawls are anonymous by default and run faster; use this to opt back into cookie-authenticated pacing.')
  .action(async (n, options) => {
    const count = parseInt(n, 10);
    if (isNaN(count) || count <= 0) {
      console.error(chalk.red.bold('Error: <n> must be a positive number.'));
      process.exit(1);
    }
    try {
      await runAuthorTopBooks(count, options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run author top books:'), (error as any).message);
    }
  });

program
  .command('author-top-book-histogram')
  .description('For each author in the cache, bin their highest-rated book (by rating count) into the shared ratings-histogram brackets, showing how many authors have their top book in each range')
  .addHelpText('after', `
Examples:
  $ npm run author-top-book-histogram
  $ ./authorTopBookHistogram.sh`)
  .action(async () => {
    try {
      await runAuthorTopBookHistogram();
    } catch (error) {
      console.error(chalk.red.bold('Failed to run author top book histogram:'), (error as any).message);
    }
  });

program
  .command('author-newest-year-histogram')
  .description('For each author, bin their newest cached publication by year or by decade (2000-2009, 2010-2019, 2020-2029), with counts and percents')
  .option('--by <mode>', 'Group by "year" or "decade" (default year)', 'year')
  .option('--sort <sort>', 'Order rows by "year" ascending (default) or "count" descending', 'year')
  .addHelpText('after', `
Examples:
  $ npm run author-newest-year-histogram
  $ npm run author-newest-year-histogram -- --by decade
  $ npm run author-newest-year-histogram -- --by decade --sort count
  $ ./authorNewestYearHistogram.sh
  $ ./authorNewestYearHistogram.sh --by decade --sort count`)
  .action(async (options) => {
    try {
      const mode = options.by === 'decade' ? 'decade' : 'year';
      const sort = options.sort === 'count' ? 'count' : 'year';
      await runAuthorNewestYearHistogram(mode, sort);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run author newest-year histogram:'), (error as any).message);
    }
  });

program
  .command('author-id-year-boundaries')
  .description('Discover first reliable author_id boundaries for each year / year-month (proxy = earliest book publication date; reliable = >=90% of next N readable author IDs above share same period)')
  .option('--min-year <n>', 'Ignore publication years before this (default 2007)', '2007')
  .option('--window <n>', 'Nearby readable-author window size above candidate (default 200)', '200')
  .option('--threshold <n>', 'Required share in window, 0-1 (default 0.9)', '0.9')
  .addHelpText('after', `
Examples:
  $ npm run author-id-year-boundaries
  $ npm run author-id-year-boundaries -- --window 500 --threshold 0.95
  $ npm run author-id-year-boundaries -- --min-year 2005`)
  .action(async (options) => {
    try {
      const minYear = parseInt(options.minYear, 10);
      const window = parseInt(options.window, 10);
      const threshold = parseFloat(options.threshold);
      if (isNaN(minYear) || minYear < 0) {
        console.error(chalk.red.bold('Error: --min-year must be a non-negative number.'));
        process.exit(1);
      }
      if (isNaN(window) || window <= 0) {
        console.error(chalk.red.bold('Error: --window must be a positive number.'));
        process.exit(1);
      }
      if (isNaN(threshold) || threshold <= 0 || threshold > 1) {
        console.error(chalk.red.bold('Error: --threshold must be a number between 0 and 1.'));
        process.exit(1);
      }
      await runAuthorIdYearBoundaries({ minYear, window, threshold });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run author id year boundaries:'), (error as any).message);
    }
  });

program
  .command('author-id-range-year-stats')
  .description('For each 500,000 author_id range, show median and mode of earliest cached publication year per author (ignores publication years < 2007)')
  .option('--range-size <n>', 'Author ID range size (default 500000)', '500000')
  .option('--min-year <n>', 'Ignore publication years before this (default 2007)', '2007')
  .addHelpText('after', `
Examples:
  $ npm run author-id-range-year-stats
  $ npm run author-id-range-year-stats -- --range-size 100000
  $ npm run author-id-range-year-stats -- --min-year 2010`)
  .action(async (options) => {
    try {
      const rangeSize = parseInt(options.rangeSize, 10);
      const minYear = parseInt(options.minYear, 10);
      if (isNaN(rangeSize) || rangeSize <= 0) {
        console.error(chalk.red.bold('Error: --range-size must be a positive number.'));
        process.exit(1);
      }
      if (isNaN(minYear) || minYear < 0) {
        console.error(chalk.red.bold('Error: --min-year must be a non-negative number.'));
        process.exit(1);
      }
      await runAuthorIdRangeYearStats({ rangeSize, minYear });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run author id range year stats:'), (error as any).message);
    }
  });

program
  .command('author-gap-histogram')
  .description('For each author whose newest cached book is within the last 40 years, bin the largest gap in years between their consecutive publication years (gap 0 = all books in one year), with counts and percents')
  .addHelpText('after', `
Examples:
  $ npm run author-gap-histogram
  $ ./authorGapHistogram.sh`)
  .action(async () => {
    try {
      await runAuthorGapHistogram();
    } catch (error) {
      console.error(chalk.red.bold('Failed to run author gap histogram:'), (error as any).message);
    }
  });

program
  .command('author-rekey')
  .description('One-off migration: collapse same-id name-variant rows in the authors table into one id-keyed row and backfill the author_slugs history ledger. Dry run by default; pass --apply to migrate (make a manual copy of goodreads.db first). Keeps the old table as authors_old_<stamp> for rollback. Opens the DB raw, so a pre-rekey name-PK database can still run it.')
  .addHelpText('after', `
Examples:
  $ npm run author-rekey
  $ npm run author-rekey -- --apply
  $ GOODREADS_DB_PATH=/tmp/gr-rehearsal.db ./authorRekey.sh --apply`)
  .option('--apply', 'Perform the migration. Without it, only report what would change.')
  .action((options) => {
    try {
      runAuthorRekey(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to re-key authors:'), (error as any).message);
    }
  });

program
  .command('author-ledger-migrate')
  .description(
    'One-off §4 migration: merge authors.fail_count/last_error into the author_scrape_failures ledger (taking MAX, so a strike recorded in either place survives) and drop all three legacy columns. Merging rather than discarding is deliberate: the two ledgers barely overlap (live DB 569 ids legacy-only, 721 ledger-only), so dropping the legacy counts re-admitted 519 never-crawled authors the old counter had already retired and made a --sortBy topRatings queue GROW instead of shrink. Dry run by default; pass --apply. MUST be run with all crawlers stopped. Idempotent: safe to re-run.'
  )
  .addHelpText('after', `
Examples:
  $ ./authorLedgerMigrate.sh              # report the blast radius, write nothing
  $ ./authorLedgerMigrate.sh --apply     # merge + drop (crawlers stopped)
  $ GOODREADS_DB_PATH=/tmp/gr-rehearsal.db ./authorLedgerMigrate.sh --apply`)
  .option('--apply', 'Perform the migration. Without it, only report what would change.')
  .action((options) => {
    try {
      runAuthorLedgerMigrate(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to migrate the author strike ledger:'), (error as any).message);
      process.exit(1);
    }
  });

program
  .command('author-mint')
  .description(
    'Offline backfill-mint: create a minimal authors row (id + best-known name, slug NULL) for every books.author_id that has no authors row yet. Dry run by default; pass --apply. Offline and fast (seconds) versus author-orphans --scrape, which mints the same ids over the network at ~2s each (~8 days for the backlog). Needs no crawl running to be correct, but stop other crawlers first — it is a large burst of writes.'
  )
  .addHelpText(
    'after',
    `
Examples:
  $ npm run author-mint
  $ npm run author-mint -- --apply

After minting, scrape the new rows with:
  ./authorRescan.sh --multiPage --onlyUntouched --sortBy topRatings --minRatings 0 --limit 500000

Minted rows have no stats and no slug until their author page is scraped; that
scrape is what writes the canonical name/slug and the author_slugs ledger row.`
  )
  .option('--apply', 'Perform the mint. Without it, only report what would be created.')
  .action((options) => {
    try {
      const result = runAuthorMint(options);
      reportAuthorMint(result);
    } catch (error) {
      console.error(chalk.red.bold('Failed to mint authors:'), (error as any).message);
    }
  });

program
  .command('author-orphans')
  .description('List authors that appear in the book cache but have no author-cache entry, ordered by their highest-rated book (by rating count). Read-only (no network) unless --scrape. Add --inspect to also print a per-orphan browser URL and bucket each as multi-author / no author id / genuinely missing. Add --scrape to ingest the "genuinely missing" orphans (those with an authorId) into the author cache; combine with --multiPage to crawl each author\'s full catalog.')
  .addHelpText('after', `
Examples:
  $ npm run author-orphans
  $ npm run author-orphans -- --limit 20 --minRatings 100000
  $ npm run author-orphans -- --inspect --limit 30
  $ ./authorOrphans.sh --inspect --limit 30
  # Ingest book-only authors into the author cache (first page of each catalog):
  $ npm run author-orphans -- --scrape --limit 25
  # Same, but crawl each author's full multi-page catalog:
  $ npm run author-orphans -- --scrape --multiPage --limit 10
  $ ./authorOrphans.sh --scrape --multiPage --limit 10
  # Also ingest multi-author run-together names that still carry an authorId
  # (scraped by id; cache key comes from the scraped page):
  $ npm run author-orphans -- --scrape --multiPage --includeConcat --limit 50`)
  .option('--limit <number>', 'Show top N orphans (default 50)')
  .option('--minRatings <number>', 'Only orphans whose top book has at least this many ratings')
  .option('--maxRatings <number>', 'Only orphans whose top book has at most this many ratings')
  .option('--inspect', 'Print a per-orphan browser URL and classify each (multi-author / no id / genuinely missing)')
  .option('--scrape', 'Ingest book-only authors (genuinely missing, with an authorId) into the author cache. Network + polite rate limiting.')
  .option('--multiPage', 'With --scrape, crawl each author\'s full catalog (all pages) instead of the first page only')
  .option('--includeConcat', 'With --scrape, also ingest multi-author run-together names that carry an authorId. The scraper builds the URL from the id alone and keys the cache from the canonical page name, so a dirty name does not block it.')
  .option('--withCookie', 'Send the login cookie on author-page requests. Author pages need no auth, so crawls are anonymous by default and run faster; use this to opt back into cookie-authenticated pacing (GR_AUTHOR_DELAY_MS/GR_PAGE_DELAY_MS override delays; GR_USE_COOKIE=1 works too).')
  .action(async (options) => {
    try {
      await runAuthorOrphans(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to list author orphans:'), (error as any).message);
    }
  });

program
  .command('author-roles')
  .description('Rank the contributor roles Goodreads appends to author strings ("Vincenzo Bellini(Composer)", "John Joseph Adams(Editor)") — parsed from books.author text against a curated role vocabulary, so org-name parens like "(USA)" do not count. Read-only local query; no network.')
  .addHelpText('after', `
Examples:
  $ ./authorRoles.sh                     # roles by book count (top 40)
  $ ./authorRoles.sh --limit 100         # more roles
  $ ./authorRoles.sh --min-books 500     # only roles on 500+ books
  $ ./authorRoles.sh --role composer             # books credited as Composer
  $ ./authorRoles.sh --role editor --authors     # authors credited as Editor, ranked
  $ ./authorRoles.sh --all                # unfiltered candidates (tune the vocabulary)`)
  .option('--role <name>', 'Detail mode: list the books (or with --authors, the authors) credited with this role')
  .option('--authors', 'With --role: aggregate by author instead of listing books')
  .option('--all', 'Skip the role-vocabulary filter and show every paren candidate')
  .option('--limit <number>', 'How many rows to show (default 40)')
  .option('--min-books <number>', 'Summary only: only roles on at least this many books (default 1)')
  .action(async (options) => {
    try {
      await runAuthorRoles({ role: options.role, authors: !!options.authors, all: !!options.all, limit: options.limit, minBooks: options.minBooks });
    } catch (error) {
      console.error(chalk.red.bold('Failed to report author roles:'), (error as any).message);
    }
  });

program
  .command('author-rescan')
  .description('Re-scrape the author page for each author matching the reader criteria (--limit/--sortBy/--minRatings/--maxRatings/--maxBooks) to refresh their stats in the author cache. Use --rescanMissing to target only authors with no stats yet. Use --multiPage to target authors with null or ≥2 catalog pages and crawl all pages. Use --maxBooks to cap the qualifying books in cache. Use --minYear to find authors with recent books (first page only, sorted by original_publication_year).')
  .addHelpText('after', `
Examples:
  $ npm run author-rescan -- --limit 50
  $ npm run author-rescan -- --sortBy averageRating --minRatings 100000 --limit 10
  $ npm run author-rescan -- --rescanMissing --limit 500
  $ npm run author-rescan -- --multiPage --minRatings 300000 --sortBy numRatings --limit 2000 --minAge 3
  $ npm run author-rescan -- --multiPage --onlyUntouched --minRatings 1000 --sortBy numRatings --limit 5000 --minAge 0
  $ ./authorRescan.sh --multiPage --sortBy topRatings --minRatings 0 --maxBooks 29 --limit 50000
  $ npm run author-rescan -- --sort original_publication_year --limit 50
  $ npm run author-rescan -- --minYear 2025 --limit 500
  $ ./authorRescan.sh --rescanMissing --minAge 30 --limit 500`)
  .option('--limit <number>', 'Number of authors to refresh (default 100)', '100')
  .option('--sortBy <field>', 'Sort field: numRatings, averageRating, numReviews, numShelves, ratingsRate (per-day growth in rating count, computed when a stats scrape sees ratings increase — first scrape of an author only sets a baseline; best combined with --multiPage to re-scrape the fastest-growing authors most often), topRatings (max ratings of the author\'s top book, from the books table — best for --multiPage --onlyUntouched since never-scraped authors have no author-page stats yet; default numRatings), or newestYear (max publish year of the author\'s qualifying books — combine with --minBookYear to rank untouched authors with recent books first). With topRatings/newestYear, --minRatings/--maxRatings filter on that top-book rating too.', 'numRatings')
  .option('--minRatings <number>', 'Only consider authors with at least this many ratings')
  .option('--maxRatings <number>', 'Only consider authors with at most this many ratings')
  .option('--maxBooks <number>', 'Keep only authors with at most this many qualifying books in the cache. The count follows --minRatings/--minBookYear, so use --minRatings 0 for a raw book count. Works with --multiPage, --rescanMissing, and --rescanMissingField.')
  .option('--minAge <days>', 'Skip authors whose stats were last updated within this many days (default 0 = scrape everything)')
  .option('--rescanMissing', 'Target only authors with no stats yet')
  .option('--rescanMissingField <field>', 'Target only authors that were author-page-scraped (avg set) but are missing a count field: ratings, reviews, or shelves. Skips never-scraped authors (use --rescanMissing for those). Use after parser fixes (e.g. a missed singular "1 rating") or when a field intermittently failed to parse. Default sort is --sortBy topRatings so popular-but-missed authors come first; --minRatings/--maxRatings then filter on the top-book rating.')
  .option('--multiPage', 'Target authors with null or ≥2 catalog pages (skip single-page catalogs); crawls all pages')
  .option('--onlyUntouched', 'With --multiPage, target only authors that have never been multi-page-crawled (no catalogPages yet). Use with --minAge 0 to grind exactly the remaining first-pass tail.')
  .option('--withCookie', 'Send the login cookie on author-page requests. Author pages need no auth, so crawls are anonymous by default and run faster; use this to opt back into cookie-authenticated pacing (GR_AUTHOR_DELAY_MS/GR_PAGE_DELAY_MS override delays; GR_USE_COOKIE=1 works too).')
  .option('--minBookYear <year>', 'With --multiPage/--onlyUntouched and --sortBy topRatings or newestYear: only count books published ≥ this year (and with ≥ --minRatings ratings) when qualifying/sorting authors; authors with no qualifying book are excluded. Using --sortBy newestYear sorts by newest qualifying book first.')
  .option('--sort <field>', 'Goodreads author-list sort order: popularity (default), title, original_publication_year, average_rating, number_of_pages')
  .option('--minYear <year>', 'Find authors with a book published in/after this year; sorts by original_publication_year (unless --sort given) and reads the first page only')
  .action(async (options) => {
    try {
      await runAuthorRescan(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run author rescan:'), (error as any).message);
    }
  });

program
  .command('author-recent')
  .description('Rescrape authors who have a book published within the last N years: page 1 of their works list, sorted by original_publication_year (newest first), so recent outputs refresh author stats and harvest their recent books. Candidates come from the books table (author has a qualifying recent book). Default order is most overall author-page ratings to least; --sortBy newestYear instead runs newest qualifying book first (upcoming/future years first and treated equally, then the current year, then back). Skips authors updated within --minAge days (default 14).')
  .addHelpText('after', `
Examples:
  $ npm run author-recent -- --limit 100
  $ npm run author-recent -- --years 5 --limit 200
  $ npm run author-recent -- --minAge 30 --limit 50
  $ npm run author-recent -- --sortBy newestYear --years 10 --minAge 14
  $ ./authorRecent.sh              # defaults: 10 years, 14-day minAge, limit 100`)
  .option('--limit <number>', 'Number of authors to refresh (default 100)', '100')
  .option('--years <number>', 'Recency window: rescrape authors with a book published within this many years (default 10)', '10')
  .option('--minAge <days>', 'Skip authors whose stats were last updated within this many days (default 14)', '14')
  .option('--sortBy <mode>', 'Candidate order: "ratings" (most author-page ratings first, default) or "newestYear" (newest qualifying book first; future years equal, then current year, then back, tie-broken by the highest-rated book and then name)', 'ratings')
  .option('--withCookie', 'Send the login cookie on author-page requests. Author pages need no auth, so crawls are anonymous by default and run faster; use this to opt back into cookie-authenticated pacing (GR_AUTHOR_DELAY_MS/GR_PAGE_DELAY_MS override delays; GR_USE_COOKIE=1 works too).')
  .action(async (options) => {
    try {
      await runAuthorRecent(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run author recent:'), (error as any).message);
    }
  });

program
  .command('author-one [urlOrSlug]')
  .description('Scrape the overall stats (avg rating, ratings, reviews, shelves) for a single author page and update the author cache. Accepts a full author URL, a slug like 14018357.Steve_the_Noob, or a numeric author ID. Add --multiPage to also crawl the author\'s full back catalog (all pages of their works list). Or pass --file <path> to scrape a whole list of author IDs/URLs/slugs (one per line), skipping any already in the cache. Pass --dryRun to report the new/cached counts without fetching or writing.')
  .option('--multiPage', 'Crawl the author\'s entire catalog (all pages of their works list) instead of the first page only')
  .option('--withCookie', 'Send the login cookie on author-page requests. Author pages need no auth, so crawls are anonymous by default and run faster; use this to opt back into cookie-authenticated pacing.')
  .option('--file <path>', 'Scrape every author in <path> (one ID, URL, or slug per line; blank lines and # comments ignored; Goodreads sitemap XML and .xml.gz also supported). Authors already in the cache are skipped. Pair with --multiPage for a full back-catalog crawl.')
  .option('--dryRun', 'Parse the input/file and report how many author IDs are new vs already cached, without fetching or writing')
  .addHelpText('after', `
Examples:
  $ npm run author-one -- 14018357.Steve_the_Noob
  $ npm run author-one -- https://www.goodreads.com/author/show/14018357.Steve_the_Noob
  $ npm run author-one -- 8777 --multiPage
  $ ./authorOne.sh 14018357.Steve_the_Noob
  $ ./authorOne.sh 8777 --multiPage
  # Batch: scrape a list of author IDs, full back catalog, skipping cached ones
  $ ./authorOne.sh --file missed-author-ids.txt --multiPage
  # Preview a sitemap: counts only, no fetches/writes
  $ ./authorOne.sh --file sitemap.178.xml --dryRun`)
  .action(async (urlOrSlug, options) => {
    try {
      if (options.file) {
        await runAuthorOneFile(options.file, { multiPage: !!options.multiPage, withCookie: !!options.withCookie, dryRun: !!options.dryRun });
      } else if (urlOrSlug) {
        await runAuthorOne(urlOrSlug, { multiPage: !!options.multiPage, withCookie: !!options.withCookie, dryRun: !!options.dryRun });
      } else {
        console.error(chalk.red.bold('Error: pass an author URL/slug/id, or --file <path> for a batch.'));
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(chalk.red.bold('Failed to update author(s):'), (error as any).message);
    }
  });

program
  .command('author-sitemap-monitor')
  .description('Monitor the Goodreads author sitemap: preview shards, enqueue new/changed authors, and scrape them. Use --dryRun to preview only.')
  .option('--dryRun', 'Preview only: download/parse/report, no enqueue or scrape')
  .option('--files <number>', 'Shards to ingest this run (default 2)')
  .option('--start <shard>', 'First shard number (default: next unprocessed)')
  .option('--index <url>', 'Author sitemap index URL', AUTHOR_SITEMAP_INDEX_URL)
  .option('--force', 'Re-download and reparse even when hash/size say the shard is unchanged')
  .option('--enqueueOnly', 'Preview and enqueue candidates without scraping')
  .option('--authors <number>', 'Max author scrapes this run (0 = no cap; default 100)')
  .option('--minAge <days>', 'Defer changed authors scraped within this many days (default 90)', '90')
  .option('--only <new|changed>', 'Restrict queue draining to one candidate reason')
  .option('--multiPage', 'Force a full back-catalog crawl for every candidate')
  .option('--withCookie', 'Send the login cookie and use cookie-authenticated pacing')
  .addHelpText('after', `
Examples:
  $ ./authorSitemapMonitor.sh --dryRun --files 3
  $ ./authorSitemapMonitor.sh --files 3 --enqueueOnly
  $ ./authorSitemapMonitor.sh --authors 100
  $ ./authorSitemapMonitor.sh --files 3 --authors 100 --minAge 90`)
  .action(async (options) => {
    try {
      await runAuthorSitemapMonitor(options);
    } catch (error) {
      console.error(chalk.red.bold('Author sitemap monitor failed:'), (error as any).message);
      process.exitCode = 1;
    }
  });

program
  .command('list-sitemap-monitor')
  .description('Monitor the Goodreads list sitemap: scrape new lists and lists whose lastmod is newer than their last scrape and older than --minAge days. Use --dryRun to preview only.')
  .option('--dryRun', 'Preview/classify only: no list scrapes and no ledger writes')
  .option('--files <number>', 'Shards to walk this run (default: all)')
  .option('--start <shard>', 'First shard number (default: first in the index)')
  .option('--end <shard>', 'Last shard, inclusive (requires --start; excludes --files)')
  .option('--index <url>', 'List sitemap index URL', LIST_SITEMAP_INDEX_URL)
  .option('--force', 'Ignore an interrupted cursor and restart the shard at entry 0')
  .option('--maxLists <number>', 'Max list scrapes this run (0 = no cap)', '0')
  .option('--minAge <days>', 'Recency window for lastmod-vs-last-scrape', '90')
  .option('--listMaxPages <number>', 'Cap pages per list (a capped crawl is never marked scraped)')
  .addHelpText('after', `
Examples:
  $ ./listSitemapMonitor.sh --dryRun
  $ ./listSitemapMonitor.sh
  $ ./listSitemapMonitor.sh --files 1
  $ ./listSitemapMonitor.sh --start 388 --end 390
  $ ./listSitemapMonitor.sh --maxLists 500 --minAge 60`)
  .action(async (options) => {
    try {
      await runListSitemapMonitor(options);
    } catch (error) {
      console.error(chalk.red.bold('List sitemap monitor failed:'), (error as any).message);
      process.exitCode = 1;
    }
  });

program
  .command('list-sitemap-gap-check')
  .description('Politely re-read page 1 of lists missing from the latest complete Goodreads list sitemap, recording each outcome so only reachable, non-flaky gaps reach the static report.')
  .option('--dryRun', 'Show the candidate queue only: no page reads and no outcome writes')
  .option('--snapshot <date>', 'Pin a sitemap snapshot by DATE(index_lastmod), e.g. 2026-11-14')
  .option('--allowIncomplete', 'Allow checking against an in-progress snapshot (default: latest complete only)')
  .option('--limit <number>', 'Max lists to check this run (0 = all, resumable via --after)', '0')
  .option('--after <listId>', 'Resume after this list id (keyset cursor)')
  .option('--maxMinutes <number>', 'Stop after this many minutes; progress is saved (0 = no limit)', '0')
  .option('--maxRecentErrors <number>', 'Skip lists with more than this many failures in the trailing window (0 = no filter)', '3')
  .option('--recentErrorWindowDays <number>', 'Trailing window for --maxRecentErrors', '30')
  .addHelpText('after', `
Examples:
  $ ./listSitemapGapCheck.sh --dryRun --limit 20
  $ ./listSitemapGapCheck.sh --limit 100 --maxMinutes 30
  $ ./listSitemapGapCheck.sh --snapshot 2026-11-14 --after 12345678
  $ npm run list-sitemap-gap-check -- --dryRun`)
  .action(async (options) => {
    try {
      await runListSitemapGapCheck(options);
    } catch (error) {
      console.error(chalk.red.bold('List sitemap gap check failed:'), (error as any).message);
      process.exitCode = 1;
    }
  });

program
  .command('author-dedupe')
  .description('Merge duplicate author rows that share an id under different name variants (mangled spacing, role suffixes) and un-mangle remaining names. Dry run unless --apply')
  .addHelpText('after', `
Examples:
  $ npm run author-dedupe
  $ npm run author-dedupe -- --apply
  $ ./authorDedupe.sh --apply`)
  .option('--apply', 'Write changes to the database (backs up first)', false)
  .action(async (options) => {
    try {
      await runAuthorDedupe({ apply: options.apply });
    } catch (error) {
      console.error(chalk.red.bold('Failed to dedupe authors:'), (error as any).message);
    }
  });

program
  .command('browser-book-scrape')
  .description('Harvest rich per-book fields (genres, publisher, ISBNs, ratings-by-star, currently-reading, editions, …) for prioritized /book/show pages. Default: books with the most ratings that are missing genres. --candidate coverage-gap targets work-representative editions (books.is_work_rep) that have no book_page row — the exact "works without field coverage" gap the ratingsCoverageHistogram WORK+F column reveals — most ratings first. Headed Chromium by default (logged-in session, WAF-safe, adds editions count); --engine axios for the faster SSR fallback when Goodreads isn\'t throttling the axios transport.')
  .addHelpText('after', `
Examples:
  $ npm run browser-book-scrape -- --limit 20
  $ npm run browser-book-scrape -- --limit 100 --minRatings 100000 --sort ratingsDesc
  $ npm run browser-book-scrape -- --candidate coverage-gap --limit 1000
  $ npm run browser-book-scrape -- --candidate coverage-gap --limit 300000   (most ratings first)
  $ npm run browser-book-scrape -- --candidate missing-work-id --limit 300000 --minRatings 100000 --sort random
  $ npm run browser-book-scrape -- --skip-has genres,work-id --sort random --limit 5
  $ npm run browser-book-scrape -- --engine axios --limit 20   (SSR path when axios isn't throttled)
  $ npm run browser-book-scrape -- --dryRun --limit 10
  $ ./browserBookScrape.sh --limit 50
  $ ./scrapeCoverageGaps.sh --limit 50            (same as --candidate coverage-gap)
  $ GOODREADS_STRICT_THROTTLE=1 npm run browser-book-scrape -- --limit 5   (abort on 202/403)
Resume: books already scraped (browser_scrape.status=ok) are skipped unless --force.
Throttling: 202/403 → 60s cooldown + 1 retry; abort after 2 consecutive throttles (--maxConsecutiveThrottles).`)
  .option('--limit <number>', 'Number of books to scrape (default 10)', '10')
  .option('--minRatings <number>', 'Only target books with at least this many ratings')
  .option('--candidate <source>', 'Candidate source: default (skip-has criteria), coverage-gap (work reps with no book_page row, most ratings first), or missing-work-id (books with no work_id and no book_page row)', 'default')
  .option('--all-works', 'With --candidate coverage-gap, include all editions with work_id missing book_page (not just is_work_rep)')
  .option('--skip-has <criteria>', 'Only target books MISSING all of these: genres|work-id|tags (default genres)', 'genres')
  .option('--sort <order>', 'Backlog order: ratingsDesc (default), ratingsAsc, random', 'ratingsDesc')
  .option('--engine <engine>', 'Fetch engine: browser (default, headed Chromium, logged-in, adds editions count) or axios (SSR fallback)', 'browser')
  .option('--dryRun', 'Show the backlog without fetching or writing')
  .option('--force', 'Re-scrape books that already have a successful checkpoint')
  .option('--cooldown-ms <number>', 'Cooldown sleep after a throttled response before the single retry (default 60000)')
  .option('--maxConsecutiveThrottles <number>', 'Give up after this many consecutive throttled books (default 2; 0 = keep going)', '2')
  .action(async (options) => {
    try {
      const candidateSource = String(options.candidate ?? 'default');
      const skipHas = String(options.skipHas).split(',').map((s: string) => s.trim()).filter(Boolean);
      await runBrowserBookScrape({
        limit: parseInt(options.limit, 10),
        minRatings: options.minRatings !== undefined ? parseInt(options.minRatings, 10) : undefined,
        skipHas,
        sort: options.sort,
        engine: options.engine,
        candidateSource: candidateSource === 'coverage-gap' || candidateSource === 'missing-work-id' ? candidateSource : 'default',
        dryRun: !!options.dryRun,
        force: !!options.force,
        cooldownMs: options.cooldownMs !== undefined ? parseInt(options.cooldownMs, 10) : undefined,
        maxConsecutiveThrottles: options.maxConsecutiveThrottles !== undefined ? parseInt(options.maxConsecutiveThrottles, 10) : undefined,
        allWorks: !!options.allWorks,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run browser book scrape:'), (error as any).message);
    }
  });

program
  .command('rescrape-top-works')
  .description('Playwright rescrape of the union of the top N English works by ratings, reviews, currently reading, to read, and edition count (default N=2000 per metric). Skips editions with a successful scrape in the last 3 days (--minAge). Uses the headed, logged-in browser session and the same 2-4s pacing/checkpoint/book_page writer as browser-book-scrape.')
  .addHelpText('after', `
Examples:
  $ npm run rescrape-top-works -- --dryRun                 (show union counts, no network)
  $ npm run rescrape-top-works --                          (N=2000 per metric, minAge=3d)
  $ npm run rescrape-top-works -- -n 500 --minAge 7
  $ bash rescrapeTopWorks.sh --dryRun        (wrapper is mode 644; use bash)
Pacing: one headed Chromium window, 2-4s between works; do not run alongside
other /book/show crawlers. Throttling: 60s cooldown + 1 retry, stop after 2
consecutive throttles (GOODREADS_STRICT_THROTTLE=1 aborts immediately).`)
  .option('-n, --limit <number>', 'Top N works per metric (default 2000)', '2000')
  .option('--minAge <days>', 'Skip editions successfully scraped within this many days (default 3)', '3')
  .option('--dryRun', 'Show per-metric counts and the union without fetching or writing')
  .option('--cooldown-ms <number>', 'Cooldown after a throttled response before the single retry (default 60000)')
  .option('--maxConsecutiveThrottles <number>', 'Stop after this many consecutive throttles (default 2; 0 = keep going)', '2')
  .action(async (options) => {
    try {
      await runRescrapeTopWorks({
        limit: options.limit,
        minAge: options.minAge,
        dryRun: !!options.dryRun,
        cooldownMs: options.cooldownMs,
        maxConsecutiveThrottles: options.maxConsecutiveThrottles,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run rescrape-top-works:'), (error as any).message);
    }
  });

program
  .command('rescrape-top-authors')
  .description('Author-page refrescaper for the union of the top N authors by ratings, reviews, shelves, catalog pages, and average rating (default N=2000 per metric). An author qualifies if they rank in the top N for ANY metric. The average-rating list only considers authors with at least --minAvgRatings ratings. By default it refreshes page 1 (the author\'s most popular books) plus stats; pass --multiPage to crawl the full back catalog. Authors are scraped least-recently-scraped first, skipping any scraped within --minAge days (default 7; use --minAge 0 to rescrape every eligible author). Reuses the author-rescan crawler (cheerio author page, per-author pacing, strike ledger, author-cache writes).')
  .addHelpText('after', `
Examples:
  $ npm run rescrape-top-authors -- --dryRun               (show union counts, no network)
  $ npm run rescrape-top-authors --                        (page 1 + stats, N=2000/metric)
  $ npm run rescrape-top-authors -- -n 500 --minAvgRatings 1000
  $ npm run rescrape-top-authors -- --multiPage            (full back catalog)
  $ npm run rescrape-top-authors -- --minAge 0             (ignore the 7-day recency skip)
  $ bash rescrapeTopAuthors.sh --dryRun        (wrapper is mode 644; use bash)
Pacing: the same polite author-page cadence as author-rescan (anonymous by
default; --withCookie opts into cookie-authenticated pacing). Do not run
alongside other author-page crawlers.`)
  .option('-n, --limit <number>', 'Top N authors per metric (default 2000)', '2000')
  .option('--minAvgRatings <number>', 'Minimum ratings for an author to qualify for the average-rating top list (default 100)', '100')
  .option('--minAge <days>', 'Skip authors whose page was scraped within this many days (default 7; use 0 to rescrape everything)', '7')
  .option('--multiPage', 'Crawl the full author back catalog (all catalog pages) instead of page 1 only')
  .option('--dryRun', 'Show per-metric counts and the union without fetching or writing')
  .option('--withCookie', 'Send the login cookie on author-page requests (anonymous by default)')
  .action(async (options) => {
    try {
      await runRescrapeTopAuthors({
        limit: options.limit,
        minAvgRatings: options.minAvgRatings,
        minAge: options.minAge,
        multiPage: !!options.multiPage,
        dryRun: !!options.dryRun,
        withCookie: !!options.withCookie,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run rescrape-top-authors:'), (error as any).message);
    }
  });

program
  .command('browser-login')
  .description('One-time interactive login for the headed browser session. Opens a persistent Chromium profile window; sign in with email + password, and the session is saved for every future --engine browser run. (Injecting config.json cookies into Playwright does NOT authenticate — Amazon/Goodreads cookies carry Secure/HttpOnly flags the browser enforces.)')
  .addHelpText('after', `
Examples:
  $ npm run browser-login
  $ ./browserLogin.sh
  $ npm run browser-login -- --reset      (wipe the profile before re-logging-in)
Profile: ~/.goodreads/browser-profile`)
  .option('--reset', 'Delete the existing browser profile before opening the login window', false)
  .option('--timeout <seconds>', 'Seconds to wait for you to sign in (default 300)', '300')
  .action(async (options) => {
    try {
      await runBrowserLogin({ reset: !!options.reset, timeoutSeconds: parseInt(options.timeout, 10) });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run browser login:'), (error as any).message);
    }
  });

program
  .command('list-walk')
  .description('Walk a Goodreads Listopia list through its rating-range description chain, harvesting each book (browser engine, logged-in session). Starts at the given list, skips already-harvested books, pages through the list, then follows the description chain link to the next sibling list (e.g. 1,000,000+ → 500,000-999,999 → 200,000-499,999).')
  .addHelpText('after', `
Examples:
  $ npm run list-walk -- --list 35080 --limit 20      (One Million Ratings! → down the chain)
  $ ./listWalk.sh --list 35080 --limit 100
  $ ./listWalk.sh --list 35177 --limit 50 --direction asc   (also uphill)
  $ ./listWalk.sh --list 35080 --dryRun --limit 10    (enumerate lists + books, no fetches/writes)
  $ ./listWalk.sh --list 35080 --maxLists 3 --limit 50   (cap the chain length)
Resume: done lists and harvested books are skipped unless --force.
Throttling: same 60s cooldown + 1 retry + 2-consecutive abort as browser-book-scrape.`)
  .option('--list <idOrUrl>', 'Starting list id or URL (default 35080 = "One Million Ratings!")', '35080')
  .option('--direction <order>', 'Chain direction: desc (higher→lower rating ranges, default) or asc', 'desc')
  .option('--limit <number>', 'Total BOOKS to fetch across the whole walk, 0 = unlimited (default 20)', '20')
  .option('--maxLists <number>', 'Maximum number of lists to walk before stopping, 0 = follow the chain to the end (default 0)', '0')
  .option('--skip-has <criteria>', 'Only fetch books MISSING all of these: genres|work-id|tags (default genres)', 'genres')
  .option('--relist-days <number>', 'Re-walk a list previously marked done if it was last scraped more than this many days ago (default 0 = never, without --force)', '0')
  .option('--dryRun', 'Enumerate lists + their books via list pages (network), but fetch no books and write nothing')
  .option('--force', 'Re-walk done lists and re-fetch books that already have a successful checkpoint')
  .option('--cooldown-ms <number>', 'Cooldown sleep after a throttled response before the single retry (default 60000)')
  .option('--maxConsecutiveThrottles <number>', 'Give up after this many consecutive throttled books (default 2; 0 = keep going)', '2')
  .action(async (options) => {
    try {
      const skipHas = String(options.skipHas).split(',').map((s: string) => s.trim()).filter(Boolean);
      await runListWalker({
        list: String(options.list),
        direction: options.direction,
        limit: parseInt(options.limit, 10),
        maxLists: parseInt(options.maxLists, 10),
        skipHas,
        dryRun: !!options.dryRun,
        force: !!options.force,
        relistDays: parseInt(options.relistDays, 10),
        cooldownMs: options.cooldownMs !== undefined ? parseInt(options.cooldownMs, 10) : undefined,
        maxConsecutiveThrottles: parseInt(options.maxConsecutiveThrottles, 10),
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run list walk:'), (error as any).message);
    }
  });

program
  .command('list-tag-walk')
  .description('Walk the Listopia by-tag index (e.g. https://www.goodreads.com/list/tag/2024): read every page of lists at the bottom pager, crawl each list into the DB (books + authors), and report per-list time, book count, books added, and authors added.')
  .addHelpText('after', `
Examples:
  $ ./listTagWalk.sh 2024                    (all lists under list/tag/2024)
  $ ./listTagWalk.sh 2024 --page-start 2     (start at tag-index page 2, read to the end)
  $ ./listTagWalk.sh 2024 --page-start 1 --page-end 3   (only tag-index pages 1-3)
  $ ./listTagWalk.sh 2024 --skip-days 0      (re-scrape everything, ignore the window)
  $ ./listTagWalk.sh 2024 --dryRun           (enumerate the lists, crawl nothing)
  $ ./listTagWalk.sh 2024 --list-max-pages 20 (cap each list's own crawl at 20 pages)
Skipping: lists fully scraped to the end within the last --skip-days days
(default 7) are skipped; the list_scrapes table tracks list id, list name,
first scraped, and last scraped. --list-max-pages crawls are partial and are
NOT recorded as fully scraped. Set --skip-days 0 to disable skipping.
Throttling: same 60s cooldown + 1 retry + 2-consecutive abort behavior as browser-book-scrape.`)
  .option('--tag <tag>', 'Listopia tag to walk, e.g. "2024" (URL slug, not display text)')
  .option('--page-start <number>', 'Tag-index page to start at (default 1)', '1')
  .option('--page-end <number>', 'Tag-index page to stop at, inclusive; default reads all pages to the end')
  .option('--list-max-pages <number>', 'Stop each individual list crawl after this many pages (default: whole list)')
  .option('--skip-days <number>', 'Skip lists whose last full scrape is younger than this many days (default 7; 0 = never skip)', '7')
  .option('--dryRun', 'Enumerate the lists under the tag via tag pages but crawl none of them')
  .action(async (options) => {
    try {
      const tag = String(options.tag || '');
      if (!tag) {
        console.error(chalk.red.bold('Error: --tag is required (e.g. --tag 2024).'));
        return;
      }
      await runListTagWalker({
        tag,
        startPage: parseInt(options.pageStart, 10),
        endPage: options.pageEnd !== undefined ? parseInt(options.pageEnd, 10) : undefined,
        listMaxPages: options.listMaxPages !== undefined ? parseInt(options.listMaxPages, 10) : undefined,
        skipDays: parseInt(options.skipDays, 10),
        dryRun: !!options.dryRun,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run list tag walk:'), (error as any).message);
    }
  });

program
  .command('list-popular-walk')
  .description('Walk the Listopia popular-lists directory (https://www.goodreads.com/list/popular_lists): read ONE directory page, crawl EACH list on it into the DB (books + authors), then advance to the next directory page. Enumeration and harvesting are interleaved — it never buffers all ~100 directory pages up front. Pass --dryRun to just list the lists instead of crawling.')
  .addHelpText('after', `
Examples:
  $ ./listPopularWalk.sh                       (crawl every list in the directory)
  $ ./listPopularWalk.sh --dryRun              (enumerate every list, crawl nothing)
  $ ./listPopularWalk.sh --page-start 2        (start at directory page 2, read to the end)
  $ ./listPopularWalk.sh --page-start 1 --page-end 3   (directory pages 1-3 only)
  $ ./listPopularWalk.sh --skip-days 0         (harvest everything, ignore the window)
  $ ./listPopularWalk.sh --list-max-pages 20   (cap each list's crawl at 20 pages)
Skipping: lists fully scraped to the end within the last --skip-days days
(default 7) are skipped; the list_scrapes table tracks list id, list name,
first scraped, and last scraped. --list-max-pages crawls are partial and are
NOT recorded as fully scraped. Set --skip-days 0 to disable skipping.`)
  .option('--page-start <number>', 'Directory page to start at (default 1)', '1')
  .option('--page-end <number>', 'Directory page to stop at, inclusive; default reads all pages to the end')
  .option('--list-max-pages <number>', 'Stop each individual list crawl after this many pages (default: whole list)')
  .option('--skip-days <number>', 'Skip lists whose last full scrape is younger than this many days (default 7; 0 = never skip)', '7')
  .option('--dryRun', 'Enumerate the lists on each directory page but crawl none of them')
  .action(async (options) => {
    try {
      await runListPopularWalker({
        startPage: parseInt(options.pageStart, 10),
        endPage: options.pageEnd !== undefined ? parseInt(options.pageEnd, 10) : undefined,
        listMaxPages: options.listMaxPages !== undefined ? parseInt(options.listMaxPages, 10) : undefined,
        skipDays: parseInt(options.skipDays, 10),
        dryRun: options.dryRun,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run popular-lists walk:'), (error as any).message);
    }
  });

program
  .command('list-tag-backfill')
  .description('Work down the list-tag backlog: find every list the DB knows about that has no row in the list_tags table, then read ONLY page 1 of each one (books + authors, and its Tags: block) in RANDOM order, with the usual pacing between lists. Re-run until the queue is empty.')
  .addHelpText('after', `
Examples:
  $ ./listTagBackfill.sh                      # tag every known list that has no tags yet
  $ ./listTagBackfill.sh --limit 200          # just the next 200
  $ ./listTagBackfill.sh --dryRun             # show the queue in random order, read nothing
Candidate lists are the union of list_scrapes + lists + list_walk, minus any list
that already has a list_tags row. Order is randomized on purpose: the backlog is
mostly dead list ids from years of crawls, and walking them in id order re-hits
the same 404 cluster first every run. A list that fails to read is counted and
skipped, never fatal — only a connectivity outage aborts the run.`)
  .option('--limit <number>', 'Stop after this many lists (default: the whole queue)')
  .option('--dryRun', 'List the queue in random order but fetch nothing')
  .action(async (options) => {
    try {
      await runListTagBackfill({
        limit: options.limit !== undefined ? parseInt(options.limit, 10) : undefined,
        dryRun: !!options.dryRun,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run list tag backfill:'), (error as any).message);
    }
  });

program
  .command('list-meta-backfill')
  .description('Fill missing Listopia header metadata (most books, most voters, most likes, creation date, creator) for every list the DB knows about, plus its sidebar tags. Reads ONLY page 1 of each list, earliest-discovered first, and does NOT update list_scrapes (no scrape date / book crawl). Re-run until the queue is empty.')
  .addHelpText('after', `
Examples:
  $ ./backfillListMeta.sh                     # fill every known list missing metadata
  $ ./backfillListMeta.sh --limit 500         # just the next 500, earliest first
  $ ./backfillListMeta.sh --dryRun            # show the queue, read nothing
Candidate lists are every id in list_scrapes/lists/list_tags that has no list_meta
row or is missing num_books/num_voters/num_likes/created_at/creator, ordered by
earliest first_scraped. One request per list captures the whole header + tag
sidebar (both repeat on every page), and list_scrapes is deliberately left
untouched so this is not mistaken for a book crawl. A 404/410 list is marked
meta_missing and skipped (not retried next run); every list is paced, including
failures. Every accepted read refreshes last_seen; a changed book/voter/like/created/
creator value also bumps num_changed and sets last_changed. Only a connectivity
outage or Goodreads throttling stops the run.`)
  .option('--limit <number>', 'Stop after this many lists (default: the whole queue)')
  .option('--dryRun', 'Show the queue but fetch nothing')
  .action(async (options) => {
    try {
      await runListMetaBackfill({
        limit: options.limit !== undefined ? parseInt(options.limit, 10) : undefined,
        dryRun: !!options.dryRun,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run list metadata backfill:'), (error as any).message);
    }
  });

program
  .command('list-book-backfill')
  .description('Walk whole Goodreads list pages for every known list that has not been reconciled recently, populating the list/book xref. Paced, resumable, and page-1 metadata/tags are refreshed as part of each walk; no book-detail fetches. Reconciles absences only on a natural end or Goodreads 100-page cap.')
  .addHelpText('after', `
Examples:
  $ ./listBookBackfill.sh --dryRun                    # show the queue, read nothing
  $ ./listBookBackfill.sh --only-walked --limit 100   # rollout: browser-walked lists first
  $ ./listBookBackfill.sh --order size --limit 500    # largest lists first
  $ ./listBookBackfill.sh --fresh-days 60 --limit 500 # skip lists reconciled in the last 60 days
Candidates are the union of list_meta/list_scrapes/lists/list_tags/list_walk/
list_sitemap_lists, minus ids reconciled within --fresh-days (default 30) and
ids marked gone in the trailing 30 days. Default order is earliest discovery;
--order also accepts id, size, and stale. --max-pages defaults to 100. A user cap
never reconciles; a Goodreads 100-page cap reconciles the reachable span and sets
reachable_capped. Inter-page and inter-list waits are configurable with
GOODREADS_LIST_BOOK_BACKFILL_PAGE_DELAY_MS and GOODREADS_LIST_BOOK_BACKFILL_DELAY_MS
("min,max" milliseconds, default 1000,2000). A throttle stops the run with
progress saved; do not run alongside other heavy crawlers.`)
  .option('--limit <number>', 'Stop after this many lists (default: the whole queue)')
  .option('--max-pages <number>', 'Maximum pages per list (default: 100, Goodreads cap)')
  .option('--fresh-days <number>', 'Skip lists reconciled within this many days (default: 30)')
  .option('--only-walked', 'Restrict candidates to ids present in list_walk')
  .option('--order <order>', 'Candidate order: discovery (default), id, size, or stale')
  .option('--dryRun', 'Show the queue but fetch nothing')
  .action(async (options) => {
    try {
      await runListBookBackfill({
        limit: options.limit !== undefined ? parseInt(options.limit, 10) : undefined,
        maxPages: options.maxPages !== undefined ? parseInt(options.maxPages, 10) : undefined,
        freshDays: options.freshDays !== undefined ? parseInt(options.freshDays, 10) : undefined,
        onlyWalked: !!options.onlyWalked,
        order: options.order as ListBookBackfillOrder | undefined,
        dryRun: !!options.dryRun,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run list book backfill:'), (error as any).message);
      process.exitCode = 1;
    }
  });


program
  .command('vote-lists')
  .description('Dry-run planner for Goodreads list voting (highest-rated-by-year 4.5 lists). Reads list pages normally (metadata/books refreshed), computes target + vote plan. No vote mutations are performed yet.')
  .option('--year <year>', 'Target year (uses configured highest-rated-by-year list mapping)')
  .option('--list <idOrUrl>', 'Goodreads list id or URL')
  .option('--all', 'Run for all configured 2010-2026 highest-rated-by-year lists')
  .option('--minAvg <n>', 'Minimum average rating (default 4.5)')
  .option('--minRatings <n>', 'Minimum ratings count (default 1000)')
  .option('--dryRun', 'Dry run (default behavior; no mutations)')
  .option('--apply', 'Apply vote mutations (dangerous; default is dry-run). Requires logged-in Playwright profile.')
  .addHelpText('after', `
Examples:
  $ npm run vote-lists -- --year 2026 --dryRun
  $ npm run vote-lists -- --list 419830 --dryRun
  $ ./voteLists.sh --year 2026 --dryRun
`)
  .action(async (options) => {
    try {
      await runVoteLists({
        year: options.year,
        list: options.list,
        all: !!options.all,
        minAvg: options.minAvg,
        minRatings: options.minRatings,
        dryRun: options.apply ? false : options.dryRun !== false,
        apply: !!options.apply,
      });
    } catch (error) {
      console.error(chalk.red(`Error: ${error}`));
      process.exit(1);
    }
  });
program
  .command('vote-year-lists')
  .description('Vote the annual Goodreads "Best Books of <year>" lists in Top Rated by Year report order (English works by ratings count, one edition per work). Dry-run by default; ISBN-bearing books only for now.')
  .option('--year <year>', 'Single year, e.g. 2026')
  .option('--years <spec>', 'Year range or list, e.g. 2010-2020 or 1942,1947,1949')
  .option('--all', 'Every year in bulkBestBooksOfYear.json, newest first')
  .option('--dryRun', 'Dry run (default behavior; no mutations)')
  .option('--apply', 'Apply vote mutations (dangerous; default is dry-run). Requires logged-in Playwright profile.')
  .addHelpText('after', `
Examples:
  $ npm run vote-year-lists -- --year 2026 --dryRun
  $ npm run vote-year-lists -- --years 2010-2020 --dryRun
  $ npm run vote-year-lists -- --years 1942,1947,1949 --apply
  $ ./voteYearLists.sh --all --dryRun
`)
  .action(async (options) => {
    try {
      await runVoteLists({
        annualLists: true,
        year: options.year,
        years: options.years,
        all: !!options.all,
        dryRun: options.apply ? false : options.dryRun !== false,
        apply: !!options.apply,
      });
    } catch (error) {
      console.error(chalk.red(`Error: ${error}`));
      process.exit(1);
    }
  });
program
  .command('list-tag-stats')
  .description('Rank list_tags by how many lists carry each tag — the most-used tags on the lists this DB knows about. Read-only local query; no network.')
  .addHelpText('after', `
Examples:
  $ ./listTagStats.sh                  # top 25 tags by list count
  $ ./listTagStats.sh --limit 100      # top 100
  $ ./listTagStats.sh --limit 10 --min-lists 5   # only tags on 5+ lists
  $ ./listTagStats.sh --exclude-walked    # hide tags you have already walked`)
  .option('--limit <number>', 'How many tags to show (default 25)')
  .option('--min-lists <number>', 'Only count tags carried by at least this many lists (default 1)')
  .option('--exclude-walked', 'Hide tags already used as a Listopia walk tag (tags you have already enumerated lists through)')
  .action(async (options) => {
    try {
      await runListTagStats({ limit: options.limit, minLists: options.minLists, excludeWalked: !!options.excludeWalked });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run list tag stats:'), (error as any).message);
    }
  });

program
  .command('list-tags')
  .description('Bare list of tags → number of lists, straight from the list_tags xref (no bars, ages, or walk notes — see list-tag-stats for the annotated report). Read-only local query; no network.')
  .addHelpText('after', `
Examples:
  $ ./listTags.sh                  # top 30 tags by list count
  $ ./listTags.sh --limit 100      # top 100
  $ ./listTags.sh --limit 10`)
  .option('--limit <number>', 'How many tags to show (default 30)')
  .action(async (options) => {
    try {
      await runListTags({ limit: options.limit });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run list tags:'), (error as any).message);
    }
  });

program
  .command('next-tag-walk')
  .description('Walk every Listopia list tag that has never been walked, biggest first (the ./listTagStats.sh --exclude-walked ranking, most lists then ties by name, walked-tag history excluded). Each tag gets the full list-tag-walk: every list under it, books + authors.')
  .addHelpText('after', `
Examples:
  $ ./walkNextTag.sh                        # walk ALL unwalked tags, biggest first, default --skip-days 100
  $ ./walkNextTag.sh --skip-days 30         # skip lists fully scraped within 30d
  $ ./walkNextTag.sh --min-lists 5          # only consider tags on 5+ lists
  $ ./walkNextTag.sh --dryRun               # list the unwalked tags in walk order, crawl nothing
  $ caffeinate -is ./walkNextTag.sh         # keep the Mac awake during the whole run
Walk: the SAME engine as list-tag-walk, with the tag auto-chosen per the
listTagStats ranking. Lists fully scraped to the end within the last --skip-days
days (default 100) are skipped via list_scrapes; --list-max-pages crawls are
partial and NOT recorded as fully scraped. Each tag's walk + membership is
recorded when its walk STARTS, so a crash resumes with the next unwalked tag.
Nothing to pick = all tags walked; re-walk one with ./listTagWalk.sh <tag>.
Throttling: same 60s cooldown + 1 retry + 2-consecutive abort behavior as list-tag-walk.`)
  .option('--min-lists <number>', 'Only consider tags carried by this many lists or more (default 1)')
  .option('--skip-days <number>', 'Skip lists whose last full scrape is younger than this many days (default 100; 0 = never skip)', '100')
  .option('--page-start <number>', 'Tag-index page to start at (default 1)', '1')
  .option('--page-end <number>', 'Tag-index page to stop at, inclusive; default reads all pages to the end')
  .option('--list-max-pages <number>', 'Stop each individual list crawl after this many pages (default: whole list)')
  .option('--dryRun', 'Pick and print the next tag, but crawl nothing')
  .action(async (options) => {
    try {
      await runNextTagWalk({
        minLists: options.minLists !== undefined ? parseInt(options.minLists, 10) : undefined,
        skipDays: parseInt(options.skipDays, 10),
        pageStart: parseInt(options.pageStart, 10),
        pageEnd: options.pageEnd !== undefined ? parseInt(options.pageEnd, 10) : undefined,
        listMaxPages: options.listMaxPages !== undefined ? parseInt(options.listMaxPages, 10) : undefined,
        dryRun: !!options.dryRun,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run next-tag-walk:'), (error as any).message);
    }
  });

program
  .command('walk-list-tag')
  .description('Walk the Listopia by-tag index (e.g. https://www.goodreads.com/list/tag/mjf): enumerate every list under the tag, then walk EACH list top-to-bottom in the logged-in headed browser, harvesting every book with the list-walk book engine (checkpoint/skip-has skipping, cooldown retries, pacing, --limit). Unlike list-tag-walk there is NO description-chain following — one tag, every list under it, then stop.')
  .addHelpText('after', `
Examples:
  $ ./walkListTag.sh mjf --limit 100
  $ ./walkListTag.sh "science fiction" --limit 200 --skip-has genres,tags
  $ ./walkListTag.sh mjf --dryRun --limit 10     (enumerate tag + list pages, no fetches/writes)
  $ ./walkListTag.sh 2024 --start-page 2 --max-pages 3
  $ npm run walk-list-tag -- --tag mjf --limit 50
Resume: books already harvested (ok checkpoints) and lists fully marked done in
list_walk are skipped unless --force / --relist-days N.
Throttling: same 60s cooldown + 1 retry + 2-consecutive abort as browser-book-scrape, plus a 1-4s pause between lists.`)
  .option('--tag <tag>', 'Listopia tag to walk, e.g. "mjf" or "2024" (URL slug)')
  .option('--limit <number>', 'Total BOOKS to harvest across all lists, 0 = unlimited (default 20)', '20')
  .option('--start-page <number>', 'Tag-index page to start at (default 1)', '1')
  .option('--max-pages <number>', 'Max tag-index pages; default reads all pages to the end')
  .option('--skip-has <criteria>', 'Only fetch books MISSING all of these: genres|work-id|tags (default genres)', 'genres')
  .option('--relist-days <number>', 'Re-harvest a list marked done in list_walk if last scraped more than this many days ago (default 0 = never, without --force)', '0')
  .option('--dryRun', 'Enumerate the tag index + each list\'s pages/books (network), but fetch no books and write nothing')
  .option('--force', 'Re-walk done lists and re-fetch books that already have a successful checkpoint')
  .option('--cooldown-ms <number>', 'Cooldown sleep after a throttled response before the single retry (default 60000)')
  .option('--maxConsecutiveThrottles <number>', 'Give up after this many consecutive throttled books (default 2; 0 = keep going)', '2')
  .action(async (options) => {
    try {
      const tag = String(options.tag || '');
      if (!tag.trim()) {
        console.error(chalk.red.bold('Error: --tag is required (e.g. --tag mjf).'));
        return;
      }
      const skipHas = String(options.skipHas).split(',').map((s: string) => s.trim()).filter(Boolean);
      await runListTagHarvest({
        tag,
        limit: parseInt(options.limit, 10),
        startPage: parseInt(options.startPage, 10),
        maxPages: options.maxPages !== undefined ? parseInt(options.maxPages, 10) : undefined,
        skipHas,
        relistDays: parseInt(options.relistDays, 10),
        dryRun: !!options.dryRun,
        force: !!options.force,
        cooldownMs: options.cooldownMs !== undefined ? parseInt(options.cooldownMs, 10) : undefined,
        maxConsecutiveThrottles: parseInt(options.maxConsecutiveThrottles, 10),
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run list-tag harvest:'), (error as any).message);
    }
  });

program
  .command('walk-tag-books')
  .description('Walk a Goodreads shelf tag (https://www.goodreads.com/shelf/show/<tag>) page by page in the logged-in headed browser and harvest every book with the same book-level engine as list-walk: checkpoint/skip-has skipping, 60s-cooldown retries, consecutive-throttle abort, pacing, and a --limit cap. No rating-range chain — one tag, top to bottom.')
  .addHelpText('after', `
Examples:
  $ ./walkTagBooks.sh science-fiction --limit 100
  $ ./walkTagBooks.sh "Science Fiction" --limit 50 --skip-has genres,tags
  $ ./walkTagBooks.sh fantasy --dryRun --limit 10   (enumerate pages/books, no fetches or writes)
  $ ./walkTagBooks.sh mystery --page-start 2 --max-pages 5
  $ npm run walk-tag-books -- --tag sci-fi --limit 20
Resume: books already harvested (ok checkpoints) are skipped unless --force.
Throttling: same 60s cooldown + 1 retry + 2-consecutive abort as browser-book-scrape.`)
  .option('--tag <tag>', 'Shelf tag slug or display text to walk, e.g. "science-fiction"')
  .option('--limit <number>', 'Total BOOKS to fetch, 0 = unlimited (default 20)', '20')
  .option('--page-start <number>', 'Shelf page to start at (default 1)', '1')
  .option('--max-pages <number>', 'Hard cap on shelf pages scanned (default 25; stops earlier at the shelf\'s advertised last page)', '25')
  .option('--skip-has <criteria>', 'Only fetch books MISSING all of these: genres|work-id|tags (default genres)', 'genres')
  .option('--dryRun', 'Enumerate the tag\'s pages + books via the shelf pages (network), but fetch no books and write nothing')
  .option('--force', 'Re-fetch books that already have a successful checkpoint')
  .option('--cooldown-ms <number>', 'Cooldown sleep after a throttled response before the single retry (default 60000)')
  .option('--maxConsecutiveThrottles <number>', 'Give up after this many consecutive throttled books (default 2; 0 = keep going)', '2')
  .action(async (options) => {
    try {
      const tag = String(options.tag || '');
      if (!tag.trim()) {
        console.error(chalk.red.bold('Error: --tag is required (e.g. --tag science-fiction).'));
        return;
      }
      const skipHas = String(options.skipHas).split(',').map((s: string) => s.trim()).filter(Boolean);
      await runTagWalkBooks({
        tag,
        limit: parseInt(options.limit, 10),
        startPage: parseInt(options.pageStart, 10),
        maxPages: parseInt(options.maxPages, 10),
        skipHas,
        dryRun: !!options.dryRun,
        force: !!options.force,
        cooldownMs: options.cooldownMs !== undefined ? parseInt(options.cooldownMs, 10) : undefined,
        maxConsecutiveThrottles: parseInt(options.maxConsecutiveThrottles, 10),
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run tag walk:'), (error as any).message);
    }
  });

program
  .command('author-top-stats')
  .description('List top authors from the author cache by a chosen stat (number of ratings, average rating, number of reviews, or number of shelves)')
  .addHelpText('after', `
Examples:
  $ npm run author-top-stats -- --limit 10
  $ npm run author-top-stats -- --sortBy averageRating --limit 20
  $ npm run author-top-stats -- --sortBy averageRating --minRatings 100000 --limit 10
  $ ./authorTopStats.sh --sortBy averageRating --minRatings 100000`)
  .option('--limit <number>', 'Number of authors to return (default 100)', '100')
  .option('--sortBy <field>', 'Sort field: numRatings, averageRating, numReviews, numShelves, ratingsRate (per-day ratings growth — first-scrape/NULL authors sort last) (default numRatings)', 'numRatings')
  .option('--minRatings <number>', 'Only include authors with at least this many ratings')
  .option('--maxRatings <number>', 'Only include authors with at most this many ratings')
  .action(async (options) => {
    try {
      await runAuthorTopStats(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate author stats summary:'), (error as any).message);
    }
  });

program
  .command('author-list-diff [userVoteUrl]')
  .description('Compare a Listopia user-votes page against the current author ranking and report which voted books/authors have fallen out of the top N, plus which qualifying authors/books to add in their place. The suggested book per author is their most-rated book in the book db.')
  .addHelpText('after', `
Examples:
  $ npm run author-list-diff
  $ npm run author-list-diff -- 10400982
  $ npm run author-list-diff -- https://www.goodreads.com/list/user_vote/10400982
  $ npm run author-list-diff -- --sortBy averageRating --minRatings 100000 --limit 100
  $ ./authorListDiff.sh`)
  .option('--limit <number>', 'List size / ranking cutoff (default 100)', '100')
  .option('--sortBy <field>', 'Sort field: numRatings, averageRating, numReviews, numShelves, catalogPages (default averageRating)', 'averageRating')
  .option('--minRatings <number>', 'Only include authors with at least this many ratings (default 100000)', '100000')
  .option('--maxRatings <number>', 'Only include authors with at most this many ratings')
  .option('--noQualifyBook', 'Lists ranked by a scraped metric (e.g. catalog pages): pick the most-rated book even with 0 ratings and skip the qualifying-author bar', false)
  .action(async (userVoteUrl, options) => {
    try {
      await runAuthorListDiff({ ...options, userVoteUrl });
    } catch (error) {
      console.error(chalk.red.bold('Failed to diff list vs author stats:'), (error as any).message);
    }
  });

program
  .command('books [pattern]')
  .description('Search the book cache by regex against title, first author\'s last name, or first author\'s first name. Patterns are case-insensitive regexes (e.g. "^j" matches titles starting with j). A bare [pattern] applies to the title.')
  .addHelpText('after', `
Examples:
  $ npm run books -- '^j'
  $ npm run books -- --title '^[jqx]'
  $ npm run books -- --authorLast '^sanderson'
  $ npm run books -- --authorFirst '^brandon' --sort year
  $ npm run books -- --title 'space' --sort avgRatings --minRatings 1000 --limit 50
  $ npm run books -- --sort numReviews --minRatings 1000 --limit 20
  $ npm run books -- --sort numShelves --dedupe --limit 20
  $ npm run books -- --sort reviewRatio --minRatings 50000 --limit 10
  $ npm run books -- --genre fiction --minPages 100 --dedupe --sort avgRatings --asc --limit 50
  $ npm run books -- --genre comics,graphic-novels --notGenre manga --limit 20
  $ npm run books -- --tag fantasy --minRatings 1000 --dedupe --limit 20
  $ npm run books -- --sort ratingsStddev --minRatings 50000 --limit 10   # from the ratings histogram
  $ npm run books -- --hasDetails --minRatings 3000 --sort avgRatings --desc --limit 100000   # only books with a scraped details page
  $ npm run books -- '^j' --excludeReviewed          # uses cached library import
  $ npm run books -- '^j' --excludeReviewed --export ~/Downloads/goodreads_library_export.csv  # refresh cached import
  $ npm run books -- --import ~/Downloads/goodreads_library_export.csv   # import + validate + cache
  $ ./books.sh --authorLast '^s' --limit 20`)
  .option('--title <regex>', 'Match title against this regex')
  .option('--authorLast <regex>', 'Match first author\'s last name against this regex')
  .option('--authorFirst <regex>', 'Match first author\'s first name against this regex')
  .option('--sort <field>', 'Sort by: numRatings (or ratings), numReviews, avgRatings (or avgRating), numShelves, numTags, currentlyReading, toRead, editionCount, reviewRatio (reviews/ratings), ratingsMean, ratingsMedian, ratingsMode, ratingsVariance, ratingsStddev, ratingsSkewness, ratingsKurtosis, ratingsTotal (all derived from the book_page ratings histogram; distinct from avgRatings/numRatings), year, title, author (default numRatings)', 'numRatings')
  .option('--limit <number>', 'Maximum number of books to show (default 100)', '100')
  .option('--dedupe', 'Collapse editions of the same work to one row (uses books.is_work_rep); books with no work_id each stand alone')
  .option('--minRatings <number>', 'Only include books with at least this many ratings')
  .option('--maxRatings <number>', 'Only include books with at most this many ratings')
  .option('--minYear <year>', 'Only include books published in or after this year')
  .option('--maxYear <year>', 'Only include books published in or before this year')
  .option('--tag <name>', 'Only include books carrying this tag (exact match via genre_tag_xref -> tag_books, e.g. fantasy, science-fiction; all xref kinds count; wide net over the tag_books universe)')
  .option('--genre <list>', 'Only include books whose books.genres JSON column contains any of these genres (comma-separated, case-insensitive exact on the normalized label, e.g. fiction or "graphic novels"; populated on browser-scraped books only)')
  .option('--notGenre <list>', 'Exclude books whose books.genres JSON column contains any of these genres (comma-separated, word-boundary match so "comics" also catches "Graphic Novels Comics" / "Dc Comics")')
  .option('--minPages <number>', 'Only include books with at least this many pages (unknown pages excluded)')
  .option('--maxPages <number>', 'Only include books with at most this many pages')
  .option('--hasDetails', 'Only include books that have a scraped details page (a book_page row: description, genres, pages, reviews, ratings histogram) — ~282k of 14M books')
  .option('--asc', 'Sort ascending (default: descending for numeric fields, ascending for title/author)')
  .option('--desc', 'Sort descending')
  .option('--includeBad', 'Include books previously marked as bad (repeated fetch failures)')
  .option('--excludeReviewed', 'Exclude books already reviewed in your Goodreads library export (uses cached import; pass --export/--import to refresh)')
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .action(async (pattern, options) => {
    try {
      await runBooks({ ...options, pattern, export: options.export || options.import });
    } catch (error) {
      console.error(chalk.red.bold('Failed to search books:'), (error as any).message);
    }
  });

program
  .command('library <query>')
  .description('Run custom queries over your imported Goodreads library export (uses the cached import; pass --export/--import to refresh). Queries: by-char, published-year, missing.')
  .addHelpText('after', `
Examples:
  $ npm run library -- by-char --year 2024
  $ npm run library -- by-char --year 2024 --field authorLast
  $ npm run library -- by-char --year 2024 --field authorFirst
  $ npm run library -- published-year --year 2024
  $ npm run library -- missing --year 2024
  $ npm run library -- by-char --year 2024 --export ~/Downloads/goodreads_library_export.csv  # refresh cache first
  $ npm run year-in-books -- 2026 --library friend --export ~/Downloads/friends_library_export.csv  # someone else's export
  $ ./library.sh by-char --year 2024 --field authorLast`)
  .option('--year <year>', 'Year to filter by (e.g. 2024)')
  .option('--field <field>', 'Character to bucket by: title (default), authorLast, authorFirst')
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .action(async (query, options) => {
    try {
      await runLibraryQuery(query, { ...options, export: options.export || options.import });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run library query:'), (error as any).message);
    }
  });

program
  .command('year-in-books [year]')
  .description('Show a text "Year in Books" summary for a year (default: most recent review year): reading stats, ratings, distribution, and the five-star list. Uses the cached library import; pass --export/--import to refresh.')
  .addHelpText('after', `
Examples:
  $ npm run year-in-books -- 2026
  $ npm run year-in-books -- 2026 --export ~/Downloads/goodreads_library_export.csv  # refresh cache first
  $ npm run year-in-books -- 2026 --library friend --export ~/Downloads/friends_library_export.csv  # someone else's export
  $ npm run year-in-books -- 2026 --requireReviews  # only books with review text
  $ npm run year-in-books -- 2026 --live  # current year only: also sync recent reads from the live review-list page (catch-up since last CSV export)
  $ npm run year-in-books -- 2026 --userId 5464134  # someone else's profile: build the whole year from their public review-list page — no CSV needed
  $ npm run year-in-books -- 2026 --vote  # genre section: each book votes once for the genre whose tag holds it at the best shelf position
  $ npm run year-in-books -- 2026 --voteBooks picture-books  # also list the books that voted for that genre (implies --vote)
  $ ./year-in-books.sh 2026`)
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .option('--requireReviews', 'Only count books that also have review text (default: any book with a Date Read in the year)')
  .option('--live', 'Current year only: walk the live review-list page (shelf=read) until it catches up to your last CSV export, and add any books read since then. Needs the stored login cookie + user id.')
  .option('--userId <id>', 'Build the year from someone else\'s review-list page (read_at=YYYY) instead of a CSV export. Uses the stored login cookie (Goodreads redirects anonymous review-list requests to a Sign-in page). Publisher data is unavailable from the review-list page.')
  .option('--maxPages <number>', 'Max review-list pages to fetch when using --userId (100 books/page; default 20)')
  .option('--vote', 'In the Tags section, also show a "best-position vote" genre view: each book votes once, for the canonical genre whose tag holds the book at the lowest position on its shelf — instead of the union count. Requires tag_books rows with shelf positions (a tag walk).')
  .option('--voteBooks <genre>', 'With --vote: also list the books that voted for a specific genre (e.g. picture-books), each with its full ranked genre list. Accepts a tag name or canonical genre name. Implies --vote.')
  .action(async (year, options) => {
    try {
      await runYearInBooks({ ...options, year, export: options.export || options.import });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run year in books:'), (error as any).message);
    }
  });

program
  .command('life-in-books')
  .description('Show a lifetime "Life in Books" summary across all your reviewed years: reading stats, ratings, year-by-year, distribution (letters + publication years), favorite authors, publishers, and bookshelves. Uses the cached library import; pass --export/--import to refresh.')
  .addHelpText('after', `
Examples:
  $ npm run life-in-books
  $ npm run life-in-books --export ~/Downloads/goodreads_library_export.csv  # refresh cache first
  $ npm run life-in-books --requireReviews  # only books with review text
  $ npm run life-in-books --userId 5464134  # someone else's profile: build from their public review-list page — no CSV needed
  $ npm run life-in-books --vote  # genre section: each book votes once for the genre whose tag holds it at the best shelf position
  $ npm run life-in-books --voteBooks picture-books  # also list the books that voted for that genre (implies --vote)
  $ ./life-in-books.sh
  $ npm run life-in-books -- --library friend --export ~/Downloads/friends_library_export.csv  # someone else's export`)
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .option('--requireReviews', 'Only count books that also have review text (default: any book with a Date Read)')
  .option('--userId <id>', 'Build from someone else\'s review-list page (shelf=read) instead of a CSV export. Uses the stored login cookie (Goodreads redirects anonymous review-list requests to a Sign-in page). Publisher data is unavailable from the review-list page.')
  .option('--maxPages <number>', 'Max review-list pages to fetch when using --userId (100 books/page; default 20)')
  .option('--vote', 'In the Tags section, also show a "best-position vote" genre view: each book votes once, for the canonical genre whose tag holds the book at the lowest position on its shelf — instead of the union count. Requires tag_books rows with shelf positions (a tag walk).')
  .option('--voteBooks <genre>', 'With --vote: also list the books that voted for a specific genre (e.g. picture-books), each with its full ranked genre list. Accepts a tag name or canonical genre name. Implies --vote.')
  .action(async (options) => {
    try {
      await runLifeInBooks({ ...options, export: options.export || options.import });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run life in books:'), (error as any).message);
    }
  });

program
  .command('favorite-authors')
  .description('Rank your favorite authors by your own star rating, from your read + rated books in the library export (grouped by first author, min book count + top N)')
  .addHelpText('after', `
Examples:
  $ npm run favorite-authors -- --limit 10 --minBooks 3
  $ npm run favorite-authors -- --sortBy books --limit 10
  $ npm run favorite-authors -- --minBooks 5 --limit 20
  $ ./favorite-authors.sh --limit 10 --minBooks 3
  $ npm run favorite-authors -- --export ~/Downloads/goodreads_library_export.csv  # refresh cache first
  $ npm run favorite-authors -- --library friend --export ~/Downloads/friends_library_export.csv  # someone else's export`)
  .option('--limit <number>', 'Number of top authors to show (default 10)', '10')
  .option('--minBooks <number>', 'Minimum number of rated books an author must have (default 3)', '3')
  .option('--sortBy <field>', 'Sort by: avgRating (default) or books', 'avgRating')
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .action(async (options) => {
    try {
      await runFavoriteAuthors({ ...options, export: options.export || options.import });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run favorite authors:'), (error as any).message);
    }
  });

program
  .command('book-languages')
  .description('Top book languages by number of books, average rating, or total ratings, computed from the cached books + browser book-page scrapes (language lives in book_page). Editions of the same work collapse into one work. Use --minRatings to only count works with at least that many ratings, and --minBooks to skip rare entries.')
  .addHelpText('after', `
Examples:
  $ ./bookLanguages.sh --help
  $ ./bookLanguages.sh --limit 20
  $ ./bookLanguages.sh --sortBy totalRatings --minBooks 50
  $ npm run book-languages -- --minRatings 1000 --raw`)
  .option('--limit <number>', 'Number of top entries to show (default 25)', '25')
  .option('--sortBy <field>', 'Sort: books (default), avgRating, totalRatings', 'books')
  .option('--minRatings <number>', 'Only count works with at least this many ratings (default 0)', '0')
  .option('--minBooks <number>', 'Minimum number of distinct works an entry must have (default 1)', '1')
  .option('--raw', 'Keep case/whitespace variants as separate entries instead of folding them')
  .action(async (options) => {
    if (!isFacetName('language')) {
      console.error(chalk.red.bold('Error: unknown facet'));
      process.exit(1);
    }
    try {
      await runFacetCatalog('language', options);
    } catch (error) {
      console.error(chalk.red.bold('Error running book-languages:'), error);
      process.exit(1);
    }
  });

program
  .command('book-formats')
  .description('Top book formats by number of books, average rating, or total ratings, computed from the cached books + browser book-page scrapes (format lives in book_page). Editions of the same work collapse into one work, and case/whitespace variants ("Paperback" vs "paperback ") fold together unless --raw is passed.')
  .addHelpText('after', `
Examples:
  $ ./bookFormats.sh --help
  $ ./bookFormats.sh --limit 20
  $ ./bookFormats.sh --sortBy totalRatings --minBooks 50
  $ npm run book-formats -- --minRatings 1000 --raw`)
  .option('--limit <number>', 'Number of top entries to show (default 25)', '25')
  .option('--sortBy <field>', 'Sort: books (default), avgRating, totalRatings', 'books')
  .option('--minRatings <number>', 'Only count works with at least this many ratings (default 0)', '0')
  .option('--minBooks <number>', 'Minimum number of distinct works an entry must have (default 1)', '1')
  .option('--raw', 'Keep case/whitespace variants as separate entries instead of folding them')
  .action(async (options) => {
    if (!isFacetName('format')) {
      console.error(chalk.red.bold('Error: unknown facet'));
      process.exit(1);
    }
    try {
      await runFacetCatalog('format', options);
    } catch (error) {
      console.error(chalk.red.bold('Error running book-formats:'), error);
      process.exit(1);
    }
  });

program
  .command('publisher-catalog')
  .description('Top publishers by number of books or by average star rating, computed from the cached books + browser book-page scrapes (publisher lives in book_page). Editions of the same work collapse into one work per publisher. Use --minRatings to only count works with at least that many ratings, and --minBooks to skip publishers with too few works.')
  .addHelpText('after', `
Examples:
  $ ./publisherCatalog.sh                          # publishers by # works
  $ ./publisherCatalog.sh --sortBy avgRating --minRatings 1000 --minBooks 5
  $ ./publisherCatalog.sh --sortBy totalRatings --limit 20
  $ npm run publisher-catalog -- --minBooks 3 --limit 30`)
  .option('--limit <number>', 'Number of top publishers to show (default 25)', '25')
  .option('--sortBy <field>', 'Sort: books (default), avgRating, totalRatings', 'books')
  .option('--minRatings <number>', 'Only count works with at least this many ratings (default 0)', '0')
  .option('--minBooks <number>', 'Minimum number of works a publisher must have (default 1)', '1')
  .action(async (options) => {
    try {
      await runPublisherCatalog(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run publisher catalog:'), (error as any).message);
    }
  });

program
  .command('publisher-top-books')
  .description('For top publishers, show the top-rated book for each')
  .option('--publishers <number>', 'Number of top publishers to show')
  .option('--limit <number>', 'Number of top publishers to show (default 10)', '10')
  .option('--sortBy <field>', 'Sort publishers by: books (default), avgRating, totalRatings', 'books')
  .option('--minRatings <number>', 'Only count works with at least this many ratings (default 0)')
  .option('--minBooks <number>', 'Minimum number of books per publisher (default 1)', '1')
  .action(async (options) => {
    try {
      await runPublisherTopBooks({
        publishers: options.publishers || options.limit,
        sortBy: options.sortBy,
        minRatings: options.minRatings,
        minBooks: options.minBooks,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate publisher top books:'), (error as any).message);
    }
  });

program
  .command('books-without-work-id')
  .description('Analyze books missing work_id')
  .action(async () => {
    try {
      await runBooksWithoutWorkId({});
    } catch (error) {
      console.error(chalk.red.bold('Failed to analyze books without work_id:'), (error as any).message);
    }
  });

program
  .command('publish-site')
  .description('Render static HTML reports from the local database (default output: ./publish)')
  .option('--out <dir>', 'Output directory', 'publish')
  .option('--limit <number>', 'Rows per report (default 1000; list reports default 2000)')
  .option('--only <sections>', 'Comma-separated sections to generate (meta,creator,authors,core-books,publishers,genres,lists,list-books,tags,coverage,added,sitemap)')
  .option('--skip <sections>', 'Comma-separated sections to skip')
  .option(
    '--site-base-url <url>',
    'Public site root for canonical tags and sitemap.xml (default https://philmcrew.com/goodreads_zeitgeist; GOODREADS_SITE_BASE_URL also works)',
  )
  .addHelpText('after', `
Examples:
  $ npm run publish-site
  $ npm run publish-site -- --out /tmp/site --limit 100
  $ npm run publish-site -- --only list-books
  $ npm run publish-site -- --skip creator,coverage,added
  $ npm run publish-site -- --site-base-url https://example.test/goodreads_zeitgeist

Selective runs are useful for dev feedback; they leave unselected pages stale and
write a partial sitemap. Scheduled/full publishes should omit --only/--skip.
The Creator-only current-year report uses the cached library export plus a live
review-list catch-up; older years use the cached export alone.`)
  .action(async (options) => {
    try {
      await runPublishSite(options);
    } catch (error) {
      console.error(chalk.red.bold('Publish failed:'), (error as any).message);
      process.exitCode = 1;
    }
  });

program
  .command('publisher-stats')
  .description('Rank your favorite publishers by your own star rating, from your read + rated books in the library export (grouped by publisher, min book count + top N)')
  .addHelpText('after', `
Examples:
  $ npm run publisher-stats -- --limit 10 --minBooks 3
  $ npm run publisher-stats -- --sortBy books --limit 10
  $ npm run publisher-stats -- --minBooks 5 --limit 20
  $ ./publisher-stats.sh --limit 10 --minBooks 3
  $ npm run publisher-stats -- --books --sortBy avgRating --limit 3 --minBooks 10  # also list each publisher's books by your rating
  $ npm run publisher-stats -- --export ~/Downloads/goodreads_library_export.csv  # refresh cache first`)
  .option('--limit <number>', 'Number of top publishers to show (default 10)', '10')
  .option('--minBooks <number>', 'Minimum number of rated books a publisher must have (default 3)', '3')
  .option('--sortBy <field>', 'Sort by: avgRating (default) or books', 'avgRating')
  .option('--books', 'Also list each publisher\'s books, ordered by your rating (descending)')
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .action(async (options) => {
    try {
      await runPublisherStats({ ...options, export: options.export || options.import });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run publisher stats:'), (error as any).message);
    }
  });

program
  .command('shelf-stats')
  .description('Show usage of your Bookshelves tags from the library export: per-shelf count and percentage of books, sorted by count (descending) or by shelf name')
  .addHelpText('after', `
Examples:
  $ npm run shelf-stats -- --limit 20
  $ npm run shelf-stats -- --sortBy name --limit 50
  $ npm run shelf-stats -- --minCount 5 --limit 10
  $ ./shelf-stats.sh --limit 20
  $ npm run shelf-stats -- --export ~/Downloads/goodreads_library_export.csv  # refresh cache first`)
  .option('--limit <number>', 'Number of top shelves to show (default 20)', '20')
  .option('--sortBy <field>', 'Sort by: count (default, descending) or name', 'count')
  .option('--minCount <number>', 'Minimum number of books a shelf must have to be shown (default 0)', '0')
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .action(async (options) => {
    try {
      await runShelfStats({ ...options, export: options.export || options.import });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run shelf stats:'), (error as any).message);
    }
  });

program
  .command('common-monitored-books')
  .description('Find books that appear in the most monitored lists (from state.json) and print their cached book info')
  .addHelpText('after', `
Examples:
  $ npm run common-monitored-books -- --limit 20
  $ npm run common-monitored-books -- --limit 50`)
  .option('--limit <number>', 'Number of top books to show (default 20)', '20')
  .action(async (options) => {
    try {
      await runCommonMonitoredBooks(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to find common monitored books:'), (error as any).message);
    }
  });

program
  .command('common-unreviewed-monitored-books')
  .description('Find books that appear in the most monitored lists (from state.json) that you have NOT reviewed, and print their cached book info. Uses the cached library import; pass --export/--import to refresh.')
  .addHelpText('after', `
Examples:
  $ npm run common-unreviewed-monitored-books -- --limit 20
  $ npm run common-unreviewed-monitored-books -- --limit 50
  $ npm run common-unreviewed-monitored-books -- --terse --limit 50  # one line per book
  $ npm run common-unreviewed-monitored-books -- --library friend --export ~/Downloads/friends_library_export.csv  # someone else's export
  $ ./commonUnreviewedMonitoredBooks.sh --limit 20`)
  .option('--limit <number>', 'Number of top books to show (default 20)', '20')
  .option('--terse', 'One line per book (book link, author, publish year, list count)')
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .action(async (options) => {
    try {
      await runCommonUnreviewedMonitoredBooks(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to find common unreviewed monitored books:'), (error as any).message);
    }
  });

program
  .command('tag-gaps <tag>')
  .description('Scan a Goodreads shelf (e.g. picture-books) and list up to N books per "missing" review gap (title / author first name / author last name letters + publication years) for a year')
  .addHelpText('after', `
Examples:
  $ npm run tag-gaps -- picture-books
  $ npm run tag-gaps -- picture-books --year 2026 --pages 25 --limit 3
  $ ./tag-gaps.sh picture-books --year 2026`)
  .option('--pages <number>', 'Number of shelf pages to scan (default 25)', '25')
  .option('--year <year>', 'Review year for the missing audit (default: most recent year with reviews)')
  .option('--limit <number>', 'How many books to report per missing bucket (default 3)', '3')
  .option('--minTags <number>', 'Minimum shelf tag count to include (default 0)', '0')
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache first (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .action(async (tag, options) => {
    try {
      await runTagGaps(tag, { ...options, export: options.export || options.import });
    } catch (error) {
      console.error(chalk.red.bold('Failed to find tag gaps:'), (error as any).message);
    }
  });

program
  .command('cache-gaps')
  .description('Like tag-gaps but scans the book cache (sorted by ratings) instead of a shelf: list up to N books per "missing" review gap (title / author first name / author last name letters + publication years) for a year')
  .addHelpText('after', `
Examples:
  $ npm run cache-gaps -- --year 2026
  $ npm run cache-gaps -- --year 2026 --limit 3
  $ ./cacheGaps.sh --year 2026`)
  .option('--year <year>', 'Review year for the missing audit (default: most recent year with reviews)')
  .option('--limit <number>', 'How many books to report per missing bucket (default 3)', '3')
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache first (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .action(async (options) => {
    try {
      await runCacheGaps({ ...options, export: options.export || options.import });
    } catch (error) {
      console.error(chalk.red.bold('Failed to find cache gaps:'), (error as any).message);
    }
  });

program
  .command('next-books <tag>')
  .description('Scan a Goodreads shelf (e.g. picture-books) and list the next N books you haven\'t reviewed yet')
  .addHelpText('after', `
Examples:
  $ npm run next-books -- picture-books --limit 10
  $ npm run next-books -- picture-books --pages 25 --limit 10
  $ ./next-books.sh picture-books --limit 10`)
  .option('--pages <number>', 'Number of shelf pages to scan (default 25)', '25')
  .option('--limit <number>', 'How many unreviewed books to list (default 10)', '10')
  .option('--minTags <number>', 'Minimum shelf tag count to include (default 0)', '0')
  .option('--library <name>', 'Use a named library cache (e.g. --library friend) instead of the default, so multiple people\'s exports don\'t overwrite each other')
  .option('--export <path>', 'Path to a Goodreads library export CSV to import + cache first (e.g. ~/Downloads/goodreads_library_export.csv)')
  .option('--import <path>', 'Alias for --export: imports + caches your Goodreads library export CSV')
  .action(async (tag, options) => {
    try {
      await runNextBooks(tag, { ...options, export: options.export || options.import });
    } catch (error) {
      console.error(chalk.red.bold('Failed to find next books:'), (error as any).message);
    }
  });

program
  .command('check-book <bookIdOrUrl>')
  .description('Fetch and cache the latest info for a single book via direct HTTP lookup using logged-in credentials')
  .action(async (bookIdOrUrl) => {
    try {
      const match = bookIdOrUrl.match(/\/book\/show\/(\d+)/);
      const bookId = match ? match[1] : bookIdOrUrl.trim().replace(/[^\d]/g, '');
      await scrapeAndCacheBook(bookId);
    } catch (error) {
      console.error(chalk.red.bold('Failed to check book:'), (error as any).message);
    }
  });

program
  .command('read-book <bookId>')
  .description('Offline: read a single book (and its joined author row) directly from the local DB by book id. No network.')
  .addHelpText('after', `
Examples:
  $ npm run read-book -- 170448
  $ ./dbReadBook.sh 170448`)
  .action(async (bookId) => {
    try {
      await runDbReadBook(String(bookId));
    } catch (error) {
      console.error(chalk.red.bold('Failed to read book from DB:'), (error as any).message);
    }
  });

program
  .command('export-data <basename>')
  .description('Export the library-data tables (books, authors, author_slugs, tag_books, genres, genre_tag_xref, list_tags, list_tag_walk_history, book_page, tag_stats, lists, popular_by_date_book, tag_tail_scrapes, tag_tail_monitor_state) as timestamped, gzipped CSV files for sharing. Sanitized: config (live session cookies), browser_scrape / author_scrape_failures checkpoints, list_scrapes / list_walk bookkeeping, and the legacy list_tag_walks are EXCLUDED. basename is a mandatory identifier, e.g. mjf. Writes to the current directory by default.')
  .option('--out <dir>', 'Output directory (default: current directory)', '')
  .addHelpText('after', `
Examples:
  $ npm run export-data -- mjf
  $ npm run export-data -- mjf --out ~/Downloads
  $ ./exportData.sh mjf
  -> writes mjf_<table>_YYYYMMDD-HHMMSS.csv.gz for each exported table`)
  .action(async (basename, options) => {
    try {
      const outDir = options.out || process.cwd();
      const result = await exportBooksAndAuthors(getDb(), { basename: String(basename), outDir, verbose: true });
      printExportResult(result, outDir);
      for (const f of result.files) {
        printAnalysis(await analyzeCsv(f.path));
      }
    } catch (error) {
      console.error(chalk.red.bold('Failed to export data:'), (error as any).message);
      process.exitCode = 1;
    }
  });

program
  .command('import-data')
  .description('Import library-data from the sanitized CSV+gzip files produced by export-data (books, authors, author_slugs, tag_books, genres, genre_tag_xref, list_tags, list_tag_walk_history, list_books, list_meta, list_sitemap_lists, book_page, tag_stats, shelf_tag_directory, lists, popular_by_date_book, tag_tail_scrapes, tag_tail_monitor_state). Merges fill-blank-only per field with genre/tag union and never replaces good data with bad (book_page keeps newest scrape metrics but never erases nonblank page facts, popular_by_date_book keeps newest rank/stats but preserves existing title/work_id, shelf_tag_directory keeps the newest scrape per row; lists seen_book_ids are union-merged up to 200,000 ids with drops reported; list_tags keep from_sidebar/from_directory provenance; list_books keeps earliest first_seen, latest last_seen, newest-sighting-only metrics and the first gone_at; list_meta keeps earliest first_seen, latest last_seen/last_changed and highest num_changed; author_slugs never move first_seen/last_seen backwards; list_tag_walk_history keeps the earliest first_walked and latest last_walked; list_sitemap_lists keeps the earliest first_sitemap_date, latest last_sitemap_date and newest last_sitemap_lastmod). Config, browser_scrape, author_scrape_failures, list_scrapes, list_walk, the legacy list_tag_walks, and the operational list-sitemap snapshot/check ledgers are not exported and not imported. Updates the schema automatically (current spec).')
  .option('--books <file>', 'Path to the books .csv.gz file')
  .option('--authors <file>', 'Path to the authors .csv.gz file')
  .option('--authorSlugs <file>', 'Path to the author_slugs .csv.gz file (slug-history ledger; first_seen keeps earliest, last_seen keeps latest)')
  .option('--tagBooks <file>', 'Path to the tag_books .csv.gz file')
  .option('--genres <file>', 'Path to the genres .csv.gz file')
  .option('--xref <file>', 'Path to the genre_tag_xref .csv.gz file')
  .option('--bookPage <file>', 'Path to the book_page .csv.gz file (newest scraped_at wins for metrics; stable page facts fill blank only)')
  .option('--tagStats <file>', 'Path to the tag_stats .csv.gz file (shelf crawl state)')
  .option('--shelfTagDirectory <file>', 'Path to the shelf_tag_directory .csv.gz file (/shelf #books + rank snapshot; newest scraped_at wins)')
  .option('--lists <file>', 'Path to the lists .csv.gz file (list discovery/ingest state; seen_book_ids unioned up to 200,000 ids)')
  .option('--listTags <file>', 'Path to the list_tags .csv.gz file (unified list-tag xref; from_sidebar/from_directory provenance preserved)')
  .option('--listTagWalkHistory <file>', 'Path to the list_tag_walk_history .csv.gz file (walk-history ledger; earliest first_walked, latest last_walked, larger num_walks/num_lists)')
  .option('--listMeta <file>', 'Path to the list_meta .csv.gz file (per-list header metadata; counts fill blank, created/creator fill blank, earliest first_seen, latest last_seen/last_changed, highest num_changed)')
  .option('--listBooks <file>', 'Path to the list_books .csv.gz file (list membership; earliest first_seen, latest last_seen, newer-sighting-only votes/score/position/rank, first gone_at cleared only by a newer reappearance)')
  .option('--listSitemapLists <file>', 'Path to the list_sitemap_lists .csv.gz file (per-list sitemap membership; earliest first_sitemap_date, latest last_sitemap_date, newest last_sitemap_lastmod)')
  .option('--popularByDate <file>', 'Path to the popular_by_date_book .csv.gz file (rank snapshots; newest scraped_at wins for rank/stats, title/work_id fill blank only)')
  .option('--tagTails <file>', 'Path to the tag_tail_scrapes .csv.gz file (tag-recent-monitor progress; newest last_scraped wins)')
  .option('--tagTailState <file>', 'Path to the tag_tail_monitor_state .csv.gz file (in-flight monitor run state)')
  .option('--ratingPolicy <policy>', 'How to handle avg_rating on existing books: "keep" (fill-blank-only, default) or "update" (overwrite with imported value)', 'keep')
  .addHelpText('after', `
Examples:
  $ npm run import-data -- --books mjf_books_*.csv.gz --authors mjf_authors_*.csv.gz
  $ npm run import-data -- --tagBooks mjf_tag_books_*.csv.gz --genres mjf_genres_*.csv.gz --xref mjf_genre_tag_xref_*.csv.gz
  $ npm run import-data -- --bookPage mjf_book_page_*.csv.gz --tagStats mjf_tag_stats_*.csv.gz --lists mjf_lists_*.csv.gz
  $ npm run import-data -- --books books.csv.gz --authors authors.csv.gz --ratingPolicy update
  $ ./importData.sh --books books.csv.gz --authors authors.csv.gz --ratingPolicy update`)
  .action(async (options) => {
    try {
      const policy = options.ratingPolicy === 'update' ? 'update' : 'keep';
      const files = [options.books, options.authors, options.authorSlugs, options.tagBooks, options.genres, options.xref, options.bookPage, options.tagStats, options.shelfTagDirectory, options.lists, options.listTags, options.listTagWalkHistory, options.listMeta, options.listBooks, options.listSitemapLists, options.popularByDate, options.tagTails, options.tagTailState].filter(Boolean);
      for (const f of files) {
        printAnalysis(await analyzeCsv(f));
      }
      const counts = await importData(getDb(), {
        booksFile: options.books,
        authorsFile: options.authors,
        authorSlugsFile: options.authorSlugs,
        tagBooksFile: options.tagBooks,
        genresFile: options.genres,
        xrefFile: options.xref,
        bookPageFile: options.bookPage,
        tagStatsFile: options.tagStats,
        shelfTagDirectoryFile: options.shelfTagDirectory,
        listsFile: options.lists,
        listTagsFile: options.listTags,
        listTagWalkHistoryFile: options.listTagWalkHistory,
        listMetaFile: options.listMeta,
        listBooksFile: options.listBooks,
        listSitemapListsFile: options.listSitemapLists,
        popularByDateFile: options.popularByDate,
        tagTailsFile: options.tagTails,
        tagTailStateFile: options.tagTailState,
        ratingPolicy: policy,
      });
      printImportResult(counts, policy);
    } catch (error) {
      console.error(chalk.red.bold('Failed to import data:'), (error as any).message);
      process.exitCode = 1;
    }
  });

program
  .command('analyze-csv <file>')
  .description('Field-level analysis of a CSV file (plain .csv or .csv.gz, auto-detected): row count, size, and per-column population, type, numeric range, and value samples.').addHelpText('after', `
Examples:
  $ npm run analyze-csv -- mjf_books_20260828-100153.csv.gz
  $ npm run analyze-csv -- books.csv
  $ ./analyzeCsv.sh some.csv.gz`)
  .action(async (file) => {
    try {
      printAnalysis(await analyzeCsv(String(file)));
    } catch (error) {
      console.error(chalk.red.bold('Failed to analyze CSV:'), (error as any).message);
      process.exitCode = 1;
    }
  });

program
  .command('add-book <bookId> [rawInput...]')
  .description('Add or update a book in the cache using text/HTML from your copy-paste buffer')
  .option('--data <text>', 'Raw text or HTML from copy-paste buffer')
  .option('--title <title>', 'Explicit book title')
  .option('--author <author>', 'Explicit author name')
  .option('--ratings <number>', 'Explicit ratings count')
  .option('--avg <number>', 'Explicit average rating')
  .option('--published <date>', 'Explicit published date or year')
  .action(async (bookId, rawInputArray, options) => {
    try {
      const rawInputArg = options.data || (rawInputArray && rawInputArray.length ? rawInputArray.join(' ') : undefined);
      await addBookFromBuffer(bookId, rawInputArg, options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to add book to cache:'), (error as any).message);
    }
  });

program
  .command('remove-book <ids...>')
  .description('Remove one or more books from the local book cache (booksCache.json)')
  .action(async (ids) => {
    try {
      await removeBookFromCache(ids);
    } catch (error) {
      console.error(chalk.red.bold('Failed to remove book from cache:'), (error as any).message);
    }
  });

program
  .command('check-queue')
  .description('Automatically find all books in the cache with "Unknown" or suspicious years and attempt to fix them')
  .option('--force', 'Re-check every book in the cache, even if they have a valid year')
  .option('--force-bad', 'Include and retry books previously marked as "bad" (repeated failures)')
  .option('--since <YYYYMMDDHHMM>', 'Re-check books updated after this local time')
  .option('--until <YYYYMMDDHHMM>', 'Re-check books updated before this local time')
  .action(async (options) => {
    try {
      // Commander converts kebab-case --force-bad to camelCase forceBad
      await runCheckQueue(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run check-queue:'), (error as any).message);
    }
  });

program
  .command('check')
  .description('Check for updates on your lists (detects additions and removals since last run)')
  .argument('[userId]', 'Goodreads User ID')
  .action(async (userIdArg) => {
    const state = await loadState();
    const userId = userIdArg || state.userId;

    if (!userId) {
      console.error(chalk.red.bold('Error: No User ID provided. Use "set-user <id>" or provide it as an argument.'));
      process.exit(1);
    }

    try {
      await checkUpdates(userId);
    } catch (error) {
      console.error(chalk.red.bold('Failed to check updates:'), (error as any).message);
    }
  });

program
  .command('ingest')
  .description('Perform a full ingest of all book titles for all lists')
  .argument('[userId]', 'Goodreads User ID')
  .option('--force', 'Force re-ingestion of all lists even if already ingested')
  .action(async (userIdArg, options) => {
    const state = await loadState();
    const userId = userIdArg || state.userId;

    if (!userId) {
      console.error(chalk.red.bold('Error: No User ID provided.'));
      process.exit(1);
    }

    try {
      await performIngest(userId, options.force);
    } catch (error) {
      console.error(chalk.red.bold('Failed to ingest:'), (error as any).message);
    }
  });

program
  .command('audit <listId>')
  .description('Audit a list for books that do not meet criteria (Ratings OR Year OR Avg Rating OR Regex mode)')
  .addHelpText('after', `
Examples:
  $ npm run audit -- 1234 --min 1000
  $ npm run audit -- 1234 --titleRegex '^j'
  $ npm run audit -- 1234 --authorLastRegex '^sanderson' --maxYear 1999
  $ npm run audit -- 1234 --seriesPos 1       # flag books not in series position 1
  $ npm run audit -- 1234 --seriesPos -1      # flag any book that is NOT standalone
  $ ./bulkAudit.sh  # reads regex criteria from bulkAuditConfig.json`)
  .option('--min <number>', 'Minimum number of ratings allowed (e.g., 1000)')
  .option('--max <number>', 'Maximum number of ratings allowed (e.g., 50000)')
  .option('--minYear <year>', 'Minimum publishing year allowed (e.g., 2010)')
  .option('--maxYear <year>', 'Maximum publishing year allowed (e.g., 2024)')
  .option('--minAvg <number>', 'Minimum average rating (e.g., 4.0)')
  .option('--maxAvg <number>', 'Maximum average rating (e.g., 5.0)')
  .option('--seriesPos <number>', 'Require books at this exact series position (e.g. 1, 2, 0.5); use -1 to require standalone books')
  .option('--titleRegex <regex>', 'Flag books whose title does NOT match this regex (case-insensitive)')
  .option('--authorLastRegex <regex>', 'Flag books whose first author\'s last name does NOT match this regex')
  .option('--authorFirstRegex <regex>', 'Flag books whose first author\'s first name does NOT match this regex')
  .action(async (listId, options) => {
    const hasRatings = options.min !== undefined || options.max !== undefined;
    const hasYear = options.minYear !== undefined || options.maxYear !== undefined;
    const hasAvg = options.minAvg !== undefined || options.maxAvg !== undefined;
    const hasRegex = options.titleRegex !== undefined || options.authorLastRegex !== undefined || options.authorFirstRegex !== undefined;
    const hasSeriesPos = options.seriesPos !== undefined;

    if (hasRatings && hasYear) {
      console.error(chalk.red.bold('Error: You can audit by ratings OR publishing year, but not both at the same time.'));
      process.exit(1);
    }

    if (hasSeriesPos && isNaN(parseFloat(options.seriesPos))) {
      console.error(chalk.red.bold(`Error: Invalid --seriesPos "${options.seriesPos}". Use a number (e.g. 1, 0.5) or -1 for standalone.`));
      process.exit(1);
    }

    if (!hasRatings && !hasYear && !hasAvg && !hasRegex && !hasSeriesPos) {
      console.error(chalk.red.bold('Error: You must provide at least one criteria (e.g., --min, --minYear, --minAvg, --titleRegex, or --seriesPos).'));
      process.exit(1);
    }

    try {
      await runAudit(listId, options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run audit:'), (error as any).message);
    }
  });

program
  .command('tag-audit <tag> <listId>')
  .description('Cross-reference a Goodreads shelf with a list to find missing or low-tag books')
  .addHelpText('after', '\nExample:\n  npm run tag-audit space-opera 78971 -- --min 1000 --minTags 10\n  (tag first, then the numeric list id)')
  .option('--max <number>', 'Maximum number of ratings required for a book to be eligible', '0')
  .option('--min <number>', 'Minimum number of ratings required for a book to be eligible', '0')
  .option('--minTags <number>', 'Minimum number of times a book must be shelved with this tag', '0')
  .option('--minYear <year>', 'Minimum publishing year allowed')
  .option('--maxYear <year>', 'Maximum publishing year allowed')
  .option('--minAvg <number>', 'Minimum average rating')
  .option('--maxAvg <number>', 'Maximum average rating')
  .action(async (tag, listId, options) => {
    try {
      await runTagAudit(tag, listId, options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run tag audit:'), (error as any).message);
    }
  });

program
  .command('tag-config <hubListId> <tagName>')
  .description('Generate a tag configuration file by scraping a Listopia hub page')
  .action(async (hubListId, tagName) => {
    try {
      await generateTagConfig(hubListId, tagName);
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate tag config:'), (error as any).message);
    }
  });

program
  .command('tag-discovery <tagName>')
  .description('Run a batch of audits for all lists defined in a tag config')
  .option('--minTags <number>', 'Minimum tag count (applied to all audits in the batch)', '0')
  .option('--minAvg <number>', 'Global minimum average rating')
  .option('--maxAvg <number>', 'Global maximum average rating')
  .option('--shelfPages <range>', 'Pages of the shelf to scan (default 1-25; e.g. "7-11", "1-10")', '1-25')
  .option('--cacheOnly', 'Only parse shelf books into book cache and skip list audits')
  .action(async (tagName, options) => {
    try {
      let shelfPageStart = '1';
      let shelfPageEnd = '25';
      if (options.shelfPages) {
        const rangeMatch = options.shelfPages.match(/^(\d+)(?:-(\d+))?$/);
        if (!rangeMatch) {
          console.error(chalk.red.bold(`Invalid shelf pages range: "${options.shelfPages}". Use "N" or "N-M" (e.g. "7-11", "1-10").`));
          process.exit(1);
        }
        shelfPageStart = rangeMatch[1];
        shelfPageEnd = rangeMatch[2] || rangeMatch[1];
      }
      await runTagDiscovery(tagName, { ...options, shelfPageStart, shelfPageEnd });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run tag discovery:'), (error as any).message);
    }
  });

program
  .command('bulk-tag-discovery')
  .description('Run tag discovery for top shelves discovered on Goodreads (https://www.goodreads.com/shelf)')
  .option('--start <number>', 'Starting shelf index (1-based, default 1)', '1')
  .option('--count <number>', 'Number of shelves to process (default 10)', '10')
  .option('--pages <range>', 'Pages of the top shelves list to fetch (default 1-25; e.g. "1-25", "24-25", "24")', '1-25')
  .option('--shelfPages <range>', 'Pages of each shelf to scan (default 1-25; e.g. "7-11", "1-10")', '1-25')
  .option('--minTags <number>', 'Minimum tag count (applied to all audits in the batch)', '0')
  .option('--minAvg <number>', 'Global minimum average rating')
  .option('--maxAvg <number>', 'Global maximum average rating')
  .option('--audits', 'Run list audits for tags that have a tag config file (defaults to cache-only mode)')
  .option('--cacheOnly', 'Only parse shelf books into book cache and skip list audits (default behavior)')
  .action(async (options) => {
    try {
      await runBulkTagDiscovery(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run bulk tag discovery:'), (error as any).message);
    }
  });

program
  .command('walk-new-tags')
  .description('Walk https://www.goodreads.com/shelf page by page and scrape every tag shelf not yet captured in tag_books (skips already-scraped tags; resume naturally on re-run)')
  .option('--startPage <number>', 'Shelf-list page to start on (default 1)', '1')
  .option('--maxListPages <number>', 'Max pages of the shelf list to walk (stops early when the list ends; default 1000)', '1000')
  .option('--shelfPages <range>', 'Pages of each new tag shelf to scan (default 1-25; e.g. "1-10")', '1-25')
  .option('--minTags <number>', 'Minimum tag count threshold (abbreviates a shelf once book count drops below)', '0')
  .option('--dryRun', 'List the new tags that would be scraped, without scraping')
  .action(async (options) => {
    try {
      await runNewTagWalker(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run new-tag walker:'), (error as any).message);
    }
  });

program
  .command('shelf-tag-directory')
  .description('Snapshot https://www.goodreads.com/shelf?page=N into shelf_tag_directory: tag, # books, popularity rank and scrape date (one polite GET per page, no book detail fetches)')
  .option('--pages <range>', 'Pages of the shelf directory to fetch (default 1-100; e.g. "1-100", "7")', '1-100')
  .option('--dryRun', 'Parse and print the snapshot without writing to the DB')
  .action(async (options) => {
    try {
      await runShelfTagDirectory(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to snapshot shelf directory:'), (error as any).message);
      process.exitCode = 1;
    }
  });

program
  .command('gap-genre-tag-discovery')
  .description('Scrape tag shelves for genres not yet scraped into tag_books. Genres are themselves Goodreads shelves (/shelf/show/<genre>), so this harvests the highest-value missing tag sets ("most books to least books" — goal 4), skipping genres already present in tag_books by default.')
  .option('--count <number>', 'Max gap genres to process this run (default: all gaps)')
  .option('--start <number>', '1-based index into the gap list to resume from (default 1)', '1')
  .option('--minTags <number>', 'Minimum tag count threshold (abbreviates a shelf once book count drops below)', '0')
  .option('--shelfPages <range>', 'Pages of each genre shelf to scan (default 1-25; e.g. "1-10")', '1-25')
  .option('--sortBy <field>', 'Order gaps: member (default, most books first) or alpha', 'member')
  .option('--force', 'Also re-scrape genres already present in tag_books')
  .option('--dryRun', 'List the gap genres that would be scraped, without scraping')
  .action(async (options) => {
    try {
      await runGapGenreTagDiscovery(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run gap genre tag discovery:'), (error as any).message);
    }
  });

program
  .command('tag-recent-monitor')
  .description('Tail-scrape every tag needed for 100% tag_books coverage (greedy set-cover order) to discover NEW books/authors. Anchors each read on the last page we actually harvested for that tag (the tag_books xref max position); stable shelves cost ~1 fetch, growing shelves ~2. Resumes interrupted passes; marks pass complete to re-check everything next run.')
  .option('--limit <number>', 'max covered tags to process this run (default 20000 — cover 100%)', '20000')
  .option('--shelfPages <number>', 'outer cap on pages to read per tag (default 25; live pagination footer overrides)', '25')
  .option('--resumeHorizonHours <number>', 'resume if the previous incomplete pass started within this many hours (default 36)', '36')
  .option('--minAgeHours <number>', 'skip a tag whose tail was read within this many hours (default 0 = check every covered tag; e.g. 168 for a weekly sweep)', '0')
  .option('--fresh', 'start a new pass even if the previous incomplete pass is recent')
  .option('--dryRun', 'preview which tags would be tail-scraped, without touching the network')
  .action(async (options) => {
    try {
      await runTagRecentMonitor(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run tag recent monitor:'), (error as any).message);
    }
  });

program
  .command('genre-tag-pairings')
  .description('Rank the top similar non-genre tags for each genre by book-set Jaccard similarity (pure local computation over tag_books — comparisons that reveal which scraped shelfs pair with which genre shelf).')
  .option('--genre <name>', 'Only score this single genre (e.g. --genre dark-fantasy)')
  .option('--limit <number>', 'Top-K tags to show per genre (default 10)', '10')
  .option('--minMember <number>', 'Only genres with member_count >= this (default 0)')
  .option('--allTags', 'Include tags that are also genres (default: only non-genre tags)')
  .action(async (options) => {
    try {
      computeGenrePairings(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run genre-tag pairings:'), (error as any).message);
    }
  });

program
  .command('tag-pairings')
  .description('Inverse of genre-tag-pairings: for each NON-genre tag, rank the top similar GENRE-tags by book-set Jaccard similarity (pure local over tag_books).')
  .option('--tag <name>', 'Only score this single non-genre tag (e.g. --tag ya)')
  .option('--limit <number>', 'Top-K genres to show per tag (default 5)', '5')
  .option('--minBooks <number>', 'Only consider non-genre tags with >= this many books (default 0)')
  .option('--maxResults <number>', 'Max non-genre tags to report (default all)')
  .option('--minJaccard <percent>', 'Only show a tag whose best genre match is >= this %; list only matches at/above it (default 0 = show all tags)')
  .option('--loadXref <percent>', 'Incrementally sync the tag→genre xref rows (kind=similarity): insert new mappings, re-point changed ones, drop rows now below this % Jaccard — reporting each add/change/remove, then exit (curated exact/cognate mappings are preserved)')
  .option('--listMax <number>', 'With --loadXref, max added/changed/removed rows to list per section (default 1000)')
  .option('--byGenre', 'Terse read of the committed xref: for each genre (alphabetical), the similarity tags that roll into it — then exit')
  .action(async (options) => {
    try {
      computeTagPairings(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run tag pairings:'), (error as any).message);
    }
  });

program
  .command('queue-discovery')
  .description('Discover missing books for lists in a bulk config using cached queued books')
  .argument('[configFile]', 'Optional path to a custom bulk config file (defaults to bulkAuditConfig.json)')
  .option('--sortBy <type>', 'Sort candidates by: year, ratings, or avg', 'ratings')
  .option('--minAvg <number>', 'Global minimum average rating')
  .option('--maxAvg <number>', 'Global maximum average rating')
  .option('--listId <id>', 'Only run discovery for this list ID')
  .option('--requireWorkId', 'Only propose books that already have a harvested workId')
  .action(async (configFile, options) => {
    try {
      await runQueueDiscovery(configFile, options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run queue discovery:'), (error as any).message);
    }
  });

program
  .command('gen-bulk-config')
  .description('Generate a bulk audit configuration from all your lists and tag configs')
  .action(async () => {
    try {
      await generateBulkConfig();
    } catch (error) {
      console.error(chalk.red.bold('Failed to generate bulk config:'), (error as any).message);
    }
  });

program
  .command('bulk-audit')
  .description('Run a sequential audit for every list defined in a bulk config file')
  .argument('[configFile]', 'Optional path to a custom bulk audit config file (defaults to bulkAuditConfig.json)')
  .action(async (configFile) => {
    try {
      await runBulkAudit(configFile);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run bulk audit:'), (error as any).message);
    }
  });

program
  .command('book-sweep')
  .description('Slowly fetch book pages from Goodreads, sweeping genres and workIds into the book cache. Picks random books with enough ratings that are missing either. Sleeps on throttle; exits on second consecutive throttle. Sleeps on throttle; exits on second consecutive throttle.')
  .addHelpText('after', `
Examples:
  $ npm run book-sweep
  $ npm run book-sweep -- --limit 20 --minRatings 50000
  $ npm run book-sweep -- --delay 60
  $ ./bookSweep.sh --limit 50`)
  .option('--limit <number>', 'Maximum number of books to process (default 100)', '100')
  .option('--minRatings <number>', 'Minimum number of ratings a book must have (default 1000)', '1000')
  .option('--delay <number>', 'Seconds to wait between requests (default 30)', '30')
  .option('--delayJitter <number>', 'Extra seconds of random jitter added to each delay (default 0). E.g. --delay 20 --delayJitter 10 = 20-30s between requests', '0')
  .option('--throttleSleep <number>', 'Seconds to sleep on throttle before retrying (default 300). Second consecutive throttle exits.', '300')
  .action(async (options) => {
    try {
      await runBookSweep(options);
    } catch (error) {
      console.error(chalk.red.bold('Failed to run book sweep:'), (error as any).message);
    }
  });

program
  .command('set-user')
  .description('Set the default Goodreads User ID to monitor')
  .argument('<userId>', 'Goodreads User ID')
  .action(async (userId) => {
    const state = await loadState();
    state.userId = userId;
    await saveState(state);
    console.log(chalk.green.bold(`Default User ID set to ${userId}`));
  });

program
  .command('readme')
  .description('Render the README at the command line (no raw markdown)')
  .action(() => {
    try {
      runReadme();
    } catch (error) {
      console.error(chalk.red.bold('Failed to render README:'), (error as any).message);
    }
  });

program
  .command('color-legend')
  .description('Show the output color legend as colored swatches')
  .action(() => {
    try {
      runColorLegend();
    } catch (error) {
      console.error(chalk.red.bold('Failed to render color legend:'), (error as any).message);
    }
  });

program
  .command('popular-by-date')
  .description('Walk the "Popular By Date" release feed (https://www.goodreads.com/book/popular_by_date): enumerate books ranked by release date for a year (YYYY) and/or month (YYYY/M) page, then interleave a book detail-scrape right after each page — walk a list, read its books, move to the next list (human-like browsing). Enumeration drives Goodreads\' own AppSync getTopList pagination inside the page (endpoint + API key captured from the site\'s traffic), one tab, sequential — a full page is ~200 books in 14 fetches. Month pages exist for roughly the last 2 years (runtime-probed, client-side 404s skipped); year pages go back to ~2012.')
  .addHelpText('after', `
Examples:
  $ ./popularByDate.sh                          (current year + current month, then detail-scrape)
  $ ./popularByDate.sh --year 2026 --month 9    (year page 2026 + month 2026/9 → details)
  $ ./popularByDate.sh --year 2012              (year page 2012 → details)
  $ ./popularByDate.sh --year 2026 --year-back 2    (year pages 2026, 2025, 2024 → details)
  $ ./popularByDate.sh --month 9 --month-back 3     (year 2026 + months 2026-9, 2026-8, 2026-7 → details)
  $ ./popularByDate.sh --dryRun --year 2026 --month 9   (enumerate only, print ranked ids, no writes)
  $ ./popularByDate.sh --no-details --year 2012   (enumerate only, persist the listing table)
  $ ./popularByDate.sh --skip-days 0 --force --year 2026  (re-walk regardless of freshness)
  $ GOODREADS_STRICT_THROTTLE=1 ./popularByDate.sh --dryRun --year 2026 --month 9  (abort on 202/403)
Skip: a page whose listing was scraped within the last --skip-days (default 7) is
skipped unless --force. Each page\'s book detail-scrape reuses browser-book-scrape\'s
candidate loop (checkpoint skip = never rescraps books already scraped, --skip-has,
cooldown + 1 retry, 2-consecutive abort, pacing) while keeping the browser open
across the whole run. --limit caps the detail-scrape per page (500000 = all).
Throttling: same 60s cooldown + 1 retry + 2-consecutive abort behavior as browser-book-scrape.`)
  .option('--year <year>', 'Anchor year (default: current year)')
  .option('--year-back <number>', 'Also walk year pages going back this many years (default 0)', '0')
  .option('--month <month>', 'Anchor month 1-12 (default: current month)')
  .option('--month-back <number>', 'Also walk month pages going back this many months (default 1)', '1')
  .option('--limit <number>', 'Per-page cap on book detail-scrapes (default 100; 500000 = all per page)', '100')
  .option('--skip-has <criteria>', 'Only fetch details for books MISSING all of these: genres|work-id|tags (default genres)', 'genres')
  .option('--pages <number>', 'Max getTopList fetches per page walk (default 30; a full page needs ~14)', '30')
  .option('--skip-days <number>', 'Skip pages whose listing was scraped within this many days (default 7; 0 = never skip)', '7')
  .option('--engine <engine>', 'Phase B fetch engine: browser (default) or axios', 'browser')
  .option('--dryRun', 'Enumerate pages (AppSync pagination, network) but write nothing and skip Phase B')
  .option('--no-details', 'Enumerate + persist the listing table but skip Phase B detail-scrape')
  .option('--force', 'Re-walk pages listed within the skip window and re-fetch books with ok checkpoints')
  .option('--cooldown-ms <number>', 'Cooldown sleep after a throttled response before the single retry (default 60000)')
  .option('--maxConsecutiveThrottles <number>', 'Give up after this many consecutive throttled pages (default 2; 0 = keep going)', '2')
  .action(async (options) => {
    try {
      const skipHas = String(options.skipHas).split(',').map((s: string) => s.trim()).filter(Boolean);
      await runPopularByDate({
        year: options.year !== undefined ? parseInt(options.year, 10) : undefined,
        yearBack: parseInt(options.yearBack, 10),
        month: options.month !== undefined ? parseInt(options.month, 10) : undefined,
        monthBack: parseInt(options.monthBack, 10),
        limit: parseInt(options.limit, 10),
        skipHas,
        pages: parseInt(options.pages, 10),
        skipDays: parseInt(options.skipDays, 10),
        engine: options.engine === 'axios' ? 'axios' : 'browser',
        dryRun: !!options.dryRun,
        noDetails: !!options.noDetails,
        force: !!options.force,
        cooldownMs: options.cooldownMs !== undefined ? parseInt(options.cooldownMs, 10) : undefined,
        maxConsecutiveThrottles: parseInt(options.maxConsecutiveThrottles, 10),
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run popular-by-date:'), (error as any).message);
    }
  });

program
  .command('librarian-recent-edits')
  .description('Walk Goodreads Librarian Recent Edits (https://www.goodreads.com/librarian/recent_edits). REQUIRES CREDENTIALS in config.json (loadConfig().cookie). Harvests book_id and author_id; for unseen books inserts minimal row (id/title/author/authorId/ratings=0/published=Unknown), for unseen authors inserts minimal row only (no back-catalog scrape). Deduplicates per run.')
  .addHelpText('after', `
Examples:
  $ ./librarianRecentEdits.sh                    (fetch pages 1-100, insert new books/authors)
  $ ./librarianRecentEdits.sh --pages 10         (fetch first 10 pages)
  $ ./librarianRecentEdits.sh --dryRun           (enumerate only, no writes)
  $ LIBRARIAN_RECENT_EDITS_DELAY_MS="2000,3000" ./librarianRecentEdits.sh

Notes:
  - REQUIRES AUTHENTICATION: needs cookies in config.json (redirects without auth)
  - Pages go up to ~100; page 101 returns 500
  - Only inserts minimal rows for unseen books/authors; no detail scraping, no author back-catalog crawl`)
  .option('--pages <number>', 'Max pages to fetch (default 100, max 100)', '100')
  .option('--dryRun', 'Enumerate only, no writes')
  .option('--delay-ms <number>', 'Fixed delay between pages in ms (overrides random range)')
  .action(async (options) => {
    try {
      await runLibrarianRecentEdits({
        pages: parseInt(options.pages, 10),
        dryRun: !!options.dryRun,
        delayMs: options.delayMs !== undefined ? parseInt(options.delayMs, 10) : undefined,
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run librarian-recent-edits:'), (error as any).message);
    }
  });

program
  .command('giveaways')
  .description('Walk the Goodreads Giveaways feed (https://www.goodreads.com/giveaway?sort=recently_listed): enumerate the giveaways on offer via Goodreads\' own AppSync getGiveaways pagination inside the page (endpoint + API key captured from the site\'s traffic), collect the BOOK id of each giveaway (details.book.legacyId, falling back to the cover imageUrl), then interleave a book detail-scrape right after the listing — walk a feed, read its books. BOOK-ID ONLY: nothing giveaway-specific is persisted (the book detail page is the canonical source for all book-level data). The listing is server-rendered, so the AppSync feed is driven entirely from inside the page; the server caps a page at 15 (~120 fetches for the current ~1.8k feeds).')
  .addHelpText('after', `
Examples:
  $ ./giveaways.sh                          (recent giveaways → detail-scrape)
  $ ./giveaways.sh --limit 500000           (detail-scrape every not-yet-scraped book)
  $ ./giveaways.sh --sort ending            (ending soon first)
  $ ./giveaways.sh --dryRun                 (enumerate + print ids, no writes)
  $ ./giveaways.sh --no-details             (enumerate only, no detail-scrape)
  $ GOODREADS_STRICT_THROTTLE=1 ./giveaways.sh --dryRun  (abort on 202/403)
Skip: already-scraped books are skipped by browser-book-scrape's checkpoint, so
re-walking the feed re-fetches nothing (use --force to re-scrape). The per-page
detail-scrape reuses browser-book-scrape's candidate loop (checkpoint skip, --skip-has,
cooldown + 1 retry, 2-consecutive abort, pacing) while keeping the browser open across
the whole run. --limit caps the detail-scrape (500000 = all).
Throttling: same 60s cooldown + 1 retry + 2-consecutive abort behavior as browser-book-scrape.`)
  .option('--limit <number>', 'Cap on book detail-scrapes (default 100; 500000 = all)', '100')
  .option('--skip-has <criteria>', 'Only fetch details for books MISSING all of these: genres|work-id|tags (default genres)', 'genres')
  .option('--sort <sort>', 'Giveaway sort: recent|ending|popular|featured (default recent)', 'recent')
  .option('--pages <number>', 'Max getGiveaways fetches to walk (default 130; ~120 fills the feed)', '130')
  .option('--page-size <number>', 'Server page size per fetch (default 15 — server-capped)', '15')
  .option('--engine <engine>', 'Detail fetch engine: browser (default) or axios', 'browser')
  .option('--dryRun', 'Enumerate the feed (AppSync pagination, network) but write nothing and skip the detail-scrape')
  .option('--no-details', 'Enumerate only; skip the detail-scrape')
  .option('--force', 'Re-fetch books that already have ok checkpoints')
  .option('--cooldown-ms <number>', 'Cooldown sleep after a throttled response before the single retry (default 60000)')
  .option('--maxConsecutiveThrottles <number>', 'Give up after this many consecutive throttled fetches (default 2; 0 = keep going)', '2')
  .action(async (options) => {
    try {
      const skipHas = String(options.skipHas).split(',').map((s: string) => s.trim()).filter(Boolean);
      await runGiveaways({
        limit: parseInt(options.limit, 10),
        skipHas,
        sort: options.sort,
        pages: parseInt(options.pages, 10),
        pageSize: parseInt(options.pageSize, 10),
        engine: options.engine === 'axios' ? 'axios' : 'browser',
        dryRun: !!options.dryRun,
        noDetails: !!options.noDetails,
        force: !!options.force,
        cooldownMs: options.cooldownMs !== undefined ? parseInt(options.cooldownMs, 10) : undefined,
        maxConsecutiveThrottles: parseInt(options.maxConsecutiveThrottles, 10),
      });
    } catch (error) {
      console.error(chalk.red.bold('Failed to run giveaways:'), (error as any).message);
    }
  });

program
  .command('backup')
  .description('Backup the SQLite database (WAL checkpoint + instant COW clone, falling back to the backup API; keeps last 7 daily backups)')
  .action(async () => {
    try {
      await backupDb();
      console.log(chalk.green.bold('✅ Database backed up to backups/'));
    } catch (err: any) {
      console.error(chalk.red(`Backup failed: ${err.message}`));
      process.exitCode = 1;
    }
  });

async function checkTokenExpiration() {
  try {
    const config = await loadConfig();
    if (!config.cookie) {
      return;
    }

    const match = config.cookie.match(/jwt_token=([^;]+)/);
    if (!match) {
      if (config.cookie.includes('at-main') || config.cookie.includes('session-token')) {
        console.log(chalk.green('🔑 Goodreads session cookies found (No JWT present to verify expiration date).\n'));
      } else {
        console.log(chalk.yellow('⚠️  Warning: No active session cookies or jwt_token found in your config.json cookie.\n'));
      }
      return;
    }

    let jwtToken = match[1].trim();
    if (jwtToken.startsWith('"') && jwtToken.endsWith('"')) {
      jwtToken = jwtToken.slice(1, -1);
    }

    const parts = jwtToken.split('.');
    if (parts.length !== 3) {
      console.log(chalk.yellow('⚠️  Warning: The jwt_token in your config.json cookie is not a valid JWT.'));
      return;
    }

    const payloadJson = Buffer.from(parts[1], 'base64').toString('utf8');
    const payload = JSON.parse(payloadJson);
    if (payload && typeof payload.exp === 'number') {
      const expTimestamp = payload.exp * 1000;
      const expirationDate = new Date(expTimestamp);
      const currentDate = new Date();

      if (currentDate.getTime() > expTimestamp) {
        console.log(chalk.red.bold(`❌ WARNING: Your Goodreads authentication token EXPIRED on ${expirationDate.toLocaleString()}.`));
        console.log(chalk.red(`   Please update the "cookie" field in config.json with a fresh session cookie.\n`));
      } else {
        const timeDiff = expTimestamp - currentDate.getTime();
        const daysRemaining = (timeDiff / (1000 * 60 * 60 * 24)).toFixed(1);
        console.log(chalk.green(`🔑 Token is active (Expires: ${expirationDate.toLocaleString()} - ${daysRemaining} days remaining).\n`));
      }
    }
  } catch (error) {
    console.log(chalk.yellow(`⚠️  Warning: Failed to parse authentication token: ${(error as any).message}`));
  }
}

async function main() {
  const startTime = Date.now();
  // --reddit asks for clean, copy-pasteable output, so skip the startup cookie
  // banner and the trailing run-time line.
  const cleanOutput = process.argv.includes('--reddit');
  
  try {
    if (!cleanOutput) await checkTokenExpiration();
    // Default to 'check' if no command is provided
    if (!process.argv.slice(2).length) {
      await program.parseAsync([...process.argv, 'check']);
    } else {
      await program.parseAsync(process.argv);
    }
  } catch (error) {
    console.error(chalk.red.bold('\nFatal error:'), (error as any).message);
  } finally {
    if (!cleanOutput) {
      const duration = (Date.now() - startTime) / 1000;
      const minutes = Math.floor(duration / 60);
      const seconds = (duration % 60).toFixed(1);
      
      console.log(chalk.cyan.bold(`\n⏱️  Total run time: ${minutes > 0 ? `${minutes}m ` : ''}${seconds}s`));
    }
  }
}

main();
