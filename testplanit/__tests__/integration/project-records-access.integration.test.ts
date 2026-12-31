// Live-DB check of records that belong to a project and are reached by
// something other than a list route: comments addressed by id, tracker
// issues, the case search index, requirement history, share links. Only the
// session and the outside services (search index, tracker) are replaced.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/project-records-access.integration.test.ts

import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  resolveAccessibleProjectIds,
  resolveCollaboratorScope,
  resolveViewerProjectScope,
} from "~/lib/authContext";
import { baseDb } from "~/lib/db";
import { createRawDbClient } from "~/lib/rawDbClient";
import { resolveEffectiveProjectAccess } from "~/lib/services/areaPermission";
import {
  resolveEffectiveProjectRoleId,
  resolveEffectiveProjectRolesForUsers,
} from "~/lib/services/effectiveRole";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { getAuthDb } from "~/lib/zenstack";

import {
  type AccessActors,
  type Actor,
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
vi.mock("next-auth/next", () => ({
  getServerSession: vi.fn(async () => sessionRef.current),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// No request exists here to read headers from.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
// No request carries a cookie here: the session above has finished signing in.
vi.mock("~/lib/auth/completedSignIn", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/auth/completedSignIn")>()),
  pendingSignInStepOfCookies: async () => null,
}));

// The note to a link's creator that someone viewed it: records each one the
// app decides to send.
const viewNotices: string[] = [];
vi.mock("~/lib/services/notificationService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/lib/services/notificationService")>();
  class RecordingNotificationService extends actual.NotificationService {
    static async createShareLinkAccessedNotification(creatorId: string) {
      viewNotices.push(creatorId);
      return undefined as never;
    }
  }
  return { ...actual, NotificationService: RecordingNotificationService };
});

// The replay of a shared report: records each report the app decides to run
// and answers with an empty one, so a check rests on whether it was run.
const replayCalls: Array<{ projectId: number | null }> = [];
vi.mock("~/lib/reports/sharedReportPayload", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/lib/reports/sharedReportPayload")>();
  return {
    ...actual,
    buildSharedReportPayload: async (args: { projectId: number | null }) => {
      replayCalls.push({ projectId: args.projectId });
      return { ok: true as const, payload: { results: [] } };
    },
  };
});

// The search index: records every query the app sends and answers with no
// hits, so a check can only rest on what the app asked for.
const searchCalls: unknown[] = [];
vi.mock("~/services/elasticsearchService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/services/elasticsearchService")>();
  return {
    ...actual,
    getElasticsearchClient: () => ({
      search: async (request: unknown) => {
        searchCalls.push(request);
        return {
          hits: { total: { value: 0 }, hits: [] },
          aggregations: {},
          suggest: {},
        };
      },
      count: async (request: unknown) => {
        searchCalls.push(request);
        return { count: 0 };
      },
    }),
  };
});

// The tracker: records every refresh the app asks for.
const trackerCalls: Array<{ userId: string; externalId: string }> = [];
vi.mock("~/lib/integrations/services/SyncService", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("~/lib/integrations/services/SyncService")
    >();
  return {
    ...actual,
    syncService: {
      queueIssueRefresh: async () => "job",
      performIssueRefresh: async (
        userId: string,
        _integrationId: number,
        externalId: string
      ) => {
        trackerCalls.push({ userId, externalId });
        return { success: true };
      },
    },
  };
});

import { deleteComment, updateComment } from "~/app/actions/comments";
import {
  revokeShareLink,
  unavailableShareLinkIds,
} from "~/app/actions/share-links";
import { getAssignmentsForRunCases } from "~/app/actions/getAssignmentsForRunCases";
import { getProjectEligibleRoles } from "~/app/actions/getProjectEligibleRoles";
import { GET as linkedIssues } from "~/app/api/integrations/jira/link-issue/route";
import { POST as issueSync } from "~/app/api/issues/[issueId]/sync/route";
import { POST as caseSearchCount } from "~/app/api/repository-cases/search/count/route";
import {
  GET as caseSuggestions,
  POST as caseSearch,
} from "~/app/api/repository-cases/search/route";
import { GET as sharedReport } from "~/app/api/share/[shareKey]/report/route";
import {
  GET as shareMetadata,
  POST as openShare,
} from "~/app/api/share/[shareKey]/route";
import { GET as caseDetail } from "~/app/api/test-runs/case-detail/route";

const db = createRawDbClient();
const TAG = `pra2-${Date.now().toString(36)}`;

let actors: AccessActors;

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

async function as<T>(actor: Actor, call: () => Promise<T>): Promise<T> {
  sessionRef.current = sessionOf(actor);
  try {
    return await call();
  } finally {
    sessionRef.current = null;
  }
}

async function policyDb(actor: Actor) {
  const user = await db.user.findUniqueOrThrow({
    where: { id: actor.id },
    include: { role: { include: { rolePermissions: true } } },
  });
  return getAuthDb(user as never);
}

/** Runs a policy-client call; a refusal by the rules counts as "did nothing". */
async function attempt(call: () => Promise<unknown>): Promise<void> {
  try {
    await call();
  } catch {
    /* the row read back afterwards is the judge */
  }
}

/** Every value of a `terms: { projectId: [...] }` clause anywhere in `query`. */
function projectTerms(query: unknown): number[] | null {
  let found: number[] | null = null;
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const record = node as Record<string, unknown>;
    const terms = record.terms as Record<string, unknown> | undefined;
    if (terms && Array.isArray(terms.projectId)) {
      found = [...(found ?? []), ...(terms.projectId as number[])];
    }
    const term = record.term as Record<string, unknown> | undefined;
    if (term && typeof term.projectId === "number") {
      found = [...(found ?? []), term.projectId];
    }
    Object.values(record).forEach(walk);
  };
  walk(query);
  return found;
}

