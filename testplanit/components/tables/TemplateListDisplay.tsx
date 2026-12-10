"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { TemplateNameDisplay } from "@/components/TemplateNameDisplay";
import { AsyncCombobox } from "@/components/ui/async-combobox";
import { badgeVariants } from "@/components/ui/badge";
import { LayoutTemplate } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import React, { useCallback } from "react";
import { cn } from "~/utils";

interface TemplateListProps {
  templates: { templateId: number; templateName: string }[];
  usePopover?: boolean;
}

type TemplateOption = { id: number; templateName: string };

export const TemplateListDisplay: React.FC<TemplateListProps> = ({
  templates,
  usePopover = true,
}) => {
  const locale = useLocale();
  const tCommon = useTranslations("common");

  const { data: allTemplates } = useClientQueries(schema).templates.useFindMany(
    {
      orderBy: { templateName: "asc" },
      where: {
        AND: [
          {
            id: {
              in: (templates || []).map((template) => template.templateId),
            },
          },
          { isDeleted: false },
        ],
      },
      select: { id: true, templateName: true },
    }
  );

  // Local (client-side) option source — the scoped templates are already
  // loaded, so the popover just filters/paginates them without further round-trips.
  const fetchTemplates = useCallback(
    (query: string, page: number, size: number) => {
      const trimmed = query.trim().toLowerCase();
      const filtered = trimmed
        ? (allTemplates ?? []).filter((template) =>
            template.templateName.toLowerCase().includes(trimmed)
          )
        : (allTemplates ?? []);
      return Promise.resolve({
        results: filtered.slice(page * size, page * size + size),
        total: filtered.length,
      });
    },
    [allTemplates]
  );

  if (!allTemplates || allTemplates.length === 0) {
    return null;
  }

  if (!usePopover) {
    return (
      <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 sm:grid-cols-3">
        {allTemplates.map((template) => (
          <TemplateNameDisplay
            key={template.id}
            name={template.templateName}
            size="sm"
          />
        ))}
      </div>
    );
  }

  const triggerLabel = allTemplates.length.toLocaleString(locale);

  return (
    <AsyncCombobox<TemplateOption>
      value={null}
      onValueChange={() => {
        // Read-only list; templates have no detail page.
      }}
      fetchOptions={fetchTemplates}
      renderOption={(template) => (
        <TemplateNameDisplay name={template.templateName} size="sm" />
      )}
      getOptionValue={(template) => template.id}
      placeholder={tCommon("searchTemplates")}
      triggerLabel={triggerLabel}
      renderTrigger={() => (
        <button
          type="button"
          aria-label={tCommon("searchTemplates")}
          className={cn(
            badgeVariants({ variant: "default" }),
            "gap-1 text-xs whitespace-nowrap"
          )}
        >
          <LayoutTemplate className="h-4 w-4" />
          <span>{triggerLabel}</span>
        </button>
      )}
      dropdownClassName="p-0 min-w-[320px] max-w-[520px]"
      pageSize={10}
      showTotal
    />
  );
};
