"use client";

import { DatePickerField } from "@/components/forms/DatePickerField";
import { SettingLabel } from "@/components/project-settings/SettingRow";
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
} from "@/components/ui/form";
import { HelpPopover } from "@/components/ui/help-popover";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Text } from "@/components/ui/typography";
import UploadProjectIcon from "@/components/UploadProjectIcon";
import { Asterisk } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  isValidProjectKey,
  normalizeProjectKey,
  RECORD_TYPES,
  sanitizeKeyInput,
  suggestProjectKey,
  type RecordType,
} from "~/lib/recordKey";

import {
  FieldError,
  SectionIntro,
  type WizardSectionProps,
} from "../WizardLayout";

interface DetailsSectionProps extends WizardSectionProps {
  recordKeysEnabled: boolean;
  formatKey: (
    type: RecordType,
    projectKey: string | null | undefined,
    id: number
  ) => string | null;
  keyTaken: boolean;
  onNameBlur: () => void;
}

export function DetailsSection({
  form,
  errorFor,
  recordKeysEnabled,
  formatKey,
  keyTaken,
  onNameBlur,
}: DetailsSectionProps) {
  const t = useTranslations("admin.projects.wizard");
  const tKey = useTranslations("projects.settings.advanced.recordKey");
  const tCommon = useTranslations("common");
  const { control, watch, setValue } = form;

  const name = watch("name");
  const keyInput = watch("key");
  const isCompleted = watch("isCompleted");

  const normalizedKey = normalizeProjectKey(keyInput);
  const keyValid = normalizedKey === null || isValidProjectKey(normalizedKey);
  const suggestedKey = suggestProjectKey(name);
  const keyPreview =
    normalizedKey && keyValid && !keyTaken
      ? formatKey(RECORD_TYPES.TEST_CASE, normalizedKey, 1234)
      : null;

  return (
    <div className="space-y-4">
      <SectionIntro createOnly>{t("intro.details")}</SectionIntro>
      <div className="grid grid-cols-1 gap-4 p-1 md:grid-cols-2">
        <div className="space-y-4">
          <FormField
            control={control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="flex items-center">
                  {tCommon("name")}
                  <sup>
                    <Asterisk className="h-3 w-3 text-destructive" />
                  </sup>
                  <HelpPopover helpKey="project.name" />
                </FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    onBlur={() => {
                      field.onBlur();
                      onNameBlur();
                    }}
                    placeholder={t("placeholders.projectName")}
                    data-testid="wizard-project-name-input"
                  />
                </FormControl>
                <FieldError
                  message={errorFor("name")}
                  data-testid="wizard-project-name-error"
                />
              </FormItem>
            )}
          />

          {recordKeysEnabled && (
            <div className="space-y-2">
              <SettingLabel
                htmlFor="wizard-project-key-input"
                label={tKey("label")}
                description={tKey("description", {
                  example:
                    formatKey(
                      RECORD_TYPES.TEST_CASE,
                      suggestedKey || "PROJECT",
                      1234
                    ) ?? "PROJECT-TC-1234",
                })}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="wizard-project-key-input"
                  data-testid="wizard-project-key-input"
                  value={keyInput}
                  maxLength={10}
                  placeholder={suggestedKey || tKey("placeholder")}
                  onChange={(event) =>
                    setValue("key", sanitizeKeyInput(event.target.value), {
                      shouldDirty: true,
                    })
                  }
                  aria-invalid={!keyValid || keyTaken}
                  className="w-48 uppercase"
                />
                {suggestedKey && normalizedKey !== suggestedKey && (
                  <button
                    type="button"
                    data-testid="wizard-project-key-suggestion"
                    className="text-sm text-primary hover:underline"
                    onClick={() =>
                      setValue("key", suggestedKey, { shouldDirty: true })
                    }
                  >
                    {tKey("useSuggestion", { code: suggestedKey })}
                  </button>
                )}
              </div>
              {!keyValid && <FieldError message={tKey("invalid")} />}
              {keyValid && keyTaken && (
                <p
                  className="text-sm text-destructive"
                  data-testid="wizard-project-key-taken"
                >
                  {tKey("taken")}
                </p>
              )}
              {keyPreview && (
                <Text
                  variant="caption"
                  data-testid="wizard-project-key-preview"
                >
                  {tKey("previewLabel")}{" "}
                  <span className="font-mono">{keyPreview}</span>
                </Text>
              )}
            </div>
          )}

          <FormField
            control={control}
            name="note"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="flex items-center">
                  {tCommon("fields.description")}
                  <HelpPopover helpKey="project.description" />
                </FormLabel>
                <FormControl>
                  <Textarea
                    placeholder={tCommon("fields.description_placeholder")}
                    className="resize-none"
                    maxLength={256}
                    data-testid="wizard-project-description-input"
                    {...field}
                    value={field.value ?? ""}
                  />
                </FormControl>
              </FormItem>
            )}
          />
        </div>

        <div className="space-y-4">
          <FormField
            control={control}
            name="iconUrl"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="flex items-center">
                  {tCommon("fields.icon")}
                  <HelpPopover helpKey="project.icon" />
                </FormLabel>
                <FormControl>
                  <UploadProjectIcon
                    onUpload={field.onChange}
                    initialUrl={field.value ?? undefined}
                  />
                </FormControl>
                <FieldError message={errorFor("iconUrl")} />
              </FormItem>
            )}
          />

          <FormField
            control={control}
            name="isCompleted"
            render={({ field }) => (
              <FormItem className="flex flex-row items-center space-y-0 space-x-3 border-t pt-4">
                <FormControl>
                  <Switch
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    data-testid="wizard-project-completed-toggle"
                  />
                </FormControl>
                <FormLabel className="mt-0! flex items-center">
                  {tCommon("fields.completed")}
                  <HelpPopover helpKey="project.completed" />
                </FormLabel>
              </FormItem>
            )}
          />

          {isCompleted && (
            <DatePickerField
              control={control}
              name="completedAt"
              label={tCommon("fields.completedOn")}
              placeholder={tCommon("placeholders.date")}
              helpKey="project.completedAt"
            />
          )}
        </div>
      </div>
    </div>
  );
}
