// Live-DB proof that db/seed.ts, which runs on every deploy, only creates what
// a fresh install is missing and never undoes an admin's edits. It runs the
// real seed in a throwaway database of its own, so it can rename and remove
// seeded rows without disturbing the other files in this suite.
//
// Run via (never against the default .env DATABASE_URL — that resolves to
// `ew`; the throwaway database is created on the same server):
//   DATABASE_URL="<scratch tpi_* url>" RUN_DB_INTEGRATION=1 pnpm exec vitest \
//     run __tests__/integration/seed-preserves-admin-edits.test.ts

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const BASE_URL = process.env.DATABASE_URL;
const describeIntegration =
  RUN_INTEGRATION && BASE_URL ? describe : describe.skip;

const APP_ROOT = path.resolve(__dirname, "../..");
const DB_NAME = `tpi_seed_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@example.com";

const SEED_FAILURE = /^Error|Error (in main execution|seeding|assigning)/m;

/** Tables whose row counts a second seed run must leave unchanged. */
const COUNTED_TABLES = [
  "Roles",
  "RolePermission",
  "Workflows",
  "ProjectWorkflowAssignment",
  "Templates",
  "TemplateCaseAssignment",
  "TemplateResultAssignment",
  "Status",
  "StatusScopeAssignment",
  "Projects",
  "User",
  "FieldOptions",
  "CaseFieldAssignment",
  "CaseFields",
  "RepositoryCases",
  "PromptConfig",
] as const;

function databaseUrl(database: string): string {
  const url = new URL(BASE_URL!);
  url.pathname = `/${database}`;
  return url.toString();
}

function pnpmExec(args: string[]): string {
  const url = databaseUrl(DB_NAME);
  const result = spawnSync("pnpm", ["exec", ...args], {
    cwd: APP_ROOT,
    encoding: "utf8",
    timeout: 240_000,
    env: {
      ...process.env,
      DATABASE_URL: url,
      DIRECT_DATABASE_URL: url,
      ELASTICSEARCH_NODE: "",
      VALKEY_URL: "",
    },
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0) {
    throw new Error(`pnpm exec ${args.join(" ")} failed:\n${output}`);
  }
  return output;
}

function runSeed() {
  const output = pnpmExec(["tsx", "db/seed.ts"]);
  // The seed logs its failures and still exits 0
  expect(output).not.toMatch(SEED_FAILURE);
}

describeIntegration("db/seed.ts on an existing install", () => {
  let admin: Pool;
  // A Client, not a Pool: Pool.end() resolves before its connections close,
  // and DROP DATABASE ... WITH (FORCE) then kills one with an unhandled error.
  let db: Client;

  const rows = async <T>(sql: string, params: unknown[] = []) =>
    (await db.query(sql, params)).rows as T[];
  const values = async (sql: string, params: unknown[] = []) =>
    (await db.query({ text: sql, values: params, rowMode: "array" })).rows.map(
      (row) => row[0]
    );
  const counts = async () =>
    Object.fromEntries(
      await Promise.all(
        COUNTED_TABLES.map(async (table) => [
          table,
          Number((await values(`select count(*) from "${table}"`))[0]),
        ])
      )
    );

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl("postgres") });
    await admin.query(`CREATE DATABASE "${DB_NAME}"`);
    pnpmExec(["zenstack", "migrate", "deploy", "--schema", "schema.zmodel"]);
    runSeed();
    db = new Client({ connectionString: databaseUrl(DB_NAME) });
    await db.connect();
  }, 300_000);

  afterAll(async () => {
    await db?.end();
    await admin?.query(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
    await admin?.end();
  }, 60_000);

  it("seeds the defaults on a fresh install", async () => {
    expect(
      await rows(`select name, "isDefault" from "Roles" order by name`)
    ).toEqual([
      { name: "admin", isDefault: false },
      { name: "user", isDefault: true },
    ]);
    // Changing who can access a project is opt-in: every role has the row,
    // no seeded role has the grant.
    expect(
      await rows(
        `select r.name, p."canAddEdit" from "RolePermission" p
         join "Roles" r on r.id = p."roleId"
         where p.area = 'ProjectAccessControl' order by r.name`
      )
    ).toEqual([
      { name: "admin", canAddEdit: false },
      { name: "user", canAddEdit: false },
    ]);
    expect(
      await rows(
        `select o.name, o."isDefault" from "CaseFieldAssignment" a
         join "FieldOptions" o on o.id = a."fieldOptionId"
         join "CaseFields" f on f.id = a."caseFieldId"
         where f."systemName" = 'priority' order by o."order"`
      )
    ).toEqual([
      { name: "Critical", isDefault: false },
      { name: "High", isDefault: false },
      { name: "Medium", isDefault: true },
      { name: "Low", isDefault: false },
    ]);
    expect(
      await values(
        `select f."systemName" from "TemplateCaseAssignment" a
         join "Templates" t on t.id = a."templateId"
         join "CaseFields" f on f.id = a."caseFieldId"
         where t."templateName" = 'Default Template' order by a."order"`
      )
    ).toEqual(["priority", "description", "steps", "expected"]);
    expect(
      await values(`select email from "User" where access = 'ADMIN'`)
    ).toEqual([ADMIN_EMAIL]);
    expect(await values(`select name from "Projects" where id <> -1`)).toEqual([
      "Demo Project",
    ]);
    expect(
      await rows(
        `select w.name, w."isEnabled", p.name as project
         from "ProjectWorkflowAssignment" a
         join "Workflows" w on w.id = a."workflowId"
         join "Projects" p on p.id = a."projectId"
         where w."isAiDraft"`
      )
    ).toEqual([
      { name: "AI-Generated", isEnabled: false, project: "Demo Project" },
    ]);
  });

  it("keeps every admin edit when it runs again", async () => {
    await db.query(`
      update "FieldOptions" set name = case name
        when 'High' then 'P0' when 'Medium' then 'P1' when 'Low' then 'P2' end
        where name in ('High', 'Medium', 'Low');
      delete from "CaseFieldAssignment" a using "FieldOptions" o
        where o.id = a."fieldOptionId" and o.name = 'Critical';
      update "FieldOptions" set "isDeleted" = true where name = 'Critical';

      update "Workflows" set name = 'Backlog' where scope = 'CASES' and name = 'Draft';
      delete from "ProjectWorkflowAssignment"
        where "workflowId" = (select id from "Workflows" where scope = 'CASES' and name = 'Done')
          and "projectId" = (select id from "Projects" where name = 'Demo Project');

      update "Roles" set name = 'Tester' where name = 'user';

      delete from "TemplateCaseAssignment"
        where "templateId" = (select id from "Templates" where "templateName" = 'Default Template')
          and "caseFieldId" = (select id from "CaseFields" where "systemName" = 'expected');
      update "Templates" set "templateName" = 'Standard Template'
        where "templateName" = 'Default Template';

      delete from "StatusScopeAssignment"
        where "statusId" = (select id from "Status" where "systemName" = 'passed')
          and "scopeId" = (select id from "StatusScope" where name = 'Session');

      update "Projects" set name = 'Sample Project',
        docs = '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Our own docs"}]}]}'
        where name = 'Demo Project';

      update "User" set email = 'owner@example.org' where access = 'ADMIN';

      update "PromptConfig" set "isActive" = false where name = 'Default';

      update "Workflows" set "isAiDraft" = false where "isAiDraft";
      update "PromptConfigPrompt" set "systemPrompt" = 'Custom prompt'
        where "promptConfigId" = (select id from "PromptConfig" where name = 'Default');
    `);
    const before = await counts();

    runSeed();

    expect(await counts()).toEqual(before);
    expect(
      await rows(
        `select o.name, o."isDefault" from "CaseFieldAssignment" a
         join "FieldOptions" o on o.id = a."fieldOptionId"
         join "CaseFields" f on f.id = a."caseFieldId"
         where f."systemName" = 'priority' order by o."order"`
      )
    ).toEqual([
      { name: "P0", isDefault: false },
      { name: "P1", isDefault: true },
      { name: "P2", isDefault: false },
    ]);
    expect(
      await values(
        `select name from "Workflows" where scope = 'CASES' and name in ('Draft', 'Backlog')`
      )
    ).toEqual(["Backlog"]);
    expect(
      await values(
        `select count(*) from "ProjectWorkflowAssignment" a
         join "Workflows" w on w.id = a."workflowId"
         join "Projects" p on p.id = a."projectId"
         where w.scope = 'CASES' and w.name = 'Done' and p.name = 'Sample Project'`
      )
    ).toEqual(["0"]);
    expect(
      await values(`select name from "Roles" order by lower(name)`)
    ).toEqual(["admin", "Tester"]);
    expect(await values(`select "templateName" from "Templates"`)).toEqual([
      "Standard Template",
    ]);
    expect(
      await values(
        `select f."systemName" from "TemplateCaseAssignment" a
         join "CaseFields" f on f.id = a."caseFieldId" order by a."order"`
      )
    ).toEqual(["priority", "description", "steps"]);
    expect(
      await values(
        `select count(*) from "StatusScopeAssignment" a
         join "Status" s on s.id = a."statusId"
         join "StatusScope" sc on sc.id = a."scopeId"
         where s."systemName" = 'passed' and sc.name = 'Session'`
      )
    ).toEqual(["0"]);
    expect(
      await rows(
        `select name, docs::text like '%Our own docs%' as "docsKept"
         from "Projects" where id <> -1`
      )
    ).toEqual([{ name: "Sample Project", docsKept: true }]);
    expect(
      await values(`select email from "User" where access = 'ADMIN'`)
    ).toEqual(["owner@example.org"]);
    // The Default prompts are the seed's to update; the config's state is not
    expect(
      await rows(
        `select c."isActive",
           bool_and(p."systemPrompt" <> 'Custom prompt') as "promptsRestored"
         from "PromptConfig" c join "PromptConfigPrompt" p on p."promptConfigId" = c.id
         where c.name = 'Default' group by c."isActive"`
      )
    ).toEqual([{ isActive: false, promptsRestored: true }]);
    expect(
      await rows(
        `select name, "isAiDraft" from "Workflows" where name = 'AI-Generated' or "isAiDraft"`
      )
    ).toEqual([{ name: "AI-Generated", isAiDraft: false }]);
  }, 300_000);

  it("gives an existing install the AI-Generated state once, from its migration", async () => {
    const migration = readFileSync(
      path.join(
        APP_ROOT,
        "migrations/20261202130000_ai_generated_state_backfill/migration.sql"
      ),
      "utf8"
    );
    const aiStates = () =>
      rows(
        `select name, "isEnabled", "isAiDraft" from "Workflows"
         where name = 'AI-Generated' or "isAiDraft" order by id`
      );

    // A case state still named AI-Generated is the admin's choice
    await db.query(migration);
    expect(await aiStates()).toEqual([
      { name: "AI-Generated", isEnabled: false, isAiDraft: false },
    ]);

    // An install from before the state existed
    await db.query(`
      delete from "ProjectWorkflowAssignment" a using "Workflows" w
        where w.id = a."workflowId" and w.name = 'AI-Generated';
      delete from "Workflows" where name = 'AI-Generated';
    `);
    await db.query(migration);
    expect(await aiStates()).toEqual([
      { name: "AI-Generated", isEnabled: false, isAiDraft: true },
    ]);
    expect(
      await values(
        `select count(*) from "Projects" p
         where not p."isDeleted" and not exists (
           select 1 from "ProjectWorkflowAssignment" a
           join "Workflows" w on w.id = a."workflowId"
           where a."projectId" = p.id and w."isAiDraft")`
      )
    ).toEqual(["0"]);

    await db.query(migration);
    runSeed();
    expect(await aiStates()).toEqual([
      { name: "AI-Generated", isEnabled: false, isAiDraft: true },
    ]);
  }, 300_000);
});
