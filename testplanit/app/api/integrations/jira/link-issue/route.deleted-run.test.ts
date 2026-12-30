import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  testRuns: vi.fn(),
  testRunResults: vi.fn(),
  testRunStepResults: vi.fn(),
  sessions: vi.fn(),
  sessionResults: vi.fn(),
  service: {
    linkTestRunToJiraIssue: vi.fn(),
    linkTestRunResultToJiraIssue: vi.fn(),
    linkTestRunStepResultToJiraIssue: vi.fn(),
    linkSessionToJiraIssue: vi.fn(),
    linkSessionResultToJiraIssue: vi.fn(),
    unlinkTestRunFromJiraIssue: vi.fn(),
    unlinkTestRunResultFromJiraIssue: vi.fn(),
    unlinkTestRunStepResultFromJiraIssue: vi.fn(),
    unlinkSessionFromJiraIssue: vi.fn(),
    unlinkSessionResultFromJiraIssue: vi.fn(),
    getLinkedJiraIssuesForTestRun: vi.fn(async () => []),
    getLinkedJiraIssuesForTestRunResult: vi.fn(async () => []),
    getLinkedJiraIssuesForTestRunStepResult: vi.fn(async () => []),
    getLinkedJiraIssuesForSession: vi.fn(async () => []),
    getLinkedJiraIssuesForSessionResult: vi.fn(async () => []),
  },
}));

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: "user-1" } })),
}));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/db", () => ({
  baseDb: {
    testRuns: { findFirst: mocks.testRuns },
    testRunResults: { findFirst: mocks.testRunResults },
    testRunStepResults: { findFirst: mocks.testRunStepResults },
    sessions: { findFirst: mocks.sessions },
    sessionResults: { findFirst: mocks.sessionResults },
    issue: { findFirst: vi.fn(async () => null) },
    integration: {
      findUnique: vi.fn(async () => ({ provider: "SIMPLE_URL" })),
    },
  },
}));
vi.mock("@/lib/integrations/services/SyncService", () => ({
  syncService: { performIssueRefresh: vi.fn() },
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: vi.fn(async () => true),
}));
vi.mock("~/lib/services/issueAccess", () => ({
  userMayEditIssues: vi.fn(async () => true),
}));
vi.mock("@/lib/services/jira-link-service", () => ({
  JiraLinkService: mocks.service,
}));

import { DELETE, POST } from "./route";

/** Whether a stored row satisfies an equality-only `where`. */
const matches = (row: any, where: any): boolean =>
  Object.entries(where).every(([key, wanted]) =>
    wanted !== null && typeof wanted === "object"
      ? row[key] != null && matches(row[key], wanted)
      : row[key] === wanted
  );

const parent = (isDeleted: boolean) => ({
  isDeleted,
  projectId: 7,
  isCompleted: false,
});

const targets = [
  ["a test run", "testRunId", "testRuns", "TestRun", parent],
  [
    "a result of a test run",
    "testRunResultId",
    "testRunResults",
    "TestRunResult",
    (isDeleted: boolean) => ({ isDeleted: false, testRun: parent(isDeleted) }),
  ],
  [
    "a step result of a test run",
    "testRunStepResultId",
    "testRunStepResults",
    "TestRunStepResult",
    (isDeleted: boolean) => ({
      isDeleted: false,
      testRunResult: { isDeleted: false, testRun: parent(isDeleted) },
    }),
  ],
  ["a session", "sessionId", "sessions", "Session", parent],
  [
    "a result of a session",
    "sessionResultId",
    "sessionResults",
    "SessionResult",
    (isDeleted: boolean) => ({ isDeleted: false, session: parent(isDeleted) }),
  ],
] as const;

describe.each(targets)(
  "the issue links of %s",
  (_what, field, model, name, stored) => {
    const link = mocks.service[`link${name}ToJiraIssue`];
    const unlink = mocks.service[`unlink${name}FromJiraIssue`];
    const store = (isDeleted: boolean) => {
      const row = { id: 9, ...stored(isDeleted) };
      mocks[model].mockImplementation(async ({ where }) =>
        matches(row, where) ? row : null
      );
    };
    const call = (handler: typeof POST) =>
      handler({
        json: async () => ({
          jiraIssueKey: "QA-1",
          jiraIssueId: "10001",
          integrationId: 3,
          [field]: 9,
        }),
      } as never);

    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("answer 404 and stay unchanged when the run or session is in the trash", async () => {
      store(true);

      for (const handler of [POST, DELETE]) {
        const response = await call(handler);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "Not found" });
      }
      expect(link).not.toHaveBeenCalled();
      expect(unlink).not.toHaveBeenCalled();
    });

    it("can be changed while the run or session is live", async () => {
      store(false);

      expect((await call(POST)).status).toBe(200);
      expect((await call(DELETE)).status).toBe(200);
      expect(link).toHaveBeenCalledTimes(1);
      expect(unlink).toHaveBeenCalledTimes(1);
    });
  }
);
