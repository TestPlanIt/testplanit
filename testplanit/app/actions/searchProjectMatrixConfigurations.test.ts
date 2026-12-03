import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queryRawUnsafe: vi.fn(),
  getServerAuthSession: vi.fn(),
  userHasProjectAccess: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: { $queryRawUnsafe: mocks.queryRawUnsafe },
}));
vi.mock("~/server/auth", () => ({
  getServerAuthSession: mocks.getServerAuthSession,
}));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mocks.userHasProjectAccess,
}));

import { searchProjectMatrixConfigurations } from "./searchProjectMatrixConfigurations";

describe("searchProjectMatrixConfigurations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.userHasProjectAccess.mockResolvedValue(true);
    mocks.queryRawUnsafe
      .mockResolvedValueOnce([{ count: 1n }])
      .mockResolvedValueOnce([{ id: 4, name: "Chrome" }]);
  });

  it("answers nothing without a session", async () => {
    mocks.getServerAuthSession.mockResolvedValue(null);
    expect(await searchProjectMatrixConfigurations(3, "", 0, 20)).toEqual({
      results: [],
      total: 0,
    });
    expect(mocks.queryRawUnsafe).not.toHaveBeenCalled();
  });

  it("answers nothing for a project the user cannot open", async () => {
    mocks.userHasProjectAccess.mockResolvedValue(false);
    expect(await searchProjectMatrixConfigurations(3, "", 0, 20)).toEqual({
      results: [],
      total: 0,
    });
    expect(mocks.userHasProjectAccess).toHaveBeenCalledWith({ id: "u1" }, 3);
    expect(mocks.queryRawUnsafe).not.toHaveBeenCalled();
  });

  it("passes paging as bound parameters, never as SQL text", async () => {
    const injected = '(SELECT 1 FROM "User")--' as unknown as number;

    await searchProjectMatrixConfigurations(3, "chr", injected, injected);

    const [sql, ...params] = mocks.queryRawUnsafe.mock.calls[1];
    expect(sql).not.toContain("SELECT 1");
    expect(sql).toContain("LIMIT $3 OFFSET $4");
    expect(params).toEqual([3, "%chr%", 1, 0]);
  });

  it("caps the page size and keeps whole pages", async () => {
    await searchProjectMatrixConfigurations(3, "", 2.7, 5000);

    const [sql, ...params] = mocks.queryRawUnsafe.mock.calls[1];
    expect(sql).toContain("LIMIT $2 OFFSET $3");
    expect(params).toEqual([3, 100, 200]);
  });
});
