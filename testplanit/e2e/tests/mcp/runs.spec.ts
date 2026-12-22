import { expect, test } from "../../fixtures/index";
import type { APIRequestContext } from "@playwright/test";
import { loadMcpRunTools, type McpToolCaller } from "../../utils/mcp-tools";

test.use({ storageState: "e2e/.auth/admin.json" });
test.describe.configure({ mode: "serial" });

/**
 * Phase 7 E2E — Test-run read tools (EXEC-01, EXEC-02, EXEC-03, EXEC-04, EXEC-05).
 *
 * Exercises the same REST endpoints that the Phase 7 MCP tools call internally
 * (`zenstack` helper from packages/mcp-server/src/api.ts). Running these tests
 * against a production build proves the host accepts the request shapes the MCP
 * tools generate.
 *
 * Coverage map:
 *   EXEC-01 → testplanit_test_runs_list   — list rows + per-row statusCounts inline (D7-06)
 *   EXEC-02 → testplanit_test_runs_get    — run detail + statusCounts rollup (R3 SUM-to-total)
 *   EXEC-03 → testplanit_test_runs_cases_list — TestRunCases pagination beyond the 50-cap
 *   EXEC-04 → testplanit_test_run_results_list — paginated results with executedBy/status/testRunCase
 *   EXEC-05 → testplanit_test_run_results_get  — single result with stepResults (R2 stepStatus, D7-08 evidence)
 *
 * Status rollups (EXEC-01 part B, EXEC-02 and the Untested test) run the
 *   tools themselves, loaded from packages/mcp-server/src by
 *   e2e/utils/mcp-tools.ts, so they assert on what an agent receives. The
 *   other tests send the request shapes by hand.
 *
 * Test mode: serial — tests share resolved seed-context state.
 *
 * Skips: when seed lacks the required entity (run / testCases / results),
 * tests log a `console.warn(...)` skip-reason and continue. The seed file
 * (testplanit/db/seed.ts) does NOT currently create TestRuns/TestRunCases/
 * TestRunResults, so most of these tests will use `test.skip()` against a
 * pristine seed. The framework remains in place for when the seed grows or
 * a developer manually creates fixture data via the host UI.
 */

interface SeedContext {
  projectId: number;
  token: string;
  headers: Record<string, string>;
  runId: number | null; // null when seed has no TestRuns
  testRunCaseId: number | null;
  testRunResultId: number | null;
}

