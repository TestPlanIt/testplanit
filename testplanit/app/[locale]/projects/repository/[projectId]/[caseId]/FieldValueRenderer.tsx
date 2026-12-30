import { DateFormatter } from "@/components/DateFormatter";
import DynamicIcon from "@/components/DynamicIcon";
import { DatePickerField } from "@/components/forms/DatePickerField";
import ReadOnlyRichText from "@/components/tiptap/ReadOnlyRichText";
import TipTapEditor from "@/components/tiptap/TipTapEditor";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import React from "react";
import { Controller } from "react-hook-form";
import MultiSelect from "react-select";
import { emptyEditorContent } from "~/app/constants";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { getCustomStyles } from "~/styles/multiSelectStyles";
import { IconName } from "~/types/globals";
import StepsForm from "../StepsForm";
import { StepsDisplay } from "./StepsDisplay";
import { StepsResults } from "./StepsResults";

import type { Steps as DbSteps } from "~/zenstack/models";
import { Minus, Plus } from "lucide-react";
import { Link } from "~/lib/navigation";
import type { ParameterChipMeta } from "~/lib/tiptap/parameterMentionExtension";
import { ensureTipTapJSON } from "~/utils/tiptapConversion";
import { editorMinHeightStyle } from "~/utils/editorHeight";

// Re-defining DisplayStep here for clarity, assuming it's similar to StepsDisplay's internal type
interface DisplayStep extends DbSteps {
  isShared?: boolean;
  sharedStepGroupId: number | null;
  sharedStepGroupName?: string | null;
  // Potentially other fields if StepsDisplay or StepsResults augment it
}

interface FieldValueRendererProps {
  fieldValue: any;
  fieldType: string;
  caseId: string;
  template: any;
  fieldId: number;
  fieldIsRestricted?: boolean;
  session: any;
  isEditMode: boolean;
  isSubmitting: boolean;
  control: any;
  errors: any;
  previousFieldValue?: any;
  isRunMode?: boolean;
  canEditRestricted?: boolean;
  projectId?: number;
  onSharedStepCreated?: () => void;
  stepsForDisplay?: DisplayStep[];
  /** The surface renders the step layout toggle beside its own field label. */
  hideStepLayoutToggle?: boolean;
  explicitFieldNameForSteps?: string;
  parameters?: ParameterChipMeta[];
  onOpenParametersSheet?: () => void;
  /** Id for the edit control, so the surface's own label can point at it. */
  controlId?: string;
}

const LABELABLE_FIELD_TYPES = new Set([
  "Text String",
  "Link",
  "Number",
  "Integer",
  "Dropdown",
  "Multi-Select",
  "Checkbox",
]);

/** Whether a field type's edit control can be the target of a `<label>`. */
export const hasLabelableControl = (fieldType: string) =>
  LABELABLE_FIELD_TYPES.has(fieldType);

