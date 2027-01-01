/**
 * Live-DB proof that EVERY writer records the same version-1 snapshot.
 *
 * The bugs behind #598/#599/#600 were all "the case is right, the version row
 * is not", and none of them are visible to a mocked test: they are about what
 * actually lands in `RepositoryCaseVersions` / `CaseFieldVersionValues` after a
 * real write through the real ORM (whose `sideEffectsPlugin` rewrites rich-text
 * columns on the way in). So this suite drives each writer for real and
 * compares its snapshot against the AddCase path, which is the reference
 * implementation.
 *
 * Assertions are on `jsonb_typeof` / raw JSON straight from Postgres rather
 * than on what the ORM reads back, because the ORM parses both storage shapes
 * and would hide exactly the difference under test.
 *
 * Run:
 *   cd testplanit && DATABASE_URL=<scratch URL> RUN_DB_INTEGRATION=1 \
 *     pnpm exec vitest run __tests__/integration/case-version-writers.integration.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { baseDb } from "~/lib/db";
import { createRawDbClient } from "~/lib/rawDbClient";
import { applyBulkCaseEdit } from "~/lib/services/bulkCaseEdit";
import { persistGeneratedTestCases } from "~/lib/services/testCaseImport";
import {
  createTestCaseVersionInTransaction,
  createTestCaseVersionsInTransaction,
} from "~/lib/services/testCaseVersionService";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const STAMP = `cvw-${Date.now()}`;

// Seeded fixtures (db/seed.ts): "Default Template" carries Priority
// (Dropdown), Description (Text Long), Expected (Text Long) and Steps (Steps).
// Resolved by name in beforeAll rather than pinned to ids: these were once
// hardcoded as 1/3/4, and because `seedCaseFields` upserted the four fields
// concurrently, the id each one drew varied between seed runs — so the suite
// passed or failed on how a given database happened to interleave those
// inserts. The seed is sequential now, but nothing here should depend on that.
let TEMPLATE_ID: number;
let FIELD_PRIORITY: number;
let FIELD_DESCRIPTION: number;
let FIELD_STEPS: number;
let OPTION_HIGH: number;

/** A serialized Tiptap document — what an API client sends for a step. */
const STEP_DOC = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Open the app" }] },
  ],
};
const RESULT_DOC = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "It opens" }] },
  ],
};
const STEP_JSON = JSON.stringify(STEP_DOC);
const RESULT_JSON = JSON.stringify(RESULT_DOC);

interface VersionSnapshot {
  versionId: number;
  version: number;
  stepShapes: (string | null)[];
  stepTexts: (string | null)[];
  tags: unknown;
  issues: unknown;
  fieldValues: { field: string; shape: string | null; value: unknown }[];
}

async function readSnapshot(caseId: number): Promise<VersionSnapshot> {
  const [version] = await raw.$queryRawUnsafe<
    Array<{ id: number; version: number; tags: unknown; issues: unknown }>
  >(
    `SELECT id, version, tags, issues FROM "RepositoryCaseVersions"
       WHERE "repositoryCaseId" = $1 ORDER BY version DESC LIMIT 1`,
    caseId
  );
  if (!version) throw new Error(`no version row for case ${caseId}`);

  const steps = await raw.$queryRawUnsafe<
    Array<{ shape: string | null; txt: string | null }>
  >(
    `SELECT jsonb_typeof(elem->'step') AS shape,
            elem #>> '{step,content,0,content,0,text}' AS txt
       FROM "RepositoryCaseVersions" v, LATERAL jsonb_array_elements(v.steps) elem
      WHERE v.id = $1`,
    version.id
  );

  const fieldValues = await raw.$queryRawUnsafe<
    Array<{ field: string; shape: string | null; value: unknown }>
  >(
    `SELECT field, jsonb_typeof(value) AS shape, value
       FROM "CaseFieldVersionValues" WHERE "versionId" = $1 ORDER BY field`,
    version.id
  );

  return {
    versionId: version.id,
    version: version.version,
    stepShapes: steps.map((s) => s.shape),
    stepTexts: steps.map((s) => s.txt),
    tags: version.tags,
    issues: version.issues,
    fieldValues,
  };
}

