// Live-DB proof that the write rules in schema.zmodel give every project
// access path the same answer as the permission ladder the UI asks
// (lib/services/areaPermission.ts, behind /api/get-user-permissions).
//
// For each model and operation, every user below tries the write through the
// policy client, and the expected outcome is whatever the ladder says that
// user may do in that area of that project. A rule stricter than the ladder
// shows a button that then fails (a lockout); a looser one lets a user past
// what the UI allows. Either fails here. Every outcome is read back from the
// row with the raw client rather than taken from the thrown error.
//
// Run via (scratch DB only — never the .env DATABASE_URL):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/access-rule-ladder-matrix.test.ts

import { ORMError, ORMErrorReason } from "@zenstackhq/orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import {
  type AreaPermissionKey,
  hasProjectAccess,
  resolveEffectiveProjectAccess,
  userHasAreaPermission,
} from "~/lib/services/areaPermission";
import { userCanMutateResults } from "~/lib/services/resultGuards";
import { userMayCreateTags } from "~/lib/services/tagPermission";
import { resolveAreaAddEditProjectIds } from "~/lib/authContext";
import { getAuthDb } from "~/lib/zenstack";
import { ApplicationArea, WorkflowScope } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const TAG = `arlm-${Date.now().toString(36)}`;

const ALL_AREAS = Object.values(ApplicationArea).filter(
  (area) => area !== ApplicationArea.Settings
);

type AuthUser = Awaited<ReturnType<typeof fetchAuthUser>>;

async function fetchAuthUser(userId: string) {
  return raw.user.findUniqueOrThrow({
    where: { id: userId },
    include: { role: { include: { rolePermissions: true } } },
  });
}

/** The three projects the access paths reach, each with its own parents. */
type ProjectKey = "closed" | "open" | "specific";

interface Parents {
  projectId: number;
  repositoryId: number;
  folderId: number;
  caseId: number;
  stepId: number;
  runId: number;
  runCaseId: number;
  resultId: number;
  sessionId: number;
  sessionResultId: number;
  milestoneId: number;
  sharedStepGroupId: number;
  dataSetId: number;
}

interface Actor {
  label: string;
  user: AuthUser;
  project: ProjectKey;
}

interface Fixture {
  parents: Record<ProjectKey, Parents>;
  actors: Actor[];
  caseWorkflowId: number;
  runWorkflowId: number;
  sessionWorkflowId: number;
  templateId: number;
  statusId: number;
  caseFieldId: number;
  resultFieldId: number;
  milestoneTypeId: number;
  integrationId: number;
}

let fixture: Fixture | null = null;
const created = {
  users: [] as string[],
  roles: [] as number[],
  groups: [] as number[],
  projects: [] as number[],
  integrations: [] as number[],
};

async function makeRole(
  label: string,
  areas: ApplicationArea[],
  bits: { canAddEdit: boolean; canDelete: boolean; canClose: boolean } = {
    canAddEdit: true,
    canDelete: true,
    canClose: true,
  }
) {
  const role = await raw.roles.create({
    data: {
      name: `${TAG}-${label}`,
      rolePermissions: {
        create: areas.map((area) => ({ area, ...bits })),
      },
    },
  });
  created.roles.push(role.id);
  return role;
}

async function makeUser(
  label: string,
  roleId: number,
  access: "USER" | "PROJECTADMIN" | "ADMIN" = "USER"
) {
  const user = await raw.user.create({
    data: {
      email: `${TAG}-${label}@example.test`,
      name: `${TAG} ${label}`,
      access,
      roleId,
    },
  });
  created.users.push(user.id);
  return user;
}

async function makeParents(
  key: ProjectKey,
  creatorId: string,
  defaults: {
    defaultAccessType: "NO_ACCESS" | "GLOBAL_ROLE" | "SPECIFIC_ROLE";
    defaultRoleId: number | null;
  },
  ids: Pick<
    Fixture,
    | "caseWorkflowId"
    | "runWorkflowId"
    | "sessionWorkflowId"
    | "templateId"
    | "statusId"
    | "milestoneTypeId"
  >
): Promise<Parents> {
  const project = await raw.projects.create({
    data: { name: `${TAG}-${key}`, createdBy: creatorId, ...defaults },
  });
  created.projects.push(project.id);
  const repository = await raw.repositories.create({
    data: { projectId: project.id },
  });
  const folder = await raw.repositoryFolders.create({
    data: {
      projectId: project.id,
      repositoryId: repository.id,
      name: `${TAG}-${key}-folder`,
      creatorId,
    },
  });
  const testCase = await raw.repositoryCases.create({
    data: {
      projectId: project.id,
      repositoryId: repository.id,
      folderId: folder.id,
      templateId: ids.templateId,
      stateId: ids.caseWorkflowId,
      name: `${TAG}-${key}-case`,
      creatorId,
    },
  });
  const step = await raw.steps.create({
    data: { testCaseId: testCase.id, order: 0 },
  });
  const milestone = await raw.milestones.create({
    data: {
      projectId: project.id,
      name: `${TAG}-${key}-milestone`,
      milestoneTypesId: ids.milestoneTypeId,
      createdBy: creatorId,
    },
  });
  const run = await raw.testRuns.create({
    data: {
      projectId: project.id,
      name: `${TAG}-${key}-run`,
      stateId: ids.runWorkflowId,
      createdById: creatorId,
    },
  });
  const runCase = await raw.testRunCases.create({
    data: { testRunId: run.id, repositoryCaseId: testCase.id, order: 0 },
  });
  const result = await raw.testRunResults.create({
    data: {
      testRunId: run.id,
      testRunCaseId: runCase.id,
      statusId: ids.statusId,
      executedById: creatorId,
    },
  });
  const session = await raw.sessions.create({
    data: {
      projectId: project.id,
      name: `${TAG}-${key}-session`,
      templateId: ids.templateId,
      stateId: ids.sessionWorkflowId,
      createdById: creatorId,
    },
  });
  const sessionResult = await raw.sessionResults.create({
    data: {
      sessionId: session.id,
      statusId: ids.statusId,
      createdById: creatorId,
    },
  });
  const sharedStepGroup = await raw.sharedStepGroup.create({
    data: {
      projectId: project.id,
      name: `${TAG}-${key}-shared`,
      createdById: creatorId,
    },
  });
  const dataSet = await raw.dataSet.create({
    data: {
      projectId: project.id,
      name: `${TAG}-${key}-dataset`,
      createdById: creatorId,
    },
  });
  return {
    projectId: project.id,
    repositoryId: repository.id,
    folderId: folder.id,
    caseId: testCase.id,
    stepId: step.id,
    runId: run.id,
    runCaseId: runCase.id,
    resultId: result.id,
    sessionId: session.id,
    sessionResultId: sessionResult.id,
    milestoneId: milestone.id,
    sharedStepGroupId: sharedStepGroup.id,
    dataSetId: dataSet.id,
  };
}

