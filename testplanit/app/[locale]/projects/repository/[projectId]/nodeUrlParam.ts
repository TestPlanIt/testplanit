import { isLeavingPage } from "~/utils/pendingNavigation";
import { composeImmediateUrlSearch } from "~/utils/urlParamWrite";

/**
 * Mirror the selected folder into the URL's `node` param in place, and only
 * when the value actually changes.
 *
 * The write bypasses the router on purpose (a folder click is intra-page
 * state, not a navigation), but Next.js still treats every external
 * `history.replaceState` as a navigation and discards whatever router
 * navigation is in flight: the filter, pagination, column and auto-select
 * writes on this page. So the write is composed onto that navigation's result,
 * which carries its params into the URL instead of dropping them, and it is
 * skipped when the folder is already there, in the URL or in the navigation in
 * flight.
 *
 * The same rule makes the write unsafe once the person has started moving to
 * another page: it would cancel that move, so it is skipped.
 *
 * Returns whether the URL was written.
 */
export function syncNodeUrlParam(folderId: number | null): boolean {
  if (isLeavingPage()) return false;
  const next = folderId === null ? null : String(folderId);
  const search = composeImmediateUrlSearch(
    window.location.pathname,
    window.location.search,
    (params) => {
      if (next === null) {
        params.delete("node");
      } else {
        params.set("node", next);
      }
    }
  );
  if (search === null) return false;
  const url = new URL(window.location.href);
  url.search = search;
  window.history.replaceState({}, "", url.toString());
  return true;
}
