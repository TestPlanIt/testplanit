import type { TxClient } from "~/lib/zenstack";
import {
  normalizeTextLongFieldValueWrite,
  type FieldTypeReader,
} from "~/lib/richTextColumns";
import { isReviewFeatureSystemEnabled } from "~/lib/services/reviewFeatureFlag";
import { assertBulkReviewGatePasses } from "~/lib/services/reviewGate";
import { createTestCaseVersionsInTransaction } from "~/lib/services/testCaseVersionService";
import { ReviewGateError } from "~/lib/utils/errors";
import {
  emitCasesUpdated,
  type RepositoryCaseRow,
} from "~/lib/webhooks/event-emitters/caseEvents";
import { WorkflowType } from "~/zenstack/models";

/**
 * One edit applied to many cases, written a table at a time.
 *
 * The bulk-edit route used to walk the selection and write each case on its
 * own: its row, its links, its field values, its steps, its version. At
 * about 13 ms a case, ten thousand cases held one request and one
 * transaction open for over two minutes. Here each table gets a handful of
 * statements however long the selection is.
 *
 * The case rows and the tag and issue links are written with plain SQL, so
 * what the ORM would have done around each row is done here once for the
 * whole edit: the `case.updated` events, the review gate on a state change,
 * and the removal of unexecuted run entries when cases go back to a Not
 * Started state. Indexing is the caller's, after the transaction commits:
 * `caseIds` and `issueIds` of the outcome name what to bring up to date.
 */

export interface BulkCaseEdit {
  projectId: number;
  caseIds: readonly number[];
  updates: {
    name?: string;
    state?: number;
    automated?: boolean;
    estimate?: number;
    tags?: LinkChange;
    issues?: LinkChange;
  };
  customFieldUpdates?: ReadonlyArray<{
    fieldId: number;
    value?: unknown;
    operation: "create" | "update" | "delete";
  }>;
  stepsUpdates?: {
    operation: "replace" | "search-replace";
    searchPattern?: string;
    replacePattern?: string;
    searchOptions?: { useRegex?: boolean; caseSensitive?: boolean };
    newSteps?: ReadonlyArray<{
      step?: unknown;
      expectedResult?: unknown;
      order: number;
    }>;
  };
  createVersions: boolean;
  /** The acting user, credited with the versions the edit writes. */
  userId: string;
  /** The acting user's `User.access`; `"ADMIN"` passes the review gate. */
  userAccess?: string | null;
}

interface LinkChange {
  connect?: ReadonlyArray<{ id: number }>;
  disconnect?: ReadonlyArray<{ id: number }>;
}

export interface BulkCaseEditOutcome {
  result: {
    casesUpdated: number;
    versionsCreated: number;
    customFieldsUpdated: number;
    stepsUpdated: number;
  };
  /** The cases whose search documents are now out of date. */
  caseIds: number[];
  /** The issues whose links changed, and with them their search documents. */
  issueIds: number[];
}

/** Thrown when the edit names a case that is not a live case of the project. */
export class BulkEditCasesNotFoundError extends Error {
  constructor() {
    super("Some cases not found or do not belong to this project");
    this.name = "BulkEditCasesNotFoundError";
  }
}

/** How many ids one `in` filter carries. */
const ID_CHUNK = 10000;
/** How many rows one insert carries. */
const INSERT_CHUNK = 1000;
/** How many rewritten steps one update carries. */
const STEP_UPDATE_CHUNK = 500;

type CaseRow = RepositoryCaseRow & {
  currentVersion: number;
  createdAt: Date;
};

function chunksOf<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

/**
 * Apply `edit` to its cases inside the caller's transaction: every case, or
 * none when anything fails. Throws `BulkEditCasesNotFoundError` when a named
 * case is missing, deleted or in another project, and `ReviewGateError` when
 * a state change needs an approval that is not there.
 */
