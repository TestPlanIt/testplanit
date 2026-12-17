// Live-DB proof for merging duplicate cases that are in test runs.
//
// Deleting a TestRunCases row takes its results and iterations with it
// (`onDelete: Cascade`), so a merge may not delete one. A run that has both
// cases keeps what was recorded for the case that is not kept.
//
// Run via (never against the default .env DATABASE_URL):
//   cd testplanit && DATABASE_URL=<scratch tpi_* URL> RUN_DB_INTEGRATION=1 \
//     pnpm exec vitest run __tests__/integration/duplicate-merge-runs.integration.test.ts

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { WorkflowScope } from "~/zenstack/models";

vi.mock("~/services/repositoryCaseSync", () => ({
  syncRepositoryCaseToElasticsearch: vi.fn(async () => true),
}));

import { materializeForOneCase } from "~/lib/services/iterationFanOut";
import { mergeCases } from "~/lib/services/mergeService";

const describeIntegration =
  process.env.RUN_DB_INTEGRATION === "1" && process.env.DATABASE_URL
    ? describe
    : describe.skip;

const db = createRawDbClient();
const STAMP = `dupmerge-${Date.now()}`;

describeIntegration(
  "merging duplicate cases that are in runs (live DB)",
  () => {
    let projectId: number;
    let repositoryId: number;
    let folderId: number;
    let templateId: number;
    let caseStateId: number;
    let runStateId: number;
    let statusId: number;
    let resultFieldId: number;
    let userId: string;
    let count = 0;

    beforeAll(async () => {
      const [{ current_database: dbName }] = await db.$queryRaw<
        Array<{ current_database: string }>
      >`SELECT current_database()`;
      if (!dbName.startsWith("tpi_")) {
        throw new Error(
          `refusing to run against database "${dbName}": this suite hard-deletes fixtures and only runs against a tpi_* scratch DB`
        );
      }

      userId = (await db.user.findFirstOrThrow({ where: { access: "ADMIN" } }))
        .id;
      templateId = (
        await db.templates.findFirstOrThrow({ where: { isDeleted: false } })
      ).id;
      caseStateId = (
        await db.workflows.findFirstOrThrow({
          where: { scope: WorkflowScope.CASES, isDeleted: false },
        })
      ).id;
      runStateId = (
        await db.workflows.findFirstOrThrow({
          where: { scope: WorkflowScope.RUNS, isDeleted: false },
        })
      ).id;
      statusId = (
        await db.status.findFirstOrThrow({
          where: { isDeleted: false, isFailure: true },
        })
      ).id;
      const type = await db.caseFieldTypes.findFirstOrThrow({});
      resultFieldId = (
        await db.resultFields.create({
          data: {
            displayName: `${STAMP}-field`,
            systemName: `${STAMP}-field`,
            typeId: type.id,
          },
        })
      ).id;
      projectId = (
        await db.projects.create({
          data: { name: `${STAMP}-project`, createdBy: userId },
        })
      ).id;
      repositoryId = (await db.repositories.create({ data: { projectId } })).id;
      folderId = (
        await db.repositoryFolders.create({
          data: {
            projectId,
            repositoryId,
            name: `${STAMP}-folder`,
            creatorId: userId,
          },
        })
      ).id;
    });

    afterAll(async () => {
      await db.testRuns.deleteMany({ where: { projectId } });
      await db.repositoryCaseLink.deleteMany({
        where: { caseA: { projectId } },
      });
      await db.repositoryCases.deleteMany({ where: { projectId } });
      await db.repositoryFolders.deleteMany({ where: { projectId } });
      await db.repositories.deleteMany({ where: { projectId } });
      await db.projects.deleteMany({ where: { id: projectId } });
      await db.resultFields.deleteMany({ where: { id: resultFieldId } });
      await db.$disconnect();
    });

    const createCase = async (hasParameters = false) =>
      (
        await db.repositoryCases.create({
          data: {
            projectId,
            repositoryId,
            folderId,
            templateId,
            stateId: caseStateId,
            name: `${STAMP}-case-${++count}`,
            creatorId: userId,
            hasParameters,
          },
        })
      ).id;

    /** The case that is kept, and the one that is not. */
    const createPair = async () => ({
      primary: await createCase(),
      other: await createCase(),
    });

    const createRun = async () =>
      (
        await db.testRuns.create({
          data: {
            projectId,
            name: `${STAMP}-run-${++count}`,
            stateId: runStateId,
            createdById: userId,
          },
        })
      ).id;

    const complete = (id: number) =>
      db.testRuns.update({
        where: { id },
        data: { isCompleted: true, completedAt: new Date() },
      });

    const lock = (id: number) =>
      db.testRuns.update({
        where: { id },
        data: { compositionLockedAt: new Date() },
      });

    const add = async (
      testRunId: number,
      repositoryCaseId: number,
      data: { order?: number; assignedToId?: string; isDeleted?: boolean } = {}
    ) =>
      (
        await db.testRunCases.create({
          data: { testRunId, repositoryCaseId, ...data },
        })
      ).id;

    /** Records a result for one iteration, with a field value. */
    async function record(testRunId: number, testRunCaseId: number) {
      const { repositoryCaseId } = await db.testRunCases.update({
        where: { id: testRunCaseId },
        data: { statusId, isCompleted: true },
      });
      const iteration = await db.testRunCaseIteration.create({
        data: { testRunCaseId, rowIndex: 0, valuesJson: {}, statusId },
      });
      const result = await db.testRunResults.create({
        data: {
          testRunId,
          testRunCaseId,
          iterationId: iteration.id,
          statusId,
          executedById: userId,
          resultFieldValues: {
            create: {
              fieldId: resultFieldId,
              testCaseId: repositoryCaseId,
              value: "seen",
            },
          },
        },
      });
      return { iterationId: iteration.id, resultId: result.id };
    }

    async function read(testRunId: number, repositoryCaseId: number) {
      const row = await db.testRunCases.findUnique({
        where: { testRunId_repositoryCaseId: { testRunId, repositoryCaseId } },
        include: {
          results: { include: { resultFieldValues: true } },
          iterations: { orderBy: { rowIndex: "asc" } },
        },
      });
      if (!row) return null;
      return {
        id: row.id,
        isDeleted: row.isDeleted,
        statusId: row.statusId,
        resultIds: row.results.map((result) => result.id),
        fieldValueCaseIds: row.results.flatMap((result) =>
          result.resultFieldValues.map((value) => value.testCaseId)
        ),
        iterationIds: row.iterations.map((iteration) => iteration.id),
      };
    }

    const merge = ({ primary, other }: { primary: number; other: number }) =>
      mergeCases(primary, other, userId);

    it.each([
      ["an open", async () => {}],
      ["a completed", complete],
      ["a locked", lock],
    ] as const)(
      "keeps the results of both cases in %s run",
      async (_name, close) => {
        const pair = await createPair();
        const runId = await createRun();
        const primaryRow = await add(runId, pair.primary);
        const otherRow = await add(runId, pair.other);
        const ofPrimary = await record(runId, primaryRow);
        const ofOther = await record(runId, otherRow);
        await close(runId);

        const { summary } = await merge(pair);

        expect(await read(runId, pair.primary)).toEqual({
          id: primaryRow,
          isDeleted: false,
          statusId,
          resultIds: [ofPrimary.resultId],
          fieldValueCaseIds: [pair.primary],
          iterationIds: [ofPrimary.iterationId],
        });
        expect(await read(runId, pair.other)).toEqual({
          id: otherRow,
          isDeleted: false,
          statusId,
          resultIds: [ofOther.resultId],
          fieldValueCaseIds: [pair.other],
          iterationIds: [ofOther.iterationId],
        });
        expect(summary.runsTransferred).toBe(0);
        expect(
          await db.repositoryCases.findUniqueOrThrow({
            where: { id: pair.other },
            select: { isDeleted: true },
          })
        ).toEqual({ isDeleted: true });
      }
    );

    it("keeps a failure next to a primary case that was not executed", async () => {
      const pair = await createPair();
      const runId = await createRun();
      await add(runId, pair.primary);
      const { resultId } = await record(runId, await add(runId, pair.other));

      await merge(pair);

      expect(await read(runId, pair.other)).toMatchObject({
        isDeleted: false,
        statusId,
        resultIds: [resultId],
      });
    });

    it("keeps an automated result with the case it was reported for", async () => {
      const pair = await createPair();
      const runId = await createRun();
      await add(runId, pair.primary);
      const otherRow = await add(runId, pair.other);
      const suite = await db.jUnitTestSuite.create({
        data: { name: STAMP, testRunId: runId, createdById: userId },
      });
      const report = (testSuiteId: number) =>
        db.jUnitTestResult.create({
          data: {
            type: "FAILURE",
            repositoryCaseId: pair.other,
            testSuiteId,
            statusId,
            createdById: userId,
          },
        });
      const inSharedRun = await report(suite.id);
      const otherRunId = await createRun();
      const otherSuite = await db.jUnitTestSuite.create({
        data: { name: STAMP, testRunId: otherRunId, createdById: userId },
      });
      const elsewhere = await report(otherSuite.id);

      await merge(pair);

      expect(await read(runId, pair.other)).toMatchObject({
        id: otherRow,
        isDeleted: false,
      });
      const caseOf = async (id: number) =>
        (await db.jUnitTestResult.findUniqueOrThrow({ where: { id } }))
          .repositoryCaseId;
      expect(await caseOf(inSharedRun.id)).toBe(pair.other);
      expect(await caseOf(elsewhere.id)).toBe(pair.primary);
    });

    it("takes a case without results out of an open run that has the primary one", async () => {
      const pair = await createPair();
      const openRunId = await createRun();
      const completedRunId = await createRun();
      for (const runId of [openRunId, completedRunId]) {
        await add(runId, pair.primary);
        await add(runId, pair.other);
      }
      await complete(completedRunId);

      await merge(pair);

      expect(await read(openRunId, pair.primary)).toMatchObject({
        isDeleted: false,
      });
      expect(await read(openRunId, pair.other)).toMatchObject({
        isDeleted: true,
      });
      expect(await read(completedRunId, pair.other)).toMatchObject({
        isDeleted: false,
      });
    });

    it("moves a run that only has the other case, with its results", async () => {
      const pair = await createPair();
      const runId = await createRun();
      const otherRow = await add(runId, pair.other);
      const { resultId, iterationId } = await record(runId, otherRow);

      const { summary } = await merge(pair);

      expect(await read(runId, pair.other)).toBeNull();
      expect(await read(runId, pair.primary)).toEqual({
        id: otherRow,
        isDeleted: false,
        statusId,
        resultIds: [resultId],
        fieldValueCaseIds: [pair.primary],
        iterationIds: [iterationId],
      });
      expect(summary.runsTransferred).toBe(1);
    });

    describe("when the primary case was removed from the run", () => {
      it("puts it back, untested, in place of a case without results", async () => {
        const primary = await createCase(true);
        const other = await createCase();
        await db.testCaseParameter.create({
          data: { testCaseId: primary, name: "user", type: "STRING", order: 0 },
        });
        const dataSet = await db.dataSet.create({
          data: {
            name: `${STAMP}-dataset`,
            ownerCaseId: primary,
            projectId,
            createdById: userId,
          },
        });
        await db.dataSetRow.createMany({
          data: ["alice", "bob"].map((user, rowIndex) => ({
            dataSetId: dataSet.id,
            rowIndex,
            valuesJson: { user },
          })),
        });
        const runId = await createRun();
        const primaryRow = await add(runId, primary);
        await materializeForOneCase(projectId, primaryRow, primary, db);
        await db.testRunCaseIteration.updateMany({
          where: { testRunCaseId: primaryRow },
          data: { statusId, isCompleted: true, isDeleted: true },
        });
        await db.testRunCases.update({
          where: { id: primaryRow },
          data: { statusId, isCompleted: true, isDeleted: true },
        });
        await add(runId, other, { order: 5, assignedToId: userId });

        await merge({ primary, other });

        expect(
          await db.testRunCases.findUniqueOrThrow({
            where: { id: primaryRow },
            select: {
              isDeleted: true,
              statusId: true,
              isCompleted: true,
              order: true,
              assignedToId: true,
              iterations: {
                orderBy: { rowIndex: "asc" },
                select: { valuesJson: true, statusId: true, isDeleted: true },
              },
            },
          })
        ).toEqual({
          isDeleted: false,
          statusId: null,
          isCompleted: false,
          order: 5,
          assignedToId: userId,
          iterations: [
            {
              valuesJson: { user: "alice" },
              statusId: null,
              isDeleted: false,
            },
            {
              valuesJson: { user: "bob" },
              statusId: null,
              isDeleted: false,
            },
          ],
        });
        expect(await read(runId, other)).toMatchObject({ isDeleted: true });
      });

      it("leaves both as they are when the other case has results", async () => {
        const pair = await createPair();
        const runId = await createRun();
        await add(runId, pair.primary, { isDeleted: true });
        const { resultId } = await record(runId, await add(runId, pair.other));

        await merge(pair);

        expect(await read(runId, pair.primary)).toMatchObject({
          isDeleted: true,
        });
        expect(await read(runId, pair.other)).toMatchObject({
          isDeleted: false,
          resultIds: [resultId],
        });
      });
    });
  }
);
