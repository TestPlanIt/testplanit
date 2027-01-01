import { describe, expect, it } from "vitest";
import { caseAuthorship } from "./caseAuthorship";

const caseRow = {
  creatorId: "case-creator",
  creator: { id: "case-creator" },
  createdAt: "2026-01-01T00:00:00.000Z",
};

const version = (
  n: number,
  creatorId: string,
  createdAt: string,
  isDeleted = false
) => ({ version: n, creatorId, createdAt, isDeleted });

describe("caseAuthorship", () => {
  it("credits the creation to the first version and the update to the current one", () => {
    const result = caseAuthorship({ ...caseRow, currentVersion: 3 }, [
      version(3, "editor-b", "2026-03-01T00:00:00.000Z"),
      version(2, "editor-a", "2026-02-01T00:00:00.000Z"),
      version(1, "author", "2026-01-01T00:00:05.000Z"),
    ]);

    expect(result.created).toEqual({
      userId: "author",
      at: "2026-01-01T00:00:05.000Z",
    });
    expect(result.updated).toEqual({
      userId: "editor-b",
      at: "2026-03-01T00:00:00.000Z",
    });
  });

  it("reads the creation from the first version the case still has", () => {
    const result = caseAuthorship({ ...caseRow, currentVersion: 5 }, [
      version(5, "editor", "2026-05-01T00:00:00.000Z"),
      version(4, "earliest-kept", "2026-04-01T00:00:00.000Z"),
    ]);

    expect(result.created.userId).toBe("earliest-kept");
    expect(result.updated?.userId).toBe("editor");
  });

  it("shows no update while the current version is the first one", () => {
    const result = caseAuthorship({ ...caseRow, currentVersion: 1 }, [
      version(1, "author", "2026-01-01T00:00:00.000Z"),
    ]);

    expect(result.created.userId).toBe("author");
    expect(result.updated).toBeNull();
  });

  it("falls back to the case itself when it has no versions", () => {
    const result = caseAuthorship({ ...caseRow, currentVersion: 1 }, []);

    expect(result.created).toEqual({
      userId: "case-creator",
      at: "2026-01-01T00:00:00.000Z",
    });
    expect(result.updated).toBeNull();
  });

  it("falls back to the case while its versions are still loading", () => {
    const result = caseAuthorship({ ...caseRow, currentVersion: 2 }, undefined);

    expect(result.created.userId).toBe("case-creator");
    expect(result.updated).toBeNull();
  });

  it("shows no update when the current version has no row yet", () => {
    const result = caseAuthorship({ ...caseRow, currentVersion: 3 }, [
      version(2, "editor", "2026-02-01T00:00:00.000Z"),
      version(1, "author", "2026-01-01T00:00:00.000Z"),
    ]);

    expect(result.created.userId).toBe("author");
    expect(result.updated).toBeNull();
  });

  it("leaves deleted versions out", () => {
    const result = caseAuthorship({ ...caseRow, currentVersion: 3 }, [
      version(3, "editor", "2026-03-01T00:00:00.000Z"),
      version(2, "second", "2026-02-01T00:00:00.000Z"),
      version(1, "deleted-first", "2026-01-01T00:00:00.000Z", true),
    ]);

    expect(result.created.userId).toBe("second");
    expect(result.updated?.userId).toBe("editor");
  });
});