export async function applyBulkCaseEdit(
  tx: TxClient,
  edit: BulkCaseEdit
): Promise<BulkCaseEditOutcome> {
  const { projectId, updates } = edit;
  const requestedIds = [...edit.caseIds];

  // Locked, so the rows the events and versions describe are the rows that
  // change.
  const before = await tx.$queryRaw<CaseRow[]>`
    SELECT *
    FROM "RepositoryCases"
    WHERE id = ANY(${requestedIds}::int[])
      AND "projectId" = ${projectId}
      AND "isDeleted" = false
    ORDER BY id
    FOR UPDATE
  `;
  if (before.length !== requestedIds.length) {
    throw new BulkEditCasesNotFoundError();
  }
  const ids = before.map((row) => row.id);
  const result = {
    casesUpdated: 0,
    versionsCreated: 0,
    customFieldsUpdated: 0,
    stepsUpdated: 0,
  };
  if (ids.length === 0) {
    return { result, caseIds: [], issueIds: [] };
  }

  const project = await tx.projects.findUnique({
    where: { id: projectId },
    select: { reviewWorkflowEnabled: true, excludeNotStartedFromRuns: true },
  });

  const approvedRequestIds =
    updates.state === undefined
      ? []
      : await approvalsForStateChange(
          tx,
          before,
          updates.state,
          project?.reviewWorkflowEnabled !== false,
          edit.userAccess
        );

  const after = await tx.$queryRaw<CaseRow[]>`
    UPDATE "RepositoryCases"
    SET "currentVersion" = "currentVersion" + 1,
        name = COALESCE(${updates.name ?? null}::text, name),
        "stateId" = COALESCE(${updates.state ?? null}::int, "stateId"),
        automated = COALESCE(${updates.automated ?? null}::boolean, automated),
        estimate = COALESCE(${updates.estimate ?? null}::int, estimate)
    WHERE id = ANY(${ids}::int[])
    RETURNING *
  `;
  result.casesUpdated = after.length;

  const afterById = new Map(after.map((row) => [row.id, row]));
  await emitCasesUpdated(
    before.flatMap((row) => {
      const updated = afterById.get(row.id);
      return updated ? [{ before: row, after: updated }] : [];
    }),
    tx
  );

  if (updates.state !== undefined) {
    const newStateId = updates.state;
    await excludeFromOpenRuns(
      tx,
      before.filter((row) => row.stateId !== newStateId).map((row) => row.id),
      newStateId,
      project?.excludeNotStartedFromRuns === true
    );
  }

  await changeLinks(tx, "RepositoryCaseTag", ids, updates.tags);
  await changeLinks(tx, "RepositoryCaseIssue", ids, updates.issues);

  // Each approval is spent once. A short count means another transition
  // took one of them first, so the whole edit rolls back as a missing
  // approval.
  if (approvedRequestIds.length > 0) {
    let stamped = 0;
    const consumedAt = new Date();
    for (const chunk of chunksOf(approvedRequestIds, ID_CHUNK)) {
      const stamp = await tx.reviewRequest.updateMany({
        where: { id: { in: chunk }, consumedAt: null },
        data: { consumedAt },
      });
      stamped += stamp.count;
    }
    if (stamped !== approvedRequestIds.length) {
      throw new ReviewGateError(
        "REVIEW_REQUIRED",
        "CASE",
        ids[0],
        updates.state!
      );
    }
  }

  if (edit.customFieldUpdates && edit.customFieldUpdates.length > 0) {
    result.customFieldsUpdated = await writeFieldValues(
      tx,
      ids,
      edit.customFieldUpdates
    );
  }

  if (edit.stepsUpdates) {
    result.stepsUpdated = await writeSteps(tx, ids, edit.stepsUpdates);
  }

  // A change to `automated` is snapshotted even when the caller opted out
  // of versions: Automation Trends reads the flag's history off the version
  // timeline, so an unsnapshotted flip leaves the case counted as its old
  // state in the report.
  const versionedIds = edit.createVersions
    ? ids
    : updates.automated === undefined
      ? []
      : before
          .filter((row) => row.automated !== updates.automated)
          .map((row) => row.id);
  if (versionedIds.length > 0) {
    // Written last, so each snapshot reads the state, links, field values
    // and steps this edit left behind.
    const versions = await createTestCaseVersionsInTransaction(
      tx,
      versionedIds,
      { creatorId: edit.userId, copyFieldValues: true }
    );
    result.versionsCreated = versions.size;
  }

  const issueIds = [
    ...new Set(
      [
        ...(updates.issues?.connect ?? []),
        ...(updates.issues?.disconnect ?? []),
      ].map((issue) => issue.id)
    ),
  ];
  return { result, caseIds: ids, issueIds };
}

/**
 * The approvals a change to `toStateId` spends, one per case and review
 * gate the change crosses. Throws `ReviewGateError` for the first case with
 * a gate in its way and no approval. Nothing is asked of an administrator,
 * or while reviews are switched off for the system or the project.
 */
