/**
 * The seeded default status. Its row cannot be renamed, disabled or deleted,
 * so its systemName is the one status name that is safe to match on.
 */
export const UNTESTED_STATUS_SYSTEM_NAME = "untested";

interface StatusIdentity {
  systemName?: string | null;
}

/**
 * A run case is untested when it has no status, or still holds the seeded
 * default (imports and seeds write that row instead of leaving the status
 * empty).
 */
export function isUntestedStatus(
  status: StatusIdentity | null | undefined
): boolean {
  return status == null || status.systemName === UNTESTED_STATUS_SYSTEM_NAME;
}

/**
 * What a run case with no result to show is called: Pending while its run is
 * open, Untested once the run is completed and the case can no longer be run.
 */
export function unexecutedLabelKey(
  runIsCompleted: boolean | null | undefined
): "common.status.pending" | "common.labels.untested" {
  return runIsCompleted ? "common.labels.untested" : "common.status.pending";
}

/**
 * Whether a run case goes by that name instead of by a status of its own: it
 * has no status, or its run is completed and it holds the Untested status. On
 * an open run a case recorded as Untested keeps that status's own name.
 */
export function readsAsUnexecuted(
  status: StatusIdentity | null | undefined,
  runIsCompleted: boolean | null | undefined
): boolean {
  return (
    status == null || (runIsCompleted === true && isUntestedStatus(status))
  );
}
