import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Differential test for resolveAccessibleProjectIds.
 *
 * The resolver replaced a per-row ZenStack read policy. To trust it we prove it
 * returns exactly the set of projects the ORIGINAL 8-branch @@allow('read')
 * predicate would have matched — encoded here as an independent reference
 * oracle taken verbatim from schema.zmodel @ 152eccb41 — across the full
 * permission matrix (4 access levels x role x 4 default types x default-role x
 * creator x 4 user-perm states x assignment x 4 group-grant states = 4096
 * combinations).
 *
 * The oracle is the raw @@allow read set, with one addition: an account whose
 * system access is NONE opens no project, whatever rows, groups or created
 * projects it still has. The models carry their own
 * @@deny('all', auth().access == 'NONE') as well; the list is empty so that
 * code reading the list directly gets the same answer.
 */

const mockProjectsFindMany = vi.fn();
const mockUppFindMany = vi.fn();
const mockGppFindMany = vi.fn();
const mockAssignmentFindMany = vi.fn();
const mockRolePermFindMany = vi.fn();

/**
 * Valkey null so the differential matrix below runs UNCACHED.
 *
 * It sweeps 4096 permission combinations through the same user id, so a live
 * cache would serve combination 1's answer for all of them and the oracle
 * comparison would be meaningless. Previously this held only because VALKEY_URL
 * happens to be unset in the test environment — pinning it makes the matrix
 * deterministic regardless of environment. The cache itself is covered by the
 * block at the bottom of this file, which injects its own client.
 */
vi.mock("./valkey", () => ({ default: null }));

vi.mock("~/lib/db", () => ({
  baseDb: {
    projects: { findMany: (...a: unknown[]) => mockProjectsFindMany(...a) },
    userProjectPermission: {
      findMany: (...a: unknown[]) => mockUppFindMany(...a),
    },
    groupProjectPermission: {
      findMany: (...a: unknown[]) => mockGppFindMany(...a),
    },
    projectAssignment: {
      findMany: (...a: unknown[]) => mockAssignmentFindMany(...a),
    },
    rolePermission: {
      findMany: (...a: unknown[]) => mockRolePermFindMany(...a),
    },
  },
}));

import {
  collaboratorScopeIncludes,
  resolveAccessibleProjectIds,
  resolveCollaboratorScope,
  type UserForAuth,
} from "./authContext";

type Access = "NONE" | "USER" | "PROJECTADMIN" | "ADMIN";
type DefaultType = "NO_ACCESS" | "GLOBAL_ROLE" | "SPECIFIC_ROLE" | "DEFAULT";
type UserPerm = "none" | "NO_ACCESS" | "SPECIFIC_ROLE" | "GLOBAL_ROLE";
type GroupGrant =
  "none" | "SPECIFIC_ROLE+role" | "SPECIFIC_ROLE+norole" | "GLOBAL_ROLE";

interface ProjectCase {
  id: number;
  defaultAccessType: DefaultType;
  defaultRoleId: number | null;
  isCreator: boolean;
  userPerm: UserPerm;
  assigned: boolean;
  groupGrant: GroupGrant;
}

/**
 * What a user can open: nothing for system access NONE, otherwise what their
 * rows and the project default grant.
 */
function oracleAccessible(user: UserForAuth, p: ProjectCase): boolean {
  return user.access !== "NONE" && oracleGranted(user, p);
}

/**
 * Reference oracle — the original per-row read predicate, transcribed branch for
 * branch. `granted` == `@@allow` holds AND NOT `@@deny(NO_ACCESS userPerm)`.
 * The directory lists a project's members by this, whatever their system
 * access, so that an account set to NONE still shows where it has a row.
 */
function oracleGranted(user: UserForAuth, p: ProjectCase): boolean {
  const hasRole = user.roleId != null;
  const notNone = user.access !== "NONE";

  // @@deny('read', userPermissions?[… NO_ACCESS]) — outranks every allow.
  if (p.userPerm === "NO_ACCESS") return false;

  const groupAllows =
    p.groupGrant === "SPECIFIC_ROLE+role" || // SPECIFIC_ROLE && role != null
    (p.groupGrant === "GLOBAL_ROLE" && hasRole); // GLOBAL_ROLE && auth().role != null
  // SPECIFIC_ROLE+norole → role == null → branch fails (matches `role != null`)

  return (
    p.isCreator || // project.creator == auth()
    p.userPerm === "SPECIFIC_ROLE" || // userPermissions?[… SPECIFIC_ROLE]
    p.userPerm === "GLOBAL_ROLE" || // userPermissions?[… GLOBAL_ROLE] (no role check)
    groupAllows ||
    (p.defaultAccessType === "GLOBAL_ROLE" && hasRole && notNone) ||
    (p.assigned &&
      p.defaultAccessType === "SPECIFIC_ROLE" &&
      p.defaultRoleId != null) ||
    (p.defaultAccessType === "SPECIFIC_ROLE" &&
      p.defaultRoleId != null &&
      notNone) ||
    (p.defaultAccessType === "DEFAULT" && notNone) ||
    // A system PROJECTADMIN opens the projects they are assigned to, as
    // they administer them (the permission ladder in areaPermission.ts).
    (p.assigned && user.access === "PROJECTADMIN")
  );
}

const ACCESS: Access[] = ["NONE", "USER", "PROJECTADMIN", "ADMIN"];
const DEFAULTS: DefaultType[] = [
  "NO_ACCESS",
  "GLOBAL_ROLE",
  "SPECIFIC_ROLE",
  "DEFAULT",
];
const USER_PERMS: UserPerm[] = [
  "none",
  "NO_ACCESS",
  "SPECIFIC_ROLE",
  "GLOBAL_ROLE",
];
const GROUP_GRANTS: GroupGrant[] = [
  "none",
  "SPECIFIC_ROLE+role",
  "SPECIFIC_ROLE+norole",
  "GLOBAL_ROLE",
];

const USER_ID = "user-under-test";

/** Wire the four mocked baseDb reads from a set of project cases. */
function wireMocks(user: UserForAuth, cases: ProjectCase[]) {
  mockProjectsFindMany.mockResolvedValue(
    cases.map((c) => ({
      id: c.id,
      createdBy: c.isCreator ? user.id : "someone-else",
      defaultAccessType: c.defaultAccessType,
      defaultRoleId: c.defaultRoleId,
    }))
  );
  mockUppFindMany.mockResolvedValue(
    cases
      .filter((c) => c.userPerm !== "none")
      .map((c) => ({ projectId: c.id, accessType: c.userPerm }))
  );
  mockGppFindMany.mockResolvedValue(
    cases
      .filter((c) => c.groupGrant !== "none")
      .map((c) => ({
        projectId: c.id,
        accessType: c.groupGrant.startsWith("SPECIFIC_ROLE")
          ? "SPECIFIC_ROLE"
          : "GLOBAL_ROLE",
        roleId: c.groupGrant === "SPECIFIC_ROLE+role" ? 5 : null,
      }))
  );
  mockAssignmentFindMany.mockResolvedValue(
    cases.filter((c) => c.assigned).map((c) => ({ projectId: c.id }))
  );
  mockRolePermFindMany.mockResolvedValue([]);
}

