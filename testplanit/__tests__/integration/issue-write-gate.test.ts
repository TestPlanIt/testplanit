// Live-DB proof that creating an issue and attaching or detaching one takes
// Add/Edit on Issues, whatever shape the model API write has: the check runs
// on the issue rows and link rows a statement writes
// (lib/zenstack-plugins/writeGatePlugin.ts), not on the request.
//
// Each case goes through the policy client as a real user, inside the frame
// the model API route opens, and the outcome is read back with the raw
// client.
//
// Run via (scratch DB only — never the .env DATABASE_URL):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/issue-write-gate.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  runWithModelApiWriteGate,
  type ModelApiWriteGate,
} from "~/lib/modelApiWriteGate";
import { createRawDbClient } from "~/lib/rawDbClient";
import {
  resolveIssueProjects,
  userMayEditIssues,
} from "~/lib/services/issueAccess";
import { getAuthDb } from "~/lib/zenstack";
import { ApplicationArea, WorkflowScope } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const TAG = `iwg-${Date.now().toString(36)}`;

type AuthUser = Awaited<ReturnType<typeof fetchAuthUser>>;
type PolicyDb = Awaited<ReturnType<typeof getAuthDb>>;

async function fetchAuthUser(userId: string) {
  return raw.user.findUniqueOrThrow({
    where: { id: userId },
    include: { role: { include: { rolePermissions: true } } },
  });
}

interface Fixture {
  /** Add/Edit on every area, Issues included. */
  full: AuthUser;
  /** Add/Edit on every area but Issues. */
  noIssues: AuthUser;
  /** As `noIssues`, with the full role in the other project only. */
  elsewhere: AuthUser;
  admin: AuthUser;
  ownerId: string;
  projectId: number;
  otherProjectId: number;
  integrationId: number;
  caseId: number;
  runId: number;
  otherRunId: number;
  resultId: number;
  stepResultId: number;
  sessionId: number;
  sessionResultId: number;
  milestoneId: number;
  signatureId: number;
  /** An ordinary issue that nothing is attached to. */
  issueId: number;
  /** An ordinary issue attached to everything in the project. */
  linkedIssueId: number;
  requirementId: number;
  /** A tracker issue first seen in the project, shared by every project. */
  trackerIssueId: number;
}

let fx: Fixture;
const created = {
  users: [] as string[],
  roles: [] as number[],
  projects: [] as number[],
  integrations: [] as number[],
};

async function makeRole(label: string, without: ApplicationArea[]) {
  const areas = Object.values(ApplicationArea).filter(
    (area) => area !== ApplicationArea.Settings && !without.includes(area)
  );
  const role = await raw.roles.create({
    data: {
      name: `${TAG}-${label}`,
      rolePermissions: {
        create: areas.map((area) => ({
          area,
          canAddEdit: true,
          canDelete: true,
          canClose: false,
        })),
      },
    },
  });
  created.roles.push(role.id);
  return role;
}

async function makeUser(
  label: string,
  roleId: number,
  access: "USER" | "ADMIN" = "USER"
) {
  const user = await raw.user.create({
    data: {
      email: `${TAG}-${label}@example.test`,
      name: `${TAG} ${label}`,
      access,
      roleId,
    },
  });
  created.users.push(user.id);
  return fetchAuthUser(user.id);
}

/**
 * Runs `write` as `user` through the policy client, inside the frame the
 * model API route opens around its handler, with the answer the route asks
 * for before the handler: the projects where the user may edit issues.
 */
async function throughModelApi(
  user: AuthUser,
  write: (db: PolicyDb) => Promise<unknown>
) {
  const gate: ModelApiWriteGate = {
    actorUserId: user.id,
    actorAccess: user.access,
    canCloseByProject: new Map(),
    resolvedCreateStates: new Set(),
    issueProjects:
      user.access === "ADMIN" ? undefined : await resolveIssueProjects(user.id),
  };
  const db = await getAuthDb(user);
  let error: unknown = null;
  try {
    await runWithModelApiWriteGate(gate, async () => {
      await write(db);
    });
  } catch (err) {
    error = err;
  }
  return { error, rejection: gate.rejection };
}

