/**
 * Live-DB proof that an instance pinned to a tenant only ever touches that
 * tenant's Elasticsearch indexes.
 *
 * Every write through the hooked ZenStack client reaches Elasticsearch by way
 * of `esSyncPlugin` and the `sync*ToElasticsearch` functions. The index name
 * comes from two helpers that used to fall back to the unprefixed,
 * single-tenant name whenever a caller passed no tenant id, so a multi-tenant
 * deployment collected every tenant's documents in shared `testplanit-<entity>`
 * indexes. This suite runs the real client, plugin and indexers against a real
 * database, with an Elasticsearch client that only records which index each
 * request names.
 *
 * Run (scratch DB only):
 *   cd testplanit && DATABASE_URL=<scratch URL> RUN_DB_INTEGRATION=1 \
 *     pnpm exec vitest run __tests__/integration/es-tenant-index.test.ts
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const es = vi.hoisted(() => {
  const requests: Array<{ method: string; index: string }> = [];

  const record = (method: string, params: any) => {
    const named = [params?.index ?? []].flat();
    for (const index of named) requests.push({ method, index });
    // Bulk requests name the index per operation.
    for (const line of params?.operations ?? []) {
      const index =
        line?.index?._index ?? line?.delete?._index ?? line?.update?._index;
      if (index) requests.push({ method, index });
    }
  };

  // Stands in for any client method, however deeply namespaced
  // (`client.index`, `client.indices.exists`, ...).
  const method = (path: string): any =>
    new Proxy(function () {}, {
      get: (_target, property) =>
        typeof property === "string" && property !== "then"
          ? method(`${path}.${property}`)
          : undefined,
      apply: (_target, _thisArg, args) => {
        record(path, args[0]);
        return Promise.resolve(
          path === "indices.exists" ? true : { errors: false, items: [] }
        );
      },
    });

  const client = new Proxy(
    {},
    {
      get: (_target, property) =>
        typeof property === "string" && property !== "then"
          ? method(property)
          : undefined,
    }
  );

  return { requests, client };
});

vi.mock("~/services/elasticsearchService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/services/elasticsearchService")>()),
  getElasticsearchClient: () => es.client,
}));

import { baseDb } from "~/lib/db";
import { createRawDbClient } from "~/lib/rawDbClient";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const STAMP = `esti-${Date.now().toString(36)}`;

const UNPREFIXED = [
  "testplanit-repository-cases",
  "testplanit-shared-steps",
  "testplanit-test-runs",
  "testplanit-sessions",
  "testplanit-projects",
  "testplanit-issues",
  "testplanit-milestones",
];

/** The indexes named by requests of one kind (`index`, `delete`). */
const indexesFor = (method: string) =>
  es.requests.filter((r) => r.method === method).map((r) => r.index);

/** The plugin fires its indexers without awaiting them. */
const settle = (method: string, index: string, times = 1) =>
  vi.waitFor(() =>
    expect(indexesFor(method).filter((name) => name === index)).toHaveLength(
      times
    )
  );

