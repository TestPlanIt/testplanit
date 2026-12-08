import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  useProjectPermissions: vi.fn(),
  useFindMany: vi.fn(),
}));

vi.mock("./useProjectPermissions", () => ({
  useProjectPermissions: mocks.useProjectPermissions,
}));
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({ issue: { useFindMany: mocks.useFindMany } }),
}));

import { useCanEditIssues, useLinkableIssueIds } from "./useIssuePermission";

const permission = (canAddEdit: boolean, isLoading = false) =>
  mocks.useProjectPermissions.mockReturnValue({
    permissions: isLoading
      ? null
      : { canAddEdit, canDelete: false, canClose: false },
    isLoading,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useFindMany.mockReturnValue({ data: undefined });
});

describe("useCanEditIssues", () => {
  it("is Add/Edit on Issues in the project", () => {
    permission(true);

    const { result } = renderHook(() => useCanEditIssues(7));

    expect(result.current).toEqual({ canEditIssues: true, isLoading: false });
    expect(mocks.useProjectPermissions).toHaveBeenCalledWith(7, "Issues");
  });

  it("is no while the answer is loading and without the permission", () => {
    permission(false, true);
    expect(renderHook(() => useCanEditIssues(7)).result.current).toEqual({
      canEditIssues: false,
      isLoading: true,
    });

    permission(false);
    expect(
      renderHook(() => useCanEditIssues(7)).result.current.canEditIssues
    ).toBe(false);
  });
});

describe("useLinkableIssueIds", () => {
  it("is every issue for a user with Add/Edit on Issues, without asking which are requirements", () => {
    permission(true);
    const ids = [1, 2, 3];

    const { result } = renderHook(() => useLinkableIssueIds(7, ids));

    expect(result.current).toBe(ids);
    expect(mocks.useFindMany).toHaveBeenCalledWith(expect.anything(), {
      enabled: false,
    });
  });

  it("is the requirements among them for a user without it", () => {
    permission(false);
    mocks.useFindMany.mockReturnValue({ data: [{ id: 2 }] });

    const { result } = renderHook(() => useLinkableIssueIds(7, [1, 2, 3]));

    expect(result.current).toEqual([2]);
    expect(mocks.useFindMany).toHaveBeenCalledWith(
      {
        where: { id: { in: [1, 2, 3] }, isRequirement: true },
        select: { id: true },
      },
      { enabled: true }
    );
  });

  it("is nothing until the requirements have loaded", () => {
    permission(false);

    const { result } = renderHook(() => useLinkableIssueIds(7, [1, 2]));

    expect(result.current).toEqual([]);
  });
});
