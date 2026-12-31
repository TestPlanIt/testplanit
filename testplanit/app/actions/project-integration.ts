"use server";

import { runWithAuditContext } from "~/lib/auditContext";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { baseDb } from "~/lib/db";
import { syncService } from "~/lib/integrations/services/SyncService";
import { isProjectAdminFor } from "~/lib/services/areaPermission";
import {
  ensureIntegrationGrant,
  INTEGRATION_NOT_GRANTED_MESSAGE,
  integrationGrantScope,
  switchOffIntegrationProject,
} from "~/lib/services/connectionGrants";
import { getServerAuthSession } from "~/server/auth";

/**
 * Remove a single IntegrationProject mapping. When the removal leaves the
 * parent ProjectIntegration with zero active mappings, the parent is also
 * deactivated AND any inbound webhook for the project is hard-deleted.
 *
 * Why hard-delete: WebhookConfig.adapterType is locked to the parent
 * ProjectIntegration's provider (1:1 model). If the project no longer has
 * an active integration, the inbound webhook would either silently drop
 * incoming events or auto-create orphan rows for an unassigned provider.
 * WebhookConfig has no soft-delete column; FK cascades clean up dedup +
 * secrets rows (deliveries SetNull-cascade, retained for audit history).
 */
export async function removeIntegrationProjectMapping(
  integrationProjectId: string
): Promise<{
  success: boolean;
  error?: string;
  cascadedToParent: boolean;
  inboundWebhookDeletedCount: number;
}> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return {
      success: false,
      error: "Unauthorized",
      cascadedToParent: false,
      inboundWebhookDeletedCount: 0,
    };
  }

  return runWithAuditContext({ userId: session.user.id }, async () => {
    const mapping =
      typeof integrationProjectId === "string"
        ? await baseDb.integrationProject.findFirst({
            where: { id: integrationProjectId },
            include: {
              projectIntegration: {
                select: { id: true, projectId: true },
              },
            },
          })
        : null;
    if (!mapping || !mapping.projectIntegration) {
      return {
        success: false,
        error: "Integration mapping not found",
        cascadedToParent: false,
        inboundWebhookDeletedCount: 0,
      };
    }

    const { id: projectIntegrationId, projectId } = mapping.projectIntegration;

    const authorized = await authorizeProjectIntegrationManagement(
      projectId,
      session.user.id,
      session.user.access === "ADMIN"
    );
    if (!authorized) {
      return {
        success: false,
        error: "Forbidden",
        cascadedToParent: false,
        inboundWebhookDeletedCount: 0,
      };
    }

    return await auditedTransaction(async (tx) => {
      const outcome = await switchOffIntegrationProject(tx, {
        id: mapping.id,
        projectIntegrationId,
        projectId,
        isDefault: mapping.isDefault,
      });
      return { success: true, ...outcome };
    });
  }); // end runWithAuditContext
}

/**
 * Whether the caller can manage integrations for `projectId`: the project
 * admins the integration settings page opens for (`isProjectAdmin`).
 */
async function authorizeProjectIntegrationManagement(
  projectId: unknown,
  userId: string,
  isAdmin: boolean
): Promise<boolean> {
  if (typeof projectId !== "number" || !Number.isInteger(projectId)) {
    return false;
  }
  if (isAdmin) return true;
  return isProjectAdminFor(userId, projectId);
}

/**
 * Remove the project's ProjectIntegration entirely (the "Remove Integration"
 * top-level action). Hard-deletes inbound webhooks for the project as part
 * of the same transaction since the webhook adapter is locked to the
 * provider that's about to be unassigned.
 */
export async function removeProjectIntegration(
  projectIntegrationId: string
): Promise<{
  success: boolean;
  error?: string;
  inboundWebhookDeletedCount: number;
}> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return {
      success: false,
      error: "Unauthorized",
      inboundWebhookDeletedCount: 0,
    };
  }

  return runWithAuditContext({ userId: session.user.id }, async () => {
    const target =
      typeof projectIntegrationId === "string"
        ? await baseDb.projectIntegration.findFirst({
            where: { id: projectIntegrationId },
            select: { id: true, projectId: true },
          })
        : null;
    if (!target) {
      return {
        success: false,
        error: "Project integration not found",
        inboundWebhookDeletedCount: 0,
      };
    }

    const authorized = await authorizeProjectIntegrationManagement(
      target.projectId,
      session.user.id,
      session.user.access === "ADMIN"
    );
    if (!authorized) {
      return {
        success: false,
        error: "Forbidden",
        inboundWebhookDeletedCount: 0,
      };
    }

    return await auditedTransaction(async (tx) => {
      await tx.projectIntegration.delete({
        where: { id: target.id },
      });
      const deleted = await tx.webhookConfig.deleteMany({
        where: {
          projectId: target.projectId,
          direction: "INBOUND",
          codeRepositoryConfigId: null,
        },
      });
      return {
        success: true,
        inboundWebhookDeletedCount: deleted.count,
      };
    });
  }); // end runWithAuditContext
}

