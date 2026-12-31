import { beforeEach, describe, expect, it, vi } from "vitest";

// vi.hoisted runs before vi.mock hoisting — safe to reference in factories
const {
  mockDb,
  mockGetServerAuthSession,
  mockCheckProjectHasCodeContext,
  mockGetProjectAiGate,
  mockUserHasProjectAccess,
  mockUserHasAreaPermission,
  mockGenerateQuickScript,
} = vi.hoisted(() => ({
  mockDb: {
    projects: { findFirst: vi.fn() },
    projectLlmIntegration: { findFirst: vi.fn() },
    projectCodeRepositoryConfig: { findUnique: vi.fn() },
  },
  mockGetServerAuthSession: vi.fn(),
  mockCheckProjectHasCodeContext: vi.fn(),
  mockGetProjectAiGate: vi.fn(),
  mockUserHasProjectAccess: vi.fn(),
  mockUserHasAreaPermission: vi.fn(),
  mockGenerateQuickScript: vi.fn(),
}));

// Mock all server-side dependencies to prevent env var access errors
vi.mock("~/lib/db", () => ({ baseDb: mockDb }));
vi.mock("~/server/auth", () => ({
  getServerAuthSession: mockGetServerAuthSession,
}));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mockUserHasProjectAccess,
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mockUserHasAreaPermission,
}));
vi.mock("~/lib/services/quickscript-generation", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("~/lib/services/quickscript-generation")
  >()),
  generateQuickScript: mockGenerateQuickScript,
}));
vi.mock("~/lib/llm/services/llm-manager.service", () => ({
  LlmManager: {
    getInstance: () => ({ getProjectAiGate: mockGetProjectAiGate }),
  },
}));
vi.mock("~/lib/llm/services/prompt-resolver.service", () => ({
  PromptResolver: vi.fn(),
}));
vi.mock("~/lib/llm/constants", () => ({
  LLM_FEATURES: { EXPORT_CODE_GENERATION: "export_code_generation" },
}));
vi.mock("~/lib/llm/services/code-context.service", () => ({
  CodeContextService: {
    assembleContext: vi.fn(),
    checkProjectHasCodeContext: mockCheckProjectHasCodeContext,
  },
}));

import { formatAiError, stripMarkdownFences } from "~/utils/ai-export-helpers";
import {
  checkAiExportAvailable,
  generateAiExport,
  generateAiExportBatch,
} from "./aiExportActions";

describe("stripMarkdownFences", () => {
  it("strips opening fence with language tag", () => {
    expect(stripMarkdownFences("```typescript\nconst x = 1;\n```")).toBe(
      "const x = 1;"
    );
  });

  it("strips opening fence without language tag", () => {
    expect(stripMarkdownFences("```\nconst x = 1;\n```")).toBe("const x = 1;");
  });

  it("strips fences with Windows-style line endings", () => {
    expect(stripMarkdownFences("```ts\r\nconst x = 1;\r\n```")).toBe(
      "const x = 1;"
    );
  });

  it("returns plain code unchanged", () => {
    expect(stripMarkdownFences("const x = 1;")).toBe("const x = 1;");
  });

  it("trims surrounding whitespace", () => {
    expect(stripMarkdownFences("  const x = 1;  ")).toBe("const x = 1;");
  });

  it("handles empty string", () => {
    expect(stripMarkdownFences("")).toBe("");
  });

  it("strips fences with trailing whitespace after closing", () => {
    expect(stripMarkdownFences("```python\nprint('hi')\n```  ")).toBe(
      "print('hi')"
    );
  });

  it("handles multiline code blocks", () => {
    const code =
      "```typescript\nimport { test } from 'vitest';\n\ntest('hello', () => {\n  expect(true).toBe(true);\n});\n```";
    const result = stripMarkdownFences(code);
    expect(result).toContain("import { test }");
    expect(result).toContain("expect(true)");
    expect(result).not.toMatch(/^```/);
    expect(result).not.toMatch(/```$/);
  });
});

