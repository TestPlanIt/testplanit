// Live-DB proof for the case importer's `testRuns` column.
//
// Deleting a TestRunCases row takes its results, iterations and dataset
// snapshot with it (`onDelete: Cascade`), so an import that updates a case may
// only ever add the case to runs. The file here is the app's own export of the
// case, posted to the real import route: what comes back has to be what was
// there, plus the case in the runs the file names and it was not in.
//
// Every scenario runs for an administrator and for a project member, because
// the access rules allow the two different writes on TestRunCases.
//
// Run via (never against the default .env DATABASE_URL):
//   cd testplanit && DATABASE_URL=<scratch tpi_* URL> RUN_DB_INTEGRATION=1 \
//     pnpm exec vitest run __tests__/integration/import-case-test-runs.integration.test.ts

import { NextRequest } from "next/server";
import Papa from "papaparse";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { WorkflowScope } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const sessionRef: {
  current: {
    user: { id: string; access: string; name: string; email: string };
  } | null;
} = { current: null };

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => sessionRef.current),
}));
vi.mock("~/server/auth", () => ({
  authOptions: {},
  getServerAuthSession: vi.fn(async () => sessionRef.current),
}));
vi.mock("~/services/repositoryCaseSync", () => ({
  syncRepositoryCaseToElasticsearch: vi.fn(async () => true),
}));
vi.mock("~/services/elasticsearchService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/services/elasticsearchService")>()),
  getElasticsearchClient: vi.fn(() => null),
}));

import { fetchAllCasesForExport } from "~/app/actions/exportActions";
import { POST } from "~/app/api/repository/import/route";

const db = createRawDbClient();
const STAMP = `imprun-${Date.now()}`;

type Caller = "admin" | "member";

