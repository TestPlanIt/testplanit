import { describe, expect, it } from "vitest";

import { actionsColumnSize } from "./tableStyles";

describe("actionsColumnSize", () => {
  it("fits one compact icon button inside the cell padding", () => {
    expect(actionsColumnSize(1)).toBe(32 + 24);
  });

  it("adds a gap between each pair of buttons", () => {
    expect(actionsColumnSize(2)).toBe(2 * 32 + 4 + 24);
    expect(actionsColumnSize(4)).toBe(4 * 32 + 3 * 4 + 24);
  });

  it("sizes for wider buttons when their width is given", () => {
    expect(actionsColumnSize(3, 36)).toBe(3 * 36 + 2 * 4 + 24);
  });
});