describe("resolveAccessibleProjectIds — differential vs original read policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Enumerate every project shape once per user shape. Each combination is a
  // single project fed through the resolver; assert membership matches the
  // oracle. Reported as one test per (access, roleId) so a failure localizes.
  for (const access of ACCESS) {
    for (const roleId of [null, 7] as const) {
      it(`matches the oracle for access=${access} role=${roleId ?? "null"} across all 512 project shapes`, async () => {
        const user: UserForAuth = {
          id: USER_ID,
          access,
          roleId,
          role: roleId ? { id: roleId, name: "r", rolePermissions: [] } : null,
        };

        const cases: ProjectCase[] = [];
        let id = 1;
        for (const defaultAccessType of DEFAULTS)
          for (const defaultRoleId of [null, 5] as const)
            for (const isCreator of [false, true])
              for (const userPerm of USER_PERMS)
                for (const assigned of [false, true])
                  for (const groupGrant of GROUP_GRANTS)
                    cases.push({
                      id: id++,
                      defaultAccessType,
                      defaultRoleId,
                      isCreator,
                      userPerm,
                      assigned,
                      groupGrant,
                    });

        wireMocks(user, cases);
        const got = new Set(await resolveAccessibleProjectIds(user));
        const expected = new Set(
          cases.filter((c) => oracleAccessible(user, c)).map((c) => c.id)
        );

        // Precise diff on failure.
        const missing = [...expected].filter((x) => !got.has(x));
        const extra = [...got].filter((x) => !expected.has(x));
        const describe = (pid: number) => {
          const c = cases.find((x) => x.id === pid)!;
          return `#${pid}{${c.defaultAccessType},defaultRole=${c.defaultRoleId},creator=${c.isCreator},userPerm=${c.userPerm},assigned=${c.assigned},group=${c.groupGrant}}`;
        };
        expect(
          missing.map(describe),
          "granted by oracle, denied by resolver"
        ).toEqual([]);
        expect(
          extra.map(describe),
          "granted by resolver, denied by oracle"
        ).toEqual([]);
      });
    }
  }
});

describe("resolveAccessibleProjectIds — named scenarios from the permissions guide", () => {
  beforeEach(() => vi.clearAllMocks());

  const user = (over: Partial<UserForAuth> = {}): UserForAuth => ({
    id: USER_ID,
    access: "USER",
    roleId: 7,
    role: { id: 7, name: "Dev", rolePermissions: [] },
    ...over,
  });

  async function resolveFor(
    u: UserForAuth,
    project: {
      id?: number;
      defaultAccessType: DefaultType;
      defaultRoleId?: number | null;
      createdBy?: string;
    },
    opts: {
      userPerm?: UserPerm;
      assigned?: boolean;
      group?: {
        accessType: "SPECIFIC_ROLE" | "GLOBAL_ROLE";
        roleId: number | null;
      };
    } = {}
  ) {
    const id = project.id ?? 1;
    mockProjectsFindMany.mockResolvedValue([
      {
        id,
        createdBy: project.createdBy ?? "owner",
        defaultAccessType: project.defaultAccessType,
        defaultRoleId: project.defaultRoleId ?? null,
      },
    ]);
    mockUppFindMany.mockResolvedValue(
      opts.userPerm && opts.userPerm !== "none"
        ? [{ projectId: id, accessType: opts.userPerm }]
        : []
    );
    mockGppFindMany.mockResolvedValue(
      opts.group
        ? [
            {
              projectId: id,
              accessType: opts.group.accessType,
              roleId: opts.group.roleId,
            },
          ]
        : []
    );
    mockAssignmentFindMany.mockResolvedValue(
      opts.assigned ? [{ projectId: id }] : []
    );
    return new Set(await resolveAccessibleProjectIds(u));
  }

  it("NO_ACCESS default with no explicit grant → denied", async () => {
    expect(
      await resolveFor(user(), { defaultAccessType: "NO_ACCESS" })
    ).not.toContain(1);
  });

  it("per-user NO_ACCESS overrides an otherwise-granting default", async () => {
    const got = await resolveFor(
      user(),
      { defaultAccessType: "GLOBAL_ROLE" },
      { userPerm: "NO_ACCESS" }
    );
    expect(got).not.toContain(1);
  });

  it("project creator is granted even on a NO_ACCESS project", async () => {
    const got = await resolveFor(user(), {
      defaultAccessType: "NO_ACCESS",
      createdBy: USER_ID,
    });
    expect(got).toContain(1);
  });

  it("GLOBAL_ROLE default requires the user to hold a global role", async () => {
    expect(
      await resolveFor(user({ roleId: null, role: null }), {
        defaultAccessType: "GLOBAL_ROLE",
      })
    ).not.toContain(1);
    expect(
      await resolveFor(user(), { defaultAccessType: "GLOBAL_ROLE" })
    ).toContain(1);
  });

  it("SPECIFIC_ROLE default grants only when a default role is set", async () => {
    expect(
      await resolveFor(user(), {
        defaultAccessType: "SPECIFIC_ROLE",
        defaultRoleId: null,
      })
    ).not.toContain(1);
    expect(
      await resolveFor(user(), {
        defaultAccessType: "SPECIFIC_ROLE",
        defaultRoleId: 5,
      })
    ).toContain(1);
  });

  it("group SPECIFIC_ROLE grants only with a role; GLOBAL_ROLE needs the user's global role", async () => {
    // SPECIFIC_ROLE with a null role → no grant (matches `role != null`)
    expect(
      await resolveFor(
        user(),
        { defaultAccessType: "NO_ACCESS" },
        { group: { accessType: "SPECIFIC_ROLE", roleId: null } }
      )
    ).not.toContain(1);
    // SPECIFIC_ROLE with a role → grant
    expect(
      await resolveFor(
        user(),
        { defaultAccessType: "NO_ACCESS" },
        { group: { accessType: "SPECIFIC_ROLE", roleId: 5 } }
      )
    ).toContain(1);
    // GLOBAL_ROLE + user has a role → grant
    expect(
      await resolveFor(
        user(),
        { defaultAccessType: "NO_ACCESS" },
        { group: { accessType: "GLOBAL_ROLE", roleId: null } }
      )
    ).toContain(1);
    // GLOBAL_ROLE + user has NO role → no grant
    expect(
      await resolveFor(
        user({ roleId: null, role: null }),
        { defaultAccessType: "NO_ACCESS" },
        { group: { accessType: "GLOBAL_ROLE", roleId: null } }
      )
    ).not.toContain(1);
  });

  it("an explicit GLOBAL_ROLE user permission grants even without a global role (asymmetry vs default)", async () => {
    // Mirrors the original: the userPermissions GLOBAL_ROLE branch has no
    // `auth().role != null` guard, unlike the GLOBAL_ROLE *default* branch.
    const got = await resolveFor(
      user({ roleId: null, role: null }),
      { defaultAccessType: "NO_ACCESS" },
      { userPerm: "GLOBAL_ROLE" }
    );
    expect(got).toContain(1);
  });

  it("DEFAULT-type project grants any non-NONE user", async () => {
    expect(
      await resolveFor(user(), { defaultAccessType: "DEFAULT" })
    ).toContain(1);
    expect(
      await resolveFor(user({ access: "NONE" }), {
        defaultAccessType: "DEFAULT",
      })
    ).not.toContain(1);
  });
});

