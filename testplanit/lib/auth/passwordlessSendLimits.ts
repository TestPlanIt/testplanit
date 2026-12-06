import valkeyConnection from "~/lib/valkey";
import { consumeOnce } from "~/lib/auth-security";
import { getCurrentTenantId } from "~/lib/multiTenantDb";
import { hashPasswordlessSecret } from "~/lib/passwordless";

/**
 * Send limits for Magic Link self-registration.
 *
 * Two kinds, both active only while self-registration is on:
 *
 * - A per-IP hourly limit counted for every sign-in request, answered with a
 *   visible 429 like the existing per-minute limits.
 * - A cooldown, hourly and daily caps per address and an hourly ceiling per
 *   tenant, counted only for addresses with no account. Spending them drops
 *   the email silently: a 429 only unknown addresses could get would reveal
 *   which addresses have accounts.
 *
 * Address keys hold an HMAC of the trimmed, lowercased address and the tenant
 * id, so no address is stored in Valkey and tenants sharing one Valkey stay
 * apart.
 */

/** `data.alert` of the administrators' notification when the ceiling is hit. */
export const SEND_CEILING_ALERT = "magicLinkSendCeiling";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const NO_ACCOUNT_COOLDOWN_MS = 60_000;
const NO_ACCOUNT_HOURLY_CAP = 3;
const NO_ACCOUNT_DAILY_CAP = 5;

function positiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export function getIpHourlyLimit(): number {
  return positiveIntEnv("PASSWORDLESS_IP_LIMIT_PER_HOUR", 5);
}

export function getSendCeilingPerHour(): number {
  return positiveIntEnv("PASSWORDLESS_SEND_CEILING_PER_HOUR", 200);
}

function tenantSegment(): string {
  return getCurrentTenantId() ?? "default";
}

function addressDigest(email: string): string {
  return hashPasswordlessSecret(email.trim().toLowerCase());
}

// INCR and the first-hit PEXPIRE in one script, so a lost PEXPIRE cannot leave
// a counter that never expires.
const INCR_WITH_PTTL_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
if count == 1 then
  redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[1]))
end
return count
`;

// Checks the cooldown, both caps and the ceiling, and counts the send only
// when every one of them allows it, so a dropped request spends nothing.
const RESERVE_SEND_SCRIPT = `
if redis.call("EXISTS", KEYS[1]) == 1 then return "cooldown" end
local hour = tonumber(redis.call("GET", KEYS[2]) or "0")
if hour >= tonumber(ARGV[5]) then return "hourly_cap" end
local day = tonumber(redis.call("GET", KEYS[3]) or "0")
if day >= tonumber(ARGV[6]) then return "daily_cap" end
local ceiling = tonumber(redis.call("GET", KEYS[4]) or "0")
if ceiling >= tonumber(ARGV[7]) then return "ceiling" end
redis.call("SET", KEYS[1], "1", "PX", tonumber(ARGV[1]))
for i = 2, 4 do
  if redis.call("INCR", KEYS[i]) == 1 then
    redis.call("PEXPIRE", KEYS[i], tonumber(ARGV[i]))
  end
