import { describe, expect, it } from "vitest";
import {
  buildUploadKey,
  hasNoAccessLevel,
  isAvatarKeyOf,
  mayStoreUploads,
  sanitizeFileName,
  sanitizeKeyPrefix,
  storedObjectHeaders,
  validateUpload,
} from "./storageUploads";

describe("sanitizeKeyPrefix", () => {
  it("keeps only letters, digits, underscore and hyphen", () => {
    expect(sanitizeKeyPrefix("../../a b/c-d_e")).toBe("abc-d_e");
  });

  it("treats null and undefined as empty", () => {
    expect(sanitizeKeyPrefix(null)).toBe("");
    expect(sanitizeKeyPrefix(undefined)).toBe("");
  });

  it("caps the prefix at 64 characters", () => {
    expect(sanitizeKeyPrefix("a".repeat(100))).toHaveLength(64);
  });
});

describe("sanitizeFileName", () => {
  it("drops directory segments from either separator", () => {
    expect(sanitizeFileName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFileName("C:\\Users\\me\\shot.png")).toBe("shot.png");
  });

  it("replaces unsafe characters and leading dots", () => {
    expect(sanitizeFileName("..my file?.png")).toBe("my_file_.png");
  });

  it("keeps the extension when truncating a long name", () => {
    const name = sanitizeFileName(`${"a".repeat(300)}.png`);
    expect(name).toHaveLength(128);
    expect(name.endsWith(".png")).toBe(true);
  });

  it("falls back to 'file' when nothing usable remains", () => {
    expect(sanitizeFileName("../")).toBe("file");
    expect(sanitizeFileName("")).toBe("file");
  });
});

describe("buildUploadKey", () => {
  it("places the key in the type's folder", () => {
    expect(buildUploadKey("avatar", "u1", "me.png")).toMatch(
      /^uploads\/avatars\/u1_\d+_[0-9a-f]{32}_me\.png$/
    );
  });

  it("omits the separator without a prefix and the name without a file", () => {
    expect(buildUploadKey("attachment")).toMatch(
      /^uploads\/attachments\/\d+_[0-9a-f]{32}$/
    );
  });

  it("gives every key its own random part", () => {
    const keys = new Set(
      Array.from({ length: 50 }, () => buildUploadKey("attachment", "u1"))
    );
    expect(keys.size).toBe(50);
  });
});

describe("uploads of an account without an access level", () => {
  it.each([
    ["NONE", true],
    [undefined, true],
    [null, true],
    ["USER", false],
    ["PROJECTADMIN", false],
    ["ADMIN", false],
  ])("access %s has no access level: %s", (access, expected) => {
    expect(hasNoAccessLevel(access)).toBe(expected);
  });

  it("stores nothing, an avatar included", () => {
    expect(mayStoreUploads("NONE")).toBe(false);
    expect(mayStoreUploads(undefined)).toBe(false);
    expect(mayStoreUploads(null)).toBe(false);
  });

  it("leaves uploads open to an account with an access level", () => {
    for (const access of ["USER", "PROJECTADMIN", "ADMIN"]) {
      expect(mayStoreUploads(access)).toBe(true);
    }
  });

  it("recognizes an avatar stored under an id", () => {
    expect(isAvatarKeyOf("none1", "uploads/avatars/none1_1_a.png")).toBe(true);
    expect(isAvatarKeyOf("none1", "uploads/avatars/none12_1_a.png")).toBe(
      false
    );
    expect(isAvatarKeyOf("none1", "uploads/avatars/none1")).toBe(false);
    expect(isAvatarKeyOf("none1", "uploads/attachments/none1_1_a.png")).toBe(
      false
    );
    expect(isAvatarKeyOf("", "uploads/avatars/_1_a.png")).toBe(false);
  });
});

describe("validateUpload", () => {
  it("rejects non-images for image-only types", () => {
    const file = new File(["x"], "x.html", { type: "text/html" });
    expect(validateUpload(file, "project-icon")).toBe(
      "Only image files are allowed."
    );
  });

  it("accepts any type for attachments", () => {
    const file = new File(["x"], "x.zip", { type: "application/zip" });
    expect(validateUpload(file, "attachment")).toBeNull();
  });

  it("rejects files over the type's limit", () => {
    const file = new File([new ArrayBuffer(3 * 1024 * 1024)], "a.png", {
      type: "image/png",
    });
    expect(validateUpload(file, "avatar")).toContain("2MB");
  });
});

describe("storedObjectHeaders", () => {
  it.each([
    ["image/png"],
    ["image/jpeg"],
    ["application/pdf"],
    ["text/plain"],
    ["video/mp4"],
    ["audio/mpeg"],
  ])("stores %s to be shown inline", (type) => {
    expect(storedObjectHeaders(type)).toEqual({ contentType: type });
  });

  it.each([
    ["text/html"],
    ["image/svg+xml"],
    ["application/xhtml+xml"],
    ["text/xml"],
    ["application/javascript"],
    ["application/zip"],
  ])("stores %s as a download", (type) => {
    expect(storedObjectHeaders(type)).toEqual({
      contentType: type,
      contentDisposition: "attachment",
    });
  });

  it("drops parameters and case before deciding", () => {
    expect(storedObjectHeaders("Text/HTML; charset=utf-8")).toEqual({
      contentType: "text/html",
      contentDisposition: "attachment",
    });
  });

  it.each([[""], [null], [undefined], ["not a type"], ["text/html\r\nX: y"]])(
    "stores %j as an octet-stream download",
    (type) => {
      expect(storedObjectHeaders(type)).toEqual({
        contentType: "application/octet-stream",
        contentDisposition: "attachment",
      });
    }
  );
});