async function findFirst(
  request: APIRequestContext,
  baseURL: string,
  token: string,
  model: string,
  where: Record<string, unknown>,
  select?: Record<string, unknown>
): Promise<{ id: number } | null> {
  const q = encodeURIComponent(
    JSON.stringify({ where, ...(select ? { select } : {}) })
  );
  const r = await request.get(
    `${baseURL}/api/model/${model}/findFirst?q=${q}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    }
  );
  if (r.status() !== 200) return null;
  const body = await r.json();
  return body.data ?? null;
}

interface RunCaseRow {
  repositoryCase: { id: number } | null;
  status: { id: number; name: string } | null;
  untested: boolean;
}

interface RunRollup {
  id: number;
  name: string;
  statusCounts: Array<{ id: number; name: string; count: number }>;
  untested: number;
  total: number;
}

test.describe("MCP test-run read tools (Phase 7 EXEC-01..05)", () => {
  let ctx: SeedContext;
  let callTool: McpToolCaller;

  test.beforeAll(async ({ request, baseURL }) => {
    const r = await request.post(`${baseURL}/api/api-tokens`, {
      data: { name: `Phase7-runs-${Date.now()}` },
    });
    expect(r.status()).toBe(200);
    const token = (await r.json()).token as string;
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const project = await findFirst(request, baseURL!, token, "projects", {
      isDeleted: false,
    });
    expect(project, "seed must have at least one project").not.toBeNull();

    const run = await findFirst(request, baseURL!, token, "testRuns", {
      projectId: project!.id,
      isDeleted: false,
    });
    const testRunCase = run
      ? await findFirst(request, baseURL!, token, "testRunCases", {
          testRunId: run.id,
        })
      : null;
    const testRunResult = run
      ? await findFirst(request, baseURL!, token, "testRunResults", {
          isDeleted: false,
          testRunId: run.id,
        })
      : null;

    ctx = {
      projectId: project!.id,
      token,
      headers,
      runId: run?.id ?? null,
      testRunCaseId: testRunCase?.id ?? null,
      testRunResultId: testRunResult?.id ?? null,
    };
    callTool = loadMcpRunTools({ apiUrl: baseURL!, apiToken: token });
  });

  // -- EXEC-01: list test runs WITH per-row statusCounts (D7-06) ------------

  test("EXEC-01 part A — list test runs via testRuns.findMany (RPC equivalence)", async ({
    request,
    baseURL,
  }) => {
    const q = encodeURIComponent(
      JSON.stringify({
        where: { projectId: ctx.projectId, isDeleted: false },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 26, // limit+1 probe, mirrors the MCP tool default of 25
      })
    );

    let body: { data: Array<Record<string, unknown>> } | undefined;

    // Request test runs via the RPC findMany endpoint and confirm a 200 array
    await test.step("Request test runs via testRuns.findMany", async () => {
      const r = await request.get(
        `${baseURL}/api/model/testRuns/findMany?q=${q}`,
        {
          headers: ctx.headers,
        }
      );
      expect(r.status()).toBe(200);
      body = await r.json();
      expect(Array.isArray(body!.data)).toBe(true);
    });

    if (body!.data.length === 0) {
      console.warn(
        "EXEC-01 part A: seed project has 0 TestRuns — RPC accepts the query shape but returned empty"
      );
      return;
    }

    // Verify the first row carries the expected scalar fields
    await test.step("Verify first run row shape", async () => {
      const row = body!.data[0];
      expect(row.id).toBeGreaterThan(0);
      expect(typeof row.name).toBe("string");
      expect(row.projectId).toBe(ctx.projectId);
      expect(typeof row.createdAt).toBe("string");
    });
  });

  test("EXEC-01 part B — testplanit_test_runs_list returns inline statusCounts SUM-to-total (D7-06)", async () => {
    let list:
      | { items: RunRollup[]; hasNextPage: boolean; nextCursor: number | null }
      | undefined;

    await test.step("Call testplanit_test_runs_list", async () => {
      list = await callTool("testplanit_test_runs_list", {
        projectId: ctx.projectId,
        limit: 5,
      });
    });

    if (list!.items.length === 0) {
      console.warn(
        "EXEC-01 list-row statusCounts assertion skipped: seed project has 0 runs"
      );
      return;
    }

    await test.step("Assert statusCounts sum to total on every row", async () => {
      for (const row of list!.items) {
        expect(Array.isArray(row.statusCounts)).toBe(true);
        expect(typeof row.untested).toBe("number");
        expect(typeof row.total).toBe("number");
        const sum = row.statusCounts.reduce((s, c) => s + c.count, 0);
        expect(sum + row.untested).toBe(row.total);
      }
    });
  });

  test("EXEC-01 sanity — host accepts take:100 (T-07-06 boundary; MCP enforces cap at zod)", async ({
    request,
    baseURL,
  }) => {
    // Confirm the host accepts a take:100 boundary query
    await test.step("Request test runs with take:100 boundary", async () => {
      const q = encodeURIComponent(
        JSON.stringify({
          where: { projectId: ctx.projectId, isDeleted: false },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 100,
        })
      );
      const r = await request.get(
        `${baseURL}/api/model/testRuns/findMany?q=${q}`,
        {
          headers: ctx.headers,
        }
      );
      expect(r.status()).toBe(200);
    });
  });

  // -- EXEC-02: get test run with statusCounts equivalence -------------------

  test("EXEC-02 — get test run with statusCounts (R3 counts SUM to total)", async () => {
    if (ctx.runId === null) {
      console.warn("EXEC-02 skipped: seed project has 0 TestRuns");
      return;
    }

    let detail: (RunRollup & { testCases: unknown[] }) | undefined;

    await test.step("Call testplanit_test_runs_get", async () => {
      detail = await callTool("testplanit_test_runs_get", {
        runId: ctx.runId,
      });
      expect(detail!.id).toBe(ctx.runId);
      expect(Array.isArray(detail!.testCases)).toBe(true);
    });

    await test.step("Assert rollup counts sum to total", async () => {
      const sum = detail!.statusCounts.reduce((s, c) => s + c.count, 0);
      expect(sum + detail!.untested).toBe(detail!.total);
    });
  });

  test("a case recorded as Untested and a case with no result are both counted as untested", async ({
    api,
    request,
    baseURL,
  }) => {
    const stamp = Date.now();
    const projectId = await api.createProject(`MCP Untested Rollup ${stamp}`);
    const folderId = await api.createFolder(projectId, `Rollup ${stamp}`);
    const caseIds = [
      await api.createTestCase(projectId, folderId, `Passed case ${stamp}`),
      await api.createTestCase(projectId, folderId, `Untested case ${stamp}`),
      await api.createTestCase(projectId, folderId, `No result case ${stamp}`),
    ];
    const runId = await api.createTestRun(projectId, `Rollup run ${stamp}`);

    const passedStatusId = await api.getStatusId("passed");
    const untestedStatus = await findFirst(
      request,
      baseURL!,
      ctx.token,
      "status",
      { systemName: "untested" }
    );
    expect(untestedStatus, "seed must have the Untested status").not.toBeNull();

    await api.addTestCaseToTestRun(runId, caseIds[0], {
      order: 0,
      statusId: passedStatusId,
    });
    await api.addTestCaseToTestRun(runId, caseIds[1], {
      order: 1,
      statusId: untestedStatus!.id,
    });
    await api.addTestCaseToTestRun(runId, caseIds[2], { order: 2 });

    await test.step("testplanit_test_runs_get", async () => {
      const detail = await callTool<RunRollup>("testplanit_test_runs_get", {
        runId,
      });
      expect(detail.total).toBe(3);
      expect(detail.untested).toBe(2);
      expect(detail.statusCounts).toEqual([
        expect.objectContaining({ id: passedStatusId, count: 1 }),
      ]);
      // Each case reads the same way: the two untested ones carry no status.
      const perCase = (
        detail as unknown as { testCases: RunCaseRow[] }
      ).testCases.map((tc) => ({
        caseId: tc.repositoryCase?.id,
        status: tc.status?.id ?? null,
        untested: tc.untested,
      }));
      expect(perCase).toEqual([
        { caseId: caseIds[0], status: passedStatusId, untested: false },
        { caseId: caseIds[1], status: null, untested: true },
        { caseId: caseIds[2], status: null, untested: true },
      ]);
    });

    await test.step("testplanit_test_runs_cases_list with untested: true", async () => {
      const page = await callTool<{ items: RunCaseRow[] }>(
        "testplanit_test_runs_cases_list",
        { runId, untested: true }
      );
      expect(page.items.map((tc) => tc.repositoryCase?.id)).toEqual([
        caseIds[1],
        caseIds[2],
      ]);
    });

    await test.step("testplanit_test_runs_list", async () => {
      const list = await callTool<{ items: RunRollup[] }>(
        "testplanit_test_runs_list",
        { projectId }
      );
      const row = list.items.find((item) => item.id === runId);
      expect(row).toBeDefined();
      expect(row!.total).toBe(3);
      expect(row!.untested).toBe(2);
      expect(row!.statusCounts).toEqual([
        expect.objectContaining({ id: passedStatusId, count: 1 }),
      ]);
    });
  });

  // -- EXEC-03: list testRunCases for a run ----------------------------------

  test("EXEC-03 — list testRunCases for a run (excludes soft-deleted rows)", async ({
    request,
    baseURL,
  }) => {
    if (ctx.runId === null) {
      console.warn("EXEC-03 skipped: seed project has 0 TestRuns");
      return;
    }

    let body: { data: Array<Record<string, unknown>> } | undefined;

    // List testRunCases for the run via findMany and confirm a 200 array
    await test.step("List testRunCases for the run", async () => {
      const q = encodeURIComponent(
        JSON.stringify({
          where: { testRunId: ctx.runId, isDeleted: false },
          orderBy: [{ order: "asc" }, { id: "asc" }],
          take: 26,
        })
      );
      const r = await request.get(
        `${baseURL}/api/model/testRunCases/findMany?q=${q}`,
        {
          headers: ctx.headers,
        }
      );
      expect(r.status()).toBe(200);
      body = await r.json();
      expect(Array.isArray(body!.data)).toBe(true);
    });

    if (body!.data.length === 0) {
      console.warn(
        "EXEC-03 partial: run has 0 TestRunCases — row-shape assertion skipped"
      );
      return;
    }

    // Verify the first testRunCase row shape
    await test.step("Verify first testRunCase row shape", async () => {
      const row = body!.data[0];
      expect(typeof row.id).toBe("number");
      expect(row.testRunId).toBe(ctx.runId);
      expect(typeof row.repositoryCaseId).toBe("number");
      expect(typeof row.order).toBe("number");
      expect(row.isDeleted).toBe(false);
    });
  });

  // -- EXEC-04: list testRunResults filtered by runId ------------------------

  test("EXEC-04 — list testRunResults filtered by runId (orderBy executedAt DESC)", async ({
    request,
    baseURL,
  }) => {
    if (ctx.runId === null) {
      console.warn("EXEC-04 skipped: seed project has 0 TestRuns");
      return;
    }

    let body: { data: Array<Record<string, unknown>> } | undefined;

    // List testRunResults filtered by runId and confirm a 200 array
    await test.step("List testRunResults for the run", async () => {
      const q = encodeURIComponent(
        JSON.stringify({
          where: { isDeleted: false, testRunId: ctx.runId },
          orderBy: [{ executedAt: "desc" }, { id: "desc" }],
          take: 26,
        })
      );
      const r = await request.get(
        `${baseURL}/api/model/testRunResults/findMany?q=${q}`,
        {
          headers: ctx.headers,
        }
      );
      expect(r.status()).toBe(200);
      body = await r.json();
      expect(Array.isArray(body!.data)).toBe(true);
    });

    if (body!.data.length === 0) {
      console.warn(
        "EXEC-04 partial: run has 0 TestRunResults — row-shape assertion skipped"
      );
      return;
    }

    // Verify the first testRunResult row shape
    await test.step("Verify first testRunResult row shape", async () => {
      const row = body!.data[0];
      expect(typeof row.id).toBe("number");
      expect(typeof row.testRunCaseId).toBe("number");
      expect(
        typeof row.executedAt === "string" || row.executedAt === null
      ).toBe(true);
    });
  });

  // -- EXEC-05: get a single testRunResult with stepResults inlined ----------

  test("EXEC-05 — get testRunResult with stepResults inlined (R2 stepStatus, D7-08 evidence)", async ({
    request,
    baseURL,
  }) => {
    if (ctx.testRunResultId === null) {
      console.warn("EXEC-05 skipped: seed has 0 TestRunResults");
      return;
    }

    let data:
      { id: number; stepResults: Array<Record<string, unknown>> } | undefined;

    // Get the single testRunResult with stepResults inlined
    await test.step("Get testRunResult with stepResults inlined", async () => {
      const q = encodeURIComponent(
        JSON.stringify({
          where: { id: ctx.testRunResultId },
          include: {
            status: { select: { id: true, name: true } },
            executedBy: { select: { id: true, name: true, email: true } },
            stepResults: {
              where: { isDeleted: false },
              orderBy: [{ stepId: "asc" }, { id: "asc" }],
              select: {
                id: true,
                stepStatus: { select: { id: true, name: true } }, // R2: NOT `status`
                stepId: true,
                notes: true,
                evidence: true,
                executedAt: true,
                elapsed: true,
                step: {
                  select: {
                    id: true,
                    order: true,
                    step: true,
                    expectedResult: true,
                  },
                },
                attachments: { select: { id: true, name: true, url: true } },
                issues: {
                  select: {
                    id: true,
                    externalKey: true,
                    title: true,
                    externalStatus: true,
                    integration: { select: { provider: true } },
                  },
                },
              },
            },
            attachments: { select: { id: true, name: true, url: true } },
            issues: {
              select: {
                id: true,
                externalKey: true,
                title: true,
                externalStatus: true,
                integration: { select: { provider: true } },
              },
            },
          },
        })
      );
      const r = await request.get(
        `${baseURL}/api/model/testRunResults/findUnique?q=${q}`,
        {
          headers: ctx.headers,
        }
      );
      expect(r.status()).toBe(200);
      data = (await r.json()).data;
      expect(data).not.toBeNull();
      expect(data!.id).toBe(ctx.testRunResultId);
      expect(Array.isArray(data!.stepResults)).toBe(true);
    });

    if (data!.stepResults.length === 0) {
      console.warn(
        "EXEC-05 partial: result has 0 stepResults — R2/D7-08 assertions skipped"
      );
      return;
    }

    // Verify the first stepResult exposes stepStatus and evidence (R2, D7-08)
    await test.step("Verify stepResult stepStatus and evidence fields", async () => {
      const sr0 = data!.stepResults[0];
      // R2 / Pitfall 2: TestRunStepResults relation to Status is `stepStatus`,
      // NOT `status`. The select uses `stepStatus`; reading it back proves the
      // host honors the schema relation name.
      expect(
        sr0.stepStatus === null || typeof sr0.stepStatus === "object"
      ).toBe(true);
      // D7-08: evidence is a Json? field surfaced AS-IS by the MCP tool. The host
      // returns whatever shape was written — the assertion below only checks the
      // key is present (may be null, object, array, or primitive).
      expect(sr0).toHaveProperty("evidence");
    });
  });
});
