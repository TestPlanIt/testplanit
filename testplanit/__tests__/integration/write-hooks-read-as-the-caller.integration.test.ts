// Live-DB check of the checks a write passes before the access rules decide
// about it. They look rows up as the caller, so an account gets no answer
// about rows it cannot read, and nothing happens to those rows.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/write-hooks-read-as-the-caller.integration.test.ts

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { runWithAuditContext } from "~/lib/auditContext";
import { createRawDbClient } from "~/lib/rawDbClient";
import { NotificationService } from "~/lib/services/notificationService";
import { getAuthDb } from "~/lib/zenstack";

import {
  type AccessActors,
  type Actor,
  cleanupAccessActors,
  createAccessActors,
} from "./accessActorsFixture";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const TAG = `whc-${Date.now().toString(36)}`;

type PolicyDb = Awaited<ReturnType<typeof getAuthDb>>;

async function policyDb(actor: Actor): Promise<PolicyDb> {
  const user = await db.user.findUniqueOrThrow({
    where: { id: actor.id },
    include: { role: { include: { rolePermissions: true } } },
  });
  return getAuthDb(user as never);
}

/**
 * Runs a write the way a route does: with the actor in the audit context.
 * The ORM starts a query when it is awaited, so the await is in here.
 */
const as = <T>(actor: Actor, write: () => Promise<T>): Promise<T> =>
  runWithAuditContext(
    { userId: actor.id, userName: actor.name } as never,
    async () => await write()
  );

/** What a caller is told: the result, or the error it can tell apart. */
async function answer(write: () => Promise<unknown>) {
  try {
    return { result: await write() };
  } catch (error) {
    const { name, code, reason, message } = error as Record<string, unknown>;
    return { name, code, reason, message };
  }
}

