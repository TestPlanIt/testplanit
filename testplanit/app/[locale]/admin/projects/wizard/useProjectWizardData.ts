"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useMemo } from "react";

import { useRecordKeyConfig } from "~/hooks/useRecordKeyConfig";
import { useReviewFeatureEnabled } from "~/hooks/useReviewFeatureEnabled";
import {
  REVERT_DECISION_DURATION_KEY,
  REVERT_DECISION_WINDOW_SECONDS_DEFAULT,
} from "~/lib/services/reviewRevertWindow";
import { WorkflowScope } from "~/zenstack/models";
import { schema } from "~/zenstack/schema";

import type { WizardSystemPolicy } from "./projectWizardModel";

function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && value > 0 ? value : null;
}

/**
 * Everything the project dialog's sections choose from, and what the instance
 * allows. The new project dialog and the edit dialog both read it, so they
 * always offer the same options.
 */
export function useProjectWizardData(enabled: boolean) {
  const queries = useClientQueries(schema);

  const { data: templates, isLoading: templatesLoading } =
    queries.templates.useFindMany(
      {
        where: { isDeleted: false, isEnabled: true },
        include: {
          caseFields: { select: { caseFieldId: true } },
        },
        orderBy: { templateName: "asc" },
      },
      { enabled }
    );

  const { data: milestoneTypes, isLoading: milestoneTypesLoading } =
    queries.milestoneTypes.useFindMany(
      {
        where: { isDeleted: false },
        orderBy: { name: "asc" },
        include: { icon: true },
      },
      { enabled }
    );

  const { data: workflows, isLoading: workflowsLoading } =
    queries.workflows.useFindMany(
      {
        where: { isDeleted: false, isEnabled: true },
        orderBy: { order: "asc" },
        include: { icon: true, color: true },
      },
      { enabled }
    );

  const { data: switchedOffAiDraftStates } = queries.workflows.useFindMany(
    {
      where: {
        isDeleted: false,
        isEnabled: false,
        isAiDraft: true,
        scope: WorkflowScope.CASES,
      },
      select: { id: true },
    },
    { enabled }
  );

  const { data: statuses, isLoading: statusesLoading } =
    queries.status.useFindMany(
      {
        where: { isDeleted: false, isEnabled: true },
        orderBy: { order: "asc" },
        include: { color: true },
      },
      { enabled }
    );

  const { data: configurations, isLoading: configurationsLoading } =
    queries.configurations.useFindMany(
      {
        where: { isDeleted: false, isEnabled: true },
        orderBy: { name: "asc" },
        select: { id: true, name: true },
      },
      { enabled }
    );

  const { data: integrations, isLoading: integrationsLoading } =
    queries.integration.useFindMany(
      {
        where: { isDeleted: false, status: "ACTIVE" },
        orderBy: { name: "asc" },
        select: { id: true, name: true, provider: true, settings: true },
      },
      { enabled }
    );

  const { data: llmIntegrations, isLoading: llmIntegrationsLoading } =
    queries.llmIntegration.useFindMany(
      {
        where: { isDeleted: false },
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          provider: true,
          llmProviderConfig: { select: { isDefault: true } },
        },
      },
      { enabled }
    );

  const { data: promptConfigs } = queries.promptConfig.useFindMany(
    {
      where: { isDeleted: false, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, isDefault: true },
    },
    { enabled }
  );

  const { data: exportTemplates, isLoading: exportTemplatesLoading } =
    queries.caseExportTemplate.useFindMany(
      {
        where: { isDeleted: false, isEnabled: true },
        select: {
          id: true,
          name: true,
          category: true,
          framework: true,
          language: true,
        },
      },
      { enabled }
    );

  const { data: roles, isLoading: rolesLoading } = queries.roles.useFindMany(
    { where: { isDeleted: false }, orderBy: { name: "asc" } },
    { enabled }
  );

  const { data: allUsers, isLoading: allUsersLoading } =
    queries.user.useFindMany(
      {
        where: { isActive: true, isDeleted: false },
        include: { role: true },
        orderBy: { name: "asc" },
      },
      { enabled }
    );

  const { data: allGroups, isLoading: groupsLoading } =
    queries.groups.useFindMany(
      {
        where: { isDeleted: false },
        orderBy: { name: "asc" },
        include: {
          assignedUsers: {
            where: { user: { isActive: true, isDeleted: false } },
            select: { userId: true },
          },
        },
      },
      { enabled }
    );

  const { data: editWindowConfig } = queries.appConfig.useFindUnique(
    { where: { key: "edit_results_duration" } },
    { enabled }
  );
  const { data: revertWindowConfig } = queries.appConfig.useFindUnique(
    { where: { key: REVERT_DECISION_DURATION_KEY } },
    { enabled }
  );
  const { data: abandonedRunConfig } = queries.appConfig.useFindUnique(
    { where: { key: "abandoned_run_idle_minutes" } },
    { enabled }
  );

  const { enabled: recordKeysEnabled, formatKey } = useRecordKeyConfig();
  const { systemEnabled: reviewSystemEnabled } = useReviewFeatureEnabled();

  const policy = useMemo<WizardSystemPolicy>(() => {
    const editSeconds = positiveNumber(editWindowConfig?.value);
    const revertSeconds = positiveNumber(revertWindowConfig?.value);
    return {
      recordKeysEnabled,
      editWindowLocked: editWindowConfig?.value === 0,
      editWindowMaxMinutes:
        editSeconds !== null ? Math.floor(editSeconds / 60) : null,
      revertWindowLocked: revertWindowConfig?.value === 0,
      revertWindowMaxMinutes:
        revertSeconds !== null ? Math.floor(revertSeconds / 60) : null,
    };
  }, [recordKeysEnabled, editWindowConfig?.value, revertWindowConfig?.value]);

  return {
    templates,
    milestoneTypes,
    workflows,
    switchedOffAiDraftStates,
    statuses,
    configurations,
    integrations,
    llmIntegrations,
    promptConfigs,
    exportTemplates,
    roles,
    allUsers,
    allGroups,
    rolesLoading,
    allUsersLoading,
    groupsLoading,
    /** True until every list a save depends on has arrived. */
    isLoading:
      templatesLoading ||
      milestoneTypesLoading ||
      workflowsLoading ||
      statusesLoading ||
      integrationsLoading ||
      llmIntegrationsLoading ||
      rolesLoading ||
      allUsersLoading ||
      groupsLoading,
    /** True until the lists a project's links are matched against have arrived. */
    linkedListsLoading: configurationsLoading || exportTemplatesLoading,
    policy,
    recordKeysEnabled,
    formatKey,
    reviewSystemDisabled: reviewSystemEnabled === false,
    defaultRevertMinutes: Math.round(
      REVERT_DECISION_WINDOW_SECONDS_DEFAULT / 60
    ),
    systemAbandonedMinutes: positiveNumber(abandonedRunConfig?.value),
  };
}

export type ProjectWizardData = ReturnType<typeof useProjectWizardData>;