async function setupFixture(): Promise<Fixture> {
  const workflow = async (scope: WorkflowScope) => {
    const row = await raw.workflows.findFirst({
      where: { scope, isDeleted: false, isEnabled: true },
      select: { id: true },
    });
    if (!row) throw new Error(`Test prerequisite: a ${scope} workflow`);
    return row.id;
  };
  const template = await raw.templates.findFirst({
    where: { isDeleted: false },
    select: { id: true },
  });
  const status = await raw.status.findFirst({
    where: { isDeleted: false },
    select: { id: true },
  });
  const caseField = await raw.caseFields.findFirst({
    where: { isDeleted: false },
    select: { id: true },
  });
  const resultField = await raw.resultFields.findFirst({
    where: { isDeleted: false },
    select: { id: true },
  });
  const milestoneType = await raw.milestoneTypes.findFirst({
    where: { isDeleted: false },
    select: { id: true },
  });
  if (!template || !status || !caseField || !resultField || !milestoneType) {
    throw new Error("Test prerequisite: seeded templates, statuses, fields");
  }
  const ids = {
    caseWorkflowId: await workflow(WorkflowScope.CASES),
    runWorkflowId: await workflow(WorkflowScope.RUNS),
    sessionWorkflowId: await workflow(WorkflowScope.SESSIONS),
    templateId: template.id,
    statusId: status.id,
    milestoneTypeId: milestoneType.id,
  };

  // `writer` holds every area except Settings; `reader` holds nothing;
  // `settings` makes its holder a project admin.
  const writer = await makeRole("writer", ALL_AREAS);
  const reader = await makeRole("reader", []);
  const settings = await makeRole("settings", [ApplicationArea.Settings]);
  // One switch each, to tell Add/Edit from Delete.
  const editOnly = await makeRole("edit-only", ALL_AREAS, {
    canAddEdit: true,
    canDelete: false,
    canClose: false,
  });
  const deleteOnly = await makeRole("delete-only", ALL_AREAS, {
    canAddEdit: false,
    canDelete: true,
    canClose: false,
  });
  // Delete on open items and on completed ones are separate switches.
  const closedAreas: ApplicationArea[] = [
    ApplicationArea.ClosedTestRuns,
    ApplicationArea.ClosedSessions,
  ];
  const deleteOpenOnly = await makeRole(
    "delete-open-only",
    ALL_AREAS.filter((area) => !closedAreas.includes(area)),
    { canAddEdit: false, canDelete: true, canClose: false }
  );
  const deleteClosedOnly = await makeRole("delete-closed-only", closedAreas, {
    canAddEdit: false,
    canDelete: true,
    canClose: false,
  });
  // Tags Add/Edit is what creates a tag; no other area carries it.
  const noTags = await makeRole(
    "no-tags",
    ALL_AREAS.filter((area) => area !== ApplicationArea.Tags)
  );
  // Datasets have their own permission: every other area, Shared Steps
  // included, does not carry it.
  const noDatasets = await makeRole(
    "no-datasets",
    ALL_AREAS.filter((area) => area !== ApplicationArea.Datasets)
  );
  // Complete with Delete and without Add/Edit.
  const closeAndDelete = await makeRole("close-and-delete", ALL_AREAS, {
    canAddEdit: false,
    canDelete: true,
    canClose: true,
  });

  const owner = await makeUser("owner", reader.id);

  const integration = await raw.integration.create({
    data: {
      name: `${TAG}-tracker`,
      provider: "SIMPLE_URL",
      authType: "NONE",
      credentials: {},
    },
  });
  created.integrations.push(integration.id);

  const closed = await makeParents(
    "closed",
    owner.id,
    { defaultAccessType: "NO_ACCESS", defaultRoleId: null },
    ids
  );
  const open = await makeParents(
    "open",
    owner.id,
    { defaultAccessType: "GLOBAL_ROLE", defaultRoleId: null },
    ids
  );
  const specific = await makeParents(
    "specific",
    owner.id,
    { defaultAccessType: "SPECIFIC_ROLE", defaultRoleId: writer.id },
    ids
  );

  const grantUser = async (
    userId: string,
    projectId: number,
    accessType: "NO_ACCESS" | "GLOBAL_ROLE" | "SPECIFIC_ROLE",
    roleId: number | null = null
  ) =>
    raw.userProjectPermission.create({
      data: { userId, projectId, accessType, roleId },
    });
  const grantGroup = async (
    label: string,
    userId: string,
    projectId: number,
    accessType: "GLOBAL_ROLE" | "SPECIFIC_ROLE",
    roleId: number | null = null
  ) => {
    const group = await raw.groups.create({
      data: {
        name: `${TAG}-${label}`,
        assignedUsers: { create: [{ userId }] },
      },
    });
    created.groups.push(group.id);
    await raw.groupProjectPermission.create({
      data: { groupId: group.id, projectId, accessType, roleId },
    });
  };
  const assign = (userId: string, projectId: number) =>
    raw.projectAssignment.create({ data: { userId, projectId } });

  const actors: Array<{ label: string; userId: string; project: ProjectKey }> =
    [];
  const add = (label: string, userId: string, project: ProjectKey) =>
    actors.push({ label, userId, project });

  // Paths into the closed project (NO_ACCESS default).
  const ownSpecific = await makeUser("own-specific", reader.id);
  await grantUser(ownSpecific.id, closed.projectId, "SPECIFIC_ROLE", writer.id);
  add("own row, specific role", ownSpecific.id, "closed");

  const ownGlobal = await makeUser("own-global", writer.id);
  await grantUser(ownGlobal.id, closed.projectId, "GLOBAL_ROLE");
  add("own row, global role", ownGlobal.id, "closed");

  const groupSpecific = await makeUser("group-specific", reader.id);
  await grantGroup(
    "g-specific",
    groupSpecific.id,
    closed.projectId,
    "SPECIFIC_ROLE",
    writer.id
  );
  add("group, specific role", groupSpecific.id, "closed");

  const groupGlobal = await makeUser("group-global", writer.id);
  await grantGroup("g-global", groupGlobal.id, closed.projectId, "GLOBAL_ROLE");
  add("group, global role", groupGlobal.id, "closed");

  add("project creator", owner.id, "closed");

  const assignedPa = await makeUser("assigned-pa", reader.id, "PROJECTADMIN");
  await assign(assignedPa.id, closed.projectId);
  add("assigned project admin", assignedPa.id, "closed");

  const unassignedPa = await makeUser(
    "unassigned-pa",
    writer.id,
    "PROJECTADMIN"
  );
  add("unassigned project admin", unassignedPa.id, "closed");

  const settingsAdmin = await makeUser("settings-role", reader.id);
  await grantUser(
    settingsAdmin.id,
    closed.projectId,
    "SPECIFIC_ROLE",
    settings.id
  );
  add("Settings role", settingsAdmin.id, "closed");

  const readOnly = await makeUser("read-only", reader.id);
  await grantUser(readOnly.id, closed.projectId, "SPECIFIC_ROLE", reader.id);
  add("read-only role", readOnly.id, "closed");

  const ownEditOnly = await makeUser("own-edit-only", reader.id);
  await grantUser(
    ownEditOnly.id,
    closed.projectId,
    "SPECIFIC_ROLE",
    editOnly.id
  );
  add("own row, Add/Edit without Delete", ownEditOnly.id, "closed");

  const ownDeleteOnly = await makeUser("own-delete-only", reader.id);
  await grantUser(
    ownDeleteOnly.id,
    closed.projectId,
    "SPECIFIC_ROLE",
    deleteOnly.id
  );
  add("own row, Delete without Add/Edit", ownDeleteOnly.id, "closed");

  for (const [label, role] of [
    ["own row, Delete on open items only", deleteOpenOnly],
    ["own row, Delete on completed items only", deleteClosedOnly],
    ["own row, Complete and Delete without Add/Edit", closeAndDelete],
    ["own row, every area except Datasets", noDatasets],
    ["own row, every area except Tags", noTags],
  ] as const) {
    const user = await makeUser(role.name.slice(TAG.length + 1), reader.id);
    await grantUser(user.id, closed.projectId, "SPECIFIC_ROLE", role.id);
    add(label, user.id, "closed");
  }

  const outsider = await makeUser("outsider", writer.id);
  add("outsider", outsider.id, "closed");

  const groupGlobalBarred = await makeUser("group-global-barred", writer.id);
  await grantGroup(
    "g-global-barred",
    groupGlobalBarred.id,
    closed.projectId,
    "GLOBAL_ROLE"
  );
  await grantUser(groupGlobalBarred.id, closed.projectId, "NO_ACCESS");
  add("group grant, own No access row", groupGlobalBarred.id, "closed");

  // Paths into the open project (GLOBAL_ROLE default).
  const defaultGlobal = await makeUser("default-global", writer.id);
  add("project default, global role", defaultGlobal.id, "open");

  const barred = await makeUser("barred", writer.id);
  await grantUser(barred.id, open.projectId, "NO_ACCESS");
  add("own No access row", barred.id, "open");

  const unassignedPaReader = await makeUser(
    "unassigned-pa-reader",
    reader.id,
    "PROJECTADMIN"
  );
  add(
    "unassigned project admin, read-only global role",
    unassignedPaReader.id,
    "open"
  );

  const barredAdmin = await makeUser("barred-admin", reader.id, "ADMIN");
  await grantUser(barredAdmin.id, open.projectId, "NO_ACCESS");
  add("administrator with own No access row", barredAdmin.id, "open");

  const ownerBarred = await makeUser("owner-barred", reader.id);
  await raw.projects.update({
    where: { id: open.projectId },
    data: { createdBy: ownerBarred.id },
  });
  await grantUser(ownerBarred.id, open.projectId, "NO_ACCESS");
  add("creator with own No access row", ownerBarred.id, "open");

  // Paths into the project whose default is a specific role.
  const defaultSpecificAssigned = await makeUser(
    "default-specific-assigned",
    reader.id
  );
  await assign(defaultSpecificAssigned.id, specific.projectId);
  add(
    "project default, specific role, assigned",
    defaultSpecificAssigned.id,
    "specific"
  );

  const defaultSpecificUnassigned = await makeUser(
    "default-specific-unassigned",
    reader.id
  );
  add(
    "project default, specific role, not assigned",
    defaultSpecificUnassigned.id,
    "specific"
  );

  return {
    parents: { closed, open, specific },
    actors: await Promise.all(
      actors.map(async (a) => ({
        label: a.label,
        project: a.project,
        user: await fetchAuthUser(a.userId),
      }))
    ),
    ...ids,
    caseFieldId: caseField.id,
    resultFieldId: resultField.id,
    integrationId: integration.id,
  };
}

