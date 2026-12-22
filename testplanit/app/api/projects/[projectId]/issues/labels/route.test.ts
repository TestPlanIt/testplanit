import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/db", () => ({ baseDb: { $queryRaw: vi.fn() } }));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: vi.fn(),
}));

import { getServerSession } from "next-auth";
import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { GET } from "./route";

const call = (projectId: string) =>
  GET(
    new NextRequest(`http://localhost/api/projects/${projectId}/issues/labels`),
    {
      params: Promise.resolve({ projectId }),
    }
  );

describe("GET /api/projects/[projectId]/issues/labels", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "user-1" },
    } as never);
    vi.mocked(userHasProjectAccess).mockResolvedValue(true);
    vi.mocked(baseDb.$queryRaw).mockResolvedValue([] as never);
  });

  it("refuses a request without a session", async () => {
    vi.mocked(getServerSession).mockResolvedValue(null);

    const response = await call("7");

    expect(response.status).toBe(401);
    expect(baseDb.$queryRaw).not.toHaveBeenCalled();
  });

  it("refuses a project id that is not a positive integer", async () => {
    for (const projectId of ["abc", "0", "-3", "1.5"]) {
      const response = await call(projectId);
      expect(response.status).toBe(400);
    }
    expect(baseDb.$queryRaw).not.toHaveBeenCalled();
  });

  it("refuses a project the user cannot open, without reading any issue", async () => {
    vi.mocked(userHasProjectAccess).mockResolvedValue(false);

    const response = await call("7");

    expect(response.status).toBe(403);
    expect(userHasProjectAccess).toHaveBeenCalledWith({ id: "user-1" }, 7);
    expect(baseDb.$queryRaw).not.toHaveBeenCalled();
  });

  it("returns the project's labels sorted without regard to case", async () => {
    vi.mocked(baseDb.$queryRaw).mockResolvedValueOnce([
      { label: "regression" },
      { label: "Backend" },
      { label: "bug" },
    ] as never);

    const response = await call("7");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      labels: ["Backend", "bug", "regression"],
      colors: {},
    });
  });

  it("returns the colour last synced for each label", async () => {
    vi.mocked(baseDb.$queryRaw)
      .mockResolvedValueOnce([{ label: "bug" }, { label: "P1" }] as never)
      .mockResolvedValueOnce([
        { label: "bug", color: "#d9534f" },
        { label: "P1", color: "#ff0000" },
      ] as never);

    const response = await call("7");

    expect(await response.json()).toEqual({
      labels: ["bug", "P1"],
      colors: { bug: "#d9534f", P1: "#ff0000" },
    });
    const [strings, ...values] = vi.mocked(baseDb.$queryRaw).mock
      .calls[1] as unknown as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join("?");
    expect(values).toEqual([7]);
    expect(sql).toContain("DISTINCT ON (c.label)");
    expect(sql).toContain('i."lastSyncedAt" DESC NULLS LAST');
    expect(sql).toContain('i."isDeleted" = false');
    expect(sql).toContain('i."isRequirement" = false');
  });

  it("scopes the read to the project and to defects that are not deleted", async () => {
    await call("7");

    const [strings, ...values] = vi.mocked(baseDb.$queryRaw).mock
      .calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join("?");
    expect(values).toEqual([7]);
    expect(sql).toContain('v."projectId" = ?');
    expect(sql).toContain('"IssueProjectVisibility"');
    expect(sql).toContain('i."isDeleted" = false');
    expect(sql).toContain('i."isRequirement" = false');
  });
});
