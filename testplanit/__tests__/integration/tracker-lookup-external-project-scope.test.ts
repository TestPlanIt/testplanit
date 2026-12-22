// Which external projects a user may look up over an integration's own
// credentials, on a real database: the answer comes from the access rules
// (`projectId in auth().accessibleProjectIds`) and from the links each project
// keeps, so only a live run shows that the two meet as intended.
//
// Run via:
//   cd testplanit && RUN_DB_INTEGRATION=1 pnpm test tracker-lookup-external-project-scope --run

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reachableExternalProject } from "~/lib/integrations/externalProjectScope";
import { createRawDbClient } from "~/lib/rawDbClient";
import {
  externalProjectScope,
  linkedExternalProjectNames,
  trackerIssueReadScope,
} from "~/lib/services/projectAccess";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const TAG = `tles-${Date.now()}`;

interface Fixture {
  integrationId: number;
  unusedIntegrationId: number;
  mobileProjectId: number;
  backendProjectId: number;
  projectIds: number[];
  issueIds: number[];
  userIds: string[];
  member: string;
  outsider: string;
  noAccess: string;
  admin: string;
}

let fixture: Fixture | null = null;

async function setupFixture(): Promise<Fixture> {
  const userRole = await db.roles.findFirst({ where: { name: "user" } });
  if (!userRole) {
    throw new Error(
      "Dev DB missing seeded `user` role. Run `pnpm tsx db/seed.ts` first."
    );
  }

  const mkUser = async (label: string, access: "USER" | "ADMIN" | "NONE") =>
    (
      await db.user.create({
        data: {
          email: `${TAG}-${label}@example.test`,
          name: `${TAG} ${label}`,
          access,
          roleId: userRole.id,
        },
      })
    ).id;

  const owner = await mkUser("owner", "USER");
  const member = await mkUser("member", "USER");
  const outsider = await mkUser("outsider", "USER");
  const noAccess = await mkUser("noaccess", "NONE");
  const admin = await mkUser("admin", "ADMIN");

  const mkIntegration = async (label: string) =>
    (
      await db.integration.create({
        data: {
          name: `${TAG}-${label}`,
          provider: "JIRA",
          authType: "API_KEY",
          status: "ACTIVE",
          credentials: {},
        },
      })
    ).id;
  const integrationId = await mkIntegration("tracker");
  const unusedIntegrationId = await mkIntegration("unused");

  // Every project hides itself by default, so the member reaches a project
  // only through the grant given here.
  const mkProject = async (
    label: string,
    options: {
      memberCanOpen: boolean;
      isDeleted?: boolean;
      integrationActive?: boolean;
      config?: Record<string, string>;
      links?: Array<{ id: string; key: string; isActive?: boolean }>;
    }
  ) => {
    const project = await db.projects.create({
      data: {
        name: `${TAG}-${label}`,
        createdBy: owner,
        defaultAccessType: "NO_ACCESS",
        defaultRoleId: null,
        isDeleted: options.isDeleted ?? false,
      },
    });
    if (options.memberCanOpen) {
      await db.userProjectPermission.create({
        data: {
          userId: member,
          projectId: project.id,
          accessType: "GLOBAL_ROLE",
        },
      });
    }
    await db.projectIntegration.create({
      data: {
        projectId: project.id,
        integrationId,
        isActive: options.integrationActive ?? true,
        config: options.config,
        integrationProjects: {
          create: (options.links ?? []).map((link) => ({
            externalProjectId: link.id,
            externalProjectKey: link.key,
            externalProjectName: link.key,
            isActive: link.isActive ?? true,
          })),
        },
      },
    });
    return project.id;
  };

  const mobileProjectId = await mkProject("mobile", {
    memberCanOpen: true,
    links: [
      { id: "10001", key: "MOB" },
      { id: "acme/sdk", key: "sdk" },
      { id: "10009", key: "UNLINKED", isActive: false },
    ],
  });
  const backendProjectId = await mkProject("backend", {
    memberCanOpen: false,
    links: [{ id: "10002", key: "BACKEND" }],
  });
  const legacyProjectId = await mkProject("legacy", {
    memberCanOpen: true,
    config: { externalProjectKey: "LEGACY" },
  });
  const deletedProjectId = await mkProject("deleted", {
    memberCanOpen: true,
    isDeleted: true,
    links: [{ id: "10003", key: "TRASHED" }],
  });
  const switchedOffProjectId = await mkProject("switched-off", {
    memberCanOpen: true,
    integrationActive: false,
    links: [{ id: "10004", key: "SWITCHEDOFF" }],
  });

  // One issue TestPlanIt holds in a project the member can open, one in a
  // project they cannot.
  const mkIssue = async (key: string, projectId: number) =>
    (
      await db.issue.create({
        data: {
          name: `${TAG}-${key}`,
          title: `${TAG}-${key}`,
          createdById: owner,
          projectId,
          integrationId,
          externalId: `${TAG}-${key}`,
        },
        select: { id: true },
      })
    ).id;
  const issueIds = [
    await mkIssue("MOB-1", mobileProjectId),
    await mkIssue("BACKEND-1", backendProjectId),
  ];

  return {
    integrationId,
    unusedIntegrationId,
    mobileProjectId,
    backendProjectId,
    projectIds: [
      mobileProjectId,
      backendProjectId,
      legacyProjectId,
      deletedProjectId,
      switchedOffProjectId,
    ],
    issueIds,
    userIds: [owner, member, outsider, noAccess, admin],
    member,
    outsider,
    noAccess,
    admin,
  };
}

