// Shared fixture for the live-DB suites that check what an account reaches in
// a project it cannot open: the accounts, three projects and one row of each
// kind of project content.

import { createRawDbClient } from "~/lib/rawDbClient";
import { WorkflowScope } from "~/zenstack/models";

export type RawDb = ReturnType<typeof createRawDbClient>;

export type SystemAccess = "NONE" | "USER" | "PROJECTADMIN" | "ADMIN";

export interface Actor {
  id: string;
  email: string;
  name: string;
  access: SystemAccess;
}

export interface ProjectContent {
  projectId: number;
  projectName: string;
  repositoryId: number;
  folderId: number;
  caseId: number;
  caseName: string;
  stepId: number;
  /** Text stored in the step and its expected result. */
  stepText: string;
  runId: number;
  runName: string;
  runCaseId: number;
  resultId: number;
  sessionId: number;
  sessionName: string;
  sessionResultId: number;
  milestoneId: number;
  milestoneName: string;
  /** A requirement written in the app: an issue with a home project and no tracker. */
  requirementId: number;
  requirementTitle: string;
}

export interface AccessActors {
  tag: string;
  /** The seeded default role. */
  userRoleId: number;
  /** The seeded role with every permission, Settings included. */
  adminRoleId: number;
  /** Members of this group reach `open` and `closed` through a group grant. */
  groupId: number;

  /** Default access "Global Role": every active non-NONE account gets in. */
  open: ProjectContent;
  /** Default access "No Access": nobody gets in without a grant. */
  closed: ProjectContent;
  /** Default access "No Access", created by `noneCreator`. */
  former: ProjectContent;

  /** System administrator; created `open` and `closed`. */
  admin: Actor;
  /** USER with an own role row on `open` and `closed`. */
  member: Actor;
  /** USER whose own row on `closed` carries the admin role. */
  projectAdmin: Actor;
  /** USER with no row anywhere: outside `closed`, inside `open` by default. */
  outsider: Actor;
  /** USER with an own "No Access" row on `open` and `closed`. */
  denied: Actor;
  /** USER with an own "No Access" row on both, and a member of the group. */
  deniedInGroup: Actor;
  /** NONE with no row anywhere: a newly self-registered account. */
  none: Actor;
  /** NONE that kept an own role row on `open` and `closed`. */
  noneWithRow: Actor;
  /** NONE that is still a member of the group. */
  noneInGroup: Actor;
  /** NONE that is still listed on `open` and `closed`, with no row. */
  noneAssigned: Actor;
  /** NONE that created `former`. */
  noneCreator: Actor;
}

/** The session object the route handlers read. */
export function sessionOf(actor: Actor) {
  return {
    user: {
      id: actor.id,
      email: actor.email,
      name: actor.name,
      access: actor.access,
    },
    expires: new Date(Date.now() + 3_600_000).toISOString(),
  };
}

