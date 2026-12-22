"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { AsyncCombobox } from "@/components/ui/async-combobox";
import { badgeVariants } from "@/components/ui/badge";
import type { FieldIcon, MilestoneTypes } from "~/zenstack/models";
import { Milestone } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import React, { useCallback } from "react";
import { IconName } from "~/types/globals";
import { cn } from "~/utils";
import DynamicIcon from "../DynamicIcon";

interface MilestoneTypeListProps {
  milestoneTypes: { milestoneTypeId: number }[];
}

export interface ExtendedMilestoneTypes extends MilestoneTypes {
  icon?: FieldIcon | null;
}

export const MilestoneTypeListDisplay: React.FC<MilestoneTypeListProps> = ({
  milestoneTypes,
}) => {
  const locale = useLocale();
  const tCommon = useTranslations("common");

  const { data: allMilestoneTypes } = useClientQueries(
    schema
  ).milestoneTypes.useFindMany({
    orderBy: { name: "asc" },
    where: {
      AND: [
        {
          id: {
            in: (milestoneTypes ?? []).map(
              (milestoneType) => milestoneType.milestoneTypeId
            ),
          },
        },
        {
          isDeleted: false,
        },
      ],
    },
    include: { icon: true },
  });

  // Local (client-side) option source — the scoped types are already loaded,
  // so the popover just filters/paginates them without further round-trips.
  const fetchMilestoneTypes = useCallback(
    (query: string, page: number, size: number) => {
      const all = (allMilestoneTypes ?? []) as ExtendedMilestoneTypes[];
      const trimmed = query.trim().toLowerCase();
      const filtered = trimmed
        ? all.filter((type) => type.name.toLowerCase().includes(trimmed))
        : all;
      return Promise.resolve({
        results: filtered.slice(page * size, page * size + size),
        total: filtered.length,
      });
    },
    [allMilestoneTypes]
  );

  if (!allMilestoneTypes || allMilestoneTypes.length === 0) {
    return null;
  }

  const triggerLabel = allMilestoneTypes.length.toLocaleString(locale);

  return (
    <AsyncCombobox<ExtendedMilestoneTypes>
      value={null}
      onValueChange={() => {
        // Read-only list; milestone types have no detail page.
      }}
      fetchOptions={fetchMilestoneTypes}
      renderOption={(milestoneType) => (
        <span className="flex min-w-0 items-center gap-2 text-sm">
          <DynamicIcon
            className="h-4 w-4 shrink-0"
            name={milestoneType.icon?.name as IconName}
          />
          <span className="truncate">{milestoneType.name}</span>
        </span>
      )}
      getOptionValue={(milestoneType) => milestoneType.id}
      placeholder={tCommon("searchMilestoneTypes")}
      triggerLabel={triggerLabel}
      renderTrigger={() => (
        <button
          type="button"
          aria-label={tCommon("searchMilestoneTypes")}
          className={cn(
            badgeVariants({ variant: "default" }),
            "gap-1 text-xs whitespace-nowrap"
          )}
        >
          <Milestone className="h-4 w-4" />
          <span>{triggerLabel}</span>
        </button>
      )}
      dropdownClassName="p-0 min-w-[320px] max-w-[520px]"
      pageSize={10}
      showTotal
    />
  );
};
