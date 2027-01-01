import { beforeEach, describe, expect, it, vi } from "vitest";

// The plugin runs while the write holds its database connection, so it must
// never reach for another client. Loading either module fails the test.
vi.mock("~/lib/db", () => {
  throw new Error("writeGatePlugin must not load ~/lib/db");
});
vi.mock("~/lib/services/areaPermission", () => {
  throw new Error("writeGatePlugin must not ask the permission ladder");
});

import {
  ModelApiWriteRejectedError,
  runWithModelApiWriteGate,
  type ModelApiWriteGate,
} from "~/lib/modelApiWriteGate";
import {
  checkModelApiIssueLinks,
  checkModelApiValueDelete,
  checkModelApiWrite,
  updatedColumns,
  updateSetsId,
  writeGatePlugin,
} from "./writeGatePlugin";

type Row = Record<string, unknown>;

/** What the database holds, as the raw queries of the plugin see it. */
const data = {
  config: [] as Array<{ key: string; value: unknown }>,
  projects: [] as Array<{ id: number; reviewWorkflowEnabled: boolean }>,
  states: [] as Array<{
    id: number;
    order: number;
    scope: string;
    requiresReview: boolean;
    isDefault: boolean;
    projectIds: number[];
  }>,
  approvals: [] as Array<{ id: string; entityId: number; toStateId: number }>,
  resultWindows: [] as Array<{ id: number; seconds: number | null }>,
  results: [] as Array<{ id: number; executedAt: Date; isDeleted: boolean }>,
  /** When the run case of a result of an iteration last took its rows. */
  resultCopies: [] as Array<{
    id: number;
    removedAt: Date | null;
    takenAt: Date;
  }>,
  /** Ids the approval update returns as spent; null spends all it is given. */
  spendable: null as string[] | null,
  /** The rows the locking read finds, by table. */
  lockedRows: {} as Record<string, Row[]>,
  /** The columns of each table's unique indexes, as the catalog lists them. */
  keyColumns: {} as Record<string, string[]>,
  /** The restricted fields of each field table. */
  restrictedFields: {} as Record<
    string,
    Array<{
      id: number;
      displayName: string;
      defaultValue: string | null;
      type: string;
    }>
  >,
  /** The project of each session, session result and test run result. */
  owners: { Sessions: [], SessionResults: [], TestRunResults: [] } as Record<
    string,
    Array<{ id: number; projectId: number }>
  >,
  /** The issues that are kept as requirements. */
  requirementIds: [] as number[],
};
const queries: string[] = [];

const queryRaw = vi.fn(
  async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?").replace(/\s+/g, " ").trim();
    queries.push(sql);
    if (sql.includes("FROM pg_index")) {
      // The plugin remembers the answer per table, so this is not part of
      // what a test counts.
      queries.pop();
      const table = (values[0] as string).replace(/"/g, "");
      return (data.keyColumns[table] ?? ["id"]).map((name) => ({ name }));
    }
    if (sql.startsWith('SELECT "order" FROM "Workflows" WHERE scope')) {
      return data.states.filter(
        (state) => state.scope === values[0] && state.requiresReview
      );
    }
    if (sql.startsWith('SELECT key, value FROM "AppConfig"')) {
      return data.config.filter((row) =>
        (values[0] as string[]).includes(row.key)
      );
    }
    if (sql.startsWith('SELECT id, "reviewWorkflowEnabled" FROM "Projects"')) {
      return data.projects.filter((row) =>
        (values[0] as number[]).includes(row.id)
      );
    }
    if (sql.includes('JOIN "ProjectWorkflowAssignment"')) {
      const [projectId, scope] = values as [number, string];
      return data.states.filter(
        (state) => state.scope === scope && state.projectIds.includes(projectId)
      );
    }
    if (sql.startsWith('SELECT id, "order" FROM "Workflows" WHERE id = ANY')) {
      return data.states.filter((state) =>
        (values[0] as number[]).includes(state.id)
      );
    }
    if (sql.startsWith('SELECT id, "order" FROM "Workflows" WHERE scope')) {
      return data.states.filter(
        (state) => state.scope === values[0] && state.requiresReview
      );
    }
    if (sql.startsWith('SELECT id, "entityId", "toStateId" FROM')) {
      const [, entityIds, gateIds] = values as [string, number[], number[]];
      return data.approvals.filter(
        (row) =>
          entityIds.includes(row.entityId) && gateIds.includes(row.toStateId)
      );
    }
    if (sql.startsWith('UPDATE "ReviewRequest"')) {
      const ids = values[0] as string[];
      return (data.spendable ?? ids)
        .filter((id) => ids.includes(id))
        .map((id) => ({ id }));
    }
    if (sql.startsWith('UPDATE "TestRunResults" SET "executedAt" = now()')) {
      return (values[0] as number[]).map((id) => ({ id }));
    }
    if (
      sql.startsWith(
        'SELECT id, "executedAt", "isDeleted" FROM "TestRunResults"'
      )
    ) {
      return data.results.filter((row) =>
        (values[0] as number[]).includes(row.id)
      );
    }
    if (
      sql.startsWith('SELECT r.id, COALESCE(r."deletedAt", r."executedAt")')
    ) {
      return data.resultCopies.filter((row) =>
        (values[0] as number[]).includes(row.id)
      );
    }
    if (sql.startsWith('SELECT r.id, p."editResultsDurationSeconds"')) {
      return data.resultWindows.filter((row) =>
        (values[0] as number[]).includes(row.id)
      );
    }
    throw new Error(`unexpected query: ${sql}`);
  }
);
const queryRawUnsafe = vi.fn(async (sql: string, ids: number[]) => {
  queries.push(sql);
  const locking =
    /^SELECT \* FROM "(\w+)" WHERE id = ANY\(\$1::int\[\]\) ORDER BY id FOR (NO KEY )?UPDATE$/.exec(
      sql
    );
  if (locking) {
    return (data.lockedRows[locking[1]] ?? []).filter((row) =>
      ids.includes(row.id as number)
    );
  }
  const text = sql.replace(/\s+/g, " ").trim();
  const fields =
    /^SELECT f\.id, .* FROM "(\w+)" f LEFT JOIN "CaseFieldTypes"/.exec(text);
  if (fields) {
    return (data.restrictedFields[fields[1]] ?? []).filter((field) =>
      ids.includes(field.id)
    );
  }
  if (text.startsWith('SELECT id FROM "Issue" WHERE "isRequirement"')) {
    return data.requirementIds
      .filter((id) => ids.includes(id))
      .map((id) => ({ id }));
  }
  const owner =
    /^SELECT id, "projectId" FROM "(\w+)"/.exec(text) ??
    /^SELECT [rs]\.id, [st]\."projectId" FROM "(SessionResults|TestRunResults|TestRunStepResults)" [rs] JOIN/.exec(
      text
    );
  if (owner) {
    return (data.owners[owner[1]] ?? []).filter((row) => ids.includes(row.id));
  }
  throw new Error(`unexpected query: ${sql}`);
});
const tx = { $queryRaw: queryRaw, $queryRawUnsafe: queryRawUnsafe } as never;

