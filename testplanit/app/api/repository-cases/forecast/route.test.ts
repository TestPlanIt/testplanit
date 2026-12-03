import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/server/auth", () => ({ getServerAuthSession: vi.fn() }));

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => ({ repositoryCases: { findMany } })),
}));

import { getEnhancedDb } from "~/lib/auth/utils";
import { getServerAuthSession } from "~/server/auth";
import { POST } from "./route";

const session = { user: { id: "user-1" } };

function post(body: unknown) {
  return new NextRequest("http://localhost/api/repository-cases/forecast", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

describe("POST /api/repository-cases/forecast", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerAuthSession as any).mockResolvedValue(session);
    findMany.mockResolvedValue([]);
  });

  it("returns 401 without a session and reads nothing", async () => {
    (getServerAuthSession as any).mockResolvedValue(null);

    const response = await POST(post({ caseIds: [1] }));

    expect(response.status).toBe(401);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("returns 400 for an empty list", async () => {
    const response = await POST(post({ caseIds: [] }));

    expect(response.status).toBe(400);
  });

  it("reads the cases through the caller's access policies", async () => {
    await POST(post({ caseIds: [1, 2] }));

    expect(getEnhancedDb).toHaveBeenCalledWith(session);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [1, 2] }, isDeleted: false, isArchived: false },
      })
    );
  });

  it("counts only the cases the caller can read", async () => {
    // Case 2 lives in a project the caller cannot open: the policy client
    // leaves it out, so it adds nothing to the sums or the count.
    findMany.mockResolvedValue([
      { id: 1, estimate: 60, forecastManual: null, forecastAutomated: null },
    ]);

    const response = await POST(post({ caseIds: [1, 2] }));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({
      manualEstimate: 60,
      mixedEstimate: 60,
      automatedEstimate: 0,
      areAllCasesAutomated: false,
      fetchedTestCasesCount: 1,
    });
  });

  it("returns zeros when none of the cases are readable", async () => {
    const response = await POST(post({ caseIds: [999] }));
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.fetchedTestCasesCount).toBe(0);
    expect(data.manualEstimate).toBe(0);
  });
});
