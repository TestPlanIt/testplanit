import { ORMError, ORMErrorReason } from "@zenstackhq/orm";
import { extractTextFromNode } from "~/utils/extractTextFromJson";
import { ensureTipTapJSON } from "~/utils/tiptapConversion";
import { ApplicationArea } from "~/zenstack/models";

/**
 * The reads the guard needs. The first runs the write's own `where`, so for a
 * user's write they are made on the user's client, where they find only rows
 * the user can read.
 */
export type RestrictedFieldReader = {
  caseFields: {
    findMany(args: {
      where: { id: { in: number[] }; isRestricted: true };
      select: { id: true; displayName: true; type: { select: { type: true } } };
    }): Promise<
      Array<{ id: number; displayName: string; type: { type: string } | null }>
    >;
  };
  caseFieldValues: {
    findFirst(args: {
      where: Record<string, unknown>;
      select: { fieldId: true; testCaseId: true; value: true };
    }): Promise<{ fieldId: number; testCaseId: number; value: unknown } | null>;
  };
  repositoryCases: {
    findUnique(args: {
      where: { id: number };
      select: { projectId: true };
    }): Promise<{ projectId: number } | null>;
  };
};

type Actor = { id?: string; access?: string | null } | undefined;
type Row = Record<string, unknown>;

const idOf = (value: unknown): number | undefined =>
  typeof value === "number" ? value : undefined;

const connectedId = (row: Row, relation: string, scalar: string) =>
  idOf(row[scalar]) ??
  idOf((row[relation] as { connect?: { id?: unknown } })?.connect?.id);

/**
 * A comparable form of a stored or submitted value. The web UI re-saves every
 * field, including the restricted ones it shows read-only, and the editor may
 * re-serialize an untouched document, so compare meaning, not bytes: the text
 * of a rich-text value, numbers whether sent as numbers or strings, and
 * option lists regardless of order. Blank means no value.
 */
