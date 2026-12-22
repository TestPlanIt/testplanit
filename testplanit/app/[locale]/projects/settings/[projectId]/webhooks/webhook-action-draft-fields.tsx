"use client";

import { TemplateNameDisplay } from "@/components/TemplateNameDisplay";
import { WorkflowStateDisplay } from "@/components/WorkflowStateDisplay";
import { GroupNameCell } from "@/components/tables/GroupNameCell";
import { UserNameCell } from "@/components/tables/UserNameCell";
import { HelpPopover } from "@/components/ui/help-popover";
import { Label } from "@/components/ui/label";
import { MultiAsyncCombobox } from "@/components/ui/multi-async-combobox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useTranslations } from "next-intl";
import { PromptConfigSelect } from "@/components/PromptConfigSelect";
import { useCallback } from "react";
import { searchProjectMembers } from "~/app/actions/searchProjectMembers";
import {
  DRAFT_QUANTITIES,
  UPDATE_CASES_SCOPES,
  readDraftCasesOptions,
  readUpdateCasesOptions,
  type DraftCasesOptions,
  type DraftQuantity,
  type UpdateCasesOptions,
  type UpdateCasesScope,
} from "~/lib/webhooks/actions/schemas";
import { resolveDefaultTemplate } from "~/lib/defaultTemplate";
import { schema } from "~/zenstack/schema";
import { QUANTITY_LABEL_KEYS } from "./webhook-action-labels";

const DEFAULT_CHOICE = "default";

export interface DraftRecipient {
  id: string;
  name: string;
}

export interface DraftGroup {
  id: number;
  name: string;
}

export interface DraftCasesDraft {
  templateId: number | null;
  stateId: number | null;
  quantity: DraftQuantity;
  autoGenerateTags: boolean;
  /** The rule's own prompt configuration; null for the template's or project's. */
  promptConfigId: string | null;
  notifyUsers: DraftRecipient[];
  notifyGroups: DraftGroup[];
  /** Update test cases rules only: which linked cases are checked. */
  scope: UpdateCasesScope;
}

export function draftCasesDraftFrom(saved: unknown): DraftCasesDraft {
  const options = readDraftCasesOptions(saved);
  return {
    templateId: options.templateId ?? null,
    stateId: options.stateId ?? null,
    quantity: options.quantity ?? "several",
    // On unless switched off, as in the Generate wizard.
    autoGenerateTags: options.autoGenerateTags ?? true,
    promptConfigId: options.promptConfigId ?? null,
    notifyUsers: (options.notifyUserIds ?? []).map((id) => ({ id, name: id })),
    notifyGroups: (options.notifyGroupIds ?? []).map((id) => ({
      id,
      name: String(id),
    })),
    scope: "all_linked",
  };
}

/** The same form state for an Update test cases rule's saved options. */
export function updateCasesDraftFrom(saved: unknown): DraftCasesDraft {
  const options = readUpdateCasesOptions(saved);
  return {
    ...draftCasesDraftFrom(null),
    stateId: options.stateId ?? null,
    // Off unless switched on: an update adds cases only now and then.
    autoGenerateTags: options.autoGenerateTags ?? false,
    promptConfigId: options.promptConfigId ?? null,
    notifyUsers: (options.notifyUserIds ?? []).map((id) => ({ id, name: id })),
    notifyGroups: (options.notifyGroupIds ?? []).map((id) => ({
      id,
      name: String(id),
    })),
    scope: options.scope ?? "all_linked",
  };
}

/** An Update test cases rule's options to save, without defaults. */
export function updateCasesOptionsFromDraft(
  draft: DraftCasesDraft
): UpdateCasesOptions {
  return {
    ...(draft.scope === "ai_drafted" ? { scope: draft.scope } : {}),
    ...(draft.stateId ? { stateId: draft.stateId } : {}),
    autoGenerateTags: draft.autoGenerateTags,
    ...(draft.promptConfigId ? { promptConfigId: draft.promptConfigId } : {}),
    ...(draft.notifyUsers.length
      ? { notifyUserIds: draft.notifyUsers.map((u) => u.id) }
      : {}),
    ...(draft.notifyGroups.length
      ? { notifyGroupIds: draft.notifyGroups.map((g) => g.id) }
      : {}),
  };
}

/** The options to save, without anything left at its default. */
export function draftCasesOptionsFromDraft(
  draft: DraftCasesDraft
): DraftCasesOptions {
  return {
    ...(draft.templateId ? { templateId: draft.templateId } : {}),
    ...(draft.stateId ? { stateId: draft.stateId } : {}),
    quantity: draft.quantity,
    autoGenerateTags: draft.autoGenerateTags,
    ...(draft.promptConfigId ? { promptConfigId: draft.promptConfigId } : {}),
    ...(draft.notifyUsers.length
      ? { notifyUserIds: draft.notifyUsers.map((u) => u.id) }
      : {}),
    ...(draft.notifyGroups.length
      ? { notifyGroupIds: draft.notifyGroups.map((g) => g.id) }
      : {}),
  };
}

