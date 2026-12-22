"use client";

import { DefaultTemplateBadge } from "@/components/DefaultTemplateBadge";
import { CaseFieldListDisplay } from "@/components/tables/CaseFieldListDisplay";
import { TemplateNameDisplay } from "@/components/TemplateNameDisplay";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Text } from "@/components/ui/typography";
import { useTranslations } from "next-intl";

import { cn } from "~/utils";

import {
  FieldError,
  SectionIntro,
  type WizardSectionProps,
} from "../WizardLayout";

const SYSTEM_DEFAULT_TEMPLATE = "system";

export interface WizardTemplate {
  id: number;
  templateName: string;
  isDefault: boolean;
  caseFields: { caseFieldId: number }[];
}

interface TemplatesSectionProps extends WizardSectionProps {
  templates: WizardTemplate[];
}

export function TemplatesSection({
  form,
  errorFor,
  templates,
}: TemplatesSectionProps) {
  const t = useTranslations();
  const { watch, setValue } = form;

  const selectedTemplates = watch("selectedTemplates");
  const defaultTemplateId = watch("defaultTemplateId");

  const toggleTemplate = (template: WizardTemplate, checked: boolean) => {
    if (template.isDefault) return;
    setValue(
      "selectedTemplates",
      checked
        ? [...selectedTemplates, template.id]
        : selectedTemplates.filter((id) => id !== template.id),
      { shouldDirty: true }
    );
    if (!checked && defaultTemplateId === template.id) {
      setValue("defaultTemplateId", null, { shouldDirty: true });
    }
  };

  return (
    <div className="space-y-4">
      <SectionIntro>{t("admin.projects.wizard.intro.templates")}</SectionIntro>
      <FieldError message={errorFor("selectedTemplates")} />

      <div className="space-y-2">
        <Label htmlFor="wizard-default-template-select">
          {t("projects.settings.quickScript.exportTemplates.defaultLabel")}
        </Label>
        <Text variant="muted">
          {t("projects.settings.advanced.defaultTemplate.description")}
        </Text>
        <Select
          value={
            defaultTemplateId !== null
              ? String(defaultTemplateId)
              : SYSTEM_DEFAULT_TEMPLATE
          }
          onValueChange={(value) => {
            if (value === SYSTEM_DEFAULT_TEMPLATE) {
              setValue("defaultTemplateId", null, { shouldDirty: true });
              return;
            }
            const templateId = Number(value);
            setValue("defaultTemplateId", templateId, { shouldDirty: true });
            if (!selectedTemplates.includes(templateId)) {
              setValue(
                "selectedTemplates",
                [...selectedTemplates, templateId],
                { shouldDirty: true }
              );
            }
          }}
        >
          <SelectTrigger
            id="wizard-default-template-select"
            className="max-w-xs"
            data-testid="wizard-default-template-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SYSTEM_DEFAULT_TEMPLATE}>
              {t("projects.settings.aiModels.useSystemDefault")}
            </SelectItem>
            {templates.map((template) => (
              <SelectItem key={template.id} value={String(template.id)}>
                <span className="flex items-center gap-1">
                  <TemplateNameDisplay name={template.templateName} size="sm" />
                  {template.isDefault && (
                    <DefaultTemplateBadge source="system" />
                  )}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div
        className="grid grid-cols-1 gap-2 lg:grid-cols-2"
        data-testid="wizard-templates-list"
      >
        {templates.map((template) => {
          const checkboxId = `wizard-template-${template.id}`;
          const isSelected = selectedTemplates.includes(template.id);
          return (
            <div
              key={template.id}
              className={cn(
                "flex min-w-0 items-center gap-2 rounded-lg border pe-3 transition-colors",
                isSelected ? "border-primary bg-primary/5" : "bg-background"
              )}
            >
              <Label
                htmlFor={checkboxId}
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-3 p-3 leading-normal font-normal",
                  template.isDefault ? "cursor-not-allowed" : "cursor-pointer"
                )}
              >
                <Checkbox
                  id={checkboxId}
                  data-testid={checkboxId}
                  checked={isSelected}
                  disabled={template.isDefault}
                  onCheckedChange={(checked) =>
                    toggleTemplate(template, checked === true)
                  }
                />
                <span className="block min-w-0 flex-1">
                  <TemplateNameDisplay name={template.templateName} />
                </span>
              </Label>
              {template.isDefault && <DefaultTemplateBadge source="system" />}
              <CaseFieldListDisplay
                caseFields={template.caseFields}
                openOnHover
                label={(count) =>
                  t(
                    "admin.imports.testmo.mapping.templateCaseFieldCountBadge",
                    { count }
                  )
                }
                data-testid={`wizard-template-fields-${template.id}`}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
