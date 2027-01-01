"use server";

import { AuditAction } from "~/zenstack/models";
import bcrypt from "bcrypt";
import { getServerSession } from "next-auth";
import { getEnhancedDb } from "~/lib/auth/utils";
import { withActionAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { generateShareKey } from "~/lib/share-tokens";
import { isCrossProjectReportType } from "~/lib/reports/sharedReportPayload";
import {
  liveShareIsUnavailable,
  SHARE_CREATOR_STANDING_SELECT,
} from "~/lib/shareCreatorAccess";
import { authOptions } from "~/server/auth";

/**
 * Server action to prepare share link data
 * Generates share key and hashes password if needed
 *
 * NOT wrapped in withActionAuditContext — this action does not emit
 * audit events (no direct baseDb.auditLog.create, no hooked-model
 * mutations). Only audit-emitting actions need the ALS frame.
 */
export async function prepareShareLinkData(data: { password?: string | null }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    throw new Error("Authentication required");
  }

  const shareKey = generateShareKey();

  let passwordHash: string | null = null;
  if (data.password) {
    passwordHash = await bcrypt.hash(data.password, 10);
  }

  return {
    shareKey,
    passwordHash,
  };
}

/**
 * Server action to create audit log for share link creation
 * Called after successful ZenStack creation.
 *
 * Wrapped in withActionAuditContext so the direct
 * baseDb.auditLog.create below runs inside an AsyncLocalStorage frame
 * seeded with ipAddress/userAgent/requestId from next/headers. Identity
 * fields (userId/userEmail/userName) flow from the NextAuth session
 * callback triggered by the getServerSession call in the body. Together
 * these give complete actor context on every SHARE_LINK_CREATED audit row.
 */
export const auditShareLinkCreation = withActionAuditContext(
  async (shareLink: {
    id: string;
    shareKey: string;
    entityType: string;
    mode: string;
    title: string | null;
    projectId?: number;
    expiresAt: Date | null;
    notifyOnView: boolean;
    hasPassword: boolean;
  }) => {
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      return;
    }
    if (typeof shareLink?.id !== "string") {
      return;
    }

    // The audit row describes the link as it is stored, and only its creator
    // reports it: what the caller says about the link is not taken.
    const stored = await baseDb.shareLink.findUnique({
      where: { id: shareLink.id },
      select: {
        id: true,
        shareKey: true,
        entityType: true,
        mode: true,
        title: true,
        projectId: true,
        expiresAt: true,
        notifyOnView: true,
        passwordHash: true,
        createdById: true,
      },
    });
    if (!stored || stored.createdById !== session.user.id) {
      return;
    }

    await baseDb.auditLog.create({
      data: {
        userId: session.user.id,
        userEmail: session.user.email,
        userName: session.user.name,
        action: AuditAction.SHARE_LINK_CREATED,
        entityType: "ShareLink",
        entityId: stored.id,
        entityName: stored.title || `${stored.entityType} share`,
        metadata: {
          shareKey: stored.shareKey,
          entityType: stored.entityType,
          mode: stored.mode,
          hasPassword: stored.passwordHash !== null,
          expiresAt: stored.expiresAt?.toISOString() || null,
          notifyOnView: stored.notifyOnView,
        },
        projectId: stored.projectId ?? null,
      },
    });
  }
);

/**
 * Server action to revoke a share link and create audit log. The link is
 * written through the caller's own access rules, which decide who revokes,
 * and the audit row follows only a revoke that happened.
 *
 * Wrapped in withActionAuditContext — same rationale as
 * auditShareLinkCreation. The direct baseDb.auditLog.create for
 * SHARE_LINK_REVOKED now runs inside a fully populated AuditContext.
 */
