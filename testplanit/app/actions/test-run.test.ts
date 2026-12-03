import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock dependencies
const mockAggregate = vi.fn();
const mockRunFindFirst = vi.fn();
const mockUserHasProjectAccess = vi.fn();

vi.mock("~/lib/db", () => ({
  baseDb: {
    testRunCases: {
      aggregate: (...args: any[]) => mockAggregate(...args),
    },
    testRuns: {
      findFirst: (...args: any[]) => mockRunFindFirst(...args),
    },
  },
}));

vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: (...args: any[]) => mockUserHasProjectAccess(...args),
}));

const mockGetServerAuthSession = vi.fn();
vi.mock("~/server/auth", () => ({
  getServerAuthSession: () => mockGetServerAuthSession(),
}));

import { getMaxOrderInTestRun } from "./test-run";

describe("test-run actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetServerAuthSession.mockResolvedValue({
      user: { id: "user-123" },
    });
    mockRunFindFirst.mockResolvedValue({ projectId: 7 });
    mockUserHasProjectAccess.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("getMaxOrderInTestRun", () => {
    it("answers nothing about a run in a project the user cannot open", async () => {
      mockUserHasProjectAccess.mockResolvedValue(false);

      const result = await getMaxOrderInTestRun(1);

      expect(result).toEqual({
        success: false,
        error: "Test run not found",
        data: 0,
      });
      expect(mockAggregate).not.toHaveBeenCalled();
    });

    it("answers nothing about a missing or deleted run", async () => {
      mockRunFindFirst.mockResolvedValue(null);

      expect(await getMaxOrderInTestRun(1)).toMatchObject({ success: false });
      expect(mockAggregate).not.toHaveBeenCalled();
    });

    it("should return error when not authenticated", async () => {
      mockGetServerAuthSession.mockResolvedValue(null);

      const result = await getMaxOrderInTestRun(1);

      expect(result).toEqual({
        success: false,
        error: "User not authenticated",
        data: 0,
      });
    });

    it("should return error when user has no id", async () => {
      mockGetServerAuthSession.mockResolvedValue({ user: {} });

      const result = await getMaxOrderInTestRun(1);

      expect(result).toEqual({
        success: false,
        error: "User not authenticated",
        data: 0,
      });
    });

    it("should return max order value", async () => {
      mockAggregate.mockResolvedValue({
        _max: { order: 42 },
      });

      const result = await getMaxOrderInTestRun(123);

      expect(result).toEqual({
        success: true,
        data: 42,
      });
      expect(mockAggregate).toHaveBeenCalledWith({
        where: { testRunId: 123, isDeleted: false },
        _max: { order: true },
      });
    });

    it("should return 0 when no cases exist", async () => {
      mockAggregate.mockResolvedValue({
        _max: { order: null },
      });

      const result = await getMaxOrderInTestRun(1);

      expect(result).toEqual({
        success: true,
        data: 0,
      });
    });

    it("should return error on database failure", async () => {
      mockAggregate.mockRejectedValue(new Error("DB error"));
      const consoleSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      const result = await getMaxOrderInTestRun(1);

      expect(result).toEqual({
        success: false,
        error: "Failed to get max order",
        data: 0,
      });

      consoleSpy.mockRestore();
    });
  });
});
