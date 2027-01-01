import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(),
  verifyForgeStreamToken: vi.fn(),
  forgeUserHasProjectAccess: vi.fn(),
  forgeUserMayGenerateCases: vi.fn(),
  loadTemplateData: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  baseDb: { user: { findFirst: mocks.findUser } },
}));
vi.mock("@/lib/services/forge-jira-auth", () => ({
  FORGE_CORS_HEADERS: {},
  verifyForgeStreamToken: mocks.verifyForgeStreamToken,
  forgeUserHasProjectAccess: mocks.forgeUserHasProjectAccess,
  forgeUserMayGenerateCases: mocks.forgeUserMayGenerateCases,
}));
vi.mock("@/lib/integrations", () => ({ integrationManager: {} }));
vi.mock("@/lib/llm/services/llm-manager.service", () => ({ LlmManager: {} }));
vi.mock("@/lib/llm/services/prompt-resolver.service", () => ({
  PromptResolver: class {},
}));
vi.mock("~/lib/multiTenantDb", () => ({ getCurrentTenantId: vi.fn() }));
vi.mock("@/lib/services/jira-panel-generation", () => ({
  loadTemplateData: mocks.loadTemplateData,
  templateBelongsToProject: vi.fn(),
}));
vi.mock("@/api/llm/generate-test-cases/shared", () => ({
  buildSystemPrompt: vi.fn(),
  buildUserPrompt: vi.fn(),
  extractStreamedTestCases: vi.fn(),
  fetchExistingCasesContext: vi.fn(),
  optionFieldsOf: vi.fn(),
  fetchLinkedIssuesContext: vi.fn(),
}));
vi.mock("@/api/llm/generate-test-cases/fieldGuidance", () => ({
  withFieldGuidance: vi.fn(),
}));
vi.mock("@/api/llm/generate-test-cases/related-cases", () => ({
  makeRelatedCaseFinder: vi.fn(),
}));
vi.mock("~/lib/llm/context-images", () => ({
  contextImageTokens: vi.fn(),
  sanitizeContextImages: vi.fn(),
  toContextImageMeta: vi.fn(),
  toImageParts: vi.fn(),
}));
vi.mock("@/api/llm/generate-test-cases/context-image-sources", () => ({
  resolveAttachmentImageMime: vi.fn(),
  resolveIssueAttachmentImages: vi.fn(),
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import { POST } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/integrations/jira/generate-stream", () => {
  it("takes a token made for this stream only", async () => {
    mocks.verifyForgeStreamToken.mockReturnValue(null);

    const res = await POST(
      new NextRequest(
        "http://localhost/api/integrations/jira/generate-stream",
        {
          method: "POST",
          headers: { "X-Forge-Token": "tok" },
          body: JSON.stringify({ templateId: 1 }),
        }
      )
    );

    expect(res.status).toBe(401);
    expect(mocks.verifyForgeStreamToken).toHaveBeenCalledWith(
      "tok",
      "generate"
    );
    expect(mocks.findUser).not.toHaveBeenCalled();
  });

  it("refuses a user who lost the permission to generate after the token was made", async () => {
    mocks.verifyForgeStreamToken.mockReturnValue({
      purpose: "generate",
      userId: "user-1",
      integrationId: 9,
      projectId: 42,
      issueKey: "ABC-1",
      issueId: "10001",
      exp: Date.now() + 60_000,
    });
    mocks.findUser.mockResolvedValue({ id: "user-1", access: "USER" });
    mocks.forgeUserHasProjectAccess.mockResolvedValue(true);
    mocks.forgeUserMayGenerateCases.mockResolvedValue(false);

    const res = await POST(
      new NextRequest(
        "http://localhost/api/integrations/jira/generate-stream",
        {
          method: "POST",
          headers: { "X-Forge-Token": "tok" },
          body: JSON.stringify({ templateId: 1 }),
        }
      )
    );

    expect(res.status).toBe(403);
    expect(mocks.forgeUserMayGenerateCases).toHaveBeenCalledWith(
      expect.objectContaining({ id: "user-1" }),
      42,
      9,
      { issueId: "10001", issueKey: "ABC-1" }
    );
    expect(mocks.loadTemplateData).not.toHaveBeenCalled();
  });
});
