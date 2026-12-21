"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Form, FormControl, FormItem, FormLabel } from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { AlertCircle, Asterisk, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { DynamicJiraField } from "./dynamic-jira-field";
import {
  buildJiraFieldsSchema,
  isJiraContentField,
  isJiraSprintField,
  jiraDefaultFormValue,
  type JiraFieldSchemaInfo,
  jiraIdRef,
  jiraMilestoneFormValue,
} from "./jira-field-types";
import type { TrackerMilestoneRef } from "./tracker-milestone";
import { apiFetch } from "~/lib/basePath";

interface JiraField {
  key: string;
  name: string;
  required: boolean;
  schema: {
    type: string;
    items?: string;
    system?: string;
    custom?: string;
  };
  allowedValues?: Array<{
    id: string;
    name?: string;
    value?: string;
    description?: string;
  }>;
  hasDefaultValue?: boolean;
  defaultValue?: any;
  autoCompleteUrl?: string;
}

interface JiraProject {
  id: string;
  key: string;
  name: string;
}

interface CreateIssueJiraFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  integrationId: number;
  projectIntegrationId: string;
  /** @deprecated Use projectIntegrationId — kept for backward compat */
  projectKey?: string;
  /** @deprecated Use projectIntegrationId — kept for backward compat */
  issueTypeId?: string;
  onIssueCreated?: (issue: any) => void;
  /** Link the created issue to this failure signature (server-side, idempotent). */
  failureSignatureId?: number;
  defaultValues?: {
    title?: string;
    /**
     * Either a plain string OR a TipTap doc value (object with
     * `{ type: "doc", content: [...] }`). The TipTap editor on the
     * description field accepts both and the Jira create-issue endpoint
     * passes the value through as-is for the adapter's tiptapToAdf to
     * handle (D-15 — INT-05 ships the body as a TipTap doc and lets
     * the per-tracker serialization happen at the adapter boundary).
     */
    description?: string | Record<string, unknown> | null;
  };
  /** The synced Jira release or sprint the form starts with chosen. */
  trackerMilestone?: TrackerMilestoneRef;
}

