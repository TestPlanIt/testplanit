import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Shared mock fns (hoisted so the vi.mock factories can reference them).
const {
  getServerSessionMock,
  userFindUniqueMock,
  integrationUpdateMock,
  integrationFindUniqueMock,
  encryptMock,
  decryptMock,
  clearAdapterMock,
} = vi.hoisted(() => ({
  getServerSessionMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  integrationUpdateMock: vi.fn(),
  integrationFindUniqueMock: vi.fn(),
  encryptMock: vi.fn(),
  decryptMock: vi.fn(),
  clearAdapterMock: vi.fn(),
}));

vi.mock("next-auth/next", () => ({ getServerSession: getServerSessionMock }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
// withAuditContext just wraps the handler — pass it straight through.
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (fn: any) => fn,
}));
vi.mock("@/lib/db", () => ({
  baseDb: {
    user: { findUnique: userFindUniqueMock },
    integration: {
      update: integrationUpdateMock,
      findUnique: integrationFindUniqueMock,
    },
  },
}));
vi.mock("@/utils/encryption", () => ({
  encrypt: encryptMock,
  decrypt: decryptMock,
}));
vi.mock("~/lib/integrations/IntegrationManager", () => ({
  IntegrationManager: {
    getInstance: () => ({ clearAdapter: clearAdapterMock }),
  },
}));

import { DELETE, PUT } from "./route";

const params = { params: Promise.resolve({ id: "3" }) };

describe("integration write routes invalidate the adapter cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getServerSessionMock.mockResolvedValue({ user: { id: "user-1" } });
    userFindUniqueMock.mockResolvedValue({ access: "ADMIN" });
    encryptMock.mockResolvedValue("encrypted-blob");
    integrationUpdateMock.mockResolvedValue({ id: 3 });
  });

  it("PUT clears the cached adapter after updating OAuth credentials", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/integrations/3",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          credentials: { clientId: "new-client", clientSecret: "new-secret" },
        }),
      }
    );

    const response = await PUT(request, params);

    expect(response.status).toBe(200);
    // The whole point of the fix: a credential edit must evict the in-memory
    // adapter so the authorize URL stops emitting the stale client_id.
    expect(clearAdapterMock).toHaveBeenCalledWith("3");
  });

  it("DELETE clears the cached adapter after a soft delete", async () => {
    integrationFindUniqueMock.mockResolvedValue({
      id: 3,
      _count: { projectIntegrations: 0 },
    });
    const request = new NextRequest(
      "http://localhost:3000/api/integrations/3",
      {
        method: "DELETE",
      }
    );

    const response = await DELETE(request, params);

    expect(response.status).toBe(200);
    expect(clearAdapterMock).toHaveBeenCalledWith("3");
  });

  it("PUT does not touch the cache for a non-admin (403 before any write)", async () => {
    userFindUniqueMock.mockResolvedValue({ access: "MEMBER" });
    const request = new NextRequest(
      "http://localhost:3000/api/integrations/3",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "x" }),
      }
    );

    const response = await PUT(request, params);

    expect(response.status).toBe(403);
    expect(integrationUpdateMock).not.toHaveBeenCalled();
    expect(clearAdapterMock).not.toHaveBeenCalled();
  });
});

describe("PUT for a Jira integration whose credentials change", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getServerSessionMock.mockResolvedValue({ user: { id: "user-1" } });
    userFindUniqueMock.mockResolvedValue({ access: "ADMIN" });
    encryptMock.mockImplementation(async (value: string) => value);
    integrationUpdateMock.mockResolvedValue({ id: 3 });
    integrationFindUniqueMock.mockResolvedValue({
      provider: "JIRA",
      credentials: { email: "alice@example.com", apiToken: "old-token" },
      settings: {
        baseUrl: "https://jira.mycompany.domain",
        deploymentType: "server",
        authScheme: "bearer",
      },
    });
  });

  it("replaces the old credential shape and clears the detected settings", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/integrations/3",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          credentials: { username: "alice", password: "secret" },
          settings: {
            baseUrl: "https://jira.mycompany.domain",
            deploymentType: "server",
            authScheme: "bearer",
          },
        }),
      }
    );

    const response = await PUT(request, params);

    expect(response.status).toBe(200);
    const { data } = integrationUpdateMock.mock.calls[0]![0];
    expect(JSON.parse(data.credentials.encrypted)).toEqual({
      username: "alice",
      password: "secret",
    });
    expect(data.settings).toEqual({ baseUrl: "https://jira.mycompany.domain" });
  });

  it("keeps the detected settings when only the name changes", async () => {
    const request = new NextRequest(
      "http://localhost:3000/api/integrations/3",
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Renamed",
          settings: {
            baseUrl: "https://jira.mycompany.domain",
            deploymentType: "server",
            authScheme: "bearer",
          },
        }),
      }
    );

    await PUT(request, params);

    const { data } = integrationUpdateMock.mock.calls[0]![0];
    expect(data.settings).toEqual({
      baseUrl: "https://jira.mycompany.domain",
      deploymentType: "server",
      authScheme: "bearer",
    });
  });
});