const FieldValueRenderer: React.FC<FieldValueRendererProps> = ({
  fieldValue,
  fieldType,
  caseId: _caseId,
  template,
  fieldId,
  fieldIsRestricted = false,
  session,
  isEditMode,
  isSubmitting,
  control,
  errors,
  previousFieldValue,
  isRunMode = false,
  hideStepLayoutToggle = false,
  canEditRestricted = true,
  projectId,
  onSharedStepCreated,
  stepsForDisplay,
  explicitFieldNameForSteps,
  parameters,
  onOpenParametersSheet,
  controlId,
}) => {
  const { theme } = useTheme();
  const customStyles = getCustomStyles({ theme });
  const error = errors?.[fieldId]?.message;
  const t = useTranslations();

  const fieldDefinition =
    template.caseFields?.find((cf: any) => cf.caseField.id === fieldId)
      ?.caseField ??
    template.resultFields?.find(
      (rf: any) =>
        rf.resultFieldId === fieldId || rf.resultField?.id === fieldId
    )?.resultField;
  const systemName = fieldDefinition?.systemName ?? `field-${fieldId}`;
  const fieldLabel: string | undefined = fieldDefinition?.displayName;

  const isEmptyValue = (value: any): boolean => {
    // Handle Text Long fields with emptyEditorContent
    if (fieldType === "Text Long" && typeof value === "string") {
      try {
        const parsedContent = JSON.parse(value);
        if (isTiptapEmpty(parsedContent)) {
          return true;
        }
      } catch {
        // Silently handle parsing errors
      }
    }

    if (value === null || value === undefined || value === "") {
      return true;
    }
    if (Array.isArray(value) && value.length === 0) {
      return true;
    }
    if (typeof value === "object" && Object.keys(value).length === 0) {
      return true;
    }

    return false;
  };

  const arraysEqual = (a: any[], b: any[]) => {
    if (a.length !== b.length) return false;
    const sortedA = [...a].sort();
    const sortedB = [...b].sort();
    return sortedA.every((val, index) => val === sortedB[index]);
  };

  const renderDiffWrapper = (
    current: any,
    previous: any,
    renderer: (value: any) => React.ReactNode
  ) => {
    const isDifferent =
      Array.isArray(current) && Array.isArray(previous)
        ? !arraysEqual(current, previous)
        : current !== previous;

    if (isDifferent) {
      return (
        <div>
          <div className="relative rounded p-1">
            <div className="pointer-events-none absolute inset-0 rounded bg-red-500/20" />
            <span className="relative flex items-center space-x-1 text-red-600 dark:text-red-400">
              <div>
                <Minus className="h-4 w-4" />
              </div>
              {renderer(previous)}
            </span>
          </div>
          <div className="relative rounded p-1">
            <div className="pointer-events-none absolute inset-0 rounded bg-green-500/20" />
            <span className="relative flex items-center space-x-1 text-green-700 dark:text-green-400">
              <div>
                <Plus className="h-4 w-4" />
              </div>
              {renderer(current)}
            </span>
          </div>
        </div>
      );
    }

    return renderer(current);
  };

  const renderField = () => {
    const showDiff = previousFieldValue !== undefined;
    const isEffectivelyReadOnly =
      isEditMode && fieldIsRestricted && !canEditRestricted;
    // A read-only Link can be empty: a restricted field shown in edit mode, or
    // one side of a version diff.
    const renderLink = (val: unknown) =>
      val ? (
        <Link target="_blank" href={String(val)} rel="noreferrer">
          {String(val)}
        </Link>
      ) : null;

    if (fieldType === "Dropdown" || fieldType === "Multi-Select") {
      const caseField = template.caseFields.find(
        (cf: any) => cf.caseField.id === fieldId
      );
      if (!caseField) {
        return null;
      }

      if (fieldType === "Multi-Select") {
        const renderMultiSelect = (value: any) => {
          // Ensure value is an array before rendering
          const values = Array.isArray(value) ? value : [];

          return (
            <div className="flex gap-2 whitespace-nowrap">
              {values.map((val: number) => {
                const option = caseField.caseField.fieldOptions.find(
                  (fo: any) => fo.fieldOption.id === val
                );
                return option ? (
                  <div key={val} className="flex items-center space-x-1">
                    <DynamicIcon
                      className="h-5 min-h-5 w-5 min-w-5"
                      name={option.fieldOption.icon?.name as IconName}
                      color={option.fieldOption.iconColor?.value}
                    />
                    <span className="pe-1">{option.fieldOption.name}</span>
                  </div>
                ) : (
                  <div key={val} className="text-gray-500">
                    {t("repository.fields.optionNotFound")}
                  </div>
                );
              })}
            </div>
          );
        };

        return isEditMode && !isEffectivelyReadOnly ? (
          <Controller
            control={control}
            name={fieldId.toString()}
            defaultValue={fieldValue}
            render={({ field: { onChange, value } }) => {
              // Ensure value is an array for edit mode
              const valueArray = Array.isArray(value)
                ? value
                : value != null
                  ? [value]
                  : [];

              return (
                <MultiSelect
                  className="ms-1"
                  value={caseField.caseField.fieldOptions
                    .filter((option: any) =>
                      valueArray.includes(option.fieldOption.id)
                    )
                    .map((option: any) => ({
                      value: option.fieldOption.id,
                      label: (
                        <div className="flex items-center">
                          <DynamicIcon
                            className="me-1 h-4 w-4"
                            name={option.fieldOption.icon?.name as IconName}
                            color={option.fieldOption.iconColor?.value}
                          />
                          {option.fieldOption.name}
                        </div>
                      ),
                    }))}
                  onChange={(selected: any) => {
                    const selectedValues = selected
                      ? selected.map((option: any) => option.value)
                      : [];
                    onChange(selectedValues);
                  }}
                  options={caseField.caseField.fieldOptions
                    .sort(
                      (a: any, b: any) =>
                        a.fieldOption.order - b.fieldOption.order
                    )
                    .map((option: any) => ({
                      value: option.fieldOption.id,
                      label: (
                        <div className="flex items-center">
                          <DynamicIcon
                            className="me-1 h-4 w-4"
                            name={option.fieldOption.icon?.name as IconName}
                            color={option.fieldOption.iconColor?.value}
                          />
                          {option.fieldOption.name}
                        </div>
                      ),
                    }))}
                  isMulti
                  inputId={controlId}
                  aria-label={fieldLabel}
                  isDisabled={isSubmitting}
                  styles={customStyles}
                />
              );
            }}
          />
        ) : showDiff ? (
          renderDiffWrapper(fieldValue, previousFieldValue, renderMultiSelect)
        ) : (
          renderMultiSelect(fieldValue)
        );
      }

      if (fieldType === "Dropdown") {
        const renderDropdown = (value: any) => {
          // A case field stores the option's id, a result field its name.
          const option = caseField.caseField.fieldOptions.find(
            (option: any) =>
              option.fieldOption.id === value ||
              option.fieldOption.name === value
          );
          if (!option && typeof value === "string" && value) {
            return <span className="ms-1 pe-1">{value}</span>;
          }
          return (
            <div className="ms-1 flex w-fit items-center space-x-1">
              <DynamicIcon
                className="h-5 min-h-5 w-5 min-w-5"
                name={option?.fieldOption.icon?.name as IconName}
                color={option?.fieldOption.iconColor?.value}
              />
              <span className="pe-1">{option?.fieldOption.name}</span>
            </div>
          );
        };

        return isEditMode && !isEffectivelyReadOnly ? (
          <Controller
            control={control}
            name={fieldId.toString()}
            defaultValue={fieldValue}
            render={({ field: { onChange, value } }) => (
              <Select
                key={
                  fieldId.toString() +
                  "-" +
                  (value ? value.toString() : "empty")
                }
                onValueChange={(val) => onChange(Number(val))}
                value={value ? value.toString() : ""}
                disabled={isSubmitting}
              >
                <SelectTrigger
                  id={controlId}
                  className="mx-1 w-fit"
                  aria-label={fieldLabel}
                >
                  <SelectValue
                    placeholder={t("common.placeholders.selectOption")}
                  />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {caseField.caseField.fieldOptions.map((option: any) => (
                      <SelectItem
                        key={option.fieldOption.id}
                        value={option.fieldOption.id.toString()}
                      >
                        <div className="flex items-center">
                          <DynamicIcon
                            className="me-1 shrink-0"
                            name={option.fieldOption.icon?.name as IconName}
                            color={option.fieldOption.iconColor?.value}
                          />
                          {option.fieldOption.name}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )}
          />
        ) : showDiff ? (
          renderDiffWrapper(fieldValue, previousFieldValue, renderDropdown)
        ) : (
          renderDropdown(fieldValue)
        );
      }
    }

    // Render other field types
    switch (fieldType) {
      case "Checkbox":
        return isEditMode && !isEffectivelyReadOnly ? (
          <Controller
            control={control}
            name={fieldId.toString()}
            defaultValue={Boolean(fieldValue)}
            render={({ field: { onChange, value } }) => (
              <Switch
                checked={value}
                onCheckedChange={onChange}
                disabled={isSubmitting}
                id={controlId}
                aria-label={fieldLabel}
              />
            )}
          />
        ) : showDiff ? (
          renderDiffWrapper(
            Boolean(fieldValue).toString(),
            Boolean(previousFieldValue).toString(),
            (val) => (
              <Switch
                disabled
                checked={val === "true"}
                aria-label={fieldLabel}
              />
            )
          )
        ) : (
          <Switch
            disabled
            checked={Boolean(fieldValue)}
            aria-label={fieldLabel}
          />
        );
      case "Date":
        return isEditMode && !isEffectivelyReadOnly ? (
          <Controller
            control={control}
            name={fieldId.toString()}
            defaultValue={fieldValue}
            render={({ field: _field }) => (
              <DatePickerField
                control={control}
                name={fieldId.toString()}
                placeholder={t("common.fields.date")}
                disabled={isSubmitting}
              />
            )}
          />
        ) : showDiff ? (
          renderDiffWrapper(fieldValue, previousFieldValue, (val) => (
            <DateFormatter
              date={val}
              formatString={session?.user.preferences?.dateFormat}
              timezone={session?.user.preferences?.timezone}
            />
          ))
        ) : (
          <DateFormatter
            date={fieldValue}
            formatString={session?.user.preferences?.dateFormat}
            timezone={session?.user.preferences?.timezone}
          />
        );
      case "Link":
        return isEditMode && !isEffectivelyReadOnly ? (
          <Controller
            control={control}
            name={fieldId.toString()}
            defaultValue={fieldValue}
            render={({ field: { onChange, value } }) => (
              <Input
                className="mx-1"
                type="url"
                id={controlId}
                aria-label={fieldLabel}
                value={value ?? ""}
                onChange={onChange}
                disabled={isSubmitting}
              />
            )}
          />
        ) : showDiff ? (
          renderDiffWrapper(fieldValue, previousFieldValue, renderLink)
        ) : (
          renderLink(fieldValue)
        );
      case "Number":
      case "Integer":
        return isEditMode && !isEffectivelyReadOnly ? (
          <Controller
            control={control}
            name={fieldId.toString()}
            defaultValue={fieldValue}
            render={({ field: { onChange, value } }) => (
              <Input
                className="mx-1"
                type="number"
                id={controlId}
                aria-label={fieldLabel}
                value={value ?? ""}
                onChange={(e) =>
                  onChange(
                    e.target.value === "" ? null : Number(e.target.value)
                  )
                }
                disabled={isSubmitting}
              />
            )}
          />
        ) : showDiff ? (
          renderDiffWrapper(fieldValue, previousFieldValue, (val) => <>{val}</>)
        ) : (
          fieldValue
        );
      case "Text String":
        return isEditMode && !isEffectivelyReadOnly ? (
          <Controller
            control={control}
            name={fieldId.toString()}
            defaultValue={fieldValue}
            render={({ field: { onChange, value } }) => (
              <Input
                className="mx-1"
                id={controlId}
                aria-label={fieldLabel}
                value={value ?? ""}
                onChange={onChange}
                disabled={isSubmitting}
              />
            )}
          />
        ) : showDiff ? (
          renderDiffWrapper(fieldValue, previousFieldValue, (val) => <>{val}</>)
        ) : (
          fieldValue
        );
      case "Text Long":
        const isEditorEditable =
          isEditMode && !isEffectivelyReadOnly && !isSubmitting;
        return isEditMode ? (
          <Controller
            control={control}
            name={fieldId.toString()}
            defaultValue={(() => {
              if (fieldValue && !isEmptyValue(fieldValue)) return fieldValue;
              const caseFieldDefinition = template.caseFields.find(
                (cf: any) => cf.caseField.id === fieldId
              )?.caseField;
              if (caseFieldDefinition?.defaultValue)
                return caseFieldDefinition.defaultValue;
              return emptyEditorContent;
            })()}
            render={({ field: { onChange, value } }) => {
              let initialEditorContent = null;
              try {
                initialEditorContent = value
                  ? JSON.parse(value)
                  : emptyEditorContent;
              } catch {
                // console.warn("Error parsing JSON:", error);
                initialEditorContent = ensureTipTapJSON(value);
              }
              const handleEditorUpdate = (content: any) => {
                try {
                  const contentString = JSON.stringify(content);
                  onChange(contentString);
                } catch (error) {
                  console.warn(
                    "Error in FieldValueRenderer JSON.stringify:",
                    error
                  );
                  const fallbackContent = JSON.stringify(emptyEditorContent);
                  onChange(fallbackContent);
                }
              };

              // Find the field definition to check for initialHeight
              const caseFieldDefinition = template.caseFields.find(
                (cf: any) => cf.caseField.id === fieldId
              )?.caseField;
              const initialHeight = caseFieldDefinition?.initialHeight;

              return (
                <div className="rounded-lg ring-2 ring-muted">
                  <TipTapEditor
                    key={fieldId}
                    content={initialEditorContent}
                    onUpdate={handleEditorUpdate}
                    projectId={projectId ? String(projectId) : undefined}
                    className=""
                    style={editorMinHeightStyle(initialHeight)}
                    readOnly={!isEditorEditable}
                    ariaLabel={fieldLabel}
                  />
                </div>
              );
            }}
          />
        ) : showDiff ? (
          renderDiffWrapper(fieldValue, previousFieldValue, (val) => {
            let content = null;
            try {
              content = val ? JSON.parse(val) : emptyEditorContent;
            } catch {
              // console.warn("Error parsing JSON in diff view:", error);
              content = ensureTipTapJSON(val);
            }
            return <ReadOnlyRichText content={content} className="h-auto" />;
          })
        ) : (
          (() => {
            let content = null;
            try {
              content = fieldValue
                ? JSON.parse(fieldValue)
                : emptyEditorContent;
            } catch {
              // console.warn("Error parsing JSON in view mode:", error);
              content = ensureTipTapJSON(fieldValue);
            }
            return <ReadOnlyRichText content={content} className="h-auto" />;
          })()
        );
      case "Steps":
        if (isEditMode && !isEffectivelyReadOnly) {
          return (
            <StepsForm
              control={control}
              name={explicitFieldNameForSteps || fieldId.toString()}
              steps={fieldValue}
              readOnly={isEffectivelyReadOnly}
              projectId={projectId!}
              onSharedStepCreated={onSharedStepCreated}
              parameters={parameters}
              onOpenParametersSheet={onOpenParametersSheet}
            />
          );
        } else if (isRunMode) {
          return (
            <StepsResults
              steps={stepsForDisplay || fieldValue || []}
              projectId={projectId}
              parameters={parameters}
              hideLayoutToggle={hideStepLayoutToggle}
            />
          );
        } else {
          return (
            <StepsDisplay
              steps={stepsForDisplay || fieldValue || []}
              previousSteps={previousFieldValue}
              parameters={parameters}
            />
          );
        }
      default:
        return fieldValue;
    }
  };

  return (
    <div data-testid={`field-value-${systemName}`}>
      <div data-testid={`field-display-${systemName}`}>
        {(!isRunMode || !isEmptyValue(fieldValue)) && renderField()}
      </div>
      {error && (
        <p
          className="text-destructive"
          data-testid={`field-error-${systemName}`}
        >
          {error}
        </p>
      )}
      {error && isEditMode && fieldIsRestricted && !canEditRestricted && (
        <p className="text-sm text-muted-foreground">
          {t("common.errors.restrictedFieldRequired")}
        </p>
      )}
    </div>
  );
};

export default FieldValueRenderer;
