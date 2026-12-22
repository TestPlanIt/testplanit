import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  resolveAreaAddEditProjectIds: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: { user: { findUnique: mocks.findUnique } },
}));
vi.mock("~/lib/authContext", () => ({
  resolveAreaAddEditProjectIds: mocks.resolveAreaAddEditProjectIds,
}));

import {
  resolveRestrictedFieldProjects,
  writeMayReachFieldValues,
} from "./restrictedFieldAccess";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("writeMayReachFieldValues", () => {
  it("says yes to the result and session models written directly", () => {
    expect(
      writeMayReachFieldValues(["resultFieldValues", "create"], { data: {} })
    ).toBe(true);
    expect(
      writeMayReachFieldValues(["sessionFieldValues", "update"], null)
    ).toBe(true);
  });

  it("says yes when the values are nested under another model, at any depth", () => {
    expect(
      writeMayReachFieldValues(["sessions", "update"], {
        where: { id: 1 },
        data: {
          sessionResults: {
            create: { resultFieldValues: { create: [{ fieldId: 7 }] } },
          },
        },
      })
    ).toBe(true);
  });

  it("says yes to an operation of a transaction that names the model", () => {
    expect(
      writeMayReachFieldValues(
        ["$transaction", "sequential"],
        [{ model: "ResultFieldValues", op: "create", args: { data: {} } }]
      )
    ).toBe(true);
  });

  it("says yes to a test case's field values, written directly or under the case", () => {
    expect(
      writeMayReachFieldValues(["caseFieldValues", "deleteMany"], {
        where: { testCaseId: 1 },
      })
    ).toBe(true);
    expect(
      writeMayReachFieldValues(["repositoryCases", "update"], {
        where: { id: 1 },
        data: { caseFieldValues: { create: [{ fieldId: 7, value: "x" }] } },
      })
    ).toBe(true);
  });

  it("says no to a write that names none of them", () => {
    expect(
      writeMayReachFieldValues(["repositoryCases", "update"], {
        where: { id: 1 },
        data: { name: "Login" },
      })
    ).toBe(false);
  });
});

describe("resolveRestrictedFieldProjects", () => {
  it("asks the ladder for the three restricted-field areas with the user's own access and role", async () => {
    const user = { id: "user-1", access: "USER", roleId: 4 };
    const answer = new Map([["SessionsRestrictedFields", new Set([10])]]);
    mocks.findUnique.mockResolvedValue(user);
    mocks.resolveAreaAddEditProjectIds.mockResolvedValue(answer);

    expect(await resolveRestrictedFieldProjects("user-1")).toBe(answer);
    expect(mocks.resolveAreaAddEditProjectIds).toHaveBeenCalledWith(user, [
      "SessionsRestrictedFields",
      "TestRunResultRestrictedFields",
      "TestCaseRestrictedFields",
    ]);
  });

  it("answers no project for a user that no longer exists", async () => {
    mocks.findUnique.mockResolvedValue(null);

    expect((await resolveRestrictedFieldProjects("gone")).size).toBe(0);
    expect(mocks.resolveAreaAddEditProjectIds).not.toHaveBeenCalled();
  });
});
