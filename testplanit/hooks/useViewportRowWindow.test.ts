import { describe, expect, it } from "vitest";
import {
  buildRowOffsets,
  mergeRowSegments,
  rowSegmentGaps,
  rowsInView,
} from "./useViewportRowWindow";

const keys = (count: number) =>
  Array.from({ length: count }, (_, index) => `row-${index}`);

describe("buildRowOffsets", () => {
  it("uses the estimate for unmeasured rows and the measured height for the rest", () => {
    const offsets = buildRowOffsets(keys(4), new Map([["row-1", 100]]), 40);

    expect(Array.from(offsets)).toEqual([0, 40, 140, 180, 220]);
  });

  it("is a single zero for an empty list", () => {
    expect(Array.from(buildRowOffsets([], new Map(), 40))).toEqual([0]);
  });
});

describe("rowsInView", () => {
  const offsets = buildRowOffsets(keys(100), new Map(), 40);

  it("returns the rows that intersect the viewport", () => {
    // 400..800 px covers rows 10 to 19; row 20 starts exactly at the bottom.
    expect(rowsInView(offsets, 400, 800)).toEqual({ start: 10, end: 20 });
  });

  it("includes a row the viewport only partly shows", () => {
    expect(rowsInView(offsets, 410, 790)).toEqual({ start: 10, end: 20 });
    expect(rowsInView(offsets, 399, 801)).toEqual({ start: 9, end: 21 });
  });

  it("clamps a viewport that starts above the list", () => {
    expect(rowsInView(offsets, -500, 120)).toEqual({ start: 0, end: 3 });
  });

  it("clamps a viewport that runs past the end of the list", () => {
    expect(rowsInView(offsets, 3900, 9000)).toEqual({ start: 97, end: 100 });
  });

  it("keeps the first row when the list is wholly below the viewport", () => {
    expect(rowsInView(offsets, -2000, -1000)).toEqual({ start: 0, end: 1 });
  });

  it("keeps the last row when the list is wholly above the viewport", () => {
    expect(rowsInView(offsets, 5000, 6000)).toEqual({ start: 99, end: 100 });
  });

  it("returns nothing for an empty list", () => {
    expect(rowsInView(buildRowOffsets([], new Map(), 40), 0, 800)).toEqual({
      start: 0,
      end: 0,
    });
  });
});

describe("mergeRowSegments", () => {
  it("returns the range alone when nothing is pinned", () => {
    expect(mergeRowSegments({ start: 10, end: 20 }, [], 100)).toEqual([
      { start: 10, end: 20 },
    ]);
  });

  it("adds a pinned row outside the range as its own segment, in order", () => {
    expect(mergeRowSegments({ start: 10, end: 20 }, [50, 3], 100)).toEqual([
      { start: 3, end: 4 },
      { start: 10, end: 20 },
      { start: 50, end: 51 },
    ]);
  });

  it("absorbs a pinned row inside or next to the range", () => {
    expect(mergeRowSegments({ start: 10, end: 20 }, [15, 20, 9], 100)).toEqual([
      { start: 9, end: 21 },
    ]);
  });

  it("ignores a pinned index outside the list", () => {
    expect(mergeRowSegments({ start: 0, end: 5 }, [-1, 100], 100)).toEqual([
      { start: 0, end: 5 },
    ]);
  });
});

describe("rowSegmentGaps", () => {
  const offsets = buildRowOffsets(keys(100), new Map(), 40);

  it("sizes the gap before each segment and the one after the last", () => {
    const segments = [
      { start: 3, end: 4 },
      { start: 10, end: 20 },
    ];

    // 3 rows before, 6 rows between, 80 rows after.
    expect(rowSegmentGaps(segments, offsets)).toEqual([120, 240, 3200]);
  });

  it("has no gaps when the whole list is rendered", () => {
    expect(rowSegmentGaps([{ start: 0, end: 100 }], offsets)).toEqual([0, 0]);
  });

  it("adds up to the list's full height with the rendered rows", () => {
    const segments = [{ start: 40, end: 60 }];
    const gaps = rowSegmentGaps(segments, offsets);

    expect(gaps[0] + 20 * 40 + gaps[1]).toBe(offsets[100]);
  });
});
