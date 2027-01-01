import { ApplicationArea, NotificationType } from "~/zenstack/models";
import { getCurrentTenantId } from "../multiTenantDb";
import { JOB_CREATE_NOTIFICATION } from "../queueNames";
import { getNotificationQueue } from "../queues";
import { formatHoursAsRelativeDuration } from "~/utils/duration";

interface CreateNotificationParams {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  relatedEntityId?: string;
  relatedEntityType?: string;
  data?: any;
  tenantId?: string;
}

export class NotificationService {
  /**
   * Create a notification for a user
   */
  static async createNotification(params: CreateNotificationParams) {
    const notificationQueue = getNotificationQueue();
    if (!notificationQueue) {
      console.warn(
        "Notification queue not available, notification not created"
      );
      return;
    }

    try {
      const jobData = {
        ...params,
        tenantId: params.tenantId ?? getCurrentTenantId(),
      };

      const job = await notificationQueue.add(
        JOB_CREATE_NOTIFICATION,
        jobData,
        {
          removeOnComplete: true,
          removeOnFail: false,
        }
      );

      console.log(
        `Queued notification job ${job.id} for user ${params.userId}`
      );
      return job.id;
    } catch (error) {
      console.error("Failed to queue notification:", error);
      throw error;
    }
  }

  /**
   * Create a work assignment notification
   */
  static async createWorkAssignmentNotification(
    assignedToId: string,
    entityType: "TestRunCase" | "Session",
    entityName: string,
    projectName: string,
    assignedById: string,
    assignedByName: string,
    entityId: string
  ) {
    const title = `New ${entityType === "TestRunCase" ? "Test Case" : "Session"} Assignment`;
    const message = `${assignedByName} assigned you to ${entityType === "TestRunCase" ? "test case" : "session"} "${entityName}" in project "${projectName}"`;

    return this.createNotification({
      userId: assignedToId,
      type:
        entityType === "TestRunCase"
          ? NotificationType.WORK_ASSIGNED
          : NotificationType.SESSION_ASSIGNED,
      title,
      message,
      relatedEntityId: entityId,
      relatedEntityType: entityType,
      data: {
        assignedById,
        assignedByName,
        projectName,
        entityName,
      },
    });
  }

  /**
   * Notify the owner of an OAuth integration connection that it needs
   * re-authorization — the access token expired or was revoked and cannot be
   * refreshed. Fired once per expiry event (deduped by
   * `AuthenticationService.markNeedsReauth`).
   */
  static async createIntegrationAuthExpiredNotification(params: {
    userId: string;
    integrationId: number;
    integrationName: string;
    provider?: string;
    tenantId?: string;
  }) {
    return this.createNotification({
      userId: params.userId,
      type: NotificationType.INTEGRATION_AUTH_EXPIRED,
      title: "Integration connection expired",
      message: `Your connection to "${params.integrationName}" has expired. Reconnect to resume issue syncing.`,
      relatedEntityId: String(params.integrationId),
      relatedEntityType: "Integration",
      data: {
        integrationId: params.integrationId,
        integrationName: params.integrationName,
        ...(params.provider ? { provider: params.provider } : {}),
      },
      tenantId: params.tenantId,
    });
  }

  /**
   * Mark notifications as read
   */
  static async markNotificationsAsRead(
    notificationIds: string[],
    _userId: string
  ) {
    // This will be handled by the API endpoint using ZenStack hooks
    // The service method is here for consistency
    return notificationIds;
  }

  /**
   * Get unread notification count for a user
   */
  static async getUnreadCount(_userId: string): Promise<number> {
    // This will be handled by the API endpoint using ZenStack hooks
    // The service method is here for consistency
    return 0;
  }

  /**
   * Create a milestone due reminder notification
   */
  static async createMilestoneDueNotification(
    userId: string,
    milestoneName: string,
    projectName: string,
    dueDate: Date,
    milestoneId: number,
    projectId: number,
    isOverdue: boolean,
    tenantId?: string
  ) {
    const title = isOverdue ? "Milestone Overdue" : "Milestone Due Soon";
    const message = isOverdue
      ? `Milestone "${milestoneName}" in project "${projectName}" was due on ${dueDate.toLocaleDateString()}`
      : `Milestone "${milestoneName}" in project "${projectName}" is due on ${dueDate.toLocaleDateString()}`;

    return this.createNotification({
      userId,
      type: NotificationType.MILESTONE_DUE_REMINDER,
      title,
      message,
      relatedEntityId: milestoneId.toString(),
      relatedEntityType: "Milestone",
      tenantId,
      data: {
        milestoneName,
        projectName,
        projectId,
        milestoneId,
        dueDate: dueDate.toISOString(),
        isOverdue,
      },
    });
  }

