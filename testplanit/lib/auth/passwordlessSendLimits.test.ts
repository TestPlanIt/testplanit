// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.NEXTAUTH_SECRET = "test-secret-key-at-least-32-chars-long";
});

const { valkey } = vi.hoisted(() => ({
  valkey: { current: null as null | { eval: ReturnType<typeof vi.fn> } },
}));
vi.mock("~/lib/valkey", () => ({
  get default() {
    return valkey.current;
  },
}));

const { tenant } = vi.hoisted(() => ({
  tenant: { id: null as string | null },
}));
vi.mock("~/lib/multiTenantDb", () => ({
  getCurrentTenantId: () => tenant.id,
}));

const { consumeOnce } = vi.hoisted(() => ({
  consumeOnce: vi.fn(async (..._args: any[]) => true),
}));
vi.mock("~/lib/auth-security", () => ({ consumeOnce }));

const { findMany, createNotification } = vi.hoisted(() => ({
  findMany: vi.fn(async (..._args: any[]) => [
    { id: "admin-1" },
    { id: "admin-2" },
  ]),
  createNotification: vi.fn(async (..._args: any[]) => undefined),
}));
vi.mock("~/server/db", () => ({ db: { user: { findMany } } }));
vi.mock("~/lib/services/notificationService", () => ({
  NotificationService: { createNotification },
}));

import {
  _resetSendLimitsForTesting,
  checkIpHourlyLimit,
  getIpHourlyLimit,
  getSendCeilingPerHour,
  reportSendCeilingReached,
  reserveNoAccountSend,
  SEND_CEILING_ALERT,
} from "./passwordlessSendLimits";

beforeEach(() => {
  valkey.current = null;
  tenant.id = null;
  _resetSendLimitsForTesting();
  delete process.env.PASSWORDLESS_IP_LIMIT_PER_HOUR;
  delete process.env.PASSWORDLESS_SEND_CEILING_PER_HOUR;
  consumeOnce.mockClear();
  consumeOnce.mockResolvedValue(true);
  findMany.mockClear();
  createNotification.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("limit settings", () => {
  it("defaults to 5 per IP and 200 per tenant", () => {
    expect(getIpHourlyLimit()).toBe(5);
    expect(getSendCeilingPerHour()).toBe(200);
  });

  it("reads positive whole numbers from the environment, ignoring others", () => {
    process.env.PASSWORDLESS_IP_LIMIT_PER_HOUR = "20";
    process.env.PASSWORDLESS_SEND_CEILING_PER_HOUR = "0";
    expect(getIpHourlyLimit()).toBe(20);
    expect(getSendCeilingPerHour()).toBe(200);

    process.env.PASSWORDLESS_IP_LIMIT_PER_HOUR = "2.5";
    expect(getIpHourlyLimit()).toBe(5);
  });
});

describe("checkIpHourlyLimit without Valkey", () => {
  it("allows the configured number of requests an hour per IP", async () => {
    process.env.PASSWORDLESS_IP_LIMIT_PER_HOUR = "2";

    expect(await checkIpHourlyLimit("192.0.2.1")).toBe(true);
    expect(await checkIpHourlyLimit("192.0.2.1")).toBe(true);
    expect(await checkIpHourlyLimit("192.0.2.1")).toBe(false);
    expect(await checkIpHourlyLimit("192.0.2.2")).toBe(true);
  });

  it("starts counting again after an hour", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
    process.env.PASSWORDLESS_IP_LIMIT_PER_HOUR = "1";

    expect(await checkIpHourlyLimit("192.0.2.1")).toBe(true);
    expect(await checkIpHourlyLimit("192.0.2.1")).toBe(false);
    vi.setSystemTime(new Date("2026-12-05T11:00:01Z"));
    expect(await checkIpHourlyLimit("192.0.2.1")).toBe(true);
  });
});

describe("reserveNoAccountSend without Valkey", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
  });

  const at = (minutes: number) =>
    vi.setSystemTime(
      new Date(new Date("2026-12-05T10:00:00Z").getTime() + minutes * 60_000)
    );

  it("holds a one-minute cooldown per address, whatever its case", async () => {
    expect(await reserveNoAccountSend("a@example.com")).toEqual({ send: true });
    expect(await reserveNoAccountSend(" A@Example.com ")).toEqual({
      send: false,
      reason: "cooldown",
    });
    expect(await reserveNoAccountSend("b@example.com")).toEqual({ send: true });
    at(1.1);
    expect(await reserveNoAccountSend("a@example.com")).toEqual({ send: true });
  });

  it("caps an address at three an hour and five a day", async () => {
    const results = [];
    for (const minute of [0, 2, 4, 6]) {
      at(minute);
      results.push(await reserveNoAccountSend("a@example.com"));
    }
    expect(results.map((r) => r.send)).toEqual([true, true, true, false]);
    expect(results[3]).toEqual({ send: false, reason: "hourly_cap" });

    at(61);
    expect((await reserveNoAccountSend("a@example.com")).send).toBe(true);
    at(63);
    expect((await reserveNoAccountSend("a@example.com")).send).toBe(true);
    at(65);
    expect(await reserveNoAccountSend("a@example.com")).toEqual({
      send: false,
      reason: "daily_cap",
    });
  });

  it("stops every new address at the tenant ceiling", async () => {
    process.env.PASSWORDLESS_SEND_CEILING_PER_HOUR = "2";

    expect((await reserveNoAccountSend("a@example.com")).send).toBe(true);
    expect((await reserveNoAccountSend("b@example.com")).send).toBe(true);
    expect(await reserveNoAccountSend("c@example.com")).toEqual({
      send: false,
      reason: "ceiling",
    });
  });

  it("spends nothing on a dropped request", async () => {
    process.env.PASSWORDLESS_SEND_CEILING_PER_HOUR = "2";

    await reserveNoAccountSend("a@example.com");
    await reserveNoAccountSend("a@example.com"); // cooldown: not counted
    expect((await reserveNoAccountSend("b@example.com")).send).toBe(true);
  });

  it("keeps the counts of tenants apart", async () => {
    tenant.id = "tenant-a";
    await reserveNoAccountSend("a@example.com");
    tenant.id = "tenant-b";
    expect(await reserveNoAccountSend("a@example.com")).toEqual({ send: true });
  });
});

