// Live-DB proof that sensitive dataset values are masked in everything a
// signed-in user reads without the read-sensitive grant, whichever way the
// rows are reached, and that the mask can never be written back.
//
// The dedicated routes and the screens masked these values already. The rows
// were still readable in full through the model API, whose access rules allow
// or refuse a whole row: any member of the project could read every value.
// lib/zenstack-plugins/sensitiveValuesPlugin.ts masks at the query result.
//
// Three readers go through the policy client, as the model API does: a member
// without the grant, a member with it, and a system administrator. What is
// stored is read back with the raw client.
//
// Run via (scratch DB only — never the .env DATABASE_URL):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/sensitive-values-masking.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  runWithModelApiWriteGate,
  type ModelApiWriteGate,
} from "~/lib/modelApiWriteGate";
import { createRawDbClient } from "~/lib/rawDbClient";
import { rewriteParameterReferences } from "~/lib/services/parameterReferences";
import { getAuthDb } from "~/lib/zenstack";
import { ApplicationArea, WorkflowScope } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const TAG = `svm-${Date.now().toString(36)}`;
const MASK = "[REDACTED]";

type PolicyDb = Awaited<ReturnType<typeof getAuthDb>>;
type Values = Record<string, unknown>;

describeIntegration("sensitive dataset values (live DB)", () => {
  let member: PolicyDb;
  let trusted: PolicyDb;
  let admin: PolicyDb;
  const userIds: string[] = [];
  const roleIds: number[] = [];
  let projectId: number;
  let ownedDataSetId: number;
  let ownedRowId: number;
  let sharedDataSetId: number;
  let sharedVersionId: number;
  let runCaseId: number;
  let snapshotId: number;
  let iterationId: number;

  const makeRole = async (label: string, canReadSensitive: boolean) => {
    const role = await raw.roles.create({
      data: {
        name: `${TAG}-${label}`,
        rolePermissions: {
          create: Object.values(ApplicationArea)
            .filter((area) => area !== ApplicationArea.Settings)
            .map((area) => ({
              area,
              canAddEdit: true,
              canDelete: true,
              canReadSensitive,
            })),
        },
      },
    });
    roleIds.push(role.id);
    return role.id;
  };

  const makeUser = async (
    label: string,
    roleId: number,
    access: "USER" | "ADMIN" = "USER"
  ) => {
    const user = await raw.user.create({
      data: {
        email: `${TAG}-${label}@example.test`,
        name: `${TAG} ${label}`,
        access,
        roleId,
      },
    });
    userIds.push(user.id);
    return user.id;
  };

  const clientFor = async (userId: string) =>
    getAuthDb(
      await raw.user.findUniqueOrThrow({
        where: { id: userId },
        include: { role: { include: { rolePermissions: true } } },
      })
    );

  beforeAll(async () => {
    const [{ current_database: dbName }] = await raw.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (!dbName.startsWith("tpi_")) {
      throw new Error(
        `refusing to run against database "${dbName}" — this suite only runs against a tpi_* scratch DB, never \`ew\``
      );
    }

    const template = await raw.templates.findFirstOrThrow({
      where: { isDeleted: false },
    });
    const caseState = await raw.workflows.findFirstOrThrow({
      where: { scope: WorkflowScope.CASES, isDeleted: false },
    });
    const runState = await raw.workflows.findFirstOrThrow({
      where: { scope: WorkflowScope.RUNS, isDeleted: false },
    });

    const plainRole = await makeRole("plain", false);
    const trustedRole = await makeRole("trusted", true);
    const memberId = await makeUser("member", plainRole);
    const trustedId = await makeUser("trusted", trustedRole);
    const adminId = await makeUser("admin", plainRole, "ADMIN");

    // The member created the project, so the access rules let them write its
    // datasets: the mask must hold for a user with every other right.
    const project = await raw.projects.create({
      data: {
        name: `${TAG}-project`,
        createdBy: memberId,
        defaultAccessType: "GLOBAL_ROLE",
      },
    });
    projectId = project.id;
    const repository = await raw.repositories.create({ data: { projectId } });
    const folder = await raw.repositoryFolders.create({
      data: {
        projectId,
        repositoryId: repository.id,
        name: `${TAG}-folder`,
        creatorId: memberId,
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
        creatorId: memberId,
      },
    });
    await raw.testCaseParameter.createMany({
      data: [
        { testCaseId: testCase.id, name: "username", type: "STRING", order: 0 },
        {
          testCaseId: testCase.id,
          name: "password",
          type: "STRING",
          order: 1,
          sensitive: true,
        },
      ],
    });

    const owned = await raw.dataSet.create({
      data: {
        projectId,
        ownerCaseId: testCase.id,
        name: `${TAG}-owned`,
        createdById: memberId,
      },
    });
    ownedDataSetId = owned.id;
    const ownedRow = await raw.dataSetRow.create({
      data: {
        dataSetId: owned.id,
        rowIndex: 0,
        label: "alice",
        valuesJson: { username: "alice", password: "s3cret-alice" },
      },
    });
    ownedRowId = ownedRow.id;

    const shared = await raw.dataSet.create({
      data: {
        projectId,
        name: `${TAG}-shared`,
        isShared: true,
        createdById: memberId,
      },
    });
    sharedDataSetId = shared.id;
    await raw.dataSetRow.create({
      data: {
        dataSetId: shared.id,
        rowIndex: 0,
        label: "svc",
        valuesJson: { account: "svc-1", token: "tok-123" },
      },
    });
    const version = await raw.dataSetVersion.create({
      data: {
        dataSetId: shared.id,
        version: 1,
        parametersJson: [
          { name: "account", type: "STRING", order: 0 },
          { name: "token", type: "STRING", order: 1, sensitive: true },
        ],
        rowsJson: [
          { label: "svc", valuesJson: { account: "svc-1", token: "tok-123" } },
        ],
        rowCount: 1,
        createdById: memberId,
      },
    });
    sharedVersionId = version.id;

    const run = await raw.testRuns.create({
      data: {
        projectId,
        name: `${TAG}-run`,
        stateId: runState.id,
        createdById: memberId,
      },
    });
    const runCase = await raw.testRunCases.create({
      data: { testRunId: run.id, repositoryCaseId: testCase.id, order: 0 },
    });
    runCaseId = runCase.id;
    const snapshot = await raw.testRunCaseDataSetSnapshot.create({
      data: {
        testRunCaseId: runCase.id,
        sourceDataSetId: owned.id,
        sourceDataSetName: owned.name,
        parametersJson: [
          { name: "username", type: "STRING", sensitive: false },
          { name: "password", type: "STRING", sensitive: true },
        ],
        rowsJson: [
          {
            rowIndex: 0,
            label: "alice",
            valuesJson: { username: "alice", password: "s3cret-alice" },
          },
        ],
      },
    });
    snapshotId = snapshot.id;
    const iteration = await raw.testRunCaseIteration.create({
      data: {
        testRunCaseId: runCase.id,
        rowIndex: 0,
        label: "alice",
        valuesJson: { username: "alice", password: "s3cret-alice" },
        dataSetSnapshotId: snapshot.id,
      },
    });
    iterationId = iteration.id;

    member = await clientFor(memberId);
    trusted = await clientFor(trustedId);
    admin = await clientFor(adminId);
  }, 120_000);

  afterAll(async () => {
    if (projectId) await raw.projects.deleteMany({ where: { id: projectId } });
    await raw.user.deleteMany({ where: { id: { in: userIds } } });
    await raw.roles.deleteMany({ where: { id: { in: roleIds } } });
    await raw.$disconnect();
  });

  describe("a member without the read-sensitive grant", () => {
    it("reads a test case's dataset rows with the sensitive column masked", async () => {
      const rows = await member.dataSetRow.findMany({
        where: { dataSetId: ownedDataSetId },
      });
      expect(rows.map((row) => row.valuesJson)).toEqual([
        { username: "alice", password: MASK },
      ]);
    });

    it("reads a shared dataset's rows and versions masked", async () => {
      const rows = await member.dataSetRow.findMany({
        where: { dataSetId: sharedDataSetId },
        select: { id: true, valuesJson: true },
      });
      expect(rows[0].valuesJson).toEqual({ account: "svc-1", token: MASK });

      const version = await member.dataSetVersion.findUniqueOrThrow({
        where: { id: sharedVersionId },
      });
      expect(version.rowsJson).toEqual([
        { label: "svc", valuesJson: { account: "svc-1", token: MASK } },
      ]);
    });

    it("reads them masked when they are reached through a relation", async () => {
      const dataSet = await member.dataSet.findFirstOrThrow({
        where: { id: sharedDataSetId },
        include: { rows: true, versions: true },
      });
      expect((dataSet.rows[0].valuesJson as Values).token).toBe(MASK);
      expect(
        ((dataSet.versions[0].rowsJson as Values[])[0].valuesJson as Values)
          .token
      ).toBe(MASK);

      const owner = await member.repositoryCases.findFirstOrThrow({
        where: { ownedDataSets: { some: { id: ownedDataSetId } } },
        select: {
          id: true,
          ownedDataSets: { select: { rows: { select: { valuesJson: true } } } },
        },
      });
      // Selected without ids: the lookup adds them and takes them out again.
      const nestedRow = owner.ownedDataSets[0].rows[0];
      expect(nestedRow.valuesJson).toEqual({
        username: "alice",
        password: MASK,
      });
      expect(Object.keys(nestedRow)).toEqual(["valuesJson"]);
    });

    it("masks only the sensitive column of a row selected without its id", async () => {
      const rows = await member.dataSetRow.findMany({
        where: { dataSetId: ownedDataSetId },
        select: { valuesJson: true },
      });
      expect(rows).toEqual([
        { valuesJson: { username: "alice", password: MASK } },
      ]);

      const version = await member.dataSetVersion.findFirstOrThrow({
        where: { dataSetId: sharedDataSetId },
        select: { rowsJson: true },
      });
      expect(version).toEqual({
        rowsJson: [
          { label: "svc", valuesJson: { account: "svc-1", token: MASK } },
        ],
      });
    });

    it("reads a run's iteration values and snapshot masked", async () => {
      const iteration = await member.testRunCaseIteration.findUniqueOrThrow({
        where: { id: iterationId },
      });
      expect(iteration.valuesJson).toEqual({
        username: "alice",
        password: MASK,
      });

      const snapshot =
        await member.testRunCaseDataSetSnapshot.findUniqueOrThrow({
          where: { id: snapshotId },
          select: { id: true, rowsJson: true },
        });
      expect(
        ((snapshot.rowsJson as Values[])[0].valuesJson as Values).password
      ).toBe(MASK);

      const runCase = await member.testRunCases.findUniqueOrThrow({
        where: { id: runCaseId },
        include: { iterations: true, dataSetSnapshot: true },
      });
      expect((runCase.iterations[0].valuesJson as Values).password).toBe(MASK);
      expect(
        (
          (runCase.dataSetSnapshot?.rowsJson as Values[])[0]
            .valuesJson as Values
        ).password
      ).toBe(MASK);
    });

    it("cannot save the mask back over a stored value", async () => {
      // The frame the model API opens around a write: the refusal is noted
      // on it, so the route can answer with the reason.
      const gate: ModelApiWriteGate = {
        actorUserId: "member",
        actorAccess: "USER",
        canCloseByProject: new Map(),
        resolvedCreateStates: new Set(),
      };
      let error: unknown = null;
      try {
        // Awaited inside the frame: a query only starts when it is awaited.
        await runWithModelApiWriteGate(gate, async () => {
          await member.dataSetRow.update({
            where: { id: ownedRowId },
            data: { valuesJson: { username: "alice-2", password: MASK } },
          });
        });
      } catch (err) {
        error = err;
      }
      expect((error as { code?: string } | null)?.code).toBe(
        "SENSITIVE_VALUE_MASKED"
      );
      expect(gate.rejection).toEqual({
        code: "SENSITIVE_VALUE_MASKED",
        message: expect.stringContaining("masked value cannot be saved"),
      });
      expect(
        (await raw.dataSetRow.findUniqueOrThrow({ where: { id: ownedRowId } }))
          .valuesJson
      ).toEqual({ username: "alice", password: "s3cret-alice" });
    });

    it("can still write a value, and gets the saved row back masked", async () => {
      const saved = await member.dataSetRow.update({
        where: { id: ownedRowId },
        data: { valuesJson: { username: "alice", password: "rotated" } },
      });
      expect(saved.valuesJson).toEqual({ username: "alice", password: MASK });
      expect(
        (await raw.dataSetRow.findUniqueOrThrow({ where: { id: ownedRowId } }))
          .valuesJson
      ).toEqual({ username: "alice", password: "rotated" });
    });
  });

  describe("a member with the grant, and an administrator", () => {
    it("read the stored values", async () => {
      for (const reader of [trusted, admin]) {
        const rows = await reader.dataSetRow.findMany({
          where: { dataSetId: sharedDataSetId },
        });
        expect(rows[0].valuesJson).toEqual({
          account: "svc-1",
          token: "tok-123",
        });
        const version = await reader.dataSetVersion.findUniqueOrThrow({
          where: { id: sharedVersionId },
        });
        expect(
          ((version.rowsJson as Values[])[0].valuesJson as Values).token
        ).toBe("tok-123");
        const iteration = await reader.testRunCaseIteration.findUniqueOrThrow({
          where: { id: iterationId },
        });
        expect((iteration.valuesJson as Values).password).toBe("s3cret-alice");
        const snapshot =
          await reader.testRunCaseDataSetSnapshot.findUniqueOrThrow({
            where: { id: snapshotId },
          });
        expect(
          ((snapshot.rowsJson as Values[])[0].valuesJson as Values).password
        ).toBe("s3cret-alice");
      }
    });
  });

  describe("the grant follows the role in the project, not the global role", () => {
    it("masks for a globally trusted user whose role in this project lacks it, and shows a global member whose project role has it", async () => {
      const plainRole = roleIds[0];
      const trustedRole = roleIds[1];
      const demotedId = await makeUser("demoted-here", trustedRole);
      const promotedId = await makeUser("promoted-here", plainRole);
      await raw.userProjectPermission.createMany({
        data: [
          {
            userId: demotedId,
            projectId,
            accessType: "SPECIFIC_ROLE",
            roleId: plainRole,
          },
          {
            userId: promotedId,
            projectId,
            accessType: "SPECIFIC_ROLE",
            roleId: trustedRole,
          },
        ],
      });
      const demoted = await clientFor(demotedId);
      const promoted = await clientFor(promotedId);

      const tokenSeenBy = async (reader: PolicyDb) =>
        (
          (
            await reader.dataSetRow.findMany({
              where: { dataSetId: sharedDataSetId },
            })
          )[0].valuesJson as Values
        ).token;
      const passwordSeenBy = async (reader: PolicyDb) =>
        (
          (
            await reader.testRunCaseIteration.findUniqueOrThrow({
              where: { id: iterationId },
            })
          ).valuesJson as Values
        ).password;

      expect(await tokenSeenBy(demoted)).toBe(MASK);
      expect(await passwordSeenBy(demoted)).toBe(MASK);
      expect(await tokenSeenBy(promoted)).toBe("tok-123");
      expect(await passwordSeenBy(promoted)).toBe("s3cret-alice");
    });
  });

  it("lets a user who may edit the case but not datasets rename a parameter, keeping every value", async () => {
    const role = await raw.roles.create({
      data: {
        name: `${TAG}-no-datasets`,
        rolePermissions: {
          create: Object.values(ApplicationArea)
            .filter(
              (area) =>
                area !== ApplicationArea.Settings &&
                area !== ApplicationArea.Datasets
            )
            .map((area) => ({ area, canAddEdit: true, canDelete: true })),
        },
      },
    });
    roleIds.push(role.id);
    const editor = await clientFor(await makeUser("no-datasets", role.id));
    const storedValues = async () =>
      (await raw.dataSetRow.findUniqueOrThrow({ where: { id: ownedRowId } }))
        .valuesJson as Values;
    const { ownerCaseId } = await raw.dataSet.findUniqueOrThrow({
      where: { id: ownedDataSetId },
    });
    const before = await storedValues();

    // The same user is refused a change to the row's values.
    await expect(
      editor.dataSetRow.update({
        where: { id: ownedRowId },
        data: { label: "renamed by hand" },
      })
    ).rejects.toThrow();

    await editor.$transaction((tx) =>
      rewriteParameterReferences(tx as never, ownerCaseId!, "username", "login")
    );
    const { username, ...rest } = before;
    expect(await storedValues()).toEqual({ ...rest, login: username });

    await editor.$transaction((tx) =>
      rewriteParameterReferences(tx as never, ownerCaseId!, "login", "username")
    );
    expect(await storedValues()).toEqual(before);
  });

  it("leaves what is stored untouched by any of those reads", async () => {
    const version = await raw.dataSetVersion.findUniqueOrThrow({
      where: { id: sharedVersionId },
    });
    expect(version.rowsJson).toEqual([
      { label: "svc", valuesJson: { account: "svc-1", token: "tok-123" } },
    ]);
    const iteration = await raw.testRunCaseIteration.findUniqueOrThrow({
      where: { id: iterationId },
    });
    expect(iteration.valuesJson).toEqual({
      username: "alice",
      password: "s3cret-alice",
    });
  });
});
