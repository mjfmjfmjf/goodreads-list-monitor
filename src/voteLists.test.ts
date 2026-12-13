import { describe, expect, it } from 'vitest';
import { detectMyVotedBookIdsFromHtml } from './voteLists.ts';

function span(id: string, extra = ''): string {
  return `<span id="list_book_voted_${id}"${extra}> added to your list (<span class="place"></span>) <a href="#" onclick="removeBookById(${id}); return false;">remove</a> </span>`;
}

describe('detectMyVotedBookIdsFromHtml', () => {
  it('ignores the hidden voted span that Goodreads renders for every book', () => {
    const html = span('123', ' style="display:none"');
    expect(detectMyVotedBookIdsFromHtml(html)).toEqual(new Set());
  });

  it('counts visible voted spans only', () => {
    const html = [
      span('123', ' style="display:none"'),
      span('456'),
      span('789', ' style="display: inline"'),
    ].join('\n');
    expect(detectMyVotedBookIdsFromHtml(html)).toEqual(new Set(['456', '789']));
  });

  it('tolerates spacing and casing in the hidden style', () => {
    const html = [
      span('123', ' style="DISPLAY : none"'),
      span('456', ' style="visibility: hidden"'),
    ].join('\n');
    expect(detectMyVotedBookIdsFromHtml(html)).toEqual(new Set());
  });

  it('falls back to removeBookById when older markup has no voted span', () => {
    const html = '<a href="#" onclick="removeBookById(321); return false;">remove</a>';
    expect(detectMyVotedBookIdsFromHtml(html)).toEqual(new Set(['321']));
  });

  it('does not double-count hidden remove links when voted spans are present', () => {
    const html = span('123', ' style="display:none"');
    expect(detectMyVotedBookIdsFromHtml(html)).toEqual(new Set());
  });
});
