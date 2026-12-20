"use client";

import {
  SettingLabel,
  SwitchSetting,
} from "@/components/project-settings/SettingRow";
import { WindowPolicyField } from "@/components/project-settings/WindowPolicyField";
import { AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Text } from "@/components/ui/typography";
import { WarningAlert } from "@/components/ui/warning-alert";
import { WorkflowStateDisplay } from "@/components/WorkflowStateDisplay";
import { Star, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { ABANDONED_RUN_MIN_IDLE_MINUTES } from "~/lib/services/abandonedRuns";
import type { IconName } from "~/types/globals";
import { systemDefaultLabelValues } from "~/utils/windowPolicy";

import type { WizardSystemPolicy } from "../projectWizardModel";
import {
  FieldError,
  SectionIntro,
  SettingsGroup,
  type WizardSectionProps,
} from "../WizardLayout";
import type { WizardWorkflow } from "./WorkflowsSection";

interface RulesSectionProps extends WizardSectionProps {
  policy: WizardSystemPolicy;
  reviewSystemDisabled: boolean;
  /** The built-in revert window, used when the system sets no ceiling. */
  defaultRevertMinutes: number;
  /** The system idle threshold projects inherit; null = cleanup is off. */
  systemAbandonedMinutes: number | null;
  /** The run workflow states picked for this project, in order. */
  runWorkflows: WizardWorkflow[];
}

export function RulesSection({
  form,
  errorFor,
  policy,
  reviewSystemDisabled,
  defaultRevertMinutes,
  systemAbandonedMinutes,
  runWorkflows,
}: RulesSectionProps) {
  const t = useTranslations("projects.settings.advanced");
  const tWizard = useTranslations("admin.projects.wizard");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const { watch, setValue } = form;

  const values = watch();
  const hasIssueIntegration = values.selectedIntegration !== null;
  const automaticStateId =
    runWorkflows.find((workflow) => workflow.workflowType === "DONE")?.id ??
    null;
  const abandonedStateId =
    values.abandonedRunStateId !== null &&
    runWorkflows.some((workflow) => workflow.id === values.abandonedRunStateId)
      ? values.abandonedRunStateId
      : automaticStateId;

  const set = <K extends keyof typeof values>(
    field: K,
    value: (typeof values)[K]
  ) => setValue(field as never, value as never, { shouldDirty: true });

  return (
    <div className="space-y-4">
      <SectionIntro createOnly>{tWizard("intro.rules")}</SectionIntro>

      <SettingsGroup
        title={t("sections.reviews")}
        data-testid="wizard-rules-reviews"
      >
        <SwitchSetting
          id="wizard-review-workflow-toggle"
          data-testid="wizard-review-workflow-toggle"
          checked={values.reviewWorkflowEnabled}
          onCheckedChange={(checked) => set("reviewWorkflowEnabled", checked)}
          label={t("reviewWorkflow.label")}
          description={t("reviewWorkflow.description")}
        >
          {values.reviewWorkflowEnabled && reviewSystemDisabled && (
            <WarningAlert data-testid="wizard-review-workflow-system-disabled-warning">
              <TriangleAlert className="h-4 w-4" />
              <AlertTitle>{t("reviewWorkflow.systemDisabledTitle")}</AlertTitle>
              <AlertDescription>
                {t("reviewWorkflow.systemDisabledDescription")}
              </AlertDescription>
            </WarningAlert>
          )}
        </SwitchSetting>

        <div className="space-y-2">
          <SettingLabel
            htmlFor="wizard-revert-window-mode-select"
            label={t("revertWindow.label")}
            description={t("revertWindow.description")}
          />
          {policy.revertWindowLocked ? (
            <WarningAlert data-testid="wizard-revert-window-system-locked-warning">
              <TriangleAlert className="h-4 w-4" />
              <AlertTitle>{t("revertWindow.systemLockedTitle")}</AlertTitle>
              <AlertDescription>
                {t("revertWindow.systemLockedDescription")}
              </AlertDescription>
            </WarningAlert>
          ) : (
            <WindowPolicyField
              idPrefix="wizard-revert-window"
              mode={values.revertWindowMode}
              onModeChange={(mode) => set("revertWindowMode", mode)}
              minutes={values.revertWindowMinutes}
              onMinutesChange={(minutes) => set("revertWindowMinutes", minutes)}
              min={1}
              max={policy.revertWindowMaxMinutes ?? undefined}
              labels={{
                inherit: t(
                  "revertWindow.modeInheritMinutes",
                  systemDefaultLabelValues(
                    policy.revertWindowMaxMinutes ?? defaultRevertMinutes,
                    locale
                  )
                ),
                disable: t("revertWindow.modeDisable"),
                custom: t("revertWindow.modeCustom"),
                minutesBefore: t("revertWindow.minutesBefore"),
                minutesUnit: t("revertWindow.minutesUnit", {
                  minutes: Number(values.revertWindowMinutes) || 0,
                }),
                minutesAria: t("revertWindow.minutesAriaLabel"),
              }}
              hint={
                values.revertWindowMode === "custom" &&
                policy.revertWindowMaxMinutes !== null && (
                  <Text variant="caption">
                    {t("revertWindow.systemMaxHint", {
                      minutes: String(policy.revertWindowMaxMinutes),
                    })}
                  </Text>
                )
              }
            />
          )}
          <FieldError message={errorFor("revertWindowMinutes")} />
        </div>
      </SettingsGroup>

      <SettingsGroup title={t("sections.runs")} data-testid="wizard-rules-runs">
        <SwitchSetting
          id="wizard-exclude-not-started-toggle"
          data-testid="wizard-exclude-not-started-toggle"
          checked={values.excludeNotStartedFromRuns}
          onCheckedChange={(checked) =>
            set("excludeNotStartedFromRuns", checked)
          }
          label={t("excludeNotStarted.label")}
          description={t("excludeNotStarted.description")}
        />
        <SwitchSetting
          id="wizard-auto-lock-composition-toggle"
          data-testid="wizard-auto-lock-composition-toggle"
          checked={values.autoLockCompositionOnInProgress}
          onCheckedChange={(checked) =>
            set("autoLockCompositionOnInProgress", checked)
          }
          label={t("autoLockComposition.label")}
          description={t("autoLockComposition.description")}
        />
        <SwitchSetting
          id="wizard-case-dependencies-toggle"
          data-testid="wizard-case-dependencies-toggle"
          checked={values.enforceCaseDependencies}
          onCheckedChange={(checked) => set("enforceCaseDependencies", checked)}
          label={t("caseDependencies.label")}
          description={t("caseDependencies.description")}
        />

        <div className="space-y-2">
          <SettingLabel
            htmlFor="wizard-abandoned-runs-mode-select"
            label={t("abandonedRuns.label")}
            description={t("abandonedRuns.description")}
          />
          <WindowPolicyField
            idPrefix="wizard-abandoned-runs"
            mode={values.abandonedRunMode}
            onModeChange={(mode) => set("abandonedRunMode", mode)}
            minutes={values.abandonedRunMinutes}
            onMinutesChange={(minutes) => set("abandonedRunMinutes", minutes)}
            min={ABANDONED_RUN_MIN_IDLE_MINUTES}
            placeholder="1440"
            labels={{
              inherit:
                systemAbandonedMinutes !== null
                  ? t(
                      "abandonedRuns.modeInheritMinutes",
                      systemDefaultLabelValues(systemAbandonedMinutes, locale)
                    )
                  : t("abandonedRuns.modeInheritOff"),
              disable: t("abandonedRuns.modeDisable"),
              custom: t("abandonedRuns.modeCustom"),
              minutesBefore: t("abandonedRuns.minutesBefore"),
              minutesUnit: t("abandonedRuns.minutesUnit", {
                minutes: Number(values.abandonedRunMinutes) || 0,
              }),
              minutesAria: t("abandonedRuns.minutesAriaLabel"),
            }}
          >
            {values.abandonedRunMode !== "disable" &&
              runWorkflows.length > 0 && (
                <div className="flex items-center gap-2 text-sm">
                  <Label
                    htmlFor="wizard-abandoned-runs-state-select"
                    className="font-normal"
                  >
                    {t("abandonedRuns.targetStateLabel")}
                  </Label>
                  <Select
                    value={
                      abandonedStateId !== null ? String(abandonedStateId) : ""
                    }
                    onValueChange={(value) =>
                      set("abandonedRunStateId", Number(value))
                    }
                  >
                    <SelectTrigger
                      id="wizard-abandoned-runs-state-select"
                      className="w-56"
                      data-testid="wizard-abandoned-runs-state-select"
                      aria-label={t("abandonedRuns.targetStateAria")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {runWorkflows.map((workflow) => (
                        <SelectItem
                          key={workflow.id}
                          value={String(workflow.id)}
                        >
                          <span className="flex items-center gap-1">
                            <WorkflowStateDisplay
                              state={{
                                name: workflow.name,
                                icon: { name: workflow.icon.name as IconName },
                                color: workflow.color,
                              }}
                              size="sm"
                            />
                            {workflow.id === automaticStateId && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Badge variant="secondary">
                                    <Star className="h-3 w-3 fill-current" />
                                  </Badge>
                                </TooltipTrigger>
                                <TooltipContent>
                                  {tCommon("defaultOption")}
                                </TooltipContent>
                              </Tooltip>
                            )}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
          </WindowPolicyField>
          <FieldError message={errorFor("abandonedRunMinutes")} />
        </div>
      </SettingsGroup>

      <SettingsGroup
        title={t("sections.results")}
        data-testid="wizard-rules-results"
      >
        <SwitchSetting
          id="wizard-flip-justification-toggle"
          data-testid="wizard-flip-justification-toggle"
          checked={values.requireResultFlipJustification}
          onCheckedChange={(checked) =>
            set("requireResultFlipJustification", checked)
          }
          label={t("flipJustification.label")}
          description={t("flipJustification.description")}
        />
        <SwitchSetting
          id="wizard-issue-on-failure-toggle"
          data-testid="wizard-issue-on-failure-toggle"
          checked={values.requireIssueOnFailure && hasIssueIntegration}
          onCheckedChange={(checked) => set("requireIssueOnFailure", checked)}
          disabled={!hasIssueIntegration}
          label={t("issueOnFailure.label")}
          description={t("issueOnFailure.description")}
        >
          {!hasIssueIntegration && (
            <Text
              variant="caption"
              data-testid="wizard-issue-on-failure-needs-tracker"
            >
              {tWizard("groups.issueOnFailureNeedsTracker")}
            </Text>
          )}
        </SwitchSetting>

        <div className="space-y-2">
          <SettingLabel
            htmlFor="wizard-edit-window-mode-select"
            label={t("editWindow.label")}
            description={t("editWindow.description")}
          />
          {policy.editWindowLocked ? (
            <WarningAlert data-testid="wizard-edit-window-system-locked-warning">
              <TriangleAlert className="h-4 w-4" />
              <AlertTitle>{t("editWindow.systemLockedTitle")}</AlertTitle>
              <AlertDescription>
                {t("editWindow.systemLockedDescription")}
              </AlertDescription>
            </WarningAlert>
          ) : (
            <WindowPolicyField
              idPrefix="wizard-edit-window"
              mode={values.editWindowMode}
              onModeChange={(mode) => set("editWindowMode", mode)}
              minutes={values.editWindowMinutes}
              onMinutesChange={(minutes) => set("editWindowMinutes", minutes)}
              min={1}
              max={policy.editWindowMaxMinutes ?? undefined}
              labels={{
                inherit:
                  policy.editWindowMaxMinutes !== null
                    ? t(
                        "editWindow.modeInheritMinutes",
                        systemDefaultLabelValues(
                          policy.editWindowMaxMinutes,
                          locale
                        )
                      )
                    : t("editWindow.modeInheritNoLimit"),
                disable: t("editWindow.modeDisable"),
                custom: t("editWindow.modeCustom"),
                minutesBefore: t("editWindow.minutesBefore"),
                minutesUnit: t("editWindow.minutesUnit", {
                  minutes: Number(values.editWindowMinutes) || 0,
                }),
                minutesAria: t("editWindow.minutesAriaLabel"),
              }}
              hint={
                values.editWindowMode === "custom" &&
                policy.editWindowMaxMinutes !== null && (
                  <Text variant="caption">
                    {t("editWindow.systemMaxHint", {
                      minutes: String(policy.editWindowMaxMinutes),
                    })}
                  </Text>
                )
              }
            />
          )}
          <FieldError message={errorFor("editWindowMinutes")} />
        </div>
      </SettingsGroup>
    </div>
  );
}
