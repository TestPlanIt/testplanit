/**
 * Trackers whose issues have no priority field. A synced issue from one of
 * them never carries a priority, so lists hide that column by default when a
 * project uses no other tracker.
 */
export const PROVIDERS_WITHOUT_ISSUE_PRIORITY: ReadonlySet<string> = new Set([
  "GITLAB",
  "GITEA",
]);
