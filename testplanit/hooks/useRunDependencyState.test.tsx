import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRunCasesQuery, mockLinksQuery } = vi.hoisted(() => ({
  mockRunCasesQuery: vi.fn(),
  mockLinksQuery: vi.fn(),
}));

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    testRunCases: { useFindMany: mockRunCasesQuery },
    repositoryCaseLink: { useFindMany: mockLinksQuery },
  }),
}));

vi.mock("~/zenstack/schema", () => ({ schema: {} }));

import {
  useRunDependencyState,
  useRunsDependencyState,
} from "./useRunDependencyState";

/**
 * The hook is the client's half of the dependency gate. What matters is
 * that it fetches nothing until the project enforces dependencies, scopes
 * both queries to the run, and resolves the same blocked state the server
 * would.
 */
describe("useRunDependencyState", () => {
  beforeEach(() => {
    mockRunCasesQuery.mockReset();
    mockLinksQuery.mockReset();
    mockRunCasesQuery.mockReturnValue({ data: undefined });
    mockLinksQuery.mockReturnValue({ data: undefined });
  });

  it("leaves both queries disabled and returns an empty map when enforcement is off", () => {
    const { result } = renderHook(() => useRunDependencyState(50, false));

    expect(result.current.size).toBe(0);
    expect(mockRunCasesQuery.mock.calls[0][1]).toEqual({ enabled: false });
    expect(mockLinksQuery.mock.calls[0][1]).toEqual({ enabled: false });
  });

  it("stays disabled without a run id", () => {
    renderHook(() => useRunDependencyState(null, true));
    expect(mockRunCasesQuery.mock.calls[0][1]).toEqual({ enabled: false });
  });

  it("scopes the run cases and the links to the run", () => {
    renderHook(() => useRunDependencyState(50, true));

    expect(mockRunCasesQuery.mock.calls[0][0].where).toEqual({
      testRunId: 50,
      isDeleted: false,
    });
    expect(mockLinksQuery.mock.calls[0][0].where).toEqual({
      type: "DEPENDS_ON",
      isDeleted: false,
      caseA: { testRunCases: { some: { testRunId: 50, isDeleted: false } } },
    });
    expect(mockRunCasesQuery.mock.calls[0][1]).toEqual({ enabled: true });
  });

  it("resolves blocked state keyed by repository case id", () => {
    mockRunCasesQuery.mockReturnValue({
      data: [
        { id: 10, repositoryCaseId: 1, status: { isSuccess: false } },
        { id: 20, repositoryCaseId: 2, status: null },
        { id: 30, repositoryCaseId: 3, status: { isSuccess: true } },
      ],
    });
    mockLinksQuery.mockReturnValue({
      data: [
        { caseAId: 2, caseBId: 1, caseB: { name: "Create order" } },
        { caseAId: 2, caseBId: 9, caseB: { name: "Elsewhere" } },
        { caseAId: 3, caseBId: 1, caseB: { name: "Create order" } },
      ],
    });

    const { result } = renderHook(() => useRunDependencyState(50, true));

    expect(result.current.get(2)).toEqual({
      blockedBy: [
        { testRunCaseId: 10, repositoryCaseId: 1, name: "Create order" },
      ],
      notInRun: [{ repositoryCaseId: 9, name: "Elsewhere" }],
    });
    // 3 depends on 1 too, and 1 has not passed — 3's own pass is irrelevant.
    expect(result.current.get(3)?.blockedBy).toHaveLength(1);
    expect(result.current.has(1)).toBe(false);
  });

  it("returns an empty map until both queries have data", () => {
    mockRunCasesQuery.mockReturnValue({
      data: [{ id: 10, repositoryCaseId: 1, status: null }],
    });
    const { result } = renderHook(() => useRunDependencyState(50, true));
    expect(result.current.size).toBe(0);
  });
});

/**
 * A page listing several configurations shows the same case once per member
 * run. The server gate judges each result against its own run, so each run's
 * rows must be resolved from that run's statuses alone.
 */
