import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "./route";

// Mock dependencies
vi.mock("~/server/auth", () => ({
  getServerAuthSession: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    userPreferences: {
      update: vi.fn(),
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

// The route runs its writes through auditedTransaction(), which (in production)
// opens baseDb.$transaction, sets the app.audit_context GUC via tx.$executeRaw,
// and runs the callback. The tests drive behavior through the baseDb.$transaction
// mock above, so delegate auditedTransaction straight to it (preserving both the
// mockResolvedValue and mockImplementation(callback) styles the tests use).
vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: vi.fn(async (fn: any) => {
    const { baseDb: mockedDb } = await import("~/lib/db");
    return (mockedDb.$transaction as any)(fn);
  }),
}));

// Session cache invalidation hits Valkey; stub it out.
vi.mock("~/lib/session-cache", () => ({
  invalidateSessionUserCache: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("~/lib/utils/email-domain-validation", () => ({
  isEmailDomainAllowed: vi.fn(),
}));

vi.mock("~/lib/email/emailChange", () => ({
  EMAIL_CHANGE_LINK_HOURS: 24,
  ownEmailChangeNeedsConfirmation: vi.fn(),
  sendEmailChangeConfirmation: vi.fn(),
}));

vi.mock("~/lib/auth-security", () => ({
  checkRateLimit: vi.fn(),
}));

import { checkRateLimit } from "~/lib/auth-security";
import { baseDb } from "~/lib/db";
import {
  ownEmailChangeNeedsConfirmation,
  sendEmailChangeConfirmation,
} from "~/lib/email/emailChange";
import { isEmailDomainAllowed } from "~/lib/utils/email-domain-validation";
import { getServerAuthSession } from "~/server/auth";

describe("User Update API Endpoint (PATCH /api/users/[userId])", () => {
  const mockAdminSession = {
    user: {
      id: "admin-123",
      name: "Admin User",
      email: "admin@example.com",
      access: "ADMIN" as const,
    },
  };

  const mockUserSession = {
    user: {
      id: "user-123",
      name: "Regular User",
      email: "user@example.com",
      access: "USER" as const,
    },
  };

  const mockExistingUser = {
    id: "user-123",
    name: "Existing User",
    email: "existing@example.com",
    isActive: true,
    isApi: false,
    isDeleted: false,
    image: null,
    access: "USER",
    roleId: 1,
    scimGivenName: null,
    scimFamilyName: null,
    userPreferences: {
      userId: "user-123",
      theme: "Light",
      locale: "en_US",
      itemsPerPage: "P10",
      dateFormat: "MM_DD_YYYY_DASH",
      timeFormat: "HH_MM_A",
      timezone: "Etc/UTC",
      notificationMode: "USE_GLOBAL",
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (getServerAuthSession as any).mockResolvedValue(mockAdminSession);
    (isEmailDomainAllowed as any).mockResolvedValue(true);
    (baseDb.user.findFirst as any).mockResolvedValue(null);
    (ownEmailChangeNeedsConfirmation as any).mockResolvedValue(false);
    (sendEmailChangeConfirmation as any).mockResolvedValue(undefined);
    (checkRateLimit as any).mockResolvedValue(true);
  });

  describe("A person changing their own email", () => {
    const ownAccount = { ...mockExistingUser, authMethod: "INTERNAL" };

    beforeEach(() => {
      (getServerAuthSession as any).mockResolvedValue(mockUserSession);
      (baseDb.user.findUnique as any).mockResolvedValue(ownAccount);
      (baseDb.$transaction as any).mockResolvedValue({
        ...ownAccount,
        email: "new@example.com",
      });
    });

    it("goes through when the address is free and its domain allowed", async () => {
      const response = await PATCH(
        createRequest({ email: "new@example.com" }),
        createContext("user-123")
      );

      expect(response.status).toBe(200);
      expect(isEmailDomainAllowed).toHaveBeenCalledWith("new@example.com");
      expect(baseDb.user.findFirst).toHaveBeenCalledWith({
        where: {
          id: { not: "user-123" },
          email: { equals: "new@example.com", mode: "insensitive" },
        },
        select: { id: true },
      });
    });

    it.each(["SSO", "SCIM"])(
      "is refused for an account whose sign-in method is %s",
      async (authMethod) => {
        (baseDb.user.findUnique as any).mockResolvedValue({
          ...ownAccount,
          authMethod,
        });

        const response = await PATCH(
          createRequest({ email: "new@example.com" }),
          createContext("user-123")
        );

        expect(response.status).toBe(403);
        expect(baseDb.$transaction).not.toHaveBeenCalled();
      }
    );

    it("is refused for a domain registration does not allow", async () => {
      (isEmailDomainAllowed as any).mockResolvedValue(false);

      const response = await PATCH(
        createRequest({ email: "new@elsewhere.test" }),
        createContext("user-123")
      );

      expect(response.status).toBe(403);
      expect(baseDb.$transaction).not.toHaveBeenCalled();
    });

    it("is refused when another account has the address in any casing", async () => {
      (baseDb.user.findFirst as any).mockResolvedValue({ id: "other" });

      const response = await PATCH(
        createRequest({ email: "Taken@Example.com" }),
        createContext("user-123")
      );

      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("Email already exists");
      expect(baseDb.$transaction).not.toHaveBeenCalled();
    });

    it("asks none of this when the address stays the same", async () => {
      const response = await PATCH(
        createRequest({ email: ownAccount.email, name: "New Name" }),
        createContext("user-123")
      );

      expect(response.status).toBe(200);
      expect(isEmailDomainAllowed).not.toHaveBeenCalled();
      expect(baseDb.user.findFirst).not.toHaveBeenCalled();
    });

    it("leaves an administrator's change of someone's address alone", async () => {
      (getServerAuthSession as any).mockResolvedValue(mockAdminSession);
      (isEmailDomainAllowed as any).mockResolvedValue(false);

      const response = await PATCH(
        createRequest({ email: "new@elsewhere.test" }),
        createContext("user-123")
      );

      expect(response.status).toBe(200);
      expect(isEmailDomainAllowed).not.toHaveBeenCalled();
    });

    describe("and the new address has to be confirmed", () => {
      /** Runs the route's transaction and returns what it wrote to the user. */
      function captureUserUpdate(
        row: Record<string, unknown> = ownAccount,
        preferences: Record<string, unknown> | null = null
      ) {
        const update = vi.fn().mockResolvedValue(row);
        (baseDb.$transaction as any).mockImplementation(async (callback: any) =>
          callback({
            user: { update, findUnique: vi.fn().mockResolvedValue(row) },
            userPreferences: {
              findUnique: vi.fn().mockResolvedValue(preferences),
            },
          })
        );
        return update;
      }

      beforeEach(() => {
        (ownEmailChangeNeedsConfirmation as any).mockResolvedValue(true);
      });

      it("keeps the old address and stores the new one as pending", async () => {
        const update = captureUserUpdate();

        const response = await PATCH(
          createRequest({ email: "new@example.com" }),
          createContext("user-123")
        );

        expect(response.status).toBe(200);
        const data = update.mock.calls[0][0].data;
        expect(data).not.toHaveProperty("email");
        expect(data.pendingEmail).toBe("new@example.com");
        expect(data.pendingEmailToken).toMatch(/^[0-9a-f]{64}$/);
        const hoursLeft =
          (data.pendingEmailExpires.getTime() - Date.now()) / (60 * 60 * 1000);
        expect(hoursLeft).toBeGreaterThan(23.9);
        expect(hoursLeft).toBeLessThanOrEqual(24);
      });

      it("sends the link with the stored token to the new address", async () => {
        const update = captureUserUpdate();

        await PATCH(
          createRequest({ email: "new@example.com" }),
          createContext("user-123")
        );

        expect(sendEmailChangeConfirmation).toHaveBeenCalledWith(
          "new@example.com",
          update.mock.calls[0][0].data.pendingEmailToken,
          undefined
        );
      });

      it("sends the link in the account's language", async () => {
        captureUserUpdate(ownAccount, { locale: "fr_FR" });

        await PATCH(
          createRequest({ email: "new@example.com" }),
          createContext("user-123")
        );

        expect(sendEmailChangeConfirmation).toHaveBeenCalledWith(
          "new@example.com",
          expect.any(String),
          "fr_FR"
        );
      });

      it("still applies the rules for a new address first", async () => {
        (baseDb.user.findFirst as any).mockResolvedValue({ id: "other" });

        const response = await PATCH(
          createRequest({ email: "taken@example.com" }),
          createContext("user-123")
        );

        expect(response.status).toBe(400);
        expect(baseDb.$transaction).not.toHaveBeenCalled();
        expect(sendEmailChangeConfirmation).not.toHaveBeenCalled();
      });

      it("answers 429 and stores nothing when the account asks too often", async () => {
        (checkRateLimit as any).mockResolvedValue(false);

        const response = await PATCH(
          createRequest({ email: "new@example.com" }),
          createContext("user-123")
        );

        expect(response.status).toBe(429);
        expect(checkRateLimit).toHaveBeenCalledWith("email-change:user-123", {
          windowMs: 15 * 60 * 1000,
          maxAttempts: 5,
        });
        expect(baseDb.$transaction).not.toHaveBeenCalled();
        expect(sendEmailChangeConfirmation).not.toHaveBeenCalled();
      });

      it("answers 502 and drops the pending address when the mail cannot be sent", async () => {
        const update = captureUserUpdate();
        (sendEmailChangeConfirmation as any).mockRejectedValue(
          new Error("smtp down")
        );
        (baseDb.user.update as any).mockResolvedValue({});

        const response = await PATCH(
          createRequest({ email: "new@example.com" }),
          createContext("user-123")
        );

        expect(response.status).toBe(502);
        expect(baseDb.user.update).toHaveBeenCalledWith({
          where: {
            id: "user-123",
            pendingEmailToken: update.mock.calls[0][0].data.pendingEmailToken,
          },
          data: {
            pendingEmail: null,
            pendingEmailToken: null,
            pendingEmailExpires: null,
          },
        });
      });

      it("does not hold back a change of name sent with it", async () => {
        const update = captureUserUpdate();

        await PATCH(
          createRequest({ email: "new@example.com", name: "New Name" }),
          createContext("user-123")
        );

        expect(update.mock.calls[0][0].data.name).toBe("New Name");
      });

      it("lets an administrator set an address at once and drops a pending one", async () => {
        (getServerAuthSession as any).mockResolvedValue(mockAdminSession);
        (baseDb.user.findUnique as any).mockResolvedValue({
          ...ownAccount,
          pendingEmail: "waiting@example.com",
        });
        const update = captureUserUpdate();

        const response = await PATCH(
          createRequest({ email: "set@example.com" }),
          createContext("user-123")
        );

        expect(response.status).toBe(200);
        expect(update.mock.calls[0][0].data).toEqual({
          email: "set@example.com",
          pendingEmail: null,
          pendingEmailToken: null,
          pendingEmailExpires: null,
        });
        expect(sendEmailChangeConfirmation).not.toHaveBeenCalled();
      });

      it("keeps a pending address when an administrator saves without changing the address", async () => {
        (getServerAuthSession as any).mockResolvedValue(mockAdminSession);
        (baseDb.user.findUnique as any).mockResolvedValue({
          ...ownAccount,
          pendingEmail: "waiting@example.com",
        });
        const update = captureUserUpdate();

        await PATCH(
          createRequest({ email: ownAccount.email, name: "Renamed" }),
          createContext("user-123")
        );

        expect(update.mock.calls[0][0].data).toEqual({
          email: ownAccount.email,
          name: "Renamed",
        });
      });

      it("limits the mail one address can be sent, whoever asks", async () => {
        (checkRateLimit as any).mockImplementation(
          async (key: string) => !key.startsWith("email-change-to:")
        );

        const response = await PATCH(
          createRequest({ email: "New@Example.com" }),
          createContext("user-123")
        );

        expect(response.status).toBe(429);
        expect(checkRateLimit).toHaveBeenCalledWith(
          "email-change-to:new@example.com",
          { windowMs: 15 * 60 * 1000, maxAttempts: 5 }
        );
        expect(baseDb.$transaction).not.toHaveBeenCalled();
      });
    });

    it("takes effect at once where sign-up does not confirm addresses", async () => {
      const update = vi.fn().mockResolvedValue(ownAccount);
      (baseDb.$transaction as any).mockImplementation(async (callback: any) =>
        callback({
          user: { update, findUnique: vi.fn().mockResolvedValue(ownAccount) },
          userPreferences: { findUnique: vi.fn().mockResolvedValue(null) },
        })
      );

      const response = await PATCH(
        createRequest({ email: "new@example.com" }),
        createContext("user-123")
      );

      expect(response.status).toBe(200);
      expect(update.mock.calls[0][0].data).toEqual({
        email: "new@example.com",
      });
      expect(checkRateLimit).not.toHaveBeenCalled();
      expect(sendEmailChangeConfirmation).not.toHaveBeenCalled();
    });
  });

  const createRequest = (body: any): NextRequest => {
    return {
      json: async () => body,
      // withAuditContext reads req.headers via extractAuditContextFromHeaders.
      headers: new Headers(),
    } as NextRequest;
  };

  const createContext = (userId: string) => ({
    params: Promise.resolve({ userId }),
  });

  describe("Authentication", () => {
    it("returns 401 when user is not authenticated", async () => {
      (getServerAuthSession as any).mockResolvedValue(null);

      const request = createRequest({ name: "Updated Name" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });

    it("returns 401 when session has no user", async () => {
      (getServerAuthSession as any).mockResolvedValue({});

      const request = createRequest({ name: "Updated Name" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Unauthorized");
    });
  });

  describe("Authorization", () => {
    it("allows user to update their own profile", async () => {
      (getServerAuthSession as any).mockResolvedValue(mockUserSession);
      (baseDb.user.findUnique as any).mockResolvedValue(mockExistingUser);
      (baseDb.$transaction as any).mockResolvedValue({
        ...mockExistingUser,
        name: "Updated Name",
      });

      const request = createRequest({ name: "Updated Name" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);

      expect(response.status).toBe(200);
    });

    it("returns 403 when non-admin user tries to update another user", async () => {
      (getServerAuthSession as any).mockResolvedValue(mockUserSession);

      const request = createRequest({ name: "Updated Name" });
      const context = createContext("other-user-id");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.error).toBe("Forbidden");
    });

    it.each([
      ["access", { access: "ADMIN" }],
      ["roleId", { roleId: 2 }],
      ["isApi", { isApi: true }],
      ["isActive", { isActive: false }],
      ["isDeleted", { isDeleted: true }],
    ])(
      "returns 403 when a non-admin user sets %s on their own profile",
      async (field, body) => {
        (getServerAuthSession as any).mockResolvedValue(mockUserSession);

        const request = createRequest(body);
        const context = createContext("user-123");
        const response = await PATCH(request, context);
        const data = await response.json();

        expect(response.status).toBe(403);
        expect(data.error).toBe(`Only admins can update: ${field}`);
        expect(baseDb.user.findUnique).not.toHaveBeenCalled();
        expect(baseDb.$transaction).not.toHaveBeenCalled();
      }
    );

    it("allows admin to update any user", async () => {
      (getServerAuthSession as any).mockResolvedValue(mockAdminSession);
      (baseDb.user.findUnique as any).mockResolvedValue(mockExistingUser);
      (baseDb.$transaction as any).mockResolvedValue({
        ...mockExistingUser,
        name: "Updated Name",
      });

      const request = createRequest({ name: "Updated Name" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);

      expect(response.status).toBe(200);
    });
  });

  describe("User Existence Validation", () => {
    it("returns 404 when user does not exist", async () => {
      (baseDb.user.findUnique as any).mockResolvedValue(null);

      const request = createRequest({ name: "Updated Name" });
      const context = createContext("non-existent-user");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data.error).toBe("User not found");
    });
  });

  describe("Basic Field Updates", () => {
    beforeEach(() => {
      (baseDb.user.findUnique as any).mockResolvedValue(mockExistingUser);
    });

    it("updates user name", async () => {
      const updatedUser = { ...mockExistingUser, name: "New Name" };
      (baseDb.$transaction as any).mockImplementation(async (callback: any) => {
        return callback({
          user: {
            update: vi.fn().mockResolvedValue(updatedUser),
            findUnique: vi.fn().mockResolvedValue(updatedUser),
          },
          userPreferences: {
            findUnique: vi.fn().mockResolvedValue(updatedUser.userPreferences),
          },
        });
      });

      const request = createRequest({ name: "New Name" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.name).toBe("New Name");
    });

    it("updates user email", async () => {
      const updatedUser = {
        ...mockExistingUser,
        email: "newemail@example.com",
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({ email: "newemail@example.com" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.email).toBe("newemail@example.com");
    });

    it("updates user isActive status", async () => {
      const updatedUser = { ...mockExistingUser, isActive: false };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({ isActive: false });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.isActive).toBe(false);
    });

    it("updates user isApi flag", async () => {
      const updatedUser = { ...mockExistingUser, isApi: true };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({ isApi: true });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.isApi).toBe(true);
    });

    it("soft deletes user by setting isDeleted", async () => {
      const updatedUser = { ...mockExistingUser, isDeleted: true };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({ isDeleted: true });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.isDeleted).toBe(true);
    });

    it("updates user avatar image", async () => {
      const updatedUser = {
        ...mockExistingUser,
        image: "https://example.com/avatar.jpg",
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({
        image: "https://example.com/avatar.jpg",
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.image).toBe("https://example.com/avatar.jpg");
    });

    describe("a person setting their own avatar", () => {
      beforeEach(() => {
        (getServerAuthSession as any).mockResolvedValue(mockUserSession);
        (baseDb.$transaction as any).mockResolvedValue(mockExistingUser);
      });

      it.each([
        "/api/storage/uploads/avatars/user-123_1798394924552_abc_me.png",
        "/api/storage/uploads/avatars/user-123_1700000000000",
        "https://example.com/avatar.jpg",
        null,
      ])("accepts %j", async (image) => {
        const response = await PATCH(
          createRequest({ image }),
          createContext("user-123")
        );

        expect(response.status).toBe(200);
      });

      it.each([
        "/api/storage/uploads/attachments/case7_1_secret.pdf",
        "/api/storage/uploads/document-images/5_1_shot.png",
        "/api/storage/uploads/avatars/other-user_1_me.png",
        "/api/storage/uploads/avatars/user-1234_1_me.png",
      ])(
        "refuses a stored file that is not their avatar: %s",
        async (image) => {
          const response = await PATCH(
            createRequest({ image }),
            createContext("user-123")
          );

          expect(response.status).toBe(403);
          expect(baseDb.$transaction).not.toHaveBeenCalled();
        }
      );

      it("leaves an administrator free to set any image", async () => {
        (getServerAuthSession as any).mockResolvedValue(mockAdminSession);

        const response = await PATCH(
          createRequest({
            image: "/api/storage/uploads/avatars/admin-123_1_picked.png",
          }),
          createContext("user-123")
        );

        expect(response.status).toBe(200);
      });
    });

    it("removes user avatar by setting image to null", async () => {
      const updatedUser = { ...mockExistingUser, image: null };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({ image: null });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.image).toBeNull();
    });

    it("updates user access level", async () => {
      const updatedUser = { ...mockExistingUser, access: "PROJECTADMIN" };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({ access: "PROJECTADMIN" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.access).toBe("PROJECTADMIN");
    });

    it("updates user roleId", async () => {
      const updatedUser = { ...mockExistingUser, roleId: 2 };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({ roleId: 2 });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.roleId).toBe(2);
    });

    it("updates multiple fields at once", async () => {
      const updatedUser = {
        ...mockExistingUser,
        name: "New Name",
        email: "newemail@example.com",
        isActive: false,
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({
        name: "New Name",
        email: "newemail@example.com",
        isActive: false,
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.name).toBe("New Name");
      expect(data.data.email).toBe("newemail@example.com");
      expect(data.data.isActive).toBe(false);
    });
  });

  describe("User Preferences Updates", () => {
    beforeEach(() => {
      (baseDb.user.findUnique as any).mockResolvedValue(mockExistingUser);
    });

    it("updates theme preference", async () => {
      const updatedUser = {
        ...mockExistingUser,
        userPreferences: { ...mockExistingUser.userPreferences, theme: "Dark" },
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({ userPreferences: { theme: "Dark" } });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.userPreferences.theme).toBe("Dark");
    });

    it("updates the step layout preference", async () => {
      const updatedUser = {
        ...mockExistingUser,
        userPreferences: {
          ...mockExistingUser.userPreferences,
          stepLayout: "SIDE_BY_SIDE",
        },
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({
        userPreferences: { stepLayout: "SIDE_BY_SIDE" },
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.userPreferences.stepLayout).toBe("SIDE_BY_SIDE");
    });

    it("rejects an unknown step layout", async () => {
      const request = createRequest({
        userPreferences: { stepLayout: "DIAGONAL" },
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);

      expect(response.status).toBe(400);
    });

    it("updates locale preference", async () => {
      const updatedUser = {
        ...mockExistingUser,
        userPreferences: {
          ...mockExistingUser.userPreferences,
          locale: "es_ES",
        },
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({ userPreferences: { locale: "es_ES" } });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.userPreferences.locale).toBe("es_ES");
    });

    it("updates itemsPerPage preference", async () => {
      const updatedUser = {
        ...mockExistingUser,
        userPreferences: {
          ...mockExistingUser.userPreferences,
          itemsPerPage: "P25",
        },
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({
        userPreferences: { itemsPerPage: "P25" },
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.userPreferences.itemsPerPage).toBe("P25");
    });

    it("updates multiple preferences at once", async () => {
      const updatedUser = {
        ...mockExistingUser,
        userPreferences: {
          ...mockExistingUser.userPreferences,
          theme: "Dark",
          locale: "fr_FR",
          itemsPerPage: "P50",
        },
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({
        userPreferences: {
          theme: "Dark",
          locale: "fr_FR",
          itemsPerPage: "P50",
        },
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.userPreferences.theme).toBe("Dark");
      expect(data.data.userPreferences.locale).toBe("fr_FR");
      expect(data.data.userPreferences.itemsPerPage).toBe("P50");
    });

    it("creates preferences if they don't exist", async () => {
      const userWithoutPrefs = { ...mockExistingUser, userPreferences: null };
      (baseDb.user.findUnique as any).mockResolvedValue(userWithoutPrefs);

      const updatedUser = {
        ...mockExistingUser,
        userPreferences: {
          userId: "user-123",
          theme: "Dark",
          locale: "en_US",
          itemsPerPage: "P10",
          dateFormat: "MM_DD_YYYY_DASH",
          timeFormat: "HH_MM_A",
          timezone: "Etc/UTC",
          notificationMode: "USE_GLOBAL",
        },
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({ userPreferences: { theme: "Dark" } });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.userPreferences).toBeDefined();
      expect(data.data.userPreferences.theme).toBe("Dark");
    });

    it("updates notification preferences", async () => {
      const updatedUser = {
        ...mockExistingUser,
        userPreferences: {
          ...mockExistingUser.userPreferences,
          notificationMode: "IN_APP_EMAIL_IMMEDIATE",
        },
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({
        userPreferences: {
          notificationMode: "IN_APP_EMAIL_IMMEDIATE",
        },
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.userPreferences.notificationMode).toBe(
        "IN_APP_EMAIL_IMMEDIATE"
      );
    });

    it("updates date and time format preferences", async () => {
      const updatedUser = {
        ...mockExistingUser,
        userPreferences: {
          ...mockExistingUser.userPreferences,
          dateFormat: "DD_MM_YYYY_SLASH",
          timeFormat: "HH_MM",
          timezone: "America/New_York",
        },
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({
        userPreferences: {
          dateFormat: "DD_MM_YYYY_SLASH",
          timeFormat: "HH_MM",
          timezone: "America/New_York",
        },
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.userPreferences.dateFormat).toBe("DD_MM_YYYY_SLASH");
      expect(data.data.userPreferences.timeFormat).toBe("HH_MM");
      expect(data.data.userPreferences.timezone).toBe("America/New_York");
    });
  });

  describe("Combined Updates", () => {
    beforeEach(() => {
      (baseDb.user.findUnique as any).mockResolvedValue(mockExistingUser);
    });

    it("updates both basic fields and preferences in one request", async () => {
      const updatedUser = {
        ...mockExistingUser,
        name: "Updated Name",
        email: "updated@example.com",
        userPreferences: {
          ...mockExistingUser.userPreferences,
          theme: "Dark",
          itemsPerPage: "P25",
        },
      };
      (baseDb.$transaction as any).mockResolvedValue(updatedUser);

      const request = createRequest({
        name: "Updated Name",
        email: "updated@example.com",
        userPreferences: {
          theme: "Dark",
          itemsPerPage: "P25",
        },
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.name).toBe("Updated Name");
      expect(data.data.email).toBe("updated@example.com");
      expect(data.data.userPreferences.theme).toBe("Dark");
      expect(data.data.userPreferences.itemsPerPage).toBe("P25");
    });
  });

  describe("Validation", () => {
    beforeEach(() => {
      (baseDb.user.findUnique as any).mockResolvedValue(mockExistingUser);
    });

    it("returns 400 for invalid email format", async () => {
      const request = createRequest({ email: "invalid-email" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid input");
      expect(data.details).toBeDefined();
    });

    it("returns 400 for empty name", async () => {
      const request = createRequest({ name: "" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid input");
    });

    it("returns 400 for invalid access level", async () => {
      const request = createRequest({ access: "INVALID_ACCESS" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid input");
    });

    it("returns 400 for invalid theme", async () => {
      const request = createRequest({
        userPreferences: { theme: "InvalidTheme" },
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid input");
    });

    it("returns 400 for invalid locale", async () => {
      const request = createRequest({
        userPreferences: { locale: "invalid_locale" },
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid input");
    });

    it("returns 400 for invalid itemsPerPage", async () => {
      const request = createRequest({
        userPreferences: { itemsPerPage: "P999" },
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid input");
    });

    it("returns 400 for non-integer roleId", async () => {
      const request = createRequest({ roleId: 1.5 });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid input");
    });

    it("accepts all supported locale values", async () => {
      const locales = ["en_US", "es_ES", "fr_FR", "it_IT", "de_DE"];

      for (const locale of locales) {
        const updatedUser = {
          ...mockExistingUser,
          userPreferences: { ...mockExistingUser.userPreferences, locale },
        };
        (baseDb.$transaction as any).mockResolvedValue(updatedUser);

        const request = createRequest({ userPreferences: { locale } });
        const context = createContext("user-123");
        const response = await PATCH(request, context);

        expect(response.status).toBe(200);
      }
    });

    it("accepts valid request with all supported theme values", async () => {
      const themes = ["Light", "Dark", "System", "Green", "Orange", "Purple"];

      for (const theme of themes) {
        const updatedUser = {
          ...mockExistingUser,
          userPreferences: { ...mockExistingUser.userPreferences, theme },
        };
        (baseDb.$transaction as any).mockResolvedValue(updatedUser);

        const request = createRequest({ userPreferences: { theme } });
        const context = createContext("user-123");
        const response = await PATCH(request, context);

        expect(response.status).toBe(200);
      }
    });

    it("accepts empty body (no-op update)", async () => {
      (baseDb.$transaction as any).mockResolvedValue(mockExistingUser);

      const request = createRequest({});
      const context = createContext("user-123");
      const response = await PATCH(request, context);

      expect(response.status).toBe(200);
    });
  });

  describe("Error Handling", () => {
    beforeEach(() => {
      (baseDb.user.findUnique as any).mockResolvedValue(mockExistingUser);
    });

    it("returns 400 when email already exists (P2002 Prisma error)", async () => {
      const dbError = {
        code: "P2002",
        message: "Unique constraint failed",
      };
      (baseDb.$transaction as any).mockRejectedValue(dbError);

      const request = createRequest({ email: "existing@example.com" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Email already exists");
    });

    it("returns 500 for database transaction failure", async () => {
      (baseDb.$transaction as any).mockRejectedValue(
        new Error("Database error")
      );

      const request = createRequest({ name: "Updated Name" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toBe("Failed to update user");
    });

    it("returns 500 for unexpected errors", async () => {
      (baseDb.$transaction as any).mockRejectedValue(
        new Error("Unexpected error")
      );

      const request = createRequest({ name: "Updated Name" });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toBe("Failed to update user");
    });
  });

  describe("Transaction Behavior", () => {
    beforeEach(() => {
      (baseDb.user.findUnique as any).mockResolvedValue(mockExistingUser);
    });

    it("executes updates in a transaction to ensure atomicity", async () => {
      let transactionCallbackCalled = false;

      (baseDb.$transaction as any).mockImplementation(async (callback: any) => {
        transactionCallbackCalled = true;

        // Mock transaction context
        const txMock = {
          user: {
            update: vi.fn().mockResolvedValue(mockExistingUser),
            findUnique: vi.fn().mockResolvedValue(mockExistingUser),
          },
          userPreferences: {
            update: vi.fn(),
            findUnique: vi
              .fn()
              .mockResolvedValue(mockExistingUser.userPreferences),
          },
        };

        return await callback(txMock);
      });

      const request = createRequest({
        name: "Updated Name",
        userPreferences: { theme: "Dark" },
      });
      const context = createContext("user-123");
      await PATCH(request, context);

      expect(transactionCallbackCalled).toBe(true);
      expect(baseDb.$transaction).toHaveBeenCalledTimes(1);
    });

    it("returns final user state after transaction completes", async () => {
      const finalUserState = {
        ...mockExistingUser,
        name: "Final Name",
        userPreferences: { ...mockExistingUser.userPreferences, theme: "Dark" },
      };

      (baseDb.$transaction as any).mockResolvedValue(finalUserState);

      const request = createRequest({
        name: "Final Name",
        userPreferences: { theme: "Dark" },
      });
      const context = createContext("user-123");
      const response = await PATCH(request, context);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.data.name).toBe("Final Name");
      expect(data.data.userPreferences.theme).toBe("Dark");
    });
  });
});