export const revokeShareLink = withActionAuditContext(
  async (shareLinkId: string) => {
    const session = await getServerSession(authOptions);

    if (!session?.user) {
      throw new Error("Authentication required");
    }
    if (typeof shareLinkId !== "string") {
      throw new Error("Share link not found");
    }

    const db = await getEnhancedDb(session);
    const shareLink = await db.shareLink.findUnique({
      where: { id: shareLinkId },
    });

    if (!shareLink || shareLink.isDeleted) {
      throw new Error("Share link not found");
    }
    if (shareLink.isRevoked) {
      return { success: true };
    }

    const { count } = await db.shareLink.updateMany({
      where: { id: shareLinkId, isRevoked: false, isDeleted: false },
      data: { isRevoked: true },
    });
    if (count === 0) {
      // Either the rules refuse the caller, or the link changed meanwhile.
      const current = await db.shareLink.findUnique({
        where: { id: shareLinkId },
        select: { isRevoked: true, isDeleted: true },
      });
      if (!current || current.isDeleted) {
        throw new Error("Share link not found");
      }
      if (current.isRevoked) {
        return { success: true };
      }
      throw new Error("You do not have permission to revoke this share link");
    }

    // Create audit log
    await baseDb.auditLog.create({
      data: {
        userId: session.user.id,
        userEmail: session.user.email,
        userName: session.user.name,
        action: AuditAction.SHARE_LINK_REVOKED,
        entityType: "ShareLink",
        entityId: shareLink.id,
        entityName: shareLink.title || `${shareLink.entityType} share`,
        metadata: {
          shareKey: shareLink.shareKey,
          entityType: shareLink.entityType,
          mode: shareLink.mode,
          viewCount: shareLink.viewCount,
        },
        projectId: shareLink.projectId,
      },
    });

    return { success: true };
  }
);

const MAX_LINKS_PER_STATUS_CHECK = 1000;
const STATUS_CHECKS_AT_ONCE = 10;

/**
 * Of the given share links, the ones the caller can read that no longer show
 * their report: live report links whose creator could not run the report now.
 * The share lists mark these.
 */
export async function unavailableShareLinkIds(
  shareLinkIds: string[]
): Promise<string[]> {
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    throw new Error("Authentication required");
  }
  const ids = Array.isArray(shareLinkIds)
    ? shareLinkIds
        .filter((id): id is string => typeof id === "string")
        .slice(0, MAX_LINKS_PER_STATUS_CHECK)
    : [];
  if (ids.length === 0) return [];

  const db = await getEnhancedDb(session);
  const readable = await db.shareLink.findMany({
    where: { id: { in: ids }, entityType: "REPORT", isDeleted: false },
    select: { id: true },
  });
  if (readable.length === 0) return [];

  // The creator's standing is read apart from the caller's own rules, which
  // may hide that account from them.
  const links = await baseDb.shareLink.findMany({
    where: { id: { in: readable.map((link) => link.id) } },
    select: {
      id: true,
      entityType: true,
      entityConfig: true,
      projectId: true,
      createdById: true,
      createdBy: { select: SHARE_CREATOR_STANDING_SELECT },
      snapshot: { select: { id: true } },
    },
  });

  // Links of one creator in one project share an answer, as do that
  // creator's cross-project links.
  const live = links.filter((link) => !link.snapshot);
  const keyOf = (link: (typeof live)[number]) =>
    JSON.stringify([
      link.createdById,
      link.projectId,
      isCrossProjectReportType(
        (link.entityConfig as { reportType?: unknown } | null)?.reportType
      ),
    ]);
  const firstOfKey = new Map<string, (typeof live)[number]>();
  for (const link of live) {
    if (!firstOfKey.has(keyOf(link))) firstOfKey.set(keyOf(link), link);
  }
  const answers = new Map<string, boolean>();
  const pending = [...firstOfKey];
  for (let i = 0; i < pending.length; i += STATUS_CHECKS_AT_ONCE) {
    await Promise.all(
      pending.slice(i, i + STATUS_CHECKS_AT_ONCE).map(async ([key, link]) => {
        answers.set(key, await liveShareIsUnavailable(link));
      })
    );
  }
  return live.filter((link) => answers.get(keyOf(link))).map((link) => link.id);
}