describe("formatAiError", () => {
  it("returns generic message for non-Error values", () => {
    expect(formatAiError("oops")).toBe("AI generation failed");
    expect(formatAiError(42)).toBe("AI generation failed");
    expect(formatAiError(null)).toBe("AI generation failed");
    expect(formatAiError(undefined)).toBe("AI generation failed");
  });

  it("returns Error.message for simple errors", () => {
    expect(formatAiError(new Error("Something went wrong"))).toBe(
      "Something went wrong"
    );
  });

  it("chains cause messages", () => {
    const inner = new Error("ECONNREFUSED");
    const outer = new Error("fetch failed", { cause: inner });
    expect(formatAiError(outer)).toBe("fetch failed: ECONNREFUSED");
  });

  it("handles deep cause chains", () => {
    const innermost = new Error("ECONNREFUSED");
    const middle = new Error("connect failed", { cause: innermost });
    const outer = new Error("fetch failed", { cause: middle });
    expect(formatAiError(outer)).toBe(
      "fetch failed: connect failed: ECONNREFUSED"
    );
  });

  it("extracts code from non-Error cause objects", () => {
    const cause = { code: "ENOTFOUND" };
    const err = new Error("fetch failed", { cause });
    expect(formatAiError(err)).toBe("fetch failed: ENOTFOUND");
  });

  it("handles cause with no code property", () => {
    const cause = { something: "else" };
    const err = new Error("fetch failed", { cause: cause as any });
    expect(formatAiError(err)).toBe("fetch failed");
  });
});

describe("checkAiExportAvailable", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetProjectAiGate.mockResolvedValue({
      enabled: true,
      systemDefaultModelId: null,
    });
    mockUserHasProjectAccess.mockResolvedValue(true);
    mockUserHasAreaPermission.mockResolvedValue(true);
  });

  it("answers nothing about a project the caller cannot open", async () => {
    mockGetServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
    mockUserHasProjectAccess.mockResolvedValue(false);

    const result = await checkAiExportAvailable({ projectId: 2 });
    expect(result).toEqual({ available: false, reason: "no_access" });
    expect(mockUserHasProjectAccess).toHaveBeenCalledWith({ id: "u1" }, 2);
    expect(mockDb.projectLlmIntegration.findFirst).not.toHaveBeenCalled();
    expect(mockCheckProjectHasCodeContext).not.toHaveBeenCalled();
  });

  it("returns unavailable when not authenticated", async () => {
    mockGetServerAuthSession.mockResolvedValue(null);

    const result = await checkAiExportAvailable({ projectId: 1 });
    expect(result).toEqual({
      available: false,
      reason: "not_authenticated",
    });
  });

  it("returns unavailable when no LLM integration exists", async () => {
    mockGetServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
    mockDb.projectLlmIntegration.findFirst.mockResolvedValue(null);

    const result = await checkAiExportAvailable({ projectId: 1 });
    expect(result).toEqual({ available: false, reason: "no_llm" });
  });

  it("returns unavailable when the project's AI switch is off, even with a model", async () => {
    mockGetServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
    mockGetProjectAiGate.mockResolvedValue({
      enabled: false,
      systemDefaultModelId: null,
    });
    mockDb.projectLlmIntegration.findFirst.mockResolvedValue({
      llmIntegrationId: 10,
    });

    const result = await checkAiExportAvailable({ projectId: 1 });
    expect(result).toEqual({ available: false, reason: "no_llm" });
    expect(mockDb.projectLlmIntegration.findFirst).not.toHaveBeenCalled();
  });

  it("returns available for a project that uses the system default model", async () => {
    mockGetServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
    mockGetProjectAiGate.mockResolvedValue({
      enabled: true,
      systemDefaultModelId: 3,
    });
    mockDb.projectLlmIntegration.findFirst.mockResolvedValue(null);
    mockCheckProjectHasCodeContext.mockResolvedValue(false);

    const result = await checkAiExportAvailable({ projectId: 1 });
    expect(result).toEqual({ available: true, hasCodeContext: false });
  });

  it("returns available with hasCodeContext=true when LLM and repo exist", async () => {
    mockGetServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
    mockDb.projectLlmIntegration.findFirst.mockResolvedValue({
      llmIntegrationId: 10,
    });
    mockCheckProjectHasCodeContext.mockResolvedValue(true);

    const result = await checkAiExportAvailable({ projectId: 1 });
    expect(result).toEqual({ available: true, hasCodeContext: true });
  });

  it("returns available with hasCodeContext=false when LLM exists but no repo", async () => {
    mockGetServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
    mockDb.projectLlmIntegration.findFirst.mockResolvedValue({
      llmIntegrationId: 10,
    });
    mockCheckProjectHasCodeContext.mockResolvedValue(false);

    const result = await checkAiExportAvailable({ projectId: 1 });
    expect(result).toEqual({ available: true, hasCodeContext: false });
  });
});