/** The live Steps rows, as Postgres holds them. */
async function readCaseSteps(
  caseId: number
): Promise<{ shape: string | null; txt: string | null }[]> {
  return raw.$queryRawUnsafe(
    `SELECT jsonb_typeof(step) AS shape,
            step #>> '{content,0,content,0,text}' AS txt
       FROM "Steps" WHERE "testCaseId" = $1 AND "isDeleted" = false
      ORDER BY "order"`,
    caseId
  );
}

describeIntegration("case version writers (live DB)", () => {
  let userId: string;
  /** Someone other than the cases' creator, to tell the two apart. */
  let editor: { id: string; name: string };
  let projectId: number;
  let repositoryId: number;
  let folderId: number;
  let stateId: number;
  let tagId: number;
  const createdCaseIds: number[] = [];

  beforeAll(async () => {
    // The worktree .env DATABASE_URL resolves to `ew`; this suite creates and
    // hard-deletes fixtures, so refuse anything but a scratch database.
    const [{ current_database: dbName }] = await raw.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (dbName !== "tpi_caseversions" && dbName !== "tpi_test") {
      throw new Error(
        `refusing to run against database "${dbName}" — use the tpi_caseversions scratch DB (or tpi_test in CI)`
      );
    }

    const admin = await raw.user.findFirst({ where: { access: "ADMIN" } });
    if (!admin)
      throw new Error("Test prerequisite: no ADMIN user (run db/seed.ts)");
    userId = admin.id;
    editor = await raw.user.create({
      data: {
        email: `${STAMP}-editor@example.test`,
        name: `${STAMP} editor`,
        access: "USER",
        roleId: admin.roleId,
      },
      select: { id: true, name: true },
    });

    const fieldIdBySystemName = async (systemName: string) => {
      const field = await raw.caseFields.findUnique({ where: { systemName } });
      if (!field)
        throw new Error(
          `Test prerequisite: no "${systemName}" case field (run db/seed.ts)`
        );
      return field.id;
    };
    FIELD_PRIORITY = await fieldIdBySystemName("priority");
    FIELD_DESCRIPTION = await fieldIdBySystemName("description");
    FIELD_STEPS = await fieldIdBySystemName("steps");

    const template = await raw.templates.findUnique({
      where: { templateName: "Default Template" },
    });
    if (!template)
      throw new Error(
        "Test prerequisite: no Default Template (run db/seed.ts)"
      );
    TEMPLATE_ID = template.id;

    const high = await raw.fieldOptions.findFirst({ where: { name: "High" } });
    if (!high)
      throw new Error(
        "Test prerequisite: no High priority option (db/seed.ts)"
      );
    OPTION_HIGH = high.id;

    const project = await raw.projects.findFirst({
      where: { isDeleted: false },
    });
    if (!project) throw new Error("Test prerequisite: no seeded project");
    projectId = project.id;

    const repository = await raw.repositories.findFirst({
      where: { projectId, isActive: true, isDeleted: false },
    });
    if (!repository) throw new Error("Test prerequisite: no active repository");
    repositoryId = repository.id;

    const folder = await raw.repositoryFolders.findFirst({
      where: { projectId, isDeleted: false },
    });
    if (!folder) throw new Error("Test prerequisite: no repository folder");
    folderId = folder.id;

    const state = await raw.workflows.findFirst({
      where: { scope: "CASES", isEnabled: true, isDeleted: false },
      orderBy: { order: "asc" },
    });
    if (!state) throw new Error("Test prerequisite: no CASES workflow state");
    stateId = state.id;

    const tag = await raw.tags.create({
      data: { name: `${STAMP}-smoke`, isDeleted: false },
    });
    tagId = tag.id;
  });

  afterAll(async () => {
    for (const caseId of createdCaseIds) {
      const versions = await raw.repositoryCaseVersions.findMany({
        where: { repositoryCaseId: caseId },
        select: { id: true },
      });
      for (const v of versions) {
        await raw.caseFieldVersionValues.deleteMany({
          where: { versionId: v.id },
        });
      }
      await raw.repositoryCaseVersions.deleteMany({
        where: { repositoryCaseId: caseId },
      });
      await raw.caseFieldValues.deleteMany({ where: { testCaseId: caseId } });
      await raw.steps.deleteMany({ where: { testCaseId: caseId } });
      await raw.repositoryCaseTag.deleteMany({ where: { caseId } });
      await raw.repositoryCaseIssue.deleteMany({ where: { caseId } });
      await raw.repositoryCases.deleteMany({ where: { id: caseId } });
    }
    if (tagId) await raw.tags.deleteMany({ where: { id: tagId } });
    if (editor) await raw.user.deleteMany({ where: { id: editor.id } });
    await raw.$disconnect();
  });

  function baseInput(name: string) {
    return {
      projectId,
      projectName: "Project",
      repositoryId,
      folderId,
      folderName: "Folder",
      templateId: TEMPLATE_ID,
      templateName: "Default Template",
      stateId,
      stateName: "Draft",
      maxOrder: 0,
      autoGenerateTags: false,
      source: "MANUAL" as const,
      fieldMappings: [],
      testCases: [{ id: `${name}-1`, name, fieldValues: {} }],
    };
  }

  async function runImport(input: any): Promise<number> {
    const result = await persistGeneratedTestCases(input, {
      userId,
      userName: "Integration Runner",
    });
    expect(result.errors).toEqual([]);
    expect(result.status).toBe("success");
    const caseId = result.importedIds[0]!;
    createdCaseIds.push(caseId);
    return caseId;
  }

  // ── The reference: what AddCase sends ────────────────────────────────────
  // AddCase.tsx builds `fieldValuesById` + `versionFieldValues` from the same
  // `dynamicFields` values, skipping the Steps field, and passes tag/issue
  // names separately as versionTags/versionIssues.
  async function addCaseWrite(): Promise<number> {
    const input: any = baseInput(`${STAMP} addcase`);
    input.testCases[0] = {
      ...input.testCases[0],
      fieldValuesById: {
        [FIELD_PRIORITY]: OPTION_HIGH,
        [FIELD_DESCRIPTION]: JSON.stringify(STEP_DOC),
      },
      versionFieldValues: [
        { field: "Priority", value: OPTION_HIGH },
        { field: "Description", value: JSON.stringify(STEP_DOC) },
      ],
      tagIds: [tagId],
      versionTags: [`${STAMP}-smoke`],
      steps: [{ step: STEP_DOC, expectedResult: RESULT_DOC }],
    };
    return runImport(input);
  }

  // ── bulk-create (the MCP cases_create_many route) ────────────────────────
  // The route resolves tags to ids and passes steps through as the caller's
  // strings; it sends NO versionTags/versionFieldValues.
  async function bulkCreateWrite(): Promise<number> {
    const input: any = baseInput(`${STAMP} bulkcreate`);
    input.fieldMappings = [
      {
        fieldName: "Priority",
        caseFieldId: FIELD_PRIORITY,
        fieldType: "Dropdown",
        fieldOptions: [{ id: OPTION_HIGH, name: "High" }],
      },
      {
        fieldName: "Description",
        caseFieldId: FIELD_DESCRIPTION,
        fieldType: "Text Long",
      },
    ];
    input.testCases[0] = {
      ...input.testCases[0],
      fieldValues: { Priority: "High", Description: STEP_JSON },
      tagIds: [tagId],
      steps: [{ step: STEP_JSON, expectedResult: RESULT_JSON }],
    };
    return runImport(input);
  }

  it("AddCase records the reference snapshot", async () => {
    const caseId = await addCaseWrite();
    const snap = await readSnapshot(caseId);

    expect(snap.version).toBe(1);
    // Steps are documents, and they read back as prose.
    expect(snap.stepShapes).toEqual(["object"]);
    expect(snap.stepTexts).toEqual(["Open the app"]);
    expect(snap.tags).toEqual([`${STAMP}-smoke`]);
    // A Steps-type field is NEVER a version field value.
    expect(snap.fieldValues.map((f) => f.field)).toEqual([
      "Description",
      "Priority",
    ]);
    expect(snap.fieldValues.find((f) => f.field === "Priority")).toMatchObject({
      shape: "number",
      value: OPTION_HIGH,
    });
  });

  it("bulk-create matches AddCase: parsed steps, real tags, no Steps field", async () => {
    const caseId = await bulkCreateWrite();
    const snap = await readSnapshot(caseId);
    const caseSteps = await readCaseSteps(caseId);

    // #600: a serialized Tiptap document used to be wrapped as literal text,
    // so the version page rendered a raw JSON blob.
    expect(snap.stepShapes).toEqual(["object"]);
    expect(snap.stepTexts).toEqual(["Open the app"]);
    // …and the snapshot agrees with the Steps rows the same import wrote.
    expect(snap.stepTexts).toEqual(caseSteps.map((s) => s.txt));

    // #600: tags resolved to ids by the caller used to snapshot as [].
    expect(snap.tags).toEqual([`${STAMP}-smoke`]);

    expect(snap.fieldValues.map((f) => f.field)).not.toContain("Steps");
    expect(snap.fieldValues.find((f) => f.field === "Priority")).toMatchObject({
      shape: "number",
      value: OPTION_HIGH,
    });
  });

  it("bulk-create's snapshot is shaped exactly like AddCase's", async () => {
    const reference = await readSnapshot(await addCaseWrite());
    const underTest = await readSnapshot(await bulkCreateWrite());

    const shapeOf = (s: VersionSnapshot) => ({
      stepShapes: s.stepShapes,
      stepTexts: s.stepTexts,
      tags: s.tags,
      fields: s.fieldValues.map((f) => ({ field: f.field, shape: f.shape })),
    });

    expect(shapeOf(underTest)).toEqual(shapeOf(reference));
  });

  it("a Steps-type field value never reaches the version snapshot", async () => {
    const caseId = await addCaseWrite();

    // Give the case a Steps-type CaseFieldValues row — 696 such rows exist on
    // the UAT database — then snapshot with copyFieldValues, which is what the
    // MCP and import-wizard paths ask for.
    await raw.caseFieldValues.create({
      data: {
        testCaseId: caseId,
        fieldId: FIELD_STEPS,
        value: "steps-field-blob",
      },
    });

    await baseDb.repositoryCases.update({
      where: { id: caseId },
      data: { currentVersion: 2 },
    });
    await createTestCaseVersionInTransaction(baseDb, caseId, {
      creatorId: userId,
      copyFieldValues: true,
    });

    const snap = await readSnapshot(caseId);
    expect(snap.version).toBe(2);
    expect(snap.fieldValues.map((f) => f.field)).toEqual([
      "Description",
      "Priority",
    ]);
    expect(snap.fieldValues.map((f) => f.field)).not.toContain("Steps");
  });

  // Every writer that snapshots a case has to carry the custom field values
  // with it. bulk-edit, parameterMutations, stepSequenceConversionService and
  // the copyMove "copy" branch all called the helper WITHOUT copyFieldValues,
  // so their versions rendered as though the fields had been cleared. Proven
  // here against the shared helper each of them calls.
  it("a snapshot taken after a case edit still carries its field values", async () => {
    const caseId = await addCaseWrite();

    await baseDb.repositoryCases.update({
      where: { id: caseId },
      data: { currentVersion: { increment: 1 } },
    });
    await createTestCaseVersionInTransaction(baseDb, caseId, {
      creatorId: userId,
      copyFieldValues: true,
    });

    const snap = await readSnapshot(caseId);
    expect(snap.version).toBe(2);
    expect(snap.fieldValues.map((f) => f.field)).toEqual([
      "Description",
      "Priority",
    ]);
  });

  it("without copyFieldValues a snapshot records no field values at all", async () => {
    const caseId = await addCaseWrite();

    await baseDb.repositoryCases.update({
      where: { id: caseId },
      data: { currentVersion: { increment: 1 } },
    });
    // This is what bulk-edit / parameter edits / shared-step extraction /
    // case copy used to do, and why the history showed empty fields.
    await createTestCaseVersionInTransaction(baseDb, caseId, {
      creatorId: userId,
    });

    const snap = await readSnapshot(caseId);
    expect(snap.version).toBe(2);
    expect(snap.fieldValues).toEqual([]);
  });

  it("copyFieldValues reproduces AddCase's field values verbatim", async () => {
    const reference = await readSnapshot(await addCaseWrite());

    const caseId = await addCaseWrite();
    await baseDb.repositoryCases.update({
      where: { id: caseId },
      data: { currentVersion: 2 },
    });
    await createTestCaseVersionInTransaction(baseDb, caseId, {
      creatorId: userId,
      copyFieldValues: true,
    });

    const copied = await readSnapshot(caseId);
    expect(copied.version).toBe(2);
    // Same keys, same jsonb shapes, same values as the AddCase-authored rows.
    expect(copied.fieldValues).toEqual(reference.fieldValues);
  });
  // A bulk copy snapshots its cases through the many-case writer. It has to
  // leave exactly what the single writer leaves, for each case.
  it("the many-case writer records the single writer's snapshot for each case", async () => {
    const singleCaseId = await addCaseWrite();
    const manyCaseIds = [await addCaseWrite(), await addCaseWrite()];
    await baseDb.repositoryCases.updateMany({
      where: { id: { in: [singleCaseId, ...manyCaseIds] } },
      data: { currentVersion: 2 },
    });

    await createTestCaseVersionInTransaction(baseDb, singleCaseId, {
      creatorId: userId,
      copyFieldValues: true,
    });
    const versionIds = await createTestCaseVersionsInTransaction(
      baseDb,
      manyCaseIds,
      { creatorId: userId, copyFieldValues: true }
    );

    const { versionId: _singleVersionId, ...expected } =
      await readSnapshot(singleCaseId);
    expect(expected.version).toBe(2);
    expect(expected.fieldValues.map((f) => f.field)).toEqual([
      "Description",
      "Priority",
    ]);
    for (const caseId of manyCaseIds) {
      const { versionId, ...snapshot } = await readSnapshot(caseId);
      expect(versionId).toBe(versionIds.get(caseId));
      expect(snapshot).toEqual(expected);
    }
  });

  // ── Who a version is credited to, and when ───────────────────────────────
  // `creatorId` on a version is the user who made that version. The writers
  // used to copy the case's creator into it, so the history credited every
  // edit to whoever created the case.
  async function readAuthors(caseId: number) {
    return raw.$queryRawUnsafe<
      Array<{
        version: number;
        creatorId: string;
        creatorName: string;
        createdAt: Date;
      }>
    >(
      `SELECT version, "creatorId", "creatorName", "createdAt"
         FROM "RepositoryCaseVersions"
        WHERE "repositoryCaseId" = $1 ORDER BY version`,
      caseId
    );
  }

  it("a version for an edit is credited to the editor, not to the case's creator", async () => {
    const caseId = await addCaseWrite();

    await baseDb.repositoryCases.update({
      where: { id: caseId },
      data: { currentVersion: { increment: 1 } },
    });
    await createTestCaseVersionInTransaction(baseDb, caseId, {
      creatorId: editor.id,
      copyFieldValues: true,
    });

    const authors = await readAuthors(caseId);
    expect(authors.map((v) => [v.version, v.creatorId, v.creatorName])).toEqual(
      [
        [1, userId, "Integration Runner"],
        [2, editor.id, editor.name],
      ]
    );
    // The case itself still names its creator.
    const testCase = await raw.repositoryCases.findUnique({
      where: { id: caseId },
      select: { creatorId: true },
    });
    expect(testCase?.creatorId).toBe(userId);
  });

  it("a bulk edit credits its versions to the editor and dates them at the edit", async () => {
    const caseIds = [await addCaseWrite(), await addCaseWrite()];
    // Cases made long before the edit: their versions used to take this date.
    const longAgo = new Date("2020-01-01T00:00:00Z");
    await raw.repositoryCases.updateMany({
      where: { id: { in: caseIds } },
      data: { createdAt: longAgo },
    });

    const startedAt = Date.now();
    const outcome = await baseDb.$transaction((tx) =>
      applyBulkCaseEdit(tx, {
        projectId,
        caseIds,
        updates: { estimate: 60 },
        createVersions: true,
        userId: editor.id,
        userAccess: "ADMIN",
      })
    );
    expect(outcome.result.versionsCreated).toBe(2);

    for (const caseId of caseIds) {
      const [, edited] = await readAuthors(caseId);
      expect(edited.version).toBe(2);
      expect(edited.creatorId).toBe(editor.id);
      expect(edited.creatorName).toBe(editor.name);
      // A second of slack for a clock that differs between here and Postgres.
      expect(edited.createdAt.getTime()).toBeGreaterThan(startedAt - 1000);
    }
  });
});
