import { beforeEach, describe, expect, it, vi } from "vitest";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-10-29T12:00:00Z");
const ME = "user-me";
const OTHER = "user-other";

type Row = Record<string, unknown> & { id: number };

// A tiny in-memory table set standing in for baseDb. Each delegate supports
// the four calls the service uses; `where` handling covers exactly the shapes
// the service builds (equality, `in`, `gte`, `gte` with `lt`, `not`, `OR`,
// and a filter through a container relation).
function makeDb(seed: Record<string, Row[]>) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(seed)) {
    tables[name] = rows.map((row) => ({ ...row }));
  }
  // The container relations the list filters through: [table, foreign key].
  const relations: Record<string, Record<string, [string, string]>> = {
    repositoryCases: { folder: ["repositoryFolders", "folderId"] },
    repositoryFolders: { parent: ["repositoryFolders", "parentId"] },
    milestones: { parent: ["milestones", "parentId"] },
    issue: { parent: ["issue", "parentId"] },
  };
  const matches = (
    row: Row,
    where: Record<string, unknown>,
    table = ""
  ): boolean =>
    Object.entries(where).every(([key, cond]) => {
      if (key === "OR") {
        return (cond as Record<string, unknown>[]).some((arm) =>
          matches(row, arm, table)
        );
      }
      const relation = relations[table]?.[key];
      if (relation) {
        const [relatedTable, fk] = relation;
        const related = (tables[relatedTable] ?? []).find(
          (r) => r.id === row[fk]
        );
        return (
          related !== undefined &&
          matches(related, cond as Record<string, unknown>, relatedTable)
        );
      }
      const value = row[key];
      if (cond && typeof cond === "object" && !(cond instanceof Date)) {
        const c = cond as {
          in?: unknown[];
          gte?: Date;
          lt?: Date;
          not?: unknown;
        };
        if ("not" in c) return value !== c.not;
        if (c.in) return c.in.includes(value);
        if (c.gte) {
          return (
            value instanceof Date &&
            value >= c.gte &&
            (c.lt === undefined || value < c.lt)
          );
        }
      }
      return value === cond;
    });
  const delegate = (name: string) => ({
    findMany: vi.fn(
      async (args: {
        where: Record<string, unknown>;
        orderBy?: { deletedAt?: "desc" };
        take?: number;
      }) => {
        const hits = (tables[name] ?? []).filter((row) =>
          matches(row, args.where, name)
        );
        if (args.orderBy?.deletedAt === "desc") {
          hits.sort(
            (a, b) =>
              ((b.deletedAt as Date | null)?.getTime() ?? 0) -
              ((a.deletedAt as Date | null)?.getTime() ?? 0)
          );
        }
        return args.take === undefined ? hits : hits.slice(0, args.take);
      }
    ),
    findUnique: vi.fn(
      async (args: { where: { id?: number; key?: string } }) =>
        (tables[name] ?? []).find((row) =>
          args.where.id !== undefined
            ? row.id === args.where.id
            : row.key === args.where.key
        ) ?? null
    ),
    update: vi.fn(
      async (args: {
        where: { id: number };
        data: Record<string, unknown>;
      }) => {
        const row = (tables[name] ?? []).find((r) => r.id === args.where.id)!;
        if (name === "repositoryFolders" && args.data.isDeleted === false) {
          const clash = tables[name].some(
            (r) =>
              r.id !== row.id &&
              r.isDeleted === false &&
              r.name === (args.data.name ?? row.name) &&
              r.parentId === row.parentId
          );
          if (clash) {
            throw Object.assign(new Error("unique"), { code: "P2002" });
          }
        }
        Object.assign(row, args.data);
        return row;
      }
    ),
    updateMany: vi.fn(
      async (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const hits = (tables[name] ?? []).filter((row) =>
          matches(row, args.where)
        );
        for (const row of hits) Object.assign(row, args.data);
        return { count: hits.length };
      }
    ),
  });
  const db: Record<string, ReturnType<typeof delegate>> = {};
  const handler: ProxyHandler<typeof db> = {
    get(target, prop: string) {
      if (prop === "$transaction") return undefined;
      if (!target[prop]) target[prop] = delegate(prop);
      return target[prop];
    },
  };
  return { db: new Proxy(db, handler), tables };
}

