"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Filter } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cn } from "~/utils";

/**
 * The row width below which a list's filters collapse: about where four or
 * five of them start to need a third row.
 */
export const COLLAPSE_FILTERS_BELOW_PX = 600;

interface CollapsibleFiltersProps {
  /** Show one Filters button instead of the controls; see `useIsNarrow`. */
  collapsed: boolean;
  /** One entry per control: whether it is set. The button shows the count. */
  active: boolean[];
  /** Wraps the controls while they are not collapsed. Without it they are laid
   *  out by the parent. */
  inlineClassName?: string;
  testIdPrefix: string;
  /** Matches the button's height to a search box that is not the standard one. */
  buttonClassName?: string;
  /** Use "start" where the button begins its row. */
  align?: "start" | "end";
  children: ReactNode;
}

/**
 * A list's filter controls, which open from one button when the list is too
 * narrow to show them beside each other without pushing its rows down.
 *
 * The controls unmount while the popover is closed, so each one has to take
 * its value from the caller. Keep a control with state of its own, such as a
 * date range with its preset, outside.
 */
export function CollapsibleFilters({
  collapsed,
  active,
  inlineClassName,
  testIdPrefix,
  buttonClassName,
  align = "end",
  children,
}: CollapsibleFiltersProps) {
  const t = useTranslations("common.ui.search");

  if (!collapsed) {
    return inlineClassName ? (
      <div className={inlineClassName}>{children}</div>
    ) : (
      <>{children}</>
    );
  }

  const activeCount = active.filter(Boolean).length;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className={cn("shrink-0 gap-1 px-2 text-xs", buttonClassName)}
          data-testid={`${testIdPrefix}-filters-button`}
        >
          <Filter className="h-3.5 w-3.5" />
          {t("filters")}
          {activeCount > 0 && (
            <Badge
              className="h-4 min-w-4 justify-center px-1 text-[10px]"
              data-testid={`${testIdPrefix}-filters-count`}
            >
              {activeCount}
            </Badge>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        // The controls carry widths meant for a row. `data-keep-width` marks a
        // trigger that shares its line with another one.
        className={cn(
          "flex max-h-(--radix-popover-content-available-height) w-72 flex-col gap-2 overflow-y-auto p-3",
          "*:w-full [&_[role=combobox]:not([data-keep-width])]:w-full [&_[role=combobox]:not([data-keep-width])]:max-w-none"
        )}
        data-testid={`${testIdPrefix}-filters-popover`}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
