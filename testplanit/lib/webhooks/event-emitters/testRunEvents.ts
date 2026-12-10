import type { JsonValue } from "@zenstackhq/orm";
import type { TxClient } from "~/lib/zenstack";

import { formatRecordKey, RECORD_TYPES } from "~/lib/recordKey";
import { readRecordKeyConfig } from "~/lib/services/recordKeyConfig";
import {
  getPerCaseIterationCounts,
  getTestRunSummary,
} from "~/lib/services/testRunSummary";
import {
  redactValues,
  type ParameterSchemaEntry,
} from "~/lib/services/parameterRedaction";
import { publishTestRunWakeUp } from "~/lib/live/publish";
import { webhookEvents } from "~/lib/webhooks/events";
import { completeExecutionsForRun } from "~/lib/execution/service";
import { getAppUrl } from "~/lib/appUrl";
import { auditTxStore } from "~/lib/audit/auditTxStore";
import { extractTextWithLineBreaks } from "~/utils/extractTextFromJson";

/**
 * Derive the cosmetic `TEST_RUN` display key (e.g. `WEB-TR-1234`) for a run
 * whose project `key` we don't already hold. Reads the record-key config and
 * only spends the project lookup when the feature is enabled. Returns `null`
 * when disabled or the project has no key configured.
 */
async function resolveRunDisplayKey(
  tx: TxClient,
  projectId: number,
  id: number
): Promise<string | null> {
  const { enabled, tokens } = await readRecordKeyConfig(tx);
  if (!enabled) return null;
  const project = await tx.projects.findUnique({
    where: { id: projectId },
    select: { key: true },
  });
  return formatRecordKey({
    projectKey: project?.key ?? null,
    type: RECORD_TYPES.TEST_RUN,
    id,
    tokens,
  });
}

/**
 * Per-value cap for parameter values emitted into webhook payloads.
 * Long values (e.g., copy-pasted JSON blobs in a test-data row) are
 * replaced with a `<value truncated: N bytes>` sentinel so a single
 * 5000-iteration run-completion payload stays bounded. 4 KB matches the
 * cap used by the `iteration.result.recorded` emitter so both surfaces
 * share one ceiling.
 */
const WEBHOOK_VALUE_MAX_BYTES = 4 * 1024;

/**
 * Replace any value whose serialized UTF-8 byte length exceeds the cap
 * with a truncated sentinel. Non-string values (nested objects, arrays)
 * are JSON-serialized before the byte check so an object-shaped parameter
 * value cannot escape the cap. Numbers, booleans, and null pass through
 * unchanged.
 */
function capValueBytes(
  values: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    if (typeof v === "string") {
      const bytes = Buffer.byteLength(v, "utf8");
      if (bytes > WEBHOOK_VALUE_MAX_BYTES) {
        out[k] = `<value truncated: ${bytes} bytes>`;
        continue;
      }
    } else if (v !== null && typeof v === "object") {
      let serialized: string;
      try {
        serialized = JSON.stringify(v);
      } catch {
        out[k] = "<value truncated: unserializable>";
        continue;
      }
      const bytes = Buffer.byteLength(serialized, "utf8");
      if (bytes > WEBHOOK_VALUE_MAX_BYTES) {
        out[k] = `<value truncated: ${bytes} bytes>`;
        continue;
      }
    }
    out[k] = v;
  }
  return out;
}

/**
 * Coerce a Prisma `Json` parametersJson column into the narrow
 * ParameterSchemaEntry[] redaction shape.
 */
function parseParameterSchema(
  value: JsonValue | null | undefined
): ParameterSchemaEntry[] {
  if (!Array.isArray(value)) return [];
  const out: ParameterSchemaEntry[] = [];
  for (const entry of value) {
    if (
      entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      typeof (entry as Record<string, unknown>).name === "string"
    ) {
      const e = entry as Record<string, unknown>;
      out.push({
        name: String(e.name),
        sensitive: e.sensitive === true,
      });
    }
  }
  return out;
}

/**
 * Emit per-mutation outbound webhook events for TestRuns lifecycle.
 * Detection logic for state transitions and the "transitioned-into-
 * completed" sub-case lives here so the lib/db.ts `$extends`
 * middleware can stay generic.
 *
 * Every emit is bound to the caller's tx (webhookEvents.emit requires tx)
 * so the outbox row commits with the producing entity write.
 */

