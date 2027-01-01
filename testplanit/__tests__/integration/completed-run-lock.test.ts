// Live-DB proof that a completed run's results are frozen for every user,
// system administrators included, whichever kind of result they are.
//
// The lock on results recorded in the application (TestRunResults and their
// step results) is covered by the access-rule suites. This suite covers the
// parts those leave out: results that arrived by import or reporter
// (JUnitTestSuite / JUnitTestResult) and a result's custom field values
// (ResultFieldValues). Before these rules, an administrator could change or
// delete any of them on a completed run through the model API.
//
// Each write goes through the policy client as a system administrator, the
// user the other rules deny least, and the outcome is read back with the raw
// client. The same writes are made on an open run first, so a refusal on the
// completed one is the lock and not a rule that refuses everything.
//
// Run via (scratch DB only — never the .env DATABASE_URL):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/completed-run-lock.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  runWithModelApiWriteGate,
  type ModelApiWriteGate,
} from "~/lib/modelApiWriteGate";
import { createRawDbClient } from "~/lib/rawDbClient";
import { getAuthDb } from "~/lib/zenstack";
import { WorkflowScope } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const TAG = `crl-${Date.now().toString(36)}`;

type PolicyDb = Awaited<ReturnType<typeof getAuthDb>>;

interface RunFixture {
  runId: number;
  suiteId: number;
  junitResultId: number;
  resultId: number;
  fieldValueId: number;
  runAttachmentId: number;
  resultAttachmentId: number;
  junitAttachmentId: number;
}

