import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth/next", () => ({ getServerSession: vi.fn() }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));

vi.mock("~/lib/db", () => ({
  baseDb: { projects: { findFirst: vi.fn() } },
}));

vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: vi.fn(),
}));

vi.mock("~/lib/services/quickscript-generation", () => ({
  streamQuickScript: vi.fn(),
}));

import { getServerSession } from "next-auth/next";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { streamQuickScript } from "~/lib/services/quickscript-generation";
import { POST } from "./route";

const singleBody = {
  mode: "single",
  caseId: 5,
  projectId: 10,
  templateId: 3,
  caseData: { id: 5, name: "Case", steps: [] },
};

function post(body: unknown) {
  return new NextRequest("http://localhost/api/export/ai-stream", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

describe("POST /api/export/ai-stream", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getServerSession as any).mockResolvedValue({ user: { id: "user-1" } });
    (baseDb.projects.findFirst as any).mockResolvedValue({
      id: 10,
      quickScriptEnabled: true,
    });
    (userHasAreaPermission as any).mockResolvedValue(true);
    (streamQuickScript as any).mockImplementation(async function* () {
      yield { type: "done" };
    });
  });

  it("returns 401 without a session", async () => {
    (getServerSession as any).mockResolvedValue(null);

    const response = await POST(post(singleBody));

    expect(response.status).toBe(401);
    expect(streamQuickScript).not.toHaveBeenCalled();
  });

  it("returns 400 when no project is named", async () => {
    const response = await POST(post({ ...singleBody, projectId: "10" }));

    expect(response.status).toBe(400);
    expect(streamQuickScript).not.toHaveBeenCalled();
  });

  it("refuses a project the caller cannot edit cases in", async () => {
    (userHasAreaPermission as any).mockResolvedValue(false);

    const response = await POST(post(singleBody));

    expect(response.status).toBe(403);
    expect(userHasAreaPermission).toHaveBeenCalledWith(
      "user-1",
      10,
      "TestCaseRepository",
      "canAddEdit"
    );
    expect(streamQuickScript).not.toHaveBeenCalled();
  });

  it("refuses a deleted or missing project", async () => {
    (baseDb.projects.findFirst as any).mockResolvedValue(null);

    const response = await POST(post({ ...singleBody, projectId: 99 }));

    expect(response.status).toBe(403);
    expect(baseDb.projects.findFirst).toHaveBeenCalledWith({
      where: { id: 99, isDeleted: false },
      select: { id: true, quickScriptEnabled: true },
    });
    expect(streamQuickScript).not.toHaveBeenCalled();
  });

  it("refuses a project with QuickScript switched off, before asking about the permission", async () => {
    (baseDb.projects.findFirst as any).mockResolvedValue({
      id: 10,
      quickScriptEnabled: false,
    });

    const response = await POST(post(singleBody));

    expect(response.status).toBe(403);
    expect(userHasAreaPermission).not.toHaveBeenCalled();
    expect(streamQuickScript).not.toHaveBeenCalled();
  });

  it("streams the export for a caller who can edit cases in the project", async () => {
    const response = await POST(post(singleBody));
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    expect(text).toContain('"type":"done"');
    expect(streamQuickScript).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 10, userId: "user-1" })
    );
  });
});
