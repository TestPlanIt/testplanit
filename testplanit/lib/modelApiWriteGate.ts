import { AsyncLocalStorage } from "async_hooks";
import type { ReviewEntityType } from "~/zenstack/models";

/**
 * Why a write that came in through the model API was refused. The route turns
 * it into the response; see `app/api/model/[...path]/route.ts`.
 */
export type ModelApiWriteRejection =
  | {
      code: "REVIEW_REQUIRED";
      entityType: ReviewEntityType;
      entityId: number;
      toStateId: number;
    }
  | {
      code: "COMPLETE_NOT_PERMITTED";
      entityType: "RUN" | "SESSION" | "MILESTONE";
      entityIds: number[];
    }
  | { code: "EDIT_WINDOW_EXPIRED" }
  | { code: "ID_CHANGE_NOT_PERMITTED" }
  | { code: "RUN_COMPLETED"; message: string }
  | { code: "RESULT_OF_EARLIER_ROWS"; message: string }
  | { code: "SENSITIVE_VALUE_MASKED"; message: string }
  | { code: "SENSITIVE_FLAG"; message: string }
  | { code: "RESTRICTED_FIELD"; message: string }
  | { code: "ISSUES_NOT_PERMITTED" }
  | { code: "CONNECTION_NOT_GRANTED"; message: string };

/**
 * The frame the model API route opens around its handler. While it is open,
 * `writeGatePlugin` checks every row the request changes, whatever shape the
 * request had. Writers that open no frame (workers, importers, the dedicated
 * routes) are not checked there: they have no end user behind them, or do
 * their own checks.
 *
 * The plugin runs while the write holds its database connection and must
 * not take another, so what it cannot read with plain SQL is put here by the
 * route before the handler starts.
 */
export interface ModelApiWriteGate {
  actorUserId: string;
  actorAccess: string | null | undefined;
  /**
   * Whether the user may close runs, sessions or milestones in a project, as
   * `${area}:${projectId}` (area is TestRuns, Sessions or Milestones). A project that is
   * not listed counts as no.
   */
  canCloseByProject: Map<string, boolean>;
  /**
   * Create states the route already resolved for this request, as
   * `${scope}:${projectId}:${stateId}`. The plugin skips the same lookup.
   */
  resolvedCreateStates: Set<string>;
  /**
   * The projects where the user has Add/Edit on a restricted-fields area, by
   * area name (SessionsRestrictedFields, TestRunResultRestrictedFields). An
   * area or a project that is not listed counts as no, and so does leaving
   * this unset: the route fills it in when the request can reach a field
   * value.
   */
  restrictedFieldProjects?: Map<string, ReadonlySet<number>>;
  /**
   * The projects where the user has Add/Edit on Issues. A project that is not
   * listed counts as no, and so does leaving this unset: the route fills it in
   * when the request can reach an issue or an issue link.
   */
  issueProjects?: ReadonlySet<number>;
  /** Set by the plugin just before it aborts the write. */
  rejection?: ModelApiWriteRejection;
}

export class ModelApiWriteRejectedError extends Error {
  constructor(readonly rejection: ModelApiWriteRejection) {
    super(rejection.code);
    this.name = "ModelApiWriteRejectedError";
  }
}

// Next.js loads this module once per server layer while the database clients,
// and the plugins on them, are cached on globalThis. The storage is kept there
// too so the route and the plugin always share one.
const globalForGate = globalThis as unknown as {
  __tpiModelApiWriteGateStorage?: AsyncLocalStorage<ModelApiWriteGate>;
};

const storage = (globalForGate.__tpiModelApiWriteGateStorage ??=
  new AsyncLocalStorage<ModelApiWriteGate>());

export function runWithModelApiWriteGate<T>(
  gate: ModelApiWriteGate,
  fn: () => T
): T {
  return storage.run(gate, fn);
}

export function getModelApiWriteGate(): ModelApiWriteGate | undefined {
  return storage.getStore();
}

/**
 * Records the reason on the model API frame, when one is open, so the route
 * answers with it. For plugins that refuse a write wherever it comes from and
 * throw their own error.
 */
export function noteModelApiWriteRejection(
  rejection: ModelApiWriteRejection
): void {
  const gate = storage.getStore();
  if (gate) gate.rejection ??= rejection;
}

/** Records the reason on the open frame and returns the error to throw. */
export function rejectModelApiWrite(
  gate: ModelApiWriteGate,
  rejection: ModelApiWriteRejection
): ModelApiWriteRejectedError {
  gate.rejection ??= rejection;
  return new ModelApiWriteRejectedError(gate.rejection);
}