const state: { db: ReturnType<typeof makeDb> | null } = { db: null };
const access = vi.fn();
const captureAuditEvent = vi.fn();
const isUniqueConstraintError = vi.fn(
  (err: unknown) => (err as { code?: string })?.code === "P2002"
);

vi.mock("~/lib/db", () => ({
  get baseDb() {
    return state.db!.db;
  },
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
    fn(state.db!.db),
}));
vi.mock("~/lib/services/auditLog", () => ({ captureAuditEvent }));
const syncRunCaseStatus = vi.fn<
  (params: {
    testRunCaseId: number;
    iterationId: number | null;
  }) => Promise<void>
>(async () => {});
vi.mock("~/lib/services/runCaseStatusSync", () => ({
  syncRunCaseStatusAfterResultRemoval: (
    _tx: unknown,
    params: { testRunCaseId: number; iterationId: number | null }
  ) => syncRunCaseStatus(params),
}));
vi.mock("~/lib/utils/errors", () => ({ isUniqueConstraintError }));
vi.mock("~/lib/services/areaPermission", () => ({
  resolveEffectiveProjectAccess: (userId: string, projectId: number) =>
    access(userId, projectId),
  hasProjectAccess: (r: { ok: boolean }) => r.ok,
  areaPermissionsFrom: (
    r: { ok: boolean; areas?: string[]; deleteAreas?: string[] },
    area: string
  ) => ({
    canAddEdit: r.ok && (r.areas ? r.areas.includes(area) : !r.deleteAreas),
    canDelete: r.ok && (r.deleteAreas ? r.deleteAreas.includes(area) : false),
  }),
}));

