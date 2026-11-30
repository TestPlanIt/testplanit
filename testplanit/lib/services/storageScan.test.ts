import { beforeEach, describe, expect, it, vi } from "vitest";

const { send, audit, executed, canned, stored } = vi.hoisted(() => ({
  send: vi.fn(),
  audit: vi.fn(),
  /** Every raw statement sent, as compiled SQL. */
  executed: [] as { sql: string; parameters: readonly unknown[] }[],
  /** What the raw statements answer with. */
  canned: {
    columns: [] as { table: string; column: string }[],
    text: [] as { text: string }[],
  },
  /** StorageObject as the scan's raw statements leave it: key → row. */
  stored: new Map<string, { size: number; status: string }>(),
}));

vi.mock("~/lib/s3Client", () => ({ getS3Client: () => ({ send }) }));
vi.mock("~/lib/services/auditLog", () => ({ captureAuditEvent: audit }));

import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { deleteOrphanObjects, runStorageScan } from "./storageScan";

class CannedDriver extends DummyDriver {
  async acquireConnection() {
    return {
      executeQuery: async (compiled: any) => {
        executed.push({ sql: compiled.sql, parameters: compiled.parameters });
        if (compiled.sql.includes("information_schema")) {
          return { rows: canned.columns };
        }
        if (compiled.sql.includes('INSERT INTO "StorageObject"')) {
          const p = compiled.parameters;
          for (let i = 0; i < p.length; i += 6) {
            stored.set(p[i], { size: p[i + 1], status: p[i + 4] });
          }
          return { rows: [] };
        }
        if (compiled.sql.includes('UPDATE "StorageObject"')) {
          const keys = (compiled.parameters[0] as string[]).filter((key) =>
            stored.has(key)
          );
          for (const key of keys) stored.get(key)!.status = "REFERENCED";
          return { rows: keys.map((key) => ({ key })) };
        }
        if (compiled.sql.includes("coalesce(sum(")) {
          const orphans = [...stored.values()].filter(
            (row) => row.status === "ORPHAN"
          );
          return {
            rows: [
              {
                count: String(orphans.length),
                bytes: String(orphans.reduce((sum, row) => sum + row.size, 0)),
              },
            ],
          };
        }
        if (compiled.sql.includes("concat_ws")) {
          return { rows: canned.text.map(({ text }) => ({ mention: text })) };
        }
        return { rows: [] };
      },
      streamQuery: async function* () {},
    } as any;
  }
}

function fakeDb() {
  return {
    attachments: { findMany: vi.fn().mockResolvedValue([]) },
    user: { findMany: vi.fn().mockResolvedValue([]) },
    projects: { findMany: vi.fn().mockResolvedValue([]) },
    testmoImportJob: { findMany: vi.fn().mockResolvedValue([]) },
    storageObject: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    storageScan: {
      findFirst: vi.fn().mockResolvedValue({
        id: 7,
        status: "COMPLETED",
        finishedAt: SCANNED,
      }),
    },
    storageMissingFile: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    $qb: new Kysely<any>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => new CannedDriver(),
        createIntrospector: (db) => new PostgresIntrospector(db),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    }),
  };
}

const OLD = new Date("2026-01-01T00:00:00Z");
const SCANNED = new Date("2026-11-30T12:00:00Z");
const object = (key: string, size = 10, lastModified = OLD) => ({
  Key: key,
  Size: size,
  LastModified: lastModified,
});

beforeEach(() => {
  vi.clearAllMocks();
  executed.length = 0;
  stored.clear();
  canned.columns = [{ table: "Projects", column: "docs" }];
  canned.text = [];
  vi.stubEnv("AWS_BUCKET_NAME", "bucket");
});

