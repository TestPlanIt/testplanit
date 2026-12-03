import { describe, expect, it } from "vitest";

import {
  pickStartCase,
  scopeRunCasesToFilter,
  type StartCandidate,
} from "./runExecutionScope";

const runCases = [
  { repositoryCaseId: 10, order: 0 },
  { repositoryCaseId: 20, order: 1 },
  { repositoryCaseId: 30, order: 2 },
  { repositoryCaseId: 40, order: 3 },
];

const ids = (cases: Array<{ repositoryCaseId: number }>) =>
  cases.map((runCase) => runCase.repositoryCaseId);

describe("scopeRunCasesToFilter", () => {
  it("keeps every case while the filtered list is unknown", () => {
    expect(ids(scopeRunCasesToFilter(runCases, null, null))).toEqual([
      10, 20, 30, 40,
    ]);
  });

  it("narrows to the filtered list, in run order", () => {
    expect(ids(scopeRunCasesToFilter(runCases, [40, 20], null))).toEqual([
      20, 40,
    ]);
  });

  it("keeps the open case in place after it drops out of the filter", () => {
    // Case 20 just got a result under an Untested filter: 10 and 40 remain.
    expect(ids(scopeRunCasesToFilter(runCases, [10, 40], 20))).toEqual([
      10, 20, 40,
    ]);
  });

  it("is empty when the filter matches nothing and no case is open", () => {
    expect(scopeRunCasesToFilter(runCases, [], null)).toEqual([]);
  });
});

describe("pickStartCase", () => {
  const candidate = (
    repositoryCaseId: number,
    order: number,
    overrides: Partial<StartCandidate> = {}
  ): StartCandidate => ({
    repositoryCaseId,
    order,
    isUntested: true,
    isAutomated: false,
    isBlocked: false,
    ...overrides,
  });

  it("opens the first untested manual case in run order", () => {
    expect(
      pickStartCase([candidate(30, 2), candidate(10, 0), candidate(20, 1)])
    ).toBe(10);
  });

  it("skips cases that already have a result", () => {
    expect(
      pickStartCase([candidate(10, 0, { isUntested: false }), candidate(20, 1)])
    ).toBe(20);
  });

  it("skips automated cases", () => {
    expect(
      pickStartCase([candidate(10, 0, { isAutomated: true }), candidate(20, 1)])
    ).toBe(20);
  });

  it("skips cases blocked by a prerequisite", () => {
    expect(
      pickStartCase([candidate(10, 0, { isBlocked: true }), candidate(20, 1)])
    ).toBe(20);
  });

  it("falls back to the first case when nothing is left to test", () => {
    expect(
      pickStartCase([
        candidate(20, 1, { isUntested: false }),
        candidate(10, 0, { isAutomated: true }),
      ])
    ).toBe(10);
  });

  it("returns null when there are no cases", () => {
    expect(pickStartCase([])).toBeNull();
  });
});
