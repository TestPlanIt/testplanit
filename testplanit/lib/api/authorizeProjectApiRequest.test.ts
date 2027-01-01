import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  findProject: vi.fn(),
  findUser: vi.fn(),
  scope: vi.fn(),
  extractBearerToken: vi.fn(),
  authenticateToken: vi.fn(),
  enrichFromApiAuth: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.session }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/api-token-auth", () => ({
  authenticateApiTokenForMethod: mocks.authenticateToken,
  extractBearerToken: mocks.extractBearerToken,
}));
vi.mock("~/lib/auditContextWrappers", () => ({
  enrichFromApiAuth: mocks.enrichFromApiAuth,
}));
vi.mock("~/lib/db", () => ({
  baseDb: {
    projects: { findFirst: mocks.findProject },
    user: { findUnique: mocks.findUser },
  },
}));
// The projects the caller can open: null for a system admin, else their ids.
vi.mock("~/lib/authContext", () => ({
  resolveViewerProjectScope: mocks.scope,
}));

import { authorizeProjectApiRequest } from "./authorizeProjectApiRequest";

const request = {} as NextRequest;
const signedIn = (access: string) =>
  mocks.session.mockResolvedValue({ user: { id: "u1", access } });
const where = () => mocks.findProject.mock.calls[0][0].where;
const notFound = {
  ok: false,
  status: 404,
  body: { error: "Project not found or access denied" },
};

describe("authorizeProjectApiRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findProject.mockResolvedValue({ id: 7, name: "Payments" });
    mocks.scope.mockResolvedValue([7]);
  });

  it("opens a live project the caller's scope holds", async () => {
    signedIn("USER");

    const result = await authorizeProjectApiRequest(request, 7);

    expect(result).toMatchObject({
      ok: true,
      actor: { userId: "u1", access: "USER" },
      project: { id: 7, name: "Payments" },
    });
    expect(mocks.scope).toHaveBeenCalledWith("u1");
    expect(where()).toEqual({ id: 7, isDeleted: false });
  });

  it("answers 404 for a project the caller cannot open", async () => {
    signedIn("USER");
    mocks.scope.mockResolvedValue([8]);

    const result = await authorizeProjectApiRequest(request, 7);

    expect(result).toEqual(notFound);
    expect(mocks.findProject).not.toHaveBeenCalled();
  });

  it("lets a system admin into any live project", async () => {
    signedIn("ADMIN");
    mocks.scope.mockResolvedValue(null);

    const result = await authorizeProjectApiRequest(request, 7);

    expect(result.ok).toBe(true);
    expect(where()).toEqual({ id: 7, isDeleted: false });
  });

  it("answers 404 when the project is deleted or missing", async () => {
    signedIn("USER");
    mocks.findProject.mockResolvedValue(null);

    const result = await authorizeProjectApiRequest(request, 7);

    expect(result).toEqual(notFound);
  });

  it("checks the scope of the user an API token belongs to", async () => {
    mocks.session.mockResolvedValue(null);
    mocks.extractBearerToken.mockReturnValue("tpi_token");
    mocks.authenticateToken.mockResolvedValue({
      authenticated: true,
      userId: "token-user",
      access: "USER",
      scopes: ["mode:read"],
    });
    mocks.findUser.mockResolvedValue({
      name: "Token User",
      email: "token@example.com",
    });

    const result = await authorizeProjectApiRequest(request, 7);

    expect(mocks.scope).toHaveBeenCalledWith("token-user");
    expect(mocks.enrichFromApiAuth).toHaveBeenCalledWith({
      userId: "token-user",
      userEmail: "token@example.com",
      userName: "Token User",
      scopes: ["mode:read"],
    });
    expect(result).toMatchObject({
      ok: true,
      actor: {
        userId: "token-user",
        userName: "Token User",
        userEmail: "token@example.com",
        access: "USER",
        scopes: ["mode:read"],
      },
    });
  });
});