/**
 * Differential test for resolveCollaboratorScope + collaboratorScopeIncludes.
 *
 * The reference semantics: target is visible to viewer iff their EFFECTIVE
 * project sets intersect — where each side's effective set is the ladder the
 * oracle above transcribes, except that ADMIN access reaches every project
 * (the model policies' blanket ADMIN allow). The scope representation
 * (explicit ids + default-class flags + denial carve-outs) must reproduce
 * that intersection exactly for every relationship shape.
 *
 * The mocks here honor the queries' where-clauses against an in-memory
 * fixture, because computeCollaboratorScope's correctness depends on its
 * queries being scoped to the viewer's accessible projects.
 */
interface FixtureDb {
  projects: Array<{
    id: number;
    createdBy: string | null;
    defaultAccessType: DefaultType;
    defaultRoleId: number | null;
  }>;
  upp: Array<{ userId: string; projectId: number; accessType: UserPerm }>;
  gpp: Array<{
    projectId: number;
    accessType: "SPECIFIC_ROLE" | "GLOBAL_ROLE";
    roleId: number | null;
    members: string[];
  }>;
  assignments: Array<{ userId: string; projectId: number }>;
}

function wireFixtureDb(db: FixtureDb) {
  mockProjectsFindMany.mockImplementation(async (args?: any) => {
    const ids: number[] | undefined = args?.where?.id?.in;
    return db.projects.filter((p) => !ids || ids.includes(p.id));
  });
  mockUppFindMany.mockImplementation(async (args?: any) => {
    const w = args?.where ?? {};
    return db.upp.filter(
      (r) =>
        (w.userId === undefined || r.userId === w.userId) &&
        (w.projectId?.in === undefined || w.projectId.in.includes(r.projectId))
    );
  });
  mockGppFindMany.mockImplementation(async (args?: any) => {
    const w = args?.where ?? {};
    // Inverse-resolver shape: rows on a project set, with group members.
    if (w.projectId?.in !== undefined) {
      return db.gpp
        .filter((r) => w.projectId.in.includes(r.projectId))
        .map((r) => ({
          projectId: r.projectId,
          accessType: r.accessType,
          roleId: r.roleId,
          group: { assignedUsers: r.members.map((userId) => ({ userId })) },
        }));
    }
    // Forward-resolver shape: rows of groups containing one user.
    const uid = w.group?.assignedUsers?.some?.userId;
    return db.gpp
      .filter((r) => uid !== undefined && r.members.includes(uid))
      .map((r) => ({
        projectId: r.projectId,
        accessType: r.accessType,
        roleId: r.roleId,
      }));
  });
  mockAssignmentFindMany.mockImplementation(async (args?: any) => {
    const w = args?.where ?? {};
    return db.assignments
      .filter(
        (r) =>
          (w.userId === undefined || r.userId === w.userId) &&
          (w.projectId?.in === undefined ||
            w.projectId.in.includes(r.projectId))
      )
      .map((r) => ({ userId: r.userId, projectId: r.projectId }));
  });
}

const VIEWER_ID = "viewer-under-test";
const TARGET_ID = "target-under-test";

/** Relationship of one user to one project, matching the matrix axes above. */
interface Rel {
  creator: boolean;
  userPerm: UserPerm;
  assigned: boolean;
  groupGrant: GroupGrant;
}

function addRelToFixture(
  db: FixtureDb,
  userId: string,
  projectId: number,
  rel: Rel
) {
  if (rel.creator) {
    db.projects.find((p) => p.id === projectId)!.createdBy = userId;
  }
  if (rel.userPerm !== "none") {
    db.upp.push({ userId, projectId, accessType: rel.userPerm });
  }
  if (rel.assigned) {
    db.assignments.push({ userId, projectId });
  }
  if (rel.groupGrant !== "none") {
    db.gpp.push({
      projectId,
      accessType: rel.groupGrant.startsWith("SPECIFIC_ROLE")
        ? "SPECIFIC_ROLE"
        : "GLOBAL_ROLE",
      roleId: rel.groupGrant === "SPECIFIC_ROLE+role" ? 5 : null,
      members: [userId],
    });
  }
}

describe("resolveCollaboratorScope — differential vs shared-project oracle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const ALL_RELS: Rel[] = [];
  for (const creator of [false, true])
    for (const userPerm of USER_PERMS)
      for (const assigned of [false, true])
        for (const groupGrant of GROUP_GRANTS)
          ALL_RELS.push({ creator, userPerm, assigned, groupGrant });

  // Viewer relationship collapses to has-access / no-access: the forward
  // resolver deriving the viewer's set is already differentially tested above.
  const VIEWER_RELS: Array<{ label: string; rel: Rel }> = [
    {
      label: "viewer-has-project",
      rel: {
        creator: false,
        userPerm: "SPECIFIC_ROLE",
        assigned: false,
        groupGrant: "none",
      },
    },
    {
      label: "viewer-has-nothing",
      rel: {
        creator: false,
        userPerm: "none",
        assigned: false,
        groupGrant: "none",
      },
    },
  ];

  for (const { label, rel: viewerRel } of VIEWER_RELS) {
    for (const targetAccess of ["USER", "NONE", "ADMIN"] as const) {
      it(`matches the oracle for ${label}, target access=${targetAccess}, across all 512 (default × target-rel) shapes`, async () => {
        const viewer: UserForAuth = {
          id: VIEWER_ID,
          access: "USER",
          roleId: 7,
          role: null,
        };
        // Targets always carry a global role: User.roleId is non-nullable.
        const target: UserForAuth = {
          id: TARGET_ID,
          access: targetAccess,
          roleId: 7,
          role: null,
        };

        const mismatches: string[] = [];
        for (const defaultAccessType of DEFAULTS) {
          for (const defaultRoleId of [null, 5] as const) {
            for (const targetRel of ALL_RELS) {
              // A project has a single creator column.
              if (viewerRel.creator && targetRel.creator) continue;

              const db: FixtureDb = {
                projects: [
                  {
                    id: 1,
                    createdBy: "someone-else",
                    defaultAccessType,
                    defaultRoleId,
                  },
                ],
                upp: [],
                gpp: [],
                assignments: [],
              };
              addRelToFixture(db, VIEWER_ID, 1, viewerRel);
              addRelToFixture(db, TARGET_ID, 1, targetRel);
              wireFixtureDb(db);

              const scope = await resolveCollaboratorScope(viewer);
              const visible = collaboratorScopeIncludes(scope, {
                id: TARGET_ID,
                access: targetAccess,
              });

              const asCase = (rel: Rel): ProjectCase => ({
                id: 1,
                defaultAccessType,
                defaultRoleId,
                isCreator: rel.creator,
                userPerm: rel.userPerm,
                assigned: rel.assigned,
                groupGrant: rel.groupGrant,
              });
              const viewerHas = oracleAccessible(viewer, asCase(viewerRel));
              // ADMIN reaches every project via the blanket policy allow, so
              // the target shares whatever the viewer has.
              const targetHas =
                targetAccess === "ADMIN"
                  ? viewerHas
                  : oracleGranted(target, asCase(targetRel));
              const expected = viewerHas && targetHas;

              if (visible !== expected) {
                mismatches.push(
                  `default=${defaultAccessType}/${defaultRoleId} targetRel=${JSON.stringify(
                    targetRel
                  )} → got ${visible}, oracle ${expected}`
                );
              }
            }
          }
        }
        expect(mismatches).toEqual([]);
      });
    }
  }
});