/**
 * Assign or switch the project's active issue integration. When the new
 * provider differs from the prior active provider, hard-deletes any inbound
 * webhook for the project — its adapter is locked to the old provider and
 * would mismatch the newly-assigned one.
 */
export async function switchProjectIntegration(input: {
  projectId: number;
  integrationId: number;
}): Promise<{
  success: boolean;
  error?: string;
  inboundWebhookDeletedCount: number;
  providerChanged: boolean;
  /**
   * Issues in the project left without an integration by an earlier delete,
   * now being checked against this one in the background.
   */
  unlinkedIssueCount?: number;
}> {
  const { projectId, integrationId } = input;

  const session = await getServerAuthSession();
  if (!session?.user) {
    return {
      success: false,
      error: "Unauthorized",
      inboundWebhookDeletedCount: 0,
      providerChanged: false,
    };
  }

  return runWithAuditContext({ userId: session.user.id }, async () => {
    const authorized = await authorizeProjectIntegrationManagement(
      projectId,
      session.user.id,
      session.user.access === "ADMIN"
    );
    if (!authorized) {
      return {
        success: false,
        error: "Forbidden",
        inboundWebhookDeletedCount: 0,
        providerChanged: false,
      };
    }

    const newIntegration = Number.isInteger(integrationId)
      ? await baseDb.integration.findFirst({
          where: { id: integrationId, status: "ACTIVE", isDeleted: false },
          select: { id: true, provider: true },
        })
      : null;
    if (!newIntegration) {
      return {
        success: false,
        error: "Integration not found or inactive",
        inboundWebhookDeletedCount: 0,
        providerChanged: false,
      };
    }

    // A system administrator's own link puts the project on a limited
    // integration's list; anyone else needs the project to be on it already.
    const isAdmin = session.user.access === "ADMIN";
    if (
      !isAdmin &&
      !(await integrationGrantScope(baseDb, integrationId, projectId)).granted
    ) {
      return {
        success: false,
        error: INTEGRATION_NOT_GRANTED_MESSAGE,
        inboundWebhookDeletedCount: 0,
        providerChanged: false,
      };
    }

    const switched = await auditedTransaction(async (tx) => {
      if (isAdmin) await ensureIntegrationGrant(tx, integrationId, projectId);
      const priorActive = await tx.projectIntegration.findFirst({
        where: { projectId, isActive: true },
        include: { integration: { select: { provider: true } } },
      });
      const priorProvider = priorActive?.integration?.provider ?? null;

      await tx.projectIntegration.updateMany({
        where: { projectId, isActive: true },
        data: { isActive: false },
      });

      const existing = await tx.projectIntegration.findFirst({
        where: { projectId, integrationId },
      });
      if (existing) {
        await tx.projectIntegration.update({
          where: { id: existing.id },
          data: { isActive: true },
        });
      } else {
        await tx.projectIntegration.create({
          data: { projectId, integrationId, isActive: true, config: {} },
        });
      }

      const providerChanged = priorProvider !== newIntegration.provider;
      let inboundWebhookDeletedCount = 0;
      if (providerChanged) {
        const deleted = await tx.webhookConfig.deleteMany({
          where: {
            projectId,
            direction: "INBOUND",
            codeRepositoryConfigId: null,
          },
        });
        inboundWebhookDeletedCount = deleted.count;
      }

      return {
        success: true,
        inboundWebhookDeletedCount,
        providerChanged,
      };
    });

    // The assignment stands whether or not the check can be queued.
    let unlinkedIssueCount = 0;
    try {
      ({ unlinkedIssueCount } = await syncService.queueUnlinkedIssueReconnect(
        session.user.id,
        integrationId,
        projectId,
        { dbClient: baseDb }
      ));
    } catch (error) {
      console.error("Failed to queue the unlinked issue check:", error);
    }
    return { ...switched, unlinkedIssueCount };
  }); // end runWithAuditContext
}