describe("with Valkey", () => {
  it("counts the IP limit in one script call", async () => {
    const evalFn = vi.fn(async () => 6);
    valkey.current = { eval: evalFn };

    expect(await checkIpHourlyLimit("192.0.2.1")).toBe(false);
    expect(evalFn).toHaveBeenCalledWith(
      expect.stringContaining("INCR"),
      1,
      "rl:auth:passwordless:request:ip-hour:192.0.2.1",
      3_600_000
    );
  });

  it("reserves with hashed, tenant-scoped keys and no address in them", async () => {
    tenant.id = "tenant-a";
    const evalFn = vi.fn(async (..._args: any[]) => "ok");
    valkey.current = { eval: evalFn };

    expect(await reserveNoAccountSend("Someone@Example.com")).toEqual({
      send: true,
    });
    const [, keyCount, ...rest] = evalFn.mock.calls[0];
    const keys = rest.slice(0, keyCount);
    expect(keys).toHaveLength(4);
    for (const key of keys) {
      expect(key).toMatch(/^rl:selfreg:tenant-a:/);
      expect(key.toLowerCase()).not.toContain("someone");
    }
    expect(keys[3]).toBe("rl:selfreg:tenant-a:ceiling");
    expect(rest.slice(keyCount)).toEqual([
      60_000, 3_600_000, 86_400_000, 3_600_000, 3, 5, 200,
    ]);
  });

  it("passes the script's verdict through", async () => {
    valkey.current = { eval: vi.fn(async () => "daily_cap") };

    expect(await reserveNoAccountSend("a@example.com")).toEqual({
      send: false,
      reason: "daily_cap",
    });
  });

  it("falls back to memory when Valkey fails", async () => {
    valkey.current = {
      eval: vi.fn(async () => {
        throw new Error("connection lost");
      }),
    };

    expect(await reserveNoAccountSend("a@example.com")).toEqual({ send: true });
    expect(await reserveNoAccountSend("a@example.com")).toEqual({
      send: false,
      reason: "cooldown",
    });
  });
});

describe("reportSendCeilingReached", () => {
  it("tells every active admin once an hour, in a form the bell and email localize", async () => {
    tenant.id = "tenant-a";

    await reportSendCeilingReached();

    expect(consumeOnce).toHaveBeenCalledWith(
      "rl:selfreg:tenant-a:ceiling-alert",
      3600
    );
    expect(findMany).toHaveBeenCalledWith({
      where: { access: "ADMIN", isActive: true, isDeleted: false },
      select: { id: true },
    });
    expect(createNotification).toHaveBeenCalledTimes(2);
    expect(createNotification.mock.calls[0][0]).toMatchObject({
      userId: "admin-1",
      type: "SYSTEM_ANNOUNCEMENT",
      data: { alert: SEND_CEILING_ALERT, ceiling: 200 },
    });
  });

  it("stays quiet after the first alert of the hour", async () => {
    consumeOnce.mockResolvedValue(false);

    await reportSendCeilingReached();

    expect(createNotification).not.toHaveBeenCalled();
  });

  it("never throws", async () => {
    findMany.mockRejectedValueOnce(new Error("db down"));

    await expect(reportSendCeilingReached()).resolves.toBeUndefined();
  });
});
