## How to read this report

- A book_id represents an individual Goodreads edition, so multiple formats and translations of the same title appear separately with shared work-level ratings.
- A work_id deduplicates all editions, formats, and translations of a title into one Goodreads work record.
- A work represents one canonical book across all languages, combining work_id clusters with standalone single-edition book_id records.
- A work in English filters the deduplicated Works catalog to titles classified as English.

The {{report}} for {{scope}} measures the asymmetry of a book’s 1-to-5 star rating distribution. Because Goodreads ratings typically cluster near 4 and 5 stars, almost all popular books have negative skewness (a long tail of lower ratings stretching left). Sorting by highest skewness highlights the rare exceptions with positive skewness (where lower ratings outnumber higher ones and the tail stretches right) or near-zero skewness (an unusually balanced spread of stars).
