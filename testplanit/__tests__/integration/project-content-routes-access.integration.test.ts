// Live-DB check of the routes that return project content: an account that
// cannot open a project gets none of it, and a member still does. Only the
// session is replaced; the handlers, the access rules and Postgres are real.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/project-content-routes-access.integration.test.ts

import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";

import {
  type AccessActors,
  type Actor,
  type ProjectContent,
  cleanupAccessActors,
  createAccessActors,
  sessionOf,
} from "./accessActorsFixture";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const sessionRef: { current: ReturnType<typeof sessionOf> | null } = {
  current: null,
};

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => sessionRef.current),
}));
vi.mock("~/server/auth", () => ({
  authOptions: {},
  getServerAuthSession: vi.fn(async () => sessionRef.current),
}));

import { GET as milestoneExport } from "~/app/api/milestones/[milestoneId]/export/route";
import { POST as casesByProject } from "~/app/api/repository-cases/by-project/route";
import { POST as casesFetchMany } from "~/app/api/projects/[projectId]/cases/fetch-many/route";
import { POST as drillDown } from "~/app/api/report-builder/drill-down/route";
import { POST as executionLog } from "~/app/api/report-builder/execution-log/route";
import { POST as issueTestCoverage } from "~/app/api/report-builder/issue-test-coverage/route";
import { POST as issueTracking } from "~/app/api/report-builder/issue-tracking/route";
import { POST as testCaseHealth } from "~/app/api/report-builder/test-case-health/route";
import { GET as sessionSummary } from "~/app/api/sessions/[sessionId]/summary/route";
import { GET as runSummary } from "~/app/api/test-runs/[testRunId]/summary/route";
import { internalReportBypassToken } from "~/lib/internalReportBypass";
import { issuesOfOtherProjects } from "~/lib/services/issueAccess";

const db = createRawDbClient();
const TAG = `pcra-${Date.now().toString(36)}`;

let actors: AccessActors;

