/**
 * Trackers whose issues have no priority field. A synced issue from one of
 * them never carries a priority, so lists hide that column by default when a
 * project uses no other tracker.
 */
/**
 * Trackers whose stored issue keys the issue details route resolves, so an
 * issue's hover card asks it for the tracker's live details.
 */
export const PROVIDERS_WITH_ISSUE_DETAILS: ReadonlySet<string> = new Set([
  "JIRA",
  "GITHUB",
  "GITLAB",
  "GITEA",
]);

export const PROVIDERS_WITHOUT_ISSUE_PRIORITY: ReadonlySet<string> = new Set([
  "GITLAB",
  "GITEA",
]);
