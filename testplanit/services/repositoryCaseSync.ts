import { rawDb as defaultDb } from "../lib/rawDb";
import { extractTextFromNode } from "../utils/extractTextFromJson";
import {
  bulkIndexRepositoryCases,
  bulkUpdateRepositoryCaseFolder,
  deleteRepositoryCase,
  indexRepositoryCase,
} from "./elasticsearchIndexing";
import {
  createRepositoryCaseIndex,
  RepositoryCaseDocument,
} from "./elasticsearchService";
import { resolveSearchDb } from "./searchTenant";
import { buildCustomFieldDocuments } from "./unifiedElasticsearchService";

type DbClientType = typeof defaultDb;

/**
 * Safely extract text from a step field that might be JSON string or object
 */
function extractStepText(stepData: any): string {
  if (!stepData) return "";

  try {
    // If it's a string, try to parse it as JSON
    if (typeof stepData === "string") {
      const parsed = JSON.parse(stepData);
      return extractTextFromNode(parsed);
    }
    // Otherwise, assume it's already an object
    return extractTextFromNode(stepData);
  } catch {
    // If parsing fails, return the original string
    return typeof stepData === "string" ? stepData : "";
  }
}

/**
 * Build a repository case document for Elasticsearch from Prisma data
 */
export async function buildRepositoryCaseDocument(
  caseId: number,
  dbClient?: DbClientType
): Promise<RepositoryCaseDocument | null> {
  const rawDb = resolveSearchDb(dbClient);
  const repoCase = await rawDb.repositoryCases.findUnique({
    where: { id: caseId },
    include: {
      project: true,
      folder: true,
      template: true,
      state: {
        include: {
          icon: true,
          color: true,
        },
      },
      creator: true,
      caseTags: { include: { tag: true } },
      steps: {
        where: { isDeleted: false },
        orderBy: { order: "asc" },
        include: {
          sharedStepGroup: {
            include: {
              items: {
                orderBy: { order: "asc" },
              },
            },
          },
        },
      },
      caseFieldValues: {
        include: {
          field: {
            include: {
              type: true,
              fieldOptions: {
                include: {
                  fieldOption: {
                    include: {
                      icon: true,
                      iconColor: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });

  if (!repoCase) return null;

  // Build folder path
  const folderPath = await buildFolderPath(repoCase.folderId, rawDb);

  return {
    id: repoCase.id,
    projectId: repoCase.projectId,
    projectName: repoCase.project.name,
    projectIconUrl: repoCase.project.iconUrl,
    repositoryId: repoCase.repositoryId,
    folderId: repoCase.folderId,
    folderPath,
    templateId: repoCase.templateId,
    templateName: repoCase.template.templateName,
    name: repoCase.name,
    className: repoCase.className,
    source: repoCase.source,
    stateId: repoCase.stateId,
    stateName: repoCase.state.name,
    stateIcon: repoCase.state.icon.name,
    stateColor: repoCase.state.color.value,
    estimate: repoCase.estimate,
    forecastManual: repoCase.forecastManual,
    forecastAutomated: repoCase.forecastAutomated,
    riskScore: repoCase.riskScore,
    automated: repoCase.automated,
    isArchived: repoCase.isArchived,
    isDeleted: repoCase.isDeleted,
    createdAt: repoCase.createdAt,
    creatorId: repoCase.creatorId,
    creatorName: repoCase.creator.name,
    creatorImage: repoCase.creator.image,
    createdById: repoCase.creatorId,
    createdByName: repoCase.creator.name,
    createdByImage: repoCase.creator.image,
    tags: repoCase.caseTags.map((ct) => ({
      id: ct.tag.id,
      name: ct.tag.name,
    })),
    customFields: buildCustomFieldDocuments(
      repoCase.caseFieldValues.map((cfv) => ({
        fieldId: cfv.fieldId,
        field: {
          displayName: cfv.field.displayName,
          systemName: cfv.field.systemName,
          type: cfv.field.type ? { type: cfv.field.type.type } : undefined,
          fieldOptions: cfv.field.fieldOptions?.map((fo) => ({
            fieldOption: {
              id: fo.fieldOption.id,
              name: fo.fieldOption.name,
              icon: fo.fieldOption.icon
                ? { name: fo.fieldOption.icon.name }
                : undefined,
              iconColor: fo.fieldOption.iconColor
                ? { value: fo.fieldOption.iconColor.value }
                : undefined,
            },
          })),
        },
        value: cfv.value,
      }))
    )
      // Filter out empty values but preserve all field metadata
      .filter(
        (cf) => cf.value !== null && cf.value !== undefined && cf.value !== ""
      ),
    steps: repoCase.steps.flatMap((step): any[] => {
      // If this is a shared step, expand all items from the group
      if (step.sharedStepGroupId && step.sharedStepGroup) {
        return step.sharedStepGroup.items.map((item, index) => ({
          id: step.id * 1000 + index, // Generate unique ID for each shared step item
          order: step.order,
          step: extractStepText(item.step),
          expectedResult: extractStepText(item.expectedResult),
          isSharedStep: true,
          sharedStepGroupId: step.sharedStepGroupId,
          sharedStepGroupName: step.sharedStepGroup?.name,
        }));
      }
      // Regular step
      return [
        {
          id: step.id,
          order: step.order,
          step: extractStepText(step.step),
          expectedResult: extractStepText(step.expectedResult),
          isSharedStep: false,
          sharedStepGroupId: undefined,
          sharedStepGroupName: undefined,
        },
      ];
    }),
  };
}

/**
 * Build the full folder path for a folder
 */
async function buildFolderPath(
  folderId: number,
  rawDb: DbClientType = defaultDb
): Promise<string> {
  const folder = await rawDb.repositoryFolders.findUnique({
    where: { id: folderId },
    include: { parent: true },
  });

  if (!folder) return "/";

  const path = [folder.name];
  let current: any = folder;

  while (current.parent) {
    path.unshift(current.parent.name);
    const nextParent = await rawDb.repositoryFolders.findUnique({
      where: { id: current.parent.id },
      include: { parent: true },
    });
    if (!nextParent) break;
    current = nextParent;
  }

  return "/" + path.join("/");
}

/**
 * Sync a repository case to Elasticsearch after create/update
 */
export async function syncRepositoryCaseToElasticsearch(
  caseId: number,
  tenantId?: string,
  dbClient?: DbClientType
): Promise<boolean> {
  const doc = await buildRepositoryCaseDocument(caseId, dbClient);
  if (!doc) {
    // Case no longer exists (hard deleted) - remove from Elasticsearch
    await deleteRepositoryCase(caseId, tenantId);
    return true;
  }

  // Index all cases including deleted ones (they'll be filtered in search based on admin permissions)
  // Only exclude archived cases as they're typically not meant to be searchable
  if (doc.isArchived) {
    await deleteRepositoryCase(caseId, tenantId);
    return true;
  }

  return await indexRepositoryCase(doc, tenantId);
}

/**
 * Sync all repository cases for a project to Elasticsearch
 * @param projectId - The project ID to sync cases for
 * @param batchSize - Number of cases to process per batch
 * @param progressCallback - Optional callback for progress updates
 * @param dbClient - Optional Prisma client for tenant-specific queries
 * @param tenantId - Optional tenant ID for multi-tenant mode
 */
/**
 * Bulk variant of `syncRepositoryCaseToElasticsearch` for recompute paths
 * that change many cases at once (risk scoring): builds each document, then
 * ships them in one bulk request instead of one request per case.
 */
export async function syncRepositoryCasesToElasticsearch(
  caseIds: number[],
  tenantId?: string,
  dbClient?: DbClientType
): Promise<boolean> {
  if (caseIds.length === 0) return true;
  const documents: RepositoryCaseDocument[] = [];
  let ok = true;
  for (const caseId of caseIds) {
    const doc = await buildRepositoryCaseDocument(caseId, dbClient);
    if (doc) {
      documents.push(doc);
    } else {
      // Case hard-deleted since the recompute read it.
      await deleteRepositoryCase(caseId, tenantId);
    }
  }
  if (documents.length > 0) {
    ok = await bulkIndexRepositoryCases(documents, tenantId);
  }
  return ok;
}

/** The most cases one index request carries when a long list is synced. */
const SYNC_CHUNK = 200;

/**
 * `syncRepositoryCaseToElasticsearch` for a long list of cases, such as the
 * copies a bulk copy made. The documents are built one after another and
 * sent a request per SYNC_CHUNK cases, so the list holds one database
 * connection and one request at a time however long it is. An archived
 * case, or one whose row is gone, has its document removed, as the single
 * sync does.
 */
export async function syncRepositoryCasesInChunks(
  caseIds: readonly number[],
  tenantId?: string,
  dbClient?: DbClientType
): Promise<boolean> {
  let ok = true;
  for (let start = 0; start < caseIds.length; start += SYNC_CHUNK) {
    const documents: RepositoryCaseDocument[] = [];
    for (const caseId of caseIds.slice(start, start + SYNC_CHUNK)) {
      const doc = await buildRepositoryCaseDocument(caseId, dbClient);
      if (doc && !doc.isArchived) {
        documents.push(doc);
      } else {
        ok = (await deleteRepositoryCase(caseId, tenantId)) && ok;
      }
    }
    if (documents.length > 0) {
      ok = (await bulkIndexRepositoryCases(documents, tenantId)) && ok;
    }
  }
  return ok;
}

/** The most cases one folder update request names. */
const FOLDER_SYNC_CHUNK = 1000;

/**
 * Bring the index up to date after cases moved to `folderId`. A move changes
 * the folder and nothing else, so the documents get the new folder written
 * into them and are not rebuilt; a case with no document yet is indexed in
 * full, as any other update would have done, a request per chunk.
 */
export async function syncMovedRepositoryCasesToElasticsearch(
  caseIds: readonly number[],
  folderId: number,
  tenantId?: string,
  dbClient?: DbClientType
): Promise<boolean> {
  if (caseIds.length === 0) return true;
  const folderPath = await buildFolderPath(folderId, resolveSearchDb(dbClient));
  let ok = true;
  for (let start = 0; start < caseIds.length; start += FOLDER_SYNC_CHUNK) {
    const missing = await bulkUpdateRepositoryCaseFolder(
      caseIds.slice(start, start + FOLDER_SYNC_CHUNK),
      { folderId, folderPath },
      tenantId
    );
    if (missing === null) return false;
    // An archived case has no document on purpose, and stays without one.
    const documents: RepositoryCaseDocument[] = [];
    for (const caseId of missing) {
      const doc = await buildRepositoryCaseDocument(caseId, dbClient);
      if (doc && !doc.isArchived) documents.push(doc);
    }
    if (documents.length > 0) {
      ok = (await bulkIndexRepositoryCases(documents, tenantId)) && ok;
    }
  }
  return ok;
}

export async function syncProjectCasesToElasticsearch(
  projectId: number,
  batchSize: number = 100,
  progressCallback?: (
    processed: number,
    total: number,
    message: string
  ) => void | Promise<void>,
  dbClient?: DbClientType,
  tenantId?: string
): Promise<boolean> {
  const rawDb = resolveSearchDb(dbClient);
  try {
    // Ensure index exists
    await createRepositoryCaseIndex(rawDb, tenantId);

    const totalCases = await rawDb.repositoryCases.count({
      where: {
        projectId,
        isArchived: false, // Only exclude archived, include deleted items
      },
    });

    const message = `Syncing ${totalCases} cases for project ${projectId}...`;
    console.log(message);
    if (progressCallback) {
      await progressCallback(0, totalCases, message);
    }

    let processed = 0;

    while (true) {
      const cases = await rawDb.repositoryCases.findMany({
        where: {
          projectId,
          isArchived: false, // Only exclude archived, include deleted items
        },
        skip: processed,
        take: batchSize,
        orderBy: { id: "asc" },
      });

      if (cases.length === 0) {
        break;
      }

      // Build documents for this batch
      const documents: RepositoryCaseDocument[] = [];

      for (const caseItem of cases) {
        const doc = await buildRepositoryCaseDocument(caseItem.id, rawDb);
        if (doc) {
          documents.push(doc);
        }
      }

      // Bulk index this batch
      if (documents.length > 0) {
        const success = await bulkIndexRepositoryCases(documents, tenantId);
        if (!success) {
          console.error(`Failed to index batch starting at ${processed}`);
          return false;
        }
      }

      processed += cases.length;
      const progressMessage = `Indexed ${processed}/${totalCases} cases...`;
      console.log(progressMessage);
      if (progressCallback) {
        await progressCallback(processed, totalCases, progressMessage);
      }
    }

    const finalMessage = `Successfully synced ${processed} cases to Elasticsearch`;
    console.log(finalMessage);
    if (progressCallback) {
      await progressCallback(processed, totalCases, finalMessage);
    }
    return true;
  } catch (error) {
    console.error("Error syncing project cases to Elasticsearch:", error);
    return false;
  }
}

/**
 * Initialize Elasticsearch indexes on application startup
 * @param dbClient - Optional Prisma client for tenant-specific queries
 * @param tenantId - Optional tenant ID for multi-tenant mode
 */
export async function initializeElasticsearchIndexes(
  dbClient?: DbClientType,
  tenantId?: string
): Promise<void> {
  try {
    const created = await createRepositoryCaseIndex(dbClient, tenantId);
    if (created) {
      console.log(
        `Elasticsearch indexes initialized successfully${tenantId ? ` (tenant: ${tenantId})` : ""}`
      );
    }
  } catch (error) {
    console.error("Failed to initialize Elasticsearch indexes:", error);
  }
}