function post(path: string, body: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

interface Answer {
  status: number;
  text: string;
}

async function as(
  actor: Actor,
  call: () => Promise<Response>
): Promise<Answer> {
  sessionRef.current = sessionOf(actor);
  try {
    const response = await call();
    return { status: response.status, text: await response.text() };
  } finally {
    sessionRef.current = null;
  }
}

/** Accounts that cannot open `closed`, with the reason. */
function shutOutOfClosed(): Array<[string, Actor]> {
  return [
    ["a NONE account with no grant", actors.none],
    ["a NONE account that kept an own role row", actors.noneWithRow],
    ["a NONE account that is still in a granted group", actors.noneInGroup],
    ["a NONE account that is still listed on the project", actors.noneAssigned],
    ["a user with no grant", actors.outsider],
    ["a user with an own No Access row", actors.denied],
    [
      "a user with an own No Access row in a granted group",
      actors.deniedInGroup,
    ],
  ];
}

/** Accounts that cannot open `open`, whose default lets every user in. */
function shutOutOfOpen(): Array<[string, Actor]> {
  return [
    ["a NONE account with no grant", actors.none],
    ["a NONE account that kept an own role row", actors.noneWithRow],
    ["a NONE account that is still in a granted group", actors.noneInGroup],
    ["a NONE account that is still listed on the project", actors.noneAssigned],
    ["a user with an own No Access row", actors.denied],
    [
      "a user with an own No Access row in a granted group",
      actors.deniedInGroup,
    ],
  ];
}

describeIntegration("project content routes and access (live DB)", () => {
  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`select current_database()`;
    if (dbName === "ew" || dbName.startsWith("ew_")) {
      throw new Error(`Refusing to run against ${dbName}`);
    }
    actors = await createAccessActors(db, TAG);
  }, 120_000);

  afterAll(async () => {
    await cleanupAccessActors(db, actors ?? null);
    await db.$disconnect();
  }, 120_000);

  describe("cases of a project (by-project)", () => {
    const call = (project: ProjectContent) => () =>
      casesByProject(
        post("/api/repository-cases/by-project", {
          projectId: project.projectId,
        })
      );

    it("gives a member the cases", async () => {
      const answer = await as(actors.member, call(actors.closed));
      expect(answer.status).toBe(200);
      expect(answer.text).toContain(actors.closed.caseName);
    });

    it("refuses every account shut out of a No Access project", async () => {
      for (const [label, actor] of shutOutOfClosed()) {
        const answer = await as(actor, call(actors.closed));
        expect.soft(answer.status, `${label}: status`).not.toBe(200);
        expect
          .soft(answer.text.includes(actors.closed.caseName), `${label}: cases`)
          .toBe(false);
      }
    });

    it("refuses every account shut out of a Global Role project", async () => {
      for (const [label, actor] of shutOutOfOpen()) {
        const answer = await as(actor, call(actors.open));
        expect.soft(answer.status, `${label}: status`).not.toBe(200);
        expect
          .soft(answer.text.includes(actors.open.caseName), `${label}: cases`)
          .toBe(false);
      }
    });
  });

  describe("cases by id (fetch-many)", () => {
    const call = (project: ProjectContent) => () =>
      casesFetchMany(
        post(`/api/projects/${project.projectId}/cases/fetch-many`, {
          caseIds: [project.caseId],
        }),
        { params: Promise.resolve({ projectId: String(project.projectId) }) }
      );

    it("gives a member the cases", async () => {
      const answer = await as(actors.member, call(actors.closed));
      expect(answer.status).toBe(200);
      expect(answer.text).toContain(actors.closed.caseName);
    });

    it("refuses every account shut out of a No Access project", async () => {
      for (const [label, actor] of shutOutOfClosed()) {
        const answer = await as(actor, call(actors.closed));
        expect.soft(answer.status, `${label}: status`).not.toBe(200);
        expect
          .soft(answer.text.includes(actors.closed.caseName), `${label}: cases`)
          .toBe(false);
      }
    });

    it("refuses every account shut out of a Global Role project", async () => {
      for (const [label, actor] of shutOutOfOpen()) {
        const answer = await as(actor, call(actors.open));
        expect.soft(answer.status, `${label}: status`).not.toBe(200);
        expect
          .soft(answer.text.includes(actors.open.caseName), `${label}: cases`)
          .toBe(false);
      }
    });
  });

  describe("summary of a test run", () => {
    const call = (project: ProjectContent) => () =>
      runSummary(
        new NextRequest(
          `http://localhost/api/test-runs/${project.runId}/summary?includeCaseDetails=true`
        ),
        { params: Promise.resolve({ testRunId: String(project.runId) }) }
      );

    it("gives a member the summary", async () => {
      const answer = await as(actors.member, call(actors.closed));
      expect(answer.status).toBe(200);
      expect(answer.text).toContain(actors.closed.caseName);
    });

    it("refuses every account shut out of a No Access project", async () => {
      for (const [label, actor] of shutOutOfClosed()) {
        const answer = await as(actor, call(actors.closed));
        expect.soft(answer.status, `${label}: status`).not.toBe(200);
        expect
          .soft(answer.text.includes(actors.closed.caseName), `${label}: cases`)
          .toBe(false);
      }
    });

    it("refuses every account shut out of a Global Role project", async () => {
      for (const [label, actor] of shutOutOfOpen()) {
        const answer = await as(actor, call(actors.open));
        expect.soft(answer.status, `${label}: status`).not.toBe(200);
        expect
          .soft(answer.text.includes(actors.open.caseName), `${label}: cases`)
          .toBe(false);
      }
    });
  });

  describe("project reports without a usable project id", () => {
    const reports: Array<[string, (req: NextRequest) => Promise<Response>]> = [
      ["execution-log", executionLog as never],
      ["test-case-health", testCaseHealth as never],
      ["issue-test-coverage", issueTestCoverage as never],
    ];
    const badIds: unknown[] = ["abc", "0", " ", [], [1, 2], {}, { gt: 0 }];

    it("answers a member for their own project", async () => {
      for (const [name, handler] of reports) {
        const answer = await as(actors.member, () =>
          handler(
            post(`/api/report-builder/${name}`, {
              projectId: actors.closed.projectId,
            })
          )
        );
        expect.soft(answer.status, name).toBe(200);
      }
    });

    it("refuses a member's request for a project they cannot open", async () => {
      for (const [name, handler] of reports) {
        const answer = await as(actors.outsider, () =>
          handler(
            post(`/api/report-builder/${name}`, {
              projectId: actors.closed.projectId,
            })
          )
        );
        expect.soft(answer.status, name).toBe(403);
      }
    });

    it("never answers for every project", async () => {
      const callers: Array<[string, Actor]> = [
        ["a NONE account with no grant", actors.none],
        ["a user with no grant", actors.outsider],
        ["a member", actors.member],
      ];
      for (const [name, handler] of reports) {
        for (const badId of badIds) {
          for (const [label, actor] of callers) {
            const answer = await as(actor, () =>
              handler(
                post(`/api/report-builder/${name}`, {
                  projectId: badId,
                  pageSize: 100,
                })
              )
            );
            const where = `${name}, projectId ${JSON.stringify(badId)}, ${label}`;
            expect.soft(answer.status, `${where}: status`).not.toBe(200);
            for (const project of [actors.closed, actors.former]) {
              expect
                .soft(
                  answer.text.includes(project.caseName) ||
                    answer.text.includes(project.projectName),
                  `${where}: content of ${project.projectName}`
                )
                .toBe(false);
            }
          }
        }
      }
    });
  });

  describe("report drill-down without a project", () => {
    const contexts = [
      { reportType: "test-execution", metricId: "testResults" },
      { reportType: "repository-stats", metricId: "testCaseCount" },
    ];

    it("never lists records of projects the caller cannot open", async () => {
      const callers: Array<[string, Actor]> = [
        ["a NONE account with no grant", actors.none],
        ["a user with no grant", actors.outsider],
      ];
      for (const context of contexts) {
        for (const [label, actor] of callers) {
          const answer = await as(actor, () =>
            drillDown(
              post("/api/report-builder/drill-down", {
                context: { ...context, dimensions: {} },
                limit: 10000,
              })
            )
          );
          const where = `${context.reportType}, ${label}`;
          expect.soft(answer.status, `${where}: status`).not.toBe(200);
          for (const project of [actors.closed, actors.former]) {
            expect
              .soft(
                answer.text.includes(project.caseName) ||
                  answer.text.includes(project.runName),
                `${where}: content of ${project.projectName}`
              )
              .toBe(false);
          }
        }
      }
    });
  });

  describe("issues that reach across projects", () => {
    let integrationId: number;
    let trackerIssueId: number;
    let closedIssueId: number;
    let closedDefectId: number;
    let openIssueId: number;
    const trackerName = `${TAG}-shared-tracker`;
    const trackerTitle = `${TAG}-shared-ticket`;
    const closedTitle = `${TAG}-closed-requirement`;
    const closedDefectTitle = `${TAG}-closed-defect`;

    beforeAll(async () => {
      const integration = await db.integration.create({
        data: {
          name: trackerName,
          provider: "JIRA",
          authType: "API_KEY",
          status: "ACTIVE",
          credentials: {},
        },
      });
      integrationId = integration.id;
      const issue = (
        label: string,
        title: string,
        projectId: number,
        tracker: boolean
      ) =>
        db.issue.create({
          data: {
            name: `${TAG}-${label}`,
            title,
            projectId,
            createdById: actors.admin.id,
            ...(tracker
              ? {
                  integrationId,
                  externalId: `${TAG}-${label}`,
                  externalKey: `${TAG}-${label}`,
                }
              : { isRequirement: true }),
          },
          select: { id: true },
        });
      // One tracker ticket, at home in `open`, linked from a case of each project.
      trackerIssueId = (
        await issue("TICKET-1", trackerTitle, actors.open.projectId, true)
      ).id;
      // Written in the app for `closed`, and linked to a case of `open`.
      closedIssueId = (
        await issue("REQ-closed", closedTitle, actors.closed.projectId, false)
      ).id;
      openIssueId = (
        await issue(
          "REQ-open",
          `${TAG}-open-requirement`,
          actors.open.projectId,
          false
        )
      ).id;
      // A defect written in the app for `closed`, and linked to a case of `open`.
      closedDefectId = (
        await db.issue.create({
          data: {
            name: `${TAG}-BUG-closed`,
            title: closedDefectTitle,
            projectId: actors.closed.projectId,
            createdById: actors.admin.id,
          },
          select: { id: true },
        })
      ).id;
      await db.repositoryCaseIssue.createMany({
        data: [
          { caseId: actors.open.caseId, issueId: trackerIssueId },
          { caseId: actors.closed.caseId, issueId: trackerIssueId },
          { caseId: actors.open.caseId, issueId: closedIssueId },
          { caseId: actors.open.caseId, issueId: closedDefectId },
        ],
      });
      await db.milestoneIssue.create({
        data: { milestoneId: actors.open.milestoneId, issueId: trackerIssueId },
      });
    });

    afterAll(async () => {
      const issueIds = [
        trackerIssueId,
        closedIssueId,
        closedDefectId,
        openIssueId,
      ];
      await db.milestoneIssue.deleteMany({
        where: { issueId: { in: issueIds } },
      });
      await db.repositoryCaseIssue.deleteMany({
        where: { issueId: { in: issueIds } },
      });
      await db.issue.deleteMany({ where: { id: { in: issueIds } } });
      await db.integration.deleteMany({ where: { id: integrationId } });
    });

    const coverageOfOpen = () =>
      issueTestCoverage(
        post("/api/report-builder/issue-test-coverage", {
          projectId: actors.open.projectId,
        })
      );
    const linkedCasesOfOpen = () =>
      drillDown(
        post("/api/report-builder/drill-down", {
          context: {
            reportType: "issue-tracking",
            metricId: "linkedCaseCount",
            mode: "project",
            projectId: actors.open.projectId,
            dimensions: {},
          },
          limit: 500,
        })
      );

    it("lists the linked cases of every project to a caller who can open them all", async () => {
      for (const actor of [actors.member, actors.admin]) {
        for (const call of [coverageOfOpen, linkedCasesOfOpen]) {
          const answer = await as(actor, call);
          expect.soft(answer.status, actor.name).toBe(200);
          expect.soft(answer.text, actor.name).toContain(actors.open.caseName);
          expect
            .soft(answer.text, actor.name)
            .toContain(actors.closed.caseName);
        }
      }
    });

    it("lists only the cases of projects the caller can open in an issue coverage report", async () => {
      const answer = await as(actors.outsider, coverageOfOpen);

      expect(answer.status).toBe(200);
      expect(answer.text).toContain(actors.open.caseName);
      expect(answer.text).not.toContain(actors.closed.caseName);
    });

    it("lists only the cases of projects the caller can open behind the Linked Cases count", async () => {
      const answer = await as(actors.outsider, () =>
        drillDown(
          post("/api/report-builder/drill-down", {
            context: {
              reportType: "issue-tracking",
              metricId: "linkedCaseCount",
              mode: "project",
              projectId: actors.open.projectId,
              dimensions: {},
            },
            limit: 500,
          })
        )
      );

      expect(answer.status).toBe(200);
      expect(answer.text).toContain(actors.open.caseName);
      expect(answer.text).not.toContain(actors.closed.caseName);
      expect(answer.text).not.toContain(actors.closed.projectName);
    });

    const issueTrackingOfOpen = (headers: Record<string, string> = {}) =>
      issueTracking(
        new NextRequest("http://localhost/api/report-builder/issue-tracking", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({
            projectId: actors.open.projectId,
            dimensions: ["issueTracker"],
            metrics: ["issueCount", "linkedCaseCount"],
          }),
        })
      );
    /** Issue Count and Linked Cases of each row, by the tracker's name. */
    const byTracker = (text: string): Record<string, [number, number]> =>
      Object.fromEntries(
        (JSON.parse(text).results as any[]).map((row) => [
          row.issueTracker?.name,
          [row["Issue Count"], row["Linked Cases"]],
        ])
      );
    const issuesOfOpen = () =>
      drillDown(
        post("/api/report-builder/drill-down", {
          context: {
            reportType: "issue-tracking",
            metricId: "issueCount",
            mode: "project",
            projectId: actors.open.projectId,
            dimensions: {},
          },
          limit: 500,
        })
      );

    it("counts every linked case and issue for a caller who can open every project", async () => {
      for (const actor of [actors.member, actors.admin]) {
        const answer = await as(actor, issueTrackingOfOpen);
        expect.soft(answer.status, actor.name).toBe(200);
        const rows = byTracker(answer.text);
        expect.soft(rows[trackerName], actor.name).toEqual([1, 2]);
        expect.soft(rows.Internal, actor.name).toEqual([1, 1]);
      }
    });

    it("counts only the linked cases and the issues a caller can open in the Issue Tracking report", async () => {
      const answer = await as(actors.outsider, issueTrackingOfOpen);

      expect(answer.status).toBe(200);
      const rows = byTracker(answer.text);
      expect(rows[trackerName]).toEqual([1, 1]);
      expect(rows.Internal ?? [0, 0]).toEqual([0, 0]);
    });

    it("counts the shared project's own cases and issues in a share replay", async () => {
      sessionRef.current = null;
      const response = await issueTrackingOfOpen({
        "x-shared-report-bypass": internalReportBypassToken(),
      });

      expect(response.status).toBe(200);
      const rows = byTracker(await response.text());
      expect(rows[trackerName]).toEqual([1, 1]);
      expect(rows.Internal ?? [0, 0]).toEqual([0, 0]);
    });

    it("lists no issue written for another project behind the Issue Count", async () => {
      const outsider = await as(actors.outsider, issuesOfOpen);
      expect(outsider.status).toBe(200);
      expect(outsider.text).toContain(trackerTitle);
      expect(outsider.text).not.toContain(closedDefectTitle);

      const admin = await as(actors.admin, issuesOfOpen);
      expect(admin.text).toContain(trackerTitle);
      expect(admin.text).toContain(closedDefectTitle);
    });

    it("lists no case through an issue the caller cannot read behind the Linked Cases count", async () => {
      const casesOfInternalIssues = () =>
        drillDown(
          post("/api/report-builder/drill-down", {
            context: {
              reportType: "issue-tracking",
              metricId: "linkedCaseCount",
              mode: "project",
              projectId: actors.open.projectId,
              dimensions: { issueTracker: { id: null, name: "Internal" } },
            },
            limit: 500,
          })
        );

      const outsider = await as(actors.outsider, casesOfInternalIssues);
      expect(outsider.status).toBe(200);
      expect(JSON.parse(outsider.text).total).toBe(0);
      expect(outsider.text).not.toContain(actors.open.caseName);

      const admin = await as(actors.admin, casesOfInternalIssues);
      expect(JSON.parse(admin.text).total).toBe(1);
      expect(admin.text).toContain(actors.open.caseName);
    });

    it("names no project in the rows behind the Issue Count", async () => {
      const answer = await as(actors.admin, issuesOfOpen);

      const rows = JSON.parse(answer.text).data as Record<string, unknown>[];
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row).not.toHaveProperty("project");
        expect(row).not.toHaveProperty("projectId");
      }
    });

    it("lists only the linked cases a caller can open in a milestone export", async () => {
      const call = () =>
        milestoneExport(
          new NextRequest(
            `http://localhost/api/milestones/${actors.open.milestoneId}/export`
          ),
          {
            params: Promise.resolve({
              milestoneId: String(actors.open.milestoneId),
            }),
          }
        );
      const listed = (text: string) =>
        (JSON.parse(text).traceability as Array<{ caseName: string | null }>)
          .map((row) => row.caseName)
          .sort();

      const outsider = await as(actors.outsider, call);
      expect(outsider.status).toBe(200);
      expect(listed(outsider.text)).toEqual([actors.open.caseName]);

      const admin = await as(actors.admin, call);
      expect(listed(admin.text)).toEqual(
        [actors.closed.caseName, actors.open.caseName].sort()
      );
    });

    it("gives no issue written for another project with a project's cases", async () => {
      const call = () =>
        casesFetchMany(
          post(`/api/projects/${actors.open.projectId}/cases/fetch-many`, {
            caseIds: [actors.open.caseId],
          }),
          {
            params: Promise.resolve({
              projectId: String(actors.open.projectId),
            }),
          }
        );

      const outsider = await as(actors.outsider, call);
      expect(outsider.status).toBe(200);
      expect(outsider.text).toContain(trackerTitle);
      expect(outsider.text).not.toContain(closedTitle);

      const admin = await as(actors.admin, call);
      expect(admin.text).toContain(closedTitle);
    });

    it("names the issues that cannot be attached to a record of a project", async () => {
      expect(
        await issuesOfOtherProjects(actors.open.projectId, [
          trackerIssueId,
          closedIssueId,
          openIssueId,
          closedIssueId,
        ])
      ).toEqual([closedIssueId]);
      expect(
        await issuesOfOtherProjects(actors.closed.projectId, [closedIssueId])
      ).toEqual([]);
    });

    it("gives a person's public fields only with a project's cases", async () => {
      const answer = await as(actors.member, () =>
        casesFetchMany(
          post(`/api/projects/${actors.closed.projectId}/cases/fetch-many`, {
            caseIds: [actors.closed.caseId],
          }),
          {
            params: Promise.resolve({
              projectId: String(actors.closed.projectId),
            }),
          }
        )
      );

      expect(answer.status).toBe(200);
      const creator = JSON.parse(answer.text).cases?.[0]?.creator;
      expect(Object.keys(creator ?? {}).sort()).toEqual([
        "email",
        "id",
        "image",
        "name",
      ]);
    });
  });

  describe("session summary", () => {
    let defectId: number;
    const defectTitle = `${TAG}-session-defect`;

    beforeAll(async () => {
      defectId = (
        await db.issue.create({
          data: {
            name: `${TAG}-DEF-session`,
            title: defectTitle,
            projectId: actors.closed.projectId,
            createdById: actors.admin.id,
          },
          select: { id: true },
        })
      ).id;
      await db.sessionResults.update({
        where: { id: actors.closed.sessionResultId },
        data: { issues: { connect: { id: defectId } } },
      });
    });

    afterAll(async () => {
      await db.sessionResults.update({
        where: { id: actors.closed.sessionResultId },
        data: { issues: { set: [] } },
      });
      await db.issue.deleteMany({ where: { id: defectId } });
    });

    it("names the issues linked to the session's own results, and no others", async () => {
      const answer = await as(actors.member, () =>
        sessionSummary(
          new NextRequest(
            `http://localhost/api/sessions/${actors.closed.sessionId}/summary`
          ),
          {
            params: Promise.resolve({
              sessionId: String(actors.closed.sessionId),
            }),
          }
        )
      );

      expect(answer.status).toBe(200);
      const body = JSON.parse(answer.text);
      const result = body.results.find(
        (row: { id: number }) => row.id === actors.closed.sessionResultId
      );
      expect(result?.issueIds).toEqual([defectId]);
      expect(
        body.resultIssues.map((issue: { id: number }) => issue.id)
      ).toEqual([defectId]);
      expect(body.resultIssues[0].title).toBe(defectTitle);
    });
  });
});
