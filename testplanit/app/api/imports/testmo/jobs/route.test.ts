import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  process.env.AWS_BUCKET_NAME = "bucket";
  return {
    getServerSession: vi.fn(),
    create: vi.fn(),
    enqueue: vi.fn(),
    getCurrentTenantId: vi.fn(),
  };
});

vi.mock("next-auth/next", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/server/db", () => ({
  db: { testmoImportJob: { create: mocks.create } },
}));
vi.mock("~/lib/queues", () => ({
  getTestmoImportQueue: () => ({}),
  TESTMO_IMPORT_QUEUE_NAME: "testmo-imports",
}));
vi.mock("~/lib/auditContextEnqueue", () => ({
  enqueueWithAuditContext: mocks.enqueue,
}));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/multiTenantDb", () => ({
  getCurrentTenantId: mocks.getCurrentTenantId,
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("~/services/imports/testmo/jobPresenter", () => ({
  serializeImportJob: (job: { id: number }) => ({ id: job.id }),
}));

import { POST } from "./route";

const post = (key: unknown) =>
  new NextRequest("http://localhost/api/imports/testmo/jobs", {
    method: "POST",
    body: JSON.stringify({ key, fileName: "export.json", fileSizeBytes: 10 }),
  });

describe("POST /api/imports/testmo/jobs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({
      user: { id: "admin", access: "ADMIN" },
    });
    mocks.create.mockImplementation(async ({ data }) => ({ id: 7, ...data }));
    mocks.getCurrentTenantId.mockReturnValue(undefined);
  });

  it("queues the analysis of an export the upload route stored", async () => {
    const key = "uploads/imports/testmo/0b6f6d1e-export.json";

    const response = await POST(post(key));

    expect(response.status).toBe(201);
    expect(mocks.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        storageKey: key,
        storageBucket: "bucket",
      }),
    });
    expect(mocks.enqueue).toHaveBeenCalledTimes(1);
  });

  it.each([
    "uploads/attachments/1700_ab12_shot.png",
    "uploads/imports/testmo/",
    "uploads/imports/testmo/../attachments/shot.png",
    "uploads/imports/testmo//export.json",
    "uploads/imports/testmo-other/export.json",
    "audit-log-archives/tenant-a/2026.ndjson.gz",
  ])("refuses the key %j and queues nothing", async (key) => {
    const response = await POST(post(key));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "S3 object key is not a Testmo import upload",
    });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  describe("on an instance that names its tenant", () => {
    beforeEach(() => {
      mocks.getCurrentTenantId.mockReturnValue("tenant-a");
    });

    it("queues the analysis of an export in the tenant's own folder", async () => {
      const key = "uploads/imports/testmo/tenant-a/0b6f6d1e-export.json";

      const response = await POST(post(key));

      expect(response.status).toBe(201);
      expect(mocks.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ storageKey: key }),
      });
    });

    it.each([
      "uploads/imports/testmo/0b6f6d1e-export.json",
      "uploads/imports/testmo/tenant-b/0b6f6d1e-export.json",
    ])("refuses the key %j of another instance", async (key) => {
      const response = await POST(post(key));

      expect(response.status).toBe(400);
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.enqueue).not.toHaveBeenCalled();
    });
  });

  it("answers a caller who is no administrator before it looks at the key", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });

    const response = await POST(post("uploads/attachments/shot.png"));

    expect(response.status).toBe(401);
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
