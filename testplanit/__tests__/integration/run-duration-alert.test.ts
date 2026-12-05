// Live-DB proof of the figure the "run duration deviates" alert compares: a
// run's total duration, worked out from its results.
//
// The alert used to read TestRuns.elapsed, a column only an import from
// another tool fills, so for every other run it had nothing to evaluate and
// never fired. The duration is now the sum of the run's result times: a
// result recorded in the application with its step results, and an imported
// result. Only a real database can show the SQL adds the right rows.
//
// Run via (scratch DB only — never the .env DATABASE_URL):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/run-duration-alert.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { AlertEvaluationService } from "~/lib/services/alertEvaluation";
import { WorkflowScope } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const TAG = `rda-${Date.now().toString(36)}`;

interface Durations {
  loadRunDuration(runId: number): Promise<number | null>;
  loadPreviousRunDurations(
    rule: {
      scopeType: string;
      scopeText: string | null;
      scopeId: number | null;
    },
    run: { runId: number; projectId: number }
  ): Promise<Array<{ elapsed: number | null }>>;
}

describeIntegration("run duration for the deviation alert (live DB)", () => {
  let adminId: string;
  let projectId: number;
  let caseId: number;
  let stepId: number;
  let statusId: number;
  let runStateId: number;
  const runs: Record<string, number> = {};
  const service = new AlertEvaluationService(raw) as unknown as Durations;
  const projectRule = { scopeType: "PROJECT", scopeText: null, scopeId: null };

  const makeRun = async (
    label: string,
    completedMinutesAgo: number | null,
    elapsed: number | null = null
  ) => {
    const run = await raw.testRuns.create({
      data: {
        projectId,
        name: `${TAG}-${label}`,
        stateId: runStateId,
        createdById: adminId,
        elapsed,
        ...(completedMinutesAgo === null
          ? {}
          : {
              isCompleted: true,
              completedAt: new Date(Date.now() - completedMinutesAgo * 60_000),
            }),
      },
    });
    runs[label] = run.id;
    return run.id;
  };

  const addImported = async (runId: number, times: Array<number | null>) => {
    const suite = await raw.jUnitTestSuite.create({
      data: {
        name: `${TAG}-suite-${runId}`,
        testRunId: runId,
        createdById: adminId,
      },
    });
    for (const time of times) {
      await raw.jUnitTestResult.create({
        data: {
          type: "PASSED",
          time,
          repositoryCaseId: caseId,
          testSuiteId: suite.id,
          createdById: adminId,
        },
      });
    }
  };

  const addManual = async (
    runId: number,
    results: Array<{
      elapsed: number | null;
      steps?: number[];
      deleted?: boolean;
    }>
  ) => {
    const runCase = await raw.testRunCases.create({
      data: { testRunId: runId, repositoryCaseId: caseId, order: 0 },
    });
    for (const entry of results) {
      const result = await raw.testRunResults.create({
        data: {
          testRunId: runId,
          testRunCaseId: runCase.id,
          statusId,
          executedById: adminId,
          elapsed: entry.elapsed,
          isDeleted: entry.deleted ?? false,
        },
      });
      for (const stepElapsed of entry.steps ?? []) {
        await raw.testRunStepResults.create({
          data: {
            testRunResultId: result.id,
            stepId,
            statusId,
            elapsed: stepElapsed,
          },
        });
      }
    }
  };

  beforeAll(async () => {
    const [{ current_database: dbName }] = await raw.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (!dbName.startsWith("tpi_")) {
      throw new Error(
        `refusing to run against database "${dbName}" — this suite only runs against a tpi_* scratch DB, never \`ew\``
      );
    }

    const role = await raw.roles.findFirstOrThrow({
      where: { isDefault: true, isDeleted: false },
    });
    const template = await raw.templates.findFirstOrThrow({
      where: { isDeleted: false },
    });
    const status = await raw.status.findFirstOrThrow({
      where: { isDeleted: false },
    });
    statusId = status.id;
    const caseState = await raw.workflows.findFirstOrThrow({
      where: { scope: WorkflowScope.CASES, isDeleted: false },
    });
    const runState = await raw.workflows.findFirstOrThrow({
      where: { scope: WorkflowScope.RUNS, isDeleted: false },
    });
    runStateId = runState.id;

    const admin = await raw.user.create({
      data: {
        email: `${TAG}-admin@example.com`,
        name: `Run Duration ${TAG}`,
        authMethod: "INTERNAL",
        access: "ADMIN",
        accessSource: "MANUAL",
        roleId: role.id,
        password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
      },
    });
    adminId = admin.id;
    const project = await raw.projects.create({
      data: { name: `${TAG}-project`, createdBy: adminId },
    });
    projectId = project.id;
    const repository = await raw.repositories.create({ data: { projectId } });
    const folder = await raw.repositoryFolders.create({
      data: {
        projectId,
        repositoryId: repository.id,
        name: `${TAG}-folder`,
        creatorId: adminId,
      },
    });
    const testCase = await raw.repositoryCases.create({
      data: {
        projectId,
        repositoryId: repository.id,
        folderId: folder.id,
        templateId: template.id,
        stateId: caseState.id,
        name: `${TAG}-case`,
        creatorId: adminId,
      },
    });
    caseId = testCase.id;
    const step = await raw.steps.create({ data: { testCaseId: caseId } });
    stepId = step.id;

    // Imported results only: 100.5 + 200. An untimed result adds nothing.
    await addImported(await makeRun("imported", 40), [100.5, 200, null]);
    // A manual result with two timed steps: 60 + 20 + 10. A deleted result
    // does not count.
    await addManual(await makeRun("manual", 30), [
      { elapsed: 60, steps: [20, 10] },
      { elapsed: 999, deleted: true },
    ]);
    // Nothing timed at all: this run has no duration.
    await addImported(await makeRun("untimed", 20), [null]);
    // A duration stored on the run (an import from another tool) wins.
    await addImported(await makeRun("stored", 10, 500), [10]);
    // Still open: never part of the history.
    await addImported(await makeRun("open", null), [70]);
    // The run under evaluation: imported and manual results together.
    const current = await makeRun("current", 0);
    await addImported(current, [50]);
    await addManual(current, [{ elapsed: 25 }]);
  }, 120_000);

  afterAll(async () => {
    if (projectId) await raw.projects.deleteMany({ where: { id: projectId } });
    if (adminId) await raw.user.deleteMany({ where: { id: adminId } });
    await raw.$disconnect();
  });

  it("adds up a run's imported and manual result times", async () => {
    expect(await service.loadRunDuration(runs.imported)).toBe(300.5);
    expect(await service.loadRunDuration(runs.manual)).toBe(90);
    expect(await service.loadRunDuration(runs.current)).toBe(75);
  });

  it("prefers a duration stored on the run", async () => {
    expect(await service.loadRunDuration(runs.stored)).toBe(500);
  });

  it("gives a run with no timed results no duration", async () => {
    expect(await service.loadRunDuration(runs.untimed)).toBeNull();
  });

  it("compares against the earlier completed runs that have a duration, newest first", async () => {
    const previous = await service.loadPreviousRunDurations(projectRule, {
      runId: runs.current,
      projectId,
    });
    expect(previous.map((sample) => sample.elapsed)).toEqual([500, 90, 300.5]);
  });

  it("narrows the earlier runs to the rule's run name", async () => {
    const previous = await service.loadPreviousRunDurations(
      { scopeType: "RUN_NAME", scopeText: "-manual", scopeId: null },
      { runId: runs.current, projectId }
    );
    expect(previous.map((sample) => sample.elapsed)).toEqual([90]);
  });
});
