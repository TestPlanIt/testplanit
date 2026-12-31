// Live-DB check of the route that overrides the values of one iteration: what
// its audit entry holds, what it answers when the iteration changes while the
// values are being saved, and the migration that masks the entries already
// stored. The session, the request headers and the audit queue are replaced;
// the handler, the access rules, the row locks and Postgres are real.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/iteration-value-override.integration.test.ts

import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { materializeIterations } from "~/lib/services/iterationFanOut";
import { REDACTION_SENTINEL } from "~/lib/services/parameterRedaction";
import { updateRunCaseData } from "~/lib/services/runCaseDataChanges";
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

const MASKING_MIGRATION =
  "migrations/20261231091000_mask_stored_iteration_override_audit_values/migration.sql";
const OVERRIDDEN = "ITERATION_VALUES_OVERRIDDEN";

const sessionRef: { current: ReturnType<typeof sessionOf> | null } = {
  current: null,
};
const audit = vi.hoisted(() => ({
  events: [] as Array<Record<string, unknown>>,
}));

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => sessionRef.current),
}));
vi.mock("~/server/auth", () => ({
  authOptions: {},
  getServerAuthSession: vi.fn(async () => sessionRef.current),
}));
// No request exists here to read headers from.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
// No queue runs here: what the route hands over is kept to be looked at.
vi.mock("~/lib/services/auditLog", async (original) => ({
  ...(await original<typeof import("~/lib/services/auditLog")>()),
  captureAuditEvent: vi.fn(async (event: Record<string, unknown>) => {
    audit.events.push(event);
  }),
}));

import { PATCH as overrideValues } from "~/app/api/repository/test-runs/[runId]/cases/[caseId]/iterations/[iterId]/values/route";

const db = createRawDbClient();
const TAG = `ivo-${Date.now().toString(36)}`;

let actors: AccessActors;
let recordedStatusId: number;
const storedEntryIds: string[] = [];

interface Answer {
  status: number;
  body: Record<string, any>;
}

type Values = Record<string, unknown>;

/** A run case of two rows, assigned to the member, with the iteration of each row. */
interface RunCase {
  projectId: number;
  dataSetId: number;
  runId: number;
  runCaseId: number;
  iterationIds: number[];
}

async function addRunCase(key: string): Promise<RunCase> {
  const project: ProjectContent = actors.closed;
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
  await db.dataSetRow.createMany({
    data: ["alice", "bob"].map((username, rowIndex) => ({
      dataSetId: dataSet.id,
      rowIndex,
      label: username,
      valuesJson: { username, password: `secret-${username}` },
    })),
  });
  const run = await db.testRuns.create({
    data: {
      projectId: project.projectId,
      name: `${TAG}-${key}-run`,
      stateId: runStateId,
      createdById: creatorId,
    },
  });
  const runCase = await db.testRunCases.create({
    data: {
      testRunId: run.id,
      repositoryCaseId: testCase.id,
      order: 0,
      assignedToId: actors.member.id,
    },
  });
  await materializeIterations(run.id, db as unknown as TxClient);
  const iterations = await db.testRunCaseIteration.findMany({
    where: { testRunCaseId: runCase.id },
    orderBy: { rowIndex: "asc" },
    select: { id: true },
  });
  return {
    projectId: project.projectId,
    dataSetId: dataSet.id,
    runId: run.id,
    runCaseId: runCase.id,
    iterationIds: iterations.map((iteration) => iteration.id),
  };
}

const override =
  (runCase: RunCase, iterationId: number, values: Values) => () =>
    overrideValues(
      new NextRequest(
        `http://localhost/api/repository/test-runs/${runCase.runId}/cases/${runCase.runCaseId}/iterations/${iterationId}/values`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ values }),
        }
      ),
      {
        params: Promise.resolve({
          runId: String(runCase.runId),
          caseId: String(runCase.runCaseId),
          iterId: String(iterationId),
        }),
      }
    );

