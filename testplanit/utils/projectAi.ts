export interface ProjectAiSettings {
  aiEnabled: boolean;
  aiUseSystemDefault: boolean;
}

/**
 * The model a project's screens offer AI with: its own default model, or the
 * system default when the project uses it. Null when AI is off for the
 * project or no model applies.
 */
export function projectAiModelId({
  aiEnabled,
  aiUseSystemDefault,
  ownModelId,
  systemDefaultModelId,
}: ProjectAiSettings & {
  ownModelId: number | null | undefined;
  systemDefaultModelId: number | null | undefined;
}): number | null {
  if (!aiEnabled) return null;
  if (ownModelId != null) return ownModelId;
  return aiUseSystemDefault ? (systemDefaultModelId ?? null) : null;
}
