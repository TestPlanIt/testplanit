import { beforeEach, describe, expect, it, vi } from "vitest";

// The engine is unit/live-DB tested elsewhere; here we verify the route's
// HARD BRANCH contract (spec §8): legacy bodies take the legacy path
// byte-identical, predicates/searchCaseIds bodies take the engine path.

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
}));

vi.mock("~/app/actions/getUserAccessibleProjects", () => ({
  getUserAccessibleProjects: vi.fn(),
}));

vi.mock("~/lib/repositoryCaseFacetCounts", () => ({
  computeRepositoryCaseFacetCounts: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    projects: { findUnique: vi.fn() },
    repositoryCases: {
      groupBy: vi.fn(),
      count: vi.fn(),
      findMany: vi.fn(),
    },
    caseFieldValues: { findMany: vi.fn(), count: vi.fn() },
    templates: { findMany: vi.fn() },
    workflows: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    tags: { findMany: vi.fn() },
    issue: { findMany: vi.fn() },
    testRuns: { findMany: vi.fn() },
    testRunCases: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

import { getServerSession } from "next-auth";
import { getUserAccessibleProjects } from "~/app/actions/getUserAccessibleProjects";
import { baseDb } from "~/lib/db";
import { computeRepositoryCaseFacetCounts } from "~/lib/repositoryCaseFacetCounts";

import { POST } from "./route";

const mockedDb = baseDb as unknown as {
  projects: { findUnique: ReturnType<typeof vi.fn> };
  repositoryCases: {
    groupBy: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
  };
  templates: { findMany: ReturnType<typeof vi.fn> };
  workflows: { findMany: ReturnType<typeof vi.fn> };
  user: { findMany: ReturnType<typeof vi.fn> };
  testRuns: { findMany: ReturnType<typeof vi.fn> };
  testRunCases: { findMany: ReturnType<typeof vi.fn> };
  $queryRaw: ReturnType<typeof vi.fn>;
};

const ENGINE_RESULT = {
  templates: [{ id: 1, name: "T", count: 3 }],
  totalCount: 3,
};

function makeRequest(body: unknown): Request {
  return { json: async () => body } as unknown as Request;
}

beforeEach(() => {
  vi.clearAllMocks();
  (getServerSession as ReturnType<typeof vi.fn>).mockResolvedValue({
    user: { id: "user-1" },
  });
  (getUserAccessibleProjects as ReturnType<typeof vi.fn>).mockResolvedValue([
    { projectId: 42 },
  ]);
  (
    computeRepositoryCaseFacetCounts as ReturnType<typeof vi.fn>
  ).mockResolvedValue(ENGINE_RESULT);

  mockedDb.projects.findUnique.mockResolvedValue({ id: 42 });
  mockedDb.repositoryCases.groupBy.mockResolvedValue([]);
  mockedDb.repositoryCases.count.mockResolvedValue(0);
  mockedDb.repositoryCases.findMany.mockResolvedValue([]);
  mockedDb.templates.findMany.mockResolvedValue([]);
  mockedDb.workflows.findMany.mockResolvedValue([]);
  mockedDb.user.findMany.mockResolvedValue([]);
  mockedDb.testRuns.findMany.mockImplementation(
    async ({ where }: { where: { id: { in: number[] } } }) =>
      where.id.in.map((id) => ({ id }))
  );
  mockedDb.testRunCases.findMany.mockResolvedValue([]);
  mockedDb.$queryRaw.mockResolvedValue([]);
});

describe("view-options route — engine/legacy hard branch", () => {
  it("returns 401 without a session", async () => {
    (getServerSession as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    const response = await POST(makeRequest({ projectId: 42 }));
    expect(response.status).toBe(401);
  });

  it("takes the legacy path when predicates/searchCaseIds are absent", async () => {
    const response = await POST(
      makeRequest({ projectId: 42, templateIds: [1] })
    );
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(computeRepositoryCaseFacetCounts).not.toHaveBeenCalled();
    // Legacy aggregation actually ran (5 groupBys) and produced the legacy
    // response shape with sentinel ids.
    expect(mockedDb.repositoryCases.groupBy).toHaveBeenCalledTimes(5);
    expect(body.templates).toEqual([]);
    expect(body.tags[0]).toEqual({ id: "any", name: "Any Tag", count: 0 });
    expect(body.totalCount).toBe(0);
  });

  it("routes to the engine when predicates are present and ignores legacy filters", async () => {
    const predicates = [
      { dimension: "templates", operator: "in", values: [1] },
    ];
    const response = await POST(
      makeRequest({
        projectId: 42,
        isRunMode: true,
        runIds: [7, 8],
        // Legacy fields must be ignored by the engine branch:
        templateIds: [99],
        stateIds: [98],
        predicates,
      })
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(ENGINE_RESULT);

    expect(computeRepositoryCaseFacetCounts).toHaveBeenCalledTimes(1);
    expect(computeRepositoryCaseFacetCounts).toHaveBeenCalledWith(baseDb, {
      projectId: 42,
      isRunMode: true,
      effectiveRunIds: [7, 8],
      selectedTestCases: undefined,
      predicates,
      searchCaseIds: undefined,
    });
    // Legacy aggregation must NOT run.
    expect(mockedDb.repositoryCases.groupBy).not.toHaveBeenCalled();
    expect(mockedDb.$queryRaw).not.toHaveBeenCalled();
  });

  it("routes to the engine when only searchCaseIds is present, sanitizing ids", async () => {
    const response = await POST(
      makeRequest({
        projectId: 42,
        searchCaseIds: [1, 2.5, "3", null, 4],
      })
    );
    expect(response.status).toBe(200);

    expect(computeRepositoryCaseFacetCounts).toHaveBeenCalledWith(
      baseDb,
      expect.objectContaining({
        predicates: undefined,
        searchCaseIds: [1, 4],
      })
    );
    expect(mockedDb.repositoryCases.groupBy).not.toHaveBeenCalled();
  });

  it("an empty predicates array still selects the engine path", async () => {
    await POST(makeRequest({ projectId: 42, predicates: [] }));
    expect(computeRepositoryCaseFacetCounts).toHaveBeenCalledWith(
      baseDb,
      expect.objectContaining({ predicates: [] })
    );
    expect(mockedDb.repositoryCases.groupBy).not.toHaveBeenCalled();
  });
});

describe("view-options route — runs of other projects", () => {
  const runCaseReads = () =>
    mockedDb.testRunCases.findMany.mock.calls.map(
      (call) => (call[0] as { where: unknown }).where
    );

  it("asks which of the requested runs belong to the checked project", async () => {
    await POST(
      makeRequest({ projectId: 42, isRunMode: true, runIds: [7, 8, 9] })
    );

    expect(mockedDb.testRuns.findMany).toHaveBeenCalledTimes(1);
    expect(mockedDb.testRuns.findMany).toHaveBeenCalledWith({
      where: { id: { in: [7, 8, 9] }, projectId: 42 },
      select: { id: true },
    });
  });

  it("reads run cases only from the requested runs that are in the project", async () => {
    mockedDb.testRuns.findMany.mockResolvedValue([{ id: 7 }, { id: 9 }]);

    const response = await POST(
      makeRequest({ projectId: 42, isRunMode: true, runIds: [7, 8, 9] })
    );

    expect(response.status).toBe(200);
    expect(runCaseReads()).toEqual([
      { testRunId: { in: [7, 9] }, isDeleted: false },
      { testRunId: { in: [7, 9] }, isDeleted: false },
    ]);
  });

  it("reads no run case and returns no run options when no requested run is in the project", async () => {
    mockedDb.testRuns.findMany.mockResolvedValue([]);

    const response = await POST(
      makeRequest({ projectId: 42, isRunMode: true, runId: 7 })
    );

    expect(response.status).toBe(200);
    expect(mockedDb.testRuns.findMany).toHaveBeenCalledWith({
      where: { id: { in: [7] }, projectId: 42 },
      select: { id: true },
    });
    expect(mockedDb.testRunCases.findMany).not.toHaveBeenCalled();
    expect((await response.json()).testRunOptions).toBeNull();
  });

  it("hands the engine only the requested runs that are in the project", async () => {
    mockedDb.testRuns.findMany.mockResolvedValue([{ id: 7 }]);

    await POST(
      makeRequest({
        projectId: 42,
        isRunMode: true,
        runIds: [7, 8],
        predicates: [],
      })
    );

    expect(computeRepositoryCaseFacetCounts).toHaveBeenCalledWith(
      baseDb,
      expect.objectContaining({ isRunMode: true, effectiveRunIds: [7] })
    );
  });

  it("looks up no run when none is requested", async () => {
    await POST(makeRequest({ projectId: 42, isRunMode: true }));

    expect(mockedDb.testRuns.findMany).not.toHaveBeenCalled();
    expect(mockedDb.testRunCases.findMany).not.toHaveBeenCalled();
  });

  it("looks up no run for a project the user cannot open", async () => {
    (getUserAccessibleProjects as ReturnType<typeof vi.fn>).mockResolvedValue(
      []
    );

    const response = await POST(
      makeRequest({ projectId: 42, isRunMode: true, runIds: [7] })
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Access denied" });
    expect(mockedDb.testRuns.findMany).not.toHaveBeenCalled();
    expect(mockedDb.testRunCases.findMany).not.toHaveBeenCalled();
  });
});

describe("view-options route — searchCaseIds sanitization", () => {
  /** The id set actually handed to the engine. */
  const sentSearchIds = () =>
    (
      (computeRepositoryCaseFacetCounts as ReturnType<typeof vi.fn>).mock
        .calls[0][1] as { searchCaseIds?: number[] }
    ).searchCaseIds;

  it("drops negative, zero, non-integer and non-numeric ids", async () => {
    const response = await POST(
      makeRequest({
        projectId: 42,
        searchCaseIds: [
          9,
          -3,
          0,
          1.5,
          Number.MAX_SAFE_INTEGER + 2,
          "7",
          null,
          true,
          4,
        ],
      })
    );

    expect(response.status).toBe(200);
    // NaN/Infinity cannot survive JSON, but MAX_SAFE_INTEGER+2 and the
    // non-numbers can — this is the id scope the counts are drawn from, so
    // nothing unsanitized may reach the engine.
    expect(sentSearchIds()).toEqual([9, 4]);
  });

  it("dedupes while preserving relevance order", async () => {
    await POST(makeRequest({ projectId: 42, searchCaseIds: [5, 3, 5, 1, 3] }));

    expect(sentSearchIds()).toEqual([5, 3, 1]);
  });

  it("caps the id set at the Elasticsearch 10,000-result window", async () => {
    const ids = Array.from({ length: 10_050 }, (_, i) => i + 1);

    await POST(makeRequest({ projectId: 42, searchCaseIds: ids }));

    const sent = sentSearchIds()!;
    expect(sent).toHaveLength(10_000);
    expect(sent[0]).toBe(1);
    expect(sent[9999]).toBe(10_000);
  });

  it("rejects a non-array searchCaseIds with 400 instead of ignoring it", async () => {
    // Ignoring the field would widen the counts to the whole project while the
    // table still shows a search result — the two must never disagree.
    const response = await POST(
      makeRequest({ projectId: 42, searchCaseIds: "1,2,3" })
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid searchCaseIds" });
    expect(computeRepositoryCaseFacetCounts).not.toHaveBeenCalled();
    expect(mockedDb.repositoryCases.groupBy).not.toHaveBeenCalled();
  });

  it("passes a present-but-empty set through as an empty set", async () => {
    await POST(makeRequest({ projectId: 42, searchCaseIds: [] }));

    expect(sentSearchIds()).toEqual([]);
  });

  it("passes undefined when the field is absent — no search at all", async () => {
    await POST(makeRequest({ projectId: 42, predicates: [] }));

    expect(sentSearchIds()).toBeUndefined();
  });

  it("sanitizes an all-junk set to empty rather than to no search", async () => {
    await POST(makeRequest({ projectId: 42, searchCaseIds: [-1, 0, 2.5] }));

    // Zero matches, NOT "search filter absent".
    expect(sentSearchIds()).toEqual([]);
  });
});
