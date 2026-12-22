import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  getEnhancedDb: vi.fn(),
  resolveInputs: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auth/utils", () => ({ getEnhancedDb: mocks.getEnhancedDb }));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("~/lib/services/preflightCaseInputs", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("~/lib/services/preflightCaseInputs")
  >()),
  resolvePreflightCaseInputs: mocks.resolveInputs,
}));

import { POST } from "./route";

const post = (body: unknown) =>
  (POST as any)(
    new NextRequest("http://localhost/api/test-runs/preflight-cardinality", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    })
  );

const ids = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
const DB = { name: "policy client" };

describe("POST /api/test-runs/preflight-cardinality", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({ user: { id: "user-1" } });
    mocks.getEnhancedDb.mockResolvedValue(DB);
    mocks.resolveInputs.mockResolvedValue([]);
  });

  it("refuses a caller who is not signed in", async () => {
    mocks.getServerSession.mockResolvedValue(null);

    const res = await post({ caseIds: [1], projectId: 7 });

    expect(res.status).toBe(401);
    expect(mocks.resolveInputs).not.toHaveBeenCalled();
  });

  it("takes 50,000 case ids", async () => {
    const res = await post({ caseIds: ids(50000), projectId: 7 });

    expect(res.status).toBe(200);
    expect(mocks.resolveInputs).toHaveBeenCalledWith(DB, {
      caseIds: ids(50000),
      projectId: 7,
    });
  });

  it("refuses more than 50,000 case ids", async () => {
    const res = await post({ caseIds: ids(50001), projectId: 7 });

    expect(res.status).toBe(400);
    expect(mocks.resolveInputs).not.toHaveBeenCalled();
  });

  it("answers an empty selection without reading anything", async () => {
    const res = await post({ caseIds: [], projectId: 7 });

    expect(res.status).toBe(200);
    expect((await res.json()).total).toBe(0);
    expect(mocks.getEnhancedDb).not.toHaveBeenCalled();
  });

  it("multiplies each data-driven case's rows by the configurations", async () => {
    mocks.resolveInputs.mockResolvedValue([
      {
        caseId: 1,
        caseTitle: "Own rows",
        hasParameters: true,
        rowCount: 4,
        assignedRowCount: 0,
      },
      {
        caseId: 2,
        caseTitle: "Shared rows",
        hasParameters: true,
        rowCount: 0,
        assignedRowCount: 10,
      },
      {
        caseId: 3,
        caseTitle: "Plain",
        hasParameters: false,
        rowCount: 0,
        assignedRowCount: 0,
      },
    ]);

    const res = await post({
      caseIds: [1, 2, 3],
      configIds: [11, 12],
      projectId: 7,
    });
    const body = await res.json();

    expect(body.total).toBe((4 + 10) * 2);
    expect(body.perCase.map((p: any) => p.caseId)).toEqual([2, 1]);
    expect(body.classification).toBe("sync");
  });
});