function seedDb(overrides: Record<string, Row[]> = {}) {
  const deletedAt = new Date(NOW.getTime() - 2 * DAY);
  state.db = makeDb({
    appConfig: [],
    projects: [
      { id: 1, name: "Alpha", isDeleted: false },
      { id: 2, name: "Gone", isDeleted: true },
    ],
    repositoryFolders: [
      { id: 10, name: "Root", projectId: 1, parentId: null, isDeleted: false },
      {
        id: 11,
        name: "Deleted folder_deleted_1700000000000",
        projectId: 1,
        parentId: 10,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
      {
        id: 12,
        name: "Sub_deleted_1700000000000",
        projectId: 1,
        parentId: 11,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
    ],
    repositoryCases: [
      {
        id: 100,
        name: "My case",
        projectId: 1,
        folderId: 10,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
      {
        id: 101,
        name: "Someone else's case",
        projectId: 1,
        folderId: 10,
        isDeleted: true,
        deletedAt,
        deletedById: OTHER,
      },
      {
        id: 102,
        name: "Old case",
        projectId: 1,
        folderId: 10,
        isDeleted: true,
        deletedAt: new Date(NOW.getTime() - 40 * DAY),
        deletedById: ME,
      },
      {
        id: 103,
        name: "Case in deleted folder",
        projectId: 1,
        folderId: 11,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
      {
        id: 104,
        name: "Case in deleted project",
        projectId: 2,
        folderId: 10,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
      {
        id: 105,
        name: "Case in sub",
        projectId: 1,
        folderId: 12,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
      {
        id: 106,
        name: "Live case",
        projectId: 1,
        folderId: 10,
        isDeleted: false,
      },
    ],
    steps: [
      // Went with the case's own delete.
      {
        id: 1000,
        testCaseId: 100,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
      { id: 1001, testCaseId: 100, isDeleted: false },
      {
        id: 1002,
        testCaseId: 105,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
      // Dropped in an edit a day before the case was deleted.
      {
        id: 1003,
        testCaseId: 100,
        isDeleted: true,
        deletedAt: new Date(deletedAt.getTime() - DAY),
        deletedById: ME,
      },
      // Removed by someone else, after the case was deleted.
      {
        id: 1004,
        testCaseId: 100,
        isDeleted: true,
        deletedAt: new Date(deletedAt.getTime() + 1000),
        deletedById: OTHER,
      },
    ],
    attachments: [
      {
        id: 500,
        name: "shot.png",
        testCaseId: 100,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
      {
        id: 501,
        name: "log.txt",
        testCaseId: 106,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
    ],
    ...overrides,
  });
  access.mockImplementation(async () => ({ ok: true }));
}

beforeEach(() => {
  vi.clearAllMocks();
  seedDb();
});

describe("readUserTrashWindowDays", () => {
  it("defaults to 30, accepts numbers and numeric strings, floors and rejects junk", async () => {
    const { readUserTrashWindowDays } = await import("./userTrash");
    expect(await readUserTrashWindowDays()).toBe(30);
    state.db!.tables.appConfig.push({
      id: 0,
      key: "user_trash_restore_window_days",
      value: 7,
    });
    expect(await readUserTrashWindowDays()).toBe(7);
    state.db!.tables.appConfig[0].value = "14.9";
    expect(await readUserTrashWindowDays()).toBe(14);
    state.db!.tables.appConfig[0].value = 0;
    expect(await readUserTrashWindowDays()).toBe(0);
    state.db!.tables.appConfig[0].value = "nope";
    expect(await readUserTrashWindowDays()).toBe(30);
    state.db!.tables.appConfig[0].value = -3;
    expect(await readUserTrashWindowDays()).toBe(30);
  });
});

describe("listUserTrash", () => {
  it("returns only my own, in-window items in live projects with a live container", async () => {
    const { listUserTrash } = await import("./userTrash");
    const { items, windowDays } = await listUserTrash(ME, { now: NOW });
    expect(windowDays).toBe(30);
    const keys = items.map((i) => `${i.itemType}:${i.id}`).sort();
    // 101 is OTHER's, 102 is outside the window, 103/105 sit in deleted
    // folders and 500 on a deleted case (all restored with their container),
    // 104's project is deleted, 12's parent folder is deleted.
    expect(keys).toEqual([
      "Attachments:501",
      "RepositoryCases:100",
      "RepositoryFolders:11",
    ]);
    const mine = items.find((i) => i.id === "100")!;
    expect(mine).toMatchObject({
      name: "My case",
      projectName: "Alpha",
      context: "Root",
    });
    expect(new Date(mine.restorableUntil).getTime()).toBe(
      new Date(mine.deletedAt).getTime() + 30 * DAY
    );
    expect(items.find((i) => i.id === "501")).toMatchObject({
      context: "Live case",
      projectName: "Alpha",
    });
    // Folder deletion appends _deleted_<ts>; the user sees the original name.
    expect(items.find((i) => i.id === "11")!.name).toBe("Deleted folder");
  });

  it("hides items in projects where I lost edit permission on that area", async () => {
    const { listUserTrash } = await import("./userTrash");
    access.mockImplementation(async () => ({ ok: true, areas: ["TestRuns"] }));
    const { items } = await listUserTrash(ME, { now: NOW });
    expect(items).toEqual([]);
  });

  it("lists and restores my item for a role with Delete and no Add/Edit on that area", async () => {
    const { listUserTrash, restoreUserTrashItem } = await import("./userTrash");
    // Delete on the repository only: no Add/Edit anywhere.
    access.mockImplementation(async () => ({
      ok: true,
      deleteAreas: ["TestCaseRepository"],
    }));

    const { items } = await listUserTrash(ME, { now: NOW });
    expect(items.some((item) => item.id === "100")).toBe(true);
    // Items of an area the role holds neither permission on stay hidden.
    expect(items.some((item) => item.itemType === "TestRuns")).toBe(false);

    await expect(
      restoreUserTrashItem({
        actor: { id: ME, isAdmin: false },
        itemType: "RepositoryCases",
        itemId: "100",
        now: NOW,
      })
    ).resolves.toBeDefined();
  });

  it("is empty when the window is 0", async () => {
    const { listUserTrash } = await import("./userTrash");
    state.db!.tables.appConfig.push({
      id: 0,
      key: "user_trash_restore_window_days",
      value: 0,
    });
    expect(await listUserTrash(ME, { now: NOW })).toEqual({
      windowDays: 0,
      items: [],
      listLimit: 200,
      truncated: false,
    });
  });

  it("walks one access ladder per project", async () => {
    const { listUserTrash } = await import("./userTrash");
    await listUserTrash(ME, { now: NOW });
    expect(access).toHaveBeenCalledTimes(1);
    expect(access).toHaveBeenCalledWith(ME, 1);
  });
});

describe("restoreUserTrashItem", () => {
  const actor = { id: ME, isAdmin: false };

  it("restores my item plus the children its delete took with it, and audits it", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    const result = await restoreUserTrashItem({
      actor,
      itemType: "RepositoryCases",
      itemId: "100",
      now: NOW,
    });
    expect(result.restored).toEqual({ steps: 1, attachments: 1 });
    const t = state.db!.tables;
    expect(t.repositoryCases.find((r) => r.id === 100)!.isDeleted).toBe(false);
    expect(t.steps.find((r) => r.id === 1000)!.isDeleted).toBe(false);
    expect(t.attachments.find((r) => r.id === 500)!.isDeleted).toBe(false);
    // A step dropped before the case was deleted, and one removed by someone
    // else, were not part of that delete.
    expect(t.steps.find((r) => r.id === 1003)!.isDeleted).toBe(true);
    expect(t.steps.find((r) => r.id === 1004)!.isDeleted).toBe(true);
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        entityType: "RepositoryCases",
        entityId: "100",
        entityName: "My case",
        projectId: 1,
        metadata: expect.objectContaining({
          operation: "restore_from_trash",
          source: "user_trash",
        }),
      })
    );
  });

  it("restores a folder tree to the leaves: subfolders, their cases, their steps", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    const result = await restoreUserTrashItem({
      actor,
      itemType: "RepositoryFolders",
      itemId: "11",
      now: NOW,
    });
    expect(result.restored).toEqual({
      repositoryFolders: 1,
      repositoryCases: 2,
      steps: 1,
    });
    const t = state.db!.tables;
    for (const [id, name] of [
      [11, "Deleted folder"],
      [12, "Sub"],
    ] as const) {
      expect(t.repositoryFolders.find((r) => r.id === id)).toMatchObject({
        isDeleted: false,
        name,
      });
    }
    for (const id of [103, 105]) {
      expect(t.repositoryCases.find((r) => r.id === id)!.isDeleted).toBe(false);
    }
    expect(t.steps.find((r) => r.id === 1002)!.isDeleted).toBe(false);
  });

  it.each([
    ["someone else's item", "RepositoryCases", "101", "not_owner"],
    ["an item outside the window", "RepositoryCases", "102", "expired"],
    [
      "an item whose folder is still deleted",
      "RepositoryCases",
      "103",
      "parent_deleted",
    ],
    ["an item in a deleted project", "RepositoryCases", "104", "forbidden"],
    ["an unknown type", "Comment", "1", "unknown_type"],
    ["a live item", "RepositoryFolders", "10", "not_found"],
    ["a non-numeric id", "RepositoryCases", "abc", "not_found"],
  ])("refuses %s", async (_label, itemType, itemId, code) => {
    const { restoreUserTrashItem, UserTrashRestoreError } =
      await import("./userTrash");
    await expect(
      restoreUserTrashItem({ actor, itemType, itemId, now: NOW })
    ).rejects.toMatchObject({ code });
    expect(captureAuditEvent).not.toHaveBeenCalled();
    expect(UserTrashRestoreError).toBeDefined();
  });

  it("refuses when the window is 0 and when edit permission is gone", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    access.mockImplementation(async () => ({ ok: false }));
    await expect(
      restoreUserTrashItem({
        actor,
        itemType: "RepositoryCases",
        itemId: "100",
        now: NOW,
      })
    ).rejects.toMatchObject({ code: "forbidden" });
    state.db!.tables.appConfig.push({
      id: 0,
      key: "user_trash_restore_window_days",
      value: 0,
    });
    await expect(
      restoreUserTrashItem({
        actor,
        itemType: "RepositoryCases",
        itemId: "100",
        now: NOW,
      })
    ).rejects.toMatchObject({ code: "disabled" });
  });

  it("lets an ADMIN bypass ownership, window and permission — but not a deleted parent", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    const admin = { id: "admin", isAdmin: true };
    access.mockImplementation(async () => ({ ok: false }));
    state.db!.tables.appConfig.push({
      id: 0,
      key: "user_trash_restore_window_days",
      value: 0,
    });
    await expect(
      restoreUserTrashItem({
        actor: admin,
        itemType: "RepositoryCases",
        itemId: "102",
        now: NOW,
      })
    ).resolves.toMatchObject({ projectId: 1 });
    await expect(
      restoreUserTrashItem({
        actor: admin,
        itemType: "RepositoryCases",
        itemId: "101",
        now: NOW,
      })
    ).resolves.toBeDefined();
    await expect(
      restoreUserTrashItem({
        actor: admin,
        itemType: "RepositoryCases",
        itemId: "103",
        now: NOW,
      })
    ).rejects.toMatchObject({ code: "parent_deleted" });
  });

  it("reports a name conflict instead of failing opaquely", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    state.db!.tables.repositoryFolders.push({
      id: 13,
      name: "Deleted folder",
      projectId: 1,
      parentId: 10,
      isDeleted: false,
    });
    await expect(
      restoreUserTrashItem({
        actor,
        itemType: "RepositoryFolders",
        itemId: "11",
        now: NOW,
      })
    ).rejects.toMatchObject({ code: "name_conflict" });
  });

  it("asks about the completed-runs area for a completed run", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    const t = state.db!.tables;
    t.testRuns = [
      {
        id: 210,
        name: "Finished run",
        projectId: 1,
        isCompleted: true,
        isDeleted: true,
        deletedAt: new Date(NOW.getTime() - DAY),
        deletedById: ME,
      },
    ];
    const restore = () =>
      restoreUserTrashItem({
        actor,
        itemType: "TestRuns",
        itemId: "210",
        now: NOW,
      });

    // Delete on open runs says nothing about a completed one.
    access.mockImplementation(async () => ({
      ok: true,
      areas: [],
      deleteAreas: ["TestRuns"],
    }));
    await expect(restore()).rejects.toMatchObject({ code: "forbidden" });

    access.mockImplementation(async () => ({
      ok: true,
      areas: [],
      deleteAreas: ["ClosedTestRuns"],
    }));
    await restore();
    expect(t.testRuns[0].isDeleted).toBe(false);
  });

  it("restoring a run leaves results that were deleted before the run was", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    const deletedAt = new Date(NOW.getTime() - 2 * DAY);
    const earlier = new Date(deletedAt.getTime() - 3 * DAY);
    const t = state.db!.tables;
    t.testRuns = [
      {
        id: 200,
        name: "My run",
        projectId: 1,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
    ];
    // Deleting a run leaves its cases and results as they are.
    t.testRunCases = [{ id: 300, testRunId: 200, isDeleted: false }];
    t.testRunResults = [
      {
        id: 400,
        testRunCaseId: 300,
        iterationId: null,
        isDeleted: true,
        deletedAt: earlier,
        deletedById: ME,
      },
      { id: 401, testRunCaseId: 300, iterationId: null, isDeleted: false },
    ];

    const result = await restoreUserTrashItem({
      actor,
      itemType: "TestRuns",
      itemId: "200",
      now: NOW,
    });

    expect(result.restored).toEqual({});
    expect(t.testRuns[0].isDeleted).toBe(false);
    expect(t.testRunResults.find((r) => r.id === 400)!.isDeleted).toBe(true);
    expect(syncRunCaseStatus).not.toHaveBeenCalled();
  });

  it("restoring a dataset leaves its superseded rows deleted", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    const deletedAt = new Date(NOW.getTime() - 2 * DAY);
    const t = state.db!.tables;
    t.dataSet = [
      {
        id: 600,
        name: "Logins",
        projectId: 1,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
    ];
    t.dataSetRow = [
      // Replaced by a save, a week before the dataset was deleted.
      {
        id: 700,
        dataSetId: 600,
        isDeleted: true,
        deletedAt: new Date(deletedAt.getTime() - 7 * DAY),
        deletedById: ME,
      },
      { id: 701, dataSetId: 600, isDeleted: false },
    ];

    const result = await restoreUserTrashItem({
      actor,
      itemType: "DataSet",
      itemId: "600",
      now: NOW,
    });

    expect(result.restored).toEqual({});
    expect(t.dataSetRow.find((r) => r.id === 700)!.isDeleted).toBe(true);
  });

  it("an item deleted before deletes were stamped takes back its unstamped children", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    const t = state.db!.tables;
    t.repositoryCases.push({
      id: 110,
      name: "Legacy case",
      projectId: 1,
      folderId: 10,
      isDeleted: true,
      deletedAt: null,
      deletedById: null,
    });
    t.steps.push(
      {
        id: 1010,
        testCaseId: 110,
        isDeleted: true,
        deletedAt: null,
        deletedById: null,
      },
      {
        id: 1011,
        testCaseId: 110,
        isDeleted: true,
        deletedAt: new Date(NOW.getTime() - DAY),
        deletedById: OTHER,
      }
    );

    const result = await restoreUserTrashItem({
      actor: { id: "admin", isAdmin: true },
      itemType: "RepositoryCases",
      itemId: "110",
      now: NOW,
    });

    expect(result.restored).toEqual({ steps: 1 });
    expect(t.steps.find((r) => r.id === 1010)!.isDeleted).toBe(false);
    expect(t.steps.find((r) => r.id === 1011)!.isDeleted).toBe(true);
  });

  it("re-derives run-case status once per run-case/iteration after the results come back", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    const deletedAt = new Date(NOW.getTime() - 2 * DAY);
    const t = state.db!.tables;
    t.testRuns = [
      {
        id: 200,
        name: "My run",
        projectId: 1,
        isDeleted: true,
        deletedAt,
        deletedById: ME,
      },
    ];
    // Rows that went with the run's delete carry its stamp (or a later time).
    const withRun = { isDeleted: true, deletedAt, deletedById: ME };
    const later = {
      isDeleted: true,
      deletedAt: new Date(deletedAt.getTime() + 2000),
      deletedById: ME,
    };
    t.testRunCases = [
      { id: 300, testRunId: 200, ...withRun },
      { id: 301, testRunId: 200, ...later },
      { id: 302, testRunId: 200, isDeleted: false },
    ];
    t.testRunResults = [
      { id: 400, testRunCaseId: 300, iterationId: null, ...withRun },
      { id: 401, testRunCaseId: 300, iterationId: null, ...withRun },
      { id: 402, testRunCaseId: 301, iterationId: 7, ...later },
      { id: 403, testRunCaseId: 301, iterationId: 7, isDeleted: false },
      // Under a live run-case: the walk only descends through deleted rows,
      // so this stays deleted and its run-case is left alone.
      { id: 404, testRunCaseId: 302, iterationId: null, ...withRun },
      // Deleted a day before the run was: not part of the run's delete.
      {
        id: 405,
        testRunCaseId: 300,
        iterationId: null,
        isDeleted: true,
        deletedAt: new Date(deletedAt.getTime() - DAY),
        deletedById: OTHER,
      },
    ];
    t.testRunCaseIteration = [{ id: 7, testRunCaseId: 301, ...later }];
    const iterationLiveWhenSynced: boolean[] = [];
    syncRunCaseStatus.mockImplementation(async () => {
      iterationLiveWhenSynced.push(
        t.testRunCaseIteration.find((r) => r.id === 7)!.isDeleted === false
      );
    });

    const result = await restoreUserTrashItem({
      actor,
      itemType: "TestRuns",
      itemId: "200",
      now: NOW,
    });

    expect(result.restored).toEqual({
      testRunCases: 2,
      testRunResults: 3,
      testRunCaseIteration: 1,
    });
    expect(t.testRunResults.find((r) => r.id === 404)!.isDeleted).toBe(true);
    expect(t.testRunResults.find((r) => r.id === 405)!.isDeleted).toBe(true);
    // Two results on run-case 300 collapse to one sync; the iteration result
    // syncs with its iteration; run-case 302 is never touched.
    expect(syncRunCaseStatus.mock.calls.map(([p]) => p)).toEqual([
      { testRunCaseId: 300, iterationId: null },
      { testRunCaseId: 301, iterationId: 7 },
    ]);
    // The rollup reads live iterations, so the sync must run after the whole
    // cascade — iteration 7 is restored by a later step than its result.
    expect(iterationLiveWhenSynced).toEqual([true, true]);
  });
});