interface Props {
  projectId: number;
  value: DraftCasesDraft;
  onChange: (next: DraftCasesDraft) => void;
  /** "update" for an Update test cases rule. */
  mode?: "draft" | "update";
  /** Heading of the options section. */
  title?: string;
}

/**
 * How a rule drafts test cases: which template and state they take, how
 * many, whether to tag them, and who reviews them. The folder is the
 * rule's own, named after it. An Update test cases rule shares the state,
 * tag and recipient choices, and picks which linked cases it checks in
 * place of a template and a count.
 */
export function WebhookActionDraftFields({
  projectId,
  value,
  onChange,
  mode = "draft",
  title,
}: Props) {
  const isUpdate = mode === "update";
  const t = useTranslations("projects.settings.webhooks.actions");
  const tFields = useTranslations("common.fields");
  const tGenerate = useTranslations("repository.generateTestCases");
  const tPlaceholders = useTranslations("common.placeholders");
  const queries = useClientQueries(schema);

  const { data: templates } = queries.templates.useFindMany({
    where: {
      isDeleted: false,
      isEnabled: true,
      projects: { some: { projectId } },
    },
    select: { id: true, templateName: true, isDefault: true },
    orderBy: { templateName: "asc" },
  });
  const { data: states } = queries.workflows.useFindMany({
    where: {
      isDeleted: false,
      isEnabled: true,
      scope: "CASES",
      projects: { some: { projectId } },
    },
    select: {
      id: true,
      name: true,
      isDefault: true,
      isAiDraft: true,
      icon: { select: { name: true } },
      color: { select: { value: true } },
    },
    orderBy: { order: "asc" },
  });
  const { data: groups } = queries.groups.useFindMany({
    where: { isDeleted: false },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });

  const { data: project } = queries.projects.useFindUnique({
    where: { id: projectId },
    select: { defaultTemplateId: true },
  });

  const { template: defaultTemplate } = resolveDefaultTemplate(
    templates,
    project?.defaultTemplateId
  );
  // Drafts go to the project's AI-draft state when it has one.
  const defaultState =
    states?.find((state) => state.isAiDraft) ??
    states?.find((state) => state.isDefault);

  const fetchMembers = useCallback(
    async (query: string, page: number, pageSize: number) => {
      const { results, total } = await searchProjectMembers(
        projectId,
        query,
        page,
        pageSize
      );
      return {
        results: results.map((m) => ({ id: m.id, name: m.name })),
        total,
      };
    },
    [projectId]
  );
  const fetchGroups = useCallback(
    async (query: string, page: number, pageSize: number) => {
      const search = query.trim().toLowerCase();
      const all = (groups ?? []).filter((g) =>
        g.name.toLowerCase().includes(search)
      );
      const start = page * pageSize;
      return { results: all.slice(start, start + pageSize), total: all.length };
    },
    [groups]
  );

  const update = (next: Partial<DraftCasesDraft>) =>
    onChange({ ...value, ...next });

  return (
    <div className="space-y-4" data-testid="webhook-action-draft-fields">
      <div className="space-y-3 rounded-md border p-4">
        {title && <div className="text-sm font-medium">{title}</div>}
        {isUpdate && (
          <p className="text-xs text-muted-foreground">{t("updateHelp")}</p>
        )}
        <div className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {isUpdate && (
            <div className="space-y-1.5">
              <Label className="flex h-5 items-center">
                {t("updateScope")}
              </Label>
              <Select
                value={value.scope}
                onValueChange={(next) =>
                  update({ scope: next as UpdateCasesScope })
                }
              >
                <SelectTrigger data-testid="webhook-action-update-scope">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {UPDATE_CASES_SCOPES.map((scope) => (
                    <SelectItem key={scope} value={scope}>
                      {t(`updateScopeOptions.${scope}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {!isUpdate && (
            <div className="space-y-1.5">
              <Label className="flex h-5 items-center">
                {tFields("template")}
              </Label>
              <Select
                value={
                  value.templateId ? String(value.templateId) : DEFAULT_CHOICE
                }
                onValueChange={(next) =>
                  update({
                    templateId: next === DEFAULT_CHOICE ? null : Number(next),
                  })
                }
              >
                <SelectTrigger data-testid="webhook-action-draft-template">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={DEFAULT_CHOICE}>
                    <span className="inline-flex items-center gap-1">
                      {tFields("default")}
                      {defaultTemplate && (
                        <>
                          {" · "}
                          <TemplateNameDisplay
                            name={defaultTemplate.templateName}
                            size="sm"
                          />
                        </>
                      )}
                    </span>
                  </SelectItem>
                  {(templates ?? []).map((template) => (
                    <SelectItem key={template.id} value={String(template.id)}>
                      <TemplateNameDisplay
                        name={template.templateName}
                        size="sm"
                      />
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1.5">
            <Label className="flex h-5 items-center">
              {tFields("state")}
              {isUpdate && (
                <HelpPopover
                  helpKey={`## ${tFields("state")}\n\n${t("updateStateHelp")}`}
                />
              )}
            </Label>
            <Select
              value={value.stateId ? String(value.stateId) : DEFAULT_CHOICE}
              onValueChange={(next) =>
                update({
                  stateId: next === DEFAULT_CHOICE ? null : Number(next),
                })
              }
            >
              <SelectTrigger data-testid="webhook-action-draft-state">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT_CHOICE}>
                  <span className="inline-flex items-center gap-1">
                    {tFields("default")}
                    {defaultState && (
                      <>
                        {" · "}
                        <WorkflowStateDisplay
                          state={{
                            name: defaultState.name,
                            icon: { name: defaultState.icon.name as never },
                            color: { value: defaultState.color.value },
                          }}
                          size="sm"
                        />
                      </>
                    )}
                  </span>
                </SelectItem>
                {(states ?? []).map((state) => (
                  <SelectItem key={state.id} value={String(state.id)}>
                    <WorkflowStateDisplay
                      state={{
                        name: state.name,
                        icon: { name: state.icon.name as never },
                        color: { value: state.color.value },
                      }}
                      size="sm"
                    />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {!isUpdate && (
            <div className="space-y-1.5">
              <Label className="flex h-5 items-center">
                {tGenerate("addNotes.quantity")}
              </Label>
              <Select
                value={value.quantity}
                onValueChange={(next) =>
                  update({ quantity: next as DraftQuantity })
                }
              >
                <SelectTrigger data-testid="webhook-action-draft-quantity">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DRAFT_QUANTITIES.map((quantity) => (
                    <SelectItem key={quantity} value={quantity}>
                      {tGenerate(
                        `addNotes.quantityOptions.${QUANTITY_LABEL_KEYS[quantity]}`
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1.5">
            <div className="flex h-5 items-center text-sm font-medium">
              {tFields("promptConfig")}
              <HelpPopover
                helpKey={`## ${tFields("promptConfig")}\n\n${
                  isUpdate ? t("updatePromptConfigHelp") : t("promptConfigHelp")
                }`}
              />
            </div>
            <PromptConfigSelect
              value={value.promptConfigId}
              onChange={(promptConfigId) => update({ promptConfigId })}
              noneLabel={t("promptConfigNone")}
              ariaLabel={tFields("promptConfig")}
              className="w-full"
              data-testid="webhook-action-prompt-config"
            />
          </div>
          <Label
            className={
              isUpdate
                ? "flex items-center gap-3 sm:col-span-2 lg:col-span-3"
                : "flex items-center gap-3 sm:col-span-2 lg:self-end lg:pb-2.5"
            }
          >
            <Switch
              checked={value.autoGenerateTags}
              onCheckedChange={(autoGenerateTags: boolean) =>
                update({ autoGenerateTags })
              }
              data-testid="webhook-action-draft-tags"
            />
            <span>{tGenerate("autoGenerateTags")}</span>
          </Label>
        </div>
      </div>

      <div className="space-y-3 rounded-md border p-4">
        <div
          className="flex items-center text-sm font-medium"
          data-testid="webhook-action-draft-notifications"
        >
          {tFields("notificationMode")}
          <HelpPopover
            helpKey={`## ${tFields("notificationMode")}\n\n${
              isUpdate ? t("updateNotifyHelp") : t("notifyHelp")
            }`}
          />
        </div>
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>{tFields("users")}</Label>
            <MultiAsyncCombobox<DraftRecipient>
              value={value.notifyUsers}
              onValueChange={(next) => update({ notifyUsers: next })}
              fetchOptions={fetchMembers}
              renderOption={(member) => (
                <UserNameCell userId={member.id} hideLink />
              )}
              renderSelectedOption={(member) => (
                <UserNameCell userId={member.id} hideLink />
              )}
              getOptionValue={(member) => member.id}
              getOptionLabel={(member) => member.name}
              placeholder={tPlaceholders("selectUsers")}
              ariaLabel={tFields("users")}
              hideSelectAll
            />
          </div>
          <div className="space-y-1.5">
            <Label>{tFields("groups")}</Label>
            <MultiAsyncCombobox<DraftGroup>
              value={value.notifyGroups}
              onValueChange={(next) => update({ notifyGroups: next })}
              fetchOptions={fetchGroups}
              renderOption={(group) => (
                <GroupNameCell groupId={String(group.id)} />
              )}
              renderSelectedOption={(group) => (
                <GroupNameCell groupId={String(group.id)} />
              )}
              getOptionValue={(group) => group.id}
              getOptionLabel={(group) => group.name}
              placeholder={tPlaceholders("selectGroups")}
              ariaLabel={tFields("groups")}
              hideSelectAll
            />
          </div>
        </div>
      </div>
    </div>
  );
}
