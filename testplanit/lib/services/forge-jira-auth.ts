/**
 * Shared authentication + identity helpers for the Forge (Jira panel) write
 * endpoints under `app/api/integrations/jira/`.
 *
 * Trust model (matches the existing `test-info` read endpoint):
 *  - The Forge backend authenticates the *integration* with the shared
 *    `X-Forge-Api-Key`, validated constant-time against the stored key.
 *  - The Forge backend additionally forwards the current Jira user's email
 *    (read server-side from `/myself`) so writes can be attributed to a real
 *    TestPlanIt user. That email rides on the same API-key-authenticated
 *    channel — it is not an independent trust anchor.
 *
 * Because the email is asserted by the Forge backend, every write path still
 * enforces that the mapped user actually has access to the target project.
 */

import { baseDb as db } from "@/lib/db";
import { ApplicationArea, IntegrationProvider } from "~/zenstack/models";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { userMayEditIssues } from "~/lib/services/issueAccess";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { createHmac, timingSafeEqual } from "crypto";

/** CORS headers shared by the Forge endpoints (mirrors `test-info`). */
export const FORGE_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, X-Forge-Api-Key, X-Forge-User-Email, X-Forge-User-Account-Id, X-Forge-Token",
} as const;

function constantTimeCompare(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

/**
 * Validate the `X-Forge-Api-Key` against the stored key on any non-deleted
 * Jira integration. Returns the matching integration id, or null when the
 * key is missing/invalid.
 */
export async function authenticateForgeIntegration(
  apiKey: string | null
): Promise<{ id: number } | null> {
  if (!apiKey) return null;

  const jiraIntegrations = await db.integration.findMany({
    where: {
      provider: IntegrationProvider.JIRA,
      isDeleted: false,
      forgeApiKey: { not: null },
    },
    select: {
      id: true,
      forgeApiKey: true,
    },
  });

  const match = jiraIntegrations.find(
    (integration) =>
      !!integration.forgeApiKey &&
      constantTimeCompare(integration.forgeApiKey, apiKey)
  );

  return match ? { id: match.id } : null;
}

export interface ForgeUser {
  id: string;
  name: string;
  email: string;
  access: string;
}

/**
 * Resolve the forwarded Jira identity to an active TestPlanIt user. Email is
 * the primary match key (`User.email` is unique); the Atlassian account id is
 * a fallback against `User.externalId` for installs that have populated it via
 * SSO mapping. Returns null when no active user matches.
 */
export async function resolveForgeUser(identity: {
  email: string | null;
  accountId: string | null;
}): Promise<ForgeUser | null> {
  const email = identity.email?.trim().toLowerCase();
  const accountId = identity.accountId?.trim();

  let user: {
    id: string;
    name: string;
    email: string;
    access: string;
  } | null = null;

  if (email) {
    user = await db.user.findFirst({
      where: {
        email: { equals: email, mode: "insensitive" },
        isActive: true,
        isDeleted: false,
      },
      select: { id: true, name: true, email: true, access: true },
    });
  }

  if (!user && accountId) {
    user = await db.user.findFirst({
      where: { externalId: accountId, isActive: true, isDeleted: false },
      select: { id: true, name: true, email: true, access: true },
    });
  }

  return user;
}

/**
 * Whether `user` may open `projectId`: the same answer the project list gives
 * them in TestPlanIt (see `userHasProjectAccess`).
 */
export async function forgeUserHasProjectAccess(
  user: ForgeUser,
  projectId: number
): Promise<boolean> {
  return userHasProjectAccess(user, projectId);
}

/** The Jira issue the panel is open on, as the Forge app names it. */
export interface ForgeSourceIssue {
  issueId?: string | null;
  issueKey?: string | null;
}

/**
 * Whether `user` may generate test cases for a Jira issue into `projectId`.
 * The cases are saved linked to the issue, so it takes what the in-app import
 * asks for to do both: Add/Edit on the Test Case Repository to add the cases,
 * and Add/Edit on Issues to link them. An issue kept in TestPlanIt as a
 * requirement is linked on the repository permission alone.
 */
export async function forgeUserMayGenerateCases(
  user: ForgeUser,
  projectId: number,
  integrationId: number,
  source: ForgeSourceIssue
): Promise<boolean> {
  const mayAddCases = await userHasAreaPermission(
    user.id,
    projectId,
    ApplicationArea.TestCaseRepository,
    "canAddEdit"
  );
  if (!mayAddCases) return false;
  if (await userMayEditIssues(user.id, projectId)) return true;
  const externalId = source.issueId || source.issueKey;
  if (!externalId) return false;
  const requirement = await db.issue.findFirst({
    where: { externalId, integrationId, isRequirement: true, isDeleted: false },
    select: { id: true },
  });
  return requirement !== null;
}

/**
 * Whether `user` may generate QuickScript in `projectId`: what the QuickScript
 * button in the repository takes.
 */
export async function forgeUserMayGenerateScripts(
  user: ForgeUser,
  projectId: number
): Promise<boolean> {
  return userHasAreaPermission(
    user.id,
    projectId,
    ApplicationArea.TestCaseRepository,
    "canAddEdit"
  );
}

/**
 * One-call gate for the Forge write endpoints: validate the API key, map the
 * forwarded Jira user, and (optionally) enforce project access. With
 * `generatesCasesFor`, the user must also be allowed to generate test cases
 * for that Jira issue into the project; with `generatesScripts`, to generate
 * QuickScript there. Returns a discriminated result the route maps to a JSON
 * response.
 */
export type ForgeAuthResult =
  | { ok: true; integrationId: number; user: ForgeUser }
  | { ok: false; status: number; error: string };

export async function authenticateForgeWrite(
  request: Request,
  options?: {
    projectId?: number;
    generatesCasesFor?: ForgeSourceIssue;
    generatesScripts?: boolean;
  }
): Promise<ForgeAuthResult> {
  const integration = await authenticateForgeIntegration(
    request.headers.get("X-Forge-Api-Key")
  );
  if (!integration) {
    return {
      ok: false,
      status: 401,
      error:
        "Invalid or missing API key. Configure a Forge API key in your Jira integration settings.",
    };
  }

  const user = await resolveForgeUser({
    email: request.headers.get("X-Forge-User-Email"),
    accountId: request.headers.get("X-Forge-User-Account-Id"),
  });
  if (!user) {
    return {
      ok: false,
      status: 403,
      error:
        "Your Jira account isn't linked to a TestPlanIt user. Sign in to TestPlanIt with the same email, then try again.",
    };
  }

  if (options?.projectId !== undefined) {
    const hasAccess = await forgeUserHasProjectAccess(user, options.projectId);
    if (!hasAccess) {
      return {
        ok: false,
        status: 403,
        error: "You don't have access to the selected TestPlanIt project.",
      };
    }
    if (
      options.generatesCasesFor &&
      !(await forgeUserMayGenerateCases(
        user,
        options.projectId,
        integration.id,
        options.generatesCasesFor
      ))
    ) {
      return {
        ok: false,
        status: 403,
        error:
          "You don't have permission to add test cases and link issues in the selected TestPlanIt project.",
      };
    }
    if (
      options.generatesScripts &&
      !(await forgeUserMayGenerateScripts(user, options.projectId))
    ) {
      return {
        ok: false,
        status: 403,
        error:
          "You don't have permission to generate QuickScript in the selected TestPlanIt project.",
      };
    }
  }

  return { ok: true, integrationId: integration.id, user };
}

// ---------------------------------------------------------------------------
// Short-lived stream token
//
// LLM generation exceeds Forge's 25s function limit, so the panel streams it
// from the browser directly (a browser fetch isn't bound by that limit). The
// browser can't hold the forge API key, so the forge-key-authenticated resolver
// asks TestPlanIt to mint a short-lived HMAC token bound to the resolved
// user/integration/project/issue. The streaming endpoint verifies that token
// instead of the API key. The token rides the same trust anchor (it's only
// minted after a valid forge-key + user check) and expires quickly.
// ---------------------------------------------------------------------------

const STREAM_TOKEN_TTL_MS = 120_000;

/** The one stream a token opens. */
export type ForgeStreamPurpose = "generate" | "quickscript";

export interface ForgeStreamTokenPayload {
  purpose: ForgeStreamPurpose;
  userId: string;
  integrationId: number;
  projectId: number;
  issueKey: string | null;
  issueId: string | null;
}

function streamTokenSecret(): string {
  // Reuse the app's existing server secret; the token only needs to be
  // unforgeable by the browser, not a long-lived credential.
  return process.env.NEXTAUTH_SECRET || "";
}

export function mintForgeStreamToken(payload: ForgeStreamTokenPayload): string {
  const body = { ...payload, exp: Date.now() + STREAM_TOKEN_TTL_MS };
  const data = Buffer.from(JSON.stringify(body)).toString("base64url");
  const sig = createHmac("sha256", streamTokenSecret())
    .update(data)
    .digest("base64url");
  return `${data}.${sig}`;
}

export function verifyForgeStreamToken(
  token: string | null,
  purpose: ForgeStreamPurpose
): (ForgeStreamTokenPayload & { exp: number }) | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const data = token.slice(0, dot);
  const sig = token.slice(dot + 1);

  const expected = createHmac("sha256", streamTokenSecret())
    .update(data)
    .digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const body = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    if (typeof body.exp !== "number" || body.exp < Date.now()) return null;
    if (body.purpose !== purpose) return null;
    return body;
  } catch {
    return null;
  }
}