describe("PUT for an OAuth integration someone has signed in to", () => {
  const stored = {
    instanceUrl: "https://gitlab.example.com",
    connected: true,
    connectedAt: "2026-11-30T17:17:36.892Z",
    oauthState: { abc: { userId: "user-1", expiresAt: "2026-11-30" } },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    getServerSessionMock.mockResolvedValue({ user: { id: "user-1" } });
    userFindUniqueMock.mockResolvedValue({ access: "ADMIN" });
    integrationUpdateMock.mockResolvedValue({ id: 3 });
    integrationFindUniqueMock.mockResolvedValue({
      provider: "GITLAB",
      credentials: null,
      settings: stored,
    });
  });

  const put = (settings: Record<string, unknown>) =>
    PUT(
      new NextRequest("http://localhost:3000/api/integrations/3", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Renamed", settings }),
      }),
      params
    );

  it("keeps the sign-in bookkeeping the form does not send", async () => {
    const response = await put({ instanceUrl: "https://gitlab.example.org" });

    expect(response.status).toBe(200);
    const { data } = integrationUpdateMock.mock.calls[0]![0];
    expect(data.settings).toEqual({
      ...stored,
      instanceUrl: "https://gitlab.example.org",
    });
  });

  it("does not take the sign-in bookkeeping from the request", async () => {
    await put({
      instanceUrl: "https://gitlab.example.com",
      connected: false,
      connectedAt: "1999-01-01T00:00:00.000Z",
      oauthState: { forged: { userId: "someone-else" } },
    });

    const { data } = integrationUpdateMock.mock.calls[0]![0];
    expect(data.settings).toEqual(stored);
  });

  it("adds no bookkeeping to an integration that has none", async () => {
    integrationFindUniqueMock.mockResolvedValue({
      provider: "GITLAB",
      credentials: null,
      settings: { instanceUrl: "https://gitlab.example.com" },
    });

    await put({ instanceUrl: "https://gitlab.example.org", connected: true });

    const { data } = integrationUpdateMock.mock.calls[0]![0];
    expect(data.settings).toEqual({
      instanceUrl: "https://gitlab.example.org",
    });
  });
});

describe("PUT /api/integrations/[id] Forge app key", () => {
  const KEY = `tpi_forge_${"A1b2".repeat(12)}`;

  beforeEach(() => {
    vi.clearAllMocks();
    getServerSessionMock.mockResolvedValue({ user: { id: "user-1" } });
    userFindUniqueMock.mockResolvedValue({ access: "ADMIN" });
    integrationUpdateMock.mockResolvedValue({ id: 3 });
    integrationFindUniqueMock.mockResolvedValue({
      provider: "JIRA",
      credentials: null,
      settings: { baseUrl: "https://jira.example.com" },
    });
  });

  const put = (body: Record<string, unknown>) =>
    PUT(
      new NextRequest("http://localhost:3000/api/integrations/3", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      params
    );

  it("stores a new key in its own column", async () => {
    const response = await put({ forgeApiKey: KEY });

    expect(response.status).toBe(200);
    const { data } = integrationUpdateMock.mock.calls[0]![0];
    expect(data.forgeApiKey).toBe(KEY);
    expect(data.settings).toBeUndefined();
  });

  it("never writes a key into the settings", async () => {
    await put({
      settings: { baseUrl: "https://jira.example.com", forgeApiKey: KEY },
    });

    const { data } = integrationUpdateMock.mock.calls[0]![0];
    expect(data.settings).toEqual({ baseUrl: "https://jira.example.com" });
    expect(data.forgeApiKey).toBeUndefined();
  });

  it("keeps the stored key when none is sent", async () => {
    await put({ name: "Renamed" });

    const { data } = integrationUpdateMock.mock.calls[0]![0];
    expect("forgeApiKey" in data).toBe(false);
  });

  it("refuses a key that is not a generated one", async () => {
    const response = await put({ forgeApiKey: "guessable" });

    expect(response.status).toBe(400);
    expect(integrationUpdateMock).not.toHaveBeenCalled();
  });

  it("ignores a key for a provider other than Jira", async () => {
    integrationFindUniqueMock.mockResolvedValue({
      provider: "GITHUB",
      credentials: null,
      settings: {},
    });

    await put({ forgeApiKey: KEY });

    const { data } = integrationUpdateMock.mock.calls[0]![0];
    expect("forgeApiKey" in data).toBe(false);
  });
});