describe("runStorageScan", () => {
  it("marks what is in use, what is orphaned and which files are missing", async () => {
    const db = fakeDb();
    db.attachments.findMany.mockResolvedValue([
      { id: 1, url: "/api/storage/uploads/attachments/kept.png" },
      { id: 2, url: "/api/storage/uploads/attachments/gone.png" },
      { id: 3, url: "/api/storage/uploads/attachments/gone.png" },
      { id: 4, url: "https://elsewhere.example.com/not-ours.png" },
    ]);
    db.user.findMany.mockResolvedValue([
      { image: "/api/storage/uploads/avatars/me.png" },
    ]);
    db.testmoImportJob.findMany.mockResolvedValue([
      { storageKey: "uploads/imports/testmo/export.zip" },
    ]);
    canned.text = [
      { text: '{"src":"/api/storage/uploads/document-images/1/in-doc.png"}' },
    ];
    send.mockResolvedValue({
      Contents: [
        object("uploads/attachments/kept.png", 100),
        object("uploads/attachments/stray.png", 40),
        object("uploads/attachments/new.png", 5, new Date()),
        object("uploads/avatars/me.png", 7),
        object("uploads/imports/testmo/export.zip", 900),
        object("uploads/document-images/1/in-doc.png", 30),
        object("uploads/document-images/1/unused.png", 60),
      ],
    });

    const result = await runStorageScan(db as any, 7);

    expect(result).toEqual({
      objectCount: 7,
      objectBytes: 1142,
      orphanCount: 3,
      orphanBytes: 105,
      missingCount: 2,
    });

    const statusOf = (key: string) => stored.get(key)?.status;
    expect(statusOf("uploads/attachments/kept.png")).toBe("REFERENCED");
    expect(statusOf("uploads/attachments/stray.png")).toBe("ORPHAN");
    expect(statusOf("uploads/attachments/new.png")).toBe("ORPHAN");
    expect(statusOf("uploads/avatars/me.png")).toBe("REFERENCED");
    expect(statusOf("uploads/imports/testmo/export.zip")).toBe("REFERENCED");
    expect(statusOf("uploads/document-images/1/in-doc.png")).toBe("REFERENCED");
    expect(statusOf("uploads/document-images/1/unused.png")).toBe("ORPHAN");

    // The previous scan's findings give way to this one's.
    expect(db.storageObject.deleteMany).toHaveBeenCalledWith({
      where: { scanId: { not: 7 } },
    });
    expect(db.storageMissingFile.createMany).toHaveBeenCalledWith({
      data: [
        { attachmentId: 2, key: "uploads/attachments/gone.png", scanId: 7 },
        { attachmentId: 3, key: "uploads/attachments/gone.png", scanId: 7 },
      ],
    });
  });

  it("does not call a file missing when another storage host serves it", async () => {
    vi.stubEnv("AWS_ENDPOINT_URL", "https://files.example.com");
    const db = fakeDb();
    db.attachments.findMany.mockResolvedValue([
      {
        id: 1,
        url: "https://bucket.s3.us-east-1.amazonaws.com/uploads/attachments/old.png",
      },
      {
        id: 2,
        url: "https://bucket.s3.us-east-1.amazonaws.com/uploads/attachments/copied.png",
      },
      {
        id: 3,
        url: "https://files.example.com/bucket/uploads/attachments/gone.png",
      },
    ]);
    send.mockResolvedValue({
      Contents: [object("uploads/attachments/copied.png")],
    });

    const result = await runStorageScan(db as any, 7);

    expect(result.missingCount).toBe(1);
    expect(result.orphanCount).toBe(0);
    expect(db.storageMissingFile.createMany).toHaveBeenCalledWith({
      data: [
        { attachmentId: 3, key: "uploads/attachments/gone.png", scanId: 7 },
      ],
    });
  });

  it("only looks under uploads/ and follows the listing to its end", async () => {
    const db = fakeDb();
    send
      .mockResolvedValueOnce({
        Contents: [object("uploads/attachments/a.png")],
        IsTruncated: true,
        NextContinuationToken: "next",
      })
      .mockResolvedValueOnce({
        Contents: [object("uploads/attachments/b.png")],
      });

    const result = await runStorageScan(db as any, 1);

    expect(result.objectCount).toBe(2);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![0].input).toMatchObject({
      Bucket: "bucket",
      Prefix: "uploads/",
    });
    expect(send.mock.calls[1]![0].input.ContinuationToken).toBe("next");
  });

  it("checks attachments against the bucket a batch at a time", async () => {
    const db = fakeDb();
    const page = (from: number) =>
      Array.from({ length: 2000 }, (_, i) => ({
        id: from + i,
        url: `/api/storage/uploads/attachments/${from + i}.png`,
      }));
    db.attachments.findMany
      .mockResolvedValueOnce(page(1))
      .mockResolvedValueOnce(page(2001))
      .mockResolvedValueOnce([]);
    send.mockResolvedValue({
      Contents: [
        object("uploads/attachments/1.png"),
        object("uploads/attachments/2500.png"),
        object("uploads/attachments/stray.png"),
      ],
    });

    const result = await runStorageScan(db as any, 3);

    expect(db.attachments.findMany).toHaveBeenCalledTimes(3);
    expect(db.attachments.findMany.mock.calls[1]![0].where.id).toEqual({
      gt: 2000,
    });
    expect(result).toMatchObject({ orphanCount: 1, missingCount: 3998 });
    expect(stored.get("uploads/attachments/2500.png")?.status).toBe(
      "REFERENCED"
    );
    expect(db.storageMissingFile.createMany).toHaveBeenCalledTimes(2);
  });

  it("has the database pick the mentions out rather than return whole rows", async () => {
    await runStorageScan(fakeDb() as any, 1).catch(() => {});
    const search = executed.find((statement) =>
      statement.sql.includes("concat_ws")
    )!;
    expect(search.sql).toContain("SELECT DISTINCT (regexp_matches(");
    expect(search.parameters).toContain("uploads/[^\"'\\\\<>?#]+");
  });

  it("never reads the logs or the raw import staging for references", async () => {
    await runStorageScan(fakeDb() as any, 1).catch(() => {});
    const lookup = executed.find((statement) =>
      statement.sql.includes("information_schema")
    )!;
    expect(lookup.parameters).toEqual(
      expect.arrayContaining([
        "AuditLog",
        "DataChangeLog",
        "TestmoImportStaging",
      ])
    );
  });

  it("does not search attachment URLs as text, which the scan reads already", async () => {
    await runStorageScan(fakeDb() as any, 1).catch(() => {});
    const lookup = executed.find((statement) =>
      statement.sql.includes("information_schema")
    )!;
    expect(lookup.sql).toContain("AND NOT (c.table_name =");
    expect(lookup.parameters).toEqual(
      expect.arrayContaining(["Attachments", "url"])
    );
  });
});

