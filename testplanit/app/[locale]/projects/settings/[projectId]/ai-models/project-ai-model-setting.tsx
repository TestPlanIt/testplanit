"use client";

import {
  DefaultAiModelSelect,
  type AiModelOption,
} from "@/components/AiModelSelect";
import { Label } from "@/components/ui/label";
import { Text } from "@/components/ui/typography";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import { schema } from "~/zenstack/schema";

interface ProjectAiModelSettingProps {
  projectId: number;
  models: AiModelOption[];
  /** The project's own model row, when it has one. */
  currentModel?: { id: string; llmIntegrationId: number };
  usesSystemDefault: boolean;
  disabled: boolean;
}

export function ProjectAiModelSetting({
  projectId,
  models,
  currentModel,
  usesSystemDefault,
  disabled,
}: ProjectAiModelSettingProps) {
  const t = useTranslations("projects.settings.aiModels");
  const queries = useClientQueries(schema);
  const { mutateAsync: updateProject } = queries.projects.useUpdate();
  const { mutateAsync: createProjectModel } =
    queries.projectLlmIntegration.useCreate();
  const { mutateAsync: updateProjectModel } =
    queries.projectLlmIntegration.useUpdate();
  const { mutateAsync: deleteProjectModel } =
    queries.projectLlmIntegration.useDelete();
  const [isSaving, setIsSaving] = useState(false);

  const value = currentModel
    ? currentModel.llmIntegrationId
    : usesSystemDefault
      ? null
      : undefined;

  const handleChange = async (next: number | null) => {
    if (next === value) return;
    setIsSaving(true);
    try {
      if (next === null) {
        await updateProject({
          where: { id: projectId },
          data: { aiUseSystemDefault: true },
        });
        if (currentModel) {
          await deleteProjectModel({ where: { id: currentModel.id } });
        }
      } else {
        if (currentModel) {
          await updateProjectModel({
            where: { id: currentModel.id },
            data: { llmIntegrationId: next, isActive: true },
          });
        } else {
          await createProjectModel({
            data: { projectId, llmIntegrationId: next, isActive: true },
          });
        }
        if (usesSystemDefault) {
          await updateProject({
            where: { id: projectId },
            data: { aiUseSystemDefault: false },
          });
        }
      }
      toast.success(t("modelAssigned"));
    } catch (error) {
      console.error("Failed to set the project's AI model:", error);
      toast.error(t("modelAssignError"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-2">
      <Label htmlFor="project-ai-model-select">{t("defaultModel")}</Label>
      <DefaultAiModelSelect
        id="project-ai-model-select"
        data-testid="project-ai-model-select"
        className="w-full md:w-100"
        value={value}
        onChange={handleChange}
        models={models}
        disabled={disabled || isSaving}
      />
      {value === undefined && (
        <Text variant="muted" data-testid="project-ai-model-unset">
          {t("noModelChosen")}
        </Text>
      )}
    </div>
  );
}
