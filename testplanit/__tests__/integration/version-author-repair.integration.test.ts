/**
 * Live-DB test of the version author repair (lib/services/versionAuthorRepair.ts):
 * which old versions it credits to the user the audit log names, which it
 * skips, and that its undo puts the old authors back.
 *
 * Run:
 *   cd testplanit && DATABASE_URL=<tpi_test URL> RUN_DB_INTEGRATION=1 \
 *     pnpm exec vitest run __tests__/integration/version-author-repair.integration.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { createTestCaseVersionInTransaction } from "~/lib/services/testCaseVersionService";
import {
  applyVersionAuthorRepairs,
  findVersionAuthorCandidates,
  undoVersionAuthorRepairs,
  type VersionAuthorCandidate,
} from "~/lib/services/versionAuthorRepair";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const STAMP = `var-${Date.now()}`;
const MINUTE = 60_000;
const CREATED_AT = new Date(Date.now() - 24 * 60 * MINUTE);
const at = (minutes: number) =>
  new Date(CREATED_AT.getTime() + minutes * MINUTE);

type Person = { id: string; name: string };

let creator: Person;
let editor: Person;
let otherEditor: Person;
let importer: Person;
let projectId: number;
let repositoryId: number;
let folderId: number;
let templateId: number;
let stateId: number;
let importJobId: string | undefined;
const caseIds: number[] = [];
const auditIds: string[] = [];

async function createUser(label: string, roleId: number): Promise<Person> {
  return raw.user.create({
    data: {
      email: `${STAMP}-${label}@example.test`,
      name: `${STAMP} ${label}`,
      access: "USER",
      roleId,
    },
    select: { id: true, name: true },
  });
}

/** A case by `creator` with versions 1..`versions`, all credited to `creator`. */
async function createCase(
  label: string,
  versions: number,
  versionAt: (version: number) => Date = (v) => at(v)
): Promise<number> {
  const testCase = await raw.repositoryCases.create({
    data: {
      projectId,
      repositoryId,
      folderId,
      templateId,
      stateId,
      name: `${STAMP} ${label}`,
      creatorId: creator.id,
      createdAt: CREATED_AT,
      currentVersion: versions,
    },
    select: { id: true },
  });
  caseIds.push(testCase.id);
  for (let version = 1; version <= versions; version += 1) {
    await raw.$transaction((tx) =>
      createTestCaseVersionInTransaction(tx, testCase.id, {
        version,
        creatorId: creator.id,
        creatorName: creator.name,
        createdAt: versionAt(version),
      })
    );
  }
  return testCase.id;
}

/** The audit entry a save writes when it moves a case to `version`. */
async function logBump(
  caseId: number,
  version: number,
  actor: { id: string | null; name: string | null },
  options: { timestamp?: Date; operationId?: string } = {}
): Promise<void> {
  const entry = await raw.auditLog.create({
    data: {
      action: "UPDATE",
      entityType: "RepositoryCases",
      entityId: String(caseId),
      projectId,
      userId: actor.id,
      userName: actor.name,
      changes: { currentVersion: { old: version - 1, new: version } },
      timestamp: options.timestamp ?? at(version),
      operationId: options.operationId ?? null,
    },
    select: { id: true },
  });
  auditIds.push(entry.id);
}

async function fixtureCandidates(): Promise<VersionAuthorCandidate[]> {
  const all = await findVersionAuthorCandidates(raw, { projectId });
  return all.filter((c) => caseIds.includes(c.caseId));
}

async function authorOf(caseId: number, version: number) {
  return raw.repositoryCaseVersions.findFirstOrThrow({
    where: { repositoryCaseId: caseId, version },
    select: { creatorId: true, creatorName: true, createdAt: true },
  });
}

