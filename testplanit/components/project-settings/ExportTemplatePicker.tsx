"use client";

import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { MultiAsyncCombobox } from "@/components/ui/multi-async-combobox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTranslations } from "next-intl";
import { useCallback, useMemo } from "react";

export type ExportTemplateOption = {
  id: number;
  name: string;
  category: string;
  framework: string;
  language: string;
};

export function defaultAfterSelectionChange(
  defaultId: number | null,
  nextSelected: ExportTemplateOption[]
): number | null {
  if (defaultId === null) return null;
  return nextSelected.some((template) => template.id === defaultId)
    ? defaultId
    : null;
}

export function ExportTemplatePicker({
  templates,
  selected,
  onSelectedChange,
  defaultId,
  onDefaultChange,
  disabled,
}: {
  templates: ExportTemplateOption[];
  selected: ExportTemplateOption[];
  onSelectedChange: (next: ExportTemplateOption[]) => void;
  defaultId: number | null;
  onDefaultChange: (id: number | null) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("projects.settings.quickScript");
  const tAi = useTranslations("projects.settings.aiModels");

  const sortedTemplates = useMemo(
    () => [...templates].sort((a, b) => a.name.localeCompare(b.name)),
    [templates]
  );

  const fetchTemplateOptions = useCallback(
    async (query: string) => {
      if (!query) return sortedTemplates;
      const lower = query.toLowerCase();
      return sortedTemplates.filter(
        (tpl) =>
          tpl.name.toLowerCase().includes(lower) ||
          tpl.category.toLowerCase().includes(lower) ||
          tpl.framework.toLowerCase().includes(lower) ||
          tpl.language.toLowerCase().includes(lower)
      );
    },
    [sortedTemplates]
  );

  return (
    <>
      <div className="space-y-2">
        <Label className="text-sm font-medium">
          {t("exportTemplates.assignedLabel")}
        </Label>
        <MultiAsyncCombobox<ExportTemplateOption>
          value={selected}
          onValueChange={onSelectedChange}
          fetchOptions={fetchTemplateOptions}
          getOptionValue={(tpl) => tpl.id}
          getOptionLabel={(tpl) => tpl.name}
          renderOption={(tpl) => (
            <span className="flex w-full items-center">
              <span>{tpl.name}</span>
              <span className="ms-auto me-2 flex items-center gap-1.5">
                {tpl.category && (
                  <Badge
                    variant="secondary"
                    className="border-primary-foreground text-xs"
                  >
                    {tpl.category}
                  </Badge>
                )}
                {tpl.language && (
                  <Badge
                    variant="secondary"
                    className="border-primary-foreground text-xs"
                  >
                    {tpl.language}
                  </Badge>
                )}
              </span>
            </span>
          )}
          placeholder={t("exportTemplates.selectPlaceholder")}
          disabled={disabled}
        />
      </div>

      {/* Default template selector */}
      <div className="space-y-2">
        <Label className="text-sm font-medium">
          {t("exportTemplates.defaultLabel")}
        </Label>
        <Select
          value={defaultId != null ? String(defaultId) : "none"}
          onValueChange={(value) =>
            onDefaultChange(value === "none" ? null : parseInt(value))
          }
          disabled={disabled || selected.length === 0}
        >
          <SelectTrigger aria-label={t("exportTemplates.defaultLabel")}>
            <SelectValue placeholder={tAi("useSystemDefault")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{tAi("useSystemDefault")}</SelectItem>
            {selected.map((template) => (
              <SelectItem key={template.id} value={String(template.id)}>
                {template.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </>
  );
}
