// Shared list-title parser. Kept separate from listPageParse.ts so the axios
// reader can reuse it without importing the browser parser module (which itself
// imports scraper.ts).
export function parseListTitle(html: string): string {
  const title = html.match(/<title>([^<]*)<\/title>/);
  if (!title) return 'Unknown List';
  const cleaned = title[1].replace(/\s*\| Goodreads\s*$/, '').replace(/\s*\(\d[\d,]* books\)\s*$/, '').trim();
  // A regex capture from a two-byte (UTF-16) HTML body can be a V8 sliced
  // string. Long-lived callers such as the list-book backfill keep this title
  // in `results`, which would pin the entire ~2.2MiB page body per list.
  // Copy the exact UTF-16 code units into a fresh flat string; this is also
  // browser-safe, unlike a Node Buffer round-trip.
  return cleaned.split('').join('');
}