async function approvalsForStateChange(
  tx: TxClient,
  cases: readonly CaseRow[],
  toStateId: number,
  projectReviewsEnabled: boolean,
  userAccess: string | null | undefined
): Promise<string[]> {
  if (userAccess === "ADMIN") return [];
  if (!(await isReviewFeatureSystemEnabled(tx))) return [];
  if (!projectReviewsEnabled) return [];

  const stateIds = [
    ...new Set(
      cases.flatMap((row) => (row.stateId == null ? [] : [row.stateId]))
    ),
  ];
  const states = await tx.workflows.findMany({
    where: { id: { in: stateIds } },
    select: { id: true, order: true },
  });
  const orderByStateId = new Map<number, number>(
    states.map((state: { id: number; order: number }) => [
      state.id,
      state.order,
    ])
  );
  const gate = await assertBulkReviewGatePasses(
    tx,
    "CASE",
    cases.map((row) => ({
      id: row.id,
      currentStateOrder:
        row.stateId == null ? null : (orderByStateId.get(row.stateId) ?? null),
    })),
    toStateId,
    userAccess
  );
  return gate?.approvedRequestIds ?? [];
}

/**
 * Per-project "exclude draft cases from runs": cases that moved to a Not
 * Started state lose their unexecuted entries in open runs, with the state
 * change. The write goes through the ORM, whose run-case hook then queues
 * the checks a membership change calls for on each run.
 */
async function excludeFromOpenRuns(
  tx: TxClient,
  caseIds: readonly number[],
  newStateId: number,
  projectExcludesNotStarted: boolean
): Promise<void> {
  if (caseIds.length === 0 || !projectExcludesNotStarted) return;
  const newState = await tx.workflows.findUnique({
    where: { id: newStateId },
    select: { workflowType: true },
  });
  if (newState?.workflowType !== WorkflowType.NOT_STARTED) return;
  for (const chunk of chunksOf(caseIds, ID_CHUNK)) {
    await tx.testRunCases.updateMany({
      where: {
        repositoryCaseId: { in: chunk },
        isDeleted: false,
        testRun: { isCompleted: false },
        results: { none: {} },
      },
      data: { isDeleted: true },
    });
  }
}

/**
 * Remove and add the links of `change` on every case. A link a case
 * already has is left as it is.
 */
async function changeLinks(
  tx: TxClient,
  table: "RepositoryCaseTag" | "RepositoryCaseIssue",
  caseIds: readonly number[],
  change: LinkChange | undefined
): Promise<void> {
  if (!change) return;
  const removeIds = (change.disconnect ?? []).map((link) => link.id);
  const addIds = (change.connect ?? []).map((link) => link.id);
  if (table === "RepositoryCaseTag") {
    if (removeIds.length > 0) {
      await tx.$executeRaw`
        DELETE FROM "RepositoryCaseTag"
        WHERE "caseId" = ANY(${caseIds}::int[])
          AND "tagId" = ANY(${removeIds}::int[])
      `;
    }
    if (addIds.length > 0) {
      await tx.$executeRaw`
        INSERT INTO "RepositoryCaseTag" ("caseId", "tagId")
        SELECT c.id, t.id
        FROM unnest(${caseIds}::int[]) AS c(id)
        CROSS JOIN unnest(${addIds}::int[]) AS t(id)
        ON CONFLICT DO NOTHING
      `;
    }
    return;
  }
  if (removeIds.length > 0) {
    await tx.$executeRaw`
      DELETE FROM "RepositoryCaseIssue"
      WHERE "caseId" = ANY(${caseIds}::int[])
        AND "issueId" = ANY(${removeIds}::int[])
    `;
  }
  if (addIds.length > 0) {
    await tx.$executeRaw`
      INSERT INTO "RepositoryCaseIssue" ("caseId", "issueId")
      SELECT c.id, i.id
      FROM unnest(${caseIds}::int[]) AS c(id)
      CROSS JOIN unnest(${addIds}::int[]) AS i(id)
      ON CONFLICT DO NOTHING
    `;
  }
}

/**
 * The value as the ORM stores it for `fieldId`: raw text sent for a Text
 * Long field becomes a serialized document. A many-row update is not
 * converted by the ORM, so it is asked for here, once for all cases.
 */
