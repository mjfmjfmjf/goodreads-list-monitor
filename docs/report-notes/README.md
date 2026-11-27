# Report notes

Each markdown file here is a short explanation that appears near the top of a generated report page. Notes render in the page shell between `Last generated` and the existing report intro, so they do **not** change the meta description logic.

## Per-report files (preferred)

A file named from the page's `activeId`, with `/` replaced by `-`, gives that one page its own note and overrides any family fallback. For example:

| Report ID | File |
| --- | --- |
| `author/top-authors-by-ratings` | `author-top-authors-by-ratings.md` |
| `top-rated-year/2011` | `top-rated-year-2011.md` |
| `works-en/lowest-skewness-min-10k` | `works-en-lowest-skewness-min-10k.md` |

Create one for any report, including reports that have no family note. No code change is needed. Delete the file to fall back to the family note.

Per-report placeholder files already exist for every derived-metric page
(`<scope>-<metric>.md`) and every Top Rated by Year page
(`top-rated-year-<year>.md`). Replace the `PLACEHOLDER` line with real prose.

## Family fallbacks

- `author-reports.md` — author pages without their own file
- `top-rated-year.md` — `top-rated-year/*.html` pages without their own file
- `derived-metrics.md` — skewness, variance, kurtosis, review-ratio, and average-rating pages without their own file

## Editing

- Replace the `PLACEHOLDER` paragraphs with one or two paragraphs of real explanation.
- Keep `{{placeholders}}` exactly as written. Available placeholders are:
  - `{{report}}` on author pages, derived-metric pages, and per-report overrides for unmapped pages.
  - `{{year}}` on Top Rated by Year pages, including per-year overrides.
  - `{{scope}}` and `{{report}}` on derived-metric pages and their overrides.
- Files use the same markdown subset as `docs/ABOUT.md`: headings, paragraphs, lists, inline code, bold text, and links.
- An unknown placeholder fails the publish, so do not invent new ones.

## Author report files

Each author report currently has its own starter file:

- `author-top-authors-by-ratings.md`
- `author-top-authors-by-reviews.md`
- `author-top-authors-by-shelves.md`
- `author-top-authors-by-catalog-pages.md`
- `author-top-authors-by-avg-rating-min-100k.md`
- `author-top-authors-by-avg-rating-min-10k.md`
- `author-top-authors-by-avg-rating-min-1k.md`
- `author-bottom-authors-by-avg-rating-min-10k.md`
- `author-bottom-authors-by-avg-rating-min-1k.md`
- `author-top-book-ratings-histogram.md`
