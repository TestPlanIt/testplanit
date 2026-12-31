// Live-DB proof for bringing a run's copy of a parameterized case up to date.
//
// A run copies a case's parameters and dataset rows when the case enters it.
// `findRunCaseDataChanges` reports the cases whose copy differs from what the
// run would copy now, and `updateRunCaseData` copies again. The two must agree:
// after an update nothing is reported for the case.
//
// Run via (never against the default .env DATABASE_URL):
//   cd testplanit && DATABASE_URL=<scratch tpi_* URL> RUN_DB_INTEGRATION=1 \
//     pnpm exec vitest run __tests__/integration/run-case-data-changes.integration.test.ts

import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { restoreRunCaseIterations } from "~/lib/runCaseRestoreReset";
import {
  materializeIterations,
  refreshIterations,
} from "~/lib/services/iterationFanOut";
import { resultsOfEarlierRows } from "~/lib/services/resultRestore";
import {
  findRunCaseDataChanges,
  updateRunCaseData,
} from "~/lib/services/runCaseDataChanges";
import {
  type ModelApiWriteGate,
  runWithModelApiWriteGate,
} from "~/lib/modelApiWriteGate";
import { type DbClient, getAuthDb, type TxClient } from "~/lib/zenstack";
import { WorkflowScope } from "~/zenstack/models";

const describeIntegration =
  process.env.RUN_DB_INTEGRATION === "1" && process.env.DATABASE_URL
    ? describe
    : describe.skip;

const db = createRawDbClient();
const STAMP = `runcasedata-${Date.now()}`;
const CLEARING_MIGRATION =
  "migrations/20261231090000_clear_iterations_outside_run_copy/migration.sql";

