import type { TxClient } from "~/lib/zenstack";
import type { User } from "next-auth";

import { DbNull, JsonNull, type JsonValue } from "@zenstackhq/orm";
import { getAppUrl } from "~/lib/appUrl";
import { SYSTEM_AUTOMATION_USER_ID } from "~/lib/automationUser";

/**
 * Service for creating test case versions.
 * This provides a consistent interface for version creation across the application.
 */

export interface CreateVersionOptions {
  /**
   * The test case ID to create a version for
   */
  caseId: number;

  /**
   * Optional: explicit version number (for imports that want to preserve versions)
   * If not provided, will use the test case's currentVersion
   */
  version?: number;

  /**
   * Who made this version: the user whose write it records, which is not the
   * case's creator unless they made the write. An import passes the author
   * its source names.
   */
  creatorId: string;

  /**
   * The author's name as the version keeps it. Read from the user when left
   * out.
   */
  creatorName?: string;

  /**
   * Optional: when the version was made (for imports). Now when left out.
   */
  createdAt?: Date;

  /**
   * Copy the case's current CaseFieldValues onto the new version as
   * CaseFieldVersionValues.
   *
   * Off by default: this service has never written those rows, and the import
   * paths (`testCaseImport`, `automationImports`, the wizard worker) create
   * them themselves right after calling it — enabling this there would
   * double-write. Any NEW caller should set it, otherwise the version renders
   * in the history UI as though every custom field was deleted at that version.
   */
  copyFieldValues?: boolean;

  /**
   * Optional: data to override in the version
   * If not provided, will copy from current test case
   */
  overrides?: {
    name?: string;
    stateId?: number;
    stateName?: string;
    automated?: boolean;
    estimate?: number | null;
    forecastManual?: number | null;
    forecastAutomated?: number | null;
    steps?: any; // JSON field
    tags?: string[]; // Array of tag names
    issues?: Array<{
      id: number;
      name: string;
      externalId?: string | null;
    }>;
    attachments?: any; // JSON field
    links?: any; // JSON field
    isArchived?: boolean;
    order?: number;
  };
}

export interface CreateVersionResult {
  success: boolean;
  version?: any;
  error?: string;
}

/**
 * Creates a test case version by calling the centralized API endpoint.
 * This function can be used from both server-side API routes and background workers.
 *
 * @param user - The authenticated user making the request
 * @param options - Version creation options
 * @returns Promise with the created version or error
 */
export async function createTestCaseVersion(
  user: User,
  options: CreateVersionOptions
): Promise<CreateVersionResult> {
  try {
    // For server-side calls, we need to construct the full URL
    const baseUrl = getAppUrl();
    const url = `${baseUrl}/api/repository/cases/${options.caseId}/versions`;

    // Prepare the request body
    const body = {
      version: options.version,
      creatorId: options.creatorId,
      creatorName: options.creatorName,
      createdAt: options.createdAt?.toISOString(),
      overrides: options.overrides,
    };

    // Make the request with the user's session
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Pass user context for authentication
        // Note: This assumes the API endpoint can validate the user from headers
        // You may need to adjust this based on your auth setup
        Cookie: `next-auth.session-token=${user.id}`, // Adjust based on your auth implementation
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const errorData = await response.json();
      return {
        success: false,
        error: errorData.error || "Failed to create version",
      };
    }

    const result = await response.json();
    return result;
  } catch (error) {
    console.error("Error creating test case version:", error);
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    };
  }
}

/** What a version snapshot reads of its case. */
const VERSION_SOURCE_INCLUDE = {
  project: true,
  folder: true,
  template: true,
  state: true,
  caseTags: { select: { tag: { select: { name: true } } } },
  caseIssues: {
    select: {
      issue: { select: { id: true, name: true, externalId: true } },
    },
  },
  steps: {
    where: { isDeleted: false },
    orderBy: { order: "asc" },
    select: { step: true, expectedResult: true },
  },
  parameters: {
    where: { isDeleted: false },
    orderBy: { order: "asc" },
    select: {
      id: true,
      name: true,
      description: true,
      type: true,
      defaultValue: true,
      order: true,
      required: true,
      sensitive: true,
      allowedValuesJson: true,
      lookupDataSetId: true,
    },
  },
  attachments: {
    where: { isDeleted: false },
    orderBy: { id: "asc" },
    select: {
      id: true,
      testCaseId: true,
      url: true,
      name: true,
      note: true,
      isDeleted: true,
      mimeType: true,
      size: true,
      createdAt: true,
      createdById: true,
    },
  },
} as const;

