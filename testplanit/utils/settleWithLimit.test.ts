import { describe, expect, it } from "vitest";
import { settleWithLimit } from "./settleWithLimit";

describe("settleWithLimit", () => {
  it("runs no more than the limit at once and covers every item", async () => {
    let running = 0;
    let most = 0;
    const seen: number[] = [];
    const items = Array.from({ length: 50 }, (_, index) => index);
    await settleWithLimit(items, 4, async (item) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, item % 3));
      seen.push(item);
      running -= 1;
    });
    expect(most).toBe(4);
    expect(seen.sort((a, b) => a - b)).toEqual(items);
  });

  it("reports each outcome in item order and carries on after a failure", async () => {
    const outcomes = await settleWithLimit([3, 1, 2], 2, async (item) => {
      await new Promise((resolve) => setTimeout(resolve, item));
      if (item === 1) throw new Error("refused");
      return item * 10;
    });
    expect(outcomes[0]).toEqual({ status: "fulfilled", value: 30 });
    expect(outcomes[1].status).toBe("rejected");
    expect(outcomes[2]).toEqual({ status: "fulfilled", value: 20 });
  });

  it("answers an empty list at once", async () => {
    expect(await settleWithLimit([], 8, async () => 1)).toEqual([]);
  });
});