  /**
   * Tell everyone who can complete a run that every one of its cases has been
   * executed.
   *
   * The persisted `title`/`message` hold an English fallback; the bell
   * (NotificationContent) and the email worker re-render localized copy from
   * `data` at display time, per the contract every notification type follows.
   *
   * `tenantId` is explicit because the caller is a worker, where the ambient
   * tenant context that `createNotification` would otherwise read is absent.
   */
  static async createRunReadyToCompleteNotification(params: {
    targetUserIds: string[];
    testRunId: number;
    testRunName: string;
    projectId: number;
    projectName: string;
    caseCount: number;
    tenantId?: string;
  }) {
    if (params.targetUserIds.length === 0) return;

    const title = "Test run ready to complete";
    const message = `Every case in test run "${params.testRunName}" in project "${params.projectName}" has been executed.`;

    await Promise.all(
      params.targetUserIds.map((userId) =>
        this.createNotification({
          userId,
          type: NotificationType.RUN_READY_TO_COMPLETE,
          title,
          message,
          relatedEntityId: params.testRunId.toString(),
          relatedEntityType: "TestRuns",
          tenantId: params.tenantId,
          data: {
            testRunId: params.testRunId,
            testRunName: params.testRunName,
            projectId: params.projectId,
            projectName: params.projectName,
            caseCount: params.caseCount,
          },
        })
      )
    );
  }

  /**
   * Tell a run case's assignee that the case is no longer blocked: the last of
   * its `DEPENDS_ON` prerequisites in the run has passed. This is the handoff
   * in dependency gating (see lib/services/dependencyGate.ts).
   *
   * Like RUN_READY_TO_COMPLETE, the stored `title`/`message` are an English
   * fallback; the bell and the email worker render localized copy from `data`.
   */
  static async createRunCaseUnblockedNotification(params: {
    userId: string;
    testRunId: number;
    testRunName: string;
    projectId: number;
    projectName: string;
    testRunCaseId: number;
    testCaseId: number;
    testCaseName: string;
    prerequisiteCaseName: string;
    unblockedById: string;
    tenantId?: string;
  }) {
    const title = "Test case ready to execute";
    const message = `"${params.testCaseName}" in test run "${params.testRunName}" (project "${params.projectName}") is no longer blocked: "${params.prerequisiteCaseName}" passed.`;

    return this.createNotification({
      userId: params.userId,
      type: NotificationType.RUN_CASE_UNBLOCKED,
      title,
      message,
      relatedEntityId: params.testRunCaseId.toString(),
      relatedEntityType: "TestRunCase",
      tenantId: params.tenantId,
      data: {
        testRunId: params.testRunId,
        testRunName: params.testRunName,
        projectId: params.projectId,
        projectName: params.projectName,
        testRunCaseId: params.testRunCaseId,
        testCaseId: params.testCaseId,
        testCaseName: params.testCaseName,
        prerequisiteCaseName: params.prerequisiteCaseName,
        unblockedById: params.unblockedById,
      },
    });
  }

  /** Test cases a webhook action drafted with AI are ready for review. */
  static async createCasesDraftedNotification(params: {
    userId: string;
    projectId: number;
    projectName: string;
    folderId: number;
    folderName: string;
    issueId: number;
    issueKey: string;
    issueTitle: string;
    caseCount: number;
    tenantId?: string;
  }) {
    const title = "AI-drafted test cases ready for review";
    const message = `${params.caseCount} test case${params.caseCount === 1 ? "" : "s"} drafted for ${params.issueKey} "${params.issueTitle}" in project "${params.projectName}" — review them in "${params.folderName}".`;

    return this.createNotification({
      userId: params.userId,
      type: NotificationType.CASES_DRAFTED,
      title,
      message,
      relatedEntityId: params.folderId.toString(),
      relatedEntityType: "RepositoryFolder",
      tenantId: params.tenantId,
      data: {
        projectId: params.projectId,
        projectName: params.projectName,
        folderId: params.folderId,
        folderName: params.folderName,
        issueId: params.issueId,
        issueKey: params.issueKey,
        issueTitle: params.issueTitle,
        caseCount: params.caseCount,
      },
    });
  }

