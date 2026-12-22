"use client";

import { AlertDescription, AlertTitle } from "@/components/ui/alert";
import { WarningAlert } from "@/components/ui/warning-alert";
import { useQueryClient } from "@tanstack/react-query";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { Check, SquarePen, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";

import {
  removeProjectIntegration,
  switchProjectIntegration,
} from "~/app/actions/project-integration";
import {
  buildProjectAccessFormState,
  useSaveProjectAccess,
  type ProjectAccessFormState,
} from "~/hooks/useProjectAccessForm";
import { isUniqueConstraintError } from "~/lib/utils/errors";
import { schema } from "~/zenstack/schema";

import { ExtendedProjects } from "./columns";
import {
  buildProjectEditPlan,
  buildProjectEditValues,
  buildProjectWizardDefaults,
  WIZARD_SECTIONS,
  type IdChanges,
  type ProjectWizardValues,
  type WizardSectionId,
} from "./wizard/projectWizardModel";
import { ProjectWizardDialog } from "./wizard/ProjectWizardDialog";
import { errorText, PROJECT_KEY_CONSTRAINT } from "./wizard/saveErrors";
import type { WizardIntegration } from "./wizard/sections/IntegrationsSection";
import { useProjectWizardChecks } from "./wizard/useProjectWizardChecks";
import { useProjectWizardData } from "./wizard/useProjectWizardData";

export type EditProjectSection = WizardSectionId;

/** The section a `tab` link parameter opens; an unknown one opens Details. */
export function editProjectSectionForTab(
  tab: string | null
): EditProjectSection {
  if (tab === "users" || tab === "groups") return "access";
  return (WIZARD_SECTIONS as readonly string[]).includes(tab ?? "")
    ? (tab as EditProjectSection)
    : "details";
}

interface EditProjectModalProps {
  project: ExtendedProjects;
  isOpen: boolean;
  onClose: () => void;
  initialSection?: EditProjectSection;
}

export function EditProjectModal({
  project,
  isOpen,
  onClose,
  initialSection = "details",
}: EditProjectModalProps) {
  const t = useTranslations();
  const tEdit = useTranslations("admin.projects.edit");
  const tIntegration = useTranslations(
    "projects.settings.integrations.integration"
  );
  const tCommon = useTranslations("common");
  const projectId = project.id;

  const [currentSection, setCurrentSection] =
    useState<WizardSectionId>(initialSection);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  const queryClient = useQueryClient();
  const queries = useClientQueries(schema);
  const { mutateAsync: updateProject } = queries.projects.useUpdate();
  const { mutateAsync: createTemplateLinks } =
    queries.templateProjectAssignment.useCreateMany();
  const { mutateAsync: deleteTemplateLinks } =
    queries.templateProjectAssignment.useDeleteMany();
  const { mutateAsync: createWorkflowLinks } =
    queries.projectWorkflowAssignment.useCreateMany();
  const { mutateAsync: deleteWorkflowLinks } =
    queries.projectWorkflowAssignment.useDeleteMany();
  const { mutateAsync: createStatusLinks } =
    queries.projectStatusAssignment.useCreateMany();
  const { mutateAsync: deleteStatusLinks } =
    queries.projectStatusAssignment.useDeleteMany();
  const { mutateAsync: createMilestoneTypeLinks } =
    queries.milestoneTypesAssignment.useCreateMany();
  const { mutateAsync: deleteMilestoneTypeLinks } =
    queries.milestoneTypesAssignment.useDeleteMany();
  const { mutateAsync: createConfigurationLinks } =
    queries.projectConfigurationAssignment.useCreateMany();
  const { mutateAsync: deleteConfigurationLinks } =
    queries.projectConfigurationAssignment.useDeleteMany();
  const { mutateAsync: createExportTemplateLinks } =
    queries.caseExportTemplateProjectAssignment.useCreateMany();
  const { mutateAsync: deleteExportTemplateLinks } =
    queries.caseExportTemplateProjectAssignment.useDeleteMany();
  const { mutateAsync: createProjectModel } =
    queries.projectLlmIntegration.useCreate();
  const { mutateAsync: updateProjectModel } =
    queries.projectLlmIntegration.useUpdate();
  const { mutateAsync: deleteProjectModel } =
    queries.projectLlmIntegration.useDelete();
  const saveProjectAccess = useSaveProjectAccess(projectId);

  const data = useProjectWizardData(isOpen);

  const { data: stored } = queries.projects.useFindFirst(
    {
      where: { id: projectId },
      include: {
        assignedTemplates: { select: { templateId: true } },
        assignedWorkflows: { select: { workflowId: true } },
        assignedStatuses: { select: { statusId: true } },
        milestoneTypes: { select: { milestoneTypeId: true } },
        assignedConfigurations: { select: { configurationId: true } },
        assignedExportTemplates: { select: { templateId: true } },
        projectIntegrations: {
          where: { isActive: true },
          select: {
            id: true,
            integration: {
              select: { id: true, name: true, provider: true, settings: true },
            },
          },
        },
        projectLlmIntegrations: {
          where: { isActive: true },
          select: { id: true, llmIntegrationId: true },
        },
      },
    },
    { enabled: isOpen }
  );

  const { data: inboundWebhooks } = queries.webhookConfig.useFindMany(
    { where: { projectId, direction: "INBOUND" }, select: { id: true } },
    { enabled: isOpen }
  );

  const { data: userPermissionsData, isLoading: userPermsLoading } =
    queries.userProjectPermission.useFindMany(
      { where: { projectId } },
      { enabled: isOpen }
    );
  const { data: groupPermissionsData } =
    queries.groupProjectPermission.useFindMany(
      { where: { projectId } },
      { enabled: isOpen }
    );
  const { data: projectAssignments, isLoading: assignmentsLoading } =
    queries.projectAssignment.useFindMany(
      { where: { projectId }, select: { userId: true } },
      { enabled: isOpen }
    );

  const form = useForm<ProjectWizardValues>({
    defaultValues: {
      ...buildProjectWizardDefaults({
        systemDefaultTemplateId: null,
        workflowIds: [],
        statusIds: [],
        milestoneTypeIds: [],
        groupIds: [],
        creatorId: undefined,
      }),
      name: project.name ?? "",
    },
  });
  const { setValue, reset, getValues } = form;

  // What the dialog opened with; saving writes only what differs from it.
  const [initial, setInitial] = useState<{
    values: ProjectWizardValues;
    access: ProjectAccessFormState;
    assignedUserIds: string[];
    projectIntegrationId: string | null;
    projectModelId: string | null;
    /** The project's tracker when it is no longer offered to new projects. */
    keptIntegration: WizardIntegration | null;
  } | null>(null);

  const {
    templates,
    workflows,
    statuses,
    milestoneTypes,
    configurations,
    exportTemplates,
    integrations,
    allGroups,
  } = data;

  const filledRef = useRef(false);
  useEffect(() => {
    // Filled once: a later refresh of any of these lists must not replace
    // what has been typed or picked.
    if (filledRef.current) return;
    if (
      !stored ||
      !projectAssignments ||
      !userPermissionsData ||
      !groupPermissionsData ||
      !allGroups ||
      !templates ||
      !workflows ||
      !statuses ||
      !milestoneTypes ||
      !configurations ||
      !exportTemplates ||
      !integrations
    ) {
      return;
    }

    const access = buildProjectAccessFormState({
      assignments: projectAssignments,
      userPermissions: userPermissionsData,
      groupPermissions: groupPermissionsData,
      groups: allGroups,
    });
    const activeIntegration = stored.projectIntegrations[0] ?? null;
    const activeModel = stored.projectLlmIntegrations[0] ?? null;
    const ids = (rows: { id: number }[]) => rows.map((row) => row.id);

    const values = buildProjectEditValues({
      project: stored,
      linked: {
        templateIds: stored.assignedTemplates.map((row) => row.templateId),
        workflowIds: stored.assignedWorkflows.map((row) => row.workflowId),
        statusIds: stored.assignedStatuses.map((row) => row.statusId),
        milestoneTypeIds: stored.milestoneTypes.map(
          (row) => row.milestoneTypeId
        ),
        configurationIds: stored.assignedConfigurations.map(
          (row) => row.configurationId
        ),
        exportTemplateIds: stored.assignedExportTemplates.map(
          (row) => row.templateId
        ),
      },
      offered: {
        templateIds: ids(templates),
        workflowIds: ids(workflows),
        statusIds: ids(statuses),
        milestoneTypeIds: ids(milestoneTypes),
        configurationIds: ids(configurations),
        exportTemplateIds: ids(exportTemplates),
      },
      integrationId: activeIntegration?.integration.id ?? null,
      llmIntegrationId: activeModel?.llmIntegrationId ?? null,
      access,
    });

    filledRef.current = true;
    reset(values);
    setInitial({
      values,
      access,
      assignedUserIds: projectAssignments.map(
        (assignment) => assignment.userId
      ),
      projectIntegrationId: activeIntegration?.id ?? null,
      projectModelId: activeModel?.id ?? null,
      keptIntegration:
        activeIntegration &&
        !integrations.some(
          (entry) => entry.id === activeIntegration.integration.id
        )
          ? activeIntegration.integration
          : null,
    });
  }, [
    stored,
    projectAssignments,
    userPermissionsData,
    groupPermissionsData,
    allGroups,
    templates,
    workflows,
    statuses,
    milestoneTypes,
    configurations,
    exportTemplates,
    integrations,
    reset,
  ]);

  const {
    values,
    nameError,
    checkProjectName,
    handleNameBlur,
    recordNameCheck,
    keyStatus,
    issues,
    validate,
  } = useProjectWizardChecks({
    form,
    isOpen,
    policy: data.policy,
    excludeProjectId: projectId,
    currentKey: initial ? initial.values.key || null : project.key,
    initialValues: initial?.values,
  });

  useEffect(() => {
    if (!values.isCompleted && values.completedAt !== null) {
      setValue("completedAt", null);
    }
  }, [values.isCompleted, values.completedAt, setValue]);

  const keptIntegration = initial?.keptIntegration ?? null;
  const offeredIntegrations = useMemo(
    () =>
      keptIntegration
        ? [...(integrations ?? []), keptIntegration]
        : (integrations ?? []),
    [integrations, keptIntegration]
  );

  const savedIntegrationId = initial?.values.selectedIntegration ?? null;
  const hasInboundWebhook = (inboundWebhooks?.length ?? 0) > 0;
  const trackerChange =
    !initial ||
    savedIntegrationId === null ||
    values.selectedIntegration === savedIntegrationId
      ? null
      : values.selectedIntegration === null
        ? "remove"
        : "switch";

  const issueTrackerNotice = trackerChange && (
    <WarningAlert data-testid="edit-project-tracker-change-warning">
      <TriangleAlert className="h-4 w-4" />
      <AlertTitle>
        {tIntegration(
          trackerChange === "remove"
            ? "removeWarningTitle"
            : "switchTrackerWarningTitle"
        )}
      </AlertTitle>
      <AlertDescription>
        <ul className="list-inside list-disc space-y-1">
          <li>{tIntegration(`${trackerChange}Warning1`)}</li>
          <li>{tIntegration(`${trackerChange}Warning2`)}</li>
          <li>{tIntegration(`${trackerChange}Warning3`)}</li>
          {hasInboundWebhook && (
            <li>{tIntegration(`${trackerChange}Warning4`)}</li>
          )}
        </ul>
      </AlertDescription>
    </WarningAlert>
  );

  const handleSave = async () => {
    if (isSubmitting || !initial) return;
    setIsSubmitting(true);
    setShowErrors(true);

    try {
      const submitted = getValues();
      const nextNameError = await checkProjectName(submitted.name);

      const blocking = validate(submitted, nextNameError);
      if (blocking.length > 0) {
        setCurrentSection(blocking[0].section);
        return;
      }

      const plan = buildProjectEditPlan(initial.values, submitted, data.policy);

      // New links go in before the project columns that may point at them
      // (its default template, the state abandoned runs move to), and links
      // are taken away only after those columns no longer do.
      const added = (
        changes: IdChanges,
        create: (rows: number[]) => Promise<unknown>
      ) => (changes.add.length > 0 ? [create(changes.add)] : []);
      await Promise.all([
        ...added(plan.templates, (ids) =>
          createTemplateLinks({
            data: ids.map((templateId) => ({ templateId, projectId })),
            skipDuplicates: true,
          })
        ),
        ...added(plan.workflows, (ids) =>
          createWorkflowLinks({
            data: ids.map((workflowId) => ({ workflowId, projectId })),
            skipDuplicates: true,
          })
        ),
        ...added(plan.statuses, (ids) =>
          createStatusLinks({
            data: ids.map((statusId) => ({ statusId, projectId })),
            skipDuplicates: true,
          })
        ),
        ...added(plan.milestoneTypes, (ids) =>
          createMilestoneTypeLinks({
            data: ids.map((milestoneTypeId) => ({
              milestoneTypeId,
              projectId,
            })),
            skipDuplicates: true,
          })
        ),
        ...added(plan.configurations, (ids) =>
          createConfigurationLinks({
            data: ids.map((configurationId) => ({
              configurationId,
              projectId,
            })),
            skipDuplicates: true,
          })
        ),
        ...added(plan.exportTemplates, (ids) =>
          createExportTemplateLinks({
            data: ids.map((templateId) => ({ templateId, projectId })),
            skipDuplicates: true,
          })
        ),
      ]);

      if (typeof plan.integrationId === "number") {
        const result = await switchProjectIntegration({
          projectId,
          integrationId: plan.integrationId,
        });
        if (!result.success) {
          setCurrentSection("integrations");
          toast.error(
            result.error ??
              t("projects.settings.integrations.integrationAssignError")
          );
          return;
        }
      }

      if (typeof plan.llmIntegrationId === "number") {
        if (initial.projectModelId) {
          await updateProjectModel({
            where: { id: initial.projectModelId },
            data: { llmIntegrationId: plan.llmIntegrationId, isActive: true },
          });
        } else {
          await createProjectModel({
            data: {
              projectId,
              llmIntegrationId: plan.llmIntegrationId,
              isActive: true,
            },
          });
        }
      }

      if (Object.keys(plan.project).length > 0) {
        await updateProject({ where: { id: projectId }, data: plan.project });
      }

      if (plan.llmIntegrationId === null && initial.projectModelId) {
        await deleteProjectModel({ where: { id: initial.projectModelId } });
      }

      const removed = (
        changes: IdChanges,
        remove: (rows: number[]) => Promise<unknown>
      ) => (changes.remove.length > 0 ? [remove(changes.remove)] : []);
      await Promise.all([
        ...removed(plan.templates, (ids) =>
          deleteTemplateLinks({
            where: { projectId, templateId: { in: ids } },
          })
        ),
        ...removed(plan.workflows, (ids) =>
          deleteWorkflowLinks({
            where: { projectId, workflowId: { in: ids } },
          })
        ),
        ...removed(plan.statuses, (ids) =>
          deleteStatusLinks({ where: { projectId, statusId: { in: ids } } })
        ),
        ...removed(plan.milestoneTypes, (ids) =>
          deleteMilestoneTypeLinks({
            where: { projectId, milestoneTypeId: { in: ids } },
          })
        ),
        ...removed(plan.configurations, (ids) =>
          deleteConfigurationLinks({
            where: { projectId, configurationId: { in: ids } },
          })
        ),
        ...removed(plan.exportTemplates, (ids) =>
          deleteExportTemplateLinks({
            where: { projectId, templateId: { in: ids } },
          })
        ),
      ]);

      if (plan.integrationId === null && initial.projectIntegrationId) {
        const result = await removeProjectIntegration(
          initial.projectIntegrationId
        );
        if (!result.success) {
          setCurrentSection("integrations");
          toast.error(
            result.error ??
              t("projects.settings.integrations.integrationRemoveError")
          );
          return;
        }
      }
      if (plan.integrationId !== undefined) {
        // The server actions write outside the query hooks, which would
        // otherwise refresh what other screens show of the project's tracker.
        await queryClient.invalidateQueries({ queryKey: ["zenstack"] });
      }

      const accessSaved = await saveProjectAccess({
        initial: initial.access,
        submitted,
        assignedUserIds: initial.assignedUserIds,
      });
      if (!accessSaved) {
        setCurrentSection("access");
        toast.error(tCommon("messages.projectUpdateError"));
        return;
      }

      toast.success(tCommon("messages.projectUpdated"));
      onClose();
    } catch (error) {
      console.error("Failed to update project:", error);
      const text = errorText(error);
      if (isUniqueConstraintError(error)) {
        setCurrentSection("details");
        if (PROJECT_KEY_CONSTRAINT.test(text)) {
          toast.error(t("projects.settings.advanced.recordKey.taken"));
        } else {
          const message = tCommon("errors.projectNameExists");
          toast.error(message);
          recordNameCheck(getValues("name"), message);
        }
      } else {
        toast.error(text.trim() || tCommon("messages.projectUpdateError"));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <ProjectWizardDialog
      mode="edit"
      isOpen={isOpen}
      onClose={onClose}
      isSubmitting={isSubmitting}
      testId="edit-project-dialog"
      icon={SquarePen}
      title={tEdit("title")}
      description={tEdit("intro")}
      form={form}
      values={values}
      data={data}
      integrations={offeredIntegrations}
      currentSection={currentSection}
      onSectionChange={setCurrentSection}
      loading={!initial}
      issues={issues}
      showErrors={showErrors}
      nameError={nameError}
      keyTaken={keyStatus.taken}
      onNameBlur={handleNameBlur}
      access={{
        projectId,
        usersLoading:
          data.allUsersLoading || assignmentsLoading || userPermsLoading,
        groupsLoading: data.groupsLoading,
      }}
      issueTrackerNotice={issueTrackerNotice}
      cancelTestId="edit-project-cancel"
      primary={{
        label: (
          <>
            <Check className="h-4 w-4" />
            {tCommon("actions.save")}
          </>
        ),
        onClick: handleSave,
        disabled:
          isSubmitting ||
          !initial ||
          data.isLoading ||
          keyStatus.pending ||
          values.name.trim() === "",
        testId: "edit-project-save",
      }}
    />
  );
}