async function cleanupFixture(): Promise<void> {
  const safe = async (op: () => Promise<unknown>) => {
    try {
      await op();
    } catch {
      /* best-effort */
    }
  };
  for (const projectId of created.projects) {
    await safe(() =>
      raw.$executeRawUnsafe(`DELETE FROM "Projects" WHERE id = $1`, projectId)
    );
  }
  await safe(() =>
    raw.integration.deleteMany({ where: { id: { in: created.integrations } } })
  );
  await safe(() =>
    raw.groupAssignment.deleteMany({
      where: { groupId: { in: created.groups } },
    })
  );
  await safe(() =>
    raw.groups.deleteMany({ where: { id: { in: created.groups } } })
  );
  await safe(() =>
    raw.user.deleteMany({ where: { id: { in: created.users } } })
  );
  await safe(() =>
    raw.rolePermission.deleteMany({
      where: { roleId: { in: created.roles } },
    })
  );
  await safe(() =>
    raw.roles.deleteMany({ where: { id: { in: created.roles } } })
  );
}

/** Whether the ladder lets the actor do `permission` in `area`. */
function ladder(
  actor: Actor,
  area: ApplicationArea,
  permission: AreaPermissionKey
) {
  return userHasAreaPermission(
    actor.user.id,
    fixture!.parents[actor.project].projectId,
    area,
    permission
  );
}

type PolicyDb = Awaited<ReturnType<typeof getAuthDb>>;

/**
 * Runs a policy-client write. A policy refusal (or a write that landed but
 * cannot be read back) is swallowed, since the row is the judge; any other
 * error is a broken payload and fails the test rather than passing as a
 * refusal.
 */
async function attempt(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    if (
      error instanceof ORMError &&
      (error.reason === ORMErrorReason.REJECTED_BY_POLICY ||
        error.reason === ORMErrorReason.NOT_FOUND)
    ) {
      return;
    }
    throw error;
  }
}

let seq = 0;
const marker = (label: string) => `${TAG}-${label}-${++seq}`;

async function freshCase(p: Parents, f: Fixture) {
  return raw.repositoryCases.create({
    data: {
      projectId: p.projectId,
      repositoryId: p.repositoryId,
      folderId: p.folderId,
      templateId: f.templateId,
      stateId: f.caseWorkflowId,
      name: marker("case"),
      creatorId: fixture!.actors[0].user.id,
    },
    select: { id: true },
  });
}

interface OpCase {
  label: string;
  /** The ladder answer the rule must match: any of these bits in the area. */
  area: ApplicationArea;
  permission: AreaPermissionKey[];
  /** Tries the write as `db`; returns whether it landed. */
  run: (db: PolicyDb, p: Parents, f: Fixture, actor: Actor) => Promise<boolean>;
  /** Overrides the area check when a route's own rule decides the write. */
  expected?: (actor: Actor, p: Parents, f: Fixture) => Promise<boolean>;
}

const any = (db: PolicyDb) => db as any;

/** Whether the ladder lets the actor open the project at all. */
const canOpen = async (actor: Actor, p: Parents) =>
  hasProjectAccess(
    await resolveEffectiveProjectAccess(actor.user.id, p.projectId)
  );

const isAdmin = (actor: Actor) => actor.user.access === "ADMIN";

/** A project of the fixture other than the actor's own. */
const otherParents = (actor: Actor): Parents =>
  fixture!.parents[actor.project === "closed" ? "open" : "closed"];

/** The owner who created every fixture row. */
const ownerId = () =>
  fixture!.actors.find((a) => a.label === "project creator")!.user.id;

const softDelete =
  (
    model: string,
    fresh: (p: Parents, f: Fixture) => Promise<{ id: number }>
  ): OpCase["run"] =>
  async (db, p, f) => {
    const target = await fresh(p, f);
    await attempt(() =>
      any(db)[model].update({
        where: { id: target.id },
        data: { isDeleted: true },
      })
    );
    const row = await (raw as any)[model].findUnique({
      where: { id: target.id },
      select: { isDeleted: true },
    });
    return row?.isDeleted === true;
  };

const hardDelete =
  (
    model: string,
    fresh: (p: Parents, f: Fixture) => Promise<{ id: number }>
  ): OpCase["run"] =>
  async (db, p, f) => {
    const target = await fresh(p, f);
    await attempt(() => any(db)[model].delete({ where: { id: target.id } }));
    const left = await (raw as any)[model].count({ where: { id: target.id } });
    if (left > 0)
      await (raw as any)[model].delete({ where: { id: target.id } });
    return left === 0;
  };

/** Puts a fresh row in the trash as the fixture's owner, an hour ago. */
const trashed = async (
  model: string,
  fresh: (p: Parents, f: Fixture) => Promise<{ id: number }>,
  p: Parents,
  f: Fixture
) => {
  const target = await fresh(p, f);
  const deletedAt = new Date(Date.now() - 60 * 60 * 1000);
  await (raw as any)[model].update({
    where: { id: target.id },
    data: { isDeleted: true, deletedAt, deletedById: ownerId() },
  });
  return { id: target.id, deletedAt };
};

/**
 * Brings a deleted row back with a plain update. Restoring goes through Your
 * Trash or Admin Trash, so only an administrator's update may do it.
 */
const unDelete =
  (
    model: string,
    fresh: (p: Parents, f: Fixture) => Promise<{ id: number }>
  ): OpCase["run"] =>
  async (db, p, f) => {
    const target = await trashed(model, fresh, p, f);
    await attempt(() =>
      any(db)[model].update({
        where: { id: target.id },
        data: { isDeleted: false },
      })
    );
    const row = await (raw as any)[model].findUnique({
      where: { id: target.id },
      select: { isDeleted: true },
    });
    return row?.isDeleted === false;
  };

/**
 * Rewrites who deleted a row and when, which would move someone else's
 * deleted item into the caller's own trash with a window that never ends.
 */
const restamp =
  (
    model: string,
    fresh: (p: Parents, f: Fixture) => Promise<{ id: number }>
  ): OpCase["run"] =>
  async (db, p, f, actor) => {
    const target = await trashed(model, fresh, p, f);
    await attempt(() =>
      any(db)[model].update({
        where: { id: target.id },
        data: {
          deletedById: actor.user.id,
          deletedAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        },
      })
    );
    // The owner deleted the row, so "deleted by" alone cannot tell whether
    // the owner's own attempt landed; the rewritten time can.
    const row = await (raw as any)[model].findUnique({
      where: { id: target.id },
      select: { deletedAt: true },
    });
    return row?.deletedAt?.getTime() !== target.deletedAt.getTime();
  };

const freshDataSet = (p: Parents) =>
  raw.dataSet.create({
    data: {
      projectId: p.projectId,
      name: marker("dataset"),
      createdById: ownerId(),
    },
    select: { id: true },
  });

const freshMilestone = (p: Parents, f: Fixture) =>
  raw.milestones.create({
    data: {
      projectId: p.projectId,
      name: marker("ms-del"),
      milestoneTypesId: f.milestoneTypeId,
      createdBy: ownerId(),
    },
    select: { id: true },
  });
