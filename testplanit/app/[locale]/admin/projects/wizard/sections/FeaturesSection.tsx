"use client";

import {
  defaultAfterSelectionChange,
  ExportTemplatePicker,
  type ExportTemplateOption,
} from "@/components/project-settings/ExportTemplatePicker";
import { SwitchSetting } from "@/components/project-settings/SettingRow";
import { HelpPopover } from "@/components/ui/help-popover";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Text } from "@/components/ui/typography";
import { Asterisk } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  QUARANTINE_PASSES_MAX,
  QUARANTINE_PASSES_MIN,
} from "../projectWizardModel";
import {
  FieldError,
  SectionIntro,
  SettingsGroup,
  type WizardSectionProps,
} from "../WizardLayout";

interface FeaturesSectionProps extends WizardSectionProps {
  exportTemplates: ExportTemplateOption[];
}

export function FeaturesSection({
  form,
  errorFor,
  exportTemplates,
}: FeaturesSectionProps) {
  const t = useTranslations();
  const { watch, setValue } = form;

  const values = watch();
  const selectedExportTemplates = exportTemplates.filter((template) =>
    values.exportTemplateIds.includes(template.id)
  );

  return (
    <div className="space-y-4">
      <SectionIntro createOnly>
        {t("admin.projects.wizard.intro.features")}
      </SectionIntro>

      <SettingsGroup
        title={t("common.fields.requirements")}
        data-testid="wizard-features-requirements"
      >
        <SwitchSetting
          id="wizard-requirements-toggle"
          data-testid="wizard-requirements-toggle"
          checked={values.requirementsEnabled}
          onCheckedChange={(checked) =>
            setValue("requirementsEnabled", checked, { shouldDirty: true })
          }
          label={t("projects.settings.advanced.requirements.label")}
          description={t("projects.settings.advanced.requirements.description")}
        />
      </SettingsGroup>

      <SettingsGroup
        title={t("common.pageTitles.triage")}
        data-testid="wizard-features-triage"
      >
        <SwitchSetting
          id="wizard-triage-enabled-toggle"
          data-testid="wizard-triage-enabled-toggle"
          checked={values.failureTriageEnabled}
          onCheckedChange={(checked) =>
            setValue("failureTriageEnabled", checked, { shouldDirty: true })
          }
          label={t("triage.settings.enableLabel")}
          description={t("triage.settings.enableDescription")}
        />
        <SwitchSetting
          id="wizard-triage-auto-classify-toggle"
          data-testid="wizard-triage-auto-classify-toggle"
          checked={values.failureTriageAutoClassify && values.aiEnabled}
          onCheckedChange={(checked) =>
            setValue("failureTriageAutoClassify", checked, {
              shouldDirty: true,
            })
          }
          disabled={!values.failureTriageEnabled || !values.aiEnabled}
          label={t("triage.settings.autoClassifyLabel")}
          description={t("triage.settings.autoClassifyDescription")}
        >
          {!values.aiEnabled && (
            <Text
              variant="caption"
              data-testid="wizard-triage-auto-classify-needs-ai"
            >
              {t("admin.projects.wizard.groups.aiRootCausesNeedsAi")}
            </Text>
          )}
        </SwitchSetting>
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Switch
              id="wizard-triage-auto-release-toggle"
              data-testid="wizard-triage-auto-release-toggle"
              checked={values.quarantineAutoRelease}
              onCheckedChange={(checked) =>
                setValue("quarantineAutoRelease", checked, {
                  shouldDirty: true,
                })
              }
              disabled={!values.failureTriageEnabled}
            />
            <Label htmlFor="wizard-triage-auto-release-toggle">
              {t("triage.settings.autoReleaseLabel")}
            </Label>
            <Input
              id="wizard-triage-auto-release-passes"
              data-testid="wizard-triage-auto-release-passes"
              type="number"
              min={QUARANTINE_PASSES_MIN}
              max={QUARANTINE_PASSES_MAX}
              className="h-8 w-20"
              value={values.quarantineAutoReleasePasses}
              onChange={(event) =>
                setValue("quarantineAutoReleasePasses", event.target.value, {
                  shouldDirty: true,
                })
              }
              disabled={
                !values.failureTriageEnabled || !values.quarantineAutoRelease
              }
              aria-label={t("triage.settings.autoReleasePassesLabel")}
            />
            <Label
              htmlFor="wizard-triage-auto-release-passes"
              className="flex items-center font-normal"
            >
              {t("triage.settings.autoReleasePassesLabel")}
              <sup>
                <Asterisk className="h-3 w-3 text-destructive" />
              </sup>
            </Label>
            <HelpPopover
              helpKey={`## ${t("triage.settings.autoReleaseLabel")} ${values.quarantineAutoReleasePasses} ${t("triage.settings.autoReleasePassesLabel")}\n\n${t("triage.settings.autoReleaseDescription")}`}
            />
          </div>
          <FieldError message={errorFor("quarantineAutoReleasePasses")} />
        </div>
      </SettingsGroup>

      <SettingsGroup
        title={t("common.pageTitles.riskScoring")}
        data-testid="wizard-features-risk"
      >
        <SwitchSetting
          id="wizard-risk-enabled-toggle"
          data-testid="wizard-risk-enabled-toggle"
          checked={values.riskScoringEnabled}
          onCheckedChange={(checked) =>
            setValue("riskScoringEnabled", checked, { shouldDirty: true })
          }
          label={t("risk.settings.enableLabel")}
          description={t("risk.settings.enableDescription")}
        />
      </SettingsGroup>

      <SettingsGroup
        title={t("common.pageTitles.quickscript")}
        data-testid="wizard-features-quickscript"
      >
        <SwitchSetting
          id="wizard-quickscript-enabled-toggle"
          data-testid="wizard-quickscript-enabled-toggle"
          checked={values.quickScriptEnabled}
          onCheckedChange={(checked) =>
            setValue("quickScriptEnabled", checked, { shouldDirty: true })
          }
          label={t("projects.settings.quickScript.enableLabel")}
          description={t("projects.settings.quickScript.enableDescription")}
        />
        {values.quickScriptEnabled && exportTemplates.length > 0 && (
          <div className="space-y-4" data-testid="wizard-export-templates">
            <Text variant="muted">
              {t("admin.projects.wizard.groups.exportTemplatesDescription")}
            </Text>
            <ExportTemplatePicker
              templates={exportTemplates}
              selected={selectedExportTemplates}
              onSelectedChange={(next) => {
                setValue(
                  "exportTemplateIds",
                  next.map((template) => template.id),
                  { shouldDirty: true }
                );
                setValue(
                  "defaultExportTemplateId",
                  defaultAfterSelectionChange(
                    values.defaultExportTemplateId,
                    next
                  ),
                  { shouldDirty: true }
                );
              }}
              defaultId={values.defaultExportTemplateId}
              onDefaultChange={(id) =>
                setValue("defaultExportTemplateId", id, { shouldDirty: true })
              }
            />
          </div>
        )}
      </SettingsGroup>
    </div>
  );
}