describeIntegration("version author repair (live DB)", () => {
  let edited: number;
  let selfEdited: number;
  let twoEditors: number;
  let systemEdit: number;
  let merged: number;
  let imported: number;
  let reusedId: number;
  let changedMeanwhile: number;

  beforeAll(async () => {
    const [{ current_database: dbName }] = await raw.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (dbName !== "tpi_test") {
      throw new Error(
        `refusing to run against database "${dbName}": use the tpi_test scratch DB`
      );
    }

    const admin = await raw.user.findFirst({ where: { access: "ADMIN" } });
    if (!admin)
      throw new Error("Test prerequisite: no ADMIN user (run db/seed.ts)");
    creator = await createUser("creator", admin.roleId);
    editor = await createUser("editor", admin.roleId);
    otherEditor = await createUser("other-editor", admin.roleId);
    importer = await createUser("importer", admin.roleId);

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
    const template = await raw.templates.findUnique({
      where: { templateName: "Default Template" },
    });
    if (!template)
      throw new Error(
        "Test prerequisite: no Default Template (run db/seed.ts)"
      );
    templateId = template.id;
    const state = await raw.workflows.findFirst({
      where: { scope: "CASES", isEnabled: true, isDeleted: false },
      orderBy: { order: "asc" },
    });
    if (!state) throw new Error("Test prerequisite: no CASES workflow state");
    stateId = state.id;

    // Saved by the editor (v2, under the name the editor had then, and v3,
    // logged without a name) and by the creator (v4).
    edited = await createCase("edited", 4);
    await logBump(edited, 2, { id: editor.id, name: "Editor's old name" });
    await logBump(edited, 3, { id: editor.id, name: "" });
    await logBump(edited, 4, { id: creator.id, name: creator.name });

    selfEdited = await createCase("self-edited", 2);
    await logBump(selfEdited, 2, { id: creator.id, name: creator.name });

    twoEditors = await createCase("two-editors", 2);
    await logBump(twoEditors, 2, { id: editor.id, name: editor.name });
    await logBump(twoEditors, 2, {
      id: otherEditor.id,
      name: otherEditor.name,
    });

    systemEdit = await createCase("system-edit", 2);
    await logBump(systemEdit, 2, { id: "__system__", name: null });

    merged = await createCase("merged", 2);
    const mergeOperation = `${STAMP}-merge`;
    await logBump(
      merged,
      2,
      { id: editor.id, name: editor.name },
      { operationId: mergeOperation }
    );
    const mergedAway = await raw.auditLog.create({
      data: {
        action: "UPDATE",
        entityType: "RepositoryCases",
        entityId: `${STAMP}-merged-away`,
        projectId,
        userId: editor.id,
        changes: { isDeleted: { old: false, new: true } },
        timestamp: at(2),
        operationId: mergeOperation,
      },
      select: { id: true },
    });
    auditIds.push(mergedAway.id);

    const job = await raw.testmoImportJob.create({
      data: {
        createdById: importer.id,
        storageKey: `${STAMP}-import`,
        originalFileName: `${STAMP}.zip`,
        startedAt: at(10),
        completedAt: at(20),
      },
      select: { id: true },
    });
    importJobId = job.id;
    imported = await createCase("imported", 2, (v) =>
      v === 2 ? at(15) : at(v)
    );
    await logBump(
      imported,
      2,
      { id: importer.id, name: importer.name },
      { timestamp: at(16) }
    );

    reusedId = await createCase("reused-id", 2);
    await logBump(
      reusedId,
      2,
      { id: editor.id, name: editor.name },
      { timestamp: new Date(CREATED_AT.getTime() - 60 * MINUTE) }
    );

    changedMeanwhile = await createCase("changed-meanwhile", 2);
    await logBump(changedMeanwhile, 2, { id: editor.id, name: editor.name });
  });

  afterAll(async () => {
    if (caseIds.length) {
      const versions = await raw.repositoryCaseVersions.findMany({
        where: { repositoryCaseId: { in: caseIds } },
        select: { id: true },
      });
      await raw.caseFieldVersionValues.deleteMany({
        where: { versionId: { in: versions.map((v) => v.id) } },
      });
      await raw.repositoryCaseVersions.deleteMany({
        where: { repositoryCaseId: { in: caseIds } },
      });
      await raw.repositoryCases.deleteMany({ where: { id: { in: caseIds } } });
    }
    if (auditIds.length)
      await raw.auditLog.deleteMany({ where: { id: { in: auditIds } } });
    if (importJobId)
      await raw.testmoImportJob.deleteMany({ where: { id: importJobId } });
    const people = [creator, editor, otherEditor, importer].filter(Boolean);
    if (people.length)
      await raw.user.deleteMany({
        where: { id: { in: people.map((p) => p.id) } },
      });
    await raw.$disconnect();
  });

  it("finds each version credited to the case creator that someone else saved", async () => {
    const found = await fixtureCandidates();
    const outcome = (caseId: number, version: number) =>
      found.find((c) => c.caseId === caseId && c.version === version)?.outcome;

    expect(outcome(edited, 2)).toBe("repair");
    expect(outcome(edited, 3)).toBe("repair");
    expect(outcome(twoEditors, 2)).toBe("severalUsers");
    expect(outcome(systemEdit, 2)).toBe("noUser");
    expect(outcome(merged, 2)).toBe("merge");
    expect(outcome(imported, 2)).toBe("import");
    expect(outcome(changedMeanwhile, 2)).toBe("repair");

    // Saved by the creator, the first version, and audit entries older than
    // the case: not candidates at all.
    expect(outcome(edited, 4)).toBeUndefined();
    expect(outcome(selfEdited, 2)).toBeUndefined();
    expect(found.some((c) => c.version === 1)).toBe(false);
    expect(found.some((c) => c.caseId === reusedId)).toBe(false);

    const v2 = found.find((c) => c.caseId === edited && c.version === 2)!;
    expect(v2).toMatchObject({
      creatorId: creator.id,
      auditUserId: editor.id,
      auditUserName: "Editor's old name",
    });
    const v3 = found.find((c) => c.caseId === edited && c.version === 3)!;
    expect(v3.auditUserName).toBe(editor.name);
  });

  it("credits the repairs to the editor, keeps the dates, and undoes them", async () => {
    const found = await fixtureCandidates();
    const before = await authorOf(edited, 2);

    await raw.repositoryCaseVersions.updateMany({
      where: { repositoryCaseId: changedMeanwhile, version: 2 },
      data: { creatorId: otherEditor.id, creatorName: otherEditor.name },
    });

    const chunks: number[] = [];
    const { repaired, changedSince } = await applyVersionAuthorRepairs(
      raw,
      found,
      (rows) => chunks.push(rows.length)
    );

    expect(repaired.map((r) => [r.caseId, r.version])).toEqual([
      [edited, 2],
      [edited, 3],
    ]);
    expect(chunks).toEqual([2]);
    const changedVersion = found.find(
      (c) => c.caseId === changedMeanwhile && c.version === 2
    )!;
    expect(changedSince).toEqual([changedVersion.versionId]);

    expect(await authorOf(edited, 2)).toEqual({
      creatorId: editor.id,
      creatorName: "Editor's old name",
      createdAt: before.createdAt,
    });
    expect(await authorOf(edited, 3)).toMatchObject({
      creatorId: editor.id,
      creatorName: editor.name,
    });
    expect((await authorOf(edited, 4)).creatorId).toBe(creator.id);
    expect((await authorOf(twoEditors, 2)).creatorId).toBe(creator.id);
    expect((await authorOf(systemEdit, 2)).creatorId).toBe(creator.id);
    expect((await authorOf(merged, 2)).creatorId).toBe(creator.id);
    expect((await authorOf(imported, 2)).creatorId).toBe(creator.id);
    expect((await authorOf(changedMeanwhile, 2)).creatorId).toBe(
      otherEditor.id
    );

    // A second run finds nothing more to repair.
    const again = await fixtureCandidates();
    expect(again.filter((c) => c.outcome === "repair")).toEqual([]);

    const undone = await undoVersionAuthorRepairs(raw, repaired);
    expect(undone).toEqual({ restored: 2, changedSince: [] });
    expect(await authorOf(edited, 2)).toEqual({
      creatorId: creator.id,
      creatorName: creator.name,
      createdAt: before.createdAt,
    });
    expect((await authorOf(edited, 3)).creatorId).toBe(creator.id);
  });
});
