// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));
vi.mock("~/server/db", () => ({ db: {} }));

const { isMagicLinkRegistrationEnabled } = vi.hoisted(() => ({
  isMagicLinkRegistrationEnabled: vi.fn(async (..._args: any[]) => false),
}));
vi.mock("~/lib/passwordless", () => ({ isMagicLinkRegistrationEnabled }));

import { GET } from "./route";

const callGET = () => (GET as unknown as () => Promise<Response>)();

describe("GET /api/auth/passwordless/config", () => {
  it("reports self-registration off, uncached", async () => {
    isMagicLinkRegistrationEnabled.mockResolvedValue(false);

    const res = await callGET();

    expect(await res.json()).toEqual({ selfRegistration: false });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("reports self-registration on", async () => {
    isMagicLinkRegistrationEnabled.mockResolvedValue(true);

    expect(await (await callGET()).json()).toEqual({ selfRegistration: true });
  });
});
