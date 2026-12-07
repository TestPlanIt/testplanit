import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Deleting a result takes Delete for Test Run Results on top of being able to
 * change results at all; recording and editing do not ask for Delete.
 */

const mocks = vi.hoisted(() => ({
  areaPermissionsFrom: vi.fn(),
  resolveEffectiveProjectAccess: vi.fn(),
  userHasProjectAccess: vi.fn(),
}));

vi.mock("~/lib/db", () => ({ baseDb: {} }));
vi.mock("~/lib/services/areaPermission", () => ({
  areaPermissionsFrom: mocks.areaPermissionsFrom,
  resolveEffectiveProjectAccess: mocks.resolveEffectiveProjectAccess,
}));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mocks.userHasProjectAccess,
}));

import { userCanDeleteResults, userCanMutateResults } from "./resultGuards";

const context = { testRunCreatedById: "creator", assignedToId: "assignee" };

const grant = (bits: { canAddEdit: boolean; canDelete: boolean }) =>
  mocks.areaPermissionsFrom.mockReturnValue({ ...bits, canClose: false });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveEffectiveProjectAccess.mockResolvedValue({});
  mocks.userHasProjectAccess.mockResolvedValue(true);
});

describe("userCanDeleteResults", () => {
  it("allows a role with Add/Edit and Delete", async () => {
    grant({ canAddEdit: true, canDelete: true });
    expect(await userCanDeleteResults("u1", 7, context)).toBe(true);
  });

  it("refuses a role with Add/Edit and no Delete", async () => {
    grant({ canAddEdit: true, canDelete: false });
    expect(await userCanDeleteResults("u1", 7, context)).toBe(false);
    // The same role still records and edits results.
    expect(await userCanMutateResults("u1", 7, context)).toBe(true);
  });

  it("refuses the run's creator and the case's assignee without Delete", async () => {
    grant({ canAddEdit: false, canDelete: false });
    expect(await userCanDeleteResults("creator", 7, context)).toBe(false);
    expect(await userCanDeleteResults("assignee", 7, context)).toBe(false);
    expect(await userCanMutateResults("creator", 7, context)).toBe(true);
  });

  it("lets the assignee delete with Delete alone, as they may change the result", async () => {
    grant({ canAddEdit: false, canDelete: true });
    expect(await userCanDeleteResults("assignee", 7, context)).toBe(true);
  });

  it("refuses Delete alone to someone who may not change the result", async () => {
    grant({ canAddEdit: false, canDelete: true });
    expect(await userCanDeleteResults("someone-else", 7, context)).toBe(false);
  });
});
