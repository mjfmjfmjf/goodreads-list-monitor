# PLAN: Publish sanitized dataset (Kaggle / Hugging Face)

Status: planning (no publish automation implemented yet).

## Goal

Publish a sanitized, shareable snapshot of the Goodreads Zeitgeist library data as a public dataset, with a repeatable export + upload workflow.

This plan covers **where** to publish (Kaggle vs Hugging Face) and the steps common to both.

## Inputs / existing foundation

- Existing sanitized export: `npm run export-data -- <basename> --out <dir>` (`src/exportData.ts`).
  - Writes one `*.csv.gz` per exported table.
  - Includes only tables listed in `EXPORT_TABLES`.
  - Explicitly excludes sensitive/operational tables via `EXCLUDED_TABLES` (`config` cookies/userId, scrape checkpoints/failures, crawl bookkeeping, ledgers, legacy/debug tables).
- Existing import: `npm run import-data -- <basename>` (`src/importData.ts`) with fill-blank/merge semantics.
- AGENTS invariant: when adding a SQLite table, add it to `EXPORT_TABLES` or `EXCLUDED_TABLES` (tests enforce this).

## Decision 1: Where to publish

Pick one primary destination first (can mirror later). Evaluate:

| Option | Pros | Cons / fit notes |
|---|---|---|
| **Kaggle Datasets** | Familiar dataset discovery; CSV/CSV.gz works well; simple versioned dataset releases via Kaggle CLI/API; good for tabular consumers. | Dataset size/row limits and upload ergonomics can be awkward for very large tables; account/API setup required; licensing/ToS must be set in metadata. |
| **Hugging Face Datasets** | Git/LFS-backed dataset repos; good dataset cards/README; supports CSV/Parquet/JSON; easy web browsing + programmatic `datasets` loading; can host large files via LFS. | LFS/storage quotas and large-file handling need care; best UX may require Parquet conversion; repo conventions (dataset card, splits/configs) add a bit of structure. |

**Recommendation (default):** start with **Hugging Face** if we want a polished dataset card + easy programmatic access and can provide Parquet (or Parquet + CSV); start with **Kaggle** if we want the quickest CSV.gz drop using the existing export format as-is. Final choice depends on audience and license/ToS comfort.

**Decision to record:** primary host = `Kaggle` or `Hugging Face` (or `both`, with one canonical source).

## Decision 2: Rights / license / ToS (human decision)

Before any public publish:

- Confirm comfort with redistributing Goodreads-derived scraped data publicly (Goodreads ToS/rights risk).
- Pick a license that matches what we can legally grant (Kaggle requires a license selection; HF uses a license field in the dataset card/metadata).
- Do not publish private/user-specific data: no cookies, no `config.json`, no local DB, no scrape state.

## Decision 3: Dataset scope

Choose one:

- **Full sanitized mirror (recommended):** publish all `EXPORT_TABLES`. Easiest to keep consistent with export/import contract.
- **Curated subset:** publish a smaller set (e.g. `books`, `authors`, `book_page`, `list_books`, `list_meta`, `list_tags`, `genres`, `genre_tag_xref`, `tag_books`). Easier for consumers, but requires a documented subset and maintenance.

Also decide whether to include:
- CSV.gz only (matches current export), or
- Parquet (better for HF / analytics), or
- both (CSV.gz for fidelity/compat, Parquet for usability).

## Proposed publish contents

Staging directory (example): `./kaggle-export/<YYYYMMDD-HHMMSS>/` or `./dataset-export/<YYYYMMDD-HHMMSS>/`

Contents:
- Sanitized table files (`*.csv.gz` and/or `*.parquet`) for selected tables.
- `README.md` / dataset card: what this is, source project, generation date, schema/data dictionary, caveats, refresh cadence, license.
- Machine metadata:
  - Kaggle: `dataset-metadata.json` (slug/title/id, licenses, resources).
  - Hugging Face: dataset card front matter (`license`, `configs`/splits as needed) and repo structure.
- `manifest.json` (optional but useful): export timestamp, git commit, table list, row counts, file sizes/checksums.

## Common workflow

1. **Export**
   - Run `npm run export-data -- goodreads --out <staging-dir>`.
   - Capture row counts / output paths (export already reports these).
2. **Validate**
   - Assert exported table files match selected scope and no excluded tables are present.
   - Assert required metadata/readme exists.
   - Spot-check row counts/non-empty files; confirm no `config`/cookie/user-identifying fields.
   - Optional: round-trip smoke test into a fresh DB with `import-data`.
3. **Package metadata**
   - Generate/copy README + host metadata + manifest.
4. **Upload**
   - Kaggle: `kaggle datasets create -p <dir>` (first time), then `kaggle datasets version -p <dir> -m "..."`.
   - Hugging Face: create dataset repo, commit files (Git LFS for large CSV.gz/Parquet), push via `huggingface-cli`/git.
5. **Record release**
   - Note dataset version/date, export timestamp, row counts, and commit in changelog/release notes.

## Implementation plan (when ready)

1. **Choose host + scope + license** (human decisions above).
2. **Add a staging script** (`scripts/exportDataset.sh` or npm command) that runs export-data into a clean staging dir and writes a manifest.
3. **Add host metadata templates**
   - `dataset/kaggle/dataset-metadata.json` template (if Kaggle).
   - `dataset/hf/README.md` dataset card template (if Hugging Face).
4. **Add upload script(s)**
   - `scripts/publishKaggle.sh` (Kaggle CLI).
   - `scripts/publishHuggingFace.sh` (huggingface-cli/git-lfs).
   - Keep credentials outside repo (`~/.kaggle/kaggle.json`, HF token env/cli login).
5. **Add validation checks**
   - Small script/test to verify manifest/table list matches `EXPORT_TABLES`/selected scope and excludes sensitive tables.
6. **Docs**
   - README section: how to export, how to publish, what is included/excluded, license note.
7. **Dry run**
   - Produce a staging export locally; verify size/time; test Kaggle/HF upload privately first if possible.

## Risks / notes

- **Size:** `books` and `list_books` are very large (millions/11M+ rows). CSV.gz is workable but big; Parquet may be much better for HF consumers.
- **ToS/legal:** Goodreads-derived data may have redistribution restrictions; decide before publishing.
- **Privacy:** sanitized export already excludes cookies/checkpoints; keep that boundary strict.
- **Staleness:** dataset is a snapshot. Include export timestamp and source commit.
- **Schema drift:** new tables must be classified as exported/excluded (existing invariant).

## Open questions

- Primary host: Kaggle, Hugging Face, or mirror to both?
- Full sanitized export or curated subset?
- CSV.gz only, Parquet only, or both?
- What license can we use?
- Public immediately, or private/dry-run first?
- Should we include a small sample dataset for quick preview?
