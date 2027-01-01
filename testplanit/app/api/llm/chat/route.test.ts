import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockDb, mockCanOpen, getProjectAiGate, chat } = vi.hoisted(() => ({
  mockDb: {
    projects: { findFirst: vi.fn() },
    projectLlmIntegration: { findFirst: vi.fn() },
    llmProviderConfig: { findFirst: vi.fn() },
  },
  mockCanOpen: vi.fn(),
  getProjectAiGate: vi.fn(),
  chat: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/db", () => ({ baseDb: mockDb }));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mockCanOpen,
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("@/lib/llm/services/llm-manager.service", () => ({
  LlmManager: { getInstance: () => ({ getProjectAiGate, chat }) },
}));
vi.mock("@/lib/llm/services/prompt-resolver.service", () => ({
  PromptResolver: class {
    resolve = vi.fn().mockResolvedValue({
      systemPrompt: "system",
      temperature: 0.2,
      maxOutputTokens: 500,
    });
  },
}));

import { getServerSession } from "next-auth";

import { POST } from "./route";

const post = (
  llmIntegrationId: unknown,
  projectId: unknown = 3,
  extra: Record<string, unknown> = {}
) =>
  POST(
    new NextRequest("http://localhost/api/llm/chat", {
      method: "POST",
      body: JSON.stringify({
        llmIntegrationId,
        message: "Shorten this",
        projectId,
        ...extra,
      }),
      headers: { "Content-Type": "application/json" },
    })
  );

describe("POST /api/llm/chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "u1", access: "ADMIN" },
    });
    mockDb.projects.findFirst.mockResolvedValue({ id: 3 });
    mockCanOpen.mockResolvedValue(true);
    mockDb.projectLlmIntegration.findFirst.mockResolvedValue(null);
    getProjectAiGate.mockResolvedValue({
      enabled: true,
      systemDefaultModelId: null,
    });
    chat.mockResolvedValue({ content: "Shorter" });
  });

  it("refuses a project with AI switched off before looking for a model", async () => {
    getProjectAiGate.mockResolvedValue({
      enabled: false,
      systemDefaultModelId: null,
    });
    mockDb.projectLlmIntegration.findFirst.mockResolvedValue({
      llmIntegration: { llmProviderConfig: { defaultMaxTokens: 900 } },
    });

    const res = await post(5);

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "AI features are turned off for this project",
    });
    expect(mockDb.projectLlmIntegration.findFirst).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
  });

  it("answers with the project's own model", async () => {
    mockDb.projectLlmIntegration.findFirst.mockResolvedValue({
      llmIntegration: { llmProviderConfig: { defaultMaxTokens: 900 } },
    });

    const res = await post(5);

    expect(res.status).toBe(200);
    expect(chat).toHaveBeenCalledWith(
      5,
      expect.objectContaining({ maxTokens: 900, projectId: 3 })
    );
    expect(mockDb.llmProviderConfig.findFirst).not.toHaveBeenCalled();
  });

  it("answers with the system default for a project that uses it", async () => {
    getProjectAiGate.mockResolvedValue({
      enabled: true,
      systemDefaultModelId: 9,
    });
    mockDb.llmProviderConfig.findFirst.mockResolvedValue({
      defaultMaxTokens: 700,
    });

    const res = await post(9);

    expect(res.status).toBe(200);
    expect(mockDb.llmProviderConfig.findFirst).toHaveBeenCalledWith({
      where: { llmIntegrationId: 9 },
    });
    expect(chat).toHaveBeenCalledWith(
      9,
      expect.objectContaining({ maxTokens: 700 })
    );
  });

  it("refuses a model that is neither the project's own nor its system default", async () => {
    getProjectAiGate.mockResolvedValue({
      enabled: true,
      systemDefaultModelId: 9,
    });

    const res = await post(4);

    expect(res.status).toBe(404);
    expect(chat).not.toHaveBeenCalled();
  });

  it("refuses the system default for a project that never chose it", async () => {
    const res = await post(9);

    expect(res.status).toBe(404);
    expect(chat).not.toHaveBeenCalled();
  });

  it("answers a project the caller cannot open like one that does not exist, before reading its model", async () => {
    mockCanOpen.mockResolvedValue(false);

    const res = await post(5);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Project not found" });
    expect(mockCanOpen).toHaveBeenCalledWith(
      expect.objectContaining({ id: "u1" }),
      3
    );
    expect(mockDb.projects.findFirst).not.toHaveBeenCalled();
    expect(getProjectAiGate).not.toHaveBeenCalled();
    expect(mockDb.projectLlmIntegration.findFirst).not.toHaveBeenCalled();
  });

  it("answers 404 for a deleted, missing or unreadable project id", async () => {
    mockDb.projects.findFirst.mockResolvedValue(null);
    expect((await post(5)).status).toBe(404);
    expect(mockDb.projects.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 3, isDeleted: false } })
    );

    mockDb.projects.findFirst.mockClear();
    mockCanOpen.mockClear();
    expect((await post(5, "abc")).status).toBe(404);
    expect(mockDb.projects.findFirst).not.toHaveBeenCalled();
    expect(mockCanOpen).not.toHaveBeenCalled();
  });

  it("refuses a project id that two readings turn into two projects", async () => {
    for (const projectId of ["1.5e1", "150e-1", ["15"], " 15", 1.5]) {
      expect((await post(5, projectId)).status, String(projectId)).toBe(404);
    }
    expect(mockDb.projects.findFirst).not.toHaveBeenCalled();
    expect(chat).not.toHaveBeenCalled();
  });

  it("runs every step on the project that was checked", async () => {
    mockDb.projects.findFirst.mockResolvedValue({ id: 15 });
    mockDb.projectLlmIntegration.findFirst.mockResolvedValue({
      llmIntegration: { llmProviderConfig: { defaultMaxTokens: 900 } },
    });

    expect((await post("5", "15")).status).toBe(200);

    expect(mockCanOpen).toHaveBeenCalledWith(expect.anything(), 15);
    expect(getProjectAiGate).toHaveBeenCalledWith(15);
    expect(mockDb.projectLlmIntegration.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          llmIntegrationId: 5,
          projectId: 15,
          isActive: true,
          llmIntegration: { isDeleted: false, status: "ACTIVE" },
        },
      })
    );
    expect(chat).toHaveBeenCalledWith(
      5,
      expect.objectContaining({ projectId: 15 })
    );
  });

  it("does not take the model or the feature name from the request", async () => {
    mockDb.projectLlmIntegration.findFirst.mockResolvedValue({
      llmIntegration: { llmProviderConfig: { defaultMaxTokens: 900 } },
    });

    expect(
      (await post(5, 3, { model: "another-model", feature: "other" })).status
    ).toBe(200);

    const sent = chat.mock.calls[0][1];
    expect(sent.model).toBeUndefined();
    expect(sent.feature).toBe("editor-assistant");
  });

  it("answers 400 for a connection id that is not a whole number, or a message that is not text", async () => {
    expect((await post("5abc")).status).toBe(400);
    expect((await post({ gt: 0 })).status).toBe(400);
    expect((await post(5, 3, { message: { text: "x" } })).status).toBe(400);
    expect(mockDb.projects.findFirst).not.toHaveBeenCalled();
  });
});
