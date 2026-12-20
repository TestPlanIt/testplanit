"use client";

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
import LoadingSpinner from "@/components/LoadingSpinner";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, type ReactNode } from "react";
import type { UseFormReturn } from "react-hook-form";

import { WorkflowScope } from "~/zenstack/models";

import {
  summarizeProjectWizard,
  WIZARD_SECTIONS,
  type ProjectWizardValues,
  type WizardIssue,
  type WizardSectionId,
} from "./projectWizardModel";
import {
  WIZARD_SECTION_ICONS,
  type WizardRailSection,
} from "./ProjectWizardRail";
import { AccessSection } from "./sections/AccessSection";
import { DetailsSection } from "./sections/DetailsSection";
import { FeaturesSection } from "./sections/FeaturesSection";
import {
  IntegrationsSection,
  type WizardIntegration,
} from "./sections/IntegrationsSection";
import { RulesSection } from "./sections/RulesSection";
import { TemplatesSection } from "./sections/TemplatesSection";
import {
  WorkflowsSection,
  type WizardWorkflow,
} from "./sections/WorkflowsSection";
import type { ProjectWizardData } from "./useProjectWizardData";
import {
  WizardBody,
  WizardModeProvider,
  type WizardMode,
} from "./WizardLayout";

interface ProjectWizardDialogProps {
  mode: WizardMode;
  isOpen: boolean;
  onClose: () => void;
  isSubmitting: boolean;
  testId: string;
  icon: LucideIcon;
  title: string;
  description: string;

  form: UseFormReturn<ProjectWizardValues>;
  values: ProjectWizardValues;
  data: ProjectWizardData;
  /** The issue trackers to offer, when they differ from the data's own. */
  integrations?: WizardIntegration[];

  currentSection: WizardSectionId;
  onSectionChange: (section: WizardSectionId) => void;
  /** True while the open section cannot be shown yet. */
  loading?: boolean;

  issues: WizardIssue[];
  /** True once every problem should be shown, not only a refused name. */
  showErrors: boolean;
  nameError: string | null;
  keyTaken: boolean;
  onNameBlur: () => void;

  access: {
    /** The project being edited; left out while it does not exist yet. */
    projectId?: number;
    /** The new project's creator, listed to begin with. */
    creatorId?: string;
    usersLoading: boolean;
    groupsLoading: boolean;
  };
  issueTrackerNotice?: ReactNode;

  primary: {
    label: ReactNode;
    onClick: () => void;
    disabled: boolean;
    testId: string;
  };
  cancelTestId?: string;
}

/**
 * The project dialog: sections down the left, the open one beside them, and
 * the buttons below. Creating a project and editing one both render through
 * it, so the two offer the same sections and options.
 */
