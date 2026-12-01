import { Buffer } from "node:buffer";
import { trackerFetch } from "../trackerFetch";

/**
 * Jira deployment flavors supported by the adapter.
 *
 * - `cloud` — Atlassian Cloud. REST API v3 (`/rest/api/3`), users addressed
 *   by `accountId`, API-key auth is `Basic email:apiToken`, OAuth routes
 *   through the `api.atlassian.com/ex/jira/{cloudId}` gateway.
 * - `server` — Jira Server / Data Center. REST API v2 (`/rest/api/2`), users
 *   addressed by `name`/`key`, Personal Access Tokens authenticate via
 *   `Bearer`, and Basic auth uses `username:password`.
 */
export type JiraDeploymentType = "cloud" | "server";
export type JiraApiVersion = "3" | "2";

export interface JiraDeploymentInfo {
  type: JiraDeploymentType;
  apiVersion: JiraApiVersion;
}

export interface JiraAuthCredentials {
  email?: string;
  username?: string;
  apiToken?: string;
  password?: string;
}

export type JiraAuthScheme = "basic" | "bearer";

const SERVER_INFO_TIMEOUT_MS = 10000;

/**
 * Detect the Jira deployment flavor by probing `/rest/api/2/serverInfo`,
 * which exists on both Cloud and Server/Data Center. The response's
 * `deploymentType` field is `"Cloud"` for Cloud and `"Server"` (or
 * `"Data Center"`) for self-hosted instances.
 *
 * When the probe fails (network error, auth rejected, non-JSON body), fall
 * back to a hostname heuristic: `*.atlassian.net` → Cloud, anything else →
 * Server. This keeps Cloud installations working when the probe is blocked
 * and lets a Data Center instance be identified even if `serverInfo` is
 * temporarily unreachable.
 */
export async function detectJiraDeployment(
  baseUrl: string,
  authHeaders: Record<string, string> = {}
): Promise<JiraDeploymentInfo> {
  const normalizedBase = (baseUrl || "").replace(/\/$/, "");

  try {
    const signal = AbortSignal.timeout(SERVER_INFO_TIMEOUT_MS);
    const response = await trackerFetch(
      `${normalizedBase}/rest/api/2/serverInfo`,
      {
        headers: { Accept: "application/json", ...authHeaders },
        signal,
      }
    );
    if (response.ok) {
      const body = await response.json();
      const deploymentType = String(body?.deploymentType ?? "").toLowerCase();
      if (deploymentType === "cloud") {
        return { type: "cloud", apiVersion: "3" };
      }
      if (
        deploymentType === "server" ||
        deploymentType === "data center" ||
        deploymentType === "datacenter"
      ) {
        return { type: "server", apiVersion: "2" };
      }
    }
  } catch {
    // fall through to the hostname heuristic
  }

  try {
    const host = new URL(normalizedBase).hostname.toLowerCase();
    if (host.endsWith(".atlassian.net") || host.endsWith(".jiracloud.com")) {
      return { type: "cloud", apiVersion: "3" };
    }
  } catch {
    /* malformed baseUrl — default to server below */
  }

  return { type: "server", apiVersion: "2" };
}

/**
 * Resolve the authentication scheme for a Jira credential set.
 *
 * - On **Server / Data Center** a Personal Access Token is *always* sent as
 *   `Bearer`, even when an email happens to be supplied — Jira DC does not
 *   accept a PAT as the password half of Basic auth. A username + password
 *   pair uses `Basic`.
 * - On **Cloud** an API token is paired with an email as `Basic`.
 * - When the deployment is unknown (before detection), a bare token with no
 *   email/username is treated as a PAT (`Bearer`); anything paired is
 *   `Basic`. Once the deployment is known, callers should re-resolve with
 *   the `deployment` argument so an email + PAT combo is handled correctly
 *   on Data Center.
 *
 * An explicit `override` (from `settings.authScheme`) wins over everything
 * so admins can force a scheme when the heuristic is wrong.
 */
export function resolveAuthScheme(
  creds: JiraAuthCredentials,
  override?: string,
  deployment?: JiraDeploymentType
): JiraAuthScheme {
  if (override === "bearer") return "bearer";
  if (override === "basic") return "basic";
  if (deployment === "server") {
    // DC: a PAT (apiToken without a password) is Bearer; username+password
    // is Basic. An email is ignored for scheme selection on DC.
    if (creds.apiToken && !creds.password) return "bearer";
    return "basic";
  }
  if (deployment === "cloud") {
    // Cloud: API token + email is Basic. A bare token (no email) is treated
    // as a PAT-style Bearer, though Cloud normally doesn't use PATs.
    if (creds.apiToken && !creds.email && !creds.username) return "bearer";
    return "basic";
  }
  // Deployment unknown: a PAT is a bare token with no email/username pairing.
  if (creds.apiToken && !creds.email && !creds.username) return "bearer";
  return "basic";
}

