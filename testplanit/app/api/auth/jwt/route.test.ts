// @vitest-environment node
import jsonwebtoken from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.TIPTAP_COLLAB_SECRET = "collab-secret";
});

vi.mock("~/server/auth", () => ({ getServerAuthSession: vi.fn() }));

import { getServerAuthSession } from "~/server/auth";
import { POST } from "./route";

describe("POST /api/auth/jwt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses a caller who is not signed in", async () => {
    (getServerAuthSession as any).mockResolvedValue(null);

    const response = await POST();

    expect(response.status).toBe(401);
    expect(await response.json()).not.toHaveProperty("token");
  });

  it("mints a token for a signed-in user", async () => {
    (getServerAuthSession as any).mockResolvedValue({ user: { id: "user-1" } });

    const response = await POST();
    const { token } = await response.json();

    expect(response.status).toBe(200);
    expect(() => jsonwebtoken.verify(token, "collab-secret")).not.toThrow();
  });
});
