// Live-DB proof of how the audit trigger treats imported results
// (JUnitTestSuite / JUnitTestResult, scripts/trigger-registry.ts).
//
//  1. THE IMPORT ITSELF WRITES NO ROW. An import inserts one row per result
//     and is audited as a single event by its route, so the trigger does not
//     fire on INSERT.
//  2. A LATER CHANGE OR DELETE IS CAPTURED, with before and after values:
//     that is evidence being altered.
//  3. MACHINE-WRITTEN COLUMNS PRODUCE NO ROW: a reporter's suite totals and
//     the triage worker's signature link are denylisted, so those writes diff
//     to `{}` and the trigger drops them.
//
// Run via (never against the default .env DATABASE_URL, which resolves to
// `ew`):
//   DATABASE_URL="<scratch tpi_* url>" RUN_DB_INTEGRATION=1 pnpm exec vitest \
//     run __tests__/integration/imported-result-audit.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pollDataChangeLogsOnce } from "~/lib/audit/correlation";
import { createRawDbClient } from "~/lib/rawDbClient";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const STAMP = `ira-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

type ChangeLogRow = {
  op: string;
  changed_cols: Record<string, { old: unknown; new: unknown }> | null;
};

describeIntegration("imported result audit (live DB)", () => {
  let adminUserId: string;
  let projectId: number;
  let caseId: number;
  let runId: number;
  let suiteId: number;
  let resultId: number;

  const changeLogRows = (table: string, pk: number) =>
    db.$queryRaw<ChangeLogRow[]>`
      SELECT op, changed_cols
        FROM "DataChangeLog"
       WHERE "table" = ${table} AND pk = ${String(pk)}
       ORDER BY id ASC
    `;

  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (!dbName.startsWith("tpi_")) {
      throw new Error(
        `refusing to run against database "${dbName}" — this suite only runs against a tpi_* scratch DB, never \`ew\``
      );
    }

    // Both triggers must be attached, and neither on INSERT, or the
    // assertions below would pass vacuously or for the wrong reason.
    const attached = await db.$queryRaw<
      Array<{ trigger_name: string; event_manipulation: string }>
    >`
      SELECT trigger_name, event_manipulation
        FROM information_schema.triggers
       WHERE trigger_name IN ('tpl_audit_junittestsuite', 'tpl_audit_junittestresult')
    `;
    for (const name of [
      "tpl_audit_junittestsuite",
      "tpl_audit_junittestresult",
    ]) {
      const events = attached
        .filter((row) => row.trigger_name === name)
        .map((row) => row.event_manipulation)
        .sort();
      if (events.join(",") !== "DELETE,UPDATE") {
        throw new Error(
          `Test prerequisite: ${name} must fire on UPDATE and DELETE only (found: ${events.join(",") || "not attached"}) — run scripts/apply-triggers.ts against this database`
        );
      }
    }

    const role = await db.roles.findFirst({
      where: { isDefault: true, isDeleted: false },
    });
    if (!role) throw new Error("Test prerequisite: no default role row");
    const template = await db.templates.findFirst({
      where: { isDeleted: false },
    });
    const state = await db.workflows.findFirst({
      where: { scope: "CASES", isDeleted: false },
    });
    const runState = await db.workflows.findFirst({
      where: { scope: "RUNS", isDeleted: false },
    });
    if (!template || !state || !runState) {
      throw new Error("Test prerequisite: seeded template and workflows");
    }

    const admin = await db.user.create({
      data: {
        email: `${STAMP}-admin@example.com`,
        name: `Imported Result Audit ${STAMP}`,
        authMethod: "INTERNAL",
        access: "ADMIN",
        accessSource: "MANUAL",
        roleId: role.id,
        password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
      },
      select: { id: true },
    });
    adminUserId = admin.id;

    const project = await db.projects.create({
      data: { name: `${STAMP}-project`, createdBy: adminUserId },
      select: { id: true },
    });
    projectId = project.id;

    const repository = await db.repositories.create({
      data: { projectId },
      select: { id: true },
    });
    const folder = await db.repositoryFolders.create({
      data: {
        projectId,
        repositoryId: repository.id,
        name: `${STAMP}-folder`,
        creatorId: adminUserId,
      },
      select: { id: true },
    });
    const repositoryCase = await db.repositoryCases.create({
      data: {
        projectId,
        repositoryId: repository.id,
        folderId: folder.id,
        templateId: template.id,
        stateId: state.id,
        name: `${STAMP}-case`,
        source: "JUNIT",
        automated: true,
        creatorId: adminUserId,
      },
      select: { id: true },
    });
    caseId = repositoryCase.id;

    const run = await db.testRuns.create({
      data: {
        projectId,
        name: `${STAMP}-run`,
        stateId: runState.id,
        testRunType: "JUNIT",
        createdById: adminUserId,
      },
      select: { id: true },
    });
    runId = run.id;

    const suite = await db.jUnitTestSuite.create({
      data: {
        name: `${STAMP}-suite`,
        testRunId: runId,
        createdById: adminUserId,
      },
      select: { id: true },
    });
    suiteId = suite.id;

    const result = await db.jUnitTestResult.create({
      data: {
        type: "FAILURE",
        message: "expected 200, got 500",
        repositoryCaseId: caseId,
        testSuiteId: suiteId,
        createdById: adminUserId,
      },
      select: { id: true },
    });
    resultId = result.id;
  });

  afterAll(async () => {
    // DataChangeLog rows stay: the append-only triggers reject deleting
    // unprocessed rows. The project cascade removes the fixture rows.
    if (projectId) await db.projects.deleteMany({ where: { id: projectId } });
    if (adminUserId) await db.user.deleteMany({ where: { id: adminUserId } });
    await db.$disconnect();
  });

  it("writes no row for the imported suite and result themselves", async () => {
    expect(await changeLogRows("JUnitTestSuite", suiteId)).toHaveLength(0);
    expect(await changeLogRows("JUnitTestResult", resultId)).toHaveLength(0);
  });

  it("writes no row for a reporter's suite totals", async () => {
    await db.jUnitTestSuite.update({
      where: { id: suiteId },
      data: { tests: 12, failures: 1, errors: 0, skipped: 2, time: 3.5 },
    });
    const suite = await db.jUnitTestSuite.findUniqueOrThrow({
      where: { id: suiteId },
      select: { tests: true },
    });
    expect(suite.tests).toBe(12);
    expect(await changeLogRows("JUnitTestSuite", suiteId)).toHaveLength(0);
  });

  it("captures a change to an imported result with before and after values", async () => {
    await db.jUnitTestResult.update({
      where: { id: resultId },
      data: { type: "PASSED", message: null },
    });

    const rows = await changeLogRows("JUnitTestResult", resultId);
    expect(rows).toHaveLength(1);
    expect(rows[0].op).toBe("U");
    expect(rows[0].changed_cols?.type).toEqual({
      old: "FAILURE",
      new: "PASSED",
    });
    expect(rows[0].changed_cols?.message).toEqual({
      old: "expected 200, got 500",
      new: null,
    });
    // The suite id travels with every update so the change can be rolled up
    // to its run.
    expect(rows[0].changed_cols?.testSuiteId).toBeDefined();
  });

  it("captures a renamed suite", async () => {
    await db.jUnitTestSuite.update({
      where: { id: suiteId },
      data: { name: `${STAMP}-suite-renamed` },
    });
    const rows = await changeLogRows("JUnitTestSuite", suiteId);
    expect(rows).toHaveLength(1);
    expect(rows[0].op).toBe("U");
    expect(rows[0].changed_cols?.name).toEqual({
      old: `${STAMP}-suite`,
      new: `${STAMP}-suite-renamed`,
    });
  });

  it("captures the delete of an imported result", async () => {
    await db.jUnitTestResult.delete({ where: { id: resultId } });

    const rows = await changeLogRows("JUnitTestResult", resultId);
    expect(rows.map((row) => row.op)).toEqual(["U", "D"]);
    expect(JSON.stringify(rows[1].changed_cols)).toContain("PASSED");
  });

  // Purging a run removes every result it ever had through the foreign-key
  // cascade. Those rows are not altered evidence, and a row each (with the
  // full old values) would dwarf the data being purged.
  it("writes no row for results removed by a cascade from their suite", async () => {
    const suite = await db.jUnitTestSuite.create({
      data: {
        name: `${STAMP}-cascade-suite`,
        testRunId: runId,
        createdById: adminUserId,
      },
      select: { id: true },
    });
    const cascaded = await db.jUnitTestResult.create({
      data: {
        type: "PASSED",
        repositoryCaseId: caseId,
        testSuiteId: suite.id,
        createdById: adminUserId,
      },
      select: { id: true },
    });

    await db.jUnitTestSuite.delete({ where: { id: suite.id } });

    expect(
      await db.jUnitTestResult.findUnique({ where: { id: cascaded.id } })
    ).toBeNull();
    expect(await changeLogRows("JUnitTestResult", cascaded.id)).toHaveLength(0);
    // The statement that caused it is on record.
    const suiteRows = await changeLogRows("JUnitTestSuite", suite.id);
    expect(suiteRows.map((row) => row.op)).toEqual(["D"]);
  });

  it("files the captured changes in the audit log under the run", async () => {
    // Drain the whole queue: the seed and the other suites on this scratch
    // database leave unprocessed rows ahead of this fixture's.
    for (let pass = 0; pass < 200; pass++) {
      const { processed } = await pollDataChangeLogsOnce(db);
      if (processed === 0) break;
    }

    const entries = await db.auditLog.findMany({
      where: {
        entityType: "TestRuns",
        entityId: String(runId),
        sourceTable: { in: ["JUnitTestResult", "JUnitTestSuite"] },
      },
      select: { action: true, sourceTable: true, entityName: true },
    });

    // The result update and delete, the suite rename and the delete of the
    // second suite, each attributed to the run. A result reaches its run
    // through its suite.
    expect(
      entries.map((entry) => `${entry.sourceTable} ${entry.action}`).sort()
    ).toEqual([
      "JUnitTestResult DELETE",
      "JUnitTestResult UPDATE",
      "JUnitTestSuite DELETE",
      "JUnitTestSuite UPDATE",
    ]);
  });
});