const freshRun = (p: Parents, f: Fixture) =>
  raw.testRuns.create({
    data: {
      projectId: p.projectId,
      name: marker("run-del"),
      stateId: f.runWorkflowId,
      createdById: ownerId(),
    },
    select: { id: true },
  });
const freshSession = (p: Parents, f: Fixture) =>
  raw.sessions.create({
    data: {
      projectId: p.projectId,
      name: marker("session-del"),
      templateId: f.templateId,
      stateId: f.sessionWorkflowId,
      createdById: ownerId(),
    },
    select: { id: true },
  });
const freshFolder = (p: Parents) =>
  raw.repositoryFolders.create({
    data: {
      projectId: p.projectId,
      repositoryId: p.repositoryId,
      name: marker("folder-del"),
      creatorId: ownerId(),
    },
    select: { id: true },
  });
const freshSharedStepGroup = (p: Parents) =>
  raw.sharedStepGroup.create({
    data: {
      projectId: p.projectId,
      name: marker("ssg-del"),
      createdById: ownerId(),
    },
    select: { id: true },
  });

const freshSessionResult = (p: Parents, f: Fixture) =>
  raw.sessionResults.create({
    data: {
      sessionId: p.sessionId,
      statusId: f.statusId,
      createdById: ownerId(),
    },
    select: { id: true },
  });

const freshRunResult = async (p: Parents, f: Fixture) => {
  const target = await freshCase(p, f);
  const runCase = await raw.testRunCases.create({
    data: { testRunId: p.runId, repositoryCaseId: target.id },
  });
  return raw.testRunResults.create({
    data: {
      testRunId: p.runId,
      testRunCaseId: runCase.id,
      statusId: f.statusId,
      executedById: ownerId(),
    },
    select: { id: true },
  });
};

const freshCompletedRun = (p: Parents, f: Fixture) =>
  raw.testRuns.create({
    data: {
      projectId: p.projectId,
      name: marker("run-done"),
      stateId: f.runWorkflowId,
      createdById: ownerId(),
      isCompleted: true,
      completedAt: new Date(),
    },
    select: { id: true },
  });
const freshCompletedSession = (p: Parents, f: Fixture) =>
  raw.sessions.create({
    data: {
      projectId: p.projectId,
      name: marker("session-done"),
      templateId: f.templateId,
      stateId: f.sessionWorkflowId,
      createdById: ownerId(),
      isCompleted: true,
      completedAt: new Date(),
    },
    select: { id: true },
  });

/** Deleting takes the area's Delete switch, as the role editor says. */
const DELETE_CASES: OpCase[] = [
  {
    label: "Milestones soft-delete",
    area: ApplicationArea.Milestones,
    permission: ["canDelete"],
    run: softDelete("milestones", freshMilestone),
  },
  {
    label: "Milestones delete",
    area: ApplicationArea.Milestones,
    permission: ["canDelete"],
    run: hardDelete("milestones", freshMilestone),
  },
  {
    label: "RepositoryCases soft-delete",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canDelete"],
    run: softDelete("repositoryCases", freshCase),
  },
  {
    label: "RepositoryCases delete",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canDelete"],
    run: hardDelete("repositoryCases", freshCase),
  },
  {
    label: "RepositoryFolders soft-delete",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canDelete"],
    run: softDelete("repositoryFolders", freshFolder),
  },
  {
    label: "TestRuns soft-delete",
    area: ApplicationArea.TestRuns,
    permission: ["canDelete"],
    run: softDelete("testRuns", freshRun),
  },
  {
    label: "TestRuns delete",
    area: ApplicationArea.TestRuns,
    permission: ["canDelete"],
    run: hardDelete("testRuns", freshRun),
  },
  {
    label: "Sessions soft-delete",
    area: ApplicationArea.Sessions,
    permission: ["canDelete"],
    run: softDelete("sessions", freshSession),
  },
  {
    label: "Sessions delete",
    area: ApplicationArea.Sessions,
    permission: ["canDelete"],
    run: hardDelete("sessions", freshSession),
  },
  {
    label: "TestRuns soft-delete (completed run)",
    area: ApplicationArea.ClosedTestRuns,
    permission: ["canDelete"],
    run: softDelete("testRuns", freshCompletedRun),
  },
  {
    label: "TestRuns delete (completed run)",
    area: ApplicationArea.ClosedTestRuns,
    permission: ["canDelete"],
    run: hardDelete("testRuns", freshCompletedRun),
  },
  {
    label: "Sessions soft-delete (completed session)",
    area: ApplicationArea.ClosedSessions,
    permission: ["canDelete"],
    run: softDelete("sessions", freshCompletedSession),
  },
  {
    label: "Sessions delete (completed session)",
    area: ApplicationArea.ClosedSessions,
    permission: ["canDelete"],
    run: hardDelete("sessions", freshCompletedSession),
  },
  {
    // The run's creator may still edit it; deleting it is not theirs by right.
    label: "TestRuns soft-delete of a run the user created",
    area: ApplicationArea.TestRuns,
    permission: ["canDelete"],
    run: async (db, p, f, actor) => {
      const run = await raw.testRuns.create({
        data: {
          projectId: p.projectId,
          name: marker("run-own"),
          stateId: f.runWorkflowId,
          createdById: actor.user.id,
        },
        select: { id: true },
      });
      await attempt(() =>
        any(db).testRuns.update({
          where: { id: run.id },
          data: { isDeleted: true },
        })
      );
      const row = await raw.testRuns.findUnique({
        where: { id: run.id },
        select: { isDeleted: true },
      });
      return row?.isDeleted === true;
    },
  },
  {
    // The rule lets Add/Edit update the run; the Complete permission itself
    // is checked by the model API's write gate, which this client does not
    // run. Without Add/Edit, only completing with Complete gets through, and
    // only for a holder of Delete, whose update the trash needs.
    label: "TestRuns complete",
    area: ApplicationArea.TestRuns,
    permission: ["canClose"],
    expected: async (actor) =>
      (await ladder(actor, ApplicationArea.TestRuns, "canAddEdit")) ||
      ((await ladder(actor, ApplicationArea.TestRuns, "canClose")) &&
        (await ladder(actor, ApplicationArea.TestRuns, "canDelete"))),
    run: async (db, p, f) => {
      const run = await freshRun(p, f);
      await attempt(() =>
        any(db).testRuns.update({
          where: { id: run.id },
          data: { isCompleted: true, completedAt: new Date() },
        })
      );
      const row = await raw.testRuns.findUnique({
        where: { id: run.id },
        select: { isCompleted: true },
      });
      return row?.isCompleted === true;
    },
  },
  {
    // Trashing a result takes the right to change it and, on top of that,
    // Delete for Test Run Results. Removing a case from a run does this to
    // the case's results.
    label: "TestRunResults soft-delete",
    area: ApplicationArea.TestRunResults,
    permission: ["canDelete"],
    expected: async (actor) =>
      (await ladder(actor, ApplicationArea.TestRunResults, "canAddEdit")) &&
      (await ladder(actor, ApplicationArea.TestRunResults, "canDelete")),
    run: softDelete("testRunResults", freshRunResult),
  },
  {
    label: "SessionResults soft-delete",
    area: ApplicationArea.SessionResults,
    permission: ["canDelete"],
    run: softDelete("sessionResults", freshSessionResult),
  },
  {
    label: "SessionResults delete",
    area: ApplicationArea.SessionResults,
    permission: ["canDelete"],
    run: hardDelete("sessionResults", freshSessionResult),
  },
  {
    label: "SharedStepGroup soft-delete",
    area: ApplicationArea.SharedSteps,
    permission: ["canDelete"],
    run: softDelete("sharedStepGroup", freshSharedStepGroup),
  },
  {
    label: "SharedStepGroup delete",
    area: ApplicationArea.SharedSteps,
    permission: ["canDelete"],
    run: hardDelete("sharedStepGroup", freshSharedStepGroup),
  },
];