/** Long enough for an indexer that was going to write to have written. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 500));

describeIntegration("tenant-prefixed Elasticsearch indexes (live DB)", () => {
  const saved = {
    mode: process.env.MULTI_TENANT_MODE,
    tenant: process.env.INSTANCE_TENANT_ID,
  };
  let adminId: string;
  let templateId: number;
  let caseStateId: number;
  let runStateId: number;
  const projectIds: number[] = [];

  /** A project made through the hooked client, with a repository and a folder. */
  async function createProject(label: string) {
    const project = await baseDb.projects.create({
      data: { name: `${STAMP}-${label}`, createdBy: adminId },
      select: { id: true },
    });
    projectIds.push(project.id);
    const repository = await raw.repositories.create({
      data: { projectId: project.id },
      select: { id: true },
    });
    const folder = await raw.repositoryFolders.create({
      data: {
        projectId: project.id,
        repositoryId: repository.id,
        name: `${STAMP}-folder`,
        creatorId: adminId,
      },
      select: { id: true },
    });
    return {
      projectId: project.id,
      repositoryId: repository.id,
      folderId: folder.id,
    };
  }

  beforeAll(async () => {
    const [{ current_database: dbName }] = await raw.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (!dbName.startsWith("tpi_")) {
      throw new Error(
        `refusing to run against database "${dbName}" — this suite hard-deletes fixtures and only runs against a tpi_* scratch DB (or tpi_test in CI)`
      );
    }

    const admin = await raw.user.findFirst({ where: { access: "ADMIN" } });
    if (!admin)
      throw new Error("Test prerequisite: no ADMIN user (run db/seed.ts)");
    adminId = admin.id;

    const template = await raw.templates.findFirst({
      where: { isDeleted: false },
      select: { id: true },
    });
    if (!template) throw new Error("Test prerequisite: no Templates row");
    templateId = template.id;

    const caseState = await raw.workflows.findFirst({
      where: { scope: "CASES", isEnabled: true, isDeleted: false },
      select: { id: true },
    });
    const runState = await raw.workflows.findFirst({
      where: { scope: "RUNS", isEnabled: true, isDeleted: false },
      select: { id: true },
    });
    if (!caseState || !runState)
      throw new Error("Test prerequisite: no CASES / RUNS workflow state");
    caseStateId = caseState.id;
    runStateId = runState.id;
  });

  beforeEach(() => {
    es.requests.length = 0;
  });

  afterAll(async () => {
    // Everything under a project goes with it.
    await raw.projects.deleteMany({ where: { id: { in: projectIds } } });
    await raw.$disconnect();

    if (saved.mode === undefined) delete process.env.MULTI_TENANT_MODE;
    else process.env.MULTI_TENANT_MODE = saved.mode;
    if (saved.tenant === undefined) delete process.env.INSTANCE_TENANT_ID;
    else process.env.INSTANCE_TENANT_ID = saved.tenant;
  });

  it("creates, updates and deletes only in the instance's tenant indexes", async () => {
    process.env.MULTI_TENANT_MODE = "true";
    process.env.INSTANCE_TENANT_ID = "acme";

    // Create
    const { projectId, repositoryId, folderId } = await createProject("acme");
    await settle("index", "testplanit-acme-projects");

    const testCase = await baseDb.repositoryCases.create({
      data: {
        projectId,
        repositoryId,
        folderId,
        templateId,
        stateId: caseStateId,
        name: `${STAMP}-case`,
        creatorId: adminId,
        source: "MANUAL",
      },
      select: { id: true },
    });
    await settle("index", "testplanit-acme-repository-cases");

    const run = await baseDb.testRuns.create({
      data: {
        projectId,
        name: `${STAMP}-run`,
        stateId: runStateId,
        createdById: adminId,
      },
      select: { id: true },
    });
    await settle("index", "testplanit-acme-test-runs");

    const sharedStep = await baseDb.sharedStepGroup.create({
      data: { projectId, name: `${STAMP}-steps`, createdById: adminId },
      select: { id: true },
    });
    await settle("index", "testplanit-acme-shared-steps");

    // Update
    await baseDb.projects.update({
      where: { id: projectId },
      data: { name: `${STAMP}-acme-renamed` },
    });
    await settle("index", "testplanit-acme-projects", 2);
    await baseDb.repositoryCases.update({
      where: { id: testCase.id },
      data: { name: `${STAMP}-case-renamed` },
    });
    await settle("index", "testplanit-acme-repository-cases", 2);
    await baseDb.testRuns.update({
      where: { id: run.id },
      data: { name: `${STAMP}-run-renamed` },
    });
    await settle("index", "testplanit-acme-test-runs", 2);
    await baseDb.sharedStepGroup.update({
      where: { id: sharedStep.id },
      data: { name: `${STAMP}-steps-renamed` },
    });
    await settle("index", "testplanit-acme-shared-steps", 2);

    // Hard delete
    await baseDb.sharedStepGroup.delete({ where: { id: sharedStep.id } });
    await settle("delete", "testplanit-acme-shared-steps");
    await baseDb.testRuns.delete({ where: { id: run.id } });
    await settle("delete", "testplanit-acme-test-runs");
    await baseDb.repositoryCases.delete({ where: { id: testCase.id } });
    await settle("delete", "testplanit-acme-repository-cases");
    await baseDb.projects.delete({ where: { id: projectId } });
    await settle("delete", "testplanit-acme-projects");

    await quiet();
    const touched = [...new Set(es.requests.map((r) => r.index))];
    expect(touched.sort()).toEqual([
      "testplanit-acme-projects",
      "testplanit-acme-repository-cases",
      "testplanit-acme-shared-steps",
      "testplanit-acme-test-runs",
    ]);
    for (const name of UNPREFIXED) expect(touched).not.toContain(name);
  });

  it("touches no index at all when multi-tenant mode has no tenant to name", async () => {
    process.env.MULTI_TENANT_MODE = "true";
    delete process.env.INSTANCE_TENANT_ID;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const { projectId, repositoryId, folderId } = await createProject("none");
      const testCase = await baseDb.repositoryCases.create({
        data: {
          projectId,
          repositoryId,
          folderId,
          templateId,
          stateId: caseStateId,
          name: `${STAMP}-case-none`,
          creatorId: adminId,
          source: "MANUAL",
        },
        select: { id: true },
      });
      await baseDb.repositoryCases.delete({ where: { id: testCase.id } });

      // The writes themselves succeed; each refused index write is reported.
      await vi.waitFor(() =>
        expect(
          logged.mock.calls.filter((call) =>
            call.some((part) => /without a tenant id/.test(String(part)))
          ).length
        ).toBeGreaterThanOrEqual(3)
      );
      await quiet();
      expect(es.requests).toEqual([]);
    } finally {
      logged.mockRestore();
    }
  });

  it("keeps the unprefixed indexes for a single-tenant installation", async () => {
    delete process.env.MULTI_TENANT_MODE;
    delete process.env.INSTANCE_TENANT_ID;

    await createProject("single");
    await settle("index", "testplanit-projects");

    expect([...new Set(es.requests.map((r) => r.index))]).toEqual([
      "testplanit-projects",
    ]);
  });
});