export function ProjectWizardDialog({
  mode,
  isOpen,
  onClose,
  isSubmitting,
  testId,
  icon: TitleIcon,
  title,
  description,
  form,
  values,
  data,
  integrations = data.integrations ?? [],
  currentSection,
  onSectionChange,
  loading = false,
  issues,
  showErrors,
  nameError,
  keyTaken,
  onNameBlur,
  access,
  issueTrackerNotice,
  primary,
  cancelTestId,
}: ProjectWizardDialogProps) {
  const t = useTranslations();
  const tWizard = useTranslations("admin.projects.wizard");
  const tCommon = useTranslations("common");

  // The name is where typing starts; when the dialog opened before its
  // values had arrived, it takes the focus once they have.
  const wasLoadingRef = useRef(loading);
  useEffect(() => {
    if (wasLoadingRef.current && !loading && currentSection === "details") {
      form.setFocus("name");
    }
    wasLoadingRef.current = loading;
  }, [loading, currentSection, form]);

  const errorFor = (field: keyof ProjectWizardValues) => {
    const issue = issues.find((entry) => entry.field === field);
    if (!issue) return undefined;
    if (!showErrors && !(field === "name" && issue.message)) return undefined;
    return (
      issue.message ?? t(issue.messageKey as "common.cancel", issue.values)
    );
  };

  const workflows = (data.workflows ?? []) as WizardWorkflow[];
  const selectedWorkflowIds = new Set(values.selectedWorkflows);
  const runWorkflows = workflows.filter(
    (workflow) =>
      workflow.scope === WorkflowScope.RUNS &&
      selectedWorkflowIds.has(workflow.id)
  );

  const summaries = summarizeProjectWizard(values, {
    recordKeysEnabled: data.recordKeysEnabled,
    totals: {
      workflows: workflows.length,
      statuses: data.statuses?.length ?? 0,
      milestoneTypes: data.milestoneTypes?.length ?? 0,
    },
    integrationName:
      integrations.find((entry) => entry.id === values.selectedIntegration)
        ?.name ?? null,
    llmIntegrationName: values.aiEnabled
      ? (data.llmIntegrations?.find(
          (entry) => entry.id === values.selectedLlmIntegration
        )?.name ?? null)
      : tWizard("summaries.aiOff"),
    defaultRoleName:
      data.roles?.find((role) => String(role.id) === values.defaultRoleId)
        ?.name ?? null,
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
      icon: WIZARD_SECTION_ICONS[id],
      summary: loading
        ? ""
        : (summary.text ??
          tWizard(
            `summaries.${summary.key}` as "summaries.detailsEmpty",
            summary.values
          )),
      hasError:
        (showErrors || (id === "details" && nameError !== null)) &&
        issues.some((issue) => issue.section === id),
    };
  });

  const sectionIndex = WIZARD_SECTIONS.indexOf(currentSection);
  const sectionProps = { form, errorFor };

  const renderSection = () => {
    switch (currentSection) {
      case "details":
        return (
          <DetailsSection
            {...sectionProps}
            recordKeysEnabled={data.recordKeysEnabled}
            formatKey={data.formatKey}
            keyTaken={keyTaken}
            onNameBlur={onNameBlur}
          />
        );
      case "templates":
        return (
          <TemplatesSection
            {...sectionProps}
            templates={data.templates ?? []}
          />
        );
      case "workflows":
        return (
          <WorkflowsSection
            {...sectionProps}
            workflows={workflows}
            statuses={data.statuses ?? []}
            milestoneTypes={data.milestoneTypes ?? []}
            configurations={data.configurations ?? []}
          />
        );
      case "integrations":
        return (
          <IntegrationsSection
            {...sectionProps}
            integrations={integrations}
            llmIntegrations={(data.llmIntegrations ?? []).map((entry) => ({
              id: entry.id,
              name: entry.name,
              provider: entry.provider,
              isSystemDefault: entry.llmProviderConfig?.isDefault ?? false,
            }))}
            promptConfigs={data.promptConfigs ?? []}
            issueTrackerNotice={issueTrackerNotice}
          />
        );
      case "rules":
        return (
          <RulesSection
            {...sectionProps}
            policy={data.policy}
            reviewSystemDisabled={data.reviewSystemDisabled}
            defaultRevertMinutes={data.defaultRevertMinutes}
            systemAbandonedMinutes={data.systemAbandonedMinutes}
            runWorkflows={runWorkflows}
          />
        );
      case "features":
        return (
          <FeaturesSection
            {...sectionProps}
            exportTemplates={data.exportTemplates ?? []}
          />
        );
      case "access":
        return (
          <AccessSection
            {...sectionProps}
            roles={data.roles}
            allUsers={data.allUsers}
            allGroups={data.allGroups?.map((group) => ({
              ...group,
              users: group.assignedUsers,
            }))}
            projectId={access.projectId}
            creatorId={access.creatorId}
            rolesLoading={data.rolesLoading}
            usersLoading={access.usersLoading}
            groupsLoading={access.groupsLoading}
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
        data-testid={testId}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (currentSection === "details" && !loading) {
            form.setFocus("name");
            return;
          }
          (event.currentTarget as HTMLElement | null)
            ?.querySelector<HTMLElement>('[aria-current="step"]')
            ?.focus();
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
                <TitleIcon className="h-5 w-5" />
                {title}
              </DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </DialogHeader>

            <WizardModeProvider value={mode}>
              <WizardBody
                sections={railSections}
                current={currentSection}
                onSelect={onSectionChange}
              >
                {loading ? (
                  <div
                    className="flex h-full items-center justify-center"
                    data-testid="project-wizard-loading"
                  >
                    <LoadingSpinner />
                  </div>
                ) : (
                  renderSection()
                )}
              </WizardBody>
            </WizardModeProvider>

            <DialogFooter className="flex shrink-0 items-center justify-between sm:justify-between">
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    onSectionChange(WIZARD_SECTIONS[sectionIndex - 1])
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
                    onSectionChange(WIZARD_SECTIONS[sectionIndex + 1])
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
                  data-testid={cancelTestId}
                >
                  {tCommon("cancel")}
                </Button>
                <Button
                  type="button"
                  onClick={primary.onClick}
                  disabled={primary.disabled}
                  data-testid={primary.testId}
                >
                  {primary.label}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
