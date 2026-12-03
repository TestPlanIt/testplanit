import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock dependencies using vi.hoisted
const {
  mockDb,
  mockHash,
  mockIsEmailServerConfigured,
  mockIsEmailDomainAllowed,
} = vi.hoisted(() => ({
  mockDb: {
    user: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    registrationSettings: {
      findFirst: vi.fn(),
    },
    roles: {
      findFirst: vi.fn(),
    },
    ssoProvider: {
      findFirst: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  mockHash: vi.fn(),
  mockIsEmailServerConfigured: vi.fn(),
  mockIsEmailDomainAllowed: vi.fn(),
}));

vi.mock("~/server/db", () => ({
  db: mockDb,
}));

vi.mock("bcrypt", () => ({
  hash: mockHash,
}));

vi.mock("~/lib/email/emailConfig", () => ({
  isEmailServerConfigured: mockIsEmailServerConfigured,
}));

vi.mock("~/lib/utils/email-domain-validation", () => ({
  isEmailDomainAllowed: mockIsEmailDomainAllowed,
}));

const mockRegistrationNotification = vi.hoisted(() => vi.fn());
vi.mock("~/lib/services/notificationService", () => ({
  NotificationService: {
    createUserRegistrationNotification: mockRegistrationNotification,
  },
}));

// Import the route after mocking
import { POST as signup } from "./route";

describe("POST /api/auth/signup", () => {
  const createRequest = (body: object) => {
    return new NextRequest("http://localhost/api/auth/signup", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });
  };

  // The server mints the verification token; whatever the body says is ignored.
  const SERVER_TOKEN = expect.stringMatching(/^[0-9a-f]{64}$/);

  const validSignupData = {
    name: "Test User",
    email: "test@example.com",
    password: "password123",
    emailVerifToken: "verification-token-123",
  };

  const mockNewUser = {
    id: "user-123",
    name: "Test User",
    email: "test@example.com",
    access: "NONE",
    createdAt: new Date(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockHash.mockResolvedValue("hashed-password");
    // Default: email server is configured
    mockIsEmailServerConfigured.mockReturnValue(true);
    // Default: the address's domain may register
    mockIsEmailDomainAllowed.mockResolvedValue(true);
    mockDb.roles.findFirst.mockResolvedValue({ id: 1 });
    mockDb.ssoProvider.findFirst.mockResolvedValue(null);
  });

  describe("Email Verification Required (default)", () => {
    beforeEach(() => {
      // Default: requireEmailVerification = true
      mockDb.registrationSettings.findFirst.mockResolvedValue({
        id: "default-settings",
        requireEmailVerification: true,
        restrictEmailDomains: false,
        allowOpenRegistration: true,
        defaultAccess: "NONE",
        force2FANonSSO: false,
        force2FAAllLogins: false,
      });
    });

    it("should create user with emailVerified as null when verification is required", async () => {
      mockDb.user.findFirst.mockResolvedValue(null);
      mockDb.$transaction.mockImplementation(async (callback) => {
        const tx = {
          user: {
            create: mockDb.user.create,
          },
        };
        return callback(tx);
      });
      mockDb.user.create.mockResolvedValue(mockNewUser);

      const response = await signup(createRequest(validSignupData));
      const data = await response.json();

      expect(response.status).toBe(201);
      expect(data.data).toEqual({
        ...mockNewUser,
        createdAt: mockNewUser.createdAt.toISOString(),
      });
      expect(mockDb.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          name: "Test User",
          email: "test@example.com",
          password: "hashed-password",
          emailVerifToken: SERVER_TOKEN,
          emailVerified: null,
          access: "NONE",
          roleId: 1,
          isActive: true,
          isDeleted: false,
          authMethod: "INTERNAL",
        }),
        select: expect.any(Object),
      });
    });

    it("tells the administrators about the new account", async () => {
      mockDb.user.findFirst.mockResolvedValue(null);
      mockDb.$transaction.mockImplementation(async (callback) => {
        const tx = {
          user: {
            create: mockDb.user.create,
          },
        };
        return callback(tx);
      });
      mockDb.user.create.mockResolvedValue(mockNewUser);

      const response = await signup(createRequest(validSignupData));

      expect(response.status).toBe(201);
      expect(mockRegistrationNotification).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.any(String),
        "form"
      );
    });

    it("should store a server-generated emailVerifToken when verification is required, never the submitted one", async () => {
      mockDb.user.findFirst.mockResolvedValue(null);
      mockDb.$transaction.mockImplementation(async (callback) => {
        const tx = {
          user: {
            create: mockDb.user.create,
          },
        };
        return callback(tx);
      });
      mockDb.user.create.mockResolvedValue(mockNewUser);

      await signup(createRequest(validSignupData));

      expect(mockDb.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          emailVerifToken: SERVER_TOKEN,
        }),
        select: expect.any(Object),
      });
    });
  });

  describe("Email Verification Not Required", () => {
    beforeEach(() => {
      // requireEmailVerification = false
      mockDb.registrationSettings.findFirst.mockResolvedValue({
        id: "default-settings",
        requireEmailVerification: false,
        restrictEmailDomains: false,
        allowOpenRegistration: true,
        defaultAccess: "NONE",
        force2FANonSSO: false,
        force2FAAllLogins: false,
      });
    });

    it("should create user with emailVerified set to current timestamp when verification is not required", async () => {
      mockDb.user.findFirst.mockResolvedValue(null);
      mockDb.$transaction.mockImplementation(async (callback) => {
        const tx = {
          user: {
            create: mockDb.user.create,
          },
        };
        return callback(tx);
      });
      mockDb.user.create.mockResolvedValue(mockNewUser);

      const beforeRequest = new Date();
      const response = await signup(createRequest(validSignupData));
      const afterRequest = new Date();

      expect(response.status).toBe(201);

      // Verify emailVerified is set to a timestamp
      const createCall = mockDb.user.create.mock.calls[0][0];
      const emailVerified = createCall.data.emailVerified;

      expect(emailVerified).toBeInstanceOf(Date);
      expect(emailVerified.getTime()).toBeGreaterThanOrEqual(
        beforeRequest.getTime()
      );
      expect(emailVerified.getTime()).toBeLessThanOrEqual(
        afterRequest.getTime()
      );
    });

    it("should not store emailVerifToken when verification is not required", async () => {
      mockDb.user.findFirst.mockResolvedValue(null);
      mockDb.$transaction.mockImplementation(async (callback) => {
        const tx = {
          user: {
            create: mockDb.user.create,
          },
        };
        return callback(tx);
      });
      mockDb.user.create.mockResolvedValue(mockNewUser);

      await signup(createRequest(validSignupData));

      expect(mockDb.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          emailVerifToken: null,
        }),
        select: expect.any(Object),
      });
    });
  });

  describe("No Registration Settings (defaults to requiring verification)", () => {
    beforeEach(() => {
      mockDb.registrationSettings.findFirst.mockResolvedValue(null);
    });

    it("should require email verification by default when no settings exist", async () => {
      mockDb.user.findFirst.mockResolvedValue(null);
      mockDb.$transaction.mockImplementation(async (callback) => {
        const tx = {
          user: {
            create: mockDb.user.create,
          },
        };
        return callback(tx);
      });
      mockDb.user.create.mockResolvedValue(mockNewUser);

      await signup(createRequest(validSignupData));

      expect(mockDb.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          emailVerified: null,
          emailVerifToken: SERVER_TOKEN,
        }),
        select: expect.any(Object),
      });
    });
  });

  describe("Validation and Error Handling", () => {
    beforeEach(() => {
      mockDb.registrationSettings.findFirst.mockResolvedValue({
        requireEmailVerification: true,
      });
    });

    it("should return 403 when open registration is disabled", async () => {
      mockDb.user.findFirst.mockResolvedValue(null);
      mockDb.registrationSettings.findFirst.mockResolvedValue({
        allowOpenRegistration: false,
        requireEmailVerification: true,
      });

      const response = await signup(createRequest(validSignupData));
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.errorCode).toBe("auth.signup.registrationDisabled");
      expect(mockDb.$transaction).not.toHaveBeenCalled();
    });

    it("should return 403 when Force SSO is enabled", async () => {
      mockDb.user.findFirst.mockResolvedValue(null);
      mockDb.ssoProvider.findFirst.mockResolvedValue({ id: "provider-1" });

      const response = await signup(createRequest(validSignupData));
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.errorCode).toBe("auth.signup.registrationDisabled");
      expect(mockDb.ssoProvider.findFirst).toHaveBeenCalledWith({
        where: { forceSso: true },
        select: { id: true },
      });
      expect(mockHash).not.toHaveBeenCalled();
      expect(mockDb.$transaction).not.toHaveBeenCalled();
    });
  });

  describe("Access Level and Role", () => {
    beforeEach(() => {
      mockDb.user.findFirst.mockResolvedValue(null);
      mockDb.$transaction.mockImplementation(async (callback) => {
        const tx = {
          user: {
            create: mockDb.user.create,
          },
        };
        return callback(tx);
      });
      mockDb.user.create.mockResolvedValue(mockNewUser);
    });

    it("should ignore access and roleId sent in the request", async () => {
      mockDb.registrationSettings.findFirst.mockResolvedValue({
        allowOpenRegistration: true,
        requireEmailVerification: true,
        defaultAccess: "NONE",
      });
      mockDb.roles.findFirst.mockResolvedValue({ id: 7 });

      const response = await signup(
        createRequest({ ...validSignupData, access: "ADMIN", roleId: 99 })
      );

      expect(response.status).toBe(201);
      expect(mockDb.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ access: "NONE", roleId: 7 }),
        select: expect.any(Object),
      });
    });

    it("should use the default access from registration settings", async () => {
      mockDb.registrationSettings.findFirst.mockResolvedValue({
        allowOpenRegistration: true,
        requireEmailVerification: true,
        defaultAccess: "USER",
      });

      await signup(createRequest(validSignupData));

      expect(mockDb.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ access: "USER" }),
        select: expect.any(Object),
      });
    });

    it("should default access to NONE when no registration settings exist", async () => {
      mockDb.registrationSettings.findFirst.mockResolvedValue(null);

      await signup(createRequest(validSignupData));

      expect(mockDb.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ access: "NONE" }),
        select: expect.any(Object),
      });
    });

    it("should return 500 when no default role exists", async () => {
      mockDb.registrationSettings.findFirst.mockResolvedValue(null);
      mockDb.roles.findFirst.mockResolvedValue(null);

      const response = await signup(createRequest(validSignupData));

      expect(response.status).toBe(500);
      expect(mockDb.$transaction).not.toHaveBeenCalled();
    });

    it("should return 400 when user already exists", async () => {
      mockDb.user.findFirst.mockResolvedValue({
        id: "existing-user",
        email: "test@example.com",
      });

      const response = await signup(createRequest(validSignupData));
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("User with this email already exists");
    });

    it("should return 400 for invalid email format", async () => {
      const invalidData = {
        ...validSignupData,
        email: "invalid-email",
      };

      const response = await signup(createRequest(invalidData));
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid input");
    });

    it("should return 400 for missing required fields", async () => {
      const invalidData = {
        email: "test@example.com",
        // Missing name and password
      };

      const response = await signup(createRequest(invalidData));
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid input");
    });

    it("should return 400 for password too short", async () => {
      const invalidData = {
        ...validSignupData,
        password: "123", // Less than 4 characters
      };

      const response = await signup(createRequest(invalidData));
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid input");
    });

    it("should handle a unique constraint violation on email", async () => {
      mockDb.user.findFirst.mockResolvedValue(null);
      // v3 surfaces the Postgres unique violation as the driver error text;
      // isUniqueConstraintError matches on "unique constraint" / "duplicate key".
      mockDb.$transaction.mockRejectedValue(
        new Error(
          'duplicate key value violates unique constraint "User_email_key"'
        )
      );

      const response = await signup(createRequest(validSignupData));
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("User with this email already exists");
    });

    it("should return 500 on unexpected database error", async () => {
      mockDb.user.findFirst.mockResolvedValue(null);
      mockDb.$transaction.mockRejectedValue(
        new Error("Database connection failed")
      );

      const response = await signup(createRequest(validSignupData));
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toBe("Failed to create user");
    });
  });

  describe("User Preferences Creation", () => {
    beforeEach(() => {
      mockDb.registrationSettings.findFirst.mockResolvedValue({
        requireEmailVerification: true,
      });
      mockDb.user.findFirst.mockResolvedValue(null);
    });

    it("should create default user preferences during signup", async () => {
      let preferencesCreated = false;

      mockDb.$transaction.mockImplementation(async (callback) => {
        const tx = {
          user: {
            create: vi.fn().mockImplementation((args) => {
              // Check if userPreferences.create is present
              if (args.data.userPreferences?.create) {
                preferencesCreated = true;
                expect(args.data.userPreferences.create).toEqual({
                  itemsPerPage: "P10",
                  dateFormat: "MM_DD_YYYY_DASH",
                  timeFormat: "HH_MM_A",
                  theme: "Light",
                  locale: "en_US",
                });
              }
              return mockNewUser;
            }),
          },
        };
        return callback(tx);
      });

      await signup(createRequest(validSignupData));

      expect(preferencesCreated).toBe(true);
    });
  });

  describe("Password Hashing", () => {
    beforeEach(() => {
      mockDb.registrationSettings.findFirst.mockResolvedValue({
        requireEmailVerification: true,
      });
      mockDb.user.findFirst.mockResolvedValue(null);
    });

    it("should hash password with bcrypt (10 rounds)", async () => {
      mockDb.$transaction.mockImplementation(async (callback) => {
        const tx = {
          user: {
            create: mockDb.user.create,
          },
        };
        return callback(tx);
      });
      mockDb.user.create.mockResolvedValue(mockNewUser);

      await signup(createRequest(validSignupData));

      expect(mockHash).toHaveBeenCalledWith("password123", 10);
    });

    it("should store hashed password, not plain text", async () => {
      mockDb.$transaction.mockImplementation(async (callback) => {
        const tx = {
          user: {
            create: mockDb.user.create,
          },
        };
        return callback(tx);
      });
      mockDb.user.create.mockResolvedValue(mockNewUser);

      await signup(createRequest(validSignupData));

      expect(mockDb.user.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          password: "hashed-password",
        }),
        select: expect.any(Object),
      });
    });
  });

  describe("Response Data", () => {
    beforeEach(() => {
      mockDb.registrationSettings.findFirst.mockResolvedValue({
        requireEmailVerification: true,
      });
      mockDb.user.findFirst.mockResolvedValue(null);
      mockDb.$transaction.mockImplementation(async (callback) => {
        const tx = {
          user: {
            create: mockDb.user.create,
          },
        };
        return callback(tx);
      });
      mockDb.user.create.mockResolvedValue(mockNewUser);
    });

    it("should return 201 status on successful signup", async () => {
      const response = await signup(createRequest(validSignupData));

      expect(response.status).toBe(201);
    });

    it("should return limited user data (no sensitive fields)", async () => {
      const response = await signup(createRequest(validSignupData));
      const data = await response.json();

      expect(data.data).toEqual({
        id: "user-123",
        name: "Test User",
        email: "test@example.com",
        access: "NONE",
        createdAt: expect.any(String),
      });

      // Should NOT include password, emailVerifToken, etc.
      expect(data.data.password).toBeUndefined();
      expect(data.data.emailVerifToken).toBeUndefined();
    });
  });

  describe("Email Server Configuration", () => {
    describe("When email server is NOT configured", () => {
      beforeEach(() => {
        mockIsEmailServerConfigured.mockReturnValue(false);
        mockDb.user.findFirst.mockResolvedValue(null);
        mockDb.$transaction.mockImplementation(async (callback) => {
          const tx = {
            user: {
              create: mockDb.user.create,
            },
          };
          return callback(tx);
        });
        mockDb.user.create.mockResolvedValue(mockNewUser);
      });

      it("should disable email verification even when registration settings require it", async () => {
        // Settings say requireEmailVerification: true
        mockDb.registrationSettings.findFirst.mockResolvedValue({
          id: "default-settings",
          requireEmailVerification: true,
          restrictEmailDomains: false,
          allowOpenRegistration: true,
          defaultAccess: "NONE",
          force2FANonSSO: false,
          force2FAAllLogins: false,
        });

        const beforeRequest = new Date();
        await signup(createRequest(validSignupData));
        const afterRequest = new Date();

        // Should create user with emailVerified set (not null)
        const createCall = mockDb.user.create.mock.calls[0][0];
        const emailVerified = createCall.data.emailVerified;

        expect(emailVerified).toBeInstanceOf(Date);
        expect(emailVerified.getTime()).toBeGreaterThanOrEqual(
          beforeRequest.getTime()
        );
        expect(emailVerified.getTime()).toBeLessThanOrEqual(
          afterRequest.getTime()
        );
      });

      it("should not store emailVerifToken even when provided", async () => {
        mockDb.registrationSettings.findFirst.mockResolvedValue({
          requireEmailVerification: true,
        });

        await signup(createRequest(validSignupData));

        expect(mockDb.user.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            emailVerifToken: null,
          }),
          select: expect.any(Object),
        });
      });

      it("should work correctly when settings require verification but email server is missing", async () => {
        mockDb.registrationSettings.findFirst.mockResolvedValue({
          requireEmailVerification: true,
        });

        const response = await signup(createRequest(validSignupData));

        expect(response.status).toBe(201);
        expect(mockDb.user.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            emailVerified: expect.any(Date),
            emailVerifToken: null,
          }),
          select: expect.any(Object),
        });
      });

      it("should still work when settings do not require verification", async () => {
        mockDb.registrationSettings.findFirst.mockResolvedValue({
          requireEmailVerification: false,
        });

        const response = await signup(createRequest(validSignupData));

        expect(response.status).toBe(201);
        expect(mockDb.user.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            emailVerified: expect.any(Date),
            emailVerifToken: null,
          }),
          select: expect.any(Object),
        });
      });
    });

    describe("When email server IS configured", () => {
      beforeEach(() => {
        mockIsEmailServerConfigured.mockReturnValue(true);
        mockDb.user.findFirst.mockResolvedValue(null);
        mockDb.$transaction.mockImplementation(async (callback) => {
          const tx = {
            user: {
              create: mockDb.user.create,
            },
          };
          return callback(tx);
        });
        mockDb.user.create.mockResolvedValue(mockNewUser);
      });

      it("should respect requireEmailVerification setting when true", async () => {
        mockDb.registrationSettings.findFirst.mockResolvedValue({
          requireEmailVerification: true,
        });

        await signup(createRequest(validSignupData));

        expect(mockDb.user.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            emailVerified: null,
            emailVerifToken: SERVER_TOKEN,
          }),
          select: expect.any(Object),
        });
      });

      it("should respect requireEmailVerification setting when false", async () => {
        mockDb.registrationSettings.findFirst.mockResolvedValue({
          requireEmailVerification: false,
        });

        await signup(createRequest(validSignupData));

        expect(mockDb.user.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            emailVerified: expect.any(Date),
            emailVerifToken: null,
          }),
          select: expect.any(Object),
        });
      });
    });
  });

  describe("Email domain restrictions", () => {
    it("refuses an address outside the allowed domains, whatever the sign-up page checked", async () => {
      mockDb.registrationSettings.findFirst.mockResolvedValue({
        allowOpenRegistration: true,
        requireEmailVerification: true,
      });
      mockIsEmailDomainAllowed.mockResolvedValue(false);

      const response = await signup(
        createRequest({
          name: "Intruder",
          email: "intruder@evil.example",
          password: "password123",
        })
      );

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        errorCode: "auth.signup.errors.domainRestricted",
      });
      expect(mockIsEmailDomainAllowed).toHaveBeenCalledWith(
        "intruder@evil.example"
      );
      expect(mockDb.user.create).not.toHaveBeenCalled();
    });
  });
});
