// One shared overlay for every URL search-param write.
//
// App Router navigations are async: `router.replace` returns long before
// `window.location` moves. Two writers that each compose a new query string
// from their own read of the current URL therefore both see the pre-write
// value, and whichever lands second silently drops the first's param. The
// repository page alone has writers for `f`/`fz`, `columns`, `page`/`pageSize`,
// `node`, `view`, `case` and `selectedCase`, several of which fire together on
// landing, so the loser varies run to run.
//
// The overlay is the fix: a writer composes from the value this module last
// wrote, for as long as the browser still shows the URL that write was
// composed against. Once the router commits and `window.location` moves on,
// the overlay is spent and the next write composes from the real URL again.
//
// It is deliberately MODULE-scoped, not per-hook. The hazard is between
// components — `ColumnSelection` dropping a `view` written by the page it sits
// in — so a ref inside each caller would leave both of them composing from the
// same stale string and solve nothing.
//
// The pathname is part of the key: an overlay left behind by one page must
// never be applied to another page that happens to land on the same search
// string (two pages with no params both read ""), which would inject the old
// page's params into the new URL.

type PendingWrite = { path: string; from: string; to: string };

let pending: PendingWrite | null = null;

/**
 * Apply `mutate` to the freshest query string known for `path` and record the
 * result as pending. Returns the new search string without its leading `?`, or
 * `null` when the mutation changed nothing (the caller should not navigate).
 */
export function composeUrlSearch(
  path: string,
  currentSearch: string,
  mutate: (params: URLSearchParams) => void
): string | null {
  const base =
    pending && pending.path === path && pending.from === currentSearch
      ? pending.to
      : currentSearch;
  const query = new URLSearchParams(base);
  const before = query.toString();
  mutate(query);
  const after = query.toString();
  if (after === before) return null;
  pending = { path, from: currentSearch, to: after ? `?${after}` : "" };
  return after;
}

/**
 * Compose a write the caller applies to the URL at once, with a raw
 * `history.replaceState`, instead of through the router.
 *
 * Next.js discards the router navigation in flight when it sees such a write,
 * and the browser's URL does not hold that navigation's params yet. A raw write
 * composed from the browser's URL therefore loses them for good, unless their
 * writer happens to retry. This composes onto the pending write instead, so
 * the URL the caller writes carries them, and spends the overlay: once the
 * caller has written, nothing is pending.
 *
 * `browserPath` is `window.location.pathname`. It carries the locale prefix
 * and base path that the router pathname the overlay is keyed on leaves out,
 * so the two are matched by suffix.
 *
 * Returns the new search string without its leading `?`, or `null` when the
 * mutation changed nothing: the caller should not write, which also leaves the
 * navigation in flight alone.
 */
export function composeImmediateUrlSearch(
  browserPath: string,
  currentSearch: string,
  mutate: (params: URLSearchParams) => void
): string | null {
  const base =
    pending &&
    browserPath.endsWith(pending.path) &&
    pending.from === currentSearch
      ? pending.to
      : currentSearch;
  const query = new URLSearchParams(base);
  const before = query.toString();
  mutate(query);
  const after = query.toString();
  if (after === before) return null;
  pending = null;
  return after;
}

/**
 * Drop the overlay once the browser has moved off the URL it was composed
 * against. Keeping it past that point would let a later back-navigation that
 * happens to land on the same URL replay a write the user already undid.
 */
export function releaseUrlWriteOverlay(
  path: string,
  currentSearch: string
): void {
  if (!pending) return;
  if (pending.path !== path || pending.from !== currentSearch) {
    pending = null;
  }
}

/** Test seam: the overlay is module state and leaks between test cases. */
export function resetUrlWriteOverlay(): void {
  pending = null;
}
