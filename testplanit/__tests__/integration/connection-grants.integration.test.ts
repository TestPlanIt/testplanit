// Live-DB proof of the administrator's grant list for connections: saving a
// narrower list switches off the links it no longer covers and keeps what was
// stored, and the default external project moves to a link that stays.
//
// Run via (scratch DB only):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/connection-grants.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  runWithModelApiWriteGate,
  type ModelApiWriteGate,
} from "~/lib/modelApiWriteGate";
import { createRawDbClient } from "~/lib/rawDbClient";
import {
  codeRepositoryGranted,
  ensureCodeRepositoryGrant,
  ensureIntegrationGrant,
  integrationGrantScope,
  previewCodeRepositoryGrants,
  previewIntegrationGrants,
  saveCodeRepositoryGrants,
  saveIntegrationGrants,
} from "~/lib/services/connectionGrants";

import { getAuthDb } from "~/lib/zenstack";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const STAMP = `cg-${Date.now()}`;

describeIntegration("Connection grants (live DB)", () => {
  let adminId: string;
  /** Not a system administrator; manages the projects created as theirs. */
  let managerId: string;
  const projectIds: number[] = [];
  const integrationIds: number[] = [];
  const repositoryIds: number[] = [];
  let seq = 0;

  const name = (label: string) => `${STAMP}-${label}-${++seq}`;

  const project = async (label: string, createdBy = adminId) => {
    const { id } = await db.projects.create({
      data: { name: name(label), createdBy },
      select: { id: true },
    });
    projectIds.push(id);
    return id;
  };

  const integration = async () => {
    const { id } = await db.integration.create({
      data: {
        name: name("gitlab"),
        provider: "GITLAB",
        authType: "API_KEY",
        status: "ACTIVE",
        credentials: {},
      },
      select: { id: true },
    });
    integrationIds.push(id);
    return id;
  };

  /** A project linked to the integration, with its external projects linked. */
  const link = async (
    integrationId: number,
    projectId: number,
    externalProjects: string[]
  ) => {
    const { id } = await db.projectIntegration.create({
      data: { projectId, integrationId, isActive: true, config: {} },
      select: { id: true },
    });
    const mappings: Record<string, string> = {};
    for (const [index, path] of externalProjects.entries()) {
      const row = await db.integrationProject.create({
        data: {
          projectIntegrationId: id,
          externalProjectId: path,
          externalProjectKey: path,
          externalProjectName: path,
          isActive: true,
          isDefault: index === 0,
        },
        select: { id: true },
      });
      mappings[path] = row.id;
    }
    await db.webhookConfig.create({
      data: {
        projectId,
        adapterType: "GITLAB",
        direction: "INBOUND",
        token: name("token"),
        secret: "s",
      },
    });
    return { id, mappings };
  };

  const linkState = async (projectIntegrationId: string) => {
    const row = await db.projectIntegration.findUniqueOrThrow({
      where: { id: projectIntegrationId },
      select: {
        isActive: true,
        projectId: true,
        integrationProjects: {
          orderBy: { externalProjectKey: "asc" },
          select: {
            externalProjectKey: true,
            isActive: true,
            isDefault: true,
          },
        },
      },
    });
    const inboundWebhooks = await db.webhookConfig.count({
      where: { projectId: row.projectId, direction: "INBOUND" },
    });
    return {
      isActive: row.isActive,
      inboundWebhooks,
      external: row.integrationProjects.map(
        (m) =>
          `${m.externalProjectKey}:${m.isActive ? "on" : "off"}${m.isDefault ? ":default" : ""}`
      ),
    };
  };

  type PolicyDb = Awaited<ReturnType<typeof getAuthDb>>;

  /**
   * Runs `write` as the user through the policy client, inside the frame the
   * model API route opens around its handler.
   */
  const throughModelApi = async (
    userId: string,
    write: (client: PolicyDb) => Promise<unknown>
  ) => {
    const user = await db.user.findUniqueOrThrow({
      where: { id: userId },
      include: { role: { include: { rolePermissions: true } } },
    });
    const gate: ModelApiWriteGate = {
      actorUserId: user.id,
      actorAccess: user.access,
      canCloseByProject: new Map(),
      resolvedCreateStates: new Set(),
    };
    const client = await getAuthDb(user);
    let error: unknown = null;
    try {
      await runWithModelApiWriteGate(gate, async () => {
        await write(client);
      });
    } catch (err) {
      error = err;
    }
    return { refused: error !== null, rejection: gate.rejection };
  };

  const notGranted = (message: RegExp) => ({
    refused: true,
    rejection: {
      code: "CONNECTION_NOT_GRANTED",
      message: expect.stringMatching(message),
    },
  });

  const save = (
    integrationId: number,
    input: Parameters<typeof saveIntegrationGrants>[2]
  ) => db.$transaction((tx) => saveIntegrationGrants(tx, integrationId, input));

  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (dbName !== "tpi_test" && !dbName.startsWith("tpi_")) {
      throw new Error(
        `refusing to run against database "${dbName}" — this suite hard-deletes fixtures and only runs against a tpi_* database`
      );
    }
    const role = await db.roles.findFirst({
      where: { isDefault: true, isDeleted: false },
      select: { id: true },
    });
    if (!role) throw new Error("Test prerequisite: a default role");
    const user = async (label: string, access: "ADMIN" | "USER") =>
      (
        await db.user.create({
          data: {
            email: `${STAMP}-${label}@example.com`,
            name: `Connection Grants ${label} ${STAMP}`,
            authMethod: "INTERNAL",
            access,
            accessSource: "MANUAL",
            roleId: role.id,
            password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
          },
          select: { id: true },
        })
      ).id;
    adminId = await user("admin", "ADMIN");
    managerId = await user("manager", "USER");
  });

  afterAll(async () => {
    await db.executionTarget.deleteMany({
      where: { projectId: { in: projectIds } },
    });
    await db.projects.deleteMany({ where: { id: { in: projectIds } } });
    await db.integration.deleteMany({ where: { id: { in: integrationIds } } });
    await db.codeRepository.deleteMany({
      where: { id: { in: repositoryIds } },
    });
    await db.user.deleteMany({ where: { id: { in: [adminId, managerId] } } });
    await db.$disconnect();
  });

  it("an integration open to every project grants every external project", async () => {
    const integrationId = await integration();
    const projectId = await project("any");

    expect(await integrationGrantScope(db, integrationId, projectId)).toEqual({
      granted: true,
      externalProjects: [],
    });
  });

  it("limiting an integration switches off the projects left off the list and keeps what they stored", async () => {
    const integrationId = await integration();
    const kept = await project("kept");
    const dropped = await project("dropped");
    const keptLink = await link(integrationId, kept, ["mobile/app"]);
    const droppedLink = await link(integrationId, dropped, ["backend/server"]);
    const input = {
      limitToProjects: true,
      grants: [{ projectId: kept, externalProjects: [] }],
    };

    // The preview names what would be switched off.
    expect(await previewIntegrationGrants(db, integrationId, input)).toEqual({
      projectLinks: [
        { projectId: dropped, projectName: expect.stringContaining("dropped") },
      ],
      externalProjectLinks: [],
    });
    // The preview wrote nothing.
    expect((await linkState(droppedLink.id)).isActive).toBe(true);

    expect(await save(integrationId, input)).toEqual({
      projectLinks: 1,
      externalProjectLinks: 0,
    });

    expect(await linkState(keptLink.id)).toEqual({
      isActive: true,
      inboundWebhooks: 1,
      external: ["mobile/app:on:default"],
    });
    // Switched off, not removed: the link and its external project stay
    // stored. The inbound webhook, bound to this provider, is gone.
    expect(await linkState(droppedLink.id)).toEqual({
      isActive: false,
      inboundWebhooks: 0,
      external: ["backend/server:on:default"],
    });
    expect(await integrationGrantScope(db, integrationId, kept)).toEqual({
      granted: true,
      externalProjects: [],
    });
    expect(await integrationGrantScope(db, integrationId, dropped)).toEqual({
      granted: false,
    });
  });

  it("narrowing a project's external projects switches off the ones outside and moves the default", async () => {
    const integrationId = await integration();
    const projectId = await project("mobile-qa");
    // The default is the one that will fall outside the pattern.
    const linked = await link(integrationId, projectId, [
      "backend/server",
      "mobile/app",
      "mobile/sdk",
    ]);

    const narrowed = {
      limitToProjects: true,
      grants: [{ projectId, externalProjects: [" mobile/* ", "MOBILE/*"] }],
    };
    expect(await previewIntegrationGrants(db, integrationId, narrowed)).toEqual(
      {
        projectLinks: [],
        externalProjectLinks: [
          {
            projectId,
            projectName: expect.stringContaining("mobile-qa"),
            externalProjectName: "backend/server",
          },
        ],
      }
    );
    expect(await save(integrationId, narrowed)).toEqual({
      projectLinks: 0,
      externalProjectLinks: 1,
    });

    expect(await linkState(linked.id)).toEqual({
      isActive: true,
      inboundWebhooks: 1,
      external: [
        "backend/server:off",
        "mobile/app:on:default",
        "mobile/sdk:on",
      ],
    });
    expect(await integrationGrantScope(db, integrationId, projectId)).toEqual({
      granted: true,
      externalProjects: ["mobile/*"],
    });
  });

  it("switches the project's integration off when no linked external project is left", async () => {
    const integrationId = await integration();
    const projectId = await project("only-backend");
    const linked = await link(integrationId, projectId, ["backend/server"]);

    const narrowed = {
      limitToProjects: true,
      grants: [{ projectId, externalProjects: ["mobile/*"] }],
    };
    // The preview says the project loses the integration as well: nothing it
    // links is covered any more.
    expect(await previewIntegrationGrants(db, integrationId, narrowed)).toEqual(
      {
        projectLinks: [
          { projectId, projectName: expect.stringContaining("only-backend") },
        ],
        externalProjectLinks: [
          {
            projectId,
            projectName: expect.stringContaining("only-backend"),
            externalProjectName: "backend/server",
          },
        ],
      }
    );
    expect(await save(integrationId, narrowed)).toEqual({
      projectLinks: 0,
      externalProjectLinks: 1,
    });

    expect(await linkState(linked.id)).toEqual({
      isActive: false,
      inboundWebhooks: 0,
      external: ["backend/server:off"],
    });
  });

  it("opening an integration to every project again drops its list and switches nothing off", async () => {
    const integrationId = await integration();
    const projectId = await project("reopened");
    const other = await project("other");
    const linked = await link(integrationId, projectId, ["mobile/app"]);
    await save(integrationId, {
      limitToProjects: true,
      grants: [{ projectId, externalProjects: ["mobile/*"] }],
    });

    expect(
      await save(integrationId, { limitToProjects: false, grants: [] })
    ).toEqual({ projectLinks: 0, externalProjectLinks: 0 });

    expect((await linkState(linked.id)).isActive).toBe(true);
    expect(await db.integrationGrant.count({ where: { integrationId } })).toBe(
      0
    );
    expect(await integrationGrantScope(db, integrationId, other)).toEqual({
      granted: true,
      externalProjects: [],
    });
  });

  it("an administrator's own link adds the project to a limited integration's list", async () => {
    const integrationId = await integration();
    const first = await project("first");
    const second = await project("second");
    await save(integrationId, {
      limitToProjects: true,
      grants: [{ projectId: first, externalProjects: ["mobile/*"] }],
    });

    await db.$transaction(async (tx) => {
      await ensureIntegrationGrant(tx, integrationId, second);
      // A project already on the list keeps its external projects.
      await ensureIntegrationGrant(tx, integrationId, first);
    });

    expect(await integrationGrantScope(db, integrationId, second)).toEqual({
      granted: true,
      externalProjects: [],
    });
    expect(await integrationGrantScope(db, integrationId, first)).toEqual({
      granted: true,
      externalProjects: ["mobile/*"],
    });
  });

  it("limits a code repository connection to its list and switches off execution targets outside it", async () => {
    const repositoryId = (
      await db.codeRepository.create({
        data: { name: name("repo"), provider: "GITHUB", credentials: {} },
        select: { id: true },
      })
    ).id;
    repositoryIds.push(repositoryId);
    const kept = await project("repo-kept");
    const dropped = await project("repo-dropped");
    for (const projectId of [kept, dropped]) {
      await db.projectCodeRepositoryConfig.create({
        data: { projectId, repositoryId, purpose: "IMPACT", pathPatterns: [] },
      });
    }
    const target = async (projectId: number) =>
      (
        await db.executionTarget.create({
          data: {
            projectId,
            name: name("target"),
            provider: "GITHUB_ACTIONS",
            codeRepositoryId: repositoryId,
            createdById: adminId,
          },
          select: { id: true },
        })
      ).id;
    const keptTarget = await target(kept);
    const droppedTarget = await target(dropped);
    const input = { limitToProjects: true, projectIds: [kept, kept] };

    expect(await codeRepositoryGranted(db, repositoryId, dropped)).toBe(true);
    expect(await previewCodeRepositoryGrants(db, repositoryId, input)).toEqual({
      projectConfigs: [
        {
          projectId: dropped,
          projectName: expect.stringContaining("repo-dropped"),
          purpose: "IMPACT",
        },
      ],
      executionTargets: [
        {
          id: droppedTarget,
          projectId: dropped,
          projectName: expect.stringContaining("repo-dropped"),
          name: expect.stringContaining("target"),
        },
      ],
    });

    expect(
      await db.$transaction((tx) =>
        saveCodeRepositoryGrants(tx, repositoryId, input)
      )
    ).toEqual({ projectConfigs: 1, executionTargets: 1 });

    expect(await codeRepositoryGranted(db, repositoryId, kept)).toBe(true);
    expect(await codeRepositoryGranted(db, repositoryId, dropped)).toBe(false);
    // The configuration stays stored; only its use is refused.
    expect(
      await db.projectCodeRepositoryConfig.count({ where: { repositoryId } })
    ).toBe(2);
    const enabled = async (id: number) =>
      (
        await db.executionTarget.findUniqueOrThrow({
          where: { id },
          select: { isEnabled: true },
        })
      ).isEnabled;
    expect(await enabled(keptTarget)).toBe(true);
    expect(await enabled(droppedTarget)).toBe(false);

    await db.$transaction((tx) =>
      ensureCodeRepositoryGrant(tx, repositoryId, dropped)
    );
    expect(await codeRepositoryGranted(db, repositoryId, dropped)).toBe(true);
  });

  describe("a project's own links, written through the model API", () => {
    const externalProject = (projectIntegrationId: string, path: string) => ({
      projectIntegrationId,
      externalProjectId: path,
      externalProjectKey: path,
      externalProjectName: path,
      isActive: true,
    });

    it("lets a project link an integration that is open to every project", async () => {
      const integrationId = await integration();
      const projectId = await project("open", managerId);

      const outcome = await throughModelApi(managerId, (client) =>
        client.projectIntegration.create({
          data: { projectId, integrationId, isActive: true, config: {} },
        })
      );

      expect(outcome).toEqual({ refused: false, rejection: undefined });
    });

    it("refuses a project that is not on a limited integration's list", async () => {
      const integrationId = await integration();
      const projectId = await project("outside", managerId);
      await save(integrationId, { limitToProjects: true, grants: [] });

      const outcome = await throughModelApi(managerId, (client) =>
        client.projectIntegration.create({
          data: { projectId, integrationId, isActive: true, config: {} },
        })
      );

      expect(outcome).toEqual(notGranted(/issue integration is not available/));
      expect(
        await db.projectIntegration.count({
          where: { projectId, integrationId },
        })
      ).toBe(0);
    });

    it("refuses switching a link back on after its project left the list, and leaves a switched-off link editable", async () => {
      const integrationId = await integration();
      const projectId = await project("left", managerId);
      const linked = await link(integrationId, projectId, ["mobile/app"]);
      await save(integrationId, { limitToProjects: true, grants: [] });

      const back = await throughModelApi(managerId, (client) =>
        client.projectIntegration.update({
          where: { id: linked.id },
          data: { isActive: true },
        })
      );
      const edit = await throughModelApi(managerId, (client) =>
        client.projectIntegration.update({
          where: { id: linked.id },
          data: { config: { note: "kept" } },
        })
      );

      expect(back).toEqual(notGranted(/issue integration is not available/));
      expect(edit.refused).toBe(false);
      expect((await linkState(linked.id)).isActive).toBe(false);
    });

    it("holds linked external projects to the grant's list, in a nested write too", async () => {
      const integrationId = await integration();
      const projectId = await project("mobile", managerId);
      await save(integrationId, {
        limitToProjects: true,
        grants: [{ projectId, externalProjects: ["mobile/*"] }],
      });
      const linked = await db.projectIntegration.create({
        data: { projectId, integrationId, isActive: true, config: {} },
        select: { id: true },
      });

      const inside = await throughModelApi(managerId, (client) =>
        client.integrationProject.create({
          data: {
            ...externalProject(linked.id, "mobile/app"),
            isDefault: true,
          },
        })
      );
      const outside = await throughModelApi(managerId, (client) =>
        client.integrationProject.create({
          data: externalProject(linked.id, "backend/server"),
        })
      );
      const nested = await throughModelApi(managerId, (client) =>
        client.projectIntegration.update({
          where: { id: linked.id },
          data: {
            integrationProjects: {
              create: {
                externalProjectId: "backend/api",
                externalProjectKey: "backend/api",
                externalProjectName: "backend/api",
                isActive: true,
              },
            },
          },
        })
      );

      expect(inside.refused).toBe(false);
      expect(outside).toEqual(notGranted(/external project is not available/));
      expect(nested).toEqual(notGranted(/external project is not available/));
      expect((await linkState(linked.id)).external).toEqual([
        "mobile/app:on:default",
      ]);
    });

    it("holds a project's code repository configuration to a limited connection's list", async () => {
      const repositoryId = (
        await db.codeRepository.create({
          data: { name: name("repo"), provider: "GITHUB", credentials: {} },
          select: { id: true },
        })
      ).id;
      repositoryIds.push(repositoryId);
      const granted = await project("repo-granted", managerId);
      const outside = await project("repo-outside", managerId);
      await db.$transaction((tx) =>
        saveCodeRepositoryGrants(tx, repositoryId, {
          limitToProjects: true,
          projectIds: [granted],
        })
      );
      const config = (projectId: number) => (client: PolicyDb) =>
        client.projectCodeRepositoryConfig.create({
          data: {
            projectId,
            repositoryId,
            purpose: "QUICKSCRIPT",
            pathPatterns: [],
          },
        });

      expect((await throughModelApi(managerId, config(granted))).refused).toBe(
        false
      );
      expect(await throughModelApi(managerId, config(outside))).toEqual(
        notGranted(/code repository connection is not available/)
      );
      expect(
        await db.projectCodeRepositoryConfig.count({
          where: { repositoryId, projectId: outside },
        })
      ).toBe(0);
    });

    it("puts the project on the list when a system administrator links a limited integration", async () => {
      const integrationId = await integration();
      const projectId = await project("admin-linked");
      await save(integrationId, { limitToProjects: true, grants: [] });

      const outcome = await throughModelApi(adminId, (client) =>
        client.projectIntegration.create({
          data: { projectId, integrationId, isActive: true, config: {} },
        })
      );

      expect(outcome.refused).toBe(false);
      expect(await integrationGrantScope(db, integrationId, projectId)).toEqual(
        { granted: true, externalProjects: [] }
      );
    });

    it("leaves an integration that is open to every project without a list when an administrator links it", async () => {
      const integrationId = await integration();
      const projectId = await project("admin-open");

      await throughModelApi(adminId, (client) =>
        client.projectIntegration.create({
          data: { projectId, integrationId, isActive: true, config: {} },
        })
      );

      expect(
        await db.integrationGrant.count({ where: { integrationId } })
      ).toBe(0);
    });

    it("holds a system administrator to the external projects a grant names", async () => {
      const integrationId = await integration();
      const projectId = await project("admin-mobile");
      await save(integrationId, {
        limitToProjects: true,
        grants: [{ projectId, externalProjects: ["mobile/*"] }],
      });
      const linked = await db.projectIntegration.create({
        data: { projectId, integrationId, isActive: true, config: {} },
        select: { id: true },
      });

      const outside = await throughModelApi(adminId, (client) =>
        client.integrationProject.create({
          data: externalProject(linked.id, "backend/server"),
        })
      );

      expect(outside).toEqual(notGranted(/external project is not available/));
      // The grant's own list is unchanged.
      expect(await integrationGrantScope(db, integrationId, projectId)).toEqual(
        { granted: true, externalProjects: ["mobile/*"] }
      );
    });

    it("puts the project on the list when a system administrator connects a limited repository", async () => {
      const repositoryId = (
        await db.codeRepository.create({
          data: { name: name("repo"), provider: "GITHUB", credentials: {} },
          select: { id: true },
        })
      ).id;
      repositoryIds.push(repositoryId);
      const projectId = await project("admin-repo");
      await db.$transaction((tx) =>
        saveCodeRepositoryGrants(tx, repositoryId, {
          limitToProjects: true,
          projectIds: [],
        })
      );
      expect(await codeRepositoryGranted(db, repositoryId, projectId)).toBe(
        false
      );

      const outcome = await throughModelApi(adminId, (client) =>
        client.projectCodeRepositoryConfig.create({
          data: {
            projectId,
            repositoryId,
            purpose: "IMPACT",
            pathPatterns: [],
          },
        })
      );

      expect(outcome.refused).toBe(false);
      expect(await codeRepositoryGranted(db, repositoryId, projectId)).toBe(
        true
      );
    });
  });
});
