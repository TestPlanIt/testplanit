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

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { materializeIterations } from "~/lib/services/iterationFanOut";
import {
  findRunCaseDataChanges,
  updateRunCaseData,
} from "~/lib/services/runCaseDataChanges";
import type { DbClient, TxClient } from "~/lib/zenstack";
import { WorkflowScope } from "~/zenstack/models";

const describeIntegration =
  process.env.RUN_DB_INTEGRATION === "1" && process.env.DATABASE_URL
    ? describe
    : describe.skip;

const db = createRawDbClient();
const STAMP = `runcasedata-${Date.now()}`;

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
});
