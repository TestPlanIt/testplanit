"use client";

import DynamicIcon from "@/components/DynamicIcon";
import StatusDisplay from "@/components/StatusDisplay";
import { MultiAsyncCombobox } from "@/components/ui/multi-async-combobox";
import { Text } from "@/components/ui/typography";
import { WorkflowStateDisplay } from "@/components/WorkflowStateDisplay";
import {
  CircleCheckBig,
  Combine,
  Compass,
  ListChecks,
  Milestone,
  PlayCircle,
  type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useMemo } from "react";

import type { AsyncOptionsFetcher } from "~/hooks/useAsyncComboboxOptions";
import type { IconName } from "~/types/globals";
import { WorkflowScope } from "~/zenstack/models";

import { SelectionGroup } from "../SelectionGroup";
import { SectionIntro, type WizardSectionProps } from "../WizardLayout";

export interface WizardWorkflow {
  id: number;
  name: string;
  scope: WorkflowScope;
  isDefault: boolean;
  workflowType: string;
  icon: { name: string };
  color: { value: string };
}

export interface WizardStatus {
  id: number;
  name: string;
  color?: { value: string } | null;
}

export interface WizardMilestoneType {
  id: number;
  name: string;
  icon?: { name: string } | null;
}

export interface WizardConfiguration {
  id: number;
  name: string;
}

interface WorkflowsSectionProps extends WizardSectionProps {
  workflows: WizardWorkflow[];
  statuses: WizardStatus[];
  milestoneTypes: WizardMilestoneType[];
  configurations: WizardConfiguration[];
}

const WORKFLOW_GROUPS: {
  scope: WorkflowScope;
  id: string;
  icon: LucideIcon;
  titleKey: string;
  descriptionKey: string;
}[] = [
  {
    scope: WorkflowScope.CASES,
    id: "wizard-case-workflows",
    icon: ListChecks,
    titleKey: "groups.caseWorkflows",
    descriptionKey: "groups.caseWorkflowsDescription",
  },
  {
    scope: WorkflowScope.RUNS,
    id: "wizard-run-workflows",
    icon: PlayCircle,
    titleKey: "groups.runWorkflows",
    descriptionKey: "groups.runWorkflowsDescription",
  },
  {
    scope: WorkflowScope.SESSIONS,
    id: "wizard-session-workflows",
    icon: Compass,
    titleKey: "groups.sessionWorkflows",
    descriptionKey: "groups.sessionWorkflowsDescription",
  },
];

export function WorkflowsSection({
  form,
  errorFor,
  workflows,
  statuses,
  milestoneTypes,
  configurations,
}: WorkflowsSectionProps) {
  const t = useTranslations("admin.projects.wizard");
  const tCommon = useTranslations("common");
  const { watch, setValue } = form;

  const selectedWorkflows = watch("selectedWorkflows");
  const selectedStatuses = watch("selectedStatuses");
  const selectedMilestoneTypes = watch("selectedMilestoneTypes");
  const selectedConfigurations = watch("selectedConfigurations");

  const chosenConfigurations = useMemo(
    () =>
      configurations.filter((configuration) =>
        selectedConfigurations.includes(configuration.id)
      ),
    [configurations, selectedConfigurations]
  );

  const fetchConfigurations = useCallback<
    AsyncOptionsFetcher<WizardConfiguration>
  >(
    async (query, page, pageSize) => {
      const search = query.trim().toLowerCase();
      const matches = search
        ? configurations.filter((configuration) =>
            configuration.name.toLowerCase().includes(search)
          )
        : configurations;
      return {
        results: matches.slice(page * pageSize, (page + 1) * pageSize),
        total: matches.length,
      };
    },
    [configurations]
  );

  return (
    <div className="space-y-6">
      <SectionIntro createOnly>{t("intro.workflows")}</SectionIntro>

      {WORKFLOW_GROUPS.map((group, index) => {
        const items = workflows.filter(
          (workflow) => workflow.scope === group.scope
        );
        if (items.length === 0) return null;
        const groupIds = items.map((workflow) => workflow.id);
        return (
          <SelectionGroup
            key={group.scope}
            id={group.id}
            title={t(group.titleKey as "groups.caseWorkflows")}
            description={t(
              group.descriptionKey as "groups.caseWorkflowsDescription"
            )}
            icon={group.icon}
            required
            items={items}
            selectedIds={selectedWorkflows.filter((id) =>
              groupIds.includes(id)
            )}
            lockedIds={items
              .filter((workflow) => workflow.isDefault)
              .map((workflow) => workflow.id)}
            lockedLabel={tCommon("fields.default")}
            onChange={(ids) =>
              setValue(
                "selectedWorkflows",
                [
                  ...selectedWorkflows.filter((id) => !groupIds.includes(id)),
                  ...ids,
                ],
                { shouldDirty: true }
              )
            }
            error={index === 0 ? errorFor("selectedWorkflows") : undefined}
            renderItem={(workflow) => (
              <WorkflowStateDisplay
                state={{
                  name: workflow.name,
                  icon: { name: workflow.icon.name as IconName },
                  color: workflow.color,
                }}
                size="sm"
              />
            )}
          />
        );
      })}

      <SelectionGroup
        id="wizard-statuses"
        title={t("labels.statuses")}
        description={t("groups.statusesDescription")}
        icon={CircleCheckBig}
        required
        items={statuses}
        selectedIds={selectedStatuses}
        onChange={(ids) =>
          setValue("selectedStatuses", ids, { shouldDirty: true })
        }
        error={errorFor("selectedStatuses")}
        renderItem={(status) => (
          <StatusDisplay
            name={status.name}
            color={status.color?.value}
            dotClassName="w-3 h-3 rounded-full"
            nameClassName="text-sm"
          />
        )}
      />

      <SelectionGroup
        id="wizard-milestone-types"
        title={tCommon("fields.milestoneTypes")}
        description={t("descriptions.milestoneTypes")}
        icon={Milestone}
        items={milestoneTypes}
        selectedIds={selectedMilestoneTypes}
        onChange={(ids) =>
          setValue("selectedMilestoneTypes", ids, { shouldDirty: true })
        }
        renderItem={(milestoneType) => (
          <span className="flex items-center gap-2 text-sm">
            {milestoneType.icon && (
              <DynamicIcon
                name={milestoneType.icon.name as IconName}
                className="h-4 w-4"
              />
            )}
            {milestoneType.name}
          </span>
        )}
      />

      <section className="space-y-2" data-testid="wizard-configurations-group">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Combine className="h-4 w-4" />
          {tCommon("fields.configurations")}
        </h3>
        <Text variant="muted">{t("descriptions.configurations")}</Text>
        {configurations.length === 0 ? (
          <Text variant="muted">{t("descriptions.noConfigurations")}</Text>
        ) : (
          <div data-testid="wizard-configurations-picker">
            <MultiAsyncCombobox<WizardConfiguration>
              value={chosenConfigurations}
              onValueChange={(chosen) =>
                setValue(
                  "selectedConfigurations",
                  chosen.map((configuration) => configuration.id),
                  { shouldDirty: true }
                )
              }
              fetchOptions={fetchConfigurations}
              renderOption={(configuration) => (
                <span className="flex min-w-0 items-center gap-1">
                  <Combine className="h-4 w-4 shrink-0" />
                  <span className="truncate">{configuration.name}</span>
                </span>
              )}
              getOptionValue={(configuration) => configuration.id}
              getOptionLabel={(configuration) => configuration.name}
              ariaLabel={tCommon("fields.configurations")}
            />
          </div>
        )}
      </section>
    </div>
  );
}
