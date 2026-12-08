import type { Projects } from "~/zenstack/models";
import { rawDb as defaultDb } from "~/lib/rawDb";
import { SearchableEntityType } from "~/types/search";
import { extractTextFromNode } from "~/utils/extractTextFromJson";
import { resolveSearchDb } from "./searchTenant";
import {
  getElasticsearchClient,
  getEntityIndexName,
} from "./unifiedElasticsearchService";

type DbClientType = typeof defaultDb;

/**
 * Type for project with all required relations for indexing
 */
type ProjectForIndexing = Projects & {
  creator: { name: string; image?: string | null };
};

/**
 * Index a single project to Elasticsearch
 * @param project - The project to index
 * @param tenantId - Optional tenant ID for multi-tenant mode
 */
export async function indexProject(
  project: ProjectForIndexing,
  tenantId?: string
): Promise<void> {
  const client = getElasticsearchClient();
  if (!client) {
    throw new Error("Elasticsearch client not available");
  }

  const indexName = getEntityIndexName(SearchableEntityType.PROJECT, tenantId);

  const noteText = project.note ? extractTextFromNode(project.note) : "";
  const docsText = project.docs ? extractTextFromNode(project.docs) : "";

  const searchableContent = [project.name, noteText, docsText].join(" ");

  const document = {
    id: project.id,
    name: project.name,
    iconUrl: project.iconUrl,
    note: noteText,
    docs: docsText,
    isDeleted: project.isDeleted,
    createdAt: project.createdAt,
    createdById: project.createdBy,
    createdByName: project.creator.name,
    createdByImage: project.creator.image,
    searchableContent,
  };

  await client.index({
    index: indexName,
    id: project.id.toString(),
    document,
    refresh: true,
  });
}

/**
 * Delete a project from Elasticsearch
 * @param projectId - The ID of the project to delete
 * @param tenantId - Optional tenant ID for multi-tenant mode
 */
export async function deleteProjectFromIndex(
  projectId: number,
  tenantId?: string
): Promise<void> {
  const client = getElasticsearchClient();
  if (!client) {
    console.warn("Elasticsearch client not available");
    return;
  }

  const indexName = getEntityIndexName(SearchableEntityType.PROJECT, tenantId);

  try {
    await client.delete({
      index: indexName,
      id: projectId.toString(),
      refresh: true,
    });
  } catch (error: any) {
    if (error.meta?.statusCode !== 404) {
      console.error("Failed to delete project from index:", error);
    }
  }
}

/**
 * Sync a single project to Elasticsearch
 * @param projectId - The ID of the project to sync
 * @param tenantId - Optional tenant ID for multi-tenant mode
 * @param dbClient - Optional client for tenant-specific queries
 */
export async function syncProjectToElasticsearch(
  projectId: number,
  tenantId?: string,
  dbClient?: DbClientType
): Promise<boolean> {
  const client = getElasticsearchClient();
  if (!client) {
    console.warn("Elasticsearch client not available");
    return false;
  }

  try {
    const project = await resolveSearchDb(dbClient).projects.findUnique({
      where: { id: projectId },
      include: {
        creator: true,
      },
    });

    if (!project) {
      console.warn(`Project ${projectId} not found`);
      return false;
    }

    // Index project including deleted ones (filtering happens at search time based on admin permissions)

    // Index the project
    await indexProject(project, tenantId);
    return true;
  } catch (error) {
    console.error(`Failed to sync project ${projectId}:`, error);
    return false;
  }
}

/**
 * Sync all projects to Elasticsearch
 * @param dbClient - Optional Prisma client for tenant-specific queries
 * @param tenantId - Optional tenant ID for multi-tenant mode
 */
export async function syncAllProjectsToElasticsearch(
  dbClient?: DbClientType,
  tenantId?: string
): Promise<void> {
  const client = getElasticsearchClient();
  if (!client) {
    console.warn("Elasticsearch client not available");
    return;
  }

  const rawDb = resolveSearchDb(dbClient);
  const indexName = getEntityIndexName(SearchableEntityType.PROJECT, tenantId);

  console.log(
    `Starting project sync${tenantId ? ` (tenant: ${tenantId})` : ""}`
  );

  const projects = await rawDb.projects.findMany({
    where: {
      // Include deleted items (filtering happens at search time based on admin permissions)
    },
    include: {
      creator: true,
    },
  });

  if (projects.length === 0) {
    console.log("No projects to index");
    return;
  }

  const bulkBody = [];
  for (const project of projects) {
    const noteText = project.note ? extractTextFromNode(project.note) : "";
    const docsText = project.docs ? extractTextFromNode(project.docs) : "";

    const searchableContent = [project.name, noteText, docsText].join(" ");

    bulkBody.push({
      index: {
        _index: indexName,
        _id: project.id.toString(),
      },
    });

    bulkBody.push({
      id: project.id,
      name: project.name,
      iconUrl: project.iconUrl,
      note: noteText,
      docs: docsText,
      isDeleted: project.isDeleted,
      createdAt: project.createdAt,
      createdById: project.createdBy,
      createdByName: project.creator.name,
      createdByImage: project.creator.image,
      searchableContent,
    });
  }

  try {
    const response = await client.bulk({ operations: bulkBody, refresh: true });
    if (response.errors) {
      console.error("Bulk indexing errors:", response.errors);
    }
    console.log(`Successfully indexed ${projects.length} projects`);
  } catch (error) {
    console.error("Failed to index projects:", error);
  }
}