/**
 * The version row for a case as it stands: the one place that decides what a
 * snapshot holds, shared by the single and the many-case writers so the two
 * cannot drift apart.
 */
function buildVersionData(
  testCase: any,
  options: Omit<CreateVersionOptions, "caseId">,
  creatorName: string
) {
  // Calculate version number
  // Use the currentVersion from the test case (which should already be updated by the caller)
  // or allow explicit version override for imports
  const versionNumber = options.version ?? testCase.currentVersion;

  const creatorId = options.creatorId;
  // Use provided createdAt (for imports), otherwise use current time (for new versions)
  const createdAt = options.createdAt ?? new Date();

  // Build version data, applying overrides
  const overrides = options.overrides ?? {};

  // Convert steps to JSON format for version storage
  let stepsJson: any = null;
  if (overrides.steps !== undefined) {
    stepsJson = overrides.steps;
  } else if (testCase.steps && testCase.steps.length > 0) {
    stepsJson = testCase.steps.map(
      (step: { step: any; expectedResult: any }) => ({
        step: step.step,
        expectedResult: step.expectedResult,
      })
    );
  }

  // Convert tags to array of tag names
  const tagsArray =
    overrides.tags ??
    testCase.caseTags.map((ct: { tag: { name: string } }) => ct.tag.name);

  // Convert issues to array of objects
  const issuesArray =
    overrides.issues ??
    testCase.caseIssues.map(
      (ci: {
        issue: { id: number; name: string; externalId?: string | null };
      }) => ci.issue
    );

  // Attachments the case carries right now. This used to be hardcoded to `[]`
  // — the relation was never even loaded — so every snapshot recorded "no
  // attachments" and the version-history diff showed them as deleted at that
  // version. Shape must match what the UI save path and the importers write:
  // `size` is a BigInt column serialized as a string, `createdAt` as ISO.
  const attachmentsJson = (testCase.attachments ?? []).map(
    (a: {
      id: number;
      testCaseId: number | null;
      url: string;
      name: string;
      note: string | null;
      isDeleted: boolean;
      mimeType: string;
      size: bigint;
      createdAt: Date;
      createdById: string;
    }) => ({
      id: a.id,
      testCaseId: a.testCaseId,
      url: a.url,
      name: a.name,
      note: a.note,
      isDeleted: a.isDeleted,
      mimeType: a.mimeType,
      size: a.size.toString(),
      createdAt:
        a.createdAt instanceof Date ? a.createdAt.toISOString() : a.createdAt,
      createdById: a.createdById,
    })
  );

  const parametersJson = (testCase.parameters ?? []).map(
    (p: {
      id: number;
      name: string;
      description: string | null;
      type: string;
      defaultValue: JsonValue | null;
      order: number;
      required: boolean;
      sensitive: boolean;
      allowedValuesJson: JsonValue | null;
      lookupDataSetId: number | null;
    }) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      type: p.type,
      defaultValue: p.defaultValue,
      order: p.order,
      required: p.required,
      sensitive: p.sensitive,
      allowedValuesJson: p.allowedValuesJson,
      lookupDataSetId: p.lookupDataSetId,
    })
  );

  // Prepare version data
  const versionData = {
    repositoryCaseId: testCase.id,
    staticProjectId: testCase.projectId,
    staticProjectName: testCase.project.name,
    projectId: testCase.projectId,
    repositoryId: testCase.repositoryId,
    folderId: testCase.folderId,
    folderName: testCase.folder.name,
    templateId: testCase.templateId,
    templateName: testCase.template.templateName,
    name: overrides.name ?? testCase.name,
    stateId: overrides.stateId ?? testCase.stateId,
    stateName: overrides.stateName ?? testCase.state.name,
    estimate:
      overrides.estimate !== undefined ? overrides.estimate : testCase.estimate,
    forecastManual:
      overrides.forecastManual !== undefined
        ? overrides.forecastManual
        : testCase.forecastManual,
    forecastAutomated:
      overrides.forecastAutomated !== undefined
        ? overrides.forecastAutomated
        : testCase.forecastAutomated,
    order: overrides.order ?? testCase.order,
    createdAt,
    creatorId,
    creatorName,
    automated: overrides.automated ?? testCase.automated,
    isArchived: overrides.isArchived ?? testCase.isArchived,
    isDeleted: false, // Versions should never be marked as deleted
    version: versionNumber,
    // v3 rejects raw `null` for nullable Json columns on create; DbNull writes
    // SQL NULL when a case has no steps / no issues snapshot.
    steps: stepsJson ?? DbNull,
    tags: tagsArray,
    issues: issuesArray ?? DbNull,
    // `links` is vestigial: nothing reads this column, no caller passes the
    // override, and link-type items are stored as ATTACHMENTS (with a url and
    // mimeType) rather than here. Left empty deliberately — populating it from
    // RepositoryCaseLink would invent a shape no reader understands.
    links: overrides.links ?? [],
    attachments: overrides.attachments ?? attachmentsJson,
    parameters: parametersJson,
  };

  return versionData;
}

