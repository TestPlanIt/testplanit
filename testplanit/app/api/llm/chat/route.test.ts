import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockDb, getProjectAiGate, chat } = vi.hoisted(() => ({
  mockDb: {
    projects: { findUnique: vi.fn() },
    userProjectPermission: { findUnique: vi.fn() },
    projectLlmIntegration: { findFirst: vi.fn() },
    llmProviderConfig: { findFirst: vi.fn() },
  },
  getProjectAiGate: vi.fn(),
  chat: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/db", () => ({ baseDb: mockDb }));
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

const post = (llmIntegrationId: number) =>
  POST(
    new NextRequest("http://localhost/api/llm/chat", {
      method: "POST",
      body: JSON.stringify({
        llmIntegrationId,
        message: "Shorten this",
        projectId: 3,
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
    mockDb.projects.findUnique.mockResolvedValue({ id: 3 });
    mockDb.userProjectPermission.findUnique.mockResolvedValue(null);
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
});
