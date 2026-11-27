import fs from 'node:fs';
import path from 'node:path';
import { renderAboutMarkdown } from './aboutPage.ts';

// Short explanatory blocks that render in the page shell, between the
// generated stamp and the existing report intro. Keeping them out of `content`
// means deriveDescription() continues to use the original intro paragraph.

export const REPORT_NOTES_DIR = path.join(process.cwd(), 'docs', 'report-notes');

export interface ReportNote {
  file: string;
  vars: Record<string, string>;
}

const DERIVED_REPORT_ID =
  /^(?:book-id|work-id|works|works-en)\/(?:highest|lowest)-(?:skewness|variance|kurtosis|review-ratio|avg-rating)-min-(?:100k|10k|1k|100)$/;

export function loadReportNoteMarkdown(file: string): string {
  return fs.readFileSync(path.join(REPORT_NOTES_DIR, file), 'utf8');
}

export function interpolateReportNote(markdown: string, vars: Record<string, string>): string {
  const interpolated = markdown.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) {
      throw new Error(`Unknown report-note placeholder ${match}`);
    }
    return vars[name];
  });
  const unresolved = interpolated.match(/\{\{[\s\S]*?\}\}/g);
  if (unresolved) {
    throw new Error(`Unresolved report-note placeholder ${unresolved[0]}`);
  }
  return interpolated;
}

// A per-report override is named from the page's activeId, with `/` replaced by
// `-`: `author/top-authors-by-ratings` -> `author-top-authors-by-ratings.md`.
// Creating one of these files is enough to give that single page its own note;
// no code change is required. The characters are restricted so an activeId can
// never escape the notes directory.
export function reportNoteFileFor(activeId: string): string {
  return `${activeId.replace(/[^A-Za-z0-9_-]+/g, '-')}.md`;
}

function familyNoteFor(id: string, title: string): ReportNote | null {
  if (id.startsWith('author/')) {
    return { file: 'author-reports.md', vars: { report: title } };
  }

  if (id.startsWith('top-rated-year/')) {
    return { file: 'top-rated-year.md', vars: { year: id.slice('top-rated-year/'.length) } };
  }

  if (DERIVED_REPORT_ID.test(id)) {
    const [scope = '', report = title] = title.split(' — ');
    return { file: 'derived-metrics.md', vars: { scope, report } };
  }

  return null;
}

// Map an activeId to one editable markdown file. Variables are plain text and
// are inserted before markdown rendering, so renderAboutMarkdown() handles
// escaping and inline markdown exactly as it does for docs/ABOUT.md. A
// page-specific file wins over the family fallback when it exists.
export function reportNoteFor(activeId: string | null, title: string): ReportNote | null {
  const id = activeId || '';
  if (!id) return null;

  const family = familyNoteFor(id, title);
  const override = reportNoteFileFor(id);
  if (fs.existsSync(path.join(REPORT_NOTES_DIR, override))) {
    return { file: override, vars: family?.vars ?? { report: title } };
  }
  return family;
}

export function renderReportNote(activeId: string | null, title: string): string {
  const note = reportNoteFor(activeId, title);
  if (!note) return '';
  const markdown = interpolateReportNote(loadReportNoteMarkdown(note.file), note.vars);
  return `<section class="report-note prose">\n${renderAboutMarkdown(markdown)}\n</section>`;
}
