import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  emitCasesUpdated: vi.fn(),
  createVersions: vi.fn(),
  reviewsEnabled: vi.fn(),
  assertBulkReviewGatePasses: vi.fn(),
  normalizeTextLong: vi.fn(),
}));

vi.mock("~/lib/webhooks/event-emitters/caseEvents", () => ({
  emitCasesUpdated: mocks.emitCasesUpdated,
}));
vi.mock("~/lib/services/testCaseVersionService", () => ({
  createTestCaseVersionsInTransaction: mocks.createVersions,
}));
vi.mock("~/lib/services/reviewFeatureFlag", () => ({
  isReviewFeatureSystemEnabled: mocks.reviewsEnabled,
}));
vi.mock("~/lib/services/reviewGate", () => ({
  assertBulkReviewGatePasses: mocks.assertBulkReviewGatePasses,
}));
vi.mock("~/lib/richTextColumns", () => ({
  normalizeTextLongFieldValueWrite: mocks.normalizeTextLong,
}));

import { ReviewGateError } from "~/lib/utils/errors";
import {
  applyBulkCaseEdit,
  BulkEditCasesNotFoundError,
  stepTextReplacer,
  type BulkCaseEdit,
} from "./bulkCaseEdit";

interface CaseRow {
  id: number;
  projectId: number;
  name: string;
  stateId: number;
  automated: boolean;
  estimate: number | null;
  currentVersion: number;
  createdAt: Date;
}

const caseRow = (id: number, overrides: Partial<CaseRow> = {}): CaseRow => ({
  id,
  projectId: 7,
  name: `Case ${id}`,
  stateId: 11,
  automated: false,
  estimate: null,
  currentVersion: 3,
  createdAt: new Date(Date.UTC(2026, 0, id)),
  ...overrides,
});

const doc = (...texts: string[]) => ({
  type: "doc",
  content: texts.map((text) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  })),
});

interface Statement {
  sql: string;
  values: unknown[];
}

/**
 * A transaction client that holds `cases` and answers the edit's reads and
 * writes of the case table from them. Every plain SQL statement is kept in
 * `statements`.
 */