function comparable(fieldType: string, value: unknown): string {
  if (value == null || value === "") return "";
  if (fieldType === "Text Long") {
    return extractTextFromNode(ensureTipTapJSON(value)).trim();
  }
  if (Array.isArray(value)) {
    return JSON.stringify([...value].map(String).sort());
  }
  if (typeof value === "string" && value.trim() !== "" && !isNaN(+value)) {
    return String(Number(value));
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** The message a refused restricted test case field is reported with. */
export const restrictedCaseFieldMessage = (displayName: string) =>
  `Custom field '${displayName}' is restricted; you do not have permission to change it.`;

/** `comparable`, for the callers that decide on case field values themselves. */
export const comparableCaseValue = (fieldType: string, value: unknown) =>
  comparable(fieldType, value);

/**
 * Refuse a change to a restricted custom field from a user who lacks the
 * TestCaseRestrictedFields add/edit permission. The web UI only disables
 * those inputs, so without this the MCP server or any REST client could
 * write them.
 *
 * Applies to writes made as a user (the policy client). Server-side writers
 * with no actor are trusted: the case importer runs its own check. An
 * unchanged value passes, so re-saving a case leaves restricted fields alone.
 */
export async function assertRestrictedFieldWrite(
  model: string,
  operation: string,
  args: unknown,
  actor: Actor,
  reader: RestrictedFieldReader
): Promise<void> {
  if (model !== "CaseFieldValues") return;
  if (!actor?.id || actor.access === "ADMIN") return;
  if (!args || typeof args !== "object") return;

  const payload = args as {
    where?: Record<string, unknown>;
    data?: unknown;
    create?: unknown;
    update?: unknown;
  };
  const writes: Array<{ row: Row; isUpdate: boolean }> = [];
  const add = (row: unknown, isUpdate: boolean) => {
    if (row && typeof row === "object" && "value" in (row as Row)) {
      writes.push({ row: row as Row, isUpdate });
    }
  };
  if (
    operation === "create" ||
    operation === "createMany" ||
    operation === "createManyAndReturn"
  ) {
    for (const row of Array.isArray(payload.data)
      ? payload.data
      : [payload.data]) {
      add(row, false);
    }
  } else if (operation === "update" || operation === "updateMany") {
    add(payload.data, true);
  } else if (operation === "upsert") {
    add(payload.create, false);
    add(payload.update, true);
  }
  if (writes.length === 0) return;

  const existing =
    writes.some((w) => w.isUpdate) && payload.where
      ? await reader.caseFieldValues.findFirst({
          where: payload.where,
          select: { fieldId: true, testCaseId: true, value: true },
        })
      : null;

  const resolved = writes.map(({ row, isUpdate }) => ({
    row,
    fieldId:
      connectedId(row, "field", "fieldId") ??
      (isUpdate ? existing?.fieldId : undefined),
    caseId:
      connectedId(row, "testCase", "testCaseId") ??
      (isUpdate ? existing?.testCaseId : undefined),
    before: isUpdate ? existing?.value : undefined,
  }));
  const fieldIds = [
    ...new Set(resolved.map((r) => r.fieldId).filter((id) => id !== undefined)),
  ] as number[];
  if (fieldIds.length === 0) return;

  const restricted = await reader.caseFields.findMany({
    where: { id: { in: fieldIds }, isRestricted: true },
    select: { id: true, displayName: true, type: { select: { type: true } } },
  });
  if (restricted.length === 0) return;
  const byId = new Map(restricted.map((f) => [f.id, f]));

  const permitted = new Map<number, boolean>();
  for (const w of resolved) {
    const field = w.fieldId !== undefined ? byId.get(w.fieldId) : undefined;
    if (!field) continue;
    const type = field.type?.type ?? "";
    if (comparable(type, w.before) === comparable(type, w.row.value)) continue;
    if (w.caseId === undefined) continue;

    const project = await reader.repositoryCases.findUnique({
      where: { id: w.caseId },
      select: { projectId: true },
    });
    if (!project) continue;
    let allowed = permitted.get(project.projectId);
    if (allowed === undefined) {
      // Loaded here rather than at module scope: `projectPermissions` reaches
      // the `~/lib/db` singletons, and constructing those installs this
      // guard's own caller (sideEffectsPlugin) onto the client. A static
      // import makes the cycle load-order dependent, so entering the module
      // graph through the plugin leaves the plugin binding uninitialized by
      // the time the client dereferences it.
      const { userCanAddEditArea } =
        await import("~/lib/services/projectPermissions");
      allowed = await userCanAddEditArea(
        actor.id,
        project.projectId,
        ApplicationArea.TestCaseRestrictedFields,
        actor.access
      );
      permitted.set(project.projectId, allowed);
    }
    if (!allowed) {
      const error = new ORMError(
        ORMErrorReason.REJECTED_BY_POLICY,
        restrictedCaseFieldMessage(field.displayName)
      );
      error.model = "CaseFieldValues";
      throw error;
    }
  }
}

/** The read the result-field check needs, on a client without plugins. */
export type RestrictedResultFieldReader = {
  resultFields: {
    findMany(args: {
      where: { id: { in: number[] }; isRestricted: true };
      select: {
        id: true;
        displayName: true;
        defaultValue: true;
        type: { select: { type: true } };
      };
    }): Promise<
      Array<{
        id: number;
        displayName: string;
        defaultValue: string | null;
        type: { type: string } | null;
      }>
    >;
  };
};

/** The two areas whose Add/Edit lets a role fill in restricted result fields. */
export type RestrictedResultFieldArea =
  | typeof ApplicationArea.TestRunResultRestrictedFields
  | typeof ApplicationArea.SessionsRestrictedFields;

/** A value sent as a JSON string (the result forms stringify objects). */
function parsedIfJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text.startsWith("[") && !text.startsWith("{")) return value;
  try {
    return JSON.parse(text);
  } catch {
    return value;
  }
}

export const comparableResultValue = (fieldType: string, value: unknown) =>
  comparable(fieldType, parsedIfJson(value));

/** Nothing chosen: no value, an unticked box, an empty list. */
export const isBlankResultValue = (fieldType: string, value: unknown) =>
  ["", "false", "[]"].includes(comparableResultValue(fieldType, value));

/**
 * The first restricted result field among `submitted` that the user may not
 * set, by display name, or null when the write may go ahead.
 *
 * The result forms send every field of the template, the restricted ones they
 * show read-only included, so a value passes when it changes nothing: the
 * stored value on an edit, or the field's default (or nothing) on a new
 * result. Anything else takes Add/Edit on `area` in the project; system
 * administrators and project administrators have it.
 */
