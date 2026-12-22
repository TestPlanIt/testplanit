"use client";

import { useTheme } from "next-themes";
import type { CSSProperties } from "react";
import { trackerLabelStyle } from "~/lib/integrations/trackerLabelStyle";
import { cn, type ClassValue } from "~/utils";
import { isDarkTheme } from "~/utils/theme";

/**
 * The inline style that paints something in a tracker label's colour on the
 * current theme, for a chip that is drawn by another component.
 */
export function useTrackerLabelStyle(): (
  color: string | null | undefined
) => CSSProperties | undefined {
  const { resolvedTheme } = useTheme();
  const darkTheme = isDarkTheme(resolvedTheme);
  return (color) => trackerLabelStyle(color, darkTheme);
}

/**
 * One tracker label, in the colour the tracker gives it. A label without a
 * colour shows as a plain outlined pill.
 */
export function TrackerLabelBadge({
  name,
  color,
  className,
}: {
  name: string;
  color?: string | null;
  className?: ClassValue;
}) {
  const styleFor = useTrackerLabelStyle();
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-xs font-medium",
        className
      )}
      style={styleFor(color)}
      title={name}
      data-testid="tracker-label"
    >
      <span className="truncate">{name}</span>
    </span>
  );
}
