import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The route writes through the policy client, which asks for Add/Edit on the
 * record. Attaching an issue also takes Add/Edit on Issues in the record's
 * project, unless the issue is a requirement.
 */

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  db: {
    issue: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    repositoryCaseIssue: { create: vi.fn(), deleteMany: vi.fn() },
  },
  projectOfIssueLinkEntity: vi.fn(),
  userMayEditIssues: vi.fn(),
  issuesOfOtherProjects: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.session }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(async () => mocks.db),
}));
vi.mock("~/lib/services/issueAccess", () => ({
  projectOfIssueLinkEntity: mocks.projectOfIssueLinkEntity,
  userMayEditIssues: mocks.userMayEditIssues,
  issuesOfOtherProjects: mocks.issuesOfOtherProjects,
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import { POST } from "./route";

const call = (body: Record<string, unknown>) =>
  POST(
    new NextRequest("http://localhost/api/issues/9/link", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ issueId: "9" }) }
  );

const wrote = () =>
  mocks.db.issue.update.mock.calls.length +
  mocks.db.repositoryCaseIssue.create.mock.calls.length +
  mocks.db.repositoryCaseIssue.deleteMany.mock.calls.length;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ user: { id: "user-1" } });
  mocks.db.issue.findFirst.mockResolvedValue({ id: 9, isRequirement: false });
  mocks.db.issue.findUnique.mockResolvedValue({ id: 9 });
  mocks.db.issue.update.mockResolvedValue({ id: 9 });
  mocks.projectOfIssueLinkEntity.mockResolvedValue(7);
  mocks.userMayEditIssues.mockResolvedValue(true);
  mocks.issuesOfOtherProjects.mockResolvedValue([]);
});

describe("POST /api/issues/[issueId]/link", () => {
  it.each([
    "testCase",
    "session",
    "testRun",
    "testRunResult",
    "testRunStepResult",
  ])(
    "refuses a %s for a user without Add/Edit on Issues in its project",
    async (entityType) => {
      mocks.userMayEditIssues.mockResolvedValue(false);

      const res = await call({ entityType, entityId: "3" });

      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error:
          "You do not have permission to add or edit issues in this project.",
      });
      expect(mocks.projectOfIssueLinkEntity).toHaveBeenCalledWith(
        entityType,
        3
      );
      expect(mocks.userMayEditIssues).toHaveBeenCalledWith("user-1", 7);
      expect(wrote()).toBe(0);
    }
  );

  it("writes the link for a user with it", async () => {
    const res = await call({ entityType: "testRun", entityId: "3" });

    expect(res.status).toBe(200);
    expect(wrote()).toBe(1);
  });

  it("does not ask about Issues for a requirement", async () => {
    mocks.db.issue.findFirst.mockResolvedValue({ id: 9, isRequirement: true });
    mocks.userMayEditIssues.mockResolvedValue(false);

    const res = await call({ entityType: "testCase", entityId: "3" });

    expect(res.status).toBe(200);
    expect(mocks.userMayEditIssues).not.toHaveBeenCalled();
    expect(wrote()).toBe(1);
  });

  it.each([
    ["an issue", false],
    ["a requirement", true],
  ])(
    "refuses %s written in the app for another project, on every kind of record",
    async (_name, isRequirement) => {
      mocks.db.issue.findFirst.mockResolvedValue({ id: 9, isRequirement });
      mocks.issuesOfOtherProjects.mockResolvedValue([9]);

      for (const entityType of [
        "testCase",
        "session",
        "testRun",
        "testRunResult",
        "testRunStepResult",
      ]) {
        const res = await call({ entityType, entityId: "3" });

        expect(res.status, entityType).toBe(403);
        expect(await res.json()).toEqual({
          error: "An issue of another project cannot be linked here.",
        });
      }
      expect(mocks.issuesOfOtherProjects).toHaveBeenCalledWith(7, [9]);
      expect(wrote()).toBe(0);
    }
  );

  it("leaves that link to a system administrator", async () => {
    mocks.session.mockResolvedValue({
      user: { id: "admin", access: "ADMIN" },
    });
    mocks.issuesOfOtherProjects.mockResolvedValue([9]);

    const res = await call({ entityType: "session", entityId: "3" });

    expect(res.status).toBe(200);
    expect(mocks.issuesOfOtherProjects).not.toHaveBeenCalled();
    expect(wrote()).toBe(1);
  });
});