const REFUSED = { code: "ISSUES_NOT_PERMITTED" };

/** The ordinary issues attached to each thing in the project, read raw. */
async function attached() {
  const ids = (rows: Array<{ id: number }>) => rows.map((row) => row.id).sort();
  const [run, result, stepResult, session, sessionResult] = await Promise.all([
    raw.testRuns.findUniqueOrThrow({
      where: { id: fx.runId },
      select: { issues: { select: { id: true } } },
    }),
    raw.testRunResults.findUniqueOrThrow({
      where: { id: fx.resultId },
      select: { issues: { select: { id: true } } },
    }),
    raw.testRunStepResults.findUniqueOrThrow({
      where: { id: fx.stepResultId },
      select: { issues: { select: { id: true } } },
    }),
    raw.sessions.findUniqueOrThrow({
      where: { id: fx.sessionId },
      select: { issues: { select: { id: true } } },
    }),
    raw.sessionResults.findUniqueOrThrow({
      where: { id: fx.sessionResultId },
      select: { issues: { select: { id: true } } },
    }),
  ]);
  const [caseLinks, milestoneLinks, signatureLinks] = await Promise.all([
    raw.repositoryCaseIssue.findMany({ where: { caseId: fx.caseId } }),
    raw.milestoneIssue.findMany({ where: { milestoneId: fx.milestoneId } }),
    raw.failureSignatureIssue.findMany({
      where: { signatureId: fx.signatureId },
    }),
  ]);
  return {
    run: ids(run.issues),
    result: ids(result.issues),
    stepResult: ids(stepResult.issues),
    session: ids(session.issues),
    sessionResult: ids(sessionResult.issues),
    case: caseLinks.map((link) => link.issueId).sort(),
    milestone: milestoneLinks.map((link) => link.issueId).sort(),
    signature: signatureLinks.map((link) => link.issueId).sort(),
  };
}

/** Puts the links back to the starting point: `linkedIssueId` everywhere. */
async function resetLinks() {
  const only = { set: [{ id: fx.linkedIssueId }] };
  await raw.testRuns.update({
    where: { id: fx.runId },
    data: { issues: only },
  });
  await raw.testRunResults.update({
    where: { id: fx.resultId },
    data: { issues: only },
  });
  await raw.testRunStepResults.update({
    where: { id: fx.stepResultId },
    data: { issues: only },
  });
  await raw.sessions.update({
    where: { id: fx.sessionId },
    data: { issues: only },
  });
  await raw.sessionResults.update({
    where: { id: fx.sessionResultId },
    data: { issues: only },
  });
  await raw.repositoryCaseIssue.deleteMany({ where: { caseId: fx.caseId } });
  await raw.repositoryCaseIssue.create({
    data: { caseId: fx.caseId, issueId: fx.linkedIssueId },
  });
  await raw.milestoneIssue.deleteMany({
    where: { milestoneId: fx.milestoneId },
  });
  await raw.milestoneIssue.create({
    data: { milestoneId: fx.milestoneId, issueId: fx.linkedIssueId },
  });
  await raw.failureSignatureIssue.deleteMany({
    where: { signatureId: fx.signatureId },
  });
  await raw.failureSignatureIssue.create({
    data: { signatureId: fx.signatureId, issueId: fx.linkedIssueId },
  });
}