  /**
   * An Update test cases rule finished with an issue whose text changed. One
   * per recipient: `summary` for what was rewritten, added, deleted and
   * suggested; `failed` when the work could not be done; `reminder` for
   * suggestions still waiting on a decision. The stored title and message are
   * the English fallback; the bell and the email render from `data`.
   */
  static async createCasesUpdatedNotification(params: {
    userId: string;
    kind: "summary" | "failed" | "reminder";
    projectId: number;
    projectName: string;
    issueId: number;
    issueKey: string;
    issueTitle: string;
    rewritten?: number;
    added?: number;
    deleted?: number;
    suggested?: number;
    /** Names of the drafts the update deleted, for restoring them. */
    deletedNames?: string[];
    /** Why the work failed. */
    detail?: string;
    tenantId?: string;
  }) {
    const counts = {
      rewritten: params.rewritten ?? 0,
      added: params.added ?? 0,
      deleted: params.deleted ?? 0,
      suggested: params.suggested ?? 0,
    };
    const subject = `${params.issueKey} "${params.issueTitle}" in project "${params.projectName}"`;
    const title =
      params.kind === "failed"
        ? "Test cases could not be updated"
        : params.kind === "reminder"
          ? "Suggested test case changes are waiting"
          : "Test cases updated after an issue change";
    const message =
      params.kind === "failed"
        ? `Test cases for ${subject} could not be checked against its new text${params.detail ? `: ${params.detail}` : "."}`
        : params.kind === "reminder"
          ? `${counts.suggested} suggested change${counts.suggested === 1 ? " is" : "s are"} waiting for a decision for ${subject}.`
          : `${subject} changed: ${counts.rewritten} rewritten, ${counts.added} added, ${counts.deleted} deleted, ${counts.suggested} suggested.`;

    return this.createNotification({
      userId: params.userId,
      type: NotificationType.CASES_UPDATED,
      title,
      message,
      relatedEntityId: params.issueId.toString(),
      relatedEntityType: "Issue",
      tenantId: params.tenantId,
      data: {
        kind: params.kind,
        projectId: params.projectId,
        projectName: params.projectName,
        issueId: params.issueId,
        issueKey: params.issueKey,
        issueTitle: params.issueTitle,
        ...counts,
        deletedNames: (params.deletedNames ?? []).slice(0, 20),
        ...(params.detail ? { detail: params.detail.slice(0, 300) } : {}),
      },
    });
  }

  /**
   * An outbound webhook endpoint was switched off after too many failed
   * deliveries in a row. The stored `title`/`message` are the English
   * fallback; the bell renders localized copy from `data`.
   */
  static async createWebhookEndpointDisabledNotification(params: {
    userId: string;
    webhookConfigId: string;
    endpointName: string;
    /** Null for a system-level endpoint, which belongs to no project. */
    projectId: number | null;
    projectName: string;
    tenantId?: string;
  }) {
    const subject =
      params.projectId === null
        ? `The system webhook "${params.endpointName}"`
        : `The webhook "${params.endpointName}" in project "${params.projectName}"`;

    return this.createNotification({
      userId: params.userId,
      type: NotificationType.WEBHOOK_ENDPOINT_DISABLED,
      title: "Webhook endpoint disabled",
      message: `${subject} was disabled after too many failed deliveries in a row. Nothing is sent to it until it is re-enabled.`,
      relatedEntityId: params.webhookConfigId,
      relatedEntityType: "WebhookConfig",
      tenantId: params.tenantId,
      data: {
        webhookConfigId: params.webhookConfigId,
        endpointName: params.endpointName,
        projectId: params.projectId,
        projectName: params.projectName,
      },
    });
  }