describe("deleteOrphanObjects", () => {
  const orphan = (key: string, folder: string, size = 10) => ({
    key,
    folder,
    size: BigInt(size),
  });

  it("deletes orphans in any folder, and only orphans, in one request", async () => {
    const db = fakeDb();
    db.storageObject.findMany.mockResolvedValue([
      orphan("uploads/attachments/a.png", "uploads/attachments", 10),
      orphan("uploads/document-images/1/b.png", "uploads/document-images", 20),
      orphan("uploads/imports/testmo/c.zip", "uploads/imports", 999),
    ]);
    send.mockResolvedValue({});

    const result = await deleteOrphanObjects(
      db as any,
      [
        "uploads/attachments/a.png",
        "uploads/document-images/1/b.png",
        "uploads/imports/testmo/c.zip",
        "uploads/attachments/not-an-orphan.png",
      ],
      false
    );

    expect(result).toEqual({
      dryRun: false,
      deleted: 3,
      bytes: 1029,
      skipped: 1,
      failed: 0,
      scanFinishedAt: SCANNED.toISOString(),
    });
    // Only what the latest scan found orphaned.
    expect(db.storageObject.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "ORPHAN", scanId: 7 }),
      })
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].input.Delete.Objects).toEqual([
      { Key: "uploads/attachments/a.png" },
      { Key: "uploads/document-images/1/b.png" },
      { Key: "uploads/imports/testmo/c.zip" },
    ]);
    expect(db.storageObject.deleteMany).toHaveBeenCalledWith({
      where: {
        key: {
          in: [
            "uploads/attachments/a.png",
            "uploads/document-images/1/b.png",
            "uploads/imports/testmo/c.zip",
          ],
        },
      },
    });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "DELETE",
        entityType: "StorageObject",
        entityId: "bulk:3",
        metadata: expect.objectContaining({ count: 3, bytes: 1029 }),
      })
    );
  });

  it("trusts the scan rather than searching the database again", async () => {
    const db = fakeDb();
    db.storageObject.findMany.mockResolvedValue([
      orphan("uploads/attachments/a.png", "uploads/attachments"),
    ]);
    send.mockResolvedValue({});

    const result = await deleteOrphanObjects(
      db as any,
      ["uploads/attachments/a.png"],
      false
    );

    expect(result.deleted).toBe(1);
    expect(executed).toEqual([]);
    expect(db.attachments.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ["is running", { id: 8, status: "RUNNING", finishedAt: null }],
    ["failed", { id: 8, status: "FAILED", finishedAt: SCANNED }],
    ["was never run", null],
  ])(
    "deletes nothing while the latest scan %s, whose orphans may not be",
    async (_label, scan) => {
      const db = fakeDb();
      db.storageScan.findFirst.mockResolvedValue(scan);
      db.storageObject.findMany.mockResolvedValue([
        orphan("uploads/attachments/a.png", "uploads/attachments"),
      ]);

      const result = await deleteOrphanObjects(
        db as any,
        ["uploads/attachments/a.png"],
        false
      );

      expect(result).toEqual({
        dryRun: false,
        deleted: 0,
        bytes: 0,
        skipped: 1,
        failed: 0,
        scanFinishedAt: null,
      });
      expect(db.storageObject.findMany).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    }
  );

  it("tells the dialog when the scan finished, for its warning", async () => {
    const db = fakeDb();
    db.storageObject.findMany.mockResolvedValue([]);

    const result = await deleteOrphanObjects(
      db as any,
      ["uploads/attachments/a.png"],
      true
    );

    expect(result.scanFinishedAt).toBe(SCANNED.toISOString());
  });

  it("changes nothing on a dry run", async () => {
    const db = fakeDb();
    db.storageObject.findMany.mockResolvedValue([
      orphan("uploads/attachments/a.png", "uploads/attachments", 10),
    ]);

    const result = await deleteOrphanObjects(
      db as any,
      ["uploads/attachments/a.png"],
      true
    );

    expect(result).toMatchObject({ dryRun: true, deleted: 1, bytes: 10 });
    expect(send).not.toHaveBeenCalled();
    expect(db.storageObject.deleteMany).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("keeps the record of an object storage would not delete", async () => {
    const db = fakeDb();
    db.storageObject.findMany.mockResolvedValue([
      orphan("uploads/attachments/a.png", "uploads/attachments", 10),
      orphan("uploads/attachments/b.png", "uploads/attachments", 20),
    ]);
    send.mockResolvedValue({
      Errors: [{ Key: "uploads/attachments/b.png", Code: "AccessDenied" }],
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await deleteOrphanObjects(
      db as any,
      ["uploads/attachments/a.png", "uploads/attachments/b.png"],
      false
    );

    expect(result).toMatchObject({ deleted: 1, bytes: 10, failed: 1 });
    expect(db.storageObject.deleteMany).toHaveBeenCalledWith({
      where: { key: { in: ["uploads/attachments/a.png"] } },
    });
    logged.mockRestore();
  });
});
