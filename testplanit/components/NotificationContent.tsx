"use client";

import { CaseDisplay } from "@/components/tables/CaseDisplay";
import { MilestoneNameDisplay } from "@/components/MilestoneNameDisplay";
import { SessionNameDisplay } from "@/components/SessionNameDisplay";
import { ProjectNameCell } from "@/components/tables/ProjectNameCell";
import { UserNameCell } from "@/components/tables/UserNameCell";
import { TestRunNameDisplay } from "@/components/TestRunNameDisplay";
import { AlertTriggeredNotification } from "@/components/notifications/AlertTriggeredNotification";
import TextFromJson from "@/components/TextFromJson";
import { ExternalLink, Megaphone } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Link } from "~/lib/navigation";
import { formatHoursAsRelativeDuration } from "~/utils/duration";

interface NotificationContentProps {
  notification: any;
}

export function NotificationContent({
  notification,
}: NotificationContentProps) {
  const locale = useLocale();
  const t = useTranslations("components.notifications.content");
  const tMilestones = useTranslations("milestones.notifications");

  // Get notification data (Prisma automatically deserializes JSON fields)
  const data = notification.data || {};

  // Handle test run case assignments
  if (notification.type === "WORK_ASSIGNED" && !data.isBulkAssignment) {
    // Check if we have the new data structure with all IDs
    if (data.testRunId && data.projectId && data.testCaseId) {
      const testRunLink = `/projects/runs/${data.projectId}/${data.testRunId}?selectedCase=${data.testCaseId}`;

      return (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">
            {t("testCaseAssignmentTitle")}
          </h4>
          <div className="space-y-1 text-sm text-muted-foreground">
            <div className="flex flex-wrap items-center gap-1">
              <UserNameCell userId={data.assignedById} hideLink />
              <span>{t("assignedTestCase")}</span>
            </div>
            <div className="flex items-center gap-1">
              <Link
                href={testRunLink}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <CaseDisplay
                  testCase={{
                    id: data.testCaseId,
                    name: data.testCaseName || data.entityName,
                  }}
                  showIcon={true}
                />
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span>{t("inProject")}</span>
              <ProjectNameCell
                projectId={data.projectId}
                value={data.projectName}
                size="sm"
              />
            </div>
          </div>
        </div>
      );
    }

    // Fallback for old notifications without full data
    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{notification.title}</h4>
        <p className="text-sm text-muted-foreground">{notification.message}</p>
      </div>
    );
  }

  // Handle bulk test case assignments
  if (notification.type === "WORK_ASSIGNED" && data.isBulkAssignment) {
    return (
      <div className="space-y-2">
        <h4 className="text-sm font-medium">
          {t("multipleTestCaseAssignmentTitle")}
        </h4>
        <div className="space-y-1 text-sm text-muted-foreground">
          <div className="flex flex-wrap items-center gap-1">
            <UserNameCell userId={data.assignedById} hideLink />
            <span>{t("assignedMultipleTestCases", { count: data.count })}</span>
          </div>
          {data.testRunGroups &&
            data.testRunGroups.map((group: any) => (
              <div
                key={group.testRunId}
                className="mt-2 border-s-2 border-muted ps-2"
              >
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-xs">{t("testRun")}</span>
                  <Link
                    href={`/projects/runs/${group.projectId}/${group.testRunId}`}
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  >
                    <TestRunNameDisplay
                      testRun={{
                        id: group.testRunId,
                        name: group.testRunName,
                      }}
                      showIcon={true}
                    />
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {t.rich("casesInProject", {
                    count: group.testCases.length,
                    project: () => (
                      <ProjectNameCell
                        projectId={group.projectId}
                        value={group.projectName}
                        size="sm"
                      />
                    ),
                  })}
                </div>
              </div>
            ))}
        </div>
      </div>
    );
  }

  // Handle session assignments
  if (notification.type === "SESSION_ASSIGNED") {
    // Check if we have the new data structure with all IDs
    if (data.projectId && data.sessionId) {
      const sessionLink = `/projects/sessions/${data.projectId}/${data.sessionId}`;

      return (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{t("sessionAssignmentTitle")}</h4>
          <div className="space-y-1 text-sm text-muted-foreground">
            <div className="flex flex-wrap items-center gap-1">
              <UserNameCell userId={data.assignedById} hideLink />
              <span>{t("assignedSession")}</span>
            </div>
            <div className="flex items-center gap-1">
              <Link
                href={sessionLink}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <SessionNameDisplay
                  session={{
                    id: data.sessionId,
                    name: data.sessionName || data.entityName,
                  }}
                  showIcon={true}
                />
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span>{t("inProject")}</span>
              <ProjectNameCell
                projectId={data.projectId}
                value={data.projectName}
                size="sm"
              />
            </div>
          </div>
        </div>
      );
    }

    // Fallback for old notifications without full data
    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{notification.title}</h4>
        <p className="text-sm text-muted-foreground">{notification.message}</p>
      </div>
    );
  }

  // Handle comment mentions
  if (notification.type === "COMMENT_MENTION") {
    // Check if we have the data structure with all IDs
    if (data.projectId && data.hasProjectAccess) {
      let entityLink = "";
      let entityNameDisplay = null;

      // Build link based on entity type
      if (data.entityType === "RepositoryCase" && data.repositoryCaseId) {
        entityLink = `/projects/repository/${data.projectId}/${data.repositoryCaseId}`;
        entityNameDisplay = (
          <CaseDisplay
            testCase={{
              id: data.repositoryCaseId,
              name: data.testCaseName || data.entityName,
            }}
            showIcon={true}
          />
        );
      } else if (data.entityType === "TestRun" && data.testRunId) {
        entityLink = `/projects/runs/${data.projectId}/${data.testRunId}`;
        entityNameDisplay = (
          <TestRunNameDisplay
            testRun={{
              id: data.testRunId,
              name: data.testRunName || data.entityName,
            }}
            showIcon={true}
          />
        );
      } else if (data.entityType === "Session" && data.sessionId) {
        entityLink = `/projects/sessions/${data.projectId}/${data.sessionId}`;
        entityNameDisplay = (
          <SessionNameDisplay
            session={{
              id: data.sessionId,
              name: data.sessionName || data.entityName,
            }}
            showIcon={true}
          />
        );
      } else if (data.entityType === "Milestone" && data.milestoneId) {
        entityLink = `/projects/milestones/${data.projectId}/${data.milestoneId}`;
        entityNameDisplay = (
          <MilestoneNameDisplay
            milestone={{
              id: data.milestoneId,
              name: data.milestoneName || data.entityName,
              milestoneTypeIconName: data.milestoneTypeIconName,
            }}
            showIcon={true}
          />
        );
      }

      return (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{t("commentMentionTitle")}</h4>
          <div className="space-y-1 text-sm text-muted-foreground">
            <div className="flex flex-wrap items-center gap-1">
              <UserNameCell userId={data.creatorId} hideLink />
              <span>{t("mentionedYouInComment")}</span>
            </div>
            {entityLink && (
              <div className="flex items-center gap-1">
                <Link
                  href={entityLink}
                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                >
                  {entityNameDisplay}
                  <ExternalLink className="h-3 w-3" />
                </Link>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1">
              <span>{t("inProject")}</span>
              <ProjectNameCell
                projectId={data.projectId}
                value={data.projectName}
                size="sm"
              />
            </div>
          </div>
        </div>
      );
    }

    // Fallback for notifications without access or old format
    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{notification.title}</h4>
        <p className="text-sm text-muted-foreground">{notification.message}</p>
      </div>
    );
  }

  // Handle milestone due reminders
  if (notification.type === "MILESTONE_DUE_REMINDER") {
    // Check if we have the data structure with all IDs
    if (data.projectId && data.milestoneId) {
      const milestoneLink = `/projects/milestones/${data.projectId}/${data.milestoneId}`;
      const isOverdue = data.isOverdue;
      const dueDate = data.dueDate
        ? new Date(data.dueDate).toLocaleDateString(locale)
        : "";

      return (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">
            {isOverdue
              ? t("milestoneOverdueTitle")
              : t("milestoneDueSoonTitle")}
          </h4>
          <div className="space-y-1 text-sm text-muted-foreground">
            <div className="flex flex-wrap items-center gap-1">
              <Link
                href={milestoneLink}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <MilestoneNameDisplay
                  milestone={{
                    id: data.milestoneId,
                    name: data.milestoneName,
                    milestoneTypeIconName: data.milestoneTypeIconName,
                  }}
                  showIcon={true}
                />
                <ExternalLink className="h-3 w-3" />
              </Link>
              <span>{t("inProject")}</span>
              <ProjectNameCell
                projectId={data.projectId}
                value={data.projectName}
                size="sm"
              />
            </div>
            <div className="text-xs">
              {isOverdue
                ? tMilestones("overdue", { name: data.milestoneName, dueDate })
                : tMilestones("dueSoon", { name: data.milestoneName, dueDate })}
            </div>
          </div>
        </div>
      );
    }

    // Fallback for old notifications without full data
    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{notification.title}</h4>
        <p className="text-sm text-muted-foreground">{notification.message}</p>
      </div>
    );
  }

  // Handle share link accessed notifications
  if (notification.type === "SHARE_LINK_ACCESSED") {
    if (data.shareLinkId) {
      const viewedAt = data.viewedAt
        ? new Date(data.viewedAt).toLocaleDateString(locale, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })
        : "";
      const viewer =
        data.viewerName ||
        data.viewerEmail ||
        t("shareLinkAccessedAnonymousViewer");

      return (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{t("shareLinkAccessedTitle")}</h4>
          <div className="space-y-1 text-sm text-muted-foreground">
            <p>
              {t("shareLinkAccessedMessage", {
                viewer,
                shareTitle: data.shareTitle ?? "",
              })}
            </p>
            {viewedAt && (
              <p className="text-xs">
                {t("viewedAt")}: {viewedAt}
              </p>
            )}
            {data.projectId && (
              <div className="flex flex-wrap items-center gap-1">
                <span>{t("inProject")}:</span>
                <ProjectNameCell
                  projectId={data.projectId}
                  value=""
                  size="sm"
                />
              </div>
            )}
          </div>
        </div>
      );
    }

    // Fallback for notifications without complete data
    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{notification.title}</h4>
        <p className="text-sm text-muted-foreground">{notification.message}</p>
      </div>
    );
  }

  // Handle expired integration connections (OAuth token no longer refreshable)
  if (notification.type === "INTEGRATION_AUTH_EXPIRED") {
    const integrationName = data.integrationName || notification.title;
    // The OAuth kickoff is an API route (no locale prefix), so use a plain
    // anchor rather than the i18n Link wrapper.
    const reconnectUrl =
      data.provider && data.integrationId
        ? `/api/integrations/oauth/${String(data.provider).toLowerCase()}/auth?integrationId=${data.integrationId}&returnUrl=${encodeURIComponent("/integrations/auth-complete")}`
        : null;

    return (
      <div className="space-y-2">
        <h4 className="text-sm font-medium">
          {t("integrationAuthExpiredTitle")}
        </h4>
        <div className="space-y-1 text-sm text-muted-foreground">
          <p>{t("integrationAuthExpiredMessage", { integrationName })}</p>
          {reconnectUrl && (
            <a
              href={reconnectUrl}
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              {t("integrationAuthExpiredReconnect")}
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      </div>
    );
  }

  // Handle new-user-registration notifications (sent to system admins).
  if (notification.type === "USER_REGISTERED") {
    if (data.newUserName && data.newUserEmail) {
      const messageKey =
        data.registrationMethod === "sso"
          ? "userRegisteredMessageSso"
          : data.registrationMethod === "magicLink"
            ? "userRegisteredMessageMagicLink"
            : "userRegisteredMessageForm";
      return (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{t("userRegisteredTitle")}</h4>
          <div className="space-y-1 text-sm text-muted-foreground">
            <p>
              {t(messageKey, {
                userName: data.newUserName,
                userEmail: data.newUserEmail,
              })}
            </p>
            <div className="flex items-center gap-1">
              <Link
                href="/admin/users"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                {t("viewUserList")}
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          </div>
        </div>
      );
    }
    // Fallback for older notifications without complete data.
    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{notification.title}</h4>
        <p className="text-sm text-muted-foreground">{notification.message}</p>
      </div>
    );
  }

  // Handle review request + review-decision + review-cancelled notifications.
  // All five types share the same entity / project / transition rendering;
  // the title and subject phrasing differ per type. Persisted `title` and
  // `message` are fallback-only — the renderer composes localized copy from
  // the data payload at display time (see workers/emailWorker.ts for the
  // matching server-side composition).
  if (
    notification.type === "REVIEW_REQUESTED" ||
    notification.type === "REVIEW_APPROVED" ||
    notification.type === "REVIEW_CHANGES_REQUESTED" ||
    notification.type === "REVIEW_REJECTED" ||
    notification.type === "REVIEW_CANCELLED" ||
    notification.type === "REVIEW_REMINDER" ||
    notification.type === "REVIEW_DECISION_REVERTED"
  ) {
    if (data.projectId && data.entityType && data.entityId) {
      const entityLink =
        data.entityType === "CASE"
          ? `/projects/repository/${data.projectId}/${data.entityId}`
          : data.entityType === "RUN"
            ? `/projects/runs/${data.projectId}/${data.entityId}`
            : `/projects/sessions/${data.projectId}/${data.entityId}`;

      const entityNameDisplay =
        data.entityType === "CASE" ? (
          <CaseDisplay
            testCase={{ id: data.entityId, name: data.entityName }}
            showIcon={true}
          />
        ) : data.entityType === "RUN" ? (
          <TestRunNameDisplay
            testRun={{ id: data.entityId, name: data.entityName }}
            showIcon={true}
          />
        ) : (
          <SessionNameDisplay
            session={{ id: data.entityId, name: data.entityName }}
            showIcon={true}
          />
        );

      let title: string;
      let action: string;
      let actorUserId: string | undefined;
      if (notification.type === "REVIEW_REQUESTED") {
        title = t("reviewRequestedTitle");
        action = t("reviewRequestedAction");
        actorUserId = data.requesterUserId;
      } else if (notification.type === "REVIEW_APPROVED") {
        title = t("reviewApprovedTitle");
        action = t("reviewApprovedAction");
        actorUserId = data.deciderUserId;
      } else if (notification.type === "REVIEW_CHANGES_REQUESTED") {
        title = t("reviewChangesRequestedTitle");
        action = t("reviewChangesRequestedAction");
        actorUserId = data.deciderUserId;
      } else if (notification.type === "REVIEW_REJECTED") {
        title = t("reviewRejectedTitle");
        action = t("reviewRejectedAction");
        actorUserId = data.deciderUserId;
      } else if (notification.type === "REVIEW_CANCELLED") {
        title = t("reviewCancelledTitle");
        action = t("reviewCancelledAction");
        actorUserId = data.cancelerUserId;
      } else if (notification.type === "REVIEW_DECISION_REVERTED") {
        title = t("reviewDecisionRevertedTitle");
        // An admin can revert somebody else's decision; name them rather than
        // implying the reverter decided it.
        action =
          data.deciderUserId && data.deciderUserId !== data.reverterUserId
            ? t("reviewDecisionRevertedActionOther", {
                deciderName: data.deciderName ?? "",
              })
            : t("reviewDecisionRevertedAction");
        actorUserId = data.reverterUserId;
      } else {
        // REVIEW_REMINDER
        title = t("reviewReminderTitle");
        action = t("reviewReminderAction");
        actorUserId = data.requesterUserId;
      }

      const commentText =
        notification.type === "REVIEW_REQUESTED"
          ? data.commentText
          : notification.type === "REVIEW_CANCELLED" ||
              notification.type === "REVIEW_REMINDER" ||
              notification.type === "REVIEW_DECISION_REVERTED"
            ? undefined
            : data.decisionComment;

      // A bulk request collapses N requests into this one row, so neither the
      // representative entity nor its transition is the right thing to show:
      // the batch spans many entities and (under strict-transitive gating)
      // potentially several different gates. Link to the review inbox and
      // state the count instead.
      const bulkCount =
        notification.type === "REVIEW_REQUESTED" &&
        typeof data.bulkCount === "number" &&
        data.bulkCount > 1
          ? data.bulkCount
          : null;

      const bulkSummary =
        bulkCount === null
          ? null
          : t(
              data.entityType === "CASE"
                ? "reviewBulkSummaryCase"
                : data.entityType === "RUN"
                  ? "reviewBulkSummaryRun"
                  : "reviewBulkSummarySession",
              { count: bulkCount }
            );

      return (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{title}</h4>
          <div className="space-y-1 text-sm text-muted-foreground">
            <div className="flex flex-wrap items-center gap-1">
              {actorUserId && <UserNameCell userId={actorUserId} hideLink />}
              <span>{action}</span>
            </div>
            <div className="flex items-center gap-1">
              <Link
                href={bulkCount !== null ? "/reviews" : entityLink}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                {bulkCount !== null ? bulkSummary : entityNameDisplay}
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span>{t("inProject")}</span>
              <ProjectNameCell
                projectId={data.projectId}
                value={data.projectName}
                size="sm"
              />
            </div>
            {bulkCount === null && data.fromStateName && data.toStateName && (
              <div className="text-xs">
                {t("reviewTransition", {
                  from: data.fromStateName,
                  to: data.toStateName,
                })}
              </div>
            )}
            {/* `hoursPending > 0` rather than a bare truthiness check: a
                reminder sent on a request less than an hour old carries 0,
                and `0 && <div>` evaluates to 0 — which React renders as a
                stray "0" in the notification body. Zero also has nothing to
                say ("Pending for 0 hours"), so the line is simply omitted.
                Only reachable since reminders became manually sendable — the
                scheduled scan never looks at a request younger than the
                threshold, whose minimum is a full day. */}
            {notification.type === "REVIEW_REMINDER" &&
              typeof data.hoursPending === "number" &&
              data.hoursPending > 0 && (
                <div className="text-xs">
                  {t("reviewReminderHoursPending", {
                    hoursPending: data.hoursPending,
                    pendingFor: formatHoursAsRelativeDuration(
                      data.hoursPending,
                      locale
                    ),
                  })}
                </div>
              )}
            {typeof commentText === "string" && commentText.length > 0 && (
              <div className="line-clamp-2 text-xs italic">
                {t("reviewCommentPreview", { comment: commentText })}
              </div>
            )}
          </div>
        </div>
      );
    }

    // Fallback for notifications without complete data.
    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{notification.title}</h4>
        <p className="text-sm text-muted-foreground">{notification.message}</p>
      </div>
    );
  }

  // Handle system announcements
  if (
    notification.type === "SYSTEM_ANNOUNCEMENT" ||
    notification.type === "WHATS_NEW"
  ) {
    const hasRichContent = notification.data?.richContent;
    const hasHtmlContent = notification.data?.htmlContent;
    const isSendCeilingAlert =
      notification.data?.alert === "magicLinkSendCeiling" &&
      typeof notification.data?.ceiling === "number";
    const title = isSendCeilingAlert
      ? t("magicLinkSendCeilingTitle")
      : notification.title;
    const message = isSendCeilingAlert
      ? t("magicLinkSendCeilingMessage", {
          ceiling: notification.data.ceiling,
        })
      : notification.message;

    return (
      <div className="space-y-2">
        <div className="-mt-1 flex items-start gap-2">
          <Megaphone className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <h4 className="text-sm font-medium">{title}</h4>
        </div>
        <div className="space-y-1">
          {hasHtmlContent ? (
            <div
              className="prose prose-sm max-w-none text-sm text-muted-foreground dark:prose-invert prose-headings:text-foreground prose-a:text-primary prose-a:underline prose-strong:font-semibold prose-strong:text-foreground"
              dangerouslySetInnerHTML={{
                __html: notification.data.htmlContent,
              }}
            />
          ) : hasRichContent ? (
            <div className="text-sm text-muted-foreground">
              <TextFromJson
                jsonString={JSON.stringify(notification.data.richContent)}
                format="html"
                room="notification"
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{message}</p>
          )}
          {notification.data?.sentByName && (
            <p className="mt-2 text-xs text-muted-foreground">
              {t("sentBy", { name: notification.data.sentByName })}
            </p>
          )}
        </div>
      </div>
    );
  }

  if (notification.type === "NEW_RELEASE_AVAILABLE") {
    const releaseUrl =
      typeof data.releaseUrl === "string" &&
      data.releaseUrl.startsWith("https://")
        ? data.releaseUrl
        : null;
    if (data.latestVersion && data.currentVersion) {
      return (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">
            {t("newReleaseTitle", { version: data.latestVersion })}
          </h4>
          <div className="space-y-1 text-sm text-muted-foreground">
            <p>{t("newReleaseMessage", { version: data.currentVersion })}</p>
            {data.latestOnLineVersion && (
              <p>
                {t("newReleaseOnLine", { version: data.latestOnLineVersion })}
              </p>
            )}
            {releaseUrl && (
              <div className="flex items-center gap-1">
                <a
                  href={releaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                >
                  {t("newReleaseNotesLink")}
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}
          </div>
        </div>
      );
    }
    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{notification.title}</h4>
        <p className="text-sm text-muted-foreground">{notification.message}</p>
      </div>
    );
  }

  if (notification.type === "CASES_DRAFTED") {
    const folderLink =
      data.projectId && data.folderId
        ? `/projects/repository/${data.projectId}/?node=${data.folderId}`
        : null;
    return (
      <div className="space-y-2">
        <h4 className="text-sm font-medium">{t("casesDraftedTitle")}</h4>
        <div className="space-y-1 text-sm text-muted-foreground">
          <p>
            {t("casesDraftedMessage", {
              count: data.caseCount ?? 0,
              issueKey: data.issueKey ?? "",
            })}
          </p>
          {folderLink && (
            <div className="flex items-center gap-1">
              <Link
                href={folderLink}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                {t("casesDraftedReviewLink", {
                  folderName: data.folderName ?? "",
                })}
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          )}
          {data.issueTitle && (
            <p className="truncate text-xs">{data.issueTitle}</p>
          )}
        </div>
      </div>
    );
  }

  if (notification.type === "CASES_UPDATED") {
    const kind: string = data.kind ?? "summary";
    const suggested = Number(data.suggested ?? 0);
    // The issue's test cases in every folder. A reminder narrows them to the
    // ones with a change waiting.
    const casesLink =
      data.projectId && data.issueId
        ? `/projects/repository/${data.projectId}?view=issues&f=issues:any:${data.issueId}${
            kind === "reminder" ? "&f=suggestions:is:1" : ""
          }`
        : null;
    const webhooksLink = data.projectId
      ? `/projects/settings/${data.projectId}/webhooks`
      : null;
    const counts = (
      [
        ["rewritten", "casesUpdatedRewritten"],
        ["added", "casesUpdatedAdded"],
        ["deleted", "casesUpdatedDeleted"],
        ["suggested", "casesUpdatedSuggested"],
      ] as const
    ).filter(([field]) => Number(data[field] ?? 0) > 0);
    const deletedNames: string[] = Array.isArray(data.deletedNames)
      ? data.deletedNames
      : [];
    return (
      <div className="space-y-2">
        <h4 className="text-sm font-medium">
          {t(
            kind === "failed"
              ? "casesUpdatedFailedTitle"
              : kind === "reminder"
                ? "casesUpdatedReminderTitle"
                : "casesUpdatedTitle"
          )}
        </h4>
        <div className="space-y-1 text-sm text-muted-foreground">
          {kind === "failed" ? (
            <>
              <p>
                {t("casesUpdatedFailedMessage", {
                  issueKey: data.issueKey ?? "",
                })}
              </p>
              {data.detail && (
                <p>{t("casesUpdatedFailedReason", { detail: data.detail })}</p>
              )}
            </>
          ) : kind === "reminder" ? (
            <p>
              {t("casesUpdatedReminderMessage", {
                count: suggested,
                issueKey: data.issueKey ?? "",
              })}
            </p>
          ) : (
            <>
              <p>
                {t("casesUpdatedIssueChanged", {
                  issueKey: data.issueKey ?? "",
                })}
              </p>
              {counts.map(([field, key]) => (
                <p key={field}>{t(key, { count: Number(data[field]) })}</p>
              ))}
              {deletedNames.length > 0 && (
                <p className="truncate text-xs">{deletedNames.join(", ")}</p>
              )}
            </>
          )}
          {casesLink && kind !== "failed" && (
            <div className="flex items-center gap-1">
              <Link
                href={casesLink}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                {t("casesUpdatedLink")}
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          )}
          {webhooksLink && kind === "failed" && (
            <div className="flex items-center gap-1">
              <Link
                href={webhooksLink}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                {t("casesUpdatedFailedLink")}
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          )}
          {data.issueTitle && (
            <p className="truncate text-xs">{data.issueTitle}</p>
          )}
        </div>
      </div>
    );
  }

  if (notification.type === "WEBHOOK_ENDPOINT_DISABLED") {
    const name: string = data.endpointName ?? "";
    // A system-level endpoint belongs to no project.
    const inProject = typeof data.projectId === "number";
    return (
      <div className="space-y-2">
        <h4 className="text-sm font-medium">
          {t("webhookEndpointDisabledTitle")}
        </h4>
        <div className="space-y-1 text-sm text-muted-foreground">
          <p>
            {inProject
              ? t("webhookEndpointDisabledMessage", {
                  name,
                  projectName: data.projectName ?? "",
                })
              : t("webhookEndpointDisabledSystemMessage", { name })}
          </p>
          <div className="flex items-center gap-1">
            <Link
              href={
                inProject
                  ? `/projects/settings/${data.projectId}/webhooks`
                  : "/admin/webhooks"
              }
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            >
              {inProject
                ? t("casesUpdatedFailedLink")
                : t("webhookEndpointDisabledSystemLink")}
              <ExternalLink className="h-3 w-3" />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (notification.type === "AI_STEPS_DERIVED") {
    if (data.projectId && data.testRunId) {
      const runLink = `/projects/runs/${data.projectId}/${data.testRunId}`;
      return (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{t("aiStepsDerivedTitle")}</h4>
          <div className="space-y-1 text-sm text-muted-foreground">
            <p>
              {t("aiStepsDerivedMessage", {
                count: data.derivedCount ?? 0,
              })}
            </p>
            <div className="flex items-center gap-1">
              <Link
                href={runLink}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                {t("aiStepsDerivedReviewLink")}
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
            {data.testRunName && (
              <p className="truncate text-xs">{data.testRunName}</p>
            )}
          </div>
        </div>
      );
    }

    // Fallback for notifications without complete data
    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{notification.title}</h4>
        <p className="text-sm text-muted-foreground">{notification.message}</p>
      </div>
    );
  }

  if (notification.type === "RUN_CASE_UNBLOCKED") {
    if (data.projectId && data.testRunId && data.testCaseId) {
      const caseLink = `/projects/runs/${data.projectId}/${data.testRunId}?selectedCase=${data.testCaseId}`;
      return (
        <div
          className="space-y-2"
          data-testid="notification-run-case-unblocked"
        >
          <h4 className="text-sm font-medium">{t("runCaseUnblockedTitle")}</h4>
          <div className="space-y-1 text-sm text-muted-foreground">
            <p>
              {t("runCaseUnblockedPrerequisitePassed", {
                prerequisiteName: data.prerequisiteCaseName ?? "",
              })}
            </p>
            <div className="flex items-center gap-1">
              <Link
                href={caseLink}
                data-testid="notification-run-case-unblocked-link"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <CaseDisplay
                  testCase={{
                    id: data.testCaseId,
                    name: data.testCaseName || data.entityName,
                  }}
                  showIcon={true}
                />
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span>{t("inTestRun")}</span>
              <TestRunNameDisplay
                testRun={{ id: data.testRunId, name: data.testRunName }}
                showIcon={true}
              />
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span>{t("inProject")}</span>
              <ProjectNameCell
                projectId={data.projectId}
                value={data.projectName}
                size="sm"
              />
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{notification.title}</h4>
        <p className="text-sm text-muted-foreground">{notification.message}</p>
      </div>
    );
  }

  if (notification.type === "ALERT_TRIGGERED") {
    return <AlertTriggeredNotification data={data} />;
  }

  if (notification.type === "RUN_READY_TO_COMPLETE") {
    if (data.projectId && data.testRunId) {
      const runLink = `/projects/runs/${data.projectId}/${data.testRunId}`;
      return (
        <div
          className="space-y-2"
          data-testid="notification-run-ready-to-complete"
        >
          <h4 className="text-sm font-medium">
            {t("runReadyToCompleteTitle")}
          </h4>
          <div className="space-y-1 text-sm text-muted-foreground">
            <p>
              {t("runReadyToCompleteExecuted", {
                count: data.caseCount ?? 0,
              })}
            </p>
            {/* The run is named the way every other notification names one:
                a linked TestRunNameDisplay with its icon, then "in project"
                and the project cell. */}
            <div className="flex items-center gap-1">
              <Link
                href={runLink}
                data-testid="notification-run-ready-link"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <TestRunNameDisplay
                  testRun={{
                    id: data.testRunId,
                    name: data.testRunName || data.entityName,
                  }}
                  showIcon={true}
                />
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              <span>{t("inProject")}</span>
              <ProjectNameCell
                projectId={data.projectId}
                value={data.projectName}
                size="sm"
              />
            </div>
          </div>
        </div>
      );
    }

    // Fallback for notifications without complete data
    return (
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{notification.title}</h4>
        <p className="text-sm text-muted-foreground">{notification.message}</p>
      </div>
    );
  }

  // Fallback for other notification types
  return (
    <div className="space-y-1">
      <h4 className="text-sm font-medium">{notification.title}</h4>
      <p className="text-sm text-muted-foreground">{notification.message}</p>
    </div>
  );
}
