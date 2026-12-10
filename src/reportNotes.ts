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
const AVG_RATING_HISTOGRAM_REPORT_ID =
  /^(?:book-id|work-id|works|works-en)\/avg-ratings-histogram-min-(?:100k|10k|1k|100)$/;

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

function scopedNoteVars(title: string): Record<string, string> {
  const [scope = '', report = title] = title.split(' — ');
  return { scope, report };
}

function familyNoteFor(id: string, title: string): ReportNote | null {
  if (id.startsWith('author/')) {
    return { file: 'author-reports.md', vars: { report: title } };
  }

  if (id.startsWith('top-rated-year/')) {
    return { file: 'top-rated-year.md', vars: { year: id.slice('top-rated-year/'.length) } };
  }

  if (DERIVED_REPORT_ID.test(id)) {
    return { file: 'derived-metrics.md', vars: scopedNoteVars(title) };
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
    const vars =
      family?.vars ??
      (AVG_RATING_HISTOGRAM_REPORT_ID.test(id) ? scopedNoteVars(title) : { report: title });
    return { file: override, vars };
  }
  return family;
}

export function renderReportNote(activeId: string | null, title: string): string {
  const note = reportNoteFor(activeId, title);
  if (!note) return '';
  const markdown = interpolateReportNote(loadReportNoteMarkdown(note.file), note.vars);
  return `<section class="report-note prose">\n${renderAboutMarkdown(markdown)}\n</section>`;
}

// Draft/automation marker at the start of a note paragraph. It is an editorial
// signal in the markdown, not part of the prose, so keep it out of snippets.
const NOTE_MARKER = /^(?:DRAFT NOTE|AUTO-GENERATED|PLACEHOLDER)\s*[:—–-]\s*/i;

const NOTE_DESCRIPTION_MAX_LENGTH = 160;
const NOTE_DESCRIPTION_MIN_LENGTH = 150;

function stripInlineMarkdown(value: string): string {
  return value
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// The opening prose paragraph of a note, skipping the heading and any leading
// bullet list. The hand-written derived notes start with scope-definition
// bullets, which are useful context but not a page-specific opening sentence.
function firstNoteParagraph(markdown: string): string {
  const blocks: string[][] = [];
  let current: string[] = [];
  for (const raw of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    if (line === '') {
      if (current.length > 0) blocks.push(current);
      current = [];
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) blocks.push(current);

  let fallback: string | null = null;
  for (const block of blocks) {
    const content = block.filter((line) => !/^#{1,6}\s+/.test(line));
    if (content.length === 0) continue;
    const prose = content.filter((line) => !/^(?:[-*+]|\d+[.)])\s+/.test(line));
    if (prose.length > 0) return prose.join(' ');
    // Notes that only contain bullets still need a snippet; remember the first
    // bullet, but keep scanning in case a later prose block exists.
    fallback ??= content[0].replace(/^(?:[-*+]|\d+[.)])\s+/, '');
  }
  return fallback ?? '';
}

function firstSentence(value: string): string {
  const clean = stripInlineMarkdown(value).replace(NOTE_MARKER, '').trim();
  const sentence = clean.match(/^[\s\S]*?[a-z0-9)\]"'][.!?](?=\s|$)/);
  return (sentence ? sentence[0] : clean).trim();
}

// Trim to a 150–160 character window on a word boundary. Search engines
// usually display about this much, so ending on a word keeps the snippet from
// looking cut off mid-word (the ellipsis makes the truncation explicit).
export function truncateNoteDescription(value: string): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= NOTE_DESCRIPTION_MAX_LENGTH) return clean;
  const limit = NOTE_DESCRIPTION_MAX_LENGTH - 1; // room for the ellipsis
  let cut = -1;
  for (let i = Math.min(clean.length - 1, limit); i >= 0; i--) {
    if (clean[i] === ' ') {
      cut = i;
      break;
    }
  }
  const minimum = Math.min(NOTE_DESCRIPTION_MIN_LENGTH, clean.length);
  if (cut < minimum) {
    const next = clean.indexOf(' ', minimum);
    if (next !== -1 && next <= limit) cut = next;
  }
  if (cut <= 0) cut = limit;
  return `${clean.slice(0, cut).trimEnd()}…`;
}

// Meta description derived from the note's opening sentence. Pages without a
// note keep their existing curated/derived description.
export function reportNoteDescription(activeId: string | null, title: string): string {
  const note = reportNoteFor(activeId, title);
  if (!note) return '';
  const markdown = interpolateReportNote(loadReportNoteMarkdown(note.file), note.vars);
  return truncateNoteDescription(firstSentence(firstNoteParagraph(markdown)));
}
