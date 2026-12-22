import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/server/auth", () => ({
  getServerAuthSession: vi.fn(),
}));

const { mockTransaction, mockDeleteRole } = vi.hoisted(() => ({
  mockTransaction: vi.fn(),
  mockDeleteRole: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: { $transaction: mockTransaction },
}));

vi.mock("~/lib/services/roleDeletion", () => ({
  deleteRoleWithReassignment: mockDeleteRole,
}));

import { getServerAuthSession } from "~/server/auth";
import { POST } from "./route";

const mockSession = vi.mocked(getServerAuthSession);
const TX = { tx: true };

const call = (roleId: string, body: unknown = {}) =>
  POST(
    new NextRequest(`http://localhost/api/admin/roles/${roleId}/delete`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ roleId }) }
  );

const assignments = {
  users: 1,
  userProjectPermissions: 0,
  groupProjectPermissions: 0,
  projectDefaults: 0,
  pendingReviewRequests: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockSession.mockResolvedValue({
    user: { id: "admin-1", access: "ADMIN" },
  } as any);
  mockTransaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(TX));
  mockDeleteRole.mockResolvedValue({ status: "deleted", moved: assignments });
});

describe("POST /api/admin/roles/[roleId]/delete", () => {
  it("refuses a signed-out caller", async () => {
    mockSession.mockResolvedValue(null);

    expect((await call("5")).status).toBe(401);
    expect(mockDeleteRole).not.toHaveBeenCalled();
  });

  it.each(["USER", "PROJECTADMIN", "NONE"])(
    "refuses a caller with %s access",
    async (access) => {
      mockSession.mockResolvedValue({ user: { id: "u-1", access } } as any);

      expect((await call("5", { replacementRoleId: 7 })).status).toBe(403);
      expect(mockDeleteRole).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["a role id that is not a number", "abc", {}],
    ["a replacement that is not a number", "5", { replacementRoleId: "7" }],
    ["a body that is not JSON", "5", "{"],
  ])("rejects %s", async (_label, roleId, body) => {
    expect((await call(roleId, body)).status).toBe(400);
    expect(mockDeleteRole).not.toHaveBeenCalled();
  });

  it("deletes inside one transaction and passes the replacement on", async () => {
    const response = await call("5", { replacementRoleId: 7 });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ moved: assignments });
    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockDeleteRole).toHaveBeenCalledWith(TX, 5, 7);
  });

  it("passes no replacement when none is given", async () => {
    await call("5", {});

    expect(mockDeleteRole).toHaveBeenCalledWith(TX, 5, null);
  });

  it.each([
    [{ status: "not_found" }, 404, undefined],
    [{ status: "is_default" }, 409, "DEFAULT_ROLE"],
    [
      { status: "replacement_required", assignments },
      409,
      "REPLACEMENT_REQUIRED",
    ],
    [{ status: "invalid_replacement" }, 400, undefined],
  ])("maps %o to %i", async (outcome, status, code) => {
    mockDeleteRole.mockResolvedValue(outcome);

    const response = await call("5", { replacementRoleId: 7 });

    expect(response.status).toBe(status);
    expect((await response.json()).code).toBe(code);
  });

  it("answers 500 when the transaction fails", async () => {
    mockTransaction.mockRejectedValue(new Error("boom"));

    expect((await call("5")).status).toBe(500);
  });
});
