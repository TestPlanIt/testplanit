"use client";
/* eslint-disable react-hooks/incompatible-library -- This file consumes a library API (TanStack Table / TanStack Virtual / react-hook-form watch) that returns unstable function references by design; React Compiler auto-skips memoization here and the lint rule reports it. */

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { WorkflowScope } from "~/zenstack/models";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { useProjectKeyAvailability } from "~/hooks/useProjectKeyAvailability";
import { useRecordKeyConfig } from "~/hooks/useRecordKeyConfig";
import { useReviewFeatureEnabled } from "~/hooks/useReviewFeatureEnabled";
import { apiFetch } from "~/lib/basePath";
import { isValidProjectKey, normalizeProjectKey } from "~/lib/recordKey";
import {
  REVERT_DECISION_DURATION_KEY,
  REVERT_DECISION_WINDOW_SECONDS_DEFAULT,
} from "~/lib/services/reviewRevertWindow";
import { isUniqueConstraintError } from "~/lib/utils/errors";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Form } from "@/components/ui/form";
import {
  Boxes,
  Check,
  ChevronLeft,
  ChevronRight,
  CirclePlus,
  ClipboardCheck,
  LayoutList,
  Plug,
  ToggleRight,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";

import {
  buildProjectCreatePlan,
  buildProjectWizardDefaults,
  summarizeProjectWizard,
  validateProjectWizard,
  WIZARD_SECTIONS,
  type ProjectWizardValues,
  type WizardSectionId,
  type WizardSystemPolicy,
} from "./wizard/projectWizardModel";
import {
  ProjectWizardRail,
  type WizardRailSection,
} from "./wizard/ProjectWizardRail";
import { AccessSection } from "./wizard/sections/AccessSection";
import { DetailsSection } from "./wizard/sections/DetailsSection";
import { FeaturesSection } from "./wizard/sections/FeaturesSection";
import { IntegrationsSection } from "./wizard/sections/IntegrationsSection";
import { RulesSection } from "./wizard/sections/RulesSection";
import { TemplatesSection } from "./wizard/sections/TemplatesSection";
import {
  WorkflowsSection,
  type WizardWorkflow,
} from "./wizard/sections/WorkflowsSection";

const SECTION_ICONS: Record<WizardSectionId, LucideIcon> = {
  details: Boxes,
  templates: LayoutList,
  workflows: Workflow,
  integrations: Plug,
  rules: ClipboardCheck,
  features: ToggleRight,
  access: Users,
};

const PROJECT_KEY_CONSTRAINT = /Projects_key_key/;

function errorText(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const { message, info } = error as {
    message?: unknown;
    info?: { message?: unknown };
  };
  return `${typeof message === "string" ? message : ""} ${
    typeof info?.message === "string" ? info.message : ""
  }`;
}

function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && value > 0 ? value : null;
}

interface CreateProjectWizardProps {
  isOpen: boolean;
  onClose: () => void;
}

