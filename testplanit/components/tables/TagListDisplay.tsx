"use client";

import { AsyncCombobox } from "@/components/ui/async-combobox";
import { badgeVariants } from "@/components/ui/badge";
import { Tag, TagIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import React, { useCallback } from "react";
import { Link, useRouter } from "~/lib/navigation";
import { cn } from "~/utils";

interface TagsListModel {
  id: number;
  name: string;
}

interface TagsListProps {
  tags: null | TagsListModel[];
  projectId: number;
}

export const TagsListDisplay: React.FC<TagsListProps> = ({
  tags,
  projectId,
}) => {
  const locale = useLocale();
  const router = useRouter();
  const t = useTranslations("tags.manageTags");

  // Local (client-side) option source — the row's tags are already loaded, so
  // the popover just filters/paginates them.
  const fetchTags = useCallback(
    (query: string, page: number, size: number) => {
      const all = tags ?? [];
      const trimmed = query.trim().toLowerCase();
      const filtered = trimmed
        ? all.filter((tag) => tag.name.toLowerCase().includes(trimmed))
        : all;
      return Promise.resolve({
        results: filtered.slice(page * size, page * size + size),
        total: filtered.length,
      });
    },
    [tags]
  );

  const handleValueChange = useCallback(
    (tag: TagsListModel | null) => {
      if (tag) router.push(`/projects/tags/${projectId}/${tag.id}`);
    },
    [router, projectId]
  );

  if (!tags || tags.length === 0) {
    return null;
  }

  const triggerLabel = tags.length.toLocaleString(locale);

  return (
    <AsyncCombobox<TagsListModel>
      value={null}
      onValueChange={handleValueChange}
      fetchOptions={fetchTags}
      renderOption={(tag) => (
        <Link
          href={`/projects/tags/${projectId}/${tag.id}`}
          className="flex min-w-0 items-center gap-2 text-sm"
        >
          <Tag className="h-4 w-4 shrink-0" />
          <span className="truncate">{tag.name}</span>
        </Link>
      )}
      getOptionValue={(tag) => tag.id}
      placeholder={t("searchPlaceholder")}
      triggerLabel={triggerLabel}
      renderTrigger={() => (
        <button
          type="button"
          aria-label={t("searchPlaceholder")}
          className={cn(
            badgeVariants({ variant: "default" }),
            "gap-1 text-xs whitespace-nowrap"
          )}
        >
          <TagIcon className="h-4 w-4 shrink-0" />
          <span>{triggerLabel}</span>
        </button>
      )}
      dropdownClassName="p-0 min-w-[320px] max-w-[520px]"
      pageSize={10}
      showTotal
    />
  );
};