  /**
   * Alert fired (#651): one notification per subscriber. The
   * stored `title`/`message` are the English fallback; the bell and the
   * email worker render localized copy from `data`, which carries every
   * number and id the renderers need (ids for links, names for display).
   */
  static async createAlertTriggeredNotification(params: {
    targetUserIds: string[];
    eventId: number;
    ruleId: number;
    ruleName: string;
    metric: string;
    /** Null for a system alert, whose subject lives outside any project. */
    projectId: number | null;
    projectName: string;
    subjectType:
      | "CASE"
      | "RUN"
      | "MILESTONE"
      | "SESSION"
      | "PROJECT"
      | "WEBHOOK"
      | "LLM_INTEGRATION"
      | "CODE_REPOSITORY"
      | "INTEGRATION"
      | "QUEUE"
      | "SYSTEM";
    subjectId: number;
    /** String key of a subject without an integer id (webhooks, queues, system). */
    subjectRef?: string | null;
    subjectName: string;
    observedValue: number;
    baselineValue: number | null;
    thresholdValue: number;
    /** The run the triggering result belongs to, for CASE subjects. */
    testRunId?: number | null;
    details?: Record<string, unknown>;
    tenantId?: string;
  }) {
    if (params.targetUserIds.length === 0) return;

    const title = `Alert fired: ${params.ruleName}`;
    const where =
      params.projectId == null ? "" : ` in project "${params.projectName}"`;
    const message = `"${params.ruleName}" fired for ${params.subjectType.toLowerCase().replace("_", " ")} "${params.subjectName}"${where} (observed ${formatNumber(params.observedValue)}, threshold ${formatNumber(params.thresholdValue)}).`;

    await Promise.all(
      params.targetUserIds.map((userId) =>
        this.createNotification({
          userId,
          type: NotificationType.ALERT_TRIGGERED,
          title,
          message,
          relatedEntityId: params.eventId.toString(),
          relatedEntityType: "AlertEvent",
          tenantId: params.tenantId,
          data: {
            eventId: params.eventId,
            ruleId: params.ruleId,
            ruleName: params.ruleName,
            metric: params.metric,
            projectId: params.projectId,
            projectName: params.projectName,
            subjectType: params.subjectType,
            subjectId: params.subjectId,
            subjectRef: params.subjectRef ?? null,
            subjectName: params.subjectName,
            observedValue: params.observedValue,
            baselineValue: params.baselineValue,
            thresholdValue: params.thresholdValue,
            testRunId: params.testRunId ?? null,
            details: params.details ?? null,
          },
        })
      )
    );
  }

  /**
   * Create a user registration notification for all System Admins
   */
  static async createUserRegistrationNotification(
    newUserName: string,
    newUserEmail: string,
    newUserId: string,
    registrationMethod: "form" | "sso" | "magicLink"
  ) {
    // Import db directly to avoid circular dependencies
    const { db } = await import("~/server/db");

    try {
      // Find all users with ADMIN access
      const systemAdmins = await db.user.findMany({
        where: {
          access: "ADMIN",
          isActive: true,
          isDeleted: false,
        },
        select: {
          id: true,
        },
      });

      if (systemAdmins.length === 0) {
        console.warn("No system administrators found to notify");
        return;
      }

      const title = "New User Registration";
      const method =
        registrationMethod === "sso"
          ? "SSO"
          : registrationMethod === "magicLink"
            ? "Magic Link"
            : "registration form";
      const message = `${newUserName} (${newUserEmail}) has registered via ${method}`;

      // Create notifications for each system admin
      const notificationPromises = systemAdmins.map((admin) =>
        this.createNotification({
          userId: admin.id,
          type: NotificationType.USER_REGISTERED,
          title,
          message,
          relatedEntityId: newUserId,
          relatedEntityType: "User",
          data: {
            newUserName,
            newUserEmail,
            newUserId,
            registrationMethod,
          },
        })
      );

      await Promise.all(notificationPromises);
      console.log(
        `Created user registration notifications for ${systemAdmins.length} system administrators`
      );
    } catch (error) {
      console.error("Failed to create user registration notifications:", error);
      // Don't throw error as this is a non-critical operation
    }
  }

