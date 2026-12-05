import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  load: vi.fn(),
  integration: vi.fn(),
}));
vi.mock("next-auth", () => ({ getServerSession: mocks.session }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/db", () => ({
  baseDb: { tag: "db", llmIntegration: { findUnique: mocks.integration } },
}));
vi.mock("@/lib/llm/credentials", () => ({ loadLlmCredentials: mocks.load }));
vi.mock("./pricing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pricing")>()),
  fetchLiteLlmPricing: vi.fn().mockResolvedValue({}),
}));

import { POST } from "./route";

const post = (body: Record<string, unknown>) =>
  POST({ json: async () => body } as never);

describe("POST /api/admin/llm/available-models", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.mockResolvedValue({ user: { access: "ADMIN" } });
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ id: "claude-x" }] }),
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const sentKey = () =>
    (fetchMock.mock.calls[0][1] as { headers: Record<string, string> }).headers;

  it("lists models with the stored key when an edit leaves the key blank", async () => {
    mocks.integration.mockResolvedValue({ provider: "ANTHROPIC" });
    mocks.load.mockResolvedValue({ apiKey: "sk-stored" });
    const response = await post({
      provider: "ANTHROPIC",
      apiKey: "",
      llmIntegrationId: 5,
    });
    expect(mocks.load).toHaveBeenCalledWith(expect.anything(), 5);
    expect(response.status).toBe(200);
    expect(JSON.stringify(sentKey())).toContain("sk-stored");
  });

  it("does not send the stored key to a provider the dialog was switched to", async () => {
    mocks.integration.mockResolvedValue({ provider: "OPENAI" });
    mocks.load.mockResolvedValue({ apiKey: "sk-stored" });
    await post({
      provider: "ANTHROPIC",
      apiKey: "",
      llmIntegrationId: 5,
    });
    expect(mocks.load).not.toHaveBeenCalled();
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("sk-stored");
  });

  it("uses a typed key over the stored one, without reading it", async () => {
    mocks.integration.mockResolvedValue({ provider: "ANTHROPIC" });
    await post({
      provider: "ANTHROPIC",
      apiKey: "sk-typed",
      llmIntegrationId: 5,
    });
    expect(mocks.load).not.toHaveBeenCalled();
    expect(JSON.stringify(sentKey())).toContain("sk-typed");
  });

  it("refuses a private endpoint that requests would be refused for", async () => {
    const response = await post({
      provider: "OPENAI",
      apiKey: "sk-typed",
      endpoint: "http://10.20.30.40:4000/v1",
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(
      "Blocked private/internal URL"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends a custom endpoint's stored header settings when it is edited", async () => {
    mocks.integration.mockResolvedValue({
      provider: "CUSTOM_LLM",
      settings: { authHeader: "X-Api-Key", authPrefix: "Key" },
    });
    mocks.load.mockResolvedValue({
      apiKey: "sk-stored",
      endpoint: "https://llm-gw.example.com/v1/chat/completions",
      headers: { "X-Team": "qa" },
    });
    const response = await post({
      provider: "CUSTOM_LLM",
      apiKey: "",
      llmIntegrationId: 5,
    });
    expect(response.status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://llm-gw.example.com/v1/models"
    );
    expect(sentKey()).toMatchObject({
      "X-Api-Key": "Key sk-stored",
      "X-Team": "qa",
    });
    expect(sentKey().Authorization).toBeUndefined();
  });
});
