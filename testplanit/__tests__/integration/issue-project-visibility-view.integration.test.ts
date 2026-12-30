// Which issues a project sees, on a real database. `issueInProjectWhere` asks
// the IssueProjectVisibility view. This suite builds one issue per kind of
// link, plus the links that must not count, and checks the view against the
// same rules written as nine OR-ed relation filters on Issue.
//
// Run via (scratch DB only):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/issue-project-visibility-view.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { issueInProjectWhere } from "~/lib/issues/projectMembershipWhere";
import { createRawDbClient } from "~/lib/rawDbClient";
import { getAuthDb } from "~/lib/zenstack";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const STAMP = `ipv-${Date.now().toString(36)}`;

/** The view's rules as relation filters, arm for arm. */
function nineArmFilter(projectId: number) {
  return {
    OR: [
      { projectId },
      { projectMemberships: { some: { projectId } } },
      { caseIssues: { some: { case: { projectId, isDeleted: false } } } },
      {
        milestoneIssues: {
          some: { milestone: { projectId, isDeleted: false } },
        },
      },
      { sessions: { some: { projectId, isDeleted: false } } },
      { testRuns: { some: { projectId, isDeleted: false } } },
      {
        sessionResults: { some: { session: { projectId, isDeleted: false } } },
      },
      {
        testRunResults: { some: { testRun: { projectId, isDeleted: false } } },
      },
      {
        testRunStepResults: {
          some: {
            testRunResult: { testRun: { projectId, isDeleted: false } },
          },
        },
      },
    ],
  };
}