  /**
   * Resolve the user IDs that hold a role on a project, mirroring every
   * eligibility branch in `decideReviewRequest` — direct UserProjectPermission
   * AND indirect via group membership. SCIM/SAML deployments commonly
   * provision role access at the group level, so fanout MUST include
   * group-derived holders or those users see no notification for a review
   * they are perfectly eligible to act on.
   *
   * Branches:
   *   - SPECIFIC_ROLE via UserProjectPermission where `roleId === assigneeRoleId`
   *   - GLOBAL_ROLE via UserProjectPermission where the user's global `roleId`
   *     matches `assigneeRoleId`
   *   - SPECIFIC_ROLE via GroupProjectPermission where `roleId === assigneeRoleId`
   *     and the user is in the group
   *   - GLOBAL_ROLE via GroupProjectPermission where the user's global
   *     `roleId` matches `assigneeRoleId` and the user is in the group
   *
   * An account with access level NONE holds no role, and a group in the
   * Trash gives none.
   *
   * The requester is excluded — assigning a review to a role you hold
   * yourself shouldn't ping you about your own request. ADMIN users are
   * NOT pre-fanned here: the schema admin-override applies at decide time,
   * but blasting every system admin on every role-assigned review would be
   * spam. If a non-role-holder admin wants to act, they can do so from the
   * review inbox.
   */
  static async resolveRoleHolderUserIds(
    projectId: number,
    roleId: number,
    requesterUserId: string,
    options?: { requireCanApproveOn?: ApplicationArea }
  ): Promise<string[]> {
    const { baseDb } = await import("~/lib/db");

    // Optional canApprove gate on the assigned role itself — when the role
    // doesn't carry canApprove on the requested area, the fanout is empty
    // by construction. Short-circuit instead of running four findManys.
    if (options?.requireCanApproveOn) {
      const perm = await baseDb.rolePermission.findUnique({
        where: {
          roleId_area: { roleId, area: options.requireCanApproveOn },
        },
        select: { canApprove: true },
      });
      if (!perm?.canApprove) return [];
    }

    const specificRoleRows = await baseDb.userProjectPermission.findMany({
      where: {
        projectId,
        accessType: "SPECIFIC_ROLE",
        roleId,
        user: { isActive: true, isDeleted: false, access: { not: "NONE" } },
      },
      select: { userId: true },
    });

    const globalRoleRows = await baseDb.userProjectPermission.findMany({
      where: {
        projectId,
        accessType: "GLOBAL_ROLE",
        user: {
          isActive: true,
          isDeleted: false,
          access: { not: "NONE" },
          roleId,
        },
      },
      select: { userId: true },
    });

    // Group-based SPECIFIC_ROLE: every active user in a group that has this
    // role on the project. The per-relation `assignedUsers.where` keeps the
    // returned member list filtered to active users only.
    const groupSpecificRoleRows = await baseDb.groupProjectPermission.findMany({
      where: {
        projectId,
        accessType: "SPECIFIC_ROLE",
        roleId,
        group: { isDeleted: false },
      },
      select: {
        group: {
          select: {
            assignedUsers: {
              where: {
                user: {
                  isActive: true,
                  isDeleted: false,
                  access: { not: "NONE" },
                },
              },
              select: { userId: true },
            },
          },
        },
      },
    });

    // Group-based GLOBAL_ROLE: every active user in a group with GLOBAL_ROLE
    // access on the project whose `User.roleId` matches the assigned role.
    const groupGlobalRoleRows = await baseDb.groupProjectPermission.findMany({
      where: {
        projectId,
        accessType: "GLOBAL_ROLE",
        group: { isDeleted: false },
      },
      select: {
        group: {
          select: {
            assignedUsers: {
              where: {
                user: {
                  isActive: true,
                  isDeleted: false,
                  access: { not: "NONE" },
                  roleId,
                },
              },
              select: { userId: true },
            },
          },
        },
      },
    });

    const ids = new Set<string>();
    for (const row of specificRoleRows) ids.add(row.userId);
    for (const row of globalRoleRows) ids.add(row.userId);
    for (const row of groupSpecificRoleRows) {
      for (const a of row.group.assignedUsers) ids.add(a.userId);
    }
    for (const row of groupGlobalRoleRows) {
      for (const a of row.group.assignedUsers) ids.add(a.userId);
    }
    ids.delete(requesterUserId);
    return Array.from(ids);
  }

  /**
   * Dispatch a REVIEW_REQUESTED notification to each target reviewer.
   *
   * The persisted `title` and `message` columns hold an English fallback
   * for older clients and for environments where `getServerTranslation`
   * can't resolve a locale; the bell-icon (NotificationContent.tsx) and
   * the email worker re-render localized copy at display time from the
   * `data` payload. Mirrors the `feedback_localize_new_notifications`
   * contract for any new NotificationType.
   */
  static async createReviewRequestNotification(params: {
    targetUserIds: string[];
    requesterUserId: string;
    requesterName: string;
    projectId: number;
    projectName: string;
    entityType: "CASE" | "RUN" | "SESSION";
    entityId: number;
    entityName: string;
    fromStateName: string;
    toStateName: string;
    reviewRequestId: string;
    commentText: string;
  }) {
    if (params.targetUserIds.length === 0) return;

    const entityLabel =
      params.entityType === "CASE"
        ? "test case"
        : params.entityType === "RUN"
          ? "test run"
          : "session";

    const title = "Review requested";
    const message = `${params.requesterName} requested your review of ${entityLabel} "${params.entityName}" in project "${params.projectName}"`;

    await Promise.all(
      params.targetUserIds.map((userId) =>
        this.createNotification({
          userId,
          type: NotificationType.REVIEW_REQUESTED,
          title,
          message,
          relatedEntityId: params.reviewRequestId,
          relatedEntityType: "ReviewRequest",
          data: {
            reviewRequestId: params.reviewRequestId,
            requesterUserId: params.requesterUserId,
            requesterName: params.requesterName,
            projectId: params.projectId,
            projectName: params.projectName,
            entityType: params.entityType,
            entityId: params.entityId,
            entityName: params.entityName,
            fromStateName: params.fromStateName,
            toStateName: params.toStateName,
            commentText: params.commentText,
          },
        })
      )
    );
  }