/**
 * The name a version keeps for its author: the one the writer gave, or the
 * user's own. `creatorName` may not be empty, so a user without a name is
 * kept by email.
 */
async function versionAuthorName(
  tx: TxClient,
  options: Pick<CreateVersionOptions, "creatorId" | "creatorName">
): Promise<string> {
  if (options.creatorName) return options.creatorName;
  const author = await tx.user.findUnique({
    where: { id: options.creatorId },
    select: { name: true, email: true },
  });
  return author?.name || author?.email || options.creatorId;
}

/**
 * The author of a version that no signed-in user made, such as one an
 * unattended job writes: the seeded System user, or the case's creator on a
 * database the seed has not reached.
 */
export async function unattendedVersionAuthorId(
  tx: TxClient,
  caseId: number
): Promise<string> {
  const system = await tx.user.findUnique({
    where: { id: SYSTEM_AUTOMATION_USER_ID },
    select: { id: true },
  });
  if (system) return system.id;
  const testCase = await tx.repositoryCases.findUnique({
    where: { id: caseId },
    select: { creatorId: true },
  });
  if (!testCase) {
    throw new Error(`Test case ${caseId} not found`);
  }
  return testCase.creatorId;
}

/** How many field values one insert statement carries. */
const FIELD_VALUE_INSERT_CHUNK = 1000;

/**
 * Copy the current CaseFieldValues of each case onto its new version, as
 * CaseFieldVersionValues. `versionIdByCaseId` names the version each case's
 * values go to.
 */
async function copyFieldValuesToVersions(
  tx: TxClient,
  versionIdByCaseId: ReadonlyMap<number, number>
): Promise<void> {
  if (versionIdByCaseId.size === 0) return;
  const fieldValues = await tx.caseFieldValues.findMany({
    where: { testCaseId: { in: Array.from(versionIdByCaseId.keys()) } },
    include: {
      field: {
        select: {
          displayName: true,
          systemName: true,
          type: { select: { type: true } },
        },
      },
    },
  });
  // A Steps-type field NEVER becomes a version field value. Steps live in
  // the version's own `steps` JSON, and the version page renders them from
  // there; a snapshot that also carried them as a field value would draw
  // the steps twice. This mirrors the AddCase save path, which skips the
  // Steps field when it builds `versionFieldValues`.
  const rows = fieldValues
    .filter(
      (fieldValue: { field: { type: { type: string } } }) =>
        fieldValue.field.type.type !== "Steps"
    )
    .map(
      (fieldValue: {
        testCaseId: number;
        value: JsonValue | null;
        field: { displayName: string | null; systemName: string };
      }) => ({
        versionId: versionIdByCaseId.get(fieldValue.testCaseId)!,
        field: fieldValue.field.displayName || fieldValue.field.systemName,
        value: fieldValue.value ?? JsonNull,
      })
    );
  for (let start = 0; start < rows.length; start += FIELD_VALUE_INSERT_CHUNK) {
    await tx.caseFieldVersionValues.createMany({
      data: rows.slice(start, start + FIELD_VALUE_INSERT_CHUNK),
    });
  }
}

/**
 * Direct database version creation function for use within transactions.
 * This bypasses the API endpoint and creates versions directly in the database.
 * Use this when you're already in a transaction context.
 *
 * IMPORTANT: The caller is responsible for updating RepositoryCases.currentVersion
 * BEFORE calling this function. This function creates a snapshot matching currentVersion.
 *
 * @param tx - Prisma transaction client
 * @param caseId - Test case ID
 * @param options - Version creation options
 */