/**
 * Build the `Authorization` header value for a Jira credential set.
 *
 * - `bearer` → `Bearer <apiToken>` (Data Center Personal Access Token).
 * - `basic`  → Cloud pairs an email with an API token; Data Center pairs a
 *   username with a password. Each deployment's own pair is preferred, and
 *   blank values count as absent.
 */
export function buildAuthHeader(
  creds: JiraAuthCredentials,
  scheme: JiraAuthScheme,
  deployment?: JiraDeploymentType
): string {
  if (scheme === "bearer") {
    return `Bearer ${creds.apiToken || creds.password || ""}`;
  }
  const [user, pass] =
    deployment === "server"
      ? [
          creds.username || creds.email || "",
          creds.password || creds.apiToken || "",
        ]
      : [
          creds.email || creds.username || "",
          creds.apiToken || creds.password || "",
        ];
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

const JIRA_USER_FIELDS = ["email", "username"];
const JIRA_SECRET_FIELDS = ["apiToken", "password"];

/** Settings Test Connection detects from the credentials and base URL. */
export const JIRA_DETECTED_SETTINGS = ["deploymentType", "authScheme"];

/**
 * Merge the credentials an admin entered over the stored ones. Jira takes
 * three shapes (email + API token, username + password, a bare PAT), so an
 * entered user or secret replaces the stored one of either kind instead of
 * sitting beside it and winning.
 */
export function mergeJiraCredentials(
  stored: Record<string, string>,
  submitted: Record<string, unknown>
): Record<string, string> {
  const entered = Object.fromEntries(
    Object.entries(submitted).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && entry[1] !== ""
    )
  );
  const merged = { ...stored };
  for (const group of [JIRA_USER_FIELDS, JIRA_SECRET_FIELDS]) {
    if (group.some((key) => key in entered)) {
      for (const key of group) delete merged[key];
    }
  }
  return { ...merged, ...entered };
}

/** Whether entering these credentials or base URL invalidates the stored
 *  JIRA_DETECTED_SETTINGS. */
export function jiraConnectionChanged(
  submittedCredentials: Record<string, unknown> | undefined,
  submittedBaseUrl: unknown,
  storedBaseUrl: unknown
): boolean {
  const enteredCredential = Object.values(submittedCredentials ?? {}).some(
    (value) => typeof value === "string" && value !== ""
  );
  const baseUrlChanged =
    typeof submittedBaseUrl === "string" &&
    submittedBaseUrl !== "" &&
    submittedBaseUrl !== storedBaseUrl;
  return enteredCredential || baseUrlChanged;
}

export function withoutJiraDetectedSettings<T extends Record<string, unknown>>(
  settings: T
): T {
  const rest = { ...settings };
  for (const key of JIRA_DETECTED_SETTINGS) delete rest[key];
  return rest;
}

/**
 * Pick the user identifier Jira expects for the deployment. Cloud uses
 * `accountId`; Server/Data Center uses `name` (falling back to `key`).
 */
export function pickUserId(
  user: { accountId?: string; name?: string; key?: string } | null | undefined,
  deployment: JiraDeploymentType
): string | undefined {
  if (!user) return undefined;
  if (deployment === "server") {
    return user.name ?? user.key ?? user.accountId;
  }
  return user.accountId ?? user.name ?? user.key;
}

/**
 * Build the user-reference object for reporter/assignee fields. Cloud
 * accepts `{ accountId }`; Server/Data Center accepts `{ name }`.
 */
export function userRefField(
  user: { accountId?: string; name?: string; key?: string } | null | undefined,
  deployment: JiraDeploymentType
): { accountId: string } | { name: string } | undefined {
  const id = pickUserId(user, deployment);
  if (!id) return undefined;
  if (deployment === "server") return { name: id };
  return { accountId: id };
}

function isUserRefValue(
  value: unknown
): value is { accountId?: string; name?: string; key?: string } {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { accountId?: unknown }).accountId === "string"
  );
}

/**
 * Remap custom-field values shaped like a user reference through
 * `userRefField`. The create-issue form (and the reporter lookup in the
 * create-issue route) always emit a user-picker value as `{ accountId }` —
 * Jira's own Cloud convention — regardless of deployment. On Cloud that
 * shape is already correct and passes through untouched; on Server/Data
 * Center it must become `{ name }`, or Jira rejects the write. Every other
 * custom-field value (option/priority/version/component refs, plain
 * strings, arrays) is passed through unchanged.
 */
export function mapCustomFieldUserRefs(
  customFields: Record<string, unknown> | undefined,
  deployment: JiraDeploymentType
): Record<string, unknown> {
  if (!customFields) return {};
  if (deployment !== "server") return customFields;
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(customFields)) {
    mapped[key] = isUserRefValue(value)
      ? userRefField(value, deployment)
      : Array.isArray(value) && value.length > 0 && value.every(isUserRefValue)
        ? value.map((user) => userRefField(user, deployment))
        : value;
  }
  return mapped;
}