end
return "ok"
`;

type Window = { count: number; resetAt: number };
const memoryWindows = new Map<string, Window>();

function memoryCount(key: string): number {
  const window = memoryWindows.get(key);
  if (!window || window.resetAt <= Date.now()) return 0;
  return window.count;
}

function memoryIncrement(key: string, windowMs: number): number {
  const now = Date.now();
  const window = memoryWindows.get(key);
  if (!window || window.resetAt <= now) {
    memoryWindows.set(key, { count: 1, resetAt: now + windowMs });
    return 1;
  }
  window.count += 1;
  return window.count;
}

/**
 * Count one sign-in request against the per-IP hourly limit. Resolves true
 * when the request is allowed. Falls back to a per-process count when Valkey
 * is unavailable, like the other auth limits.
 */
export async function checkIpHourlyLimit(ip: string): Promise<boolean> {
  const key = `rl:auth:passwordless:request:ip-hour:${ip}`;
  const limit = getIpHourlyLimit();
  if (valkeyConnection) {
    try {
      const count = Number(
        await valkeyConnection.eval(INCR_WITH_PTTL_SCRIPT, 1, key, HOUR_MS)
      );
      return count <= limit;
    } catch (error) {
      console.error(
        "[passwordless] Valkey rate-limit error, falling back to in-memory:",
        error
      );
    }
  }
  return memoryIncrement(key, HOUR_MS) <= limit;
}

export type NoAccountSendDecision =
  | { send: true }
  | {
      send: false;
      reason: "cooldown" | "hourly_cap" | "daily_cap" | "ceiling";
    };

/**
 * Reserve one email to an address with no account. Resolves `{ send: true }`
 * and counts the send when the cooldown, both caps and the tenant ceiling all
 * allow it; otherwise names the limit that stopped it and counts nothing.
 */
export async function reserveNoAccountSend(
  email: string
): Promise<NoAccountSendDecision> {
  const tenant = tenantSegment();
  const digest = addressDigest(email);
  const keys = [
    `rl:selfreg:${tenant}:cooldown:${digest}`,
    `rl:selfreg:${tenant}:hour:${digest}`,
    `rl:selfreg:${tenant}:day:${digest}`,
    `rl:selfreg:${tenant}:ceiling`,
  ];
  const ceiling = getSendCeilingPerHour();

  if (valkeyConnection) {
    try {
      const result = String(
        await valkeyConnection.eval(
          RESERVE_SEND_SCRIPT,
          keys.length,
          ...keys,
          NO_ACCOUNT_COOLDOWN_MS,
          HOUR_MS,
          DAY_MS,
          HOUR_MS,
          NO_ACCOUNT_HOURLY_CAP,
          NO_ACCOUNT_DAILY_CAP,
          ceiling
        )
      );
      return toDecision(result);
    } catch (error) {
      console.error(
        "[passwordless] Valkey send-limit error, falling back to in-memory:",
        error
      );
    }
  }

  if (memoryCount(keys[0]) > 0) return { send: false, reason: "cooldown" };
  if (memoryCount(keys[1]) >= NO_ACCOUNT_HOURLY_CAP) {
    return { send: false, reason: "hourly_cap" };
  }
  if (memoryCount(keys[2]) >= NO_ACCOUNT_DAILY_CAP) {
    return { send: false, reason: "daily_cap" };
  }
  if (memoryCount(keys[3]) >= ceiling) {
    return { send: false, reason: "ceiling" };
  }
  memoryIncrement(keys[0], NO_ACCOUNT_COOLDOWN_MS);
  memoryIncrement(keys[1], HOUR_MS);
  memoryIncrement(keys[2], DAY_MS);
  memoryIncrement(keys[3], HOUR_MS);
  return { send: true };
}

function toDecision(result: string): NoAccountSendDecision {
  if (
    result === "cooldown" ||
    result === "hourly_cap" ||
    result === "daily_cap" ||
    result === "ceiling"
  ) {
    return { send: false, reason: result };
  }
  return { send: true };
}

/**
 * The tenant's hourly ceiling was reached: log it at error level and tell the
 * system administrators once an hour. Never throws.
 */
export async function reportSendCeilingReached(): Promise<void> {
  const tenant = tenantSegment();
  console.error(
    `[passwordless] Self-registration send ceiling reached (${getSendCeilingPerHour()} per hour, tenant ${tenant}); emails to new addresses are paused until the hour ends.`
  );
  try {
    const first = await consumeOnce(
      `rl:selfreg:${tenant}:ceiling-alert`,
      HOUR_MS / 1000
    );
    if (!first) return;
    const { db } = await import("~/server/db");
    const { NotificationService } =
      await import("~/lib/services/notificationService");
    const admins = await db.user.findMany({
      where: { access: "ADMIN", isActive: true, isDeleted: false },
      select: { id: true },
    });
    await Promise.all(
      admins.map((admin) =>
        NotificationService.createNotification({
          userId: admin.id,
          type: "SYSTEM_ANNOUNCEMENT",
          title: "Magic Link registration emails paused",
          message: `Sign-in emails to addresses with no account reached the limit of ${getSendCeilingPerHour()} an hour. New addresses get no email until the hour ends; existing accounts are not affected. If you did not expect this many registrations, someone may be using the sign-in form to send email. The limit is set with PASSWORDLESS_SEND_CEILING_PER_HOUR.`,
          // The bell and the email render the alert in the reader's language.
          data: {
            alert: SEND_CEILING_ALERT,
            ceiling: getSendCeilingPerHour(),
          },
        })
      )
    );
  } catch (error) {
    console.error("[passwordless] Failed to alert administrators:", error);
  }
}

export function _resetSendLimitsForTesting(): void {
  memoryWindows.clear();
}