describe("the rows the list reads", () => {
  const deletedAt = new Date(NOW.getTime() - 2 * DAY);

  // A deleted folder holding many cases, all deleted after "My case" (100).
  const bigFolderCases = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: 9000 + index,
      name: `In the big folder ${index}`,
      projectId: 1,
      folderId: 11,
      isDeleted: true,
      deletedAt: new Date(deletedAt.getTime() + 60_000 + index),
      deletedById: ME,
    }));

  it("does not spend them on cases inside a deleted folder", async () => {
    const { listUserTrash } = await import("./userTrash");
    state.db!.tables.repositoryCases.push(...bigFolderCases(5));

    const { items, truncated } = await listUserTrash(ME, {
      now: NOW,
      perTypeLimit: 2,
    });

    // The older case deleted on its own is still listed, with the folder
    // that brings the five back.
    expect(
      items.filter((i) => i.itemType === "RepositoryCases").map((i) => i.id)
    ).toEqual(["100"]);
    expect(items.some((i) => i.id === "11")).toBe(true);
    expect(truncated).toBe(false);
  });

  it("says so when a type has more rows than it reads, newest first", async () => {
    const { listUserTrash } = await import("./userTrash");
    const t = state.db!.tables;
    t.repositoryCases.push(
      ...[0, 1, 2].map((index) => ({
        id: 9100 + index,
        name: `Loose case ${index}`,
        projectId: 1,
        folderId: 10,
        isDeleted: true,
        deletedAt: new Date(deletedAt.getTime() + 60_000 * (index + 1)),
        deletedById: ME,
      }))
    );

    const { items, truncated, listLimit } = await listUserTrash(ME, {
      now: NOW,
      perTypeLimit: 2,
    });

    expect(listLimit).toBe(2);
    expect(truncated).toBe(true);
    expect(
      items.filter((i) => i.itemType === "RepositoryCases").map((i) => i.id)
    ).toEqual(["9102", "9101"]);
  });

  it("is not cut off when every type fits", async () => {
    const { listUserTrash } = await import("./userTrash");
    const { truncated, listLimit } = await listUserTrash(ME, { now: NOW });
    expect(listLimit).toBe(200);
    expect(truncated).toBe(false);
  });
});

