"use client";

import { formatSeconds } from "@/components/DurationDisplay";
import DynamicIcon from "@/components/DynamicIcon";
import { UnifiedIssueManager } from "@/components/issues/UnifiedIssueManager";
import { ManageTags } from "@/components/ManageTags";
import TipTapEditor from "@/components/tiptap/TipTapEditor";
import { WorkflowStateDisplay } from "@/components/WorkflowStateDisplay";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import type {
  CaseFields as DbCaseField,
  Tags as DbTag,
  Workflows as DbWorkflow,
} from "~/zenstack/models";
import { format } from "date-fns";
import { CalendarDays } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { FormProvider, useForm } from "react-hook-form";
import MultiSelect from "react-select";
import { z } from "zod/v4";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { getCustomStyles } from "~/styles/multiSelectStyles";
import { IconName } from "~/types/globals";
import { cn } from "~/utils";
import { getDateFnsLocale } from "~/utils/locales";
import { editorMinHeightStyle } from "~/utils/editorHeight";
import StepsForm from "./StepsForm";
import { ensureTipTapJSON } from "~/utils/tiptapConversion";

interface FieldValueInputProps {
  fieldDefinition?: FieldDefinition["field"];
  fieldKey: string; // Unique key ('state', 'automated', 'dynamic_123')
  value: any;
  onChange: (value: any) => void;
  projectId: number;
  workflowsData?: (Pick<DbWorkflow, "id" | "name"> & {
    icon?: { name: string } | null;
    color?: { value: string } | null;
    requiresReview?: boolean | null;
  })[]; // Correct shape based on schema
  availableTagsData?: Pick<DbTag, "id" | "name">[];
  canCreateTags?: boolean; // Add permission prop
  /** Limits the tag picker to these tags (bulk Remove). */
  selectableTagIds?: number[];
  /** Replaces the issue search with a pick list of these issues (bulk Remove). */
  selectableIssues?: { id: number; name: string }[];
  canEditRestricted?: boolean; // Add prop
  fieldIsRestricted?: boolean; // Add prop
  // Add other necessary props like template info if needed for complex types
}

// Reusing the FieldDefinition structure slightly modified
interface FieldDefinition {
  key: string;
  label: string;
  isCustom: boolean;
  field?: DbCaseField & { type: { type: string }; fieldOptions?: any[] };
}

// Define a simple schema for the steps form within FieldValueInput
// It needs a key matching the fieldKey for useFieldArray
const createStepsSchema = (fieldKey: string) =>
  z.object({
    [fieldKey]: z.array(
      z.object({
        id: z.string().optional(), // Optional if step is new
        step: z.any(), // Using any for TipTap JSON content
        expectedResult: z.any(), // Using any for TipTap JSON content
      })
    ),
  });

