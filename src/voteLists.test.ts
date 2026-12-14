import { describe, expect, it } from 'vitest';
import {
  detectMyVotedBookIdsFromHtml,
  isBrowserClosedError,
  isRetryableNavError,
  listVotePath,
  nextVoteSlot,
} from './voteLists.ts';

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

describe('nextVoteSlot', () => {
  it('writes to the first empty slot after the filled votes', () => {
    expect(nextVoteSlot(['111', '222', '', ''])).toBe(2);
  });

  it('appends when the form lists fewer slots than the cap', () => {
    expect(nextVoteSlot(['111', '222'])).toBe(2);
  });

  it('treats a gap left by a removal as a free slot', () => {
    expect(nextVoteSlot(['111', '', '333'])).toBe(1);
  });

  it('returns null when the 100-vote cap is reached', () => {
    const full = Array.from({ length: 100 }, (_, i) => String(100 + i));
    expect(nextVoteSlot(full)).toBeNull();
  });

  it('honours a lower cap', () => {
    expect(nextVoteSlot(['111', '222', '333'], 2)).toBeNull();
  });
});

describe('listVotePath', () => {
  it('keeps the numeric id and slug from the list URL', () => {
    expect(listVotePath('https://www.goodreads.com/list/show/350755.Best_Books_of_2026', '350755'))
      .toBe('/list/vote/350755.Best_Books_of_2026');
  });

  it('ignores query strings and pagination', () => {
    expect(listVotePath('https://www.goodreads.com/list/show/350755?page=3', '350755'))
      .toBe('/list/vote/350755');
  });

  it('falls back to the given id when the URL has no /list/show/ segment', () => {
    expect(listVotePath('https://www.goodreads.com/list/show', '350755'))
      .toBe('/list/vote/350755');
  });
});

describe('isRetryableNavError', () => {
  it('retries a stalled page once after cooldown', () => {
    expect(isRetryableNavError(new Error('fetchListPage hung > 45s (Goodreads page hang)'))).toBe(true);
    expect(isRetryableNavError(new Error('page.goto: Timeout 45000ms exceeded.'))).toBe(true);
    expect(isRetryableNavError(new Error('page.goto: net::ERR_ABORTED at https://www.goodreads.com/list/show/76'))).toBe(true);
  });

  it('never retries anti-bot interstitials', () => {
    expect(isRetryableNavError(new Error('Received 202 interstitial'))).toBe(false);
    expect(isRetryableNavError(new Error('Received 403 interstitial'))).toBe(false);
    expect(isRetryableNavError(new Error('Received 429 interstitial'))).toBe(false);
  });

  it('never retries with a closed browser', () => {
    expect(isRetryableNavError(new Error('Target page, context or browser has been closed'))).toBe(false);
  });

  it('ignores unrelated errors', () => {
    expect(isRetryableNavError(new Error('Unexpected token in JSON'))).toBe(false);
  });
});

describe('isBrowserClosedError', () => {
  it('recognises a closed context or conflicting profile', () => {
    expect(isBrowserClosedError(new Error('Target page, context or browser has been closed'))).toBe(true);
    expect(isBrowserClosedError(new Error('browserType.launchPersistentContext: Opening in existing browser session.'))).toBe(true);
  });

  it('does not treat a timeout as a closed browser', () => {
    expect(isBrowserClosedError(new Error('page.goto: Timeout 45000ms exceeded.'))).toBe(false);
  });
});