describe("resolveCollaboratorScope — named scenarios", () => {
  beforeEach(() => vi.clearAllMocks());

  const viewer: UserForAuth = {
    id: VIEWER_ID,
    access: "USER",
    roleId: 7,
    role: null,
  };

  /** Viewer holds an explicit permission on every listed project. */
  function fixtureWithViewerOn(projectIds: number[]): FixtureDb {
    const db: FixtureDb = {
      projects: projectIds.map((id) => ({
        id,
        createdBy: "someone-else",
        defaultAccessType: "NO_ACCESS",
        defaultRoleId: null,
      })),
      upp: projectIds.map((projectId) => ({
        userId: VIEWER_ID,
        projectId,
        accessType: "SPECIFIC_ROLE" as UserPerm,
      })),
      gpp: [],
      assignments: [],
    };
    return db;
  }

  it("a NO_ACCESS row on one of two open-default shared projects still leaves the target visible", async () => {
    const db = fixtureWithViewerOn([1, 2]);
    db.projects[0].defaultAccessType = "DEFAULT";
    db.projects[1].defaultAccessType = "DEFAULT";
    db.upp.push({ userId: TARGET_ID, projectId: 1, accessType: "NO_ACCESS" });
    wireFixtureDb(db);

    const scope = await resolveCollaboratorScope(viewer);
    expect(scope.viaOpenDefault).toBe(true);
    expect(scope.openDefaultDenied).not.toContain(TARGET_ID);
    expect(
      collaboratorScopeIncludes(scope, { id: TARGET_ID, access: "USER" })
    ).toBe(true);
  });

  it("NO_ACCESS rows covering every open-default shared project hide the target", async () => {
    const db = fixtureWithViewerOn([1, 2]);
    db.projects[0].defaultAccessType = "DEFAULT";
    db.projects[1].defaultAccessType = "DEFAULT";
    db.upp.push(
      { userId: TARGET_ID, projectId: 1, accessType: "NO_ACCESS" },
      { userId: TARGET_ID, projectId: 2, accessType: "NO_ACCESS" }
    );
    wireFixtureDb(db);

    const scope = await resolveCollaboratorScope(viewer);
    expect(scope.openDefaultDenied).toContain(TARGET_ID);
    expect(
      collaboratorScopeIncludes(scope, { id: TARGET_ID, access: "USER" })
    ).toBe(false);
  });

  it("an explicit grant elsewhere overrides a full default-class denial", async () => {
    const db = fixtureWithViewerOn([1, 2, 3]);
    db.projects[0].defaultAccessType = "DEFAULT";
    db.projects[1].defaultAccessType = "DEFAULT";
    db.upp.push(
      { userId: TARGET_ID, projectId: 1, accessType: "NO_ACCESS" },
      { userId: TARGET_ID, projectId: 2, accessType: "NO_ACCESS" },
      { userId: TARGET_ID, projectId: 3, accessType: "SPECIFIC_ROLE" }
    );
    wireFixtureDb(db);

    const scope = await resolveCollaboratorScope(viewer);
    expect(scope.userIds).toContain(TARGET_ID);
    expect(
      collaboratorScopeIncludes(scope, { id: TARGET_ID, access: "USER" })
    ).toBe(true);
  });

  it("an assignment on a SPECIFIC_ROLE-default project grants even a NONE-access target", async () => {
    const db = fixtureWithViewerOn([1]);
    db.projects[0].defaultAccessType = "SPECIFIC_ROLE";
    db.projects[0].defaultRoleId = 5;
    db.assignments.push({ userId: TARGET_ID, projectId: 1 });
    wireFixtureDb(db);

    const scope = await resolveCollaboratorScope(viewer);
    expect(scope.userIds).toContain(TARGET_ID);
    expect(
      collaboratorScopeIncludes(scope, { id: TARGET_ID, access: "NONE" })
    ).toBe(true);
  });

  it("the viewer is not listed among their own collaborator ids", async () => {
    const db = fixtureWithViewerOn([1]);
    wireFixtureDb(db);

    const scope = await resolveCollaboratorScope(viewer);
    expect(scope.userIds).not.toContain(VIEWER_ID);
  });

  it("a viewer with no accessible projects shares nothing — not even admins", async () => {
    const db: FixtureDb = {
      projects: [
        {
          id: 1,
          createdBy: "someone-else",
          defaultAccessType: "NO_ACCESS",
          defaultRoleId: null,
        },
      ],
      upp: [],
      gpp: [],
      assignments: [],
    };
    wireFixtureDb(db);

    const scope = await resolveCollaboratorScope(viewer);
    expect(scope).toMatchObject({
      all: false,
      userIds: [],
      viaOpenDefault: false,
      viaGlobalRoleDefault: false,
      viaAdminAccess: false,
    });
    expect(
      collaboratorScopeIncludes(scope, { id: "some-admin", access: "ADMIN" })
    ).toBe(false);
  });

  it("an ADMIN viewer sees everyone without touching the database", async () => {
    const scope = await resolveCollaboratorScope({
      id: VIEWER_ID,
      access: "ADMIN",
      roleId: 7,
      role: null,
    });
    expect(scope.all).toBe(true);
    expect(
      collaboratorScopeIncludes(scope, { id: "anyone", access: "NONE" })
    ).toBe(true);
    expect(mockProjectsFindMany).not.toHaveBeenCalled();
  });

  it("a GLOBAL_ROLE-default shared project exposes role-holders but not NONE users", async () => {
    const db = fixtureWithViewerOn([1]);
    db.projects[0].defaultAccessType = "GLOBAL_ROLE";
    wireFixtureDb(db);

    const scope = await resolveCollaboratorScope(viewer);
    expect(scope.viaGlobalRoleDefault).toBe(true);
    expect(
      collaboratorScopeIncludes(scope, { id: TARGET_ID, access: "USER" })
    ).toBe(true);
    expect(
      collaboratorScopeIncludes(scope, { id: TARGET_ID, access: "NONE" })
    ).toBe(false);
  });

  it("a group SPECIFIC_ROLE grant without a role does not expose its members", async () => {
    const db = fixtureWithViewerOn([1]);
    db.gpp.push({
      projectId: 1,
      accessType: "SPECIFIC_ROLE",
      roleId: null,
      members: [TARGET_ID],
    });
    wireFixtureDb(db);

    const scope = await resolveCollaboratorScope(viewer);
    expect(scope.userIds).not.toContain(TARGET_ID);
  });
});

/**
 * The 60s Valkey cache added 2026-08-13.
 *
 * Why it exists: the four queries computeAccessibleProjectIds fans out to were
 * 37% of ALL database queries on the instance (permission checks of all kinds
 * were 69%). Each is sub-millisecond, so the cost was never Postgres CPU — it
 * was that every one is a round trip whose Prisma serialization runs on the
 * single Next.js JS thread, the resource that was actually saturating.
 *
 * These inject their own client via resetModules + doMock, because the module
 * reads valkeyConnection at import time.
 */