async function cleanupFixture(f: Fixture | null) {
  if (!f) return;
  await db.issue.deleteMany({ where: { id: { in: f.issueIds } } });
  await db.projects.deleteMany({ where: { id: { in: f.projectIds } } });
  await db.integration.deleteMany({
    where: { id: { in: [f.integrationId, f.unusedIntegrationId] } },
  });
  await db.user.deleteMany({ where: { id: { in: f.userIds } } });
}

beforeAll(async () => {
  if (!RUN_INTEGRATION || !HAS_DB_URL) return;
  fixture = await setupFixture();
}, 30_000);

afterAll(async () => {
  if (!RUN_INTEGRATION || !HAS_DB_URL) return;
  await cleanupFixture(fixture);
  await db.$disconnect();
}, 30_000);

describeIntegration("external projects a user may look up", () => {
  it("holds what the projects a member can open link, and nothing another project links", async () => {
    const scope = await externalProjectScope(
      { id: fixture!.member },
      fixture!.integrationId
    );

    expect(scope).not.toBeNull();
    expect(scope!.unrestricted).toBe(false);
    expect([...scope!.refs].sort()).toEqual(
      ["10001", "MOB", "acme/sdk", "sdk", "LEGACY"].sort()
    );
    // A repository named without its owner is asked for as the linked one.
    expect(reachableExternalProject(scope!, "sdk")).toBe("acme/sdk");
    expect(reachableExternalProject(scope!, "MOB")).toBe("MOB");
    expect(reachableExternalProject(scope!, "other/sdk")).toBeNull();
  });

  it("leaves out a link that was removed, a project in the trash, and a project that switched the integration off", async () => {
    const scope = await externalProjectScope(
      { id: fixture!.member },
      fixture!.integrationId
    );

    for (const ref of [
      "BACKEND",
      "10002",
      "UNLINKED",
      "10009",
      "TRASHED",
      "10003",
      "SWITCHEDOFF",
      "10004",
    ]) {
      expect(scope!.refs.has(ref), ref).toBe(false);
    }
  });

  it("falls back to the external project an older configuration names", async () => {
    const scope = await externalProjectScope(
      { id: fixture!.member },
      fixture!.integrationId
    );

    expect(scope!.defaultRef).toBe("LEGACY");
  });

  it("gives none to a user who can open no project that uses the integration", async () => {
    expect(
      await externalProjectScope(
        { id: fixture!.outsider },
        fixture!.integrationId
      )
    ).toBeNull();
    expect(
      await externalProjectScope(
        { id: fixture!.member },
        fixture!.unusedIntegrationId
      )
    ).toBeNull();
  });

  it("gives none to a user with no system access", async () => {
    expect(
      await externalProjectScope(
        { id: fixture!.noAccess },
        fixture!.integrationId
      )
    ).toBeNull();
  });

  it("does not restrict a system admin", async () => {
    const scope = await externalProjectScope(
      { id: fixture!.admin },
      fixture!.integrationId
    );

    expect(scope!.unrestricted).toBe(true);
  });
});

