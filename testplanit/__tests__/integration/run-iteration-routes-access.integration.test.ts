// Live-DB check of the two routes that compare and update a run's copy of a
// parameterized case: who may call them, and what a caller who is not shown
// sensitive values is told. The session and the request headers are replaced;
// the handlers, the access rules and Postgres are real.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/run-iteration-routes-access.integration.test.ts

import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { materializeIterations } from "~/lib/services/iterationFanOut";
import type { TxClient } from "~/lib/zenstack";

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
// No request exists here to read headers from.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { POST as refreshIterations } from "~/app/api/test-runs/[testRunId]/cases/[testRunCaseId]/refresh-iterations/route";
import { GET as outdatedIterations } from "~/app/api/test-runs/[testRunId]/outdated-iterations/route";

const db = createRawDbClient();
const TAG = `rira-${Date.now().toString(36)}`;

let actors: AccessActors;

interface Answer {
  status: number;
  text: string;
}

async function as(
  actor: Actor | null,
  call: () => Promise<Response>
): Promise<Answer> {
  sessionRef.current = actor ? sessionOf(actor) : null;
  try {
    const response = await call();
    return { status: response.status, text: await response.text() };
  } finally {
    sessionRef.current = null;
  }
}

/** A run with one parameterized case whose test case changed after the run copied it. */
interface OutdatedRunCase {
  runId: number;
  runCaseId: number;
  /** The parameter added after the copy: named in every answer that tells what changed. */
  addedName: string;
}

/**
 * Two rows copied into a run. Then the test case gets one more parameter and
 * one more row, and a row the run has gets another password.
 */
async function addOutdatedRunCase(
  project: ProjectContent,
  key: string
): Promise<OutdatedRunCase> {
  const creatorId = actors.admin.id;
  const { templateId, stateId: caseStateId } =
    await db.repositoryCases.findUniqueOrThrow({
      where: { id: project.caseId },
      select: { templateId: true, stateId: true },
    });
  const { stateId: runStateId } = await db.testRuns.findUniqueOrThrow({
    where: { id: project.runId },
    select: { stateId: true },
  });
  const testCase = await db.repositoryCases.create({
    data: {
      projectId: project.projectId,
      repositoryId: project.repositoryId,
      folderId: project.folderId,
      templateId,
      stateId: caseStateId,
      name: `${TAG}-${key}-parameterized`,
      creatorId,
      hasParameters: true,
    },
  });
  await db.testCaseParameter.createMany({
    data: [
      { testCaseId: testCase.id, name: "username", type: "STRING", order: 0 },
      {
        testCaseId: testCase.id,
        name: "password",
        type: "STRING",
        sensitive: true,
        order: 1,
      },
    ],
  });
  const dataSet = await db.dataSet.create({
    data: {
      name: `${TAG}-${key}-rows`,
      ownerCaseId: testCase.id,
      projectId: project.projectId,
      createdById: creatorId,
    },
  });
  const rowOf = (username: string, rowIndex: number) => ({
    dataSetId: dataSet.id,
    rowIndex,
    label: username,
    valuesJson: { username, password: `secret-${username}` },
  });
  await db.dataSetRow.createMany({
    data: [rowOf("alice", 0), rowOf("bob", 1)],
  });
  const run = await db.testRuns.create({
    data: {
      projectId: project.projectId,
      name: `${TAG}-${key}-parameterized-run`,
      stateId: runStateId,
      createdById: creatorId,
    },
  });
  const runCase = await db.testRunCases.create({
    data: { testRunId: run.id, repositoryCaseId: testCase.id, order: 0 },
  });
  await materializeIterations(run.id, db as unknown as TxClient);

  const addedName = `${TAG}_${key}_added`;
  await db.testCaseParameter.create({
    data: {
      testCaseId: testCase.id,
      name: addedName,
      type: "STRING",
      order: 2,
    },
  });
  await db.dataSetRow.create({ data: rowOf("carol", 2) });
  await db.dataSetRow.updateMany({
    where: { dataSetId: dataSet.id, rowIndex: 1 },
    data: { valuesJson: { username: "bob", password: "rotated" } },
  });
  return { runId: run.id, runCaseId: runCase.id, addedName };
}

