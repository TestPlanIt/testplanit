// Live-DB proof that deleting an issue integration and adding one again for
// the same tracker reconnects the records it left behind instead of
// duplicating them.
//
// Deleting an Integration row sets `integrationId` to NULL on its issues and
// milestones (onDelete: SetNull). A new integration has a new id, so the
// `[externalId, integrationId]` key every writer upserts on no longer finds
// those records. Each scenario below deletes the integration with the same
// hard delete the admin page issues, then writes the same tracker artifact
// through a second integration and checks that the ORIGINAL record came back:
//   - the sync import path (`upsertIssueFromExternal`)
//   - the linked-issue shell every non-sync server writer uses
//   - the project-scoped form the model API uses for browser upserts
//   - the background check queued when an integration is assigned
//   - the milestone import
// and that a different tracker issue with the same number is NOT taken for it.
// GitLab's two addresses of one issue (`/-/issues/N` and `/-/work_items/N`)
// count as the same issue on the import path and in the background check.
//
// Run (never against the default .env DATABASE_URL):
//   cd testplanit && DATABASE_URL=<scratch tpi_* URL> RUN_DB_INTEGRATION=1 \
//     pnpm exec vitest run __tests__/integration/issue-reconnect-after-integration-delete.integration.test.ts

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";

vi.mock("~/services/issueSearch", () => ({
  syncIssueToElasticsearch: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("~/services/milestoneSearch", () => ({
  syncMilestoneToElasticsearch: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("~/lib/valkey", () => ({
  default: null,
  createSubscriberClient: () => null,
}));

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const STAMP = `irc-${Date.now()}`;
const TRACKER = `https://${STAMP}.gitlab.example.com`;
const OTHER_TRACKER = `https://${STAMP}.other.example.com`;

function issueUrl(repo: string, number: number | string) {
  return `${TRACKER}/${STAMP}/${repo}/-/issues/${number}`;
}

/** The other address GitLab serves the same issue at. */
function workItemUrl(repo: string, number: number | string) {
  return `${TRACKER}/${STAMP}/${repo}/-/work_items/${number}`;
}

/** What a tracker that numbers issues per repository returns for an issue. */
function trackerIssue(
  repo: string,
  number: number,
  overrides: Record<string, unknown> = {}
) {
  return {
    id: `${STAMP}/${repo}#${number}`,
    key: `${STAMP}/${repo}#${number}`,
    title: `${STAMP} ${repo} ${number} from the tracker`,
    description: "tracker description",
    status: "opened",
    createdAt: new Date(),
    updatedAt: new Date(),
    customFields: {},
    labels: [],
    components: [],
    url: issueUrl(repo, number),
    ...overrides,
  };
}

describeIntegration(
  "reconnecting records after an integration is deleted and added again (live DB)",
  () => {
    let adminUserId: string;
    let projectAId: number;
    let projectBId: number;
    const integrationIds: number[] = [];

    async function createIntegration(label: string) {
      const integration = await db.integration.create({
        data: {
          name: `${STAMP}-${label}`,
          provider: "GITLAB",
          authType: "PERSONAL_ACCESS_TOKEN",
          status: "ACTIVE",
          credentials: { token: "test-token" },
          settings: { baseUrl: TRACKER },
        },
        select: { id: true },
      });
      integrationIds.push(integration.id);
      return integration.id;
    }

    /** The delete the admin page sends: a hard delete of the row. */
    async function deleteIntegration(id: number) {
      await db.integration.delete({ where: { id } });
    }

    async function syncService() {
      return (await import("~/lib/integrations/services/SyncService"))
        .syncService;
    }

    async function importIssue(
      integrationId: number,
      projectId: number,
      issueData: ReturnType<typeof trackerIssue>
    ) {
      return (await syncService()).upsertIssueFromExternal(
        db as any,
        integrationId,
        projectId,
        issueData as any,
        { createdById: adminUserId }
      );
    }

    /** A record written directly, as an earlier import left it. */
    async function createLeftover(
      issueData: ReturnType<typeof trackerIssue>,
      integrationId: number | null
    ) {
      return db.issue.create({
        data: {
          name: issueData.key,
          title: issueData.title,
          externalId: issueData.id,
          externalKey: issueData.key,
          externalUrl: issueData.url,
          integrationId,
          projectId: projectAId,
          createdById: adminUserId,
          projectMemberships: { create: { projectId: projectAId } },
        },
        select: { id: true },
      });
    }

    async function recordsFor(url: string) {
      return db.issue.findMany({
        where: { externalUrl: url },
        orderBy: { id: "asc" },
        select: {
          id: true,
          integrationId: true,
          externalId: true,
          title: true,
          projectId: true,
          isDeleted: true,
        },
      });
    }

    beforeAll(async () => {
      const [{ current_database: dbName }] = await db.$queryRaw<
        Array<{ current_database: string }>
      >`SELECT current_database()`;
      if (!dbName.startsWith("tpi_")) {
        throw new Error(
          `refusing to run against database "${dbName}" — this suite only runs against a tpi_* scratch database`
        );
      }

      const role = await db.roles.findFirst({
        where: { isDefault: true, isDeleted: false },
      });
      if (!role) throw new Error("Test prerequisite: no default role row");

      const admin = await db.user.create({
        data: {
          email: `${STAMP}-admin@example.com`,
          name: `Reconnect Admin ${STAMP}`,
          authMethod: "INTERNAL",
          access: "ADMIN",
          accessSource: "MANUAL",
          roleId: role.id,
          password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
        },
        select: { id: true },
      });
      adminUserId = admin.id;

      const [projectA, projectB] = await Promise.all(
        ["a", "b"].map((suffix) =>
          db.projects.create({
            data: {
              name: `${STAMP}-project-${suffix}`,
              createdBy: adminUserId,
            },
            select: { id: true },
          })
        )
      );
      projectAId = projectA.id;
      projectBId = projectB.id;
    });

    afterAll(async () => {
      vi.restoreAllMocks();
      await db.issue.deleteMany({
        where: {
          OR: [
            { externalUrl: { startsWith: TRACKER } },
            { externalUrl: { startsWith: OTHER_TRACKER } },
            { name: { startsWith: STAMP } },
          ],
        },
      });
      await db.integration.deleteMany({
        where: { id: { in: integrationIds } },
      });
      // Milestones and memberships cascade from the project rows.
      await db.projects.deleteMany({
        where: { id: { in: [projectAId, projectBId] } },
      });
      await db.user.delete({ where: { id: adminUserId } });
      await db.$disconnect();
    });

    it("re-importing through a new integration reconnects and updates the original record", async () => {
      const first = await createIntegration("import-1");
      const original = await importIssue(
        first,
        projectAId,
        trackerIssue("app", 12, { title: "as first imported" })
      );
      expect(original.created).toBe(true);

      await deleteIntegration(first);
      expect(await recordsFor(issueUrl("app", 12))).toEqual([
        expect.objectContaining({ id: original.id, integrationId: null }),
      ]);

      const second = await createIntegration("import-2");
      const again = await importIssue(
        second,
        projectAId,
        trackerIssue("app", 12, { title: "as the tracker has it now" })
      );

      expect(again).toMatchObject({ id: original.id, created: false });
      expect(await recordsFor(issueUrl("app", 12))).toEqual([
        expect.objectContaining({
          id: original.id,
          integrationId: second,
          externalId: `${STAMP}/app#12`,
          title: "as the tracker has it now",
          projectId: projectAId,
        }),
      ]);
    });

    it("re-importing a GitLab issue under its work item address reconnects the record stored under its issue address", async () => {
      const first = await createIntegration("work-item-1");
      const original = await importIssue(
        first,
        projectAId,
        trackerIssue("app", 13)
      );
      await deleteIntegration(first);

      const second = await createIntegration("work-item-2");
      const again = await importIssue(
        second,
        projectAId,
        trackerIssue("app", 13, {
          title: "after the GitLab upgrade",
          url: workItemUrl("app", 13),
        })
      );

      expect(again).toMatchObject({ id: original.id, created: false });
      expect(await recordsFor(issueUrl("app", 13))).toEqual([]);
      expect(await recordsFor(workItemUrl("app", 13))).toEqual([
        expect.objectContaining({
          id: original.id,
          integrationId: second,
          externalId: `${STAMP}/app#13`,
          title: "after the GitLab upgrade",
        }),
      ]);
    });

    it("reconnects a record stored under the bare number, and only for its own repository", async () => {
      const issue = trackerIssue("app", 14);
      const leftover = await createLeftover({ ...issue, id: "14" }, null);

      const integration = await createIntegration("bare-number");
      const other = await importIssue(
        integration,
        projectAId,
        trackerIssue("docs", 14)
      );
      const again = await importIssue(integration, projectAId, issue);

      expect(other.created).toBe(true);
      expect(other.id).not.toBe(leftover.id);
      expect(again).toMatchObject({ id: leftover.id, created: false });
      expect(await recordsFor(issueUrl("app", 14))).toEqual([
        expect.objectContaining({
          id: leftover.id,
          integrationId: integration,
          externalId: `${STAMP}/app#14`,
        }),
      ]);
    });

    it("does not take another repository's issue with the same number for it", async () => {
      const first = await createIntegration("number-1");
      const original = await importIssue(
        first,
        projectAId,
        trackerIssue("lib", 7)
      );
      await deleteIntegration(first);

      const second = await createIntegration("number-2");
      const other = await importIssue(
        second,
        projectAId,
        trackerIssue("docs", 7)
      );

      expect(other.created).toBe(true);
      expect(other.id).not.toBe(original.id);
      expect(await recordsFor(issueUrl("lib", 7))).toEqual([
        expect.objectContaining({ id: original.id, integrationId: null }),
      ]);
    });

    it("reconnects a record in the Trash only when none is in use", async () => {
      const first = await createIntegration("trash-1");
      const trashed = await importIssue(
        first,
        projectAId,
        trackerIssue("app", 30)
      );
      await db.issue.update({
        where: { id: trashed.id },
        data: { isDeleted: true },
      });
      await deleteIntegration(first);

      // A second leftover of the same tracker issue that is still in use.
      const inUse = await createLeftover(trackerIssue("app", 30), null);

      const third = await createIntegration("trash-3");
      const again = await importIssue(
        third,
        projectAId,
        trackerIssue("app", 30)
      );

      expect(again.id).toBe(inUse.id);
      expect(await recordsFor(issueUrl("app", 30))).toEqual([
        expect.objectContaining({
          id: trashed.id,
          integrationId: null,
          isDeleted: true,
        }),
        expect.objectContaining({ id: inUse.id, integrationId: third }),
      ]);
    });

    it("lets the tracker overwrite edits made to a requirement while it had no integration, but not a detached one", async () => {
      const first = await createIntegration("requirement-1");
      const synced = await importIssue(
        first,
        projectAId,
        trackerIssue("app", 40)
      );
      const detached = await importIssue(
        first,
        projectAId,
        trackerIssue("app", 41)
      );
      await db.issue.updateMany({
        where: { id: { in: [synced.id, detached.id] } },
        data: { isRequirement: true, requirementOverride: "FORCE_ON" },
      });
      await db.issue.update({
        where: { id: detached.id },
        data: { requirementDetachedAt: new Date() },
      });
      await deleteIntegration(first);
      await db.issue.updateMany({
        where: { id: { in: [synced.id, detached.id] } },
        data: { title: "edited locally" },
      });

      const second = await createIntegration("requirement-2");
      await importIssue(
        second,
        projectAId,
        trackerIssue("app", 40, { title: "tracker title" })
      );
      await importIssue(
        second,
        projectAId,
        trackerIssue("app", 41, { title: "tracker title" })
      );

      const rows = await db.issue.findMany({
        where: { id: { in: [synced.id, detached.id] } },
        select: { id: true, title: true, integrationId: true },
      });
      expect(rows.find((row) => row.id === synced.id)).toEqual({
        id: synced.id,
        title: "tracker title",
        integrationId: second,
      });
      expect(rows.find((row) => row.id === detached.id)).toEqual({
        id: detached.id,
        title: "edited locally",
        integrationId: second,
      });
    });

    it("reconnects through the linked-issue shell, under the id the new writer uses", async () => {
      const { upsertLinkedIssueShell } =
        await import("~/lib/services/linkedIssueUpsert");
      const first = await createIntegration("shell-1");
      const url = issueUrl("app", 50);
      // An older writer filed this record under its key, not its number.
      const original = await upsertLinkedIssueShell(db as any, {
        externalId: `${STAMP}/app#50`,
        integrationId: first,
        create: {
          name: `${STAMP}/app#50`,
          title: "linked from a result",
          externalId: `${STAMP}/app#50`,
          externalKey: `${STAMP}/app#50`,
          externalUrl: url,
          integrationId: first,
          projectId: projectAId,
          createdById: adminUserId,
        },
        update: {},
      });
      await deleteIntegration(first);

      const second = await createIntegration("shell-2");
      const again = await upsertLinkedIssueShell(db as any, {
        externalId: "50",
        integrationId: second,
        create: {
          name: `${STAMP}/app#50`,
          title: "linked again",
          externalId: "50",
          externalKey: `${STAMP}/app#50`,
          externalUrl: url,
          integrationId: second,
          projectId: projectAId,
          createdById: adminUserId,
        },
        update: { title: "linked again" },
      });

      expect(again.id).toBe(original.id);
      expect(await recordsFor(url)).toEqual([
        expect.objectContaining({
          id: original.id,
          integrationId: second,
          externalId: "50",
          title: "linked again",
        }),
      ]);
    });

    it("keeps a project-scoped reconnect inside the records that project can see", async () => {
      const { reconnectUnlinkedIssue } =
        await import("~/lib/services/linkedIssueUpsert");
      const first = await createIntegration("scope-1");
      const original = await importIssue(
        first,
        projectBId,
        trackerIssue("app", 60)
      );
      await deleteIntegration(first);
      const second = await createIntegration("scope-2");
      const args = {
        integrationId: second,
        externalId: "60",
        externalKey: `${STAMP}/app#60`,
        externalUrl: issueUrl("app", 60),
      };

      expect(
        await reconnectUnlinkedIssue(db as any, {
          ...args,
          projectId: projectAId,
        })
      ).toBeNull();
      expect(
        await reconnectUnlinkedIssue(db as any, {
          ...args,
          projectId: projectBId,
        })
      ).toBe(original.id);
    });

    describe("the check queued when an integration is assigned", () => {
      const UNREADABLE = 6;
      let secondIntegrationId: number;
      let matchIds: number[];
      let movedId: number;
      let duplicateOldId: number;
      let issueAddressId: number;
      let workItemAddressId: number;
      let otherTrackerIds: number[];
      let syncIssue: ReturnType<typeof vi.fn>;

      beforeAll(async () => {
        const first = await createIntegration("check-1");
        matchIds = [];
        for (const number of [70, 71]) {
          matchIds.push(
            (await importIssue(first, projectAId, trackerIssue("app", number)))
              .id
          );
        }
        // Renamed on the tracker since: it answers under another URL.
        movedId = (
          await importIssue(first, projectAId, trackerIssue("app", 72))
        ).id;
        duplicateOldId = (
          await importIssue(first, projectAId, trackerIssue("app", 73))
        ).id;
        // Stored under one of GitLab's two addresses of an issue; the
        // tracker answers under the other.
        issueAddressId = (
          await importIssue(first, projectAId, trackerIssue("app", 74))
        ).id;
        workItemAddressId = (
          await importIssue(
            first,
            projectAId,
            trackerIssue("app", 75, { url: workItemUrl("app", 75) })
          )
        ).id;
        await deleteIntegration(first);

        // Leftovers from some other tracker entirely.
        const unrelated = await db.integration.create({
          data: {
            name: `${STAMP}-check-unrelated`,
            provider: "REDMINE",
            authType: "API_KEY",
            status: "ACTIVE",
            credentials: {},
            settings: {},
          },
          select: { id: true },
        });
        integrationIds.push(unrelated.id);
        otherTrackerIds = [];
        for (let number = 1; number <= UNREADABLE; number++) {
          otherTrackerIds.push(
            (
              await importIssue(unrelated.id, projectAId, {
                ...trackerIssue("app", number),
                id: `${STAMP}-other-${number}`,
                key: `#${number}`,
                url: `${OTHER_TRACKER}/issues/${number}`,
              })
            ).id
          );
        }
        await deleteIntegration(unrelated.id);

        secondIntegrationId = await createIntegration("check-2");
        // The new integration already has its own record of #73: the
        // duplicate an import made before records were reconnected.
        await createLeftover(trackerIssue("app", 73), secondIntegrationId);

        syncIssue = vi.fn(async (ref: string) => {
          const match = /\/app#(\d+)$/.exec(ref);
          const number = match ? Number(match[1]) : NaN;
          if (number === 72) {
            return trackerIssue("app-renamed", 72);
          }
          if ([70, 71, 73].includes(number)) {
            return trackerIssue("app", number, { title: "refreshed" });
          }
          if (number === 74) {
            return trackerIssue("app", 74, {
              title: "refreshed",
              url: workItemUrl("app", 74),
            });
          }
          if (number === 75) {
            return trackerIssue("app", 75, { title: "refreshed" });
          }
          throw new Error("404 Not Found");
        });
        const { integrationManager } =
          await import("~/lib/integrations/IntegrationManager");
        vi.spyOn(integrationManager, "getAdapter").mockResolvedValue({
          getCapabilities: vi.fn().mockReturnValue({ syncIssue: true }),
          syncIssue,
        } as any);
      });

      it("counts the project's issues that have a tracker link and no integration", async () => {
        const count = await (
          await syncService()
        ).countUnlinkedIssues(projectAId, { dbClient: db as any });

        // Everything earlier scenarios left unlinked in project A is counted
        // too, so compare against the database rather than a literal.
        const expected = await db.issue.count({
          where: {
            integrationId: null,
            isDeleted: false,
            externalUrl: { not: null },
            OR: [{ externalId: { not: null } }, { externalKey: { not: null } }],
            projectVisibility: { some: { projectId: projectAId } },
          },
        });
        expect(count).toBe(expected);
        expect(count).toBeGreaterThanOrEqual(6 + UNREADABLE);
      });

      it("reconnects what the tracker returns under the same URL and nothing else", async () => {
        const { UNLINKED_HOST_MISS_LIMIT } =
          await import("~/lib/integrations/services/SyncService");
        const result = await (
          await syncService()
        ).performUnlinkedIssueReconnect(
          secondIntegrationId,
          projectAId,
          undefined,
          { dbClient: db as any }
        );

        expect(result.errors).toEqual([]);
        expect(result.reconnected).toBe(4);

        const rows = await db.issue.findMany({
          where: {
            id: {
              in: [
                ...matchIds,
                movedId,
                duplicateOldId,
                issueAddressId,
                workItemAddressId,
                ...otherTrackerIds,
              ],
            },
          },
          select: {
            id: true,
            integrationId: true,
            title: true,
            externalUrl: true,
          },
        });
        const byId = new Map(rows.map((row) => [row.id, row]));
        for (const id of matchIds) {
          expect(byId.get(id)).toMatchObject({
            id,
            integrationId: secondIntegrationId,
            title: "refreshed",
          });
        }
        // GitLab's other address of the same issue: reconnected, and the
        // record takes the address the tracker returns now.
        expect(byId.get(issueAddressId)).toEqual({
          id: issueAddressId,
          integrationId: secondIntegrationId,
          title: "refreshed",
          externalUrl: workItemUrl("app", 74),
        });
        expect(byId.get(workItemAddressId)).toEqual({
          id: workItemAddressId,
          integrationId: secondIntegrationId,
          title: "refreshed",
          externalUrl: issueUrl("app", 75),
        });
        // Answered under another URL: not the same issue as far as we know.
        expect(byId.get(movedId)?.integrationId).toBeNull();
        // The integration has its own record of #73: the older one is left.
        expect(byId.get(duplicateOldId)?.integrationId).toBeNull();
        for (const id of otherTrackerIds) {
          expect(byId.get(id)?.integrationId).toBeNull();
        }

        // The other tracker's host was given up on after the miss limit.
        const otherTrackerCalls = syncIssue.mock.calls.filter(([ref]) =>
          String(ref).includes(`${STAMP}-other-`)
        );
        expect(otherTrackerCalls).toHaveLength(UNLINKED_HOST_MISS_LIMIT);
        expect(result.skipped).toBeGreaterThanOrEqual(
          UNREADABLE - UNLINKED_HOST_MISS_LIMIT
        );
      });
    });

    describe("milestones", () => {
      const RELEASE_URL = `${TRACKER}/${STAMP}/app/-/milestones/3`;
      let releases: Array<Record<string, unknown>>;

      beforeAll(async () => {
        const { integrationManager } =
          await import("~/lib/integrations/IntegrationManager");
        vi.spyOn(integrationManager, "getAdapter").mockResolvedValue({
          getCapabilities: vi.fn().mockReturnValue({}),
          getExternalMilestones: vi.fn(
            async ({ kind }: { kind?: "RELEASE" | "ITERATION" }) => ({
              items: kind === "ITERATION" ? [] : releases,
              hasMore: false,
            })
          ),
        } as any);
      });

      async function importReleases(integrationId: number) {
        await db.projectIntegration.updateMany({
          where: { projectId: projectAId, isActive: true },
          data: { isActive: false },
        });
        const projectIntegration = await db.projectIntegration.create({
          data: {
            projectId: projectAId,
            integrationId,
            isActive: true,
            config: {},
          },
          select: { id: true },
        });
        await db.integrationProject.create({
          data: {
            projectIntegrationId: projectIntegration.id,
            externalProjectId: `${STAMP}/app`,
            externalProjectKey: `${STAMP}/app`,
            externalProjectName: `${STAMP} app`,
            isActive: true,
          },
        });
        const { milestoneSyncService } =
          await import("~/lib/integrations/services/MilestoneSyncService");
        return milestoneSyncService.performMilestoneImport(
          adminUserId,
          integrationId,
          projectAId,
          { kinds: ["RELEASE"] },
          adminUserId,
          { dbClient: db as any }
        );
      }

      async function milestones() {
        return db.milestones.findMany({
          where: { projectId: projectAId },
          orderBy: { id: "asc" },
          select: {
            id: true,
            name: true,
            externalId: true,
            integrationId: true,
          },
        });
      }

      it("re-importing a release through a new integration reconnects the project's milestone", async () => {
        releases = [
          {
            id: "3",
            kind: "RELEASE",
            name: `${STAMP} 1.0`,
            state: "ACTIVE",
            url: RELEASE_URL,
          },
          // A tracker that gives its milestones no URL.
          { id: "4", kind: "RELEASE", name: `${STAMP} 2.0`, state: "FUTURE" },
        ];
        const first = await createIntegration("milestone-1");
        const firstImport = await importReleases(first);
        expect(firstImport.errors).toEqual([]);
        expect(firstImport.imported).toBe(2);
        const before = await milestones();
        expect(before).toHaveLength(2);

        await deleteIntegration(first);
        expect((await milestones()).map((m) => m.integrationId)).toEqual([
          null,
          null,
        ]);

        const second = await createIntegration("milestone-2");
        releases = [
          { ...releases[0], name: `${STAMP} 1.0 renamed on the tracker` },
          releases[1],
        ];
        const secondImport = await importReleases(second);

        expect(secondImport.errors).toEqual([]);
        expect(secondImport).toMatchObject({ imported: 0, updated: 2 });
        expect(await milestones()).toEqual([
          {
            id: before[0].id,
            name: `${STAMP} 1.0 renamed on the tracker`,
            externalId: "3",
            integrationId: second,
          },
          {
            id: before[1].id,
            name: `${STAMP} 2.0`,
            externalId: "4",
            integrationId: second,
          },
        ]);
      });

      it("imports a release with the same id from another address as a new milestone", async () => {
        const [existing] = await milestones();
        const integrationId = existing.integrationId as number;
        await deleteIntegration(integrationId);

        const third = await createIntegration("milestone-3");
        releases = [
          {
            id: "3",
            kind: "RELEASE",
            name: `${STAMP} other repository 1.0`,
            state: "ACTIVE",
            url: `${TRACKER}/${STAMP}/other/-/milestones/3`,
          },
        ];
        const result = await importReleases(third);

        expect(result.errors).toEqual([]);
        expect(result.imported).toBe(1);
        const rows = await milestones();
        expect(rows).toHaveLength(3);
        expect(rows.find((row) => row.id === existing.id)?.integrationId).toBe(
          null
        );
      });
    });
  }
);
