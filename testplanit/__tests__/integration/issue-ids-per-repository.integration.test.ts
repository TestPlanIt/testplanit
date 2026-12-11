// Live-DB proof that GitHub, GitLab and Gitea issues are stored per
// repository.
//
// These trackers number issues inside each repository, and one integration
// serves many repositories. An issue is stored under
// `<repository path>#<number>` (path in lower case), so issue 7 of two
// repositories is two records. The scenarios below run what the real adapters
// return for an issue through the import and refresh paths, and run the
// migration that rewrites the rows stored before, on rows in every shape the
// earlier writers left.
//
// Run (never against the default .env DATABASE_URL):
//   cd testplanit && DATABASE_URL=<scratch tpi_* URL> RUN_DB_INTEGRATION=1 \
//     pnpm exec vitest run __tests__/integration/issue-ids-per-repository.integration.test.ts

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { GiteaAdapter } from "~/lib/integrations/adapters/GiteaAdapter";
import { GitHubAdapter } from "~/lib/integrations/adapters/GitHubAdapter";
import { GitLabAdapter } from "~/lib/integrations/adapters/GitLabAdapter";
import { createRawDbClient } from "~/lib/rawDbClient";

vi.mock("~/services/issueSearch", () => ({
  syncIssueToElasticsearch: vi.fn().mockResolvedValue(undefined),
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
const STAMP = `ipr-${Date.now()}`;
const HOST = `https://${STAMP}.tracker.example.com`;
const MIGRATION = path.join(
  process.cwd(),
  "migrations/20261211200000_issue_external_id_per_repository/migration.sql"
);

type Provider = "GITHUB" | "GITLAB" | "GITEA";

const NOW = "2026-12-11T10:00:00Z";

/** The issue each tracker's API returns, mapped by its real adapter. */
function trackerIssue(
  provider: Provider,
  repository: string,
  number: number,
  title = `${repository} ${number}`
) {
  if (provider === "GITLAB") {
    const adapter = new GitLabAdapter({ provider, baseUrl: HOST }) as any;
    return adapter.mapGitLabIssue(
      {
        iid: number,
        title,
        state: "opened",
        labels: [],
        references: { full: `${repository}#${number}` },
        web_url: `${HOST}/${repository}/-/issues/${number}`,
        created_at: NOW,
        updated_at: NOW,
      },
      repository
    );
  }
  if (provider === "GITEA") {
    const [owner, repo] = repository.split("/");
    const adapter = new GiteaAdapter({ provider, baseUrl: HOST }) as any;
    return adapter.mapGiteaIssue(
      {
        number,
        title,
        state: "open",
        labels: [],
        repository: { full_name: repository },
        html_url: `${HOST}/${repository}/issues/${number}`,
        created_at: NOW,
        updated_at: NOW,
      },
      owner,
      repo
    );
  }
  const adapter = new GitHubAdapter({ provider }) as any;
  return adapter.mapGitHubIssue({
    number,
    title,
    state: "open",
    labels: [],
    repository_url: `https://api.github.com/repos/${repository}`,
    html_url: `${HOST}/${repository}/issues/${number}`,
    created_at: NOW,
    updated_at: NOW,
  });
}

describeIntegration(
  "issues of repository-scoped trackers are stored per repository (live DB)",
  () => {
    let adminUserId: string;
    let projectId: number;
    const integrationIds: number[] = [];

    async function createIntegration(provider: string, label: string) {
      const integration = await db.integration.create({
        data: {
          name: `${STAMP}-${label}`,
          provider: provider as any,
          authType: "PERSONAL_ACCESS_TOKEN",
          status: "ACTIVE",
          credentials: { token: "test-token" },
          settings: { baseUrl: HOST },
        },
        select: { id: true },
      });
      integrationIds.push(integration.id);
      return integration.id;
    }

    async function syncService() {
      return (await import("~/lib/integrations/services/SyncService"))
        .syncService;
    }

    async function importIssue(integrationId: number, issueData: any) {
      return (await syncService()).upsertIssueFromExternal(
        db as any,
        integrationId,
        projectId,
        issueData,
        { createdById: adminUserId }
      );
    }

    /** A row as a writer from before ids carried the repository left it. */
    async function createStored(
      integrationId: number | null,
      fields: {
        externalId: string;
        externalKey?: string | null;
        externalUrl?: string | null;
        externalData?: Record<string, unknown>;
        name?: string;
        isDeleted?: boolean;
      }
    ) {
      const row = await db.issue.create({
        data: {
          name: fields.name ?? `${STAMP} ${fields.externalId}`,
          title: `${STAMP} stored ${fields.externalId}`,
          externalId: fields.externalId,
          externalKey: fields.externalKey ?? null,
          externalUrl: fields.externalUrl ?? null,
          externalData: (fields.externalData ?? {}) as any,
          isDeleted: fields.isDeleted ?? false,
          integrationId,
          projectId,
          createdById: adminUserId,
          projectMemberships: { create: { projectId } },
        },
        select: { id: true },
      });
      return row.id;
    }

    async function externalIdOf(id: number) {
      const row = await db.issue.findUnique({
        where: { id },
        select: { externalId: true },
      });
      return row?.externalId;
    }

    async function useTracker(
      syncIssue: (ref: string) => Promise<unknown> | unknown
    ) {
      const { integrationManager } =
        await import("~/lib/integrations/IntegrationManager");
      vi.spyOn(integrationManager, "getAdapter").mockResolvedValue({
        getCapabilities: vi.fn().mockReturnValue({ syncIssue: true }),
        syncIssue: vi.fn(async (ref: string) => syncIssue(ref)),
      } as any);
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
          name: `Issue Ids Admin ${STAMP}`,
          authMethod: "INTERNAL",
          access: "ADMIN",
          accessSource: "MANUAL",
          roleId: role.id,
          password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
        },
        select: { id: true },
      });
      adminUserId = admin.id;

      const project = await db.projects.create({
        data: { name: `${STAMP}-project`, createdBy: adminUserId },
        select: { id: true },
      });
      projectId = project.id;
    });

    afterAll(async () => {
      vi.restoreAllMocks();
      await db.issue.deleteMany({ where: { projectId } });
      await db.integration.deleteMany({
        where: { id: { in: integrationIds } },
      });
      await db.projects.deleteMany({ where: { id: projectId } });
      await db.user.deleteMany({ where: { id: adminUserId } });
      await db.$disconnect();
    });

    describe.each<Provider>(["GITLAB", "GITEA", "GITHUB"])(
      "%s import",
      (provider) => {
        it("keeps the same number in two repositories as two records", async () => {
          const integrationId = await createIntegration(
            provider,
            `import-${provider}`
          );
          const first = await importIssue(
            integrationId,
            trackerIssue(provider, `${STAMP}/App`, 7, "the app's issue 7")
          );
          const second = await importIssue(
            integrationId,
            trackerIssue(provider, `${STAMP}/Docs`, 7, "the docs' issue 7")
          );

          expect(second.id).not.toBe(first.id);
          expect(second.created).toBe(true);

          const rows = await db.issue.findMany({
            where: { integrationId },
            orderBy: { id: "asc" },
            select: { id: true, externalId: true, title: true },
          });
          expect(rows).toEqual([
            {
              id: first.id,
              externalId: `${STAMP}/app#7`,
              title: "the app's issue 7",
            },
            {
              id: second.id,
              externalId: `${STAMP}/docs#7`,
              title: "the docs' issue 7",
            },
          ]);
        });

        it("finds the record again whichever case the repository path is asked in", async () => {
          const integrationId = await createIntegration(
            provider,
            `case-${provider}`
          );
          const first = await importIssue(
            integrationId,
            trackerIssue(provider, `${STAMP}/App`, 8)
          );
          const again = await importIssue(
            integrationId,
            trackerIssue(provider, `${STAMP.toUpperCase()}/APP`, 8, "renamed")
          );

          expect(again.id).toBe(first.id);
          expect(again.created).toBe(false);
        });
      }
    );

    describe("refreshing one issue", () => {
      it("updates the asked repository's record and leaves the same GitHub number of another repository alone", async () => {
        const integrationId = await createIntegration("GITHUB", "refresh");
        const app = await importIssue(
          integrationId,
          trackerIssue("GITHUB", `${STAMP}/app`, 12, "app 12")
        );
        const docs = await importIssue(
          integrationId,
          trackerIssue("GITHUB", `${STAMP}/docs`, 12, "docs 12")
        );
        await useTracker(() =>
          trackerIssue("GITHUB", `${STAMP}/docs`, 12, "docs 12 refreshed")
        );

        const result = await (
          await syncService()
        ).performIssueRefreshSystem(integrationId, `${STAMP}/docs#12`, {
          dbClient: db as any,
        });

        expect(result.success).toBe(true);
        const rows = await db.issue.findMany({
          where: { id: { in: [app.id, docs.id] } },
          orderBy: { id: "asc" },
          select: { id: true, title: true },
        });
        expect(rows).toEqual([
          { id: app.id, title: "app 12" },
          { id: docs.id, title: "docs 12 refreshed" },
        ]);
      });

      it("creates the other repository's issue instead of taking over a record that shares its key", async () => {
        const integrationId = await createIntegration("GITHUB", "create");
        const app = await importIssue(
          integrationId,
          trackerIssue("GITHUB", `${STAMP}/app`, 13, "app 13")
        );
        await useTracker(() =>
          trackerIssue("GITHUB", `${STAMP}/docs`, 13, "docs 13")
        );

        const result = await (
          await syncService()
        ).performIssueRefreshSystem(integrationId, `${STAMP}/docs#13`, {
          dbClient: db as any,
          createIfMissing: { projectId, createdById: adminUserId },
        });

        expect(result.success).toBe(true);
        expect(result.issue?.created).toBe(true);
        expect(result.issue?.issueId).not.toBe(app.id);
        const kept = await db.issue.findUnique({
          where: { id: app.id },
          select: { title: true, externalId: true },
        });
        expect(kept).toEqual({
          title: "app 13",
          externalId: `${STAMP}/app#13`,
        });
      });

      it("moves a record to its repository's new path when the tracker answers under one", async () => {
        const integrationId = await createIntegration("GITHUB", "renamed");
        const stored = await importIssue(
          integrationId,
          trackerIssue("GITHUB", `${STAMP}/old-name`, 14)
        );
        await useTracker(() =>
          trackerIssue("GITHUB", `${STAMP}/new-name`, 14, "after the rename")
        );

        const result = await (
          await syncService()
        ).performIssueRefreshSystem(integrationId, `${STAMP}/old-name#14`, {
          dbClient: db as any,
        });

        expect(result.success).toBe(true);
        const rows = await db.issue.findMany({
          where: { integrationId },
          select: { id: true, externalId: true, title: true },
        });
        expect(rows).toEqual([
          {
            id: stored.id,
            externalId: `${STAMP}/new-name#14`,
            title: "after the rename",
          },
        ]);
      });

      it("leaves a record's id alone when another record already holds the fetched one", async () => {
        const integrationId = await createIntegration("GITLAB", "taken");
        const holder = await importIssue(
          integrationId,
          trackerIssue("GITLAB", `${STAMP}/app`, 15)
        );
        const duplicate = await createStored(integrationId, {
          externalId: "15",
          externalUrl: `${HOST}/${STAMP}/app/-/issues/15`,
        });

        const outcome = await (
          (await syncService()) as any
        ).updateExistingIssue(
          db,
          integrationId,
          trackerIssue("GITLAB", `${STAMP}/app`, 15, "refreshed"),
          duplicate
        );

        expect(outcome.issueId).toBe(duplicate);
        expect(await externalIdOf(duplicate)).toBe("15");
        expect(await externalIdOf(holder.id)).toBe(`${STAMP}/app#15`);
      });
    });

    describe("the migration of rows stored before", () => {
      const runMigration = () =>
        db.$executeRawUnsafe(readFileSync(MIGRATION, "utf8"));

      it("rewrites every stored shape to the repository-qualified id", async () => {
        const gitlab = await createIntegration("GITLAB", "m-gitlab");
        const gitea = await createIntegration("GITEA", "m-gitea");
        const github = await createIntegration("GITHUB", "m-github");
        const jira = await createIntegration("JIRA", "m-jira");

        const rows = {
          gitlabImported: await createStored(gitlab, {
            externalId: "7",
            externalKey: `${STAMP}/Group/App#7`,
          }),
          gitlabOtherRepository: await createStored(gitlab, {
            externalId: "8",
            externalKey: `${STAMP}/Group/Docs#8`,
          }),
          gitlabCreatedInApp: await createStored(gitlab, {
            externalId: `${STAMP}/Group/App#9`,
            externalKey: `${STAMP}/Group/App#9`,
          }),
          gitlabFromRecordedProject: await createStored(gitlab, {
            externalId: "10",
            externalData: { _gitlab_project: `${STAMP}/Group/App` },
          }),
          gitlabFromName: await createStored(gitlab, {
            externalId: "11",
            name: `${STAMP}/Group/App#11`,
          }),
          gitlabKeyOfAnotherNumber: await createStored(gitlab, {
            externalId: "12",
            externalKey: `${STAMP}/Group/App#99`,
          }),
          gitlabUnknownRepository: await createStored(gitlab, {
            externalId: "13",
            externalUrl: `${HOST}/${STAMP}/group/app/-/issues/13`,
          }),
          giteaImported: await createStored(gitea, {
            externalId: "7",
            externalKey: `${STAMP}/App#7`,
          }),
          giteaFromUrl: await createStored(gitea, {
            externalId: "8",
            externalUrl: `${HOST}/${STAMP}/App/issues/8`,
          }),
          githubImported: await createStored(github, {
            externalId: "7",
            externalKey: "#7",
            externalData: { _github_owner: STAMP, _github_repo: "App" },
          }),
          githubCreatedInApp: await createStored(github, {
            externalId: "#8",
            externalKey: "#8",
            externalUrl: `${HOST}/${STAMP}/App/issues/8`,
          }),
          githubPullRequest: await createStored(github, {
            externalId: "9",
            externalKey: "#9",
            externalUrl: `${HOST}/${STAMP}/App/pull/9`,
          }),
          githubUrlOfAnotherNumber: await createStored(github, {
            externalId: "10",
            externalKey: "#10",
            externalUrl: `${HOST}/${STAMP}/App/issues/99`,
          }),
          jira: await createStored(jira, {
            externalId: "10042",
            externalKey: `${STAMP}/App#7`,
          }),
          noIntegration: await createStored(null, {
            externalId: "7",
            externalKey: `${STAMP}/Group/App#7`,
          }),
        };

        await runMigration();

        const after: Record<string, string | null | undefined> = {};
        for (const [name, id] of Object.entries(rows)) {
          after[name] = await externalIdOf(id);
        }
        expect(after).toEqual({
          gitlabImported: `${STAMP}/group/app#7`,
          gitlabOtherRepository: `${STAMP}/group/docs#8`,
          gitlabCreatedInApp: `${STAMP}/group/app#9`,
          gitlabFromRecordedProject: `${STAMP}/group/app#10`,
          gitlabFromName: `${STAMP}/group/app#11`,
          gitlabKeyOfAnotherNumber: "12",
          gitlabUnknownRepository: "13",
          giteaImported: `${STAMP}/app#7`,
          giteaFromUrl: `${STAMP}/app#8`,
          githubImported: `${STAMP}/app#7`,
          githubCreatedInApp: `${STAMP}/app#8`,
          githubPullRequest: `${STAMP}/app#9`,
          githubUrlOfAnotherNumber: "10",
          jira: "10042",
          noIntegration: "7",
        });

        // The next import of a migrated issue finds its row.
        const imported = await importIssue(
          gitlab,
          trackerIssue("GITLAB", `${STAMP}/Group/App`, 7, "imported again")
        );
        expect(imported.id).toBe(rows.gitlabImported);
        expect(imported.created).toBe(false);
      });

      it("gives the id to one row when several are the same tracker issue", async () => {
        const gitlab = await createIntegration("GITLAB", "m-duplicates");
        const key = `${STAMP}/Dup/App`;

        const trashedOlder = await createStored(gitlab, {
          externalId: "20",
          externalKey: `${key}#20`,
          isDeleted: true,
        });
        const inUseNewer = await createStored(gitlab, {
          externalId: `${key}#20`,
          externalKey: `${key}#20`,
        });
        const alreadyQualified = await createStored(gitlab, {
          externalId: `${STAMP}/dup/app#21`,
          externalKey: `${key}#21`,
        });
        const olderBare = await createStored(gitlab, {
          externalId: "21",
          externalKey: `${key}#21`,
        });
        const olderTwin = await createStored(gitlab, {
          externalId: "22",
          externalKey: `${key}#22`,
        });
        const newerTwin = await createStored(gitlab, {
          externalId: "#22",
          externalKey: `${key}#22`,
        });

        await runMigration();

        expect({
          trashedOlder: await externalIdOf(trashedOlder),
          inUseNewer: await externalIdOf(inUseNewer),
          alreadyQualified: await externalIdOf(alreadyQualified),
          olderBare: await externalIdOf(olderBare),
          olderTwin: await externalIdOf(olderTwin),
          newerTwin: await externalIdOf(newerTwin),
        }).toEqual({
          trashedOlder: "20",
          inUseNewer: `${STAMP}/dup/app#20`,
          alreadyQualified: `${STAMP}/dup/app#21`,
          olderBare: "21",
          olderTwin: `${STAMP}/dup/app#22`,
          newerTwin: "#22",
        });
      });

      it("changes nothing when it runs again", async () => {
        expect(await runMigration()).toBe(0);
      });
    });
  }
);
