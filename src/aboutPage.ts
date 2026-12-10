import fs from 'node:fs';
import path from 'node:path';

// The About and Creator pages are authored as markdown so the prose stays easy
// to edit. This small renderer covers only the syntax used by those files; the
// generated HTML is self-contained and needs no client-side markdown library.

export const ABOUT_MARKDOWN_PATH = path.join(process.cwd(), 'docs', 'ABOUT.md');
export const CREATOR_MARKDOWN_PATH = path.join(process.cwd(), 'docs', 'CREATOR.md');

export function loadAboutMarkdown(filePath = ABOUT_MARKDOWN_PATH): string {
  return fs.readFileSync(filePath, 'utf8');
}

export function loadCreatorMarkdown(filePath = CREATOR_MARKDOWN_PATH): string {
  return fs.readFileSync(filePath, 'utf8');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeLinkUrl(url: string): string {
  if (/^(https?:\/\/|\/|#)/i.test(url)) return url;
  // Local static pages linked from the checked-in markdown, e.g.
  // [Life in Books](life-in-books.html).
  return /^[A-Za-z0-9._-]+\.html(?:#[A-Za-z0-9._-]+)?$/i.test(url) ? url : '#';
}

export function renderInlineMarkdown(text: string): string {
  // Escape first, then apply the trusted markdown patterns. URLs with query
  // strings are already HTML-safe after escaping (& -> &amp;).
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    (_match, label: string, url: string) => {
      const targetAttrs = /^https?:\/\//i.test(url)
        ? ' target="_blank" rel="noopener noreferrer"'
        : '';
      return `<a href="${safeLinkUrl(url)}"${targetAttrs}>${label}</a>`;
    },
  );
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return html;
}

export function renderAboutMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let paragraph: string[] = [];
  let listType: 'ul' | 'ol' | null = null;

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    out.push(`<p>${renderInlineMarkdown(paragraph.join(' '))}</p>`);
    paragraph = [];
  };
  const closeList = (): void => {
    if (!listType) return;
    out.push(`</${listType}>`);
    listType = null;
  };
  const openList = (type: 'ul' | 'ol'): void => {
    if (listType === type) return;
    closeList();
    listType = type;
    out.push(`<${type}>`);
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (line === '') {
      flushParagraph();
      closeList();
      continue;
    }

    const heading = line.match(/^(#{2,4})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      closeList();
      const level = heading[1].length;
      out.push(`<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }

    const bullet = line.match(/^[-*]\s+(.*)$/);
    if (bullet) {
      flushParagraph();
      openList('ul');
      out.push(`<li>${renderInlineMarkdown(bullet[1])}</li>`);
      continue;
    }

    const numbered = line.match(/^\d+\.\s+(.*)$/);
    if (numbered) {
      flushParagraph();
      openList('ol');
      out.push(`<li>${renderInlineMarkdown(numbered[1])}</li>`);
      continue;
    }

    closeList();
    paragraph.push(line);
  }

  flushParagraph();
  closeList();
  return out.join('\n');
}

export function renderAboutPage(markdown = loadAboutMarkdown()): string {
  return `<article class="prose">\n${renderAboutMarkdown(markdown)}\n</article>`;
}
