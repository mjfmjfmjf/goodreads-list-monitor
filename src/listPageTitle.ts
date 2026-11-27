// Shared list-title parser. Kept separate from listPageParse.ts so the axios
// reader can reuse it without importing the browser parser module (which itself
// imports scraper.ts).
export function parseListTitle(html: string): string {
  const title = html.match(/<title>([^<]*)<\/title>/);
  if (!title) return 'Unknown List';
  return title[1].replace(/\s*\| Goodreads\s*$/, '').replace(/\s*\(\d[\d,]* books\)\s*$/, '').trim();
}
