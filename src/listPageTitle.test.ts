import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseListTitle } from './listPageTitle.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

// `parseListTitle` must not return a V8 sliced string: if a long-lived caller
// keeps the title, the slice pins the whole HTML body. A regex capture from a
// two-byte parent demonstrates the problem; the parser must copy instead.
// The measurement runs in a child process because `global.gc()` requires
// `--expose-gc`, which the normal Vitest runner does not enable.
function retainedLargeMiB(): { raw: number; parsed: number } {
  const script = String.raw`
import v8 from 'node:v8';
import { parseListTitle } from './src/listPageTitle.ts';
if (typeof globalThis.gc !== 'function') throw new Error('gc unavailable');
const MiB = 1024 * 1024;
const largeMiB = () =>
  (v8.getHeapSpaceStatistics().find((s) => s.space_name === 'large_object_space')?.space_used_size ?? 0) / MiB;
const html = (i) =>
  '<title>Half a million ratings to a million ratings (348 books) | Goodreads</title>' +
  '\u00e9'.repeat(1_100_000) + i;
const measure = (makeTitle) => {
  global.gc();
  const before = largeMiB();
  const keep = [];
  for (let i = 0; i < 50; i++) keep.push(makeTitle(html(i)));
  global.gc();
  const after = largeMiB();
  keep.length = 0;
  global.gc();
  return after - before;
};
const raw = measure((page) =>
  page.match(/<title>([^<]*)<\/title>/)[1]
    .replace(/\s*\| Goodreads\s*$/, '')
    .replace(/\s*\(\d[\d,]* books\)\s*$/, '')
    .trim(),
);
const parsed = measure((page) => parseListTitle(page));
process.stdout.write(JSON.stringify({ raw, parsed }));
`;
  const stdout = execFileSync(
    process.execPath,
    ['--expose-gc', '--loader', 'ts-node/esm', '--no-warnings', '--input-type=module', '-e', script],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 30_000 },
  );
  return JSON.parse(stdout) as { raw: number; parsed: number };
}

describe('parseListTitle', () => {
  it('strips the site suffix and trailing book count', () => {
    const html = '<title>Half a million ratings to a million ratings (348 books) | Goodreads</title>';
    expect(parseListTitle(html)).toBe('Half a million ratings to a million ratings');
  });

  it('preserves non-ASCII characters exactly', () => {
    const html = '<title>Caf\u00e9 \u2615 (12 books) | Goodreads</title>';
    expect(parseListTitle(html)).toBe('Caf\u00e9 \u2615');
  });

  it('does not retain the source HTML as a sliced string', () => {
    const { raw, parsed } = retainedLargeMiB();
    expect(raw).toBeGreaterThan(10);
    expect(parsed).toBeLessThan(raw / 5);
  }, 30_000);
});
