// Live-DB proof that a deleted test run and a deleted session are frozen until
// restored: nobody can add, change or delete their results, the field values
// and files of those results, the run's cases, its imported results or its own
// files through the model API, system administrators included.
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
  suiteId: number;
  junitResultId: number;
  fieldValueId: number;
  runAttachmentId: number;
  resultAttachmentId: number;
  junitAttachmentId: number;
}

interface SessionFixture {
  sessionId: number;
  resultId: number;
  fieldValueId: number;
  sessionAttachmentId: number;
  resultAttachmentId: number;
}

describeIntegration(
  "a deleted run's and session's results are frozen (live DB)",
  () => {
    let adminDb: PolicyDb;
    let adminId: string;
    let projectId: number;
    let caseId: number;
    let otherCaseId: number;
    let stepId: number;
    let statusId: number;
    let fieldId: number;
    let createdFieldId: number | null = null;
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
      caseId = testCase.id;
      otherCaseId = (
        await raw.repositoryCases.create({
          data: {
            projectId,
            repositoryId: repository.id,
            folderId: folder.id,
            templateId: template.id,
            stateId: caseState.id,
            name: `${TAG}-other-case`,
            creatorId: adminId,
          },
        })
      ).id;
      stepId = (
        await raw.steps.create({ data: { testCaseId: testCase.id, order: 0 } })
      ).id;

      const existingField = await raw.resultFields.findFirst({
        where: { isDeleted: false },
      });
      if (existingField) {
        fieldId = existingField.id;
      } else {
        const fieldType = await raw.caseFieldTypes.findFirstOrThrow();
        const field = await raw.resultFields.create({
          data: {
            displayName: `${TAG} score`,
            systemName: `${TAG.replace(/-/g, "_")}_score`,
            typeId: fieldType.id,
          },
        });
        fieldId = field.id;
        createdFieldId = field.id;
      }

      const attach = (label: string, owner: Record<string, number>) =>
        raw.attachments.create({
          data: {
            url: `https://files.example.invalid/${TAG}/${label}`,
            name: "evidence.json",
            mimeType: "application/json",
            size: BigInt(12),
            createdById: adminId,
            ...owner,
          },
        });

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
        const suite = await raw.jUnitTestSuite.create({
          data: {
            name: `${TAG}-${label}-suite`,
            testRunId: run.id,
            createdById: adminId,
          },
        });
        const junitResult = await raw.jUnitTestResult.create({
          data: {
            type: "FAILURE",
            message: "original",
            repositoryCaseId: testCase.id,
            testSuiteId: suite.id,
            createdById: adminId,
          },
        });
        const fieldValue = await raw.resultFieldValues.create({
          data: { fieldId, testRunResultsId: result.id, value: "0.91" },
        });
        return {
          runId: run.id,
          runCaseId: runCase.id,
          resultId: result.id,
          stepResultId: stepResult.id,
          suiteId: suite.id,
          junitResultId: junitResult.id,
          fieldValueId: fieldValue.id,
          runAttachmentId: (await attach(label, { testRunsId: run.id })).id,
          resultAttachmentId: (
            await attach(label, { testRunResultsId: result.id })
          ).id,
          junitAttachmentId: (
            await attach(label, { junitTestResultId: junitResult.id })
          ).id,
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
        const fieldValue = await raw.resultFieldValues.create({
          data: { fieldId, sessionResultsId: result.id, value: "0.91" },
        });
        return {
          sessionId: session.id,
          resultId: result.id,
          fieldValueId: fieldValue.id,
          sessionAttachmentId: (await attach(label, { sessionId: session.id }))
            .id,
          resultAttachmentId: (
            await attach(label, { sessionResultsId: result.id })
          ).id,
        };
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
      if (createdFieldId !== null) {
        await raw.resultFields.deleteMany({ where: { id: createdFieldId } });
      }
      if (adminId) await raw.user.deleteMany({ where: { id: adminId } });
      await raw.$disconnect();
    });

    const newResult = (run: RunFixture) => ({
      testRunId: run.runId,
      testRunCaseId: run.runCaseId,
      statusId,
      executedById: adminId,
    });

    const newAttachment = (owner: Record<string, unknown>) => ({
      url: `https://files.example.invalid/${TAG}/late`,
      name: "late.pdf",
      mimeType: "application/pdf",
      size: BigInt(20),
      createdBy: { connect: { id: adminId } },
      ...owner,
    });

    const attachment = (id: number) =>
      raw.attachments.findUnique({ where: { id } });

    /** Every write below must be refused and leave the row as it was. */
    const expectAllRefused = async (writes: Array<() => Promise<unknown>>) => {
      for (const write of writes) {
        expect(await refused(write)).not.toBeNull();
      }
    };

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

      it("can change, add and remove a run case", async () => {
        await adminDb.testRunCases.update({
          where: { id: liveRun.runCaseId },
          data: { order: 3 },
        });
        const added = await adminDb.testRunCases.create({
          data: {
            testRunId: liveRun.runId,
            repositoryCaseId: otherCaseId,
            order: 1,
          },
        });
        await adminDb.testRunCases.delete({ where: { id: added.id } });

        expect(
          (
            await raw.testRunCases.findUniqueOrThrow({
              where: { id: liveRun.runCaseId },
            })
          ).order
        ).toBe(3);
        expect(
          await raw.testRunCases.findUnique({ where: { id: added.id } })
        ).toBeNull();
      });

      it("can change an imported result, a suite and a field value", async () => {
        await adminDb.jUnitTestResult.update({
          where: { id: liveRun.junitResultId },
          data: { message: "changed" },
        });
        await adminDb.jUnitTestSuite.update({
          where: { id: liveRun.suiteId },
          data: { name: `${TAG}-live-suite-renamed` },
        });
        await adminDb.resultFieldValues.update({
          where: { id: liveRun.fieldValueId },
          data: { value: "0.42" },
        });
        await adminDb.resultFieldValues.update({
          where: { id: liveSession.fieldValueId },
          data: { value: "0.42" },
        });

        expect(
          (
            await raw.jUnitTestResult.findUniqueOrThrow({
              where: { id: liveRun.junitResultId },
            })
          ).message
        ).toBe("changed");
        expect(
          (
            await raw.resultFieldValues.findUniqueOrThrow({
              where: { id: liveRun.fieldValueId },
            })
          ).value
        ).toBe("0.42");
        expect(
          (
            await raw.resultFieldValues.findUniqueOrThrow({
              where: { id: liveSession.fieldValueId },
            })
          ).value
        ).toBe("0.42");
      });

      it("can add, rename and remove files of a run, a session and their results", async () => {
        const added = await adminDb.attachments.create({
          data: newAttachment({
            testRuns: { connect: { id: liveRun.runId } },
          }),
        });
        const ids = [
          liveRun.runAttachmentId,
          liveRun.resultAttachmentId,
          liveRun.junitAttachmentId,
          liveSession.sessionAttachmentId,
          liveSession.resultAttachmentId,
        ];
        for (const id of ids) {
          await adminDb.attachments.update({
            where: { id },
            data: { name: "renamed.json" },
          });
        }
        await adminDb.attachments.delete({ where: { id: added.id } });

        for (const id of ids) {
          expect((await attachment(id))?.name).toBe("renamed.json");
        }
        expect(await attachment(added.id)).toBeNull();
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

      it("cannot change, add or remove a run case", async () => {
        await expectAllRefused([
          () =>
            adminDb.testRunCases.update({
              where: { id: deletedRun.runCaseId },
              data: { order: 3 },
            }),
          () =>
            adminDb.testRunCases.update({
              where: { id: deletedRun.runCaseId },
              data: { isDeleted: true },
            }),
          () =>
            adminDb.testRunCases.create({
              data: {
                testRunId: deletedRun.runId,
                repositoryCaseId: otherCaseId,
                order: 1,
              },
            }),
          () =>
            adminDb.testRunCases.delete({
              where: { id: deletedRun.runCaseId },
            }),
        ]);
        await refused(() =>
          adminDb.testRunCases.updateMany({
            where: { testRunId: deletedRun.runId },
            data: { order: 3 },
          })
        );

        const runCases = await raw.testRunCases.findMany({
          where: { testRunId: deletedRun.runId },
        });
        expect(runCases).toHaveLength(1);
        expect(runCases[0].order).toBe(0);
        expect(runCases[0].isDeleted).toBe(false);
      });

      it("cannot change, add or delete an imported result or its suite", async () => {
        await expectAllRefused([
          () =>
            adminDb.jUnitTestResult.update({
              where: { id: deletedRun.junitResultId },
              data: { message: "changed" },
            }),
          () =>
            adminDb.jUnitTestResult.create({
              data: {
                type: "PASSED",
                repositoryCaseId: caseId,
                testSuiteId: deletedRun.suiteId,
                createdById: adminId,
              },
            }),
          () =>
            adminDb.jUnitTestResult.delete({
              where: { id: deletedRun.junitResultId },
            }),
          () =>
            adminDb.jUnitTestSuite.update({
              where: { id: deletedRun.suiteId },
              data: { name: `${TAG}-deleted-suite-renamed` },
            }),
          () =>
            adminDb.jUnitTestSuite.create({
              data: {
                name: `${TAG}-late-suite`,
                testRunId: deletedRun.runId,
                createdById: adminId,
              },
            }),
          () =>
            adminDb.jUnitTestSuite.delete({
              where: { id: deletedRun.suiteId },
            }),
        ]);

        const suites = await raw.jUnitTestSuite.findMany({
          where: { testRunId: deletedRun.runId },
          include: { results: true },
        });
        expect(suites).toHaveLength(1);
        expect(suites[0].name).toBe(`${TAG}-deleted-suite`);
        expect(suites[0].results).toHaveLength(1);
        expect(suites[0].results[0].message).toBe("original");
      });

      it("cannot change, add or delete a result's field value", async () => {
        await expectAllRefused([
          () =>
            adminDb.resultFieldValues.update({
              where: { id: deletedRun.fieldValueId },
              data: { value: "0.42" },
            }),
          () =>
            adminDb.resultFieldValues.create({
              data: {
                fieldId,
                testRunResultsId: deletedRun.resultId,
                value: "0.5",
              },
            }),
          () =>
            adminDb.resultFieldValues.delete({
              where: { id: deletedRun.fieldValueId },
            }),
        ]);

        const values = await raw.resultFieldValues.findMany({
          where: { testRunResultsId: deletedRun.resultId },
        });
        expect(values).toHaveLength(1);
        expect(values[0].value).toBe("0.91");
      });

      it("cannot add, rename or remove a file of the run or of its results", async () => {
        const existing = [
          deletedRun.runAttachmentId,
          deletedRun.resultAttachmentId,
          deletedRun.junitAttachmentId,
        ];
        await expectAllRefused([
          ...existing.flatMap((id) => [
            () =>
              adminDb.attachments.update({
                where: { id },
                data: { name: "renamed.json" },
              }),
            () =>
              adminDb.attachments.update({
                where: { id },
                data: { isDeleted: true },
              }),
            () => adminDb.attachments.delete({ where: { id } }),
          ]),
          () =>
            adminDb.attachments.create({
              data: newAttachment({
                testRuns: { connect: { id: deletedRun.runId } },
              }),
            }),
          () =>
            adminDb.attachments.create({
              data: newAttachment({
                testRunResults: { connect: { id: deletedRun.resultId } },
              }),
            }),
          () =>
            adminDb.attachments.create({
              data: newAttachment({
                junitTestResult: { connect: { id: deletedRun.junitResultId } },
              }),
            }),
        ]);

        for (const id of existing) {
          const row = await attachment(id);
          expect(row?.name).toBe("evidence.json");
          expect(row?.isDeleted).toBe(false);
        }
        expect(
          await raw.attachments.count({
            where: {
              OR: [
                { testRunsId: deletedRun.runId },
                { testRunResultsId: deletedRun.resultId },
                { junitTestResultId: deletedRun.junitResultId },
              ],
            },
          })
        ).toBe(3);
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

    describe("the application's own upkeep", () => {
      it("still takes a case that went back to Not Started out of a run in the Trash", async () => {
        const notStarted = await raw.workflows.findFirstOrThrow({
          where: {
            scope: WorkflowScope.CASES,
            workflowType: "NOT_STARTED",
            isDeleted: false,
          },
        });
        const started = await raw.workflows.findFirstOrThrow({
          where: {
            scope: WorkflowScope.CASES,
            workflowType: { not: "NOT_STARTED" },
            isDeleted: false,
          },
        });
        const before = await raw.repositoryCases.findMany({
          where: { id: { in: [caseId, otherCaseId] } },
          select: { id: true, stateId: true },
        });
        await raw.repositoryCases.updateMany({
          where: { id: { in: [caseId, otherCaseId] } },
          data: { stateId: started.id },
        });
        await raw.projects.update({
          where: { id: projectId },
          data: { excludeNotStartedFromRuns: true },
        });
        const unexecuted = await Promise.all(
          [liveRun, deletedRun].map((run) =>
            raw.testRunCases.create({
              data: {
                testRunId: run.runId,
                repositoryCaseId: otherCaseId,
                order: 5,
              },
            })
          )
        );

        try {
          for (const id of [caseId, otherCaseId]) {
            await adminDb.repositoryCases.update({
              where: { id },
              data: { stateId: notStarted.id },
            });
          }

          const isDeleted = async (id: number) =>
            (await raw.testRunCases.findUniqueOrThrow({ where: { id } }))
              .isDeleted;
          // Never executed: gone from the live run and from the deleted one.
          expect(await isDeleted(unexecuted[0].id)).toBe(true);
          expect(await isDeleted(unexecuted[1].id)).toBe(true);
          // Has a result: stays in both.
          expect(await isDeleted(liveRun.runCaseId)).toBe(false);
          expect(await isDeleted(deletedRun.runCaseId)).toBe(false);
        } finally {
          await raw.testRunCases.deleteMany({
            where: { id: { in: unexecuted.map((row) => row.id) } },
          });
          await raw.projects.update({
            where: { id: projectId },
            data: { excludeNotStartedFromRuns: false },
          });
          for (const row of before) {
            await raw.repositoryCases.update({
              where: { id: row.id },
              data: { stateId: row.stateId },
            });
          }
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

      it("cannot change, add or delete a session result's field value", async () => {
        await expectAllRefused([
          () =>
            adminDb.resultFieldValues.update({
              where: { id: deletedSession.fieldValueId },
              data: { value: "0.42" },
            }),
          () =>
            adminDb.resultFieldValues.create({
              data: {
                fieldId,
                sessionResultsId: deletedSession.resultId,
                value: "0.5",
              },
            }),
          () =>
            adminDb.resultFieldValues.delete({
              where: { id: deletedSession.fieldValueId },
            }),
        ]);

        const values = await raw.resultFieldValues.findMany({
          where: { sessionResultsId: deletedSession.resultId },
        });
        expect(values).toHaveLength(1);
        expect(values[0].value).toBe("0.91");
      });

      it("cannot add, rename or remove a file of the session or of its results", async () => {
        const existing = [
          deletedSession.sessionAttachmentId,
          deletedSession.resultAttachmentId,
        ];
        await expectAllRefused([
          ...existing.flatMap((id) => [
            () =>
              adminDb.attachments.update({
                where: { id },
                data: { name: "renamed.json" },
              }),
            () => adminDb.attachments.delete({ where: { id } }),
          ]),
          () =>
            adminDb.attachments.create({
              data: newAttachment({
                session: { connect: { id: deletedSession.sessionId } },
              }),
            }),
          () =>
            adminDb.attachments.create({
              data: newAttachment({
                sessionResults: { connect: { id: deletedSession.resultId } },
              }),
            }),
        ]);

        for (const id of existing) {
          expect((await attachment(id))?.name).toBe("evidence.json");
        }
        expect(
          await raw.attachments.count({
            where: {
              OR: [
                { sessionId: deletedSession.sessionId },
                { sessionResultsId: deletedSession.resultId },
              ],
            },
          })
        ).toBe(2);
      });
    });
  }
);