/** Minimal shape we read from a TestRuns row to assemble payloads. */
export interface TestRunRow {
  id: number;
  projectId: number;
  name: string;
  stateId: number | null;
  /** Source of truth for "is this run done" — flipping this triggers
   *  test_run.completed regardless of whether stateId changed. */
  isCompleted?: boolean;
}

interface EmitOptions {
  projectId?: number;
  actorUserId?: string | null;
}

export async function emitTestRunCreated(
  row: TestRunRow,
  tx: TxClient,
  opts: EmitOptions = {}
): Promise<void> {
  let stateName: string | null = null;
  let stateColor: string | null = null;
  let stateIsCompleted = false;
  if (row.stateId != null) {
    const state = await tx.workflows.findUnique({
      where: { id: row.stateId },
      select: {
        name: true,
        workflowType: true,
        color: { select: { value: true } },
      },
    });
    stateName = state?.name ?? null;
    stateColor = state?.color?.value ?? null;
    stateIsCompleted = state?.workflowType === "DONE";
  }
  const displayKey = await resolveRunDisplayKey(tx, row.projectId, row.id);
  await webhookEvents.emit(
    "test_run.created",
    {
      runId: row.id,
      runTitle: row.name,
      projectId: row.projectId,
      displayKey,
      stateId: row.stateId,
      stateName,
      stateColor,
      isCompleted: stateIsCompleted,
    },
    {
      projectId: opts.projectId ?? row.projectId,
      tx,
      actorUserId: opts.actorUserId,
    }
  );
  // Wake the runs-list consumer so a newly created run appears without a
  // manual refresh (the per-project channel feeds the list page).
  publishTestRunWakeUp({
    event: "test_run.created",
    runId: row.id,
    projectId: row.projectId,
  });
}

export async function emitTestRunUpdateEvents(
  oldRow: TestRunRow | null,
  newRow: TestRunRow,
  tx: TxClient,
  opts: EmitOptions = {}
): Promise<void> {
  if (!oldRow) return;

  // Two INDEPENDENT lifecycle transitions on TestRuns. Either, both, or
  // neither can fire on a given update:
  //   - state_changed: stateId changed
  //   - completed:     isCompleted flipped false → true
  // isCompleted is the canonical "this run is done" signal on TestRuns —
  // a project admin can mark a run completed without changing its state,
  // and conversely change state without marking completed (e.g. moving
  // between IN_PROGRESS workflows). The Workflows.workflowType is for
  // workflow categorization, not the source of truth for completion.
  const stateChanged = oldRow.stateId !== newRow.stateId;
  const completedTransition =
    oldRow.isCompleted !== true && newRow.isCompleted === true;
  if (!stateChanged && !completedTransition) return;

  // Resolve the cosmetic run key once; both the state_changed and completed
  // payloads below share it.
  const displayKey = await resolveRunDisplayKey(
    tx,
    newRow.projectId,
    newRow.id
  );

  if (stateChanged) {
    const [fromState, toState] = await Promise.all([
      oldRow.stateId != null
        ? tx.workflows.findUnique({
            where: { id: oldRow.stateId },
            select: {
              name: true,
              workflowType: true,
              color: { select: { value: true } },
            },
          })
        : Promise.resolve(null),
      newRow.stateId != null
        ? tx.workflows.findUnique({
            where: { id: newRow.stateId },
            select: {
              name: true,
              workflowType: true,
              color: { select: { value: true } },
            },
          })
        : Promise.resolve(null),
    ]);

    await webhookEvents.emit(
      "test_run.state_changed",
      {
        runId: newRow.id,
        runTitle: newRow.name,
        projectId: newRow.projectId,
        displayKey,
        from: {
          stateId: oldRow.stateId,
          stateName: fromState?.name ?? null,
          stateColor: fromState?.color?.value ?? null,
          isCompleted: oldRow.isCompleted === true,
        },
        to: {
          stateId: newRow.stateId,
          stateName: toState?.name ?? null,
          stateColor: toState?.color?.value ?? null,
          isCompleted: newRow.isCompleted === true,
        },
        isCompletedTransition: completedTransition,
      },
      {
        projectId: opts.projectId ?? newRow.projectId,
        tx,
        actorUserId: opts.actorUserId,
      }
    );
    publishTestRunWakeUp({
      event: "test_run.state_changed",
      runId: newRow.id,
      projectId: newRow.projectId,
    });
  }

  if (completedTransition) {
    // Whoever completed the run (a person, the CLI, a reporter, the
    // abandoned-run sweeper) also finished any dispatched execution.
    await completeExecutionsForRun(tx, newRow.id);
    // Payload is the full TestRunSummaryData shape used by the in-app
    // summary UI, enriched with run identity + deep-link so Slack (and
    // any other consumer) can render a self-contained message without
    // an API round-trip.
    const summary = await getTestRunSummary(newRow.id, { client: tx });
    // Per-case iteration counts read from denormalized counters on
    // TestRunCases. Non-parameterized cases report iterationCount: 0
    // (no false positives). Single SELECT inside the same tx as
    // getTestRunSummary so the snapshot is consistent.
    const perCaseIterationCounts = await getPerCaseIterationCounts(
      newRow.id,
      tx
    );
    // For parameterized cases, append per-iteration redacted values so
    // subscribers can route on parameter context without an API
    // round-trip. `viewerCanReadSensitive` is hardcoded `false` — the
    // external webhook subscriber is never a viewer. Each value is
    // capped at 4 KB to bound payload size for 5000-iteration runs.
    const perCaseRedactedIterations = await assemblePerCaseRedactedIterations(
      newRow.id,
      tx
    );
    const baseUrl = getAppUrl();
    // Locale-less path; next-intl resolves the recipient's preferred locale at request time.
    const runUrl = `${baseUrl}/projects/runs/${newRow.projectId}/${newRow.id}`;
    await webhookEvents.emit(
      "test_run.completed",
      {
        ...(summary as unknown as Record<string, unknown>),
        perCaseIterationCounts,
        perCaseRedactedIterations,
        runId: newRow.id,
        runTitle: newRow.name,
        displayKey,
        runUrl,
      },
      {
        projectId: opts.projectId ?? newRow.projectId,
        tx,
        actorUserId: opts.actorUserId,
      }
    );
    publishTestRunWakeUp({
      event: "test_run.completed",
      runId: newRow.id,
      projectId: newRow.projectId,
    });
  }
}