export function CreateProjectWizard({
  isOpen,
  onClose,
}: CreateProjectWizardProps) {
  const t = useTranslations();
  const tWizard = useTranslations("admin.projects.wizard");
  const tCommon = useTranslations("common");
  const { data: session } = useSession();
  const creatorId = session?.user?.id;

  const [currentSection, setCurrentSection] =
    useState<WizardSectionId>("details");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);

  const queries = useClientQueries(schema);
  const { mutateAsync: createProject } = queries.projects.useCreate();
  const { mutateAsync: createRepository } = queries.repositories.useCreate();
  const { mutateAsync: createManyTemplateAssignment } =
    queries.templateProjectAssignment.useCreateMany();
  const { mutateAsync: createManyMilestoneTypeAssignment } =
    queries.milestoneTypesAssignment.useCreateMany();
  const { mutateAsync: createManyWorkflowAssignment } =
    queries.projectWorkflowAssignment.useCreateMany();
  const { mutateAsync: createManyStatusAssignment } =
    queries.projectStatusAssignment.useCreateMany();
  const { mutateAsync: createManyConfigurationAssignment } =
    queries.projectConfigurationAssignment.useCreateMany();
  const { mutateAsync: createManyExportTemplateAssignment } =
    queries.caseExportTemplateProjectAssignment.useCreateMany();
  const { mutateAsync: createManyProjectAssignment } =
    queries.projectAssignment.useCreateMany();
  const { mutateAsync: createProjectIntegration } =
    queries.projectIntegration.useCreate();
  const { mutateAsync: createProjectLlmIntegration } =
    queries.projectLlmIntegration.useCreate();
  const upsertUserPermission = queries.userProjectPermission.useUpsert();
  const upsertGroupPermission = queries.groupProjectPermission.useUpsert();

  const { data: templates, isLoading: templatesLoading } =
    queries.templates.useFindMany(
      {
        where: { isDeleted: false, isEnabled: true },
        include: {
          caseFields: { select: { caseFieldId: true } },
        },
        orderBy: { templateName: "asc" },
      },
      { enabled: isOpen }
    );

  const { data: milestoneTypes, isLoading: milestoneTypesLoading } =
    queries.milestoneTypes.useFindMany(
      {
        where: { isDeleted: false },
        orderBy: { name: "asc" },
        include: { icon: true },
      },
      { enabled: isOpen }
    );

  const { data: workflows, isLoading: workflowsLoading } =
    queries.workflows.useFindMany(
      {
        where: { isDeleted: false, isEnabled: true },
        orderBy: { order: "asc" },
        include: { icon: true, color: true },
      },
      { enabled: isOpen }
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
    { enabled: isOpen }
  );

  const { data: statuses, isLoading: statusesLoading } =
    queries.status.useFindMany(
      {
        where: { isDeleted: false, isEnabled: true },
        orderBy: { order: "asc" },
        include: { color: true },
      },
      { enabled: isOpen }
    );

  const { data: configurations } = queries.configurations.useFindMany(
    {
      where: { isDeleted: false, isEnabled: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    },
    { enabled: isOpen }
  );

  const { data: integrations, isLoading: integrationsLoading } =
    queries.integration.useFindMany(
      {
        where: { isDeleted: false, status: "ACTIVE" },
        orderBy: { name: "asc" },
        select: { id: true, name: true, provider: true, settings: true },
      },
      { enabled: isOpen }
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
      { enabled: isOpen }
    );

  const { data: promptConfigs } = queries.promptConfig.useFindMany(
    {
      where: { isDeleted: false, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, isDefault: true },
    },
    { enabled: isOpen }
  );

  const { data: exportTemplates } = queries.caseExportTemplate.useFindMany(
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
    { enabled: isOpen }
  );

  const { data: roles, isLoading: rolesLoading } = queries.roles.useFindMany(
    { where: { isDeleted: false }, orderBy: { name: "asc" } },
    { enabled: isOpen }
  );

  const { data: allUsers, isLoading: allUsersLoading } =
    queries.user.useFindMany(
      {
        where: { isActive: true, isDeleted: false },
        include: { role: true },
        orderBy: { name: "asc" },
      },
      { enabled: isOpen }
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
      { enabled: isOpen }
    );

  const { data: editWindowConfig } = queries.appConfig.useFindUnique(
    { where: { key: "edit_results_duration" } },
    { enabled: isOpen }
  );
  const { data: revertWindowConfig } = queries.appConfig.useFindUnique(
    { where: { key: REVERT_DECISION_DURATION_KEY } },
    { enabled: isOpen }
  );
  const { data: abandonedRunConfig } = queries.appConfig.useFindUnique(
    { where: { key: "abandoned_run_idle_minutes" } },
    { enabled: isOpen }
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

  const defaultValues = useMemo(
    () =>
      buildProjectWizardDefaults({
        systemDefaultTemplateId:
          templates?.find((template) => template.isDefault)?.id ?? null,
        workflowIds: workflows?.map((workflow) => workflow.id) ?? [],
        statusIds: statuses?.map((status) => status.id) ?? [],
        milestoneTypeIds: milestoneTypes?.map((type) => type.id) ?? [],
        groupIds: allGroups?.map((group) => group.id) ?? [],
        creatorId,
      }),
    [templates, workflows, statuses, milestoneTypes, allGroups, creatorId]
  );

  const form = useForm<ProjectWizardValues>({ defaultValues });
  const { watch, setValue, reset, getValues, setFocus } = form;
  const values = watch();

  const wasOpenRef = useRef(false);
  const appliedDefaultsRef = useRef(defaultValues);
  useEffect(() => {
    const opening = isOpen && !wasOpenRef.current;
    wasOpenRef.current = isOpen;
    if (!isOpen) return;
    if (!opening) {
      // The lists behind the defaults arrive and refresh while the wizard is
      // open. Only fields still holding the previous default take the new
      // one; what has been typed or picked stays, and so does the section.
      const previous = appliedDefaultsRef.current as unknown as Record<
        string,
        unknown
      >;
      const current = getValues() as unknown as Record<string, unknown>;
      const next: Record<string, unknown> = { ...current };
      for (const [key, value] of Object.entries(defaultValues)) {
        if (JSON.stringify(current[key]) === JSON.stringify(previous[key])) {
          next[key] = value;
        }
      }
      appliedDefaultsRef.current = defaultValues;
      reset(next as unknown as ProjectWizardValues);
      return;
    }
    appliedDefaultsRef.current = defaultValues;
    reset(defaultValues);
    setCurrentSection("details");
    setShowErrors(false);
    setNameError(null);
  }, [isOpen, reset, getValues, defaultValues]);

  useEffect(() => {
    if (!values.isCompleted && values.completedAt !== null) {
      setValue("completedAt", null);
    }
  }, [values.isCompleted, values.completedAt, setValue]);

  const checkedNameRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      checkedNameRef.current !== null &&
      values.name !== checkedNameRef.current
    ) {
      checkedNameRef.current = null;
      setNameError(null);
    }
  }, [values.name]);

  const checkProjectName = useCallback(
    async (name: string): Promise<string | null> => {
      try {
        const response = await apiFetch("/api/admin/validate-project-name", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        const data = await response.json();
        if (!response.ok) return tWizard("errors.validationFailed");
        return data.isUnique
          ? null
          : (data.message ?? tCommon("errors.projectNameExists"));
      } catch (error) {
        console.error("Failed to validate project name:", error);
        return tWizard("errors.validationFailed");
      }
    },
    [tWizard, tCommon]
  );

  const handleNameBlur = async () => {
    const name = getValues("name");
    if (name.trim() === "") return;
    const result = await checkProjectName(name);
    if (getValues("name") !== name) return;
    checkedNameRef.current = name;
    setNameError(result);
  };

  const normalizedKey = normalizeProjectKey(values.key);
  const keyCheckable =
    recordKeysEnabled &&
    normalizedKey !== null &&
    isValidProjectKey(normalizedKey);
  const keyStatus = useProjectKeyAvailability({
    key: keyCheckable ? normalizedKey : null,
    enabled: isOpen && keyCheckable,
  });

  const issues = validateProjectWizard(values, policy, {
    nameError,
    keyTaken: keyStatus.taken,
  });

  const errorFor = (field: keyof ProjectWizardValues) => {
    const issue = issues.find((entry) => entry.field === field);
    if (!issue) return undefined;
    if (!showErrors && !(field === "name" && issue.message)) return undefined;
    return (
      issue.message ?? t(issue.messageKey as "common.cancel", issue.values)
    );
  };

  const selectedWorkflowIds = new Set(values.selectedWorkflows);
  const runWorkflows = ((workflows ?? []) as WizardWorkflow[]).filter(
    (workflow) =>
      workflow.scope === WorkflowScope.RUNS &&
      selectedWorkflowIds.has(workflow.id)
  );

  const summaries = summarizeProjectWizard(values, {
    recordKeysEnabled,
    totals: {
      workflows: workflows?.length ?? 0,
      statuses: statuses?.length ?? 0,
      milestoneTypes: milestoneTypes?.length ?? 0,
    },
    integrationName:
      integrations?.find((entry) => entry.id === values.selectedIntegration)
        ?.name ?? null,
    llmIntegrationName: values.aiEnabled
      ? (llmIntegrations?.find(
          (entry) => entry.id === values.selectedLlmIntegration
        )?.name ?? null)
      : tWizard("summaries.aiOff"),
    defaultRoleName:
      roles?.find((role) => String(role.id) === values.defaultRoleId)?.name ??
      null,
  });

  const sectionLabels: Record<WizardSectionId, string> = {
    details: tWizard("sections.details"),
    templates: tCommon("fields.templates"),
    workflows: tCommon("labels.workflows"),
    integrations: tCommon("pageTitles.integrations"),
    rules: tWizard("sections.rules"),
    features: tWizard("sections.features"),
    access: tCommon("fields.access"),
  };

  const railSections: WizardRailSection[] = WIZARD_SECTIONS.map((id) => {
    const summary = summaries[id];
    return {
      id,
      label: sectionLabels[id],
      icon: SECTION_ICONS[id],
      summary:
        summary.text ??
        tWizard(
          `summaries.${summary.key}` as "summaries.detailsEmpty",
          summary.values
        ),
      hasError:
        (showErrors || (id === "details" && nameError !== null)) &&
        issues.some((issue) => issue.section === id),
    };
  });

  const sectionIndex = WIZARD_SECTIONS.indexOf(currentSection);
  const isLoading =
    templatesLoading ||
    milestoneTypesLoading ||
    workflowsLoading ||
    statusesLoading ||
    integrationsLoading ||
    llmIntegrationsLoading ||
    rolesLoading ||
    allUsersLoading ||
    groupsLoading;

  const handleCreate = async () => {
    if (isSubmitting || !creatorId) return;
    setIsSubmitting(true);
    setShowErrors(true);

    try {
      const submitted = getValues();
      const nextNameError =
        submitted.name.trim() === ""
          ? null
          : await checkProjectName(submitted.name);
      checkedNameRef.current = submitted.name;
      setNameError(nextNameError);

      const blocking = validateProjectWizard(submitted, policy, {
        nameError: nextNameError,
        keyTaken: keyStatus.taken,
      });
      if (blocking.length > 0) {
        setCurrentSection(blocking[0].section);
        return;
      }

      const plan = buildProjectCreatePlan(submitted, {
        creatorId,
        now: new Date(),
        policy,
        switchedOffAiDraftStates,
      });

      const newProject = await createProject({ data: plan.project });
      const projectId = newProject?.id;
      if (!projectId) {
        throw new Error(tWizard("errors.creationFailed"));
      }

      await createRepository({
        data: { project: { connect: { id: projectId } } },
      });

      const setup: Promise<unknown>[] = [];
      if (plan.templateIds.length > 0) {
        setup.push(
          createManyTemplateAssignment({
            data: plan.templateIds.map((templateId) => ({
              templateId,
              projectId,
            })),
          })
        );
      }
      if (plan.workflowIds.length > 0) {
        setup.push(
          createManyWorkflowAssignment({
            data: plan.workflowIds.map((workflowId) => ({
              workflowId,
              projectId,
            })),
          })
        );
      }
      if (plan.statusIds.length > 0) {
        setup.push(
          createManyStatusAssignment({
            data: plan.statusIds.map((statusId) => ({ statusId, projectId })),
          })
        );
      }
      if (plan.configurationIds.length > 0) {
        setup.push(
          createManyConfigurationAssignment({
            data: plan.configurationIds.map((configurationId) => ({
              configurationId,
              projectId,
            })),
          })
        );
      }
      if (plan.milestoneTypeIds.length > 0) {
        setup.push(
          createManyMilestoneTypeAssignment({
            data: plan.milestoneTypeIds.map((milestoneTypeId) => ({
              milestoneTypeId,
              projectId,
            })),
          })
        );
      }
      if (plan.exportTemplateIds.length > 0) {
        setup.push(
          createManyExportTemplateAssignment({
            data: plan.exportTemplateIds.map((templateId) => ({
              templateId,
              projectId,
            })),
          })
        );
      }
      if (plan.integrationId !== null) {
        // Linking an integration that is limited to selected projects puts
        // this project on its list; the server does that with the link.
        setup.push(
          createProjectIntegration({
            data: {
              projectId,
              integrationId: plan.integrationId,
              isActive: true,
            },
          })
        );
      }
      if (plan.llmIntegrationId !== null) {
        setup.push(
          createProjectLlmIntegration({
            data: {
              projectId,
              llmIntegrationId: plan.llmIntegrationId,
              isActive: true,
            },
          })
        );
      }
      await Promise.all(setup);

      if (plan.assignedUserIds.length > 0) {
        await createManyProjectAssignment({
          data: plan.assignedUserIds.map((userId) => ({ userId, projectId })),
        });
      }
      for (const permission of plan.userPermissions) {
        const { userId, accessType, roleId } = permission;
        await upsertUserPermission.mutateAsync({
          where: { userId_projectId: { userId, projectId } },
          create: { userId, projectId, accessType, roleId },
          update: { accessType, roleId },
        });
      }
      for (const permission of plan.groupPermissions) {
        const { groupId, accessType, roleId } = permission;
        await upsertGroupPermission.mutateAsync({
          where: { groupId_projectId: { groupId, projectId } },
          create: { groupId, projectId, accessType, roleId },
          update: { accessType, roleId },
        });
      }

      toast.success(tWizard("success.created"));
      onClose();
    } catch (error) {
      console.error("Failed to create project:", error);
      const text = errorText(error);
      if (isUniqueConstraintError(error)) {
        setCurrentSection("details");
        if (PROJECT_KEY_CONSTRAINT.test(text)) {
          toast.error(t("projects.settings.advanced.recordKey.taken"));
        } else {
          const message = tCommon("errors.projectNameExists");
          toast.error(message);
          checkedNameRef.current = getValues("name");
          setNameError(message);
        }
      } else {
        toast.error(text.trim() || tWizard("errors.creationFailed"));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const sectionProps = { form, errorFor };

  const renderSection = () => {
    switch (currentSection) {
      case "details":
        return (
          <DetailsSection
            {...sectionProps}
            recordKeysEnabled={recordKeysEnabled}
            formatKey={formatKey}
            keyTaken={keyStatus.taken}
            onNameBlur={handleNameBlur}
          />
        );
      case "templates":
        return (
          <TemplatesSection {...sectionProps} templates={templates ?? []} />
        );
      case "workflows":
        return (
          <WorkflowsSection
            {...sectionProps}
            workflows={(workflows ?? []) as WizardWorkflow[]}
            statuses={statuses ?? []}
            milestoneTypes={milestoneTypes ?? []}
            configurations={configurations ?? []}
          />
        );
      case "integrations":
        return (
          <IntegrationsSection
            {...sectionProps}
            integrations={integrations ?? []}
            llmIntegrations={(llmIntegrations ?? []).map((entry) => ({
              id: entry.id,
              name: entry.name,
              provider: entry.provider,
              isSystemDefault: entry.llmProviderConfig?.isDefault ?? false,
            }))}
            promptConfigs={promptConfigs ?? []}
          />
        );
      case "rules":
        return (
          <RulesSection
            {...sectionProps}
            policy={policy}
            reviewSystemDisabled={reviewSystemEnabled === false}
            defaultRevertMinutes={Math.round(
              REVERT_DECISION_WINDOW_SECONDS_DEFAULT / 60
            )}
            systemAbandonedMinutes={positiveNumber(abandonedRunConfig?.value)}
            runWorkflows={runWorkflows}
          />
        );
      case "features":
        return (
          <FeaturesSection
            {...sectionProps}
            exportTemplates={exportTemplates ?? []}
          />
        );
      case "access":
        return (
          <AccessSection
            {...sectionProps}
            roles={roles}
            allUsers={allUsers}
            allGroups={allGroups?.map((group) => ({
              ...group,
              users: group.assignedUsers,
            }))}
            creatorId={creatorId}
            rolesLoading={rolesLoading}
            usersLoading={allUsersLoading}
            groupsLoading={groupsLoading}
          />
        );
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!isSubmitting && !open) onClose();
      }}
    >
      <DialogContent
        className="flex h-[90vh] flex-col overflow-hidden sm:max-w-[900px] lg:max-w-[1200px]"
        data-testid="create-project-wizard"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          setFocus("name");
        }}
      >
        <Form {...form}>
          <form
            onSubmit={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                event.target instanceof HTMLElement &&
                event.target.tagName !== "TEXTAREA"
              ) {
                event.preventDefault();
              }
            }}
            className="flex min-h-0 flex-1 flex-col gap-4"
          >
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <CirclePlus className="h-5 w-5" />
                {tWizard("title")}
              </DialogTitle>
              <DialogDescription>{tWizard("description")}</DialogDescription>
            </DialogHeader>

            <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row">
              <ProjectWizardRail
                sections={railSections}
                current={currentSection}
                onSelect={setCurrentSection}
              />
              <div className="flex min-h-0 flex-1 flex-col gap-3">
                <h2
                  className="text-lg font-semibold"
                  data-testid="project-wizard-section-title"
                >
                  {sectionLabels[currentSection]}
                </h2>
                <div
                  key={currentSection}
                  className="min-h-0 flex-1 overflow-y-auto pe-2"
                  data-testid={`project-wizard-panel-${currentSection}`}
                >
                  {renderSection()}
                </div>
              </div>
            </div>

            <DialogFooter className="flex shrink-0 items-center justify-between sm:justify-between">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    setCurrentSection(WIZARD_SECTIONS[sectionIndex - 1])
                  }
                  disabled={isSubmitting || sectionIndex === 0}
                  data-testid="project-wizard-previous"
                >
                  <ChevronLeft className="h-4 w-4" />
                  {tCommon("actions.previous")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    setCurrentSection(WIZARD_SECTIONS[sectionIndex + 1])
                  }
                  disabled={
                    isSubmitting || sectionIndex === WIZARD_SECTIONS.length - 1
                  }
                  data-testid="project-wizard-next"
                >
                  {tCommon("actions.next")}
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={onClose}
                  disabled={isSubmitting}
                >
                  {tCommon("cancel")}
                </Button>
                <Button
                  type="button"
                  onClick={handleCreate}
                  disabled={
                    isSubmitting ||
                    isLoading ||
                    keyStatus.pending ||
                    values.name.trim() === ""
                  }
                  data-testid="project-wizard-create"
                >
                  {isSubmitting ? (
                    tWizard("actions.creating")
                  ) : (
                    <>
                      <Check className="h-4 w-4" />
                      {tWizard("actions.create")}
                    </>
                  )}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