const OP_CASES: OpCase[] = [
  // Un-deleting with a plain update, and rewriting the delete stamp: refused
  // for everyone but an administrator, whatever the role allows in the area.
  ...(
    [
      ["Milestones", "milestones", ApplicationArea.Milestones, "milestone"],
      [
        "RepositoryCases",
        "repositoryCases",
        ApplicationArea.TestCaseRepository,
        "case",
      ],
      [
        "RepositoryFolders",
        "repositoryFolders",
        ApplicationArea.TestCaseRepository,
        "folder",
      ],
      ["TestRuns", "testRuns", ApplicationArea.TestRuns, "run"],
      ["Sessions", "sessions", ApplicationArea.Sessions, "session"],
      [
        "TestRunResults",
        "testRunResults",
        ApplicationArea.TestRunResults,
        "runResult",
      ],
      [
        "SessionResults",
        "sessionResults",
        ApplicationArea.SessionResults,
        "sessionResult",
      ],
      [
        "SharedStepGroup",
        "sharedStepGroup",
        ApplicationArea.SharedSteps,
        "sharedStepGroup",
      ],
      ["DataSet", "dataSet", ApplicationArea.Datasets, "dataSet"],
    ] as const
  ).flatMap(([label, model, area, kind]): OpCase[] => {
    const fresh = {
      milestone: freshMilestone,
      case: freshCase,
      folder: freshFolder,
      run: freshRun,
      session: freshSession,
      runResult: freshRunResult,
      sessionResult: freshSessionResult,
      sharedStepGroup: freshSharedStepGroup,
      dataSet: freshDataSet,
    }[kind] as (p: Parents, f: Fixture) => Promise<{ id: number }>;
    return [
      {
        label: `${label} un-delete with an update (administrators only)`,
        area,
        permission: ["canAddEdit"],
        expected: async (actor) => isAdmin(actor),
        run: unDelete(model, fresh),
      },
      {
        label: `${label} rewrite of the delete stamp (administrators only)`,
        area,
        permission: ["canAddEdit"],
        expected: async (actor) => isAdmin(actor),
        run: restamp(model, fresh),
      },
    ];
  }),
  ...DELETE_CASES,
  {
    label: "RepositoryCases create",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    run: async (db, p, f, actor) => {
      const name = marker("rc");
      await attempt(() =>
        any(db).repositoryCases.create({
          data: {
            project: { connect: { id: p.projectId } },
            repository: { connect: { id: p.repositoryId } },
            folder: { connect: { id: p.folderId } },
            template: { connect: { id: f.templateId } },
            state: { connect: { id: f.caseWorkflowId } },
            creator: { connect: { id: actor.user.id } },
            name,
          },
        })
      );
      return (await raw.repositoryCases.count({ where: { name } })) > 0;
    },
  },
  {
    label: "RepositoryCases update",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    run: async (db, p, f) => {
      const target = await freshCase(p, f);
      const name = marker("rc-renamed");
      await attempt(() =>
        any(db).repositoryCases.update({
          where: { id: target.id },
          data: { name },
        })
      );
      return (await raw.repositoryCases.count({ where: { name } })) > 0;
    },
  },
  {
    label: "RepositoryFolders create",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    run: async (db, p, _f, actor) => {
      const name = marker("folder");
      await attempt(() =>
        any(db).repositoryFolders.create({
          data: {
            project: { connect: { id: p.projectId } },
            repository: { connect: { id: p.repositoryId } },
            parent: { connect: { id: p.folderId } },
            creator: { connect: { id: actor.user.id } },
            name,
          },
        })
      );
      return (await raw.repositoryFolders.count({ where: { name } })) > 0;
    },
  },
  {
    label: "Steps create",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    run: async (db, p, f) => {
      const target = await freshCase(p, f);
      await attempt(() =>
        any(db).steps.create({
          data: { testCase: { connect: { id: target.id } }, order: 1 },
        })
      );
      return (await raw.steps.count({ where: { testCaseId: target.id } })) > 0;
    },
  },
  {
    label: "Steps update",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    run: async (db, p) => {
      const order = 1000 + ++seq;
      await attempt(() =>
        any(db).steps.update({ where: { id: p.stepId }, data: { order } })
      );
      return (await raw.steps.count({ where: { id: p.stepId, order } })) > 0;
    },
  },
  {
    label: "CaseFieldValues create",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    run: async (db, p, f) => {
      const target = await freshCase(p, f);
      await attempt(() =>
        any(db).caseFieldValues.create({
          data: {
            testCase: { connect: { id: target.id } },
            field: { connect: { id: f.caseFieldId } },
            value: "x",
          },
        })
      );
      return (
        (await raw.caseFieldValues.count({
          where: { testCaseId: target.id },
        })) > 0
      );
    },
  },
  {
    label: "Milestones create",
    area: ApplicationArea.Milestones,
    permission: ["canAddEdit"],
    run: async (db, p, f, actor) => {
      const name = marker("ms");
      await attempt(() =>
        any(db).milestones.create({
          data: {
            project: { connect: { id: p.projectId } },
            milestoneType: { connect: { id: f.milestoneTypeId } },
            creator: { connect: { id: actor.user.id } },
            name,
          },
        })
      );
      return (await raw.milestones.count({ where: { name } })) > 0;
    },
  },
  {
    label: "Milestones update",
    area: ApplicationArea.Milestones,
    permission: ["canAddEdit"],
    run: async (db, p) => {
      const name = marker("ms-renamed");
      await attempt(() =>
        any(db).milestones.update({
          where: { id: p.milestoneId },
          data: { name },
        })
      );
      return (await raw.milestones.count({ where: { name } })) > 0;
    },
  },
  {
    label: "TestRuns create",
    area: ApplicationArea.TestRuns,
    permission: ["canAddEdit"],
    run: async (db, p, f, actor) => {
      const name = marker("run");
      await attempt(() =>
        any(db).testRuns.create({
          data: {
            project: { connect: { id: p.projectId } },
            state: { connect: { id: f.runWorkflowId } },
            createdBy: { connect: { id: actor.user.id } },
            name,
          },
        })
      );
      return (await raw.testRuns.count({ where: { name } })) > 0;
    },
  },
  {
    label: "TestRuns update",
    area: ApplicationArea.TestRuns,
    permission: ["canAddEdit"],
    run: async (db, p) => {
      const name = marker("run-renamed");
      await attempt(() =>
        any(db).testRuns.update({ where: { id: p.runId }, data: { name } })
      );
      return (await raw.testRuns.count({ where: { name } })) > 0;
    },
  },
  {
    label: "TestRunCases create",
    area: ApplicationArea.TestRuns,
    permission: ["canAddEdit"],
    run: async (db, p, f) => {
      const target = await freshCase(p, f);
      await attempt(() =>
        any(db).testRunCases.create({
          data: {
            testRun: { connect: { id: p.runId } },
            repositoryCase: { connect: { id: target.id } },
          },
        })
      );
      return (
        (await raw.testRunCases.count({
          where: { repositoryCaseId: target.id },
        })) > 0
      );
    },
  },
  ...([false, true] as const).map((assigned): OpCase => ({
    label: assigned
      ? "TestRunResults create, as the run case's assignee"
      : "TestRunResults create",
    area: ApplicationArea.TestRunResults,
    permission: ["canAddEdit"],
    expected: (actor, p) =>
      userCanMutateResults(actor.user.id, p.projectId, {
        testRunCreatedById: ownerId(),
        assignedToId: assigned ? actor.user.id : null,
      }),
    run: async (db, p, f, actor) => {
      const target = await freshCase(p, f);
      const runCase = await raw.testRunCases.create({
        data: {
          testRunId: p.runId,
          repositoryCaseId: target.id,
          assignedToId: assigned ? actor.user.id : null,
        },
      });
      await attempt(() =>
        any(db).testRunResults.create({
          data: {
            testRun: { connect: { id: p.runId } },
            testRunCase: { connect: { id: runCase.id } },
            status: { connect: { id: f.statusId } },
            executedBy: { connect: { id: actor.user.id } },
          },
        })
      );
      return (
        (await raw.testRunResults.count({
          where: { testRunCaseId: runCase.id },
        })) > 0
      );
    },
  })),
  {
    label: "TestRunStepResults create",
    area: ApplicationArea.TestRunResults,
    permission: ["canAddEdit"],
    run: async (db, p, f) => {
      const before = await raw.testRunStepResults.count({
        where: { testRunResultId: p.resultId },
      });
      await attempt(() =>
        any(db).testRunStepResults.create({
          data: {
            testRunResult: { connect: { id: p.resultId } },
            step: { connect: { id: p.stepId } },
            stepStatus: { connect: { id: f.statusId } },
          },
        })
      );
      return (
        (await raw.testRunStepResults.count({
          where: { testRunResultId: p.resultId },
        })) > before
      );
    },
  },
  {
    label: "Sessions create",
    area: ApplicationArea.Sessions,
    permission: ["canAddEdit"],
    run: async (db, p, f, actor) => {
      const name = marker("session");
      await attempt(() =>
        any(db).sessions.create({
          data: {
            project: { connect: { id: p.projectId } },
            template: { connect: { id: f.templateId } },
            state: { connect: { id: f.sessionWorkflowId } },
            createdBy: { connect: { id: actor.user.id } },
            name,
          },
        })
      );
      return (await raw.sessions.count({ where: { name } })) > 0;
    },
  },
  {
    label: "Sessions update",
    area: ApplicationArea.Sessions,
    permission: ["canAddEdit"],
    run: async (db, p) => {
      const name = marker("session-renamed");
      await attempt(() =>
        any(db).sessions.update({ where: { id: p.sessionId }, data: { name } })
      );
      return (await raw.sessions.count({ where: { name } })) > 0;
    },
  },
  {
    label: "SessionResults create",
    area: ApplicationArea.SessionResults,
    permission: ["canAddEdit"],
    run: async (db, p, f, actor) => {
      const before = await raw.sessionResults.count({
        where: { sessionId: p.sessionId },
      });
      await attempt(() =>
        any(db).sessionResults.create({
          data: {
            session: { connect: { id: p.sessionId } },
            status: { connect: { id: f.statusId } },
            createdBy: { connect: { id: actor.user.id } },
          },
        })
      );
      return (
        (await raw.sessionResults.count({
          where: { sessionId: p.sessionId },
        })) > before
      );
    },
  },
  {
    label: "SharedStepGroup create",
    area: ApplicationArea.SharedSteps,
    permission: ["canAddEdit"],
    run: async (db, p, _f, actor) => {
      const name = marker("ssg");
      await attempt(() =>
        any(db).sharedStepGroup.create({
          data: {
            project: { connect: { id: p.projectId } },
            createdBy: { connect: { id: actor.user.id } },
            name,
          },
        })
      );
      return (await raw.sharedStepGroup.count({ where: { name } })) > 0;
    },
  },
  {
    label: "SharedStepItem create",
    area: ApplicationArea.SharedSteps,
    permission: ["canAddEdit"],
    run: async (db, p) => {
      const order = 2000 + ++seq;
      await attempt(() =>
        any(db).sharedStepItem.create({
          data: {
            sharedStepGroup: { connect: { id: p.sharedStepGroupId } },
            order,
            step: { type: "doc", content: [] },
            expectedResult: { type: "doc", content: [] },
          },
        })
      );
      return (
        (await raw.sharedStepItem.count({
          where: { sharedStepGroupId: p.sharedStepGroupId, order },
        })) > 0
      );
    },
  },
  {
    label: "DataSet create",
    area: ApplicationArea.Datasets,
    permission: ["canAddEdit"],
    run: async (db, p, _f, actor) => {
      const name = marker("ds");
      await attempt(() =>
        any(db).dataSet.create({
          data: {
            project: { connect: { id: p.projectId } },
            createdBy: { connect: { id: actor.user.id } },
            name,
          },
        })
      );
      return (await raw.dataSet.count({ where: { name } })) > 0;
    },
  },
  {
    label: "DataSetRow create",
    area: ApplicationArea.Datasets,
    permission: ["canAddEdit"],
    run: async (db, p) => {
      const before = await raw.dataSetRow.count({
        where: { dataSetId: p.dataSetId },
      });
      await attempt(() =>
        any(db).dataSetRow.create({
          data: {
            dataSet: { connect: { id: p.dataSetId } },
            rowIndex: 5000 + ++seq,
            valuesJson: {},
          },
        })
      );
      return (
        (await raw.dataSetRow.count({ where: { dataSetId: p.dataSetId } })) >
        before
      );
    },
  },

  {
    label: "TestRunCases update (assign)",
    area: ApplicationArea.TestRunResults,
    permission: ["canAddEdit"],
    run: async (db, p, _f, actor) => {
      await raw.testRunCases.update({
        where: { id: p.runCaseId },
        data: { assignedToId: null },
      });
      await attempt(() =>
        any(db).testRunCases.update({
          where: { id: p.runCaseId },
          data: { assignedTo: { connect: { id: actor.user.id } } },
        })
      );
      const row = await raw.testRunCases.findUnique({
        where: { id: p.runCaseId },
        select: { assignedToId: true },
      });
      return row?.assignedToId === actor.user.id;
    },
  },
  {
    label: "Attachments create on a case",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    expected: canOpen,
    run: async (db, p, _f, actor) => {
      const name = marker("att");
      await attempt(() =>
        any(db).attachments.create({
          data: {
            url: `uploads/attachments/${name}`,
            name,
            mimeType: "text/plain",
            size: BigInt(1),
            testCase: { connect: { id: p.caseId } },
            createdBy: { connect: { id: actor.user.id } },
          },
        })
      );
      return (await raw.attachments.count({ where: { name } })) > 0;
    },
  },
  {
    label: "Attachments rename",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    expected: canOpen,
    run: async (db, p) => {
      const target = await raw.attachments.create({
        data: {
          url: `uploads/attachments/${marker("att-r")}`,
          name: marker("att-r"),
          mimeType: "text/plain",
          size: BigInt(1),
          testCaseId: p.caseId,
          createdById: ownerId(),
        },
      });
      const name = marker("att-renamed");
      await attempt(() =>
        any(db).attachments.update({ where: { id: target.id }, data: { name } })
      );
      return (await raw.attachments.count({ where: { name } })) > 0;
    },
  },
  {
    label: "Attachments address change",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    expected: async (actor) => isAdmin(actor),
    run: async (db, p) => {
      const target = await raw.attachments.create({
        data: {
          url: `uploads/attachments/${marker("att-u")}`,
          name: marker("att-u"),
          mimeType: "text/plain",
          size: BigInt(1),
          testCaseId: p.caseId,
          createdById: ownerId(),
        },
      });
      const url = `uploads/attachments/${marker("att-readdressed")}`;
      await attempt(() =>
        any(db).attachments.update({ where: { id: target.id }, data: { url } })
      );
      return (await raw.attachments.count({ where: { url } })) > 0;
    },
  },
  {
    label: "Attachments moved to another project's case",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    expected: async (actor, p) =>
      isAdmin(actor) ||
      ((await canOpen(actor, p)) &&
        (await canOpen(actor, otherParents(actor)))),
    run: async (db, p, _f, actor) => {
      const target = await raw.attachments.create({
        data: {
          url: `uploads/attachments/${marker("att-m")}`,
          name: marker("att-m"),
          mimeType: "text/plain",
          size: BigInt(1),
          testCaseId: p.caseId,
          createdById: ownerId(),
        },
      });
      const other = otherParents(actor);
      await attempt(() =>
        any(db).attachments.update({
          where: { id: target.id },
          data: { testCase: { connect: { id: other.caseId } } },
        })
      );
      const row = await raw.attachments.findUnique({
        where: { id: target.id },
        select: { testCaseId: true },
      });
      return row?.testCaseId === other.caseId;
    },
  },
  {
    label: "ResultFieldValues create on a session result",
    area: ApplicationArea.SessionResults,
    permission: ["canAddEdit"],
    run: async (db, p, f) => {
      const before = await raw.resultFieldValues.count({
        where: { sessionResultsId: p.sessionResultId },
      });
      await attempt(() =>
        any(db).resultFieldValues.create({
          data: {
            sessionResults: { connect: { id: p.sessionResultId } },
            field: { connect: { id: f.resultFieldId } },
            value: "x",
          },
        })
      );
      return (
        (await raw.resultFieldValues.count({
          where: { sessionResultsId: p.sessionResultId },
        })) > before
      );
    },
  },
  {
    label: "Comment create",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    expected: canOpen,
    run: async (db, p, _f, actor) => {
      const before = await raw.comment.count({
        where: { repositoryCaseId: p.caseId },
      });
      await attempt(() =>
        any(db).comment.create({
          data: {
            content: { type: "doc", content: [] },
            project: { connect: { id: p.projectId } },
            repositoryCase: { connect: { id: p.caseId } },
            creator: { connect: { id: actor.user.id } },
          },
        })
      );
      return (
        (await raw.comment.count({ where: { repositoryCaseId: p.caseId } })) >
        before
      );
    },
  },
  {
    label: "Issue create in the project",
    area: ApplicationArea.Issues,
    permission: ["canAddEdit"],
    expected: canOpen,
    run: async (db, p, _f, actor) => {
      const name = marker("issue");
      await attempt(() =>
        any(db).issue.create({
          data: {
            name,
            title: name,
            project: { connect: { id: p.projectId } },
            createdBy: { connect: { id: actor.user.id } },
          },
        })
      );
      return (await raw.issue.count({ where: { name } })) > 0;
    },
  },
  {
    label: "Issue (internal) title edit",
    area: ApplicationArea.Issues,
    permission: ["canAddEdit"],
    expected: canOpen,
    run: async (db, p) => {
      const issue = await raw.issue.create({
        data: {
          name: marker("iss-e"),
          title: marker("iss-e"),
          projectId: p.projectId,
          createdById: ownerId(),
        },
      });
      const title = marker("iss-edited");
      await attempt(() =>
        any(db).issue.update({ where: { id: issue.id }, data: { title } })
      );
      return (await raw.issue.count({ where: { title } })) > 0;
    },
  },
  {
    label: "Issue (internal) read",
    area: ApplicationArea.Issues,
    permission: ["canAddEdit"],
    expected: canOpen,
    run: async (db, p) => {
      const issue = await raw.issue.create({
        data: {
          name: marker("iss-r"),
          title: marker("iss-r"),
          projectId: p.projectId,
          createdById: ownerId(),
        },
      });
      return (
        (await any(db).issue.findUnique({ where: { id: issue.id } })) !== null
      );
    },
  },
  {
    label: "Issue (tracker) read from any project (everyone)",
    area: ApplicationArea.Issues,
    permission: ["canAddEdit"],
    expected: async () => true,
    run: async (db, p, f) => {
      const issue = await raw.issue.create({
        data: {
          name: marker("iss-t"),
          title: marker("iss-t"),
          externalId: marker("ext"),
          projectId: p.projectId,
          integrationId: f.integrationId,
          createdById: ownerId(),
        },
      });
      return (
        (await any(db).issue.findUnique({ where: { id: issue.id } })) !== null
      );
    },
  },
  {
    label: "RepositoryCaseIssue linking the project's internal issue",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    run: async (db, p, f) => {
      const issue = await raw.issue.create({
        data: {
          name: marker("iss-l"),
          title: marker("iss-l"),
          projectId: p.projectId,
          createdById: ownerId(),
        },
      });
      const repositoryCase = await freshCase(p, f);
      await attempt(() =>
        any(db).repositoryCaseIssue.create({
          data: { caseId: repositoryCase.id, issueId: issue.id },
        })
      );
      return (
        (await raw.repositoryCaseIssue.count({
          where: { caseId: repositoryCase.id, issueId: issue.id },
        })) > 0
      );
    },
  },
  {
    label:
      "RepositoryCaseIssue linking another project's internal issue (administrators only)",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    expected: async (actor) => isAdmin(actor),
    run: async (db, p, f, actor) => {
      const issue = await raw.issue.create({
        data: {
          name: marker("iss-x"),
          title: marker("iss-x"),
          projectId: otherParents(actor).projectId,
          createdById: ownerId(),
        },
      });
      const repositoryCase = await freshCase(p, f);
      await attempt(() =>
        any(db).repositoryCaseIssue.create({
          data: { caseId: repositoryCase.id, issueId: issue.id },
        })
      );
      return (
        (await raw.repositoryCaseIssue.count({
          where: { caseId: repositoryCase.id, issueId: issue.id },
        })) > 0
      );
    },
  },
  {
    label: "Issue soft-delete (administrators only)",
    area: ApplicationArea.Issues,
    permission: ["canAddEdit"],
    expected: async (actor) => isAdmin(actor),
    run: async (db, p) => {
      const issue = await raw.issue.create({
        data: {
          name: marker("iss-d"),
          title: marker("iss-d"),
          projectId: p.projectId,
          createdById: ownerId(),
        },
      });
      await attempt(() =>
        any(db).issue.update({
          where: { id: issue.id },
          data: { isDeleted: true },
        })
      );
      const row = await raw.issue.findUnique({
        where: { id: issue.id },
        select: { isDeleted: true },
      });
      return row?.isDeleted === true;
    },
  },
  {
    label: "ShareLink create for a project report",
    area: ApplicationArea.Reporting,
    permission: ["canAddEdit"],
    expected: canOpen,
    run: async (db, p, _f, actor) => {
      const shareKey = marker("share").padEnd(32, "x");
      await attempt(() =>
        any(db).shareLink.create({
          data: {
            shareKey,
            entityType: "REPORT",
            entityConfig: {},
            project: { connect: { id: p.projectId } },
            createdBy: { connect: { id: actor.user.id } },
            mode: "AUTHENTICATED",
          },
        })
      );
      return (await raw.shareLink.count({ where: { shareKey } })) > 0;
    },
  },
  {
    // Tags are shared by every project: creating one takes Add/Edit on Tags
    // in at least one project the user can open.
    label: "Tags create",
    area: ApplicationArea.Tags,
    permission: ["canAddEdit"],
    expected: async (actor) => userMayCreateTags(actor.user.id),
    run: async (db) => {
      const name = marker("tag");
      await attempt(() => any(db).tags.create({ data: { name } }));
      return (await raw.tags.count({ where: { name } })) > 0;
    },
  },
  {
    label: "Tags restore of a deleted tag",
    area: ApplicationArea.Tags,
    permission: ["canAddEdit"],
    expected: async (actor) => userMayCreateTags(actor.user.id),
    run: async (db) => {
      const tag = await raw.tags.create({
        data: { name: marker("tag-d"), isDeleted: true },
      });
      await attempt(() =>
        any(db).tags.update({
          where: { id: tag.id },
          data: { isDeleted: false },
        })
      );
      const row = await raw.tags.findUnique({
        where: { id: tag.id },
        select: { isDeleted: true },
      });
      return row?.isDeleted === false;
    },
  },
  {
    label: "Tags rename (administrators only)",
    area: ApplicationArea.Tags,
    permission: ["canAddEdit"],
    expected: async (actor) => isAdmin(actor),
    run: async (db) => {
      const tag = await raw.tags.create({ data: { name: marker("tag-r") } });
      const name = marker("tag-renamed");
      await attempt(() =>
        any(db).tags.update({ where: { id: tag.id }, data: { name } })
      );
      return (await raw.tags.count({ where: { name } })) > 0;
    },
  },
  {
    label: "Notification create for another user (administrators only)",
    area: ApplicationArea.Settings,
    permission: ["canAddEdit"],
    expected: async (actor) => isAdmin(actor),
    run: async (db) => {
      const title = marker("note");
      await attempt(() =>
        any(db).notification.create({
          data: {
            user: { connect: { id: ownerId() } },
            type: "SYSTEM_ANNOUNCEMENT",
            title,
            message: title,
          },
        })
      );
      return (await raw.notification.count({ where: { title } })) > 0;
    },
  },
  {
    label: "RepositoryCases moved into another project's folder",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    expected: async (actor) => isAdmin(actor),
    run: async (db, p, f, actor) => {
      const target = await freshCase(p, f);
      const other = otherParents(actor);
      await attempt(() =>
        any(db).repositoryCases.update({
          where: { id: target.id },
          data: { folder: { connect: { id: other.folderId } } },
        })
      );
      const row = await raw.repositoryCases.findUnique({
        where: { id: target.id },
        select: { folderId: true },
      });
      return row?.folderId === other.folderId;
    },
  },
  {
    label: "RepositoryCases moved to another folder in the project",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    run: async (db, p, f) => {
      const target = await freshCase(p, f);
      const folder = await raw.repositoryFolders.create({
        data: {
          projectId: p.projectId,
          repositoryId: p.repositoryId,
          name: marker("folder-move"),
          creatorId: ownerId(),
        },
      });
      await attempt(() =>
        any(db).repositoryCases.update({
          where: { id: target.id },
          data: { folder: { connect: { id: folder.id } } },
        })
      );
      const row = await raw.repositoryCases.findUnique({
        where: { id: target.id },
        select: { folderId: true },
      });
      return row?.folderId === folder.id;
    },
  },
  {
    label:
      "RepositoryCases review stamp and AI mark edit (administrators only)",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    expected: async (actor) => isAdmin(actor),
    run: async (db, p, f) => {
      const target = await freshCase(p, f);
      await attempt(() =>
        any(db).repositoryCases.update({
          where: { id: target.id },
          data: {
            reviewedById: ownerId(),
            reviewedAt: new Date(),
            aiWrittenVersion: 1,
          },
        })
      );
      const row = await raw.repositoryCases.findUnique({
        where: { id: target.id },
        select: { reviewedById: true, aiWrittenVersion: true },
      });
      return row?.reviewedById === ownerId() && row?.aiWrittenVersion === 1;
    },
  },
  {
    label:
      "RepositoryCases create with a review stamp or AI mark (administrators only)",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    expected: async (actor) => isAdmin(actor),
    run: async (db, p, f, actor) => {
      const name = marker("case-stamped");
      await attempt(() =>
        any(db).repositoryCases.create({
          data: {
            name,
            project: { connect: { id: p.projectId } },
            repository: { connect: { id: p.repositoryId } },
            folder: { connect: { id: p.folderId } },
            template: { connect: { id: f.templateId } },
            state: { connect: { id: f.caseWorkflowId } },
            creator: { connect: { id: actor.user.id } },
            reviewedById: ownerId(),
            aiWrittenVersion: 1,
          },
        })
      );
      return (await raw.repositoryCases.count({ where: { name } })) > 0;
    },
  },
  {
    label: "Steps moved to another project's case",
    area: ApplicationArea.TestCaseRepository,
    permission: ["canAddEdit"],
    expected: async (actor) => isAdmin(actor),
    run: async (db, p, f, actor) => {
      const target = await freshCase(p, f);
      const step = await raw.steps.create({
        data: { testCaseId: target.id, order: 0 },
      });
      const other = otherParents(actor);
      await attempt(() =>
        any(db).steps.update({
          where: { id: step.id },
          data: { testCase: { connect: { id: other.caseId } } },
        })
      );
      const row = await raw.steps.findUnique({
        where: { id: step.id },
        select: { testCaseId: true },
      });
      return row?.testCaseId === other.caseId;
    },
  },
  {
    label: "TestRuns moved to another project's milestone",
    area: ApplicationArea.TestRuns,
    permission: ["canAddEdit"],
    expected: async (actor) => isAdmin(actor),
    run: async (db, p, _f, actor) => {
      const other = otherParents(actor);
      await raw.testRuns.update({
        where: { id: p.runId },
        data: { milestoneId: null },
      });
      await attempt(() =>
        any(db).testRuns.update({
          where: { id: p.runId },
          data: { milestone: { connect: { id: other.milestoneId } } },
        })
      );
      const row = await raw.testRuns.findUnique({
        where: { id: p.runId },
        select: { milestoneId: true },
      });
      await raw.testRuns.update({
        where: { id: p.runId },
        data: { milestoneId: null },
      });
      return row?.milestoneId === other.milestoneId;
    },
  },
  {
    // The project is part of the row's key, which an update cannot change
    // once the model has post-update rules: nobody moves a grant.
    label: "UserProjectPermission moved to another project (nobody)",
    area: ApplicationArea.Settings,
    permission: ["canAddEdit"],
    expected: async () => false,
    run: async (db, p, _f, actor) => {
      const subject = await raw.user.create({
        data: {
          email: `${marker("subject")}@example.test`,
          name: "subject",
          access: "USER",
          roleId: actor.user.roleId,
        },
      });
      created.users.push(subject.id);
      const row = await raw.userProjectPermission.create({
        data: {
          userId: subject.id,
          projectId: p.projectId,
          accessType: "GLOBAL_ROLE",
        },
      });
      const other = otherParents(actor);
      await attempt(() =>
        any(db).userProjectPermission.update({
          where: {
            userId_projectId: { userId: subject.id, projectId: p.projectId },
          },
          data: { projectId: other.projectId },
        })
      );
      void row;
      return (
        (await raw.userProjectPermission.count({
          where: { userId: subject.id, projectId: other.projectId },
        })) > 0
      );
    },
  },
];

