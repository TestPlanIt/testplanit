import { beforeEach, describe, expect, it, vi } from "vitest";
import { LLM_FEATURES } from "../constants";
import { FALLBACK_PROMPTS } from "./fallback-prompts";
import { PromptResolver } from "./prompt-resolver.service";

/**
 * Creates a mock DbClient with the methods used by PromptResolver.
 */
function createMockDb() {
  return {
    projects: {
      findUnique: vi.fn(),
    },
    templates: {
      findUnique: vi.fn(),
    },
    promptConfig: {
      findFirst: vi.fn(),
    },
    promptConfigPrompt: {
      findUnique: vi.fn(),
    },
  } as any;
}

describe("PromptResolver", () => {
  let mockDb: ReturnType<typeof createMockDb>;
  let resolver: PromptResolver;

  const projectPrompt = {
    systemPrompt: "Project system prompt",
    userPrompt: "Project user prompt",
    temperature: 0.5,
    maxOutputTokens: 4096,
    promptConfig: { id: "project-config-id", name: "Project Config" },
    llmIntegrationId: 5,
    modelOverride: "gpt-4o-mini",
  };

  const projectPromptNoLlm = {
    systemPrompt: "Project system prompt",
    userPrompt: "Project user prompt",
    temperature: 0.5,
    maxOutputTokens: 4096,
    promptConfig: { id: "project-config-id", name: "Project Config" },
    llmIntegrationId: null,
    modelOverride: null,
  };

  const defaultPrompt = {
    systemPrompt: "Default system prompt",
    userPrompt: "Default user prompt",
    temperature: 0.7,
    maxOutputTokens: 2048,
    llmIntegrationId: 7,
    modelOverride: "claude-3-haiku",
  };

  const defaultPromptNoLlm = {
    systemPrompt: "Default system prompt",
    userPrompt: "Default user prompt",
    temperature: 0.7,
    maxOutputTokens: 2048,
    llmIntegrationId: null,
    modelOverride: null,
  };

  const defaultConfig = {
    id: "default-config-id",
    name: "System Default",
    isDefault: true,
    isActive: true,
    isDeleted: false,
  };

  beforeEach(() => {
    mockDb = createMockDb();
    resolver = new PromptResolver(mockDb);
  });

  describe("Resolution chain", () => {
    it("returns project-specific prompt when project has a config assigned", async () => {
      mockDb.projects.findUnique.mockResolvedValue({
        promptConfigId: "project-config-id",
      });
      mockDb.promptConfigPrompt.findUnique.mockResolvedValue(projectPrompt);

      const result = await resolver.resolve(
        LLM_FEATURES.TEST_CASE_GENERATION,
        1
      );

      expect(result.source).toBe("project");
      expect(result.systemPrompt).toBe("Project system prompt");
      expect(result.userPrompt).toBe("Project user prompt");
      expect(result.temperature).toBe(0.5);
      expect(result.maxOutputTokens).toBe(4096);
      expect(result.promptConfigId).toBe("project-config-id");
      expect(result.promptConfigName).toBe("Project Config");
    });

    it("falls back to system default when project has no config", async () => {
      mockDb.projects.findUnique.mockResolvedValue({
        promptConfigId: null,
      });
      mockDb.promptConfig.findFirst.mockResolvedValue(defaultConfig);
      mockDb.promptConfigPrompt.findUnique.mockResolvedValue(
        defaultPromptNoLlm
      );

      const result = await resolver.resolve(
        LLM_FEATURES.TEST_CASE_GENERATION,
        1
      );

      expect(result.source).toBe("default");
      expect(result.systemPrompt).toBe("Default system prompt");
      expect(result.promptConfigId).toBe("default-config-id");
      expect(result.promptConfigName).toBe("System Default");
    });

    it("falls back to system default when no projectId is provided", async () => {
      mockDb.promptConfig.findFirst.mockResolvedValue(defaultConfig);
      mockDb.promptConfigPrompt.findUnique.mockResolvedValue(
        defaultPromptNoLlm
      );

      const result = await resolver.resolve(LLM_FEATURES.TEST_CASE_GENERATION);

      expect(result.source).toBe("default");
      expect(mockDb.projects.findUnique).not.toHaveBeenCalled();
    });

    it("falls back to hard-coded fallback when no database configs exist", async () => {
      mockDb.promptConfig.findFirst.mockResolvedValue(null);

      const result = await resolver.resolve(LLM_FEATURES.TEST_CASE_GENERATION);

      const fallback = FALLBACK_PROMPTS[LLM_FEATURES.TEST_CASE_GENERATION];
      expect(result.source).toBe("fallback");
      expect(result.systemPrompt).toBe(fallback.systemPrompt);
      expect(result.userPrompt).toBe(fallback.userPrompt);
      expect(result.temperature).toBe(fallback.temperature);
      expect(result.maxOutputTokens).toBe(fallback.maxOutputTokens);
      expect(result.promptConfigId).toBeUndefined();
      expect(result.promptConfigName).toBeUndefined();
    });
  });

  describe("Per-prompt LLM integration fields", () => {
    it("returns llmIntegrationId when project prompt has one set", async () => {
      mockDb.projects.findUnique.mockResolvedValue({
        promptConfigId: "project-config-id",
      });
      mockDb.promptConfigPrompt.findUnique.mockResolvedValue(projectPrompt);

      const result = await resolver.resolve(
        LLM_FEATURES.TEST_CASE_GENERATION,
        1
      );

      expect(result.llmIntegrationId).toBe(5);
    });

    it("returns modelOverride when project prompt has one set", async () => {
      mockDb.projects.findUnique.mockResolvedValue({
        promptConfigId: "project-config-id",
      });
      mockDb.promptConfigPrompt.findUnique.mockResolvedValue(projectPrompt);

      const result = await resolver.resolve(
        LLM_FEATURES.TEST_CASE_GENERATION,
        1
      );

      expect(result.modelOverride).toBe("gpt-4o-mini");
    });

    it("returns llmIntegrationId undefined when project prompt has none (backward compat)", async () => {
      mockDb.projects.findUnique.mockResolvedValue({
        promptConfigId: "project-config-id",
      });
      mockDb.promptConfigPrompt.findUnique.mockResolvedValue(
        projectPromptNoLlm
      );

      const result = await resolver.resolve(
        LLM_FEATURES.TEST_CASE_GENERATION,
        1
      );

      expect(result.llmIntegrationId).toBeUndefined();
    });

    it("returns modelOverride undefined when project prompt has none (backward compat)", async () => {
      mockDb.projects.findUnique.mockResolvedValue({
        promptConfigId: "project-config-id",
      });
      mockDb.promptConfigPrompt.findUnique.mockResolvedValue(
        projectPromptNoLlm
      );

      const result = await resolver.resolve(
        LLM_FEATURES.TEST_CASE_GENERATION,
        1
      );

      expect(result.modelOverride).toBeUndefined();
    });

    it("returns llmIntegrationId from default prompt when set", async () => {
      mockDb.promptConfig.findFirst.mockResolvedValue(defaultConfig);
      mockDb.promptConfigPrompt.findUnique.mockResolvedValue(defaultPrompt);

      const result = await resolver.resolve(LLM_FEATURES.TEST_CASE_GENERATION);

      expect(result.llmIntegrationId).toBe(7);
      expect(result.modelOverride).toBe("claude-3-haiku");
    });

    it("returns llmIntegrationId and modelOverride undefined from fallback source", async () => {
      mockDb.promptConfig.findFirst.mockResolvedValue(null);

      const result = await resolver.resolve(LLM_FEATURES.TEST_CASE_GENERATION);

      expect(result.source).toBe("fallback");
      expect(result.llmIntegrationId).toBeUndefined();
      expect(result.modelOverride).toBeUndefined();
    });
  });

  describe("Edge cases", () => {
    it("falls through project config to default when project config has no prompt for feature", async () => {
      mockDb.projects.findUnique.mockResolvedValue({
        promptConfigId: "project-config-id",
      });
      // Project config exists but has no prompt for this feature
      mockDb.promptConfigPrompt.findUnique
        .mockResolvedValueOnce(null) // project config lookup
        .mockResolvedValueOnce(defaultPromptNoLlm); // default config lookup
      mockDb.promptConfig.findFirst.mockResolvedValue(defaultConfig);

      const result = await resolver.resolve(LLM_FEATURES.EDITOR_ASSISTANT, 1);

      expect(result.source).toBe("default");
    });

    it("falls through to fallback when default config has no prompt for feature", async () => {
      mockDb.promptConfig.findFirst.mockResolvedValue(defaultConfig);
      mockDb.promptConfigPrompt.findUnique.mockResolvedValue(null);

      const result = await resolver.resolve(LLM_FEATURES.LLM_TEST);

      expect(result.source).toBe("fallback");
    });

    it("falls through project to fallback when project has no config and no default exists", async () => {
      mockDb.projects.findUnique.mockResolvedValue({
        promptConfigId: null,
      });
      mockDb.promptConfig.findFirst.mockResolvedValue(null);

      const result = await resolver.resolve(LLM_FEATURES.MAGIC_SELECT_CASES, 1);

      expect(result.source).toBe("fallback");
    });

    it("skips project lookup when project does not exist", async () => {
      mockDb.projects.findUnique.mockResolvedValue(null);
      mockDb.promptConfig.findFirst.mockResolvedValue(defaultConfig);
      mockDb.promptConfigPrompt.findUnique.mockResolvedValue(
        defaultPromptNoLlm
      );

      const result = await resolver.resolve(LLM_FEATURES.MARKDOWN_PARSING, 999);

      expect(result.source).toBe("default");
    });
  });

  describe("Prisma queries", () => {
    it("queries project with correct where clause", async () => {
      mockDb.projects.findUnique.mockResolvedValue({
        promptConfigId: null,
      });
      mockDb.promptConfig.findFirst.mockResolvedValue(null);

      await resolver.resolve(LLM_FEATURES.TEST_CASE_GENERATION, 42);

      expect(mockDb.projects.findUnique).toHaveBeenCalledWith({
        where: { id: 42 },
        select: { promptConfigId: true },
      });
    });

    it("queries default config with correct filters", async () => {
      mockDb.promptConfig.findFirst.mockResolvedValue(null);

      await resolver.resolve(LLM_FEATURES.TEST_CASE_GENERATION);

      expect(mockDb.promptConfig.findFirst).toHaveBeenCalledWith({
        where: { isDefault: true, isActive: true, isDeleted: false },
      });
    });

    it("queries prompt with compound unique key", async () => {
      mockDb.projects.findUnique.mockResolvedValue({
        promptConfigId: "cfg-123",
      });
      mockDb.promptConfigPrompt.findUnique.mockResolvedValue(projectPrompt);

      await resolver.resolve(LLM_FEATURES.EDITOR_ASSISTANT, 1);

      expect(mockDb.promptConfigPrompt.findUnique).toHaveBeenCalledWith({
        where: {
          promptConfigId_feature: {
            promptConfigId: "cfg-123",
            feature: LLM_FEATURES.EDITOR_ASSISTANT,
          },
        },
        include: {
          promptConfig: {
            select: { id: true, name: true, isActive: true, isDeleted: true },
          },
        },
      });
    });
  });

  describe("Template and webhook action levels", () => {
    const templatePrompt = {
      ...projectPrompt,
      systemPrompt: "Template system prompt",
      promptConfig: {
        id: "template-config-id",
        name: "Template Config",
        isActive: true,
        isDeleted: false,
      },
    };
    const actionPrompt = {
      ...projectPrompt,
      systemPrompt: "Action system prompt",
      promptConfig: {
        id: "action-config-id",
        name: "Action Config",
        isActive: true,
        isDeleted: false,
      },
    };
    /** Each configuration's prompt for the feature, by configuration id. */
    const prompts = (byConfig: Record<string, unknown>) =>
      mockDb.promptConfigPrompt.findUnique.mockImplementation(
        async ({ where }: any) =>
          byConfig[where.promptConfigId_feature.promptConfigId] ?? null
      );

    beforeEach(() => {
      mockDb.templates.findUnique.mockResolvedValue({
        promptConfigId: "template-config-id",
      });
      mockDb.projects.findUnique.mockResolvedValue({
        promptConfigId: "project-config-id",
      });
      mockDb.promptConfig.findFirst.mockResolvedValue(null);
    });

    it("uses the template's configuration ahead of the project's", async () => {
      prompts({
        "template-config-id": templatePrompt,
        "project-config-id": projectPrompt,
      });

      const result = await resolver.resolve(
        LLM_FEATURES.TEST_CASE_GENERATION,
        1,
        { templateId: 9 }
      );

      expect(result.source).toBe("template");
      expect(result.systemPrompt).toBe("Template system prompt");
      expect(result.promptConfigName).toBe("Template Config");
      expect(mockDb.templates.findUnique).toHaveBeenCalledWith({
        where: { id: 9 },
        select: { promptConfigId: true },
      });
      expect(mockDb.projects.findUnique).not.toHaveBeenCalled();
    });

    it("uses the configuration a webhook action names ahead of the template's", async () => {
      prompts({
        "action-config-id": actionPrompt,
        "template-config-id": templatePrompt,
        "project-config-id": projectPrompt,
      });

      const result = await resolver.resolve(LLM_FEATURES.CASE_UPKEEP, 1, {
        templateId: 9,
        promptConfigId: "action-config-id",
      });

      expect(result.source).toBe("webhook_action");
      expect(result.systemPrompt).toBe("Action system prompt");
      expect(mockDb.templates.findUnique).not.toHaveBeenCalled();
    });

    it("falls through to the project when the template names no configuration", async () => {
      mockDb.templates.findUnique.mockResolvedValue({ promptConfigId: null });
      prompts({ "project-config-id": projectPrompt });

      const result = await resolver.resolve(
        LLM_FEATURES.TEST_CASE_GENERATION,
        1,
        { templateId: 9 }
      );

      expect(result.source).toBe("project");
    });

    it("falls through level by level when a configuration has no prompt for the feature", async () => {
      prompts({ "project-config-id": projectPrompt });

      const result = await resolver.resolve(
        LLM_FEATURES.TEST_CASE_GENERATION,
        1,
        { templateId: 9, promptConfigId: "action-config-id" }
      );

      expect(result.source).toBe("project");
    });

    it.each([
      ["inactive", { isActive: false, isDeleted: false }],
      ["deleted", { isActive: true, isDeleted: true }],
    ])(
      "skips a configuration that is %s, at every level",
      async (_label, state) => {
        const off = (prompt: typeof projectPrompt) => ({
          ...prompt,
          promptConfig: { ...prompt.promptConfig, ...state },
        });
        prompts({
          "action-config-id": off(actionPrompt),
          "template-config-id": off(templatePrompt),
          "project-config-id": off(projectPrompt),
        });

        const result = await resolver.resolve(
          LLM_FEATURES.TEST_CASE_GENERATION,
          1,
          { templateId: 9, promptConfigId: "action-config-id" }
        );

        expect(result.source).toBe("fallback");
      }
    );

    it("does not look for a template when none is given", async () => {
      prompts({ "project-config-id": projectPrompt });

      const result = await resolver.resolve(
        LLM_FEATURES.TEST_CASE_GENERATION,
        1
      );

      expect(result.source).toBe("project");
      expect(mockDb.templates.findUnique).not.toHaveBeenCalled();
    });

    it("uses the template's configuration without a project", async () => {
      prompts({ "template-config-id": templatePrompt });

      const result = await resolver.resolve(
        LLM_FEATURES.DERIVE_CASE_STEPS,
        undefined,
        { templateId: 9 }
      );

      expect(result.source).toBe("template");
    });
  });

  describe("All features have fallback prompts", () => {
    for (const feature of Object.values(LLM_FEATURES)) {
      it(`has a fallback prompt for "${feature}"`, async () => {
        mockDb.promptConfig.findFirst.mockResolvedValue(null);

        const result = await resolver.resolve(feature);

        expect(result.source).toBe("fallback");
        expect(result.systemPrompt).toBeTruthy();
        expect(result.userPrompt).toBeDefined();
        expect(result.temperature).toBeGreaterThanOrEqual(0);
        expect(result.maxOutputTokens).toBeGreaterThan(0);
      });
    }
  });
});