describeIntegration("records of a project and access (live DB)", () => {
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

  describe("comment actions take one comment id", () => {
    const makeComments = async () => {
      // The caller's own comment, in a project they can open.
      const own = await db.comment.create({
        data: {
          content: doc(`${TAG}-own`),
          projectId: actors.open.projectId,
          repositoryCaseId: actors.open.caseId,
          creatorId: actors.member.id,
        },
      });
      // Someone else's comment, in a project the caller cannot open.
      const other = await db.comment.create({
        data: {
          content: doc(`${TAG}-other`),
          projectId: actors.former.projectId,
          repositoryCaseId: actors.former.caseId,
          creatorId: actors.admin.id,
        },
      });
      return { own, other };
    };

    it("deletes the caller's own comment", async () => {
      const { own } = await makeComments();
      await as(actors.member, () => deleteComment(own.id));
      const after = await db.comment.findUniqueOrThrow({
        where: { id: own.id },
      });
      expect(after.isDeleted).toBe(true);
    });

    it("leaves the author's own comment alone once they cannot open its project", async () => {
      const comment = await db.comment.create({
        data: {
          content: doc(`${TAG}-lost`),
          projectId: actors.closed.projectId,
          repositoryCaseId: actors.closed.caseId,
          creatorId: actors.denied.id,
        },
      });

      await as(actors.denied, () =>
        deleteComment(comment.id).catch(() => null)
      );
      await as(actors.denied, () =>
        updateComment({
          commentId: comment.id,
          content: doc(`${TAG}-rewritten`),
        } as never).catch(() => null)
      );

      const after = await db.comment.findUniqueOrThrow({
        where: { id: comment.id },
      });
      expect(after.isDeleted).toBe(false);
      expect(JSON.stringify(after.content)).toContain(`${TAG}-lost`);
    });

    it("leaves another user's comment alone when the id is a filter", async () => {
      const { own, other } = await makeComments();
      await as(actors.member, () =>
        deleteComment({ in: [own.id, other.id] } as never).catch(() => null)
      );
      const after = await db.comment.findUniqueOrThrow({
        where: { id: other.id },
      });
      expect(after.isDeleted).toBe(false);
    });

    it("does not rewrite another user's comment when the id is a filter", async () => {
      const { own, other } = await makeComments();
      await as(actors.member, () =>
        updateComment({
          commentId: { in: [own.id, other.id] },
          content: doc(`${TAG}-rewritten`),
        } as never).catch(() => null)
      );
      const after = await db.comment.findUniqueOrThrow({
        where: { id: other.id },
      });
      expect(JSON.stringify(after.content)).toContain(`${TAG}-other`);
      expect(after.isEdited).toBe(false);
    });
  });

  describe("a write that names one row", () => {
    it("is refused by the database client when a filter stands in for the id", async () => {
      const first = await db.comment.create({
        data: {
          content: doc(`${TAG}-key-1`),
          projectId: actors.open.projectId,
          repositoryCaseId: actors.open.caseId,
          creatorId: actors.member.id,
        },
      });
      const second = await db.comment.create({
        data: {
          content: doc(`${TAG}-key-2`),
          projectId: actors.former.projectId,
          repositoryCaseId: actors.former.caseId,
          creatorId: actors.admin.id,
        },
      });
      const key = { in: [first.id, second.id] } as never;

      await expect(
        db.comment.update({ where: { id: key }, data: { isEdited: true } })
      ).rejects.toThrow(/takes one value/);
      await expect(db.comment.delete({ where: { id: key } })).rejects.toThrow(
        /takes one value/
      );
      await expect(
        db.comment.findUnique({ where: { id: key } })
      ).rejects.toThrow(/takes one value/);
      await expect(
        db.userProjectPermission.findUnique({
          where: {
            userId_projectId: {
              userId: actors.member.id,
              projectId: {
                in: [actors.open.projectId, actors.former.projectId],
              } as never,
            },
          },
        })
      ).rejects.toThrow(/takes one value/);

      const after = await db.comment.findMany({
        where: { id: { in: [first.id, second.id] } },
        select: { isEdited: true, isDeleted: true },
      });
      expect(after).toHaveLength(2);
      expect(after.every((row) => !row.isEdited && !row.isDeleted)).toBe(true);
    });

    it("is refused on every client when a Date, Map or Set stands in for a value, and nothing changes", async () => {
      const edited = () =>
        db.comment.count({ where: { isEdited: true, isDeleted: false } });
      const total = () => db.comment.count();
      const before = { edited: await edited(), total: await total() };
      const policy = await policyDb(actors.admin);

      for (const stray of [new Date(), new Map(), new Set()] as never[]) {
        for (const client of [db, baseDb, policy]) {
          await expect(
            client.comment.update({
              where: { id: stray },
              data: { isEdited: true },
            })
          ).rejects.toThrow();
          await expect(
            client.comment.delete({ where: { id: stray } })
          ).rejects.toThrow();
          await expect(
            client.comment.findUnique({ where: { id: stray } })
          ).rejects.toThrow();
          await expect(
            client.comment.updateMany({
              where: { id: stray },
              data: { isEdited: true },
            })
          ).rejects.toThrow(/is not a value or a filter/);
          await expect(
            client.comment.deleteMany({ where: { projectId: stray } })
          ).rejects.toThrow(/is not a value or a filter/);
          await expect(
            client.comment.findFirst({
              where: { projectId: actors.open.projectId, id: stray },
            })
          ).rejects.toThrow(/is not a value or a filter/);
          await expect(
            client.comment.count({ where: { creator: stray } })
          ).rejects.toThrow(/is not a value or a filter/);
        }
      }

      expect({ edited: await edited(), total: await total() }).toEqual(before);
      // A date stays a value where a date belongs.
      expect(
        await db.comment.count({ where: { createdAt: { gte: new Date(0) } } })
      ).toBe(before.total);
    });
  });

  describe("refreshing a tracker issue", () => {
    let issueId: number;
    let integrationId: number;
    const title = `${TAG}-tracker-issue`;

    beforeAll(async () => {
      const integration = await db.integration.create({
        data: {
          name: `${TAG}-tracker`,
          provider: "JIRA",
          authType: "API_KEY",
          status: "ACTIVE",
          credentials: {},
        },
      });
      integrationId = integration.id;
      const issue = await db.issue.create({
        data: {
          name: `${TAG}-KEY-1`,
          title,
          externalId: `${TAG}-KEY-1`,
          externalKey: `${TAG}-KEY-1`,
          integrationId,
          createdById: actors.admin.id,
        },
      });
      issueId = issue.id;
    });

    afterAll(async () => {
      await db.issue.deleteMany({ where: { integrationId } });
      await db.integration.deleteMany({ where: { id: integrationId } });
    });

    const call = () =>
      issueSync(
        new NextRequest(`http://localhost/api/issues/${issueId}/sync`, {
          method: "POST",
        }),
        { params: Promise.resolve({ issueId: String(issueId) }) }
      );

    it("refreshes the issue for a user", async () => {
      trackerCalls.length = 0;
      const response = await as(actors.member, call);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(title);
      expect(trackerCalls).toHaveLength(1);
    });

    it("refuses an account with no access level, whatever rows it kept", async () => {
      for (const [label, actor] of [
        ["no grant", actors.none],
        ["own role row", actors.noneWithRow],
        ["granted group", actors.noneInGroup],
      ] as Array<[string, Actor]>) {
        trackerCalls.length = 0;
        const response = await as(actor, call);
        const text = await response.text();
        expect.soft(response.status, `${label}: status`).not.toBe(200);
        expect
          .soft(text.includes(title), `${label}: issue content`)
          .toBe(false);
        expect.soft(trackerCalls, `${label}: tracker calls`).toHaveLength(0);
      }
    });
  });

  describe("searching the case index", () => {
    const fixtureProjects = () => [
      actors.open.projectId,
      actors.closed.projectId,
      actors.former.projectId,
    ];
    const cases: Array<[string, () => Actor, () => number[]]> = [
      ["a NONE account with no grant", () => actors.none, () => []],
      [
        "a NONE account that kept a role row",
        () => actors.noneWithRow,
        () => [],
      ],
      [
        "a user with no grant",
        () => actors.outsider,
        () => [actors.open.projectId],
      ],
      ["a user with an own No Access row", () => actors.denied, () => []],
      [
        "a member",
        () => actors.member,
        () => [actors.open.projectId, actors.closed.projectId],
      ],
    ];
    const requests: Array<[string, () => Promise<Response>]> = [
      [
        "search",
        () =>
          caseSearch(
            new NextRequest("http://localhost/api/repository-cases/search", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({}),
            })
          ),
      ],
      [
        "search limited to a project by the caller",
        () =>
          caseSearch(
            new NextRequest("http://localhost/api/repository-cases/search", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                filters: { projectIds: [actors.former.projectId] },
              }),
            })
          ),
      ],
      [
        "count",
        () =>
          caseSearchCount(
            new NextRequest(
              "http://localhost/api/repository-cases/search/count",
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({}),
              }
            )
          ),
      ],
      [
        "suggestions",
        () =>
          caseSuggestions(
            new NextRequest(
              "http://localhost/api/repository-cases/search?prefix=a&field=name"
            )
          ),
      ],
    ];

    it("only ever asks the index for projects the caller can open", async () => {
      for (const [who, actor, allowed] of cases) {
        for (const [what, request] of requests) {
          searchCalls.length = 0;
          await as(actor(), request);
          for (const query of searchCalls) {
            const asked = projectTerms(query);
            const where = `${what}, ${who}`;
            expect
              .soft(asked, `${where}: the query names its projects`)
              .not.toBeNull();
            const outside = (asked ?? fixtureProjects()).filter(
              (id) => fixtureProjects().includes(id) && !allowed().includes(id)
            );
            expect
              .soft(outside, `${where}: projects outside the caller's reach`)
              .toEqual([]);
          }
        }
      }
    });
  });

  describe("history of a requirement", () => {
    it("is read by members of its project only", async () => {
      await db.issue.update({
        where: { id: actors.closed.requirementId },
        data: { title: `${actors.closed.requirementTitle} v2` },
      });
      const stored = await db.issueVersions.count({
        where: { issueId: actors.closed.requirementId },
      });
      expect(stored).toBeGreaterThan(0);

      const read = async (actor: Actor) =>
        (await policyDb(actor)).issueVersions.count({
          where: { issueId: actors.closed.requirementId },
        });
      expect(await read(actors.member)).toBe(stored);
      expect.soft(await read(actors.outsider), "a user with no grant").toBe(0);
      expect
        .soft(await read(actors.denied), "a user with an own No Access row")
        .toBe(0);
    });
  });

  describe("a NONE account that kept a role", () => {
    const call = (caseId: number) => () =>
      caseDetail(
        new NextRequest(
          `http://localhost/api/test-runs/case-detail?caseId=${caseId}`
        )
      );

    it("gives a member the case", async () => {
      const response = await as(actors.member, call(actors.closed.caseId));
      expect(response.status).toBe(200);
      expect(await response.text()).toContain(actors.closed.caseName);
    });

    it("gets no case detail", async () => {
      const callers: Array<[string, Actor, number, string]> = [
        [
          "own role row",
          actors.noneWithRow,
          actors.closed.caseId,
          actors.closed.caseName,
        ],
        [
          "granted group",
          actors.noneInGroup,
          actors.closed.caseId,
          actors.closed.caseName,
        ],
        [
          "created the project",
          actors.noneCreator,
          actors.former.caseId,
          actors.former.caseName,
        ],
      ];
      for (const [label, actor, caseId, caseName] of callers) {
        const response = await as(actor, call(caseId));
        const text = await response.text();
        expect.soft(response.status, `${label}: status`).not.toBe(200);
        expect.soft(text.includes(caseName), `${label}: case`).toBe(false);
      }
    });
  });

  describe("what a record is linked or assigned to", () => {
    const linked = (caseId: number) => () =>
      linkedIssues(
        new NextRequest(
          `http://localhost/api/integrations/jira/link-issue?testCaseId=${caseId}`
        )
      );

    it("gives a member the issues linked to a case, and refuses everyone outside the project", async () => {
      const member = await as(actors.member, linked(actors.closed.caseId));
      expect(member.status).toBe(200);

      for (const [label, actor] of [
        ["a NONE account with no grant", actors.none],
        ["a NONE account that kept a role row", actors.noneWithRow],
        ["a user with no grant", actors.outsider],
        ["a user with an own No Access row", actors.denied],
      ] as Array<[string, Actor]>) {
        const response = await as(actor, linked(actors.closed.caseId));
        expect.soft(response.status, label).toBe(404);
      }
    });

    it("gives a member the assignments of a run's cases, and refuses everyone outside the project", async () => {
      const input = {
        originalRunId: actors.closed.runId,
        repositoryCaseIds: [actors.closed.caseId],
      };
      const member = await as(actors.member, () =>
        getAssignmentsForRunCases(input)
      );
      expect(member.success).toBe(true);
      expect(member.data).toHaveLength(1);

      for (const [label, actor] of [
        ["a NONE account with no grant", actors.none],
        ["a user with no grant", actors.outsider],
        ["a user with an own No Access row", actors.denied],
      ] as Array<[string, Actor]>) {
        const answer = await as(actor, () => getAssignmentsForRunCases(input));
        expect.soft(answer.success, label).toBe(false);
        expect.soft(answer.data, label).toEqual([]);
      }
    });

    it("names a project's reviewer roles to those who can open it, and to nobody without a session", async () => {
      const member = await as(actors.member, () =>
        getProjectEligibleRoles(actors.closed.projectId)
      );
      expect(member.map((role) => role.id)).toContain(actors.userRoleId);

      sessionRef.current = null;
      expect(await getProjectEligibleRoles(actors.closed.projectId)).toEqual(
        []
      );
      for (const [label, actor] of [
        ["a NONE account that kept a role row", actors.noneWithRow],
        ["a user with no grant", actors.outsider],
      ] as Array<[string, Actor]>) {
        const answer = await as(actor, () =>
          getProjectEligibleRoles(actors.closed.projectId)
        );
        expect.soft(answer, label).toEqual([]);
      }
    });
  });

  describe("roles of an account with no access level", () => {
    it("holds no role on a project, whatever rows or groups it kept", async () => {
      expect(
        await resolveEffectiveProjectRoleId(
          actors.member.id,
          actors.closed.projectId,
          db
        )
      ).toBe(actors.userRoleId);

      const kept = [
        actors.noneWithRow,
        actors.noneInGroup,
        actors.noneAssigned,
      ];
      for (const actor of kept) {
        expect
          .soft(
            await resolveEffectiveProjectRoleId(
              actor.id,
              actors.closed.projectId,
              db
            ),
            actor.name
          )
          .toBeNull();
        expect
          .soft(
            await resolveAccessibleProjectIds({
              id: actor.id,
              access: "NONE",
              roleId: actors.userRoleId,
            } as never),
            actor.name
          )
          .toEqual([]);
        expect
          .soft(await resolveViewerProjectScope(actor.id), actor.name)
          .toEqual([]);
      }
      const bulk = await resolveEffectiveProjectRolesForUsers(
        [actors.member.id, ...kept.map((actor) => actor.id)],
        actors.closed.projectId,
        db
      );
      expect(bulk.get(actors.member.id)).toBe(actors.userRoleId);
      for (const actor of kept) {
        expect.soft(bulk.get(actor.id), actor.name).toBeNull();
      }
    });

    it("answers no for an id that is not one id", async () => {
      const both = {
        in: [actors.open.projectId, actors.closed.projectId],
      } as never;
      expect(await userHasProjectAccess(actors.outsider, both)).toBe(false);
      const resolution = await resolveEffectiveProjectAccess(
        actors.projectAdmin.id,
        { in: [actors.closed.projectId, actors.former.projectId] } as never
      );
      expect(resolution.resolved).toBe(false);
      expect(resolution.isProjectAdmin).toBe(false);
      expect(
        await resolveEffectiveProjectRoleId(actors.member.id, both, db)
      ).toBeNull();
    });
  });

  describe("a group in the trash", () => {
    it("gives its members no project", async () => {
      const user = await db.user.create({
        data: {
          email: `${TAG}-group-only@example.test`,
          name: `${TAG} group only`,
          authMethod: "INTERNAL",
          access: "USER",
          roleId: actors.userRoleId,
        },
      });
      const group = await db.groups.create({
        data: {
          name: `${TAG}-trashed-group`,
          assignedUsers: { create: [{ userId: user.id }] },
        },
      });
      await db.groupProjectPermission.create({
        data: {
          groupId: group.id,
          projectId: actors.closed.projectId,
          accessType: "GLOBAL_ROLE",
          roleId: null,
        },
      });
      const scopeUser = {
        id: user.id,
        access: "USER",
        roleId: actors.userRoleId,
      } as never;

      try {
        // While the group exists its member opens the project.
        expect(await resolveViewerProjectScope(user.id)).toContain(
          actors.closed.projectId
        );
        expect(
          await resolveEffectiveProjectRoleId(
            user.id,
            actors.closed.projectId,
            db
          )
        ).toBe(actors.userRoleId);

        const memberPolicy = await policyDb({
          id: user.id,
          email: user.email,
          name: user.name,
          access: "USER",
        });
        const controlName = `${TAG}-live-group-folder`;
        await attempt(() =>
          memberPolicy.repositoryFolders.create({
            data: {
              projectId: actors.closed.projectId,
              repositoryId: actors.closed.repositoryId,
              name: controlName,
              creatorId: user.id,
            },
          })
        );
        expect(
          await db.repositoryFolders.count({ where: { name: controlName } })
        ).toBe(1);

        const colleague = {
          id: actors.member.id,
          access: "USER",
          roleId: actors.userRoleId,
        } as never;
        expect(
          (
            await resolveEffectiveProjectRolesForUsers(
              [user.id],
              actors.closed.projectId,
              db
            )
          ).get(user.id)
        ).toBe(actors.userRoleId);
        expect((await resolveCollaboratorScope(colleague)).userIds).toContain(
          user.id
        );

        await db.groups.update({
          where: { id: group.id },
          data: { isDeleted: true },
        });
        expect(
          (
            await resolveEffectiveProjectRolesForUsers(
              [user.id],
              actors.closed.projectId,
              db
            )
          ).get(user.id) ?? null
        ).toBeNull();
        expect(
          (await resolveCollaboratorScope(colleague)).userIds
        ).not.toContain(user.id);
        // The lists are cached per user for a minute: ask the uncached path.
        const { invalidateAccessibleProjectIds } =
          await import("~/lib/authContext");
        await invalidateAccessibleProjectIds(user.id);

        expect(await resolveAccessibleProjectIds(scopeUser)).not.toContain(
          actors.closed.projectId
        );
        expect(await userHasProjectAccess(user, actors.closed.projectId)).toBe(
          false
        );
        expect(
          await resolveEffectiveProjectRoleId(
            user.id,
            actors.closed.projectId,
            db
          )
        ).toBeNull();
        const ladder = await resolveEffectiveProjectAccess(
          user.id,
          actors.closed.projectId
        );
        expect(ladder.effectiveRole).toBeNull();

        // The rules themselves: nothing read, nothing written.
        const policy = await policyDb({
          id: user.id,
          email: user.email,
          name: user.name,
          access: "USER",
        });
        expect(
          await policy.repositoryCases.count({
            where: { projectId: actors.closed.projectId },
          })
        ).toBe(0);
        const folderName = `${TAG}-trashed-group-folder`;
        await attempt(() =>
          policy.repositoryFolders.create({
            data: {
              projectId: actors.closed.projectId,
              repositoryId: actors.closed.repositoryId,
              name: folderName,
              creatorId: user.id,
            },
          })
        );
        expect(
          await db.repositoryFolders.count({ where: { name: folderName } })
        ).toBe(0);
      } finally {
        await db.groupProjectPermission.deleteMany({
          where: { groupId: group.id },
        });
        await db.groupAssignment.deleteMany({ where: { groupId: group.id } });
        await db.groups.deleteMany({ where: { id: group.id } });
      }
    });
  });

  describe("share links", () => {
    const shareKey = (label: string) =>
      `${TAG}-${label}`.padEnd(40, "x").slice(0, 40);
    const linkData = (label: string, creatorId: string, projectId: number) => ({
      shareKey: shareKey(label),
      entityType: "REPORT" as const,
      entityConfig: { reportType: "test-execution" },
      projectId,
      createdById: creatorId,
      mode: "PUBLIC" as const,
    });

    afterAll(async () => {
      await db.shareLink.deleteMany({
        where: { shareKey: { startsWith: TAG } },
      });
    });

    it("can be created by a member", async () => {
      const policy = await policyDb(actors.member);
      await attempt(() =>
        policy.shareLink.create({
          data: linkData("member", actors.member.id, actors.closed.projectId),
        })
      );
      expect(
        await db.shareLink.count({ where: { shareKey: shareKey("member") } })
      ).toBe(1);
    });

    it("cannot be created by a NONE account that kept a role", async () => {
      for (const [label, actor] of [
        ["own-row", actors.noneWithRow],
        ["group", actors.noneInGroup],
      ] as Array<[string, Actor]>) {
        const policy = await policyDb(actor);
        await attempt(() =>
          policy.shareLink.create({
            data: linkData(`none-${label}`, actor.id, actors.closed.projectId),
          })
        );
        expect
          .soft(
            await db.shareLink.count({
              where: { shareKey: shareKey(`none-${label}`) },
            }),
            label
          )
          .toBe(0);
      }
    });

    it("is created in another account's name by an administrator only", async () => {
      const forged = async (label: string, actor: Actor) => {
        const policy = await policyDb(actor);
        await attempt(() =>
          policy.shareLink.create({
            data: linkData(
              `forged-${label}`,
              actors.member.id,
              actors.closed.projectId
            ),
          })
        );
        return db.shareLink.count({
          where: { shareKey: shareKey(`forged-${label}`) },
        });
      };

      expect(await forged("project-admin", actors.projectAdmin)).toBe(0);
      expect(await forged("admin", actors.admin)).toBe(1);

      const own = await policyDb(actors.projectAdmin);
      await attempt(() =>
        own.shareLink.create({
          data: linkData(
            "project-admin-own",
            actors.projectAdmin.id,
            actors.closed.projectId
          ),
        })
      );
      expect(
        await db.shareLink.count({
          where: { shareKey: shareKey("project-admin-own") },
        })
      ).toBe(1);
    });

    it("keeps its key, and is not removed for good by its creator", async () => {
      const link = await db.shareLink.create({
        data: linkData("kept", actors.member.id, actors.closed.projectId),
      });
      const policy = await policyDb(actors.member);
      await attempt(() =>
        policy.shareLink.update({
          where: { id: link.id },
          data: { shareKey: shareKey("moved") },
        })
      );
      await attempt(() => policy.shareLink.delete({ where: { id: link.id } }));

      const after = await db.shareLink.findUnique({ where: { id: link.id } });
      expect(after?.shareKey).toBe(shareKey("kept"));
    });

    it("stays revoked once an administrator revoked it", async () => {
      const link = await db.shareLink.create({
        data: {
          ...linkData("revoked", actors.member.id, actors.closed.projectId),
          isRevoked: true,
        },
      });
      const policy = await policyDb(actors.member);
      await attempt(() =>
        policy.shareLink.update({
          where: { id: link.id },
          data: { isRevoked: false },
        })
      );
      const after = await db.shareLink.findUniqueOrThrow({
        where: { id: link.id },
      });
      expect(after.isRevoked).toBe(true);
    });

    it("cannot be changed by its creator after they lost the project", async () => {
      const leaver = await db.user.create({
        data: {
          email: `${TAG}-leaver@example.test`,
          name: `${TAG} leaver`,
          authMethod: "INTERNAL",
          access: "USER",
          roleId: actors.userRoleId,
        },
      });
      const link = await db.shareLink.create({
        data: {
          ...linkData("leaver", leaver.id, actors.closed.projectId),
          mode: "AUTHENTICATED",
        },
      });
      const leaverActor: Actor = {
        id: leaver.id,
        email: leaver.email,
        name: leaver.name,
        access: "USER",
      };
      const policy = await policyDb(leaverActor);
      await attempt(() =>
        policy.shareLink.update({
          where: { id: link.id },
          data: { mode: "PUBLIC" },
        })
      );
      const after = await db.shareLink.findUniqueOrThrow({
        where: { id: link.id },
      });
      expect(after.mode).toBe("AUTHENTICATED");
    });
  });

  describe("a live share link and the account that created it", () => {
    const key = (label: string) =>
      `${TAG}-live-${label}`.padEnd(40, "x").slice(0, 40);
    const makeUser = async (
      label: string,
      data: Record<string, unknown> = {}
    ) =>
      db.user.create({
        data: {
          email: `${TAG}-link-${label}@example.test`,
          name: `${TAG} link ${label}`,
          authMethod: "INTERNAL",
          access: "USER",
          roleId: actors.userRoleId,
          ...data,
        },
      });
    const grant = (userId: string) =>
      db.userProjectPermission.create({
        data: {
          userId,
          projectId: actors.closed.projectId,
          accessType: "SPECIFIC_ROLE",
          roleId: actors.userRoleId,
        },
      });
    const makeLink = (
      label: string,
      creatorId: string,
      data: Record<string, unknown> = {}
    ) =>
      db.shareLink.create({
        data: {
          shareKey: key(label),
          entityType: "REPORT",
          entityConfig: {
            reportType: "test-execution",
            dimensions: [],
            metrics: [],
          },
          projectId: actors.closed.projectId,
          createdById: creatorId,
          mode: "PUBLIC",
          ...data,
        },
      });
    /** Opens the link as a visitor who is not signed in. */
    const open = async (label: string) => {
      replayCalls.length = 0;
      sessionRef.current = null;
      const response = await sharedReport(
        new NextRequest(`http://localhost/api/share/${key(label)}/report`),
        { params: Promise.resolve({ shareKey: key(label) }) }
      );
      return { status: response.status, body: await response.text() };
    };

    /** A change through the raw client leaves the cached project list behind. */
    const forgetCachedAccess = async (userId: string) => {
      const { invalidateAccessibleProjectIds } =
        await import("~/lib/authContext");
      await invalidateAccessibleProjectIds(userId);
    };

    /**
     * Looks the link up and then opens it, as a visitor who is not signed in,
     * and reads back what that left behind.
     */
    const visit = async (label: string) => {
      sessionRef.current = null;
      viewNotices.length = 0;
      const url = `http://localhost/api/share/${key(label)}`;
      const context = { params: Promise.resolve({ shareKey: key(label) }) };
      const metadata = await shareMetadata(new NextRequest(url), context);
      const opened = await openShare(
        new NextRequest(url, {
          method: "POST",
          body: "{}",
          headers: { "Content-Type": "application/json" },
        }),
        context
      );
      const link = await db.shareLink.findUniqueOrThrow({
        where: { shareKey: key(label) },
        select: {
          id: true,
          viewCount: true,
          _count: { select: { accessLogs: true } },
        },
      });
      return {
        metadata: { status: metadata.status, body: await metadata.json() },
        opened: opened.status,
        left: {
          views: link.viewCount,
          accessLogs: link._count.accessLogs,
          auditRows: await db.auditLog.count({
            where: {
              entityType: "ShareLink",
              entityId: link.id,
              action: "SHARE_LINK_ACCESSED",
            },
          }),
          notices: [...viewNotices],
        },
      };
    };

    afterAll(async () => {
      const links = await db.shareLink.findMany({
        where: { shareKey: { startsWith: `${TAG}-live-` } },
        select: { id: true },
      });
      await db.auditLog.deleteMany({
        where: {
          entityType: "ShareLink",
          entityId: { in: links.map((link) => link.id) },
        },
      });
      await db.shareLink.deleteMany({
        where: { shareKey: { startsWith: `${TAG}-live-` } },
      });
    });

    it("shows its report while its creator can open the project", async () => {
      await makeLink("member", actors.member.id);

      const answer = await open("member");

      expect(answer.status).toBe(200);
      expect(replayCalls).toEqual([{ projectId: actors.closed.projectId }]);
    });

    it("shows nothing once its creator was taken off the project", async () => {
      const creator = await makeUser("removed");
      await grant(creator.id);
      await makeLink("removed", creator.id);
      expect((await open("removed")).status).toBe(200);

      await db.userProjectPermission.deleteMany({
        where: { userId: creator.id, projectId: actors.closed.projectId },
      });
      await forgetCachedAccess(creator.id);

      const answer = await open("removed");
      expect(answer.status).toBe(403);
      expect(answer.body).toContain("can no longer show its report");
      expect(replayCalls).toEqual([]);
    });

    it("shows nothing once its creator has a No Access row, a NONE access level, or a deactivated or deleted account", async () => {
      const cases: Array<[string, (userId: string) => Promise<unknown>]> = [
        [
          "no-access",
          async (userId) => {
            await db.userProjectPermission.deleteMany({
              where: { userId, projectId: actors.closed.projectId },
            });
            await db.userProjectPermission.create({
              data: {
                userId,
                projectId: actors.closed.projectId,
                accessType: "NO_ACCESS",
              },
            });
          },
        ],
        [
          "none",
          (userId) =>
            db.user.update({ where: { id: userId }, data: { access: "NONE" } }),
        ],
        [
          "deactivated",
          (userId) =>
            db.user.update({
              where: { id: userId },
              data: { isActive: false },
            }),
        ],
        [
          "deleted",
          (userId) =>
            db.user.update({
              where: { id: userId },
              data: { isDeleted: true },
            }),
        ],
      ];
      for (const [label, change] of cases) {
        const creator = await makeUser(label);
        await grant(creator.id);
        await makeLink(label, creator.id);
        expect.soft((await open(label)).status, `${label}: before`).toBe(200);

        // The role row stays in every case but the first.
        await change(creator.id);
        await forgetCachedAccess(creator.id);

        const answer = await open(label);
        expect.soft(answer.status, `${label}: after`).toBe(403);
        expect.soft(replayCalls, `${label}: reports run`).toEqual([]);
      }
    });

    it("is counted and reported to its creator only while it shows its report", async () => {
      const creator = await makeUser("visited");
      await grant(creator.id);
      await makeLink("visited", creator.id, { notifyOnView: true });

      const before = await visit("visited");
      expect(before.metadata.status).toBe(200);
      expect(before.opened).toBe(200);
      expect(before.left).toEqual({
        views: 1,
        accessLogs: 1,
        auditRows: 1,
        notices: [creator.id],
      });

      await db.userProjectPermission.deleteMany({
        where: { userId: creator.id, projectId: actors.closed.projectId },
      });
      await forgetCachedAccess(creator.id);

      const after = await visit("visited");
      expect(after.metadata).toEqual({
        status: 403,
        body: {
          error: "This share link can no longer show its report",
          unavailable: true,
        },
      });
      expect(after.opened).toBe(403);
      expect(after.left).toEqual({
        views: 1,
        accessLogs: 1,
        auditRows: 1,
        notices: [],
      });
    });

    it("works again once its creator can open the project again", async () => {
      const creator = await makeUser("returned");
      await makeLink("returned", creator.id);
      expect((await visit("returned")).metadata.status).toBe(403);

      await grant(creator.id);
      await forgetCachedAccess(creator.id);

      expect((await visit("returned")).opened).toBe(200);
      expect((await open("returned")).status).toBe(200);
    });

    it("lets its creator read its access log only while they can open the project", async () => {
      const creator = await makeUser("log");
      await grant(creator.id);
      const link = await makeLink("log", creator.id);
      await db.shareLinkAccessLog.create({
        data: { shareLinkId: link.id, ipAddress: "203.0.113.9" },
      });
      const logRows = async (reader: Actor) =>
        (await policyDb(reader)).shareLinkAccessLog.count({
          where: { shareLinkId: link.id },
        });
      const asCreator = { id: creator.id } as Actor;
      expect(await logRows(asCreator)).toBe(1);

      await db.userProjectPermission.deleteMany({
        where: { userId: creator.id, projectId: actors.closed.projectId },
      });
      await forgetCachedAccess(creator.id);

      expect(await logRows(asCreator)).toBe(0);
      expect(await logRows(actors.admin)).toBe(1);
    });

    it("stops telling the creator of a frozen copy about views once they lost the project", async () => {
      const creator = await makeUser("frozen-notice");
      await grant(creator.id);
      const link = await makeLink("frozen-notice", creator.id, {
        notifyOnView: true,
      });
      await db.reportSnapshot.create({
        data: {
          shareLinkId: link.id,
          payload: { results: [] },
          rowCount: 0,
          totalRowCount: 0,
          capturedById: creator.id,
        },
      });
      expect((await visit("frozen-notice")).left.notices).toEqual([creator.id]);

      await db.userProjectPermission.deleteMany({
        where: { userId: creator.id, projectId: actors.closed.projectId },
      });
      await forgetCachedAccess(creator.id);

      const after = await visit("frozen-notice");
      expect(after.opened).toBe(200);
      expect(after.left.views).toBe(2);
      expect(after.left.notices).toEqual([]);
    });

    it("is named as unavailable to those who can read it, and to nobody else", async () => {
      const creator = await makeUser("status");
      await grant(creator.id);
      const link = await makeLink("status", creator.id);
      const working = await makeLink("status-working", actors.member.id);
      const ask = (actor: Actor) =>
        as(actor, () => unavailableShareLinkIds([link.id, working.id]));
      expect(await ask(actors.admin)).toEqual([]);

      await db.userProjectPermission.deleteMany({
        where: { userId: creator.id, projectId: actors.closed.projectId },
      });
      await forgetCachedAccess(creator.id);

      expect(await ask(actors.admin)).toEqual([link.id]);
      expect(await ask(actors.projectAdmin)).toEqual([link.id]);
      expect(await ask(actors.outsider)).toEqual([]);
    });

    describe("revoking", () => {
      const isRevoked = async (label: string) =>
        (
          await db.shareLink.findUniqueOrThrow({
            where: { shareKey: key(label) },
            select: { isRevoked: true },
          })
        ).isRevoked;
      const revokeRecords = (linkId: string) =>
        db.auditLog.count({
          where: {
            entityType: "ShareLink",
            entityId: linkId,
            action: "SHARE_LINK_REVOKED",
          },
        });

      it("is done, and recorded once, by a project administrator who did not create the link", async () => {
        const link = await makeLink("revoke-admin", actors.member.id);

        await as(actors.projectAdmin, () => revokeShareLink(link.id));
        await as(actors.projectAdmin, () => revokeShareLink(link.id));

        expect(await isRevoked("revoke-admin")).toBe(true);
        expect(await revokeRecords(link.id)).toBe(1);
      });

      it("is refused, and not recorded, for a member who can only read the link", async () => {
        const link = await makeLink("revoke-member", actors.projectAdmin.id);

        await expect(
          as(actors.member, () => revokeShareLink(link.id))
        ).rejects.toThrow("You do not have permission");

        expect(await isRevoked("revoke-member")).toBe(false);
        expect(await revokeRecords(link.id)).toBe(0);
      });

      it("finds no link, and records nothing, for a creator who lost the project", async () => {
        const creator = await makeUser("revoke-former");
        await grant(creator.id);
        const link = await makeLink("revoke-former", creator.id);
        await db.userProjectPermission.deleteMany({
          where: { userId: creator.id, projectId: actors.closed.projectId },
        });
        await forgetCachedAccess(creator.id);
        const former = {
          id: creator.id,
          email: creator.email,
          name: creator.name,
          access: "USER",
        } as Actor;

        await expect(
          as(former, () => revokeShareLink(link.id))
        ).rejects.toThrow("Share link not found");

        expect(await isRevoked("revoke-former")).toBe(false);
        expect(await revokeRecords(link.id)).toBe(0);
      });
    });

    it("keeps showing a frozen copy whatever became of its creator", async () => {
      const creator = await makeUser("frozen");
      await grant(creator.id);
      const link = await makeLink("frozen", creator.id);
      await db.reportSnapshot.create({
        data: {
          shareLinkId: link.id,
          payload: { results: [{ marker: `${TAG}-frozen-row` }] },
          rowCount: 1,
          totalRowCount: 1,
          capturedById: creator.id,
        },
      });
      await db.user.update({
        where: { id: creator.id },
        data: { isActive: false, access: "NONE" },
      });

      const answer = await open("frozen");

      expect(answer.status).toBe(200);
      expect(answer.body).toContain(`${TAG}-frozen-row`);
      expect(replayCalls).toEqual([]);
      const visited = await visit("frozen");
      expect(visited.metadata.status).toBe(200);
      expect(visited.opened).toBe(200);
    });
  });

  describe("a tracker authorization row", () => {
    let integrationId: number;

    beforeAll(async () => {
      const integration = await db.integration.create({
        data: {
          name: `${TAG}-oauth-tracker`,
          provider: "JIRA",
          authType: "OAUTH2",
          status: "ACTIVE",
          credentials: {},
        },
      });
      integrationId = integration.id;
    });

    afterAll(async () => {
      await db.userIntegrationAuth.deleteMany({ where: { integrationId } });
      await db.integration.deleteMany({ where: { id: integrationId } });
    });

    it("cannot be written through the model API by a NONE account", async () => {
      const policy = await policyDb(actors.none);
      await attempt(() =>
        policy.userIntegrationAuth.create({
          data: {
            userId: actors.none.id,
            integrationId,
            accessToken: "not-a-token",
          },
        })
      );
      expect(
        await db.userIntegrationAuth.count({
          where: { userId: actors.none.id, integrationId },
        })
      ).toBe(0);
    });
  });
});
