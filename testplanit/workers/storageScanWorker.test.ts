import { Job } from "bullmq";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { runStorageScan, update, updateMany, updateProgress } = vi.hoisted(
  () => ({
    runStorageScan: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    updateProgress: vi.fn(),
  })
);

vi.mock("../lib/services/storageScan", () => ({ runStorageScan }));
vi.mock("../lib/valkey", () => ({ default: null }));
vi.mock("../lib/multiTenantDb", () => ({
  disconnectAllTenantClients: vi.fn(),
  getDbClientForJob: () => ({ storageScan: { updateMany } }),
  isMultiTenantMode: () => false,
  validateMultiTenantJobData: vi.fn(),
}));

import { STORAGE_SCAN_UNAVAILABLE } from "../lib/services/storageScanRules";
import { markScanFailed, processStorageScan } from "./storageScanWorker";

const db = { storageScan: { update } } as any;
const job = {
  id: "job-1",
  data: { scanId: 9 },
  updateProgress,
} as unknown as Job<{ scanId: number }>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MULTI_TENANT_MODE", "");
  vi.stubEnv("INSTANCE_TENANT_ID", "");
  update.mockResolvedValue({});
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("processStorageScan", () => {
  it.each([
    ["MULTI_TENANT_MODE", "true"],
    ["INSTANCE_TENANT_ID", "tenant-a"],
  ])(
    "fails the scan without reading the bucket where tenants share it (%s)",
    async (variable, value) => {
      vi.stubEnv(variable, value);

      await expect(processStorageScan(job, db)).rejects.toThrow(
        STORAGE_SCAN_UNAVAILABLE
      );

      expect(runStorageScan).not.toHaveBeenCalled();
      expect(update).toHaveBeenLastCalledWith({
        where: { id: 9 },
        data: expect.objectContaining({
          status: "FAILED",
          error: STORAGE_SCAN_UNAVAILABLE,
        }),
      });
    }
  );

  it("records what the scan found on its row", async () => {
    runStorageScan.mockImplementation(async (_db, _scanId, onProgress) => {
      await onProgress(1000);
      return {
        objectCount: 1200,
        objectBytes: 5000,
        orphanCount: 30,
        orphanBytes: 700,
        missingCount: 4,
      };
    });

    const result = await processStorageScan(job, db);

    expect(runStorageScan).toHaveBeenCalledWith(db, 9, expect.any(Function));
    expect(result.objectCount).toBe(1200);
    // Progress while it runs, so the page can show the scan moving.
    expect(updateProgress).toHaveBeenCalledWith({ objects: 1000 });
    expect(update).toHaveBeenCalledWith({
      where: { id: 9 },
      data: { objectCount: 1000 },
    });
    expect(update).toHaveBeenLastCalledWith({
      where: { id: 9 },
      data: expect.objectContaining({
        status: "COMPLETED",
        finishedAt: expect.any(Date),
        objectCount: 1200,
        objectBytes: BigInt(5000),
        orphanCount: 30,
        orphanBytes: BigInt(700),
        missingCount: 4,
      }),
    });
  });

  it("marks the scan failed with the reason and rethrows", async () => {
    runStorageScan.mockRejectedValue(new Error("AWS_BUCKET_NAME is not set"));

    await expect(processStorageScan(job, db)).rejects.toThrow(
      "AWS_BUCKET_NAME is not set"
    );
    expect(update).toHaveBeenLastCalledWith({
      where: { id: 9 },
      data: expect.objectContaining({
        status: "FAILED",
        finishedAt: expect.any(Date),
        error: "AWS_BUCKET_NAME is not set",
      }),
    });
  });
});

describe("markScanFailed", () => {
  it("fails a scan whose worker died, and leaves a settled scan alone", async () => {
    updateMany.mockResolvedValue({ count: 1 });

    await markScanFailed(
      { scanId: 9 },
      new Error("job stalled more than allowable limit")
    );

    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 9, status: "RUNNING" },
      data: {
        status: "FAILED",
        finishedAt: expect.any(Date),
        error: "job stalled more than allowable limit",
      },
    });
  });

  it("does not throw when the row cannot be updated", async () => {
    updateMany.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(
      markScanFailed({ scanId: 9 }, new Error("boom"))
    ).resolves.toBeUndefined();
    spy.mockRestore();
  });
});