describeIntegration("issues visible in a project (live DB)", () => {
  let adminUserId: string;
  let memberUserId: string;
  let outsiderUserId: string;
  let roleId: number;
  let integrationId: number;
  let projectId: number;
  let otherProjectId: number;
  const issueIds: Record<string, number> = {};
  const cleanup: Array<() => Promise<unknown>> = [];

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
    const sessionState = await db.workflows.findFirst({
      where: { scope: "SESSIONS", isDeleted: false, isEnabled: true },
      select: { id: true },
    });
    const status = await db.status.findFirst({
      where: { isDeleted: false },
      select: { id: true },
    });
    const milestoneType = await db.milestoneTypes.findFirst({
      where: { isDeleted: false },
      select: { id: true },
    });
    if (
      !role ||
      !template ||
      !caseState ||
      !runState ||
      !sessionState ||
      !status ||
      !milestoneType
    ) {
      throw new Error(
        "Test prerequisite: a default role, a template, CASES, RUNS and SESSIONS workflows, a status and a milestone type"
      );
    }
    roleId = role.id;

    const user = async (label: string, access: "ADMIN" | "USER") => {
      const row = await db.user.create({
        data: {
          email: `${STAMP}-${label}@example.com`,
          name: `Visibility ${label} ${STAMP}`,
          authMethod: "INTERNAL",
          access,
          accessSource: "MANUAL",
          roleId,
          password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
        },
        select: { id: true },
      });
      cleanup.push(() => db.user.delete({ where: { id: row.id } }));
      return row.id;
    };
    adminUserId = await user("admin", "ADMIN");
    memberUserId = await user("member", "USER");
    outsiderUserId = await user("outsider", "USER");

    const integration = await db.integration.create({
      data: {
        name: `${STAMP}-jira`,
        provider: "JIRA",
        authType: "API_KEY",
        status: "ACTIVE",
        credentials: {},
        settings: {},
      },
      select: { id: true },
    });
    integrationId = integration.id;
    cleanup.push(() => db.integration.delete({ where: { id: integrationId } }));

    const project = async (label: string) => {
      const row = await db.projects.create({
        data: {
          name: `${STAMP}-${label}`,
          createdBy: adminUserId,
          defaultAccessType: "NO_ACCESS",
        },
        select: { id: true },
      });
      cleanup.push(() => db.projects.deleteMany({ where: { id: row.id } }));
      return row.id;
    };
    projectId = await project("main");
    otherProjectId = await project("other");
    await db.userProjectPermission.create({
      data: {
        userId: memberUserId,
        projectId,
        accessType: "SPECIFIC_ROLE",
        roleId,
      },
    });
    cleanup.push(() =>
      db.userProjectPermission.deleteMany({ where: { userId: memberUserId } })
    );

    /** A tracker issue with no home project: it shows only through links. */
    const issue = async (name: string, extra: Record<string, unknown> = {}) => {
      const row = await db.issue.create({
        data: {
          name: `${STAMP}-${name}`,
          title: `Issue ${name}`,
          createdById: adminUserId,
          integrationId,
          externalId: `${STAMP}-${name}`,
          externalKey: `${STAMP}-${name}`.toUpperCase(),
          ...extra,
        },
        select: { id: true },
      });
      issueIds[name] = row.id;
      return row.id;
    };

    const scaffold = async (targetProjectId: number, label: string) => {
      const repository = await db.repositories.create({
        data: { projectId: targetProjectId },
        select: { id: true },
      });
      const folder = await db.repositoryFolders.create({
        data: {
          name: `${STAMP}-${label}-folder`,
          repositoryId: repository.id,
          projectId: targetProjectId,
          creatorId: adminUserId,
        },
        select: { id: true },
      });
      const testCase = async (name: string, isDeleted = false) =>
        (
          await db.repositoryCases.create({
            data: {
              projectId: targetProjectId,
              repositoryId: repository.id,
              folderId: folder.id,
              templateId: template.id,
              name: `${STAMP}-${label}-${name}`,
              stateId: caseState.id,
              creatorId: adminUserId,
              isDeleted,
            },
            select: { id: true },
          })
        ).id;
      const run = async (name: string, isDeleted = false) =>
        (
          await db.testRuns.create({
            data: {
              projectId: targetProjectId,
              name: `${STAMP}-${label}-${name}`,
              stateId: runState.id,
              createdById: adminUserId,
              isDeleted,
            },
            select: { id: true },
          })
        ).id;
      const session = async (name: string, isDeleted = false) =>
        (
          await db.sessions.create({
            data: {
              projectId: targetProjectId,
              name: `${STAMP}-${label}-${name}`,
              templateId: template.id,
              stateId: sessionState.id,
              createdById: adminUserId,
              isDeleted,
            },
            select: { id: true },
          })
        ).id;
      const milestone = async (name: string, isDeleted = false) =>
        (
          await db.milestones.create({
            data: {
              projectId: targetProjectId,
              name: `${STAMP}-${label}-${name}`,
              milestoneTypesId: milestoneType.id,
              createdBy: adminUserId,
              isDeleted,
            },
            select: { id: true },
          })
        ).id;
      cleanup.push(async () => {
        await db.testRunStepResults.deleteMany({
          where: { testRunResult: { testRun: { projectId: targetProjectId } } },
        });
        await db.testRunResults.deleteMany({
          where: { testRun: { projectId: targetProjectId } },
        });
        await db.testRunCases.deleteMany({
          where: { testRun: { projectId: targetProjectId } },
        });
        await db.testRuns.deleteMany({ where: { projectId: targetProjectId } });
        await db.sessionResults.deleteMany({
          where: { session: { projectId: targetProjectId } },
        });
        await db.sessions.deleteMany({ where: { projectId: targetProjectId } });
        await db.milestones.deleteMany({
          where: { projectId: targetProjectId },
        });
        await db.steps.deleteMany({
          where: { testCase: { projectId: targetProjectId } },
        });
        await db.repositoryCases.deleteMany({
          where: { projectId: targetProjectId },
        });
        await db.repositoryFolders.deleteMany({ where: { id: folder.id } });
        await db.repositories.deleteMany({ where: { id: repository.id } });
      });
      return { testCase, run, session, milestone };
    };

    const main = await scaffold(projectId, "main");
    const other = await scaffold(otherProjectId, "other");

    // One issue per way of being visible in the main project.
    await issue("home", { projectId, integrationId: null });
    await db.issueProjectMembership.create({
      data: { issueId: await issue("imported"), projectId },
    });
    await db.repositoryCaseIssue.create({
      data: {
        issueId: await issue("onCase"),
        caseId: await main.testCase("a"),
      },
    });
    await db.milestoneIssue.create({
      data: {
        issueId: await issue("onMilestone"),
        milestoneId: await main.milestone("a"),
      },
    });
    const mainSession = await main.session("a");
    await db.sessions.update({
      where: { id: mainSession },
      data: { issues: { connect: { id: await issue("onSession") } } },
    });
    const mainRun = await main.run("a");
    await db.testRuns.update({
      where: { id: mainRun },
      data: { issues: { connect: { id: await issue("onRun") } } },
    });
    await db.sessionResults.create({
      data: {
        sessionId: mainSession,
        statusId: status.id,
        createdById: adminUserId,
        issues: { connect: { id: await issue("onSessionResult") } },
      },
    });
    const runCase = await db.testRunCases.create({
      data: { testRunId: mainRun, repositoryCaseId: await main.testCase("b") },
      select: { id: true, repositoryCaseId: true },
    });
    const result = await db.testRunResults.create({
      data: {
        testRunId: mainRun,
        testRunCaseId: runCase.id,
        statusId: status.id,
        executedById: adminUserId,
        issues: { connect: { id: await issue("onResult") } },
      },
      select: { id: true },
    });
    const step = await db.steps.create({
      data: { testCaseId: runCase.repositoryCaseId, order: 0 },
      select: { id: true },
    });
    await db.testRunStepResults.create({
      data: {
        testRunResultId: result.id,
        stepId: step.id,
        statusId: status.id,
        issues: { connect: { id: await issue("onStepResult") } },
      },
    });
    // Reached twice: the view still lists the pair once.
    const twice = await issue("twice");
    await db.issueProjectMembership.create({
      data: { issueId: twice, projectId },
    });
    await db.repositoryCaseIssue.create({
      data: { issueId: twice, caseId: await main.testCase("c") },
    });

    // Not visible in the main project. The results of the deleted run and
    // session are not flagged themselves.
    const deletedRun = await main.run("deleted", true);
    await db.testRuns.update({
      where: { id: deletedRun },
      data: { issues: { connect: { id: await issue("onDeletedRun") } } },
    });
    const deletedRunCase = await db.testRunCases.create({
      data: {
        testRunId: deletedRun,
        repositoryCaseId: runCase.repositoryCaseId,
      },
      select: { id: true },
    });
    const deletedRunResult = await db.testRunResults.create({
      data: {
        testRunId: deletedRun,
        testRunCaseId: deletedRunCase.id,
        statusId: status.id,
        executedById: adminUserId,
        issues: { connect: { id: await issue("onDeletedRunResult") } },
      },
      select: { id: true },
    });
    await db.testRunStepResults.create({
      data: {
        testRunResultId: deletedRunResult.id,
        stepId: step.id,
        statusId: status.id,
        issues: { connect: { id: await issue("onDeletedRunStepResult") } },
      },
    });
    const deletedSession = await main.session("deleted", true);
    await db.sessions.update({
      where: { id: deletedSession },
      data: { issues: { connect: { id: await issue("onDeletedSession") } } },
    });
    await db.sessionResults.create({
      data: {
        sessionId: deletedSession,
        statusId: status.id,
        createdById: adminUserId,
        issues: { connect: { id: await issue("onDeletedSessionResult") } },
      },
    });
    await db.repositoryCaseIssue.create({
      data: {
        issueId: await issue("onDeletedCase"),
        caseId: await main.testCase("deleted", true),
      },
    });
    await db.milestoneIssue.create({
      data: {
        issueId: await issue("onDeletedMilestone"),
        milestoneId: await main.milestone("deleted", true),
      },
    });
    await db.repositoryCaseIssue.create({
      data: {
        issueId: await issue("otherProjectOnly"),
        caseId: await other.testCase("a"),
      },
    });
    await issue("unlinked");

    // Registered last, so it runs first: deleting an issue takes its links
    // with it.
    cleanup.push(() =>
      db.issue.deleteMany({ where: { id: { in: Object.values(issueIds) } } })
    );
  });

  afterAll(async () => {
    for (const step of cleanup.reverse()) await step();
    await db.$disconnect();
  });

  const VISIBLE = [
    "home",
    "imported",
    "onCase",
    "onMilestone",
    "onSession",
    "onRun",
    "onSessionResult",
    "onResult",
    "onStepResult",
    "twice",
  ];
  const HIDDEN = [
    "onDeletedCase",
    "onDeletedMilestone",
    "onDeletedRun",
    "onDeletedRunResult",
    "onDeletedRunStepResult",
    "onDeletedSession",
    "onDeletedSessionResult",
    "otherProjectOnly",
    "unlinked",
  ];

  const namesOf = (rows: Array<{ id: number }>) => {
    const byId = new Map(
      Object.entries(issueIds).map(([name, id]) => [id, name])
    );
    return rows.map((row) => byId.get(row.id) ?? `#${row.id}`).sort();
  };
  const ours = () => ({ id: { in: Object.values(issueIds) } });

  it("lists an issue for each kind of link, and none of the links that do not count", async () => {
    const rows = await db.issue.findMany({
      where: { AND: [ours(), issueInProjectWhere(projectId)] },
      select: { id: true },
    });

    expect(namesOf(rows)).toEqual([...VISIBLE].sort());
    for (const name of HIDDEN) expect(namesOf(rows)).not.toContain(name);
  });

  it("gives the same issues as the nine relation filters, in both projects", async () => {
    for (const id of [projectId, otherProjectId]) {
      const [viaView, viaFilters] = await Promise.all([
        db.issue.findMany({
          where: { AND: [ours(), issueInProjectWhere(id)] },
          select: { id: true },
        }),
        db.issue.findMany({
          where: { AND: [ours(), nineArmFilter(id)] },
          select: { id: true },
        }),
      ]);
      expect(namesOf(viaView)).toEqual(namesOf(viaFilters));
    }
  });

  it("lists each issue and project pair once", async () => {
    const rows = await db.$queryRaw<Array<{ pairs: bigint }>>`
      SELECT count(*) AS pairs FROM "IssueProjectVisibility"
      WHERE "issueId" = ${issueIds.twice} AND "projectId" = ${projectId}`;

    expect(Number(rows[0].pairs)).toBe(1);
  });

  describe("under the access rules", () => {
    const visibleTo = async (userId: string, id: number) => {
      const user = await db.user.findUnique({
        where: { id: userId },
        include: { role: { include: { rolePermissions: true } } },
      });
      const authDb = await getAuthDb(user as never);
      return namesOf(
        await authDb.issue.findMany({
          where: { AND: [ours(), issueInProjectWhere(id)] },
          select: { id: true },
        })
      );
    };

    it("shows a member of the project the same issues", async () => {
      expect(await visibleTo(memberUserId, projectId)).toEqual(
        [...VISIBLE].sort()
      );
    });

    it("shows a member nothing for a project they cannot open", async () => {
      expect(await visibleTo(memberUserId, otherProjectId)).toEqual([]);
    });

    it("shows a user outside the project nothing", async () => {
      expect(await visibleTo(outsiderUserId, projectId)).toEqual([]);
    });

    it("shows a system admin every project's issues", async () => {
      expect(await visibleTo(adminUserId, otherProjectId)).toEqual([
        "otherProjectOnly",
      ]);
    });

    it("does not let a user read the view's rows for a project they cannot open", async () => {
      const user = await db.user.findUnique({
        where: { id: outsiderUserId },
        include: { role: { include: { rolePermissions: true } } },
      });
      const authDb = await getAuthDb(user as never);

      expect(
        await authDb.issueProjectVisibility.findMany({
          where: { projectId },
        })
      ).toEqual([]);
    });
  });
});
