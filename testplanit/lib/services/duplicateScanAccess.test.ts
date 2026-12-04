import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  projectFindFirst: vi.fn(),
  userHasAreaPermission: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: { projects: { findFirst: mocks.projectFindFirst } },
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mocks.userHasAreaPermission,
}));

import { userCanScanForDuplicates } from "./duplicateScanAccess";

describe("userCanScanForDuplicates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectFindFirst.mockResolvedValue({ id: 3 });
    mocks.userHasAreaPermission.mockResolvedValue(true);
  });

  it("asks for Add/Edit on the Test Case Repository of a project outside the trash", async () => {
    expect(await userCanScanForDuplicates("u1", 3)).toBe(true);
    expect(mocks.projectFindFirst).toHaveBeenCalledWith({
      where: { id: 3, isDeleted: false },
      select: { id: true },
    });
    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "u1",
      3,
      "TestCaseRepository",
      "canAddEdit"
    );
  });

  it("refuses a user without that permission", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(false);
    expect(await userCanScanForDuplicates("u1", 3)).toBe(false);
  });

  it("refuses a deleted or unknown project, whatever the user's rights", async () => {
    mocks.projectFindFirst.mockResolvedValue(null);
    expect(await userCanScanForDuplicates("admin", 3)).toBe(false);
    expect(mocks.userHasAreaPermission).not.toHaveBeenCalled();
  });
});
