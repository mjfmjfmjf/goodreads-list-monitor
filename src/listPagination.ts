// Shared pagination rule for list pages. Both the browser walker
// (`parseListPage`) and the axios reader (`scrapeListBooksDetailed`) use this so
// a decorative `next_page` label can never produce a phantom page request.
export interface ListPaginationResult {
  hasNextPage: boolean;
  nextPageHref?: string;
}

const PAGINATION_RE = /<div class="pagination">[\s\S]*?<\/div>/i;
const ANCHOR_RE = /<a\b([^>]*)>/gi;
const HAS_PAGE_PARAM_RE = /[?&](?:amp;)?page=\d+/i;

function anchorAttr(attrs: string, name: string): string | undefined {
  return attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'i'))?.[1];
}

export function parseListPagination(html: string): ListPaginationResult {
  const region = html.match(PAGINATION_RE);
  if (!region) return { hasNextPage: false };
  const block = region[0];

  if (/\bprevious_page disabled\b/.test(block) && !/\bnext_page\b/.test(block)) {
    return { hasNextPage: false };
  }

  // A real next link is always an anchor inside the pager. Goodreads also
  // renders plain <span class="next_page"> labels on some last pages; those
  // must not be followed. Require an explicit page parameter so a placeholder
  // href="#" cannot restart the walk.
  for (const anchor of block.matchAll(ANCHOR_RE)) {
    const attrs = anchor[1];
    const classes = anchorAttr(attrs, 'class') ?? '';
    const rel = anchorAttr(attrs, 'rel') ?? '';
    if (/\bdisabled\b/i.test(classes)) continue;
    const href = anchorAttr(attrs, 'href');
    if (!href || !HAS_PAGE_PARAM_RE.test(href)) continue;
    if (/\bnext_page\b/i.test(classes)) return { hasNextPage: true, nextPageHref: href };
    if (/\bnext\b/i.test(rel)) return { hasNextPage: true, nextPageHref: href };
  }

  return { hasNextPage: false };
}