/**
 * Per-case redacted iteration values for the `test_run.completed` webhook
 * payload. For each parameterized run-case: read the snapshot for the
 * parameter schema, then pass each iteration's valuesJson through
 * `redactValues(values, schema, false)` and cap each value at 4 KB.
 * Non-parameterized cases (no snapshot) are omitted — the subscriber can
 * correlate by `testRunCaseId` against `perCaseIterationCounts`.
 */
async function assemblePerCaseRedactedIterations(
  testRunId: number,
  tx: TxClient
): Promise<
  Array<{
    testRunCaseId: number;
    iterations: Array<{
      iterationId: number;
      rowIndex: number;
      redactedValues: Record<string, unknown>;
    }>;
  }>
> {
  const snapshots = await tx.testRunCaseDataSetSnapshot.findMany({
    where: {
      testRunCase: { testRunId },
      isDeleted: false,
    },
    select: {
      testRunCaseId: true,
      parametersJson: true,
      iterations: {
        where: { isDeleted: false },
        orderBy: { rowIndex: "asc" },
        select: { id: true, rowIndex: true, valuesJson: true },
      },
    },
  });
  return snapshots.map((snap) => {
    const schema = parseParameterSchema(snap.parametersJson);
    return {
      testRunCaseId: snap.testRunCaseId,
      iterations: snap.iterations.map((iter) => {
        const values = (iter.valuesJson ?? {}) as Record<string, unknown>;
        // Order matters: redact first (so the [REDACTED] sentinel is
        // never accidentally byte-capped), then cap.
        const redacted = redactValues(values, schema, false);
        return {
          iterationId: iter.id,
          rowIndex: iter.rowIndex,
          redactedValues: capValueBytes(redacted),
        };
      }),
    };
  });
}

/** Shape a TestRunResults row read from the $extends hook. */
export interface TestRunResultRow {
  id: number;
  testRunId: number;
  testRunCaseId: number;
  statusId?: number | null;
  attempt?: number | null;
  executedById?: string | null;
  executedAt?: Date | null;
}

