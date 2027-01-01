import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addressMayNameKey,
  isOnAnotherHost,
  isStorageKeyInFolder,
  storageKeyForSrc,
} from "./storageKeys";

describe("storageKeyForSrc", () => {
  beforeEach(() => {
    vi.stubEnv("AWS_BUCKET_NAME", "tpi-bucket");
    vi.stubEnv("AWS_ENDPOINT_URL", "http://rustfs:9000");
    vi.stubEnv("AWS_PUBLIC_ENDPOINT_URL", "https://files.example.com");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads the key from a relative proxy URL", () => {
    expect(storageKeyForSrc("/api/storage/uploads/attachments/a.png")).toBe(
      "uploads/attachments/a.png"
    );
  });

  it("reads the key from a proxy URL under a base path or an origin", () => {
    expect(
      storageKeyForSrc("/testplanit/api/storage/uploads/attachments/a.png")
    ).toBe("uploads/attachments/a.png");
    expect(
      storageKeyForSrc(
        "https://app.example.com/api/storage/uploads/attachments/a%20b.png?v=1"
      )
    ).toBe("uploads/attachments/a b.png");
  });

  it("drops the bucket from a path-style URL on either endpoint", () => {
    expect(
      storageKeyForSrc(
        "https://files.example.com/tpi-bucket/uploads/attachments/a.png"
      )
    ).toBe("uploads/attachments/a.png");
    expect(
      storageKeyForSrc("http://rustfs:9000/tpi-bucket/uploads/a.png?X-Amz=1")
    ).toBe("uploads/a.png");
  });

  it("reads the key from a virtual-hosted AWS URL", () => {
    expect(
      storageKeyForSrc(
        "https://tpi-bucket.s3.us-east-1.amazonaws.com/uploads/attachments/a.png"
      )
    ).toBe("uploads/attachments/a.png");
  });

  it("returns null for URLs outside this instance's storage", () => {
    expect(storageKeyForSrc("https://example.com/some/file.png")).toBeNull();
    expect(
      storageKeyForSrc("https://other.s3.us-east-1.amazonaws.com/a.png")
    ).toBeNull();
    expect(storageKeyForSrc("/api/storage/")).toBeNull();
  });
});

describe("isOnAnotherHost", () => {
  beforeEach(() => {
    vi.stubEnv("AWS_BUCKET_NAME", "b");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is false for app URLs, the proxy route and the configured endpoints", () => {
    vi.stubEnv("AWS_ENDPOINT_URL", "http://rustfs:9000");
    vi.stubEnv("AWS_PUBLIC_ENDPOINT_URL", "https://files.example.com");
    expect(isOnAnotherHost("/api/storage/uploads/a.png")).toBe(false);
    expect(isOnAnotherHost("/images/a.png")).toBe(false);
    expect(
      isOnAnotherHost("https://app.example.com/api/storage/uploads/a.png")
    ).toBe(false);
    expect(isOnAnotherHost("https://files.example.com/b/uploads/a.png")).toBe(
      false
    );
    expect(isOnAnotherHost("http://rustfs:9000/b/uploads/a.png")).toBe(false);
  });

  it("is true for an AWS URL once a custom endpoint is configured", () => {
    vi.stubEnv("AWS_ENDPOINT_URL", "http://rustfs:9000");
    expect(
      isOnAnotherHost("https://b.s3.us-east-1.amazonaws.com/uploads/a.png")
    ).toBe(true);
  });

  it("is false for the bucket's AWS URL when AWS is the storage", () => {
    vi.stubEnv("AWS_ENDPOINT_URL", "");
    expect(
      isOnAnotherHost("https://b.s3.us-east-1.amazonaws.com/uploads/a.png")
    ).toBe(false);
    expect(
      isOnAnotherHost("https://other.s3.us-east-1.amazonaws.com/a.png")
    ).toBe(true);
  });

  it("is true for any other absolute URL", () => {
    expect(isOnAnotherHost("https://placeholder.com/a.png")).toBe(true);
  });
});

