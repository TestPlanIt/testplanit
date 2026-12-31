// Where tenants share one storage bucket, a scan lists the other tenants'
// files as orphans, so no storage scan route answers there.
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  checkAdminAuth: vi.fn(),
  getStorageScanState: vi.fn(),
  startStorageScan: vi.fn(),
  listStorageObjects: vi.fn(),
  listStorageObjectKeys: vi.fn(),
  deleteOrphanObjects: vi.fn(),
  db: {},
}));

vi.mock("../../trash/shared", () => ({ checkAdminAuth: mocks.checkAdminAuth }));
vi.mock("~/server/db", () => ({ db: mocks.db }));
vi.mock("~/lib/queues", () => ({ getStorageScanQueue: vi.fn() }));
vi.mock("~/lib/multiTenantDb", () => ({ getCurrentTenantId: vi.fn() }));
vi.mock("~/lib/services/storageObjects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/services/storageObjects")>()),
  getStorageScanState: mocks.getStorageScanState,
  startStorageScan: mocks.startStorageScan,
  listStorageObjects: mocks.listStorageObjects,
  listStorageObjectKeys: mocks.listStorageObjectKeys,
}));
vi.mock("~/lib/services/storageScan", () => ({
  deleteOrphanObjects: mocks.deleteOrphanObjects,
}));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import { STORAGE_SCAN_UNAVAILABLE } from "~/lib/services/storageScanRules";
import { POST as deleteObjects } from "./objects/delete/route";
import { GET as listKeys } from "./objects/keys/route";
import { GET as listObjects } from "./objects/route";
import { GET as readScan, POST as startScan } from "./scan/route";

const base = "http://localhost/api/admin/attachments/storage";
const get = (path: string) => new NextRequest(`${base}${path}`);
const post = (path: string, body?: unknown) =>
  new NextRequest(`${base}${path}`, {
    method: "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const everyRoute = () => [
  readScan(get("/scan")),
  startScan(post("/scan")),
  listObjects(get("/objects")),
  listKeys(get("/objects/keys")),
  deleteObjects(post("/objects/delete", { keys: ["uploads/a"], dryRun: true })),
];

describe("storage scan routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MULTI_TENANT_MODE", "");
    vi.stubEnv("INSTANCE_TENANT_ID", "");
    mocks.checkAdminAuth.mockResolvedValue({ userId: "admin" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["INSTANCE_TENANT_ID", "tenant-a"],
    ["MULTI_TENANT_MODE", "true"],
  ])(
    "answer 403 and read nothing on an instance that shares its storage (%s)",
    async (variable, value) => {
      vi.stubEnv(variable, value);

      for (const response of await Promise.all(everyRoute())) {
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          error: STORAGE_SCAN_UNAVAILABLE,
        });
      }

      expect(mocks.getStorageScanState).not.toHaveBeenCalled();
      expect(mocks.startStorageScan).not.toHaveBeenCalled();
      expect(mocks.listStorageObjects).not.toHaveBeenCalled();
      expect(mocks.listStorageObjectKeys).not.toHaveBeenCalled();
      expect(mocks.deleteOrphanObjects).not.toHaveBeenCalled();
    }
  );

  it("give a caller who is no administrator the administrator answer there", async () => {
    vi.stubEnv("INSTANCE_TENANT_ID", "tenant-a");
    mocks.checkAdminAuth.mockImplementation(async () => ({
      error: NextResponse.json(
        { error: "Admin access required" },
        { status: 403 }
      ),
    }));

    for (const response of await Promise.all(everyRoute())) {
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "Admin access required" });
    }
  });

  it("serve an instance with its own storage as before", async () => {
    mocks.getStorageScanState.mockResolvedValue({ scan: null, folders: [] });
    mocks.startStorageScan.mockResolvedValue({ started: true, scanId: 4 });
    mocks.listStorageObjects.mockResolvedValue({ objects: [], total: 0 });
    mocks.listStorageObjectKeys.mockResolvedValue(["uploads/a"]);
    mocks.deleteOrphanObjects.mockResolvedValue({ dryRun: true, deleted: 1 });

    const [scan, started, objects, keys, deleted] =
      await Promise.all(everyRoute());

    expect(scan.status).toBe(200);
    expect(await scan.json()).toEqual({ scan: null, folders: [] });
    expect(started.status).toBe(200);
    expect(mocks.startStorageScan).toHaveBeenCalledWith("admin");
    expect(objects.status).toBe(200);
    expect(mocks.listStorageObjects).toHaveBeenCalledTimes(1);
    expect(await keys.json()).toEqual({ keys: ["uploads/a"] });
    expect(deleted.status).toBe(200);
    expect(mocks.deleteOrphanObjects).toHaveBeenCalledWith(
      mocks.db,
      ["uploads/a"],
      true
    );
  });
});