describeIntegration("case import, test runs column (live DB)", () => {
  let projectId: number;
  let repositoryId: number;
  let folderId: number;
  let templateId: number;
  let caseStateId: number;
  let runStateId: number;
  let statusId: number;
  let roleId: number;
  const users = {} as Record<
    Caller,
    { id: string; access: string; name: string; email: string }
  >;

  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (!dbName.startsWith("tpi_")) {
      throw new Error(
        `refusing to run against database "${dbName}" — this suite hard-deletes fixtures and only runs against a tpi_* scratch DB`
      );
    }

    const template = await db.templates.findFirstOrThrow({
      where: { isDeleted: false },
    });
    templateId = template.id;
    const caseState = await db.workflows.findFirstOrThrow({
      where: {
        scope: WorkflowScope.CASES,
        isDeleted: false,
        isEnabled: true,
        isDefault: true,
      },
    });
    caseStateId = caseState.id;
    runStateId = (
      await db.workflows.findFirstOrThrow({
        where: { scope: WorkflowScope.RUNS, isDeleted: false },
      })
    ).id;
    statusId = (
      await db.status.findFirstOrThrow({
        where: { isDeleted: false, isSuccess: true },
      })
    ).id;

    const role = await db.roles.create({
      data: {
        name: `${STAMP}-role`,
        rolePermissions: {
          create: (
            ["TestCaseRepository", "TestRuns", "TestRunResults"] as const
          ).map((area) => ({ area, canAddEdit: true, canDelete: true })),
        },
      },
    });
    roleId = role.id;

    for (const caller of ["admin", "member"] as const) {
      const access = caller === "admin" ? "ADMIN" : "USER";
      const name = `${STAMP} ${caller}`;
      const email = `${STAMP}-${caller}@example.com`;
      const user = await db.user.create({
        data: {
          email,
          name,
          authMethod: "INTERNAL",
          access,
          accessSource: "MANUAL",
          roleId,
          password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
        },
      });
      users[caller] = { id: user.id, access, name, email };
    }

    projectId = (
      await db.projects.create({
        data: { name: `${STAMP}-project`, createdBy: users.admin.id },
      })
    ).id;
    await db.userProjectPermission.create({
      data: {
        userId: users.member.id,
        projectId,
        accessType: "SPECIFIC_ROLE",
        roleId,
      },
    });
    await db.projectWorkflowAssignment.create({
      data: { projectId, workflowId: caseStateId },
    });
    await db.templateProjectAssignment.create({
      data: { projectId, templateId },
    });
    repositoryId = (await db.repositories.create({ data: { projectId } })).id;
    folderId = (
      await db.repositoryFolders.create({
        data: {
          projectId,
          repositoryId,
          name: `${STAMP}-folder`,
          creatorId: users.admin.id,
        },
      })
    ).id;
  });

  afterAll(async () => {
    await db.testRuns.deleteMany({ where: { projectId } });
    await db.repositoryCases.deleteMany({ where: { projectId } });
    await db.repositoryFolders.deleteMany({ where: { projectId } });
    await db.repositories.deleteMany({ where: { projectId } });
    await db.projects.deleteMany({ where: { id: projectId } });
    await db.user.deleteMany({
      where: { id: { in: Object.values(users).map((user) => user.id) } },
    });
    await db.rolePermission.deleteMany({ where: { roleId } });
    await db.roles.deleteMany({ where: { id: roleId } });
    await db.$disconnect();
  });

  async function createCase(name: string) {
    return (
      await db.repositoryCases.create({
        data: {
          projectId,
          repositoryId,
          folderId,
          templateId,
          stateId: caseStateId,
          name,
          creatorId: users.admin.id,
        },
      })
    ).id;
  }

  /** One `username` parameter, and a row for each value. */
  async function addDataset(caseId: number, usernames: string[]) {
    await db.repositoryCases.update({
      where: { id: caseId },
      data: { hasParameters: true },
    });
    await db.testCaseParameter.create({
      data: { testCaseId: caseId, name: "username", type: "STRING", order: 0 },
    });
    const dataSet = await db.dataSet.create({
      data: {
        name: `${STAMP}-dataset-${caseId}`,
        ownerCaseId: caseId,
        projectId,
        createdById: users.admin.id,
      },
    });
    await db.dataSetRow.createMany({
      data: usernames.map((username, rowIndex) => ({
        dataSetId: dataSet.id,
        rowIndex,
        valuesJson: { username },
      })),
    });
  }

  async function createRun(name: string) {
    return (
      await db.testRuns.create({
        data: {
          projectId,
          name,
          stateId: runStateId,
          createdById: users.admin.id,
        },
      })
    ).id;
  }

  /** Puts the case in the run, executed, with one iteration and its snapshot. */
  async function execute(caseId: number, testRunId: number) {
    const runCase = await db.testRunCases.create({
      data: {
        testRunId,
        repositoryCaseId: caseId,
        order: 7,
        statusId,
        assignedToId: users.admin.id,
        isCompleted: true,
      },
    });
    const snapshot = await db.testRunCaseDataSetSnapshot.create({
      data: {
        testRunCaseId: runCase.id,
        sourceDataSetName: "dataset",
        parametersJson: [],
        rowsJson: [],
      },
    });
    const iteration = await db.testRunCaseIteration.create({
      data: {
        testRunCaseId: runCase.id,
        rowIndex: 0,
        valuesJson: {},
        statusId,
        dataSetSnapshotId: snapshot.id,
      },
    });
    const result = await db.testRunResults.create({
      data: {
        testRunId,
        testRunCaseId: runCase.id,
        iterationId: iteration.id,
        statusId,
        executedById: users.admin.id,
      },
    });
    return {
      runCaseId: runCase.id,
      snapshotId: snapshot.id,
      iterationId: iteration.id,
      resultId: result.id,
    };
  }

  /** What the database holds for the case in the run. */
  async function readRunCase(caseId: number, testRunId: number) {
    const row = await db.testRunCases.findFirst({
      where: { repositoryCaseId: caseId, testRunId },
      include: { results: true, iterations: true, dataSetSnapshot: true },
    });
    if (!row) return null;
    return {
      id: row.id,
      isDeleted: row.isDeleted,
      order: row.order,
      statusId: row.statusId,
      assignedToId: row.assignedToId,
      resultIds: row.results.map((result) => result.id),
      iterationIds: row.iterations.map((iteration) => iteration.id),
      snapshotId: row.dataSetSnapshot?.id ?? null,
    };
  }

  const kept = (executed: Awaited<ReturnType<typeof execute>>) => ({
    id: executed.runCaseId,
    isDeleted: false,
    order: 7,
    statusId,
    assignedToId: users.admin.id,
    resultIds: [executed.resultId],
    iterationIds: [executed.iterationId],
    snapshotId: executed.snapshotId,
  });

  /** The `Test Runs` cell an export writes for the case (useExportData.ts). */
  async function exportedRunsCell(caseId: number) {
    const exported = await fetchAllCasesForExport({
      scope: "allFiltered",
      projectId,
      where: { id: caseId },
      orderBy: { id: "asc" },
    });
    expect(exported.success).toBe(true);
    expect(exported.data).toHaveLength(1);
    return exported.data[0].testRunCases
      .map((runCase) => runCase.testRun?.name)
      .filter(Boolean)
      .join(", ");
  }

  async function importCase(row: {
    ID: number | string;
    Name: string;
    "Test Runs": string;
  }) {
    const response = await POST(
      new NextRequest("http://localhost/api/repository/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          file: Papa.unparse([row]),
          delimiter: ",",
          hasHeaders: true,
          encoding: "UTF-8",
          templateId,
          importLocation: "single_folder",
          folderId,
          rowMode: "single",
          fieldMappings: [
            { csvColumn: "ID", templateField: "id" },
            { csvColumn: "Name", templateField: "name" },
            { csvColumn: "Test Runs", templateField: "testRuns" },
          ],
        }),
      })
    );
    const events = (await response.text())
      .split("\n\n")
      .filter(Boolean)
      .map((event) => JSON.parse(event.replace(/^data: /, "")));
    expect(events.at(-1)).toMatchObject({
      complete: true,
      importedCount: 1,
      errors: [],
    });
  }

  describe.each(["admin", "member"] as const)("as %s", (caller) => {
    beforeAll(() => {
      sessionRef.current = { user: users[caller] };
    });

    it("keeps the results in an open run on an unchanged re-import", async () => {
      const name = `${STAMP}-${caller}-open`;
      const caseId = await createCase(name);
      const runId = await createRun(`${name}-run`);
      const executed = await execute(caseId, runId);

      const cell = await exportedRunsCell(caseId);
      expect(cell).toBe(`${name}-run`);
      await importCase({ ID: caseId, Name: name, "Test Runs": cell });

      expect(await readRunCase(caseId, runId)).toEqual(kept(executed));
    });

    it("keeps the results in a completed run and in a locked run", async () => {
      const name = `${STAMP}-${caller}-frozen`;
      const caseId = await createCase(name);
      const completedRunId = await createRun(`${name}-completed`);
      const lockedRunId = await createRun(`${name}-locked`);
      const inCompleted = await execute(caseId, completedRunId);
      const inLocked = await execute(caseId, lockedRunId);
      await db.testRuns.update({
        where: { id: completedRunId },
        data: { isCompleted: true, completedAt: new Date() },
      });
      await db.testRuns.update({
        where: { id: lockedRunId },
        data: { compositionLockedAt: new Date() },
      });

      await importCase({
        ID: caseId,
        Name: name,
        "Test Runs": await exportedRunsCell(caseId),
      });

      expect(await readRunCase(caseId, completedRunId)).toEqual(
        kept(inCompleted)
      );
      expect(await readRunCase(caseId, lockedRunId)).toEqual(kept(inLocked));
    });

    it("leaves runs the file does not name alone and adds the case to a run it names", async () => {
      const name = `${STAMP}-${caller}-unnamed`;
      const caseId = await createCase(name);
      const unnamedRunId = await createRun(`${name}-in`);
      const newRunId = await createRun(`${name}-new`);
      const executed = await execute(caseId, unnamedRunId);

      await importCase({
        ID: caseId,
        Name: name,
        "Test Runs": `${name}-new`,
      });

      expect(await readRunCase(caseId, unnamedRunId)).toEqual(kept(executed));
      expect(await readRunCase(caseId, newRunId)).toMatchObject({
        isDeleted: false,
        resultIds: [],
      });
    });

    it("puts a case that was removed from a named run back in its own row", async () => {
      const name = `${STAMP}-${caller}-removed`;
      const caseId = await createCase(name);
      const runId = await createRun(`${name}-run`);
      const executed = await execute(caseId, runId);
      await db.testRunCases.update({
        where: { id: executed.runCaseId },
        data: { isDeleted: true },
      });
      expect(await exportedRunsCell(caseId)).toBe("");

      await importCase({
        ID: caseId,
        Name: name,
        "Test Runs": `${name}-run`,
      });

      // Untested, like a case added back on the run page
      // (lib/runCaseRestoreReset.ts), and nothing it recorded is gone.
      expect(await readRunCase(caseId, runId)).toEqual({
        ...kept(executed),
        statusId: null,
      });
    });

    it("gives a data-driven case its iterations in a run it is added to", async () => {
      const name = `${STAMP}-${caller}-data`;
      const caseId = await createCase(name);
      await addDataset(caseId, ["alice", "bob"]);
      const newRunId = await createRun(`${name}-new`);
      const removedRunId = await createRun(`${name}-removed`);
      const executed = await execute(caseId, removedRunId);
      await db.testRunCases.update({
        where: { id: executed.runCaseId },
        data: { isDeleted: true },
      });

      await importCase({
        ID: caseId,
        Name: name,
        "Test Runs": `${name}-new, ${name}-removed`,
      });

      const iterations = await db.testRunCaseIteration.findMany({
        where: {
          testRunCase: { repositoryCaseId: caseId, testRunId: newRunId },
        },
        orderBy: { rowIndex: "asc" },
        select: { rowIndex: true, valuesJson: true },
      });
      expect(iterations).toEqual([
        { rowIndex: 0, valuesJson: { username: "alice" } },
        { rowIndex: 1, valuesJson: { username: "bob" } },
      ]);
      // The one it had in the run it was removed from is still the only one.
      expect(await readRunCase(caseId, removedRunId)).toMatchObject({
        isDeleted: false,
        iterationIds: [executed.iterationId],
        resultIds: [executed.resultId],
      });
    });

    it("does not add the case to another run of the same name", async () => {
      // The runs of one configuration group share their name.
      const name = `${STAMP}-${caller}-group`;
      const caseId = await createCase(name);
      const runIds = [
        await createRun(`${name}-run`),
        await createRun(`${name}-run`),
        await createRun(`${name}-run`),
      ];
      const executed = await execute(caseId, runIds[1]);

      await importCase({
        ID: caseId,
        Name: name,
        "Test Runs": await exportedRunsCell(caseId),
      });

      expect(await readRunCase(caseId, runIds[0])).toBeNull();
      expect(await readRunCase(caseId, runIds[1])).toEqual(kept(executed));
      expect(await readRunCase(caseId, runIds[2])).toBeNull();
    });
  });
});
