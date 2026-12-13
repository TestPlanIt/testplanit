import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  resultFindFirst: vi.fn(),
  userFindUnique: vi.fn(),
  canReadSensitive: vi.fn(),
  buildBody: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => ({
    testRunResults: { findFirst: mocks.resultFindFirst },
  })),
}));
vi.mock("~/lib/db", () => ({
  baseDb: { user: { findUnique: mocks.userFindUnique } },
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("~/lib/services/sensitiveValuesAccess", () => ({
  userCanReadSensitiveInProject: mocks.canReadSensitive,
}));
vi.mock("~/lib/services/resultIssueBodyBuilder", () => ({
  buildResultIssueBody: mocks.buildBody,
}));

import { GET } from "./route";

const get = (resultId: string) =>
  (GET as any)(
    new NextRequest(
      `http://localhost/api/test-runs/results/${resultId}/issue-body`
    ),
    { params: Promise.resolve({ resultId }) }
  );

const BODY = {
  title: "Failed: Login",
  description: { type: "doc", content: [] },
  trackerMilestone: null,
};

describe("GET /api/test-runs/results/[resultId]/issue-body", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({ user: { id: "user-1" } });
    mocks.resultFindFirst.mockResolvedValue({
      id: 12,
      testRun: { projectId: 7 },
    });
    mocks.userFindUnique.mockResolvedValue({
      userPreferences: { locale: "de_DE" },
    });
    mocks.canReadSensitive.mockResolvedValue(false);
    mocks.buildBody.mockResolvedValue(BODY);
  });

  it("refuses a caller who is not signed in", async () => {
    mocks.getServerSession.mockResolvedValue(null);

    const res = await get("12");

    expect(res.status).toBe(401);
    expect(mocks.buildBody).not.toHaveBeenCalled();
  });

  it.each(["abc", "0", "-3", "1.5"])("refuses the result id %s", async (id) => {
    const res = await get(id);

    expect(res.status).toBe(400);
    expect(mocks.resultFindFirst).not.toHaveBeenCalled();
  });

  it("answers 404 for a result the caller cannot read", async () => {
    mocks.resultFindFirst.mockResolvedValue(null);

    const res = await get("12");

    expect(res.status).toBe(404);
    expect(mocks.resultFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 12, isDeleted: false } })
    );
    expect(mocks.buildBody).not.toHaveBeenCalled();
  });

  it("builds the body in the caller's language, masking sensitive values", async () => {
    const res = await get("12");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(BODY);
    expect(mocks.canReadSensitive).toHaveBeenCalledWith({
      userId: "user-1",
      projectId: 7,
      area: "TestRunResultRestrictedFields",
    });
    expect(mocks.buildBody).toHaveBeenCalledWith({
      resultId: 12,
      viewerCanReadSensitive: false,
      locale: "de_DE",
    });
  });

  it("passes on that the caller may read sensitive values", async () => {
    mocks.canReadSensitive.mockResolvedValue(true);

    await get("12");

    expect(mocks.buildBody).toHaveBeenCalledWith(
      expect.objectContaining({ viewerCanReadSensitive: true })
    );
  });

  it("falls back to English when the caller has no language set", async () => {
    mocks.userFindUnique.mockResolvedValue({ userPreferences: null });

    await get("12");

    expect(mocks.buildBody).toHaveBeenCalledWith(
      expect.objectContaining({ locale: "en_US" })
    );
  });

  it("answers 500 when the body cannot be built", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.buildBody.mockRejectedValue(new Error("boom"));

    const res = await get("12");

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to build issue body" });
    logged.mockRestore();
  });
});
