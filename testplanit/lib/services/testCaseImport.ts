import { linkParameterReferences } from "~/lib/tiptap/parameterReferenceText";
import {
  issueInProjectWhere,
  issueOfAnotherProjectWhere,
} from "~/lib/issues/projectMembershipWhere";
import type { TxClient } from "~/lib/zenstack";
import {
  ParameterType,
  RepositoryCaseSource,
  WorkflowScope,
} from "~/zenstack/models";
import { z } from "zod/v4";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { cleanRowValues } from "~/lib/schemas/datasetRowSchema";
import {
  coerceCaseFieldValue,
  defaultCaseFieldValue,
  isMissingValue,
} from "~/lib/services/caseFieldValueCoercion";
import { upsertLinkedIssueShell } from "~/lib/services/linkedIssueUpsert";
import {
  applyLockedRestrictedCaseFields,
  loadLockedRestrictedCaseFields,
} from "~/lib/services/lockedRestrictedCaseFields";
import { resolveCreateStateRemap } from "~/lib/services/reviewGate";
import { emptyEditorContent } from "~/app/constants/backend";
import { ensureTipTapJSON } from "~/utils/tiptapConversion";

// `z.any()` object properties must stay `.optional()`: server actions
// serialize `undefined` as "$undefined" and the deserializing JSON.parse
// reviver deletes those keys, so an unset value arrives as a MISSING key —
// which zod 4.4+ rejects on a bare `z.any()` property.
const StepSchema = z.object({
  step: z.any().optional(),
  expectedResult: z.any().optional(),
  sharedStepGroupId: z.number().optional(),
});

const AttachmentInputSchema = z.object({
  url: z.string(),
  name: z.string(),
  mimeType: z.string(),
  size: z.number(),
  note: z.string().optional(),
});

const VersionFieldValueSchema = z.object({
  field: z.string(),
  value: z.any().optional(),
});

const VersionIssueSchema = z.object({
  id: z.number(),
  name: z.string(),
  externalId: z.string().nullable(),
});

const FieldMappingSchema = z.object({
  fieldName: z.string(),
  caseFieldId: z.number(),
  fieldType: z.string(),
  fieldOptions: z
    .array(
      z.object({
        id: z.number(),
        name: z.string(),
        isDefault: z.boolean().optional(),
      })
    )
    .optional(),
  // Field metadata for defaults and validation; server-built mappings
  // (loadTemplateData) carry it, the generation wizard's may not.
  isRequired: z.boolean().optional(),
  isRestricted: z.boolean().optional(),
  isChecked: z.boolean().nullable().optional(),
  defaultValue: z.string().nullable().optional(),
  minValue: z.number().nullable().optional(),
  maxValue: z.number().nullable().optional(),
});

// AddCase inline parameters/dataset (PARAM-AddCase). Both optional; datasetRows
// requires parameters (the dataset columns are the parameter names). Validated
// at the boundary so the modal can author a fully parameterized case in a
// single round-trip instead of "create case → open Configure Parameters sheet
// → save params → save dataset".
export const InlineParameterSchema = z.object({
  name: z.string().trim().min(1).max(64),
  type: z.enum(ParameterType),
  required: z.boolean().optional(),
  sensitive: z.boolean().optional(),
  description: z.string().optional(),
  allowedValuesJson: z.any().optional(),
});

export const InlineDatasetRowSchema = z.object({
  rowIndex: z.number().int().nonnegative(),
  label: z.string().optional(),
  values: z.record(z.string(), z.any()),
});

const TestCaseInputSchema = z.object({
  id: z.string(),
  name: z.string(),
  steps: z.array(StepSchema).optional(),
  fieldValues: z.record(z.string(), z.any()),
  automated: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  sourceUrl: z.string().optional(),
  // Modal-add inputs (pre-resolved IDs / metadata; optional)
  estimate: z.number().optional(),
  tagIds: z.array(z.number()).optional(),
  issueIds: z.array(z.number()).optional(),
  attachments: z.array(AttachmentInputSchema).optional(),
  fieldValuesById: z.record(z.string(), z.any()).optional(),
  versionFieldValues: z.array(VersionFieldValueSchema).optional(),
  versionTags: z.array(z.string()).optional(),
  versionIssues: z.array(VersionIssueSchema).optional(),
  parameters: z.array(InlineParameterSchema).optional(),
  datasetRows: z.array(InlineDatasetRowSchema).optional(),
  // The author's staged case (CaseDraft id) this case is created from. The
  // case records when it was staged and the staged case is retired in the
  // same transaction; a staged case that is not the author's live one fails
  // this case rather than creating it twice.
  stagedDraftId: z.string().optional(),
});

