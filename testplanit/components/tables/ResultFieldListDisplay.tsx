"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { AsyncCombobox } from "@/components/ui/async-combobox";
import { badgeVariants } from "@/components/ui/badge";
import { SquareCheck } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import React, { useCallback } from "react";
import { cn } from "~/utils";

interface ResultFieldListProps {
  resultFields: { resultFieldId: number }[];
  usePopover?: boolean;
}

type ResultFieldOption = { id: number; displayName: string };

const ResultFieldName = ({ field }: { field: ResultFieldOption }) => (
  <span className="flex min-w-0 items-center gap-2 text-sm">
    <SquareCheck className="h-4 w-4 shrink-0" />
    <span className="truncate">{field.displayName}</span>
  </span>
);

export const ResultFieldListDisplay: React.FC<ResultFieldListProps> = ({
  resultFields,
  usePopover = true,
}) => {
  const locale = useLocale();
  const tCommon = useTranslations("common");

  const { data: allResultFields } = useClientQueries(
    schema
  ).resultFields.useFindMany({
    orderBy: { displayName: "asc" },
    where: {
      AND: [
        {
          id: {
            in: (resultFields || []).map(
              (resultField) => resultField.resultFieldId
            ),
          },
          isDeleted: false,
        },
      ],
    },
    select: { id: true, displayName: true },
  });

  // Local (client-side) option source — the scoped fields are already loaded,
  // so the popover just filters/paginates them without further round-trips.
  const fetchResultFields = useCallback(
    (query: string, page: number, size: number) => {
      const trimmed = query.trim().toLowerCase();
      const filtered = trimmed
        ? (allResultFields ?? []).filter((field) =>
            field.displayName.toLowerCase().includes(trimmed)
          )
        : (allResultFields ?? []);
      return Promise.resolve({
        results: filtered.slice(page * size, page * size + size),
        total: filtered.length,
      });
    },
    [allResultFields]
  );

  if (!allResultFields || allResultFields.length === 0) {
    return null;
  }

  if (!usePopover) {
    return (
      <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 sm:grid-cols-3">
        {allResultFields.map((field) => (
          <ResultFieldName key={field.id} field={field} />
        ))}
      </div>
    );
  }

  const triggerLabel = allResultFields.length.toLocaleString(locale);

  return (
    <AsyncCombobox<ResultFieldOption>
      value={null}
      onValueChange={() => {
        // Read-only list; result fields have no detail page.
      }}
      fetchOptions={fetchResultFields}
      renderOption={(field) => <ResultFieldName field={field} />}
      getOptionValue={(field) => field.id}
      placeholder={tCommon("searchResultFields")}
      triggerLabel={triggerLabel}
      renderTrigger={() => (
        <button
          type="button"
          aria-label={tCommon("searchResultFields")}
          className={cn(
            badgeVariants({ variant: "default" }),
            "gap-1 text-xs whitespace-nowrap"
          )}
        >
          <SquareCheck className="h-4 w-4" />
          <span>{triggerLabel}</span>
        </button>
      )}
      dropdownClassName="p-0 min-w-[320px] max-w-[520px]"
      pageSize={10}
      showTotal
    />
  );
};
