// Live-DB proof that the results of a deleted test run, and of a deleted
// session, are frozen until the run or session is restored: nobody can add,
// change or delete one through the model API, system administrators included.
//
// Each write goes through the policy client as a system administrator, the
// user the other rules deny least, and the outcome is read back with the raw
// client. The same writes are made on a live run and session first, so a
// refusal on the deleted one is the lock and not a rule that refuses
// everything.
//
// Run via (scratch DB only — never the .env DATABASE_URL):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/deleted-run-lock.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { getAuthDb } from "~/lib/zenstack";
import { WorkflowScope } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const TAG = `drl-${Date.now().toString(36)}`;

type PolicyDb = Awaited<ReturnType<typeof getAuthDb>>;

interface RunFixture {
  runId: number;
  runCaseId: number;
  resultId: number;
  stepResultId: number;
}

interface SessionFixture {
  sessionId: number;
  resultId: number;
}

describeIntegration(
  "a deleted run's and session's results are frozen (live DB)",
  () => {
    let adminDb: PolicyDb;
    let adminId: string;
    let projectId: number;
    let stepId: number;
    let statusId: number;
    let liveRun: RunFixture;
    let deletedRun: RunFixture;
    let liveSession: SessionFixture;
    let deletedSession: SessionFixture;

    const refused = async (write: () => Promise<unknown>) => {
      let error: unknown = null;
      try {
        await write();
      } catch (err) {
        error = err;
      }
      return error;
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
      const sessionState = await raw.workflows.findFirstOrThrow({
        where: { scope: WorkflowScope.SESSIONS, isDeleted: false },
      });

      const admin = await raw.user.create({
        data: {
          email: `${TAG}-admin@example.com`,
          name: `Deleted Run Lock ${TAG}`,
          authMethod: "INTERNAL",
          access: "ADMIN",
          accessSource: "MANUAL",
          roleId: role.id,
          password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
        },
      });
      adminId = admin.id;
      adminDb = await getAuthDb(
        await raw.user.findUniqueOrThrow({
          where: { id: adminId },
          include: { role: { include: { rolePermissions: true } } },
        })
      );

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
      stepId = (
        await raw.steps.create({ data: { testCaseId: testCase.id, order: 0 } })
      ).id;

      const makeRun = async (label: string): Promise<RunFixture> => {
        const run = await raw.testRuns.create({
          data: {
            projectId,
            name: `${TAG}-${label}-run`,
            stateId: runState.id,
            createdById: adminId,
          },
        });
        const runCase = await raw.testRunCases.create({
          data: { testRunId: run.id, repositoryCaseId: testCase.id, order: 0 },
        });
        const result = await raw.testRunResults.create({
          data: {
            testRunId: run.id,
            testRunCaseId: runCase.id,
            statusId,
            executedById: adminId,
          },
        });
        const stepResult = await raw.testRunStepResults.create({
          data: { testRunResultId: result.id, stepId, statusId },
        });
        return {
          runId: run.id,
          runCaseId: runCase.id,
          resultId: result.id,
          stepResultId: stepResult.id,
        };
      };
      const makeSession = async (label: string): Promise<SessionFixture> => {
        const session = await raw.sessions.create({
          data: {
            projectId,
            name: `${TAG}-${label}-session`,
            templateId: template.id,
            stateId: sessionState.id,
            createdById: adminId,
          },
        });
        const result = await raw.sessionResults.create({
          data: { sessionId: session.id, statusId, createdById: adminId },
        });
        return { sessionId: session.id, resultId: result.id };
      };

      liveRun = await makeRun("live");
      deletedRun = await makeRun("deleted");
      await raw.testRuns.update({
        where: { id: deletedRun.runId },
        data: { isDeleted: true },
      });
      liveSession = await makeSession("live");
      deletedSession = await makeSession("deleted");
      await raw.sessions.update({
        where: { id: deletedSession.sessionId },
        data: { isDeleted: true },
      });
    }, 120_000);

    afterAll(async () => {
      if (projectId)
        await raw.projects.deleteMany({ where: { id: projectId } });
      if (adminId) await raw.user.deleteMany({ where: { id: adminId } });
      await raw.$disconnect();
    });

    const newResult = (run: RunFixture) => ({
      testRunId: run.runId,
      testRunCaseId: run.runCaseId,
      statusId,
      executedById: adminId,
    });

    describe("on a live run and session, an administrator", () => {
      it("can change, add and delete a result and a step result", async () => {
        await adminDb.testRunResults.update({
          where: { id: liveRun.resultId },
          data: { elapsed: 5 },
        });
        await adminDb.testRunStepResults.update({
          where: { id: liveRun.stepResultId },
          data: { elapsed: 5 },
        });
        const added = await adminDb.testRunResults.create({
          data: newResult(liveRun),
        });
        await adminDb.testRunResults.delete({ where: { id: added.id } });

        const result = await raw.testRunResults.findUniqueOrThrow({
          where: { id: liveRun.resultId },
        });
        const stepResult = await raw.testRunStepResults.findUniqueOrThrow({
          where: { id: liveRun.stepResultId },
        });
        expect(result.elapsed).toBe(5);
        expect(stepResult.elapsed).toBe(5);
        expect(
          await raw.testRunResults.findUnique({ where: { id: added.id } })
        ).toBeNull();
      });

      it("can change, add and delete a session result", async () => {
        await adminDb.sessionResults.update({
          where: { id: liveSession.resultId },
          data: { elapsed: 5 },
        });
        const added = await adminDb.sessionResults.create({
          data: {
            sessionId: liveSession.sessionId,
            statusId,
            createdById: adminId,
          },
        });
        await adminDb.sessionResults.delete({ where: { id: added.id } });

        const result = await raw.sessionResults.findUniqueOrThrow({
          where: { id: liveSession.resultId },
        });
        expect(result.elapsed).toBe(5);
        expect(
          await raw.sessionResults.findUnique({ where: { id: added.id } })
        ).toBeNull();
      });
    });

    describe("on a deleted run, even an administrator", () => {
      it("cannot change a result, alone or through updateMany", async () => {
        expect(
          await refused(() =>
            adminDb.testRunResults.update({
              where: { id: deletedRun.resultId },
              data: { elapsed: 9 },
            })
          )
        ).not.toBeNull();
        await refused(() =>
          adminDb.testRunResults.updateMany({
            where: { id: deletedRun.resultId },
            data: { elapsed: 9 },
          })
        );

        const result = await raw.testRunResults.findUniqueOrThrow({
          where: { id: deletedRun.resultId },
        });
        expect(result.elapsed).toBeNull();
      });

      it("cannot add a result", async () => {
        expect(
          await refused(() =>
            adminDb.testRunResults.create({ data: newResult(deletedRun) })
          )
        ).not.toBeNull();
        expect(
          await raw.testRunResults.count({
            where: { testRunId: deletedRun.runId },
          })
        ).toBe(1);
      });

      it("cannot delete a result, or mark it deleted", async () => {
        expect(
          await refused(() =>
            adminDb.testRunResults.delete({
              where: { id: deletedRun.resultId },
            })
          )
        ).not.toBeNull();
        expect(
          await refused(() =>
            adminDb.testRunResults.update({
              where: { id: deletedRun.resultId },
              data: { isDeleted: true },
            })
          )
        ).not.toBeNull();

        const result = await raw.testRunResults.findUniqueOrThrow({
          where: { id: deletedRun.resultId },
        });
        expect(result.isDeleted).toBe(false);
      });

      it("cannot change, add or delete a step result", async () => {
        expect(
          await refused(() =>
            adminDb.testRunStepResults.update({
              where: { id: deletedRun.stepResultId },
              data: { elapsed: 9 },
            })
          )
        ).not.toBeNull();
        expect(
          await refused(() =>
            adminDb.testRunStepResults.create({
              data: {
                testRunResultId: deletedRun.resultId,
                stepId,
                statusId,
              },
            })
          )
        ).not.toBeNull();
        expect(
          await refused(() =>
            adminDb.testRunStepResults.delete({
              where: { id: deletedRun.stepResultId },
            })
          )
        ).not.toBeNull();

        const stepResults = await raw.testRunStepResults.findMany({
          where: { testRunResultId: deletedRun.resultId },
        });
        expect(stepResults).toHaveLength(1);
        expect(stepResults[0].elapsed).toBeNull();
      });

      it("can change a result again once the run is restored", async () => {
        await raw.testRuns.update({
          where: { id: deletedRun.runId },
          data: { isDeleted: false },
        });
        try {
          await adminDb.testRunResults.update({
            where: { id: deletedRun.resultId },
            data: { elapsed: 7 },
          });
          const result = await raw.testRunResults.findUniqueOrThrow({
            where: { id: deletedRun.resultId },
          });
          expect(result.elapsed).toBe(7);
        } finally {
          await raw.testRunResults.update({
            where: { id: deletedRun.resultId },
            data: { elapsed: null },
          });
          await raw.testRuns.update({
            where: { id: deletedRun.runId },
            data: { isDeleted: true },
          });
        }
      });
    });

    describe("on a deleted session, even an administrator", () => {
      it("cannot change, add or delete a session result", async () => {
        expect(
          await refused(() =>
            adminDb.sessionResults.update({
              where: { id: deletedSession.resultId },
              data: { elapsed: 9 },
            })
          )
        ).not.toBeNull();
        expect(
          await refused(() =>
            adminDb.sessionResults.create({
              data: {
                sessionId: deletedSession.sessionId,
                statusId,
                createdById: adminId,
              },
            })
          )
        ).not.toBeNull();
        expect(
          await refused(() =>
            adminDb.sessionResults.delete({
              where: { id: deletedSession.resultId },
            })
          )
        ).not.toBeNull();

        const results = await raw.sessionResults.findMany({
          where: { sessionId: deletedSession.sessionId },
        });
        expect(results).toHaveLength(1);
        expect(results[0].elapsed).toBeNull();
      });
    });
  }
);
