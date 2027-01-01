import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticateForgeWrite: vi.fn(),
  mintForgeStreamToken: vi.fn(),
}));

vi.mock("@/lib/services/forge-jira-auth", () => ({
  authenticateForgeWrite: mocks.authenticateForgeWrite,
  mintForgeStreamToken: mocks.mintForgeStreamToken,
  FORGE_CORS_HEADERS: {},
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import { POST } from "./route";

const call = () =>
  POST(
    new NextRequest(
      "http://localhost/api/integrations/jira/quickscript-token",
      {
        method: "POST",
        body: JSON.stringify({ projectId: 42, issueKey: "ABC-1" }),
      }
    )
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.mintForgeStreamToken.mockReturnValue("token-1");
});

describe("POST /api/integrations/jira/quickscript-token", () => {
  it("mints a QuickScript token for a user who may generate QuickScript", async () => {
    mocks.authenticateForgeWrite.mockResolvedValue({
      ok: true,
      integrationId: 9,
      user: { id: "user-1", name: "Ada", email: "ada@example.com" },
    });

    const res = await call();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ token: "token-1" });
    expect(mocks.authenticateForgeWrite).toHaveBeenCalledWith(
      expect.anything(),
      { projectId: 42, generatesScripts: true }
    );
    expect(mocks.mintForgeStreamToken).toHaveBeenCalledWith({
      purpose: "quickscript",
      userId: "user-1",
      integrationId: 9,
      projectId: 42,
      issueKey: "ABC-1",
      issueId: null,
    });
  });

  it("mints nothing for a user who may not", async () => {
    mocks.authenticateForgeWrite.mockResolvedValue({
      ok: false,
      status: 403,
      error:
        "You don't have permission to generate QuickScript in the selected TestPlanIt project.",
    });

    const res = await call();

    expect(res.status).toBe(403);
    expect(mocks.mintForgeStreamToken).not.toHaveBeenCalled();
  });
});
