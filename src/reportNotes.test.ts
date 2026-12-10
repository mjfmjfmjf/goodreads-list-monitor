import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  interpolateReportNote,
  renderReportNote,
  reportNoteDescription,
  reportNoteFileFor,
  REPORT_NOTES_DIR,
  reportNoteFor,
  truncateNoteDescription,
} from './reportNotes.ts';

describe('report notes', () => {
  it('prefers page-specific files and falls back for unmapped reports', () => {
    expect(reportNoteFor('author/top-authors-by-ratings', 'Top Authors by Ratings')).toEqual({
      file: 'author-top-authors-by-ratings.md',
      vars: { report: 'Top Authors by Ratings' },
    });
    expect(reportNoteFor('author/new-author-report', 'New Author Report')).toEqual({
      file: 'author-reports.md',
      vars: { report: 'New Author Report' },
    });
    expect(reportNoteFor('top-rated-year/2011', 'Top Rated by Year — 2011')).toEqual({
      file: 'top-rated-year-2011.md',
      vars: { year: '2011' },
    });
    expect(reportNoteFor('works-en/lowest-skewness-min-10k', 'Works (English) — Lowest Skewness (min 10k ratings)')).toEqual({
      file: 'works-en-lowest-skewness-min-10k.md',
      vars: {
        scope: 'Works (English)',
        report: 'Lowest Skewness (min 10k ratings)',
      },
    });
    expect(reportNoteFor('top-rated-year/2099', 'Top Rated by Year — 2099')).toEqual({
      file: 'top-rated-year.md',
      vars: { year: '2099' },
    });
    expect(
      reportNoteFor(
        'book-id/avg-ratings-histogram-min-1k',
        'Book ID — Avg Rating Histogram (min 1k ratings)',
      ),
    ).toEqual({
      file: 'book-id-avg-ratings-histogram-min-1k.md',
      vars: { scope: 'Book ID', report: 'Avg Rating Histogram (min 1k ratings)' },
    });
    expect(reportNoteFor(null, 'About this project')).toBeNull();
  });

  it('derives safe page-specific filenames from report ids', () => {
    expect(reportNoteFileFor('author/top-authors-by-ratings')).toBe('author-top-authors-by-ratings.md');
    expect(reportNoteFileFor('top-rated-year/2011')).toBe('top-rated-year-2011.md');
    expect(reportNoteFileFor('../evil')).toBe('-evil.md');
  });

  it('honors per-year and unmapped overrides with their available variables', () => {
    const cases = [
      {
        id: 'top-rated-year/2099',
        title: 'Top Rated by Year — 2099',
        body: '## How to read this report\n\nRanked in {{ year }}.',
        vars: { year: '2099' },
      },
      {
        id: 'list-most-lists',
        title: 'Most Lists',
        body: '## How to read this report\n\nCustom note for {{ report }}.',
        vars: { report: 'Most Lists' },
      },
    ];
    const written: string[] = [];

    try {
      for (const testCase of cases) {
        const file = reportNoteFileFor(testCase.id);
        fs.writeFileSync(path.join(REPORT_NOTES_DIR, file), testCase.body);
        written.push(path.join(REPORT_NOTES_DIR, file));
        expect(reportNoteFor(testCase.id, testCase.title)).toEqual({ file, vars: testCase.vars });
        expect(renderReportNote(testCase.id, testCase.title)).toContain(
          testCase.id === 'top-rated-year/2099' ? 'Ranked in 2099.' : 'Custom note for Most Lists.',
        );
      }
    } finally {
      for (const file of written) fs.rmSync(file);
    }
  });

  it('substitutes known placeholders and rejects unknown ones', () => {
    expect(interpolateReportNote('Ranked in {{ year }}.', { year: '2011' })).toBe('Ranked in 2011.');
    expect(() => interpolateReportNote('Ranked in {{missing}}.', {})).toThrow('Unknown report-note placeholder');
    expect(() => interpolateReportNote('Ranked in {{ year }} {{bad name}}.', { year: '2011' })).toThrow(
      'Unresolved report-note placeholder',
    );
  });

  it('renders checked-in markdown into the page-shell section', () => {
    const html = renderReportNote('top-rated-year/2011', 'Top Rated by Year — 2011');
    expect(html).toContain('<section class="report-note prose">');
    expect(html).toContain('<h2>How to read this report</h2>');
    expect(html).toContain('2011');
    expect(html).toContain('1,000 most-rated English-language works first published in 2011');
    expect(html).toContain('no minimum rating count required to qualify');
    expect(html).not.toContain('PLACEHOLDER');
    expect(html).not.toContain('{{');
  });

  it('renders the genre-by-year note with its year and scoring caveats', () => {
    const html = renderReportNote('genres/by-year', 'Genres — By Year');
    expect(html).toContain('<section class="report-note prose">');
    expect(html).toContain('at least 1,000 deduplicated English-language works');
    expect(html).toContain('href="books-and-ratings.html"');
    expect(html).not.toContain('PLACEHOLDER');
    expect(html).not.toContain('{{');
  });

  it('escapes substituted values through the markdown renderer', () => {
    const html = renderReportNote('author/top-authors-by-ratings', 'Top <Authors> & Co');
    expect(html).toContain('Top &lt;Authors&gt; &amp; Co');
  });

  it('uses each note opening sentence as the page meta description', () => {
    expect(reportNoteDescription('author/top-authors-by-ratings', 'Top Authors by Ratings')).toBe(
      'The Top Authors by Ratings ranks authors by the number of Goodreads ratings recorded in the zeitgeist database.',
    );
    expect(reportNoteDescription('top-rated-year/2011', 'Top Rated by Year — 2011')).toBe(
      'The Top Rated by Year — 2011 report ranks the 1,000 most-rated English-language works first published in 2011.',
    );
    expect(
      reportNoteDescription('books/most-lists', 'Books — Most Lists (all ratings)'),
    ).toBe('Books — Most Lists (all ratings) ranks books by how many tracked Goodreads lists they appear on.');
    expect(reportNoteDescription(null, 'About this project')).toBe('');
  });

  it('skips headings and marker prose when extracting a note description', () => {
    const id = 'top-rated-year/2099';
    const file = reportNoteFileFor(id);
    const written = path.join(REPORT_NOTES_DIR, file);
    fs.writeFileSync(
      written,
      [
        '## How to read this report',
        '',
        '- Generic scope bullet that should not become a description.',
        '',
        'DRAFT NOTE: The **2099** report ranks [books](https://example.test/books) by rating. A second sentence stays out.',
      ].join('\n'),
    );
    try {
      expect(reportNoteDescription(id, 'Top Rated by Year — 2099')).toBe(
        'The 2099 report ranks books by rating.',
      );
    } finally {
      fs.rmSync(written);
    }
  });

  it('truncates long note descriptions on a word boundary', () => {
    expect(truncateNoteDescription('Short note.')).toBe('Short note.');

    const truncated = truncateNoteDescription('alpha '.repeat(60).trim());
    expect(truncated.endsWith('…')).toBe(true);
    expect(truncated.length).toBeLessThanOrEqual(160);
    expect(truncated.length).toBeGreaterThanOrEqual(150);
    expect(truncated).toMatch(/^(?:alpha )*alpha…$/);

    // A single long word has no boundary to land on; still cap the snippet.
    expect(truncateNoteDescription('x'.repeat(400))).toHaveLength(160);
  });
});
