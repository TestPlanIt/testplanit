"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { isUniqueConstraintError } from "~/lib/utils/errors";

import { Check, CirclePlus } from "lucide-react";

import {
  buildProjectCreatePlan,
  buildProjectWizardDefaults,
  type ProjectWizardValues,
  type WizardSectionId,
} from "./wizard/projectWizardModel";
import { ProjectWizardDialog } from "./wizard/ProjectWizardDialog";
import { errorText, PROJECT_KEY_CONSTRAINT } from "./wizard/saveErrors";
import { useProjectWizardChecks } from "./wizard/useProjectWizardChecks";
import { useProjectWizardData } from "./wizard/useProjectWizardData";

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

  const data = useProjectWizardData(isOpen);
  const { templates, workflows, statuses, milestoneTypes, allGroups } = data;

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
  const { setValue, reset, getValues } = form;

  const {
    values,
    nameError,
    checkProjectName,
    handleNameBlur,
    recordNameCheck,
    resetNameCheck,
    keyStatus,
    issues,
    validate,
  } = useProjectWizardChecks({ form, isOpen, policy: data.policy });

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
    resetNameCheck();
  }, [isOpen, reset, getValues, defaultValues, resetNameCheck]);

  useEffect(() => {
    if (!values.isCompleted && values.completedAt !== null) {
      setValue("completedAt", null);
    }
  }, [values.isCompleted, values.completedAt, setValue]);

  const handleCreate = async () => {
    if (isSubmitting || !creatorId) return;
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

      const plan = buildProjectCreatePlan(submitted, {
        creatorId,
        now: new Date(),
        policy: data.policy,
        switchedOffAiDraftStates: data.switchedOffAiDraftStates,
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
          recordNameCheck(getValues("name"), message);
        }
      } else {
        toast.error(text.trim() || tWizard("errors.creationFailed"));
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <ProjectWizardDialog
      mode="create"
      isOpen={isOpen}
      onClose={onClose}
      isSubmitting={isSubmitting}
      testId="create-project-wizard"
      icon={CirclePlus}
      title={tWizard("title")}
      description={tWizard("description")}
      form={form}
      values={values}
      data={data}
      currentSection={currentSection}
      onSectionChange={setCurrentSection}
      issues={issues}
      showErrors={showErrors}
      nameError={nameError}
      keyTaken={keyStatus.taken}
      onNameBlur={handleNameBlur}
      access={{
        creatorId,
        usersLoading: data.allUsersLoading,
        groupsLoading: data.groupsLoading,
      }}
      primary={{
        label: isSubmitting ? (
          tWizard("actions.creating")
        ) : (
          <>
            <Check className="h-4 w-4" />
            {tWizard("actions.create")}
          </>
        ),
        onClick: handleCreate,
        disabled:
          isSubmitting ||
          data.isLoading ||
          keyStatus.pending ||
          values.name.trim() === "",
        testId: "project-wizard-create",
      }}
    />
  );
}