export async function findRefusedRestrictedResultField(params: {
  reader: RestrictedResultFieldReader;
  actor: { id: string; access?: string | null };
  projectId: number;
  area: RestrictedResultFieldArea;
  submitted: ReadonlyArray<{ fieldId: number; value?: unknown }>;
  /** Values already stored for the result, by field id, on an edit. */
  stored?: ReadonlyMap<number, unknown>;
}): Promise<string | null> {
  const { reader, actor, projectId, area, submitted, stored } = params;
  if (actor.access === "ADMIN" || submitted.length === 0) return null;

  const fields = await reader.resultFields.findMany({
    where: {
      id: { in: [...new Set(submitted.map((s) => s.fieldId))] },
      isRestricted: true,
    },
    select: {
      id: true,
      displayName: true,
      defaultValue: true,
      type: { select: { type: true } },
    },
  });
  if (fields.length === 0) return null;

  const changed = fields.find((field) => {
    const fieldType = field.type?.type ?? "";
    return submitted
      .filter((s) => s.fieldId === field.id)
      .some((s) => {
        if (stored?.has(field.id)) {
          return (
            comparableResultValue(fieldType, s.value) !==
            comparableResultValue(fieldType, stored.get(field.id))
          );
        }
        return !(
          isBlankResultValue(fieldType, s.value) ||
          comparableResultValue(fieldType, s.value) ===
            comparableResultValue(fieldType, field.defaultValue)
        );
      });
  });
  if (!changed) return null;

  // Loaded here for the same load-order reason as in assertRestrictedFieldWrite.
  const { userCanAddEditArea } =
    await import("~/lib/services/projectPermissions");
  const allowed = await userCanAddEditArea(
    actor.id,
    projectId,
    area,
    actor.access
  );
  return allowed ? null : changed.displayName;
}

/** The message a refused restricted result field is reported with. */
export const restrictedResultFieldMessage = (displayName: string) =>
  `Result field '${displayName}' is restricted; you do not have permission to change it.`;

/**
 * The reads the session-result check needs. The first runs the write's own
 * `where`, so for a user's write they are made on the user's client.
 */
export type SessionResultFieldReader = RestrictedResultFieldReader & {
  resultFieldValues: {
    findMany(args: {
      where: Record<string, unknown>;
      select: { fieldId: true; value: true; sessionResultsId: true };
    }): Promise<
      Array<{
        fieldId: number;
        value: unknown;
        sessionResultsId: number | null;
      }>
    >;
  };
  sessionResults: {
    findFirst(args: {
      where: Record<string, unknown>;
      select: { id: true; session: { select: { projectId: true } } };
    }): Promise<{ id: number; session: { projectId: number } } | null>;
  };
  sessions: {
    findUnique(args: {
      where: { id: number };
      select: { projectId: true };
    }): Promise<{ projectId: number } | null>;
  };
};

/** One field value a write sets on a session result. */
type SessionFieldWrite = {
  fieldId: number;
  value: unknown;
  /** The result it belongs to, when the result already exists. */
  sessionResultsId?: number;
  /** The session a result being created belongs to. */
  sessionId?: number;
  /** The value stored before the write, when the write changes a stored row. */
  stored?: { value: unknown };
};

const asList = (value: unknown): Row[] =>
  (Array.isArray(value) ? value : value ? [value] : []).filter(
    (row): row is Row => typeof row === "object" && row !== null
  );

/**
 * Refuse a change to a restricted result field of a session result from a
 * user who lacks Add/Edit on Sessions Restricted Fields. Session results are
 * written through the model API: field values nested under the result when it
 * is created, and on their own when it is edited. The forms only disable the
 * restricted inputs.
 *
 * Covers top-level writes to ResultFieldValues and the field values nested in
 * a SessionResults create or update. Values of test run results are written
 * by the result routes, which run the same check themselves.
 */