describeIntegration("a run's copy of a parameterized case (live DB)", () => {
  let projectId: number;
  let repositoryId: number;
  let folderId: number;
  let templateId: number;
  let caseStateId: number;
  let runStateId: number;
  let statusId: number;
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
        where: { isDeleted: false, isSuccess: true },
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
    await db.repositoryCases.deleteMany({ where: { projectId } });
    await db.dataSet.deleteMany({ where: { projectId } });
    await db.repositoryFolders.deleteMany({ where: { projectId } });
    await db.repositories.deleteMany({ where: { projectId } });
    await db.projects.deleteMany({ where: { id: projectId } });
    await db.$disconnect();
  });

  const tx = db as unknown as TxClient;

  /** A case with `username` and `password`, and three rows of its own. */
  const createCase = async () => {
    const caseId = (
      await db.repositoryCases.create({
        data: {
          projectId,
          repositoryId,
          folderId,
          templateId,
          stateId: caseStateId,
          name: `${STAMP}-case-${++count}`,
          creatorId: userId,
          hasParameters: true,
        },
      })
    ).id;
    await db.testCaseParameter.createMany({
      data: [
        { testCaseId: caseId, name: "username", type: "STRING", order: 0 },
        {
          testCaseId: caseId,
          name: "password",
          type: "STRING",
          sensitive: true,
          order: 1,
        },
      ],
    });
    const dataSetId = (
      await db.dataSet.create({
        data: {
          name: `${STAMP}-rows-${count}`,
          ownerCaseId: caseId,
          projectId,
          createdById: userId,
        },
      })
    ).id;
    await db.dataSetRow.createMany({
      data: ["alice", "bob", "carol"].map((username, rowIndex) => ({
        dataSetId,
        rowIndex,
        label: username,
        valuesJson: { username, password: `secret-${username}` },
      })),
    });
    return { caseId, dataSetId };
  };

  /** A run that holds the case, with its iterations generated. */
  const createRun = async (caseId: number) => {
    const run = await db.testRuns.create({
      data: {
        projectId,
        name: `${STAMP}-run-${++count}`,
        stateId: runStateId,
        createdById: userId,
      },
      select: { id: true, projectId: true, isCompleted: true },
    });
    const testRunCaseId = (
      await db.testRunCases.create({
        data: { testRunId: run.id, repositoryCaseId: caseId, order: 0 },
      })
    ).id;
    await materializeIterations(run.id, tx);
    return { run, testRunCaseId };
  };

  const setUp = async () => {
    const testCase = await createCase();
    return { ...testCase, ...(await createRun(testCase.caseId)) };
  };

  const iterationsOf = (testRunCaseId: number) =>
    db.testRunCaseIteration.findMany({
      where: { testRunCaseId, isDeleted: false },
      orderBy: { rowIndex: "asc" },
      select: { id: true, rowIndex: true, label: true, valuesJson: true },
    });

  const addParameterAndRow = async (caseId: number, dataSetId: number) => {
    await db.testCaseParameter.create({
      data: {
        testCaseId: caseId,
        name: "locale",
        type: "STRING",
        defaultValue: "en",
        order: 2,
      },
    });
    await db.dataSetRow.create({
      data: {
        dataSetId,
        rowIndex: 3,
        label: "dave",
        valuesJson: {
          username: "dave",
          password: "secret-dave",
          locale: "fr",
        },
      },
    });
  };

  it("reports nothing while the test case is as the run copied it", async () => {
    const { run } = await setUp();

    expect(await findRunCaseDataChanges(run, db as DbClient)).toEqual([]);
  });

  it("reports a parameter and a row added after the run copied the case", async () => {
    const { run, caseId, dataSetId, testRunCaseId } = await setUp();
    await addParameterAndRow(caseId, dataSetId);

    const changes = await findRunCaseDataChanges(run, db as DbClient);

    expect(changes).toEqual([
      {
        testRunCaseId,
        repositoryCaseId: caseId,
        parametersAdded: ["locale"],
        parametersRemoved: [],
        parametersChanged: [],
        rowsBefore: 3,
        rowsNow: 4,
        rowValuesChanged: false,
      },
    ]);
    // Names and counts only: a row's values can be sensitive.
    expect(JSON.stringify(changes)).not.toContain("secret-");
  });

  it("reports one case of a run when asked about it", async () => {
    const first = await setUp();
    const second = await createCase();
    const secondRunCaseId = (
      await db.testRunCases.create({
        data: {
          testRunId: first.run.id,
          repositoryCaseId: second.caseId,
          order: 1,
        },
      })
    ).id;
    await materializeIterations(first.run.id, tx);
    await addParameterAndRow(first.caseId, first.dataSetId);
    await addParameterAndRow(second.caseId, second.dataSetId);

    const all = await findRunCaseDataChanges(first.run, db as DbClient);
    const one = await findRunCaseDataChanges(first.run, db as DbClient, {
      testRunCaseId: secondRunCaseId,
    });

    expect(all.map((entry) => entry.testRunCaseId)).toEqual([
      first.testRunCaseId,
      secondRunCaseId,
    ]);
    expect(one.map((entry) => entry.testRunCaseId)).toEqual([secondRunCaseId]);
  });

  it("gives the case its current parameters and rows, after which nothing is reported", async () => {
    const { run, caseId, dataSetId, testRunCaseId } = await setUp();
    const before = await iterationsOf(testRunCaseId);
    await addParameterAndRow(caseId, dataSetId);

    const result = await updateRunCaseData(run.id, testRunCaseId, tx);

    expect(result).toMatchObject({
      outcome: "updated",
      iterationCount: 4,
      difference: { parametersAdded: ["locale"], rowsBefore: 3, rowsNow: 4 },
    });
    const after = await iterationsOf(testRunCaseId);
    expect(after.map((iteration) => iteration.valuesJson)).toEqual([
      { username: "alice", password: "secret-alice", locale: "en" },
      { username: "bob", password: "secret-bob", locale: "en" },
      { username: "carol", password: "secret-carol", locale: "en" },
      { username: "dave", password: "secret-dave", locale: "fr" },
    ]);
    // The rows that were there keep their iterations.
    expect(after.slice(0, 3).map((iteration) => iteration.id)).toEqual(
      before.map((iteration) => iteration.id)
    );
    const runCase = await db.testRunCases.findUniqueOrThrow({
      where: { id: testRunCaseId },
      select: { totalIterations: true },
    });
    expect(runCase.totalIterations).toBe(4);
    expect(await findRunCaseDataChanges(run, db as DbClient)).toEqual([]);
  });

  it("drops the iterations of rows that were removed", async () => {
    const { run, dataSetId, testRunCaseId } = await setUp();
    await db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: 2 },
      data: { isDeleted: true },
    });

    expect(await findRunCaseDataChanges(run, db as DbClient)).toMatchObject([
      { rowsBefore: 3, rowsNow: 2 },
    ]);
    await updateRunCaseData(run.id, testRunCaseId, tx);

    expect(
      (await iterationsOf(testRunCaseId)).map((iteration) => iteration.label)
    ).toEqual(["alice", "bob"]);
    expect(await findRunCaseDataChanges(run, db as DbClient)).toEqual([]);
  });

  it("replaces values that were overridden in the run", async () => {
    const { run, caseId, dataSetId, testRunCaseId } = await setUp();
    const [first] = await iterationsOf(testRunCaseId);
    await db.testRunCaseIteration.update({
      where: { id: first.id },
      data: { valuesJson: { username: "overridden", password: "x" } },
    });
    await addParameterAndRow(caseId, dataSetId);

    await updateRunCaseData(run.id, testRunCaseId, tx);

    expect((await iterationsOf(testRunCaseId))[0].valuesJson).toEqual({
      username: "alice",
      password: "secret-alice",
      locale: "en",
    });
  });

  it("reports a changed value of a row without a change in the row count", async () => {
    const { run, dataSetId } = await setUp();
    await db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: 1 },
      data: { valuesJson: { username: "bobby", password: "secret-bob" } },
    });

    expect(await findRunCaseDataChanges(run, db as DbClient)).toMatchObject([
      { rowsBefore: 3, rowsNow: 3, rowValuesChanged: true },
    ]);
  });

  it("refuses once a result was recorded on an iteration, and leaves the copy alone", async () => {
    const { run, caseId, dataSetId, testRunCaseId } = await setUp();
    const [first] = await iterationsOf(testRunCaseId);
    await db.testRunCaseIteration.update({
      where: { id: first.id },
      data: { statusId },
    });
    await addParameterAndRow(caseId, dataSetId);

    const result = await updateRunCaseData(run.id, testRunCaseId, tx);

    expect(result).toEqual({ outcome: "hasResults" });
    expect(await iterationsOf(testRunCaseId)).toHaveLength(3);
    // Still reported: the run case panel says why it cannot be updated.
    expect(await findRunCaseDataChanges(run, db as DbClient)).toHaveLength(1);
  });

  it("refuses while the run's cases are locked", async () => {
    const { run, caseId, dataSetId, testRunCaseId } = await setUp();
    await addParameterAndRow(caseId, dataSetId);
    await db.testRuns.update({
      where: { id: run.id },
      data: { compositionLockedAt: new Date(), compositionLockedById: userId },
    });

    expect(await updateRunCaseData(run.id, testRunCaseId, tx)).toEqual({
      outcome: "locked",
    });
    expect(await iterationsOf(testRunCaseId)).toHaveLength(3);
  });

  it("refuses on a completed run, and reports nothing for it", async () => {
    const { run, caseId, dataSetId, testRunCaseId } = await setUp();
    await addParameterAndRow(caseId, dataSetId);
    await db.testRuns.update({
      where: { id: run.id },
      data: { isCompleted: true },
    });

    expect(await updateRunCaseData(run.id, testRunCaseId, tx)).toEqual({
      outcome: "completed",
    });
    expect(
      await findRunCaseDataChanges(
        { ...run, isCompleted: true },
        db as DbClient
      )
    ).toEqual([]);
  });

  it("does not find a case of another run", async () => {
    const first = await setUp();
    const second = await setUp();

    expect(
      await updateRunCaseData(first.run.id, second.testRunCaseId, tx)
    ).toEqual({ outcome: "notFound" });
  });

  it("follows a shared dataset to its newest version", async () => {
    const caseId = (
      await db.repositoryCases.create({
        data: {
          projectId,
          repositoryId,
          folderId,
          templateId,
          stateId: caseStateId,
          name: `${STAMP}-case-${++count}`,
          creatorId: userId,
          hasParameters: true,
        },
      })
    ).id;
    await db.testCaseParameter.create({
      data: { testCaseId: caseId, name: "city", type: "STRING", order: 0 },
    });
    const sharedDataSetId = (
      await db.dataSet.create({
        data: {
          name: `${STAMP}-shared-${count}`,
          projectId,
          isShared: true,
          createdById: userId,
        },
      })
    ).id;
    const saveVersion = (version: number, towns: string[]) =>
      db.dataSetVersion.create({
        data: {
          dataSetId: sharedDataSetId,
          version,
          parametersJson: [{ name: "town", type: "STRING" }],
          rowsJson: towns.map((town) => ({ town })),
          rowCount: towns.length,
          createdById: userId,
        },
      });
    await saveVersion(1, ["Lyon"]);
    await db.caseSharedDataSetAssignment.create({
      data: {
        caseId,
        sharedDataSetId,
        mappingJson: { town: "city" },
        createdById: userId,
      },
    });
    const { run, testRunCaseId } = await createRun(caseId);
    expect(await findRunCaseDataChanges(run, db as DbClient)).toEqual([]);

    await saveVersion(2, ["Lyon", "Nantes"]);

    expect(await findRunCaseDataChanges(run, db as DbClient)).toMatchObject([
      { testRunCaseId, rowsBefore: 1, rowsNow: 2 },
    ]);
    await updateRunCaseData(run.id, testRunCaseId, tx);
    expect(
      (await iterationsOf(testRunCaseId)).map(
        (iteration) => iteration.valuesJson
      )
    ).toEqual([{ city: "Lyon" }, { city: "Nantes" }]);
    expect(await findRunCaseDataChanges(run, db as DbClient)).toEqual([]);
  });

  const allIterationsOf = (testRunCaseId: number) =>
    db.testRunCaseIteration.findMany({
      where: { testRunCaseId },
      orderBy: { rowIndex: "asc" },
      select: {
        rowIndex: true,
        valuesJson: true,
        dataSetSnapshotId: true,
        isDeleted: true,
      },
    });

  const rotatePassword = (dataSetId: number) =>
    db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: 1 },
      data: { valuesJson: { username: "bob", password: "rotated" } },
    });

  it("leaves none of the old row's values, and no link to the copy, on an iteration that the new copy has no row for", async () => {
    const { run, dataSetId, testRunCaseId } = await setUp();
    await db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: { gte: 1 } },
      data: { isDeleted: true },
    });

    await updateRunCaseData(run.id, testRunCaseId, tx);

    const [kept, ...left] = await allIterationsOf(testRunCaseId);
    expect(kept).toMatchObject({
      rowIndex: 0,
      valuesJson: { username: "alice", password: "secret-alice" },
      isDeleted: false,
    });
    expect(kept.dataSetSnapshotId).not.toBeNull();
    expect(left).toEqual([
      { rowIndex: 1, valuesJson: {}, dataSetSnapshotId: null, isDeleted: true },
      { rowIndex: 2, valuesJson: {}, dataSetSnapshotId: null, isDeleted: true },
    ]);
  });

  it("gives a restored run case the iterations of its copy and of a CI import, and no other", async () => {
    const { run, dataSetId, testRunCaseId } = await setUp();
    await db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: 2 },
      data: { isDeleted: true },
    });
    await updateRunCaseData(run.id, testRunCaseId, tx);
    await db.testRunCaseIteration.create({
      data: { testRunCaseId, rowIndex: 7, valuesJson: {}, ciExtended: true },
    });
    // The run case is removed: everything it holds goes with it.
    await db.testRunCaseIteration.updateMany({
      where: { testRunCaseId },
      data: { isDeleted: true },
    });

    await restoreRunCaseIterations(db as never, [testRunCaseId]);

    expect(
      (await allIterationsOf(testRunCaseId)).map((iteration) => [
        iteration.rowIndex,
        iteration.isDeleted,
      ])
    ).toEqual([
      [0, false],
      [1, false],
      [2, true],
      [7, false],
    ]);
  });

  it("lets no write through the access rules bring back what a copy left out", async () => {
    const { run, dataSetId, testRunCaseId } = await setUp();
    await db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: 2 },
      data: { isDeleted: true },
    });
    await updateRunCaseData(run.id, testRunCaseId, tx);
    await db.testRunCaseIteration.updateMany({
      where: { testRunCaseId },
      data: { isDeleted: true },
    });
    const administrator = await db.user.findUniqueOrThrow({
      where: { id: userId },
      include: { role: { include: { rolePermissions: true } } },
    });

    const asAdministrator = await getAuthDb(administrator as never);
    const { count } = await asAdministrator.testRunCaseIteration.updateMany({
      where: { testRunCaseId, isDeleted: true },
      data: { isDeleted: false },
    });

    expect(count).toBe(2);
    expect(
      (await iterationsOf(testRunCaseId)).map((iteration) => iteration.rowIndex)
    ).toEqual([0, 1]);
  });

  it("leaves a CI import's row removed once a copy left it out", async () => {
    const { run, dataSetId, testRunCaseId } = await setUp();
    await db.testRunCaseIteration.create({
      data: { testRunCaseId, rowIndex: 7, valuesJson: {}, ciExtended: true },
    });
    await db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: 2 },
      data: { isDeleted: true },
    });
    await updateRunCaseData(run.id, testRunCaseId, tx);
    await db.testRunCaseIteration.updateMany({
      where: { testRunCaseId },
      data: { isDeleted: true },
    });

    await restoreRunCaseIterations(db as never, [testRunCaseId]);

    expect(
      (await iterationsOf(testRunCaseId)).map((iteration) => iteration.rowIndex)
    ).toEqual([0, 1]);
  });

  /** A case without parameters in a run of its own. */
  const plainRunCase = async () => {
    const caseId = (
      await db.repositoryCases.create({
        data: {
          projectId,
          repositoryId,
          folderId,
          templateId,
          stateId: caseStateId,
          name: `${STAMP}-case-${++count}`,
          creatorId: userId,
        },
      })
    ).id;
    const run = await db.testRuns.create({
      data: {
        projectId,
        name: `${STAMP}-run-${++count}`,
        stateId: runStateId,
        createdById: userId,
      },
      select: { id: true, projectId: true, isCompleted: true },
    });
    const testRunCaseId = (
      await db.testRunCases.create({
        data: { testRunId: run.id, repositoryCaseId: caseId, order: 0 },
      })
    ).id;
    return { run, testRunCaseId };
  };

  it("brings back a removed iteration of a run case that has no copy", async () => {
    const { testRunCaseId } = await plainRunCase();
    await db.testRunCaseIteration.create({
      data: { testRunCaseId, rowIndex: 0, valuesJson: {}, isDeleted: true },
    });

    await restoreRunCaseIterations(db as never, [testRunCaseId]);

    expect(await iterationsOf(testRunCaseId)).toHaveLength(1);
  });

  it("does not find a case that never had parameters, and gives it no copy", async () => {
    const { run, testRunCaseId } = await plainRunCase();

    expect(await updateRunCaseData(run.id, testRunCaseId, tx)).toEqual({
      outcome: "notFound",
    });
    expect(
      await db.testRunCaseDataSetSnapshot.count({ where: { testRunCaseId } })
    ).toBe(0);
  });

  it("reports a case that lost all its parameters, and an update takes its iterations away", async () => {
    const { run, caseId, testRunCaseId } = await setUp();
    await db.testCaseParameter.updateMany({
      where: { testCaseId: caseId },
      data: { isDeleted: true },
    });
    await db.repositoryCases.update({
      where: { id: caseId },
      data: { hasParameters: false },
    });

    expect(await findRunCaseDataChanges(run, db as DbClient)).toMatchObject([
      {
        testRunCaseId,
        parametersRemoved: ["username", "password"],
        rowsBefore: 3,
        rowsNow: 0,
      },
    ]);
    expect(await updateRunCaseData(run.id, testRunCaseId, tx)).toMatchObject({
      outcome: "updated",
      iterationCount: 0,
    });
    expect(await iterationsOf(testRunCaseId)).toEqual([]);
    expect(await findRunCaseDataChanges(run, db as DbClient)).toEqual([]);
  });

  it("gives a case its iterations again once its emptied dataset has rows", async () => {
    const { run, dataSetId, testRunCaseId } = await setUp();
    await db.dataSetRow.updateMany({
      where: { dataSetId },
      data: { isDeleted: true },
    });
    await updateRunCaseData(run.id, testRunCaseId, tx);
    expect(await iterationsOf(testRunCaseId)).toEqual([]);

    await db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: { lte: 1 } },
      data: { isDeleted: false },
    });
    await materializeIterations(run.id, tx);

    expect(
      (await iterationsOf(testRunCaseId)).map(
        (iteration) => iteration.valuesJson
      )
    ).toEqual([
      { username: "alice", password: "secret-alice" },
      { username: "bob", password: "secret-bob" },
    ]);
  });

  it("waits for a result that is being recorded, and then refuses", async () => {
    const { run, caseId, dataSetId, testRunCaseId } = await setUp();
    await addParameterAndRow(caseId, dataSetId);
    const [first] = await iterationsOf(testRunCaseId);
    let settled = false;
    let update: ReturnType<typeof updateRunCaseData> | undefined;

    await db.$transaction(async (recording) => {
      await recording.testRunResults.create({
        data: {
          testRunId: run.id,
          testRunCaseId,
          statusId,
          executedById: userId,
          iterationId: first.id,
        },
      });
      update = updateRunCaseData(run.id, testRunCaseId, tx).finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);
    });

    expect(await update).toEqual({ outcome: "hasResults" });
    expect(await iterationsOf(testRunCaseId)).toHaveLength(3);
  });

  it("tells a result removed before the rows were taken again from one removed after", async () => {
    const { run, dataSetId, testRunCaseId } = await setUp();
    const [first] = await iterationsOf(testRunCaseId);
    const recordedAndRemoved = async () => {
      const { id } = await db.testRunResults.create({
        data: {
          testRunId: run.id,
          testRunCaseId,
          statusId,
          executedById: userId,
          iterationId: first.id,
        },
        select: { id: true },
      });
      await db.testRunResults.update({
        where: { id },
        data: { isDeleted: true },
      });
      return id;
    };
    const earlier = await recordedAndRemoved();
    await db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: 2 },
      data: { isDeleted: true },
    });
    await updateRunCaseData(run.id, testRunCaseId, tx);
    const later = await recordedAndRemoved();

    expect(
      await resultsOfEarlierRows(db as never, [{ id: earlier }, { id: later }])
    ).toEqual([earlier]);
  });

  /** Sets the time of the run case's copy by the database's clock, which also times removals. */
  const copyTakenAMinuteAgo = (testRunCaseId: number) =>
    db.$executeRaw`UPDATE "TestRunCaseDataSetSnapshot" SET "snapshotAt" = clock_timestamp() - interval '1 minute' WHERE "testRunCaseId" = ${testRunCaseId}`;

  /** A result recorded on an iteration and then removed. */
  const removedResult = async (
    testRunId: number,
    testRunCaseId: number,
    iterationId: number
  ) => {
    const { id } = await db.testRunResults.create({
      data: {
        testRunId,
        testRunCaseId,
        statusId,
        executedById: userId,
        iterationId,
      },
      select: { id: true },
    });
    await db.testRunResults.update({
      where: { id },
      data: { isDeleted: true },
    });
    return id;
  };

  it("keeps a removed result restorable when the run case takes the rows it has again, and not once an overridden value goes", async () => {
    const { run, testRunCaseId } = await setUp();
    await copyTakenAMinuteAgo(testRunCaseId);
    const [first] = await iterationsOf(testRunCaseId);
    const result = await removedResult(run.id, testRunCaseId, first.id);
    const takenAt = async () =>
      (
        await db.testRunCaseDataSetSnapshot.findUniqueOrThrow({
          where: { testRunCaseId },
          select: { snapshotAt: true },
        })
      ).snapshotAt.getTime();
    const before = await takenAt();

    expect(await updateRunCaseData(run.id, testRunCaseId, tx)).toMatchObject({
      outcome: "updated",
    });

    expect(await takenAt()).toBe(before);
    expect(await resultsOfEarlierRows(db as never, [{ id: result }])).toEqual(
      []
    );

    await db.testRunCaseIteration.update({
      where: { id: first.id },
      data: { valuesJson: { username: "overridden", password: "in-the-run" } },
    });
    await updateRunCaseData(run.id, testRunCaseId, tx);

    expect(await takenAt()).toBeGreaterThan(before);
    expect(await resultsOfEarlierRows(db as never, [{ id: result }])).toEqual([
      result,
    ]);
  });

  it("keeps a removed result of a row a CI import added from coming back once the run case has left that row out", async () => {
    const { run, testRunCaseId } = await setUp();
    const added = await db.testRunCaseIteration.create({
      data: { testRunCaseId, rowIndex: 3, valuesJson: {}, ciExtended: true },
      select: { id: true },
    });
    const result = await removedResult(run.id, testRunCaseId, added.id);
    const takenAt = async () =>
      (
        await db.testRunCaseDataSetSnapshot.findUniqueOrThrow({
          where: { testRunCaseId },
          select: { snapshotAt: true },
        })
      ).snapshotAt.getTime();
    const before = await takenAt();

    await updateRunCaseData(run.id, testRunCaseId, tx);

    expect(await takenAt()).toBe(before);
    expect(
      await db.testRunCaseIteration.findUniqueOrThrow({
        where: { id: added.id },
        select: { isDeleted: true, ciExtended: true },
      })
    ).toEqual({ isDeleted: true, ciExtended: false });
    expect(await resultsOfEarlierRows(db as never, [{ id: result }])).toEqual([
      result,
    ]);
  });

  it("goes by when a result was recorded where its removal was not timed", async () => {
    const { run, dataSetId, testRunCaseId } = await setUp();
    await copyTakenAMinuteAgo(testRunCaseId);
    const [first] = await iterationsOf(testRunCaseId);
    const result = await removedResult(run.id, testRunCaseId, first.id);
    await db.$executeRaw`UPDATE "TestRunResults" SET "deletedAt" = NULL, "executedAt" = clock_timestamp() - interval '30 seconds' WHERE id = ${result}`;
    expect(
      await db.testRunResults.findUniqueOrThrow({
        where: { id: result },
        select: { isDeleted: true, deletedAt: true },
      })
    ).toEqual({ isDeleted: true, deletedAt: null });
    expect(await resultsOfEarlierRows(db as never, [{ id: result }])).toEqual(
      []
    );

    await db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: 2 },
      data: { isDeleted: true },
    });
    await updateRunCaseData(run.id, testRunCaseId, tx);

    expect(await resultsOfEarlierRows(db as never, [{ id: result }])).toEqual([
      result,
    ]);
  });

  it("makes a put-back wait for a result that is being recorded, and then leave the case as it is", async () => {
    const { run, dataSetId, testRunCaseId } = await setUp();
    await db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: 2 },
      data: { isDeleted: true },
    });
    const [first] = await iterationsOf(testRunCaseId);
    let settled = false;
    let refresh: Promise<void> | undefined;

    await db.$transaction(async (recording) => {
      await recording.testRunResults.create({
        data: {
          testRunId: run.id,
          testRunCaseId,
          statusId,
          executedById: userId,
          iterationId: first.id,
        },
      });
      refresh = refreshIterations(run.id, [testRunCaseId], tx).finally(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);
    });

    await refresh;
    expect(await iterationsOf(testRunCaseId)).toHaveLength(3);
  });

  it("refuses an administrator's restore through the model API of a result of earlier rows", async () => {
    const { run, dataSetId, testRunCaseId } = await setUp();
    const [first] = await iterationsOf(testRunCaseId);
    const result = await removedResult(run.id, testRunCaseId, first.id);
    await db.dataSetRow.updateMany({
      where: { dataSetId, rowIndex: 2 },
      data: { isDeleted: true },
    });
    await updateRunCaseData(run.id, testRunCaseId, tx);
    const administrator = await db.user.findUniqueOrThrow({
      where: { id: userId },
      include: { role: { include: { rolePermissions: true } } },
    });
    const asAdministrator = await getAuthDb(administrator as never);
    const gate: ModelApiWriteGate = {
      actorUserId: userId,
      actorAccess: "ADMIN",
      canCloseByProject: new Map(),
      resolvedCreateStates: new Set(),
    };

    await expect(
      runWithModelApiWriteGate(gate, async () => {
        await asAdministrator.testRunResults.update({
          where: { id: result },
          data: { isDeleted: false },
        });
      })
    ).rejects.toBeDefined();

    expect(gate.rejection?.code).toBe("RESULT_OF_EARLIER_ROWS");
    expect(
      await db.testRunResults.findUniqueOrThrow({
        where: { id: result },
        select: { isDeleted: true },
      })
    ).toEqual({ isDeleted: true });
  });

  it("refuses more rows than a run takes", async () => {
    const { run, testRunCaseId } = await setUp();
    const before = process.env.PARAMETERIZED_RUN_HARD_CAP;
    process.env.PARAMETERIZED_RUN_HARD_CAP = "2";
    try {
      expect(await updateRunCaseData(run.id, testRunCaseId, tx)).toEqual({
        outcome: "tooManyRows",
        iterationCount: 3,
        cap: 2,
      });
    } finally {
      if (before === undefined) delete process.env.PARAMETERIZED_RUN_HARD_CAP;
      else process.env.PARAMETERIZED_RUN_HARD_CAP = before;
    }
    expect(await iterationsOf(testRunCaseId)).toHaveLength(3);
  });

  it("clears, by its migration, what stored iterations outside a copy still hold", async () => {
    const { testRunCaseId } = await setUp();
    const { id: snapshotId } =
      await db.testRunCaseDataSetSnapshot.findUniqueOrThrow({
        where: { testRunCaseId },
        select: { id: true },
      });
    // As earlier releases left one: removed, with its old row's values and
    // its link to the copy. Beside it one that an earlier restore brought
    // back, a row of a CI import, and a removed row that the copy does have.
    await db.testRunCaseIteration.createMany({
      data: [
        {
          testRunCaseId,
          rowIndex: 3,
          valuesJson: { username: "dave", password: "secret-dave" },
          dataSetSnapshotId: snapshotId,
          isDeleted: true,
        },
        {
          testRunCaseId,
          rowIndex: 4,
          valuesJson: { username: "erin", password: "secret-erin" },
          dataSetSnapshotId: snapshotId,
        },
        {
          testRunCaseId,
          rowIndex: 9,
          valuesJson: { entered: "by hand" },
          ciExtended: true,
          isDeleted: true,
        },
      ],
    });
    await db.testRunCaseIteration.updateMany({
      where: { testRunCaseId, rowIndex: 2 },
      data: { isDeleted: true },
    });

    await db.$executeRawUnsafe(readFileSync(CLEARING_MIGRATION, "utf8"));

    expect(await allIterationsOf(testRunCaseId)).toEqual([
      {
        rowIndex: 0,
        valuesJson: { username: "alice", password: "secret-alice" },
        dataSetSnapshotId: snapshotId,
        isDeleted: false,
      },
      {
        rowIndex: 1,
        valuesJson: { username: "bob", password: "secret-bob" },
        dataSetSnapshotId: snapshotId,
        isDeleted: false,
      },
      {
        rowIndex: 2,
        valuesJson: { username: "carol", password: "secret-carol" },
        dataSetSnapshotId: snapshotId,
        isDeleted: true,
      },
      { rowIndex: 3, valuesJson: {}, dataSetSnapshotId: null, isDeleted: true },
      {
        rowIndex: 4,
        valuesJson: { username: "erin", password: "secret-erin" },
        dataSetSnapshotId: snapshotId,
        isDeleted: false,
      },
      {
        rowIndex: 9,
        valuesJson: { entered: "by hand" },
        dataSetSnapshotId: null,
        isDeleted: true,
      },
    ]);
  });

  it("counts a changed sensitive value only for someone who can read it", async () => {
    const { run, dataSetId } = await setUp();
    await rotatePassword(dataSetId);

    expect(await findRunCaseDataChanges(run, db as DbClient)).toEqual([]);
    expect(
      await findRunCaseDataChanges(run, db as DbClient, {
        withSensitiveValues: true,
      })
    ).toMatchObject([{ rowsBefore: 3, rowsNow: 3, rowValuesChanged: true }]);
  });

  it("counts a changed sensitive default only for someone who can read it", async () => {
    const { run, caseId } = await setUp();
    await db.testCaseParameter.updateMany({
      where: { testCaseId: caseId, name: "password" },
      data: { defaultValue: "fallback" },
    });

    expect(await findRunCaseDataChanges(run, db as DbClient)).toEqual([]);
    expect(
      await findRunCaseDataChanges(run, db as DbClient, {
        withSensitiveValues: true,
      })
    ).toMatchObject([{ parametersChanged: ["password"] }]);
  });

  it("keeps a value out of the comparison that only the run's copy flags", async () => {
    const { run, caseId, dataSetId } = await setUp();
    await db.testCaseParameter.updateMany({
      where: { testCaseId: caseId, name: "password" },
      data: { sensitive: false },
    });
    await rotatePassword(dataSetId);

    expect(await findRunCaseDataChanges(run, db as DbClient)).toMatchObject([
      { parametersChanged: ["password"], rowValuesChanged: false },
    ]);
  });

  it("keeps a value out of the comparison that only the dataset the case uses now flags", async () => {
    const caseId = (
      await db.repositoryCases.create({
        data: {
          projectId,
          repositoryId,
          folderId,
          templateId,
          stateId: caseStateId,
          name: `${STAMP}-case-${++count}`,
          creatorId: userId,
          hasParameters: true,
        },
      })
    ).id;
    await db.testCaseParameter.create({
      data: { testCaseId: caseId, name: "city", type: "STRING", order: 0 },
    });
    const ownDataSetId = (
      await db.dataSet.create({
        data: {
          name: `${STAMP}-rows-${count}`,
          ownerCaseId: caseId,
          projectId,
          createdById: userId,
        },
      })
    ).id;
    await db.dataSetRow.create({
      data: {
        dataSetId: ownDataSetId,
        rowIndex: 0,
        valuesJson: { city: "Lyon" },
      },
    });
    const { run } = await createRun(caseId);

    // The case now takes its rows from a shared dataset that flags the column.
    await db.dataSetRow.updateMany({
      where: { dataSetId: ownDataSetId },
      data: { isDeleted: true },
    });
    const sharedDataSetId = (
      await db.dataSet.create({
        data: {
          name: `${STAMP}-shared-${count}`,
          projectId,
          isShared: true,
          createdById: userId,
        },
      })
    ).id;
    await db.dataSetVersion.create({
      data: {
        dataSetId: sharedDataSetId,
        version: 1,
        parametersJson: [{ name: "town", type: "STRING", sensitive: true }],
        rowsJson: [{ town: "Nantes" }],
        rowCount: 1,
        createdById: userId,
      },
    });
    await db.caseSharedDataSetAssignment.create({
      data: {
        caseId,
        sharedDataSetId,
        mappingJson: { town: "city" },
        createdById: userId,
      },
    });

    expect(await findRunCaseDataChanges(run, db as DbClient)).toMatchObject([
      { parametersChanged: ["city"], rowValuesChanged: false },
    ]);
    expect(
      await findRunCaseDataChanges(run, db as DbClient, {
        withSensitiveValues: true,
      })
    ).toMatchObject([{ parametersChanged: ["city"], rowValuesChanged: true }]);
  });

  it("records an update without counting a value that the copy flagged until then", async () => {
    const { run, caseId, dataSetId, testRunCaseId } = await setUp();
    await db.testCaseParameter.updateMany({
      where: { testCaseId: caseId, name: "password" },
      data: { sensitive: false },
    });
    await rotatePassword(dataSetId);

    expect(await updateRunCaseData(run.id, testRunCaseId, tx)).toMatchObject({
      outcome: "updated",
      difference: { parametersChanged: ["password"], rowValuesChanged: false },
    });
  });

  it("records an update without counting sensitive values", async () => {
    const { run, dataSetId, testRunCaseId } = await setUp();
    await rotatePassword(dataSetId);

    const result = await updateRunCaseData(run.id, testRunCaseId, tx);

    expect(result).toEqual({
      outcome: "updated",
      iterationCount: 3,
      difference: null,
    });
    expect((await iterationsOf(testRunCaseId))[1].valuesJson).toEqual({
      username: "bob",
      password: "rotated",
    });
  });

  it("does not find a case of a run whose project is in the Trash", async () => {
    const { run, testRunCaseId } = await setUp();
    await db.projects.update({
      where: { id: projectId },
      data: { isDeleted: true },
    });
    try {
      expect(await updateRunCaseData(run.id, testRunCaseId, tx)).toEqual({
        outcome: "notFound",
      });
    } finally {
      await db.projects.update({
        where: { id: projectId },
        data: { isDeleted: false },
      });
    }
  });
});
