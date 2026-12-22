// Live-DB proof that deleting a role moves everything assigned to it to the
// replacement role in the same transaction, and that a role which is still
// assigned is not deleted without one.
//
// Run via (scratch DB only):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/role-delete-reassign.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { deleteRoleWithReassignment } from "~/lib/services/roleDeletion";
import { WorkflowScope } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const STAMP = `rdr-${Date.now()}`;

describeIntegration("Role delete with reassignment (live DB)", () => {
  let adminId: string;
  let defaultRoleId: number;
  let workflowId: number;
  const roleIds: number[] = [];
  const userIds: string[] = [];
  const projectIds: number[] = [];
  const groupIds: number[] = [];
  let seq = 0;

  const name = (label: string) => `${STAMP}-${label}-${++seq}`;

  const role = async (label: string) => {
    const { id } = await db.roles.create({
      data: { name: name(label) },
      select: { id: true },
    });
    roleIds.push(id);
    return id;
  };

  const user = async (label: string, roleId: number) => {
    const { id } = await db.user.create({
      data: {
        email: `${name(label)}@example.com`,
        name: name(label),
        authMethod: "INTERNAL",
        access: "USER",
        accessSource: "MANUAL",
        roleId,
        password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
      },
      select: { id: true },
    });
    userIds.push(id);
    return id;
  };

  const project = async (label: string, projectDefaultRoleId?: number) => {
    const { id } = await db.projects.create({
      data: {
        name: name(label),
        createdBy: adminId,
        ...(projectDefaultRoleId
          ? {
              defaultAccessType: "SPECIFIC_ROLE" as const,
              defaultRoleId: projectDefaultRoleId,
            }
          : {}),
      },
      select: { id: true },
    });
    projectIds.push(id);
    return id;
  };

  const reviewRequest = async (
    projectId: number,
    assigneeRoleId: number,
    status: "PENDING" | "APPROVED"
  ) =>
    (
      await db.reviewRequest.create({
        data: {
          projectId,
          entityType: "CASE",
          // One pending request is allowed per entity.
          entityId: 2_000_000_000 + ++seq,
          requestedByUserId: adminId,
          assigneeRoleId,
          fromStateId: workflowId,
          toStateId: workflowId,
          status,
        },
        select: { id: true },
      })
    ).id;

  /** A role assigned in every place a role can be assigned. */
  const assignedRole = async () => {
    const doomed = await role("doomed");
    const holder = await user("holder", doomed);
    const member = await user("member", defaultRoleId);
    const projectId = await project("project", doomed);
    await db.userProjectPermission.create({
      data: {
        userId: member,
        projectId,
        accessType: "SPECIFIC_ROLE",
        roleId: doomed,
      },
    });
    const group = await db.groups.create({
      data: { name: name("group") },
      select: { id: true },
    });
    groupIds.push(group.id);
    await db.groupProjectPermission.create({
      data: {
        groupId: group.id,
        projectId,
        accessType: "SPECIFIC_ROLE",
        roleId: doomed,
      },
    });
    const pending = await reviewRequest(projectId, doomed, "PENDING");
    const decided = await reviewRequest(projectId, doomed, "APPROVED");
    return {
      doomed,
      holder,
      member,
      projectId,
      groupId: group.id,
      pending,
      decided,
    };
  };

  const snapshot = async (f: Awaited<ReturnType<typeof assignedRole>>) => ({
    role: (
      await db.roles.findUniqueOrThrow({
        where: { id: f.doomed },
        select: { isDeleted: true },
      })
    ).isDeleted,
    user: (
      await db.user.findUniqueOrThrow({
        where: { id: f.holder },
        select: { roleId: true },
      })
    ).roleId,
    userProject: (
      await db.userProjectPermission.findUniqueOrThrow({
        where: {
          userId_projectId: { userId: f.member, projectId: f.projectId },
        },
        select: { roleId: true },
      })
    ).roleId,
    groupProject: (
      await db.groupProjectPermission.findUniqueOrThrow({
        where: {
          groupId_projectId: { groupId: f.groupId, projectId: f.projectId },
        },
        select: { roleId: true },
      })
    ).roleId,
    projectDefault: (
      await db.projects.findUniqueOrThrow({
        where: { id: f.projectId },
        select: { defaultRoleId: true },
      })
    ).defaultRoleId,
    pending: (
      await db.reviewRequest.findUniqueOrThrow({
        where: { id: f.pending },
        select: { assigneeRoleId: true },
      })
    ).assigneeRoleId,
    decided: (
      await db.reviewRequest.findUniqueOrThrow({
        where: { id: f.decided },
        select: { assigneeRoleId: true },
      })
    ).assigneeRoleId,
  });

  const run = (roleId: number, replacementRoleId: number | null) =>
    db.$transaction((tx) =>
      deleteRoleWithReassignment(tx, roleId, replacementRoleId)
    );

  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (dbName !== "tpi_test" && !dbName.startsWith("tpi_")) {
      throw new Error(
        `refusing to run against database "${dbName}" — this suite hard-deletes fixtures and only runs against a tpi_* database`
      );
    }

    const defaultRole = await db.roles.findFirst({
      where: { isDefault: true, isDeleted: false },
      select: { id: true },
    });
    const workflow = await db.workflows.findFirst({
      where: { scope: WorkflowScope.CASES, isDeleted: false, isEnabled: true },
      select: { id: true },
    });
    if (!defaultRole || !workflow) {
      throw new Error("Test prerequisite: a default role and a case workflow");
    }
    defaultRoleId = defaultRole.id;
    workflowId = workflow.id;
    adminId = await user("admin", defaultRoleId);
  });

  afterAll(async () => {
    await db.reviewRequest.deleteMany({
      where: { projectId: { in: projectIds } },
    });
    await db.projects.deleteMany({ where: { id: { in: projectIds } } });
    await db.groups.deleteMany({ where: { id: { in: groupIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.roles.deleteMany({ where: { id: { in: roleIds } } });
    await db.$disconnect();
  });

  it("moves every assignment to the replacement and deletes the role", async () => {
    const f = await assignedRole();
    const replacement = await role("replacement");

    const outcome = await run(f.doomed, replacement);

    expect(outcome).toEqual({
      status: "deleted",
      moved: {
        users: 1,
        userProjectPermissions: 1,
        groupProjectPermissions: 1,
        projectDefaults: 1,
        pendingReviewRequests: 1,
      },
    });
    expect(await snapshot(f)).toEqual({
      role: true,
      user: replacement,
      userProject: replacement,
      groupProject: replacement,
      projectDefault: replacement,
      pending: replacement,
      // A decided request keeps the role it was assigned to.
      decided: f.doomed,
    });
  });

  it("does not delete an assigned role without a replacement", async () => {
    const f = await assignedRole();
    const before = await snapshot(f);

    const outcome = await run(f.doomed, null);

    expect(outcome).toMatchObject({
      status: "replacement_required",
      assignments: { users: 1, projectDefaults: 1 },
    });
    expect(await snapshot(f)).toEqual(before);
  });

  it("refuses the role itself or a deleted role as the replacement", async () => {
    const f = await assignedRole();
    const before = await snapshot(f);
    const gone = await role("gone");
    await db.roles.update({ where: { id: gone }, data: { isDeleted: true } });

    expect(await run(f.doomed, f.doomed)).toEqual({
      status: "invalid_replacement",
    });
    expect(await run(f.doomed, gone)).toEqual({
      status: "invalid_replacement",
    });
    expect(await run(f.doomed, 2147483000)).toEqual({
      status: "invalid_replacement",
    });
    expect(await snapshot(f)).toEqual(before);
  });

  it("deletes a role that is not assigned without a replacement", async () => {
    const unused = await role("unused");

    const outcome = await run(unused, null);

    expect(outcome).toMatchObject({ status: "deleted" });
    expect(
      await db.roles.findUniqueOrThrow({
        where: { id: unused },
        select: { isDeleted: true },
      })
    ).toEqual({ isDeleted: true });
  });

  it("refuses the default role and a role that is already deleted", async () => {
    const gone = await role("gone");
    await db.roles.update({ where: { id: gone }, data: { isDeleted: true } });

    expect(await run(defaultRoleId, null)).toEqual({ status: "is_default" });
    expect(await run(gone, null)).toEqual({ status: "not_found" });
    expect(
      await db.roles.findUniqueOrThrow({
        where: { id: defaultRoleId },
        select: { isDeleted: true },
      })
    ).toEqual({ isDeleted: false });
  });
});
