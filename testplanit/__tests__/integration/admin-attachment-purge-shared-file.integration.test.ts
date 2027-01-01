// Live-DB proof that an administrator's purge keeps a stored file while an
// attachment outside the purge points at it, in the ways an address has been
// written. The lookups behind it are SQL, so only a database can run them.
//
// Every purge here is a dry run: nothing is deleted and storage is not called.
//
// Run via (the tpi_test scratch database only, never the .env DATABASE_URL):
//   DATABASE_URL=<tpi_test> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/admin-attachment-purge-shared-file.integration.test.ts

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import {
  applyAttachmentAction,
  attachmentActionSchema,
} from "~/lib/services/adminAttachmentActions";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const STAMP = `purge-${Date.now().toString(36)}`;

/** The way the storage SDK writes a key into a presigned address. */
const sdkEscape = (name: string) =>
  encodeURIComponent(name).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );

const proxy = (name: string) => `/api/storage/uploads/attachments/${name}`;

describeIntegration("attachment purge and shared files (live DB)", () => {
  let adminId: string;
  let created: number[] = [];
  let caseNumber = 0;

  /** A file name no other case of this run uses. */
  const uniqueName = (rest: string) => `${STAMP}_${(caseNumber += 1)}_${rest}`;

  async function attachment(
    url: string,
    isDeleted: boolean,
    mimeType = "application/pdf"
  ): Promise<number> {
    const row = await db.attachments.create({
      data: {
        url,
        name: `${STAMP}-attachment`,
        mimeType,
        size: BigInt(1000),
        isDeleted,
        createdById: adminId,
      },
      select: { id: true },
    });
    created.push(row.id);
    return row.id;
  }

  const dryPurge = async (ids: number[]) =>
    (
      await applyAttachmentAction(
        attachmentActionSchema.parse({ action: "purge", ids, dryRun: true }),
        adminId
      )
    ).files;

  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (dbName !== "tpi_test") {
      throw new Error(
        `refusing to run against database "${dbName}": this suite only runs against the tpi_test scratch database`
      );
    }

    vi.stubEnv("AWS_BUCKET_NAME", "bucket");
    vi.stubEnv("AWS_ENDPOINT_URL", "https://files.example.com");
    vi.stubEnv("AWS_PUBLIC_ENDPOINT_URL", "");

    const role = await db.roles.findFirst({
      where: { isDefault: true, isDeleted: false },
    });
    if (!role) throw new Error("Test prerequisite: no default role row");
    const admin = await db.user.create({
      data: {
        email: `${STAMP}-admin@example.com`,
        name: `Purge Admin ${STAMP}`,
        authMethod: "INTERNAL",
        access: "ADMIN",
        accessSource: "MANUAL",
        roleId: role.id,
        password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
      },
      select: { id: true },
    });
    adminId = admin.id;
  });

  afterEach(async () => {
    await db.attachments.deleteMany({ where: { id: { in: created } } });
    created = [];
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    try {
      expect(
        await db.attachments.count({ where: { name: `${STAMP}-attachment` } })
      ).toBe(0);
      if (adminId) await db.user.delete({ where: { id: adminId } });
    } finally {
      await db.$disconnect();
    }
  });

  it.each([
    ["the storage route", (name: string) => proxy(name)],
    [
      "the storage route under a base path",
      (name: string) => `/tp${proxy(name)}`,
    ],
    [
      "the storage route on an absolute origin",
      (name: string) => `https://app.example.com${proxy(name)}`,
    ],
    ["an encoded file name", (name: string) => proxy(encodeURIComponent(name))],
    [
      "an encoded key",
      (name: string) =>
        `/api/storage/${encodeURIComponent(`uploads/attachments/${name}`)}`,
    ],
    ["a query string", (name: string) => `${proxy(name)}?v=1&next=/a/b`],
    ["a fragment", (name: string) => `${proxy(name)}#page=2/3`],
    [
      "the storage endpoint, as the SDK escapes it",
      (name: string) =>
        `https://files.example.com/bucket/uploads/attachments/${sdkEscape(name)}`,
    ],
    [
      "a path-style AWS address this instance does not read as its own",
      (name: string) =>
        `https://s3.us-east-1.amazonaws.com/bucket/uploads/attachments/${sdkEscape(name)}`,
    ],
    [
      "an AWS host outside amazonaws.com",
      (name: string) =>
        `https://bucket.s3.cn-north-1.amazonaws.com.cn/uploads/attachments/${sdkEscape(name)}`,
    ],
    [
      "an endpoint that is no longer configured",
      (name: string) =>
        `http://192.168.1.10:9000/testplanit/uploads/attachments/${sdkEscape(name)}?X-Amz-Signature=abc`,
    ],
    ["other letter case", (name: string) => proxy(name.toUpperCase())],
    [
      "an escaped letter",
      (name: string) =>
        proxy(`%${name.charCodeAt(0).toString(16)}${name.slice(1)}`),
    ],
    [
      "escaped slashes in lower case",
      (name: string) =>
        `/api/storage/uploads%2fattachments%2f${encodeURIComponent(name)}`,
    ],
    [
      "a backslash before the file name",
      (name: string) => `/api/storage/uploads/attachments\\${name}`,
    ],
    [
      "a dot segment",
      (name: string) => `/api/storage/uploads/attachments/./${name}`,
    ],
    [
      "a dot segment on an endpoint that is no longer configured",
      (name: string) =>
        `http://192.168.1.10:9000/testplanit/uploads/x/../attachments/${sdkEscape(name)}`,
    ],
    ["a trailing space", (name: string) => `${proxy(name)} `],
    ["a trailing line break", (name: string) => `${proxy(name)}\n`],
    [
      "a very long query string",
      (name: string) => `${proxy(name)}?pad=${"a".repeat(5000)}`,
    ],
  ])(
    "keeps the file while another attachment gives its address through %s",
    async (_label, spell) => {
      for (const rest of ["report (1).pdf", "café.png"]) {
        const name = uniqueName(rest);
        const purged = await attachment(proxy(name), true);
        const other = await attachment(spell(name), false);

        expect(await dryPurge([purged])).toMatchObject({
          deleted: 0,
          shared: 1,
        });

        await db.attachments.delete({ where: { id: other } });
        expect(await dryPurge([purged])).toMatchObject({
          deleted: 1,
          shared: 0,
        });
      }
    }
  );

  it.each([
    "100%ad.png",
    "sh%61red.png",
    "a%2fb%zz.png",
    "shot #2.png",
    "why?.png",
    "My%20Report.pdf",
    "50% off.png",
  ])(
    "keeps the file while a copy with the same address stays, for the name %s",
    async (rest) => {
      const url = proxy(uniqueName(rest));
      const purged = await attachment(url, true);
      const copy = await attachment(url, false);

      expect(await dryPurge([purged])).toMatchObject({ shared: 1 });

      await db.attachments.delete({ where: { id: copy } });
      expect(await dryPurge([purged])).toMatchObject({ shared: 0 });
    }
  );

  it("keeps a file with an undecodable name while another attachment adds a query string to its address", async () => {
    const url = proxy(uniqueName("100%ad.png"));
    const purged = await attachment(url, true);
    const other = await attachment(`${url}?v=1`, false);

    expect(await dryPurge([purged])).toMatchObject({ deleted: 0, shared: 1 });

    await db.attachments.delete({ where: { id: other } });
    expect(await dryPurge([purged])).toMatchObject({ deleted: 1, shared: 0 });
  });

  it.each([
    ["shot #2.png", "shot%20%232.png"],
    ["why?.png", "why%3F.png"],
    ["My%20Report.pdf", "My%2520Report.pdf"],
    ["100%Accurate.png", "100%25Accurate.png"],
  ])(
    "keeps a file stored under the raw name %s when the purged attachment encodes it",
    async (raw, encoded) => {
      const prefix = uniqueName("");
      const purged = await attachment(proxy(`${prefix}${encoded}`), true);
      const other = await attachment(proxy(`${prefix}${raw}`), false);

      expect(await dryPurge([purged])).toMatchObject({ deleted: 0, shared: 1 });

      await db.attachments.delete({ where: { id: other } });
      expect(await dryPurge([purged])).toMatchObject({ deleted: 1, shared: 0 });
    }
  );

  it("keeps the file whichever way the purged attachment gives its address", async () => {
    const name = uniqueName("report (1).pdf");
    const other = await attachment(proxy(name), false);
    const purged = [
      await attachment(`${proxy(name)}?x`, true),
      await attachment(proxy(sdkEscape(name)), true),
      await attachment(
        `https://elsewhere.example${proxy(encodeURIComponent(name))}#x`,
        true
      ),
    ];

    expect(await dryPurge(purged)).toMatchObject({ deleted: 0, shared: 1 });

    await db.attachments.delete({ where: { id: other } });
    expect(await dryPurge(purged)).toMatchObject({ deleted: 1, shared: 0 });
    for (const id of purged) {
      expect(await dryPurge([id])).toMatchObject({ deleted: 0, shared: 1 });
    }
  });

  it("counts a deleted attachment outside the purge as a use, and a purged link as none", async () => {
    const name = uniqueName("report (1).pdf");
    const purged = await attachment(proxy(name), true);
    const alsoDeleted = await attachment(`${proxy(name)}?copy`, true);
    const link = await attachment(proxy(name), true, "text/uri-list");

    expect(await dryPurge([purged])).toMatchObject({ deleted: 0, shared: 1 });
    expect(await dryPurge([purged, alsoDeleted])).toMatchObject({
      deleted: 0,
      shared: 1,
    });
    expect(await dryPurge([purged, alsoDeleted, link])).toMatchObject({
      deleted: 1,
      shared: 0,
    });
  });

  it("does not take another file with a similar name for the same file", async () => {
    const stem = uniqueName("report");
    const purged = await attachment(proxy(`${stem} (1).pdf`), true);
    await attachment(proxy(`${stem}(1).pdf`), false);
    await attachment(proxy(`7/${stem} (1).pdf`), false);
    await attachment(proxy(`${stem} (1).pdf.bak`), false);
    await attachment(`https://example.com/files/${stem} (1).pdf`, false);

    expect(await dryPurge([purged])).toMatchObject({ deleted: 1, shared: 0 });
  });
});