export async function assertRestrictedSessionResultFieldWrite(
  model: string,
  operation: string,
  args: unknown,
  actor: Actor,
  reader: SessionResultFieldReader
): Promise<void> {
  if (model !== "ResultFieldValues" && model !== "SessionResults") return;
  if (!actor?.id || actor.access === "ADMIN") return;
  const a = (args ?? {}) as { data?: unknown; where?: unknown } & Row;

  const writes: SessionFieldWrite[] = [];

  const newValues = (rows: Row[], owner: Partial<SessionFieldWrite>) => {
    for (const row of rows) {
      const fieldId = connectedId(row, "field", "fieldId");
      if (fieldId === undefined || !("value" in row)) continue;
      const sessionResultsId =
        owner.sessionResultsId ??
        connectedId(row, "sessionResults", "sessionResultsId");
      if (sessionResultsId === undefined && owner.sessionId === undefined) {
        continue; // a test run result's value: not written through here
      }
      writes.push({ ...owner, fieldId, value: row.value, sessionResultsId });
    }
  };

  const changedValues = async (where: unknown, data: unknown) => {
    const patch = (data ?? {}) as Row;
    if (!("value" in patch) || typeof where !== "object" || where === null) {
      return;
    }
    const rows = await reader.resultFieldValues.findMany({
      where: where as Record<string, unknown>,
      select: { fieldId: true, value: true, sessionResultsId: true },
    });
    for (const row of rows) {
      if (row.sessionResultsId === null) continue;
      writes.push({
        fieldId: row.fieldId,
        value: patch.value,
        sessionResultsId: row.sessionResultsId,
        stored: { value: row.value },
      });
    }
  };

  if (model === "ResultFieldValues") {
    if (operation.startsWith("create")) {
      newValues(asList(a.data), {});
    } else if (operation === "upsert") {
      newValues(asList(a.create), {});
      await changedValues(a.where, a.update);
    } else {
      await changedValues(a.where, a.data);
    }
  } else {
    const data = (operation === "upsert" ? a.create : a.data) as Row | Row[];
    if (operation.startsWith("create") || operation === "upsert") {
      for (const result of asList(data)) {
        const nested = (result.resultFieldValues ?? {}) as Row;
        const sessionId = connectedId(result, "session", "sessionId");
        newValues(
          [
            ...asList(nested.create),
            ...asList((nested.createMany as Row | undefined)?.data),
          ],
          { sessionId }
        );
      }
    }
    const patch = (operation === "upsert" ? a.update : a.data) as Row;
    const nested = (
      operation.startsWith("create") ? undefined : patch?.resultFieldValues
    ) as Row | undefined;
    if (nested && typeof a.where === "object" && a.where !== null) {
      const result = await reader.sessionResults.findFirst({
        where: a.where as Record<string, unknown>,
        select: { id: true, session: { select: { projectId: true } } },
      });
      if (result) {
        newValues(
          [
            ...asList(nested.create),
            ...asList((nested.createMany as Row | undefined)?.data),
            ...asList(nested.upsert).map((u) => (u.create ?? {}) as Row),
          ],
          { sessionResultsId: result.id }
        );
        for (const entry of [
          ...asList(nested.update),
          ...asList(nested.updateMany),
          ...asList(nested.upsert).map((u) => ({
            where: u.where,
            data: u.update,
          })),
        ]) {
          await changedValues(
            {
              AND: [
                (entry.where ?? {}) as Row,
                { sessionResultsId: result.id },
              ],
            },
            entry.data
          );
        }
      }
    }
  }
  if (writes.length === 0) return;

  const projectOfResult = new Map<number, number | null>();
  const projectOfSession = new Map<number, number | null>();
  for (const write of writes) {
    let projectId: number | null | undefined;
    if (write.sessionResultsId !== undefined) {
      projectId = projectOfResult.get(write.sessionResultsId);
      if (projectId === undefined) {
        const result = await reader.sessionResults.findFirst({
          where: { id: write.sessionResultsId },
          select: { id: true, session: { select: { projectId: true } } },
        });
        projectId = result?.session.projectId ?? null;
        projectOfResult.set(write.sessionResultsId, projectId);
      }
    } else if (write.sessionId !== undefined) {
      projectId = projectOfSession.get(write.sessionId);
      if (projectId === undefined) {
        const session = await reader.sessions.findUnique({
          where: { id: write.sessionId },
          select: { projectId: true },
        });
        projectId = session?.projectId ?? null;
        projectOfSession.set(write.sessionId, projectId);
      }
    }
    if (projectId == null) continue;

    const refused = await findRefusedRestrictedResultField({
      reader,
      actor: { id: actor.id, access: actor.access },
      projectId,
      area: ApplicationArea.SessionsRestrictedFields,
      submitted: [{ fieldId: write.fieldId, value: write.value }],
      stored: write.stored
        ? new Map([[write.fieldId, write.stored.value]])
        : undefined,
    });
    if (refused) {
      const error = new ORMError(
        ORMErrorReason.REJECTED_BY_POLICY,
        restrictedResultFieldMessage(refused)
      );
      error.model = "ResultFieldValues";
      throw error;
    }
  }
}