/** What a subscriber is told about an issue linked to a result or its case. */
const RESULT_EVENT_ISSUE_SELECT = {
  id: true,
  name: true,
  title: true,
  externalId: true,
  externalKey: true,
  externalUrl: true,
  externalStatus: true,
  issueTypeName: true,
  isRequirement: true,
  isDeleted: true,
  integration: { select: { id: true, name: true, provider: true } },
} as const;

interface ResultEventIssueRow {
  id: number;
  isDeleted: boolean;
  [key: string]: unknown;
}

/** One entry per issue, lowest id first, without the ones deleted here. */
function resultEventIssues(rows: Array<ResultEventIssueRow | null>) {
  const byId = new Map<number, Record<string, unknown>>();
  for (const row of rows) {
    if (!row || row.isDeleted || byId.has(row.id)) continue;
    const { isDeleted: _isDeleted, ...issue } = row;
    byId.set(row.id, issue);
  }
  return [...byId.values()].sort((a, b) => (a.id as number) - (b.id as number));
}

/**
 * The notes entered with a result as plain text, cut at the size one payload
 * value may have. Notes are stored as an editor document, or as that document
 * in a string on older rows.
 */
function resultEventNotes(notes: unknown): {
  notes: string | null;
  notesTruncated: boolean;
} {
  let doc = notes;
  if (typeof doc === "string") {
    try {
      doc = JSON.parse(doc);
    } catch {
      doc = { type: "doc", content: [{ type: "text", text: doc }] };
    }
  }
  const text = doc ? extractTextWithLineBreaks(doc).trim() : "";
  if (!text) return { notes: null, notesTruncated: false };
  if (Buffer.byteLength(text, "utf8") <= WEBHOOK_VALUE_MAX_BYTES) {
    return { notes: text, notesTruncated: false };
  }
  // A character cut in half decodes to U+FFFD; drop it.
  const cut = Buffer.from(text, "utf8")
    .subarray(0, WEBHOOK_VALUE_MAX_BYTES)
    .toString("utf8")
    .replace(/\uFFFD+$/, "");
  return { notes: cut, notesTruncated: true };
}

/**
 * Results whose event waits for the end of the transaction that creates
 * them, by that transaction. A result's issue links and step results are
 * written after its row, so an event built when the row appears misses them.
 */
const heldResults = new WeakMap<object, TestRunResultRow[]>();

/**
 * Holds back `test_run.result_added` for every result created in this
 * `auditedTransaction` until `emitHeldTestRunResultAdded` is called in it.
 */
export function holdTestRunResultAdded(tx: TxClient): void {
  heldResults.set(tx, []);
}

/** Emits the events `holdTestRunResultAdded` held back, in creation order. */
export async function emitHeldTestRunResultAdded(
  tx: TxClient,
  opts: EmitOptions = {}
): Promise<void> {
  const rows = heldResults.get(tx) ?? [];
  heldResults.delete(tx);
  for (const row of rows) {
    await emitResultAdded(row, tx, opts);
  }
}

export async function emitTestRunResultAdded(
  row: TestRunResultRow,
  tx: TxClient,
  opts: EmitOptions = {}
): Promise<void> {
  const scope = auditTxStore.getStore();
  const held = scope ? heldResults.get(scope) : undefined;
  if (held) {
    held.push(row);
    return;
  }
  await emitResultAdded(row, tx, opts);
}

