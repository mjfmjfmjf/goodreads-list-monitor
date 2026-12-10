## How to read this report

- A book_id represents an individual Goodreads edition, so multiple formats and translations of the same title appear separately with shared work-level ratings.
- A work_id deduplicates all editions, formats, and translations of a title into one Goodreads work record.
- A work represents one canonical book across all languages, combining work_id clusters with standalone single-edition book_id records.
- A work in English filters the deduplicated Works catalog to titles classified as English.

The {{report}} for {{scope}} measures how widely a book’s 1-to-5 star ratings spread out from its average rating (the average squared deviation from the mean). Higher values indicate broad disagreement among readers rather than a tight consensus around a single score. Sorting by highest variance highlights the most divisive and polarizing books in the catalog—titles pulled toward opposite ends of the scale by passionate fans awarding 5 stars and vocal critics leaving 1- and 2-star ratings (such as viral BookTok hits, controversial memoirs, and required school classics).

