import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockSession, mockFind, mockTransaction, mockPreview, mockSave } =
  vi.hoisted(() => ({
    mockSession: vi.fn(),
    mockFind: vi.fn(),
    mockTransaction: vi.fn(),
    mockPreview: vi.fn(),
    mockSave: vi.fn(),
  }));

vi.mock("~/server/auth", () => ({ getServerAuthSession: mockSession }));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: mockTransaction,
}));
vi.mock("~/lib/db", () => ({
  baseDb: { integration: { findFirst: mockFind } },
}));
vi.mock("~/lib/services/connectionGrants", () => ({
  previewIntegrationGrants: mockPreview,
  saveIntegrationGrants: mockSave,
}));

import { baseDb } from "~/lib/db";
import { PUT } from "./route";

const TX = { tx: true };
const COUNTS = { projectLinks: 1, externalProjectLinks: 2 };
const BODY = {
  limitToProjects: true,
  grants: [{ projectId: 3, externalProjects: ["mobile/*"] }],
};

const call = (body: unknown = BODY, query = "", id = "9") =>
  PUT(
    new NextRequest(
      `http://localhost/api/admin/integrations/${id}/grants${query}`,
      {
        method: "PUT",
        body: typeof body === "string" ? body : JSON.stringify(body),
      }
    ),
    { params: Promise.resolve({ id }) }
  );

beforeEach(() => {
  vi.clearAllMocks();
  mockSession.mockResolvedValue({ user: { id: "admin-1", access: "ADMIN" } });
  mockFind.mockResolvedValue({ id: 9 });
  mockTransaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(TX));
  mockPreview.mockResolvedValue(COUNTS);
  mockSave.mockResolvedValue(COUNTS);
});

describe("PUT /api/admin/integrations/[id]/grants", () => {
  it("refuses a signed-out caller", async () => {
    mockSession.mockResolvedValue(null);

    expect((await call()).status).toBe(401);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it.each(["USER", "PROJECTADMIN", "NONE"])(
    "refuses a caller with %s access",
    async (access) => {
      mockSession.mockResolvedValue({ user: { id: "u-1", access } });

      expect((await call()).status).toBe(403);
      expect(mockSave).not.toHaveBeenCalled();
      expect(mockPreview).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["an id that is not a number", BODY, "abc"],
    ["a body that is not JSON", "{", "9"],
    ["a missing switch", { grants: [] }, "9"],
    [
      "a project id that is not a number",
      { limitToProjects: true, grants: [{ projectId: "3" }] },
      "9",
    ],
  ])("rejects %s", async (_label, body, id) => {
    expect((await call(body, "", id)).status).toBe(400);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("answers 404 for a connection that is deleted or missing", async () => {
    mockFind.mockResolvedValue(null);

    expect((await call()).status).toBe(404);
    expect(mockFind.mock.calls[0][0].where).toEqual({
      id: 9,
      isDeleted: false,
    });
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("previews without writing", async () => {
    const response = await call(BODY, "?preview=1");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ switchedOff: COUNTS });
    expect(mockPreview).toHaveBeenCalledWith(baseDb, 9, BODY);
    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("saves inside one transaction and reports what was switched off", async () => {
    const response = await call();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ switchedOff: COUNTS });
    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockSave).toHaveBeenCalledWith(TX, 9, BODY);
    expect(mockPreview).not.toHaveBeenCalled();
  });

  it("answers 500 when the save fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockTransaction.mockRejectedValue(new Error("boom"));

    expect((await call()).status).toBe(500);
  });
});
