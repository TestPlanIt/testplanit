import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isTestmoUploadKey, testmoUploadFolder } from "./uploadFolder";

describe("testmoUploadFolder", () => {
  it("is the shared folder on an instance that names no tenant", () => {
    expect(testmoUploadFolder()).toBe("uploads/imports/testmo");
    expect(testmoUploadFolder(null)).toBe("uploads/imports/testmo");
    expect(testmoUploadFolder("")).toBe("uploads/imports/testmo");
  });

  it("is a folder of its own for a tenant", () => {
    expect(testmoUploadFolder("tenant-a")).toBe(
      "uploads/imports/testmo/tenant-a"
    );
  });

  it("keeps a tenant id with path characters inside one folder", () => {
    expect(testmoUploadFolder("a/../b")).toBe("uploads/imports/testmo/a____b");
    expect(testmoUploadFolder("..")).toBe("uploads/imports/testmo/__");
  });
});

describe("isTestmoUploadKey", () => {
  it("accepts an export in the instance's own folder", () => {
    expect(isTestmoUploadKey("uploads/imports/testmo/0b6f-export.json")).toBe(
      true
    );
    expect(
      isTestmoUploadKey(
        "uploads/imports/testmo/tenant-a/0b6f-export.json",
        "tenant-a"
      )
    ).toBe(true);
  });

  it.each([
    "uploads/imports/testmo/0b6f-export.json",
    "uploads/imports/testmo/tenant-b/0b6f-export.json",
    "uploads/imports/testmo/tenant-ab/0b6f-export.json",
    "uploads/imports/testmo/tenant-a/../tenant-b/0b6f-export.json",
    "uploads/imports/testmo/tenant-a/deeper/0b6f-export.json",
    "uploads/imports/testmo/tenant-a/",
    "uploads/attachments/1700_ab12_shot.png",
  ])("refuses %j for the tenant tenant-a", (key) => {
    expect(isTestmoUploadKey(key, "tenant-a")).toBe(false);
  });

  it.each([
    "uploads/attachments/1700_ab12_shot.png",
    "uploads/imports/testmo/",
    "uploads/imports/testmo/../attachments/shot.png",
    "uploads/imports/testmo/tenant-b/0b6f-export.json",
    "uploads/imports/testmo-other/export.json",
    "audit-log-archives/tenant-a/2026.ndjson.gz",
  ])("refuses %j on an instance that names no tenant", (key) => {
    expect(isTestmoUploadKey(key)).toBe(false);
  });
});

describe("the Testmo import worker", () => {
  const source = readFileSync(
    join(__dirname, "../../../workers/testmoImportWorker.ts"),
    "utf8"
  );

  it("reads from storage only through the checked opener, for the job's tenant", () => {
    expect(source).not.toContain("GetObjectCommand");
    expect(source.match(/\bs3Client[.,)]/g)).toHaveLength(1);
    expect(source).toMatch(
      /openTestmoUpload\(s3Client, \{\s*bucket: resolvedBucket,\s*key: importJob\.storageKey,\s*tenantId: job\.data\.tenantId,\s*\}\)/
    );
  });

  it("fails a job with a foreign key before it starts the analysis", () => {
    const analysis = source.indexOf("async function processorInner");
    const refusal = source.indexOf(
      "if (!isTestmoUploadKey(importJob.storageKey, job.data.tenantId)) {"
    );
    const started = source.indexOf('status: "RUNNING"', analysis);

    expect(refusal).toBeGreaterThan(analysis);
    expect(started).toBeGreaterThan(refusal);
    expect(source.slice(refusal, started)).toMatch(
      /status: "FAILED"[\s\S]*return \{ status: "FAILED" \};/
    );
  });
});
