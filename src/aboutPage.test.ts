import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ABOUT_MARKDOWN_PATH,
  CREATOR_MARKDOWN_PATH,
  loadAboutMarkdown,
  loadCreatorMarkdown,
  renderAboutMarkdown,
  renderAboutPage,
  renderInlineMarkdown,
} from './aboutPage.ts';

describe('about page', () => {
  it('renders inline markdown and escapes raw HTML', () => {
    expect(renderInlineMarkdown('`book_id` **bold** [site](https://example.com/?a=1&b=2) <tag>'))
      .toBe(
        '<code>book_id</code> <strong>bold</strong> ' +
          '<a href="https://example.com/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">site</a> ' +
          '&lt;tag&gt;',
      );
  });

  it('does not emit unsafe link schemes', () => {
    expect(renderInlineMarkdown('[bad](javascript:alert(1))')).toContain('href="#"');
  });

  it('renders local .html links without opening a new tab', () => {
    expect(renderInlineMarkdown('[Life in Books](life-in-books.html)'))
      .toBe('<a href="life-in-books.html">Life in Books</a>');
  });

  it('renders headings, paragraphs, and lists', () => {
    const html = renderAboutMarkdown('## Title\n\nIntro **text**.\n\n- [One](https://one.example)\n- Two\n');
    expect(html).toContain('<h2>Title</h2>');
    expect(html).toContain('<p>Intro <strong>text</strong>.</p>');
    expect(html).toContain('<ul>');
    expect(html).toContain('<li><a href="https://one.example" target="_blank" rel="noopener noreferrer">One</a></li>');
    expect(html).toContain('<li>Two</li>');
    expect(html).toContain('</ul>');
  });

  it('renders the checked-in About markdown with working links', () => {
    const markdown = loadAboutMarkdown();
    expect(fs.readFileSync(ABOUT_MARKDOWN_PATH, 'utf8')).toBe(markdown);
    expect(markdown).not.toContain('https\\://');

    const html = renderAboutPage(markdown);
    expect(html).toContain('<article class="prose">');
    expect(html).toContain('<h2>What is the Goodreads Zeitgeist Project?</h2>');
    expect(html).toContain('href="https://github.com/mjfmjfmjf/goodreads-list-monitor"');
    expect(html).toContain('href="https://philmcrew.com/goodreads_zeitgeist/index.html"');
    expect(html).toContain('href="https://www.librarything.com/zeitgeist?overview=1"');
    expect(html).not.toContain('[monitor.sh](http://monitor.sh)');
    expect(html).toContain('<code>monitor.sh</code>');
  });

  it('renders the checked-in Creator markdown as prose', () => {
    const markdown = loadCreatorMarkdown();
    expect(fs.readFileSync(CREATOR_MARKDOWN_PATH, 'utf8')).toBe(markdown);

    const html = renderAboutPage(markdown);
    expect(html).toContain('<article class="prose">');
    expect(html).toContain('<h2>About the Creator</h2>');
    // docs/CREATOR.md is user-editable; assert that it rendered prose without
    // pinning the test to specific copy or a paragraph count.
    expect(html.match(/<p>/g)?.length).toBeGreaterThan(0);
    expect(html).not.toContain('Lorem ipsum dolor sit amet');
  });
});
