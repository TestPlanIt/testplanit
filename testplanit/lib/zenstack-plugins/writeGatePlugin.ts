// lib/zenstack-plugins/writeGatePlugin.ts
//
// The checks a write through the model API (/api/model) has to pass that the
// access rules cannot express: who may complete a run or a session, which
// workflow state changes need an approved review, how long a recorded
// result and its step results can still be edited or deleted, who may set a
// restricted field's value, who may create an issue or attach and detach
// one, and which projects may link a connection that is limited to selected
// projects.
//
// They run here, on the rows a statement changed, and not on the request,
// because one row can be reached by many requests: the model's own update,
// updateMany or upsert, a nested write under another model, a relation
// connected from the other side, an operation inside `$transaction`, or a
// payload whose serialization metadata adds fields the JSON body does not
// show. Every one of them ends in an UPDATE or INSERT on the row, and that is
// what this hook sees.
//
// The hook runs inside the statement's transaction, after the access rules
// have filtered the rows, so throwing rolls the write back and nothing is
// decided for a row the caller could not write. Each changed row is compared
// with the row as it was, read under a row lock just before the statement:
// without the lock, a write that changes nothing could wait behind someone
// else's change and then put the old value back unnoticed.
//
// An update whose columns cannot call for any of the checks is left alone:
// nothing is read for it and nothing is locked.
//
// It reads only through the hook client, which is the write's own
// connection, and only with raw SQL. A read on another client would take a
// second pooled connection while this one is held, and a burst of parallel
// writes could then hold the whole pool waiting; the hook client itself
// still applies the caller's access rules to model queries, which these
// lookups must not be subject to. The one answer raw SQL cannot give, whether
// the user may close in a project, is worked out by the route before the
// handler starts and handed over in the frame.
//
// It writes in one case only, through the same client: a system
// administrator's link to a limited connection puts the project on that
// connection's list (checkConnectionGrants).
//
// It only acts inside the frame the model API route opens
// (lib/modelApiWriteGate.ts). Nothing reachable from here may import
// ~/lib/db or ~/lib/zenstack at module scope: the clients are built while
// those modules load, so the services are imported on demand.
import { definePlugin } from "@zenstackhq/orm";
import { schema } from "~/zenstack/schema";

import {
  getModelApiWriteGate,
  rejectModelApiWrite,
  type ModelApiWriteGate,
} from "~/lib/modelApiWriteGate";
import {
  comparableResultValue,
  isBlankResultValue,
  restrictedCaseFieldMessage,
  restrictedResultFieldMessage,
} from "~/lib/restrictedFieldGuard";
import {
  CODE_REPOSITORY_NOT_GRANTED_MESSAGE,
  EXTERNAL_PROJECT_NOT_GRANTED_MESSAGE,
  INTEGRATION_NOT_GRANTED_MESSAGE,
  externalProjectAllowed,
} from "~/lib/services/connectionGrants";
import type { TxClient } from "~/lib/zenstack";
import type { ReviewEntityType } from "~/zenstack/models";

type Row = Record<string, unknown>;

/** The hook client, used for nothing but raw SQL. */
type Tx = Pick<TxClient, "$queryRaw" | "$queryRawUnsafe">;

type WorkflowScopeName = "CASES" | "RUNS" | "SESSIONS";

const STATE_CHECKED: Record<
  string,
  { entityType: ReviewEntityType; scope: WorkflowScopeName }
> = {
  RepositoryCases: { entityType: "CASE", scope: "CASES" },
  TestRuns: { entityType: "RUN", scope: "RUNS" },
  Sessions: { entityType: "SESSION", scope: "SESSIONS" },
};

type CompletionChecked = {
  entityType: "RUN" | "SESSION" | "MILESTONE";
  area: "TestRuns" | "Sessions" | "Milestones";
};

const COMPLETION_CHECKED: Record<string, CompletionChecked> = {
  TestRuns: { entityType: "RUN", area: "TestRuns" },
  Sessions: { entityType: "SESSION", area: "Sessions" },
  // Completing a milestone has its own route; this covers the completed flag
  // written directly, which is also how a milestone is reopened.
  Milestones: { entityType: "MILESTONE", area: "Milestones" },
};

/**
 * The custom field values of results and sessions, with the table their
 * fields are defined in. A restricted field's value takes its own permission
 * to set, change or remove.
 */
const VALUE_CHECKED: Record<string, { fieldTable: string }> = {
  ResultFieldValues: { fieldTable: '"ResultFields"' },
  SessionFieldValues: { fieldTable: '"CaseFields"' },
  CaseFieldValues: { fieldTable: '"CaseFields"' },
};

/** The columns that say what a field value is and what it belongs to. */
const VALUE_COLUMNS = [
  "value",
  "fieldId",
  "sessionResultsId",
  "testRunResultsId",
  "sessionId",
  "testCaseId",
];

/**
 * What attaches an issue to something, by the name the hook sees: the join
 * tables of the implicit relations, where A is the issue, and the link
 * models. `ownerProjects` gives the project of what the issue is attached to.
 */
const ISSUE_LINKS: Record<
  string,
  { issueColumn: string; ownerColumn: string; ownerProjects: string }
> = {
  _IssueToTestRuns: {
    issueColumn: "A",
    ownerColumn: "B",
    ownerProjects: `SELECT id, "projectId" FROM "TestRuns" WHERE id = ANY($1::int[])`,
  },
  _IssueToTestRunResults: {
    issueColumn: "A",
    ownerColumn: "B",
    ownerProjects: `SELECT r.id, t."projectId"
       FROM "TestRunResults" r JOIN "TestRuns" t ON t.id = r."testRunId"
      WHERE r.id = ANY($1::int[])`,
  },
  _IssueToTestRunStepResults: {
    issueColumn: "A",
    ownerColumn: "B",
    ownerProjects: `SELECT s.id, t."projectId"
       FROM "TestRunStepResults" s
       JOIN "TestRunResults" r ON r.id = s."testRunResultId"
       JOIN "TestRuns" t ON t.id = r."testRunId"
      WHERE s.id = ANY($1::int[])`,
  },
  _IssueToSessions: {
    issueColumn: "A",
    ownerColumn: "B",
    ownerProjects: `SELECT id, "projectId" FROM "Sessions" WHERE id = ANY($1::int[])`,
  },
  _IssueToSessionResults: {
    issueColumn: "A",
    ownerColumn: "B",
    ownerProjects: `SELECT r.id, s."projectId"
       FROM "SessionResults" r JOIN "Sessions" s ON s.id = r."sessionId"
      WHERE r.id = ANY($1::int[])`,
  },
  RepositoryCaseIssue: {
    issueColumn: "issueId",
    ownerColumn: "caseId",
    ownerProjects: `SELECT id, "projectId" FROM "RepositoryCases" WHERE id = ANY($1::int[])`,
  },
  MilestoneIssue: {
    issueColumn: "issueId",
    ownerColumn: "milestoneId",
    ownerProjects: `SELECT id, "projectId" FROM "Milestones" WHERE id = ANY($1::int[])`,
  },
  FailureSignatureIssue: {
    issueColumn: "issueId",
    ownerColumn: "signatureId",
    ownerProjects: `SELECT id, "projectId" FROM "FailureSignature" WHERE id = ANY($1::int[])`,
  },
};

