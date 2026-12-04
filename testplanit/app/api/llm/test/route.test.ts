// Admin check on the LLM test endpoint: listing the integrations and sending a
// test prompt through one of them both answer only to a system admin.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  getInstance: vi.fn(),
  listAvailableIntegrations: vi.fn(),
  testConnection: vi.fn(),
  getAvailableModels: vi.fn(),
  getDefaultIntegration: vi.fn(),
  chat: vi.fn(),
  resolvePrompt: vi.fn(),
  userFindUnique: vi.fn(),
  integrationFindFirst: vi.fn(),
  usageFindFirst: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/llm/services/llm-manager.service", () => ({
  LlmManager: { getInstance: mocks.getInstance },
}));
vi.mock("@/lib/llm/services/prompt-resolver.service", () => ({
  PromptResolver: class {
    resolve = mocks.resolvePrompt;
  },
}));
vi.mock("@/lib/db", () => ({
  baseDb: {
    user: { findUnique: mocks.userFindUnique },
    llmIntegration: { findFirst: mocks.integrationFindFirst },
    llmUsage: { findFirst: mocks.usageFindFirst },
  },
}));

import { GET, POST } from "./route";

const list = () => GET(new NextRequest("http://localhost/api/llm/test"));
const send = (body: unknown = { integrationId: 4, message: "ping" }) =>
  POST(
    new NextRequest("http://localhost/api/llm/test", {
      method: "POST",
      body: JSON.stringify(body),
    })
  );

const expectNothingRead = () => {
  expect(mocks.getInstance).not.toHaveBeenCalled();
  expect(mocks.userFindUnique).not.toHaveBeenCalled();
  expect(mocks.integrationFindFirst).not.toHaveBeenCalled();
  expect(mocks.chat).not.toHaveBeenCalled();
};

describe("LLM test endpoint is for system admins", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({
      user: { id: "admin-1", access: "ADMIN" },
    });
    mocks.getInstance.mockReturnValue({
      listAvailableIntegrations: mocks.listAvailableIntegrations,
      testConnection: mocks.testConnection,
      getAvailableModels: mocks.getAvailableModels,
      getDefaultIntegration: mocks.getDefaultIntegration,
      chat: mocks.chat,
    });
    mocks.listAvailableIntegrations.mockResolvedValue([
      { id: 4, name: "Team model" },
    ]);
    mocks.testConnection.mockResolvedValue(true);
    mocks.getAvailableModels.mockResolvedValue([
      { id: "m-1", name: "Model one", contextWindow: 8000 },
    ]);
    mocks.getDefaultIntegration.mockResolvedValue(4);
    mocks.chat.mockResolvedValue({
      content: "pong",
      model: "m-1",
      promptTokens: 3,
      completionTokens: 1,
      totalTokens: 4,
      finishReason: "stop",
    });
    mocks.resolvePrompt.mockResolvedValue({
      systemPrompt: "You are a test.",
      temperature: 0.2,
      maxOutputTokens: 50,
    });
    mocks.userFindUnique.mockResolvedValue({ id: "admin-1" });
    mocks.integrationFindFirst.mockResolvedValue({ id: 4 });
    mocks.usageFindFirst.mockResolvedValue(null);
  });

  describe.each([
    ["GET", list],
    ["POST", send],
  ])("%s", (_verb, request) => {
    it.each(["USER", "PROJECTADMIN"])(
      "answers 403 to a user whose system access is %s and never reaches the LLM manager",
      async (access) => {
        mocks.getServerSession.mockResolvedValue({
          user: { id: "u1", access },
        });
        const response = await request();
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: "Forbidden" });
        expectNothingRead();
      }
    );

    it("answers 403 to a session that carries no system access", async () => {
      mocks.getServerSession.mockResolvedValue({ user: { id: "u1" } });
      const response = await request();
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "Forbidden" });
      expectNothingRead();
    });

    it("answers 401 without a session", async () => {
      mocks.getServerSession.mockResolvedValue(null);
      const response = await request();
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "Unauthorized" });
      expectNothingRead();
    });
  });

  it("lists the integrations with their connection state for an admin", async () => {
    const response = await list();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      integrations: [
        {
          id: 4,
          name: "Team model",
          isConnected: true,
          models: [{ id: "m-1", name: "Model one", contextWindow: 8000 }],
        },
      ],
      defaultIntegrationId: 4,
    });
    expect(mocks.getInstance).toHaveBeenCalledTimes(1);
  });

  it("sends an admin's test message through the chosen integration", async () => {
    const response = await send();
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.success).toBe(true);
    expect(json.response.content).toBe("pong");
    expect(mocks.chat).toHaveBeenCalledWith(
      4,
      expect.objectContaining({ userId: "admin-1", feature: "test" })
    );
  });
});
