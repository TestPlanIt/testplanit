"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Text } from "@/components/ui/typography";
import { Asterisk, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { cn } from "~/utils";

interface SelectionGroupProps<T extends { id: number }> {
  /** Prefix for the group's test ids and checkbox ids. */
  id: string;
  title: string;
  icon?: LucideIcon;
  description?: string;
  required?: boolean;
  items: T[];
  selectedIds: number[];
  /** Items that stay selected, such as a default workflow state. */
  lockedIds?: number[];
  /** Shown on a locked item to say why it cannot be cleared. */
  lockedLabel?: string;
  onChange: (selectedIds: number[]) => void;
  renderItem: (item: T) => ReactNode;
  emptyText?: string;
  error?: string;
}

export function SelectionGroup<T extends { id: number }>({
  id,
  title,
  icon: Icon,
  description,
  required,
  items,
  selectedIds,
  lockedIds = [],
  lockedLabel,
  onChange,
  renderItem,
  emptyText,
  error,
}: SelectionGroupProps<T>) {
  const t = useTranslations("admin.projects.wizard");
  const tActions = useTranslations("common.actions");

  const selected = new Set(selectedIds);
  const locked = new Set(lockedIds);
  const allIds = items.map((item) => item.id);
  const allSelected = allIds.every((itemId) => selected.has(itemId));
  const clearable = selectedIds.some((itemId) => !locked.has(itemId));

  const toggle = (itemId: number, checked: boolean) => {
    if (locked.has(itemId)) return;
    onChange(
      checked
        ? [...selectedIds, itemId]
        : selectedIds.filter((current) => current !== itemId)
    );
  };

  return (
    <section className="space-y-2" data-testid={`${id}-group`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          {Icon && <Icon className="h-4 w-4" />}
          {title}
          {required && (
            <sup>
              <Asterisk className="h-3 w-3 text-destructive" />
            </sup>
          )}
        </h3>
        {items.length > 0 && (
          <div className="flex items-center gap-2">
            <Text variant="caption" data-testid={`${id}-count`}>
              {t("selection.count", {
                selected: selectedIds.filter((itemId) =>
                  allIds.includes(itemId)
                ).length,
                total: items.length,
              })}
            </Text>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={allSelected}
              onClick={() => onChange(allIds)}
              data-testid={`${id}-select-all`}
            >
              {tActions("selectAll")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!clearable}
              onClick={() =>
                onChange(allIds.filter((itemId) => locked.has(itemId)))
              }
              data-testid={`${id}-clear`}
            >
              {tActions("clear")}
            </Button>
          </div>
        )}
      </div>
      {description && <Text variant="muted">{description}</Text>}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {items.length === 0 ? (
        emptyText && <Text variant="muted">{emptyText}</Text>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => {
            const checkboxId = `${id}-${item.id}`;
            const isSelected = selected.has(item.id);
            const isLocked = locked.has(item.id);
            return (
              <Label
                key={item.id}
                htmlFor={checkboxId}
                className={cn(
                  "flex min-w-0 items-center gap-2 rounded-md border px-3 py-2 leading-normal font-normal transition-colors",
                  isSelected ? "border-primary bg-primary/5" : "bg-background",
                  isLocked ? "cursor-not-allowed" : "cursor-pointer"
                )}
              >
                <Checkbox
                  id={checkboxId}
                  checked={isSelected}
                  disabled={isLocked}
                  onCheckedChange={(checked) =>
                    toggle(item.id, checked === true)
                  }
                  data-testid={checkboxId}
                />
                <span className="min-w-0 flex-1">{renderItem(item)}</span>
                {isLocked && lockedLabel && (
                  <Badge
                    variant="secondary"
                    data-testid={`${checkboxId}-locked`}
                  >
                    {lockedLabel}
                  </Badge>
                )}
              </Label>
            );
          })}
        </div>
      )}
    </section>
  );
}