async function storedFieldValue(
  tx: TxClient,
  fieldId: number,
  value: unknown
): Promise<unknown> {
  const args = { data: { fieldId, value } };
  await normalizeTextLongFieldValueWrite(
    "CaseFieldValues",
    "create",
    args,
    tx as unknown as FieldTypeReader
  );
  return args.data.value;
}

/**
 * Apply each field change to every case. `update` writes the value where a
 * case has the field and adds it where it does not; `delete` removes it
 * where it exists; `create` adds it. Resolves to the number of values
 * written or removed.
 */
async function writeFieldValues(
  tx: TxClient,
  caseIds: readonly number[],
  fieldUpdates: NonNullable<BulkCaseEdit["customFieldUpdates"]>
): Promise<number> {
  const fieldIds = [...new Set(fieldUpdates.map((update) => update.fieldId))];
  // Each case's value of each edited field as it was before the edit; the
  // first one where a case holds several.
  const existingIdByCaseAndField = new Map<string, number>();
  for (const chunk of chunksOf(caseIds, ID_CHUNK)) {
    const existing: Array<{ id: number; testCaseId: number; fieldId: number }> =
      await tx.caseFieldValues.findMany({
        where: { testCaseId: { in: chunk }, fieldId: { in: fieldIds } },
        select: { id: true, testCaseId: true, fieldId: true },
        orderBy: { id: "asc" },
      });
    for (const row of existing) {
      const key = `${row.testCaseId}:${row.fieldId}`;
      if (!existingIdByCaseAndField.has(key)) {
        existingIdByCaseAndField.set(key, row.id);
      }
    }
  }

  let written = 0;
  for (const fieldUpdate of fieldUpdates) {
    const existingIds: number[] = [];
    const casesWithout: number[] = [];
    for (const caseId of caseIds) {
      const existingId = existingIdByCaseAndField.get(
        `${caseId}:${fieldUpdate.fieldId}`
      );
      if (existingId === undefined) casesWithout.push(caseId);
      else existingIds.push(existingId);
    }

    if (fieldUpdate.operation === "delete") {
      for (const chunk of chunksOf(existingIds, ID_CHUNK)) {
        await tx.caseFieldValues.deleteMany({ where: { id: { in: chunk } } });
      }
      written += existingIds.length;
      continue;
    }

    const value = await storedFieldValue(
      tx,
      fieldUpdate.fieldId,
      fieldUpdate.value
    );
    const casesToAdd =
      fieldUpdate.operation === "create" ? caseIds : casesWithout;
    if (fieldUpdate.operation === "update") {
      for (const chunk of chunksOf(existingIds, ID_CHUNK)) {
        await tx.caseFieldValues.updateMany({
          where: { id: { in: chunk } },
          data: { value: value as never },
        });
      }
    }
    for (const chunk of chunksOf(casesToAdd, INSERT_CHUNK)) {
      await tx.caseFieldValues.createMany({
        data: chunk.map((caseId) => ({
          testCaseId: caseId,
          fieldId: fieldUpdate.fieldId,
          value: value as never,
        })),
      });
    }
    written += caseIds.length;
  }
  return written;
}

/**
 * Replace the steps of every case, or run a search and replace through
 * them. Resolves to the number of cases whose steps were gone through.
 */