describe("resolveAdminProjectIds — the project-admin ladder", () => {
  beforeEach(() => vi.clearAllMocks());

  const ADMIN_ROLE = 5;
  const PLAIN_ROLE = 6;
  const ACCESS_ROLE = 7;
  const TAG_ROLE = 8;

  interface AdminCase {
    id: number;
    isDeleted?: boolean;
    createdBy?: string;
    defaultAccessType?: DefaultType;
    defaultRoleId?: number | null;
    userPerm?: { accessType: UserPerm; roleId?: number | null };
    groupPerms?: Array<{
      accessType: "SPECIFIC_ROLE" | "GLOBAL_ROLE";
      roleId: number | null;
    }>;
    assigned?: boolean;
  }

  function wire(cases: AdminCase[]) {
    mockProjectsFindMany.mockResolvedValue(
      cases.map((c) => ({
        id: c.id,
        isDeleted: c.isDeleted ?? false,
        createdBy: c.createdBy ?? "someone-else",
        defaultAccessType: c.defaultAccessType ?? "DEFAULT",
        defaultRoleId: c.defaultRoleId ?? null,
      }))
    );
    mockUppFindMany.mockResolvedValue(
      cases
        .filter((c) => c.userPerm)
        .map((c) => ({
          projectId: c.id,
          accessType: c.userPerm!.accessType,
          roleId: c.userPerm!.roleId ?? null,
        }))
    );
    mockGppFindMany.mockResolvedValue(
      cases.flatMap((c) =>
        (c.groupPerms ?? []).map((g) => ({ projectId: c.id, ...g }))
      )
    );
    mockAssignmentFindMany.mockResolvedValue(
      cases.filter((c) => c.assigned).map((c) => ({ projectId: c.id }))
    );
    // Only ADMIN_ROLE carries Settings canAddEdit, and only ACCESS_ROLE
    // carries ProjectAccessControl canAddEdit.
    mockRolePermFindMany.mockResolvedValue([
      { roleId: ADMIN_ROLE, area: "Settings", role: { isDeleted: false } },
      {
        roleId: ACCESS_ROLE,
        area: "ProjectAccessControl",
        role: { isDeleted: false },
      },
      // Only TAG_ROLE carries Tags canAddEdit.
      { roleId: TAG_ROLE, area: "Tags", role: { isDeleted: false } },
    ]);
  }

  const user = (over: Partial<UserForAuth> = {}): UserForAuth => ({
    id: USER_ID,
    access: "USER",
    roleId: PLAIN_ROLE,
    role: null,
    ...over,
  });

  async function admins(u: UserForAuth, cases: AdminCase[]) {
    wire(cases);
    const { resolveAdminProjectIds } = await import("./authContext");
    return resolveAdminProjectIds(u);
  }

  async function accessManaged(u: UserForAuth, cases: AdminCase[]) {
    wire(cases);
    const { resolveProjectScopes } = await import("./authContext");
    return (await resolveProjectScopes(u)).accessControlProjectIds;
  }

  it("queries the three areas' canAddEdit roles once alongside the four scope reads", async () => {
    await admins(user(), [{ id: 1 }]);
    expect(mockRolePermFindMany).toHaveBeenCalledTimes(1);
    expect(mockRolePermFindMany.mock.calls[0][0]).toEqual({
      where: {
        area: { in: ["Settings", "ProjectAccessControl", "Tags"] },
        canAddEdit: true,
      },
      select: {
        roleId: true,
        area: true,
        role: { select: { isDeleted: true } },
      },
    });
  });

  it("includes the projects the user created", async () => {
    expect(
      await admins(user(), [{ id: 1, createdBy: USER_ID }, { id: 2 }])
    ).toEqual([1]);
  });

  it("includes a project a system PROJECTADMIN is assigned to, not others", async () => {
    expect(
      await admins(user({ access: "PROJECTADMIN" }), [
        { id: 1, assigned: true },
        { id: 2 },
      ])
    ).toEqual([1]);
  });

  it("does not treat a USER's bare assignment as admin", async () => {
    expect(await admins(user(), [{ id: 1, assigned: true }])).toEqual([]);
  });

  it("includes a project where the user's SPECIFIC_ROLE row carries the admin role", async () => {
    expect(
      await admins(user(), [
        {
          id: 1,
          userPerm: { accessType: "SPECIFIC_ROLE", roleId: ADMIN_ROLE },
        },
        {
          id: 2,
          userPerm: { accessType: "SPECIFIC_ROLE", roleId: PLAIN_ROLE },
        },
      ])
    ).toEqual([1]);
  });

  it("uses the user's global role under a GLOBAL_ROLE row", async () => {
    const cases: AdminCase[] = [
      { id: 1, userPerm: { accessType: "GLOBAL_ROLE" } },
    ];
    expect(await admins(user({ roleId: ADMIN_ROLE }), cases)).toEqual([1]);
    expect(await admins(user({ roleId: PLAIN_ROLE }), cases)).toEqual([]);
  });

  it("a per-user NO_ACCESS row outranks creator, assignment and default", async () => {
    expect(
      await admins(user({ access: "PROJECTADMIN", roleId: ADMIN_ROLE }), [
        {
          id: 1,
          createdBy: USER_ID,
          assigned: true,
          defaultAccessType: "GLOBAL_ROLE",
          userPerm: { accessType: "NO_ACCESS" },
        },
      ])
    ).toEqual([]);
  });

  it("the user's own row decides before group grants", async () => {
    expect(
      await admins(user(), [
        {
          id: 1,
          userPerm: { accessType: "SPECIFIC_ROLE", roleId: PLAIN_ROLE },
          groupPerms: [{ accessType: "SPECIFIC_ROLE", roleId: ADMIN_ROLE }],
        },
      ])
    ).toEqual([]);
  });

  it("a group SPECIFIC_ROLE grant with the admin role qualifies", async () => {
    expect(
      await admins(user(), [
        {
          id: 1,
          groupPerms: [{ accessType: "SPECIFIC_ROLE", roleId: ADMIN_ROLE }],
        },
        {
          id: 2,
          groupPerms: [{ accessType: "SPECIFIC_ROLE", roleId: PLAIN_ROLE }],
        },
      ])
    ).toEqual([1]);
  });

  it("a group SPECIFIC_ROLE grant wins over a group GLOBAL_ROLE grant", async () => {
    expect(
      await admins(user({ roleId: ADMIN_ROLE }), [
        {
          id: 1,
          groupPerms: [
            { accessType: "SPECIFIC_ROLE", roleId: PLAIN_ROLE },
            { accessType: "GLOBAL_ROLE", roleId: null },
          ],
        },
      ])
    ).toEqual([]);
  });

  it("a group GLOBAL_ROLE grant carries the member's admin global role", async () => {
    const cases: AdminCase[] = [
      { id: 1, groupPerms: [{ accessType: "GLOBAL_ROLE", roleId: null }] },
    ];
    expect(await admins(user({ roleId: ADMIN_ROLE }), cases)).toEqual([1]);
    expect(await admins(user({ roleId: PLAIN_ROLE }), cases)).toEqual([]);
  });

  it("falls through to a GLOBAL_ROLE project default", async () => {
    const cases: AdminCase[] = [{ id: 1, defaultAccessType: "GLOBAL_ROLE" }];
    expect(await admins(user({ roleId: ADMIN_ROLE }), cases)).toEqual([1]);
    expect(await admins(user({ roleId: PLAIN_ROLE }), cases)).toEqual([]);
  });

  it("falls through to a SPECIFIC_ROLE project default carrying the admin role", async () => {
    expect(
      await admins(user(), [
        {
          id: 1,
          defaultAccessType: "SPECIFIC_ROLE",
          defaultRoleId: ADMIN_ROLE,
        },
        {
          id: 2,
          defaultAccessType: "SPECIFIC_ROLE",
          defaultRoleId: PLAIN_ROLE,
        },
        { id: 3, defaultAccessType: "NO_ACCESS" },
        { id: 4, defaultAccessType: "DEFAULT" },
      ])
    ).toEqual([1]);
  });

  it("never grants a NONE user through a role", async () => {
    expect(
      await admins(user({ access: "NONE", roleId: ADMIN_ROLE }), [
        {
          id: 1,
          userPerm: { accessType: "SPECIFIC_ROLE", roleId: ADMIN_ROLE },
        },
        { id: 2, defaultAccessType: "GLOBAL_ROLE" },
      ])
    ).toEqual([]);
  });

  it("keeps the sentinel system project off every list, whatever it carries", async () => {
    // Open default, the user's own admin row, and created by them: each
    // would qualify any other project.
    wire([
      {
        id: -1,
        createdBy: USER_ID,
        defaultAccessType: "GLOBAL_ROLE",
        userPerm: { accessType: "SPECIFIC_ROLE", roleId: ADMIN_ROLE },
        assigned: true,
      },
      { id: 2, defaultAccessType: "GLOBAL_ROLE" },
    ]);
    const { resolveProjectScopes } = await import("./authContext");
    expect(
      await resolveProjectScopes(
        user({ access: "PROJECTADMIN", roleId: ADMIN_ROLE })
      )
    ).toEqual({
      accessibleProjectIds: [2],
      adminProjectIds: [2],
      accessControlProjectIds: [],
      // They administer project 2, and a project administrator has Tags.
      createsTags: true,
    });
  });

  it("is returned on the auth context beside accessibleProjectIds", async () => {
    wire([
      { id: 1, createdBy: USER_ID },
      { id: 2, defaultAccessType: "DEFAULT" },
    ]);
    const { buildAuthContext } = await import("./authContext");
    const ctx = await buildAuthContext(user());
    expect(ctx.accessibleProjectIds).toEqual([1, 2]);
    expect(ctx.adminProjectIds).toEqual([1]);
  });

  describe("createsTags — who may create a tag", () => {
    async function createsTags(u: UserForAuth, cases: AdminCase[]) {
      wire(cases);
      const { resolveProjectScopes } = await import("./authContext");
      return (await resolveProjectScopes(u)).createsTags;
    }

    it("is true with Tags Add/Edit in one project, by any path to the role", async () => {
      for (const project of [
        { id: 1, userPerm: { accessType: "SPECIFIC_ROLE", roleId: TAG_ROLE } },
        {
          id: 1,
          groupPerms: [{ accessType: "SPECIFIC_ROLE", roleId: TAG_ROLE }],
        },
        { id: 1, defaultAccessType: "SPECIFIC_ROLE", defaultRoleId: TAG_ROLE },
      ] as AdminCase[]) {
        expect(await createsTags(user(), [project, { id: 2 }])).toBe(true);
      }
      // The global role counts where the project hands it out.
      expect(
        await createsTags(user({ roleId: TAG_ROLE }), [
          { id: 1, defaultAccessType: "GLOBAL_ROLE" },
        ])
      ).toBe(true);
    });

    it("is true for a project administrator, who has every area's Add/Edit", async () => {
      expect(await createsTags(user(), [{ id: 1, createdBy: USER_ID }])).toBe(
        true
      );
      expect(
        await createsTags(user({ roleId: ADMIN_ROLE }), [
          { id: 1, defaultAccessType: "GLOBAL_ROLE" },
        ])
      ).toBe(true);
    });

    it("is false without it anywhere, and for a global role no project hands out", async () => {
      expect(
        await createsTags(user(), [
          { id: 1, defaultAccessType: "GLOBAL_ROLE" },
          {
            id: 2,
            userPerm: { accessType: "SPECIFIC_ROLE", roleId: PLAIN_ROLE },
          },
        ])
      ).toBe(false);
      // TAG_ROLE globally, but the only project gives a plain role of its own.
      expect(
        await createsTags(user({ roleId: TAG_ROLE }), [
          {
            id: 1,
            userPerm: { accessType: "SPECIFIC_ROLE", roleId: PLAIN_ROLE },
          },
        ])
      ).toBe(false);
    });

    it("does not count a deleted project, a No Access row, or an account with access NONE", async () => {
      expect(
        await createsTags(user(), [
          {
            id: 1,
            isDeleted: true,
            userPerm: { accessType: "SPECIFIC_ROLE", roleId: TAG_ROLE },
          },
          {
            id: 2,
            defaultAccessType: "SPECIFIC_ROLE",
            defaultRoleId: TAG_ROLE,
            userPerm: { accessType: "NO_ACCESS" },
          },
        ])
      ).toBe(false);
      expect(
        await createsTags(user({ access: "NONE", roleId: TAG_ROLE }), [
          { id: 1, defaultAccessType: "GLOBAL_ROLE" },
        ])
      ).toBe(false);
    });

    it("is on the auth context as mayCreateTags", async () => {
      wire([
        { id: 1, userPerm: { accessType: "SPECIFIC_ROLE", roleId: TAG_ROLE } },
      ]);
      const { buildAuthContext } = await import("./authContext");
      expect((await buildAuthContext(user())).mayCreateTags).toBe(true);
    });
  });

  describe("resolveAreaAddEditProjectIds — every project with Add/Edit on an area", () => {
    async function projectsWith(u: UserForAuth, cases: AdminCase[]) {
      wire(cases);
      const { resolveAreaAddEditProjectIds } = await import("./authContext");
      const byArea = await resolveAreaAddEditProjectIds(u, ["Tags"] as never);
      return [...(byArea.get("Tags" as never) ?? [])].sort();
    }

    it("lists the projects where the effective role has it, and the ones the user administers", async () => {
      expect(
        await projectsWith(user(), [
          {
            id: 1,
            userPerm: { accessType: "SPECIFIC_ROLE", roleId: TAG_ROLE },
          },
          {
            id: 2,
            groupPerms: [{ accessType: "SPECIFIC_ROLE", roleId: TAG_ROLE }],
          },
          {
            id: 3,
            defaultAccessType: "SPECIFIC_ROLE",
            defaultRoleId: TAG_ROLE,
          },
          // A project administrator has every area's Add/Edit.
          { id: 4, createdBy: USER_ID },
          // Open to the user, with a role that lacks it.
          { id: 5, defaultAccessType: "GLOBAL_ROLE" },
          {
            id: 6,
            userPerm: { accessType: "SPECIFIC_ROLE", roleId: PLAIN_ROLE },
          },
        ])
      ).toEqual([1, 2, 3, 4]);
    });

    it("leaves out a deleted project, a No Access row and an account with access NONE", async () => {
      const cases: AdminCase[] = [
        {
          id: 1,
          isDeleted: true,
          userPerm: { accessType: "SPECIFIC_ROLE", roleId: TAG_ROLE },
        },
        {
          id: 2,
          defaultAccessType: "SPECIFIC_ROLE",
          defaultRoleId: TAG_ROLE,
          userPerm: { accessType: "NO_ACCESS" },
        },
      ];
      expect(await projectsWith(user(), cases)).toEqual([]);
      expect(
        await projectsWith(user({ access: "NONE", roleId: TAG_ROLE }), [
          { id: 3, defaultAccessType: "GLOBAL_ROLE" },
        ])
      ).toEqual([]);
    });

    it("asks the role permissions for the area it was given", async () => {
      await projectsWith(user(), [{ id: 1 }]);
      const where = mockRolePermFindMany.mock.calls.at(-1)?.[0]?.where;
      expect(where.area.in).toContain("Tags");
      expect(where.canAddEdit).toBe(true);
    });
  });

  describe("accessControlProjectIds — who may change a project's access", () => {
    it("lists a project where the effective role carries the permission, by each path", async () => {
      expect(
        await accessManaged(user(), [
          {
            id: 1,
            userPerm: { accessType: "SPECIFIC_ROLE", roleId: ACCESS_ROLE },
          },
          {
            id: 2,
            groupPerms: [{ accessType: "SPECIFIC_ROLE", roleId: ACCESS_ROLE }],
          },
          {
            id: 3,
            defaultAccessType: "SPECIFIC_ROLE",
            defaultRoleId: ACCESS_ROLE,
          },
          {
            id: 4,
            userPerm: { accessType: "SPECIFIC_ROLE", roleId: PLAIN_ROLE },
          },
        ])
      ).toEqual([1, 2, 3]);
    });

    it("follows the user's global role under GLOBAL_ROLE grants and defaults", async () => {
      const cases: AdminCase[] = [
        { id: 1, userPerm: { accessType: "GLOBAL_ROLE" } },
        { id: 2, groupPerms: [{ accessType: "GLOBAL_ROLE", roleId: null }] },
        { id: 3, defaultAccessType: "GLOBAL_ROLE" },
      ];
      expect(await accessManaged(user({ roleId: ACCESS_ROLE }), cases)).toEqual(
        [1, 2, 3]
      );
      expect(await accessManaged(user({ roleId: PLAIN_ROLE }), cases)).toEqual(
        []
      );
    });

    it("is one project's matter: the same user manages one project and not another", async () => {
      expect(
        await accessManaged(user(), [
          {
            id: 1,
            userPerm: { accessType: "SPECIFIC_ROLE", roleId: ACCESS_ROLE },
          },
          {
            id: 2,
            userPerm: { accessType: "SPECIFIC_ROLE", roleId: PLAIN_ROLE },
            groupPerms: [{ accessType: "SPECIFIC_ROLE", roleId: ACCESS_ROLE }],
          },
        ])
      ).toEqual([1]);
    });

    it("does not come with creating the project", async () => {
      const cases: AdminCase[] = [{ id: 1, createdBy: USER_ID }];
      expect(await admins(user(), cases)).toEqual([1]);
      expect(await accessManaged(user(), cases)).toEqual([]);
    });

    it("does not come with being the project's assigned system PROJECTADMIN", async () => {
      const cases: AdminCase[] = [{ id: 1, assigned: true }];
      const projectAdmin = user({ access: "PROJECTADMIN" });
      expect(await admins(projectAdmin, cases)).toEqual([1]);
      expect(await accessManaged(projectAdmin, cases)).toEqual([]);
    });

    it("does not come with Settings canAddEdit", async () => {
      const cases: AdminCase[] = [
        {
          id: 1,
          userPerm: { accessType: "SPECIFIC_ROLE", roleId: ADMIN_ROLE },
        },
      ];
      expect(await admins(user(), cases)).toEqual([1]);
      expect(await accessManaged(user(), cases)).toEqual([]);
    });

    it("is outranked by the user's own NO_ACCESS row", async () => {
      expect(
        await accessManaged(user({ roleId: ACCESS_ROLE }), [
          {
            id: 1,
            defaultAccessType: "GLOBAL_ROLE",
            userPerm: { accessType: "NO_ACCESS" },
          },
        ])
      ).toEqual([]);
    });

    it("never reaches a user whose system access is NONE", async () => {
      expect(
        await accessManaged(user({ access: "NONE", roleId: ACCESS_ROLE }), [
          {
            id: 1,
            userPerm: { accessType: "SPECIFIC_ROLE", roleId: ACCESS_ROLE },
          },
        ])
      ).toEqual([]);
    });

    it("leaves out a soft-deleted project, such as the sentinel system project", async () => {
      const cases: AdminCase[] = [
        { id: -1, isDeleted: true, defaultAccessType: "GLOBAL_ROLE" },
        { id: 2, defaultAccessType: "GLOBAL_ROLE" },
      ];
      expect(await accessManaged(user({ roleId: ACCESS_ROLE }), cases)).toEqual(
        [2]
      );
    });

    it("is not granted by a soft-deleted role", async () => {
      wire([
        {
          id: 1,
          userPerm: { accessType: "SPECIFIC_ROLE", roleId: ACCESS_ROLE },
        },
      ]);
      mockRolePermFindMany.mockResolvedValue([
        {
          roleId: ACCESS_ROLE,
          area: "ProjectAccessControl",
          role: { isDeleted: true },
        },
      ]);
      const { resolveProjectScopes } = await import("./authContext");
      expect(
        (await resolveProjectScopes(user())).accessControlProjectIds
      ).toEqual([]);
    });

    it("is granted when any of several group grants carries it", async () => {
      expect(
        await accessManaged(user(), [
          {
            id: 1,
            groupPerms: [
              { accessType: "SPECIFIC_ROLE", roleId: PLAIN_ROLE },
              { accessType: "SPECIFIC_ROLE", roleId: ACCESS_ROLE },
            ],
          },
        ])
      ).toEqual([1]);
    });

    it("sets managesProjectAccess on the auth context only when a project is listed", async () => {
      const { buildAuthContext } = await import("./authContext");
      wire([
        {
          id: 1,
          userPerm: { accessType: "SPECIFIC_ROLE", roleId: ACCESS_ROLE },
        },
      ]);
      const manager = await buildAuthContext(user());
      expect(manager.accessControlProjectIds).toEqual([1]);
      expect(manager.managesProjectAccess).toBe(true);

      wire([{ id: 1, createdBy: USER_ID }]);
      const creator = await buildAuthContext(user());
      expect(creator.accessControlProjectIds).toEqual([]);
      expect(creator.managesProjectAccess).toBe(false);
    });
  });
});

