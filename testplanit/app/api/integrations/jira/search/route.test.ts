// Project filter on the Jira issue search: the cases, runs and sessions an
// issue is linked to are listed only from projects the user can open, and
// never with their project id.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const searchIssues = vi.fn();
  class JiraAdapter {
    searchIssues = searchIssues;
  }
  return {
    JiraAdapter,
    searchIssues,
    getServerSession: vi.fn(),
    getAdapter: vi.fn(),
    getUserAccessibleProjects: vi.fn(),
    authFindFirst: vi.fn(),
    issueFindMany: vi.fn(),
  };
});

vi.mock("next-auth/next", () => ({
  getServerSession: mocks.getServerSession,
}));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/integrations/adapters/JiraAdapter", () => ({
  JiraAdapter: mocks.JiraAdapter,
}));
vi.mock("@/lib/integrations/IntegrationManager", () => ({
  IntegrationManager: {
    getInstance: () => ({ getAdapter: mocks.getAdapter }),
  },
}));
vi.mock("~/app/actions/getUserAccessibleProjects", () => ({
  getUserAccessibleProjects: mocks.getUserAccessibleProjects,
}));
vi.mock("@/lib/db", () => ({
  baseDb: {
    userIntegrationAuth: { findFirst: mocks.authFindFirst },
    issue: { findMany: mocks.issueFindMany },
  },
}));

import { GET } from "./route";

const search = () =>
  GET(
    new NextRequest("http://localhost/api/integrations/jira/search?query=pay")
  );

const linkedIssue = {
  id: 70,
  externalId: "PAY-1",
  caseIssues: [
    { case: { id: 1, name: "Open case", projectId: 3 } },
    { case: { id: 2, name: "Hidden case", projectId: 9 } },
  ],
  testRuns: [
    { id: 11, name: "Open run", projectId: 3 },
    { id: 12, name: "Hidden run", projectId: 9 },
  ],
  sessions: [
    { id: 21, name: "Open session", projectId: 3 },
    { id: 22, name: "Hidden session", projectId: 9 },
  ],
};

describe("Jira issue search linked items", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.authFindFirst.mockResolvedValue({ integrationId: 5 });
    mocks.getAdapter.mockResolvedValue(new mocks.JiraAdapter());
    mocks.searchIssues.mockResolvedValue({
      issues: [
        { id: "10001", key: "PAY-1", title: "Payment fails" },
        { id: "10002", key: "PAY-2", title: "Refund fails" },
      ],
      total: 2,
      hasMore: false,
    });
    mocks.issueFindMany.mockResolvedValue([linkedIssue]);
    mocks.getUserAccessibleProjects.mockResolvedValue([{ projectId: 3 }]);
  });

  it("lists the linked items of projects the user can open and leaves out the rest", async () => {
    const response = await search();
    expect(response.status).toBe(200);
    const { issues } = await response.json();
    expect(issues[0].linkedTo).toEqual({
      issueId: 70,
      testCases: [{ id: 1, name: "Open case" }],
      testRuns: [{ id: 11, name: "Open run" }],
      sessions: [{ id: 21, name: "Open session" }],
    });
    expect(issues[1].linkedTo).toBeNull();
    expect(mocks.getUserAccessibleProjects).toHaveBeenCalledWith("u1");
  });

  it("returns no linked item with its project id", async () => {
    const response = await search();
    const body = await response.text();
    expect(body).not.toContain("projectId");
    expect(body).not.toContain("Hidden");
    const { issues } = JSON.parse(body);
    const items = [
      ...issues[0].linkedTo.testCases,
      ...issues[0].linkedTo.testRuns,
      ...issues[0].linkedTo.sessions,
    ];
    expect(items).toHaveLength(3);
    for (const item of items) {
      expect(Object.keys(item)).toEqual(["id", "name"]);
    }
  });

  it("lists no linked item when the user can open none of the projects", async () => {
    mocks.getUserAccessibleProjects.mockResolvedValue([]);
    const response = await search();
    expect(response.status).toBe(200);
    const { issues } = await response.json();
    expect(issues[0].linkedTo).toEqual({
      issueId: 70,
      testCases: [],
      testRuns: [],
      sessions: [],
    });
  });

  it("does not look up the user's projects when none of the found issues exists in TestPlanIt", async () => {
    mocks.issueFindMany.mockResolvedValue([]);
    const response = await search();
    expect(response.status).toBe(200);
    const { issues } = await response.json();
    expect(
      issues.map((issue: { linkedTo: unknown }) => issue.linkedTo)
    ).toEqual([null, null]);
    expect(mocks.getUserAccessibleProjects).not.toHaveBeenCalled();
  });
});
