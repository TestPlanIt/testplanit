"use client";
/* eslint-disable react-hooks/incompatible-library */
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { FirstDefaultNotice } from "@/components/admin/FirstDefaultNotice";
import { schema } from "~/zenstack/schema";
import type { Projects } from "~/zenstack/models";
import { useCallback, useEffect, useState } from "react";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod/v4";

import {
  DraggableField,
  DraggableList,
} from "@/components/DraggableCaseFields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProjectIcon } from "@/components/ProjectIcon";
import { MultiAsyncCombobox } from "@/components/ui/multi-async-combobox";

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

import { SelectScrollable } from "@/components/SelectScrollableCaseFields";
import { HelpPopover } from "@/components/ui/help-popover";
import { PromptConfigSelect } from "@/components/PromptConfigSelect";
import { Switch } from "@/components/ui/switch";
import { Asterisk } from "lucide-react";
import { useTranslations } from "next-intl";
import { isUniqueConstraintError } from "~/lib/utils/errors";

interface AddTemplateProps {
  open: boolean;
  onClose: () => void;
}

export function AddTemplate({ open, onClose }: AddTemplateProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const t = useTranslations("admin.templates.add");
  const tTemplates = useTranslations("admin.templates");
  const tCommon = useTranslations("common");

  const FormSchema: any = z.object({
    name: z.string().min(2, {
      message: tCommon("fields.validation.nameRequired"),
    }),
    isDefault: z.boolean().prefault(false),
    isEnabled: z.boolean().prefault(false),
    promptConfigId: z.string().nullable().optional(),
    projects: z.array(z.number()).optional(),
    caseFields: z.array(z.number()).optional(),
    resultFields: z.array(z.number()).optional(),
  });

  const [availableCaseFields, setAvailableCaseFields] = useState<
    DraggableField[]
  >([]);
  const [selectedCaseFields, setSelectedCaseFields] = useState<
    DraggableField[]
  >([]);
  const [availableResultFields, setAvailableResultFields] = useState<
    DraggableField[]
  >([]);
  const [selectedResultFields, setSelectedResultFields] = useState<
    DraggableField[]
  >([]);

  const { mutateAsync: createTemplate } =
    useClientQueries(schema).templates.useCreate();

  // The first row of a catalog with no default becomes it (the DB also
  // refuses to let a catalog lose its default once it has one).
  const { data: currentDefault, isLoading: defaultLoading } = useClientQueries(
    schema
  ).templates.useFindFirst({
    where: { isDefault: true, isDeleted: false },
  });
  const mustBeDefault = !defaultLoading && !currentDefault;
  const { mutateAsync: createTemplateProjectAssignment } =
    useClientQueries(schema).templateProjectAssignment.useCreateMany();
  const { mutateAsync: createTemplateCaseAssignment } =
    useClientQueries(schema).templateCaseAssignment.useCreateMany();
  const { mutateAsync: createTemplateResultAssignment } =
    useClientQueries(schema).templateResultAssignment.useCreateMany();

  const { data: projects } = useClientQueries(schema).projects.useFindMany({
    where: { isDeleted: false },
    orderBy: { name: "asc" },
  });

  type ProjectOption = NonNullable<typeof projects>[number];

  const fetchProjectOptions = useCallback(
    (query: string, page: number, pageSize: number) => {
      const q = query.toLowerCase();
      const filtered = (projects ?? []).filter((project) =>
        project.name.toLowerCase().includes(q)
      );
      return Promise.resolve({
        results: filtered.slice(page * pageSize, page * pageSize + pageSize),
        total: filtered.length,
      });
    },
    [projects]
  );

  const { data: caseFields } = useClientQueries(schema).caseFields.useFindMany({
    where: { isDeleted: false, isEnabled: true },
    orderBy: { displayName: "asc" },
  });

  const { data: resultFields } = useClientQueries(
    schema
  ).resultFields.useFindMany({
    where: { isDeleted: false, isEnabled: true },
    orderBy: { displayName: "asc" },
  });

  // The Jira-panel toggle is only offered when the system has an active Jira
  // integration — without one the panel can never show field data.
  const { data: activeJiraIntegration } = useClientQueries(
    schema
  ).integration.useFindFirst({
    where: { provider: "JIRA", status: "ACTIVE", isDeleted: false },
    select: { id: true },
  });

  const form = useForm<z.infer<typeof FormSchema>>({
    resolver: standardSchemaResolver(FormSchema),
    defaultValues: {
      name: "",
      promptConfigId: null,
      projects: [],
      caseFields: [],
      resultFields: [],
    },
  });

  const {
    watch,
    setValue,
    control,
    formState: { errors },
  } = form;

  const isDefault = watch("isDefault");

  useEffect(() => {
    if (isDefault) {
      setValue("isEnabled", true);
    }
  }, [isDefault, setValue]);

  useEffect(() => {
    if (mustBeDefault) {
      setValue("isDefault", true);
    }
  }, [mustBeDefault, setValue]);

  useEffect(() => {
    setAvailableCaseFields(
      caseFields?.map((cf) => ({ id: cf.id, label: cf.displayName })) || []
    );
    setAvailableResultFields(
      resultFields?.map((rf) => ({ id: rf.id, label: rf.displayName })) || []
    );
  }, [caseFields, resultFields]);

  const handleAddField = (field: any, type: string) => {
    // console.log(`adding ${field.label} to ${type} fields`);
    if (type === "case") {
      setSelectedCaseFields((prev) => [...prev, field]);
      setAvailableCaseFields((prev) => prev.filter((f) => f.id !== field.id));
    } else {
      setSelectedResultFields((prev) => [...prev, field]);
      setAvailableResultFields((prev) => prev.filter((f) => f.id !== field.id));
    }
  };

  // Flip whether the field starts selected in the Generate Test Cases wizard.
  const handleToggleGenerateDefault = (id: string | number) => {
    setSelectedCaseFields((prev) =>
      prev.map((f) =>
        f.id === id
          ? { ...f, generateDefaultEnabled: f.generateDefaultEnabled === false }
          : f
      )
    );
  };

  // Flip whether the field's value is shown in the Jira plugin panel.
  const handleToggleJiraPanel = (id: string | number) => {
    setSelectedCaseFields((prev) =>
      prev.map((f) =>
        f.id === id
          ? { ...f, jiraPanelEnabled: f.jiraPanelEnabled !== true }
          : f
      )
    );
  };

  const handleRemoveField = (id: number, type: string) => {
    // console.log(`removing ID: ${id} from ${type} fields`);

    if (type === "case") {
      const foundField = availableCaseFields.find((f) => f.id === id);
      // console.log("Found in available (should be null):", foundField);
      setSelectedCaseFields((prev) => {
        const newSelected = prev.filter((f) => f.id !== id);
        // console.log("New selectedCaseFields:", newSelected);
        return newSelected;
      });

      if (!foundField) {
        setAvailableCaseFields((prev) => {
          const newAvailable = [
            ...prev,
            ...selectedCaseFields.filter((f) => f.id === id),
          ];
          // console.log("New availableCaseFields:", newAvailable);
          return newAvailable;
        });
      }
    } else {
      const foundField = availableResultFields.find((f) => f.id === id);
      // console.log("Found in available (should be null):", foundField);
      setSelectedResultFields((prev) => {
        const newSelected = prev.filter((f) => f.id !== id);
        // console.log("New selectedResultFields:", newSelected);
        return newSelected;
      });

      if (!foundField) {
        setAvailableResultFields((prev) => {
          const newAvailable = [
            ...prev,
            ...selectedResultFields.filter((f) => f.id === id),
          ];
          // console.log("New availableResultFields:", newAvailable);
          return newAvailable;
        });
      }
    }
  };

  async function onSubmit(data: z.infer<typeof FormSchema>) {
    setIsSubmitting(true);
    try {
      // The single-default DB trigger (tpl_single_default_templates) clears the
      // previous default atomically.
      const newTemplate = await createTemplate({
        data: {
          templateName: data.name,
          isDefault: data.isDefault || mustBeDefault,
          isEnabled: data.isEnabled,
          promptConfigId: data.promptConfigId ?? null,
        },
      });

      if (Array.isArray(data.caseFields)) {
        await createTemplateCaseAssignment({
          data: selectedCaseFields.map((field, index) => ({
            caseFieldId: Number(field.id),
            templateId: newTemplate!.id,
            order: index + 1,
            generateDefaultEnabled: field.generateDefaultEnabled !== false,
            jiraPanelEnabled: field.jiraPanelEnabled === true,
          })),
        });
      }

      if (Array.isArray(data.resultFields)) {
        await createTemplateResultAssignment({
          data: selectedResultFields.map((field, index) => ({
            resultFieldId: Number(field.id),
            templateId: newTemplate!.id,
            order: index + 1,
          })),
        });
      }

      if (data.isDefault || mustBeDefault) {
        if (Array.isArray(projects)) {
          await createTemplateProjectAssignment({
            data: projects.map((project: Projects) => ({
              projectId: project.id,
              templateId: newTemplate!.id,
            })),
          });
        }
      }

      if (Array.isArray(data.projects)) {
        await createTemplateProjectAssignment({
          data: data.projects.map((projectId: number) => ({
            projectId: projectId,
            templateId: newTemplate!.id,
          })),
        });
      }

      onClose();
      setIsSubmitting(false);
    } catch (err: any) {
      if (isUniqueConstraintError(err)) {
        form.setError("name", {
          type: "custom",
          message: tCommon("errors.nameExists"),
        });
      } else {
        form.setError("root", {
          type: "custom",
          message: tCommon("errors.unknown"),
        });
      }
      setIsSubmitting(false);
      return;
    }
  }

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent
        className="sm:max-w-[600px] lg:max-w-[1000px]"
        data-testid="template-dialog"
      >
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(onSubmit)}
            className="space-y-4"
            data-testid="template-form"
          >
            <DialogHeader>
              <DialogTitle>{t("title")}</DialogTitle>
              <DialogDescription className="sr-only">
                {t("title")}
              </DialogDescription>
            </DialogHeader>
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {tCommon("name")}
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                    <HelpPopover helpKey="template.name" />
                  </FormLabel>
                  <FormControl>
                    <Input
                      placeholder={tCommon("placeholders.name")}
                      data-testid="template-name-input"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="flex items-center space-x-8">
              <FormField
                control={form.control}
                defaultValue={true}
                name="isEnabled"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center space-y-0 space-x-3">
                    <FormLabel className="flex items-center">
                      {tCommon("fields.enabled")}
                      <HelpPopover helpKey="template.isEnabled" />
                    </FormLabel>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        disabled={isDefault}
                        data-testid="template-enabled-switch"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="isDefault"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center space-y-0 space-x-3">
                    <FormLabel className="mt-0! flex items-center">
                      {tCommon("fields.default")}
                      <HelpPopover helpKey="template.isDefault" />
                    </FormLabel>
                    <FormControl>
                      <Switch
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        disabled={mustBeDefault}
                        data-testid="template-default-switch"
                      />
                    </FormControl>
                    {isDefault && (
                      <div className="ms-2 flex items-center">
                        <FormMessage>{t("defaultTemplateHint")}</FormMessage>
                      </div>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            {mustBeDefault && <FirstDefaultNotice />}

            <FormField
              control={form.control}
              name="promptConfigId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {tCommon("fields.promptConfig")}
                    <HelpPopover helpKey="template.promptConfig" />
                  </FormLabel>
                  <FormControl>
                    <PromptConfigSelect
                      value={field.value}
                      onChange={field.onChange}
                      noneLabel={tTemplates("promptConfigNone")}
                      ariaLabel={tCommon("fields.promptConfig")}
                      className="w-full"
                      data-testid="template-prompt-config-select"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="caseFields"
              render={({ field: _field }) => (
                <FormItem>
                  <div className="flex items-center space-x-2">
                    <FormLabel className="flex items-center">
                      {tCommon("fields.caseFields")}
                      <HelpPopover helpKey="template.caseFields" />
                    </FormLabel>
                    <SelectScrollable
                      fields={availableCaseFields}
                      onAddField={handleAddField}
                      type="case"
                    />
                  </div>
                  <FormControl>
                    <div className="max-h-48 overflow-y-auto">
                      <DraggableList
                        items={selectedCaseFields}
                        setItems={setSelectedCaseFields}
                        onRemove={(item) =>
                          handleRemoveField(Number(item), "case")
                        }
                        onToggleGenerateDefault={handleToggleGenerateDefault}
                        onToggleJiraPanel={
                          activeJiraIntegration
                            ? handleToggleJiraPanel
                            : undefined
                        }
                      />
                    </div>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="resultFields"
              render={({ field: _field }) => (
                <FormItem>
                  <div className="flex items-center space-x-2">
                    <FormLabel className="flex items-center">
                      {tCommon("fields.resultFields")}
                      <HelpPopover helpKey="template.resultFields" />
                    </FormLabel>
                    <SelectScrollable
                      fields={availableResultFields}
                      onAddField={handleAddField}
                      type="result"
                    />
                  </div>
                  <FormControl>
                    <div className="max-h-48 overflow-y-auto">
                      <DraggableList
                        items={selectedResultFields}
                        setItems={setSelectedResultFields}
                        onRemove={(item) =>
                          handleRemoveField(Number(item), "result")
                        }
                      />
                    </div>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="projects"
              render={() => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {tCommon("fields.projects")}
                    <HelpPopover helpKey="template.projects" />
                  </FormLabel>
                  <FormControl>
                    <Controller
                      control={control}
                      name="projects"
                      render={({ field }) => {
                        const selectedProjects = (projects ?? []).filter(
                          (project) => field.value?.includes(project.id)
                        );
                        return (
                          <MultiAsyncCombobox<ProjectOption>
                            value={selectedProjects}
                            ariaLabel={tCommon("fields.projects")}
                            onValueChange={(selected) =>
                              field.onChange(
                                selected.map((project) => project.id)
                              )
                            }
                            fetchOptions={fetchProjectOptions}
                            renderOption={(project) => (
                              <div className="flex min-w-0 items-center gap-2">
                                <ProjectIcon
                                  iconUrl={project.iconUrl}
                                  width={16}
                                  height={16}
                                />
                                <span className="truncate">{project.name}</span>
                              </div>
                            )}
                            renderSelectedOption={(project) => (
                              <span>{project.name}</span>
                            )}
                            getOptionValue={(project) => project.id}
                            getOptionLabel={(project) => project.name}
                            placeholder={tCommon("fields.projects")}
                            className="w-full"
                            pageSize={20}
                            showTotal
                          />
                        );
                      }}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <DialogFooter>
              {errors.root && (
                <div
                  className=" bg-destructive p-2 text-sm text-destructive-foreground"
                  role="alert"
                  data-testid="template-form-error"
                >
                  {errors.root.message}
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
                disabled={isSubmitting}
                data-testid="template-cancel-button"
              >
                {tCommon("cancel")}
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting}
                data-testid="template-submit-button"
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
