import React from "react";
import { Badge } from "@/components/ui/badge";
import { cn, type ClassValue } from "~/utils";
import {
  contrastingTextColor,
  statusSurfaceVars,
} from "~/utils/contrastingTextColor";

interface StatusDisplayProps {
  name: string;
  color?: string;
  /**
   * "dot" renders the coloured dot beside plain text; "filled" renders a
   * Badge painted with the status colour. Every filled status badge must go
   * through this variant so the text colour is always the computed
   * black/white pick — hand-rolled pills drifted (white text hardcoded on
   * one surface, computed on another) and the same status showed different
   * text colours on different screens.
   */
  variant?: "dot" | "filled";
  /**
   * Draws the status as nothing recorded yet: an outline with no fill. For a
   * run case that is Pending, so it cannot be mistaken for a recorded status
   * of a similar grey (Untested). `color` is ignored.
   */
  unfilled?: boolean;
  dotClassName?: ClassValue;
  nameClassName?: ClassValue;
  className?: ClassValue;
}

/** A Pending segment of a status bar: an outline with no status colour. */
export const PENDING_SEGMENT_CLASS =
  "border border-dashed border-muted-foreground/60";

interface StatusDotProps {
  color?: string;
  /** Same meaning as on StatusDisplay: a dashed ring with no fill. */
  unfilled?: boolean;
  className?: ClassValue;
}

export const StatusDot: React.FC<StatusDotProps> = ({
  color = "#B1B2B3",
  unfilled = false,
  className = "w-3 h-3 rounded-full",
}) => (
  <div
    className={cn(
      className,
      unfilled && "border border-dashed border-muted-foreground"
    )}
    data-status-unfilled={unfilled ? "" : undefined}
    style={unfilled ? undefined : { backgroundColor: color }}
  />
);

const StatusDisplay: React.FC<StatusDisplayProps> = ({
  name,
  color = "#B1B2B3",
  variant = "dot",
  unfilled = false,
  dotClassName = "w-3 h-3 rounded-full",
  nameClassName = "",
  className,
}) => {
  if (unfilled && variant === "filled") {
    return (
      <Badge
        variant="outline"
        data-status-unfilled
        className={cn("border-dashed text-muted-foreground", className)}
      >
        {name}
      </Badge>
    );
  }

  if (variant === "filled") {
    return (
      <Badge
        data-status-surface
        className={cn(className)}
        style={{
          ...statusSurfaceVars(color),
          backgroundColor: color,
          color: contrastingTextColor(color),
        }}
      >
        {name}
      </Badge>
    );
  }

  return (
    <div
      className={cn(
        className ?? "flex items-center space-x-1 whitespace-nowrap"
      )}
    >
      <StatusDot color={color} unfilled={unfilled} className={dotClassName} />
      <div className={cn(nameClassName)}>{name}</div>
    </div>
  );
};

export default StatusDisplay;