const ISSUE_MODEL = "Issue";

const SESSION_FIELDS_AREA = "SessionsRestrictedFields";
const RUN_RESULT_FIELDS_AREA = "TestRunResultRestrictedFields";
const CASE_FIELDS_AREA = "TestCaseRestrictedFields";

const RESULT_MODEL = "TestRunResults";
const STEP_RESULT_MODEL = "TestRunStepResults";

const ADMIN_ACCESS = "ADMIN";

function isCheckedModel(model: string): boolean {
  return (
    model === RESULT_MODEL ||
    model === STEP_RESULT_MODEL ||
    STATE_CHECKED[model] !== undefined ||
    COMPLETION_CHECKED[model] !== undefined ||
    VALUE_CHECKED[model] !== undefined ||
    model === ISSUE_MODEL
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a instanceof Date || b instanceof Date) {
    if (a == null || b == null) return false;
    return (
      new Date(a as string | Date).getTime() ===
      new Date(b as string | Date).getTime()
    );
  }
  if (typeof a === "object" && typeof b === "object") {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

/** A row with no before-image counts as changed: the check then runs. */
function fieldChanged(before: Row | undefined, after: Row, field: string) {
  return !before || !sameValue(before[field], after[field]);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function distinctNumbers(values: unknown[]): number[] {
  return [
    ...new Set(
      values.map(numberOrNull).filter((id): id is number => id !== null)
    ),
  ];
}

function updatedColumnName(update: unknown): string | undefined {
  const column = (update as { column?: Record<string, any> } | null)?.column;
  const name =
    column?.kind === "ColumnNode"
      ? column.column?.name
      : column?.kind === "ReferenceNode"
        ? column.column?.column?.name
        : undefined;
  return typeof name === "string" ? name : undefined;
}

/**
 * The columns an UPDATE sets, or null when they cannot be read. A row can
 * only change in a column its statement names.
 */
export function updatedColumns(queryNode: unknown): Set<string> | null {
  const node = queryNode as { kind?: string; updates?: unknown } | null;
  if (node?.kind !== "UpdateQueryNode" || !Array.isArray(node.updates)) {
    return null;
  }
  const names = new Set<string>();
  for (const update of node.updates) {
    const name = updatedColumnName(update);
    if (name === undefined) return null;
    names.add(name);
  }
  return names;
}

/**
 * The plain value an UPDATE assigns to a column. Undefined when the column
 * is not set, or is set to anything but a plain value.
 */
function assignedValue(queryNode: unknown, columnName: string): unknown {
  const updates = (queryNode as { updates?: unknown } | null)?.updates;
  if (!Array.isArray(updates)) return undefined;
  const assignments = updates.filter(
    (update) => updatedColumnName(update) === columnName
  );
  if (assignments.length !== 1) return undefined;
  const value = (assignments[0] as { value?: Record<string, unknown> }).value;
  return value?.kind === "ValueNode" ? value.value : undefined;
}

/**
 * Whether an UPDATE sets the primary key. The checks below pair each changed
 * row with its before-image by id, so a statement that moves ids would let
 * one row borrow another's history. Such an update is only let through when
 * it leaves every id as it was; an update whose columns cannot be read
 * counts as one.
 */
export function updateSetsId(queryNode: unknown): boolean {
  if ((queryNode as { kind?: string } | null)?.kind !== "UpdateQueryNode") {
    return false;
  }
  const columns = updatedColumns(queryNode);
  return columns === null || columns.has("id");
}

/**
 * Whether an update can call for a check at all, read from the columns it
 * sets. Most updates of these records cannot.
 */
function updateIsChecked(
  gate: ModelApiWriteGate,
  model: string,
  queryNode: unknown
): boolean {
  const columns = updatedColumns(queryNode);
  if (columns === null) return true;
  if (COMPLETION_CHECKED[model] && columns.has("isCompleted")) return true;
  if (model === RESULT_MODEL && columns.has("isDeleted")) return true;
  if (gate.actorAccess === ADMIN_ACCESS) return false;
  if (STATE_CHECKED[model] && columns.has("stateId")) return true;
  if (VALUE_CHECKED[model]) {
    return VALUE_COLUMNS.some((column) => columns.has(column));
  }
  if (model === ISSUE_MODEL) return columns.has("isRequirement");
  return model === RESULT_MODEL || model === STEP_RESULT_MODEL;
}

/**
 * Whether an update of a link can re-point it: one that names the issue or
 * what it is attached to, or whose columns cannot be read.
 */
function updateMovesIssueLink(model: string, queryNode: unknown): boolean {
  const link = ISSUE_LINKS[model];
  const columns = updatedColumns(queryNode);
  return (
    columns === null ||
    columns.has(link.issueColumn) ||
    columns.has(link.ownerColumn)
  );
}

function createIsChecked(gate: ModelApiWriteGate, model: string): boolean {
  return (
    COMPLETION_CHECKED[model] !== undefined ||
    (gate.actorAccess !== ADMIN_ACCESS &&
      (STATE_CHECKED[model] !== undefined ||
        VALUE_CHECKED[model] !== undefined ||
        model === ISSUE_MODEL ||
        model === RESULT_MODEL ||
        model === STEP_RESULT_MODEL))
  );
}

/** The tables that are locked, by model. Nothing else reaches the SQL. */
const LOCKED_TABLES: Record<string, string> = {
  RepositoryCases: '"RepositoryCases"',
  TestRuns: '"TestRuns"',
  Sessions: '"Sessions"',
  Milestones: '"Milestones"',
  ResultFieldValues: '"ResultFieldValues"',
  SessionFieldValues: '"SessionFieldValues"',
  CaseFieldValues: '"CaseFieldValues"',
  [ISSUE_MODEL]: '"Issue"',
  [RESULT_MODEL]: '"TestRunResults"',
  [STEP_RESULT_MODEL]: '"TestRunStepResults"',
};

const keyColumnsByTable = new Map<string, Set<string>>();

/**
 * The columns of a table's unique indexes: the ones PostgreSQL counts as
 * keys. An UPDATE that names one takes the stronger row lock.
 */
async function keyColumns(tx: Tx, table: string): Promise<Set<string> | null> {
  const known = keyColumnsByTable.get(table);
  if (known) return known;
  const rows = await tx.$queryRaw<Array<{ name: string }>>`
    SELECT DISTINCT a.attname AS name
      FROM pg_index i
      JOIN pg_attribute a
        ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
     WHERE i.indrelid = to_regclass(${table})
       AND i.indisunique
       AND i.indpred IS NULL
       AND i.indexprs IS NULL`;
  // Every one of these tables has a primary key, so no rows means the table
  // was not found: the answer is then unknown, and not remembered.
  if (rows.length === 0) return null;
  const columns = new Set(rows.map((row) => row.name));
  keyColumnsByTable.set(table, columns);
  return columns;
}

/**
 * The rows as they are now, locked until the transaction ends. A concurrent
 * change to one of them is waited for and then seen.
 *
 * The lock is the one the update itself goes on to take: the stronger one
 * when the statement names a key column, the weaker one otherwise. Taking a
 * weaker lock first and leaving the update to raise it can deadlock with a
 * writer that references the row and then updates it; taking the stronger
 * one for every update would hold up writers the update never did.
 */
async function lockRows(
  tx: Tx,
  model: string,
  ids: number[],
  setColumns: Set<string> | null
): Promise<Row[]> {
  const table = LOCKED_TABLES[model];
  if (!table || ids.length === 0) return [];
  const keys = setColumns === null ? null : await keyColumns(tx, table);
  const namesKey =
    setColumns === null ||
    keys === null ||
    [...setColumns].some((column) => keys.has(column));
  return tx.$queryRawUnsafe<Row[]>(
    `SELECT * FROM ${table} WHERE id = ANY($1::int[]) ORDER BY id ${
      namesKey ? "FOR UPDATE" : "FOR NO KEY UPDATE"
    }`,
    ids
  );
}

/** Locked before-images of the updates in flight, per frame and statement. */
const lockedBefore = new WeakMap<ModelApiWriteGate, Map<unknown, Row[]>>();

/** Results created in the frame: their step results are part of recording. */
const createdResults = new WeakMap<ModelApiWriteGate, Set<number>>();

async function loadConfig(tx: Tx, keys: string[]) {
  const rows = await tx.$queryRaw<Array<{ key: string; value: unknown }>>`
    SELECT key, value FROM "AppConfig" WHERE key = ANY(${keys}::text[])`;
  return new Map(rows.map((row) => [row.key, row.value]));
}

/** Projects with reviews switched off; a project not found is not one. */
async function loadReviewOffProjects(tx: Tx, projectIds: number[]) {
  if (projectIds.length === 0) return new Set<number>();
  const rows = await tx.$queryRaw<
    Array<{ id: number; reviewWorkflowEnabled: boolean }>
  >`
    SELECT id, "reviewWorkflowEnabled" FROM "Projects"
     WHERE id = ANY(${projectIds}::int[])`;
  return new Set(
    rows.filter((row) => row.reviewWorkflowEnabled === false).map((r) => r.id)
  );
}

function checkCompletion(
  gate: ModelApiWriteGate,
  checked: CompletionChecked,
  action: string,
  after: Row[],
  before: Map<unknown, Row>
): void {
  const denied: number[] = [];
  for (const row of after) {
    const flipped =
      action === "create"
        ? row.isCompleted === true
        : fieldChanged(before.get(row.id), row, "isCompleted");
    if (!flipped) continue;

    // A completed run stays completed, for everyone. lib/runReopenGuard.ts
    // holds the same line for the request shapes it can recognise.
    if (
      checked.entityType === "RUN" &&
      action !== "create" &&
      row.isCompleted === false
    ) {
      denied.push(Number(row.id));
      continue;
    }
    if (gate.actorAccess === ADMIN_ACCESS) continue;

    const projectId = numberOrNull(row.projectId);
    const mayClose =
      projectId !== null &&
      gate.canCloseByProject.get(`${checked.area}:${projectId}`) === true;
    if (!mayClose) denied.push(Number(row.id));
  }
  if (denied.length > 0) {
    throw rejectModelApiWrite(gate, {
      code: "COMPLETE_NOT_PERMITTED",
      entityType: checked.entityType,
      entityIds: denied,
    });
  }
}

/** One field value before and after a write; one side is missing on a create or a delete. */
type ValueChange = { before?: Row; after?: Row };

/**
 * Holds a restricted field's value to Add/Edit on the restricted-fields area
 * of what the value belongs to: Sessions Restricted Fields for a session or
 * a session result, Test Run Result Restricted Fields for a test run result,
 * Test Case Restricted Fields for a test case.
 *
 * The forms send every field of the template, the restricted ones included,
 * so a write that leaves a restricted field as it was passes: the stored
 * value on an edit, the field's default or nothing on a new row. Setting
 * another value, changing it, moving the row to another field or owner, and
 * deleting a value that was set all take the permission.
 */
async function checkRestrictedValues(
  gate: ModelApiWriteGate,
  model: string,
  changes: ValueChange[],
  tx: Tx
): Promise<void> {
  const { fieldTable } = VALUE_CHECKED[model];
  const moved = (change: ValueChange) =>
    change.before !== undefined &&
    change.after !== undefined &&
    VALUE_COLUMNS.some(
      (column) =>
        column !== "value" &&
        !sameValue(change.before?.[column], change.after?.[column])
    );

  const fieldIds = distinctNumbers(
    changes.flatMap((change) => [change.before?.fieldId, change.after?.fieldId])
  );
  if (fieldIds.length === 0) return;
  const fields = await tx.$queryRawUnsafe<
    Array<{
      id: number;
      displayName: string;
      defaultValue: string | null;
      type: string | null;
    }>
  >(
    `SELECT f.id, f."displayName", f."defaultValue", t.type
       FROM ${fieldTable} f
       LEFT JOIN "CaseFieldTypes" t ON t.id = f."typeId"
      WHERE f."isRestricted" AND f.id = ANY($1::int[])`,
    fieldIds
  );
  if (fields.length === 0) return;
  const fieldById = new Map(fields.map((field) => [field.id, field]));

  // A value that is set: neither blank nor the field's default.
  const isSet = (row: Row | undefined) => {
    const field = fieldById.get(Number(row?.fieldId));
    if (!row || !field) return undefined;
    const type = field.type ?? "";
    const set =
      !isBlankResultValue(type, row.value) &&
      comparableResultValue(type, row.value) !==
        comparableResultValue(type, field.defaultValue);
    return set ? field : undefined;
  };

  // The rows whose owner has to allow the write, with the field refused.
  const needed: Array<{ row: Row; displayName: string }> = [];
  for (const change of changes) {
    const { before, after } = change;
    if (before && after && !moved(change)) {
      const field = fieldById.get(Number(after.fieldId));
      if (!field) continue;
      const type = field.type ?? "";
      if (
        comparableResultValue(type, before.value) !==
        comparableResultValue(type, after.value)
      ) {
        needed.push({ row: after, displayName: field.displayName });
      }
      continue;
    }
    // A new row, a deleted one, or one moved to another field or owner:
    // what it takes away on one side and what it sets on the other.
    for (const row of [before, after]) {
      const field = isSet(row);
      if (row && field) needed.push({ row, displayName: field.displayName });
    }
  }
  if (needed.length === 0) return;

  const idsOf = (column: string) =>
    distinctNumbers(needed.map(({ row }) => row[column]));
  const projectsBy = async (sql: string, ids: number[]) => {
    if (ids.length === 0) return new Map<number, number>();
    const rows = await tx.$queryRawUnsafe<
      Array<{ id: number; projectId: number }>
    >(sql, ids);
    return new Map(rows.map((row) => [row.id, row.projectId]));
  };
  const projectOfSession = await projectsBy(
    `SELECT id, "projectId" FROM "Sessions" WHERE id = ANY($1::int[])`,
    idsOf("sessionId")
  );
  const projectOfSessionResult = await projectsBy(
    `SELECT r.id, s."projectId"
       FROM "SessionResults" r JOIN "Sessions" s ON s.id = r."sessionId"
      WHERE r.id = ANY($1::int[])`,
    idsOf("sessionResultsId")
  );
  const projectOfRunResult = await projectsBy(
    `SELECT r.id, t."projectId"
       FROM "TestRunResults" r JOIN "TestRuns" t ON t.id = r."testRunId"
      WHERE r.id = ANY($1::int[])`,
    idsOf("testRunResultsId")
  );
  const projectOfCase = await projectsBy(
    `SELECT id, "projectId" FROM "RepositoryCases" WHERE id = ANY($1::int[])`,
    idsOf("testCaseId")
  );

  const allowed = (area: string, projectId: number | undefined) =>
    projectId !== undefined &&
    gate.restrictedFieldProjects?.get(area)?.has(projectId) === true;
  for (const { row, displayName } of needed) {
    const owners: Array<[string, number | undefined]> = [];
    const sessionId = numberOrNull(row.sessionId);
    const sessionResultsId = numberOrNull(row.sessionResultsId);
    const testRunResultsId = numberOrNull(row.testRunResultsId);
    if (sessionId !== null) {
      owners.push([SESSION_FIELDS_AREA, projectOfSession.get(sessionId)]);
    }
    if (sessionResultsId !== null) {
      owners.push([
        SESSION_FIELDS_AREA,
        projectOfSessionResult.get(sessionResultsId),
      ]);
    }
    if (testRunResultsId !== null) {
      owners.push([
        RUN_RESULT_FIELDS_AREA,
        projectOfRunResult.get(testRunResultsId),
      ]);
    }
    const testCaseId = numberOrNull(row.testCaseId);
    if (testCaseId !== null) {
      owners.push([CASE_FIELDS_AREA, projectOfCase.get(testCaseId)]);
    }
    // A value that belongs to nothing known is nobody's to set here.
    if (
      owners.length === 0 ||
      owners.some(([area, projectId]) => !allowed(area, projectId))
    ) {
      throw rejectModelApiWrite(gate, {
        code: "RESTRICTED_FIELD",
        message:
          model === "CaseFieldValues"
            ? restrictedCaseFieldMessage(displayName)
            : restrictedResultFieldMessage(displayName),
      });
    }
  }
}

function mayEditIssuesIn(gate: ModelApiWriteGate, projectId: unknown) {
  const id = numberOrNull(projectId);
  return id !== null && gate.issueProjects?.has(id) === true;
}

function issuesNotPermitted(gate: ModelApiWriteGate) {
  return rejectModelApiWrite(gate, { code: "ISSUES_NOT_PERMITTED" });
}

/**
 * Holds attaching and detaching an issue to Add/Edit on Issues in the project
 * of what it is attached to. `rows` are link rows: the ones a statement
 * inserted, is about to delete, or re-points. A requirement's links follow
 * the rules of what they are attached to and are not checked here.
 */
async function checkIssueLinks(
  gate: ModelApiWriteGate,
  model: string,
  rows: Row[],
  tx: Tx
): Promise<void> {
  if (gate.actorAccess === ADMIN_ACCESS || rows.length === 0) return;
  const link = ISSUE_LINKS[model];
  const issueIds = distinctNumbers(rows.map((row) => row[link.issueColumn]));
  const requirements = new Set(
    issueIds.length === 0
      ? []
      : (
          await tx.$queryRawUnsafe<Array<{ id: number }>>(
            `SELECT id FROM "Issue" WHERE "isRequirement" AND id = ANY($1::int[])`,
            issueIds
          )
        ).map((issue) => issue.id)
  );
  const checked = rows.filter(
    (row) => !requirements.has(Number(row[link.issueColumn]))
  );
  if (checked.length === 0) return;

  const owners = await tx.$queryRawUnsafe<
    Array<{ id: number; projectId: number }>
  >(
    link.ownerProjects,
    distinctNumbers(checked.map((row) => row[link.ownerColumn]))
  );
  const projectOfOwner = new Map(owners.map((row) => [row.id, row.projectId]));
  // A link to nothing known is nobody's to write here.
  const refused = checked.some(
    (row) =>
      !mayEditIssuesIn(gate, projectOfOwner.get(Number(row[link.ownerColumn])))
  );
  if (refused) throw issuesNotPermitted(gate);
}

/**
 * Holds creating an issue to Add/Edit on Issues in its project. A requirement
 * is created under the requirement rules, so turning one into an ordinary
 * issue afterwards takes the same permission as creating that issue.
 */
function checkIssueRows(
  gate: ModelApiWriteGate,
  action: string,
  after: Row[],
  before: Map<unknown, Row>
): void {
  const refused = after.some((row) => {
    if (row.isRequirement === true) return false;
    const becameIssue =
      action === "create" || before.get(row.id)?.isRequirement !== false;
    return becameIssue && !mayEditIssuesIn(gate, row.projectId);
  });
  if (refused) throw issuesNotPermitted(gate);
}

/**
 * A project's links to a connection that a system administrator can limit to
 * selected projects: its issue integration, the external projects linked
 * there, and its code repository configurations.
 */
const GRANT_CHECKED = new Set([
  "ProjectIntegration",
  "IntegrationProject",
  "ProjectCodeRepositoryConfig",
]);

/**
 * Holds a project's link to a limited connection to the administrator's list:
 * the project needs a grant, and a linked external project has to be one the
 * grant names. `rows` are the links as a statement left them; a link that is
 * switched off is not in use and is left alone.
 *
 * A system administrator's own link is the grant: the project joins the
 * connection's list in the same transaction. The external projects a grant
 * names are changed only on the integration, so they hold for an
 * administrator too.
 */
async function checkConnectionGrants(
  gate: ModelApiWriteGate,
  model: string,
  rows: Row[],
  tx: Tx
): Promise<void> {
  if (rows.length === 0) return;
  const isAdmin = gate.actorAccess === ADMIN_ACCESS;
  const refuse = (message: string) =>
    rejectModelApiWrite(gate, { code: "CONNECTION_NOT_GRANTED", message });

  if (model === "ProjectCodeRepositoryConfig") {
    const ids = distinctNumbers(rows.map((row) => row.id));
    if (isAdmin) {
      await tx.$queryRawUnsafe(
        `INSERT INTO "CodeRepositoryGrant" ("repositoryId", "projectId")
         SELECT DISTINCT c."repositoryId", c."projectId"
           FROM "ProjectCodeRepositoryConfig" c
           JOIN "CodeRepository" r ON r.id = c."repositoryId"
          WHERE c.id = ANY($1::int[]) AND r."limitToProjects"
         ON CONFLICT DO NOTHING`,
        ids
      );
      return;
    }
    const outside = await tx.$queryRawUnsafe<Array<{ id: number }>>(
      `SELECT c.id FROM "ProjectCodeRepositoryConfig" c
         JOIN "CodeRepository" r ON r.id = c."repositoryId"
        WHERE c.id = ANY($1::int[]) AND r."limitToProjects"
          AND NOT EXISTS (
            SELECT 1 FROM "CodeRepositoryGrant" g
             WHERE g."repositoryId" = r.id AND g."projectId" = c."projectId")`,
      ids
    );
    if (outside.length > 0) throw refuse(CODE_REPOSITORY_NOT_GRANTED_MESSAGE);
    return;
  }

  const active = rows
    .filter((row) => row.isActive === true && typeof row.id === "string")
    .map((row) => row.id as string);
  if (active.length === 0) return;

  if (model === "ProjectIntegration") {
    if (isAdmin) {
      await tx.$queryRawUnsafe(
        `INSERT INTO "IntegrationGrant" ("integrationId", "projectId")
         SELECT DISTINCT pi."integrationId", pi."projectId"
           FROM "ProjectIntegration" pi
           JOIN "Integration" i ON i.id = pi."integrationId"
          WHERE pi.id = ANY($1::text[]) AND i."limitToProjects"
         ON CONFLICT DO NOTHING`,
        active
      );
      return;
    }
    const outside = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT pi.id FROM "ProjectIntegration" pi
         JOIN "Integration" i ON i.id = pi."integrationId"
        WHERE pi.id = ANY($1::text[]) AND i."limitToProjects"
          AND NOT EXISTS (
            SELECT 1 FROM "IntegrationGrant" g
             WHERE g."integrationId" = i.id AND g."projectId" = pi."projectId")`,
      active
    );
    if (outside.length > 0) throw refuse(INTEGRATION_NOT_GRANTED_MESSAGE);
    return;
  }

  const links = await tx.$queryRawUnsafe<
    Array<{
      externalProjectId: string;
      externalProjectKey: string;
      externalProjectName: string;
      granted: boolean;
      externalProjects: string[] | null;
    }>
  >(
    `SELECT ip."externalProjectId", ip."externalProjectKey",
            ip."externalProjectName",
            (g."integrationId" IS NOT NULL) AS granted, g."externalProjects"
       FROM "IntegrationProject" ip
       JOIN "ProjectIntegration" pi ON pi.id = ip."projectIntegrationId"
       JOIN "Integration" i ON i.id = pi."integrationId"
       LEFT JOIN "IntegrationGrant" g
         ON g."integrationId" = i.id AND g."projectId" = pi."projectId"
      WHERE ip.id = ANY($1::text[]) AND i."limitToProjects"`,
    active
  );
  for (const link of links) {
    if (!link.granted) throw refuse(INTEGRATION_NOT_GRANTED_MESSAGE);
    const covered = externalProjectAllowed(link.externalProjects ?? [], {
      id: link.externalProjectId,
      key: link.externalProjectKey,
      name: link.externalProjectName,
    });
    if (!covered) throw refuse(EXTERNAL_PROJECT_NOT_GRANTED_MESSAGE);
  }
}

async function reviewFeatureOn(tx: Tx): Promise<boolean> {
  const { REVIEW_FEATURE_FLAG_KEY } =
    await import("~/lib/services/reviewFeatureFlag");
  const config = await loadConfig(tx, [REVIEW_FEATURE_FLAG_KEY]);
  return config.get(REVIEW_FEATURE_FLAG_KEY) === true;
}

async function checkCreatedStates(
  gate: ModelApiWriteGate,
  checked: { entityType: ReviewEntityType; scope: WorkflowScopeName },
  after: Row[],
  tx: Tx
): Promise<void> {
  const unresolved = after.filter((row) => {
    const projectId = numberOrNull(row.projectId);
    const stateId = numberOrNull(row.stateId);
    return (
      projectId !== null &&
      stateId !== null &&
      !gate.resolvedCreateStates.has(`${checked.scope}:${projectId}:${stateId}`)
    );
  });
  if (unresolved.length === 0) return;
  if (!(await reviewFeatureOn(tx))) return;

  const reviewOff = await loadReviewOffProjects(
    tx,
    distinctNumbers(unresolved.map((row) => row.projectId))
  );
  const { pickCreateState } = await import("~/lib/services/reviewGate");
  const gatedOrders = (
    await tx.$queryRaw<Array<{ order: number }>>`
      SELECT "order" FROM "Workflows"
       WHERE scope = ${checked.scope}::"WorkflowScope"
         AND "requiresReview" = true
         AND "isDeleted" = false`
  ).map((row) => row.order);
  const statesByProject = new Map<
    number,
    Array<{
      id: number;
      order: number;
      isDefault: boolean;
      requiresReview: boolean;
    }>
  >();
  for (const row of unresolved) {
    const projectId = row.projectId as number;
    const stateId = row.stateId as number;
    if (reviewOff.has(projectId)) continue;
    let states = statesByProject.get(projectId);
    if (!states) {
      states = await tx.$queryRaw<
        Array<{
          id: number;
          order: number;
          isDefault: boolean;
          requiresReview: boolean;
        }>
      >`
        SELECT w.id, w."order", w."isDefault", w."requiresReview"
          FROM "Workflows" w
          JOIN "ProjectWorkflowAssignment" a ON a."workflowId" = w.id
         WHERE a."projectId" = ${projectId}
           AND w.scope = ${checked.scope}::"WorkflowScope"
           AND w."isDeleted" = false
           AND w."isEnabled" = true
         ORDER BY w."order" ASC`;
      statesByProject.set(projectId, states);
    }
    if (pickCreateState(states, stateId, gatedOrders) !== stateId) {
      throw rejectModelApiWrite(gate, {
        code: "REVIEW_REQUIRED",
        entityType: checked.entityType,
        entityId: Number(row.id),
        toStateId: stateId,
      });
    }
  }
}

async function checkStateChanges(
  gate: ModelApiWriteGate,
  checked: { entityType: ReviewEntityType; scope: WorkflowScopeName },
  after: Row[],
  before: Map<unknown, Row>,
  tx: Tx
): Promise<void> {
  const changed = after.filter(
    (row) =>
      numberOrNull(row.stateId) !== null &&
      fieldChanged(before.get(row.id), row, "stateId")
  );
  if (changed.length === 0) return;
  if (!(await reviewFeatureOn(tx))) return;

  const reviewOff = await loadReviewOffProjects(
    tx,
    distinctNumbers(changed.map((row) => row.projectId))
  );
  const gated = changed.filter((row) => {
    const projectId = numberOrNull(row.projectId);
    return projectId === null || !reviewOff.has(projectId);
  });
  if (gated.length === 0) return;

  const stateIds = distinctNumbers([
    ...gated.map((row) => row.stateId),
    ...gated.map((row) => before.get(row.id)?.stateId),
  ]);
  const stateRows = await tx.$queryRaw<Array<{ id: number; order: number }>>`
    SELECT id, "order" FROM "Workflows" WHERE id = ANY(${stateIds}::int[])`;
  const gatedStates = await tx.$queryRaw<Array<{ id: number; order: number }>>`
    SELECT id, "order" FROM "Workflows"
     WHERE scope = ${checked.scope}::"WorkflowScope"
       AND "requiresReview" = true
       AND "isDeleted" = false
     ORDER BY "order" ASC`;
  const orderByState = new Map(stateRows.map((s) => [s.id, s.order]));

  const byTarget = new Map<number, Row[]>();
  for (const row of gated) {
    const target = row.stateId as number;
    byTarget.set(target, [...(byTarget.get(target) ?? []), row]);
  }

  const [{ evaluateBulkReviewGate }, { isReviewGateError }] = await Promise.all(
    [import("~/lib/services/reviewGate"), import("~/lib/utils/errors")]
  );

  for (const [toStateId, rows] of byTarget) {
    const targetOrder = orderByState.get(toStateId);
    // A target that is no workflow state fails on its foreign key.
    if (targetOrder === undefined) continue;

    const entities = rows.map((row) => {
      const beforeStateId = numberOrNull(before.get(row.id)?.stateId);
      return {
        id: Number(row.id),
        currentStateOrder:
          beforeStateId === null
            ? null
            : (orderByState.get(beforeStateId) ?? null),
      };
    });
    const gateIds = gatedStates
      .filter((state) => state.order <= targetOrder)
      .map((state) => state.id);
    const approvals =
      gateIds.length === 0
        ? []
        : await tx.$queryRaw<
            Array<{ id: string; entityId: number; toStateId: number }>
          >`
            SELECT id, "entityId", "toStateId" FROM "ReviewRequest"
             WHERE "entityType" = ${checked.entityType}::"ReviewEntityType"
               AND "entityId" = ANY(${entities.map((e) => e.id)}::int[])
               AND "toStateId" = ANY(${gateIds}::int[])
               AND status = 'APPROVED'
               AND "consumedAt" IS NULL
               AND "isDeleted" = false`;

    let approvedRequestIds: string[] = [];
    try {
      const result = evaluateBulkReviewGate({
        entityType: checked.entityType,
        entities,
        toStateId,
        targetOrder,
        gatedStates,
        approvals,
      });
      approvedRequestIds = result?.approvedRequestIds ?? [];
    } catch (err) {
      if (isReviewGateError(err)) {
        throw rejectModelApiWrite(gate, {
          code: "REVIEW_REQUIRED",
          entityType: checked.entityType,
          entityId: err.entityId,
          toStateId,
        });
      }
      throw err;
    }
    if (approvedRequestIds.length === 0) continue;

    // Spending the approvals in this transaction means they are spent if and
    // only if the state change commits, and two requests cannot spend the
    // same one.
    const spent = await tx.$queryRaw<Array<{ id: string }>>`
      UPDATE "ReviewRequest"
         SET "consumedAt" = timezone('UTC', now()),
             "updatedAt" = timezone('UTC', now())
       WHERE id = ANY(${approvedRequestIds}::text[])
         AND "consumedAt" IS NULL
         AND status = 'APPROVED'
         AND "isDeleted" = false
      RETURNING id`;
    if (spent.length !== approvedRequestIds.length) {
      throw rejectModelApiWrite(gate, {
        code: "REVIEW_REQUIRED",
        entityType: checked.entityType,
        entityId: Number(rows[0].id),
        toStateId,
      });
    }
  }
}

/**
 * Whether the edit window of any of these results has closed, measured from
 * when each was recorded.
 */
async function anyWindowClosed(
  tx: Tx,
  results: Array<{ id: number; recordedAt: unknown }>
): Promise<boolean> {
  if (results.length === 0) return false;
  const {
    EDIT_RESULTS_DURATION_CONFIG_KEY,
    editWindowAllows,
    parseEditResultsDuration,
    resolveEffectiveWindowSeconds,
  } = await import("~/lib/services/editWindow");
  const config = await loadConfig(tx, [EDIT_RESULTS_DURATION_CONFIG_KEY]);
  const systemSeconds = config.has(EDIT_RESULTS_DURATION_CONFIG_KEY)
    ? parseEditResultsDuration(config.get(EDIT_RESULTS_DURATION_CONFIG_KEY))
    : null;
  const projectRows = await tx.$queryRaw<
    Array<{ id: number; seconds: number | null }>
  >`
    SELECT r.id, p."editResultsDurationSeconds" AS seconds
      FROM "TestRunResults" r
      JOIN "TestRuns" t ON t.id = r."testRunId"
      JOIN "Projects" p ON p.id = t."projectId"
     WHERE r.id = ANY(${results.map((result) => result.id)}::int[])`;
  const projectSeconds = new Map(projectRows.map((r) => [r.id, r.seconds]));

  return results.some(({ id, recordedAt }) => {
    const effective = resolveEffectiveWindowSeconds(
      systemSeconds,
      projectSeconds.get(id) ?? null
    );
    if (effective === null) return false;
    return !(
      (typeof recordedAt === "string" || recordedAt instanceof Date) &&
      editWindowAllows(recordedAt, effective)
    );
  });
}

function changedRows(after: Row[], before: Map<unknown, Row>): Row[] {
  return after.filter((row) => {
    const old = before.get(row.id);
    if (!old) return true;
    return Object.keys(row).some((field) => !sameValue(old[field], row[field]));
  });
}

async function checkResultEdits(
  gate: ModelApiWriteGate,
  after: Row[],
  before: Map<unknown, Row>,
  tx: Tx
): Promise<void> {
  // Deleting or restoring a result changes it like any other edit does.
  const edited = changedRows(after, before);
  // The age is taken from the result as it was before this write, so an
  // edit cannot reopen its own window by moving `executedAt`.
  const closed = await anyWindowClosed(
    tx,
    edited.map((row) => ({
      id: Number(row.id),
      recordedAt: before.get(row.id)?.executedAt,
    }))
  );
  if (closed) {
    throw rejectModelApiWrite(gate, { code: "EDIT_WINDOW_EXPIRED" });
  }
}

/**
 * A result does not come back onto rows it was not recorded on, whoever
 * restores it.
 */
async function checkResultRestores(
  gate: ModelApiWriteGate,
  after: Row[],
  before: Map<unknown, Row>,
  tx: Tx
): Promise<void> {
  const restored = after
    .filter(
      (row) => row.isDeleted === false && before.get(row.id)?.isDeleted === true
    )
    .map((row) => ({
      id: Number(row.id),
      deletedAt: before.get(row.id)?.deletedAt,
    }));
  if (restored.length === 0) return;
  const { RESULT_OF_EARLIER_ROWS, resultsOfEarlierRows } =
    await import("~/lib/services/resultRestore");
  if ((await resultsOfEarlierRows(tx, restored)).length > 0) {
    throw rejectModelApiWrite(gate, { ...RESULT_OF_EARLIER_ROWS });
  }
}

const SOFT_DELETE_FIELDS = new Set(["isDeleted", "deletedAt", "deletedById"]);

/** A step result is part of its result: it follows the result's window. */
async function checkStepResultEdits(
  gate: ModelApiWriteGate,
  action: string,
  after: Row[],
  before: Map<unknown, Row>,
  tx: Tx
): Promise<void> {
  const recording = createdResults.get(gate);
  const changed =
    action === "create"
      ? after.filter((row) => !recording?.has(Number(row.testRunResultId)))
      : changedRows(after, before);
  if (changed.length === 0) return;

  const parentIdsOf = (row: Row) =>
    distinctNumbers([row.testRunResultId, before.get(row.id)?.testRunResultId]);
  const parents = await tx.$queryRaw<
    Array<{ id: number; executedAt: Date | null; isDeleted: boolean }>
  >`
    SELECT id, "executedAt", "isDeleted" FROM "TestRunResults"
     WHERE id = ANY(${distinctNumbers(changed.flatMap(parentIdsOf))}::int[])`;
  const parentById = new Map(parents.map((parent) => [parent.id, parent]));

  // Removing a case from a run also deletes the step results of its results
  // that were deleted before.
  const checked = changed.filter((row) => {
    const old = before.get(row.id);
    const onlyDeleted =
      old !== undefined &&
      old.isDeleted === false &&
      row.isDeleted === true &&
      Object.keys(row).every(
        (field) =>
          SOFT_DELETE_FIELDS.has(field) || sameValue(old[field], row[field])
      );
    return !(
      onlyDeleted &&
      parentIdsOf(row).every((id) => parentById.get(id)?.isDeleted === true)
    );
  });

  const closed = await anyWindowClosed(
    tx,
    distinctNumbers(checked.flatMap(parentIdsOf)).map((id) => ({
      id,
      recordedAt: parentById.get(id)?.executedAt,
    }))
  );
  if (closed) {
    throw rejectModelApiWrite(gate, { code: "EDIT_WINDOW_EXPIRED" });
  }
}

/** How far ahead of now a new result's recorded time may be. */
const RECORDED_AHEAD_TOLERANCE_MS = 60_000;

/**
 * The edit window is measured from when a result was recorded, and the
 * client supplies that time. One recorded as in the future would stay
 * editable until then, so it is given the current time.
 */
async function capRecordedTime(after: Row[], tx: Tx): Promise<void> {
  const limit = Date.now() + RECORDED_AHEAD_TOLERANCE_MS;
  const ahead = after.filter((row) => {
    const recordedAt = row.executedAt as Date | string | null | undefined;
    return recordedAt != null && new Date(recordedAt).getTime() > limit;
  });
  if (ahead.length === 0) return;
  await tx.$queryRaw`
    UPDATE "TestRunResults"
       SET "executedAt" = now()
     WHERE id = ANY(${distinctNumbers(ahead.map((row) => row.id))}::int[])
       AND "executedAt" > now()
    RETURNING id`;
}

/**
 * Exported for the unit tests, which drive it with hand-built rows.
 * `setColumns` is what {@link updatedColumns} read from an update; null means
 * any column may have changed.
 */
export async function checkModelApiWrite(params: {
  gate: ModelApiWriteGate;
  model: string;
  action: string;
  after: Row[];
  before: Row[];
  setColumns?: Set<string> | null;
  tx: Tx;
}): Promise<void> {
  const { gate, model, action, after, tx } = params;
  if (action === "delete" || after.length === 0) return;
  const before = new Map<unknown, Row>();
  for (const row of params.before) before.set(row.id, row);
  const setColumns = action === "update" ? (params.setColumns ?? null) : null;
  const maySet = (column: string) =>
    setColumns === null || setColumns.has(column);

  const completion = COMPLETION_CHECKED[model];
  if (completion && maySet("isCompleted")) {
    checkCompletion(gate, completion, action, after, before);
  }

  if (model === RESULT_MODEL && action === "update" && maySet("isDeleted")) {
    await checkResultRestores(gate, after, before, tx);
  }

  // A system administrator may set any state and edit any result.
  if (gate.actorAccess === ADMIN_ACCESS) return;

  const state = STATE_CHECKED[model];
  if (state) {
    if (action === "create") await checkCreatedStates(gate, state, after, tx);
    else if (maySet("stateId")) {
      await checkStateChanges(gate, state, after, before, tx);
    }
  }

  if (model === RESULT_MODEL && action === "create") {
    await capRecordedTime(after, tx);
    let recording = createdResults.get(gate);
    if (!recording) {
      recording = new Set();
      createdResults.set(gate, recording);
    }
    for (const id of distinctNumbers(after.map((row) => row.id))) {
      recording.add(id);
    }
  }

  if (model === RESULT_MODEL && action === "update") {
    await checkResultEdits(gate, after, before, tx);
  }

  if (model === STEP_RESULT_MODEL) {
    await checkStepResultEdits(gate, action, after, before, tx);
  }

  if (VALUE_CHECKED[model]) {
    await checkRestrictedValues(
      gate,
      model,
      after.map((row) => ({
        before: action === "update" ? before.get(row.id) : undefined,
        after: row,
      })),
      tx
    );
  }

  if (
    model === ISSUE_MODEL &&
    (action === "create" || maySet("isRequirement"))
  ) {
    checkIssueRows(gate, action, after, before);
  }
}

/**
 * The check on issue links, for the rows a statement inserted, is about to
 * delete, or re-points. Exported for the unit tests.
 */
export async function checkModelApiIssueLinks(params: {
  gate: ModelApiWriteGate;
  model: string;
  rows: Row[];
  tx: Tx;
}): Promise<void> {
  const { gate, model, rows, tx } = params;
  if (!ISSUE_LINKS[model]) return;
  await checkIssueLinks(gate, model, rows, tx);
}

/**
 * Deleting a restricted field's value clears it, which takes the same
 * permission as setting it. Exported for the unit tests.
 */
export async function checkModelApiValueDelete(params: {
  gate: ModelApiWriteGate;
  model: string;
  deleted: Row[];
  tx: Tx;
}): Promise<void> {
  const { gate, model, deleted, tx } = params;
  if (!VALUE_CHECKED[model] || gate.actorAccess === ADMIN_ACCESS) return;
  await checkRestrictedValues(
    gate,
    model,
    deleted.map((row) => ({ before: row })),
    tx
  );
}

export const writeGatePlugin = definePlugin(schema, {
  id: "testplanit-model-api-write-gate",

  onEntityMutation: {
    $all: {
      runAfterMutationWithinTransaction: true,

      beforeEntityMutation: async ({
        model,
        action,
        client,
        queryId,
        queryNode,
        loadBeforeMutationEntities,
      }) => {
        if (ISSUE_LINKS[model]) {
          const frame = getModelApiWriteGate();
          if (!frame || frame.actorAccess === ADMIN_ACCESS) return;
          // The links as they are: the ones a delete takes away, and the
          // ones an update moves off their issue or their owner.
          if (
            action === "delete" ||
            (action === "update" && updateMovesIssueLink(model, queryNode))
          ) {
            await checkModelApiIssueLinks({
              gate: frame,
              model,
              rows: ((await loadBeforeMutationEntities()) ?? []) as Row[],
              tx: client as unknown as Tx,
            });
          }
          return;
        }
        if (action === "delete" && VALUE_CHECKED[model]) {
          const frame = getModelApiWriteGate();
          if (!frame || frame.actorAccess === ADMIN_ACCESS) return;
          await checkModelApiValueDelete({
            gate: frame,
            model,
            deleted: ((await loadBeforeMutationEntities()) ?? []) as Row[],
            tx: client as unknown as Tx,
          });
          return;
        }
        if (action !== "update" || !isCheckedModel(model)) return;
        const gate = getModelApiWriteGate();
        if (!gate) return;
        const idChange = () =>
          rejectModelApiWrite(gate, { code: "ID_CHANGE_NOT_PERMITTED" });
        const setsId = updateSetsId(queryNode);
        const sameId = setsId ? assignedValue(queryNode, "id") : undefined;
        if (setsId && typeof sameId !== "number") throw idChange();
        if (!setsId && !updateIsChecked(gate, model, queryNode)) return;

        // The rows the statement is about to change, then the same rows
        // again under a lock: the second read is the before-image.
        const matched = ((await loadBeforeMutationEntities()) ?? []) as Row[];
        if (setsId && matched.some((row) => row.id !== sameId)) {
          throw idChange();
        }
        const locked = await lockRows(
          client as unknown as Tx,
          model,
          distinctNumbers(matched.map((row) => row.id)),
          updatedColumns(queryNode)
        );
        let statements = lockedBefore.get(gate);
        if (!statements) {
          statements = new Map();
          lockedBefore.set(gate, statements);
        }
        statements.set(queryId, locked);
      },

      afterEntityMutation: async ({
        model,
        action,
        client,
        queryId,
        queryNode,
        loadAfterMutationEntities,
      }) => {
        if (ISSUE_LINKS[model]) {
          const frame = getModelApiWriteGate();
          if (!frame || frame.actorAccess === ADMIN_ACCESS) return;
          // The links as they now are: new ones, and moved ones where they
          // landed.
          if (
            action === "create" ||
            (action === "update" && updateMovesIssueLink(model, queryNode))
          ) {
            await checkModelApiIssueLinks({
              gate: frame,
              model,
              rows: ((await loadAfterMutationEntities()) ?? []) as Row[],
              tx: client as unknown as Tx,
            });
          }
          return;
        }
        if (GRANT_CHECKED.has(model)) {
          const frame = getModelApiWriteGate();
          if (!frame) return;
          if (action !== "delete") {
            await checkConnectionGrants(
              frame,
              model,
              ((await loadAfterMutationEntities()) ?? []) as Row[],
              client as unknown as Tx
            );
          }
          return;
        }
        if (action === "delete" || !isCheckedModel(model)) return;
        const gate = getModelApiWriteGate();
        if (!gate) return;
        const statements = lockedBefore.get(gate);
        const before = statements?.get(queryId) ?? [];
        statements?.delete(queryId);

        const setsId = action === "update" && updateSetsId(queryNode);
        const checked =
          action === "update"
            ? setsId || updateIsChecked(gate, model, queryNode)
            : createIsChecked(gate, model);
        if (!checked) return;

        const after = ((await loadAfterMutationEntities()) ?? []) as Row[];
        if (setsId) {
          // Every row that now carries the id was locked under it before.
          const lockedIds = new Set(before.map((row) => row.id));
          if (after.some((row) => !lockedIds.has(row.id))) {
            throw rejectModelApiWrite(gate, {
              code: "ID_CHANGE_NOT_PERMITTED",
            });
          }
        }
        await checkModelApiWrite({
          gate,
          model,
          action,
          after,
          before,
          setColumns: updatedColumns(queryNode),
          tx: client as unknown as Tx,
        });
      },
    },
  },
});
