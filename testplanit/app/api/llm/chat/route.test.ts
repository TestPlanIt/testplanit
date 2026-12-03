import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockSession, mockCanOpen, mockProjectFind, mockLinkFind } = vi.hoisted(
  () => ({
    mockSession: vi.fn(),
    mockCanOpen: vi.fn(),
    mockProjectFind: vi.fn(),
    mockLinkFind: vi.fn(),
  })
);

vi.mock("next-auth", () => ({ getServerSession: mockSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mockCanOpen,
}));
vi.mock("@/lib/db", () => ({
  baseDb: {
    projects: { findFirst: mockProjectFind },
    projectLlmIntegration: { findFirst: mockLinkFind },
  },
}));
vi.mock("@/lib/llm/services/llm-manager.service", () => ({
  LlmManager: { getInstance: vi.fn() },
}));
vi.mock("@/lib/llm/services/prompt-resolver.service", () => ({
  PromptResolver: vi.fn(),
}));

import { POST } from "./route";

const chat = (body: Record<string, unknown>) =>
  POST(
    new NextRequest("http://localhost/api/llm/chat", {
      method: "POST",
      body: JSON.stringify({ llmIntegrationId: 3, message: "hi", ...body }),
    })
  );

describe("POST /api/llm/chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSession.mockResolvedValue({ user: { id: "u1", access: "USER" } });
    mockProjectFind.mockResolvedValue({ id: 7 });
    mockLinkFind.mockResolvedValue(null);
  });

  it("refuses a project the caller cannot open, before reading its model", async () => {
    mockCanOpen.mockResolvedValue(false);

    const response = await chat({ projectId: 7 });

    expect(response.status).toBe(403);
    expect(mockCanOpen).toHaveBeenCalledWith(
      expect.objectContaining({ id: "u1" }),
      7
    );
    expect(mockLinkFind).not.toHaveBeenCalled();
  });

  it("answers 404 for a deleted, missing or unreadable project id", async () => {
    mockProjectFind.mockResolvedValue(null);
    expect((await chat({ projectId: 7 })).status).toBe(404);
    expect(mockProjectFind).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 7, isDeleted: false } })
    );

    mockProjectFind.mockClear();
    expect((await chat({ projectId: "abc" })).status).toBe(404);
    expect(mockProjectFind).not.toHaveBeenCalled();
    expect(mockCanOpen).not.toHaveBeenCalled();
  });

  it("goes on to the project's model when the caller can open the project", async () => {
    mockCanOpen.mockResolvedValue(true);

    const response = await chat({ projectId: 7 });

    expect(mockLinkFind).toHaveBeenCalled();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "LLM integration not found for this project",
    });
  });
});