async function emitResultAdded(
  row: TestRunResultRow,
  tx: TxClient,
  opts: EmitOptions
): Promise<void> {
  // Fetch the producing testRun + status + linked repository case (via
  // testRunCases) to enrich the payload. Status is required on
  // TestRunResults so we can always look it up.
  const [run, status, testRunCase, result] = await Promise.all([
    tx.testRuns.findUnique({
      where: { id: row.testRunId },
      select: {
        id: true,
        name: true,
        projectId: true,
        project: { select: { key: true } },
      },
    }),
    row.statusId != null
      ? tx.status.findUnique({
          where: { id: row.statusId },
          select: {
            id: true,
            name: true,
            isCompleted: true,
            isSuccess: true,
            isFailure: true,
            color: { select: { value: true } },
          },
        })
      : Promise.resolve(null),
    tx.testRunCases.findUnique({
      where: { id: row.testRunCaseId },
      select: {
        repositoryCase: {
          select: {
            id: true,
            name: true,
            caseIssues: {
              select: { issue: { select: RESULT_EVENT_ISSUE_SELECT } },
            },
          },
        },
      },
    }),
    tx.testRunResults.findUnique({
      where: { id: row.id },
      select: {
        notes: true,
        issues: { select: RESULT_EVENT_ISSUE_SELECT },
        stepResults: {
          where: { isDeleted: false },
          select: { issues: { select: RESULT_EVENT_ISSUE_SELECT } },
        },
      },
    }),
  ]);
  if (!run) return; // testRun deleted between insert and emit — skip.
  const { enabled, tokens } = await readRecordKeyConfig(tx);
  const displayKey = enabled
    ? formatRecordKey({
        projectKey: run.project?.key ?? null,
        type: RECORD_TYPES.TEST_RUN,
        id: run.id,
        tokens,
      })
    : null;
  await webhookEvents.emit(
    "test_run.result_added",
    {
      runId: run.id,
      runTitle: run.name,
      projectId: run.projectId,
      displayKey,
      caseId: testRunCase?.repositoryCase?.id ?? null,
      caseName: testRunCase?.repositoryCase?.name ?? null,
      resultId: row.id,
      statusId: status?.id ?? null,
      statusName: status?.name ?? null,
      statusColor: status?.color?.value ?? null,
      isCompleted: status?.isCompleted ?? false,
      isSuccess: status?.isSuccess ?? false,
      isFailure: status?.isFailure ?? false,
      executedById: row.executedById ?? null,
      executedAt: row.executedAt?.toISOString() ?? null,
      attempt: row.attempt ?? 1,
      // Locale-less path; next-intl resolves the recipient's preferred locale at request time.
      runUrl: `${getAppUrl()}/projects/runs/${run.projectId}/${run.id}`,
      ...resultEventNotes(result?.notes),
      // Linked to the result itself or to one of its steps.
      resultIssues: resultEventIssues([
        ...(result?.issues ?? []),
        ...(result?.stepResults ?? []).flatMap((step) => step.issues),
      ]),
      // Linked to the test case, requirements included.
      caseIssues: resultEventIssues(
        (testRunCase?.repositoryCase?.caseIssues ?? []).map(
          (link) => link.issue
        )
      ),
    },
    {
      projectId: opts.projectId ?? run.projectId,
      tx,
      actorUserId: opts.actorUserId,
    }
  );
  publishTestRunWakeUp({
    event: "test_run.result_added",
    runId: run.id,
    projectId: run.projectId,
    targetId: row.testRunCaseId,
  });
}

/**
 * Live-update nudge for an automation (JUnit) result.
 *
 * Unlike manual TestRunResults, JUnit results have no webhook event — this
 * only wakes SSE consumers so the test-run detail page (and the list-page
 * status) refresh as automation results stream in from a reporter. The
 * run + project are resolved through the result's suite -> run -> project
 * chain (a JUnit result carries no projectId of its own).
 */
export async function emitJUnitResultAdded(
  row: { id: number; testSuiteId: number },
  tx: TxClient
): Promise<void> {
  const suite = await tx.jUnitTestSuite.findUnique({
    where: { id: row.testSuiteId },
    select: { testRun: { select: { id: true, projectId: true } } },
  });
  const run = suite?.testRun;
  if (!run) return; // suite/run deleted between insert and emit — skip.
  publishTestRunWakeUp({
    event: "test_run.result_added",
    runId: run.id,
    projectId: run.projectId,
    targetId: row.id,
  });
}

export async function emitTestRunDuplicated(
  newRunId: number,
  sourceRunId: number,
  tx: TxClient,
  opts: EmitOptions & { projectId: number }
): Promise<void> {
  const newRun = await tx.testRuns.findUnique({
    where: { id: newRunId },
    select: { id: true, name: true, projectId: true },
  });
  if (!newRun) return;
  await webhookEvents.emit(
    "test_run.duplicated",
    {
      newRunId: newRun.id,
      sourceRunId,
      runTitle: newRun.name,
      projectId: newRun.projectId,
    },
    {
      projectId: opts.projectId,
      tx,
      actorUserId: opts.actorUserId,
    }
  );
}
