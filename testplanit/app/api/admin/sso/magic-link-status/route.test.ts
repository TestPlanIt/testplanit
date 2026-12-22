// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

const { getServerAuthSession } = vi.hoisted(() => ({
  getServerAuthSession: vi.fn(async (): Promise<any> => null),
}));
vi.mock("~/server/auth", () => ({ getServerAuthSession }));

import { GET } from "./route";

const callGET = () => (GET as unknown as () => Promise<Response>)();
const EMAIL_ENV = {
  EMAIL_SERVER_HOST: "smtp.example.com",
  EMAIL_SERVER_PORT: "587",
  EMAIL_SERVER_USER: "user",
  EMAIL_SERVER_PASSWORD: "password",
  EMAIL_FROM: "noreply@example.com",
};

beforeEach(() => {
  Object.assign(process.env, EMAIL_ENV);
  delete process.env.PASSWORDLESS_DEVICE_BOUND;
  getServerAuthSession.mockResolvedValue({
    user: { id: "admin-1", access: "ADMIN" },
  });
});

afterEach(() => {
  for (const key of Object.keys(EMAIL_ENV)) delete process.env[key];
  delete process.env.PASSWORDLESS_DEVICE_BOUND;
});

describe("GET /api/admin/sso/magic-link-status", () => {
  it("is for administrators only", async () => {
    getServerAuthSession.mockResolvedValue({
      user: { id: "user-1", access: "USER" },
    });

    expect((await callGET()).status).toBe(401);
  });

  it("reports the email server and device-bound sign-in", async () => {
    expect(await (await callGET()).json()).toEqual({
      configured: true,
      deviceBound: true,
    });
  });

  it("reports device-bound sign-in turned off", async () => {
    process.env.PASSWORDLESS_DEVICE_BOUND = "false";
    delete process.env.EMAIL_FROM;

    expect(await (await callGET()).json()).toEqual({
      configured: false,
      deviceBound: false,
    });
  });
});