export const ImportInputSchema = z.object({
  projectId: z.number(),
  projectName: z.string(),
  repositoryId: z.number(),
  folderId: z.number(),
  folderName: z.string(),
  templateId: z.number(),
  templateName: z.string(),
  stateId: z.number(),
  stateName: z.string(),
  maxOrder: z.number(),
  autoGenerateTags: z.boolean(),
  testCases: z.array(TestCaseInputSchema),
  fieldMappings: z.array(FieldMappingSchema),
  // API writers (bulk-create) fail a case on a custom field value, required
  // field or restricted field the UI would refuse; the generation flows keep
  // their best-effort behaviour and drop a value they can't store.
  strictFieldValues: z.boolean().optional(),
  source: z.enum(RepositoryCaseSource).optional(),
  // Issue linking (optional)
  issue: z
    .object({
      externalId: z.string(),
      integrationId: z.number(),
      issueKey: z.string(),
      title: z.string(),
      description: z.string().optional(),
      externalUrl: z.string().optional(),
    })
    .optional(),
  // Link every imported case to an EXISTING internal Issue by id (used by the
  // milestone Generate flow, where the Issue already exists). Mutually
  // exclusive with `issue` (which upserts an external issue). Project-scoped
  // on lookup so a crafted id can't link cases to another project's issue.
  linkIssueId: z.number().optional(),
  // When set, land all imported cases in a folder with this name instead of
  // `folderId` — create-or-reuse it under `parentId` (null = repository root).
  // Used by the milestone Generate flow to group each issue's cases in its own
  // folder without pre-creating (and orphaning) it on cancel.
  destinationFolder: z
    .object({
      name: z.string(),
      parentId: z.number().nullable(),
    })
    .optional(),
});

export type ImportInput = z.infer<typeof ImportInputSchema>;

/**
 * Per-input-case outcome, keyed by the caller-assigned `id` on each
 * `TestCaseInputSchema` entry. Additive output: existing callers (the import
 * wizard, the Jira panel) ignore it; the bulk-create route consumes it to
 * report partial-failure status per case without re-deriving it from the
 * name-keyed `errors` array.
 */
export interface ImportCaseResult {
  id: string;
  name: string;
  status: "success" | "error";
  /** Present on success — the created (or restored) RepositoryCases id. */
  caseId?: number;
  /** Present on error — the failure message for this single case. */
  error?: string;
}

export interface ImportResult {
  status: "success" | "error";
  message?: string;
  importedCount: number;
  importedIds: number[];
  errors: string[];
  results: ImportCaseResult[];
}

/** Author identity for the imported cases (caller-resolved, not session-bound). */
export interface ImportAuthor {
  userId: string;
  userName: string;
  /**
   * False when the author may not set restricted fields: such a field then
   * keeps the value a new case starts with, and in strict mode a different
   * value is refused. System writers leave it unset.
   */
  canEditRestrictedFields?: boolean;
  /**
   * The author's system access. A system admin creates a case directly in
   * a review-gated state, as the editors let them pick one; anyone else is
   * remapped to the last state before the gate.
   */
  access?: string | null;
  /**
   * False when the author may not create tags: names that match no existing
   * tag are then left off the case. System writers leave it unset.
   */
  mayCreateTags?: boolean;
  /**
   * False when the author may not add or edit issues: the cases are then
   * created without their issue links, and no issue is created for them. A
   * link to a requirement is kept, as it follows the permission on the case.
   * System writers leave it unset.
   */
  mayEditIssues?: boolean;
}

/** The case field a `fieldValuesById` key names: digits only, read one way. */
function caseFieldIdOfKey(key: string): number | null {
  return /^[0-9]+$/.test(key) ? Number(key) : null;
}

export function convertStepToTipTap(value: any) {
  if (typeof value === "string") {
    return ensureTipTapJSON(value);
  }
  return value || emptyEditorContent;
}

/**
 * Find-or-create-or-restore a repository folder by (project, repo, parent,
 * name). `parentId` may be null (repository root), so this uses `findFirst`
 * rather than a compound-key `findUnique` (which can't match on a null member).
 * A soft-deleted match is restored rather than duplicated.
 */
async function findOrCreateFolder(
  tx: TxClient,
  params: {
    projectId: number;
    repositoryId: number;
    parentId: number | null;
    name: string;
    creatorId: string;
    order: number;
  }
): Promise<{ id: number }> {
  const { projectId, repositoryId, parentId, name, creatorId, order } = params;
  const base = { projectId, repositoryId, parentId, name };

  const existingActive = await tx.repositoryFolders.findFirst({
    where: { ...base, isDeleted: false },
    select: { id: true },
  });
  if (existingActive) return existingActive;

  const existingDeleted = await tx.repositoryFolders.findFirst({
    where: { ...base, isDeleted: true },
    select: { id: true },
  });
  if (existingDeleted) {
    return tx.repositoryFolders.update({
      where: { id: existingDeleted.id },
      data: { isDeleted: false, order },
      select: { id: true },
    });
  }

  return tx.repositoryFolders.create({
    data: { name, projectId, repositoryId, parentId, creatorId, order },
    select: { id: true },
  });
}

