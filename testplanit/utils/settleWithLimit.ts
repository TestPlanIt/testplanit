/**
 * Run `work` for every item with at most `limit` running at once, and report
 * each outcome in the order of `items`, as `Promise.allSettled` does. A
 * browser refuses requests once a page has a few thousand of them open.
 */
export async function settleWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  const outcomes = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      try {
        outcomes[index] = {
          status: "fulfilled",
          value: await work(items[index], index),
        };
      } catch (reason) {
        outcomes[index] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(Math.max(limit, 1), items.length) }, worker)
  );
  return outcomes;
}