describeIntegration("checks that run before the access rules", () => {
  let actors: AccessActors;
  let outsider: PolicyDb;
  let none: PolicyDb;
  let admin: PolicyDb;
  let statusId: number;
  let closedIterationId: number;
  let openIterationId: number;
  let restrictedFieldId: number;
  let restrictedValueId: number;
  const created = vi.spyOn(NotificationService, "createNotification");

  const iteration = (id: number) =>
    db.testRunCaseIteration.findUniqueOrThrow({
      where: { id },
      select: { isDeleted: true, statusId: true, isCompleted: true },
    });

  beforeAll(async () => {
    const [{ current_database: name }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (!name.startsWith("tpi_")) {
      throw new Error(`refusing to run against database "${name}"`);
    }
    created.mockImplementation(async () => undefined as never);

    actors = await createAccessActors(db, TAG);
    outsider = await policyDb(actors.outsider);
    none = await policyDb(actors.none);
    admin = await policyDb(actors.admin);
    statusId = (
      await db.status.findFirstOrThrow({ where: { isDeleted: false } })
    ).id;

    const textString = await db.caseFieldTypes.findFirstOrThrow({
      where: { type: "Text String" },
      select: { id: true },
    });
    restrictedFieldId = (
      await db.caseFields.create({
        data: {
          displayName: `${TAG} secret`,
          systemName: `${TAG.replace(/-/g, "_")}_secret`,
          typeId: textString.id,
          isRestricted: true,
        },
        select: { id: true },
      })
    ).id;
    restrictedValueId = (
      await db.caseFieldValues.create({
        data: {
          testCaseId: actors.closed.caseId,
          fieldId: restrictedFieldId,
          value: "original",
        },
        select: { id: true },
      })
    ).id;
  }, 120_000);

  beforeEach(() => {
    created.mockClear();
  });

  afterAll(async () => {
    created.mockRestore();
    await db.caseFieldValues
      .deleteMany({ where: { id: restrictedValueId } })
      .catch(() => undefined);
    await cleanupAccessActors(db, actors);
    await db.caseFields
      .deleteMany({ where: { id: restrictedFieldId } })
      .catch(() => undefined);
    await db.$disconnect();
  }, 120_000);

  describe("reopening a completed run", () => {
    beforeAll(async () => {
      await db.testRuns.update({
        where: { id: actors.closed.runId },
        data: { isCompleted: true, completedAt: new Date() },
      });
    });

    it("answers an account that cannot open the project the same way whatever its filter matches", async () => {
      const everyRun = (name: string) =>
        answer(() =>
          outsider.testRuns.updateMany({
            where: { project: { name: { startsWith: name } } },
            data: { isCompleted: false },
          })
        );
      const oneRun = (name: string) =>
        answer(() =>
          outsider.testRuns.update({
            where: {
              id: actors.closed.runId,
              name: { startsWith: name },
            } as never,
            data: { isCompleted: false },
          })
        );

      const matching = [
        await everyRun(actors.closed.projectName),
        await oneRun(actors.closed.runName),
      ];
      const notMatching = [
        await everyRun("no such project"),
        await oneRun("no such run"),
      ];

      expect(matching).toEqual(notMatching);
      expect(JSON.stringify(matching)).not.toContain("cannot be reopened");
      const run = await db.testRuns.findUniqueOrThrow({
        where: { id: actors.closed.runId },
        select: { isCompleted: true },
      });
      expect(run.isCompleted).toBe(true);
    });

    it("still refuses an account that can read the run", async () => {
      const refused = await answer(() =>
        admin.testRuns.update({
          where: { id: actors.closed.runId },
          data: { isCompleted: false },
        })
      );

      expect(String(refused.message)).toContain("cannot be reopened");
    });
  });

  describe("assigning run cases", () => {
    it("tells nobody about run cases the caller cannot change", async () => {
      const written = await as(actors.outsider, () =>
        outsider.testRunCases.updateMany({
          where: { testRun: { projectId: actors.closed.projectId } },
          data: { assignedToId: actors.outsider.id },
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(written).toEqual({ count: 0 });
      expect(created).not.toHaveBeenCalled();
    });

    it("still tells the assignee about a run case the write assigned", async () => {
      const written = await as(actors.admin, () =>
        admin.testRunCases.updateMany({
          where: { id: actors.open.runCaseId },
          data: { assignedToId: actors.member.id },
        })
      );

      expect(written).toEqual({ count: 1 });
      await vi.waitFor(() => expect(created).toHaveBeenCalledTimes(1));
      expect(created.mock.calls[0][0]).toMatchObject({
        userId: actors.member.id,
        data: { testCaseName: actors.open.caseName },
      });
    });
  });

  describe("restoring removed run cases", () => {
    // A removed run case with a removed, finished iteration, in each project.
    beforeAll(async () => {
      const removedIteration = async (runCaseId: number) => {
        await db.testRunCases.update({
          where: { id: runCaseId },
          data: { isDeleted: true },
        });
        const row = await db.testRunCaseIteration.create({
          data: {
            testRunCaseId: runCaseId,
            rowIndex: 0,
            valuesJson: {},
            statusId,
            isCompleted: true,
            isDeleted: true,
          },
          select: { id: true },
        });
        return row.id;
      };
      closedIterationId = await removedIteration(actors.closed.runCaseId);
      openIterationId = await removedIteration(actors.open.runCaseId);
    });

    it("touches no iteration of a run case the caller cannot restore", async () => {
      const before = await iteration(closedIterationId);

      const fromOutside = await as(actors.outsider, () =>
        outsider.testRunCases.updateMany({
          where: { testRun: { projectId: actors.closed.projectId } },
          data: { isDeleted: false },
        })
      );
      const fromNoAccess = await as(actors.none, () =>
        none.testRunCases.updateMany({ where: {}, data: { isDeleted: false } })
      );

      expect(fromOutside).toEqual({ count: 0 });
      expect(fromNoAccess).toEqual({ count: 0 });
      expect(await iteration(closedIterationId)).toEqual(before);
      expect(await iteration(openIterationId)).toEqual({
        isDeleted: true,
        statusId,
        isCompleted: true,
      });
    });

    it("still brings back the iterations of a run case the write restored", async () => {
      await as(actors.admin, () =>
        admin.testRunCases.update({
          where: { id: actors.open.runCaseId },
          data: { isDeleted: false },
        })
      );

      expect(await iteration(openIterationId)).toEqual({
        isDeleted: false,
        statusId: null,
        isCompleted: false,
      });
      expect((await iteration(closedIterationId)).isDeleted).toBe(true);
    });

    it("brings them back for a restore sent in a batch of writes run as one transaction", async () => {
      await db.testRunCases.update({
        where: { id: actors.open.runCaseId },
        data: { isDeleted: true },
      });
      await db.testRunCaseIteration.update({
        where: { id: openIterationId },
        data: { isDeleted: true, statusId, isCompleted: true },
      });

      await as(actors.admin, () =>
        admin.$transaction([
          admin.testRunCases.update({
            where: { id: actors.open.runCaseId },
            data: { isDeleted: false },
          }),
        ])
      );

      expect(await iteration(openIterationId)).toEqual({
        isDeleted: false,
        statusId: null,
        isCompleted: false,
      });
    });
  });

  describe("a restricted field's value", () => {
    it("gives an account that cannot open the project the same answer whatever its filter matches", async () => {
      const change = (where: Record<string, unknown>) =>
        answer(() =>
          as(actors.outsider, () =>
            outsider.caseFieldValues.updateMany({
              where,
              data: { value: "changed" },
            })
          )
        );

      const matching = await change({
        fieldId: restrictedFieldId,
        testCase: { name: { startsWith: actors.closed.caseName.slice(0, 6) } },
      });
      const notMatching = await change({
        fieldId: restrictedFieldId,
        testCase: { name: { startsWith: "no such case" } },
      });
      const guess = await change({ id: restrictedValueId });

      expect(matching).toEqual(notMatching);
      expect(matching).toEqual({ result: { count: 0 } });
      expect(guess).toEqual({ result: { count: 0 } });
      const stored = await db.caseFieldValues.findUniqueOrThrow({
        where: { id: restrictedValueId },
        select: { value: true },
      });
      expect(stored.value).toBe("original");
    });
  });
});
