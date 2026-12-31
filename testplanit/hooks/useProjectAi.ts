"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";

import { projectAiModelId } from "~/utils/projectAi";
import { schema } from "~/zenstack/schema";

export interface ProjectAiModel {
  id: number;
  name: string;
  provider: string;
}

export interface ProjectAi {
  isLoading: boolean;
  /** The project's AI switch. */
  enabled: boolean;
  /**
   * The model the project's screens offer AI with: its own default model, or
   * the system default when the project uses it. Null when AI is off or no
   * model applies.
   */
  model: ProjectAiModel | null;
}

const MODEL_SELECT = { id: true, name: true, provider: true } as const;

/** The system default model, or null when none is set. */
export function useSystemDefaultAiModel(options: { enabled?: boolean } = {}): {
  model: ProjectAiModel | null;
  isLoading: boolean;
} {
  const enabled = options.enabled ?? true;
  const { data, isLoading } = useClientQueries(
    schema
  ).llmProviderConfig.useFindFirst(
    {
      where: {
        isDefault: true,
        llmIntegration: { isDeleted: false, status: "ACTIVE" },
      },
      select: { llmIntegration: { select: MODEL_SELECT } },
    },
    { enabled }
  );

  return {
    model: enabled ? (data?.llmIntegration ?? null) : null,
    isLoading: enabled && isLoading,
  };
}

export function useProjectAi(
  projectId: number | null | undefined,
  options: { enabled?: boolean } = {}
): ProjectAi {
  const isValid =
    typeof projectId === "number" &&
    Number.isInteger(projectId) &&
    projectId > 0 &&
    (options.enabled ?? true);

  const { data: project, isLoading: isProjectLoading } = useClientQueries(
    schema
  ).projects.useFindFirst(
    {
      where: { id: projectId ?? 0 },
      select: {
        aiEnabled: true,
        aiUseSystemDefault: true,
        projectLlmIntegrations: {
          where: {
            isActive: true,
            llmIntegration: { isDeleted: false, status: "ACTIVE" },
          },
          select: { llmIntegration: { select: MODEL_SELECT } },
          take: 1,
        },
      },
    },
    { enabled: isValid }
  );

  const ownModel = project?.projectLlmIntegrations[0]?.llmIntegration ?? null;
  const needsSystemDefault =
    isValid &&
    !!project &&
    project.aiEnabled &&
    project.aiUseSystemDefault &&
    !ownModel;

  const { model: systemDefaultModel, isLoading: isSystemDefaultLoading } =
    useSystemDefaultAiModel({ enabled: needsSystemDefault });

  const modelId = project
    ? projectAiModelId({
        aiEnabled: project.aiEnabled,
        aiUseSystemDefault: project.aiUseSystemDefault,
        ownModelId: ownModel?.id,
        systemDefaultModelId: systemDefaultModel?.id,
      })
    : null;

  return {
    isLoading: isValid && (isProjectLoading || isSystemDefaultLoading),
    enabled: project?.aiEnabled ?? true,
    model:
      modelId === null
        ? null
        : ((ownModel?.id === modelId ? ownModel : systemDefaultModel) ?? null),
  };
}