describeIntegration("external projects a project links", () => {
  const links = (projectId: number, refs: string[]) =>
    linkedExternalProjectNames(projectId, fixture!.integrationId, refs);

  it("takes an active link by key, by id, or by both", async () => {
    const projectId = fixture!.mobileProjectId;
    expect(await links(projectId, ["MOB"])).toEqual(["MOB"]);
    expect(await links(projectId, ["10001"])).toEqual(["10001"]);
    // A repository named without its owner comes back as the linked one.
    expect(await links(projectId, ["sdk", "acme/sdk"])).toEqual([
      "acme/sdk",
      "acme/sdk",
    ]);
  });

  it("refuses another project's link, a removed link, and a mix of linked and unlinked", async () => {
    const projectId = fixture!.mobileProjectId;
    expect(await links(projectId, ["BACKEND"])).toBeNull();
    expect(await links(projectId, ["UNLINKED"])).toBeNull();
    expect(await links(projectId, ["sdk", "acme/other"])).toBeNull();
  });

  it("keeps each project to its own links", async () => {
    expect(await links(fixture!.backendProjectId, ["BACKEND"])).toEqual([
      "BACKEND",
    ]);
    expect(await links(fixture!.backendProjectId, ["MOB"])).toBeNull();
  });
});

// The Issue access rules share a tracker issue TestPlanIt holds with every
// signed-in user, whichever project imported it. The linked external projects
// only limit issues TestPlanIt does not hold.
describeIntegration("how far a user reads one issue by its key", () => {
  const scopeFor = (userId: string, key: string) =>
    trackerIssueReadScope(
      { id: userId },
      fixture!.integrationId,
      `${TAG}-${key}`
    );

  it.each(["MOB-1", "BACKEND-1"])(
    "does not restrict an issue TestPlanIt holds (%s), whichever project holds it",
    async (key) => {
      expect((await scopeFor(fixture!.member, key))!.unrestricted).toBe(true);
      expect((await scopeFor(fixture!.outsider, key))!.unrestricted).toBe(true);
    }
  );

  it("holds an issue TestPlanIt does not hold to the linked external projects", async () => {
    const scope = await scopeFor(fixture!.member, "MOB-404");

    expect(scope!.unrestricted).toBe(false);
    expect([...scope!.refs].sort()).toEqual(
      ["10001", "MOB", "acme/sdk", "sdk", "LEGACY"].sort()
    );
  });

  it("gives none, for an issue TestPlanIt does not hold, to a user who can open no project that uses the integration", async () => {
    expect(await scopeFor(fixture!.outsider, "MOB-404")).toBeNull();
  });

  it("gives none to a user with no system access, held or not", async () => {
    expect(await scopeFor(fixture!.noAccess, "MOB-1")).toBeNull();
    expect(await scopeFor(fixture!.noAccess, "MOB-404")).toBeNull();
  });

  it("does not restrict a system admin", async () => {
    const scope = await scopeFor(fixture!.admin, "MOB-404");

    expect(scope!.unrestricted).toBe(true);
  });
});
