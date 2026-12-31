import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { records, plan, remove, audit, trashModel } = vi.hoisted(() => ({
  records: {
    findUnique: vi.fn(),
    delete: vi.fn(),
  },
  plan: vi.fn(),
  remove: vi.fn(),
  audit: vi.fn(),
  trashModel: { name: "Attachments" },
}));

vi.mock("~/lib/services/adminAttachmentActions", () => ({
  planAttachmentFiles: plan,
  removePlannedAttachmentFiles: remove,
}));
vi.mock("~/lib/auditContextWrappers", () => ({
  withAuditContext: (handler: unknown) => handler,
}));
vi.mock("~/lib/services/auditLog", () => ({ captureAuditEvent: audit }));
vi.mock("~/lib/services/runCaseStatusSync", () => ({
  syncRunCaseStatusAfterResultRemoval: vi.fn(),
}));
vi.mock("~/server/db", () => ({ db: { attachments: records } }));
vi.mock("../../shared", () => ({
  checkAdminAuth: vi.fn().mockResolvedValue({ userId: "admin" }),
  getTrashModel: () => ({
    modelName: trashModel.name,
    idType: "Int",
    model: records,
  }),
}));

import { DELETE } from "./route";

const row = {
  id: 7,
  isDeleted: true,
  name: "a.png",
  url: "/api/storage/uploads/attachments/a.png",
  mimeType: "image/png",
  size: BigInt(1000),
};

const filePlan = {
  remove: [
    {
      key: "uploads/attachments/a.png",
      urls: ["/api/storage/uploads/attachments/a.png"],
      bytes: 1000,
    },
  ],
  refused: [],
  shared: 0,
  inVersions: 0,
};

function purge() {
  return DELETE(
    new NextRequest(`http://localhost/api/admin/trash/${trashModel.name}/7`, {
      method: "DELETE",
    }),
    { params: Promise.resolve({ itemType: trashModel.name, itemId: "7" }) }
  );
}

describe("DELETE /api/admin/trash/[itemType]/[itemId] — attachment files", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    trashModel.name = "Attachments";
    records.findUnique.mockResolvedValue(row);
    records.delete.mockResolvedValue(row);
    plan.mockResolvedValue(filePlan);
    remove.mockResolvedValue(0);
  });

  it("plans the stored file while the row exists, deletes the row, then removes the file", async () => {
    const response = await purge();

    expect(response.status).toBe(200);
    expect(plan).toHaveBeenCalledWith([row], { countVersions: false });
    expect(remove).toHaveBeenCalledWith(filePlan);
    const [planned] = plan.mock.invocationCallOrder;
    const [deleted] = records.delete.mock.invocationCallOrder;
    const [removed] = remove.mock.invocationCallOrder;
    expect(planned!).toBeLessThan(deleted!);
    expect(deleted!).toBeLessThan(removed!);
  });

  it("records the stored keys it deletes and the ones it leaves", async () => {
    plan.mockResolvedValue({
      ...filePlan,
      refused: ["uploads/avatars/user-1.png"],
    });

    await purge();

    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "DELETE",
        entityType: "Attachments",
        entityId: "7",
        metadata: {
          operation: "permanent_delete",
          purgedFromTrash: true,
          storageKeys: ["uploads/attachments/a.png"],
          keptStorageKeys: ["uploads/avatars/user-1.png"],
        },
      })
    );
  });

  it("answers success when storage would not give the file up", async () => {
    remove.mockResolvedValue(1);

    const response = await purge();

    expect(response.status).toBe(200);
    expect(records.delete).toHaveBeenCalled();
  });

  it("answers success when the file cannot be removed from storage", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    remove.mockRejectedValue(new Error("storage is down"));

    const response = await purge();

    expect(response.status).toBe(200);
    expect(records.delete).toHaveBeenCalled();
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it("keeps the row when the stored file cannot be planned", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    plan.mockRejectedValue(new Error("database is down"));

    const response = await purge();

    expect(response.status).toBe(500);
    expect(records.delete).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  it("plans no stored file for another kind of record", async () => {
    trashModel.name = "Tags";
    records.findUnique.mockResolvedValue({ id: 7, isDeleted: true, name: "t" });

    const response = await purge();

    expect(response.status).toBe(200);
    expect(records.delete).toHaveBeenCalled();
    expect(plan).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(audit.mock.calls[0]![0].metadata).toEqual({
      operation: "permanent_delete",
      purgedFromTrash: true,
    });
  });
});
