// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { createUserRegistrationNotification, captureAuditEvent } = vi.hoisted(
  () => ({
    createUserRegistrationNotification: vi.fn(
      async (..._args: any[]) => undefined
    ),
    captureAuditEvent: vi.fn(async (..._args: any[]) => undefined),
  })
);
vi.mock("~/lib/services/notificationService", () => ({
  NotificationService: { createUserRegistrationNotification },
}));
vi.mock("~/lib/services/auditLog", () => ({ captureAuditEvent }));

import { createSelfRegisteredUser } from "./createSelfRegisteredUser";

function makeDb(opts?: {
  defaultAccess?: string | null;
  defaultRole?: { id: number } | null;
  userRole?: { id: number } | null;
}) {
  return {
    registrationSettings: {
      findFirst: vi.fn(async () =>
        opts?.defaultAccess === null
          ? null
          : { defaultAccess: opts?.defaultAccess ?? "NONE" }
      ),
    },
    roles: {
      findFirst: vi.fn(async ({ where }: any) =>
        where.isDefault
          ? opts?.defaultRole === undefined
            ? { id: 7 }
            : opts.defaultRole
          : opts?.userRole === undefined
            ? { id: 2 }
            : opts.userRole
      ),
    },
    user: {
      create: vi.fn(async ({ data }: any) => ({
        id: "user-new",
        email: data.email,
        name: data.name,
        image: data.image ?? null,
        emailVerified: data.emailVerified,
      })),
    },
  } as any;
}

beforeEach(() => {
  createUserRegistrationNotification.mockClear();
  captureAuditEvent.mockClear();
});

describe("createSelfRegisteredUser", () => {
  it("creates a verified SSO account with the default access and role", async () => {
    const db = makeDb({ defaultAccess: "NONE" });

    const user = await createSelfRegisteredUser(db, {
      email: "ada@example.com",
      source: "magicLink",
    });

    const { data } = db.user.create.mock.calls[0][0];
    expect(data).toMatchObject({
      email: "ada@example.com",
      name: "ada",
      authMethod: "SSO",
      access: "NONE",
      roleId: 7,
      emailVerified: expect.any(Date),
    });
    expect(data.password).toMatch(/^\$2[aby]\$10\$/);
    expect(data.userPreferences.create).toMatchObject({ locale: "en_US" });
    expect(user).toEqual({
      id: "user-new",
      email: "ada@example.com",
      name: "ada",
      image: null,
      emailVerified: expect.any(Date),
    });
  });

  it("keeps the name and image a provider gave", async () => {
    const db = makeDb();

    await createSelfRegisteredUser(db, {
      email: "ada@example.com",
      name: "Ada Lovelace",
      image: "https://example.com/a.png",
      source: "sso",
    });

    expect(db.user.create.mock.calls[0][0].data).toMatchObject({
      name: "Ada Lovelace",
      image: "https://example.com/a.png",
    });
  });

  it("falls back to no access level without settings and to the 'user' role", async () => {
    const db = makeDb({ defaultAccess: null, defaultRole: null });

    await createSelfRegisteredUser(db, {
      email: "ada@example.com",
      source: "sso",
    });

    expect(db.user.create.mock.calls[0][0].data).toMatchObject({
      access: "NONE",
      roleId: 2,
    });
  });

  it("refuses when no role can be assigned", async () => {
    const db = makeDb({ defaultRole: null, userRole: null });

    await expect(
      createSelfRegisteredUser(db, { email: "a@example.com", source: "sso" })
    ).rejects.toThrow("No default role found");
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("tells administrators and audits the registration with its source", async () => {
    await createSelfRegisteredUser(makeDb(), {
      email: "ada@example.com",
      source: "magicLink",
    });

    expect(createUserRegistrationNotification).toHaveBeenCalledWith(
      "ada",
      "ada@example.com",
      "user-new",
      "magicLink"
    );
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "CREATE",
        entityType: "User",
        entityId: "user-new",
        metadata: { selfRegistration: "magicLink" },
      })
    );
  });

  it("still returns the account when telling or auditing fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    createUserRegistrationNotification.mockRejectedValueOnce(new Error("q"));
    captureAuditEvent.mockRejectedValueOnce(new Error("audit"));

    const user = await createSelfRegisteredUser(makeDb(), {
      email: "ada@example.com",
      source: "sso",
    });

    expect(user.id).toBe("user-new");
  });
});