  /**
   * Dispatch ONE REVIEW_REQUESTED notification covering a whole bulk batch.
   *
   * A fifty-case bulk request would otherwise fire fifty of these at a single
   * reviewer (plus fifty @mention notifications), burying every other
   * notification in their bell and mailbox. The batch collapses to one row
   * whose `data.bulkCount` drives alternate copy in the renderers, and whose
   * link points at the review inbox rather than any one entity — no single
   * case is the right destination for a request covering forty.
   *
   * The payload keeps the same shape as the single-request notification (a
   * representative `entityId` / `entityName` are still carried) so the bell
   * and email renderers reuse their existing REVIEW_REQUESTED branch and
   * switch only the copy and the href on `bulkCount`.
   */
  static async createBulkReviewRequestNotification(params: {
    targetUserIds: string[];
    requesterUserId: string;
    requesterName: string;
    projectId: number;
    projectName: string;
    entityType: "CASE" | "RUN" | "SESSION";
    count: number;
    sampleEntityId: number;
    sampleEntityName: string;
    sampleReviewRequestId: string;
  }) {
    if (params.targetUserIds.length === 0 || params.count === 0) return;

    const entityLabel =
      params.entityType === "CASE"
        ? params.count === 1
          ? "test case"
          : "test cases"
        : params.entityType === "RUN"
          ? params.count === 1
            ? "test run"
            : "test runs"
          : params.count === 1
            ? "session"
            : "sessions";

    const title = "Review requested";
    const message = `${params.requesterName} requested your review of ${params.count} ${entityLabel} in project "${params.projectName}"`;

    await Promise.all(
      params.targetUserIds.map((userId) =>
        this.createNotification({
          userId,
          type: NotificationType.REVIEW_REQUESTED,
          title,
          message,
          relatedEntityId: params.sampleReviewRequestId,
          relatedEntityType: "ReviewRequest",
          data: {
            reviewRequestId: params.sampleReviewRequestId,
            requesterUserId: params.requesterUserId,
            requesterName: params.requesterName,
            projectId: params.projectId,
            projectName: params.projectName,
            entityType: params.entityType,
            entityId: params.sampleEntityId,
            entityName: params.sampleEntityName,
            // Presence of a count > 1 is what flips the renderers to bulk
            // copy; a single-entity request never sets it.
            bulkCount: params.count,
          },
        })
      )
    );
  }

  /**
   * Dispatch a REVIEW_APPROVED / REVIEW_CHANGES_REQUESTED / REVIEW_REJECTED
   * notification to the original requester after a decision lands. Decision
   * outcomes share a single dispatch surface because they all target the
   * same recipient and carry the same payload shape; the
   * NotificationType discriminator drives renderer/email copy.
   */
  static async createReviewDecisionNotification(params: {
    requesterUserId: string;
    deciderUserId: string;
    deciderName: string;
    decision: "APPROVED" | "CHANGES_REQUESTED" | "REJECTED";
    projectId: number;
    projectName: string;
    entityType: "CASE" | "RUN" | "SESSION";
    entityId: number;
    entityName: string;
    fromStateName: string;
    toStateName: string;
    reviewRequestId: string;
    decisionComment: string;
  }) {
    // Don't notify the decider if they decided their own request (admin
    // self-approval edge case).
    if (params.requesterUserId === params.deciderUserId) return;

    const entityLabel =
      params.entityType === "CASE"
        ? "test case"
        : params.entityType === "RUN"
          ? "test run"
          : "session";

    let type: NotificationType;
    let title: string;
    let message: string;
    if (params.decision === "APPROVED") {
      type = NotificationType.REVIEW_APPROVED;
      title = "Review approved";
      message = `${params.deciderName} approved your review request on ${entityLabel} "${params.entityName}" in project "${params.projectName}"`;
    } else if (params.decision === "CHANGES_REQUESTED") {
      type = NotificationType.REVIEW_CHANGES_REQUESTED;
      title = "Changes requested";
      message = `${params.deciderName} requested changes on your review request for ${entityLabel} "${params.entityName}" in project "${params.projectName}"`;
    } else {
      type = NotificationType.REVIEW_REJECTED;
      title = "Review rejected";
      message = `${params.deciderName} rejected your review request on ${entityLabel} "${params.entityName}" in project "${params.projectName}"`;
    }

    await this.createNotification({
      userId: params.requesterUserId,
      type,
      title,
      message,
      relatedEntityId: params.reviewRequestId,
      relatedEntityType: "ReviewRequest",
      data: {
        reviewRequestId: params.reviewRequestId,
        deciderUserId: params.deciderUserId,
        deciderName: params.deciderName,
        decision: params.decision,
        projectId: params.projectId,
        projectName: params.projectName,
        entityType: params.entityType,
        entityId: params.entityId,
        entityName: params.entityName,
        fromStateName: params.fromStateName,
        toStateName: params.toStateName,
        decisionComment: params.decisionComment,
      },
    });
  }

