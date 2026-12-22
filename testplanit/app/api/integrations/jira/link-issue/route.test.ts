import { beforeEach, describe, expect, it, vi } from "vitest";

// Add/Edit on Issues, which is asked for before an issue is created or a
// link to one is written. `mayEdit` is what the user is taken to have.
const issueAccess = vi.hoisted(() => ({ mayEdit: true }));
vi.mock("~/lib/services/issueAccess", () => ({
  userMayEditIssues: async () => issueAccess.mayEdit,
  userMayLinkIssues: async (
    _userId: string,
    _projectId: number,
    issueIds: readonly number[]
  ) => issueIds.length === 0 || issueAccess.mayEdit,
  resolveIssueProjects: async () => new Set<number>(),
}));
beforeEach(() => {
  issueAccess.mayEdit = true;
});

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  permission: vi.fn(),
  testRun: vi.fn(),
  testRunResult: vi.fn(),
  testCase: vi.fn(),
  issue: vi.fn(),
  integration: vi.fn(),
  refresh: vi.fn(),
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
    issue: { findFirst: mocks.issue },
    integration: { findUnique: mocks.integration },
  },
}));
vi.mock("@/lib/integrations/services/SyncService", () => ({
  syncService: { performIssueRefresh: mocks.refresh },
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
    mocks.issue.mockResolvedValue(null);
    mocks.integration.mockResolvedValue({ provider: "GITLAB" });
    mocks.refresh.mockResolvedValue({ success: true });
    issueAccess.mayEdit = true;
  });

  describe("an issue linked for the first time", () => {
    // The sync is started without being awaited.
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

    it("is synced once, so its type and status show without waiting for a hover", async () => {
      const response = await call(POST, { ...link, testRunId: 42 });
      await settled();

      expect(response.status).toBe(200);
      expect(mocks.refresh).toHaveBeenCalledTimes(1);
      expect(mocks.refresh).toHaveBeenCalledWith("user-1", 3, "10001", {
        minFreshnessSeconds: Number.POSITIVE_INFINITY,
      });
    });

    it("is not synced for a Simple URL integration, which has no tracker", async () => {
      mocks.integration.mockResolvedValue({ provider: "SIMPLE_URL" });

      const response = await call(POST, { ...link, testRunId: 42 });
      await settled();

      expect(response.status).toBe(200);
      expect(mocks.refresh).not.toHaveBeenCalled();
    });

    it("stays linked when the sync fails", async () => {
      mocks.refresh.mockRejectedValue(new Error("tracker down"));
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});

      const response = await call(POST, { ...link, testRunId: 42 });
      await settled();

      expect(response.status).toBe(200);
      expect(mocks.service.linkTestRunToJiraIssue).toHaveBeenCalled();
      expect(logged).toHaveBeenCalled();
      logged.mockRestore();
    });

    it("is not synced when the link is refused", async () => {
      mocks.permission.mockResolvedValue(false);

      const response = await call(POST, { ...link, testRunId: 42 });
      await settled();

      expect(response.status).toBe(403);
      expect(mocks.refresh).not.toHaveBeenCalled();
    });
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

  describe("without Add/Edit on Issues", () => {
    beforeEach(() => {
      issueAccess.mayEdit = false;
    });

    it("refuses to link an issue", async () => {
      const response = await call(POST, { ...link, testRunId: 42 });

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        error:
          "You do not have permission to add or edit issues in this project.",
      });
      expect(mocks.service.linkTestRunToJiraIssue).not.toHaveBeenCalled();
    });

    it("refuses to unlink an issue", async () => {
      const response = await call(DELETE, {
        jiraIssueId: "10001",
        testCaseId: 5,
      });

      expect(response.status).toBe(403);
      expect(mocks.service.unlinkTestCaseFromJiraIssue).not.toHaveBeenCalled();
    });

    it("still links an issue kept as a requirement", async () => {
      mocks.issue.mockResolvedValue({ isRequirement: true });

      const response = await call(POST, { ...link, testRunId: 42 });

      expect(response.status).toBe(200);
      expect(mocks.issue).toHaveBeenCalledWith({
        where: { externalId: "10001", integrationId: 3 },
        select: { isRequirement: true },
      });
      expect(mocks.service.linkTestRunToJiraIssue).toHaveBeenCalled();
    });

    it("still unlinks a requirement", async () => {
      mocks.issue.mockResolvedValue({ isRequirement: true });

      const response = await call(DELETE, {
        jiraIssueId: "10001",
        testCaseId: 5,
      });

      expect(response.status).toBe(200);
      expect(mocks.service.unlinkTestCaseFromJiraIssue).toHaveBeenCalled();
    });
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