/**
 * Persist a batch of generated test cases (and, optionally, link them to an
 * external issue) on behalf of `author`. This is the shared core behind both
 * the session-bound `importGeneratedTestCases` server action and the
 * Forge-API-key-authenticated Jira panel endpoint — the only difference
 * between the two callers is how the author identity is resolved.
 */
export async function persistGeneratedTestCases(
  input: ImportInput,
  author: ImportAuthor
): Promise<ImportResult> {
  // Server actions restore NaN / Infinity from the wire; the JSON columns take neither.
  const parseResult = ImportInputSchema.safeParse(
    JSON.parse(JSON.stringify(input))
  );
  if (!parseResult.success) {
    return {
      status: "error",
      message: "Invalid input data",
      importedCount: 0,
      importedIds: [],
      errors: parseResult.error.issues.map(
        (i) => `${i.path.join(".")}: ${i.message}`
      ),
      results: [],
    };
  }

  const data = parseResult.data;
  const userId = author.userId;
  const userName = author.userName;
  const errors: string[] = [];
  const importedIds: number[] = [];
  const results: ImportCaseResult[] = [];
  let importedCount = 0;

  try {
    // Build a field mapping lookup for quick access
    const fieldMappingsByName = new Map(
      data.fieldMappings.map((fm) => [fm.fieldName, fm])
    );

    await auditedTransaction(async (tx) => {
      // The restricted fields this author may not set. Which fields those
      // are comes from the database, never from the request's own mappings.
      const lockedFields =
        author.canEditRestrictedFields === false
          ? await loadLockedRestrictedCaseFields(tx as any, [
              ...data.fieldMappings.map((fm) => fm.caseFieldId),
              ...data.testCases.flatMap((testCase) =>
                Object.keys(testCase.fieldValuesById ?? {}).flatMap(
                  (key) => caseFieldIdOfKey(key) ?? []
                )
              ),
            ])
          : new Map();

      // The shared step groups the cases name that are this project's own.
      const namedStepGroupIds = [
        ...new Set(
          data.testCases.flatMap((testCase) =>
            (testCase.steps ?? []).flatMap(
              (step) => step.sharedStepGroupId ?? []
            )
          )
        ),
      ];
      const projectStepGroupIds = new Set(
        namedStepGroupIds.length === 0
          ? []
          : (
              await tx.sharedStepGroup.findMany({
                where: {
                  id: { in: namedStepGroupIds },
                  projectId: data.projectId,
                  isDeleted: false,
                },
                select: { id: true },
              })
            ).map((group) => group.id)
      );

      // Upsert issue once if needed
      let sharedIssue: {
        id: number;
        name: string;
        externalId: string | null;
      } | null = null;
      const linksIssues = author.mayEditIssues !== false;
      if (data.issue && !linksIssues) {
        sharedIssue = await tx.issue.findFirst({
          where: {
            externalId: data.issue.externalId,
            integrationId: data.issue.integrationId,
            isRequirement: true,
            isDeleted: false,
          },
          select: { id: true, name: true, externalId: true },
        });
      } else if (data.issue) {
        // The ninth PROV-06 site: this transaction is opened on the hooked
        // base client (auditedTransaction), which carries side-effect hooks
        // but no policy plugin, so the field-level requirement-lock deny
        // never fires on it either. `tx` (not `baseDb`) is passed through so
        // the write stays inside this caller's audited transaction.
        sharedIssue = await upsertLinkedIssueShell(tx, {
          externalId: data.issue.externalId,
          integrationId: data.issue.integrationId,
          create: {
            name: data.issue.issueKey,
            title: data.issue.title,
            description: data.issue.description || "",
            externalKey: data.issue.issueKey,
            externalId: data.issue.externalId,
            externalUrl: data.issue.externalUrl,
            projectId: data.projectId,
            integrationId: data.issue.integrationId,
            createdById: userId,
          },
          update: {
            title: data.issue.title,
            externalKey: data.issue.issueKey,
            externalUrl: data.issue.externalUrl,
          },
          select: { id: true, name: true, externalId: true },
        });
      } else if (data.linkIssueId) {
        // Milestone Generate flow: the Issue already exists — link by id.
        // Project-scoped so a crafted id can't reach another project's issue.
        // Fail-soft: an unresolved id simply leaves the cases unlinked.
        sharedIssue = await tx.issue.findFirst({
          where: {
            id: data.linkIssueId,
            isDeleted: false,
            ...(linksIssues ? {} : { isRequirement: true }),
            ...issueInProjectWhere(data.projectId),
          },
          select: { id: true, name: true, externalId: true },
        });
      }

      // The issue ids the cases name that an author without the Issues
      // permission may still link: the requirements among them.
      const namedIssueIds = [
        ...new Set(data.testCases.flatMap((tc) => tc.issueIds ?? [])),
      ];
      const foreignIssueIds = new Set(
        namedIssueIds.length === 0
          ? []
          : (
              await tx.issue.findMany({
                where: {
                  id: { in: namedIssueIds },
                  ...issueOfAnotherProjectWhere(data.projectId),
                },
                select: { id: true },
              })
            ).map((issue) => issue.id)
      );
      const linkableIssueIds =
        linksIssues || namedIssueIds.length === 0
          ? null
          : new Set(
              (
                await tx.issue.findMany({
                  where: { id: { in: namedIssueIds }, isRequirement: true },
                  select: { id: true },
                })
              ).map((issue) => issue.id)
            );

      // Upsert all unique tags upfront if autoGenerateTags is enabled
      const tagMap = new Map<string, number>();
      if (data.autoGenerateTags) {
        const allTagNames = new Set<string>();
        for (const tc of data.testCases) {
          if (tc.tags) {
            for (const t of tc.tags) {
              allTagNames.add(t.trim());
            }
          }
        }
        for (const tagName of allTagNames) {
          if (author.mayCreateTags === false) {
            // Creating a tag takes Add/Edit on Tags; without it only the
            // tags that already exist are put on the cases.
            const existing = await tx.tags.findFirst({
              where: { name: tagName, isDeleted: false },
              select: { id: true },
            });
            if (existing) tagMap.set(tagName, existing.id);
            continue;
          }
          const tag = await tx.tags.upsert({
            where: { name: tagName },
            create: { name: tagName, isDeleted: false },
            update: {},
            select: { id: true },
          });
          tagMap.set(tagName, tag.id);
        }
      }

      // For URL-generated cases with multiple source pages, create subfolders
      const sourceUrls = new Set(
        data.testCases
          .map((tc) => tc.sourceUrl)
          .filter((url): url is string => !!url)
      );
      const folderIdBySourceUrl = new Map<string, number>();
      // Version snapshots record the folder each case actually lands in;
      // callers' `folderName` can be a placeholder rather than the real name.
      const folderNameById = new Map<number, string>();

      if (sourceUrls.size > 1) {
        // Multiple pages — create a subfolder per page
        let folderOrder = 0;
        for (const url of sourceUrls) {
          // Derive folder name from URL: use path or hostname
          let folderName: string;
          try {
            const parsed = new URL(url);
            const pathPart = parsed.pathname === "/" ? "" : parsed.pathname;
            folderName = pathPart
              ? pathPart
                  .replace(/^\//, "")
                  .replace(/\/$/, "")
                  .replace(/\//g, " - ")
              : parsed.hostname;
          } catch {
            folderName = url.slice(0, 100);
          }
          // Sanitize: remove special chars, limit length
          folderName =
            folderName
              .replace(/[<>:"/\\|?*]/g, "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 100) || "Page";

          // Find existing folder (active or soft-deleted) and reuse/restore it,
          // or create a new one if none exists.
          const existingActive = await tx.repositoryFolders.findUnique({
            where: {
              projectId_repositoryId_parentId_name_isDeleted: {
                projectId: data.projectId,
                repositoryId: data.repositoryId,
                parentId: data.folderId,
                name: folderName,
                isDeleted: false,
              },
            },
            select: { id: true },
          });

          let folder: { id: number };
          if (existingActive) {
            folder = existingActive;
          } else {
            // Check for a soft-deleted folder with the same name and restore it
            const existingDeleted = await tx.repositoryFolders.findUnique({
              where: {
                projectId_repositoryId_parentId_name_isDeleted: {
                  projectId: data.projectId,
                  repositoryId: data.repositoryId,
                  parentId: data.folderId,
                  name: folderName,
                  isDeleted: true,
                },
              },
              select: { id: true },
            });

            if (existingDeleted) {
              // Restore the soft-deleted folder
              folder = await tx.repositoryFolders.update({
                where: { id: existingDeleted.id },
                data: { isDeleted: false, order: folderOrder++ },
                select: { id: true },
              });
            } else {
              // Create a new folder
              folder = await tx.repositoryFolders.create({
                data: {
                  name: folderName,
                  projectId: data.projectId,
                  repositoryId: data.repositoryId,
                  parentId: data.folderId,
                  creatorId: userId,
                  order: folderOrder++,
                },
                select: { id: true },
              });
            }
          }
          folderIdBySourceUrl.set(url, folder.id);
          folderNameById.set(folder.id, folderName);
        }
      }

      // Milestone Generate flow: land all cases in a single named folder
      // (create-or-reuse), overriding `folderId`. Mutually exclusive with the
      // URL multi-page subfolder logic above — the issue flow has no sourceUrl.
      let resolvedTargetFolderId = data.folderId;
      let resolvedFolderName = data.folderName;
      if (data.destinationFolder) {
        const folder = await findOrCreateFolder(tx, {
          projectId: data.projectId,
          repositoryId: data.repositoryId,
          parentId: data.destinationFolder.parentId,
          name: data.destinationFolder.name,
          creatorId: userId,
          order: 0,
        });
        resolvedTargetFolderId = folder.id;
        resolvedFolderName = data.destinationFolder.name;
      } else {
        const target = await tx.repositoryFolders.findUnique({
          where: { id: data.folderId },
          select: { name: true },
        });
        if (target) resolvedFolderName = target.name;
      }

      // Strict-transitive gate: if the caller picked a state at or past
      // the first gated state in this project's CASES scope, remap to the
      // default state. The schema gate only fires on `update`, so without
      // this remap a server-action create could birth a case beyond a
      // gate without any approval.
      const effectiveStateId =
        (await resolveCreateStateRemap(
          tx,
          data.projectId,
          WorkflowScope.CASES,
          data.stateId,
          author.access
        )) ?? data.stateId;
      let effectiveStateName = data.stateName;
      if (effectiveStateId !== data.stateId) {
        const remapped = await tx.workflows.findUnique({
          where: { id: effectiveStateId },
          select: { name: true },
        });
        effectiveStateName = remapped?.name ?? data.stateName;
      }

      for (const testCase of data.testCases) {
        // Each case gets its own savepoint. Without it a failing case left its
        // earlier writes behind, and a failed statement aborted the whole
        // transaction: every later case failed, and COMMIT silently rolled
        // back the cases already reported as created.
        await tx.$executeRawUnsafe("SAVEPOINT import_case");
        try {
          const calculatedOrder = data.maxOrder + importedCount + 1;
          // Use subfolder if one was created for this page, otherwise use the
          // resolved target folder (the per-issue folder when destinationFolder
          // is set, else the caller's folderId).
          const targetFolderId = testCase.sourceUrl
            ? (folderIdBySourceUrl.get(testCase.sourceUrl) ??
              resolvedTargetFolderId)
            : resolvedTargetFolderId;

          // Resolve tag connects: prefer explicit IDs, fall back to autoGenerateTags map
          const tagConnects = testCase.tagIds?.length
            ? testCase.tagIds.map((id) => ({ id }))
            : data.autoGenerateTags && testCase.tags?.length
              ? testCase.tags
                  .map((t) => tagMap.get(t.trim()))
                  .filter((id): id is number => id != null)
                  .map((id) => ({ id }))
              : [];

          // Resolve issue connects: prefer explicit IDs, fall back to sharedIssue
          const issueConnects = testCase.issueIds?.length
            ? testCase.issueIds
                .filter((id) => linkableIssueIds?.has(id) ?? true)
                .map((id) => ({ id }))
            : sharedIssue
              ? [{ id: sharedIssue.id }]
              : [];

          if (testCase.issueIds?.some((id) => foreignIssueIds.has(id))) {
            throw new Error("The case names an issue of another project.");
          }
          if (
            testCase.steps?.some(
              (step) =>
                step.sharedStepGroupId != null &&
                !projectStepGroupIds.has(step.sharedStepGroupId)
            )
          ) {
            throw new Error(
              "A step names a shared step group that is not in this project."
            );
          }

          // The staged case this one comes from, looked up as the author's
          // own live staged case so a stale or foreign id cannot create a
          // second copy of a case that already exists.
          const stagedDraft = testCase.stagedDraftId
            ? await tx.caseDraft.findFirst({
                where: {
                  id: testCase.stagedDraftId,
                  userId,
                  isSaved: true,
                  isDeleted: false,
                },
                select: { id: true, createdAt: true },
              })
            : null;
          if (testCase.stagedDraftId && !stagedDraft) {
            throw new Error(
              "The staged case no longer exists; it may already have been created."
            );
          }

          // 1. Create the repository case. The (projectId, name, className,
          // source) unique index never fires here: className is null, and
          // Postgres treats nulls as distinct.
          const caseName = testCase.name.slice(0, 255);
          const caseSource = data.source ?? RepositoryCaseSource.API;
          const newCase = await tx.repositoryCases.create({
            data: {
              projectId: data.projectId,
              name: caseName,
              source: caseSource,
              repositoryId: data.repositoryId,
              folderId: targetFolderId,
              templateId: data.templateId,
              stateId: effectiveStateId,
              order: calculatedOrder,
              creatorId: userId,
              automated: testCase.automated ?? false,
              estimate: testCase.estimate,
              currentVersion: 1,
              ...(stagedDraft ? { stagedAt: stagedDraft.createdAt } : {}),
            },
            select: { id: true },
          });

          // Retire the staged case, pointing it at the case it became. Inside
          // the savepoint, so a case that fails further down leaves its
          // staged case in the list.
          if (stagedDraft) {
            await tx.caseDraft.update({
              where: { id: stagedDraft.id },
              data: {
                isDeleted: true,
                deletedAt: new Date(),
                deletedById: userId,
                caseId: newCase.id,
              },
            });
          }

          // Link tags/issues through the explicit join models. The implicit
          // m2m `connect` syntax was replaced by RepositoryCaseTag /
          // RepositoryCaseIssue rows; `skipDuplicates` keeps the additive
          // semantics of `connect` when restoring a soft-deleted case that
          // already carried some of these links.
          if (issueConnects.length) {
            await tx.repositoryCaseIssue.createMany({
              data: issueConnects.map(({ id }) => ({
                caseId: newCase.id,
                issueId: id,
              })),
              skipDuplicates: true,
            });
          }
          if (tagConnects.length) {
            await tx.repositoryCaseTag.createMany({
              data: tagConnects.map(({ id }) => ({
                caseId: newCase.id,
                tagId: id,
              })),
              skipDuplicates: true,
            });
          }

          // 2. Create attachments (must exist before version snapshot embeds them)
          let attachmentsForVersion: Array<{
            id: number;
            testCaseId: number;
            url: string;
            name: string;
            note: string;
            isDeleted: boolean;
            mimeType: string;
            size: string;
            createdAt: string;
            createdById: string;
          }> = [];
          if (testCase.attachments?.length) {
            const createdAttachments = await Promise.all(
              testCase.attachments.map((a) =>
                tx.attachments.create({
                  data: {
                    testCaseId: newCase.id,
                    url: a.url,
                    name: a.name,
                    note: a.note ?? "",
                    mimeType: a.mimeType,
                    size: BigInt(a.size),
                    createdById: userId,
                  },
                  select: {
                    id: true,
                    url: true,
                    name: true,
                    note: true,
                    mimeType: true,
                    size: true,
                    createdAt: true,
                    createdById: true,
                  },
                })
              )
            );
            attachmentsForVersion = createdAttachments.map((a) => ({
              id: a.id,
              testCaseId: newCase.id,
              url: a.url,
              name: a.name,
              note: a.note ?? "",
              isDeleted: false,
              mimeType: a.mimeType,
              size: a.size.toString(),
              createdAt: a.createdAt.toISOString(),
              createdById: a.createdById,
            }));
          }

          // 3. Prepare version data
          // Version 1 must equal the case as imported, so the snapshot runs
          // the SAME conversion as the Steps rows written in step 6. The
          // version used to have its own wrapper that turned a serialized
          // `{"type":"doc"…}` string into literal paragraph text, so a caller
          // that passed Tiptap JSON as a string got a readable case and a
          // version page full of raw JSON.
          const resolvedStepsForVersion =
            testCase.steps?.map((step) => ({
              step: convertStepToTipTap(step.step),
              expectedResult: convertStepToTipTap(step.expectedResult),
            })) || [];

          // Tags and issues are read back from the join rows created above
          // rather than re-derived from the input. The old derivation only
          // saw `versionTags` / `versionIssues` (modal-add) or the
          // `autoGenerateTags` name list, so a caller passing resolved
          // `tagIds` / `issueIds` — which is what bulk-create does — got a
          // case with tags and a snapshot claiming it had none.
          const linkedTags = await tx.repositoryCaseTag.findMany({
            where: { caseId: newCase.id },
            select: { tag: { select: { name: true } } },
          });
          const linkedIssues = await tx.repositoryCaseIssue.findMany({
            where: { caseId: newCase.id },
            select: {
              issue: { select: { id: true, name: true, externalId: true } },
            },
          });

          // The client's list names the issues it asked for; when some were
          // left off, the version records the links that were made.
          const issuesDataForVersion =
            linkableIssueIds === null && testCase.versionIssues?.length
              ? testCase.versionIssues
              : linkedIssues.map(
                  (link: {
                    issue: {
                      id: number;
                      name: string;
                      externalId: string | null;
                    };
                  }) => link.issue
                );

          const tagNamesForVersion = testCase.versionTags?.length
            ? testCase.versionTags
            : linkedTags.map(
                (link: { tag: { name: string } }) => link.tag.name
              );

          // 4. Create version
          const newVersion = await tx.repositoryCaseVersions.create({
            data: {
              repositoryCaseId: newCase.id,
              staticProjectId: data.projectId,
              staticProjectName: data.projectName,
              projectId: data.projectId,
              repositoryId: data.repositoryId,
              folderId: targetFolderId,
              folderName:
                folderNameById.get(targetFolderId) ?? resolvedFolderName,
              templateId: data.templateId,
              templateName: data.templateName,
              name: testCase.name.slice(0, 255),
              stateId: effectiveStateId,
              stateName: effectiveStateName,
              estimate: testCase.estimate ?? 0,
              order: calculatedOrder,
              creatorId: userId,
              creatorName: userName,
              automated: testCase.automated ?? false,
              isArchived: false,
              isDeleted: false,
              version: 1,
              steps: resolvedStepsForVersion,
              attachments: attachmentsForVersion,
              tags: tagNamesForVersion,
              issues: issuesDataForVersion,
            },
            select: { id: true },
          });

          // 5. Batch create field values and version values
          const fieldValueData: {
            testCaseId: number;
            fieldId: number;
            value: any;
          }[] = [];
          const fieldVersionValueData: {
            versionId: number;
            field: string;
            value: any;
          }[] = [];

          if (testCase.fieldValuesById) {
            // ID-keyed path (modal-add) — values pre-processed by caller
            for (const [fieldIdStr, fieldValue] of Object.entries(
              testCase.fieldValuesById
            )) {
              const fieldId = caseFieldIdOfKey(fieldIdStr);
              if (fieldId === null || fieldValue == null) continue;
              fieldValueData.push({
                testCaseId: newCase.id,
                fieldId,
                value: fieldValue,
              });
            }
          } else {
            // Name-keyed path (generation flows, bulk-create) — resolve via
            // fieldMappings, storing each value in the shape the web UI does
            // and starting unset fields from the template's defaults.
            const strict = data.strictFieldValues === true;
            const provided = new Map<string, unknown>();
            for (const [fieldName, fieldValue] of Object.entries(
              testCase.fieldValues
            )) {
              const mapping = fieldMappingsByName.get(fieldName);
              if (!mapping || mapping.fieldType === "Steps") continue;
              if (fieldValue == null) continue;
              // A restricted field the author may not set is held to its
              // starting value below, from the database's own field list.
              const coerced = coerceCaseFieldValue(mapping, fieldValue);
              if (!coerced.ok) {
                if (strict) throw new Error(coerced.error);
                continue;
              }
              provided.set(fieldName, coerced.value);
            }

            for (const mapping of data.fieldMappings) {
              if (mapping.fieldType === "Steps") continue;
              const value = provided.has(mapping.fieldName)
                ? provided.get(mapping.fieldName)
                : defaultCaseFieldValue(mapping);
              if (
                strict &&
                mapping.isRequired &&
                isMissingValue(mapping, value)
              ) {
                throw new Error(
                  `Required custom field '${mapping.fieldName}' has no value.`
                );
              }
              if (value === undefined) continue;
              fieldValueData.push({
                testCaseId: newCase.id,
                fieldId: mapping.caseFieldId,
                value,
              });
              fieldVersionValueData.push({
                versionId: newVersion.id,
                field: mapping.fieldName,
                value,
              });
            }
          }

          // Version field values: prefer explicit list (modal-add) over wizard auto-derived
          if (testCase.versionFieldValues?.length) {
            for (const vfv of testCase.versionFieldValues) {
              if (vfv.value == null) continue;
              fieldVersionValueData.push({
                versionId: newVersion.id,
                field: vfv.field,
                value: vfv.value,
              });
            }
          }

          const heldValues = applyLockedRestrictedCaseFields(
            lockedFields,
            fieldValueData,
            fieldVersionValueData,
            data.strictFieldValues === true
          );
          if (heldValues.values.length > 0) {
            await tx.caseFieldValues.createMany({ data: heldValues.values });
          }
          if (heldValues.versionValues.length > 0) {
            await tx.caseFieldVersionValues.createMany({
              data: heldValues.versionValues,
            });
          }

          // 6. Batch create steps
          if (testCase.steps && testCase.steps.length > 0) {
            const parameterNames = (testCase.parameters ?? []).map(
              (parameter) => parameter.name
            );
            const toStepDocument = (value: unknown) =>
              linkParameterReferences(
                convertStepToTipTap(value),
                parameterNames
              );
            const stepData = testCase.steps.map((step, stepIndex) => ({
              testCaseId: newCase.id,
              step: toStepDocument(step.step),
              expectedResult: toStepDocument(step.expectedResult),
              order: stepIndex,
              sharedStepGroupId: step.sharedStepGroupId ?? null,
            }));
            await tx.steps.createMany({ data: stepData });
          }

          // 7. Inline parameters + dataset (AddCase modal path; PARAM-AddCase)
          if (testCase.parameters?.length) {
            const seen = new Set<string>();
            for (const p of testCase.parameters) {
              if (seen.has(p.name)) {
                throw new Error(
                  `Duplicate parameter name "${p.name}" on "${testCase.name}"`
                );
              }
              seen.add(p.name);
              if (
                p.type === "SELECT" &&
                !(
                  Array.isArray(p.allowedValuesJson) &&
                  p.allowedValuesJson.length > 0
                )
              ) {
                throw new Error(
                  `Parameter "${p.name}" on "${testCase.name}" is a SELECT and needs at least one allowed value`
                );
              }
            }
            await tx.testCaseParameter.createMany({
              data: testCase.parameters.map((p, order) => {
                const base = {
                  testCaseId: newCase.id,
                  name: p.name,
                  type: p.type,
                  required: p.required ?? false,
                  sensitive: p.sensitive ?? false,
                  description: p.description ?? null,
                  order,
                };
                // v3 rejects raw `null` for the nullable Json column, and the
                // model @@validate checks `allowedValuesJson == null` (a DbNull
                // sentinel isn't `== null`), so omit it when absent.
                return p.allowedValuesJson != null
                  ? { ...base, allowedValuesJson: p.allowedValuesJson }
                  : base;
              }),
            });
            await tx.repositoryCases.update({
              where: { id: newCase.id },
              data: { hasParameters: true },
            });

            if (testCase.datasetRows?.length) {
              const shapes = testCase.parameters.map((p) => ({
                name: p.name,
                type: p.type,
                required: p.required ?? false,
                allowedValuesJson: p.allowedValuesJson,
              }));
              const sortedRows = [...testCase.datasetRows]
                .sort((a, b) => a.rowIndex - b.rowIndex)
                .map((row, index) => {
                  const cleaned = cleanRowValues(shapes, row.values);
                  if (!cleaned.ok) {
                    throw new Error(
                      `Row ${index + 1} of "${testCase.name}" has a value that parameter "${cleaned.parameter}" does not accept`
                    );
                  }
                  return { ...row, values: cleaned.values };
                });
              const dataset = await tx.dataSet.create({
                data: {
                  projectId: data.projectId,
                  ownerCaseId: newCase.id,
                  name: `${testCase.name} dataset`.slice(0, 255),
                  isShared: false,
                  createdById: userId,
                },
                select: { id: true },
              });
              await tx.dataSetVersion.create({
                data: {
                  dataSetId: dataset.id,
                  version: 1,
                  parametersJson: testCase.parameters.map((p) => ({
                    name: p.name,
                    type: p.type,
                    required: p.required ?? false,
                    sensitive: p.sensitive ?? false,
                  })),
                  rowsJson: sortedRows.map((r) => ({
                    rowIndex: r.rowIndex,
                    label: r.label ?? null,
                    values: r.values as never,
                  })),
                  rowCount: sortedRows.length,
                  createdById: userId,
                },
              });
              await tx.dataSetRow.createMany({
                data: sortedRows.map((r) => ({
                  dataSetId: dataset.id,
                  rowIndex: r.rowIndex,
                  label: r.label ?? null,
                  valuesJson: r.values as never,
                })),
              });
            }
          } else if (testCase.datasetRows?.length) {
            throw new Error(
              `"${testCase.name}" sent datasetRows without parameters — dataset columns require a parameter schema`
            );
          }

          await tx.$executeRawUnsafe("RELEASE SAVEPOINT import_case");
          importedIds.push(newCase.id);
          importedCount++;
          results.push({
            id: testCase.id,
            name: testCase.name,
            status: "success",
            caseId: newCase.id,
          });
        } catch (error) {
          // Undo this case only. If even that fails the transaction is
          // unusable, so let it abort rather than report anything as created.
          await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT import_case");
          await tx.$executeRawUnsafe("RELEASE SAVEPOINT import_case");
          const msg = error instanceof Error ? error.message : String(error);
          errors.push(`Failed to import "${testCase.name}": ${msg}`);
          results.push({
            id: testCase.id,
            name: testCase.name,
            status: "error",
            error: msg,
          });
        }
      }
    });

    return {
      status: "success",
      importedCount,
      importedIds,
      errors,
      results,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      status: "error",
      message: `Import failed: ${msg}`,
      importedCount,
      importedIds,
      errors,
      results,
    };
  }
}