describeIntegration("a completed run's results are frozen (live DB)", () => {
  let adminDb: PolicyDb;
  let adminId: string;
  let projectId: number;
  let caseId: number;
  let fieldId: number;
  let tagId: number;
  let attachedTagId: number;
  let linkedIssueId: number;
  let lateIssueId: number;
  let otherRunStateId: number;
  let usageId: string;
  let createdFieldId: number | null = null;
  let open: RunFixture;
  let completed: RunFixture;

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
    const caseState = await raw.workflows.findFirstOrThrow({
      where: { scope: WorkflowScope.CASES, isDeleted: false },
    });
    const runState = await raw.workflows.findFirstOrThrow({
      where: { scope: WorkflowScope.RUNS, isDeleted: false },
    });

    const admin = await raw.user.create({
      data: {
        email: `${TAG}-admin@example.com`,
        name: `Completed Run Lock ${TAG}`,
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

    tagId = (await raw.tags.create({ data: { name: `${TAG}-late-tag` } })).id;
    attachedTagId = (await raw.tags.create({ data: { name: `${TAG}-tag` } }))
      .id;

    const makeIssue = async (label: string) =>
      (
        await raw.issue.create({
          data: {
            name: `${TAG}-${label}`,
            title: `${TAG} ${label}`,
            projectId,
            createdById: adminId,
          },
        })
      ).id;
    linkedIssueId = await makeIssue("linked-issue");
    lateIssueId = await makeIssue("late-issue");
    otherRunStateId = (
      await raw.workflows.findFirstOrThrow({
        where: {
          scope: WorkflowScope.RUNS,
          isDeleted: false,
          id: { not: runState.id },
        },
      })
    ).id;
    usageId = (
      await raw.llmUsage.create({
        data: {
          userId: adminId,
          projectId,
          feature: "test_case_generation",
          model: "model-x",
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
          inputCost: 0.001 as never,
          outputCost: 0.001 as never,
          totalCost: 0.002 as never,
          latency: 800,
          success: true,
        },
      })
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
          repositoryCaseId: caseId,
          testSuiteId: suite.id,
          createdById: adminId,
        },
      });
      const runCase = await raw.testRunCases.create({
        data: { testRunId: run.id, repositoryCaseId: caseId, order: 0 },
      });
      const result = await raw.testRunResults.create({
        data: {
          testRunId: run.id,
          testRunCaseId: runCase.id,
          statusId: status.id,
          executedById: adminId,
        },
      });
      const fieldValue = await raw.resultFieldValues.create({
        data: { fieldId, testRunResultsId: result.id, value: "0.91" },
      });
      const attach = (owner: Record<string, number>) =>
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
      const runAttachment = await attach({ testRunsId: run.id });
      const resultAttachment = await attach({ testRunResultsId: result.id });
      const junitAttachment = await attach({
        junitTestResultId: junitResult.id,
      });
      await raw.testRuns.update({
        where: { id: run.id },
        data: {
          tags: { connect: { id: attachedTagId } },
          issues: { connect: { id: linkedIssueId } },
        },
      });
      return {
        runId: run.id,
        suiteId: suite.id,
        junitResultId: junitResult.id,
        resultId: result.id,
        fieldValueId: fieldValue.id,
        runAttachmentId: runAttachment.id,
        resultAttachmentId: resultAttachment.id,
        junitAttachmentId: junitAttachment.id,
      };
    };

    open = await makeRun("open");
    completed = await makeRun("completed");
    await raw.testRuns.update({
      where: { id: completed.runId },
      data: { isCompleted: true, completedAt: new Date() },
    });
  }, 120_000);

  afterAll(async () => {
    if (projectId) await raw.projects.deleteMany({ where: { id: projectId } });
    if (usageId) await raw.llmUsage.deleteMany({ where: { id: usageId } });
    if (createdFieldId !== null) {
      await raw.resultFields.deleteMany({ where: { id: createdFieldId } });
    }
    await raw.tags.deleteMany({
      where: { id: { in: [tagId, attachedTagId].filter(Boolean) } },
    });
    if (adminId) await raw.user.deleteMany({ where: { id: adminId } });
    await raw.$disconnect();
  });

  const run = (id: number) =>
    raw.testRuns.findUniqueOrThrow({
      where: { id },
      include: {
        tags: { select: { id: true } },
        issues: { select: { id: true }, orderBy: { id: "asc" } },
      },
    });
  const issueIds = async (id: number) =>
    (await run(id)).issues.map((issue) => issue.id);
  const attachment = (id: number) =>
    raw.attachments.findUnique({ where: { id } });
  const newAttachment = (owner: Record<string, unknown>) => ({
    url: `https://files.example.invalid/${TAG}/late`,
    name: "sign-off.pdf",
    mimeType: "application/pdf",
    size: BigInt(20),
    createdBy: { connect: { id: adminId } },
    ...owner,
  });

  describe("on an open run, an administrator", () => {
    it("can change an imported result and a field value", async () => {
      await adminDb.jUnitTestResult.update({
        where: { id: open.junitResultId },
        data: { message: "changed" },
      });
      await adminDb.jUnitTestSuite.update({
        where: { id: open.suiteId },
        data: { name: `${TAG}-open-suite-renamed` },
      });
      await adminDb.resultFieldValues.update({
        where: { id: open.fieldValueId },
        data: { value: "0.42" },
      });

      expect(
        (
          await raw.jUnitTestResult.findUniqueOrThrow({
            where: { id: open.junitResultId },
          })
        ).message
      ).toBe("changed");
      expect(
        (
          await raw.resultFieldValues.findUniqueOrThrow({
            where: { id: open.fieldValueId },
          })
        ).value
      ).toBe("0.42");
    });

    it("can add and delete an imported result", async () => {
      const added = await adminDb.jUnitTestResult.create({
        data: {
          type: "PASSED",
          repositoryCaseId: caseId,
          testSuiteId: open.suiteId,
          createdById: adminId,
        },
      });
      await adminDb.jUnitTestResult.delete({ where: { id: added.id } });
      expect(
        await raw.jUnitTestResult.findUnique({ where: { id: added.id } })
      ).toBeNull();
    });
  });

  describe("on an open run, an administrator can still", () => {
    it("rename the run and tag it", async () => {
      await adminDb.testRuns.update({
        where: { id: open.runId },
        data: {
          name: `${TAG}-open-run-renamed`,
          tags: { connect: { id: tagId } },
        },
      });
      const row = await run(open.runId);
      expect(row.name).toBe(`${TAG}-open-run-renamed`);
      expect(row.tags.map((tag) => tag.id).sort()).toEqual(
        [tagId, attachedTagId].sort()
      );
    });

    it("add, rename and remove files on the run and on its results", async () => {
      const added = await adminDb.attachments.create({
        data: newAttachment({
          testRunResults: { connect: { id: open.resultId } },
        }),
      });
      await adminDb.attachments.update({
        where: { id: open.runAttachmentId },
        data: { name: "renamed.json" },
      });
      await adminDb.attachments.update({
        where: { id: open.junitAttachmentId },
        data: { isDeleted: true },
      });
      await adminDb.attachments.delete({ where: { id: added.id } });

      expect((await attachment(open.runAttachmentId))?.name).toBe(
        "renamed.json"
      );
      expect((await attachment(open.junitAttachmentId))?.isDeleted).toBe(true);
      expect(await attachment(added.id)).toBeNull();
    });
  });

  describe("on a completed run, the run's own description", () => {
    it.each([
      ["name", { name: "rewritten" }],
      ["note", { note: { rewritten: true } }],
      ["documentation", { docs: { rewritten: true } }],
      ["completion date", { completedAt: new Date("2020-01-01T00:00:00Z") }],
      ["type", { testRunType: "JUNIT" }],
      ["configuration group", { configurationGroupId: "rewritten" }],
    ] as const)("cannot have its %s changed", async (_label, data) => {
      const before = await run(completed.runId);

      const error = await refused(() =>
        adminDb.testRuns.update({
          where: { id: completed.runId },
          data: data as never,
        })
      );
      await refused(() =>
        adminDb.testRuns.updateMany({
          where: { id: { in: [completed.runId] } },
          data: data as never,
        })
      );

      expect(error).not.toBeNull();
      const after = await run(completed.runId);
      expect({
        name: after.name,
        note: after.note,
        docs: after.docs,
        completedAt: after.completedAt,
        testRunType: after.testRunType,
        configurationGroupId: after.configurationGroupId,
      }).toEqual({
        name: before.name,
        note: before.note,
        docs: before.docs,
        completedAt: before.completedAt,
        testRunType: before.testRunType,
        configurationGroupId: before.configurationGroupId,
      });
    });

    it("cannot gain or lose a tag", async () => {
      const connectError = await refused(() =>
        adminDb.testRuns.update({
          where: { id: completed.runId },
          data: { tags: { connect: { id: tagId } } },
        })
      );
      await refused(() =>
        adminDb.testRuns.update({
          where: { id: completed.runId },
          data: { tags: { disconnect: { id: attachedTagId } } },
        })
      );
      await refused(() =>
        adminDb.testRuns.update({
          where: { id: completed.runId },
          data: { tags: { set: [] } },
        })
      );

      expect(connectError).not.toBeNull();
      expect((await run(completed.runId)).tags.map((tag) => tag.id)).toEqual([
        attachedTagId,
      ]);
    });

    it("cannot be tagged from the tag's side either", async () => {
      await refused(() =>
        adminDb.tags.update({
          where: { id: tagId },
          data: { testRuns: { connect: { id: completed.runId } } },
        })
      );
      expect((await run(completed.runId)).tags.map((tag) => tag.id)).toEqual([
        attachedTagId,
      ]);
    });

    it("cannot be moved to another workflow state", async () => {
      const before = (await run(completed.runId)).stateId;
      const error = await refused(() =>
        adminDb.testRuns.update({
          where: { id: completed.runId },
          data: { stateId: otherRunStateId },
        })
      );
      expect(error).not.toBeNull();
      expect((await run(completed.runId)).stateId).toBe(before);
    });

    it("can still be moved to the trash", async () => {
      await adminDb.testRuns.update({
        where: { id: completed.runId },
        data: { isDeleted: true },
      });
      expect((await run(completed.runId)).isDeleted).toBe(true);
      await raw.testRuns.update({
        where: { id: completed.runId },
        data: { isDeleted: false, deletedAt: null, deletedById: null },
      });
    });

    it("can be set by the write that completes the run", async () => {
      const closing = await raw.testRuns.create({
        data: {
          projectId,
          name: `${TAG}-closing-run`,
          stateId: (await run(open.runId)).stateId,
          createdById: adminId,
        },
      });
      const completedAt = new Date("2026-12-01T10:00:00Z");

      await adminDb.testRuns.update({
        where: { id: closing.id },
        data: { isCompleted: true, completedAt, name: `${TAG}-closed-run` },
      });

      const row = await run(closing.id);
      expect(row.isCompleted).toBe(true);
      expect(row.name).toBe(`${TAG}-closed-run`);
      expect(row.completedAt?.toISOString()).toBe(completedAt.toISOString());
    });
  });

  // Issue links are evidence too: one may still be added to a completed run,
  // none taken away, from either side of the relation.
  describe("on a completed run, issue links", () => {
    it("cannot be removed, from the run or from the issue", async () => {
      const fromRun = await refused(() =>
        adminDb.testRuns.update({
          where: { id: completed.runId },
          data: { issues: { disconnect: { id: linkedIssueId } } },
        })
      );
      const emptied = await refused(() =>
        adminDb.testRuns.update({
          where: { id: completed.runId },
          data: { issues: { set: [] } },
        })
      );
      const replaced = await refused(() =>
        adminDb.testRuns.updateMany({
          where: { id: { in: [completed.runId] } },
          data: { issues: { set: [{ id: lateIssueId }] } } as never,
        })
      );
      const fromIssue = await refused(() =>
        adminDb.issue.update({
          where: { id: linkedIssueId },
          data: { testRuns: { disconnect: { id: completed.runId } } },
        })
      );

      expect((fromRun as { code?: string } | null)?.code).toBe("RUN_COMPLETED");
      expect(emptied).not.toBeNull();
      expect(replaced).not.toBeNull();
      expect((fromIssue as { code?: string } | null)?.code).toBe(
        "RUN_COMPLETED"
      );
      expect(await issueIds(completed.runId)).toEqual([linkedIssueId]);
    });

    it("tells the model API why, so it can answer the removal with the reason", async () => {
      const gate: ModelApiWriteGate = {
        actorUserId: "admin",
        actorAccess: "ADMIN",
        canCloseByProject: new Map(),
        resolvedCreateStates: new Set(),
      };
      await runWithModelApiWriteGate(gate, () =>
        refused(() =>
          adminDb.testRuns.update({
            where: { id: completed.runId },
            data: { issues: { disconnect: { id: linkedIssueId } } },
          })
        )
      );

      expect(gate.rejection).toEqual({
        code: "RUN_COMPLETED",
        message: expect.stringContaining("can no longer be removed"),
      });
    });

    it("can be added, by linking one or by a set that keeps the others", async () => {
      await adminDb.testRuns.update({
        where: { id: completed.runId },
        data: { issues: { connect: { id: lateIssueId } } },
      });
      expect(await issueIds(completed.runId)).toEqual(
        [linkedIssueId, lateIssueId].sort((a, b) => a - b)
      );

      await adminDb.testRuns.update({
        where: { id: completed.runId },
        data: {
          issues: { set: [{ id: linkedIssueId }, { id: lateIssueId }] },
        },
      });
      expect(await issueIds(completed.runId)).toHaveLength(2);
    });

    it("can still be removed from an open run", async () => {
      await adminDb.testRuns.update({
        where: { id: open.runId },
        data: { issues: { disconnect: { id: linkedIssueId } } },
      });
      expect(await issueIds(open.runId)).toEqual([]);
    });
  });

  describe("a write that would unlink an issue from a completed run", () => {
    let memberDb: PolicyDb;
    let outsiderDb: PolicyDb;
    const accountIds: string[] = [];

    const answer = async (write: () => Promise<unknown>) => {
      const error = (await refused(write)) as {
        name?: string;
        code?: string;
        reason?: string;
        message?: string;
      } | null;
      return error
        ? {
            name: error.name,
            code: error.code,
            reason: error.reason,
            message: error.message,
          }
        : null;
    };

    beforeAll(async () => {
      const role = await raw.roles.findFirstOrThrow({
        where: { isDefault: true, isDeleted: false },
      });
      const account = async (label: string, accessType: string) => {
        const user = await raw.user.create({
          data: {
            email: `${TAG}-${label}@example.com`,
            name: `Completed Run Lock ${label} ${TAG}`,
            authMethod: "INTERNAL",
            access: "USER",
            accessSource: "MANUAL",
            roleId: role.id,
          },
        });
        accountIds.push(user.id);
        await raw.userProjectPermission.create({
          data: {
            userId: user.id,
            projectId,
            accessType: accessType as never,
            roleId: null,
          },
        });
        return getAuthDb(
          await raw.user.findUniqueOrThrow({
            where: { id: user.id },
            include: { role: { include: { rolePermissions: true } } },
          })
        );
      };
      memberDb = await account("member", "GLOBAL_ROLE");
      outsiderDb = await account("outsider", "NO_ACCESS");
    }, 60_000);

    afterAll(async () => {
      await raw.userProjectPermission.deleteMany({
        where: { userId: { in: accountIds } },
      });
      await raw.user.deleteMany({ where: { id: { in: accountIds } } });
    });

    it("is refused with the lock's reason for a member who can read the run", async () => {
      const fromRun = await answer(() =>
        memberDb.testRuns.update({
          where: { id: completed.runId },
          data: { issues: { disconnect: { id: linkedIssueId } } },
        })
      );
      const fromIssue = await answer(() =>
        memberDb.issue.update({
          where: { id: linkedIssueId },
          data: { testRuns: { disconnect: { id: completed.runId } } },
        })
      );

      expect(fromRun?.code).toBe("RUN_COMPLETED");
      expect(fromIssue?.code).toBe("RUN_COMPLETED");
      expect(await issueIds(completed.runId)).toContain(linkedIssueId);
    });

    // The write's `where` is the caller's own: an answer that depended on it
    // would tell an account what rows it cannot read hold.
    it("answers an account that cannot open the project the same way whatever its filter matches", async () => {
      const run = await raw.testRuns.findUniqueOrThrow({
        where: { id: completed.runId },
        select: { name: true, project: { select: { name: true } } },
      });
      const issue = await raw.issue.findUniqueOrThrow({
        where: { id: linkedIssueId },
        select: { title: true },
      });
      const fromRun = (where: Record<string, unknown>) =>
        answer(() =>
          outsiderDb.testRuns.update({
            where: { id: completed.runId, ...where } as never,
            data: { issues: { set: [] } },
          })
        );
      const fromIssue = (where: Record<string, unknown>) =>
        answer(() =>
          outsiderDb.issue.update({
            where: { id: linkedIssueId, ...where } as never,
            data: { testRuns: { set: [] } },
          })
        );
      const everyRun = (where: Record<string, unknown>) =>
        answer(() =>
          outsiderDb.testRuns.updateMany({
            where: where as never,
            data: { issues: { set: [] } } as never,
          })
        );
      const startsWith = (text: string) => ({ startsWith: text.slice(0, 6) });
      const other = { startsWith: "no such text" };

      const pairs = [
        [
          await fromRun({ name: startsWith(run.name) }),
          await fromRun({ name: other }),
        ],
        [
          await fromRun({ createdBy: { password: { startsWith: "$2a$" } } }),
          await fromRun({ createdBy: { password: other } }),
        ],
        [
          await fromRun({
            issues: { some: { title: startsWith(issue.title) } },
          }),
          await fromRun({ issues: { some: { title: other } } }),
        ],
        [
          await everyRun({ project: { name: startsWith(run.project.name) } }),
          await everyRun({ project: { name: other } }),
        ],
        [
          await fromIssue({ title: startsWith(issue.title) }),
          await fromIssue({ title: other }),
        ],
      ];

      for (const [matching, notMatching] of pairs) {
        expect(matching).not.toBeNull();
        expect(matching).toEqual(notMatching);
        expect(matching?.code).not.toBe("RUN_COMPLETED");
      }
      expect(await issueIds(completed.runId)).toContain(linkedIssueId);
    });
  });

  describe("a usage record of a request to the AI model", () => {
    it("cannot be changed or deleted, by an administrator either", async () => {
      const updateError = await refused(() =>
        adminDb.llmUsage.update({
          where: { id: usageId },
          data: { totalTokens: 0 },
        })
      );
      await refused(() => adminDb.llmUsage.delete({ where: { id: usageId } }));
      await refused(() =>
        adminDb.llmUsage.deleteMany({ where: { userId: adminId } })
      );

      expect(updateError).not.toBeNull();
      const row = await raw.llmUsage.findUnique({ where: { id: usageId } });
      expect(row?.totalTokens).toBe(15);
    });
  });

  describe("on a completed run, files", () => {
    it("can still be added to the run itself", async () => {
      const added = await adminDb.attachments.create({
        data: newAttachment({ testRuns: { connect: { id: completed.runId } } }),
      });
      expect((await attachment(added.id))?.testRunsId).toBe(completed.runId);
    });

    it("on the run cannot be renamed, replaced or removed", async () => {
      const renameError = await refused(() =>
        adminDb.attachments.update({
          where: { id: completed.runAttachmentId },
          data: { name: "renamed.json", url: "https://elsewhere.invalid/x" },
        })
      );
      const softDeleteError = await refused(() =>
        adminDb.attachments.update({
          where: { id: completed.runAttachmentId },
          data: { isDeleted: true },
        })
      );
      const deleteError = await refused(() =>
        adminDb.attachments.delete({ where: { id: completed.runAttachmentId } })
      );
      await refused(() =>
        adminDb.attachments.updateMany({
          where: { testRunsId: completed.runId },
          data: { isDeleted: true },
        })
      );

      expect(renameError).not.toBeNull();
      expect(softDeleteError).not.toBeNull();
      expect(deleteError).not.toBeNull();
      const row = await attachment(completed.runAttachmentId);
      expect(row?.name).toBe("evidence.json");
      expect(row?.url).toContain("/completed");
      expect(row?.isDeleted).toBe(false);
    });

    it.each([
      [
        "a recorded result",
        () => completed.resultAttachmentId,
        () => ({ testRunResults: { connect: { id: completed.resultId } } }),
      ],
      [
        "an imported result",
        () => completed.junitAttachmentId,
        () => ({
          junitTestResult: { connect: { id: completed.junitResultId } },
        }),
      ],
    ] as const)(
      "of %s cannot be added, changed or removed",
      async (_label, existingId, owner) => {
        const before = await raw.attachments.count();

        const createError = await refused(() =>
          adminDb.attachments.create({ data: newAttachment(owner()) })
        );
        const updateError = await refused(() =>
          adminDb.attachments.update({
            where: { id: existingId() },
            data: { name: "renamed.json" },
          })
        );
        const deleteError = await refused(() =>
          adminDb.attachments.delete({ where: { id: existingId() } })
        );

        expect(createError).not.toBeNull();
        expect(updateError).not.toBeNull();
        expect(deleteError).not.toBeNull();
        expect(await raw.attachments.count()).toBe(before);
        const row = await attachment(existingId());
        expect(row?.name).toBe("evidence.json");
        expect(row?.isDeleted).toBe(false);
      }
    );
  });

  describe("on a completed run, even an administrator", () => {
    it("cannot change an imported result", async () => {
      const error = await refused(() =>
        adminDb.jUnitTestResult.update({
          where: { id: completed.junitResultId },
          data: { type: "PASSED", message: "rewritten" },
        })
      );

      expect(error).not.toBeNull();
      const row = await raw.jUnitTestResult.findUniqueOrThrow({
        where: { id: completed.junitResultId },
      });
      expect(row.type).toBe("FAILURE");
      expect(row.message).toBe("original");
    });

    it("cannot change an imported result through updateMany", async () => {
      await refused(() =>
        adminDb.jUnitTestResult.updateMany({
          where: { id: { in: [completed.junitResultId] } },
          data: { message: "rewritten" },
        })
      );

      expect(
        (
          await raw.jUnitTestResult.findUniqueOrThrow({
            where: { id: completed.junitResultId },
          })
        ).message
      ).toBe("original");
    });

    it("cannot add an imported result", async () => {
      const before = await raw.jUnitTestResult.count({
        where: { testSuiteId: completed.suiteId },
      });

      const error = await refused(() =>
        adminDb.jUnitTestResult.create({
          data: {
            type: "PASSED",
            repositoryCaseId: caseId,
            testSuiteId: completed.suiteId,
            createdById: adminId,
          },
        })
      );

      expect(error).not.toBeNull();
      expect(
        await raw.jUnitTestResult.count({
          where: { testSuiteId: completed.suiteId },
        })
      ).toBe(before);
    });

    it("cannot delete an imported result, alone or with its suite", async () => {
      await refused(() =>
        adminDb.jUnitTestResult.delete({
          where: { id: completed.junitResultId },
        })
      );
      await refused(() =>
        adminDb.jUnitTestSuite.delete({ where: { id: completed.suiteId } })
      );
      await refused(() =>
        adminDb.jUnitTestSuite.deleteMany({
          where: { testRunId: completed.runId },
        })
      );

      expect(
        await raw.jUnitTestResult.findUnique({
          where: { id: completed.junitResultId },
        })
      ).not.toBeNull();
      expect(
        await raw.jUnitTestSuite.findUnique({
          where: { id: completed.suiteId },
        })
      ).not.toBeNull();
    });

    it("cannot add a suite to the run or rename one", async () => {
      const before = await raw.jUnitTestSuite.count({
        where: { testRunId: completed.runId },
      });

      const createError = await refused(() =>
        adminDb.jUnitTestSuite.create({
          data: {
            name: `${TAG}-late-suite`,
            testRunId: completed.runId,
            createdById: adminId,
          },
        })
      );
      await refused(() =>
        adminDb.jUnitTestSuite.update({
          where: { id: completed.suiteId },
          data: { name: `${TAG}-renamed` },
        })
      );

      expect(createError).not.toBeNull();
      expect(
        await raw.jUnitTestSuite.count({
          where: { testRunId: completed.runId },
        })
      ).toBe(before);
      expect(
        (
          await raw.jUnitTestSuite.findUniqueOrThrow({
            where: { id: completed.suiteId },
          })
        ).name
      ).toBe(`${TAG}-completed-suite`);
    });

    it("cannot change, delete or add a result's field value", async () => {
      const updateError = await refused(() =>
        adminDb.resultFieldValues.update({
          where: { id: completed.fieldValueId },
          data: { value: "1.00" },
        })
      );
      await refused(() =>
        adminDb.resultFieldValues.delete({
          where: { id: completed.fieldValueId },
        })
      );
      const createError = await refused(() =>
        adminDb.resultFieldValues.create({
          data: {
            fieldId,
            testRunResultsId: completed.resultId,
            value: "1.00",
          },
        })
      );

      expect(updateError).not.toBeNull();
      expect(createError).not.toBeNull();
      const values = await raw.resultFieldValues.findMany({
        where: { testRunResultsId: completed.resultId },
      });
      expect(values.map((row) => row.value)).toEqual(["0.91"]);
    });
  });
});
