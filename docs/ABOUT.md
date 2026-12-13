## What is the Goodreads Zeitgeist Project?

Goodreads Zeitgeist is a set of static reports generated from a Goodreads scraping project and published at [philmcrew.com/goodreads_zeitgeist/index.html](https://philmcrew.com/goodreads_zeitgeist/index.html).

As of 2026-12-12, the scraping project covers 25 million `book_id`, 3.2 million `author_id`, 7.8 million `work_id`, 584 thousand book details, 124 thousand lists, and more.

As of 2026-11-22, the scraping project covers 21 million `book_id`, 2 million `author_id`, 6.6 million `work_id`, 461 thousand book details, 123 thousand lists, and more.

## Origin of the Goodreads Zeitgeist Project

I am Mitchell Friedman. I am a compulsive reader, and I rather like statistics pages. One of the better ones is the [LibraryThing Zeitgeist](https://www.librarything.com/zeitgeist?overview=1) — a bunch of pages showing lots of book and author related stats. Goodreads doesn't have anything like it.

What Goodreads has is lists. In March 2013, a friend of mine created [One Million Ratings!](https://www.goodreads.com/list/show/35080). At the time there were only 7 books on Goodreads with more than a million ratings. I was inspired to create a bunch of lists down to 80,000 ratings.

I followed that up with topic-specific lists, and somewhere around this time I became a Goodreads librarian. Mostly I became a librarian in order to remove books from lists.

People add books to Goodreads lists for all different reasons, and there really are no protections for putting an incorrect book on a list. Sometimes it is a simple mistake. Sometimes authors are paying other people to pump their books. Sometimes it is simply vandalism. There is also the problem of related lists by ratings needing books to graduate from one list to another.

At the point that this project started, I had created 358 lists — apparently the 12th most on Goodreads. Most of these had hard criteria: a range of ratings, an explicit criterion around the author or title, a publishing date rule, a publisher, an average rating, or a number of tags of a particular tag.

What I wanted was a better way to monitor my lists. And then AI happened.

## Evolution of the Goodreads Zeitgeist Project

All of the code for this project is available at [github.com/mjfmjfmjf/goodreads-list-monitor](https://github.com/mjfmjfmjf/goodreads-list-monitor).

At the beginning it was just `monitor.sh`, and first Gemini and eventually OpenCode.

What `monitor.sh` does is read [a configured creator's lists page](https://www.goodreads.com/list/created/970632) — whichever ID is configured — and look for changes in the number of books on each list. There is a list scrape component that saves the books for each list in a JSON file. If the number of books goes up, it looks for the book that was added; if the number goes down, it reads the list again to find what went away. Using monitor, I was able to respond to books placed on my lists in error.

And then there was bulk audit.

For bulk audit I created a JSON config file with criteria for a list — some of which I had created as well, but also lists by other creators. I would set audit criteria, initially minimum and maximum ratings and publish date. The bulk audit would tell me which books were on a list but did not pass the criteria. But lists don't have publish dates.

Then I started reading the 25 pages of 50 books for the shelf tags. These pages have publish dates.

I added tag discovery, which would suggest books to add to lists by comparing books in the database to books on the lists.

And the conversion to SQLite.

At some point a scraping partner, Emrys, pointed me to `work_id` as a worthwhile attribute to collect rather than depending on `book_id`. I started scraping back catalogs of `author_id`, which had `work_id`, and scraped pages of tags to get authors. Then I scraped author back catalogs to get books, `work_id`, and publish date — 30 books at a time.

Lists had 100 books a page, but no publish date or `work_id`. Tag lists had 50 books a page and required a logged-in cookie and had a publish date, but no `work_id`. Tags also had an index page of the top tags.

I had tried scraping book details but got heavily rate limited until I switched to Playwright, scraping directly from the browser. This was a lot slower than scraping lists, author back catalogs, or shelf tags, but book details had a lot of fields found nowhere else.

Then I started looking for lists using list tags, and read a lot of lists, which harvested a lot of `author_id` values.

## How to keep the Goodreads scrape current initially?

At this point I started thinking about currency. I tried out a bunch of stuff.

## Goodreads site map

At this point I was essentially done — when Emrys pointed me to the [Goodreads robots.txt](https://www.goodreads.com/robots.txt).

The Goodreads sitemap is a set of XML files that get regenerated every 7 days. Most important for the Zeitgeist project were the three list pages (of 120k `list_id`) and 100+ author pages of at least 7 million `author_id`.

So I started the scrape back up. I started publishing on Reddit. And eventually I came up with the idea of publishing static reports at [philmcrew.com/goodreads_zeitgeist/](https://philmcrew.com/goodreads_zeitgeist/).

## Keeping Goodreads Zeitgeist current as of November 2026

I run a single-threaded scrape of the Goodreads [author sitemap](https://www.goodreads.com/siteindex.author.xml). At the current pace this will take 300+ days. If an `author_id` is new, I scrape the back catalog. If the author has been updated since I scraped it, and I haven't scraped it in 90 days, I read the author page for the most recent books. The author sitemap updates once a week and isn't available until early morning on Monday UTC.

I run a single-threaded scrape of the Goodreads [list sitemap](https://www.goodreads.com/siteindex.list.xml). At the current pace I can read the three files in less than a day. If a list is new, or it has been updated since I scraped it and I haven't scraped it in 90 days, I read the list page for new `author_id` and `book_id` values. However the list sitemap updates once a week and isn't available until early morning on Monday UTC. So the lists are as much as 10 days behind. You can check where that scrape is up to by looking at the [Latest Created Lists](https://philmcrew.com/goodreads_zeitgeist/lists/latest-created.html). 

I run a Playwright scraper against giveaways every two weeks.

I run a Playwright scraper at least once a month against the union of the top 2,000 works for `#ratings`, `#reviews`, `#currently reading`, `#to read`, and edition count. I will eventually do the same for re-scraping the top 2,000 authors by ratings, reviews, shelves, and catalog pages.

I run a Playwright scraper nightly to try to get all the works over a certain `#ratings`, and all the `work_id` values over a certain `#ratings` — but this is still part of the initial gather. As of 2026-12-07 book details cover all English Works with > 600 ratings.

I run a list scrape of the [by-ratings-set tag](https://www.goodreads.com/list/tag/by-ratings-set) at least once a month.

I run a scraper against the popular books pages on Goodreads at least once a month.

While all these scrapers are running, the site is regenerated and uploaded every 6 hours. If a page contains no changes, it will not be updated and the publish date should make that fairly clear. 

## Driving traffic to Goodreads Zeitgeist

This continues to be a fun project. But I would like others to use my reports, my data, and my code.
