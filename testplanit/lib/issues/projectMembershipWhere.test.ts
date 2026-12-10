import { describe, expect, it } from "vitest";

import {
  collectIssueProjectIds,
  issueInProjectWhere,
} from "./projectMembershipWhere";

describe("issueInProjectWhere", () => {
  // Which links count is decided in the IssueProjectVisibility view; the
  // live-database suite issue-project-visibility-view checks each of them.
  it("asks the visibility view for the project", () => {
    expect(issueInProjectWhere(7)).toEqual({
      projectVisibility: { some: { projectId: 7 } },
    });
  });

  it("returns a fresh object each call so callers can spread it safely", () => {
    expect(issueInProjectWhere(1)).not.toBe(issueInProjectWhere(1));
  });
});

describe("collectIssueProjectIds", () => {
  it("unions the home project, memberships, and every link's project", () => {
    const ids = collectIssueProjectIds({
      projectId: 1,
      projectMemberships: [{ projectId: 2 }, { projectId: 1 }],
      caseIssues: [{ case: { projectId: 3 } }],
      milestoneIssues: [{ milestone: { projectId: 4 } }],
      sessions: [{ projectId: 5 }],
      sessionResults: [{ session: { projectId: 6 } }],
      testRuns: [{ projectId: 7 }],
      testRunResults: [{ testRun: { projectId: 8 } }],
      testRunStepResults: [{ testRunResult: { testRun: { projectId: 9 } } }],
    });
    expect([...ids].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("ignores missing relations and null projects", () => {
    const ids = collectIssueProjectIds({
      projectId: null,
      caseIssues: [{ case: null }],
      testRunStepResults: [{ testRunResult: null }],
    });
    expect(ids.size).toBe(0);
  });
});
