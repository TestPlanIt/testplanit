"use client";
/* eslint-disable react-hooks/incompatible-library -- This file consumes a library API (TanStack Table / TanStack Virtual / react-hook-form watch) that returns unstable function references by design; React Compiler auto-skips memoization here and the lint rule reports it. */
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { useEffect, useMemo, useState } from "react";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import type { FieldOptions } from "~/zenstack/models";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod/v4";
import { FIELD_GUIDANCE_MAX_LENGTH } from "~/lib/llm/constants";
import { ExtendedCaseFields } from "./caseFieldColumns";

import { DraggableList } from "@/components/DraggableFieldOptions";
import TipTapEditor from "@/components/tiptap/TipTapEditor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { emptyEditorContent } from "~/app/constants";

import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import { HelpPopover } from "@/components/ui/help-popover";
import { Select, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Asterisk } from "lucide-react";
import { useTranslations } from "next-intl";
import { isUniqueConstraintError } from "~/lib/utils/errors";

interface EditCaseFieldProps {
  casefield: ExtendedCaseFields;
  open: boolean;
  onClose: () => void;
}

export function EditCaseField({
  casefield,
  open,
  onClose,
}: EditCaseFieldProps) {
  const t = useTranslations("admin.templates.caseFields.edit");
  const tCommon = useTranslations("common");

  const FormSchema = z
    .object({
      displayName: z.string().min(1, {
        message: tCommon("fields.options.validation.displayNameRequiredCase"),
      }),
      systemName: z.string().optional(),
      typeId: z.string().optional(),
      hint: z.string().optional(),
      generationGuidance: z.string().max(FIELD_GUIDANCE_MAX_LENGTH).optional(),
      isEnabled: z.boolean(),
      isRequired: z.boolean(),
      isRestricted: z.boolean(),
      defaultValue: z.string().optional(),
      isChecked: z.boolean().optional(),
      minValue: z.number().nullable().optional(),
      maxValue: z.number().nullable().optional(),
      minIntegerValue: z.int().nullable().optional(),
      maxIntegerValue: z.int().nullable().optional(),
      initialHeight: z.int().nullable().optional(),
      dropdownOptions: z.array(z.string()).optional(),
    })
    .refine(
      (data) =>
        (data.minValue == null && data.maxValue == null) ||
        (data.minValue != null &&
          data.maxValue != null &&
          data.minValue < data.maxValue),
      {
        message: tCommon("fields.options.validation.minValueMaxValue"),
        path: ["minValue"],
      }
    )
    .refine(
      (data) =>
        (data.minIntegerValue == null && data.maxIntegerValue == null) ||
        (data.minIntegerValue != null &&
          data.maxIntegerValue != null &&
          data.minIntegerValue < data.maxIntegerValue),
      {
        message: tCommon("fields.options.validation.minMaxValueInteger"),
        path: ["minIntegerValue"],
      }
    )
    .refine((data) => data.initialHeight == null || data.initialHeight <= 600, {
      message: tCommon("fields.options.validation.initialHeightMax"),
      path: ["initialHeight"],
    });

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [selectedTypeOptions, setSelectedTypeOptions] = useState<any>(null);
  const [dropdownOptions, setDropdownOptions] = useState<FieldOptions[]>([]);
  const [dropdownOptionsInitialized, setDropdownOptionsInitialized] =
    useState(false);
  const [initialOptions, setInitialOptions] = useState<FieldOptions[]>([]);

  const [selectedTypeName, setSelectedTypeName] = useState<
    string | undefined | null
  >(undefined);
  const [lastId, setLastId] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [defaultItem, setDefaultItem] = useState<number | null>(null);

  const { mutateAsync: updateCaseField } =
    useClientQueries(schema).caseFields.useUpdate();
  const { mutateAsync: createFieldOptions } =
    useClientQueries(schema).fieldOptions.useCreate();
  const { mutateAsync: updateManyFieldOptions } =
    useClientQueries(schema).fieldOptions.useUpdateMany();
  const { mutateAsync: updateFieldOptions } =
    useClientQueries(schema).fieldOptions.useUpdate();
  const { mutateAsync: deleteManyFieldAssignments } =
    useClientQueries(schema).caseFieldAssignment.useDeleteMany();

  const { data: types } = useClientQueries(schema).caseFieldTypes.useFindMany({
    orderBy: { type: "asc" },
  });

  const { data: existingCaseFields } = useClientQueries(
    schema
  ).caseFields.useFindMany({
    select: { id: true, systemName: true },
  });

  const { data: existingResultFields } = useClientQueries(
    schema
  ).resultFields.useFindMany({
    select: { id: true, systemName: true },
  });

  const existingSystemNames = useMemo(() => {
    const names: string[] = [];
    const exclude = casefield.systemName
      ? casefield.systemName.trim().toLowerCase()
      : null;
    existingCaseFields?.forEach((field) => {
      if (field.id === casefield.id) {
        return;
      }
      if (typeof field.systemName === "string") {
        const normalized = field.systemName.trim().toLowerCase();
        if (normalized && normalized !== exclude) {
          names.push(normalized);
        }
      }
    });
    existingResultFields?.forEach((field) => {
      if (typeof field.systemName === "string") {
        const normalized = field.systemName.trim().toLowerCase();
        if (normalized && normalized !== exclude) {
          names.push(normalized);
        }
      }
    });
    return Array.from(new Set(names));
  }, [
    existingCaseFields,
    existingResultFields,
    casefield.id,
    casefield.systemName,
  ]);

  const validationSchema = useMemo(
    () =>
      FormSchema.superRefine((data, ctx) => {
        const normalizedSystemName = data.systemName
          ? data.systemName.trim().toLowerCase()
          : null;
        if (
          normalizedSystemName &&
          existingSystemNames.includes(normalizedSystemName)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["systemName"],
            message: tCommon("fields.options.validation.systemNameError"),
          });
        }
      }),
    [FormSchema, existingSystemNames, tCommon]
  );

  const defaultFormValues = useMemo(() => {
    return {
      displayName: casefield.displayName,
      systemName: casefield.systemName,
      isEnabled: casefield.isEnabled,
      isRequired: casefield.isRequired,
      isRestricted: casefield.isRestricted,
      typeId: casefield.type?.id.toString(),
      hint: casefield.hint ? casefield.hint : "",
      generationGuidance: casefield.generationGuidance ?? "",
      defaultValue: casefield.defaultValue ?? undefined,
      isChecked: casefield.isChecked || false,
      minValue: casefield.minValue,
      maxValue: casefield.maxValue,
      fieldOptions: casefield.fieldOptions,
      initialHeight: casefield.initialHeight,
    };
  }, [
    casefield.displayName,
    casefield.systemName,
    casefield.isEnabled,
    casefield.isRequired,
    casefield.isRestricted,
    casefield.type?.id,
    casefield.hint,
    casefield.generationGuidance,
    casefield.defaultValue,
    casefield.isChecked,
    casefield.minValue,
    casefield.maxValue,
    casefield.fieldOptions,
    casefield.initialHeight,
  ]);

  const handleDropdownOptionsChange = (
    newOptions: FieldOptions[] | ((options: FieldOptions[]) => FieldOptions[])
  ) => {
    setDropdownOptions((prevOptions) => {
      return typeof newOptions === "function"
        ? newOptions(prevOptions)
        : newOptions;
    });
  };

  const handleDefaultChange = (selectedId: number) => {
    setDefaultItem(selectedId);
  };

  const handleEnabledChange = (itemId: number, isEnabled: boolean) => {
    // console.log(`Changing isEnabled for item ${itemId} to ${isEnabled}`);
    const newDropdownOptions = dropdownOptions.map((item) =>
      item.id === itemId ? { ...item, isEnabled } : item
    );
    setDropdownOptions(newDropdownOptions);
  };

  const handleIconChange = (itemId: number, iconId: number) => {
    // console.log(`Changing iconId for item ${itemId} to ${iconId}`);
    const newDropdownOptions = dropdownOptions.map((item) =>
      item.id === itemId ? { ...item, iconId } : item
    );
    // console.log("Updated Options:", newDropdownOptions);
    setDropdownOptions(newDropdownOptions);
  };

  const handleColorChange = (itemId: number, colorId: number) => {
    // console.log(`Changing colorId for item ${itemId} to ${colorId}`);
    const newDropdownOptions = dropdownOptions.map((item) =>
      item.id === itemId ? { ...item, colorId } : item
    );
    // console.log("Updated Options:", newDropdownOptions);
    setDropdownOptions(newDropdownOptions);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const inputValue = e.currentTarget.value.trim();

      if (inputValue && !error) {
        addDropdownOption(inputValue);
        e.currentTarget.value = "";
      }
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputValue = e.target.value.trim();

    const findInvalidChar = (input: string) => {
      const match = input.match(/[,\x00-\x1F]/);
      return match ? (match[0] === "," ? "," : "control character") : null;
    };

    // Function to check if the input value is unique
    const isUniqueInput = (input: string) => {
      return !dropdownOptions.some((option) => option.name === input);
    };

    // Check for valid characters
    const badChar = findInvalidChar(inputValue);
    if (inputValue && badChar) {
      setError(
        tCommon("fields.options.validation.invalidChars", { char: badChar })
      );
    } else if (!isUniqueInput(inputValue)) {
      // Check for uniqueness only if input is valid to avoid stacking messages
      setError("Option already exists. Please enter a unique option.");
    } else {
      // Clear error if input is valid and unique
      setError(null);
    }
  };

  const form = useForm<z.infer<typeof FormSchema>>({
    resolver: standardSchemaResolver(validationSchema),
    defaultValues: defaultFormValues,
  });

  useEffect(() => {
    if (open && !dropdownOptionsInitialized && casefield?.fieldOptions) {
      const transformedOptions = casefield.fieldOptions
        .map(({ fieldOption }) => ({
          id: fieldOption.id,
          name: fieldOption.name,
          iconId: fieldOption.iconId,
          iconColorId: fieldOption.iconColorId,
          isEnabled: fieldOption.isEnabled,
          isDefault: fieldOption.isDefault,
          order: fieldOption.order,
          iconName: fieldOption.icon ? fieldOption.icon.name : undefined,
          iconColorValue: fieldOption.iconColor
            ? fieldOption.iconColor.value
            : undefined,
          isDeleted: false,
          deletedAt: null,
          deletedById: null,
        }))
        .sort((a, b) => a.order - b.order);

      setDropdownOptions(transformedOptions);
      setInitialOptions(transformedOptions);
      setDropdownOptionsInitialized(true);

      const defaultItem = transformedOptions.find((option) => option.isDefault);
      if (defaultItem) {
        setDefaultItem(defaultItem.id);
      }
    }
  }, [open, casefield?.fieldOptions, dropdownOptionsInitialized]);

  useEffect(() => {
    if (dropdownOptions.length > 0) {
      const maxId = dropdownOptions.reduce(
        (max, item) => Math.max(max, item.id),
        0
      );
      // Never below an id seen in this edit, so a new option cannot take
      // the id of one removed in it
      setLastId((prev) => Math.max(prev, maxId));
    }
  }, [dropdownOptions]);

  useEffect(() => {
    if (open) {
      form.reset(defaultFormValues);
    }
  }, [open, defaultFormValues, form]);

  const {
    watch,
    control,
    formState: { errors },
  } = form;

  const addDropdownOption = (name: string) => {
    const newId = lastId + 1;
    setDropdownOptions((prevOptions) => {
      const isFirstOption = prevOptions.length === 0;
      if (isFirstOption) {
        setDefaultItem(newId);
      }
      return [
        ...prevOptions,
        {
          id: newId,
          name: name,
          isDefault: isFirstOption,
          iconColor: null,
          iconId: null,
          iconColorId: null,
          isEnabled: true,
          order: prevOptions.length + 1,
          isDeleted: false,
          deletedAt: null,
          deletedById: null,
        },
      ];
    });
    setLastId(newId);
  };

  const removeDropdownOption = (id: number) => {
    setDropdownOptions((prevOptions) => {
      const newOptions = prevOptions.filter((option) => option.id !== id);
      // Check if the removed item was the default, and reset default if necessary
      if (defaultItem === id && newOptions.length > 0) {
        setDefaultItem(newOptions[0].id); // Set new default to the first in the list
      } else if (newOptions.length === 0) {
        setDefaultItem(null);
      }
      return newOptions;
    });
  };

  useEffect(() => {
    if (open) {
      const foundType = types?.find((type) => type.id === casefield.type.id);
      setSelectedTypeName(foundType?.type);
      if (foundType && foundType.options) {
        try {
          const parsedOptions =
            typeof foundType.options === "string"
              ? JSON.parse(foundType.options)
              : foundType.options;
          setSelectedTypeOptions(parsedOptions);
        } catch (error) {
          console.error("Error parsing options:", error);
          setSelectedTypeOptions(null);
        }
      } else {
        setSelectedTypeOptions(null);
      }
    }
  }, [open, types, casefield.type.id]);

  const renderOptions = (options: any) => {
    const currentType = types?.find(
      (type) => type.id.toString() === watch("typeId")
    );
    const isIntegerType = currentType && currentType.type === "Integer";

    // Define help keys for dynamic options
    const dynamicOptionHelpKeys: Record<string, string> = {
      defaultValue: "caseField.defaultValue",
      isChecked: "caseField.isChecked",
      minValue: "caseField.minValue",
      maxValue: "caseField.maxValue",
      minIntegerValue: "caseField.minValue", // Assuming min/max Integer share same help text as Number
      maxIntegerValue: "caseField.maxValue", // Assuming min/max Integer share same help text as Number
      initialHeight: "caseField.initialHeight",
      dropdownOptions: "caseField.dropdownOptions",
    };

    return options.specificOptions.map(
      (option: { key: string; displayName: string }) => {
        const helpKey = dynamicOptionHelpKeys[option.key];
        return (
          <Controller
            key={option.key}
            name={option.key as keyof z.infer<typeof FormSchema>}
            control={form.control}
            render={({ field, fieldState }) => (
              <FormItem>
                <div className="items-center">
                  <FormLabel className="flex items-center">
                    {option.displayName}
                    {helpKey && <HelpPopover helpKey={helpKey} />}
                  </FormLabel>
                  <FormControl>
                    {option.key === "isChecked" ? (
                      <Switch
                        checked={!!field.value}
                        onCheckedChange={field.onChange}
                        className="mx-2"
                      />
                    ) : option.key.toLowerCase() === "dropdownoptions" ? (
                      <div>
                        <Input
                          placeholder={tCommon("placeholders.addAnOption")}
                          onChange={handleInputChange}
                          onKeyDown={handleKeyDown}
                          className="my-2"
                          data-testid="dropdown-option-input"
                        />
                        {error && (
                          <div className="text-sm text-destructive">
                            {error}
                          </div>
                        )}
                        <div className="max-h-48 overflow-auto">
                          <DraggableList
                            items={dropdownOptions}
                            setItems={handleDropdownOptionsChange}
                            onRemove={removeDropdownOption}
                            defaultItem={defaultItem}
                            setDefaultItem={handleDefaultChange}
                            handleEnabledChange={handleEnabledChange}
                            handleIconChange={handleIconChange}
                            handleColorChange={handleColorChange}
                            showDefault={
                              selectedTypeName?.toLowerCase() === "dropdown"
                            }
                          />
                        </div>
                      </div>
                    ) : option.key === "defaultValue" &&
                      selectedTypeName === "Text Long" ? (
                      <div className="min-h-[200px] rounded-lg ring-2 ring-muted">
                        <TipTapEditor
                          content={(() => {
                            try {
                              return field.value
                                ? JSON.parse(field.value as string)
                                : emptyEditorContent;
                            } catch {
                              return emptyEditorContent;
                            }
                          })()}
                          onUpdate={(content) => {
                            field.onChange(JSON.stringify(content));
                          }}
                          className="min-h-[200px]"
                        />
                      </div>
                    ) : option.key === "defaultValue" ? (
                      <Input
                        {...field}
                        type={selectedTypeName === "Link" ? "url" : "text"}
                        onChange={field.onChange}
                        value={(field.value ?? "") as string}
                      />
                    ) : option.key.includes("Value") ||
                      option.key === "initialHeight" ? (
                      <Input
                        {...field}
                        type="number"
                        step={
                          option.key === "initialHeight" || isIntegerType
                            ? "1"
                            : "0.01"
                        } // Ensure correct step for initialHeight
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          handleNumberInput(
                            e,
                            option.key,
                            (option.key === "initialHeight" || isIntegerType) ??
                              false // Ensure correct handling for initialHeight
                          )
                        }
                        value={
                          typeof field.value === "number" ? field.value : ""
                        }
                      />
                    ) : (
                      <Input
                        {...field}
                        type="text"
                        onChange={field.onChange}
                        value={(field.value ?? "") as string | number}
                      />
                    )}
                  </FormControl>
                  <FormMessage>{fieldState.error?.message}</FormMessage>
                </div>
              </FormItem>
            )}
          />
        );
      }
    );
  };

  function handleNumberInput(
    e: React.ChangeEvent<HTMLInputElement>,
    key: string,
    isInteger: boolean
  ) {
    const value = e.target.value;
    if (value === "") {
      form.setValue(key as keyof z.infer<typeof FormSchema>, null);
    } else {
      const numericValue = isInteger ? parseInt(value, 10) : parseFloat(value);
      if (!isNaN(numericValue)) {
        form.setValue(key as keyof z.infer<typeof FormSchema>, numericValue);
      } else {
        // Explicitly set to null if parsing fails
        form.setValue(key as keyof z.infer<typeof FormSchema>, null);
      }
    }
  }

  async function onSubmit(data: z.infer<typeof FormSchema>) {
    setIsSubmitting(true);

    const updatedDropdownOptions = dropdownOptions.map((option) => ({
      ...option,
      isDefault: option.id === defaultItem,
    }));

    // Map initial options by ID for faster lookup
    const initialOptionIds = initialOptions.map((option) => option.id);
    const updatedOptionIds = updatedDropdownOptions
      .filter((option) => initialOptionIds.includes(option.id))
      .map((option) => option.id);

    // Determine the new and updated options separately
    const newOptions = updatedDropdownOptions.filter(
      (option) => !initialOptionIds.includes(option.id)
    );
    const updatedOptions = updatedDropdownOptions.filter((option) =>
      initialOptionIds.includes(option.id)
    );
    const removedOptionIds = initialOptionIds.filter(
      (id) => !updatedOptionIds.includes(id)
    );

    // console.log(`Initial Options: ${JSON.stringify(initialOptions)}`);
    // console.log(`Dropdown Options: ${JSON.stringify(updatedDropdownOptions)}`);
    // console.log(`Default Item: ${JSON.stringify(defaultItem)}`);

    try {
      // Update the CaseField properties
      await updateCaseField({
        where: { id: casefield.id },
        data: {
          displayName: data.displayName,
          systemName: data.systemName,
          hint: data.hint,
          generationGuidance: data.generationGuidance?.trim() || null,
          isEnabled: data.isEnabled,
          isRequired: data.isRequired,
          isRestricted: data.isRestricted,
          defaultValue: data.defaultValue,
          isChecked: data.isChecked || false,
          minValue: data.minValue ?? null,
          maxValue: data.maxValue ?? null,
          initialHeight: data.initialHeight ?? null,
        },
      });

      // Update existing FieldOptions
      const updatePromises = updatedOptions.map((option, index) => {
        return updateFieldOptions({
          where: { id: option.id! },
          data: {
            name: option.name,
            iconId: option.iconId || undefined,
            iconColorId: option.iconColorId || undefined,
            isEnabled: option.isEnabled,
            isDefault: option.id === defaultItem,
            order: index + 1,
          },
        });
      });

      // Create new FieldOptions
      const createPromises = newOptions.map((option, index) =>
        createFieldOptions({
          data: {
            name: option.name,
            iconId: option.iconId || undefined,
            iconColorId: option.iconColorId || undefined,
            isEnabled: option.isEnabled,
            isDefault: option.id === defaultItem,
            order: updatedOptionIds.length + index + 1,
            caseFields: {
              create: {
                caseFieldId: casefield.id,
              },
            },
          },
        })
      );

      await Promise.all([...updatePromises, ...createPromises]);

      if (removedOptionIds.length > 0) {
        await deleteManyFieldAssignments({
          where: {
            caseFieldId: casefield.id,
            fieldOptionId: { in: removedOptionIds },
          },
        });
        // Retire only options no other field still uses
        await updateManyFieldOptions({
          data: { isDeleted: true },
          where: {
            id: { in: removedOptionIds },
            caseFields: { none: {} },
            resultFields: { none: {} },
          },
        });
      }

      setIsSubmitting(false);
      onClose();
    } catch (err: any) {
      if (isUniqueConstraintError(err)) {
        form.setError("systemName", {
          type: "custom",
          message: tCommon("fields.options.validation.systemNameError"),
        });
      } else {
        form.setError("root", {
          type: "custom",
          message: tCommon("errors.unknown"),
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent
        key={casefield.id}
        className="sm:max-w-[600px] lg:max-w-[1000px]"
        data-testid="case-field-dialog"
      >
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(onSubmit)}
            className="space-y-4"
            data-testid="case-field-form"
          >
            <DialogHeader>
              <DialogTitle>{t("title")}</DialogTitle>
              <DialogDescription className="sr-only">
                {t("title")}
              </DialogDescription>
            </DialogHeader>
            <FormField
              control={form.control}
              name="displayName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {tCommon("fields.displayName")}
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                    <HelpPopover helpKey="caseField.displayName" />
                  </FormLabel>
                  <FormControl>
                    <Input {...field} data-testid="case-field-display-name" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="systemName"
              disabled
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    <span>{tCommon("fields.systemName")}</span>
                    <HelpPopover helpKey="caseField.systemName" />
                  </FormLabel>
                  <div className="text-sm text-muted-foreground">
                    {tCommon("fields.hints.systemName")}
                  </div>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="hint"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {tCommon("fields.hint")}
                    <HelpPopover helpKey="caseField.hint" />
                  </FormLabel>
                  <FormControl>
                    <Input {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="generationGuidance"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {tCommon("fields.generationGuidance")}
                    <HelpPopover helpKey="caseField.generationGuidance" />
                  </FormLabel>
                  <FormControl>
                    <Textarea
                      data-testid="case-field-generation-guidance"
                      rows={3}
                      maxLength={FIELD_GUIDANCE_MAX_LENGTH}
                      placeholder={tCommon(
                        "fields.placeholders.generationGuidance"
                      )}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="flex w-full items-center space-x-8">
              <FormField
                control={form.control}
                name="isEnabled"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center space-y-0 space-x-3">
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <FormLabel className="ms-2 flex items-center">
                      {tCommon("fields.enabled")}
                      <HelpPopover helpKey="caseField.enabled" />
                    </FormLabel>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="isRequired"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center space-y-0 space-x-3">
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <FormLabel className="ms-2 flex items-center">
                      {tCommon("fields.required")}
                      <HelpPopover helpKey="caseField.required" />
                    </FormLabel>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="isRestricted"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center space-y-0 space-x-3">
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    </FormControl>
                    <FormLabel className="ms-2 flex items-center">
                      {tCommon("fields.restricted")}
                      <HelpPopover helpKey="caseField.restricted" />
                    </FormLabel>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <FormField
              control={form.control}
              name="typeId"
              render={({ field: _field }) => (
                <FormItem>
                  <FormLabel className="flex items-center space-x-2 whitespace-nowrap">
                    <div className="flex items-center">
                      <span>{tCommon("fields.fieldType")}</span>
                      <HelpPopover helpKey="caseField.fieldType" />
                    </div>
                    <div className="text-sm text-muted-foreground">
                      {tCommon("fields.hints.fieldType")}
                    </div>
                  </FormLabel>
                  <FormControl>
                    <Controller
                      control={control}
                      name="typeId"
                      disabled
                      render={() => (
                        <Select disabled>
                          <SelectTrigger>
                            <SelectValue placeholder={casefield.type.type} />
                          </SelectTrigger>
                        </Select>
                      )}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {selectedTypeOptions && renderOptions(selectedTypeOptions)}
            <DialogFooter>
              {errors.root && (
                <div
                  className=" bg-destructive p-2 text-sm text-destructive-foreground"
                  role="alert"
                >
                  {errors.root.message}
                </div>
              )}
              <Button
                variant="outline"
                type="button"
                onClick={onClose}
                data-testid="case-field-cancel-button"
              >
                {tCommon("cancel")}
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting}
                data-testid="case-field-submit-button"
              >
                {isSubmitting
                  ? tCommon("actions.submitting")
                  : tCommon("actions.submit")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