async function as(
  actor: Actor,
  call: () => Promise<Response>
): Promise<Answer> {
  sessionRef.current = sessionOf(actor);
  try {
    const response = await call();
    return { status: response.status, body: await response.json() };
  } finally {
    sessionRef.current = null;
  }
}

const storedValues = async (iterationId: number) =>
  (
    await db.testRunCaseIteration.findUniqueOrThrow({
      where: { id: iterationId },
      select: { valuesJson: true },
    })
  ).valuesJson;

const auditEntriesOf = (iterationId: number) =>
  audit.events.filter(
    (event) =>
      event.action === OVERRIDDEN && event.entityId === String(iterationId)
  );

/** Waits until another session waits for a lock that `holder` holds. */
async function waitsFor(holder: number): Promise<void> {
  for (let attempt = 0; attempt < 600; attempt++) {
    const [{ waiting }] = await db.$queryRaw<Array<{ waiting: number }>>`
      SELECT count(*)::int AS waiting
      FROM pg_stat_activity
      WHERE pid <> ${holder} AND ${holder} = ANY (pg_blocking_pids(pid))`;
    if (waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("The override never waited for the iteration");
}

/**
 * Makes `change` in a transaction, starts the override while the change is not
 * committed, and commits once the override waits for the iteration: it has
 * read the iteration as it was, and saves after it changed.
 */
async function overrideDuring<T>(
  change: (tx: TxClient) => Promise<T>,
  actor: Actor,
  call: () => Promise<Response>
): Promise<{ changed: T; answer: Answer }> {
  let answer: Promise<Answer> | undefined;
  const changed = await db.$transaction(async (tx) => {
    const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`
      SELECT pg_backend_pid() AS pid`;
    const result = await change(tx as unknown as TxClient);
    answer = as(actor, call);
    answer.catch(() => undefined);
    await waitsFor(pid);
    return result;
  });
  return { changed, answer: await answer! };
}

/** Stores an audit entry the way a release stored it. */
async function storeEntry(
  runCase: Pick<RunCase, "projectId" | "runId" | "iterationIds"> & {
    runCaseId: number;
  },
  metadata: Record<string, unknown>,
  action = OVERRIDDEN
): Promise<string> {
  const entry = await db.auditLog.create({
    data: {
      action: action as never,
      entityType: "TestRunCaseIteration",
      entityId: String(runCase.iterationIds[0]),
      projectId: runCase.projectId,
      userId: actors.admin.id,
      metadata: {
        rowIndex: 0,
        testRunCaseId: runCase.runCaseId,
        testRunId: runCase.runId,
        ...metadata,
      } as never,
    },
    select: { id: true },
  });
  storedEntryIds.push(entry.id);
  return entry.id;
}

const metadataOf = async (id: string) =>
  (
    await db.auditLog.findUniqueOrThrow({
      where: { id },
      select: { metadata: true },
    })
  ).metadata as Record<string, any>;

const runMaskingMigration = () =>
  db.$executeRawUnsafe(readFileSync(MASKING_MIGRATION, "utf8"));

/** The row of the run's copy, as every release stored it under "before". */
const rowOfCopy = (values: Values) => ({
  sourceRowId: 1,
  rowIndex: 0,
  label: "alice",
  valuesJson: values,
});

describeIntegration("overriding an iteration's values (live DB)", () => {
  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`select current_database()`;
    if (dbName === "ew" || dbName.startsWith("ew_")) {
      throw new Error(`Refusing to run against ${dbName}`);
    }
    actors = await createAccessActors(db, TAG);
    recordedStatusId = (
      await db.testRunResults.findUniqueOrThrow({
        where: { id: actors.closed.resultId },
        select: { statusId: true },
      })
    ).statusId;
  }, 120_000);

  afterAll(async () => {
    if (storedEntryIds.length > 0) {
      await db.auditLog.deleteMany({ where: { id: { in: storedEntryIds } } });
    }
    await cleanupAccessActors(db, actors ?? null);
    await db.$disconnect();
  }, 120_000);

  describe("the audit entry", () => {
    it("holds the values alone, with the mask for a value its editor is not shown", async () => {
      const runCase = await addRunCase("member");
      const [iterationId] = runCase.iterationIds;

      const answer = await as(
        actors.member,
        override(runCase, iterationId, {
          username: "alice-2",
          password: REDACTION_SENTINEL,
        })
      );

      expect(answer.status).toBe(200);
      expect(answer.body.iteration.valuesJson).toEqual({
        username: "alice-2",
        password: REDACTION_SENTINEL,
      });
      expect(await storedValues(iterationId)).toEqual({
        username: "alice-2",
        password: "secret-alice",
      });
      expect(auditEntriesOf(iterationId)).toEqual([
        expect.objectContaining({
          userId: actors.member.id,
          projectId: runCase.projectId,
          metadata: {
            rowIndex: 0,
            before: { username: "alice", password: REDACTION_SENTINEL },
            after: { username: "alice-2", password: REDACTION_SENTINEL },
            testRunCaseId: runCase.runCaseId,
            testRunId: runCase.runId,
          },
        }),
      ]);
    });

    it("holds the mask too when its editor is shown the values", async () => {
      const runCase = await addRunCase("admin");
      const [iterationId] = runCase.iterationIds;

      const answer = await as(
        actors.admin,
        override(runCase, iterationId, {
          username: "alice",
          password: "entered-by-admin",
        })
      );

      expect(answer.status).toBe(200);
      expect(answer.body.iteration.valuesJson).toEqual({
        username: "alice",
        password: "entered-by-admin",
      });
      expect(await storedValues(iterationId)).toEqual({
        username: "alice",
        password: "entered-by-admin",
      });
      expect(auditEntriesOf(iterationId)).toHaveLength(1);
      expect(auditEntriesOf(iterationId)[0].metadata).toMatchObject({
        before: { username: "alice", password: REDACTION_SENTINEL },
        after: { username: "alice", password: REDACTION_SENTINEL },
      });
      expect(JSON.stringify(auditEntriesOf(iterationId))).not.toContain(
        "secret-alice"
      );
    });
  });

  describe("an iteration that changes while its values are being saved", () => {
    const refused = (answer: Answer) => {
      expect(answer.status).toBe(409);
      expect(answer.body.code).toBe("ITERATION_CHANGED");
    };

    it("is not given the old row's values after the run case took its test case's rows again", async () => {
      const runCase = await addRunCase("retaken");
      const [iterationId] = runCase.iterationIds;
      await db.dataSetRow.updateMany({
        where: { dataSetId: runCase.dataSetId, rowIndex: 0 },
        data: { valuesJson: { username: "alice", password: "rotated" } },
      });

      const { changed, answer } = await overrideDuring(
        (tx) => updateRunCaseData(runCase.runId, runCase.runCaseId, tx),
        actors.member,
        override(runCase, iterationId, {
          username: "entered-late",
          password: REDACTION_SENTINEL,
        })
      );

      expect(changed).toMatchObject({ outcome: "updated", iterationCount: 2 });
      refused(answer);
      expect(await storedValues(iterationId)).toEqual({
        username: "alice",
        password: "rotated",
      });
      expect(auditEntriesOf(iterationId)).toEqual([]);
    });

    it("keeps a value that another override saved meanwhile", async () => {
      const runCase = await addRunCase("overridden");
      const [iterationId] = runCase.iterationIds;

      const { answer } = await overrideDuring(
        (tx) =>
          tx.testRunCaseIteration.update({
            where: { id: iterationId },
            data: {
              valuesJson: { username: "alice", password: "saved-meanwhile" },
            },
          }),
        actors.member,
        override(runCase, iterationId, {
          username: "entered-late",
          password: REDACTION_SENTINEL,
        })
      );

      expect(answer.status).toBe(200);
      expect(await storedValues(iterationId)).toEqual({
        username: "entered-late",
        password: "saved-meanwhile",
      });
    });

    it("keeps its values once it has a result", async () => {
      const runCase = await addRunCase("recorded");
      const [iterationId] = runCase.iterationIds;

      const { answer } = await overrideDuring(
        (tx) =>
          tx.testRunCaseIteration.update({
            where: { id: iterationId },
            data: { statusId: recordedStatusId },
          }),
        actors.member,
        override(runCase, iterationId, {
          username: "entered-late",
          password: REDACTION_SENTINEL,
        })
      );

      refused(answer);
      expect(await storedValues(iterationId)).toEqual({
        username: "alice",
        password: "secret-alice",
      });
      expect(auditEntriesOf(iterationId)).toEqual([]);
    });

    it("keeps its values once it is removed", async () => {
      const runCase = await addRunCase("removed");
      const [iterationId] = runCase.iterationIds;

      const { answer } = await overrideDuring(
        (tx) =>
          tx.testRunCaseIteration.update({
            where: { id: iterationId },
            data: { isDeleted: true },
          }),
        actors.member,
        override(runCase, iterationId, {
          username: "entered-late",
          password: REDACTION_SENTINEL,
        })
      );

      refused(answer);
      expect(await storedValues(iterationId)).toEqual({
        username: "alice",
        password: "secret-alice",
      });
      expect(auditEntriesOf(iterationId)).toEqual([]);
    });
  });

  describe("audit entries stored before", () => {
    const clear = { username: "alice", password: "secret-alice" };
    let runCase: RunCase;

    beforeAll(async () => {
      runCase = await addRunCase("stored");
    }, 120_000);

    it("are given the values alone, masked where the entry masks them after the change", async () => {
      const id = await storeEntry(runCase, {
        before: rowOfCopy(clear),
        after: { username: "alice-2", password: REDACTION_SENTINEL },
        source: "api",
      });

      await runMaskingMigration();

      const expected = {
        rowIndex: 0,
        testRunCaseId: runCase.runCaseId,
        testRunId: runCase.runId,
        before: { username: "alice", password: REDACTION_SENTINEL },
        after: { username: "alice-2", password: REDACTION_SENTINEL },
        source: "api",
      };
      expect(await metadataOf(id)).toEqual(expected);

      await runMaskingMigration();

      expect(await metadataOf(id)).toEqual(expected);
    });

    it("have a value masked that the entry does not hold after the change", async () => {
      const withoutOne = await storeEntry(runCase, {
        before: rowOfCopy({ ...clear, left: "out" }),
        after: { username: "alice-2", password: REDACTION_SENTINEL },
      });
      const withoutAny = await storeEntry(runCase, {
        before: rowOfCopy(clear),
        after: null,
      });

      await runMaskingMigration();

      expect((await metadataOf(withoutOne)).before).toEqual({
        username: "alice",
        password: REDACTION_SENTINEL,
        left: REDACTION_SENTINEL,
      });
      expect(await metadataOf(withoutAny)).toMatchObject({
        before: {
          username: REDACTION_SENTINEL,
          password: REDACTION_SENTINEL,
        },
        after: null,
      });
    });

    it("leave entries that hold no stored row, and entries of other actions, as they are", async () => {
      const stored = {
        before: rowOfCopy(clear),
        after: { username: "alice-2", password: REDACTION_SENTINEL },
      };
      const otherAction = await storeEntry(runCase, stored, "UPDATE");
      const valuesAlone = await storeEntry(runCase, {
        before: { username: "alice", password: REDACTION_SENTINEL },
        after: stored.after,
      });
      const noValues = await storeEntry(runCase, {
        before: null,
        after: "none",
      });

      await runMaskingMigration();

      expect(await metadataOf(otherAction)).toMatchObject(stored);
      expect(await metadataOf(valuesAlone)).toMatchObject({
        before: { username: "alice", password: REDACTION_SENTINEL },
        after: stored.after,
      });
      expect(await metadataOf(noValues)).toMatchObject({
        before: null,
        after: "none",
      });
    });
  });
});
