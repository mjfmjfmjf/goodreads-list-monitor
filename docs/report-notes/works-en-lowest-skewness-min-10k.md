## How to read this report

- A book_id represents an individual Goodreads edition, so multiple formats and translations of the same title appear separately with shared work-level ratings.
- A work_id deduplicates all editions, formats, and translations of a title into one Goodreads work record.
- A work represents one canonical book across all languages, combining work_id clusters with standalone single-edition book_id records.
- A work in English filters the deduplicated Works catalog to titles classified as English.

The {{report}} for {{scope}} measures the asymmetry of a book’s 1-to-5 star rating distribution. Because Goodreads ratings typically cluster near 4 and 5 stars, almost all popular books have negative skewness (a long tail of lower ratings stretching left). Sorting by lowest skewness isolates the most strongly left-skewed books in the catalog—titles with an overwhelming concentration of 5-star ratings and a thin, long tail of low-star outliers (such as beloved series finales, box sets, and fan favorites).