describe("generateAiExport / generateAiExportBatch", () => {
  const caseData = {
    id: 1,
    name: "Login",
    folder: "",
    state: "",
    estimate: null,
    automated: false,
    tags: "",
    createdBy: "",
    createdAt: "",
    steps: [],
    fields: {},
  } as any;
  const result = { code: "test()", generatedBy: "ai" };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
    mockUserHasProjectAccess.mockResolvedValue(true);
    mockUserHasAreaPermission.mockResolvedValue(true);
    mockDb.projects.findFirst.mockResolvedValue({ quickScriptEnabled: true });
    mockGenerateQuickScript.mockResolvedValue(result);
  });

  it("refuses a caller who is not signed in", async () => {
    mockGetServerAuthSession.mockResolvedValue(null);

    await expect(
      generateAiExport({ caseId: 1, projectId: 1, templateId: 3, caseData })
    ).rejects.toThrow("Not authenticated");
    await expect(
      generateAiExportBatch({
        caseIds: [1],
        projectId: 1,
        templateId: 3,
        cases: [caseData],
      })
    ).rejects.toThrow("Not authenticated");
    expect(mockGenerateQuickScript).not.toHaveBeenCalled();
  });

  it("generates nothing for a caller who cannot add or edit test cases", async () => {
    mockUserHasAreaPermission.mockResolvedValue(false);

    await expect(
      generateAiExport({ caseId: 1, projectId: 1, templateId: 3, caseData })
    ).rejects.toThrow("Forbidden");
    await expect(
      generateAiExportBatch({
        caseIds: [1],
        projectId: 1,
        templateId: 3,
        cases: [caseData],
      })
    ).rejects.toThrow("Forbidden");
    expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
      expect.any(String),
      1,
      "TestCaseRepository",
      "canAddEdit"
    );
    expect(mockGenerateQuickScript).not.toHaveBeenCalled();
  });

  it("generates nothing in a project with QuickScript switched off, or in the trash", async () => {
    for (const project of [{ quickScriptEnabled: false }, null]) {
      mockDb.projects.findFirst.mockResolvedValue(project);

      await expect(
        generateAiExport({ caseId: 1, projectId: 1, templateId: 3, caseData })
      ).rejects.toThrow("Forbidden");
      await expect(
        generateAiExportBatch({
          caseIds: [1],
          projectId: 1,
          templateId: 3,
          cases: [caseData],
        })
      ).rejects.toThrow("Forbidden");
    }
    expect(mockDb.projects.findFirst).toHaveBeenCalledWith({
      where: { id: 1, isDeleted: false },
      select: { quickScriptEnabled: true },
    });
    expect(mockGenerateQuickScript).not.toHaveBeenCalled();
  });

  it("never reaches another project's LLM or code repository", async () => {
    mockUserHasProjectAccess.mockResolvedValue(false);

    await expect(
      generateAiExport({ caseId: 1, projectId: 2, templateId: 3, caseData })
    ).rejects.toThrow("Project not found");
    await expect(
      generateAiExportBatch({
        caseIds: [1],
        projectId: 2,
        templateId: 3,
        cases: [caseData],
      })
    ).rejects.toThrow("Project not found");
    expect(mockUserHasProjectAccess).toHaveBeenCalledWith({ id: "u1" }, 2);
    expect(mockGenerateQuickScript).not.toHaveBeenCalled();
  });

  it("refuses a project id that is not a number", async () => {
    await expect(
      generateAiExport({
        caseId: 1,
        projectId: "1" as unknown as number,
        templateId: 3,
        caseData,
      })
    ).rejects.toThrow("Project not found");
    expect(mockGenerateQuickScript).not.toHaveBeenCalled();
  });

  it("generates for a project member", async () => {
    await expect(
      generateAiExport({ caseId: 1, projectId: 1, templateId: 3, caseData })
    ).resolves.toEqual(result);
    await expect(
      generateAiExportBatch({
        caseIds: [1],
        projectId: 1,
        templateId: 3,
        cases: [caseData],
      })
    ).resolves.toEqual(result);
    expect(mockGenerateQuickScript).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 1, userId: "u1", mode: "single" })
    );
    expect(mockGenerateQuickScript).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 1, userId: "u1", mode: "batch" })
    );
  });
});
