import { describe, expect, it } from "vitest";

import { BUSY_CURSOR_CLASS, withBusyCursor } from "./busyCursor";

const busy = () =>
  document.documentElement.classList.contains(BUSY_CURSOR_CLASS);

/** A promise settled from outside, to hold work open. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("withBusyCursor", () => {
  it("marks the page while the work runs and returns its result", async () => {
    const work = deferred<number>();

    const result = withBusyCursor(() => work.promise);
    expect(busy()).toBe(true);

    work.resolve(42);
    expect(await result).toBe(42);
    expect(busy()).toBe(false);
  });

  it("clears the mark when the work fails, and passes the failure on", async () => {
    const work = deferred<number>();

    const result = withBusyCursor(() => work.promise);
    work.reject(new Error("move failed"));

    await expect(result).rejects.toThrow("move failed");
    expect(busy()).toBe(false);
  });

  it("keeps the mark until the last overlapping call settles", async () => {
    const first = deferred<void>();
    const second = deferred<void>();

    const firstResult = withBusyCursor(() => first.promise);
    const secondResult = withBusyCursor(() => second.promise);

    first.resolve();
    await firstResult;
    expect(busy()).toBe(true);

    second.resolve();
    await secondResult;
    expect(busy()).toBe(false);
  });
});
