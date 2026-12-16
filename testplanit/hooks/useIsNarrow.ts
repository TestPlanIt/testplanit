import { useCallback, useRef, useState } from "react";

/**
 * Extra width an element needs before it stops counting as narrow. A layout
 * that switches on this answer can add or remove a scrollbar, which changes
 * the width again; without the slack the two layouts could alternate.
 */
const WIDEN_SLACK_PX = 24;

/**
 * Whether an element is rendered narrower than `belowPx`. Measures the element
 * and not the window, because docked panels and the project navigation give the
 * same list very different widths. Attach the returned callback ref to it.
 */
export function useIsNarrow<T extends HTMLElement = HTMLDivElement>(
  belowPx: number
): [(node: T | null) => void, boolean] {
  const [isNarrow, setIsNarrow] = useState(false);
  const observerRef = useRef<ResizeObserver | null>(null);

  const ref = useCallback(
    (node: T | null) => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      if (!node || typeof ResizeObserver === "undefined") return;
      const measure = () => {
        const width = node.offsetWidth;
        // 0 is a collapsed pane or one not laid out yet; keep the last answer.
        if (width <= 0) return;
        setIsNarrow((narrow) =>
          narrow ? width < belowPx + WIDEN_SLACK_PX : width < belowPx
        );
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      observerRef.current = observer;
    },
    [belowPx]
  );

  return [ref, isNarrow];
}
