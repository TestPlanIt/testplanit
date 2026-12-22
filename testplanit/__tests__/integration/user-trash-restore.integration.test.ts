// Live-DB proof that a restore from Your Trash brings back the children that
// went with the item's own delete, and leaves the ones deleted at another
// time. The delete times here are the ones the database stamps (microsecond
// precision, one value per transaction), which a mocked client cannot show.
//
// Run via (scratch DB only):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/user-trash-restore.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { listUserTrash, restoreUserTrashItem } from "~/lib/services/userTrash";
import { WorkflowScope } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const STAMP = `utr-${Date.now()}`;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeIntegration(
  "Your Trash restore: children of the same delete (live DB)",
  () => {
    let adminId: string;
    let projectId: number;
    let repositoryId: number;
    let templateId: number;
    let caseStateId: number;
    let milestoneTypeId: number;
    let seq = 0;

    const actor = () => ({ id: adminId, isAdmin: true });
    const name = (label: string) => `${STAMP}-${label}-${++seq}`;

    const requirement = async (label: string, parentId: number | null) =>
      (
        await db.issue.create({
          data: {
            name: name(label),
            title: name(label),
            createdById: adminId,
            projectId,
            isRequirement: true,
            parentId,
          },
          select: { id: true },
        })
      ).id;

    const folder = async (label: string, parentId: number | null = null) =>
      (
        await db.repositoryFolders.create({
          data: {
            projectId,
            repositoryId,
            parentId,
            name: name(label),
            creatorId: adminId,
          },
          select: { id: true },
        })
      ).id;

    const testCase = async (label: string, folderId: number) =>
      (
        await db.repositoryCases.create({
          data: {
            projectId,
            repositoryId,
            folderId,
            templateId,
            stateId: caseStateId,
            name: name(label),
            creatorId: adminId,
          },
          select: { id: true },
        })
      ).id;

    const milestone = async (label: string, parentId: number | null = null) =>
      (
        await db.milestones.create({
          data: {
            projectId,
            parentId,
            name: name(label),
            milestoneTypesId: milestoneTypeId,
            createdBy: adminId,
          },
          select: { id: true },
        })
      ).id;

    /** Deletes rows of one table in a single statement: one delete time. */
    const deleteTogether = (table: string, ids: number[]) =>
      db.$executeRawUnsafe(
        `UPDATE "${table}" SET "isDeleted" = true WHERE id = ANY($1::int[])`,
        ids
      );

    const isDeleted = async (
      delegate: "issue" | "repositoryCases" | "milestones" | "steps",
      id: number
    ) =>
      (
        await (db as any)[delegate].findUniqueOrThrow({
          where: { id },
          select: { isDeleted: true },
        })
      ).isDeleted as boolean;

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
      });
      const template = await db.templates.findFirst({
        where: { isDeleted: false },
        select: { id: true },
      });
      const workflow = await db.workflows.findFirst({
        where: {
          scope: WorkflowScope.CASES,
          isDeleted: false,
          isEnabled: true,
        },
        select: { id: true },
      });
      const milestoneType = await db.milestoneTypes.findFirst({
        where: { isDeleted: false },
        select: { id: true },
      });
      if (!role || !template || !workflow || !milestoneType) {
        throw new Error(
          "Test prerequisite: a default role, a template, a case workflow and a milestone type"
        );
      }
      templateId = template.id;
      caseStateId = workflow.id;
      milestoneTypeId = milestoneType.id;

      adminId = (
        await db.user.create({
          data: {
            email: `${STAMP}-admin@example.com`,
            name: `Trash Restore Admin ${STAMP}`,
            authMethod: "INTERNAL",
            access: "ADMIN",
            accessSource: "MANUAL",
            roleId: role.id,
            password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
          },
          select: { id: true },
        })
      ).id;
      projectId = (
        await db.projects.create({
          data: { name: `${STAMP}-project`, createdBy: adminId },
          select: { id: true },
        })
      ).id;
      repositoryId = (
        await db.repositories.create({
          data: { projectId },
          select: { id: true },
        })
      ).id;
    });

    afterAll(async () => {
      // The project's rows go with it.
      await db.issue.deleteMany({ where: { projectId } });
      await db.projects.delete({ where: { id: projectId } });
      await db.user.delete({ where: { id: adminId } });
      await db.$disconnect();
    });

    it("a requirement comes back with the subtree deleted with it, not with one deleted earlier", async () => {
      const root = await requirement("root", null);
      const child = await requirement("child", root);
      const grandchild = await requirement("grandchild", child);
      const earlier = await requirement("earlier", root);

      await deleteTogether("Issue", [earlier]);
      await pause(25);
      await deleteTogether("Issue", [root, child, grandchild]);

      await expect(
        restoreUserTrashItem({
          actor: actor(),
          itemType: "Issues",
          itemId: String(child),
        })
      ).rejects.toMatchObject({ code: "parent_deleted" });

      const result = await restoreUserTrashItem({
        actor: actor(),
        itemType: "Issues",
        itemId: String(root),
      });

      expect(result.restored).toEqual({ issue: 2 });
      expect(await isDeleted("issue", root)).toBe(false);
      expect(await isDeleted("issue", child)).toBe(false);
      expect(await isDeleted("issue", grandchild)).toBe(false);
      expect(await isDeleted("issue", earlier)).toBe(true);
    });

    it("a folder comes back with the cases deleted with it, not with one deleted earlier", async () => {
      const top = await folder("folder");
      const inside = await testCase("inside", top);
      const earlier = await testCase("earlier", top);

      await deleteTogether("RepositoryCases", [earlier]);
      await pause(25);
      // One transaction, as the app's folder delete is.
      await db.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe(
          `UPDATE "RepositoryCases" SET "isDeleted" = true WHERE id = $1`,
          inside
        );
        await tx.$executeRawUnsafe(
          `UPDATE "RepositoryFolders" SET "isDeleted" = true WHERE id = $1`,
          top
        );
      });

      const result = await restoreUserTrashItem({
        actor: actor(),
        itemType: "RepositoryFolders",
        itemId: String(top),
      });

      expect(result.restored).toEqual({ repositoryCases: 1 });
      expect(await isDeleted("repositoryCases", inside)).toBe(false);
      expect(await isDeleted("repositoryCases", earlier)).toBe(true);
    });

    it("a milestone comes back with the children deleted after it, one request each", async () => {
      const parent = await milestone("parent");
      const before = await milestone("before", parent);
      const after = await milestone("after", parent);

      await deleteTogether("Milestones", [before]);
      await pause(25);
      await deleteTogether("Milestones", [parent]);
      await pause(25);
      await deleteTogether("Milestones", [after]);

      const result = await restoreUserTrashItem({
        actor: actor(),
        itemType: "Milestones",
        itemId: String(parent),
      });

      expect(result.restored).toEqual({ milestones: 1 });
      expect(await isDeleted("milestones", after)).toBe(false);
      expect(await isDeleted("milestones", before)).toBe(true);
    });

    it("a test case comes back without the step removed before it was deleted", async () => {
      const top = await folder("case-folder");
      const target = await testCase("with-steps", top);
      const kept = await db.steps.create({
        data: { testCaseId: target, order: 0 },
        select: { id: true },
      });
      const removed = await db.steps.create({
        data: { testCaseId: target, order: 1 },
        select: { id: true },
      });

      await deleteTogether("Steps", [removed.id]);
      await pause(25);
      await deleteTogether("RepositoryCases", [target]);

      const result = await restoreUserTrashItem({
        actor: actor(),
        itemType: "RepositoryCases",
        itemId: String(target),
      });

      expect(result.restored).toEqual({});
      expect(await isDeleted("repositoryCases", target)).toBe(false);
      expect(await isDeleted("steps", kept.id)).toBe(false);
      expect(await isDeleted("steps", removed.id)).toBe(true);
    });

    it("the list leaves out what sits in a deleted container, and does not spend its rows on it", async () => {
      // Everything here is deleted by the admin, so it is the admin's Trash.
      const deleteAsAdmin = (table: string, ids: number[]) =>
        db.$executeRawUnsafe(
          `UPDATE "${table}" SET "isDeleted" = true, "deletedById" = $2 WHERE id = ANY($1::int[])`,
          ids,
          adminId
        );

      const liveFolder = await folder("live");
      const loose = await testCase("loose", liveFolder);
      const big = await folder("big");
      const contained = [
        await testCase("contained", big),
        await testCase("contained", big),
        await testCase("contained", big),
      ];
      const rootRequirement = await requirement("list-root", null);
      const childRequirement = await requirement("list-child", rootRequirement);
      const plain = (
        await db.issue.create({
          data: {
            name: name("plain"),
            title: name("plain"),
            createdById: adminId,
            projectId,
            parentId: rootRequirement,
          },
          select: { id: true },
        })
      ).id;
      const topMilestone = await milestone("list-top");
      const subMilestone = await milestone("list-sub", topMilestone);

      await deleteAsAdmin("RepositoryCases", [loose]);
      await pause(25);
      // Newer than the loose case, so they would fill a two-row read first.
      await deleteAsAdmin("RepositoryCases", contained);
      await deleteAsAdmin("RepositoryFolders", [big]);
      await deleteAsAdmin("Issue", [rootRequirement, childRequirement, plain]);
      await deleteAsAdmin("Milestones", [topMilestone, subMilestone]);

      const { items, truncated } = await listUserTrash(adminId, {
        perTypeLimit: 2,
      });
      const mine = (itemType: string) =>
        items
          .filter((item) => item.itemType === itemType)
          .map((item) => Number(item.id))
          .sort((a, b) => a - b);

      expect(mine("RepositoryCases")).toEqual([loose]);
      expect(mine("RepositoryFolders")).toEqual([big]);
      expect(mine("Issues")).toEqual(
        [rootRequirement, plain].sort((a, b) => a - b)
      );
      expect(mine("Milestones")).toEqual([topMilestone]);
      expect(truncated).toBe(false);
    });
  }
);
