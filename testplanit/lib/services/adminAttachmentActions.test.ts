import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  findMany,
  updateMany,
  deleteMany,
  versionRows,
  tableRows,
  lookups,
  urlLookups,
  nameLookupFindsNothing,
  send,
  audit,
} = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateMany: vi.fn(),
  deleteMany: vi.fn(),
  /** The URLs the version-snapshot lookup reports. */
  versionRows: { current: [] as { url: string }[] },
  /** Every attachment row the lookups can find. */
  tableRows: { current: [] as { id: number; url: string }[] },
  /** The file names each lookup by name asked for. */
  lookups: { current: [] as unknown[][] },
  /** The addresses each lookup by address asked for. */
  urlLookups: { current: [] as unknown[][] },
  /** Makes the lookup by name find nothing, whatever the table holds. */
  nameLookupFindsNothing: { current: false },
  send: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("~/server/db", async () => {
  const {
    DummyDriver,
    Kysely,
    PostgresAdapter,
    PostgresIntrospector,
    PostgresQueryCompiler,
  } = await import("kysely");

  // The three names the lookup's SQL reads off an address; the live-database
  // suite checks the SQL itself.
  const lowerAscii = (text: string) =>
    text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  const cutOf = (url: string) =>
    url.split("?")[0]!.split("#")[0]!.replace(/\\/g, "/");
  const lastSegment = (text: string) => text.replace(/^[^]*\//, "");
  const decodeLettersAndDigits = (text: string) =>
    text.replace(/%([0-9A-Fa-f]{2})/g, (escape, hex: string) => {
      const char = String.fromCharCode(parseInt(hex, 16));
      return /[A-Za-z0-9]/.test(char) ? char : escape;
    });
  const nameOf = (url: string) => {
    const cut = cutOf(url);
    const path = cut.replace(/%2[Ff]/g, "/");
    return lowerAscii(
      lastSegment(
        cut.includes("%") ? decodeLettersAndDigits(path) : path
      ).replace(/%[0-9A-Fa-f]{2}|[^A-Za-z0-9]/g, "")
    );
  };
  const escapedNameOf = (url: string) => {
    const cut = cutOf(url);
    return cut.includes("%")
      ? lowerAscii(lastSegment(cut).replace(/[^A-Za-z0-9]/g, ""))
      : null;
  };
  const uncutNameOf = (url: string) =>
    /[?#]/.test(url)
      ? lowerAscii(
          lastSegment(url.replace(/\\/g, "/")).replace(/[^A-Za-z0-9]/g, "")
        )
      : null;

  const perAddress = (rows: { url: string }[]) => {
    const uses = new Map<string, number>();
    for (const row of rows) uses.set(row.url, (uses.get(row.url) ?? 0) + 1);
    return [...uses].map(([url, count]) => ({ url, uses: BigInt(count) }));
  };

  class CannedDriver extends DummyDriver {
    async acquireConnection() {
      return {
        executeQuery: async (compiled: any) => {
          if (!compiled.sql.includes('FROM "Attachments"')) {
            return { rows: versionRows.current };
          }
          const wanted = new Set(
            compiled.parameters.filter(
              (value: unknown) => typeof value === "string"
            )
          );
          if (!compiled.sql.includes('AS "name"')) {
            urlLookups.current.push([...wanted]);
            return {
              rows: perAddress(tableRows.current).filter((row) =>
                wanted.has(row.url)
              ),
            };
          }
          lookups.current.push([...wanted]);
          if (nameLookupFindsNothing.current) return { rows: [] };
          const limit = compiled.parameters.at(-1) as number;
          return {
            rows: perAddress(tableRows.current)
              .map((row) => ({
                name: nameOf(row.url),
                escapedName: escapedNameOf(row.url),
                uncutName: uncutNameOf(row.url),
                url: row.url.length <= 4096 ? row.url : null,
                uses: row.uses,
              }))
              .filter((row) =>
                [row.name, row.escapedName, row.uncutName].some(
                  (name) => name !== null && wanted.has(name)
                )
              )
              .slice(0, limit),
          };
        },
        streamQuery: async function* () {},
      } as any;
    }
  }

  return {
    db: {
      attachments: { findMany, updateMany, deleteMany },
      $qb: new Kysely<any>({
        dialect: {
          createAdapter: () => new PostgresAdapter(),
          createDriver: () => new CannedDriver(),
          createIntrospector: (db) => new PostgresIntrospector(db),
          createQueryCompiler: () => new PostgresQueryCompiler(),
        },
      }),
    },
  };
});
vi.mock("~/lib/s3Client", () => ({ getS3Client: () => ({ send }) }));
vi.mock("~/lib/services/auditLog", () => ({ captureAuditEvent: audit }));

import {
  applyAttachmentAction,
  attachmentActionSchema,
} from "./adminAttachmentActions";

const file = (id: number, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `file-${id}.png`,
  url: `/api/storage/uploads/attachments/file-${id}.png`,
  mimeType: "image/png",
  size: BigInt(1000),
  isDeleted: false,
  testCaseId: null,
  sessionId: null,
  sessionResultsId: null,
  testRunsId: null,
  testRunResultsId: null,
  testRunStepResultId: null,
  junitTestResultId: null,
  issueId: null,
  ...overrides,
});

/**
 * `rows` are the attachments acted on. `others` are attachments outside the
 * action that the lookups can also find.
 */
function stubRows(
  rows: ReturnType<typeof file>[],
  others: { id: number; url: string }[] = []
) {
  findMany.mockResolvedValue(rows);
  tableRows.current = [...rows, ...others].map(({ id, url }) => ({ id, url }));
}

const deletedKeys = () =>
  send.mock.calls.flatMap((call) =>
    call[0].input.Delete
      ? call[0].input.Delete.Objects.map(
          (object: { Key: string }) => object.Key
        )
      : [call[0].input.Key]
  );

const run = (
  action: "detach" | "softDelete" | "restore" | "purge",
  ids: number[],
  dryRun = false
) =>
  applyAttachmentAction(
    attachmentActionSchema.parse({ action, ids, dryRun }),
    "admin-1"
  );

beforeEach(() => {
  vi.clearAllMocks();
  versionRows.current = [];
  tableRows.current = [];
  lookups.current = [];
  urlLookups.current = [];
  nameLookupFindsNothing.current = false;
  // A purge takes its rows out of the table, as the database does.
  deleteMany.mockImplementation(
    async ({ where }: { where: { id: { in: number[] } } }) => {
      tableRows.current = tableRows.current.filter(
        (row) => !where.id.in.includes(row.id)
      );
    }
  );
  send.mockResolvedValue({});
  vi.stubEnv("AWS_BUCKET_NAME", "bucket");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("attachmentActionSchema", () => {
  it("needs a known action and at least one id", () => {
    expect(
      attachmentActionSchema.safeParse({ action: "purge", ids: [] }).success
    ).toBe(false);
    expect(
      attachmentActionSchema.safeParse({ action: "wipe", ids: [1] }).success
    ).toBe(false);
  });
});

describe("applyAttachmentAction", () => {
  it("detaches from whatever the attachment hangs off and records it", async () => {
    stubRows([file(1, { testRunsId: 9 }), file(2)]);

    const result = await run("detach", [1, 2, 3]);

    expect(result.applied).toEqual([1]);
    expect(result.skipped).toEqual([
      { id: 2, reason: "notAttached" },
      { id: 3, reason: "notFound" },
    ]);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1] } },
      data: expect.objectContaining({ testRunsId: null, testCaseId: null }),
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        entityId: "1",
        metadata: expect.objectContaining({
          operation: "detach",
          detachedFrom: { testRunsId: 9 },
        }),
      })
    );
  });

  it("deletes what is live and restores what is deleted", async () => {
    stubRows([file(1), file(2, { isDeleted: true })]);

    const deleted = await run("softDelete", [1, 2]);
    expect(deleted.applied).toEqual([1]);
    expect(deleted.skipped).toEqual([{ id: 2, reason: "alreadyDeleted" }]);
    expect(updateMany).toHaveBeenLastCalledWith({
      where: { id: { in: [1] } },
      data: expect.objectContaining({
        isDeleted: true,
        deletedById: "admin-1",
      }),
    });

    const restored = await run("restore", [1, 2]);
    expect(restored.applied).toEqual([2]);
    expect(updateMany).toHaveBeenLastCalledWith({
      where: { id: { in: [2] } },
      data: { isDeleted: false, deletedAt: null, deletedById: null },
    });
  });

  it("changes nothing on a dry run", async () => {
    stubRows([file(1, { isDeleted: true })]);

    const result = await run("purge", [1], true);

    expect(result.applied).toEqual([1]);
    expect(result.files).toMatchObject({ deleted: 1, bytes: 1000 });
    expect(deleteMany).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("purges only what is already deleted", async () => {
    stubRows([file(1), file(2, { isDeleted: true })]);

    const result = await run("purge", [1, 2]);

    expect(result.applied).toEqual([2]);
    expect(result.skipped).toEqual([{ id: 1, reason: "notDeleted" }]);
    expect(deleteMany).toHaveBeenCalledWith({ where: { id: { in: [2] } } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].input.Bucket).toBe("bucket");
    expect(deletedKeys()).toEqual(["uploads/attachments/file-2.png"]);
  });

  it("looks for other attachments before it deletes the rows, and removes the files after", async () => {
    const order: string[] = [];
    stubRows([file(1, { isDeleted: true })]);
    deleteMany.mockImplementation(async () => {
      order.push(`rows after ${urlLookups.current.length} address lookup`);
      tableRows.current = [];
    });
    send.mockImplementation(async () => {
      order.push("file");
      return {};
    });

    await run("purge", [1]);

    expect(order).toEqual(["rows after 1 address lookup", "file"]);
  });

  it("keeps a file another attachment still uses", async () => {
    const shared = "/api/storage/uploads/attachments/shared.png";
    stubRows(
      [file(1, { isDeleted: true, url: shared }), file(2, { isDeleted: true })],
      [{ id: 3, url: shared }]
    );

    const result = await run("purge", [1, 2]);

    expect(result.applied).toEqual([1, 2]);
    expect(result.files).toMatchObject({ deleted: 1, shared: 1 });
    expect(deletedKeys()).toEqual(["uploads/attachments/file-2.png"]);
  });

  it.each([
    "/api/storage/uploads/attachments/shared.png?x",
    "/api/storage/uploads/attachments/shared.png#x",
    "/api/storage/uploads/attachments/sh%61red.png",
    "/api/storage/uploads%2Fattachments%2Fshared.png",
    "/base/api/storage/uploads/attachments/shared.png",
    "https://elsewhere.example/api/storage/uploads/attachments/shared.png",
  ])(
    "keeps a file another attachment uses when the purged one gives its address as %s",
    async (url) => {
      stubRows(
        [file(1, { isDeleted: true, url })],
        [{ id: 2, url: "/api/storage/uploads/attachments/shared.png" }]
      );

      const result = await run("purge", [1]);

      expect(result.applied).toEqual([1]);
      expect(result.files).toMatchObject({ deleted: 0, bytes: 0, shared: 1 });
      expect(deleteMany).toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    }
  );

  it.each([
    "/base/api/storage/uploads/attachments/shared%20(1).png",
    "https://files.example.com/bucket/uploads/attachments/shared%20%281%29.png",
  ])(
    "keeps a file that an attachment outside the purge addresses as %s",
    async (other) => {
      vi.stubEnv("AWS_ENDPOINT_URL", "https://files.example.com");
      stubRows(
        [
          file(1, {
            isDeleted: true,
            url: "/api/storage/uploads/attachments/shared (1).png",
          }),
        ],
        [{ id: 2, url: other }]
      );

      const result = await run("purge", [1]);

      expect(result.files).toMatchObject({ deleted: 0, shared: 1 });
      expect(send).not.toHaveBeenCalled();
    }
  );

  it("does not take a file with the same name in another folder for the same file", async () => {
    stubRows(
      [file(1, { isDeleted: true })],
      [{ id: 2, url: "/api/storage/uploads/attachments/7/file-1.png" }]
    );

    const result = await run("purge", [1]);

    expect(result.files).toMatchObject({ deleted: 1, shared: 0 });
    expect(deletedKeys()).toEqual(["uploads/attachments/file-1.png"]);
  });

  it("removes a file once when every attachment using it is purged together", async () => {
    const shared = "/api/storage/uploads/attachments/shared.png";
    stubRows([
      file(1, { isDeleted: true, url: shared }),
      file(2, { isDeleted: true, url: shared }),
    ]);

    const result = await run("purge", [1, 2]);

    expect(result.files).toMatchObject({ deleted: 1, bytes: 1000, shared: 0 });
    expect(deletedKeys()).toEqual(["uploads/attachments/shared.png"]);
  });

  it("removes a file once when the purged attachments give its address in two ways", async () => {
    stubRows([
      file(1, {
        isDeleted: true,
        url: "/api/storage/uploads/attachments/shared.png",
      }),
      file(2, {
        isDeleted: true,
        url: "/api/storage/uploads/attachments/shared.png?copy",
      }),
    ]);

    const result = await run("purge", [1, 2]);

    expect(result.applied).toEqual([1, 2]);
    expect(result.files).toMatchObject({ deleted: 1, bytes: 1000, shared: 0 });
    expect(deletedKeys()).toEqual(["uploads/attachments/shared.png"]);
  });

  it("looks for other attachments by the file's name, once per file", async () => {
    stubRows([
      file(1, { isDeleted: true }),
      file(2, {
        isDeleted: true,
        url: "/api/storage/uploads/attachments/file-1.png#again",
      }),
      file(3, {
        isDeleted: true,
        url: "/api/storage/uploads/attachments/9/Report%20(2).PDF",
      }),
    ]);

    await run("purge", [1, 2, 3], true);

    expect(urlLookups.current).toEqual([
      [
        "/api/storage/uploads/attachments/file-1.png",
        "/api/storage/uploads/attachments/file-1.png#again",
        "/api/storage/uploads/attachments/9/Report%20(2).PDF",
      ],
    ]);
    expect(lookups.current).toEqual([["file1png", "report2pdf"]]);
  });

  it.each([
    "/api/storage/uploads/attachments/u_1_100%ad.png",
    "/api/storage/uploads/attachments/sh%61red.png",
    "/api/storage/uploads/attachments/a%2fb%zz.png",
    "/api/storage/uploads/attachments/junit_5_1_shot #2.png",
  ])(
    "keeps a file while a copy with the same address %s stays",
    async (url) => {
      stubRows([file(1, { isDeleted: true, url })], [{ id: 2, url }]);

      const result = await run("purge", [1]);

      expect(result.files).toMatchObject({ deleted: 0, shared: 1 });
      expect(send).not.toHaveBeenCalled();
    }
  );

  it.each([
    "https://s3.us-east-1.amazonaws.com/bucket/uploads/attachments/shared.png",
    "https://bucket.s3.cn-north-1.amazonaws.com.cn/uploads/attachments/shared.png",
    "http://192.168.1.10:9000/testplanit/uploads/attachments/shared.png",
    "https://old-files.example.com/bucket/uploads/attachments/shared.png?X-Amz-Signature=abc",
    "/api/storage/uploads/attachments/SHARED.png",
    "/api/storage/uploads/attachments/sh%61red.png",
    "/api/storage/uploads%2fattachments%2fshared.png",
    "/api/storage/uploads/attachments\\shared.png",
    "/api/storage/uploads/attachments/./shared.png",
    "/api/storage/uploads/x/../attachments/shared.png",
    "/api/storage/uploads/attachments/%2E/shared.png",
    "/api/storage/uploads/attachments/shared.png ",
    "/api/storage/uploads/attachments/sha\tred.png\n",
    `/api/storage/uploads/attachments/shared.png?pad=${"a".repeat(5000)}`,
  ])(
    "keeps a file whose other attachment gives its address as %s",
    async (other) => {
      vi.stubEnv("AWS_ENDPOINT_URL", "");
      vi.stubEnv("AWS_PUBLIC_ENDPOINT_URL", "");
      stubRows(
        [
          file(1, {
            isDeleted: true,
            url: "/api/storage/uploads/attachments/shared.png",
          }),
        ],
        [{ id: 2, url: other }]
      );

      const result = await run("purge", [1]);

      expect(result.files).toMatchObject({ deleted: 0, shared: 1 });
      expect(send).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      "/api/storage/uploads/attachments/junit_5_1_shot%20%232.png",
      "/api/storage/uploads/attachments/junit_5_1_shot #2.png",
    ],
    [
      "/api/storage/uploads/attachments/1_2_My%2520Report.pdf",
      "/api/storage/uploads/attachments/1_2_My%20Report.pdf",
    ],
  ])(
    "keeps a file stored under a raw name when the purged attachment encodes it as %s",
    async (purged, other) => {
      stubRows(
        [file(1, { isDeleted: true, url: purged })],
        [{ id: 2, url: other }]
      );

      const result = await run("purge", [1]);

      expect(result.files).toMatchObject({ deleted: 0, shared: 1 });
      expect(send).not.toHaveBeenCalled();
    }
  );

  it.each([
    [20, { deleted: 20, shared: 0 }],
    [21, { deleted: 0, shared: 21 }],
  ])(
    "compares up to 20 files under one name with another attachment, and keeps more than that uncompared (%i)",
    async (count, expected) => {
      stubRows(
        Array.from({ length: count }, (_, index) =>
          file(index + 1, {
            isDeleted: true,
            url: `/api/storage/uploads/attachments/${index + 1}/same.png`,
          })
        ),
        [
          {
            id: 999,
            url: "/api/storage/uploads/attachments/elsewhere/same.png",
          },
        ]
      );

      const result = await run(
        "purge",
        Array.from({ length: count }, (_, index) => index + 1)
      );

      expect(result.files).toMatchObject(expected);
    }
  );

  it("keeps a file for a copy with the same address even when the lookup by name finds nothing", async () => {
    const url = "/api/storage/uploads/attachments/shared.png";
    nameLookupFindsNothing.current = true;
    stubRows([file(1, { isDeleted: true, url })], [{ id: 2, url }]);

    const result = await run("purge", [1]);

    expect(result.files).toMatchObject({ deleted: 0, shared: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps a file with an undecodable name while another attachment adds a query string to its address", async () => {
    const url = "/api/storage/uploads/attachments/x_1_100%ad.png";
    stubRows(
      [file(1, { isDeleted: true, url })],
      [{ id: 2, url: `${url}?v=1` }]
    );

    const result = await run("purge", [1]);

    expect(result.files).toMatchObject({ deleted: 0, shared: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps a file when only one of the purged spellings of its address has a copy outside the purge", async () => {
    stubRows(
      [
        file(1, {
          isDeleted: true,
          url: "/api/storage/uploads/attachments/shared.png",
        }),
        file(2, {
          isDeleted: true,
          url: "/api/storage/uploads/attachments/sh%61red.png",
        }),
      ],
      [{ id: 3, url: "/api/storage/uploads/attachments/sh%61red.png" }]
    );

    const result = await run("purge", [1, 2]);

    expect(result.files).toMatchObject({ deleted: 0, shared: 1 });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    [19_999, { deleted: 1, shared: 0 }],
    [20_000, { deleted: 0, shared: 1 }],
  ])(
    "compares up to 20,000 addresses a lookup returns, the purged one included, and keeps every file it asked about beyond that (%i others)",
    async (count, expected) => {
      stubRows(
        [
          file(1, {
            isDeleted: true,
            url: "/api/storage/uploads/attachments/purged/same.png",
          }),
        ],
        Array.from({ length: count }, (_, index) => ({
          id: index + 10,
          url: `/api/storage/uploads/attachments/${index}/same.png`,
        }))
      );

      const result = await run("purge", [1], true);

      expect(result.files).toMatchObject(expected);
    }
  );

  it("keeps the files of every name a lookup asked about once it returns more addresses than it compares", async () => {
    stubRows(
      [
        file(1, {
          isDeleted: true,
          url: "/api/storage/uploads/attachments/purged/same.png",
        }),
        file(2, { isDeleted: true }),
      ],
      Array.from({ length: 20_000 }, (_, index) => ({
        id: index + 10,
        url: `/api/storage/uploads/attachments/${index}/same.png`,
      }))
    );

    const result = await run("purge", [1, 2], true);

    expect(result.files).toMatchObject({ deleted: 0, shared: 2 });
  });

  it("never deletes the file a purged link names", async () => {
    stubRows([
      file(1, {
        isDeleted: true,
        mimeType: "text/uri-list",
        url: "/api/storage/uploads/attachments/shared.png",
      }),
    ]);

    const result = await run("purge", [1]);

    expect(result.applied).toEqual([1]);
    expect(result.files).toMatchObject({ deleted: 0, bytes: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it("removes a file when the only other attachment naming it is a link purged with it", async () => {
    const shared = "/api/storage/uploads/attachments/shared.png";
    stubRows([
      file(1, { isDeleted: true, url: shared }),
      file(2, { isDeleted: true, url: shared, mimeType: "text/uri-list" }),
    ]);

    const result = await run("purge", [1, 2]);

    expect(result.applied).toEqual([1, 2]);
    expect(result.files).toMatchObject({ deleted: 1, shared: 0 });
    expect(deletedKeys()).toEqual(["uploads/attachments/shared.png"]);
  });

  it("deletes a file addressed on the configured storage endpoint", async () => {
    vi.stubEnv("AWS_ENDPOINT_URL", "https://files.example.com");
    stubRows([
      file(1, {
        isDeleted: true,
        url: "https://files.example.com/bucket/uploads/attachments/x.png",
      }),
    ]);

    const result = await run("purge", [1]);

    expect(result.files).toMatchObject({ deleted: 1 });
    expect(deletedKeys()).toEqual(["uploads/attachments/x.png"]);
  });

  it("deletes a file addressed on the bucket's own AWS host", async () => {
    vi.stubEnv("AWS_ENDPOINT_URL", "");
    vi.stubEnv("AWS_PUBLIC_ENDPOINT_URL", "");
    stubRows([
      file(1, {
        isDeleted: true,
        url: "https://bucket.s3.us-east-1.amazonaws.com/uploads/attachments/y.png",
      }),
    ]);

    const result = await run("purge", [1]);

    expect(result.files).toMatchObject({ deleted: 1 });
    expect(deletedKeys()).toEqual(["uploads/attachments/y.png"]);
  });

  it("never asks storage to delete an external link", async () => {
    stubRows([
      file(1, {
        isDeleted: true,
        mimeType: "text/uri-list",
        url: "https://example.com/x",
      }),
    ]);

    const result = await run("purge", [1]);

    expect(result.applied).toEqual([1]);
    expect(result.files).toMatchObject({ deleted: 0, bytes: 0 });
    expect(deleteMany).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves a file another host serves where it is", async () => {
    vi.stubEnv("AWS_BUCKET_NAME", "bucket");
    vi.stubEnv("AWS_ENDPOINT_URL", "https://files.example.com");
    stubRows([
      file(1, {
        isDeleted: true,
        url: "https://bucket.s3.us-east-1.amazonaws.com/uploads/attachments/old.png",
      }),
    ]);

    const result = await run("purge", [1]);

    expect(result.applied).toEqual([1]);
    expect(result.files).toMatchObject({ deleted: 0, bytes: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    "/api/storage/uploads/avatars/someone.png",
    "/api/storage/uploads/document-images/diagram.png",
    "/api/storage/uploads/imports/testmo/export.json",
    "/api/storage/uploads/attachments/../avatars/someone.png",
    "/api/storage/uploads/attachments/%2e%2e/avatars/someone.png",
    "/api/storage/audit-log-archives/2026.ndjson.gz",
    "/api/storage/uploads/attachments/x%01y.png",
    "/api/storage/uploads/attachments/x%7Fy.png",
    "/api/storage/uploads/attachments/x%EF%BF%BEy.png",
    "/api/storage/uploads/attachments/x%EF%BF%BFy.png",
    "/api/storage/uploads/attachments/7/---",
  ])(
    "leaves the stored file %s alone when an attachment names it",
    async (url) => {
      const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
      stubRows([file(1, { isDeleted: true, url })]);

      const result = await run("purge", [1]);

      expect(result.applied).toEqual([1]);
      expect(result.files).toMatchObject({ deleted: 0, bytes: 0, shared: 0 });
      expect(deleteMany).toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(lookups.current).toEqual([]);
      expect(urlLookups.current).toEqual([]);
      warned.mockRestore();
    }
  );

  it("logs the key it left in storage, and nothing on a dry run", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    stubRows([
      file(1, {
        isDeleted: true,
        url: "/api/storage/uploads/avatars/someone.png",
      }),
    ]);

    await run("purge", [1], true);
    expect(warned).not.toHaveBeenCalled();

    await run("purge", [1]);
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0]![0]).toContain('"uploads/avatars/someone.png"');
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          storageKeys: [],
          keptStorageKeys: ["uploads/avatars/someone.png"],
        }),
      })
    );
    warned.mockRestore();
  });

  it("counts the files a saved version still shows", async () => {
    const row = file(1, { isDeleted: true });
    stubRows([row]);
    versionRows.current = [{ url: row.url }];

    expect((await run("purge", [1], true)).files).toMatchObject({
      deleted: 1,
      inVersions: 1,
    });
  });

  it("counts a file once when saved versions show two of its addresses", async () => {
    const rows = [
      file(1, { isDeleted: true }),
      file(2, { isDeleted: true, url: `${file(1).url}?copy` }),
    ];
    stubRows(rows);
    versionRows.current = rows.map(({ url }) => ({ url }));

    expect((await run("purge", [1, 2], true)).files).toMatchObject({
      deleted: 1,
      inVersions: 1,
    });
  });

  it("does a large selection in batches with one audit row and bulk storage deletes", async () => {
    const rows = Array.from({ length: 12_000 }, (_, index) =>
      file(index + 1, { isDeleted: true })
    );
    findMany.mockImplementation(async (args: any) => {
      const wanted = new Set(args.where.id.in);
      return rows.filter((row) => wanted.has(row.id));
    });

    const result = await run(
      "purge",
      rows.map((row) => row.id)
    );

    expect(result.applied).toHaveLength(12_000);
    expect(findMany).toHaveBeenCalledTimes(3);
    expect(urlLookups.current.map((urls) => urls.length)).toEqual([
      5_000, 5_000, 2_000,
    ]);
    expect(lookups.current.map((names) => names.length)).toEqual([12_000]);
    expect(audit.mock.calls[0]![0].metadata.storageKeys).toHaveLength(12_000);
    expect(deleteMany).toHaveBeenCalledTimes(3);
    // Storage takes at most 1,000 keys a request.
    expect(send).toHaveBeenCalledTimes(12);
    expect(deletedKeys()).toHaveLength(12_000);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "DELETE",
        entityId: "bulk:12000",
        metadata: expect.objectContaining({
          operation: "permanent_delete",
          bulk: true,
          count: 12_000,
        }),
      })
    );
  });

  it("counts the files storage reports it could not delete", async () => {
    stubRows([file(1, { isDeleted: true }), file(2, { isDeleted: true })]);
    send.mockResolvedValue({
      Errors: [{ Key: "uploads/attachments/file-2.png", Code: "AccessDenied" }],
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await run("purge", [1, 2]);

    expect(result.files).toMatchObject({ deleted: 1, failed: 1 });
    logged.mockRestore();
  });

  it("reports a file storage would not delete, with the row still purged", async () => {
    stubRows([file(1, { isDeleted: true })]);
    send.mockRejectedValue(new Error("denied"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await run("purge", [1]);

    expect(result.applied).toEqual([1]);
    expect(result.files).toMatchObject({ deleted: 0, failed: 1 });
    expect(deleteMany).toHaveBeenCalled();
    logged.mockRestore();
  });
});