async function writeSteps(
  tx: TxClient,
  caseIds: readonly number[],
  stepsUpdates: NonNullable<BulkCaseEdit["stepsUpdates"]>
): Promise<number> {
  if (stepsUpdates.operation === "replace") {
    // Soft-deleted, not removed: TestRunStepResults.stepId is
    // `onDelete: Cascade`, so a hard delete would destroy every recorded
    // step result in past and in-flight runs for these cases.
    for (const chunk of chunksOf(caseIds, ID_CHUNK)) {
      await tx.steps.updateMany({
        where: { testCaseId: { in: chunk }, isDeleted: false },
        data: { isDeleted: true },
      });
    }
    const newSteps = stepsUpdates.newSteps;
    if (!newSteps) return 0;
    const rows = caseIds.flatMap((caseId) =>
      newSteps.map((stepData) => ({
        testCaseId: caseId,
        step: JSON.stringify(stepData.step),
        expectedResult: JSON.stringify(stepData.expectedResult),
        order: stepData.order,
      }))
    );
    for (const chunk of chunksOf(rows, INSERT_CHUNK)) {
      await tx.steps.createMany({ data: chunk as never });
    }
    return caseIds.length;
  }

  const replace = stepTextReplacer(stepsUpdates);
  for (const chunk of chunksOf(caseIds, INSERT_CHUNK)) {
    const steps: Array<{ id: number; step: unknown; expectedResult: unknown }> =
      await tx.steps.findMany({
        where: { testCaseId: { in: chunk }, isDeleted: false },
        select: { id: true, step: true, expectedResult: true },
      });
    const changed: Array<{
      id: number;
      step: string | null;
      expectedResult: string | null;
    }> = [];
    for (const step of steps) {
      const newStep = replace(step.step);
      const newExpectedResult = replace(step.expectedResult);
      if (!newStep.changed && !newExpectedResult.changed) continue;
      changed.push({
        id: step.id,
        step: asJsonText(newStep.document),
        expectedResult: asJsonText(newExpectedResult.document),
      });
    }
    for (const rows of chunksOf(changed, STEP_UPDATE_CHUNK)) {
      await tx.$executeRaw`
        UPDATE "Steps" AS s
        SET step = v.step::jsonb,
            "expectedResult" = v.expected::jsonb
        FROM unnest(
          ${rows.map((row) => row.id)}::int[],
          ${rows.map((row) => row.step)}::text[],
          ${rows.map((row) => row.expectedResult)}::text[]
        ) AS v(id, step, expected)
        WHERE s.id = v.id
      `;
    }
  }
  return caseIds.length;
}

function asJsonText(document: unknown): string | null {
  return document === null || document === undefined
    ? null
    : JSON.stringify(document);
}

type TextReplacer = (content: unknown) => {
  document: unknown;
  changed: boolean;
};

/**
 * The search and replace of a steps edit, as a function of one step's
 * content: a Tiptap document, or the JSON text of one, which is how older
 * steps are stored. Only text nodes are searched. `changed` is false, and
 * the content handed back as it came, when nothing matched, when the
 * content is not a document, or when the search cannot run (an empty
 * pattern, a regular expression that does not compile).
 */
export function stepTextReplacer(options: {
  searchPattern?: string;
  replacePattern?: string;
  searchOptions?: { useRegex?: boolean; caseSensitive?: boolean };
}): TextReplacer {
  const searchPattern = options.searchPattern || "";
  const replacePattern = options.replacePattern || "";
  const useRegex = options.searchOptions?.useRegex || false;
  const caseSensitive = options.searchOptions?.caseSensitive || false;

  let replaceText: ((text: string) => string) | null = null;
  if (searchPattern !== "") {
    if (useRegex) {
      try {
        const regex = new RegExp(searchPattern, caseSensitive ? "g" : "gi");
        replaceText = (text) => text.replace(regex, replacePattern);
      } catch (error) {
        console.error("Error applying search/replace:", error);
      }
    } else {
      const needle = caseSensitive
        ? searchPattern
        : searchPattern.toLowerCase();
      replaceText = (text) => {
        const haystack = caseSensitive ? text : text.toLowerCase();
        let index = haystack.indexOf(needle);
        if (index === -1) return text;
        const parts: string[] = [];
        let lastIndex = 0;
        while (index !== -1) {
          parts.push(text.substring(lastIndex, index), replacePattern);
          lastIndex = index + needle.length;
          index = haystack.indexOf(needle, lastIndex);
        }
        parts.push(text.substring(lastIndex));
        return parts.join("");
      };
    }
  }

  return (content) => {
    const unchanged = { document: content, changed: false };
    if (!replaceText || content === null || content === undefined) {
      return unchanged;
    }
    let document: unknown = content;
    if (typeof content === "string") {
      try {
        document = JSON.parse(content);
      } catch {
        return unchanged;
      }
    }
    if (typeof document !== "object" || document === null) return unchanged;

    let changed = false;
    const run = replaceText;
    const transform = (node: any): any => {
      if (node === null || typeof node !== "object") return node;
      if (node.type === "text" && node.text) {
        const text = run(node.text);
        if (text === node.text) return node;
        changed = true;
        return { ...node, text };
      }
      if (Array.isArray(node.content)) {
        return { ...node, content: node.content.map(transform) };
      }
      return node;
    };
    const transformed = transform(document);
    return changed ? { document: transformed, changed } : unchanged;
  };
}
