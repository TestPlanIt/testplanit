"use client";

import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** A run of row indices to render. `end` is exclusive. */
export interface RowWindowSegment {
  start: number;
  end: number;
}

export interface ViewportRowWindow {
  /** Row index ranges to render, ascending and never overlapping. */
  segments: RowWindowSegment[];
  /**
   * Height in px of the unrendered rows before each segment; one extra entry
   * at the end holds the height of the rows after the last segment.
   */
  gaps: number[];
  /** Rows between the last one near the viewport and the end of the list. */
  rowsToEnd: number;
}

/** Rows rendered before the first measurement, when no layout exists yet. */
const INITIAL_ROWS = 40;

/**
 * Offsets of every row's top edge, plus the list's total height as the last
 * entry. A measured row uses its own height; the rest use `estimate`.
 */
export function buildRowOffsets(
  rowKeys: readonly string[],
  heights: ReadonlyMap<string, number>,
  estimate: number
): Float64Array {
  const offsets = new Float64Array(rowKeys.length + 1);
  let total = 0;
  for (let i = 0; i < rowKeys.length; i++) {
    offsets[i] = total;
    total += heights.get(rowKeys[i]) ?? estimate;
  }
  offsets[rowKeys.length] = total;
  return offsets;
}

/** First index whose bottom edge lies below `y`. */
function firstRowEndingAfter(offsets: Float64Array, y: number): number {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (offsets[mid + 1] > y) high = mid;
    else low = mid + 1;
  }
  return low;
}

/** First index whose top edge lies at or past `y`; the row count if none. */
function firstRowStartingAtOrAfter(offsets: Float64Array, y: number): number {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (offsets[mid] >= y) high = mid;
    else low = mid + 1;
  }
  return low;
}

/**
 * The rows that intersect `[viewTop, viewBottom]`, both measured from the
 * list's own top edge, as a half-open index range.
 */
export function rowsInView(
  offsets: Float64Array,
  viewTop: number,
  viewBottom: number
): RowWindowSegment {
  const count = offsets.length - 1;
  if (count <= 0 || viewBottom <= 0 || viewTop >= offsets[count]) {
    // Nothing of the list is on screen. Keep one row mounted at the nearer
    // end so the list never renders empty.
    if (count <= 0) return { start: 0, end: 0 };
    return viewBottom <= 0
      ? { start: 0, end: 1 }
      : { start: count - 1, end: count };
  }
  const start = firstRowEndingAfter(offsets, Math.max(viewTop, 0));
  const end = firstRowStartingAtOrAfter(offsets, viewBottom);
  return { start, end: Math.max(end, start + 1) };
}

/**
 * Merge the viewport range with the rows that must stay mounted into
 * ascending, non-overlapping segments.
 */
export function mergeRowSegments(
  range: RowWindowSegment,
  pinned: readonly number[],
  count: number
): RowWindowSegment[] {
  const parts: RowWindowSegment[] = [];
  if (range.end > range.start) parts.push({ ...range });
  for (const index of pinned) {
    if (index >= 0 && index < count) {
      parts.push({ start: index, end: index + 1 });
    }
  }
  parts.sort((a, b) => a.start - b.start);
  const merged: RowWindowSegment[] = [];
  for (const part of parts) {
    const last = merged[merged.length - 1];
    if (last && part.start <= last.end) {
      last.end = Math.max(last.end, part.end);
    } else {
      merged.push({ ...part });
    }
  }
  return merged;
}

/** Heights of the unrendered runs around `segments`. */
export function rowSegmentGaps(
  segments: readonly RowWindowSegment[],
  offsets: Float64Array
): number[] {
  const count = offsets.length - 1;
  const gaps: number[] = [];
  let previousEnd = 0;
  for (const segment of segments) {
    gaps.push(offsets[segment.start] - offsets[previousEnd]);
    previousEnd = segment.end;
  }
  gaps.push(offsets[count] - offsets[previousEnd]);
  return gaps;
}

export interface UseViewportRowWindowOptions {
  enabled: boolean;
  /** A stable key per row, in render order. */
  rowKeys: readonly string[];
  /** The element whose children are the rows (a `<tbody>`). */
  bodyRef: RefObject<HTMLElement | null>;
  /** Height assumed for a row that has not been measured yet. */
  estimateRowHeight?: number;
  /** How far past the viewport, in px, rows stay rendered. */
  overscanPx?: number;
  /** Rows kept mounted wherever the viewport is. */
  pinnedIndices?: readonly number[];
}

