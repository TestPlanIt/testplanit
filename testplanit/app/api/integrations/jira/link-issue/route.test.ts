import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  permission: vi.fn(),
  testRun: vi.fn(),
  testRunResult: vi.fn(),
  testCase: vi.fn(),
  service: {
    linkTestRunToJiraIssue: vi.fn(),
    unlinkTestRunFromJiraIssue: vi.fn(),
    unlinkTestRunResultFromJiraIssue: vi.fn(),
    unlinkTestCaseFromJiraIssue: vi.fn(),
    getLinkedJiraIssuesForTestRun: vi.fn(async () => []),
  },
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.session }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/db", () => ({
  baseDb: {
    testRuns: { findFirst: mocks.testRun },
    testRunResults: { findFirst: mocks.testRunResult },
    repositoryCases: { findFirst: mocks.testCase },
  },
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mocks.permission,
}));
vi.mock("@/lib/services/jira-link-service", () => ({
  JiraLinkService: mocks.service,
}));

import { DELETE, POST } from "./route";

const call = (handler: typeof POST, body: Record<string, unknown>) =>
  handler({ json: async () => body } as never);

const link = {
  jiraIssueKey: "QA-1",
  jiraIssueId: "10001",
  integrationId: 3,
};

describe("/api/integrations/jira/link-issue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.mockResolvedValue({ user: { id: "user-1" } });
    mocks.permission.mockResolvedValue(true);
    mocks.testRun.mockResolvedValue({ projectId: 7, isCompleted: false });
    mocks.testRunResult.mockResolvedValue({
      testRun: { projectId: 7, isCompleted: false },
    });
    mocks.testCase.mockResolvedValue({ projectId: 7 });
  });

  // The service writes through the unrestricted client, so the route decides
  // who may change a record's issue links.
  it("refuses to link for a user without Add/Edit on the record's area", async () => {
    mocks.permission.mockResolvedValue(false);

    const response = await call(POST, { ...link, testRunId: 42 });

    expect(response.status).toBe(403);
    expect(mocks.permission).toHaveBeenCalledWith(
      "user-1",
      7,
      "TestRuns",
      "canAddEdit"
    );
    expect(mocks.service.linkTestRunToJiraIssue).not.toHaveBeenCalled();
  });

  it("refuses to unlink for a user without Add/Edit on the record's area", async () => {
    mocks.permission.mockResolvedValue(false);

    const response = await call(DELETE, {
      jiraIssueId: "10001",
      testCaseId: 5,
    });

    expect(response.status).toBe(403);
    expect(mocks.permission).toHaveBeenCalledWith(
      "user-1",
      7,
      "TestCaseRepository",
      "canAddEdit"
    );
    expect(mocks.service.unlinkTestCaseFromJiraIssue).not.toHaveBeenCalled();
  });

  it("answers 404 for a record that does not exist or is in the trash", async () => {
    mocks.testRun.mockResolvedValue(null);

    const response = await call(POST, { ...link, testRunId: 42 });

    expect(response.status).toBe(404);
    expect(mocks.permission).not.toHaveBeenCalled();
    expect(mocks.service.linkTestRunToJiraIssue).not.toHaveBeenCalled();
  });

  describe("on a completed test run", () => {
    beforeEach(() => {
      mocks.testRun.mockResolvedValue({ projectId: 7, isCompleted: true });
      mocks.testRunResult.mockResolvedValue({
        testRun: { projectId: 7, isCompleted: true },
      });
    });

    it("still links an issue: the links are add-only", async () => {
      const response = await call(POST, { ...link, testRunId: 42 });

      expect(response.status).toBe(200);
      expect(mocks.service.linkTestRunToJiraIssue).toHaveBeenCalled();
    });

    it("refuses to unlink an issue from the run", async () => {
      const response = await call(DELETE, {
        jiraIssueId: "10001",
        testRunId: 42,
      });

      expect(response.status).toBe(409);
      expect((await response.json()).code).toBe("RUN_COMPLETED");
      expect(mocks.service.unlinkTestRunFromJiraIssue).not.toHaveBeenCalled();
    });

    it("refuses to unlink an issue from one of its results", async () => {
      const response = await call(DELETE, {
        jiraIssueId: "10001",
        testRunResultId: 9,
      });

      expect(response.status).toBe(409);
      expect(
        mocks.service.unlinkTestRunResultFromJiraIssue
      ).not.toHaveBeenCalled();
    });
  });

  it("unlinks from an open run for a user who may edit runs", async () => {
    const response = await call(DELETE, {
      jiraIssueId: "10001",
      testRunId: 42,
    });

    expect(response.status).toBe(200);
    expect(mocks.service.unlinkTestRunFromJiraIssue).toHaveBeenCalledWith(
      42,
      "10001"
    );
  });
});