  /**
   * Dispatch a REVIEW_CANCELLED notification to each prospective reviewer of
   * a request that was just cancelled by the requester (or an admin). Direct
   * user-assignee receives one notification; role-assigned requests fan out
   * to every active role holder on the project. The requester themselves is
   * excluded — they took the action and don't need to be told about it.
   *
   * Persisted `title` / `message` are English fallback only; bell + email
   * worker re-render localized copy at display time per the
   * `feedback_localize_new_notifications` contract.
   */
  static async createReviewCancelledNotification(params: {
    targetUserIds: string[];
    cancelerUserId: string;
    cancelerName: string;
    projectId: number;
    projectName: string;
    entityType: "CASE" | "RUN" | "SESSION";
    entityId: number;
    entityName: string;
    fromStateName: string;
    toStateName: string;
    reviewRequestId: string;
  }) {
    if (params.targetUserIds.length === 0) return;

    const entityLabel =
      params.entityType === "CASE"
        ? "test case"
        : params.entityType === "RUN"
          ? "test run"
          : "session";

    const title = "Review request cancelled";
    const message = `${params.cancelerName} cancelled the review request on ${entityLabel} "${params.entityName}" in project "${params.projectName}"`;

    await Promise.all(
      params.targetUserIds.map((userId) =>
        this.createNotification({
          userId,
          type: NotificationType.REVIEW_CANCELLED,
          title,
          message,
          relatedEntityId: params.reviewRequestId,
          relatedEntityType: "ReviewRequest",
          data: {
            reviewRequestId: params.reviewRequestId,
            cancelerUserId: params.cancelerUserId,
            cancelerName: params.cancelerName,
            projectId: params.projectId,
            projectName: params.projectName,
            entityType: params.entityType,
            entityId: params.entityId,
            entityName: params.entityName,
            fromStateName: params.fromStateName,
            toStateName: params.toStateName,
          },
        })
      )
    );
  }

  /**
   * Dispatch a REVIEW_DECISION_REVERTED notification to the original
   * requester after the decider undoes their own decision. The requester was
   * already told the outcome, so they need telling that it is open again and
   * who reopened it.
   *
   * Only the requester is notified: the decision returns to the same
   * assignee it was already parked with, so the reviewer side learns nothing
   * new from a notification about their own action.
   *
   * Persisted `title` / `message` are English fallback only; bell + email
   * worker re-render localized copy at display time per the
   * `feedback_localize_new_notifications` contract.
   */
  static async createReviewDecisionRevertedNotification(params: {
    requesterUserId: string;
    reverterUserId: string;
    reverterName: string;
    deciderUserId: string | null;
    deciderName: string;
    revertedDecision: "APPROVED" | "CHANGES_REQUESTED" | "REJECTED";
    projectId: number;
    projectName: string;
    entityType: "CASE" | "RUN" | "SESSION";
    entityId: number;
    entityName: string;
    fromStateName: string;
    toStateName: string;
    reviewRequestId: string;
  }) {
    // The reverter is the decider; when they are also the requester (admin
    // self-decide edge case) there is nobody left to tell.
    if (params.requesterUserId === params.reverterUserId) return;

    const entityLabel =
      params.entityType === "CASE"
        ? "test case"
        : params.entityType === "RUN"
          ? "test run"
          : "session";

    // An admin may revert a decision somebody else recorded, so "their"
    // only holds when the reverter is the original decider.
    const revertedOwn = params.deciderUserId === params.reverterUserId;
    const whose = revertedOwn ? "their" : `${params.deciderName}'s`;

    const title = "Review decision reverted";
    const message = `${params.reverterName} reverted ${whose} decision on ${entityLabel} "${params.entityName}" in project "${params.projectName}" — it is awaiting review again`;

    await this.createNotification({
      userId: params.requesterUserId,
      type: NotificationType.REVIEW_DECISION_REVERTED,
      title,
      message,
      relatedEntityId: params.reviewRequestId,
      relatedEntityType: "ReviewRequest",
      data: {
        reviewRequestId: params.reviewRequestId,
        reverterUserId: params.reverterUserId,
        reverterName: params.reverterName,
        deciderUserId: params.deciderUserId,
        deciderName: params.deciderName,
        revertedDecision: params.revertedDecision,
        projectId: params.projectId,
        projectName: params.projectName,
        entityType: params.entityType,
        entityId: params.entityId,
        entityName: params.entityName,
        fromStateName: params.fromStateName,
        toStateName: params.toStateName,
      },
    });
  }

