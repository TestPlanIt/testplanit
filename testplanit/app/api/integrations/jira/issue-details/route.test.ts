import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  userCanReadTrackerIssue: vi.fn(),
  getAdapter: vi.fn(),
  getIssue: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/services/projectAccess", () => ({
  userCanReadTrackerIssue: mocks.userCanReadTrackerIssue,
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
    mocks.userCanReadTrackerIssue.mockResolvedValue(true);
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
    expect(mocks.userCanReadTrackerIssue).toHaveBeenCalledWith(
      { id: "user-1" },
      3,
      "TP-1"
    );
    expect(mocks.getIssue).toHaveBeenCalledWith("TP-1");
    expect((await response.json()).key).toBe("TP-1");
  });

  it("answers 404 and asks the tracker nothing for an issue the user may not read", async () => {
    mocks.userCanReadTrackerIssue.mockResolvedValue(false);

    const response = await GET(request("?issueKey=SECRET-1&integrationId=3"));

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Issue not found" });
    expect(mocks.getAdapter).not.toHaveBeenCalled();
    expect(mocks.getIssue).not.toHaveBeenCalled();
  });

  it("answers 404 to an integration id that is not a number", async () => {
    const response = await GET(request("?issueKey=TP-1&integrationId=abc"));

    expect(response.status).toBe(404);
    expect(mocks.userCanReadTrackerIssue).not.toHaveBeenCalled();
    expect(mocks.getAdapter).not.toHaveBeenCalled();
  });

  it("answers 401 without a session, before anything is looked up", async () => {
    mocks.getServerSession.mockResolvedValue(null);

    const response = await GET(request("?issueKey=TP-1&integrationId=3"));

    expect(response.status).toBe(401);
    expect(mocks.userCanReadTrackerIssue).not.toHaveBeenCalled();
  });
});