describeIntegration("a run's outdated iterations and access (live DB)", () => {
  let open: OutdatedRunCase;
  let closed: OutdatedRunCase;

  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`select current_database()`;
    if (dbName === "ew" || dbName.startsWith("ew_")) {
      throw new Error(`Refusing to run against ${dbName}`);
    }
    actors = await createAccessActors(db, TAG);
    open = await addOutdatedRunCase(actors.open, "open");
    closed = await addOutdatedRunCase(actors.closed, "closed");
  }, 120_000);

  afterAll(async () => {
    await cleanupAccessActors(db, actors ?? null);
    await db.$disconnect();
  }, 120_000);

  /** Accounts that cannot open `closed`, with the reason. */
  const shutOutOfClosed = (): Array<[string, Actor]> => [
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

  /** Accounts that cannot open `open`, whose default lets every user in. */
  const shutOutOfOpen = (): Array<[string, Actor]> =>
    shutOutOfClosed().filter(([, actor]) => actor !== actors.outsider);

  const inTheTrash = async (
    project: ProjectContent,
    check: () => Promise<void>
  ) => {
    await db.projects.update({
      where: { id: project.projectId },
      data: { isDeleted: true },
    });
    try {
      await check();
    } finally {
      await db.projects.update({
        where: { id: project.projectId },
        data: { isDeleted: false },
      });
    }
  };

  const liveIterations = (runCaseId: number) =>
    db.testRunCaseIteration.count({
      where: { testRunCaseId: runCaseId, isDeleted: false },
    });

  describe("what changed for a run's parameterized case", () => {
    const call =
      (runId: number, query = "") =>
      () =>
        outdatedIterations(
          new NextRequest(
            `http://localhost/api/test-runs/${runId}/outdated-iterations${query}`
          ),
          { params: Promise.resolve({ testRunId: String(runId) }) }
        );

    it("tells a member what changed, and counts no sensitive value they are not shown", async () => {
      const answer = await as(actors.member, call(closed.runId));

      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.text)).toEqual({
        cases: [
          expect.objectContaining({
            testRunCaseId: closed.runCaseId,
            parametersAdded: [closed.addedName],
            rowsBefore: 2,
            rowsNow: 3,
            rowValuesChanged: false,
          }),
        ],
      });
      expect(answer.text).not.toContain("rotated");
    });

    it("counts the sensitive value for an administrator", async () => {
      const answer = await as(actors.admin, call(closed.runId));

      expect(JSON.parse(answer.text).cases).toEqual([
        expect.objectContaining({ rowsNow: 3, rowValuesChanged: true }),
      ]);
      expect(answer.text).not.toContain("rotated");
    });

    it("refuses every account shut out of a No Access project", async () => {
      for (const [label, actor] of shutOutOfClosed()) {
        const answer = await as(actor, call(closed.runId));
        expect.soft(answer.status, `${label}: status`).toBe(404);
        expect
          .soft(answer.text.includes(closed.addedName), `${label}: names`)
          .toBe(false);
      }
    });

    it("refuses every account shut out of a Global Role project", async () => {
      for (const [label, actor] of shutOutOfOpen()) {
        const answer = await as(actor, call(open.runId));
        expect.soft(answer.status, `${label}: status`).toBe(404);
        expect
          .soft(answer.text.includes(open.addedName), `${label}: names`)
          .toBe(false);
      }
    });

    it("refuses a caller who is not signed in", async () => {
      const answer = await as(null, call(closed.runId));

      expect(answer.status).toBe(401);
      expect(answer.text).not.toContain(closed.addedName);
    });

    it("names no case of another run, whatever case id is asked for", async () => {
      const answer = await as(
        actors.outsider,
        call(open.runId, `?testRunCaseId=${closed.runCaseId}`)
      );

      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.text)).toEqual({ cases: [] });
    });

    it("answers as for no run while the project is in the Trash", async () => {
      await inTheTrash(actors.closed, async () => {
        for (const actor of [actors.member, actors.admin]) {
          const answer = await as(actor, call(closed.runId));
          expect(answer.status).toBe(404);
          expect(answer.text).not.toContain(closed.addedName);
        }
      });
    });
  });

  describe("giving a run case the rows its test case has now", () => {
    const call = (runId: number, runCaseId: number) => () =>
      refreshIterations(
        new NextRequest(
          `http://localhost/api/test-runs/${runId}/cases/${runCaseId}/refresh-iterations`,
          { method: "POST" }
        ),
        {
          params: Promise.resolve({
            testRunId: String(runId),
            testRunCaseId: String(runCaseId),
          }),
        }
      );

    it("is refused for every account shut out of a No Access project, and changes nothing", async () => {
      for (const [label, actor] of shutOutOfClosed()) {
        const answer = await as(actor, call(closed.runId, closed.runCaseId));
        expect.soft(answer.status, `${label}: status`).toBe(404);
      }
      expect(await liveIterations(closed.runCaseId)).toBe(2);
    });

    it("is refused for every account shut out of a Global Role project, and changes nothing", async () => {
      for (const [label, actor] of shutOutOfOpen()) {
        const answer = await as(actor, call(open.runId, open.runCaseId));
        expect.soft(answer.status, `${label}: status`).toBe(404);
      }
      expect(await liveIterations(open.runCaseId)).toBe(2);
    });

    it("is refused for a caller who is not signed in", async () => {
      expect(
        (await as(null, call(closed.runId, closed.runCaseId))).status
      ).toBe(401);
      expect(await liveIterations(closed.runCaseId)).toBe(2);
    });

    it("does not reach a run case of another run", async () => {
      const answer = await as(
        actors.outsider,
        call(open.runId, closed.runCaseId)
      );

      expect(answer.status).toBe(404);
      expect(await liveIterations(closed.runCaseId)).toBe(2);
    });

    it("is refused while the project is in the Trash", async () => {
      await inTheTrash(actors.closed, async () => {
        for (const actor of [actors.member, actors.admin]) {
          const answer = await as(actor, call(closed.runId, closed.runCaseId));
          expect(answer.status).toBe(404);
        }
      });
      expect(await liveIterations(closed.runCaseId)).toBe(2);
    });

    it("gives a member's run case its test case's rows", async () => {
      const answer = await as(
        actors.member,
        call(closed.runId, closed.runCaseId)
      );

      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.text)).toEqual({ ok: true, iterationCount: 3 });
      expect(await liveIterations(closed.runCaseId)).toBe(3);
    });
  });
});
