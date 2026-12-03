"use client";

import DynamicIcon from "@/components/DynamicIcon";
import { StatusDot } from "@/components/StatusDisplay";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import {
  isFilterValueLimitReached,
  MAX_VALUES_PER_PREDICATE,
} from "~/lib/schemas/repositoryFilterPredicates";
import { IconName } from "~/types/globals";
import { cn } from "~/utils";
import type { FilterValueOption } from "./valueOptions";

// Above this many options a search input appears (same threshold as the
// ViewSelector's FilterOptionList switch to a searchable list).
const SEARCHABLE_OPTION_THRESHOLD = 10;

export interface FilterValueListProps {
  options: FilterValueOption[];
  selectedValues: ReadonlyArray<string | number>;
  onToggle: (id: string | number) => void;
  renderOptionLabel?: (option: FilterValueOption) => ReactNode;
  /**
   * True while option counts don't reflect the active predicates (the
   * previous predicate set's counts are shown during a refetch) — counts
   * render muted with an explanatory tooltip.
   */
  countsMuted?: boolean;
}

/**
 * Inline searchable value list for the chip editor. Command primitives are
 * used directly (not MultiAsyncCombobox, which renders its own Popover
 * trigger and would nest a popover inside the chip editor popover).
 */
export function FilterValueList({
  options,
  selectedValues,
  onToggle,
  renderOptionLabel,
  countsMuted,
}: FilterValueListProps) {
  const t = useTranslations();
  // At the hard cap, further values would be truncated at parse — stop the
  // click instead of accepting an edit the URL will silently drop.
  const valueLimitReached = isFilterValueLimitReached(selectedValues.length);

  const renderLabel = (option: FilterValueOption) =>
    renderOptionLabel ? (
      renderOptionLabel(option)
    ) : (
      <>
        {option.color ? (
          <StatusDot
            color={option.color.value}
            unfilled={option.unfilled}
            className="h-3 w-3 shrink-0 rounded-full"
          />
        ) : option.icon ? (
          <DynamicIcon
            name={option.icon.name as IconName}
            className="h-4 w-4 shrink-0"
            color={option.iconColor?.value}
          />
        ) : null}
        <span className="truncate">{option.name}</span>
      </>
    );

  const renderCount = (option: FilterValueOption) => {
    if (option.count === undefined) return null;
    const count = (
      <span
        className={cn(
          "ms-2 shrink-0 text-xs whitespace-nowrap text-muted-foreground",
          countsMuted && "opacity-50"
        )}
      >
        {option.count}
      </span>
    );
    if (!countsMuted) return count;
    return (
      <Tooltip>
        <TooltipTrigger asChild>{count}</TooltipTrigger>
        <TooltipContent>
          {t("repository.filterBar.countsUpdating")}
        </TooltipContent>
      </Tooltip>
    );
  };

  return (
    <Command className="bg-transparent">
      {options.length > SEARCHABLE_OPTION_THRESHOLD && (
        <CommandInput
          data-testid="filter-value-search"
          placeholder={t("common.search")}
          className="h-8 text-xs"
        />
      )}
      <CommandList>
        <CommandEmpty>{t("common.ui.search.noResultsFound")}</CommandEmpty>
        <CommandGroup>
          {options.map((option) => {
            const selected = selectedValues.includes(option.id);
            const blocked = valueLimitReached && !selected;
            return (
              <CommandItem
                key={option.id}
                value={`${option.name} ${option.id}`}
                onSelect={() => {
                  if (blocked) return;
                  onToggle(option.id);
                }}
                disabled={blocked}
                data-testid={`filter-value-option-${option.id}`}
                data-checked={selected ? "true" : undefined}
                className={cn(!blocked && "cursor-pointer")}
              >
                <Check
                  className={cn(
                    "h-4 w-4 shrink-0",
                    selected ? "opacity-100" : "opacity-0"
                  )}
                />
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {renderLabel(option)}
                </div>
                {renderCount(option)}
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
      {valueLimitReached && (
        <p
          className="border-t px-2 py-1.5 text-xs text-muted-foreground"
          data-testid="filter-value-limit"
        >
          {t("repository.filterBar.valueLimitReached", {
            count: MAX_VALUES_PER_PREDICATE,
          })}
        </p>
      )}
    </Command>
  );
}