function richText(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

interface SeedIds {
  caseWorkflowId: number;
  runWorkflowId: number;
  sessionWorkflowId: number;
  templateId: number;
  statusId: number;
  milestoneTypeId: number;
}

async function seedIds(db: RawDb): Promise<SeedIds> {
  const workflow = async (scope: WorkflowScope) => {
    const row = await db.workflows.findFirst({
      where: { scope, isDeleted: false, isEnabled: true },
      select: { id: true },
    });
    if (!row) throw new Error(`Test prerequisite: a ${scope} workflow`);
    return row.id;
  };
  const template = await db.templates.findFirst({
    where: { isDeleted: false },
    select: { id: true },
  });
  const status = await db.status.findFirst({
    where: { isDeleted: false },
    select: { id: true },
  });
  const milestoneType = await db.milestoneTypes.findFirst({
    where: { isDeleted: false },
    select: { id: true },
  });
  if (!template || !status || !milestoneType) {
    throw new Error(
      "Test prerequisite: seeded template, status, milestone type"
    );
  }
  return {
    caseWorkflowId: await workflow(WorkflowScope.CASES),
    runWorkflowId: await workflow(WorkflowScope.RUNS),
    sessionWorkflowId: await workflow(WorkflowScope.SESSIONS),
    templateId: template.id,
    statusId: status.id,
    milestoneTypeId: milestoneType.id,
  };
}

async function makeProject(
  db: RawDb,
  tag: string,
  key: string,
  creatorId: string,
  defaultAccessType: "NO_ACCESS" | "GLOBAL_ROLE",
  ids: SeedIds
): Promise<ProjectContent> {
  const label = `${tag}-${key}`;
  const project = await db.projects.create({
    data: {
      name: `${label}-project`,
      createdBy: creatorId,
      defaultAccessType,
      defaultRoleId: null,
    },
  });
  const repository = await db.repositories.create({
    data: { projectId: project.id },
  });
  const folder = await db.repositoryFolders.create({
    data: {
      projectId: project.id,
      repositoryId: repository.id,
      name: `${label}-folder`,
      creatorId,
    },
  });
  const testCase = await db.repositoryCases.create({
    data: {
      projectId: project.id,
      repositoryId: repository.id,
      folderId: folder.id,
      templateId: ids.templateId,
      stateId: ids.caseWorkflowId,
      name: `${label}-case`,
      creatorId,
    },
  });
  const stepText = `${label}-step-text`;
  const step = await db.steps.create({
    data: {
      testCaseId: testCase.id,
      order: 0,
      step: richText(stepText),
      expectedResult: richText(stepText),
    },
  });
  const milestone = await db.milestones.create({
    data: {
      projectId: project.id,
      name: `${label}-milestone`,
      milestoneTypesId: ids.milestoneTypeId,
      createdBy: creatorId,
    },
  });
  const run = await db.testRuns.create({
    data: {
      projectId: project.id,
      name: `${label}-run`,
      stateId: ids.runWorkflowId,
      createdById: creatorId,
    },
  });
  const runCase = await db.testRunCases.create({
    data: { testRunId: run.id, repositoryCaseId: testCase.id, order: 0 },
  });
  const result = await db.testRunResults.create({
    data: {
      testRunId: run.id,
      testRunCaseId: runCase.id,
      statusId: ids.statusId,
      executedById: creatorId,
    },
  });
  const session = await db.sessions.create({
    data: {
      projectId: project.id,
      name: `${label}-session`,
      templateId: ids.templateId,
      stateId: ids.sessionWorkflowId,
      createdById: creatorId,
    },
  });
  const sessionResult = await db.sessionResults.create({
    data: {
      sessionId: session.id,
      statusId: ids.statusId,
      createdById: creatorId,
    },
  });
  const requirement = await db.issue.create({
    data: {
      name: `${label}-requirement`,
      title: `${label}-requirement`,
      projectId: project.id,
      isRequirement: true,
      createdById: creatorId,
    },
  });
  return {
    projectId: project.id,
    projectName: project.name,
    repositoryId: repository.id,
    folderId: folder.id,
    caseId: testCase.id,
    caseName: testCase.name,
    stepId: step.id,
    stepText,
    runId: run.id,
    runName: run.name,
    runCaseId: runCase.id,
    resultId: result.id,
    sessionId: session.id,
    sessionName: session.name,
    sessionResultId: sessionResult.id,
    milestoneId: milestone.id,
    milestoneName: milestone.name,
    requirementId: requirement.id,
    requirementTitle: requirement.title,
  };
}

/**
 * Builds the accounts and projects. `tag` prefixes every name and e-mail, so
 * give each suite its own.
 */
export async function createAccessActors(
  db: RawDb,
  tag: string
): Promise<AccessActors> {
  const userRole = await db.roles.findFirst({
    where: { isDefault: true, isDeleted: false },
    select: { id: true },
  });
  const adminRole = await db.roles.findFirst({
    where: {
      isDeleted: false,
      rolePermissions: { some: { area: "Settings", canAddEdit: true } },
    },
    select: { id: true },
  });
  if (!userRole || !adminRole) {
    throw new Error("Test prerequisite: the seeded default and admin roles");
  }
  const ids = await seedIds(db);

  const makeUser = async (
    label: string,
    access: SystemAccess
  ): Promise<Actor> => {
    const row = await db.user.create({
      data: {
        email: `${tag}-${label}@example.test`,
        name: `${tag} ${label}`,
        authMethod: "INTERNAL",
        emailVerified: new Date(),
        access,
        roleId: userRole.id,
      },
      select: { id: true, email: true, name: true },
    });
    return { ...row, access };
  };

  const admin = await makeUser("admin", "ADMIN");
  const member = await makeUser("member", "USER");
  const projectAdmin = await makeUser("project-admin", "USER");
  const outsider = await makeUser("outsider", "USER");
  const denied = await makeUser("denied", "USER");
  const deniedInGroup = await makeUser("denied-in-group", "USER");
  const none = await makeUser("none", "NONE");
  const noneWithRow = await makeUser("none-with-row", "NONE");
  const noneInGroup = await makeUser("none-in-group", "NONE");
  const noneAssigned = await makeUser("none-assigned", "NONE");
  const noneCreator = await makeUser("none-creator", "NONE");

  const open = await makeProject(db, tag, "open", admin.id, "GLOBAL_ROLE", ids);
  const closed = await makeProject(
    db,
    tag,
    "closed",
    admin.id,
    "NO_ACCESS",
    ids
  );
  const former = await makeProject(
    db,
    tag,
    "former",
    noneCreator.id,
    "NO_ACCESS",
    ids
  );

  const group = await db.groups.create({
    data: {
      name: `${tag}-group`,
      assignedUsers: {
        create: [{ userId: noneInGroup.id }, { userId: deniedInGroup.id }],
      },
    },
  });

  for (const project of [open, closed]) {
    const projectId = project.projectId;
    await db.groupProjectPermission.create({
      data: {
        groupId: group.id,
        projectId,
        accessType: "GLOBAL_ROLE",
        roleId: null,
      },
    });
    await db.userProjectPermission.createMany({
      data: [
        {
          userId: member.id,
          projectId,
          accessType: "SPECIFIC_ROLE",
          roleId: userRole.id,
        },
        {
          userId: noneWithRow.id,
          projectId,
          accessType: "SPECIFIC_ROLE",
          roleId: userRole.id,
        },
        { userId: denied.id, projectId, accessType: "NO_ACCESS" },
        { userId: deniedInGroup.id, projectId, accessType: "NO_ACCESS" },
      ],
    });
    await db.projectAssignment.createMany({
      data: [member, noneWithRow, noneAssigned, denied, deniedInGroup].map(
        (user) => ({ userId: user.id, projectId })
      ),
    });
  }
  await db.userProjectPermission.create({
    data: {
      userId: projectAdmin.id,
      projectId: closed.projectId,
      accessType: "SPECIFIC_ROLE",
      roleId: adminRole.id,
    },
  });
  await db.projectAssignment.create({
    data: { userId: projectAdmin.id, projectId: closed.projectId },
  });

  return {
    tag,
    userRoleId: userRole.id,
    adminRoleId: adminRole.id,
    groupId: group.id,
    open,
    closed,
    former,
    admin,
    member,
    projectAdmin,
    outsider,
    denied,
    deniedInGroup,
    none,
    noneWithRow,
    noneInGroup,
    noneAssigned,
    noneCreator,
  };
}

/** Removes everything `createAccessActors` built and what hangs off it. */
export async function cleanupAccessActors(
  db: RawDb,
  actors: AccessActors | null
): Promise<void> {
  if (!actors) return;
  const safe = async (op: () => Promise<unknown>) => {
    try {
      await op();
    } catch {
      /* best-effort */
    }
  };
  for (const project of [actors.open, actors.closed, actors.former]) {
    await safe(() =>
      db.$executeRawUnsafe(
        `DELETE FROM "Projects" WHERE id = $1`,
        project.projectId
      )
    );
  }
  await safe(() =>
    db.groupAssignment.deleteMany({ where: { groupId: actors.groupId } })
  );
  await safe(() => db.groups.deleteMany({ where: { id: actors.groupId } }));
  const users = await db.user.findMany({
    where: { email: { startsWith: `${actors.tag}-` } },
    select: { id: true },
  });
  for (const user of users) {
    await safe(() => db.user.delete({ where: { id: user.id } }));
    await safe(() =>
      db.user.update({
        where: { id: user.id },
        data: { isDeleted: true, isActive: false },
      })
    );
  }
}