function makeTx(cases: CaseRow[]) {
  const statements: Statement[] = [];
  const record = (strings: readonly string[], values: unknown[]) => {
    const statement = {
      sql: strings.join("?").replace(/\s+/g, " ").trim(),
      values,
    };
    statements.push(statement);
    return statement;
  };

  const tx = {
    $queryRaw: vi.fn(
      async (strings: readonly string[], ...values: unknown[]) => {
        const { sql } = record(strings, values);
        if (sql.startsWith('SELECT * FROM "RepositoryCases"')) {
          const ids = values[0] as number[];
          return cases
            .filter((row) => ids.includes(row.id))
            .sort((a, b) => a.id - b.id);
        }
        if (sql.startsWith('UPDATE "RepositoryCases"')) {
          const [name, stateId, automated, estimate, ids] = values as [
            string | null,
            number | null,
            boolean | null,
            number | null,
            number[],
          ];
          return cases
            .filter((row) => ids.includes(row.id))
            .map((row) => ({
              ...row,
              currentVersion: row.currentVersion + 1,
              name: name ?? row.name,
              stateId: stateId ?? row.stateId,
              automated: automated ?? row.automated,
              estimate: estimate ?? row.estimate,
            }));
        }
        throw new Error(`Unexpected query: ${sql}`);
      }
    ),
    $executeRaw: vi.fn(
      async (strings: readonly string[], ...values: unknown[]) => {
        record(strings, values);
        return 0;
      }
    ),
    projects: {
      findUnique: vi.fn(async () => ({
        reviewWorkflowEnabled: true,
        excludeNotStartedFromRuns: false,
      })),
    },
    workflows: {
      findMany: vi.fn(async () => [{ id: 11, order: 1 }]),
      findUnique: vi.fn(async () => ({ workflowType: "IN_PROGRESS" })),
    },
    reviewRequest: {
      updateMany: vi.fn(async ({ where }: any) => ({
        count: where.id.in.length,
      })),
    },
    testRunCases: { updateMany: vi.fn(async () => ({ count: 0 })) },
    caseFieldValues: {
      findMany: vi.fn(async () => [] as unknown[]),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      updateMany: vi.fn(async () => ({ count: 0 })),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
    steps: {
      findMany: vi.fn(async () => [] as unknown[]),
      updateMany: vi.fn(async () => ({ count: 0 })),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
  };
  return {
    tx,
    statements,
    statementsOn: (prefix: string) =>
      statements.filter((statement) => statement.sql.startsWith(prefix)),
  };
}

const editOf = (
  caseIds: number[],
  overrides: Partial<BulkCaseEdit> = {}
): BulkCaseEdit => ({
  projectId: 7,
  caseIds,
  updates: {},
  createVersions: true,
  userId: "editor-1",
  userAccess: "USER",
  ...overrides,
});

const apply = (tx: unknown, edit: BulkCaseEdit) =>
  applyBulkCaseEdit(tx as never, edit);

describe("applyBulkCaseEdit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.emitCasesUpdated.mockResolvedValue(0);
    mocks.createVersions.mockImplementation(
      async (_tx: unknown, ids: number[]) =>
        new Map(ids.map((id) => [id, id + 1000]))
    );
    mocks.reviewsEnabled.mockResolvedValue(true);
    mocks.assertBulkReviewGatePasses.mockResolvedValue(null);
    mocks.normalizeTextLong.mockResolvedValue(undefined);
  });

  describe("the case rows", () => {
    it("changes every case with one update, whatever the size of the selection", async () => {
      const cases = Array.from({ length: 5000 }, (_, i) => caseRow(i + 1));
      const { tx, statements, statementsOn } = makeTx(cases);

      const outcome = await apply(
        tx,
        editOf(
          cases.map((row) => row.id),
          { updates: { estimate: 120, automated: true } }
        )
      );

      const updates = statementsOn('UPDATE "RepositoryCases"');
      expect(updates).toHaveLength(1);
      expect(updates[0].sql).toContain(
        '"currentVersion" = "currentVersion" + 1'
      );
      expect(updates[0].values.slice(0, 4)).toEqual([null, null, true, 120]);
      expect(updates[0].values[4]).toHaveLength(5000);
      expect(statements).toHaveLength(2);
      expect(outcome.result.casesUpdated).toBe(5000);
      expect(outcome.caseIds).toHaveLength(5000);
    });

    it("leaves a field alone when the edit does not name it", async () => {
      const { tx, statementsOn } = makeTx([caseRow(1)]);

      await apply(tx, editOf([1], { updates: { automated: false } }));

      expect(
        statementsOn('UPDATE "RepositoryCases"')[0].values.slice(0, 4)
      ).toEqual([null, null, false, null]);
    });

    it("reads the cases of this project that are not deleted, and locks them", async () => {
      const { tx, statementsOn } = makeTx([caseRow(1)]);

      await apply(tx, editOf([1]));

      const [read] = statementsOn('SELECT * FROM "RepositoryCases"');
      expect(read.sql).toContain('"projectId" = ?');
      expect(read.sql).toContain('"isDeleted" = false');
      expect(read.sql).toContain("FOR UPDATE");
      expect(read.values).toEqual([[1], 7]);
    });

    it("refuses the whole edit when a named case is not a live case of the project", async () => {
      const { tx, statementsOn } = makeTx([caseRow(1)]);

      await expect(apply(tx, editOf([1, 2]))).rejects.toBeInstanceOf(
        BulkEditCasesNotFoundError
      );
      expect(statementsOn('UPDATE "RepositoryCases"')).toHaveLength(0);
      expect(mocks.emitCasesUpdated).not.toHaveBeenCalled();
    });

    it("refuses a case named twice", async () => {
      const { tx } = makeTx([caseRow(1)]);

      await expect(apply(tx, editOf([1, 1]))).rejects.toBeInstanceOf(
        BulkEditCasesNotFoundError
      );
    });

    it("writes nothing for an empty selection", async () => {
      const { tx, statements } = makeTx([]);

      const outcome = await apply(tx, editOf([]));

      expect(outcome).toEqual({
        result: {
          casesUpdated: 0,
          versionsCreated: 0,
          customFieldsUpdated: 0,
          stepsUpdated: 0,
        },
        caseIds: [],
        issueIds: [],
      });
      expect(statements).toHaveLength(1);
      expect(mocks.createVersions).not.toHaveBeenCalled();
    });

    it("reports each case's change with the row before and after it", async () => {
      const { tx } = makeTx([caseRow(1), caseRow(2, { estimate: 60 })]);

      await apply(tx, editOf([2, 1], { updates: { estimate: 120 } }));

      expect(mocks.emitCasesUpdated).toHaveBeenCalledTimes(1);
      const [pairs, client] = mocks.emitCasesUpdated.mock.calls[0];
      expect(client).toBe(tx);
      expect(
        pairs.map((pair: { before: CaseRow; after: CaseRow }) => [
          pair.before.id,
          pair.before.estimate,
          pair.after.estimate,
          pair.after.currentVersion,
        ])
      ).toEqual([
        [1, null, 120, 4],
        [2, 60, 120, 4],
      ]);
    });
  });

  describe("tag and issue links", () => {
    it("removes and adds tags for all cases with one statement each", async () => {
      const { tx, statementsOn } = makeTx([caseRow(1), caseRow(2)]);

      await apply(
        tx,
        editOf([1, 2], {
          updates: {
            tags: {
              connect: [{ id: 30 }, { id: 31 }],
              disconnect: [{ id: 40 }],
            },
          },
        })
      );

      const removed = statementsOn('DELETE FROM "RepositoryCaseTag"');
      const added = statementsOn('INSERT INTO "RepositoryCaseTag"');
      expect(removed).toHaveLength(1);
      expect(removed[0].values).toEqual([[1, 2], [40]]);
      expect(added).toHaveLength(1);
      expect(added[0].values).toEqual([
        [1, 2],
        [30, 31],
      ]);
      expect(added[0].sql).toContain("ON CONFLICT DO NOTHING");
    });

    it("removes and adds issue links, and names the issues to index again", async () => {
      const { tx, statementsOn } = makeTx([caseRow(1), caseRow(2)]);

      const outcome = await apply(
        tx,
        editOf([1, 2], {
          updates: {
            issues: {
              connect: [{ id: 5 }],
              disconnect: [{ id: 6 }, { id: 5 }],
            },
          },
        })
      );

      expect(
        statementsOn('DELETE FROM "RepositoryCaseIssue"')[0].values
      ).toEqual([
        [1, 2],
        [6, 5],
      ]);
      expect(
        statementsOn('INSERT INTO "RepositoryCaseIssue"')[0].values
      ).toEqual([[1, 2], [5]]);
      expect(outcome.issueIds.sort()).toEqual([5, 6]);
    });

    it("sends no link statement for an empty list", async () => {
      const { tx, statementsOn } = makeTx([caseRow(1)]);

      await apply(
        tx,
        editOf([1], { updates: { tags: { connect: [], disconnect: [] } } })
      );

      expect(statementsOn('DELETE FROM "RepositoryCaseTag"')).toHaveLength(0);
      expect(statementsOn('INSERT INTO "RepositoryCaseTag"')).toHaveLength(0);
    });
  });

  describe("the review gate on a state change", () => {
    const stateEdit = (ids: number[], overrides: Partial<BulkCaseEdit> = {}) =>
      editOf(ids, { updates: { state: 14 }, ...overrides });

    it("is not asked when the edit leaves the state alone", async () => {
      const { tx } = makeTx([caseRow(1)]);

      await apply(tx, editOf([1], { updates: { estimate: 5 } }));

      expect(mocks.reviewsEnabled).not.toHaveBeenCalled();
      expect(mocks.assertBulkReviewGatePasses).not.toHaveBeenCalled();
    });

    it("is not asked of an administrator", async () => {
      const { tx } = makeTx([caseRow(1)]);

      await apply(tx, stateEdit([1], { userAccess: "ADMIN" }));

      expect(mocks.reviewsEnabled).not.toHaveBeenCalled();
      expect(mocks.assertBulkReviewGatePasses).not.toHaveBeenCalled();
    });

    it("is not asked while reviews are switched off for the system", async () => {
      mocks.reviewsEnabled.mockResolvedValue(false);
      const { tx } = makeTx([caseRow(1)]);

      await apply(tx, stateEdit([1]));

      expect(mocks.assertBulkReviewGatePasses).not.toHaveBeenCalled();
    });

    it("is not asked while reviews are switched off for the project", async () => {
      const { tx } = makeTx([caseRow(1)]);
      tx.projects.findUnique.mockResolvedValue({
        reviewWorkflowEnabled: false,
        excludeNotStartedFromRuns: false,
      });

      await apply(tx, stateEdit([1]));

      expect(mocks.assertBulkReviewGatePasses).not.toHaveBeenCalled();
    });

    it("is asked once, with each case's place in the workflow", async () => {
      const { tx } = makeTx([
        caseRow(1, { stateId: 11 }),
        caseRow(2, { stateId: 12 }),
        caseRow(3, { stateId: 99 }),
      ]);
      tx.workflows.findMany.mockResolvedValue([
        { id: 11, order: 1 },
        { id: 12, order: 2 },
      ]);

      await apply(tx, stateEdit([1, 2, 3]));

      expect(mocks.assertBulkReviewGatePasses).toHaveBeenCalledTimes(1);
      expect(mocks.assertBulkReviewGatePasses).toHaveBeenCalledWith(
        tx,
        "CASE",
        [
          { id: 1, currentStateOrder: 1 },
          { id: 2, currentStateOrder: 2 },
          { id: 3, currentStateOrder: null },
        ],
        14,
        "USER"
      );
    });

    it("stops the edit before any write when a case lacks its approval", async () => {
      mocks.assertBulkReviewGatePasses.mockRejectedValue(
        new ReviewGateError("REVIEW_REQUIRED", "CASE", 2, 14, 12)
      );
      const { tx, statementsOn } = makeTx([caseRow(1), caseRow(2)]);

      await expect(apply(tx, stateEdit([1, 2]))).rejects.toBeInstanceOf(
        ReviewGateError
      );
      expect(statementsOn('UPDATE "RepositoryCases"')).toHaveLength(0);
    });

    it("spends every approval the change used, in one write", async () => {
      mocks.assertBulkReviewGatePasses.mockResolvedValue({
        approvedRequestIds: ["rr-1", "rr-2", "rr-3"],
      });
      const { tx } = makeTx([caseRow(1), caseRow(2)]);

      await apply(tx, stateEdit([1, 2]));

      expect(tx.reviewRequest.updateMany).toHaveBeenCalledTimes(1);
      expect(tx.reviewRequest.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["rr-1", "rr-2", "rr-3"] }, consumedAt: null },
        data: { consumedAt: expect.any(Date) },
      });
    });

    it("fails as a missing approval when another transition spent one first", async () => {
      mocks.assertBulkReviewGatePasses.mockResolvedValue({
        approvedRequestIds: ["rr-1", "rr-2"],
      });
      const { tx } = makeTx([caseRow(1), caseRow(2)]);
      tx.reviewRequest.updateMany.mockResolvedValue({ count: 1 });

      const failure = await apply(tx, stateEdit([1, 2])).catch((e) => e);

      expect(failure).toBeInstanceOf(ReviewGateError);
      expect(failure.code).toBe("REVIEW_REQUIRED");
      expect(failure.toStateId).toBe(14);
      expect(mocks.createVersions).not.toHaveBeenCalled();
    });
  });

  describe("cases that go back to a Not Started state", () => {
    const projectExcluding = (tx: ReturnType<typeof makeTx>["tx"]) =>
      tx.projects.findUnique.mockResolvedValue({
        reviewWorkflowEnabled: false,
        excludeNotStartedFromRuns: true,
      });

    it("lose their unexecuted entries in open runs, where the project asks for it", async () => {
      const { tx } = makeTx([
        caseRow(1, { stateId: 14 }),
        caseRow(2, { stateId: 11 }),
        caseRow(3, { stateId: 14 }),
      ]);
      projectExcluding(tx);
      tx.workflows.findUnique.mockResolvedValue({
        workflowType: "NOT_STARTED",
      });

      await apply(tx, editOf([1, 2, 3], { updates: { state: 11 } }));

      expect(tx.testRunCases.updateMany).toHaveBeenCalledTimes(1);
      expect(tx.testRunCases.updateMany).toHaveBeenCalledWith({
        where: {
          repositoryCaseId: { in: [1, 3] },
          isDeleted: false,
          testRun: { isCompleted: false },
          results: { none: {} },
        },
        data: { isDeleted: true },
      });
    });

    it("keep their run entries when the new state is not a Not Started one", async () => {
      const { tx } = makeTx([caseRow(1, { stateId: 14 })]);
      projectExcluding(tx);
      tx.workflows.findUnique.mockResolvedValue({ workflowType: "DONE" });

      await apply(tx, editOf([1], { updates: { state: 28 } }));

      expect(tx.testRunCases.updateMany).not.toHaveBeenCalled();
    });

    it("keep their run entries in a project that does not ask for it", async () => {
      const { tx } = makeTx([caseRow(1, { stateId: 14 })]);
      tx.workflows.findUnique.mockResolvedValue({
        workflowType: "NOT_STARTED",
      });

      await apply(tx, editOf([1], { updates: { state: 11 } }));

      expect(tx.testRunCases.updateMany).not.toHaveBeenCalled();
    });
  });

  describe("custom field values", () => {
    it("writes the value where a case has the field and adds it where it does not", async () => {
      const { tx } = makeTx([caseRow(1), caseRow(2), caseRow(3)]);
      tx.caseFieldValues.findMany.mockResolvedValue([
        { id: 501, testCaseId: 1, fieldId: 9 },
        { id: 503, testCaseId: 3, fieldId: 9 },
        { id: 504, testCaseId: 3, fieldId: 9 },
      ]);

      const outcome = await apply(
        tx,
        editOf([1, 2, 3], {
          customFieldUpdates: [{ fieldId: 9, value: 145, operation: "update" }],
        })
      );

      expect(tx.caseFieldValues.findMany).toHaveBeenCalledWith({
        where: { testCaseId: { in: [1, 2, 3] }, fieldId: { in: [9] } },
        select: { id: true, testCaseId: true, fieldId: true },
        orderBy: { id: "asc" },
      });
      expect(tx.caseFieldValues.updateMany).toHaveBeenCalledTimes(1);
      expect(tx.caseFieldValues.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [501, 503] } },
        data: { value: 145 },
      });
      expect(tx.caseFieldValues.createMany).toHaveBeenCalledTimes(1);
      expect(tx.caseFieldValues.createMany).toHaveBeenCalledWith({
        data: [{ testCaseId: 2, fieldId: 9, value: 145 }],
      });
      expect(outcome.result.customFieldsUpdated).toBe(3);
    });

    it("removes the value from the cases that have one, and counts only those", async () => {
      const { tx } = makeTx([caseRow(1), caseRow(2)]);
      tx.caseFieldValues.findMany.mockResolvedValue([
        { id: 501, testCaseId: 1, fieldId: 9 },
      ]);

      const outcome = await apply(
        tx,
        editOf([1, 2], {
          customFieldUpdates: [
            { fieldId: 9, value: null, operation: "delete" },
          ],
        })
      );

      expect(tx.caseFieldValues.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [501] } },
      });
      expect(tx.caseFieldValues.updateMany).not.toHaveBeenCalled();
      expect(tx.caseFieldValues.createMany).not.toHaveBeenCalled();
      expect(outcome.result.customFieldsUpdated).toBe(1);
    });

    it("adds a value to every case for a create", async () => {
      const { tx } = makeTx([caseRow(1), caseRow(2)]);
      tx.caseFieldValues.findMany.mockResolvedValue([
        { id: 501, testCaseId: 1, fieldId: 9 },
      ]);

      const outcome = await apply(
        tx,
        editOf([1, 2], {
          customFieldUpdates: [{ fieldId: 9, value: "x", operation: "create" }],
        })
      );

      expect(tx.caseFieldValues.updateMany).not.toHaveBeenCalled();
      expect(tx.caseFieldValues.createMany).toHaveBeenCalledWith({
        data: [
          { testCaseId: 1, fieldId: 9, value: "x" },
          { testCaseId: 2, fieldId: 9, value: "x" },
        ],
      });
      expect(outcome.result.customFieldsUpdated).toBe(2);
    });

    it("stores text sent for a Text Long field as a document, for updates and additions alike", async () => {
      mocks.normalizeTextLong.mockImplementation(
        async (_model: string, _operation: string, args: any) => {
          args.data.value = `doc(${args.data.value})`;
        }
      );
      const { tx } = makeTx([caseRow(1), caseRow(2)]);
      tx.caseFieldValues.findMany.mockResolvedValue([
        { id: 501, testCaseId: 1, fieldId: 15 },
      ]);

      await apply(
        tx,
        editOf([1, 2], {
          customFieldUpdates: [
            { fieldId: 15, value: "plain", operation: "update" },
          ],
        })
      );

      expect(mocks.normalizeTextLong).toHaveBeenCalledWith(
        "CaseFieldValues",
        "create",
        { data: { fieldId: 15, value: "doc(plain)" } },
        tx
      );
      expect(tx.caseFieldValues.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [501] } },
        data: { value: "doc(plain)" },
      });
      expect(tx.caseFieldValues.createMany).toHaveBeenCalledWith({
        data: [{ testCaseId: 2, fieldId: 15, value: "doc(plain)" }],
      });
    });
  });

  describe("steps", () => {
    it("replaces the steps of every case: the old ones go to the trash, the new ones are added together", async () => {
      const { tx } = makeTx([caseRow(1), caseRow(2)]);

      const outcome = await apply(
        tx,
        editOf([1, 2], {
          stepsUpdates: {
            operation: "replace",
            newSteps: [
              { step: doc("First"), expectedResult: doc("One"), order: 0 },
              { step: doc("Second"), order: 1 },
            ],
          },
        })
      );

      expect(tx.steps.updateMany).toHaveBeenCalledWith({
        where: { testCaseId: { in: [1, 2] }, isDeleted: false },
        data: { isDeleted: true },
      });
      expect(tx.steps.createMany).toHaveBeenCalledTimes(1);
      expect(tx.steps.createMany).toHaveBeenCalledWith({
        data: [1, 2].flatMap((testCaseId) => [
          {
            testCaseId,
            step: JSON.stringify(doc("First")),
            expectedResult: JSON.stringify(doc("One")),
            order: 0,
          },
          {
            testCaseId,
            step: JSON.stringify(doc("Second")),
            expectedResult: undefined,
            order: 1,
          },
        ]),
      });
      expect(outcome.result.stepsUpdated).toBe(2);
    });

    it("rewrites only the steps a search and replace changed, in one statement", async () => {
      const { tx, statementsOn } = makeTx([caseRow(1), caseRow(2)]);
      tx.steps.findMany.mockResolvedValue([
        { id: 71, step: doc("Click Save"), expectedResult: doc("Saved") },
        { id: 72, step: doc("Open the page"), expectedResult: null },
        {
          id: 73,
          step: JSON.stringify(doc("Wait")),
          expectedResult: JSON.stringify(doc("You can click now")),
        },
      ]);

      const outcome = await apply(
        tx,
        editOf([1, 2], {
          stepsUpdates: {
            operation: "search-replace",
            searchPattern: "click",
            replacePattern: "press",
          },
        })
      );

      expect(tx.steps.findMany).toHaveBeenCalledWith({
        where: { testCaseId: { in: [1, 2] }, isDeleted: false },
        select: { id: true, step: true, expectedResult: true },
      });
      const updates = statementsOn('UPDATE "Steps"');
      expect(updates).toHaveLength(1);
      const [ids, steps, expectedResults] = updates[0].values as [
        number[],
        string[],
        Array<string | null>,
      ];
      expect(ids).toEqual([71, 73]);
      // The half of step 73 that did not change goes back as it was stored.
      expect(steps.map((text) => JSON.parse(text))).toEqual([
        doc("press Save"),
        JSON.stringify(doc("Wait")),
      ]);
      expect(expectedResults.map((text) => JSON.parse(text!))).toEqual([
        doc("Saved"),
        doc("You can press now"),
      ]);
      expect(outcome.result.stepsUpdated).toBe(2);
    });

    it("sends no step update when nothing matched", async () => {
      const { tx, statementsOn } = makeTx([caseRow(1)]);
      tx.steps.findMany.mockResolvedValue([
        { id: 71, step: doc("Open"), expectedResult: null },
      ]);

      await apply(
        tx,
        editOf([1], {
          stepsUpdates: {
            operation: "search-replace",
            searchPattern: "click",
            replacePattern: "press",
          },
        })
      );

      expect(statementsOn('UPDATE "Steps"')).toHaveLength(0);
    });
  });

  describe("versions", () => {
    it("snapshots every case, with its field values, credited to the editor and dated now", async () => {
      const cases = [caseRow(1), caseRow(2)];
      const { tx } = makeTx(cases);

      const outcome = await apply(
        tx,
        editOf([1, 2], { updates: { estimate: 5 } })
      );

      expect(mocks.createVersions).toHaveBeenCalledTimes(1);
      const [client, ids, options] = mocks.createVersions.mock.calls[0];
      expect(client).toBe(tx);
      expect(ids).toEqual([1, 2]);
      // No date of its own: the writer dates the versions at the edit, not
      // at each case's creation.
      expect(options).toEqual({ creatorId: "editor-1", copyFieldValues: true });
      expect(outcome.result.versionsCreated).toBe(2);
    });

    it("comes after every other write, so it reads what the edit left behind", async () => {
      const order: string[] = [];
      const { tx } = makeTx([caseRow(1)]);
      tx.caseFieldValues.createMany.mockImplementation(async () => {
        order.push("field values");
        return { count: 1 };
      });
      tx.steps.createMany.mockImplementation(async () => {
        order.push("steps");
        return { count: 1 };
      });
      mocks.createVersions.mockImplementation(async () => {
        order.push("versions");
        return new Map([[1, 1001]]);
      });

      await apply(
        tx,
        editOf([1], {
          customFieldUpdates: [{ fieldId: 9, value: 1, operation: "update" }],
          stepsUpdates: {
            operation: "replace",
            newSteps: [{ step: doc("A"), order: 0 }],
          },
        })
      );

      expect(order).toEqual(["field values", "steps", "versions"]);
    });

    it("writes none when versions are switched off and the automated flag stays", async () => {
      const { tx } = makeTx([caseRow(1), caseRow(2)]);

      const outcome = await apply(
        tx,
        editOf([1, 2], { updates: { estimate: 5 }, createVersions: false })
      );

      expect(mocks.createVersions).not.toHaveBeenCalled();
      expect(outcome.result.versionsCreated).toBe(0);
    });

    it("still snapshots the cases whose automated flag flips when versions are switched off", async () => {
      const { tx } = makeTx([
        caseRow(1, { automated: false }),
        caseRow(2, { automated: true }),
        caseRow(3, { automated: false }),
      ]);

      const outcome = await apply(
        tx,
        editOf([1, 2, 3], {
          updates: { automated: true },
          createVersions: false,
        })
      );

      expect(mocks.createVersions.mock.calls[0][1]).toEqual([1, 3]);
      expect(outcome.result.versionsCreated).toBe(2);
    });
  });
});

