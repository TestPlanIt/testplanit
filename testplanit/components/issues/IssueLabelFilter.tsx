"use client";

import { MultiAsyncCombobox } from "@/components/ui/multi-async-combobox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTranslations } from "next-intl";
import {
  TrackerLabelBadge,
  useTrackerLabelStyle,
} from "@/components/issues/TrackerLabelBadge";
import { useMemo } from "react";
import type { AsyncOptionsFetcher } from "~/hooks/useAsyncComboboxOptions";
import type { IssueLabelMatch } from "~/lib/issues/issueLabels";
import { cn } from "~/utils";

/**
 * Multi-select tracker label filter of the issue lists, with the choice of
 * how several labels combine. No selection means "no filter".
 *
 * Renders nothing when there is no label to offer. Once a label is selected,
 * an "All of" / "Any of" picker opens the control, inside the same border,
 * so the selection reads as a phrase: any of bug, backend.
 */
export function IssueLabelFilter({
  labels,
  colors,
  selected,
  onChange,
  match,
  onMatchChange,
  compact = false,
  testIdPrefix = "issues",
}: {
  labels: string[];
  /** Hex colour per label name, as the tracker gives it. */
  colors?: Record<string, string>;
  selected: string[];
  onChange: (next: string[]) => void;
  match: IssueLabelMatch;
  onMatchChange: (next: IssueLabelMatch) => void;
  /** One line of labels is as tall as a standard select, for filter rows built from those. */
  compact?: boolean;
  testIdPrefix?: string;
}) {
  const t = useTranslations("common");
  const labelStyle = useTrackerLabelStyle();

  const fetchOptions = useMemo<AsyncOptionsFetcher<string>>(
    () => async (query, page, pageSize) => {
      const lower = query.toLowerCase();
      const filtered = lower
        ? labels.filter((label) => label.toLowerCase().includes(lower))
        : labels;
      const start = page * pageSize;
      return {
        results: filtered.slice(start, start + pageSize),
        total: filtered.length,
      };
    },
    [labels]
  );

  if (labels.length === 0 && selected.length === 0) return null;

  return (
    <div
      className="flex items-stretch rounded-md border border-input shadow-xs"
      data-testid={`${testIdPrefix}-label-filter`}
    >
      {selected.length > 0 && (
        <Select
          value={match}
          onValueChange={(next) => {
            if (next === "all" || next === "any") onMatchChange(next);
          }}
        >
          <SelectTrigger
            aria-label={t("filters.labelMatch")}
            className="h-auto w-auto shrink-0 gap-1.5 rounded-s-[calc(var(--radius-md)-1px)] rounded-e-none border-0 border-e border-input bg-muted/40 px-3 text-xs shadow-none"
            data-keep-width
            data-testid={`${testIdPrefix}-label-match`}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all" title={t("filters.labelsAllOfHelp")}>
              {t("filters.labelsAllOf")}
            </SelectItem>
            <SelectItem value="any" title={t("filters.labelsAnyOfHelp")}>
              {t("filters.labelsAnyOf")}
            </SelectItem>
          </SelectContent>
        </Select>
      )}
      <MultiAsyncCombobox<string>
        value={selected}
        onValueChange={onChange}
        fetchOptions={fetchOptions}
        getOptionValue={(label) => label}
        getOptionLabel={(label) => label}
        renderOption={(label) => (
          <TrackerLabelBadge name={label} color={colors?.[label]} />
        )}
        renderSelectedOption={(label) => label}
        getSelectedOptionStyle={(label) => labelStyle(colors?.[label])}
        placeholder={t("filters.allLabels")}
        ariaLabel={t("fields.labels")}
        className={cn(
          "w-auto max-w-72 min-w-40 border-0 bg-transparent shadow-none",
          compact ? "min-h-[34px] py-0" : "py-[7px]"
        )}
        dropdownClassName="p-0 min-w-[240px] max-w-[400px]"
      />
    </div>
  );
}