function gateFor(
  access: string = "USER",
  mayCloseIn: string[] = []
): ModelApiWriteGate {
  return {
    actorUserId: "u1",
    actorAccess: access,
    canCloseByProject: new Map(mayCloseIn.map((key) => [key, true])),
    resolvedCreateStates: new Set(),
  };
}

const check = (
  gate: ModelApiWriteGate,
  model: string,
  action: string,
  after: Row[],
  before: Row[] = []
) => checkModelApiWrite({ gate, model, action, after, before, tx });

const state = (
  id: number,
  order: number,
  options: Partial<(typeof data.states)[number]> = {}
) => ({
  id,
  order,
  scope: "CASES",
  requiresReview: false,
  isDefault: false,
  projectIds: [10],
  ...options,
});

/** A frame whose user may fill in restricted fields in the listed projects. */
const fieldGate = (
  projects: Record<string, number[]> = {}
): ModelApiWriteGate => ({
  ...gateFor(),
  restrictedFieldProjects: new Map(
    Object.entries(projects).map(([area, ids]) => [area, new Set(ids)])
  ),
});
const RESTRICTED = {
  code: "RESTRICTED_FIELD",
  message: expect.stringContaining("is restricted"),
};
const sessionValue = (overrides: Row = {}): Row => ({
  id: 1,
  fieldId: 7,
  value: "high",
  sessionResultsId: 40,
  testRunResultsId: null,
  ...overrides,
});

