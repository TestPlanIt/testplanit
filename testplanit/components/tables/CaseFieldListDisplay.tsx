"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { AsyncCombobox } from "@/components/ui/async-combobox";
import { Badge, badgeVariants } from "@/components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { LayoutList } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "~/utils";

type CaseFieldOption = { id: number; displayName: string };

const CaseFieldName = ({ field }: { field: CaseFieldOption }) => (
  <span className="flex min-w-0 items-center gap-2 text-sm">
    <LayoutList className="h-4 w-4 shrink-0" />
    <span className="truncate">{field.displayName}</span>
  </span>
);

const HOVER_OPEN_DELAY_MS = 200;
const HOVER_CLOSE_DELAY_MS = 100;

interface CaseFieldListProps {
  caseFields: { caseFieldId: number }[];
  usePopover?: boolean;
  /** Open the list when the pointer rests on the badge, not only on click. */
  openOnHover?: boolean;
  /** Badge text for the count; the bare number when omitted. */
  label?: (count: number) => string;
  "data-testid"?: string;
}

export const CaseFieldListDisplay: React.FC<CaseFieldListProps> = ({
  caseFields,
  usePopover = true,
  openOnHover = false,
  label,
  "data-testid": testId,
}) => {
  const locale = useLocale();
  const tCommon = useTranslations("common");
  const [open, setOpen] = useState(false);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearHoverTimeout = () => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
  };

  const setOpenAfter = (next: boolean, delay: number) => {
    clearHoverTimeout();
    hoverTimeoutRef.current = setTimeout(() => setOpen(next), delay);
  };

  useEffect(() => clearHoverTimeout, []);

  const { data: allCaseFields } = useClientQueries(
    schema
  ).caseFields.useFindMany({
    orderBy: { displayName: "asc" },
    where: {
      AND: [
        {
          id: {
            in: (caseFields || []).map((caseField) => caseField.caseFieldId),
          },
        },
        { isDeleted: false },
      ],
    },
    select: { id: true, displayName: true },
  });

  // Local (client-side) option source — the scoped fields are already loaded,
  // so the popover just filters/paginates them without further round-trips.
  const fetchCaseFields = useCallback(
    (query: string, page: number, size: number) => {
      const trimmed = query.trim().toLowerCase();
      const filtered = trimmed
        ? (allCaseFields ?? []).filter((field) =>
            field.displayName.toLowerCase().includes(trimmed)
          )
        : (allCaseFields ?? []);
      return Promise.resolve({
        results: filtered.slice(page * size, page * size + size),
        total: filtered.length,
      });
    },
    [allCaseFields]
  );

  if (!allCaseFields || allCaseFields.length === 0) {
    return null;
  }

  const count = allCaseFields.length;
  const triggerLabel = label ? label(count) : count.toLocaleString(locale);

  if (!usePopover) {
    return (
      <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 sm:grid-cols-3">
        {allCaseFields.map((field) => (
          <CaseFieldName key={field.id} field={field} />
        ))}
      </div>
    );
  }

  // Opening on hover needs a popover this component controls; it lists the
  // fields in the same rows, without the search box.
  if (openOnHover) {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          data-testid={testId}
          onMouseEnter={() => setOpenAfter(true, HOVER_OPEN_DELAY_MS)}
          onMouseLeave={() => setOpenAfter(false, HOVER_CLOSE_DELAY_MS)}
          onClick={(event: React.MouseEvent) => {
            event.preventDefault();
            clearHoverTimeout();
            setOpen(true);
          }}
        >
          <Badge>
            <LayoutList className="me-1 h-4 w-4" />
            {triggerLabel}
          </Badge>
        </PopoverTrigger>
        <PopoverContent
          data-testid={testId ? `${testId}-list` : undefined}
          className="max-w-[520px] min-w-[240px] p-1"
          onWheel={(event) => event.stopPropagation()}
          onOpenAutoFocus={(event: Event) => event.preventDefault()}
          onMouseEnter={clearHoverTimeout}
          onMouseLeave={() => setOpenAfter(false, HOVER_CLOSE_DELAY_MS)}
        >
          <div className="max-h-[calc(100vh-400px)] overflow-auto">
            {allCaseFields.map((field) => (
              <div key={field.id} className="rounded-sm px-2 py-1.5">
                <CaseFieldName field={field} />
              </div>
            ))}
          </div>
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <AsyncCombobox<CaseFieldOption>
      value={null}
      onValueChange={() => {
        // Read-only list; case fields have no detail page.
      }}
      fetchOptions={fetchCaseFields}
      renderOption={(field) => <CaseFieldName field={field} />}
      getOptionValue={(field) => field.id}
      placeholder={tCommon("searchCaseFields")}
      triggerLabel={triggerLabel}
      renderTrigger={() => (
        <button
          type="button"
          aria-label={tCommon("searchCaseFields")}
          data-testid={testId}
          className={cn(
            badgeVariants({ variant: "default" }),
            "gap-1 text-xs whitespace-nowrap"
          )}
        >
          <LayoutList className="h-4 w-4" />
          <span>{triggerLabel}</span>
        </button>
      )}
      dropdownClassName="p-0 min-w-[320px] max-w-[520px]"
      pageSize={10}
      showTotal
    />
  );
};