  /**
   * Dispatch a REVIEW_REMINDER notification to each target reviewer after a
   * pending review request has been waiting longer than the configured
   * threshold. Recipients are pre-resolved by the caller (the review-reminder
   * worker case in `workers/forecastWorker.ts`) — requester exclusion is
   * enforced upstream by `resolveRoleHolderUserIds` for role assignments and
   * by a defense-in-depth filter for direct assignments.
   *
   * Persisted `title` / `message` are English fallback only; the bell-icon
   * UI (`components/NotificationContent.tsx`) and email worker
   * (`workers/emailWorker.ts`, both immediate and digest paths) re-render
   * localized copy from the `data` payload at display time per the
   * `feedback_localize_new_notifications` contract.
   */
  static async createReviewReminderNotification(params: {
    targetUserIds: string[];
    requesterUserId: string;
    requesterName: string;
    projectId: number;
    projectName: string;
    entityType: "CASE" | "RUN" | "SESSION";
    entityId: number;
    entityName: string;
    fromStateName: string;
    toStateName: string;
    reviewRequestId: string;
    hoursPending: number;
  }) {
    if (params.targetUserIds.length === 0) return;

    const entityLabel =
      params.entityType === "CASE"
        ? "test case"
        : params.entityType === "RUN"
          ? "test run"
          : "session";

    const title = "Review still pending";
    const message = `Reminder: ${params.requesterName}'s review request on ${entityLabel} "${params.entityName}" in project "${params.projectName}" is still waiting on you (pending for ${formatHoursAsRelativeDuration(params.hoursPending)}).`;

    await Promise.all(
      params.targetUserIds.map((userId) =>
        this.createNotification({
          userId,
          type: NotificationType.REVIEW_REMINDER,
          title,
          message,
          relatedEntityId: params.reviewRequestId,
          relatedEntityType: "ReviewRequest",
          data: {
            reviewRequestId: params.reviewRequestId,
            requesterUserId: params.requesterUserId,
            requesterName: params.requesterName,
            projectId: params.projectId,
            projectName: params.projectName,
            entityType: params.entityType,
            entityId: params.entityId,
            entityName: params.entityName,
            fromStateName: params.fromStateName,
            toStateName: params.toStateName,
            hoursPending: params.hoursPending,
          },
        })
      )
    );
  }

  /**
   * Create a share link accessed notification
   */
  static async createShareLinkAccessedNotification(
    shareLinkOwnerId: string,
    shareTitle: string,
    viewerName: string | null,
    viewerEmail: string | null,
    shareLinkId: string,
    projectId?: number
  ) {
    const title = "Shared Report Viewed";
    const viewer = viewerName || viewerEmail || "Someone";
    const message = `${viewer} viewed your shared report: "${shareTitle}"`;

    return this.createNotification({
      userId: shareLinkOwnerId,
      type: NotificationType.SHARE_LINK_ACCESSED,
      title,
      message,
      relatedEntityId: shareLinkId,
      relatedEntityType: "ShareLink",
      data: {
        shareLinkId,
        // Persisted in the data payload so the bell-icon UI and the
        // email worker can compose the localized "X viewed your shared
        // report: '<title>'" message at render time without falling
        // back to the English `message` column.
        shareTitle,
        ...(projectId !== undefined && { projectId }),
        viewerName,
        viewerEmail,
        viewedAt: new Date().toISOString(),
      },
    });
  }
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}