export function FieldValueInput({
  fieldDefinition,
  fieldKey,
  value,
  onChange,
  projectId,
  workflowsData = [],
  canCreateTags = false,
  selectableTagIds,
  selectableIssues,
  canEditRestricted = true,
  fieldIsRestricted = false,
}: FieldValueInputProps) {
  const t = useTranslations();
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [isStepsDialogOpen, setIsStepsDialogOpen] = useState(false);

  // Create a schema dynamically based on the fieldKey
  const stepsSchema = createStepsSchema(fieldKey);

  // Initialize form methods specifically for the steps dialog
  const stepsFormMethods = useForm({
    resolver: standardSchemaResolver(stepsSchema),
    defaultValues: {
      [fieldKey]: [], // Initialize with an empty array under the dynamic key
    },
  });

  // Effect to reset the steps form when the dialog opens
  useEffect(() => {
    if (isStepsDialogOpen) {
      // If value is an array (existing steps), reset form with those steps.
      // Otherwise, reset with an empty array (new steps).
      const initialSteps = Array.isArray(value) ? value : [];
      stepsFormMethods.reset({ [fieldKey]: initialSteps });
    }
    // Dependencies: dialog state, current value, form methods, and the field key
  }, [isStepsDialogOpen, value, stepsFormMethods, fieldKey]);

  const { theme } = useTheme();
  const customStyles = getCustomStyles({ theme });

  const fieldType = fieldDefinition?.type.type;

  // Determine if the input should be disabled
  const isDisabled = fieldIsRestricted && !canEditRestricted;

  // --- Standard Fields ---
  if (fieldKey === "name") {
    return (
      <Input
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        placeholder={tCommon("name")}
        disabled={isDisabled}
      />
    );
  }

  if (fieldKey === "state") {
    // Reuse the shared WorkflowStateDisplay so the "requires review" warning
    // glyph appears consistently here (bulk-edit Select) and on the case /
    // session pages. Falls back to the plain label when icon/color rows are
    // missing for a workflow — same defensive behavior as the prior inline
    // render.
    const workflowOptions =
      workflowsData?.map((workflow) => ({
        value: workflow.id.toString(),
        label: (
          <WorkflowStateDisplay
            state={{
              name: workflow.name,
              icon: { name: (workflow.icon?.name ?? "circle") as IconName },
              color: { value: workflow.color?.value ?? "" },
              requiresReview: workflow.requiresReview,
            }}
            size="sm"
          />
        ),
      })) || [];
    return (
      <Select
        value={value ? value.toString() : ""}
        onValueChange={(val) => onChange(Number(val))}
        disabled={isDisabled}
      >
        <SelectTrigger className="w-full">
          <SelectValue placeholder={tCommon("actions.select")} />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {workflowOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    );
  }

  if (fieldKey === "automated") {
    return (
      <div className="flex items-center space-x-2 h-10">
        <Switch
          id={`switch-${fieldKey}`}
          checked={value === null ? false : Boolean(value)}
          onCheckedChange={onChange}
          disabled={isDisabled}
        />
        <Label htmlFor={`switch-${fieldKey}`}>
          {value === null ? tCommon("no") : tCommon("yes")}
        </Label>
      </div>
    );
  }

  if (fieldKey === "estimate") {
    const displayValue =
      typeof value === "number" ? formatSeconds(value) : (value ?? "");
    return (
      <Input
        type="text"
        value={displayValue}
        onChange={(e) => onChange(e.target.value)}
        placeholder={tCommon("placeholders.duration")}
        disabled={isDisabled}
      />
    );
  }

  if (fieldKey === "tags") {
    // Ensure value is always an array for ManageTags
    const selectedTagIds = Array.isArray(value) ? value.map(Number) : [];
    return (
      <ManageTags
        selectedTags={selectedTagIds}
        setSelectedTags={onChange}
        canCreateTags={canCreateTags}
        selectableTagIds={selectableTagIds}
      />
    );
  }

  if (fieldKey === "issues") {
    const selectedIssueIds = Array.isArray(value) ? value.map(Number) : [];
    if (selectableIssues) {
      const issueOptions = selectableIssues.map((issue) => ({
        value: issue.id,
        label: issue.name,
      }));
      return (
        <MultiSelect
          aria-label={tCommon("fields.issues")}
          value={issueOptions.filter((option) =>
            selectedIssueIds.includes(option.value)
          )}
          onChange={(selected) =>
            onChange(selected.map((option) => option.value))
          }
          options={issueOptions}
          isMulti
          styles={customStyles}
          placeholder={tCommon("placeholders.selectIssues")}
        />
      );
    }
    return (
      <UnifiedIssueManager
        projectId={projectId}
        linkedIssueIds={selectedIssueIds}
        setLinkedIssueIds={onChange}
        entityType="testCase"
      />
    );
  }

  // --- Custom Fields ---
  if (!fieldDefinition || !fieldType) {
    // Render a disabled input or placeholder if fieldDefinition is missing for a custom field
    return <Input disabled placeholder={tCommon("errors.error")} />;
  }

  switch (fieldType) {
    case "Dropdown":
      const dropdownOptions =
        fieldDefinition.fieldOptions?.map((fo: any) => ({
          id: fo.fieldOption.id,
          name: fo.fieldOption.name,
          icon: fo.fieldOption.icon?.name,
          iconColor: fo.fieldOption.iconColor?.value,
        })) ?? [];
      return (
        <Select
          value={value ? value.toString() : ""}
          onValueChange={(val) => onChange(Number(val))}
          disabled={isDisabled}
        >
          <SelectTrigger className="w-full">
            <SelectValue placeholder={tCommon("actions.select")} />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {dropdownOptions.map((option: any) => (
                <SelectItem key={option.id} value={option.id.toString()}>
                  <div className="flex items-center">
                    <DynamicIcon
                      className="shrink-0 me-1 h-4 w-4"
                      name={option.icon as IconName}
                      color={option.iconColor}
                    />
                    {option.name}
                  </div>
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      );

    case "Multi-Select":
      const multiSelectOptions =
        fieldDefinition.fieldOptions?.map((fo: any) => ({
          value: fo.fieldOption.id,
          label: (
            <div className="flex items-center">
              <DynamicIcon
                className="h-4 w-4 me-1"
                name={fo.fieldOption.icon?.name as IconName}
                color={fo.fieldOption.iconColor?.value}
              />
              {fo.fieldOption.name}
            </div>
          ),
        })) ?? [];
      const currentMultiSelectValue = multiSelectOptions.filter(
        (option: any) =>
          value && Array.isArray(value) && value.includes(option.value)
      );
      return (
        <MultiSelect
          value={currentMultiSelectValue}
          onChange={(selected: any) => {
            const selectedValues = selected
              ? selected.map((option: any) => option.value)
              : [];
            onChange(selectedValues);
          }}
          options={multiSelectOptions}
          isMulti
          styles={customStyles}
          placeholder={tCommon("actions.select")}
          isDisabled={isDisabled}
        />
      );

    case "Checkbox":
      return (
        <div className="flex items-center space-x-2 h-10">
          <Switch
            id={`switch-${fieldKey}`}
            checked={value === null ? false : Boolean(value)}
            onCheckedChange={onChange}
            disabled={isDisabled}
          />
          <Label htmlFor={`switch-${fieldKey}`}>
            {value === null ? tCommon("no") : tCommon("yes")}
          </Label>
        </div>
      );

    case "Date":
      // Use Popover + Calendar instead of simple input
      const safeDateValue =
        value instanceof Date ? value : value ? new Date(value) : undefined;
      return (
        <Popover open={isDatePickerOpen} onOpenChange={setIsDatePickerOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              className={cn(
                "w-full justify-start text-start font-normal",
                !safeDateValue && "text-muted-foreground"
              )}
            >
              <CalendarDays className="me-2 h-4 w-4" />
              {safeDateValue ? (
                <span>
                  {format(safeDateValue, "PPP", {
                    locale: getDateFnsLocale(locale),
                  })}
                </span>
              ) : (
                <span>{tCommon("placeholders.date")}</span>
              )}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0">
            <Calendar
              mode="single"
              selected={safeDateValue}
              onSelect={(date) => {
                onChange(date ?? undefined); // Pass the selected date or undefined
                setIsDatePickerOpen(false); // Close popover on selection
              }}
              autoFocus
            />
          </PopoverContent>
        </Popover>
      );

    case "Link":
      return (
        <Input
          type="url"
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value)}
          placeholder={tCommon("editor.enterUrl")}
          disabled={isDisabled}
        />
      );

    case "Number":
      return (
        <Input
          type="number"
          value={value ?? ""}
          onChange={(e) => {
            const val = e.target.value;
            onChange(val === "" ? null : Number(val)); // Allow clearing
          }}
          step="any" // Allow decimals
          disabled={isDisabled}
        />
      );

    case "Integer":
      return (
        <Input
          type="number"
          value={value ?? ""}
          onChange={(e) => {
            const val = e.target.value;
            const parsed = parseInt(val, 10);
            onChange(val === "" || Number.isNaN(parsed) ? null : parsed);
          }}
          step="1"
          disabled={isDisabled}
        />
      );

    case "String":
    case "Text String":
      return (
        <Input
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value)}
          disabled={isDisabled}
        />
      );

    case "Text Long":
      // Accepts every stored shape: a document object, a JSON string of one
      // (what the web UI writes), or plain text. Parsing by hand here dropped
      // an object-shaped value into the catch and rendered the field empty,
      // which the next save then persisted over the real content.
      const initialTextContent = ensureTipTapJSON(value);

      const handleEditorUpdate = (content: any) => {
        try {
          const contentString = JSON.stringify(content);
          // Store null when the editor holds no renderable content so the
          // field reads as cleared; otherwise persist the serialized doc.
          const isEmpty = isTiptapEmpty(content);
          onChange(isEmpty ? null : contentString);
        } catch (error) {
          console.warn("Error stringifying editor content:", error);
          // Handle error, perhaps revert or show a message
          // For now, we might send null or the previous value if available
          onChange(null); // Or potentially keep the old value?
        }
      };

      // Determine initial height
      const initialHeight = fieldDefinition?.initialHeight;

      return (
        <div className="ring-2 ring-muted rounded-lg">
          <TipTapEditor
            key={fieldKey}
            content={initialTextContent}
            onUpdate={handleEditorUpdate}
            projectId={String(projectId)}
            className=""
            style={editorMinHeightStyle(initialHeight)}
            readOnly={isDisabled}
          />
        </div>
      );

    case "Steps":
      const handleSaveSteps = () => {
        const stepsData = stepsFormMethods.getValues(fieldKey);
        // Call the main onChange handler to update the parent state
        onChange(stepsData);
        setIsStepsDialogOpen(false); // Close the dialog
        // Resetting the form here is not strictly necessary because the useEffect
        // will reset it based on the `value` prop when the dialog opens next time.
        // stepsFormMethods.reset({ [fieldKey]: [] }); // Optional: reset internal form state
      };

      const newStepsDefined = Array.isArray(value) && value.length > 0;

      return (
        <div className="flex items-center space-x-2">
          <div className="grow p-2 border rounded-md text-sm text-muted-foreground min-h-10">
            {newStepsDefined
              ? t("repository.bulkEdit.newStepsDefined", {
                  count: value.length,
                })
              : t("repository.bulkEdit.clearExistingStepsWarning")}
          </div>
          <Dialog open={isStepsDialogOpen} onOpenChange={setIsStepsDialogOpen}>
            <DialogTrigger asChild>
              <Button variant="outline">
                {newStepsDefined ? "Edit New Steps" : "Set New Steps"}
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-[80%]">
              <DialogHeader>
                <DialogTitle>
                  {t("repository.bulkEdit.defineStepsTitle")}
                </DialogTitle>
                <DialogDescription className="sr-only">
                  {t("repository.bulkEdit.defineStepsTitle")}
                </DialogDescription>
              </DialogHeader>
              <FormProvider {...stepsFormMethods}>
                <form
                  onSubmit={stepsFormMethods.handleSubmit(handleSaveSteps)}
                  id="bulk-steps-form"
                >
                  <StepsForm
                    control={stepsFormMethods.control}
                    name={fieldKey}
                    readOnly={isDisabled}
                    projectId={projectId}
                  />
                </form>
              </FormProvider>
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    {tCommon("cancel")}
                  </Button>
                </DialogClose>
                <Button type="submit" form="bulk-steps-form">
                  {t("repository.bulkEdit.saveNewSteps")}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          {newStepsDefined && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onChange(null)}
            >
              {tCommon("actions.clear")}
            </Button>
          )}
        </div>
      );

    default:
      console.warn(`Unsupported field type in FieldValueInput: ${fieldType}`);
      return (
        <Input
          disabled
          value={`${tCommon("errors.unsupportedFieldType")}: ${fieldType}`}
        />
      );
  }
}
