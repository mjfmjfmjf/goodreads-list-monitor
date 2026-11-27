## How to read this report

- A book_id represents an individual Goodreads edition, so multiple formats and translations of the same title appear separately with shared work-level ratings.
- A work_id deduplicates all editions, formats, and translations of a title into one Goodreads work record.
- A work represents one canonical book across all languages, combining work_id clusters with standalone single-edition book_id records.
- A work in English filters the deduplicated Works catalog to titles classified as English.

The {{report}} for {{scope}} measures the "tailedness" and peak flatness of a book’s 1-to-5 star rating distribution relative to a normal curve (excess kurtosis). Negative values indicate a flatter, broader spread of ratings with fewer extreme outliers than a normal bell curve. Sorting by lowest kurtosis surfaces the most polarizing or evenly divided titles in the catalog—books whose ratings are spread broadly across all five star levels or split into competing love-it-or-hate-it camps rather than clustering around a single consensus score.
