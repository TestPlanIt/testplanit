// Live-DB proof for the tpl_case_run_count_* triggers: RepositoryCases
// "liveRunCount" follows the case's live run cases in live test runs, which
// is the number the Test Runs column shows and sorts by.
//
// Run against a seeded scratch database, never the default .env one:
//   cd testplanit && DATABASE_URL=<scratch tpi_test URL> RUN_DB_INTEGRATION=1 \
//     pnpm exec vitest run __tests__/integration/case-live-run-count-trigger.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import {
  CASE_RUN_COUNT_FN_SQL,
  CASE_RUN_COUNT_TRIGGERS_SQL,
} from "~/scripts/apply-triggers";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const DB_URL = process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL;
const describeIntegration =
  RUN_INTEGRATION && process.env.DATABASE_URL ? describe : describe.skip;

const SYSTEM_USER_ID = "system-automation-user";

describeIntegration("Case live run count triggers (live DB)", () => {
  let client: Client;
  let personId: string;
  let runStateId: number;
  let projectId = 0;
  let caseA: number;
  let caseB: number;
  let seq = 0;

  beforeAll(async () => {
    client = new Client({ connectionString: DB_URL });
    await client.connect();
    const { rows } = await client.query<{ current_database: string }>(
      "select current_database()"
    );
    const dbName = rows[0]?.current_database;
    if (dbName !== "tpi_test") {
      await client.end();
      throw new Error(
        `Refusing to run against database "${dbName}": this suite only runs against tpi_test.`
      );
    }
    await client.query(CASE_RUN_COUNT_FN_SQL);
    await client.query(CASE_RUN_COUNT_TRIGGERS_SQL);

    const { rawDb } = await import("~/lib/rawDb");
    const stamp = `lrc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const person = await rawDb.user.findFirst({
      where: { id: { not: SYSTEM_USER_ID }, isDeleted: false },
      select: { id: true },
    });
    const template = await rawDb.templates.findFirst({
      where: { isDeleted: false },
      select: { id: true },
    });
    const caseState = await rawDb.workflows.findFirst({
      where: { scope: "CASES", isDeleted: false },
      select: { id: true },
    });
    const runState = await rawDb.workflows.findFirst({
      where: { scope: "RUNS", isDeleted: false },
      select: { id: true },
    });
    if (!person || !template || !caseState || !runState) {
      throw new Error(
        "Seed the database first: a user, a template and case and run states are needed."
      );
    }
    personId = person.id;
    runStateId = runState.id;

    const project = await rawDb.projects.create({
      data: { name: stamp, createdBy: personId },
      select: { id: true },
    });
    projectId = project.id;
    const repository = await rawDb.repositories.create({
      data: { projectId },
      select: { id: true },
    });
    const folder = await rawDb.repositoryFolders.create({
      data: {
        name: stamp,
        projectId,
        repositoryId: repository.id,
        creatorId: personId,
      },
      select: { id: true },
    });
    const makeCase = async (name: string) =>
      (
        await rawDb.repositoryCases.create({
          data: {
            name,
            projectId,
            repositoryId: repository.id,
            folderId: folder.id,
            templateId: template.id,
            stateId: caseState.id,
            creatorId: personId,
          },
          select: { id: true },
        })
      ).id;
    caseA = await makeCase(`${stamp}-a`);
    caseB = await makeCase(`${stamp}-b`);
  });

  afterAll(async () => {
    if (projectId) {
      const { rawDb } = await import("~/lib/rawDb");
      await rawDb.projects
        .delete({ where: { id: projectId } })
        .catch((error: unknown) => console.warn("cleanup project", error));
    }
    await client?.end();
  });

  async function addRun(): Promise<number> {
    const { rawDb } = await import("~/lib/rawDb");
    const run = await rawDb.testRuns.create({
      data: {
        projectId,
        name: `lrc-run-${++seq}`,
        stateId: runStateId,
        createdById: personId,
      },
      select: { id: true },
    });
    return run.id;
  }

  async function addRunCase(runId: number, caseId: number): Promise<number> {
    const { rows } = await client.query<{ id: number }>(
      `insert into "TestRunCases" ("testRunId", "repositoryCaseId", "order")
       values ($1, $2, 0) returning "id"`,
      [runId, caseId]
    );
    return rows[0].id;
  }

  async function count(caseId: number): Promise<number> {
    const { rows } = await client.query<{ liveRunCount: number }>(
      `select "liveRunCount" from "RepositoryCases" where "id" = $1`,
      [caseId]
    );
    return rows[0].liveRunCount;
  }

  it("counts a case's run cases, and follows a run case that is deleted and restored", async () => {
    const runOne = await addRun();
    const runTwo = await addRun();
    expect(await count(caseA)).toBe(0);

    const first = await addRunCase(runOne, caseA);
    await addRunCase(runTwo, caseA);
    expect(await count(caseA)).toBe(2);
    expect(await count(caseB)).toBe(0);

    await client.query(
      `update "TestRunCases" set "isDeleted" = true where "id" = $1`,
      [first]
    );
    expect(await count(caseA)).toBe(1);

    await client.query(
      `update "TestRunCases" set "isDeleted" = false where "id" = $1`,
      [first]
    );
    expect(await count(caseA)).toBe(2);
  });

  it("follows a test run that is deleted and restored, for every case it holds", async () => {
    const before = { a: await count(caseA), b: await count(caseB) };
    const run = await addRun();
    await addRunCase(run, caseA);
    await addRunCase(run, caseB);
    expect(await count(caseA)).toBe(before.a + 1);
    expect(await count(caseB)).toBe(before.b + 1);

    await client.query(
      `update "TestRuns" set "isDeleted" = true where "id" = $1`,
      [run]
    );
    expect(await count(caseA)).toBe(before.a);
    expect(await count(caseB)).toBe(before.b);

    await client.query(
      `update "TestRuns" set "isDeleted" = false where "id" = $1`,
      [run]
    );
    expect(await count(caseA)).toBe(before.a + 1);
    expect(await count(caseB)).toBe(before.b + 1);
  });

  it("follows a run case that is hard-deleted, alone or with its run", async () => {
    const before = await count(caseB);
    const keptRun = await addRun();
    const goneRun = await addRun();
    const runCase = await addRunCase(keptRun, caseB);
    await addRunCase(goneRun, caseB);
    expect(await count(caseB)).toBe(before + 2);

    await client.query(`delete from "TestRunCases" where "id" = $1`, [runCase]);
    expect(await count(caseB)).toBe(before + 1);

    await client.query(`delete from "TestRuns" where "id" = $1`, [goneRun]);
    expect(await count(caseB)).toBe(before);
  });

  it("leaves the count alone when a run case changes in another way", async () => {
    const run = await addRun();
    const runCase = await addRunCase(run, caseA);
    const before = await count(caseA);

    await client.query(
      `update "TestRunCases" set "order" = 5, "isCompleted" = true where "id" = $1`,
      [runCase]
    );
    expect(await count(caseA)).toBe(before);
  });

  it("does not write the count to the change log", async () => {
    const run = await addRun();
    const since = await client.query<{ max: string | null }>(
      `select max("id")::text as max from "DataChangeLog"`
    );
    await addRunCase(run, caseA);

    const logged = await client.query(
      `select 1 from "DataChangeLog"
        where "id" > $1 and "changed_cols"::text like '%liveRunCount%'`,
      [since.rows[0].max ?? "0"]
    );
    expect(logged.rowCount).toBe(0);
  });
});
