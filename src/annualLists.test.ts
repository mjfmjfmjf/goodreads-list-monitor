import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ANNUAL_LIST_ID_CACHE_FILE,
  extractNumericListId,
  isRetryableAliasError,
  loadAnnualListEntries,
  parseYearSelection,
  resolveAliasWithRetry,
  resolveAnnualListTargets,
  type AnnualListEntry,
} from './annualLists.ts';

function entry(year: number, id = String(2000 + year), url = `https://www.goodreads.com/list/show/${id}`): AnnualListEntry {
  return {
    id,
    nickname: `Best Books of ${year}`,
    officialTitle: `Best Books of ${year}`,
    url,
    criteria: { minYear: year, maxYear: year },
  };
}

describe('parseYearSelection', () => {
  const entries = [entry(1942), entry(1947), entry(1949), entry(2010), entry(2011), entry(2012), entry(2026)];

  it('accepts a single year', () => {
    expect(parseYearSelection('2026', false, entries)).toEqual([2026]);
  });

  it('expands an inclusive range', () => {
    expect(parseYearSelection('2010-2012', false, entries)).toEqual([2010, 2011, 2012]);
  });

  it('accepts a comma list and preserves its order', () => {
    expect(parseYearSelection('1949,1942,1947', false, entries)).toEqual([1949, 1942, 1947]);
  });

  it('mixes ranges and single years and removes duplicates', () => {
    expect(parseYearSelection('2010-2011,1942,2011', false, entries)).toEqual([2010, 2011, 1942]);
  });

  it('runs --all newest-first', () => {
    expect(parseYearSelection(undefined, true, entries)).toEqual([2026, 2012, 2011, 2010, 1949, 1947, 1942]);
  });

  it('rejects --all combined with a year spec', () => {
    expect(() => parseYearSelection('2026', true, entries)).toThrow(/either --all or --year/);
  });

  it('rejects malformed and unknown years', () => {
    expect(() => parseYearSelection('', false, entries)).toThrow(/Provide/);
    expect(() => parseYearSelection('2020-2010', false, entries)).toThrow(/start > end/);
    expect(() => parseYearSelection('20x6', false, entries)).toThrow(/Invalid year/);
    expect(() => parseYearSelection('1950', false, entries)).toThrow(/No annual/);
    expect(() => parseYearSelection('1940-1941', false, entries)).toThrow(/No annual/);
  });
});

describe('extractNumericListId', () => {
  it('accepts bare numeric ids', () => {
    expect(extractNumericListId('13019')).toBe('13019');
  });

  it('extracts the id from a list/show path', () => {
    expect(extractNumericListId('https://www.goodreads.com/list/show/196307.Best_Books_of_2024')).toBe('196307');
    expect(extractNumericListId('/list/show/350755')).toBe('350755');
  });

  it('extracts the id from the best_of_year redirect query', () => {
    expect(extractNumericListId('https://www.goodreads.com/list/best_of_year/2026?id=350755.Best_Books_of_2026')).toBe('350755');
  });

  it('returns null for aliases without a numeric id', () => {
    expect(extractNumericListId('https://www.goodreads.com/list/best_of_year/2026')).toBeNull();
    expect(extractNumericListId('')).toBeNull();
    expect(extractNumericListId(null)).toBeNull();
  });
});

