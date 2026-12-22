import type { DbClient } from "~/lib/zenstack";
import type { LlmFeature } from "../constants";
import { FALLBACK_PROMPTS, type FallbackPrompt } from "./fallback-prompts";

export interface ResolvedPrompt {
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  maxOutputTokens: number;
  source: "webhook_action" | "template" | "project" | "default" | "fallback";
  promptConfigId?: string;
  promptConfigName?: string;
  llmIntegrationId?: number;
  modelOverride?: string;
}

/** What narrows a prompt beyond the project. */
export interface PromptResolveOptions {
  /**
   * The template of the case being worked on. Its prompt configuration is
   * tried before the project's.
   */
  templateId?: number | null;
  /**
   * A configuration the caller names itself: a webhook action's. Tried
   * before every other level.
   */
  promptConfigId?: string | null;
}

/**
 * Resolves the prompt configuration for a given feature.
 *
 * Resolution chain:
 * 1. The configuration the caller names (a webhook action's)
 * 2. Template: the promptConfigId of the template the case uses
 * 3. Project: the project's promptConfigId
 * 4. System default: the PromptConfig where isDefault=true
 * 5. Hard-coded fallback: the original hard-coded prompt (safety net)
 *
 * The lookup is per feature: a configuration with no prompt for the feature
 * falls through to the next level, and so does one that is inactive or
 * deleted.
 */
export class PromptResolver {
  constructor(private db: DbClient) {}

  /** A configuration's prompt for the feature, when it can be used. */
  private async promptOf(
    promptConfigId: string,
    feature: LlmFeature,
    source: ResolvedPrompt["source"]
  ): Promise<ResolvedPrompt | null> {
    const prompt = await this.db.promptConfigPrompt.findUnique({
      where: {
        promptConfigId_feature: { promptConfigId, feature },
      },
      include: {
        promptConfig: {
          select: { id: true, name: true, isActive: true, isDeleted: true },
        },
      },
    });
    if (
      !prompt ||
      prompt.promptConfig.isActive === false ||
      prompt.promptConfig.isDeleted === true
    ) {
      return null;
    }
    return {
      systemPrompt: prompt.systemPrompt,
      userPrompt: prompt.userPrompt,
      temperature: prompt.temperature,
      maxOutputTokens: prompt.maxOutputTokens,
      source,
      promptConfigId: prompt.promptConfig.id,
      promptConfigName: prompt.promptConfig.name,
      llmIntegrationId: prompt.llmIntegrationId ?? undefined,
      modelOverride: prompt.modelOverride ?? undefined,
    };
  }

  async resolve(
    feature: LlmFeature,
    projectId?: number,
    options: PromptResolveOptions = {}
  ): Promise<ResolvedPrompt> {
    // 1. The configuration the caller names
    if (options.promptConfigId) {
      const named = await this.promptOf(
        options.promptConfigId,
        feature,
        "webhook_action"
      );
      if (named) return named;
    }

    // 2. The template's configuration
    if (options.templateId) {
      const template = await this.db.templates.findUnique({
        where: { id: options.templateId },
        select: { promptConfigId: true },
      });
      if (template?.promptConfigId) {
        const fromTemplate = await this.promptOf(
          template.promptConfigId,
          feature,
          "template"
        );
        if (fromTemplate) return fromTemplate;
      }
    }

    // 3. Project-specific config
    if (projectId) {
      const project = await this.db.projects.findUnique({
        where: { id: projectId },
        select: { promptConfigId: true },
      });

      if (project?.promptConfigId) {
        const fromProject = await this.promptOf(
          project.promptConfigId,
          feature,
          "project"
        );
        if (fromProject) return fromProject;
      }
    }

    // 4. System default
    const defaultConfig = await this.db.promptConfig.findFirst({
      where: { isDefault: true, isActive: true, isDeleted: false },
    });

    if (defaultConfig) {
      const prompt = await this.db.promptConfigPrompt.findUnique({
        where: {
          promptConfigId_feature: {
            promptConfigId: defaultConfig.id,
            feature,
          },
        },
      });

      if (prompt) {
        return {
          systemPrompt: prompt.systemPrompt,
          userPrompt: prompt.userPrompt,
          temperature: prompt.temperature,
          maxOutputTokens: prompt.maxOutputTokens,
          source: "default",
          promptConfigId: defaultConfig.id,
          promptConfigName: defaultConfig.name,
          llmIntegrationId: prompt.llmIntegrationId ?? undefined,
          modelOverride: prompt.modelOverride ?? undefined,
        };
      }
    }

    // 5. Hard-coded fallback
    const fallback: FallbackPrompt = FALLBACK_PROMPTS[feature];
    return {
      systemPrompt: fallback.systemPrompt,
      userPrompt: fallback.userPrompt,
      temperature: fallback.temperature,
      maxOutputTokens: fallback.maxOutputTokens,
      source: "fallback",
    };
  }
}