export function CreateIssueJiraForm({
  open,
  onOpenChange,
  projectId,
  integrationId,
  projectIntegrationId,
  projectKey: _legacyProjectKey,
  issueTypeId: _legacyIssueTypeId,
  onIssueCreated,
  failureSignatureId,
  defaultValues,
  trackerMilestone,
}: CreateIssueJiraFormProps) {
  const t = useTranslations();
  const [isLoading, setIsLoading] = useState(false);
  const [fields, setFields] = useState<JiraField[]>([]);
  const [fieldsLoading, setFieldsLoading] = useState(false);
  const [issueTypesLoading, setIssueTypesLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issueTypes, setIssueTypes] = useState<
    Array<{ id: string; name: string }>
  >([]);
  const [selectedIssueType, setSelectedIssueType] = useState<string>("");
  const [selectedProjectKey, setSelectedProjectKey] = useState<string>("");

  // Fetch linked IntegrationProject records instead of all external projects
  const { data: integrationProjects, isLoading: projectsLoading } =
    useClientQueries(schema).integrationProject.useFindMany(
      {
        where: {
          projectIntegrationId,
          isActive: true,
        },
        orderBy: [{ isDefault: "desc" }, { externalProjectName: "asc" }],
      },
      { enabled: !!projectIntegrationId }
    );

  // Convert IntegrationProject records to JiraProject shape for the selector
  const projects = useMemo<JiraProject[]>(() => {
    if (!integrationProjects) return [];
    return integrationProjects.map((ip) => ({
      id: ip.externalProjectId,
      key: ip.externalProjectKey,
      name: ip.externalProjectName,
    }));
  }, [integrationProjects]);

  // Auto-select the default project and its issue type when data loads
  useEffect(() => {
    if (!open || !integrationProjects || integrationProjects.length === 0)
      return;
    if (selectedProjectKey) return; // Already selected

    const defaultProject =
      integrationProjects.find((ip) => ip.isDefault) || integrationProjects[0];
    setSelectedProjectKey(defaultProject.externalProjectKey);
    if (defaultProject.defaultIssueType) {
      setSelectedIssueType(defaultProject.defaultIssueType);
    }
  }, [open, integrationProjects, selectedProjectKey]);

  // When project selection changes, update the default issue type from IntegrationProject
  useEffect(() => {
    if (!selectedProjectKey || !integrationProjects) return;
    const ip = integrationProjects.find(
      (p) => p.externalProjectKey === selectedProjectKey
    );
    if (ip?.defaultIssueType) {
      setSelectedIssueType(ip.defaultIssueType);
    }
  }, [selectedProjectKey, integrationProjects]);

  // Reset state when dialog closes
  useEffect(() => {
    if (!open) {
      setSelectedProjectKey("");
      setSelectedIssueType("");
      setFields([]);
      setIssueTypes([]);
    }
  }, [open]);

  // Fetch issue types when project changes
  useEffect(() => {
    const fetchIssueTypes = async () => {
      if (!open || !selectedProjectKey) return;

      setIssueTypesLoading(true);
      try {
        const response = await apiFetch(
          `/api/integrations/${integrationId}/issue-types?projectKey=${selectedProjectKey}`
        );

        if (response.ok) {
          const data = await response.json();
          setIssueTypes(data.issueTypes || []);

          // Set issue type: use per-project default from IntegrationProject, or first available
          if (data.issueTypes?.length > 0) {
            const ip = integrationProjects?.find(
              (p) => p.externalProjectKey === selectedProjectKey
            );
            const perProjectDefault = ip?.defaultIssueType;
            const defaultType = perProjectDefault
              ? data.issueTypes.find((t: any) => t.id === perProjectDefault)
              : null;
            setSelectedIssueType(defaultType?.id || data.issueTypes[0].id);
          } else {
            setSelectedIssueType("");
          }
        }
      } catch (error) {
        console.error("Failed to fetch issue types:", error);
      } finally {
        setIssueTypesLoading(false);
      }
    };

    void fetchIssueTypes();
  }, [open, selectedProjectKey, integrationId, integrationProjects]);

  // Fetch fields based on issue type
  useEffect(() => {
    const fetchFields = async () => {
      if (!selectedIssueType || !selectedProjectKey) return;

      setFieldsLoading(true);
      setError(null);

      try {
        const response = await apiFetch(
          `/api/integrations/${integrationId}/issue-type-fields?projectKey=${selectedProjectKey}&issueTypeId=${selectedIssueType}`
        );

        if (!response.ok) {
          throw new Error("Failed to fetch issue fields");
        }

        const data = await response.json();

        // Fields to exclude from user input (system-managed or handled separately)
        const excludedFields = [
          "development", // System-managed: links to commits/branches
          "attachment", // Handled after creation
          "issuelinks", // Handled separately
          "rank", // System-managed: internal ranking
          "worklog", // Added after creation
          "comment", // Added after creation
          "votes", // System field
          "watches", // System field
          "subtasks", // Handled separately
          "resolutiondate", // System field
          "lastviewed", // System field
          "created", // System field
          "updated", // System field
          "creator", // System field
          "resolution", // Set through workflow
          "aggregatetimeestimate", // Calculated field
          "aggregatetimeoriginalestimate", // Calculated field
          "aggregatetimespent", // Calculated field
          "statuscategorychangedate", // System field
          "parent", // For subtasks, handled separately
        ];

        // Filter out excluded fields
        let filteredFields = data.fields.filter((f: JiraField) => {
          // Check if field is in excluded list
          if (excludedFields.includes(f.key.toLowerCase())) {
            return false;
          }
          // Also filter out fields with unclear/problematic types
          const fieldNameLower = f.name.toLowerCase();
          if (
            fieldNameLower.includes("design") ||
            fieldNameLower.includes("vulnerability") ||
            fieldNameLower.includes("rank") ||
            fieldNameLower.includes("development")
          ) {
            return false;
          }
          return true;
        });

        // Find summary and description fields
        const summaryField = filteredFields.find(
          (f: JiraField) => f.key === "summary"
        );
        const descriptionField = filteredFields.find(
          (f: JiraField) => f.key === "description"
        );

        // Remove summary and description from the array to re-add them at the top
        filteredFields = filteredFields.filter(
          (f: JiraField) => f.key !== "summary" && f.key !== "description"
        );

        const orderedFields = [];

        // Add summary first (always required)
        if (summaryField) {
          orderedFields.push(summaryField);
        } else {
          orderedFields.push({
            key: "summary",
            name: "Summary",
            required: true,
            schema: { type: "string" },
          });
        }

        // Add description second with richtext type for TipTap
        if (descriptionField) {
          orderedFields.push({
            ...descriptionField,
            schema: { ...descriptionField.schema, type: "richtext" },
          });
        } else {
          orderedFields.push({
            key: "description",
            name: "Description",
            required: false,
            schema: { type: "richtext" },
          });
        }

        // Add the rest of the fields
        orderedFields.push(...filteredFields);

        setFields(orderedFields);
      } catch (error) {
        console.error("Failed to fetch fields:", error);
        setError(t("issues.failedToFetchFields"));
      } finally {
        setFieldsLoading(false);
      }
    };

    if (open && selectedProjectKey && selectedIssueType) {
      void fetchFields();
    }
  }, [open, selectedProjectKey, selectedIssueType, integrationId, t]);

  // Initialize form with dynamic schema. `description` may be a TipTap
  // doc object — pass it through; the TipTap editor in DynamicJiraField
  // accepts both shapes.
  const initialDescription =
    defaultValues?.description !== undefined &&
    defaultValues?.description !== null
      ? defaultValues.description
      : "";
  const form = useForm<any>({
    resolver:
      fields.length > 0
        ? standardSchemaResolver(buildJiraFieldsSchema(fields))
        : undefined,
    defaultValues: {
      summary: defaultValues?.title || "",
      description: initialDescription,
    },
  });

  // Update form values when fields change
  // Filled once per set of fields: callers pass a new defaults object on
  // every render, and a refill would replace what has been typed.
  const filledForFieldsRef = useRef<JiraField[] | null>(null);
  useEffect(() => {
    if (fields.length > 0 && filledForFieldsRef.current !== fields) {
      filledForFieldsRef.current = fields;
      const newDefaults: Record<string, any> = {
        summary: defaultValues?.title || "",
        description: initialDescription,
      };

      // Set default values from field metadata
      fields.forEach((field) => {
        if (field.hasDefaultValue && field.defaultValue !== undefined) {
          newDefaults[field.key] = jiraDefaultFormValue(
            field,
            field.defaultValue
          );
        }
        if (trackerMilestone?.integrationId === integrationId) {
          const milestoneValue = jiraMilestoneFormValue(
            field,
            trackerMilestone
          );
          if (milestoneValue !== undefined) {
            newDefaults[field.key] = milestoneValue;
          }
        }
      });

      form.reset(newDefaults);
    }
  }, [
    fields,
    defaultValues,
    form,
    initialDescription,
    trackerMilestone,
    integrationId,
  ]);

  const knownSprint = useMemo(
    () =>
      trackerMilestone?.kind === "ITERATION" &&
      trackerMilestone.integrationId === integrationId
        ? { id: trackerMilestone.externalId, name: trackerMilestone.name }
        : undefined,
    [trackerMilestone, integrationId]
  );

  const onSubmit = async (data: any) => {
    setIsLoading(true);
    setError(null);

    try {
      // Transform form data to Jira API format
      const jiraData = {
        projectId: selectedProjectKey,
        issueType: selectedIssueType,
        title: data.summary,
        description: data.description, // This will be TipTap JSON, adapter will convert to ADF
        customFields: {} as Record<string, any>,
        // Internal TestPlanIt project for the stored issue
        testplanitProjectId: projectId,
        ...(failureSignatureId
          ? { failureSignatureId: String(failureSignatureId) }
          : {}),
      };

      // Add other fields
      fields.forEach((field) => {
        const value = data[field.key];
        if (
          field.key !== "summary" &&
          field.key !== "description" &&
          value !== undefined &&
          value !== null &&
          value !== ""
        ) {
          // Handle special field types
          if (isJiraSprintField(field)) {
            jiraData.customFields[field.key] = Number(data[field.key]);
          } else if (
            field.schema.type === "priority" ||
            field.schema.type === "option"
          ) {
            jiraData.customFields[field.key] = { id: data[field.key] };
          } else if (field.schema.type === "user") {
            jiraData.customFields[field.key] = { accountId: data[field.key] };
          } else if (
            field.schema.type === "array" &&
            field.schema.items === "user"
          ) {
            jiraData.customFields[field.key] = data[field.key].map(
              (accountId: string) => ({ accountId })
            );
          } else if (
            field.schema.type === "array" &&
            ["component", "version", "option"].includes(
              field.schema.items ?? ""
            )
          ) {
            jiraData.customFields[field.key] = data[field.key].map(jiraIdRef);
          } else {
            jiraData.customFields[field.key] = data[field.key];
          }
        }
      });

      const response = await apiFetch(
        `/api/integrations/${integrationId}/create-issue`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(jiraData),
        }
      );

      if (!response.ok) {
        const errorData = await response.json();
        const summary = errorData.error || "Failed to create issue";
        throw new Error(
          errorData.details ? `${summary}: ${errorData.details}` : summary
        );
      }

      const createdIssue = await response.json();

      if (createdIssue.reporterRejected) {
        toast.warning(t("issues.created"), {
          description: t("issues.createdReporterRejected"),
          duration: 15000,
        });
      }

      onIssueCreated?.(createdIssue);
      onOpenChange(false);
      form.reset();
    } catch (error) {
      console.error("Failed to create issue:", error);
      setError(
        error instanceof Error ? error.message : t("issues.failedToCreateIssue")
      );
    } finally {
      setIsLoading(false);
    }
  };

  const isLeftField = (field: JiraFieldSchemaInfo) =>
    field.required || isJiraContentField(field);

  const renderField = (field: JiraFieldSchemaInfo) => (
    <DynamicJiraField
      key={field.key}
      field={field}
      form={form}
      integrationId={integrationId}
      projectKey={selectedProjectKey}
      knownSprint={knownSprint}
    />
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* A fixed height: the form fills most of the window once its fields
          have loaded, so the dialog does not open small and then grow. The
          second row takes what the header leaves. */}
      <DialogContent className="max-h-[90vh] min-h-[90vh] max-w-2xl grid-rows-[auto_1fr] overflow-y-auto lg:max-w-6xl">
        <DialogHeader>
          <DialogTitle>{t("issues.createIssueInJira")}</DialogTitle>
          <DialogDescription>
            {t("issues.fillInRequiredFields")}
          </DialogDescription>
        </DialogHeader>

        {!selectedProjectKey && !projectsLoading && projects.length === 0 ? (
          <Alert variant="destructive" className="self-start">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>{t("issues.integrationNotConfigured")}</AlertTitle>
            <AlertDescription>
              {t("issues.integrationNotConfiguredDescription")}
            </AlertDescription>
          </Alert>
        ) : error ? (
          <Alert variant="destructive" className="self-start">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : projectsLoading ||
          issueTypesLoading ||
          fieldsLoading ||
          // Cover render gaps between the chained projects → issue-types → fields
          // effects so the spinner stays continuous until the form is ready.
          (projects.length > 0 && fields.length === 0) ? (
          <div className="flex items-center justify-center p-8">
            <Loader2 className="h-8 w-8 animate-spin" />
          </div>
        ) : (
          <Form {...form}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                e.stopPropagation();
                void form.handleSubmit(onSubmit)(e);
              }}
              className="flex flex-col space-y-4"
              autoComplete="off"
            >
              {/* Required fields and what the issue says on one side, the
                  optional filing fields on the other; one column on a narrow
                  window. */}
              <div
                className="grid gap-6 lg:grid-cols-[3fr_2fr] lg:has-[>div:last-child:empty]:grid-cols-1"
                data-testid="create-jira-issue-columns"
              >
                <div className="min-w-0 space-y-4">
                  {/* Project Selector — hide when only one project is available
                  since selection is automatic */}
                  {projects.length > 1 && (
                    <FormItem>
                      <FormLabel className="inline-flex items-center gap-0.5">
                        {t("issues.externalProject")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                      </FormLabel>
                      <Select
                        value={selectedProjectKey}
                        onValueChange={(value) => {
                          setSelectedProjectKey(value);
                          // Reset issue type and fields when project changes
                          setSelectedIssueType("");
                          setFields([]);
                        }}
                        disabled={projectsLoading}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue
                              placeholder={t("common.aria.selectProject")}
                            />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {projects.map((project) => (
                            <SelectItem key={project.id} value={project.key}>
                              {project.name} {`(${project.key})`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormItem>
                  )}

                  {/* Issue Type Selector */}
                  {issueTypes.length > 0 && (
                    <FormItem>
                      <FormLabel className="inline-flex items-center gap-0.5">
                        {t("issues.issueType")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                      </FormLabel>
                      <Select
                        value={selectedIssueType}
                        onValueChange={setSelectedIssueType}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue
                              placeholder={t("issues.selectIssueType")}
                            />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {issueTypes.map((type) => (
                            <SelectItem key={type.id} value={type.id}>
                              {type.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormItem>
                  )}

                  {fields.filter(isLeftField).map(renderField)}
                </div>
                <div className="min-w-0 space-y-4 empty:hidden lg:border-s lg:ps-6">
                  {fields
                    .filter((field) => !isLeftField(field))
                    .map(renderField)}
                </div>
              </div>

              <DialogFooter sticky data-testid="create-jira-issue-footer">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  disabled={isLoading}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  type="button"
                  disabled={isLoading}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void form.handleSubmit(onSubmit)();
                  }}
                >
                  {isLoading && (
                    <Loader2 className="me-2 h-4 w-4 animate-spin" />
                  )}
                  {t("common.actions.create")}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        )}
      </DialogContent>
    </Dialog>
  );
}
