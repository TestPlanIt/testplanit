"use client";

import TipTapEditor from "@/components/tiptap/TipTapEditor";
import { AsyncCombobox } from "@/components/ui/async-combobox";
import { MultiAsyncCombobox } from "@/components/ui/multi-async-combobox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { HelpPopover } from "@/components/ui/help-popover";
import { Input } from "@/components/ui/input";
import { Asterisk } from "lucide-react";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

/** Stable no-op fetcher for disabled comboboxes — module-level so its
 *  identity never changes and it can't trigger option refetches. */
const EMPTY_FETCH_OPTIONS = async () => ({ results: [], total: 0 });
import { Controller, UseFormReturn } from "react-hook-form";
import MultiSelect from "react-select";
import { getCustomStyles } from "~/styles/multiSelectStyles";
import { apiFetch } from "~/lib/basePath";
import { isJiraSprintField, isJiraTeamField } from "./jira-field-types";
import {
  FIELD_EDITOR_HEIGHT,
  JIRA_DESCRIPTION_EDITOR_HEIGHT,
} from "./richTextFieldHeights";

interface JiraField {
  key: string;
  name: string;
  required: boolean;
  description?: string;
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

interface DynamicJiraFieldProps {
  field: JiraField;
  form: UseFormReturn<any>;
  integrationId: number;
  projectKey?: string;
  /** A sprint the form already knows by name, shown when it is the value. */
  knownSprint?: { id: string; name: string };
}

// Separate component for description field to avoid hooks in render function
function DescriptionField({
  field,
  formField,
  t,
}: {
  field: JiraField;
  formField: any;
  t: any;
}) {
  const [tiptapContent, setTiptapContent] = useState(
    formField.value && typeof formField.value === "object"
      ? formField.value
      : { type: "doc", content: [] }
  );

  return (
    <FormItem>
      <div className="flex items-center gap-2">
        <FormLabel className="flex items-center">
          {field.name}
          {field.required && (
            <sup>
              <Asterisk className="h-3 w-3 text-destructive" />
            </sup>
          )}
        </FormLabel>
        {field.description && (
          <HelpPopover helpKey={`## ${field.description}`} />
        )}
      </div>
      <FormControl>
        <TipTapEditor
          content={tiptapContent}
          onUpdate={(content) => {
            setTiptapContent(content);
            // Pass TipTap JSON directly - the adapter will convert to ADF
            // console.log('[DEBUG] TipTap JSON for Jira:', content);
            formField.onChange(content);
          }}
          readOnly={false}
          className={
            field.key === "description"
              ? JIRA_DESCRIPTION_EDITOR_HEIGHT
              : FIELD_EDITOR_HEIGHT
          }
          projectId="jira-temp"
          placeholder={t("issues.enterDescription")}
        />
      </FormControl>
      <FormMessage />
    </FormItem>
  );
}

function useJiraUserSearch(integrationId: number, projectKey?: string) {
  // AsyncCombobox refetches whenever `fetchOptions` changes identity, so it
  // must stay referentially stable across renders — an inline arrow resets
  // the dropdown to page 0 on every render and it can never load more.
  return useCallback(
    async (query: string, page: number, pageSize: number) => {
      try {
        const params = new URLSearchParams({
          query,
          startAt: (page * pageSize).toString(),
          maxResults: pageSize.toString(),
        });
        if (projectKey) {
          params.append("projectKey", projectKey);
        }
        const response = await apiFetch(
          `/api/integrations/${integrationId}/search-users?${params.toString()}`
        );
        if (!response.ok) throw new Error("Failed to search users");

        const data = await response.json();
        return {
          results: data.users.map((user: any) => ({
            id: user.accountId,
            name: user.displayName || user.emailAddress,
          })),
          total: data.total || data.users.length,
        };
      } catch (error) {
        console.error("Failed to search users:", error);
        return { results: [], total: 0 };
      }
    },
    [integrationId, projectKey]
  );
}

// Separate component for user picker to avoid hooks in render function
function UserPickerField({
  field,
  formField,
  t,
  integrationId,
  projectKey,
}: {
  field: JiraField;
  formField: any;
  t: any;
  integrationId: number;
  projectKey?: string;
}) {
  const [selectedUser, setSelectedUser] = useState<{
    id: string;
    name: string;
  } | null>(
    formField.value ? { id: formField.value, name: formField.value } : null
  );

  const fetchJiraUsers = useJiraUserSearch(integrationId, projectKey);

  return (
    <FormItem>
      <div className="flex items-center gap-2">
        <FormLabel className="flex items-center">
          {field.name}
          {field.required && (
            <sup>
              <Asterisk className="h-3 w-3 text-destructive" />
            </sup>
          )}
        </FormLabel>
        {field.description && (
          <HelpPopover helpKey={`## ${field.description}`} />
        )}
      </div>
      <FormControl>
        <AsyncCombobox
          value={selectedUser}
          onValueChange={(value) => {
            setSelectedUser(value);
            formField.onChange(value?.id || "");
          }}
          fetchOptions={fetchJiraUsers}
          renderOption={(user) => user.name}
          getOptionValue={(user) => user.id}
          placeholder={t("common.searchUsers")}
          showUnassigned={true}
        />
      </FormControl>
      <FormMessage />
    </FormItem>
  );
}

function MultiUserPickerField({
  field,
  formField,
  t,
  integrationId,
  projectKey,
}: {
  field: JiraField;
  formField: any;
  t: any;
  integrationId: number;
  projectKey?: string;
}) {
  const [selectedUsers, setSelectedUsers] = useState<
    Array<{ id: string; name: string }>
  >(
    Array.isArray(formField.value)
      ? formField.value.map((id: string) => ({ id, name: id }))
      : []
  );
  const fetchJiraUsers = useJiraUserSearch(integrationId, projectKey);

  return (
    <FormItem>
      <div className="flex items-center gap-2">
        <FormLabel className="flex items-center">
          {field.name}
          {field.required && (
            <sup>
              <Asterisk className="h-3 w-3 text-destructive" />
            </sup>
          )}
        </FormLabel>
        {field.description && (
          <HelpPopover helpKey={`## ${field.description}`} />
        )}
      </div>
      <FormControl>
        <MultiAsyncCombobox
          value={selectedUsers}
          onValueChange={(users) => {
            setSelectedUsers(users);
            formField.onChange(users.map((user) => user.id));
          }}
          fetchOptions={fetchJiraUsers}
          renderOption={(user) => user.name}
          getOptionValue={(user) => user.id}
          getOptionLabel={(user) => user.name}
          placeholder={t("common.searchUsers")}
          ariaLabel={field.name}
          hideSelectAll
        />
      </FormControl>
      <FormMessage />
    </FormItem>
  );
}

interface SprintOption {
  id: string;
  name: string;
  state?: "ACTIVE" | "FUTURE";
}

function SprintPickerField({
  field,
  formField,
  t,
  integrationId,
  projectKey,
  knownSprint,
}: {
  field: JiraField;
  formField: any;
  t: any;
  integrationId: number;
  projectKey?: string;
  knownSprint?: { id: string; name: string };
}) {
  const queryClient = useQueryClient();
  const [pickedSprint, setPickedSprint] = useState<SprintOption | null>(null);
  const sprintId = formField.value ? String(formField.value) : "";
  const selectedSprint: SprintOption | null = !sprintId
    ? null
    : pickedSprint?.id === sprintId
      ? pickedSprint
      : knownSprint?.id === sprintId
        ? knownSprint
        : { id: sprintId, name: sprintId };

  const fetchSprints = useCallback(
    async (query: string, page: number, pageSize: number) => {
      if (!projectKey) return { results: [], total: 0 };
      try {
        const sprints = await queryClient.fetchQuery({
          queryKey: ["jira-create-issue-sprints", integrationId, projectKey],
          queryFn: async () => {
            const response = await apiFetch(
              `/api/integrations/${integrationId}/sprints?projectKey=${encodeURIComponent(projectKey)}`
            );
            if (!response.ok) throw new Error("Failed to fetch sprints");
            const data = await response.json();
            return (data.sprints ?? []) as SprintOption[];
          },
          staleTime: 60_000,
        });
        const needle = query.trim().toLowerCase();
        const filtered = needle
          ? sprints.filter((sprint) =>
              sprint.name.toLowerCase().includes(needle)
            )
          : sprints;
        const start = page * pageSize;
        return {
          results: filtered.slice(start, start + pageSize),
          total: filtered.length,
        };
      } catch (error) {
        console.error("Failed to fetch sprints:", error);
        return { results: [], total: 0 };
      }
    },
    [integrationId, projectKey, queryClient]
  );

  return (
    <FormItem>
      <div className="flex items-center gap-2">
        <FormLabel className="flex items-center">
          {field.name}
          {field.required && (
            <sup>
              <Asterisk className="h-3 w-3 text-destructive" />
            </sup>
          )}
        </FormLabel>
        {field.description && (
          <HelpPopover helpKey={`## ${field.description}`} />
        )}
      </div>
      <FormControl>
        <AsyncCombobox
          value={selectedSprint}
          onValueChange={(value) => {
            setPickedSprint(value);
            formField.onChange(value?.id ?? "");
          }}
          fetchOptions={fetchSprints}
          renderOption={(sprint) => (
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate">{sprint.name}</span>
              {sprint.state === "ACTIVE" && (
                <Badge variant="secondary">{t("common.fields.isActive")}</Badge>
              )}
            </div>
          )}
          getOptionValue={(sprint) => sprint.id}
          placeholder={t("common.select")}
          ariaLabel={field.name}
          className="w-full text-start"
          showPagination={false}
        />
      </FormControl>
      <FormMessage />
    </FormItem>
  );
}

// Separate component for labels to avoid hooks in render function
function LabelsInput({
  field,
  formField,
  t,
}: {
  field: JiraField;
  formField: any;
  t: any;
}) {
  const [inputValue, setInputValue] = useState("");
  const labels = formField.value || [];

  const addLabel = () => {
    if (inputValue.trim()) {
      // Replace spaces with hyphens for Jira compatibility
      const sanitizedLabel = inputValue.trim().replace(/\s+/g, "-");
      if (!labels.includes(sanitizedLabel)) {
        formField.onChange([...labels, sanitizedLabel]);
        setInputValue("");
      }
    }
  };

  const removeLabel = (label: string) => {
    formField.onChange(labels.filter((l: string) => l !== label));
  };

  return (
    <FormItem>
      <FormLabel className="flex items-center">
        {field.name}
        {field.required && (
          <sup>
            <Asterisk className="h-3 w-3 text-destructive" />
          </sup>
        )}
      </FormLabel>
      <FormControl>
        <div className="space-y-2">
          <div className="flex gap-2">
            <Input
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addLabel();
                }
              }}
              placeholder={t("issues.addLabel")}
              title={t("issues.labelHint")}
            />
            <Button
              type="button"
              variant="outline"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                addLabel();
              }}
              disabled={!inputValue.trim()}
            >
              {t("common.add")}
            </Button>
          </div>
          {labels.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {labels.map((label: string) => (
                <Badge
                  key={label}
                  variant="secondary"
                  className="cursor-pointer"
                  onClick={() => removeLabel(label)}
                >
                  {label}
                  <span className="ms-1">{"×"}</span>
                </Badge>
              ))}
            </div>
          )}
        </div>
      </FormControl>
      <FormDescription className="text-xs">
        {t("issues.labelFormatNote")}
      </FormDescription>
      <FormMessage />
    </FormItem>
  );
}

