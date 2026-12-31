import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Jira panel asks for a stream token before it generates cases. The token
 * is only minted for a user who could import the result.
 */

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
    new NextRequest("http://localhost/api/integrations/jira/generate-token", {
      method: "POST",
      body: JSON.stringify({ projectId: 42, issueKey: "ABC-1" }),
    })
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.mintForgeStreamToken.mockReturnValue("token-1");
});

describe("POST /api/integrations/jira/generate-token", () => {
  it("mints a token for a user who may generate cases for the issue", async () => {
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
      {
        projectId: 42,
        generatesCasesFor: { issueId: undefined, issueKey: "ABC-1" },
      }
    );
    expect(mocks.mintForgeStreamToken).toHaveBeenCalledWith({
      purpose: "generate",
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
        "You don't have permission to add test cases and link issues in the selected TestPlanIt project.",
    });

    const res = await call();

    expect(res.status).toBe(403);
    expect(mocks.mintForgeStreamToken).not.toHaveBeenCalled();
  });
});
