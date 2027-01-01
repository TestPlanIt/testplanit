import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({
  getTranslations:
    async () => (key: string, values?: Record<string, string>) =>
      values ? `${key}(${Object.values(values).join(",")})` : key,
}));

vi.mock("~/lib/db", () => ({
  baseDb: { shareLink: { findUnique: vi.fn() } },
}));

vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: vi.fn(),
}));

import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { generateMetadata } from "./layout";

const share = {
  entityType: "REPORT",
  mode: "PUBLIC",
  title: "Weekly numbers",
  isRevoked: false,
  isDeleted: false,
  expiresAt: null,
  project: { name: "Apollo" },
  entityConfig: { reportType: "test-execution" },
  projectId: 10,
  createdById: "creator-1",
  createdBy: { access: "USER", isActive: true, isDeleted: false },
  snapshot: null,
};

const card = async () => {
  const { title, description } = await generateMetadata({
    params: Promise.resolve({ locale: "en-US", shareKey: "abc123" }),
  });
  return { title, description };
};

const GENERIC = {
  title: "genericTitle(shareReportLabel)",
  description: "shareUnavailable",
};

describe("share link preview card", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (userHasProjectAccess as any).mockResolvedValue(true);
  });

  it("names a public link and its project", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue(share);

    expect(await card()).toEqual({
      title: "Weekly numbers",
      description: "shareInProject(Apollo)",
    });
  });

  it.each([
    ["revoked", { isRevoked: true }],
    ["deleted", { isDeleted: true }],
    ["expired", { expiresAt: new Date("2020-01-01") }],
  ])("names nothing of a %s link", async (_label, change) => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...share,
      ...change,
    });

    expect(await card()).toEqual(GENERIC);
  });

  it("names nothing of a live link whose creator can no longer open the project", async () => {
    (userHasProjectAccess as any).mockResolvedValue(false);
    (baseDb.shareLink.findUnique as any).mockResolvedValue(share);

    expect(await card()).toEqual(GENERIC);
    expect(userHasProjectAccess).toHaveBeenCalledWith({ id: "creator-1" }, 10);
  });

  it("still names a frozen link whose creator is gone", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue({
      ...share,
      createdBy: { ...share.createdBy, isActive: false },
      snapshot: { id: "snapshot-1" },
    });

    expect((await card()).title).toBe("Weekly numbers");
  });

  it("asks for what the rule reads of the link and its creator", async () => {
    (baseDb.shareLink.findUnique as any).mockResolvedValue(share);

    await card();

    expect(
      (baseDb.shareLink.findUnique as any).mock.calls[0][0].select
    ).toMatchObject({
      entityType: true,
      entityConfig: true,
      projectId: true,
      createdById: true,
      createdBy: { select: { access: true, isActive: true, isDeleted: true } },
      snapshot: { select: { id: true } },
    });
  });
});
