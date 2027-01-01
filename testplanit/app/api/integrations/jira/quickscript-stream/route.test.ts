import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  verifyForgeStreamToken: vi.fn(),
  forgeUserHasProjectAccess: vi.fn(),
  forgeUserMayGenerateScripts: vi.fn(),
  getQuickScriptReadiness: vi.fn(),
  streamQuickScript: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  baseDb: { user: { findFirst: mocks.findUser } },
}));
vi.mock("@/lib/services/forge-jira-auth", () => ({
  FORGE_CORS_HEADERS: {},
  verifyForgeStreamToken: mocks.verifyForgeStreamToken,
  forgeUserHasProjectAccess: mocks.forgeUserHasProjectAccess,
  forgeUserMayGenerateScripts: mocks.forgeUserMayGenerateScripts,
}));
vi.mock("@/lib/services/jira-panel-quickscript", () => ({
  casesBelongToProject: vi.fn(),
}));
vi.mock("@/lib/services/quickscript-generation", () => ({
  fetchQuickScriptCases: vi.fn(),
  getQuickScriptReadiness: mocks.getQuickScriptReadiness,
  resolveQuickScriptTemplate: vi.fn(),
  streamQuickScript: mocks.streamQuickScript,
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import { POST } from "./route";

const call = () =>
  POST(
    new NextRequest(
      "http://localhost/api/integrations/jira/quickscript-stream",
      {
        method: "POST",
        headers: { "X-Forge-Token": "tok" },
        body: JSON.stringify({ caseIds: [101] }),
      }
    )
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verifyForgeStreamToken.mockReturnValue({
    purpose: "quickscript",
    userId: "user-1",
    integrationId: 9,
    projectId: 42,
    issueKey: "ABC-1",
    issueId: null,
    exp: Date.now() + 60_000,
  });
  mocks.findUser.mockResolvedValue({ id: "user-1", access: "USER" });
  mocks.forgeUserHasProjectAccess.mockResolvedValue(true);
  mocks.forgeUserMayGenerateScripts.mockResolvedValue(true);
  mocks.getQuickScriptReadiness.mockResolvedValue({
    quickScriptEnabled: false,
  });
});

describe("POST /api/integrations/jira/quickscript-stream", () => {
  it("takes a token made for this stream only", async () => {
    mocks.verifyForgeStreamToken.mockReturnValue(null);

    const res = await call();

    expect(res.status).toBe(401);
    expect(mocks.verifyForgeStreamToken).toHaveBeenCalledWith(
      "tok",
      "quickscript"
    );
    expect(mocks.findUser).not.toHaveBeenCalled();
  });

  it("refuses a user who may open the project and not generate QuickScript", async () => {
    mocks.forgeUserMayGenerateScripts.mockResolvedValue(false);

    const res = await call();

    expect(res.status).toBe(403);
    expect(mocks.forgeUserMayGenerateScripts).toHaveBeenCalledWith(
      expect.objectContaining({ id: "user-1" }),
      42
    );
    expect(mocks.getQuickScriptReadiness).not.toHaveBeenCalled();
    expect(mocks.streamQuickScript).not.toHaveBeenCalled();
  });

  it("opens the stream for a user who may", async () => {
    const res = await call();

    expect(res.status).toBe(200);
    await res.text();
    expect(mocks.getQuickScriptReadiness).toHaveBeenCalledWith(42);
  });
});