describe("writeGatePlugin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queries.length = 0;
    data.config = [{ key: "review_feature_enabled", value: true }];
    data.restrictedFields = {
      ResultFields: [
        {
          id: 7,
          displayName: "Severity",
          defaultValue: "low",
          type: "Text String",
        },
      ],
      CaseFields: [
        {
          id: 8,
          displayName: "Charter owner",
          defaultValue: null,
          type: "Text String",
        },
      ],
    };
    data.owners = {
      Sessions: [{ id: 30, projectId: 10 }],
      SessionResults: [{ id: 40, projectId: 10 }],
      TestRunResults: [{ id: 50, projectId: 11 }],
      TestRunStepResults: [{ id: 60, projectId: 11 }],
      TestRuns: [{ id: 70, projectId: 11 }],
      RepositoryCases: [{ id: 80, projectId: 10 }],
      Milestones: [{ id: 90, projectId: 10 }],
      FailureSignature: [{ id: 95, projectId: 10 }],
    };
    data.requirementIds = [500];
    data.projects = [{ id: 10, reviewWorkflowEnabled: true }];
    data.states = [
      state(1, 1, { isDefault: true }),
      state(2, 2, { requiresReview: true }),
      state(3, 3),
    ];
    data.approvals = [];
    data.resultWindows = [];
    data.results = [];
    data.resultCopies = [];
    data.spendable = null;
    data.lockedRows = {};
    data.keyColumns = {
      RepositoryCases: ["id", "projectId", "name", "className", "source"],
    };
  });

  describe("completing a run or a session", () => {
    const open = { id: 5, projectId: 10, isCompleted: false, stateId: 1 };
    const done = { ...open, isCompleted: true };

    it("refuses a flip in a project the route resolved no right to close for, naming the rows", async () => {
      const gate = gateFor("USER", ["TestRuns:11"]);

      await expect(
        check(
          gate,
          "TestRuns",
          "update",
          [done, { ...done, id: 6 }],
          [open, { ...open, id: 6 }]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({
        code: "COMPLETE_NOT_PERMITTED",
        entityType: "RUN",
        entityIds: [5, 6],
      });
      expect(queryRaw).not.toHaveBeenCalled();
    });

    it("holds a milestone's completed flag to Complete on Milestones, reopening included", async () => {
      // No right to close milestones in project 10.
      const refused = gateFor("USER", ["TestRuns:10", "Sessions:10"]);
      await expect(
        check(refused, "Milestones", "update", [open], [done])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(refused.rejection).toEqual({
        code: "COMPLETE_NOT_PERMITTED",
        entityType: "MILESTONE",
        entityIds: [5],
      });

      // With it, a milestone may be reopened, unlike a run.
      const allowed = gateFor("USER", ["Milestones:10"]);
      await expect(
        check(allowed, "Milestones", "update", [open], [done])
      ).resolves.toBeUndefined();
      await expect(
        check(allowed, "Milestones", "update", [done], [open])
      ).resolves.toBeUndefined();
    });

    it("refuses when the route's answer for the project is no", async () => {
      const gate = gateFor();
      gate.canCloseByProject.set("Sessions:10", false);

      await expect(
        check(gate, "Sessions", "update", [done], [open])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection?.code).toBe("COMPLETE_NOT_PERMITTED");
    });

    it("lets the flip through where the route found the right to close", async () => {
      const gate = gateFor("USER", ["Sessions:10"]);
      await check(gate, "Sessions", "update", [done], [open]);
      expect(gate.rejection).toBeUndefined();
    });

    it("keeps the answers of the two areas apart", async () => {
      await expect(
        check(
          gateFor("USER", ["Sessions:10"]),
          "TestRuns",
          "update",
          [done],
          [open]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("asks nothing when the flag did not change", async () => {
      const gate = gateFor();
      await check(gate, "Sessions", "update", [open], [open]);
      expect(gate.rejection).toBeUndefined();
    });

    it("treats a record created already completed as a flip, and an open one as none", async () => {
      data.config = [];
      await check(gateFor(), "TestRuns", "create", [open]);
      await expect(
        check(gateFor(), "TestRuns", "create", [done])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      await check(gateFor("USER", ["TestRuns:10"]), "TestRuns", "create", [
        done,
      ]);
    });

    it("counts a row with no before-image as flipped", async () => {
      await expect(
        check(gateFor(), "Sessions", "update", [open])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("lets a system administrator complete without an answer from the route", async () => {
      const gate = gateFor("ADMIN");
      await check(gate, "TestRuns", "update", [done], [open]);
      await check(gate, "Sessions", "update", [open], [done]);
      expect(gate.rejection).toBeUndefined();
    });

    it("lets nobody reopen a completed run", async () => {
      for (const gate of [gateFor("ADMIN"), gateFor("USER", ["TestRuns:10"])]) {
        await expect(
          check(gate, "TestRuns", "update", [open], [done])
        ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
        expect(gate.rejection).toEqual({
          code: "COMPLETE_NOT_PERMITTED",
          entityType: "RUN",
          entityIds: [5],
        });
      }
    });

    it("lets a session be reopened by a user who can close", async () => {
      const gate = gateFor("USER", ["Sessions:10"]);
      await check(gate, "Sessions", "update", [open], [done]);
      expect(gate.rejection).toBeUndefined();
    });
  });

  describe("a workflow state change", () => {
    const before = [{ id: 5, projectId: 10, stateId: 1 }];
    const toGated = [{ id: 5, projectId: 10, stateId: 2 }];
    const pastGate = [{ id: 5, projectId: 10, stateId: 3 }];

    it("reads nothing when no state changed", async () => {
      await check(gateFor(), "RepositoryCases", "update", before, before);
      expect(queryRaw).not.toHaveBeenCalled();
    });

    it("is not checked while the review feature is off", async () => {
      data.config = [];
      await check(gateFor(), "RepositoryCases", "update", toGated, before);
      expect(queryRaw).toHaveBeenCalledTimes(1);
    });

    it("is not checked in a project with reviews switched off", async () => {
      data.projects = [{ id: 10, reviewWorkflowEnabled: false }];
      const gate = gateFor();
      await check(gate, "RepositoryCases", "update", toGated, before);
      expect(gate.rejection).toBeUndefined();
    });

    it("is refused into a state that needs a review, without an approval", async () => {
      const gate = gateFor();

      await expect(
        check(gate, "RepositoryCases", "update", toGated, before)
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({
        code: "REVIEW_REQUIRED",
        entityType: "CASE",
        entityId: 5,
        toStateId: 2,
      });
      expect(queries.some((sql) => sql.startsWith("UPDATE"))).toBe(false);
    });

    it("is refused past a state that needs a review as well", async () => {
      await expect(
        check(gateFor(), "RepositoryCases", "update", pastGate, before)
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("is judged from the state the row had before the write", async () => {
      const gate = gateFor();
      await check(gate, "RepositoryCases", "update", before, pastGate);
      await check(gate, "RepositoryCases", "update", pastGate, toGated);
      expect(gate.rejection).toBeUndefined();
    });

    it("counts a row with no before-image as coming from before every state", async () => {
      await expect(
        check(gateFor(), "RepositoryCases", "update", pastGate)
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("spends the approval through the transaction it runs in", async () => {
      data.approvals = [{ id: "r1", entityId: 5, toStateId: 2 }];
      const gate = gateFor();

      await check(gate, "RepositoryCases", "update", toGated, before);

      const update = queryRaw.mock.calls.find((call) =>
        (call[0] as unknown as string[]).join("?").includes("UPDATE")
      );
      expect(update?.slice(1)).toEqual([["r1"]]);
      expect(gate.rejection).toBeUndefined();
    });

    it("is refused when another request spent the approval first", async () => {
      data.approvals = [{ id: "r1", entityId: 5, toStateId: 2 }];
      data.spendable = [];
      const gate = gateFor();

      await expect(
        check(gate, "RepositoryCases", "update", toGated, before)
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection?.code).toBe("REVIEW_REQUIRED");
    });

    it("does not take an approval given to another record", async () => {
      data.approvals = [{ id: "r1", entityId: 6, toStateId: 2 }];
      await expect(
        check(gateFor(), "RepositoryCases", "update", toGated, before)
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("uses the gates of the record's own kind", async () => {
      data.states = [
        state(1, 1, { scope: "RUNS", isDefault: true }),
        state(2, 2, { scope: "RUNS" }),
        state(9, 2, { scope: "CASES", requiresReview: true }),
      ];
      const gate = gateFor();
      await check(gate, "TestRuns", "update", toGated, before);
      expect(gate.rejection).toBeUndefined();
    });

    it("is left alone for a system administrator", async () => {
      await check(
        gateFor("ADMIN"),
        "RepositoryCases",
        "update",
        toGated,
        before
      );
      expect(queryRaw).not.toHaveBeenCalled();
    });
  });

  describe("a record created in a workflow state", () => {
    const created = (stateId: number) => [{ id: 9, projectId: 10, stateId }];

    it("is refused in a state that needs a review", async () => {
      const gate = gateFor();
      await expect(
        check(gate, "RepositoryCases", "create", created(2))
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({
        code: "REVIEW_REQUIRED",
        entityType: "CASE",
        entityId: 9,
        toStateId: 2,
      });
    });

    it("is refused in a state the project does not use, wherever that state sits", async () => {
      data.states.push(state(7, 99, { projectIds: [] }));
      await expect(
        check(gateFor(), "RepositoryCases", "create", created(7))
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("is refused in or past a state that needs a review and that the project does not use", async () => {
      data.states = [
        state(1, 1, { isDefault: true }),
        state(2, 2, { requiresReview: true, projectIds: [99] }),
        state(3, 3),
      ];
      for (const stateId of [2, 3]) {
        const gate = gateFor();
        await expect(
          check(gate, "RepositoryCases", "create", [
            { id: 7, projectId: 10, stateId },
          ])
        ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
        expect(gate.rejection?.code).toBe("REVIEW_REQUIRED");
      }

      const before = gateFor();
      await check(before, "RepositoryCases", "create", [
        { id: 7, projectId: 10, stateId: 1 },
      ]);
      expect(before.rejection).toBeUndefined();
    });

    it("is allowed in a state before the first one that needs a review", async () => {
      const gate = gateFor();
      await check(gate, "RepositoryCases", "create", created(1));
      expect(gate.rejection).toBeUndefined();
    });

    it("is allowed anywhere while the review feature or the project's reviews are off", async () => {
      data.config = [];
      await check(gateFor(), "RepositoryCases", "create", created(2));
      data.config = [{ key: "review_feature_enabled", value: true }];
      data.projects = [{ id: 10, reviewWorkflowEnabled: false }];
      await check(gateFor(), "RepositoryCases", "create", created(2));
    });

    it("is not looked up again when the route already resolved it", async () => {
      const gate = gateFor();
      gate.resolvedCreateStates.add("CASES:10:2");
      await check(gate, "RepositoryCases", "create", created(2));
      expect(queryRaw).not.toHaveBeenCalled();
    });
  });

  describe("a change to a recorded result", () => {
    const hour = 60 * 60 * 1000;
    const old = {
      id: 3,
      statusId: 1,
      elapsed: null,
      notes: { a: 1 },
      executedAt: new Date(Date.now() - 48 * hour),
      isDeleted: false,
      deletedAt: null,
      deletedById: null,
    };
    const edited = { ...old, elapsed: 5 };

    beforeEach(() => {
      data.config = [{ key: "edit_results_duration", value: 3600 }];
      data.resultWindows = [{ id: 3, seconds: null }];
    });

    it("is refused for a soft delete once the window has closed", async () => {
      const gate = gateFor();
      await expect(
        check(
          gate,
          "TestRunResults",
          "update",
          [
            {
              ...old,
              notes: { a: 1 },
              executedAt: new Date(old.executedAt),
              isDeleted: true,
              deletedAt: new Date(),
              deletedById: "u1",
            },
          ],
          [old]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
    });

    it("lets a soft delete through while the window is open", async () => {
      const fresh = { ...old, executedAt: new Date(Date.now() - 60_000) };
      const gate = gateFor();
      await check(
        gate,
        "TestRunResults",
        "update",
        [{ ...fresh, isDeleted: true, deletedAt: new Date() }],
        [fresh]
      );
      expect(gate.rejection).toBeUndefined();
    });

    describe("that brings it back", () => {
      const removedAt = new Date(Date.now() - 30 * 60_000);
      const removed = {
        ...old,
        executedAt: new Date(Date.now() - 45 * 60_000),
        isDeleted: true,
        deletedAt: removedAt,
        deletedById: "u1",
      };
      const restored = {
        ...removed,
        isDeleted: false,
        deletedAt: null,
        deletedById: null,
      };
      const rowsTaken = (afterRemovalMs: number) => [
        {
          id: 3,
          removedAt: null,
          takenAt: new Date(removedAt.getTime() + afterRemovalMs),
        },
      ];

      it.each([["USER"], ["ADMIN"]])(
        "is refused for a %s once the run case took its rows again after the result was removed",
        async (access) => {
          data.resultCopies = rowsTaken(1000);
          const gate = gateFor(access);

          await expect(
            check(gate, "TestRunResults", "update", [restored], [removed])
          ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
          expect(gate.rejection).toMatchObject({
            code: "RESULT_OF_EARLIER_ROWS",
          });
        }
      );

      it("goes through while the run case has the rows the result was recorded on", async () => {
        data.resultCopies = rowsTaken(-1000);
        const gate = gateFor();

        await check(gate, "TestRunResults", "update", [restored], [removed]);

        expect(gate.rejection).toBeUndefined();
      });
    });

    it("leaves alone a result that a delete statement did not change", async () => {
      const deleted = { ...old, isDeleted: true, deletedAt: new Date(0) };
      await check(gateFor(), "TestRunResults", "update", [deleted], [deleted]);
      expect(queryRaw).not.toHaveBeenCalled();
    });

    it("is refused once the window has closed", async () => {
      const gate = gateFor();
      await expect(
        check(gate, "TestRunResults", "update", [edited], [old])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
    });

    it("is refused for a soft delete that changes something else too", async () => {
      await expect(
        check(
          gateFor(),
          "TestRunResults",
          "update",
          [{ ...old, isDeleted: true, statusId: 2 }],
          [old]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("is allowed while the window is open", async () => {
      const fresh = { ...old, executedAt: new Date(Date.now() - 60_000) };
      const gate = gateFor();
      await check(
        gate,
        "TestRunResults",
        "update",
        [{ ...fresh, elapsed: 5 }],
        [fresh]
      );
      expect(gate.rejection).toBeUndefined();
    });

    it("measures the window from when the result was recorded before the write", async () => {
      await expect(
        check(
          gateFor(),
          "TestRunResults",
          "update",
          [{ ...edited, executedAt: new Date() }],
          [old]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("follows the project's shorter window", async () => {
      const recent = { ...old, executedAt: new Date(Date.now() - 600_000) };
      data.resultWindows = [{ id: 3, seconds: 60 }];
      await expect(
        check(
          gateFor(),
          "TestRunResults",
          "update",
          [{ ...recent, elapsed: 5 }],
          [recent]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("is allowed at any age when neither the system nor the project sets a window", async () => {
      data.config = [];
      const gate = gateFor();
      await check(gate, "TestRunResults", "update", [edited], [old]);
      expect(gate.rejection).toBeUndefined();
    });

    it("is refused for a row with no before-image when a window applies", async () => {
      await expect(
        check(gateFor(), "TestRunResults", "update", [old])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("is not checked for a system administrator, nor on create", async () => {
      await check(
        gateFor("ADMIN"),
        "TestRunResults",
        "update",
        [edited],
        [old]
      );
      await check(gateFor(), "TestRunResults", "create", [old]);
      expect(queryRaw).not.toHaveBeenCalled();
    });

    it("gives a result recorded as in the future the current time when it is created", async () => {
      const soon = new Date(Date.now() + 30_000);
      const nextYear = new Date(Date.now() + 365 * 86_400_000);
      await check(gateFor(), "TestRunResults", "create", [
        { id: 3, executedAt: new Date() },
        { id: 4, executedAt: soon },
        { id: 5, executedAt: nextYear },
        { id: 6, executedAt: nextYear.toISOString() },
      ]);

      expect(queries).toEqual([
        'UPDATE "TestRunResults" SET "executedAt" = now() WHERE id = ANY(?::int[]) AND "executedAt" > now() RETURNING id',
      ]);
      expect(queryRaw.mock.calls[0].slice(1)).toEqual([[5, 6]]);
    });

    it("leaves the recorded time of a system administrator's new result as given", async () => {
      await check(gateFor("ADMIN"), "TestRunResults", "create", [
        { id: 5, executedAt: new Date(Date.now() + 365 * 86_400_000) },
      ]);
      expect(queryRaw).not.toHaveBeenCalled();
    });
  });

  describe("a step result", () => {
    const hour = 60 * 60 * 1000;
    const step = {
      id: 7,
      testRunResultId: 3,
      statusId: 1,
      notes: null,
      isDeleted: false,
      deletedAt: null,
      deletedById: null,
    };
    const oldResult = (options: { isDeleted?: boolean } = {}) => ({
      id: 3,
      executedAt: new Date(Date.now() - 48 * hour),
      isDeleted: options.isDeleted ?? false,
    });

    beforeEach(() => {
      data.config = [{ key: "edit_results_duration", value: 3600 }];
      data.resultWindows = [
        { id: 3, seconds: null },
        { id: 4, seconds: null },
      ];
      data.results = [oldResult()];
    });

    it("is refused for an update once its result's window has closed", async () => {
      const gate = gateFor();
      await expect(
        check(
          gate,
          "TestRunStepResults",
          "update",
          [{ ...step, statusId: 2 }],
          [step]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
    });

    it("is refused when created under a result whose window has closed", async () => {
      const gate = gateFor();
      await expect(
        check(gate, "TestRunStepResults", "create", [step])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
    });

    it("is allowed while its result's window is open", async () => {
      data.results = [
        { ...oldResult(), executedAt: new Date(Date.now() - 60_000) },
      ];
      const gate = gateFor();
      await check(
        gate,
        "TestRunStepResults",
        "update",
        [{ ...step, statusId: 2 }],
        [step]
      );
      await check(gate, "TestRunStepResults", "create", [step]);
      expect(gate.rejection).toBeUndefined();
    });

    it("is part of recording when its result was created in the same request, even with editing off", async () => {
      data.config = [{ key: "edit_results_duration", value: 0 }];
      const gate = gateFor();
      await check(gate, "TestRunResults", "create", [
        { id: 3, executedAt: new Date() },
      ]);
      await check(gate, "TestRunStepResults", "create", [step]);
      expect(gate.rejection).toBeUndefined();
      await expect(
        check(gateFor(), "TestRunStepResults", "create", [step])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("may still be deleted with its result after the result was deleted", async () => {
      data.results = [oldResult({ isDeleted: true })];
      const gate = gateFor();
      await check(
        gate,
        "TestRunStepResults",
        "update",
        [
          {
            ...step,
            isDeleted: true,
            deletedAt: new Date(),
            deletedById: "u1",
          },
        ],
        [step]
      );
      expect(gate.rejection).toBeUndefined();
    });

    it("is refused for a delete while its result stands, or for a delete that changes more", async () => {
      await expect(
        check(
          gateFor(),
          "TestRunStepResults",
          "update",
          [{ ...step, isDeleted: true }],
          [step]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);

      data.results = [oldResult({ isDeleted: true })];
      await expect(
        check(
          gateFor(),
          "TestRunStepResults",
          "update",
          [{ ...step, isDeleted: true, statusId: 2 }],
          [step]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      await expect(
        check(
          gateFor(),
          "TestRunStepResults",
          "update",
          [{ ...step, isDeleted: false }],
          [{ ...step, isDeleted: true }]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("checks the result it leaves as well as the one it moves to", async () => {
      data.results = [
        oldResult(),
        { id: 4, executedAt: new Date(), isDeleted: false },
      ];
      await expect(
        check(
          gateFor(),
          "TestRunStepResults",
          "update",
          [{ ...step, testRunResultId: 4 }],
          [step]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("is allowed at any age when no window applies", async () => {
      data.config = [];
      const gate = gateFor();
      await check(
        gate,
        "TestRunStepResults",
        "update",
        [{ ...step, statusId: 2 }],
        [step]
      );
      await check(gate, "TestRunStepResults", "create", [step]);
      expect(gate.rejection).toBeUndefined();
    });

    it("reads nothing for a row the statement did not change, nor for a system administrator", async () => {
      await check(gateFor(), "TestRunStepResults", "update", [step], [step]);
      await check(
        gateFor("ADMIN"),
        "TestRunStepResults",
        "update",
        [{ ...step, statusId: 2 }],
        [step]
      );
      await check(gateFor("ADMIN"), "TestRunStepResults", "create", [step]);
      expect(queryRaw).not.toHaveBeenCalled();
    });
  });

  describe("a statement that does not set the checked column", () => {
    const run = { id: 5, projectId: 10, isCompleted: false, stateId: 2 };

    it("cannot have completed, reopened or moved a row, even one with no before-image", async () => {
      const gate = gateFor();
      await checkModelApiWrite({
        gate,
        model: "TestRuns",
        action: "update",
        after: [run],
        before: [],
        setColumns: new Set(["name", "milestoneId"]),
        tx,
      });

      expect(gate.rejection).toBeUndefined();
      expect(queryRaw).not.toHaveBeenCalled();
    });

    it("is still checked for the columns it does set", async () => {
      const gate = gateFor();
      await expect(
        checkModelApiWrite({
          gate,
          model: "TestRuns",
          action: "update",
          after: [{ ...run, isCompleted: true }],
          before: [run],
          setColumns: new Set(["isCompleted"]),
          tx,
        })
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection?.code).toBe("COMPLETE_NOT_PERMITTED");
    });

    it("checks a statement that sets only the soft-delete columns like any other", async () => {
      data.config = [{ key: "edit_results_duration", value: 60 }];
      const gate = gateFor();
      await expect(
        checkModelApiWrite({
          gate,
          model: "TestRunResults",
          action: "update",
          after: [{ id: 3, isDeleted: true, elapsed: 4 }],
          before: [],
          setColumns: new Set(["isDeleted"]),
          tx,
        })
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
    });

    it("is checked as an edit when it restores a deleted result", async () => {
      data.config = [{ key: "edit_results_duration", value: 60 }];
      const deleted = {
        id: 3,
        isDeleted: true,
        executedAt: new Date(Date.now() - 86_400_000),
      };
      await expect(
        checkModelApiWrite({
          gate: gateFor(),
          model: "TestRunResults",
          action: "update",
          after: [{ ...deleted, isDeleted: false }],
          before: [deleted],
          setColumns: new Set(["isDeleted"]),
          tx,
        })
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });
  });

  it("checks nothing for a delete or for a model it does not cover", async () => {
    await check(gateFor(), "TestRuns", "delete", [], [{ id: 5 }]);
    await check(
      gateFor(),
      "Tags",
      "update",
      [{ id: 1, name: "b" }],
      [{ id: 1, name: "a" }]
    );
    expect(queryRaw).not.toHaveBeenCalled();
  });

  describe("an update that sets the record's id", () => {
    const column = (name: string) => ({
      kind: "ColumnUpdateNode",
      column: { kind: "ColumnNode", column: { kind: "IdentifierNode", name } },
    });

    it("is recognised from the statement, whatever else it sets", () => {
      expect(
        updateSetsId({
          kind: "UpdateQueryNode",
          updates: [column("name"), column("id")],
        })
      ).toBe(true);
      expect(
        updateSetsId({
          kind: "UpdateQueryNode",
          updates: [
            {
              kind: "ColumnUpdateNode",
              column: { kind: "ReferenceNode", column: column("id").column },
            },
          ],
        })
      ).toBe(true);
    });

    it("is not seen in an update of other columns, an insert or a delete", () => {
      expect(
        updateSetsId({
          kind: "UpdateQueryNode",
          updates: [column("name"), column("stateId")],
        })
      ).toBe(false);
      expect(updateSetsId({ kind: "InsertQueryNode" })).toBe(false);
      expect(updateSetsId({ kind: "DeleteQueryNode" })).toBe(false);
    });

    it("comes with the list of every column the statement sets", () => {
      expect(
        updatedColumns({
          kind: "UpdateQueryNode",
          updates: [column("name"), column("stateId")],
        })
      ).toEqual(new Set(["name", "stateId"]));
      expect(updatedColumns({ kind: "InsertQueryNode" })).toBeNull();
      expect(
        updatedColumns({
          kind: "UpdateQueryNode",
          updates: [{ kind: "ColumnUpdateNode", column: { kind: "RawNode" } }],
        })
      ).toBeNull();
    });

    it("is assumed when the statement's columns cannot be read", () => {
      expect(updateSetsId({ kind: "UpdateQueryNode" })).toBe(true);
      expect(
        updateSetsId({
          kind: "UpdateQueryNode",
          updates: [{ kind: "ColumnUpdateNode", column: { kind: "RawNode" } }],
        })
      ).toBe(true);
    });
  });

  describe("the hooks", () => {
    const hooks = (
      writeGatePlugin as unknown as {
        onEntityMutation: {
          $all: {
            runAfterMutationWithinTransaction: boolean;
            beforeEntityMutation: (
              args: Record<string, unknown>
            ) => Promise<void>;
            afterEntityMutation: (
              args: Record<string, unknown>
            ) => Promise<void>;
          };
        };
      }
    ).onEntityMutation.$all;
    const updateOf = (...names: string[]) => ({
      kind: "UpdateQueryNode",
      updates: names.map((name) => ({
        kind: "ColumnUpdateNode",
        column: { kind: "ColumnNode", column: { name } },
      })),
    });
    /** An update that assigns plain values, as `data: { ... }` builds it. */
    const updateTo = (values: Record<string, unknown>) => ({
      kind: "UpdateQueryNode",
      updates: Object.entries(values).map(([name, value]) => ({
        kind: "ColumnUpdateNode",
        column: { kind: "ColumnNode", column: { name } },
        value: { kind: "ValueNode", value },
      })),
    });
    const open = { id: 5, projectId: 10, isCompleted: false, stateId: 1 };
    const done = { ...open, isCompleted: true };
    const lockOf = (table: string, strength: string) =>
      `SELECT * FROM "${table}" WHERE id = ANY($1::int[]) ORDER BY id ${strength}`;
    const LOCK_RUNS = lockOf("TestRuns", "FOR NO KEY UPDATE");

    /** One update statement, as the ORM runs the two hooks around it. */
    async function runUpdate(options: {
      model: string;
      queryNode: unknown;
      matched: Row[];
      after: Row[];
    }) {
      const queryId = { statement: 1 };
      const loadBefore = vi.fn(async () => options.matched);
      const loadAfter = vi.fn(async () => options.after);
      await hooks.beforeEntityMutation({
        model: options.model,
        action: "update",
        client: tx,
        queryId,
        queryNode: options.queryNode,
        loadBeforeMutationEntities: loadBefore,
      });
      await hooks.afterEntityMutation({
        model: options.model,
        action: "update",
        client: tx,
        queryId,
        queryNode: options.queryNode,
        loadAfterMutationEntities: loadAfter,
        beforeMutationEntities: options.matched,
      });
      return { loadBefore, loadAfter };
    }

    it("run inside the write's transaction", () => {
      expect(hooks.runAfterMutationWithinTransaction).toBe(true);
    });

    it("do nothing outside the model API frame", async () => {
      const loadBefore = vi.fn();
      const loadAfter = vi.fn();
      await hooks.beforeEntityMutation({
        model: "TestRuns",
        action: "update",
        client: tx,
        queryId: 1,
        queryNode: updateOf("id"),
        loadBeforeMutationEntities: loadBefore,
      });
      await hooks.afterEntityMutation({
        model: "TestRuns",
        action: "update",
        client: tx,
        queryId: 1,
        queryNode: updateOf("id"),
        loadAfterMutationEntities: loadAfter,
        beforeMutationEntities: [],
      });

      expect(loadBefore).not.toHaveBeenCalled();
      expect(loadAfter).not.toHaveBeenCalled();
      expect(queryRaw).not.toHaveBeenCalled();
    });

    it("lock the rows an update is about to change, and nothing for a create or another model", async () => {
      const loadBefore = vi.fn(async () => [{ id: 3 }, { id: 4 }]);
      await runWithModelApiWriteGate(gateFor(), async () => {
        await hooks.beforeEntityMutation({
          model: "TestRunResults",
          action: "update",
          client: tx,
          queryId: 1,
          queryNode: updateOf("elapsed"),
          loadBeforeMutationEntities: loadBefore,
        });
        await hooks.beforeEntityMutation({
          model: "TestRunResults",
          action: "create",
          client: tx,
          queryId: 2,
          queryNode: { kind: "InsertQueryNode" },
          loadBeforeMutationEntities: loadBefore,
        });
        await hooks.beforeEntityMutation({
          model: "Tags",
          action: "update",
          client: tx,
          queryId: 3,
          queryNode: updateOf("id"),
          loadBeforeMutationEntities: loadBefore,
        });
      });

      expect(loadBefore).toHaveBeenCalledTimes(1);
      expect(queries).toEqual([lockOf("TestRunResults", "FOR NO KEY UPDATE")]);
      expect(queryRawUnsafe.mock.calls[0].slice(1)).toEqual([[3, 4]]);
    });

    it("refuse, before the write, an update that sets a record's id to anything but a plain value", async () => {
      const loadBefore = vi.fn();
      const gate = gateFor("ADMIN");

      await expect(
        runWithModelApiWriteGate(gate, () =>
          hooks.beforeEntityMutation({
            model: "RepositoryCases",
            action: "update",
            client: tx,
            queryId: 1,
            queryNode: updateOf("stateId", "id"),
            loadBeforeMutationEntities: loadBefore,
          })
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({ code: "ID_CHANGE_NOT_PERMITTED" });
      expect(loadBefore).not.toHaveBeenCalled();
    });

    it("compare each changed row with the row as it was under the lock", async () => {
      data.lockedRows.TestRuns = [open];
      const gate = gateFor();

      await expect(
        runWithModelApiWriteGate(gate, () =>
          runUpdate({
            model: "TestRuns",
            queryNode: updateOf("isCompleted"),
            matched: [open],
            after: [done],
          })
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection?.code).toBe("COMPLETE_NOT_PERMITTED");
    });

    it("see a change another writer committed between the first read and the lock", async () => {
      // The statement matched an open run and writes "open" again, but by the
      // time the lock is held someone else has completed it.
      data.lockedRows.TestRuns = [done];
      const gate = gateFor("USER", ["TestRuns:10"]);

      await expect(
        runWithModelApiWriteGate(gate, () =>
          runUpdate({
            model: "TestRuns",
            queryNode: updateOf("isCompleted"),
            matched: [open],
            after: [open],
          })
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({
        code: "COMPLETE_NOT_PERMITTED",
        entityType: "RUN",
        entityIds: [5],
      });
    });

    it("let a write through that changes nothing the checks cover", async () => {
      data.lockedRows.TestRuns = [open];
      const gate = gateFor();

      await runWithModelApiWriteGate(gate, () =>
        runUpdate({
          model: "TestRuns",
          queryNode: updateOf("name", "isCompleted"),
          matched: [open],
          after: [{ ...open, name: "renamed" }],
        })
      );

      expect(gate.rejection).toBeUndefined();
    });

    it("read and lock nothing for an update that sets no checked column", async () => {
      const gate = gateFor();
      for (const model of ["TestRuns", "Sessions", "RepositoryCases"]) {
        const { loadBefore, loadAfter } = await runWithModelApiWriteGate(
          gate,
          () =>
            runUpdate({
              model,
              queryNode: updateTo({ name: "renamed", note: null }),
              matched: [open],
              after: [done],
            })
        );
        expect(loadBefore).not.toHaveBeenCalled();
        expect(loadAfter).not.toHaveBeenCalled();
      }

      expect(queryRaw).not.toHaveBeenCalled();
      expect(gate.rejection).toBeUndefined();
    });

    it("check an update of results that deletes, restores, or deletes and edits", async () => {
      data.config = [{ key: "edit_results_duration", value: 60 }];
      const old = {
        id: 3,
        isDeleted: true,
        elapsed: 1,
        executedAt: new Date(Date.now() - 86_400_000),
      };
      const live = { ...old, isDeleted: false };

      for (const [values, before, after] of [
        [
          { isDeleted: true, deletedAt: "2026-01-01T00:00:00.000Z" },
          live,
          { ...live, isDeleted: true },
        ],
        [{ isDeleted: false }, old, { ...old, isDeleted: false }],
        [{ isDeleted: true, elapsed: 9 }, old, { ...old, elapsed: 9 }],
      ] as Array<[Record<string, unknown>, Row, Row]>) {
        data.lockedRows.TestRunResults = [before];
        const gate = gateFor();
        await expect(
          runWithModelApiWriteGate(gate, () =>
            runUpdate({
              model: "TestRunResults",
              queryNode: updateTo(values),
              matched: [before],
              after: [after],
            })
          )
        ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
        expect(gate.rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
      }
    });

    it("read an administrator's update that brings a removed result back", async () => {
      const removedAt = new Date("2026-12-31T10:00:00Z");
      const removed = {
        id: 3,
        testRunId: 5,
        executedAt: new Date("2026-12-31T09:00:00Z"),
        isDeleted: true,
        deletedAt: removedAt,
      };
      const restored = { ...removed, isDeleted: false, deletedAt: null };
      data.lockedRows.TestRunResults = [removed];
      data.resultCopies = [
        { id: 3, removedAt: null, takenAt: new Date("2026-12-31T10:05:00Z") },
      ];
      const admin = gateFor("ADMIN");

      await expect(
        runWithModelApiWriteGate(admin, () =>
          runUpdate({
            model: "TestRunResults",
            queryNode: updateTo({ isDeleted: false }),
            matched: [removed],
            after: [restored],
          })
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(admin.rejection?.code).toBe("RESULT_OF_EARLIER_ROWS");
    });

    it("read an administrator's update only where a completed run could be reopened", async () => {
      const admin = gateFor("ADMIN");
      for (const [model, values] of [
        ["RepositoryCases", { stateId: 2 }],
        ["Sessions", { stateId: 2 }],
        ["TestRunResults", { elapsed: 9 }],
      ] as Array<[string, Record<string, unknown>]>) {
        const { loadBefore, loadAfter } = await runWithModelApiWriteGate(
          admin,
          () =>
            runUpdate({
              model,
              queryNode: updateTo(values),
              matched: [open],
              after: [open],
            })
        );
        expect(loadBefore).not.toHaveBeenCalled();
        expect(loadAfter).not.toHaveBeenCalled();
      }
      expect(queryRaw).not.toHaveBeenCalled();

      data.lockedRows.TestRuns = [done];
      await expect(
        runWithModelApiWriteGate(admin, () =>
          runUpdate({
            model: "TestRuns",
            queryNode: updateTo({ isCompleted: false }),
            matched: [done],
            after: [open],
          })
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(queries).toEqual([LOCK_RUNS]);
      expect(admin.rejection?.code).toBe("COMPLETE_NOT_PERMITTED");
    });

    it("let an update name the id the record already has, and check it like any other", async () => {
      data.lockedRows.TestRuns = [open];
      const renaming = gateFor();
      await runWithModelApiWriteGate(renaming, () =>
        runUpdate({
          model: "TestRuns",
          queryNode: updateTo({ id: 5, name: "renamed" }),
          matched: [open],
          after: [{ ...open, name: "renamed" }],
        })
      );
      expect(renaming.rejection).toBeUndefined();
      expect(queries).toEqual([lockOf("TestRuns", "FOR UPDATE")]);

      const completing = gateFor();
      await expect(
        runWithModelApiWriteGate(completing, () =>
          runUpdate({
            model: "TestRuns",
            queryNode: updateTo({ id: 5, isCompleted: true }),
            matched: [open],
            after: [done],
          })
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(completing.rejection?.code).toBe("COMPLETE_NOT_PERMITTED");
    });

    it("refuse, before the write, an update that names another id than the record has", async () => {
      const gate = gateFor("ADMIN");

      await expect(
        runWithModelApiWriteGate(gate, () =>
          runUpdate({
            model: "TestRuns",
            queryNode: updateTo({ id: 6, name: "renamed" }),
            matched: [open],
            after: [{ ...open, id: 6 }],
          })
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({ code: "ID_CHANGE_NOT_PERMITTED" });
      expect(queryRaw).not.toHaveBeenCalled();
      expect(queryRawUnsafe).not.toHaveBeenCalled();
    });

    it("take the lock the update itself will take: the stronger one when it names a key column", async () => {
      const row = { id: 5, projectId: 10, stateId: 1 };
      data.lockedRows.RepositoryCases = [row];
      data.lockedRows.Sessions = [row];
      const lockedBy = async (model: string, ...columns: string[]) => {
        queries.length = 0;
        await runWithModelApiWriteGate(gateFor(), () =>
          runUpdate({
            model,
            queryNode: updateOf(...columns),
            matched: [row],
            after: [row],
          })
        );
        return queries[0];
      };

      // `name` is part of a unique index on cases; `stateId` is not.
      expect(await lockedBy("RepositoryCases", "name", "stateId")).toBe(
        lockOf("RepositoryCases", "FOR UPDATE")
      );
      expect(await lockedBy("RepositoryCases", "stateId")).toBe(
        lockOf("RepositoryCases", "FOR NO KEY UPDATE")
      );

      // A table the catalog does not answer for is locked the strong way,
      // and asked about again the next time.
      data.keyColumns.Sessions = [];
      expect(await lockedBy("Sessions", "stateId")).toBe(
        lockOf("Sessions", "FOR UPDATE")
      );
      data.keyColumns.Sessions = ["id"];
      expect(await lockedBy("Sessions", "stateId")).toBe(
        lockOf("Sessions", "FOR NO KEY UPDATE")
      );
    });

    it("refuse an update that names an id when the row it changed was not locked under that id", async () => {
      // Nothing matched when the statement was read, so nothing was locked;
      // by the time it ran, a row did.
      const gate = gateFor();

      await expect(
        runWithModelApiWriteGate(gate, () =>
          runUpdate({
            model: "TestRuns",
            queryNode: updateTo({ id: 5, name: "renamed" }),
            matched: [],
            after: [{ ...open, name: "renamed" }],
          })
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual({ code: "ID_CHANGE_NOT_PERMITTED" });
    });

    it("read a created record back only where a check applies to it", async () => {
      const created = { id: 8, projectId: 10, isCompleted: false, stateId: 1 };
      const create = async (gate: ModelApiWriteGate, model: string) => {
        const loadAfter = vi.fn(async () => [created]);
        await runWithModelApiWriteGate(gate, () =>
          hooks.afterEntityMutation({
            model,
            action: "create",
            client: tx,
            queryId: { statement: 2 },
            queryNode: { kind: "InsertQueryNode" },
            loadAfterMutationEntities: loadAfter,
          })
        );
        return loadAfter;
      };
      const resolved = (scope: string) => ({
        ...gateFor(),
        resolvedCreateStates: new Set([`${scope}:10:1`]),
      });

      expect(await create(gateFor(), "TestRunResults")).toHaveBeenCalled();
      expect(
        await create(gateFor("ADMIN"), "TestRunResults")
      ).not.toHaveBeenCalled();
      expect(
        await create(gateFor("ADMIN"), "RepositoryCases")
      ).not.toHaveBeenCalled();
      expect(
        await create(resolved("CASES"), "RepositoryCases")
      ).toHaveBeenCalled();
      expect(await create(gateFor("ADMIN"), "TestRuns")).toHaveBeenCalled();
      expect(queryRaw).not.toHaveBeenCalled();
    });
  });

  describe("a restricted field's value", () => {
    it("is not set on a new row without the permission, whatever the request looked like", async () => {
      const gate = fieldGate();
      await expect(
        check(gate, "ResultFieldValues", "create", [sessionValue()])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual(RESTRICTED);
    });

    it("is refused when the route answered nothing for the request", async () => {
      const gate = gateFor();
      await expect(
        check(gate, "ResultFieldValues", "create", [sessionValue()])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual(RESTRICTED);
    });

    it("is set with Add/Edit on Sessions Restricted Fields in the result's project", async () => {
      await expect(
        check(
          fieldGate({ SessionsRestrictedFields: [10] }),
          "ResultFieldValues",
          "create",
          [sessionValue()]
        )
      ).resolves.toBeUndefined();
      // The permission in another project is not this project's.
      await expect(
        check(
          fieldGate({ SessionsRestrictedFields: [11] }),
          "ResultFieldValues",
          "create",
          [sessionValue()]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("lets the forms send a restricted field blank or at its default", async () => {
      for (const value of [null, "", "low"]) {
        await expect(
          check(fieldGate(), "ResultFieldValues", "create", [
            sessionValue({ value }),
          ])
        ).resolves.toBeUndefined();
      }
    });

    it("leaves other fields alone and looks nothing else up for them", async () => {
      await expect(
        check(fieldGate(), "ResultFieldValues", "create", [
          sessionValue({ fieldId: 99 }),
        ])
      ).resolves.toBeUndefined();
      expect(queries.filter((sql) => sql.includes('"projectId"'))).toEqual([]);
    });

    it("lets an edit keep the stored value and refuses a changed one", async () => {
      const stored = sessionValue();
      await expect(
        check(fieldGate(), "ResultFieldValues", "update", [stored], [stored])
      ).resolves.toBeUndefined();

      const gate = fieldGate();
      await expect(
        check(
          gate,
          "ResultFieldValues",
          "update",
          [sessionValue({ value: "critical" })],
          [stored]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual(RESTRICTED);
    });

    it("refuses a row moved onto a restricted field with its value", async () => {
      await expect(
        check(
          fieldGate(),
          "ResultFieldValues",
          "update",
          [sessionValue()],
          [sessionValue({ fieldId: 99 })]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("asks for both areas when a value belongs to a session result and a test run result", async () => {
      const both = sessionValue({ testRunResultsId: 50 });
      await expect(
        check(
          fieldGate({ SessionsRestrictedFields: [10] }),
          "ResultFieldValues",
          "create",
          [both]
        )
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      await expect(
        check(
          fieldGate({
            SessionsRestrictedFields: [10],
            TestRunResultRestrictedFields: [11],
          }),
          "ResultFieldValues",
          "create",
          [both]
        )
      ).resolves.toBeUndefined();
    });

    it("holds a session's own field values to the same permission", async () => {
      const row = { id: 2, fieldId: 8, value: "Ada", sessionId: 30 };
      await expect(
        check(fieldGate(), "SessionFieldValues", "create", [row])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      await expect(
        check(
          fieldGate({ SessionsRestrictedFields: [10] }),
          "SessionFieldValues",
          "create",
          [row]
        )
      ).resolves.toBeUndefined();
    });

    it("does not let a set value be deleted without the permission", async () => {
      const gate = fieldGate();
      await expect(
        checkModelApiValueDelete({
          gate,
          model: "SessionFieldValues",
          deleted: [{ id: 2, fieldId: 8, value: "Ada", sessionId: 30 }],
          tx,
        })
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual(RESTRICTED);

      await expect(
        checkModelApiValueDelete({
          gate: fieldGate(),
          model: "SessionFieldValues",
          deleted: [{ id: 2, fieldId: 8, value: null, sessionId: 30 }],
          tx,
        })
      ).resolves.toBeUndefined();
    });

    it("is open to a system administrator", async () => {
      await expect(
        check(gateFor("ADMIN"), "ResultFieldValues", "create", [sessionValue()])
      ).resolves.toBeUndefined();
      expect(queryRawUnsafe).not.toHaveBeenCalled();
    });
  });

  describe("an issue and what attaches it", () => {
    /** A frame whose user has Add/Edit on Issues in the listed projects. */
    const issueGate = (projects: number[] = []): ModelApiWriteGate => ({
      ...gateFor(),
      issueProjects: new Set(projects),
    });
    const REFUSED = { code: "ISSUES_NOT_PERMITTED" };
    const links = (gate: ModelApiWriteGate, model: string, rows: Row[]) =>
      checkModelApiIssueLinks({ gate, model, rows, tx });

    // Issue 400 is an ordinary one, 500 a requirement. Each owner is in the
    // project the fixture gives it: 10 or 11.
    it.each([
      ["_IssueToTestRuns", { A: 400, B: 70 }, 11],
      ["_IssueToTestRunResults", { A: 400, B: 50 }, 11],
      ["_IssueToTestRunStepResults", { A: 400, B: 60 }, 11],
      ["_IssueToSessions", { A: 400, B: 30 }, 10],
      ["_IssueToSessionResults", { A: 400, B: 40 }, 10],
      ["RepositoryCaseIssue", { issueId: 400, caseId: 80 }, 10],
      ["MilestoneIssue", { issueId: 400, milestoneId: 90 }, 10],
      ["FailureSignatureIssue", { issueId: 400, signatureId: 95 }, 10],
    ])(
      "holds a %s row to Add/Edit on Issues in the owner's project",
      async (model, row, projectId) => {
        const other = projectId === 10 ? 11 : 10;
        const refused = issueGate([other]);
        await expect(links(refused, model, [row])).rejects.toBeInstanceOf(
          ModelApiWriteRejectedError
        );
        expect(refused.rejection).toEqual(REFUSED);

        await expect(
          links(issueGate([projectId]), model, [row])
        ).resolves.toBeUndefined();
      }
    );

    it("takes an unanswered question as no", async () => {
      const gate = gateFor();
      await expect(
        links(gate, "_IssueToTestRuns", [{ A: 400, B: 70 }])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(gate.rejection).toEqual(REFUSED);
    });

    it("leaves a requirement's links to the rules of what they are attached to", async () => {
      await expect(
        links(issueGate(), "RepositoryCaseIssue", [
          { issueId: 500, caseId: 80 },
        ])
      ).resolves.toBeUndefined();
      await expect(
        links(issueGate(), "_IssueToTestRuns", [{ A: 500, B: 70 }])
      ).resolves.toBeUndefined();
    });

    it("refuses the write when one of its rows is not permitted", async () => {
      await expect(
        links(issueGate([10]), "RepositoryCaseIssue", [
          { issueId: 500, caseId: 80 },
          { issueId: 400, caseId: 80 },
          { issueId: 400, caseId: 81 },
        ])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("refuses a link to an owner that does not exist", async () => {
      await expect(
        links(issueGate([10, 11]), "_IssueToSessions", [{ A: 400, B: 999 }])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("is open to a system administrator, and reads nothing for one", async () => {
      await expect(
        links(gateFor("ADMIN"), "_IssueToTestRuns", [{ A: 400, B: 70 }])
      ).resolves.toBeUndefined();
      expect(queryRawUnsafe).not.toHaveBeenCalled();
    });

    it("holds a new issue to Add/Edit on Issues in its project", async () => {
      const issue = { id: 1, projectId: 10, isRequirement: false };
      const refused = issueGate([11]);
      await expect(
        check(refused, "Issue", "create", [issue])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      expect(refused.rejection).toEqual(REFUSED);

      await expect(
        check(issueGate([10]), "Issue", "create", [issue])
      ).resolves.toBeUndefined();
      await expect(
        check(issueGate(), "Issue", "create", [{ ...issue, projectId: null }])
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
    });

    it("leaves a new requirement to the requirement rules", async () => {
      await expect(
        check(issueGate(), "Issue", "create", [
          { id: 1, projectId: 10, isRequirement: true },
        ])
      ).resolves.toBeUndefined();
    });

    it("holds turning a requirement into an ordinary issue to the same permission", async () => {
      const before = [{ id: 1, projectId: 10, isRequirement: true }];
      const after = [{ id: 1, projectId: 10, isRequirement: false }];
      await expect(
        check(issueGate(), "Issue", "update", after, before)
      ).rejects.toBeInstanceOf(ModelApiWriteRejectedError);
      await expect(
        check(issueGate([10]), "Issue", "update", after, before)
      ).resolves.toBeUndefined();
      // An issue that already was one is not being created.
      await expect(
        check(issueGate(), "Issue", "update", after, after)
      ).resolves.toBeUndefined();
    });
  });
});
