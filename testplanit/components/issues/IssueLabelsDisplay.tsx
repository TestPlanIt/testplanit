"use client";

import { AsyncCombobox } from "@/components/ui/async-combobox";
import { Badge, badgeVariants } from "@/components/ui/badge";
import { useLocale, useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { createContext, useCallback, useContext } from "react";
import { trackerLabelStyle } from "~/lib/integrations/trackerLabelStyle";
import { cn } from "~/utils";
import { isDarkTheme } from "~/utils/theme";

const INLINE_LABELS = 3;

/**
 * Colours for labels whose own issue stores none: an issue last synced before
 * colours were kept shows a label in the colour another issue of the list has
 * for it.
 */
export const IssueLabelColorsContext = createContext<Record<string, string>>(
  {}
);

/**
 * An issue's tracker labels in a table cell: the first few as badges, the
 * rest behind a count that opens the searchable list of all of them. A label
 * the tracker colours is drawn in that colour.
 */
export function IssueLabelsDisplay({
  labels,
  colors: ownColors,
}: {
  labels: string[];
  /** Hex colour per label name, as stored on the issue. */
  colors?: Record<string, string>;
}) {
  const { resolvedTheme } = useTheme();
  const darkTheme = isDarkTheme(resolvedTheme);
  const listColors = useContext(IssueLabelColorsContext);
  const colors = { ...listColors, ...ownColors };

  if (labels.length === 0) return null;

  const inline = labels.slice(0, INLINE_LABELS);

  return (
    <span
      className="flex min-w-0 items-center gap-1"
      data-testid="issue-labels"
    >
      {inline.map((label) => (
        <Badge
          key={label}
          variant="outline"
          className="max-w-32 shrink-0 text-xs font-normal"
          style={trackerLabelStyle(colors?.[label], darkTheme)}
          title={label}
        >
          <span className="truncate">{label}</span>
        </Badge>
      ))}
      {labels.length > inline.length && (
        <MoreLabels
          labels={labels}
          hidden={labels.length - inline.length}
          colors={colors}
          darkTheme={darkTheme}
        />
      )}
    </span>
  );
}

/** "+N" badge that opens the searchable list of every label. */
function MoreLabels({
  labels,
  hidden,
  colors,
  darkTheme,
}: {
  labels: string[];
  hidden: number;
  colors?: Record<string, string>;
  darkTheme: boolean;
}) {
  const locale = useLocale();
  const t = useTranslations("common");

  const fetchLabels = useCallback(
    (query: string, page: number, size: number) => {
      const trimmed = query.trim().toLowerCase();
      const filtered = trimmed
        ? labels.filter((label) => label.toLowerCase().includes(trimmed))
        : labels;
      return Promise.resolve({
        results: filtered.slice(page * size, page * size + size),
        total: filtered.length,
      });
    },
    [labels]
  );

  const triggerLabel = `+${hidden.toLocaleString(locale)}`;

  return (
    <AsyncCombobox<string>
      value={null}
      onValueChange={() => {
        // Read-only list; labels are managed in the tracker.
      }}
      fetchOptions={fetchLabels}
      renderOption={(label) => {
        const style = trackerLabelStyle(colors?.[label], darkTheme);
        return style ? (
          <span
            className="inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-xs font-medium"
            style={style}
          >
            <span className="truncate">{label}</span>
          </span>
        ) : (
          <span className="truncate text-sm">{label}</span>
        );
      }}
      getOptionValue={(label) => label}
      placeholder={t("searchLabels")}
      triggerLabel={triggerLabel}
      renderTrigger={() => (
        <button
          type="button"
          aria-label={t("searchLabels")}
          className={cn(
            badgeVariants({ variant: "default" }),
            "shrink-0 text-xs whitespace-nowrap"
          )}
          data-testid="issue-labels-more"
        >
          {triggerLabel}
        </button>
      )}
      dropdownClassName="p-0 min-w-[280px] max-w-[480px]"
      pageSize={10}
      showTotal
    />
  );
}
