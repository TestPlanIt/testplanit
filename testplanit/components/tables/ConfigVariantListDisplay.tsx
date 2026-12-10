"use client";

import { AsyncCombobox } from "@/components/ui/async-combobox";
import { badgeVariants } from "@/components/ui/badge";
import { CircleCheckBig, CircleSlash2, Component } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import React, { useCallback } from "react";
import { cn } from "~/utils";

type ConfigVariantOption = { id?: number; name: string; isEnabled: boolean };

interface ConfigVariantListProps {
  variants: ConfigVariantOption[];
}

/** Count badge + searchable list of a configuration category's variants. */
export const ConfigVariantListDisplay: React.FC<ConfigVariantListProps> = ({
  variants,
}) => {
  const locale = useLocale();
  const tCommon = useTranslations("common");

  // Local (client-side) option source — the category's variants are already
  // loaded, so the popover just filters/paginates them.
  const fetchVariants = useCallback(
    (query: string, page: number, size: number) => {
      const trimmed = query.trim().toLowerCase();
      const filtered = trimmed
        ? variants.filter((variant) =>
            variant.name.toLowerCase().includes(trimmed)
          )
        : variants;
      return Promise.resolve({
        results: filtered.slice(page * size, page * size + size),
        total: filtered.length,
      });
    },
    [variants]
  );

  if (!variants || variants.length === 0) {
    return null;
  }

  const triggerLabel = variants.length.toLocaleString(locale);

  return (
    <AsyncCombobox<ConfigVariantOption>
      value={null}
      onValueChange={() => {
        // Read-only list; a variant is edited from its own row.
      }}
      fetchOptions={fetchVariants}
      renderOption={(variant) => (
        <span className="flex min-w-0 items-center gap-2 text-sm">
          {variant.isEnabled ? (
            <CircleCheckBig className="h-4 w-4 shrink-0" />
          ) : (
            <CircleSlash2 className="h-4 w-4 shrink-0 text-destructive" />
          )}
          <span className="truncate">{variant.name}</span>
        </span>
      )}
      getOptionValue={(variant) => variant.id ?? variant.name}
      placeholder={tCommon("searchVariants")}
      triggerLabel={triggerLabel}
      renderTrigger={() => (
        <button
          type="button"
          aria-label={tCommon("searchVariants")}
          className={cn(
            badgeVariants({ variant: "default" }),
            "gap-1 text-xs whitespace-nowrap"
          )}
        >
          <Component className="h-4 w-4" />
          <span>{triggerLabel}</span>
        </button>
      )}
      dropdownClassName="p-0 min-w-[320px] max-w-[520px]"
      pageSize={10}
      showTotal
    />
  );
};
