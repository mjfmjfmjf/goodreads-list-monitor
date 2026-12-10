# Report notes

Each markdown file here is a short explanation that appears near the top of a generated report page. Notes render in the page shell between `Last generated` and the existing report intro, and the note's opening sentence also supplies the page's `<meta name="description">` (see below).

## Per-report files (preferred)

A file named from the page's `activeId`, with `/` replaced by `-`, gives that one page its own note and overrides any family fallback. For example:

| Report ID | File |
| --- | --- |
| `author/top-authors-by-ratings` | `author-top-authors-by-ratings.md` |
| `top-rated-year/2011` | `top-rated-year-2011.md` |
| `works-en/lowest-skewness-min-10k` | `works-en-lowest-skewness-min-10k.md` |

Create one for any report, including reports that have no family note. No code change is needed. Delete the file to fall back to the family note.

Per-report note files now exist for every report page: derived metrics,
average-rating histograms, Top Rated by Year, Highest Rated by Year, scope
metrics, book-detail, publisher, list, list-creator, book-list, genre, title, and
tag reports.
The home, About, and Creator pages are intentionally excluded because their
content comes from the home renderer, `docs/ABOUT.md`, and `docs/CREATOR.md`.
Each generated note starts with a `DRAFT NOTE:` marker followed by a one-to-four
sentence description of the report, including its columns and any eligibility
caveats. A bare marker with no report-specific description still counts as a
placeholder.

## Meta descriptions

For any page with a note, the publish reuses the note's opening sentence as the
page's `<meta name="description">`. It strips the `DRAFT NOTE:` (or legacy
`PLACEHOLDER`) marker and inline markdown, then trims to a 150–160 character
word boundary. Pages without a note keep their existing curated description.

## Family fallbacks

- `author-reports.md` — author pages without their own file
- `top-rated-year.md` — `top-rated-year/*.html` pages without their own file
- `derived-metrics.md` — skewness, variance, kurtosis, review-ratio, and average-rating pages without their own file

## Editing

- Keep the `DRAFT NOTE:` marker at the start of the opening paragraph, then write one to four sentences describing the report, its columns, and any eligibility caveats.
- Keep `{{placeholders}}` exactly as written. Available placeholders are:
  - `{{report}}` on author pages, derived-metric pages, and per-report overrides for unmapped pages.
  - `{{year}}` on Top Rated by Year pages, including per-year overrides.
  - `{{scope}}` and `{{report}}` on derived-metric, average-rating histogram, and their override pages.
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
