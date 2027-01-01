import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockDb,
  mockUserHasProjectAccess,
  mockUserHasAreaPermission,
  mockUserMayEditIssues,
} = vi.hoisted(() => ({
  mockDb: {
    integration: { findMany: vi.fn() },
    user: { findFirst: vi.fn() },
    issue: { findFirst: vi.fn() },
  },
  mockUserHasProjectAccess: vi.fn(),
  mockUserHasAreaPermission: vi.fn(),
  mockUserMayEditIssues: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ baseDb: mockDb }));
vi.mock("~/lib/services/projectAccess", () => ({
  userHasProjectAccess: mockUserHasProjectAccess,
}));
vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mockUserHasAreaPermission,
}));
vi.mock("~/lib/services/issueAccess", () => ({
  userMayEditIssues: mockUserMayEditIssues,
}));

import {
  authenticateForgeIntegration,
  authenticateForgeWrite,
  forgeUserHasProjectAccess,
  mintForgeStreamToken,
  resolveForgeUser,
  verifyForgeStreamToken,
} from "./forge-jira-auth";

const FORGE_KEY = "forge-secret-key-123";

function mockHeaders(map: Record<string, string | null>): Request {
  return {
    headers: {
      get: (name: string) => map[name] ?? null,
    },
  } as unknown as Request;
}

