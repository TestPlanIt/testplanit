/** On the root element while work started through `withBusyCursor` runs. */
export const BUSY_CURSOR_CLASS = "busy-cursor";

let pending = 0;

/**
 * Show the "working" pointer over the whole page until `work` settles, for a
 * save that can take long enough to look like nothing happened. The page
 * stays usable meanwhile. Calls may overlap: the pointer goes back when the
 * last one settles. Resolves or rejects as `work` does.
 */
export async function withBusyCursor<T>(work: () => Promise<T>): Promise<T> {
  if (typeof document === "undefined") return work();
  pending += 1;
  document.documentElement.classList.add(BUSY_CURSOR_CLASS);
  try {
    return await work();
  } finally {
    pending -= 1;
    if (pending === 0) {
      document.documentElement.classList.remove(BUSY_CURSOR_CLASS);
    }
  }
}
