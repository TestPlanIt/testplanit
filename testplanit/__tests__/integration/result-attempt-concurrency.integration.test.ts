// Attempt numbers of results recorded for one run case at the same moment,
// on a real database. Each transaction reads the attempts already taken and
// writes the next number; only real concurrent transactions show whether two
// of them can take the same one.
//
// Run via (scratch DB only):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/result-attempt-concurrency.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { createRawDbClient } from "~/lib/rawDbClient";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const STAMP = `rac-${Date.now().toString(36)}`;
const CONCURRENT = 5;

describeIntegration("attempt numbers under concurrent submissions", () => {
  let adminUserId: string;
  let projectId: number;
  let repositoryId: number;
  let folderId: number;
  let runId: number;
  let statusId: number;
  let templateId: number;
  let caseStateId: number;
  const caseIds: number[] = [];

  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (dbName !== "tpi_test" && !dbName.startsWith("tpi_")) {
      throw new Error(
        `refusing to run against database "${dbName}" — this suite hard-deletes fixtures and only runs against a tpi_* scratch DB (or tpi_test in CI)`
      );
    }

    const role = await db.roles.findFirst({
      where: { isDefault: true, isDeleted: false },
      select: { id: true },
    });
    const template = await db.templates.findFirst({
      where: { isDeleted: false },
      select: { id: true },
    });
    const caseState = await db.workflows.findFirst({
      where: { scope: "CASES", isDeleted: false, isEnabled: true },
      select: { id: true },
    });
    const runState = await db.workflows.findFirst({
      where: { scope: "RUNS", isDeleted: false, isEnabled: true },
      select: { id: true },
    });
    const status = await db.status.findFirst({
      where: { isDeleted: false, isSuccess: true },
      select: { id: true },
    });
    if (!role || !template || !caseState || !runState || !status) {
      throw new Error(
        "Test prerequisite: a default role, a template, CASES and RUNS workflows and a passing status"
      );
    }
    statusId = status.id;
    templateId = template.id;
    caseStateId = caseState.id;

    const admin = await db.user.create({
      data: {
        email: `${STAMP}-admin@example.com`,
        name: `Attempt Numbering Admin ${STAMP}`,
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
    repositoryId = repository.id;
    const folder = await db.repositoryFolders.create({
      data: {
        name: `${STAMP}-folder`,
        repositoryId,
        projectId,
        creatorId: adminUserId,
      },
      select: { id: true },
    });
    folderId = folder.id;
    const run = await db.testRuns.create({
      data: {
        projectId,
        name: `${STAMP}-run`,
        stateId: runState.id,
        createdById: adminUserId,
      },
      select: { id: true },
    });
    runId = run.id;
  });

  afterAll(async () => {
    await db.$executeRaw`DELETE FROM "WebhookOutboxEvent" WHERE "projectId" = ${projectId}`;
    await db.testRunResults.deleteMany({ where: { testRunId: runId } });
    await db.testRunCases.deleteMany({ where: { testRunId: runId } });
    await db.testRuns.deleteMany({ where: { id: runId } });
    await db.repositoryCases.deleteMany({ where: { id: { in: caseIds } } });
    await db.repositoryFolders.deleteMany({ where: { id: folderId } });
    await db.repositories.deleteMany({ where: { id: repositoryId } });
    await db.projects.deleteMany({ where: { id: projectId } });
    await db.user.delete({ where: { id: adminUserId } });
    await db.$disconnect();
  });

  /** A run case with no result yet. */
  const newRunCase = async (label: string) => {
    const testCase = await db.repositoryCases.create({
      data: {
        projectId,
        repositoryId,
        folderId,
        templateId,
        name: `${STAMP}-${label}`,
        stateId: caseStateId,
        creatorId: adminUserId,
      },
      select: { id: true },
    });
    caseIds.push(testCase.id);
    const runCase = await db.testRunCases.create({
      data: { testRunId: runId, repositoryCaseId: testCase.id },
      select: { id: true },
    });
    return runCase.id;
  };

  /**
   * Records one result in its own transaction and keeps the transaction open
   * a moment, as the submit route does while it writes the rest.
   */
  const submit = (testRunCaseId: number, attempt?: number) =>
    auditedTransaction(async (tx) => {
      const created = await tx.testRunResults.create({
        data: {
          testRunId: runId,
          testRunCaseId,
          statusId,
          executedById: adminUserId,
          ...(attempt === undefined ? {} : { attempt }),
        },
        select: { id: true, attempt: true },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      return created;
    });

  const storedAttempts = async (testRunCaseId: number) =>
    (
      await db.testRunResults.findMany({
        where: { testRunCaseId },
        select: { attempt: true },
      })
    )
      .map((row) => row.attempt)
      .sort((a, b) => a - b);

  it("gives results submitted together distinct numbers", async () => {
    const runCaseId = await newRunCase("together");

    const created = await Promise.all(
      Array.from({ length: CONCURRENT }, () => submit(runCaseId))
    );

    const expected = Array.from({ length: CONCURRENT }, (_, i) => i + 1);
    expect(await storedAttempts(runCaseId)).toEqual(expected);
    // Each caller is told the number its own result got.
    expect(created.map((row) => row.attempt).sort((a, b) => a - b)).toEqual(
      expected
    );
  });

  it("renumbers a number two clients both chose", async () => {
    const runCaseId = await newRunCase("same-choice");

    await Promise.all([submit(runCaseId, 1), submit(runCaseId, 1)]);

    expect(await storedAttempts(runCaseId)).toEqual([1, 2]);
  });

  it("does not make results of different run cases wait for each other's numbers", async () => {
    const first = await newRunCase("apart-1");
    const second = await newRunCase("apart-2");

    await Promise.all([submit(first), submit(second)]);

    expect(await storedAttempts(first)).toEqual([1]);
    expect(await storedAttempts(second)).toEqual([1]);
  });
});