export function DynamicJiraField({
  field,
  form,
  integrationId,
  projectKey,
  knownSprint,
}: DynamicJiraFieldProps) {
  const t = useTranslations();
  const { theme } = useTheme();
  const customStyles = getCustomStyles({ theme: theme || "light" });

  const allowedValueOptions = useMemo(
    () =>
      (field.allowedValues ?? []).map((v) => ({
        value: v.id || v.value,
        label: v.name || v.value || v.id,
      })),
    [field.allowedValues]
  );

  // AsyncCombobox refetches whenever `fetchOptions` changes identity, so
  // these must stay referentially stable across renders — an inline arrow
  // resets the dropdown to page 0 on every render and it can never load
  // more. (They also cannot live in the render helpers below: those are
  // plain functions, not components, so hooks are off-limits there.)
  const fetchAllowedValueOptions = useCallback(
    async (query: string, page: number, pageSize: number) => {
      const filtered = query
        ? allowedValueOptions.filter((opt) =>
            opt.label.toLowerCase().includes(query.toLowerCase())
          )
        : allowedValueOptions;

      const start = page * pageSize;
      const end = start + pageSize;
      return {
        results: filtered.slice(start, end),
        total: filtered.length,
      };
    },
    [allowedValueOptions]
  );

  const fetchLinkableIssues = useCallback(
    async (query: string) => {
      try {
        const response = await apiFetch(
          `/api/integrations/${integrationId}/search-issues?query=${encodeURIComponent(query)}`
        );
        if (!response.ok) throw new Error("Failed to search issues");

        const data = await response.json();
        return {
          results: data.issues.map((issue: any) => ({
            id: issue.key,
            name: `${issue.key}: ${issue.title}`,
          })),
          total: data.total,
        };
      } catch (error) {
        console.error("Failed to search issues:", error);
        return { results: [], total: 0 };
      }
    },
    [integrationId]
  );

  // Helper function to render select fields
  const renderSelectField = (isSingle = true) => {
    const options = allowedValueOptions;

    if (!isSingle || field.schema.type === "array") {
      // Multi-select - use Controller for proper value handling
      return (
        <FormItem>
          <div className="flex items-center gap-2">
            <FormLabel className="flex items-center">
              {field.name}
              {field.required && (
                <sup>
                  <Asterisk className="h-3 w-3 text-destructive" />
                </sup>
              )}
            </FormLabel>
            {field.description && (
              <HelpPopover helpKey={`## ${field.description}`} />
            )}
          </div>
          <FormControl>
            <Controller
              control={form.control}
              name={field.key}
              render={({ field: formField }) => (
                <MultiSelect
                  {...formField}
                  isMulti
                  maxMenuHeight={300}
                  classNamePrefix="select"
                  styles={customStyles}
                  options={options}
                  placeholder={t("common.selectMultiple")}
                  onChange={(selected: any) => {
                    const values = selected
                      ? selected.map((s: any) => s.value)
                      : [];
                    formField.onChange(values);
                  }}
                  value={options.filter((option) =>
                    (formField.value || []).includes(option.value)
                  )}
                />
              )}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      );
    }

    // Single select - use AsyncCombobox for searchability
    return (
      <FormField
        control={form.control}
        name={field.key}
        render={({ field: formField }) => (
          <FormItem>
            <div className="flex items-center gap-2">
              <FormLabel className="flex items-center">
                {field.name}
                {field.required && (
                  <sup>
                    <Asterisk className="h-3 w-3 text-destructive" />
                  </sup>
                )}
              </FormLabel>
              {field.description && (
                <HelpPopover helpKey={`## ${field.description}`} />
              )}
            </div>
            <FormControl>
              <AsyncCombobox
                value={
                  options.find((opt) => opt.value === formField.value) || null
                }
                onValueChange={(value) => {
                  formField.onChange(value?.value || "");
                }}
                fetchOptions={fetchAllowedValueOptions}
                renderOption={(opt) => opt.label}
                getOptionValue={(opt) => opt.value || ""}
                placeholder={t("common.select")}
                className="w-full text-start"
                showTotal
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    );
  };

  // Render different field types based on schema
  const renderField = () => {
    // Text fields
    if (field.key === "summary") {
      return (
        <FormField
          control={form.control}
          name={field.key}
          render={({ field: formField }) => (
            <FormItem>
              <div className="flex items-center gap-2">
                <FormLabel className="flex items-center">
                  {field.name}
                  {field.required && (
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                  )}
                </FormLabel>
                {field.description && (
                  <HelpPopover helpKey={`## ${field.description}`} />
                )}
              </div>
              <FormControl>
                <Input {...formField} placeholder={t("issues.enterSummary")} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      );
    }

    // Description field with TipTap Editor
    if (field.key === "description" || field.schema.type === "richtext") {
      return (
        <FormField
          control={form.control}
          name={field.key}
          render={({ field: formField }) => (
            <DescriptionField field={field} formField={formField} t={t} />
          )}
        />
      );
    }

    if (isJiraSprintField(field)) {
      return (
        <FormField
          control={form.control}
          name={field.key}
          render={({ field: formField }) => (
            <SprintPickerField
              field={field}
              formField={formField}
              t={t}
              integrationId={integrationId}
              projectKey={projectKey}
              knownSprint={knownSprint}
            />
          )}
        />
      );
    }

    if (field.schema.type === "array" && field.schema.items === "user") {
      return (
        <FormField
          control={form.control}
          name={field.key}
          render={({ field: formField }) => (
            <MultiUserPickerField
              field={field}
              formField={formField}
              t={t}
              integrationId={integrationId}
              projectKey={projectKey}
            />
          )}
        />
      );
    }

    // Select fields with allowed values (including Flagged field)
    if (field.allowedValues && field.allowedValues.length > 0) {
      // Special handling for Flagged field - it's an array field with typically one option
      if (field.key === "flagged" || field.name.toLowerCase() === "flagged") {
        return (
          <FormField
            control={form.control}
            name={field.key}
            render={({ field: formField }) => {
              const currentValue = formField.value || [];
              const isChecked =
                currentValue.length > 0 &&
                currentValue[0]?.id === field.allowedValues![0]?.id;

              return (
                <FormItem className="flex flex-row items-start space-y-0 space-x-3">
                  <FormControl>
                    <Checkbox
                      checked={isChecked}
                      onCheckedChange={(checked) => {
                        if (
                          checked &&
                          field.allowedValues &&
                          field.allowedValues[0]
                        ) {
                          formField.onChange([field.allowedValues[0]]);
                        } else {
                          formField.onChange([]);
                        }
                      }}
                    />
                  </FormControl>
                  <div className="space-y-1 leading-none">
                    <FormLabel className="flex items-center">
                      {field.name}
                      {field.required && (
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                      )}
                    </FormLabel>
                    {field.allowedValues && field.allowedValues[0] && (
                      <FormDescription>
                        {field.allowedValues[0].name || "Flag this issue"}
                      </FormDescription>
                    )}
                  </div>
                  <FormMessage />
                </FormItem>
              );
            }}
          />
        );
      }

      // Use the helper function for other select fields
      return renderSelectField(field.schema.type !== "array");
    }

    // User picker fields (assignee, reporter, etc.)
    if (
      field.schema.type === "user" ||
      field.key === "assignee" ||
      field.key === "reporter"
    ) {
      return (
        <FormField
          control={form.control}
          name={field.key}
          render={({ field: formField }) => (
            <UserPickerField
              field={field}
              formField={formField}
              t={t}
              integrationId={integrationId}
              projectKey={projectKey}
            />
          )}
        />
      );
    }

    // Issue link fields - allow searching for issues to link
    if (field.schema.type === "issuelink" || field.key.includes("issuelink")) {
      return (
        <FormField
          control={form.control}
          name={field.key}
          render={({ field: formField }) => (
            <FormItem>
              <FormLabel className="flex items-center">
                {field.name}
                {field.required && (
                  <sup>
                    <Asterisk className="h-3 w-3 text-destructive" />
                  </sup>
                )}
              </FormLabel>
              <FormControl>
                <AsyncCombobox
                  value={
                    formField.value
                      ? { id: formField.value, name: formField.value }
                      : null
                  }
                  onValueChange={(value) => formField.onChange(value?.id || "")}
                  fetchOptions={fetchLinkableIssues}
                  renderOption={(issue) => issue.name}
                  getOptionValue={(issue) => issue.id}
                  placeholder={t("issues.searchForIssue")}
                />
              </FormControl>
              <FormDescription>{t("issues.issueLinkHelp")}</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
      );
    }

    // Team field - should be a dropdown
    if (isJiraTeamField(field)) {
      // If no values available, show disabled combobox
      if (!field.allowedValues || field.allowedValues.length === 0) {
        return (
          <FormField
            control={form.control}
            name={field.key}
            render={({ field: _formField }) => (
              <FormItem>
                <div className="flex items-center gap-2">
                  <FormLabel className="flex items-center">
                    {field.name}
                    {field.required && (
                      <sup>
                        <Asterisk className="h-3 w-3 text-destructive" />
                      </sup>
                    )}
                  </FormLabel>
                  {field.description && (
                    <HelpPopover helpKey={`## ${field.description}`} />
                  )}
                </div>
                <FormControl>
                  <AsyncCombobox
                    value={null}
                    onValueChange={() => {}}
                    fetchOptions={EMPTY_FETCH_OPTIONS}
                    renderOption={() => ""}
                    getOptionValue={() => ""}
                    placeholder={t("issues.noTeamsAvailable")}
                    disabled
                    className="w-full"
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        );
      }
      return renderSelectField();
    }

    // Labels field (array of strings)
    if (field.key === "labels" && field.schema.type === "array") {
      return (
        <FormField
          control={form.control}
          name={field.key}
          render={({ field: formField }) => (
            <LabelsInput field={field} formField={formField} t={t} />
          )}
        />
      );
    }

    // Default to text input for unknown field types
    return (
      <FormField
        control={form.control}
        name={field.key}
        render={({ field: formField }) => (
          <FormItem>
            <FormLabel className="flex items-center">
              {field.name}
              {field.required && (
                <sup>
                  <Asterisk className="h-3 w-3 text-destructive" />
                </sup>
              )}
            </FormLabel>
            <FormControl>
              {field.schema.type === "number" ? (
                <Input
                  type="number"
                  name={formField.name}
                  ref={formField.ref}
                  onBlur={formField.onBlur}
                  value={formField.value ?? ""}
                  onChange={(e) =>
                    formField.onChange(
                      e.target.value === "" ? undefined : e.target.valueAsNumber
                    )
                  }
                />
              ) : (
                <Input {...formField} />
              )}
            </FormControl>
            {field.schema.type !== "string" && (
              <FormDescription>
                {t("common.ui.issues.fieldType")}
                {field.schema.type}
              </FormDescription>
            )}
            <FormMessage />
          </FormItem>
        )}
      />
    );
  };

  return renderField();
}
