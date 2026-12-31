// The generation wizard is offered with Add/Edit on the Test Case Repository.
// Its routes refuse a member without it before anything reaches the model.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  userHasProjectAccess: vi.fn(),
  userCanAddEditArea: vi.fn(),
  projectFindFirst: vi.fn(),
  getInstance: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/db", () => ({
  baseDb: { projects: { findFirst: mocks.projectFindFirst } },
}));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mocks.userHasProjectAccess,
}));
vi.mock("~/lib/services/projectPermissions", () => ({
  userCanAddEditArea: mocks.userCanAddEditArea,
}));
vi.mock("@/lib/llm/services/llm-manager.service", () => ({
  LlmManager: { getInstance: mocks.getInstance },
}));
vi.mock("@/lib/llm/services/prompt-resolver.service", () => ({
  PromptResolver: class {
    resolve = mocks.resolve;
  },
}));
vi.mock("~/lib/integrations/IntegrationManager", () => ({
  IntegrationManager: { getInstance: vi.fn() },
}));
vi.mock("~/lib/multiTenantDb", () => ({
  getCurrentTenantId: () => null,
  isMultiTenantMode: () => false,
}));
vi.mock("~/lib/queues", () => ({ getGenerateFromUrlQueue: () => null }));
vi.mock("~/workers/urlScreenshots", () => ({ screenshotKey: vi.fn() }));
vi.mock("~/lib/llm/context-image-stash", () => ({
  readContextImages: vi.fn(),
  stashContextImages: vi.fn(),
}));
vi.mock("./fieldGuidance", () => ({
  withFieldGuidance: async (template: unknown) => template,
}));
vi.mock("./related-cases", () => ({ makeRelatedCaseFinder: vi.fn() }));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import { POST as contextImages } from "./context-images/route";
import { POST as expand } from "./expand/route";
import { POST as outline } from "./outline/route";
import { POST as stream } from "./stream/route";

const issue = { key: "X-1", title: "t", description: "d", status: "Open" };
const template = { id: 1, name: "T", fields: [] };
const context = { folderContext: 0 };

// The wizard words "project_not_found" as "...or you don't have permission
// to use AI generation here", and "forbidden" as the AI service's refusal.
const ROUTES: Array<{
  name: string;
  handler: (request: NextRequest) => Promise<Response>;
  body: Record<string, unknown>;
  refusal: Record<string, unknown>;
}> = [
  {
    name: "stream",
    handler: stream as never,
    body: { projectId: 5, issue, template, context },
    refusal: { error: "Forbidden", errorCode: "project_not_found" },
  },
  {
    name: "expand",
    handler: expand as never,
    body: {
      projectId: 5,
      issue,
      template,
      context,
      outline: { title: "a", summary: "b" },
    },
    refusal: { error: "Forbidden", errorCode: "project_not_found" },
  },
  {
    name: "outline",
    handler: outline as never,
    body: { projectId: 5, issue, context },
    refusal: { error: "Forbidden", code: "project_not_found" },
  },
  {
    name: "context-images",
    handler: contextImages as never,
    body: { projectId: 5, visionOnly: true },
    refusal: { error: "Forbidden" },
  },
];

const post = (name: string, body: unknown) =>
  new NextRequest(`http://localhost/api/llm/generate-test-cases/${name}`, {
    method: "POST",
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getServerSession.mockResolvedValue({
    user: { id: "u1", access: "USER" },
  });
  mocks.userHasProjectAccess.mockResolvedValue(true);
  mocks.projectFindFirst.mockResolvedValue({
    id: 5,
    projectIntegrations: [],
    projectLlmIntegrations: [],
  });
  mocks.userCanAddEditArea.mockResolvedValue(false);
});

it("names the same code when the outline is asked for a project the caller cannot open", async () => {
  mocks.userHasProjectAccess.mockResolvedValue(false);

  const response = await outline(
    post("outline", { projectId: 5, issue, context }) as never
  );

  expect(response.status).toBe(404);
  expect((await response.json()).code).toBe("project_not_found");
});

describe.each(ROUTES)(
  "POST /api/llm/generate-test-cases/$name",
  ({ name, handler, body, refusal }) => {
    it("answers 403 to a member without Add/Edit on the Test Case Repository", async () => {
      const response = await handler(post(name, body));

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(refusal);
      expect(mocks.userCanAddEditArea).toHaveBeenCalledWith(
        "u1",
        5,
        "TestCaseRepository"
      );
      expect(mocks.getInstance).not.toHaveBeenCalled();
      expect(mocks.resolve).not.toHaveBeenCalled();
    });

    it("goes on for a member who has it", async () => {
      mocks.userCanAddEditArea.mockResolvedValue(true);
      mocks.getInstance.mockImplementation(() => {
        throw new Error("reached the model");
      });

      const response = await handler(post(name, body));
      await response.text();

      expect(response.status).not.toBe(403);
      expect(mocks.getInstance).toHaveBeenCalled();
    });
  }
);