describeIntegration(
  "issue writes through the model API take Issues Add/Edit",
  () => {
    beforeAll(async () => {
      const template = await raw.templates.findFirstOrThrow({
        where: { isDeleted: false },
      });
      const status = await raw.status.findFirstOrThrow({
        where: { isDeleted: false },
      });
      const caseState = await raw.workflows.findFirstOrThrow({
        where: {
          scope: WorkflowScope.CASES,
          isDeleted: false,
          isDefault: true,
        },
      });
      const runState = await raw.workflows.findFirstOrThrow({
        where: { scope: WorkflowScope.RUNS, isDeleted: false, isEnabled: true },
      });
      const sessionState = await raw.workflows.findFirstOrThrow({
        where: {
          scope: WorkflowScope.SESSIONS,
          isDeleted: false,
          isEnabled: true,
        },
      });
      const milestoneType = await raw.milestoneTypes.findFirstOrThrow({
        where: { isDeleted: false },
      });

      const fullRole = await makeRole("full", []);
      const noIssuesRole = await makeRole("no-issues", [
        ApplicationArea.Issues,
      ]);

      const owner = await makeUser("owner", noIssuesRole.id);
      const full = await makeUser("full", fullRole.id);
      const noIssues = await makeUser("no-issues", noIssuesRole.id);
      const elsewhere = await makeUser("elsewhere", noIssuesRole.id);
      const admin = await makeUser("admin", noIssuesRole.id, "ADMIN");

      const makeProject = async (label: string) => {
        const project = await raw.projects.create({
          data: {
            name: `${TAG}-${label}`,
            createdBy: admin.id,
            defaultAccessType: "GLOBAL_ROLE",
          },
        });
        created.projects.push(project.id);
        return project;
      };
      const project = await makeProject("project");
      const otherProject = await makeProject("other-project");
      await raw.userProjectPermission.create({
        data: {
          userId: elsewhere.id,
          projectId: otherProject.id,
          accessType: "SPECIFIC_ROLE",
          roleId: fullRole.id,
        },
      });

      const integration = await raw.integration.create({
        data: {
          name: `${TAG}-tracker`,
          provider: "SIMPLE_URL",
          authType: "NONE",
          credentials: {},
        },
      });
      created.integrations.push(integration.id);
      await raw.projectIntegration.createMany({
        data: [project.id, otherProject.id].map((projectId) => ({
          projectId,
          integrationId: integration.id,
        })),
      });

      const repository = await raw.repositories.create({
        data: { projectId: project.id },
      });
      const folder = await raw.repositoryFolders.create({
        data: {
          projectId: project.id,
          repositoryId: repository.id,
          name: `${TAG}-folder`,
          creatorId: owner.id,
        },
      });
      const testCase = await raw.repositoryCases.create({
        data: {
          projectId: project.id,
          repositoryId: repository.id,
          folderId: folder.id,
          templateId: template.id,
          stateId: caseState.id,
          name: `${TAG}-case`,
          creatorId: owner.id,
        },
      });
      const step = await raw.steps.create({
        data: { testCaseId: testCase.id, order: 0, step: {} },
      });

      const makeRun = async (projectId: number, label: string) =>
        raw.testRuns.create({
          data: {
            projectId,
            name: `${TAG}-${label}`,
            stateId: runState.id,
            createdById: owner.id,
          },
        });
      const run = await makeRun(project.id, "run");
      const otherRun = await makeRun(otherProject.id, "other-run");
      const runCase = await raw.testRunCases.create({
        data: { testRunId: run.id, repositoryCaseId: testCase.id, order: 0 },
      });
      const result = await raw.testRunResults.create({
        data: {
          testRunId: run.id,
          testRunCaseId: runCase.id,
          statusId: status.id,
          executedById: owner.id,
          executedAt: new Date(),
        },
      });
      const stepResult = await raw.testRunStepResults.create({
        data: {
          testRunResultId: result.id,
          stepId: step.id,
          statusId: status.id,
        },
      });

      const session = await raw.sessions.create({
        data: {
          projectId: project.id,
          name: `${TAG}-session`,
          templateId: template.id,
          stateId: sessionState.id,
          createdById: owner.id,
        },
      });
      const sessionResult = await raw.sessionResults.create({
        data: {
          sessionId: session.id,
          createdById: owner.id,
          statusId: status.id,
        },
      });
      const milestone = await raw.milestones.create({
        data: {
          projectId: project.id,
          name: `${TAG}-milestone`,
          milestoneTypesId: milestoneType.id,
          createdBy: owner.id,
        },
      });
      const signature = await raw.failureSignature.create({
        data: {
          projectId: project.id,
          fingerprint: `${TAG}-fingerprint`,
          kind: "MESSAGE",
          title: `${TAG}-signature`,
          firstSeenAt: new Date(),
          lastSeenAt: new Date(),
        },
      });

      const makeIssue = async (label: string, extra: Record<string, unknown>) =>
        raw.issue.create({
          data: {
            name: `${TAG}-${label}`,
            title: `${TAG}-${label}`,
            projectId: project.id,
            createdById: owner.id,
            ...extra,
          } as never,
        });
      const issue = await makeIssue("issue", {});
      const linkedIssue = await makeIssue("linked-issue", {});
      const requirement = await makeIssue("requirement", {
        isRequirement: true,
      });
      const trackerIssue = await makeIssue("tracker-issue", {
        integrationId: integration.id,
        externalId: `${TAG}-EXT-1`,
      });

      fx = {
        full,
        noIssues,
        elsewhere,
        admin,
        ownerId: owner.id,
        projectId: project.id,
        otherProjectId: otherProject.id,
        integrationId: integration.id,
        caseId: testCase.id,
        runId: run.id,
        otherRunId: otherRun.id,
        resultId: result.id,
        stepResultId: stepResult.id,
        sessionId: session.id,
        sessionResultId: sessionResult.id,
        milestoneId: milestone.id,
        signatureId: signature.id,
        issueId: issue.id,
        linkedIssueId: linkedIssue.id,
        requirementId: requirement.id,
        trackerIssueId: trackerIssue.id,
      };
      await resetLinks();
    }, 120_000);

    afterAll(async () => {
      if (created.projects.length > 0) {
        await raw.issue.deleteMany({
          where: { projectId: { in: created.projects } },
        });
        await raw.projects.deleteMany({
          where: { id: { in: created.projects } },
        });
      }
      if (created.integrations.length > 0) {
        await raw.integration.deleteMany({
          where: { id: { in: created.integrations } },
        });
      }
      if (created.users.length > 0) {
        await raw.user.deleteMany({ where: { id: { in: created.users } } });
      }
      if (created.roles.length > 0) {
        await raw.roles.deleteMany({ where: { id: { in: created.roles } } });
      }
    }, 120_000);

    it("reads the same permission the routes ask for", async () => {
      expect(await userMayEditIssues(fx.full.id, fx.projectId)).toBe(true);
      expect(await userMayEditIssues(fx.noIssues.id, fx.projectId)).toBe(false);
      expect(await userMayEditIssues(fx.elsewhere.id, fx.projectId)).toBe(
        false
      );
      expect(await userMayEditIssues(fx.elsewhere.id, fx.otherProjectId)).toBe(
        true
      );
      expect([...(await resolveIssueProjects(fx.elsewhere.id))]).toContain(
        fx.otherProjectId
      );
      expect([...(await resolveIssueProjects(fx.elsewhere.id))]).not.toContain(
        fx.projectId
      );
    });

    // Every way to attach `issueId` to something in the project. Each leaves
    // the link that was already there alone.
    const attaches: Array<
      [
        string,
        keyof Awaited<ReturnType<typeof attached>>,
        (db: PolicyDb) => Promise<unknown>,
      ]
    > = [
      [
        "connect on a run",
        "run",
        (db) =>
          db.testRuns.update({
            where: { id: fx.runId },
            data: { issues: { connect: [{ id: fx.issueId }] } },
          }),
      ],
      [
        "set on a run",
        "run",
        (db) =>
          db.testRuns.update({
            where: { id: fx.runId },
            data: {
              issues: { set: [{ id: fx.linkedIssueId }, { id: fx.issueId }] },
            },
          }),
      ],
      [
        "connect of a run from the issue",
        "run",
        (db) =>
          db.issue.update({
            where: { id: fx.issueId },
            data: { testRuns: { connect: [{ id: fx.runId }] } },
          }),
      ],
      [
        "connect on a run inside a transaction",
        "run",
        (db) =>
          db.$transaction(async (tx) => {
            await tx.testRuns.update({
              where: { id: fx.runId },
              data: { note: {} },
            });
            await tx.testRuns.update({
              where: { id: fx.runId },
              data: { issues: { connect: [{ id: fx.issueId }] } },
            });
          }),
      ],
      [
        "connect on a result",
        "result",
        (db) =>
          db.testRunResults.update({
            where: { id: fx.resultId },
            data: { issues: { connect: [{ id: fx.issueId }] } },
          }),
      ],
      [
        "connect on a result nested under its run",
        "result",
        (db) =>
          db.testRuns.update({
            where: { id: fx.runId },
            data: {
              results: {
                update: {
                  where: { id: fx.resultId },
                  data: { issues: { connect: [{ id: fx.issueId }] } },
                },
              },
            },
          }),
      ],
      [
        "connect on a step result",
        "stepResult",
        (db) =>
          db.testRunStepResults.update({
            where: { id: fx.stepResultId },
            data: { issues: { connect: [{ id: fx.issueId }] } },
          }),
      ],
      [
        "connect on a session",
        "session",
        (db) =>
          db.sessions.update({
            where: { id: fx.sessionId },
            data: { issues: { connect: [{ id: fx.issueId }] } },
          }),
      ],
      [
        "connect on a session result",
        "sessionResult",
        (db) =>
          db.sessionResults.update({
            where: { id: fx.sessionResultId },
            data: { issues: { connect: [{ id: fx.issueId }] } },
          }),
      ],
      [
        "a case link",
        "case",
        (db) =>
          db.repositoryCaseIssue.create({
            data: { caseId: fx.caseId, issueId: fx.issueId },
          }),
      ],
      [
        "case links with createMany",
        "case",
        (db) =>
          db.repositoryCaseIssue.createMany({
            data: [{ caseId: fx.caseId, issueId: fx.issueId }],
          }),
      ],
      [
        "a case link nested under the case",
        "case",
        (db) =>
          db.repositoryCases.update({
            where: { id: fx.caseId },
            data: { caseIssues: { create: { issueId: fx.issueId } } },
          }),
      ],
      [
        "a milestone link",
        "milestone",
        (db) =>
          db.milestoneIssue.upsert({
            where: {
              milestoneId_issueId: {
                milestoneId: fx.milestoneId,
                issueId: fx.issueId,
              },
            },
            create: { milestoneId: fx.milestoneId, issueId: fx.issueId },
            update: {},
          }),
      ],
      [
        "a failure pattern link",
        "signature",
        (db) =>
          db.failureSignatureIssue.create({
            data: { signatureId: fx.signatureId, issueId: fx.issueId },
          }),
      ],
    ];

    describe("attaching an issue", () => {
      for (const [label, where, write] of attaches) {
        it(`${label}: refused without Issues Add/Edit`, async () => {
          await resetLinks();
          const { rejection } = await throughModelApi(fx.noIssues, write);
          expect(rejection).toEqual(REFUSED);
          expect((await attached())[where]).toEqual([fx.linkedIssueId]);
        });

        it(`${label}: allowed with it`, async () => {
          await resetLinks();
          const { error, rejection } = await throughModelApi(fx.full, write);
          expect(rejection).toBeUndefined();
          expect(error).toBeNull();
          expect((await attached())[where]).toContain(fx.issueId);
        });
      }
    });

    // The access rules let nobody re-point a link, so there is no allowed twin.
    it("a case link is not moved to another issue", async () => {
      await resetLinks();
      const { rejection } = await throughModelApi(fx.noIssues, (db) =>
        db.repositoryCaseIssue.update({
          where: {
            caseId_issueId: { caseId: fx.caseId, issueId: fx.linkedIssueId },
          },
          data: { issueId: fx.issueId },
        })
      );
      expect(rejection).toEqual(REFUSED);
      expect((await attached()).case).toEqual([fx.linkedIssueId]);
    });

    // Every way to detach `linkedIssueId` from something in the project.
    const detaches: Array<
      [
        string,
        keyof Awaited<ReturnType<typeof attached>>,
        (db: PolicyDb) => Promise<unknown>,
      ]
    > = [
      [
        "disconnect on a run",
        "run",
        (db) =>
          db.testRuns.update({
            where: { id: fx.runId },
            data: { issues: { disconnect: [{ id: fx.linkedIssueId }] } },
          }),
      ],
      [
        "an empty set on a run",
        "run",
        (db) =>
          db.testRuns.update({
            where: { id: fx.runId },
            data: { issues: { set: [] } },
          }),
      ],
      [
        "disconnect of a run from the issue",
        "run",
        (db) =>
          db.issue.update({
            where: { id: fx.linkedIssueId },
            data: { testRuns: { disconnect: [{ id: fx.runId }] } },
          }),
      ],
      [
        "disconnect on a result",
        "result",
        (db) =>
          db.testRunResults.update({
            where: { id: fx.resultId },
            data: { issues: { disconnect: [{ id: fx.linkedIssueId }] } },
          }),
      ],
      [
        "disconnect on a step result",
        "stepResult",
        (db) =>
          db.testRunStepResults.update({
            where: { id: fx.stepResultId },
            data: { issues: { set: [] } },
          }),
      ],
      [
        "disconnect on a session",
        "session",
        (db) =>
          db.sessions.update({
            where: { id: fx.sessionId },
            data: { issues: { disconnect: [{ id: fx.linkedIssueId }] } },
          }),
      ],
      [
        "disconnect on a session result",
        "sessionResult",
        (db) =>
          db.sessionResults.update({
            where: { id: fx.sessionResultId },
            data: { issues: { set: [] } },
          }),
      ],
      [
        "deleting a case link",
        "case",
        (db) =>
          db.repositoryCaseIssue.delete({
            where: {
              caseId_issueId: { caseId: fx.caseId, issueId: fx.linkedIssueId },
            },
          }),
      ],
      [
        "deleteMany on case links",
        "case",
        (db) =>
          db.repositoryCaseIssue.deleteMany({ where: { caseId: fx.caseId } }),
      ],
      [
        "deleting a case link nested under the case",
        "case",
        (db) =>
          db.repositoryCases.update({
            where: { id: fx.caseId },
            data: { caseIssues: { deleteMany: {} } },
          }),
      ],
      [
        "deleting a milestone link",
        "milestone",
        (db) =>
          db.milestoneIssue.delete({
            where: {
              milestoneId_issueId: {
                milestoneId: fx.milestoneId,
                issueId: fx.linkedIssueId,
              },
            },
          }),
      ],
      [
        "deleting a failure pattern link",
        "signature",
        (db) =>
          db.failureSignatureIssue.delete({
            where: {
              signatureId_issueId: {
                signatureId: fx.signatureId,
                issueId: fx.linkedIssueId,
              },
            },
          }),
      ],
    ];

    describe("detaching an issue", () => {
      for (const [label, where, write] of detaches) {
        it(`${label}: refused without Issues Add/Edit`, async () => {
          await resetLinks();
          const { rejection } = await throughModelApi(fx.noIssues, write);
          expect(rejection).toEqual(REFUSED);
          expect((await attached())[where]).toEqual([fx.linkedIssueId]);
        });

        it(`${label}: allowed with it`, async () => {
          await resetLinks();
          const { error, rejection } = await throughModelApi(fx.full, write);
          expect(rejection).toBeUndefined();
          expect(error).toBeNull();
          expect((await attached())[where]).toEqual([]);
        });
      }
    });

    describe("what is left alone", () => {
      it("a save that does not touch the issues of a run", async () => {
        await resetLinks();
        const { error, rejection } = await throughModelApi(fx.noIssues, (db) =>
          db.testRuns.update({
            where: { id: fx.runId },
            data: { name: `${TAG}-run-renamed` },
          })
        );
        expect(rejection).toBeUndefined();
        expect(error).toBeNull();
        expect((await attached()).run).toEqual([fx.linkedIssueId]);
      });

      it("a requirement attached to a case and a run", async () => {
        await resetLinks();
        const { error, rejection } = await throughModelApi(
          fx.noIssues,
          async (db) => {
            await db.repositoryCaseIssue.create({
              data: { caseId: fx.caseId, issueId: fx.requirementId },
            });
            await db.testRuns.update({
              where: { id: fx.runId },
              data: { issues: { connect: [{ id: fx.requirementId }] } },
            });
          }
        );
        expect(rejection).toBeUndefined();
        expect(error).toBeNull();
        const now = await attached();
        expect(now.case).toContain(fx.requirementId);
        expect(now.run).toContain(fx.requirementId);
      });

      it("a requirement detached from a case", async () => {
        await resetLinks();
        await raw.repositoryCaseIssue.create({
          data: { caseId: fx.caseId, issueId: fx.requirementId },
        });
        const { error, rejection } = await throughModelApi(fx.noIssues, (db) =>
          db.repositoryCaseIssue.delete({
            where: {
              caseId_issueId: { caseId: fx.caseId, issueId: fx.requirementId },
            },
          })
        );
        expect(rejection).toBeUndefined();
        expect(error).toBeNull();
        expect((await attached()).case).toEqual([fx.linkedIssueId]);
      });

      it("the review stamp on a case link", async () => {
        await resetLinks();
        const { error, rejection } = await throughModelApi(fx.noIssues, (db) =>
          db.repositoryCaseIssue.update({
            where: {
              caseId_issueId: { caseId: fx.caseId, issueId: fx.linkedIssueId },
            },
            data: { suspectDismissedAt: new Date() },
          })
        );
        expect(rejection).toBeUndefined();
        expect(error).toBeNull();
      });

      it("anything a system administrator writes", async () => {
        await resetLinks();
        const { error, rejection } = await throughModelApi(fx.admin, (db) =>
          db.testRuns.update({
            where: { id: fx.runId },
            data: { issues: { set: [{ id: fx.issueId }] } },
          })
        );
        expect(rejection).toBeUndefined();
        expect(error).toBeNull();
        expect((await attached()).run).toEqual([fx.issueId]);
      });
    });

    describe("the permission is the one of the project the link is in", () => {
      it("Add/Edit in another project does not attach an issue here", async () => {
        await resetLinks();
        const { rejection } = await throughModelApi(fx.elsewhere, (db) =>
          db.testRuns.update({
            where: { id: fx.runId },
            data: { issues: { connect: [{ id: fx.trackerIssueId }] } },
          })
        );
        expect(rejection).toEqual(REFUSED);
        expect((await attached()).run).toEqual([fx.linkedIssueId]);
      });

      it("a tracker issue first seen in one project is attached in another", async () => {
        const { error, rejection } = await throughModelApi(
          fx.elsewhere,
          async (db) => {
            // What the issue pickers do: refresh the local copy, then link it.
            const issue = await db.issue.upsert({
              where: {
                externalId_integrationId: {
                  externalId: `${TAG}-EXT-1`,
                  integrationId: fx.integrationId,
                },
              },
              create: {
                name: `${TAG}-EXT-1`,
                title: "Fresh title",
                externalId: `${TAG}-EXT-1`,
                integrationId: fx.integrationId,
                projectId: fx.otherProjectId,
                createdById: fx.elsewhere.id,
              },
              update: { title: "Fresh title" },
            });
            await db.testRuns.update({
              where: { id: fx.otherRunId },
              data: { issues: { connect: [{ id: issue.id }] } },
            });
          }
        );
        expect(rejection).toBeUndefined();
        expect(error).toBeNull();
        const run = await raw.testRuns.findUniqueOrThrow({
          where: { id: fx.otherRunId },
          select: { issues: { select: { id: true } } },
        });
        expect(run.issues).toEqual([{ id: fx.trackerIssueId }]);
      });
    });

    describe("creating an issue", () => {
      const newIssue = (label: string, user: AuthUser, extra = {}) => ({
        name: `${TAG}-${label}`,
        title: `${TAG}-${label}`,
        projectId: fx.projectId,
        createdById: user.id,
        ...extra,
      });
      const exists = async (label: string) =>
        (await raw.issue.count({ where: { name: `${TAG}-${label}` } })) > 0;

      const shapes: Array<
        [
          string,
          (db: PolicyDb, user: AuthUser, label: string) => Promise<unknown>,
        ]
      > = [
        [
          "create",
          (db, user, label) => db.issue.create({ data: newIssue(label, user) }),
        ],
        [
          "createMany",
          (db, user, label) =>
            db.issue.createMany({ data: [newIssue(label, user)] }),
        ],
        [
          "upsert of an issue that is new",
          (db, user, label) =>
            db.issue.upsert({
              where: {
                externalId_integrationId: {
                  externalId: `${TAG}-${label}`,
                  integrationId: fx.integrationId,
                },
              },
              create: newIssue(label, user, {
                externalId: `${TAG}-${label}`,
                integrationId: fx.integrationId,
              }),
              update: {},
            }),
        ],
        [
          "create nested under a run",
          (db, user, label) =>
            db.testRuns.update({
              where: { id: fx.runId },
              data: { issues: { create: newIssue(label, user) } },
            }),
        ],
        [
          "connectOrCreate nested under a session",
          (db, user, label) =>
            db.sessions.update({
              where: { id: fx.sessionId },
              data: {
                issues: {
                  connectOrCreate: {
                    where: { id: 2_000_000_000 },
                    create: newIssue(label, user),
                  },
                },
              },
            }),
        ],
      ];

      shapes.forEach(([label, write], index) => {
        it(`${label}: refused without Issues Add/Edit`, async () => {
          const name = `new-refused-${index}`;
          const { rejection } = await throughModelApi(fx.noIssues, (db) =>
            write(db, fx.noIssues, name)
          );
          expect(rejection).toEqual(REFUSED);
          expect(await exists(name)).toBe(false);
        });

        it(`${label}: allowed with it`, async () => {
          const name = `new-allowed-${index}`;
          const { error, rejection } = await throughModelApi(fx.full, (db) =>
            write(db, fx.full, name)
          );
          expect(rejection).toBeUndefined();
          expect(error).toBeNull();
          expect(await exists(name)).toBe(true);
        });
      });

      it("a requirement is not turned into an ordinary issue without it", async () => {
        const { rejection } = await throughModelApi(fx.noIssues, (db) =>
          db.issue.update({
            where: { id: fx.requirementId },
            data: { isRequirement: false },
          })
        );
        expect(rejection).toEqual(REFUSED);
        const issue = await raw.issue.findUniqueOrThrow({
          where: { id: fx.requirementId },
        });
        expect(issue.isRequirement).toBe(true);
      });

      it("a requirement is still created under the requirement rules", async () => {
        const { error, rejection } = await throughModelApi(fx.noIssues, (db) =>
          db.issue.create({
            data: newIssue("new-requirement", fx.noIssues, {
              isRequirement: true,
            }),
          })
        );
        expect(rejection).toBeUndefined();
        expect(error).toBeNull();
        expect(await exists("new-requirement")).toBe(true);
      });
    });
  }
);