describe("requirements deleted as a subtree", () => {
  const actor = { id: ME, isAdmin: false };
  const deletedAt = new Date(NOW.getTime() - 2 * DAY);
  const subtree = { isDeleted: true, deletedAt, deletedById: ME };

  beforeEach(() => {
    const t = state.db!.tables;
    t.issue = [
      // A subtree deleted in one transaction: every row has the same time.
      {
        id: 800,
        title: "Checkout",
        projectId: 1,
        parentId: null,
        isRequirement: true,
        ...subtree,
      },
      {
        id: 801,
        title: "Pay by card",
        projectId: 1,
        parentId: 800,
        isRequirement: true,
        ...subtree,
      },
      {
        id: 802,
        title: "3-D Secure",
        projectId: 1,
        parentId: 801,
        isRequirement: true,
        ...subtree,
      },
      // Deleted on its own, a day before the subtree was.
      {
        id: 803,
        title: "Pay by invoice",
        projectId: 1,
        parentId: 800,
        isRequirement: true,
        isDeleted: true,
        deletedAt: new Date(deletedAt.getTime() - DAY),
        deletedById: ME,
      },
      // An ordinary issue whose parent reference points at a deleted issue.
      {
        id: 810,
        title: "Bug under a deleted epic",
        projectId: 1,
        parentId: 800,
        isRequirement: false,
        ...subtree,
      },
    ];
    t.attachments.push({
      id: 510,
      name: "flow.png",
      issueId: 802,
      ...subtree,
    });
  });

  it("lists the top requirement only; an ordinary issue is not held by its parent", async () => {
    const { listUserTrash } = await import("./userTrash");
    const { items } = await listUserTrash(ME, { now: NOW });
    const issues = items
      .filter((i) => i.itemType === "Issues")
      .map((i) => i.id)
      .sort();
    expect(issues).toEqual(["800", "810"]);
  });

  it("refuses a requirement whose parent is still deleted", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    await expect(
      restoreUserTrashItem({
        actor,
        itemType: "Issues",
        itemId: "801",
        now: NOW,
      })
    ).rejects.toMatchObject({ code: "parent_deleted" });
  });

  it("restores the subtree with its top requirement, and nothing deleted at another time", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    const result = await restoreUserTrashItem({
      actor,
      itemType: "Issues",
      itemId: "800",
      now: NOW,
    });

    expect(result.restored).toEqual({ issue: 2, attachments: 1 });
    const t = state.db!.tables;
    const deleted = (id: number) => t.issue.find((r) => r.id === id)!.isDeleted;
    expect([800, 801, 802].map(deleted)).toEqual([false, false, false]);
    // Deleted a day earlier, and an ordinary issue: neither is part of it.
    expect(deleted(803)).toBe(true);
    expect(deleted(810)).toBe(true);
    expect(t.attachments.find((r) => r.id === 510)!.isDeleted).toBe(false);
  });

  it("restores an ordinary issue on its own, whatever its parent's state", async () => {
    const { restoreUserTrashItem } = await import("./userTrash");
    await restoreUserTrashItem({
      actor,
      itemType: "Issues",
      itemId: "810",
      now: NOW,
    });
    expect(state.db!.tables.issue.find((r) => r.id === 810)!.isDeleted).toBe(
      false
    );
  });
});
