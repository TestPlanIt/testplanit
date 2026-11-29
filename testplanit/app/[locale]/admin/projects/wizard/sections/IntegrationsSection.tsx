"use client";

import { IntegrationIcon } from "@/components/admin/integrations/integration-icon";
import { typeKeyFor } from "@/components/admin/integrations/IntegrationTypeSelector";
import {
  DefaultAiModelSelect,
  type AiModelOption,
} from "@/components/AiModelSelect";
import { SwitchSetting } from "@/components/project-settings/SettingRow";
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
import { useTranslations } from "next-intl";

import { providerDisplayName } from "~/lib/integrations/providerDisplayName";
import type { IntegrationProvider } from "~/zenstack/models";

import {
  SectionIntro,
  SettingsGroup,
  type WizardSectionProps,
} from "../WizardLayout";

const NONE = "none";
const SYSTEM_DEFAULT = "system-default";

export interface WizardIntegration {
  id: number;
  name: string;
  provider: IntegrationProvider;
  settings?: unknown;
}

interface IntegrationsSectionProps extends WizardSectionProps {
  integrations: WizardIntegration[];
  llmIntegrations: AiModelOption[];
  promptConfigs: { id: string; name: string }[];
}

function platformOf(integration: WizardIntegration): string | undefined {
  const { settings } = integration;
  if (typeof settings !== "object" || settings === null) return undefined;
  const platform = (settings as Record<string, unknown>).platform;
  return typeof platform === "string" && platform ? platform : undefined;
}

export function IntegrationsSection({
  form,
  integrations,
  llmIntegrations,
  promptConfigs,
}: IntegrationsSectionProps) {
  const t = useTranslations("admin.projects.wizard");
  const tAi = useTranslations("projects.settings.aiModels");
  const tTypes = useTranslations("admin.integrations.add");
  const tCommon = useTranslations("common");
  const { watch, setValue } = form;

  const selectedIntegration = watch("selectedIntegration");
  const aiEnabled = watch("aiEnabled");
  const selectedLlmIntegration = watch("selectedLlmIntegration");
  const promptConfigId = watch("promptConfigId");

  return (
    <div className="space-y-4">
      <SectionIntro>{t("intro.integrations")}</SectionIntro>

      <SettingsGroup
        title={t("labels.issueTrackers")}
        description={t("groups.issueTrackersDescription")}
        data-testid="wizard-issue-trackers-group"
      >
        {integrations.length === 0 ? (
          <Text variant="muted">{t("groups.noIssueTrackers")}</Text>
        ) : (
          <Select
            value={
              selectedIntegration === null ? NONE : String(selectedIntegration)
            }
            onValueChange={(value) => {
              const next = value === NONE ? null : Number(value);
              setValue("selectedIntegration", next, { shouldDirty: true });
              if (next === null) {
                setValue("requireIssueOnFailure", false, { shouldDirty: true });
              }
            }}
          >
            <SelectTrigger
              className="max-w-md"
              data-testid="wizard-integration-select"
              aria-label={tCommon("fields.issueTracker")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE} data-testid="wizard-integration-none">
                {tCommon("access.none")}
              </SelectItem>
              {integrations.map((integration) => {
                const platform = platformOf(integration);
                const typeName =
                  integration.provider === "GITEA" && platform
                    ? providerDisplayName(platform)
                    : tTypes(
                        `${typeKeyFor(integration.provider)}.name` as "jira.name"
                      );
                return (
                  <SelectItem
                    key={integration.id}
                    value={String(integration.id)}
                    textValue={integration.name}
                    data-testid={`wizard-integration-${integration.id}`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            role="img"
                            aria-label={typeName}
                            className="flex shrink-0"
                            data-testid={`wizard-integration-type-${integration.id}`}
                          >
                            <IntegrationIcon
                              provider={integration.provider}
                              platform={platform}
                              className="h-6 w-6"
                            />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="left">{typeName}</TooltipContent>
                      </Tooltip>
                      <span className="truncate">{integration.name}</span>
                    </span>
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        )}
      </SettingsGroup>

      <SettingsGroup
        title={tCommon("pageTitles.aiModels")}
        description={t("descriptions.aiModels")}
        data-testid="wizard-ai-models-group"
      >
        <SwitchSetting
          id="wizard-ai-enabled"
          data-testid="wizard-ai-enabled-switch"
          checked={aiEnabled}
          onCheckedChange={(checked) =>
            setValue("aiEnabled", checked, { shouldDirty: true })
          }
          label={tAi("aiFeatures.label")}
          description={tAi("aiFeatures.description")}
        />

        {llmIntegrations.length === 0 ? (
          <Text variant="muted">{t("groups.noAiModels")}</Text>
        ) : (
          <div className="space-y-2">
            <Label htmlFor="wizard-llm-select">{tAi("defaultModel")}</Label>
            <DefaultAiModelSelect
              id="wizard-llm-select"
              data-testid="wizard-llm-select"
              className="max-w-md"
              value={selectedLlmIntegration}
              onChange={(value) =>
                setValue("selectedLlmIntegration", value, { shouldDirty: true })
              }
              models={llmIntegrations}
              disabled={!aiEnabled}
            />
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor="wizard-prompt-config-select">
            {tAi("promptConfig")}
          </Label>
          <Text variant="muted">{tAi("promptConfigDescription")}</Text>
          <Select
            value={promptConfigId ?? SYSTEM_DEFAULT}
            onValueChange={(value) =>
              setValue(
                "promptConfigId",
                value === SYSTEM_DEFAULT ? null : value,
                { shouldDirty: true }
              )
            }
          >
            <SelectTrigger
              id="wizard-prompt-config-select"
              className="max-w-md"
              disabled={!aiEnabled}
              data-testid="wizard-prompt-config-select"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={SYSTEM_DEFAULT}>
                {tAi("useSystemDefault")}
              </SelectItem>
              {promptConfigs.map((config) => (
                <SelectItem key={config.id} value={config.id}>
                  {config.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </SettingsGroup>
    </div>
  );
}