describe("stepTextReplacer", () => {
  it("replaces every match in the text of a document, whatever its case", () => {
    const replace = stepTextReplacer({
      searchPattern: "click",
      replacePattern: "press",
    });

    expect(replace(doc("Click here, then click there"))).toEqual({
      document: doc("press here, then press there"),
      changed: true,
    });
  });

  it("keeps to the case of the pattern when asked to", () => {
    const replace = stepTextReplacer({
      searchPattern: "click",
      replacePattern: "press",
      searchOptions: { caseSensitive: true },
    });

    expect(replace(doc("Click, then click")).document).toEqual(
      doc("Click, then press")
    );
  });

  it("reads the pattern as a regular expression when asked to", () => {
    const replace = stepTextReplacer({
      searchPattern: "step (\\d+)",
      replacePattern: "stage $1",
      searchOptions: { useRegex: true },
    });

    expect(replace(doc("Step 1 and step 22")).document).toEqual(
      doc("stage 1 and stage 22")
    );
  });

  it("reads a step stored as JSON text, and hands back a document", () => {
    const replace = stepTextReplacer({
      searchPattern: "save",
      replacePattern: "store",
    });

    expect(replace(JSON.stringify(doc("Save it")))).toEqual({
      document: doc("store it"),
      changed: true,
    });
  });

  it("hands the content back untouched when nothing matches", () => {
    const replace = stepTextReplacer({
      searchPattern: "save",
      replacePattern: "store",
    });
    const stored = JSON.stringify(doc("Open it"));

    expect(replace(stored)).toEqual({ document: stored, changed: false });
  });

  it("leaves marks and other node attributes as they were", () => {
    const replace = stepTextReplacer({
      searchPattern: "a",
      replacePattern: "b",
    });
    const marked = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { textAlign: "left" },
          content: [{ type: "text", text: "a", marks: [{ type: "bold" }] }],
        },
      ],
    };

    expect(replace(marked).document).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { textAlign: "left" },
          content: [{ type: "text", text: "b", marks: [{ type: "bold" }] }],
        },
      ],
    });
  });

  it("changes nothing for an empty pattern", () => {
    const replace = stepTextReplacer({
      searchPattern: "",
      replacePattern: "x",
    });

    expect(replace(doc("Anything")).changed).toBe(false);
  });

  it("changes nothing for a regular expression that does not compile", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const replace = stepTextReplacer({
      searchPattern: "(",
      replacePattern: "x",
      searchOptions: { useRegex: true },
    });

    expect(replace(doc("(")).changed).toBe(false);
    logged.mockRestore();
  });

  it("changes nothing for content that is not a document", () => {
    const replace = stepTextReplacer({
      searchPattern: "a",
      replacePattern: "b",
    });

    expect(replace(null)).toEqual({ document: null, changed: false });
    expect(replace("a plain string")).toEqual({
      document: "a plain string",
      changed: false,
    });
  });
});