/**
 * Renders only the rows of a long list that are near the viewport, for a list
 * that lives in normal document flow (a real `<table>`), whichever ancestor
 * happens to scroll it.
 *
 * The range comes from the body's position on screen, so nothing here needs to
 * know the scroll container: the page, a dialog and a resizable panel all work.
 * Scroll events do not bubble, but they can be captured on the way down, which
 * is how one listener hears every ancestor.
 *
 * The caller renders `segments` and puts a spacer of `gaps[i]` px before
 * segment `i`, and one of `gaps[segments.length]` px after the last. Each
 * rendered row must carry `data-row-index` so its height can be measured.
 */
export function useViewportRowWindow({
  enabled,
  rowKeys,
  bodyRef,
  estimateRowHeight = 41,
  overscanPx = 600,
  pinnedIndices,
}: UseViewportRowWindowOptions): ViewportRowWindow {
  const count = rowKeys.length;
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(
    () => new Map()
  );
  const [range, setRange] = useState<RowWindowSegment>(() => ({
    start: 0,
    end: Math.min(count, INITIAL_ROWS),
  }));

  const estimate = useMemo(() => {
    if (heights.size === 0) return estimateRowHeight;
    let total = 0;
    for (const height of heights.values()) total += height;
    return total / heights.size;
  }, [estimateRowHeight, heights]);

  const offsets = useMemo(
    () => buildRowOffsets(rowKeys, heights, estimate),
    [rowKeys, heights, estimate]
  );
  const offsetsRef = useRef(offsets);
  const rangeRef = useRef(range);
  useIsomorphicLayoutEffect(() => {
    offsetsRef.current = offsets;
    rangeRef.current = range;
  });

  const recompute = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    const currentOffsets = offsetsRef.current;
    const rowCount = currentOffsets.length - 1;
    const viewTop = -body.getBoundingClientRect().top;
    const viewBottom = viewTop + window.innerHeight;
    const current = rangeRef.current;
    // The rendered range is kept while it still covers the viewport with half
    // the overscan to spare, so scrolling re-renders every few rows, not on
    // every frame.
    const needed = rowsInView(
      currentOffsets,
      viewTop - overscanPx / 2,
      viewBottom + overscanPx / 2
    );
    if (
      current.end <= rowCount &&
      current.start <= needed.start &&
      current.end >= needed.end
    ) {
      return;
    }
    const next = rowsInView(
      currentOffsets,
      viewTop - overscanPx,
      viewBottom + overscanPx
    );
    if (next.start !== current.start || next.end !== current.end) {
      rangeRef.current = next;
      setRange(next);
    }
  }, [bodyRef, overscanPx]);

  // Measure what is on screen after every commit. A row keeps its measured
  // height for as long as its key lives, so a list that has been scrolled
  // through positions its rows exactly.
  useIsomorphicLayoutEffect(() => {
    if (!enabled) return;
    const body = bodyRef.current;
    if (!body) return;
    const measured: Array<[string, number]> = [];
    for (const child of Array.from(body.children)) {
      const raw = (child as HTMLElement).dataset?.rowIndex;
      if (raw === undefined) continue;
      const key = rowKeys[Number(raw)];
      if (key === undefined) continue;
      const height = child.getBoundingClientRect().height;
      if (height <= 0) continue;
      const known = heights.get(key);
      if (known === undefined || Math.abs(known - height) > 0.5) {
        measured.push([key, height]);
      }
    }
    if (measured.length === 0) return;
    setHeights((previous) => {
      const next = new Map(previous);
      for (const [key, height] of measured) next.set(key, height);
      // Heights of rows that are gone would skew the estimate and pile up.
      if (next.size > rowKeys.length * 2 + 100) {
        const live = new Set(rowKeys);
        for (const key of Array.from(next.keys())) {
          if (!live.has(key)) next.delete(key);
        }
      }
      return next;
    });
  });

  useIsomorphicLayoutEffect(() => {
    if (!enabled) return;
    recompute();
  }, [enabled, recompute, offsets]);

  useEffect(() => {
    if (!enabled) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        recompute();
      });
    };
    window.addEventListener("scroll", schedule, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", schedule, { passive: true });
    // Content above the list can change height with no scroll at all.
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(schedule)
        : null;
    observer?.observe(document.body);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
    };
  }, [enabled, recompute]);

  return useMemo(() => {
    if (!enabled) {
      return {
        segments: count > 0 ? [{ start: 0, end: count }] : [],
        gaps: count > 0 ? [0, 0] : [0],
        rowsToEnd: 0,
      };
    }
    const clamped: RowWindowSegment = {
      start: Math.min(range.start, Math.max(count - 1, 0)),
      end: Math.min(range.end, count),
    };
    const segments = mergeRowSegments(clamped, pinnedIndices ?? [], count);
    return {
      segments,
      gaps: rowSegmentGaps(segments, offsets),
      rowsToEnd: count - clamped.end,
    };
  }, [enabled, count, range, pinnedIndices, offsets]);
}