describe("forge-jira-auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("authenticateForgeIntegration", () => {
    it("returns null for a missing key without querying", async () => {
      const result = await authenticateForgeIntegration(null);
      expect(result).toBeNull();
      expect(mockDb.integration.findMany).not.toHaveBeenCalled();
    });

    it("matches the stored forgeApiKey constant-time", async () => {
      mockDb.integration.findMany.mockResolvedValue([
        { id: 7, forgeApiKey: FORGE_KEY },
      ]);
      const result = await authenticateForgeIntegration(FORGE_KEY);
      expect(result).toEqual({ id: 7 });
    });

    it("returns null when no stored key matches", async () => {
      mockDb.integration.findMany.mockResolvedValue([
        { id: 7, forgeApiKey: FORGE_KEY },
      ]);
      expect(
        await authenticateForgeIntegration("wrong-key-1234567")
      ).toBeNull();
    });

    it("rejects a key of different length (no length leak)", async () => {
      mockDb.integration.findMany.mockResolvedValue([
        { id: 7, forgeApiKey: FORGE_KEY },
      ]);
      expect(await authenticateForgeIntegration("short")).toBeNull();
    });

    it("ignores integrations without a stored key", async () => {
      mockDb.integration.findMany.mockResolvedValue([
        { id: 1, forgeApiKey: null },
        { id: 2, forgeApiKey: "" },
      ]);
      expect(await authenticateForgeIntegration(FORGE_KEY)).toBeNull();
    });

    it("reads the key from its own column, never from settings", async () => {
      mockDb.integration.findMany.mockResolvedValue([
        { id: 1, forgeApiKey: null, settings: { forgeApiKey: FORGE_KEY } },
      ]);
      expect(await authenticateForgeIntegration(FORGE_KEY)).toBeNull();
      expect(mockDb.integration.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: { id: true, forgeApiKey: true },
        })
      );
    });
  });

  describe("resolveForgeUser", () => {
    it("matches by email case-insensitively", async () => {
      mockDb.user.findFirst.mockResolvedValue({
        id: "u1",
        name: "Ada",
        email: "ada@example.com",
        access: "MEMBER",
      });
      const user = await resolveForgeUser({
        email: "Ada@Example.com",
        accountId: null,
      });
      expect(user?.id).toBe("u1");
      expect(mockDb.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            email: { equals: "ada@example.com", mode: "insensitive" },
            isActive: true,
            isDeleted: false,
          }),
        })
      );
    });

    it("falls back to accountId → externalId when email is absent", async () => {
      mockDb.user.findFirst.mockResolvedValue({
        id: "u2",
        name: "Grace",
        email: "grace@example.com",
        access: "ADMIN",
      });
      const user = await resolveForgeUser({
        email: null,
        accountId: "acct-123",
      });
      expect(user?.id).toBe("u2");
      expect(mockDb.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ externalId: "acct-123" }),
        })
      );
    });

    it("returns null when neither email nor accountId matches", async () => {
      mockDb.user.findFirst.mockResolvedValue(null);
      expect(
        await resolveForgeUser({ email: null, accountId: null })
      ).toBeNull();
      expect(mockDb.user.findFirst).not.toHaveBeenCalled();
    });
  });

  describe("forgeUserHasProjectAccess", () => {
    const memberUser = {
      id: "m1",
      name: "Member",
      email: "m@x.com",
      access: "USER",
    };

    it.each([true, false])(
      "answers what the shared project access check answers (%s)",
      async (answer) => {
        mockUserHasProjectAccess.mockResolvedValue(answer);
        expect(await forgeUserHasProjectAccess(memberUser, 9)).toBe(answer);
        expect(mockUserHasProjectAccess).toHaveBeenCalledWith(memberUser, 9);
      }
    );
  });

  describe("authenticateForgeWrite", () => {
    it("401s on an invalid key", async () => {
      mockDb.integration.findMany.mockResolvedValue([]);
      const result = await authenticateForgeWrite(
        mockHeaders({ "X-Forge-Api-Key": "nope" })
      );
      expect(result).toMatchObject({ ok: false, status: 401 });
    });

    it("403s when the key is valid but the user isn't linked", async () => {
      mockDb.integration.findMany.mockResolvedValue([
        { id: 3, forgeApiKey: FORGE_KEY },
      ]);
      mockDb.user.findFirst.mockResolvedValue(null);
      const result = await authenticateForgeWrite(
        mockHeaders({
          "X-Forge-Api-Key": FORGE_KEY,
          "X-Forge-User-Email": "ghost@example.com",
        })
      );
      expect(result).toMatchObject({ ok: false, status: 403 });
    });

    it("403s when the linked user lacks project access", async () => {
      mockDb.integration.findMany.mockResolvedValue([
        { id: 3, forgeApiKey: FORGE_KEY },
      ]);
      mockDb.user.findFirst.mockResolvedValue({
        id: "u9",
        name: "NoAccess",
        email: "n@x.com",
        access: "MEMBER",
      });
      mockUserHasProjectAccess.mockResolvedValue(false);
      const result = await authenticateForgeWrite(
        mockHeaders({
          "X-Forge-Api-Key": FORGE_KEY,
          "X-Forge-User-Email": "n@x.com",
        }),
        { projectId: 42 }
      );
      expect(result).toMatchObject({ ok: false, status: 403 });
    });

    it("returns ok with integration + user when everything checks out", async () => {
      mockDb.integration.findMany.mockResolvedValue([
        { id: 3, forgeApiKey: FORGE_KEY },
      ]);
      mockDb.user.findFirst.mockResolvedValue({
        id: "u9",
        name: "Ok User",
        email: "ok@x.com",
        access: "MEMBER",
      });
      mockUserHasProjectAccess.mockResolvedValue(true);
      const result = await authenticateForgeWrite(
        mockHeaders({
          "X-Forge-Api-Key": FORGE_KEY,
          "X-Forge-User-Email": "ok@x.com",
        }),
        { projectId: 42 }
      );
      expect(result).toEqual({
        ok: true,
        integrationId: 3,
        user: {
          id: "u9",
          name: "Ok User",
          email: "ok@x.com",
          access: "MEMBER",
        },
      });
      expect(mockUserHasAreaPermission).not.toHaveBeenCalled();
    });

    describe("for an endpoint that generates test cases for a Jira issue", () => {
      const request = () =>
        mockHeaders({
          "X-Forge-Api-Key": FORGE_KEY,
          "X-Forge-User-Email": "ok@x.com",
        });
      const forIssue = {
        projectId: 42,
        generatesCasesFor: { issueId: "10001", issueKey: "ABC-1" },
      };
      const REFUSED =
        "You don't have permission to add test cases and link issues in the selected TestPlanIt project.";

      beforeEach(() => {
        mockDb.integration.findMany.mockResolvedValue([
          { id: 3, forgeApiKey: FORGE_KEY },
        ]);
        mockDb.user.findFirst.mockResolvedValue({
          id: "u9",
          name: "Ok User",
          email: "ok@x.com",
          access: "USER",
        });
        mockUserHasProjectAccess.mockResolvedValue(true);
        mockUserHasAreaPermission.mockResolvedValue(true);
        mockUserMayEditIssues.mockResolvedValue(true);
        mockDb.issue.findFirst.mockResolvedValue(null);
      });

      it("403s a project member without Add/Edit on the Test Case Repository", async () => {
        mockUserHasAreaPermission.mockResolvedValue(false);

        const result = await authenticateForgeWrite(request(), forIssue);

        expect(result).toEqual({ ok: false, status: 403, error: REFUSED });
        expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
          "u9",
          42,
          "TestCaseRepository",
          "canAddEdit"
        );
      });

      it("403s a member who may add cases but not link issues", async () => {
        mockUserMayEditIssues.mockResolvedValue(false);

        const result = await authenticateForgeWrite(request(), forIssue);

        expect(result).toEqual({ ok: false, status: 403, error: REFUSED });
        expect(mockUserMayEditIssues).toHaveBeenCalledWith("u9", 42);
      });

      it("lets that member through when the issue is kept as a requirement", async () => {
        mockUserMayEditIssues.mockResolvedValue(false);
        mockDb.issue.findFirst.mockResolvedValue({ id: 77 });

        const result = await authenticateForgeWrite(request(), forIssue);

        expect(result).toMatchObject({ ok: true, integrationId: 3 });
        expect(mockDb.issue.findFirst).toHaveBeenCalledWith({
          where: {
            externalId: "10001",
            integrationId: 3,
            isRequirement: true,
            isDeleted: false,
          },
          select: { id: true },
        });
      });

      it("lets a member with both permissions through", async () => {
        const result = await authenticateForgeWrite(request(), forIssue);

        expect(result).toMatchObject({ ok: true, integrationId: 3 });
        expect(mockDb.issue.findFirst).not.toHaveBeenCalled();
      });

      it("answers a user without project access before asking about the permissions", async () => {
        mockUserHasProjectAccess.mockResolvedValue(false);

        const result = await authenticateForgeWrite(request(), forIssue);

        expect(result).toMatchObject({
          ok: false,
          status: 403,
          error: "You don't have access to the selected TestPlanIt project.",
        });
        expect(mockUserHasAreaPermission).not.toHaveBeenCalled();
      });
    });

    describe("for an endpoint that generates QuickScript", () => {
      const request = () =>
        mockHeaders({
          "X-Forge-Api-Key": FORGE_KEY,
          "X-Forge-User-Email": "ok@x.com",
        });
      const forScripts = { projectId: 42, generatesScripts: true };

      beforeEach(() => {
        mockDb.integration.findMany.mockResolvedValue([
          { id: 3, forgeApiKey: FORGE_KEY },
        ]);
        mockDb.user.findFirst.mockResolvedValue({
          id: "u9",
          name: "Ok User",
          email: "ok@x.com",
          access: "USER",
        });
        mockUserHasProjectAccess.mockResolvedValue(true);
        mockUserHasAreaPermission.mockResolvedValue(true);
      });

      it("403s a project member without Add/Edit on the Test Case Repository", async () => {
        mockUserHasAreaPermission.mockResolvedValue(false);

        const result = await authenticateForgeWrite(request(), forScripts);

        expect(result).toEqual({
          ok: false,
          status: 403,
          error:
            "You don't have permission to generate QuickScript in the selected TestPlanIt project.",
        });
        expect(mockUserHasAreaPermission).toHaveBeenCalledWith(
          "u9",
          42,
          "TestCaseRepository",
          "canAddEdit"
        );
      });

      it("lets a member with that permission through, whatever they may do with issues", async () => {
        mockUserMayEditIssues.mockResolvedValue(false);

        const result = await authenticateForgeWrite(request(), forScripts);

        expect(result).toMatchObject({ ok: true, integrationId: 3 });
        expect(mockUserMayEditIssues).not.toHaveBeenCalled();
      });
    });
  });

  describe("stream token", () => {
    const claims = {
      userId: "u9",
      integrationId: 3,
      projectId: 42,
      issueKey: "ABC-1",
      issueId: null,
    };

    it("opens the stream it was made for", () => {
      const token = mintForgeStreamToken({ purpose: "quickscript", ...claims });

      expect(verifyForgeStreamToken(token, "quickscript")).toMatchObject({
        purpose: "quickscript",
        ...claims,
      });
    });

    it("does not open the other stream", () => {
      expect(
        verifyForgeStreamToken(
          mintForgeStreamToken({ purpose: "quickscript", ...claims }),
          "generate"
        )
      ).toBeNull();
      expect(
        verifyForgeStreamToken(
          mintForgeStreamToken({ purpose: "generate", ...claims }),
          "quickscript"
        )
      ).toBeNull();
    });

    it("refuses a token that names no stream, a changed one and an expired one", () => {
      const unnamed = mintForgeStreamToken(claims as never);
      expect(verifyForgeStreamToken(unnamed, "generate")).toBeNull();
      expect(verifyForgeStreamToken(unnamed, "quickscript")).toBeNull();

      const token = mintForgeStreamToken({ purpose: "generate", ...claims });
      const [data, sig] = token.split(".");
      const forged = Buffer.from(
        JSON.stringify({
          ...JSON.parse(Buffer.from(data, "base64url").toString("utf8")),
          purpose: "quickscript",
        })
      ).toString("base64url");
      expect(
        verifyForgeStreamToken(`${forged}.${sig}`, "quickscript")
      ).toBeNull();

      vi.useFakeTimers();
      try {
        const old = mintForgeStreamToken({ purpose: "generate", ...claims });
        vi.advanceTimersByTime(121_000);
        expect(verifyForgeStreamToken(old, "generate")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
      expect(verifyForgeStreamToken(null, "generate")).toBeNull();
    });
  });
});