describe("useRunsDependencyState", () => {
  beforeEach(() => {
    mockRunCasesQuery.mockReset();
    mockLinksQuery.mockReset();
    mockRunCasesQuery.mockReturnValue({ data: undefined });
    mockLinksQuery.mockReturnValue({ data: undefined });
  });

  it("scopes both queries to the listed runs, whatever their order", () => {
    renderHook(() => useRunsDependencyState([51, 50, 51], true));

    expect(mockRunCasesQuery.mock.calls[0][0].where).toEqual({
      testRunId: { in: [50, 51] },
      isDeleted: false,
    });
    expect(mockLinksQuery.mock.calls[0][0].where).toEqual({
      type: "DEPENDS_ON",
      isDeleted: false,
      caseA: {
        testRunCases: {
          some: { testRunId: { in: [50, 51] }, isDeleted: false },
        },
      },
    });
    expect(mockRunCasesQuery.mock.calls[0][1]).toEqual({ enabled: true });
  });

  it("uses the single-run query for one run, so it shares that run's cache", () => {
    renderHook(() => useRunsDependencyState([50], true));
    expect(mockRunCasesQuery.mock.calls[0][0].where).toEqual({
      testRunId: 50,
      isDeleted: false,
    });
  });

  it("stays disabled with no usable run id", () => {
    const { result } = renderHook(() =>
      useRunsDependencyState([null, undefined, 0], true)
    );
    expect(result.current.size).toBe(0);
    expect(mockRunCasesQuery.mock.calls[0][1]).toEqual({ enabled: false });
    expect(mockLinksQuery.mock.calls[0][1]).toEqual({ enabled: false });
  });

  it("resolves each run from its own statuses", () => {
    // Case 2 depends on case 1. Run 50 has not passed case 1; run 51 has.
    mockRunCasesQuery.mockReturnValue({
      data: [
        { id: 10, testRunId: 50, repositoryCaseId: 1, status: null },
        { id: 20, testRunId: 50, repositoryCaseId: 2, status: null },
        {
          id: 11,
          testRunId: 51,
          repositoryCaseId: 1,
          status: { isSuccess: true },
        },
        { id: 21, testRunId: 51, repositoryCaseId: 2, status: null },
      ],
    });
    mockLinksQuery.mockReturnValue({
      data: [{ caseAId: 2, caseBId: 1, caseB: { name: "Create order" } }],
    });

    const { result } = renderHook(() => useRunsDependencyState([50, 51], true));

    expect(result.current.get(50)?.get(2)?.blockedBy).toEqual([
      { testRunCaseId: 10, repositoryCaseId: 1, name: "Create order" },
    ]);
    expect(result.current.get(51)?.get(2)).toEqual({
      blockedBy: [],
      notInRun: [],
    });
  });

  it("reports a prerequisite missing from one run as not in that run only", () => {
    // Run 51 holds case 2 without its prerequisite.
    mockRunCasesQuery.mockReturnValue({
      data: [
        { id: 10, testRunId: 50, repositoryCaseId: 1, status: null },
        { id: 20, testRunId: 50, repositoryCaseId: 2, status: null },
        { id: 21, testRunId: 51, repositoryCaseId: 2, status: null },
      ],
    });
    mockLinksQuery.mockReturnValue({
      data: [{ caseAId: 2, caseBId: 1, caseB: { name: "Create order" } }],
    });

    const { result } = renderHook(() => useRunsDependencyState([50, 51], true));

    expect(result.current.get(50)?.get(2)?.blockedBy).toHaveLength(1);
    expect(result.current.get(51)?.get(2)).toEqual({
      blockedBy: [],
      notInRun: [{ repositoryCaseId: 1, name: "Create order" }],
    });
  });

  it("keeps the same result while the listed runs do not change", () => {
    mockRunCasesQuery.mockReturnValue({ data: [] });
    mockLinksQuery.mockReturnValue({ data: [] });

    const { result, rerender } = renderHook(() =>
      useRunsDependencyState([50, 51], true)
    );
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
