// Live-DB check of who may take stored values out of the mask: turn a
// parameter's or a shared dataset column's Sensitive setting off, rename a
// sensitive parameter, or delete one for good. Also of
// the places a sensitive value is kept besides the dataset rows: the
// parameters of a test case version, and rows written by an import. The
// session and the request headers are replaced; the handlers, the access
// rules, the plugins and Postgres are real.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/sensitive-flag.integration.test.ts

import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import {
  isSensitiveFlagRefusal,
  REDACTION_SENTINEL,
  SENSITIVE_VALUE_FILTER_CODE,
} from "~/lib/services/parameterRedaction";
import { createTestCaseVersionInTransaction } from "~/lib/services/testCaseVersionService";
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
// No request exists here to read headers from.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

import { POST as saveSharedDataset } from "~/app/api/projects/[projectId]/datasets/[dataSetId]/save/route";
import { PATCH as updateParameter } from "~/app/api/repository/cases/[caseId]/parameters/[paramId]/route";
import { POST as createParameter } from "~/app/api/repository/cases/[caseId]/parameters/route";

const db = createRawDbClient();
const TAG = `sflag-${Date.now().toString(36)}`;

let actors: AccessActors;
/** A member of the project whose role carries Read Sensitive on test cases. */
let reader: Actor;
let readerRoleId: number;
let count = 0;

async function as(
  actor: Actor,
  call: () => Promise<Response>
): Promise<{ status: number; body: Record<string, unknown> }> {
  sessionRef.current = sessionOf(actor);
  try {
    const response = await call();
    return { status: response.status, body: await response.json() };
  } finally {
    sessionRef.current = null;
  }
}

async function clientOf(actor: Actor) {
  const user = await db.user.findUniqueOrThrow({
    where: { id: actor.id },
    include: { role: { include: { rolePermissions: true } } },
  });
  return getAuthDb(user as never);
}