export async function createTestCaseVersionInTransaction(
  tx: TxClient,
  caseId: number,
  options: Omit<CreateVersionOptions, "caseId">
) {
  // Fetch the current test case with all necessary relations
  const testCase = await tx.repositoryCases.findUnique({
    where: { id: caseId },
    include: VERSION_SOURCE_INCLUDE,
  });

  if (!testCase) {
    throw new Error(`Test case ${caseId} not found`);
  }

  const versionData = buildVersionData(
    testCase,
    options,
    await versionAuthorName(tx, options)
  );

  // Create the version snapshot. The caller is responsible for having already
  // updated currentVersion AND for choosing a free version number before
  // calling this; we simply snapshot the current state.
  //
  // This runs inside the caller's interactive transaction, so we must NOT
  // catch-and-retry a unique-constraint violation here. Once any statement in
  // a Postgres transaction fails, the whole transaction is aborted and every
  // subsequent query — a refetch, a retried insert — fails with the confusing
  // downstream "current transaction is aborted" (25P02) error instead of the
  // real cause. The retry was also ineffective: a refetch inside the same
  // transaction sees the same snapshot, so it would just re-insert the same
  // colliding version. Let the original error propagate — e.g. a 23505 on
  // RepositoryCaseVersions_repositoryCaseId_version_key — so it surfaces
  // loudly and rolls the transaction back cleanly.
  const newVersion = await tx.repositoryCaseVersions.create({
    data: versionData,
  });

  if (options.copyFieldValues) {
    await copyFieldValuesToVersions(tx, new Map([[caseId, newVersion.id]]));
  }

  return newVersion;
}

/** How many cases one pass of the many-case writer reads and snapshots. */
const VERSION_BATCH = 200;

/**
 * `createTestCaseVersionInTransaction` for many cases at once: the same
 * snapshot for each, written with a handful of statements per VERSION_BATCH
 * cases instead of several per case. For a writer that has just created or
 * changed a long list of cases in one transaction, such as a bulk copy.
 *
 * The options apply to every case; there are no per-case overrides. As with
 * the single writer, the caller has already set each case's currentVersion.
 * Throws when a case does not exist. Resolves to the new version id of each
 * case.
 */
export async function createTestCaseVersionsInTransaction(
  tx: TxClient,
  caseIds: readonly number[],
  options: Omit<CreateVersionOptions, "caseId" | "overrides">
): Promise<Map<number, number>> {
  const versionIdByCaseId = new Map<number, number>();
  const ids = Array.from(new Set(caseIds));
  if (ids.length === 0) return versionIdByCaseId;
  // One timestamp for the batch, where the single writer takes the time of
  // each call.
  const batchOptions = {
    ...options,
    createdAt: options.createdAt ?? new Date(),
  };
  const creatorName = await versionAuthorName(tx, options);

  for (let start = 0; start < ids.length; start += VERSION_BATCH) {
    const batchIds = ids.slice(start, start + VERSION_BATCH);
    const testCases = await tx.repositoryCases.findMany({
      where: { id: { in: batchIds } },
      include: VERSION_SOURCE_INCLUDE,
    });
    if (testCases.length !== batchIds.length) {
      const found = new Set(testCases.map((c: { id: number }) => c.id));
      const missing = batchIds.filter((id) => !found.has(id));
      throw new Error(`Test case ${missing.join(", ")} not found`);
    }

    // No catch-and-retry on a unique violation, for the reason given in the
    // single writer: the transaction is already aborted by then.
    const created: Array<{ id: number; repositoryCaseId: number }> =
      await tx.repositoryCaseVersions.createManyAndReturn({
        data: testCases.map((testCase: any) =>
          buildVersionData(testCase, batchOptions, creatorName)
        ),
        select: { id: true, repositoryCaseId: true },
      });
    const batchVersionIds = new Map<number, number>();
    for (const version of created) {
      batchVersionIds.set(version.repositoryCaseId, version.id);
      versionIdByCaseId.set(version.repositoryCaseId, version.id);
    }

    if (options.copyFieldValues) {
      await copyFieldValuesToVersions(tx, batchVersionIds);
    }
  }

  return versionIdByCaseId;
}
