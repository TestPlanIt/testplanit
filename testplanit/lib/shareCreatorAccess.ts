import { isCrossProjectReportType } from "~/lib/reports/sharedReportPayload";
import { userHasProjectAccess } from "~/lib/services/projectAccess";

export const SHARE_UNAVAILABLE_ERROR =
  "This share link can no longer show its report";

/** What the checks below read of the account that created a link. */
export const SHARE_CREATOR_STANDING_SELECT = {
  access: true,
  isActive: true,
  isDeleted: true,
} as const;

interface ShareWithCreator {
  entityType: string;
  entityConfig: unknown;
  projectId: number | null;
  createdById: string;
  createdBy: { access: string; isActive: boolean; isDeleted: boolean } | null;
  snapshot: unknown;
}

const isLiveReport = (share: ShareWithCreator) =>
  share.entityType === "REPORT" && !share.snapshot;

/**
 * Whether the account that created a share could still open what it shows:
 * an active account that can open the share's project, or for a cross-project
 * report an active system admin.
 */
async function creatorStillReaches(share: ShareWithCreator): Promise<boolean> {
  const creator = share.createdBy;
  if (!creator?.isActive || creator.isDeleted) return false;
  if (share.entityType === "REPORT") {
    const reportType = (share.entityConfig as { reportType?: unknown } | null)
      ?.reportType;
    if (isCrossProjectReportType(reportType)) return creator.access === "ADMIN";
    if (share.projectId === null) return false;
  }
  return (
    share.projectId === null ||
    userHasProjectAccess({ id: share.createdById }, share.projectId)
  );
}

/**
 * A live report link replays its report with the share-replay token, which
 * skips the report routes' own checks. So it is over, like a revoked link,
 * once the account that created it could no longer run that report. A frozen
 * link serves its stored copy and a saved report only its owner, so neither
 * depends on this.
 */
export async function liveShareIsUnavailable(
  share: ShareWithCreator
): Promise<boolean> {
  return isLiveReport(share) && !(await creatorStillReaches(share));
}

/**
 * Whether a view of the share is reported to its creator: not to an account
 * that could no longer open what the share shows. A live link that still
 * answers has met that already.
 */
export async function shareCreatorHearsOfViews(
  share: ShareWithCreator
): Promise<boolean> {
  return isLiveReport(share) || creatorStillReaches(share);
}