const json = (method: string, body: unknown) =>
  new NextRequest("http://localhost/x", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

describeIntegration(
  "the Sensitive setting and who may turn it off (live DB)",
  () => {
    beforeAll(async () => {
      const [{ current_database: dbName }] = await db.$queryRaw<
        Array<{ current_database: string }>
      >`select current_database()`;
      if (dbName === "ew" || dbName.startsWith("ew_")) {
        throw new Error(`Refusing to run against ${dbName}`);
      }
      actors = await createAccessActors(db, TAG);
      const role = await db.roles.create({
        data: {
          name: `${TAG}-reader`,
          rolePermissions: {
            create: [
              { area: "TestCaseRepository", canAddEdit: true, canDelete: true },
              { area: "Datasets", canAddEdit: true },
              { area: "TestCaseRestrictedFields", canReadSensitive: true },
            ],
          },
        },
        select: { id: true },
      });
      readerRoleId = role.id;
      const row = await db.user.create({
        data: {
          email: `${TAG}-reader@example.test`,
          name: `${TAG} reader`,
          authMethod: "INTERNAL",
          emailVerified: new Date(),
          access: "USER",
          roleId: actors.userRoleId,
        },
        select: { id: true, email: true, name: true },
      });
      reader = { ...row, access: "USER" };
      await db.userProjectPermission.create({
        data: {
          userId: reader.id,
          projectId: actors.closed.projectId,
          accessType: "SPECIFIC_ROLE",
          roleId: readerRoleId,
        },
      });
      await db.projectAssignment.create({
        data: { userId: reader.id, projectId: actors.closed.projectId },
      });
    }, 120_000);

    afterAll(async () => {
      await cleanupAccessActors(db, actors ?? null);
      if (readerRoleId) {
        await db.roles
          .deleteMany({ where: { id: readerRoleId } })
          .catch(() => {});
      }
      await db.$disconnect();
    }, 120_000);

    /**
     * A case with `username` and a sensitive `password` that has a default, and
     * a dataset of its own: one live row and one removed row, both with a
     * password.
     */
    const sensitiveCase = async () => {
      const project = actors.closed;
      const { templateId, stateId } =
        await db.repositoryCases.findUniqueOrThrow({
          where: { id: project.caseId },
          select: { templateId: true, stateId: true },
        });
      const caseId = (
        await db.repositoryCases.create({
          data: {
            projectId: project.projectId,
            repositoryId: project.repositoryId,
            folderId: project.folderId,
            templateId,
            stateId,
            name: `${TAG}-case-${++count}`,
            creatorId: actors.admin.id,
            hasParameters: true,
          },
        })
      ).id;
      const username = await db.testCaseParameter.create({
        data: {
          testCaseId: caseId,
          name: "username",
          type: "STRING",
          order: 0,
        },
      });
      const password = await db.testCaseParameter.create({
        data: {
          testCaseId: caseId,
          name: "password",
          type: "STRING",
          sensitive: true,
          defaultValue: "dflt",
          order: 1,
        },
      });
      const dataSetId = (
        await db.dataSet.create({
          data: {
            name: `${TAG}-rows-${count}`,
            ownerCaseId: caseId,
            projectId: project.projectId,
            createdById: actors.admin.id,
          },
        })
      ).id;
      await db.dataSetRow.createMany({
        data: [
          {
            dataSetId,
            rowIndex: 0,
            valuesJson: { username: "alice", password: "s3cret" },
          },
          {
            dataSetId,
            rowIndex: 1,
            valuesJson: { username: "old", password: "old-secret" },
            isDeleted: true,
          },
        ],
      });
      return {
        caseId,
        dataSetId,
        usernameId: username.id,
        passwordId: password.id,
      };
    };

    const parameter = (id: number) =>
      db.testCaseParameter.findUnique({
        where: { id },
        select: { name: true, sensitive: true, isDeleted: true },
      });

    const rowValues = async (dataSetId: number) =>
      (
        await db.dataSetRow.findMany({
          where: { dataSetId },
          orderBy: { rowIndex: "asc" },
          select: { valuesJson: true },
        })
      ).map((row) => row.valuesJson);

    describe("turning a parameter's setting off", () => {
      it("is refused for an editor who is not shown sensitive values, however the write is made", async () => {
        const { caseId, passwordId } = await sensitiveCase();
        const editor = await clientOf(actors.member);

        await expect(
          editor.testCaseParameter.update({
            where: { id: passwordId },
            data: { sensitive: false },
          })
        ).rejects.toSatisfy(isSensitiveFlagRefusal);
        await expect(
          editor.testCaseParameter.updateMany({
            where: { testCaseId: caseId },
            data: { sensitive: false },
          })
        ).rejects.toSatisfy(isSensitiveFlagRefusal);
        await expect(
          editor.repositoryCases.update({
            where: { id: caseId },
            data: {
              parameters: {
                update: {
                  where: { id: passwordId },
                  data: { sensitive: false },
                },
              },
            },
          })
        ).rejects.toSatisfy(isSensitiveFlagRefusal);

        expect(await parameter(passwordId)).toMatchObject({ sensitive: true });
      });

      it("is refused by the parameter route with the reason", async () => {
        const { caseId, passwordId } = await sensitiveCase();

        const answer = await as(actors.member, () =>
          updateParameter(json("PATCH", { sensitive: false }), {
            params: Promise.resolve({
              caseId: String(caseId),
              paramId: String(passwordId),
            }),
          })
        );

        expect(answer.status).toBe(403);
        expect(answer.body.code).toBe("SENSITIVE_FLAG");
        expect(await parameter(passwordId)).toMatchObject({ sensitive: true });
      });

      it("is open to a member whose role reads sensitive values, and to an administrator", async () => {
        for (const actor of [reader, actors.admin]) {
          const { passwordId } = await sensitiveCase();

          await (
            await clientOf(actor)
          ).testCaseParameter.update({
            where: { id: passwordId },
            data: { sensitive: false },
          });

          expect(await parameter(passwordId)).toMatchObject({
            sensitive: false,
          });
        }
      });

      it("leaves every other change to the editor", async () => {
        const { usernameId, passwordId } = await sensitiveCase();
        const editor = await clientOf(actors.member);

        await editor.testCaseParameter.update({
          where: { id: passwordId },
          data: { description: "kept secret", required: true },
        });
        await editor.testCaseParameter.update({
          where: { id: usernameId },
          data: { sensitive: true },
        });
        await editor.testCaseParameter.update({
          where: { id: passwordId },
          data: { isDeleted: true },
        });

        expect(await parameter(usernameId)).toMatchObject({ sensitive: true });
        expect(await parameter(passwordId)).toMatchObject({
          sensitive: true,
          isDeleted: true,
        });
      });
    });

    describe("renaming or deleting a sensitive parameter", () => {
      const rename = (
        actor: Actor,
        caseId: number,
        paramId: number,
        name: string
      ) =>
        as(actor, () =>
          updateParameter(json("PATCH", { name }), {
            params: Promise.resolve({
              caseId: String(caseId),
              paramId: String(paramId),
            }),
          })
        );
      const create = (
        actor: Actor,
        caseId: number,
        body: Record<string, unknown>
      ) =>
        as(actor, () =>
          createParameter(json("POST", body), {
            params: Promise.resolve({ caseId: String(caseId) }),
          })
        );
      const refused = (answer: {
        status: number;
        body: { code?: unknown };
      }) => {
        expect(answer.status).toBe(403);
        expect(answer.body.code).toBe("SENSITIVE_FLAG");
      };
      const stored = (id: number) =>
        db.testCaseParameter.findUnique({
          where: { id },
          select: { sensitive: true, isDeleted: true, defaultValue: true },
        });
      const untouchedRows = [
        { username: "alice", password: "s3cret" },
        { username: "old", password: "old-secret" },
      ];

      it("is refused for an editor who is not shown its values, also when no row holds one", async () => {
        const { dataSetId, passwordId } = await sensitiveCase();
        const editor = await clientOf(actors.member);
        const renamed = () =>
          editor.testCaseParameter.update({
            where: { id: passwordId },
            data: { name: "plain" },
          });

        await expect(renamed()).rejects.toSatisfy(isSensitiveFlagRefusal);
        await expect(
          editor.testCaseParameter.delete({ where: { id: passwordId } })
        ).rejects.toSatisfy(isSensitiveFlagRefusal);

        await db.dataSetRow.updateMany({
          where: { dataSetId },
          data: { valuesJson: { username: "alice" } },
        });
        await expect(renamed()).rejects.toSatisfy(isSensitiveFlagRefusal);

        expect(await parameter(passwordId)).toMatchObject({
          name: "password",
          sensitive: true,
        });
      });

      it("is refused by the route for that editor, and leaves the rows as they are", async () => {
        const { caseId, dataSetId, passwordId } = await sensitiveCase();

        refused(await rename(actors.member, caseId, passwordId, "secret"));

        expect(await parameter(passwordId)).toMatchObject({
          name: "password",
          sensitive: true,
        });
        expect(await rowValues(dataSetId)).toEqual(untouchedRows);
      });

      it("goes through the route for a member whose role reads sensitive values, and moves the values of removed rows too", async () => {
        const { caseId, dataSetId, passwordId } = await sensitiveCase();

        const answer = await rename(reader, caseId, passwordId, "secret");

        expect(answer.status).toBe(200);
        expect(await parameter(passwordId)).toMatchObject({
          name: "secret",
          sensitive: true,
        });
        expect(await rowValues(dataSetId)).toEqual([
          { username: "alice", secret: "s3cret" },
          { username: "old", secret: "old-secret" },
        ]);
      });

      it("keeps a deleted one's name from a new parameter of that editor that is not sensitive", async () => {
        const { caseId, dataSetId, passwordId } = await sensitiveCase();
        await db.testCaseParameter.update({
          where: { id: passwordId },
          data: { isDeleted: true },
        });

        refused(
          await create(actors.member, caseId, {
            name: "password",
            type: "STRING",
          })
        );

        expect(await stored(passwordId)).toEqual({
          sensitive: true,
          isDeleted: true,
          defaultValue: "dflt",
        });
        expect(await rowValues(dataSetId)).toEqual(untouchedRows);
      });

      it("gives a deleted one's name to a new parameter without its values or default: a sensitive one of that editor, any of a reader", async () => {
        for (const [actor, sensitive] of [
          [actors.member, true],
          [reader, false],
        ] as const) {
          const { caseId, dataSetId, passwordId } = await sensitiveCase();
          await db.testCaseParameter.update({
            where: { id: passwordId },
            data: { isDeleted: true },
          });

          const answer = await create(actor, caseId, {
            name: "password",
            type: "STRING",
            sensitive,
          });

          expect(answer.status).toBe(200);
          expect(await stored(passwordId)).toEqual({
            sensitive,
            isDeleted: false,
            defaultValue: null,
          });
          expect(await rowValues(dataSetId)).toEqual([
            { username: "alice" },
            { username: "old" },
          ]);
        }
      });

      it("keeps a deleted one's name from a rename by that editor, and gives it to a reader's rename once its values are gone", async () => {
        const withLoneValue = async () => {
          const made = await sensitiveCase();
          await db.dataSetRow.create({
            data: {
              dataSetId: made.dataSetId,
              rowIndex: 2,
              valuesJson: { password: "lone-secret" },
            },
          });
          await db.testCaseParameter.update({
            where: { id: made.passwordId },
            data: { isDeleted: true },
          });
          return made;
        };

        const kept = await withLoneValue();
        refused(
          await rename(actors.member, kept.caseId, kept.usernameId, "password")
        );
        expect(await parameter(kept.passwordId)).toMatchObject({
          name: "password",
          sensitive: true,
          isDeleted: true,
        });
        expect(await rowValues(kept.dataSetId)).toEqual([
          ...untouchedRows,
          { password: "lone-secret" },
        ]);

        const given = await withLoneValue();
        const answer = await rename(
          reader,
          given.caseId,
          given.usernameId,
          "password"
        );
        expect(answer.status).toBe(200);
        expect(await parameter(given.passwordId)).toMatchObject({
          name: `password (deleted ${given.passwordId})`,
          sensitive: true,
          isDeleted: true,
        });
        expect(await rowValues(given.dataSetId)).toEqual([
          { password: "alice" },
          { password: "old" },
          {},
        ]);
      });
    });

    describe("a sensitive value kept in other places", () => {
      const refusedFilter = (error: unknown) =>
        [error, (error as { cause?: unknown })?.cause].some(
          (at) =>
            (at as { code?: unknown })?.code === SENSITIVE_VALUE_FILTER_CODE
        );

      const defaultsIn = (parameters: unknown) =>
        Object.fromEntries(
          (parameters as Array<{ name: string; defaultValue: unknown }>).map(
            (entry) => [entry.name, entry.defaultValue]
          )
        );

      it("is masked in the parameters a test case version keeps", async () => {
        const { caseId, usernameId } = await sensitiveCase();
        await db.testCaseParameter.update({
          where: { id: usernameId },
          data: { defaultValue: "guest" },
        });
        await createTestCaseVersionInTransaction(db as never, caseId, {
          creatorId: actors.admin.id,
          creatorName: "admin",
        });
        const versionsAs = async (actor: Actor) =>
          (await clientOf(actor)).repositoryCaseVersions.findMany({
            where: { repositoryCaseId: caseId },
            select: { parameters: true },
          });

        const [shown] = await versionsAs(actors.member);
        expect(defaultsIn(shown.parameters)).toEqual({
          username: "guest",
          password: REDACTION_SENTINEL,
        });
        expect(Object.keys(shown)).toEqual(["parameters"]);

        for (const actor of [reader, actors.admin]) {
          const [clear] = await versionsAs(actor);
          expect(defaultsIn(clear.parameters)).toEqual({
            username: "guest",
            password: "dflt",
          });
        }
      });

      it("is masked in a version written before its parameter was made sensitive", async () => {
        const { caseId, usernameId } = await sensitiveCase();
        await db.testCaseParameter.update({
          where: { id: usernameId },
          data: { defaultValue: "guest" },
        });
        await createTestCaseVersionInTransaction(db as never, caseId, {
          creatorId: actors.admin.id,
          creatorName: "admin",
        });
        await db.testCaseParameter.update({
          where: { id: usernameId },
          data: { sensitive: true },
        });

        const [shown] = await (
          await clientOf(actors.member)
        ).repositoryCaseVersions.findMany({
          where: { repositoryCaseId: caseId },
        });

        expect(defaultsIn(shown.parameters)).toEqual({
          username: REDACTION_SENTINEL,
          password: REDACTION_SENTINEL,
        });
      });

      it("cannot be searched for through the parameter lists that keep defaults", async () => {
        const { caseId } = await sensitiveCase();
        const editor = await clientOf(actors.member);
        const guess = { path: "$[0].defaultValue", string_starts_with: "d" };

        await expect(
          editor.repositoryCaseVersions.findMany({
            where: { repositoryCaseId: caseId, parameters: guess as never },
          })
        ).rejects.toSatisfy(refusedFilter);
        await expect(
          editor.testRunCaseDataSetSnapshot.findMany({
            where: { parametersJson: guess as never },
          })
        ).rejects.toSatisfy(refusedFilter);
        await expect(
          editor.dataSetVersion.findMany({
            where: { parametersJson: guess as never },
            orderBy: { id: "asc" },
          })
        ).rejects.toSatisfy(refusedFilter);

        await (
          await clientOf(actors.admin)
        ).repositoryCaseVersions.findMany({
          where: { repositoryCaseId: caseId, parameters: guess as never },
        });
      });

      it("cannot be sorted or grouped by through those lists", async () => {
        const { caseId } = await sensitiveCase();
        const editor = await clientOf(actors.member);

        await expect(
          editor.repositoryCaseVersions.findMany({
            where: { repositoryCaseId: caseId },
            orderBy: { parameters: "asc" } as never,
          })
        ).rejects.toSatisfy(refusedFilter);
        await expect(
          editor.testRunCaseDataSetSnapshot.findMany({
            orderBy: { parametersJson: "desc" } as never,
          })
        ).rejects.toSatisfy(refusedFilter);
        await expect(
          (editor.dataSetVersion as any).groupBy({ by: ["parametersJson"] })
        ).rejects.toSatisfy(refusedFilter);
      });

      it("is masked in rows of a dataset version as an import writes them", async () => {
        const { dataSetId } = await sensitiveCase();
        await db.dataSetVersion.create({
          data: {
            dataSetId,
            version: 1,
            parametersJson: [
              { name: "username", type: "STRING", sensitive: false },
              { name: "password", type: "STRING", sensitive: true },
            ],
            rowsJson: [
              {
                rowIndex: 0,
                label: null,
                values: { username: "alice", password: "s3cret" },
              },
            ],
            rowCount: 1,
            createdById: actors.admin.id,
          },
        });
        const rowsAs = async (actor: Actor) =>
          (
            await (
              await clientOf(actor)
            ).dataSetVersion.findMany({ where: { dataSetId } })
          )[0].rowsJson;

        expect(await rowsAs(actors.member)).toEqual([
          {
            rowIndex: 0,
            label: null,
            values: { username: "alice", password: REDACTION_SENTINEL },
          },
        ]);
        expect(await rowsAs(reader)).toEqual([
          {
            rowIndex: 0,
            label: null,
            values: { username: "alice", password: "s3cret" },
          },
        ]);
      });

      it("cannot be replaced by the mask in rows written that way", async () => {
        const { dataSetId } = await sensitiveCase();
        const editor = await clientOf(actors.member);

        await expect(
          editor.dataSetVersion.create({
            data: {
              dataSetId,
              version: 1,
              parametersJson: [
                { name: "username", type: "STRING", sensitive: false },
                { name: "password", type: "STRING", sensitive: true },
              ],
              rowsJson: [
                {
                  rowIndex: 0,
                  label: null,
                  values: { username: "alice", password: REDACTION_SENTINEL },
                },
              ],
              rowCount: 1,
              createdById: actors.member.id,
            },
          })
        ).rejects.toSatisfy((error: unknown) =>
          [error, (error as { cause?: unknown })?.cause].some(
            (at) =>
              (at as { code?: unknown })?.code === "SENSITIVE_VALUE_MASKED"
          )
        );
        expect(await db.dataSetVersion.count({ where: { dataSetId } })).toBe(0);
      });
    });

    describe("a shared dataset's column", () => {
      const sharedDataset = async () => {
        const projectId = actors.closed.projectId;
        const dataSetId = (
          await db.dataSet.create({
            data: {
              name: `${TAG}-shared-${++count}`,
              projectId,
              isShared: true,
              version: 1,
              createdById: actors.admin.id,
            },
          })
        ).id;
        await db.dataSetVersion.create({
          data: {
            dataSetId,
            version: 1,
            parametersJson: [
              { name: "pw", type: "STRING", order: 0, sensitive: true },
            ],
            rowsJson: [{ label: null, valuesJson: { pw: "s3cret" } }],
            rowCount: 1,
            createdById: actors.admin.id,
          },
        });
        await db.dataSetRow.create({
          data: { dataSetId, rowIndex: 0, valuesJson: { pw: "s3cret" } },
        });
        return { projectId, dataSetId };
      };

      const save = (
        actor: Actor,
        target: { projectId: number; dataSetId: number },
        column: Record<string, unknown>
      ) =>
        as(actor, () =>
          saveSharedDataset(
            json("POST", {
              baseVersion: 1,
              parametersJson: [{ type: "STRING", order: 0, ...column }],
              rowsJson: [],
            }),
            {
              params: Promise.resolve({
                projectId: String(target.projectId),
                dataSetId: String(target.dataSetId),
              }),
            }
          )
        );

      const versions = (dataSetId: number) =>
        db.dataSetVersion.count({ where: { dataSetId } });

      it("stays sensitive when an editor who is not shown its values saves it without the setting", async () => {
        const target = await sharedDataset();

        for (const column of [
          { name: "pw", sensitive: false },
          { name: "pw" },
          { name: "renamed", renamedFrom: "pw", sensitive: false },
        ]) {
          const answer = await save(actors.member, target, column);
          expect(answer.status, JSON.stringify(column)).toBe(403);
          expect(answer.body.code).toBe("SENSITIVE_FLAG");
        }
        expect(await versions(target.dataSetId)).toBe(1);
      });

      it("is saved by that editor with the setting kept, also under a new name", async () => {
        const target = await sharedDataset();

        const answer = await save(actors.member, target, {
          name: "renamed",
          renamedFrom: "pw",
          sensitive: true,
        });

        expect(answer.status).toBe(200);
        expect(await versions(target.dataSetId)).toBe(2);
      });

      it("can lose the setting through a save by a member whose role reads sensitive values", async () => {
        const target = await sharedDataset();

        const answer = await save(reader, target, {
          name: "pw",
          sensitive: false,
        });

        expect(answer.status).toBe(200);
        expect(await versions(target.dataSetId)).toBe(2);
      });
    });
  }
);
