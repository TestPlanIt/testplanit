import { isRequirementLocked } from "~/lib/services/linkedIssueUpsert";

/**
 * How this app writes the label for an issue-backed row.
 *
 * A tracker-synced issue carries the tracker's key in `name` ("ADM-3176")
 * and the human-readable summary in `title` ("System Smart Panel Template
 * — Designer-Driven Deployment Pipeline"). Showing only `name` leaves a
 * list unreadable; showing only `title` loses the key people search by.
 * So an external issue reads "KEY: Title", and anything else reads `name`.
 *
 * This rule lived as an inline expression inside
 * `components/tables/IssuesDisplay.tsx`. It is shared here so the
 * requirements surface uses the identical convention rather than a second
 * copy that can drift.
 */
/**
 * True when a row has a second string worth showing beyond its own name --
 * a Title field gated on this has nothing to add that the header (which
 * already renders `formatIssueDisplayText`) is not already showing.
 */
export function hasDistinctIssueTitle(issue: {
  name: string;
  title?: string | null;
  externalUrl?: string | null;
}): boolean {
  const { name, title, externalUrl } = issue;
  return Boolean(externalUrl && title && title !== name);
}

export function formatIssueDisplayText(issue: {
  name: string;
  title?: string | null;
  externalUrl?: string | null;
}): string {
  return hasDistinctIssueTitle(issue)
    ? `${issue.name}: ${issue.title}`
    : issue.name;
}

/**
 * `formatIssueDisplayText` without the repository or project that some
 * trackers put in front of the number: "acme/shop#12: Title" reads
 * "#12: Title". For narrow lists, where that prefix repeats on every row and
 * pushes the title out of view; show the full text on hover.
 */
export function shortIssueDisplayText(issue: {
  name: string;
  title?: string | null;
  externalUrl?: string | null;
}): string {
  if (!hasDistinctIssueTitle(issue)) return issue.name;
  const number = /^\S.*(#\d+)$/.exec(issue.name)?.[1];
  return `${number ?? issue.name}: ${issue.title}`;
}

/**
 * `formatIssueDisplayText`'s convention, specialized for the requirement
 * report row shapes (`RequirementCoverageGapReportRow` /
 * `RequirementTraceabilityReportRow`), which carry a `requirementKey`/
 * `requirementTitle` pair but no `externalUrl`.
 *
 * Both requirement creation paths write the SAME trimmed string to name and
 * title -- `CreateRequirementDialog.tsx` (`name: trimmedName, title:
 * trimmedName`) and `RequirementsListView.tsx`'s rename handler (`data: {
 * name: trimmed, title: trimmed }`) -- so a native requirement always has
 * `requirementTitle === requirementKey`. Without the `title !== key` guard
 * below, every native requirement's cell doubled its own name ("New
 * Requirement: New Requirement"); a synced requirement's key and title
 * genuinely differ, so it still renders "KEY: Title".
 */
export function formatRequirementCellText(row: {
  requirementKey?: string;
  requirementTitle?: string | null;
}): string {
  const key = row.requirementKey ?? "";
  const { requirementTitle } = row;
  return requirementTitle && requirementTitle !== key
    ? `${key}: ${requirementTitle}`
    : key;
}

/**
 * Which of a requirement's two status columns the app shows, lock-aware.
 *
 * `Issue.status` is the column the editable Status field writes
 * (`RequirementDetailPanel.tsx`'s `Input`, gated by `LOCKED_ISSUE_FIELDS`).
 * `Issue.externalStatus` is the tracker's own value, written only by the
 * sync path. While a requirement is locked (`isRequirementLocked`, imported
 * rather than re-derived here), the tracker is the one source of truth and
 * `status` cannot be edited anyway, so `externalStatus` wins. Detach is
 * one-way and deliberately never clears `externalStatus` (the tracker
 * reference is kept for provenance), so once a requirement is unlocked --
 * detached or native -- the column the user can actually change has to win
 * instead, or an edit saved through the now-writable Input would display as
 * if it silently failed.
 *
 * This only matters once the two columns diverge. While locked, sync
 * writes both `status` and `externalStatus` from the same `issueData.status`
 * in the same object literal (`SyncService.ts`'s `issueFields`), so a
 * detached requirement nobody has edited yet still resolves to the
 * identical string under either branch. Once detached, the poll strips the
 * locally-owned columns (`LOCKED_ISSUE_FIELDS` — the `isDetachedRequirement`
 * gate in both sync write paths) and refreshes only the mirrors, so a local
 * edit persists across polls and the divergence this resolver arbitrates is
 * durable.
 */
export function resolveRequirementDisplayStatus(row: {
  status?: string | null;
  externalStatus?: string | null;
  isRequirement?: boolean | null;
  integrationId?: number | null;
  requirementDetachedAt?: Date | string | null;
}): string | null {
  return isRequirementLocked(row)
    ? (row.externalStatus ?? row.status ?? null)
    : (row.status ?? row.externalStatus ?? null);
}

/**
 * The priority twin of `resolveRequirementDisplayStatus` — same lock-aware
 * precedence over the same column split (`Issue.priority` is the editable
 * local column, `Issue.externalPriority` the sync-only tracker mirror), for
 * the same reason: while locked the tracker owns the value, and once
 * unlocked the column the user can actually change has to win. Both are
 * nullable with no fabricated fallback — a tracker with no priority
 * concept resolves to null and renders as the dash.
 */
export function resolveRequirementDisplayPriority(row: {
  priority?: string | null;
  externalPriority?: string | null;
  isRequirement?: boolean | null;
  integrationId?: number | null;
  requirementDetachedAt?: Date | string | null;
}): string | null {
  return isRequirementLocked(row)
    ? (row.externalPriority ?? row.priority ?? null)
    : (row.priority ?? row.externalPriority ?? null);
}

/**
 * How a tracker status reads on screen. Trackers with fixed states report
 * them as lower-case tokens (`not_planned`, `opened`); those are written as
 * words starting with a capital. A status that carries any capital is one
 * somebody named, and is shown as they wrote it. What is stored and matched
 * stays the raw value.
 */
export function formatIssueStatus(status: string): string {
  if (!status || status !== status.toLowerCase()) return status;
  const words = status.replace(/_+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : status;
}
