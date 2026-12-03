import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerAuthSession: vi.fn(),
  userHasAreaPermission: vi.fn(),
  stageGeneratedTestCasesForUser: vi.fn(),
  projectIntegrationFindFirst: vi.fn(),
}));

vi.mock("~/server/auth", () => ({
  getServerAuthSession: mocks.getServerAuthSession,
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mocks.userHasAreaPermission,
}));
vi.mock("~/lib/services/generatedCaseStaging", () => ({
  stageGeneratedTestCasesForUser: mocks.stageGeneratedTestCasesForUser,
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    projectIntegration: { findFirst: mocks.projectIntegrationFindFirst },
  },
}));

import { stageGeneratedTestCases } from "./stageGeneratedTestCases";

const baseInput = {
  projectId: 1,
  folderId: 100,
  templateId: 5,
  stateId: 6,
  autoGenerateTags: false,
  testCases: [{ id: "a", name: "Case" }],
  fieldMappings: [],
} as any;

const issue = {
  externalId: "10001",
  integrationId: 3,
  issueKey: "PROJ-1",
  title: "Login",
};

const staged = {
  status: "success",
  stagedCount: 1,
  stagedIds: ["d1"],
  errors: [],
};

describe("stageGeneratedTestCases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerAuthSession.mockResolvedValue({ user: { id: "u1" } });
    mocks.userHasAreaPermission.mockResolvedValue(true);
    mocks.projectIntegrationFindFirst.mockResolvedValue({ id: "pi1" });
    mocks.stageGeneratedTestCasesForUser.mockResolvedValue(staged);
  });

  it("refuses a caller who is not signed in", async () => {
    mocks.getServerAuthSession.mockResolvedValue(null);

    const result = await stageGeneratedTestCases(baseInput);

    expect(result.status).toBe("error");
    expect(result.message).toBe("User not authenticated");
    expect(mocks.stageGeneratedTestCasesForUser).not.toHaveBeenCalled();
  });

  it("refuses a caller without add/edit on the repository", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(false);

    const result = await stageGeneratedTestCases({ ...baseInput, issue });

    expect(result).toMatchObject({ status: "error", stagedCount: 0 });
    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "u1",
      1,
      "TestCaseRepository",
      "canAddEdit"
    );
    // Nothing is written, not even the issue shell.
    expect(mocks.stageGeneratedTestCasesForUser).not.toHaveBeenCalled();
  });

  it("refuses a source issue from an integration the project does not use", async () => {
    mocks.projectIntegrationFindFirst.mockResolvedValue(null);

    const result = await stageGeneratedTestCases({
      ...baseInput,
      issue: { ...issue, title: "Overwritten" },
    });

    expect(result.status).toBe("error");
    expect(mocks.projectIntegrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: 1, integrationId: 3, isActive: true },
      })
    );
    expect(mocks.stageGeneratedTestCasesForUser).not.toHaveBeenCalled();
  });

  it("stages for a caller with add/edit on the repository", async () => {
    const result = await stageGeneratedTestCases({ ...baseInput, issue });

    expect(result).toEqual(staged);
    expect(mocks.stageGeneratedTestCasesForUser).toHaveBeenCalledWith(
      { ...baseInput, issue },
      "u1"
    );
  });

  it("stages without a source issue without asking about integrations", async () => {
    const result = await stageGeneratedTestCases(baseInput);

    expect(result).toEqual(staged);
    expect(mocks.projectIntegrationFindFirst).not.toHaveBeenCalled();
  });

  it("refuses a project id that is not a number", async () => {
    const result = await stageGeneratedTestCases({
      ...baseInput,
      projectId: "1",
    });

    expect(result.status).toBe("error");
    expect(mocks.userHasAreaPermission).not.toHaveBeenCalled();
  });
});