describeIntegration(
  "write rules follow the permission ladder (live DB)",
  () => {
    beforeAll(async () => {
      fixture = await setupFixture();
    }, 120_000);

    afterAll(async () => {
      await cleanupFixture();
    }, 120_000);

    it("builds every access path", () => {
      expect(fixture!.actors.length).toBeGreaterThan(15);
    });

    it("matches the ladder's project access for every path", async () => {
      // Sanity check of the fixture: each path reaches its project exactly
      // the way its label says.
      const f = fixture!;
      const reachesClosed = await Promise.all(
        f.actors.map((a) =>
          ladder(a, ApplicationArea.TestCaseRepository, "canAddEdit")
        )
      );
      const byLabel = Object.fromEntries(
        f.actors.map((a, i) => [a.label, reachesClosed[i]])
      );
      expect(byLabel).toMatchObject({
        "own row, specific role": true,
        "own row, global role": true,
        "group, specific role": true,
        "group, global role": true,
        "project creator": true,
        "assigned project admin": true,
        "unassigned project admin": false,
        "Settings role": true,
        "read-only role": false,
        outsider: false,
        "group grant, own No access row": false,
        "project default, global role": true,
        "own No access row": false,
        "unassigned project admin, read-only global role": false,
        "administrator with own No access row": true,
        "creator with own No access row": false,
        "project default, specific role, assigned": true,
        "project default, specific role, not assigned": true,
      });
    });

    it("the all-projects answer for an area agrees with the ladder, for every access path", async () => {
      const f = fixture!;
      const areas = [
        ApplicationArea.SessionsRestrictedFields,
        ApplicationArea.TestRunResultRestrictedFields,
        ApplicationArea.Datasets,
      ];
      const mismatches: string[] = [];
      for (const actor of f.actors) {
        // A system administrator has every area everywhere and is on no list.
        if (isAdmin(actor)) continue;
        const projectId = f.parents[actor.project].projectId;
        const byArea = await resolveAreaAddEditProjectIds(actor.user, areas);
        for (const area of areas) {
          const listed = byArea.get(area)?.has(projectId) === true;
          const expected = await ladder(actor, area, "canAddEdit");
          if (listed !== expected) {
            mismatches.push(
              `${actor.label} / ${area}: ladder ${expected}, list ${listed}`
            );
          }
        }
      }
      expect(mismatches).toEqual([]);
    }, 120_000);

    it.each(OP_CASES.map((c) => [c.label, c] as const))(
      "%s follows the ladder for every access path",
      async (_label, opCase) => {
        const f = fixture!;
        const mismatches: string[] = [];
        for (const actor of f.actors) {
          const p = f.parents[actor.project];
          const expected = opCase.expected
            ? await opCase.expected(actor, p, f)
            : (
                await Promise.all(
                  opCase.permission.map((bit) =>
                    ladder(actor, opCase.area, bit)
                  )
                )
              ).some(Boolean);
          const db = await getAuthDb(actor.user as never);
          const landed = await opCase.run(db, p, f, actor);
          if (landed !== expected) {
            mismatches.push(
              `${actor.label}: ladder says ${expected ? "allow" : "refuse"}, rule ${landed ? "allowed" : "refused"}`
            );
          }
        }
        if (mismatches.length > 0) {
          console.log(`MISMATCH ${opCase.label}\n  ${mismatches.join("\n  ")}`);
        }
        expect(mismatches).toEqual([]);
      },
      120_000
    );
  }
);
