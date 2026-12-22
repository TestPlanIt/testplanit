import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  trackerIssueReadScope: vi.fn(),
  getAdapter: vi.fn(),
  getIssue: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/services/projectAccess", () => ({
  trackerIssueReadScope: mocks.trackerIssueReadScope,
}));
vi.mock("@/lib/integrations/IntegrationManager", () => ({
  IntegrationManager: {
    getInstance: () => ({ getAdapter: mocks.getAdapter }),
  },
}));

import { GET } from "./route";

const request = (query: string) =>
  new NextRequest(
    `http://localhost/api/integrations/jira/issue-details${query}`
  );

describe("GET /api/integrations/jira/issue-details", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getServerSession.mockResolvedValue({ user: { id: "user-1" } });
    mocks.trackerIssueReadScope.mockResolvedValue({
      unrestricted: true,
      refs: new Set<string>(),
      defaultRef: null,
    });
    mocks.getAdapter.mockResolvedValue({ getIssue: mocks.getIssue });
    mocks.getIssue.mockResolvedValue({
      key: "TP-1",
      title: "Login fails",
      description: "",
      status: "Done",
    });
  });

  it("returns the issue to a user who may read it", async () => {
    const response = await GET(request("?issueKey=TP-1&integrationId=3"));

    expect(response.status).toBe(200);
    expect(mocks.trackerIssueReadScope).toHaveBeenCalledWith(
      { id: "user-1" },
      3,
      "TP-1"
    );
    expect(mocks.getIssue).toHaveBeenCalledWith("TP-1");
    expect((await response.json()).key).toBe("TP-1");
  });

  it("answers 404 and asks the tracker nothing for an issue the user may not read", async () => {
    mocks.trackerIssueReadScope.mockResolvedValue(null);

    const response = await GET(request("?issueKey=SECRET-1&integrationId=3"));

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Issue not found" });
    expect(mocks.getAdapter).not.toHaveBeenCalled();
    expect(mocks.getIssue).not.toHaveBeenCalled();
  });

  it("answers 404 to an integration id that is not a number", async () => {
    const response = await GET(request("?issueKey=TP-1&integrationId=abc"));

    expect(response.status).toBe(404);
    expect(mocks.trackerIssueReadScope).not.toHaveBeenCalled();
    expect(mocks.getAdapter).not.toHaveBeenCalled();
  });

  it("answers 401 without a session, before anything is looked up", async () => {
    mocks.getServerSession.mockResolvedValue(null);

    const response = await GET(request("?issueKey=TP-1&integrationId=3"));

    expect(response.status).toBe(401);
    expect(mocks.trackerIssueReadScope).not.toHaveBeenCalled();
  });

  describe("an issue TestPlanIt does not hold yet", () => {
    beforeEach(() => {
      mocks.trackerIssueReadScope.mockResolvedValue({
        unrestricted: false,
        refs: new Set(["TP", "10001"]),
        defaultRef: null,
      });
    });

    it.each([{ key: "TP" }, { id: "10001" }])(
      "is shown when it belongs to a linked external project (%o)",
      async (project) => {
        mocks.getIssue.mockResolvedValue({
          key: "TP-1",
          title: "Login fails",
          description: "",
          status: "Done",
          project,
        });

        const response = await GET(request("?issueKey=TP-1&integrationId=3"));

        expect(response.status).toBe(200);
        expect((await response.json()).key).toBe("TP-1");
      }
    );

    it("answers 404 when it belongs to another external project", async () => {
      mocks.getIssue.mockResolvedValue({
        key: "SECRET-1",
        title: "Rotate the keys",
        description: "",
        status: "Open",
        project: { id: "10002", key: "SECRET" },
      });

      const response = await GET(request("?issueKey=SECRET-1&integrationId=3"));

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Issue not found" });
    });

    it("answers a tracker error the same way, so a missing issue and an unlinked one look alike", async () => {
      mocks.getIssue.mockRejectedValue(
        new Error("HTTP 404: Issue does not exist")
      );

      const response = await GET(
        request("?issueKey=SECRET-999&integrationId=3")
      );

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Issue not found" });
    });
  });
});