describe("resolveAccessibleProjectIds — Valkey cache", () => {
  function makeFakeValkey() {
    const store = new Map<string, string>();
    const ttls = new Map<string, number>();
    const globToRe = (p: string) =>
      new RegExp(
        "^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$"
      );
    return {
      store,
      ttls,
      redis: {
        get: vi.fn(async (k: string) => store.get(k) ?? null),
        mget: vi.fn(async (...ks: string[]) =>
          ks.map((k) => store.get(k) ?? null)
        ),
        set: vi.fn(async (k: string, v: string, _ex: string, ttl: number) => {
          store.set(k, v);
          ttls.set(k, ttl);
          return "OK";
        }),
        keys: vi.fn(async (pattern: string) =>
          [...store.keys()].filter((k) => globToRe(pattern).test(k))
        ),
        del: vi.fn(async (...ks: string[]) => {
          let n = 0;
          for (const k of ks) if (store.delete(k)) n++;
          return n;
        }),
      },
    };
  }

  // One project, created by the user, so the answer is unambiguously [1].
  function primeDb() {
    mockProjectsFindMany.mockResolvedValue([
      {
        id: 1,
        createdBy: "u1",
        defaultAccessType: "NO_ACCESS",
        defaultRoleId: null,
      },
    ]);
    mockUppFindMany.mockResolvedValue([]);
    mockGppFindMany.mockResolvedValue([]);
    mockAssignmentFindMany.mockResolvedValue([]);
    mockRolePermFindMany.mockResolvedValue([]);
  }

  async function withValkey(redis: unknown) {
    vi.resetModules();
    vi.doMock("./valkey", () => ({ default: redis }));
    return import("./authContext");
  }

  const viewer: UserForAuth = {
    id: "u1",
    access: "USER",
    roleId: 7,
    role: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    primeDb();
  });

  afterEach(() => {
    vi.doUnmock("./valkey");
  });

  it("serves the second call from cache without touching the database", async () => {
    const { redis } = makeFakeValkey();
    const mod = await withValkey(redis);

    expect(await mod.resolveAccessibleProjectIds(viewer)).toEqual([1]);
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(1);

    expect(await mod.resolveAccessibleProjectIds(viewer)).toEqual([1]);
    // Still 1: the four-query fan-out did not run again.
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(1);
    expect(mockGppFindMany).toHaveBeenCalledTimes(1);
  });

  it("expires the entry after 60s", async () => {
    const { redis, ttls } = makeFakeValkey();
    const mod = await withValkey(redis);

    await mod.resolveAccessibleProjectIds(viewer);

    expect([...ttls.values()]).toEqual([60]);
  });

  it("takes a role or access change into account immediately", async () => {
    const { redis } = makeFakeValkey();
    const mod = await withValkey(redis);

    await mod.resolveAccessibleProjectIds(viewer);
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(1);

    // roleId and access are part of the cache key, so these must NOT be served
    // the previous answer — a demoted user would otherwise keep their old
    // project list for up to a minute.
    await mod.resolveAccessibleProjectIds({ ...viewer, roleId: 9 });
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(2);

    await mod.resolveAccessibleProjectIds({
      ...viewer,
      access: "PROJECTADMIN",
    });
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(3);

    // An account set to NONE opens nothing at once: no cached list is served
    // and nothing is read for it.
    expect(
      await mod.resolveAccessibleProjectIds({ ...viewer, access: "NONE" })
    ).toEqual([]);
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(3);
  });

  it("falls through to the database when Valkey fails, rather than denying access", async () => {
    const boom = {
      get: vi.fn(async () => {
        throw new Error("valkey down");
      }),
      set: vi.fn(async () => {
        throw new Error("valkey down");
      }),
      keys: vi.fn(async () => []),
      del: vi.fn(async () => 0),
    };
    const mod = await withValkey(boom);

    // Fails OPEN: an empty list here would silently deny every project-scoped
    // read for the request.
    expect(await mod.resolveAccessibleProjectIds(viewer)).toEqual([1]);
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(1);
  });

  it("invalidateAccessibleProjectIds drops every entry for that user", async () => {
    const { redis, store } = makeFakeValkey();
    const mod = await withValkey(redis);

    await mod.resolveAccessibleProjectIds(viewer);
    await mod.resolveAccessibleProjectIds({ ...viewer, roleId: 9 });
    expect(store.size).toBe(2);

    await mod.invalidateAccessibleProjectIds("u1");
    expect(store.size).toBe(0);

    // And the next call recomputes.
    await mod.resolveAccessibleProjectIds(viewer);
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(3);
  });

  it("caches the collaborator scope on the same 60s clock, keyed by access and role", async () => {
    const { redis, store, ttls } = makeFakeValkey();
    const mod = await withValkey(redis);

    // First call: project-id resolution (4 queries) + scope inversion
    // (4 more) — the projects table is read once by each.
    expect(await mod.resolveCollaboratorScope(viewer)).toMatchObject({
      all: false,
      userIds: [],
      viaAdminAccess: true,
    });
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(2);

    // Second call: served from cache.
    await mod.resolveCollaboratorScope(viewer);
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(2);
    expect([...ttls.values()]).toEqual([60, 60]);

    // A role change lands on a different key and recomputes immediately.
    await mod.resolveCollaboratorScope({ ...viewer, roleId: 9 });
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(4);
    expect(
      [...store.keys()].filter((k) => k.startsWith("acl:collab:")).length
    ).toBe(2);
  });

  it("invalidateAccessibleProjectIds drops the collaborator scope too", async () => {
    const { redis, store } = makeFakeValkey();
    const mod = await withValkey(redis);

    await mod.resolveCollaboratorScope(viewer);
    expect(store.size).toBe(2); // acl:projectids:* + acl:collab:*

    await mod.invalidateAccessibleProjectIds("u1");
    expect(store.size).toBe(0);
  });

  it("buildAuthContext reads both scopes with one mget and threads the collab fields", async () => {
    const { redis } = makeFakeValkey();
    const mod = await withValkey(redis);

    const ctx = await mod.buildAuthContext(viewer);
    expect(ctx).toMatchObject({
      accessibleProjectIds: [1],
      collabUserIds: [],
      collabViaOpenDefault: false,
      collabViaGlobalRoleDefault: false,
      collabViaAdminAccess: true,
      collabOpenDefaultDenied: [],
      collabGlobalRoleDefaultDenied: [],
    });
    const dbCallsAfterFirst = mockProjectsFindMany.mock.calls.length;

    // Warm path: a single mget serves both scopes — no further db reads and
    // no per-key gets.
    (redis.get as ReturnType<typeof vi.fn>).mockClear();
    const again = await mod.buildAuthContext(viewer);
    expect(again.accessibleProjectIds).toEqual([1]);
    expect(again.collabViaAdminAccess).toBe(true);
    expect(mockProjectsFindMany).toHaveBeenCalledTimes(dbCallsAfterFirst);
    expect(redis.mget).toHaveBeenCalled();
    expect(redis.get).not.toHaveBeenCalled();
  });

  it("buildAuthContext survives a total cache outage", async () => {
    const boom = {
      get: vi.fn(async () => {
        throw new Error("valkey down");
      }),
      mget: vi.fn(async () => {
        throw new Error("valkey down");
      }),
      set: vi.fn(async () => {
        throw new Error("valkey down");
      }),
      keys: vi.fn(async () => []),
      del: vi.fn(async () => 0),
    };
    const mod = await withValkey(boom);

    const ctx = await mod.buildAuthContext(viewer);
    expect(ctx.accessibleProjectIds).toEqual([1]);
    expect(ctx.collabViaAdminAccess).toBe(true);
  });
});