describe('resolveAnnualListTargets', () => {
  it('uses numeric entries without calling the resolver', async () => {
    const resolveAlias = vi.fn(async () => '999');
    const targets = await resolveAnnualListTargets([entry(1970, '13019')], [1970], { resolveAlias });
    expect(targets).toEqual([{ year: 1970, listId: '13019', url: 'https://www.goodreads.com/list/show/13019' }]);
    expect(resolveAlias).not.toHaveBeenCalled();
  });

  it('resolves best_of_year aliases and pauses between alias fetches', async () => {
    const alias = (year: number): AnnualListEntry =>
      entry(year, `best_of_year/${year}`, `https://www.goodreads.com/list/best_of_year/${year}`);
    const resolveAlias = vi.fn(async (url: string) => (url.endsWith('/2026') ? '350755' : '196307'));
    const sleep = vi.fn(async () => {});
    const targets = await resolveAnnualListTargets([alias(2026), alias(2024)], [2026, 2024], {
      resolveAlias,
      sleep,
    });
    expect(targets.map((t) => t.listId)).toEqual(['350755', '196307']);
    expect(resolveAlias).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('fails clearly when an alias cannot be resolved', async () => {
    const alias = entry(2026, 'best_of_year/2026', 'https://www.goodreads.com/list/best_of_year/2026');
    await expect(resolveAnnualListTargets([alias], [2026], { resolveAlias: async () => null })).rejects.toThrow(
      /Could not resolve annual list for 2026/,
    );
  });

  it('skips a failing alias instead of aborting when strict is false', async () => {
    const alias = (year: number): AnnualListEntry =>
      entry(year, `best_of_year/${year}`, `https://www.goodreads.com/list/best_of_year/${year}`);
    const errors: number[] = [];
    const targets = await resolveAnnualListTargets([alias(2002), alias(2003)], [2002, 2003], {
      resolveAlias: async (url) => {
        if (url.endsWith('/2002')) throw new Error('Alias resolve timed out after 20s');
        return '76';
      },
      sleep: async () => {},
      strict: false,
      onError: (year) => errors.push(year),
    });
    expect(targets).toEqual([{ year: 2003, listId: '76', url: 'https://www.goodreads.com/list/best_of_year/2003' }]);
    expect(errors).toEqual([2002]);
  });

  it('caches resolved alias ids and reuses them without another lookup', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'annual-cache-'));
    const cacheFile = path.join(dir, ANNUAL_LIST_ID_CACHE_FILE);
    const alias = entry(2026, 'best_of_year/2026', 'https://www.goodreads.com/list/best_of_year/2026');
    const resolveAlias = vi.fn(async () => '350755');
    const sleep = vi.fn(async () => {});
    try {
      const first = await resolveAnnualListTargets([alias], [2026], { resolveAlias, sleep, cacheFile });
      expect(first[0].listId).toBe('350755');
      expect(JSON.parse(fs.readFileSync(cacheFile, 'utf8'))).toEqual({ '2026': '350755' });

      const second = await resolveAnnualListTargets([alias], [2026], { resolveAlias, sleep, cacheFile });
      expect(second[0].listId).toBe('350755');
      expect(resolveAlias).toHaveBeenCalledTimes(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('resolveAliasWithRetry', () => {
  it('retries a stalled alias once after the cooldown', async () => {
    const fetchOnce = vi.fn()
      .mockRejectedValueOnce(new Error('Alias resolve timed out after 20s: https://www.goodreads.com/list/best_of_year/2002'))
      .mockResolvedValueOnce('77');
    const sleep = vi.fn(async () => {});
    await expect(resolveAliasWithRetry('https://www.goodreads.com/list/best_of_year/2002', { fetchOnce, sleep }))
      .resolves.toBe('77');
    expect(fetchOnce).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(65_000);
  });

  it('does not retry anti-bot interstitials', async () => {
    const fetchOnce = vi.fn(async () => {
      throw new Error('Received HTTP 202 resolving https://www.goodreads.com/list/best_of_year/2002');
    });
    const sleep = vi.fn(async () => {});
    await expect(resolveAliasWithRetry('https://www.goodreads.com/list/best_of_year/2002', { fetchOnce, sleep }))
      .rejects.toThrow(/202/);
    expect(fetchOnce).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('classifies stalls as retryable and interstitials as not', () => {
    expect(isRetryableAliasError(new Error('Alias resolve timed out after 20s: x'))).toBe(true);
    expect(isRetryableAliasError(new Error('This operation was aborted'))).toBe(true);
    expect(isRetryableAliasError(new Error('fetch failed'))).toBe(true);
    expect(isRetryableAliasError(new Error('Received HTTP 403 resolving x'))).toBe(false);
    expect(isRetryableAliasError(new Error('Received HTTP 429 resolving x'))).toBe(false);
  });
});

describe('loadAnnualListEntries', () => {
  it('reads and validates the JSON array', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'annual-lists-'));
    const file = path.join(dir, 'entries.json');
    fs.writeFileSync(file, JSON.stringify([entry(1942)]));
    try {
      const entries = loadAnnualListEntries(file);
      expect(entries).toHaveLength(1);
      expect(entries[0].criteria).toEqual({ minYear: 1942, maxYear: 1942 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects entries whose minYear and maxYear differ', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'annual-lists-'));
    const file = path.join(dir, 'entries.json');
    fs.writeFileSync(file, JSON.stringify([{ ...entry(1942), criteria: { minYear: 1942, maxYear: 1943 } }]));
    try {
      expect(() => loadAnnualListEntries(file)).toThrow(/minYear = maxYear/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
