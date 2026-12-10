## How to read this report

- A book_id represents an individual Goodreads edition, so multiple formats and translations of the same title appear separately with shared work-level ratings.
- A work_id deduplicates all editions, formats, and translations of a title into one Goodreads work record.
- A work represents one canonical book across all languages, combining work_id clusters with standalone single-edition book_id records.
- A work in English filters the deduplicated Works catalog to titles classified as English.

The {{report}} for {{scope}} measures the "tailedness" and peak sharpness of a book’s 1-to-5 star rating distribution relative to a normal curve (excess kurtosis). High positive values indicate a sharp concentration of ratings at a single star level paired with rare, extreme outlier ratings in the tails. Sorting by highest kurtosis highlights books with overwhelming reader consensus—typically titles where the vast majority of readers award 5 stars while a tiny fraction leaves 1-star outliers (such as boxed sets, beloved series finales, and cult favorites).
