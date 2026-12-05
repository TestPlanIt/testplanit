import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  load: vi.fn(),
  integration: vi.fn(),
}));
vi.mock("next-auth", () => ({ getServerSession: mocks.session }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/db", () => ({
  baseDb: { llmIntegration: { findUnique: mocks.integration } },
}));
vi.mock("@/lib/llm/credentials", () => ({ loadLlmCredentials: mocks.load }));

import { POST } from "./route";

const post = (body: Record<string, unknown>) =>
  POST({ json: async () => body } as never);

describe("POST /api/admin/llm/test-credentials", () => {
  const fetchMock = vi.fn();
  const originalAllowed = process.env.ALLOWED_PRIVATE_HOSTS;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.ALLOWED_PRIVATE_HOSTS;
    mocks.session.mockResolvedValue({ user: { access: "ADMIN" } });
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ choices: [] }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalAllowed === undefined) delete process.env.ALLOWED_PRIVATE_HOSTS;
    else process.env.ALLOWED_PRIVATE_HOSTS = originalAllowed;
  });

  it("is refused for anyone but a system administrator", async () => {
    mocks.session.mockResolvedValue({ user: { access: "USER" } });
    expect((await post({ provider: "OPENAI" })).status).toBe(403);
  });

  // The test used to pass the typed URL straight to the adapter, so it could
  // succeed against an endpoint that real requests are refused for.
  it("fails for a private endpoint that requests would be refused for", async () => {
    const response = await post({
      provider: "OPENAI",
      apiKey: "sk-typed",
      endpoint: "http://10.20.30.40:4000/v1",
      defaultModel: "gpt-x",
    });
    const body = await response.json();
    expect(body.success).toBe(false);
    expect(body.error).toContain("Blocked private/internal URL");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("tests a private endpoint once the operator lists its host", async () => {
    process.env.ALLOWED_PRIVATE_HOSTS = "10.20.30.40";
    const response = await post({
      provider: "CUSTOM_LLM",
      apiKey: "sk-typed",
      endpoint: "http://10.20.30.40:4000/v1/chat/completions",
    });
    expect((await response.json()).success).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "http://10.20.30.40:4000/v1/chat/completions"
    );
  });

  it("sends an edited custom endpoint's stored header settings", async () => {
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

    expect((await response.json()).success).toBe(true);
    const headers = (
      fetchMock.mock.calls[0][1] as { headers: Record<string, string> }
    ).headers;
    expect(headers).toMatchObject({
      "X-Api-Key": "Key sk-stored",
      "X-Team": "qa",
    });
    expect(headers.Authorization).toBeUndefined();
  });

  it("tests an edited integration with its stored key when none is typed", async () => {
    mocks.integration.mockResolvedValue({ provider: "OPENAI", settings: {} });
    mocks.load.mockResolvedValue({ apiKey: "sk-stored" });

    const response = await post({
      provider: "OPENAI",
      apiKey: "",
      llmIntegrationId: 5,
      defaultModel: "gpt-x",
    });

    expect((await response.json()).success).toBe(true);
    expect(JSON.stringify(fetchMock.mock.calls[0][1])).toContain("sk-stored");
  });

  it("does not send the stored key to a provider the dialog was switched to", async () => {
    mocks.integration.mockResolvedValue({ provider: "OPENAI", settings: {} });
    mocks.load.mockResolvedValue({ apiKey: "sk-stored" });

    const response = await post({
      provider: "ANTHROPIC",
      apiKey: "",
      llmIntegrationId: 5,
      defaultModel: "claude-x",
    });

    expect((await response.json()).success).toBe(false);
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("sk-stored");
  });

  it("does not send stored header settings after the provider is changed", async () => {
    mocks.integration.mockResolvedValue({
      provider: "CUSTOM_LLM",
      settings: { authHeader: "X-Api-Key" },
    });
    mocks.load.mockResolvedValue({
      apiKey: "sk-stored",
      headers: { "X-Team": "qa" },
    });

    await post({
      provider: "OPENAI",
      apiKey: "sk-typed",
      llmIntegrationId: 5,
    });

    const headers = (
      fetchMock.mock.calls[0][1] as { headers: Record<string, string> }
    ).headers;
    expect(headers["X-Team"]).toBeUndefined();
    expect(headers["X-Api-Key"]).toBeUndefined();
  });
});
