import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetServerSession,
  mockGetAuthDb,
  mockUserFindUnique,
  mockUserHasAreaPermission,
  mockConvertMatch,
} = vi.hoisted(() => ({
  mockGetServerSession: vi.fn(),
  mockGetAuthDb: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockUserHasAreaPermission: vi.fn(),
  mockConvertMatch: vi.fn(),
}));

vi.mock("next-auth", () => ({
  getServerSession: (...args: any[]) => mockGetServerSession(...args),
}));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/multiTenantDb", () => ({
  getCurrentTenantId: () => undefined,
}));
vi.mock("~/lib/zenstack", () => ({
  getAuthDb: (...args: any[]) => mockGetAuthDb(...args),
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    user: { findUnique: (...args: any[]) => mockUserFindUnique(...args) },
  },
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: (...args: any[]) => mockUserHasAreaPermission(...args),
}));
vi.mock("~/lib/services/stepSequenceConversionService", () => ({
  convertMatch: (...args: any[]) => mockConvertMatch(...args),
}));

import { POST } from "./route";

const enhancedDb = {
  stepSequenceMatch: { findUnique: vi.fn() },
  repositoryCases: { findMany: vi.fn() },
};

const validBody = {
  matchId: 7,
  sharedStepGroupName: "Log in",
  affectedCaseIds: [1, 2],
};

function makeRequest(body: unknown) {
  return new Request("http://localhost/api/step-scan/convert", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/step-scan/convert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerSession.mockResolvedValue({ user: { id: "user-1" } });
    mockUserFindUnique.mockResolvedValue({ id: "user-1", access: "USER" });
    mockGetAuthDb.mockResolvedValue(enhancedDb);
    enhancedDb.stepSequenceMatch.findUnique.mockResolvedValue({
      id: 7,
      projectId: 3,
    });
    enhancedDb.repositoryCases.findMany.mockResolvedValue([
      { id: 1 },
      { id: 2 },
    ]);
    mockUserHasAreaPermission.mockResolvedValue(true);
    mockConvertMatch.mockResolvedValue({
      sharedStepGroupId: 50,
      convertedCaseIds: [1, 2],
      skippedCaseIds: [],
    });
  });

  it("returns 401 without a session", async () => {
    mockGetServerSession.mockResolvedValue(null);
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(401);
    expect(mockConvertMatch).not.toHaveBeenCalled();
  });

  it("converts when the user can edit shared steps and cases in the match's project", async () => {
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(200);
    expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      3,
      "SharedSteps",
      "canAddEdit"
    );
    expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      3,
      "TestCaseRepository",
      "canAddEdit"
    );
    expect(mockConvertMatch).toHaveBeenCalled();
  });

  it.each([
    ["SharedSteps", "a read-only shared steps role"],
    ["TestCaseRepository", "a read-only case role"],
  ])(
    "returns 403 and converts nothing without %s add/edit (%s)",
    async (deniedArea) => {
      mockUserHasAreaPermission.mockImplementation(
        async (_userId: string, _projectId: number, area: string) =>
          area !== deniedArea
      );
      const res = await POST(makeRequest(validBody));
      expect(res.status).toBe(403);
      expect(mockConvertMatch).not.toHaveBeenCalled();
    }
  );

  it("returns 403 when a case is not in the match's project", async () => {
    enhancedDb.repositoryCases.findMany.mockResolvedValue([{ id: 1 }]);
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(403);
    expect(mockConvertMatch).not.toHaveBeenCalled();
  });

  it("returns 404 when the match is not readable", async () => {
    enhancedDb.stepSequenceMatch.findUnique.mockResolvedValue(null);
    const res = await POST(makeRequest(validBody));
    expect(res.status).toBe(404);
    expect(mockConvertMatch).not.toHaveBeenCalled();
  });
});