describe("isStorageKeyInFolder", () => {
  it("accepts a key inside the folder, with or without a trailing slash", () => {
    expect(
      isStorageKeyInFolder("uploads/attachments/a.png", "uploads/attachments")
    ).toBe(true);
    expect(
      isStorageKeyInFolder("uploads/attachments/a.png", "uploads/attachments/")
    ).toBe(true);
  });

  it("refuses keys in another folder or naming the folder itself", () => {
    expect(
      isStorageKeyInFolder("uploads/avatars/a.png", "uploads/attachments")
    ).toBe(false);
    expect(
      isStorageKeyInFolder(
        "uploads/attachments-old/a.png",
        "uploads/attachments"
      )
    ).toBe(false);
    expect(
      isStorageKeyInFolder("uploads/attachments/", "uploads/attachments")
    ).toBe(false);
  });

  it("refuses keys that could leave the folder", () => {
    for (const key of [
      "uploads/attachments/../avatars/a.png",
      "uploads/attachments/./a.png",
      "uploads/attachments//a.png",
      "uploads/attachments/a\\..\\b.png",
      "uploads/attachments/a\0.png",
    ]) {
      expect(isStorageKeyInFolder(key, "uploads/attachments")).toBe(false);
    }
  });
});

describe("addressMayNameKey", () => {
  const key = "uploads/attachments/7/abc_1700000000000_Report (1).pdf";

  beforeEach(() => {
    vi.stubEnv("AWS_BUCKET_NAME", "bucket");
    vi.stubEnv("AWS_ENDPOINT_URL", "");
    vi.stubEnv("AWS_PUBLIC_ENDPOINT_URL", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    `/api/storage/${key}`,
    `/base/api/storage/${key}?download=1`,
    "/api/storage/uploads/attachments/7/abc_1700000000000_Report%20(1).pdf#page=2",
    "https://bucket.s3.eu-west-1.amazonaws.com/uploads/attachments/7/abc_1700000000000_Report%20%281%29.pdf",
    "https://s3.us-east-1.amazonaws.com/bucket/uploads/attachments/7/abc_1700000000000_Report%20%281%29.pdf",
    "https://bucket.s3.cn-north-1.amazonaws.com.cn/uploads/attachments/7/abc_1700000000000_Report%20%281%29.pdf",
    "http://192.168.1.10:9000/testplanit/uploads/attachments/7/abc_1700000000000_Report%20(1).pdf?X-Amz-Signature=abc",
    "/api/storage/UPLOADS/attachments/7/ABC_1700000000000_report (1).PDF",
    "/api/storage/uploads/attachments/7/%61bc_1700000000000_Report (1).pdf",
    "/api/storage/uploads/attachments\\7\\abc_1700000000000_Report (1).pdf",
    "/api/storage/uploads/attachments/./7/abc_1700000000000_Report (1).pdf",
    "/api/storage/uploads/x/../attachments/7/abc_1700000000000_Report (1).pdf",
    "/api/storage/uploads/attachments/7/%2E/abc_1700000000000_Report (1).pdf",
    "http://oldminio:9000/testplanit/uploads/attachments/./7/abc_1700000000000_Report (1).pdf",
    "/api/storage/uploads/attachments/7/abc_1700000000000_Report (1).pdf ",
    "/api/storage/uploads/attachments/7/abc_17000\t00000000_Report (1).pdf\n",
    key,
  ])("is true for %s", (address) => {
    expect(addressMayNameKey(address, key)).toBe(true);
  });

  it("reads an address stored unencoded, where '#', '?' and '%' belong to the name", () => {
    expect(
      addressMayNameKey(
        "/api/storage/uploads/attachments/junit_5_1_shot #2.png",
        "uploads/attachments/junit_5_1_shot #2.png"
      )
    ).toBe(true);
    expect(
      addressMayNameKey(
        "/api/storage/uploads/attachments/1_2_why?.png",
        "uploads/attachments/1_2_why?.png"
      )
    ).toBe(true);
    expect(
      addressMayNameKey(
        "/api/storage/uploads/attachments/1_2_My%20Report.pdf",
        "uploads/attachments/1_2_My%20Report.pdf"
      )
    ).toBe(true);
  });

  it.each([
    "/api/storage/uploads/attachments/8/abc_1700000000000_Report (1).pdf",
    "/api/storage/uploads/attachments/7/abc_1700000000000_Report(1).pdf",
    "/api/storage/uploads/attachments/7/xabc_1700000000000_Report (1).pdf",
    "/api/storage/uploads/avatars/7/abc_1700000000000_Report (1).pdf",
    "https://example.com/attachments/7/abc_1700000000000_Report (1).pdf",
    "/api/storage/uploads/attachments/7/abc_1700000000000_Report (1).pdf.bak",
    "",
  ])("is false for %s", (address) => {
    expect(addressMayNameKey(address, key)).toBe(false);
  });
});
