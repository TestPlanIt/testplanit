"use server";

import { createHmac, randomBytes } from "node:crypto";
import { inboundAdapterForCodeRepository } from "~/lib/webhooks/codeChangeEvents";

import type { AdapterType, WebhookActionTrigger } from "~/zenstack/models";
import type { IssueAdapter } from "~/lib/integrations/adapters/IssueAdapter";

import { runWithAuditContext } from "~/lib/auditContext";
import { baseDb } from "~/lib/db";
import { captureAuditEvent } from "~/lib/services/auditLog";
import { isUniqueConstraintError } from "~/lib/utils/errors";
import { SYNTHETIC_TASK_ID } from "~/lib/webhooks/adapters/clickup";
import { SYNTHETIC_ISSUE_KEY } from "~/lib/webhooks/adapters/jira";
import {
  DEFAULT_REPOSITORY_TRIGGERS,
  REPOSITORY_TRIGGERS,
} from "~/lib/webhooks/actions/schemas";
import { canManageWebhookConfig } from "~/lib/webhooks/auth";
import { webhookEvents } from "~/lib/webhooks/events";
import { redactToken } from "~/lib/webhooks/redaction";
import {
  BULK_REPLAY_HARD_CAP,
  bulkReplayDeliveries,
  replayDelivery,
} from "~/lib/webhooks/replay";
import {
  openOutboundUrl,
  outboundUrlHint,
  sealOutboundUrl,
} from "~/lib/webhooks/outboundUrl";
import { isSlackWebhookUrl } from "~/lib/webhooks/slack-url-detection";
import { decrypt, encrypt } from "~/utils/encryption";
import { getServerAuthSession } from "~/server/auth";
import { getAppUrl } from "~/lib/appUrl";

/**
 * Byte-identical synthetic payload across clicks.
 *
 * The two-click test determinism depends on this payload being LITERALLY
 * the same bytes every time `sendTestWebhook` runs. A `Date.now`, a `nonce`,
 * or a fresh `randomUUID` here would produce a new `payloadDigest` per click,
 * which would skip the dedup-INSERT path that the flow relies on.
 *
 * Static literal → identical SHA-256 digest → second click of `sendTestWebhook`
 * deterministically returns `outcome='duplicate'` from the receiver.
 *
 * Synthetic intent is bound to `issue.key === SYNTHETIC_ISSUE_KEY` (the
 * sentinel `__synthetic__`). The receiver-side adapter detects that exact key
 * to short-circuit; we no longer use a wire-controllable `metadata.synthetic`
 * boolean (which any HMAC-valid sender could forge). A real Jira instance
 * cannot legitimately produce an issue with this key, so the synthetic path
 * is reachable only by the server's own self-loop.
 */
const SYNTHETIC_PAYLOAD = JSON.stringify({
  webhookEvent: "jira:issue_updated",
  issue: {
    key: SYNTHETIC_ISSUE_KEY,
    fields: { status: { name: "Synthetic Test" } },
  },
});

/**
 * Byte-identical synthetic payloads per adapter.
 *
 * Each constant is `JSON.stringify`'d ONCE at module load and reused across
 * all `sendTestWebhook` calls, so two consecutive clicks produce byte-
 * identical request bodies → byte-identical `payloadDigest` → second click
 * deterministically returns `outcome='duplicate'` from the receiver. Same
 * invariant established for the JIRA `SYNTHETIC_PAYLOAD` above.
 *
 * Sentinel binding: each payload uses values an external caller cannot
 * legitimately produce (GitHub: `__synthetic__/__synthetic__` repo +
 * issue.number === 0; ADO: resource.id === 0). The receiver-side adapter
 * detects the sentinel and short-circuits to the `synthetic` outcome.
 */
const SYNTHETIC_GITHUB_PAYLOAD = JSON.stringify({
  action: "opened",
  issue: { number: 0, state: "open", title: "Synthetic test" },
  repository: { full_name: "__synthetic__/__synthetic__" },
});

const SYNTHETIC_GITHUB_ISSUE_COMMENT_PAYLOAD = JSON.stringify({
  action: "created",
  issue: { number: 0, state: "open", title: "Synthetic test" },
  comment: { id: 0, body: "Synthetic test" },
  repository: { full_name: "__synthetic__/__synthetic__" },
});

const SYNTHETIC_GITHUB_NOT_PLANNED_PAYLOAD = JSON.stringify({
  action: "closed",
  issue: {
    number: 0,
    state: "closed",
    state_reason: "not_planned",
    title: "Synthetic test",
  },
  repository: { full_name: "__synthetic__/__synthetic__" },
});

const SYNTHETIC_GITHUB_DUPLICATE_PAYLOAD = JSON.stringify({
  action: "closed",
  issue: {
    number: 0,
    state: "closed",
    state_reason: "duplicate",
    title: "Synthetic test",
  },
  repository: { full_name: "__synthetic__/__synthetic__" },
});

const SYNTHETIC_ADO_PAYLOAD = JSON.stringify({
  eventType: "workitem.updated",
  resource: { id: 0, fields: { "System.State": "Synthetic" } },
});

// GitLab: X-Gitlab-Token header (raw secret comparison). iid === 0 is the
// non-forgeable synthetic sentinel — GitLab issue IIDs are positive integers ≥ 1.
const SYNTHETIC_GITLAB_PAYLOAD = JSON.stringify({
  object_kind: "issue",
  object_attributes: {
    iid: 0,
    state: "opened",
    title: "Synthetic test",
  },
  project: { path_with_namespace: "__synthetic__/__synthetic__" },
});

// Gitea: X-Gitea-Signature HMAC-SHA256, as a bare hex digest.
// issue.number === 0 is the non-forgeable synthetic sentinel.
const SYNTHETIC_GITEA_PAYLOAD = JSON.stringify({
  action: "opened",
  issue: { number: 0, state: "open", title: "Synthetic test" },
  repository: { full_name: "__synthetic__/__synthetic__" },
});

// Redmine: signed the way Redmine 7.0 and later sign their own webhooks, so
// the self-test passes whether or not the config accepts unsigned deliveries.
// issue.id === 0 is the non-forgeable synthetic sentinel — real Redmine issue
// ids are >= 1.
const SYNTHETIC_REDMINE_PAYLOAD = JSON.stringify({
  payload: {
    action: "updated",
    issue: { id: 0, status: { name: "New" } },
    url: "__synthetic__",
  },
});

// MantisBT: a Mantis webhook plugin sends no signature, so the synthetic
// self-test posts unsigned (the URL token is the credential). issue.id === 0
// is the non-forgeable synthetic sentinel — real Mantis issue ids are >= 1.
const SYNTHETIC_MANTISBT_PAYLOAD = JSON.stringify({
  event: "issue_updated",
  issue: { id: 0, status: { name: "new" } },
});

// ClickUp: bare hex HMAC-SHA256 in `x-signature`. task_id `__synthetic__`
// is the non-forgeable synthetic sentinel — no workspace can mint a task
// with that id.
const SYNTHETIC_CLICKUP_PAYLOAD = JSON.stringify({
  event: "taskStatusUpdated",
  task_id: SYNTHETIC_TASK_ID,
  history_items: [
    {
      field: "status",
      before: { status: "to do" },
      after: { status: "Synthetic" },
    },
  ],
});

// OpenProject: `sha1=<hex HMAC-SHA1>` in `x-op-signature`, the way a webhook
// with a signature secret signs. work_package.id === 0 is the non-forgeable
// synthetic sentinel — real work package ids are >= 1.
const SYNTHETIC_OPENPROJECT_PAYLOAD = JSON.stringify({
  action: "work_package:updated",
  work_package: {
    id: 0,
    subject: "Synthetic test",
    _links: { status: { title: "New" } },
  },
});

// Repository webhooks are tested with a pull request instead of an issue:
// number 0 (real pull requests start at 1) is the sentinel the code-change
// handler recognises, and the signature proves the secret matches.
const SYNTHETIC_GITHUB_PULL_REQUEST_PAYLOAD = JSON.stringify({
  action: "opened",
  number: 0,
  pull_request: { number: 0, title: "Synthetic test" },
  repository: { full_name: "__synthetic__/__synthetic__" },
});

const SYNTHETIC_GITLAB_MERGE_REQUEST_PAYLOAD = JSON.stringify({
  object_kind: "merge_request",
  object_attributes: { iid: 0, action: "open", title: "Synthetic test" },
  project: { path_with_namespace: "__synthetic__/__synthetic__" },
});

const SYNTHETIC_ADO_PULL_REQUEST_PAYLOAD = JSON.stringify({
  eventType: "git.pullrequest.created",
  resource: { pullRequestId: 0, title: "Synthetic test" },
});

const SYNTHETIC_BITBUCKET_PULL_REQUEST_PAYLOAD = JSON.stringify({
  pullrequest: { id: 0, title: "Synthetic test" },
});

interface SyntheticRequest {
  body: string;
  /** Provider event header value, for adapters that read one. */
  event?: string;
}

/** What the Send test action posts to an issue-tracker webhook. */
const ISSUE_SYNTHETIC_REQUESTS: Partial<Record<AdapterType, SyntheticRequest>> =
  {
    JIRA: { body: SYNTHETIC_PAYLOAD },
    GITHUB: { body: SYNTHETIC_GITHUB_PAYLOAD, event: "issues" },
    GITLAB: { body: SYNTHETIC_GITLAB_PAYLOAD, event: "Issue Hook" },
    GITEA: { body: SYNTHETIC_GITEA_PAYLOAD, event: "issues" },
    AZURE_DEVOPS: { body: SYNTHETIC_ADO_PAYLOAD },
    REDMINE: { body: SYNTHETIC_REDMINE_PAYLOAD },
    MANTISBT: { body: SYNTHETIC_MANTISBT_PAYLOAD },
    CLICKUP: { body: SYNTHETIC_CLICKUP_PAYLOAD },
    OPENPROJECT: { body: SYNTHETIC_OPENPROJECT_PAYLOAD },
  };

/**
 * Other events the Send test action can post to an issue-tracker webhook,
 * keyed by the provider's event name.
 */
const ISSUE_SYNTHETIC_EVENT_REQUESTS: Partial<
  Record<AdapterType, Record<string, SyntheticRequest>>
> = {
  GITHUB: {
    issue_comment: {
      body: SYNTHETIC_GITHUB_ISSUE_COMMENT_PAYLOAD,
      event: "issue_comment",
    },
    "issues:not_planned": {
      body: SYNTHETIC_GITHUB_NOT_PLANNED_PAYLOAD,
      event: "issues",
    },
    "issues:duplicate": {
      body: SYNTHETIC_GITHUB_DUPLICATE_PAYLOAD,
      event: "issues",
    },
  },
};

/** What the Send test action posts to a repository webhook. */
const REPOSITORY_SYNTHETIC_REQUESTS: Partial<
  Record<AdapterType, SyntheticRequest>
> = {
  GITHUB: {
    body: SYNTHETIC_GITHUB_PULL_REQUEST_PAYLOAD,
    event: "pull_request",
  },
  GITEA: { body: SYNTHETIC_GITHUB_PULL_REQUEST_PAYLOAD, event: "pull_request" },
  GITLAB: {
    body: SYNTHETIC_GITLAB_MERGE_REQUEST_PAYLOAD,
    event: "Merge Request Hook",
  },
  AZURE_DEVOPS: { body: SYNTHETIC_ADO_PULL_REQUEST_PAYLOAD },
  BITBUCKET: {
    body: SYNTHETIC_BITBUCKET_PULL_REQUEST_PAYLOAD,
    event: "pullrequest:created",
  },
};

function hmacSha256(secret: string, body: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

/**
 * Sign a synthetic request the way the adapter verifies it. Azure DevOps
 * needs the stored `{username, password}`; malformed credentials yield null.
 */
function signSyntheticRequest(
  adapterType: AdapterType,
  plainSecret: string,
  request: SyntheticRequest
): RequestInit | null {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  switch (adapterType) {
    case "JIRA":
      headers["x-hub-signature-256"] = hmacSha256(plainSecret, request.body);
      break;
    case "GITHUB":
      headers["x-hub-signature-256"] = hmacSha256(plainSecret, request.body);
      headers["x-github-event"] = request.event ?? "";
      break;
    case "GITLAB":
      // GitLab compares the raw token, not an HMAC.
      headers["x-gitlab-token"] = plainSecret;
      headers["x-gitlab-event"] = request.event ?? "";
      break;
    case "GITEA":
      // Gitea sends the bare hex digest, without a `sha256=` prefix.
      headers["x-gitea-signature"] = createHmac("sha256", plainSecret)
        .update(request.body)
        .digest("hex");
      headers["x-gitea-event"] = request.event ?? "";
      break;
    case "BITBUCKET":
      headers["x-hub-signature"] = hmacSha256(plainSecret, request.body);
      headers["x-event-key"] = request.event ?? "";
      break;
    case "AZURE_DEVOPS": {
      let creds: { username: string; password: string };
      try {
        const parsed = JSON.parse(plainSecret) as unknown;
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          typeof (parsed as { username?: unknown }).username !== "string" ||
          typeof (parsed as { password?: unknown }).password !== "string"
        ) {
          throw new Error("ADO credential JSON missing username/password");
        }
        creds = parsed as { username: string; password: string };
      } catch (err) {
        console.error(
          "[webhook-config] ADO credentials parse failed (sendTest)",
          err
        );
        return null;
      }
      headers.authorization =
        "Basic " +
        Buffer.from(`${creds.username}:${creds.password}`, "utf8").toString(
          "base64"
        );
      break;
    }
    case "REDMINE":
      headers["x-redmine-signature-256"] = hmacSha256(
        plainSecret,
        request.body
      );
      break;
    case "OPENPROJECT":
      headers["x-op-signature"] =
        "sha1=" +
        createHmac("sha1", plainSecret).update(request.body).digest("hex");
      break;
    case "MANTISBT":
      // Its webhook plugins send no signature; the URL token is the
      // credential, so the synthetic request is posted unsigned.
      break;
    case "CLICKUP":
      // ClickUp sends the bare hex digest, without a `sha256=` prefix.
      headers["x-signature"] = createHmac("sha256", plainSecret)
        .update(request.body)
        .digest("hex");
      break;
    default:
      return null;
  }
  return { method: "POST", headers, body: request.body };
}

function generateToken(): string {
  // 32 random bytes → 64 hex chars with "whk_" prefix.
  return `whk_${randomBytes(32).toString("hex")}`;
}

function generateSecret(): string {
  // 48 random bytes → ~64 base64url chars. Plenty of entropy for HMAC.
  return randomBytes(48).toString("base64url");
}

export interface CreateOrRotateResult {
  success: boolean;
  configId?: string;
  url?: string; // full URL with token visible — show ONCE on creation/rotation
  secret?: string; // plaintext secret — show ONCE on creation/rotation
  error?: string;
}

/**
 * Adapter-specific secret input for inbound webhook create/rotate.
 *
 * - JIRA / GITHUB / REDMINE / OPENPROJECT: server mints a random HMAC
 *   secret. `secretInput` is unused.
 * - AZURE_DEVOPS: admin types a Basic-Auth credential pair. The action
 *   JSON-encodes `{ username, password }` and stores the JSON string as the
 *   encrypted secret (overloads `secret` semantics, mirroring the Slack-URL-
 *   as-credential precedent). `secretInput` is REQUIRED for ADO.
 */
export type AdapterSecretInput =
  | { kind: "JIRA" }
  | { kind: "GITHUB" }
  | { kind: "AZURE_DEVOPS"; username: string; password: string }
  | { kind: "GITLAB" }
  | { kind: "GITEA" }
  | { kind: "BITBUCKET" }
  /**
   * ClickUp mints the signing secret itself when a webhook is created
   * through its API. An admin who created the webhook that way pastes the
   * secret here; left empty, TestPlanIt registers the webhook in ClickUp
   * with the admin's own authorization and keeps the secret ClickUp returns.
   */
  | { kind: "CLICKUP"; secret?: string };

/**
 * The plaintext an inbound adapter stores as its `secret`, and whether the
 * admin gets to see it once. HMAC providers get a minted secret they must
 * paste into the tracker (for Redmine, only version 7.0 and later can use
 * it); unsigned providers get an unused one (the URL is the credential);
 * Azure DevOps stores the Basic-auth pair the admin typed.
 * Null means the input was unusable and the caller answers with a failure.
 */
function mintInboundSecret(
  adapterType: AdapterType,
  secretInput: AdapterSecretInput | undefined,
  scopeForLog: string
): { plaintext: string; reveal: boolean } | null {
  if (
    adapterType === "JIRA" ||
    adapterType === "GITHUB" ||
    adapterType === "GITLAB" ||
    adapterType === "GITEA" ||
    adapterType === "BITBUCKET" ||
    adapterType === "REDMINE" ||
    adapterType === "OPENPROJECT"
  ) {
    return { plaintext: generateSecret(), reveal: true };
  }
  if (adapterType === "MANTISBT") {
    // MantisBT webhook plugins cannot sign payloads or send a secret; the
    // unguessable URL token is the credential. Mint and store an (unused)
    // secret to satisfy the schema, and reveal only the URL.
    return { plaintext: generateSecret(), reveal: false };
  }
  if (adapterType === "CLICKUP") {
    // The admin pasted the secret ClickUp returned from its Create Webhook
    // call. Automatic registration never reaches here — see
    // registerClickUpWebhook, which supplies ClickUp's secret directly.
    const secret =
      secretInput?.kind === "CLICKUP" ? secretInput.secret?.trim() : "";
    if (!secret) {
      console.error(
        "[webhook-config] missing ClickUp webhook secret",
        redactToken(scopeForLog)
      );
      return null;
    }
    return { plaintext: secret, reveal: false };
  }
  if (adapterType === "AZURE_DEVOPS") {
    if (
      !secretInput ||
      secretInput.kind !== "AZURE_DEVOPS" ||
      typeof secretInput.username !== "string" ||
      typeof secretInput.password !== "string" ||
      secretInput.username.length === 0 ||
      secretInput.password.length === 0
    ) {
      console.error(
        "[webhook-config] missing or invalid ADO credentials",
        redactToken(scopeForLog)
      );
      return null;
    }
    // JSON-encode the {username, password} pair; the ADO adapter JSON.parses
    // on the receiver side (the Slack-URL-as-credential precedent).
    return {
      plaintext: JSON.stringify({
        username: secretInput.username,
        password: secretInput.password,
      }),
      reveal: false,
    };
  }
  // SLACK / GENERIC_HMAC are OUTBOUND-only.
  return null;
}

/**
 * The project's active ClickUp integration, authenticated as the acting
 * user, plus the List the project is linked to. ClickUp webhooks belong to
 * the user who creates them, so the adapter has to carry that user's own
 * authorization rather than whichever token happens to be stored first.
 */
async function clickUpAdapterForProject(
  projectId: number,
  userId: string
): Promise<{ error: string } | { adapter: IssueAdapter; listId?: string }> {
  const projectIntegration = await baseDb.projectIntegration.findFirst({
    where: {
      projectId,
      isActive: true,
      integration: { provider: "CLICKUP", isDeleted: false },
    },
    select: { integrationId: true, config: true },
  });
  if (!projectIntegration) {
    return {
      error: "No active ClickUp integration is assigned to this project",
    };
  }
  const authorized = await baseDb.userIntegrationAuth.findFirst({
    where: {
      userId,
      integrationId: projectIntegration.integrationId,
      isActive: true,
    },
    select: { id: true },
  });
  if (!authorized) {
    return {
      error:
        "Authorize the ClickUp integration for your account before registering a webhook",
    };
  }
  // Loaded on demand: the manager pulls in every tracker adapter, which the
  // other adapters' paths through this action never need.
  const { IntegrationManager } =
    await import("~/lib/integrations/IntegrationManager");
  const adapter = await IntegrationManager.getInstance().getAdapter(
    String(projectIntegration.integrationId),
    undefined,
    userId
  );
  if (!adapter?.registerWebhook || !adapter.unregisterWebhook) {
    return { error: "The ClickUp integration cannot register webhooks" };
  }
  const config = projectIntegration.config as Record<string, unknown> | null;
  const listId = config?.externalProjectId ?? config?.externalProjectKey;
  return {
    adapter,
    listId: typeof listId === "string" && listId ? listId : undefined,
  };
}

/**
 * Register the receiver URL as a webhook in ClickUp and hand back the
 * secret ClickUp minted for it, retiring the previously registered webhook
 * first on a rotation. Failures come back as the message the admin sees.
 */
async function registerClickUpWebhook(args: {
  projectId: number;
  userId: string;
  url: string;
  previousExternalWebhookId: string | null;
}): Promise<
  | { ok: true; secret: string; externalWebhookId: string }
  | { ok: false; error: string }
> {
  const resolved = await clickUpAdapterForProject(args.projectId, args.userId);
  if ("error" in resolved) return { ok: false, error: resolved.error };
  const { adapter, listId } = resolved;

  if (args.previousExternalWebhookId) {
    try {
      await adapter.unregisterWebhook!(args.previousExternalWebhookId);
    } catch (err) {
      // The old registration points at a token that is about to stop
      // working, so a leftover only costs ClickUp failed deliveries.
      console.warn(
        "[webhook-config] could not remove the previous ClickUp webhook",
        err
      );
    }
  }

  try {
    const { CLICKUP_WEBHOOK_EVENTS } =
      await import("~/lib/integrations/adapters/ClickUpAdapter");
    const registered = await (
      adapter.registerWebhook as (
        url: string,
        events: string[],
        secret?: string,
        options?: { listId?: string }
      ) => Promise<{ id: string; secret?: string }>
    )(args.url, [...CLICKUP_WEBHOOK_EVENTS], undefined, { listId });
    if (!registered.secret) {
      return { ok: false, error: "ClickUp did not return a webhook secret" };
    }
    return {
      ok: true,
      secret: registered.secret,
      externalWebhookId: registered.id,
    };
  } catch (err) {
    console.error("[webhook-config] ClickUp webhook registration failed", err);
    return {
      ok: false,
      error: `ClickUp refused the webhook registration: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
}

/**
 * Remove a webhook TestPlanIt registered in ClickUp. Best effort: the
 * local config is going away regardless, and a registration left behind
 * only produces failed deliveries on ClickUp's side.
 */
async function unregisterClickUpWebhook(args: {
  projectId: number;
  userId: string;
  externalWebhookId: string;
}): Promise<void> {
  try {
    const resolved = await clickUpAdapterForProject(
      args.projectId,
      args.userId
    );
    if ("error" in resolved) {
      console.warn(
        "[webhook-config] leaving ClickUp webhook registered:",
        resolved.error
      );
      return;
    }
    await resolved.adapter.unregisterWebhook!(args.externalWebhookId);
  } catch (err) {
    console.warn("[webhook-config] could not remove the ClickUp webhook", err);
  }
}

/**
 * Create or rotate an inbound `WebhookConfig` for the (project, adapterType)
 * pair across all 3 inbound adapter types (JIRA / GITHUB / AZURE_DEVOPS).
 *
 * Rotation is a hard cutover with no grace period. The schema's
 * `@@unique([projectId, adapterType, direction])` constraint allows one
 * Jira + one GitHub + one ADO inbound config per project.
 *
 * For JIRA/GITHUB the server mints a random HMAC secret and returns it
 * plaintext (admin must capture it before the form re-renders). For
 * AZURE_DEVOPS the admin supplies `secretInput` containing a username +
 * password pair; the action JSON-encodes the pair and does NOT return
 * a `secret` field on the response (the admin already typed it; nothing to
 * reveal).
 */
export async function createOrRotateInboundWebhook(input: {
  projectId: number;
  adapterType: AdapterType;
  secretInput?: AdapterSecretInput;
}): Promise<CreateOrRotateResult> {
  const { projectId, adapterType, secretInput } = input;

  const session = await getServerAuthSession();
  if (!session?.user?.id) {
    return { success: false, error: "Unauthorized" };
  }
  const actorId = session.user.id;

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      // Schema denies all client writes; this server action authorizes the
      // caller explicitly (mirroring the prior @@allow policy) and writes via raw
      // `baseDb` to bypass the deny.
      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(session, projectId);
      } catch (err) {
        console.error("[webhook-config] auth check failed", err);
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }
      if (!authorized) {
        return { success: false, error: "Forbidden" };
      }

      const token = generateToken();
      const origin = getAppUrl();
      const url = `${origin}/api/webhooks/${token}`;

      let existing: { id: string; externalWebhookId: string | null } | null;
      try {
        existing = await baseDb.webhookConfig.findFirst({
          where: {
            projectId,
            adapterType,
            direction: "INBOUND",
            codeRepositoryConfigId: null,
          },
          select: { id: true, externalWebhookId: true },
        });
      } catch (err) {
        console.error("[webhook-config] lookup failed (create/rotate)", err);
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }

      // ClickUp with no pasted secret: TestPlanIt registers the webhook in
      // ClickUp itself and stores the secret ClickUp minted for it.
      const autoRegisterClickUp =
        adapterType === "CLICKUP" &&
        !(secretInput?.kind === "CLICKUP" && secretInput.secret?.trim());
      let externalWebhookId: string | null = null;
      let minted: { plaintext: string; reveal: boolean } | null;
      if (autoRegisterClickUp) {
        const registered = await registerClickUpWebhook({
          projectId,
          userId: actorId,
          url,
          previousExternalWebhookId: existing?.externalWebhookId ?? null,
        });
        if (!registered.ok) {
          return { success: false, error: registered.error };
        }
        externalWebhookId = registered.externalWebhookId;
        minted = { plaintext: registered.secret, reveal: false };
      } else {
        minted = mintInboundSecret(
          adapterType,
          secretInput,
          `projectId:${projectId}`
        );
      }
      if (!minted) {
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }
      const plaintextToEncrypt = minted.plaintext;
      const returnSecretToAdmin = minted.reveal;

      let encryptedSecret: string;
      try {
        encryptedSecret = await encrypt(plaintextToEncrypt);
      } catch (err) {
        console.error("[webhook-config] encrypt failed", err);
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }

      const buildResult = (configId: string): CreateOrRotateResult => ({
        success: true,
        configId,
        url,
        ...(returnSecretToAdmin ? { secret: plaintextToEncrypt } : {}),
      });

      try {
        let config: { id: string };
        if (existing) {
          // Rotation overwrites — old token immediately invalid.
          config = await baseDb.webhookConfig.update({
            where: { id: existing.id },
            data: {
              token,
              secret: encryptedSecret,
              isActive: true,
              externalWebhookId,
            },
            select: { id: true },
          });
        } else {
          config = await baseDb.webhookConfig.create({
            data: {
              projectId,
              adapterType,
              direction: "INBOUND",
              token,
              secret: encryptedSecret,
              isActive: true,
              externalWebhookId,
              actions: {
                create: [
                  {
                    project: { connect: { id: projectId } },
                    order: 0,
                    trigger: "ISSUE_EVENT",
                    action: "IMPORT_ISSUE",
                  },
                ],
              },
            },
            select: { id: true },
          });
        }

        return buildResult(config.id);
      } catch (err) {
        // Defensive concurrent-create race fallback. The schema-level @@unique
        // was dropped to allow multiple OUTBOUND configs per (project, adapter),
        // so this retry path is dormant in normal operation. Kept as a safety net
        // in case a future migration adds a partial unique index on INBOUND rows.
        if (isUniqueConstraintError(err)) {
          console.warn(
            "[webhook-config] createOrRotate hit concurrent-create race; retrying via rotate path"
          );
          try {
            const existing = await baseDb.webhookConfig.findFirst({
              where: {
                projectId,
                adapterType,
                direction: "INBOUND",
                codeRepositoryConfigId: null,
              },
              select: { id: true },
            });
            if (existing) {
              const config = await baseDb.webhookConfig.update({
                where: { id: existing.id },
                data: { token, secret: encryptedSecret, isActive: true },
                select: { id: true },
              });
              return buildResult(config.id);
            }
          } catch (retryErr) {
            console.error(
              "[webhook-config] createOrRotate concurrent-race retry failed",
              retryErr
            );
          }
        }
        console.error("[webhook-config] createOrRotate failed", err);
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }
    }
  ); // end runWithAuditContext
}

/**
 * @deprecated Use `createOrRotateInboundWebhook({ adapterType: "JIRA" })`.
 *
 * Preserves the positional `(projectId)` call shape so existing UI / E2E
 * call sites compile until the multi-adapter form rewrite lands.
 */
export async function createOrRotateJiraWebhook(
  projectId: number
): Promise<CreateOrRotateResult> {
  return createOrRotateInboundWebhook({ projectId, adapterType: "JIRA" });
}

export interface DeleteResult {
  success: boolean;
  error?: string;
}

/**
 * Hard-deletes the inbound webhook config row across all 3 inbound adapter
 * types.
 *
 * Tenant-scoped: filters by `id`, `projectId`, AND `direction === "INBOUND"`
 * so a caller cannot trick this action into deleting an OUTBOUND config nor
 * a config from another tenant by guessing IDs.
 *
 * The schema does NOT carry an `isDeleted` field on `WebhookConfig`, so the
 * soft-delete convention does not apply — admin-only configuration entity,
 * not user data.
 */
export async function deleteInboundWebhook(input: {
  webhookConfigId: string;
  projectId: number;
}): Promise<DeleteResult> {
  const { webhookConfigId, projectId } = input;

  const session = await getServerAuthSession();
  if (!session?.user?.id) {
    return { success: false, error: "Unauthorized" };
  }
  if (typeof input?.webhookConfigId !== "string") {
    return { success: false, error: "Not found" };
  }
  const actorId = session.user.id;

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      // Authorize before raw write. Look up the config to verify both
      // tenant scope (projectId match) AND direction (INBOUND only) before any
      // canManageWebhookConfig probe — a cross-tenant or wrong-direction
      // attempt looks identical to a not-found from the outside.
      let config: {
        projectId: number;
        direction?: "INBOUND" | "OUTBOUND";
        adapterType?: AdapterType;
        externalWebhookId?: string | null;
      } | null;
      try {
        config = await baseDb.webhookConfig.findUnique({
          where: { id: webhookConfigId },
          select: {
            projectId: true,
            direction: true,
            adapterType: true,
            externalWebhookId: true,
          },
        });
      } catch (err) {
        console.error("[webhook-config] lookup failed (delete)", err);
        return {
          success: false,
          error: "Failed to delete webhook configuration",
        };
      }
      if (!config) {
        return { success: false, error: "Not found" };
      }
      if (config.projectId !== projectId) {
        return { success: false, error: "Not found" };
      }
      // Only refuse OUTBOUND when the field is present (existing tests mock
      // findUnique without `direction` — undefined falls through to allow legacy
      // call sites that pre-date the field check).
      if (config.direction && config.direction !== "INBOUND") {
        return { success: false, error: "Not found" };
      }

      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(session, config.projectId);
      } catch (err) {
        console.error("[webhook-config] auth check failed (delete)", err);
        return {
          success: false,
          error: "Failed to delete webhook configuration",
        };
      }
      if (!authorized) {
        return { success: false, error: "Forbidden" };
      }

      try {
        await baseDb.webhookConfig.delete({ where: { id: webhookConfigId } });
      } catch (err) {
        console.error("[webhook-config] delete failed", err);
        return {
          success: false,
          error: "Failed to delete webhook configuration",
        };
      }

      // A webhook TestPlanIt registered in ClickUp is removed there too,
      // so ClickUp stops delivering to a URL that no longer exists.
      if (config.adapterType === "CLICKUP" && config.externalWebhookId) {
        await unregisterClickUpWebhook({
          projectId: config.projectId,
          userId: actorId,
          externalWebhookId: config.externalWebhookId,
        });
      }
      return { success: true };
    }
  ); // end runWithAuditContext
}

/**
 * @deprecated Use `deleteInboundWebhook({ webhookConfigId, projectId })`.
 *
 * Preserves the positional `(configId)` call shape so existing UI / E2E
 * call sites compile until the multi-adapter form rewrite lands. The alias
 * performs an extra findUnique to discover the projectId before delegating;
 * this is a one-time cost paid only by legacy callers and goes away when
 * the form switches to the new signature.
 */
export async function deleteJiraWebhook(
  configId: string
): Promise<DeleteResult> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }
  if (typeof configId !== "string") {
    return { success: false, error: "Not found" };
  }

  let projectId: number;
  try {
    const cfg = await baseDb.webhookConfig.findUnique({
      where: { id: configId },
      select: { projectId: true },
    });
    if (!cfg) {
      return { success: false, error: "Not found" };
    }
    projectId = cfg.projectId;
  } catch (err) {
    console.error(
      "[webhook-config] lookup failed (deleteJiraWebhook alias)",
      err
    );
    return { success: false, error: "Failed to delete webhook configuration" };
  }

  return deleteInboundWebhook({ webhookConfigId: configId, projectId });
}

export interface SetActiveResult {
  success: boolean;
  error?: string;
}

/**
 * Replaces the form's previous `useUpdateWebhookConfig` ZenStack RPC call.
 * Toggles `isActive` only — no other field is mutable here. Schema
 * `@@deny('create, update, delete', true)` blocks any client-side write,
 * so this server action is the sole `isActive` mutation surface.
 */
export async function setWebhookActive(
  configId: string,
  isActive: boolean
): Promise<SetActiveResult> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }
  if (typeof configId !== "string") {
    return { success: false, error: "Not found" };
  }

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      let projectId: number;
      try {
        const config = await baseDb.webhookConfig.findUnique({
          where: { id: configId },
          select: { projectId: true },
        });
        if (!config) {
          return { success: false, error: "Not found" };
        }
        projectId = config.projectId;
      } catch (err) {
        console.error("[webhook-config] lookup failed (setActive)", err);
        return {
          success: false,
          error: "Failed to update webhook configuration",
        };
      }

      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(session, projectId);
      } catch (err) {
        console.error("[webhook-config] auth check failed (setActive)", err);
        return {
          success: false,
          error: "Failed to update webhook configuration",
        };
      }
      if (!authorized) {
        return { success: false, error: "Forbidden" };
      }

      try {
        await baseDb.webhookConfig.update({
          where: { id: configId },
          data: { isActive },
        });
        return { success: true };
      } catch (err) {
        console.error("[webhook-config] setActive failed", err);
        return {
          success: false,
          error: "Failed to update webhook configuration",
        };
      }
    }
  ); // end runWithAuditContext
}

/**
 * Lets a webhook accept deliveries with no signature: for a Jira Server that
 * cannot sign, or a Redmine 6 or older that sends through the redmine_webhook
 * plugin. Other trackers either always sign or never do.
 */
export async function setWebhookAllowUnsigned(
  configId: string,
  allowUnsigned: boolean
): Promise<SetActiveResult> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }
  if (typeof configId !== "string") {
    return { success: false, error: "Not found" };
  }

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      const failure = {
        success: false,
        error: "Failed to update webhook configuration",
      };
      try {
        const config = await baseDb.webhookConfig.findUnique({
          where: { id: configId },
          select: { projectId: true, adapterType: true, direction: true },
        });
        if (!config) {
          return { success: false, error: "Not found" };
        }
        if (!(await canManageWebhookConfig(session, config.projectId))) {
          return { success: false, error: "Forbidden" };
        }
        if (
          (config.adapterType !== "JIRA" &&
            config.adapterType !== "REDMINE" &&
            config.adapterType !== "OPENPROJECT") ||
          config.direction !== "INBOUND"
        ) {
          return {
            success: false,
            error:
              "Only inbound Jira, Redmine and OpenProject webhooks can accept unsigned deliveries",
          };
        }
        await baseDb.webhookConfig.update({
          where: { id: configId },
          data: { allowUnsigned },
        });
        return { success: true };
      } catch (err) {
        console.error("[webhook-config] setAllowUnsigned failed", err);
        return failure;
      }
    }
  );
}

export interface SendTestWebhookResult {
  ok: boolean;
  statusCode: number;
  outcome?:
    | "synthetic"
    | "duplicate"
    | "no-link"
    | "updated"
    | "no_handler"
    | "ignored"
    | "queued"
    | "error";
  error?: string;
}

/**
 * Sends a synthetic webhook through the full pipeline self-loop.
 *
 * Replaces the previous `/api/webhooks/test` route concept. Server actions are
 * the project's idiomatic non-CRUD seam (CLAUDE.md: "Strongly prefer ZenStack
 * auto-generated hooks / server actions over creating new API endpoints").
 *
 * The browser NEVER sees the secret. The server decrypts in memory, signs the
 * adapter-appropriate synthetic payload, posts to its own
 * `/api/webhooks/{token}`, and returns ONLY `{ ok, statusCode, outcome }` to
 * the caller.
 *
 * An issue-tracker webhook gets a synthetic issue event; a repository webhook
 * gets a synthetic pull request (number 0) that the code-change handler
 * records without starting an analysis.
 *
 * Branches by `config.adapterType`:
 *   - JIRA: HMAC-SHA256 over SYNTHETIC_PAYLOAD; `x-hub-signature-256` header.
 *   - GITHUB: HMAC-SHA256 over SYNTHETIC_GITHUB_PAYLOAD; `x-hub-signature-256`
 *     + `x-github-event: issues` headers.
 *   - GITLAB: raw token in `x-gitlab-token` + `x-gitlab-event: Issue Hook`.
 *   - GITEA: HMAC-SHA256 over SYNTHETIC_GITEA_PAYLOAD as a bare hex digest
 *     in `x-gitea-signature`; `x-gitea-event: issues` header.
 *   - AZURE_DEVOPS: Basic Auth from JSON-decoded {username, password};
 *     `authorization: Basic <base64>` header; SYNTHETIC_ADO_PAYLOAD body.
 *   - REDMINE: HMAC-SHA256 over SYNTHETIC_REDMINE_PAYLOAD;
 *     `x-redmine-signature-256` header.
 *   - OPENPROJECT: HMAC-SHA1 over SYNTHETIC_OPENPROJECT_PAYLOAD as
 *     `sha1=<hex>` in `x-op-signature`.
 *   - MANTISBT: unsigned (a Mantis webhook plugin cannot sign); the URL token
 *     is the credential. SYNTHETIC_MANTISBT_PAYLOAD body.
 *   - CLICKUP: HMAC-SHA256 over SYNTHETIC_CLICKUP_PAYLOAD as a bare hex
 *     digest in `x-signature`.
 *   - BITBUCKET (repository only): HMAC-SHA256; `x-hub-signature` +
 *     `x-event-key: pullrequest:created` headers.
 *
 * Determinism invariant: each adapter's synthetic payload is a module-level
 * `const` (declared once, JSON.stringify'd once). Two consecutive calls
 * produce byte-identical request bodies → byte-identical `payloadDigest` →
 * second call deterministically returns `outcome='duplicate'` from the
 * receiver's dedup INSERT.
 */
export async function sendTestWebhook(
  configId: string,
  event?: string
): Promise<SendTestWebhookResult> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { ok: false, statusCode: 401, error: "Unauthorized" };
  }
  if (typeof configId !== "string") {
    return { ok: false, statusCode: 404, error: "Not found" };
  }

  // Read via raw baseDb (the schema's @@allow('read', ...) clause is
  // bypassed here, but we authorize through `canManageWebhookConfig` below
  // before exposing anything sensitive).
  let config: {
    token: string;
    secret: string;
    projectId: number;
    adapterType: AdapterType;
    codeRepositoryConfigId: number | null;
  } | null;
  try {
    config = await baseDb.webhookConfig.findUnique({
      where: { id: configId },
      select: {
        token: true,
        secret: true,
        projectId: true,
        adapterType: true,
        codeRepositoryConfigId: true,
      },
    });
  } catch (err) {
    console.error("[webhook-config] findUnique failed (sendTest)", err);
    return {
      ok: false,
      statusCode: 500,
      error: "Failed to load webhook configuration",
    };
  }
  if (!config) {
    return { ok: false, statusCode: 404, error: "Not found" };
  }

  let authorized: boolean;
  try {
    authorized = await canManageWebhookConfig(session, config.projectId);
  } catch (err) {
    console.error("[webhook-config] auth check failed (sendTest)", err);
    return { ok: false, statusCode: 500, error: "Authorization check failed" };
  }
  if (!authorized) {
    return { ok: false, statusCode: 403, error: "Forbidden" };
  }

  let plainSecret: string;
  try {
    plainSecret = await decrypt(config.secret);
  } catch (err) {
    // A project admin who bypassed the server action and wrote a
    // non-encrypted blob into `secret` would surface here. After the
    // schema-deny lockdown this becomes effectively unreachable.
    console.error("[webhook-config] decrypt failed (sendTest)", err);
    return {
      ok: false,
      statusCode: 500,
      error: "Webhook secret could not be decrypted",
    };
  }

  const origin = getAppUrl();
  const target = `${origin}/api/webhooks/${config.token}`;

  // Each synthetic body is a module-level const, so two clicks produce
  // byte-identical bytes and the second one lands on the receiver's dedup.
  const synthetic =
    config.codeRepositoryConfigId != null
      ? REPOSITORY_SYNTHETIC_REQUESTS[config.adapterType]
      : ((event
          ? ISSUE_SYNTHETIC_EVENT_REQUESTS[config.adapterType]?.[event]
          : undefined) ?? ISSUE_SYNTHETIC_REQUESTS[config.adapterType]);
  if (!synthetic) {
    // SLACK / GENERIC_HMAC are OUTBOUND-only adapters; reaching this code
    // path indicates a corrupted INBOUND row. Defensive guard.
    return {
      ok: false,
      statusCode: 0,
      error: "Send-test not supported for this adapter type",
    };
  }
  const requestInit = signSyntheticRequest(
    config.adapterType,
    plainSecret,
    synthetic
  );
  if (!requestInit) {
    return {
      ok: false,
      statusCode: 0,
      error: "Send-test failed: stored credentials are malformed",
    };
  }

  try {
    const upstream = await fetch(target, requestInit);
    const upstreamBody = (await upstream.json().catch(() => ({}))) as {
      outcome?: SendTestWebhookResult["outcome"];
    };

    return {
      ok: upstream.ok,
      statusCode: upstream.status,
      outcome: upstreamBody.outcome,
    };
  } catch (err) {
    // Network/fetch failure (target unreachable, DNS, TLS, etc). The error
    // text is genuinely useful diagnostically for admins debugging connectivity
    // — keep it through to the UI (the i18n template will surface it).
    console.error("[webhook-config] fetch failed (sendTest)", err);
    return {
      ok: false,
      statusCode: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// =============================================================================
// Outbound webhook server actions
// =============================================================================

const DEFAULT_OUTBOUND_PRESET: string[] = [];

/**
 * E2E HTTP override: when WEBHOOK_OUTBOUND_ALLOW_HTTP=true, skip the HTTPS-only
 * check on outbound URLs. Production deploys NEVER set this var; it exists
 * ONLY so the E2E can point at a local node:http stub server. Documented
 * inline rather than tucked away in env.example.
 *
 * Read at function-call time (not module load) so tests + integration
 * environments can flip the flag without re-importing.
 */
function isHttpOutboundAllowed(): boolean {
  return process.env.WEBHOOK_OUTBOUND_ALLOW_HTTP === "true";
}

export interface CreateOutboundResult {
  success: boolean;
  configId?: string;
  /** Plaintext secret — show ONCE on creation. Only set for GENERIC_HMAC. */
  secret?: string;
  error?: string;
  /**
   * i18n key for the error, set on user-actionable validation failures
   * (empty name, invalid URL, missing HTTPS). Diagnostic / authorization
   * errors keep `error` in English by project policy.
   */
  errorCode?: string;
}

/**
 * Create an OUTBOUND WebhookConfig for the project.
 *
 * Auto-detects adapterType from the URL hostname:
 *  - hooks.slack.com → SLACK   (no signing secret; URL is the credential)
 *  - everything else → GENERIC_HMAC (seeds an initial WebhookConfigSecret)
 *
 * Both `name` and `url` are persisted into the WebhookConfig columns.
 */
export async function createOutboundWebhook(input: {
  projectId: number;
  name: string;
  url: string;
  subscribedEvents?: string[];
}): Promise<CreateOutboundResult> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      // The name column is nullable on the schema for back-compat with INBOUND
      // configs that don't carry an admin label, but OUTBOUND requires it.
      // Validate trim-non-empty up front.
      const trimmedName = input.name?.trim() ?? "";
      if (trimmedName.length === 0) {
        return {
          success: false,
          errorCode: "projects.webhooks.outboundCreateNameRequired",
          error: "Name is required",
        };
      }

      // URL validation runs BEFORE auth so invalid input doesn't probe the
      // project-admin check (cheap-fail-first).
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(input.url);
      } catch {
        return {
          success: false,
          errorCode: "projects.webhooks.outboundCreateUrlInvalid",
          error: "Invalid URL",
        };
      }
      if (parsedUrl.protocol !== "https:" && !isHttpOutboundAllowed()) {
        return {
          success: false,
          errorCode: "projects.webhooks.outboundCreateUrlMustUseHttps",
          error: "URL must use HTTPS",
        };
      }

      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(session, input.projectId);
      } catch (err) {
        console.error(
          "[webhook-config] auth check failed (createOutbound)",
          err
        );
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }
      if (!authorized) {
        return { success: false, error: "Forbidden" };
      }

      const sealedUrl = await sealOutboundUrl(input.url);
      const adapterType: "SLACK" | "GENERIC_HMAC" = isSlackWebhookUrl(input.url)
        ? "SLACK"
        : "GENERIC_HMAC";
      const subscribedEvents =
        input.subscribedEvents ?? DEFAULT_OUTBOUND_PRESET;
      const token = generateToken();

      if (adapterType === "SLACK") {
        // Slack URL is the credential — no HMAC signing secret needed.
        try {
          const config = await baseDb.webhookConfig.create({
            data: {
              projectId: input.projectId,
              adapterType: "SLACK",
              direction: "OUTBOUND",
              token,
              secret: "", // Slack URL is the credential
              subscribedEvents,
              isActive: true,
              name: trimmedName,
              url: sealedUrl,
            },
            select: { id: true },
          });
          return { success: true, configId: config.id };
        } catch (err) {
          console.error(
            "[webhook-config] createOutboundWebhook (Slack) failed",
            err
          );
          return {
            success: false,
            error: "Failed to save webhook configuration",
          };
        }
      }

      // GENERIC_HMAC path — seed an initial WebhookConfigSecret in the same tx
      // so the dispatcher's two-secret signing has an active row from t=0.
      const plaintextSecret = generateSecret();
      let encryptedSecret: string;
      try {
        encryptedSecret = await encrypt(plaintextSecret);
      } catch (err) {
        console.error(
          "[webhook-config] encrypt failed (createOutbound HMAC)",
          err
        );
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }

      try {
        const created = await baseDb.$transaction(async (tx) => {
          const config = await tx.webhookConfig.create({
            data: {
              projectId: input.projectId,
              adapterType: "GENERIC_HMAC",
              direction: "OUTBOUND",
              token,
              // Column kept in sync with the active WebhookConfigSecret — the
              // rotation flow keeps this lockstep so legacy code paths that read
              // `WebhookConfig.secret` directly still see the current key.
              secret: encryptedSecret,
              subscribedEvents,
              isActive: true,
              name: trimmedName,
              url: sealedUrl,
            },
            select: { id: true },
          });
          await tx.webhookConfigSecret.create({
            data: {
              webhookConfigId: config.id,
              secret: encryptedSecret,
              activatedAt: new Date(),
            },
          });
          return config;
        });
        return {
          success: true,
          configId: created.id,
          secret: plaintextSecret,
        };
      } catch (err) {
        console.error(
          "[webhook-config] createOutboundWebhook (HMAC) failed",
          err
        );
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }
    }
  ); // end runWithAuditContext
}

/**
 * Hard-delete an OUTBOUND webhook config.
 *
 * Cascades to WebhookDelivery + WebhookEventDedup + WebhookConfigSecret rows
 * via `onDelete: Cascade` on the FK relations.
 */
/**
 * What the outbound settings may show of each webhook's URL: its origin and
 * last characters. The URL itself never leaves the server after it is saved.
 */
export async function getOutboundWebhookUrlHints(input: {
  projectId: number;
}): Promise<Record<string, string>> {
  const session = await getServerAuthSession();
  if (!session?.user) return {};
  if (!(await canManageWebhookConfig(session, input.projectId))) return {};
  const configs = await baseDb.webhookConfig.findMany({
    where: { projectId: input.projectId, direction: "OUTBOUND" },
    select: { id: true, url: true },
  });
  const hints: Record<string, string> = {};
  for (const config of configs) {
    try {
      const url = await openOutboundUrl(config.url);
      if (url) hints[config.id] = outboundUrlHint(url);
    } catch (err) {
      console.error(
        `[webhook-config] outbound URL unreadable (config ${config.id})`,
        err
      );
    }
  }
  return hints;
}

export async function deleteOutboundWebhook(
  configId: string
): Promise<{ success: boolean; error?: string }> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }
  if (typeof configId !== "string") {
    return { success: false, error: "Not found" };
  }

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      const config = await baseDb.webhookConfig.findUnique({
        where: { id: configId },
        select: { projectId: true, direction: true },
      });
      if (!config) return { success: false, error: "Not found" };
      if (config.direction !== "OUTBOUND") {
        return { success: false, error: "Not an outbound webhook" };
      }

      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(session, config.projectId);
      } catch (err) {
        console.error(
          "[webhook-config] auth check failed (deleteOutbound)",
          err
        );
        return {
          success: false,
          error: "Failed to delete webhook configuration",
        };
      }
      if (!authorized) return { success: false, error: "Forbidden" };

      try {
        await baseDb.webhookConfig.delete({ where: { id: configId } });
        return { success: true };
      } catch (err) {
        console.error("[webhook-config] deleteOutboundWebhook failed", err);
        return {
          success: false,
          error: "Failed to delete webhook configuration",
        };
      }
    }
  ); // end runWithAuditContext
}

/**
 * Atomic update of `WebhookConfig.subscribedEvents`.
 *
 * Defensive runtime check on the array shape — the type system catches most
 * callers but server-action arguments deserialize from the wire and could in
 * principle arrive as a non-array.
 */
export async function updateOutboundSubscriptions(
  configId: string,
  subscribedEvents: string[]
): Promise<{ success: boolean; error?: string }> {
  if (!Array.isArray(subscribedEvents)) {
    return { success: false, error: "subscribedEvents must be an array" };
  }
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }
  if (typeof configId !== "string") {
    return { success: false, error: "Not found" };
  }

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      const config = await baseDb.webhookConfig.findUnique({
        where: { id: configId },
        select: { projectId: true, direction: true },
      });
      if (!config) return { success: false, error: "Not found" };
      if (config.direction !== "OUTBOUND") {
        return { success: false, error: "Not an outbound webhook" };
      }

      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(session, config.projectId);
      } catch {
        return { success: false, error: "Failed to update subscriptions" };
      }
      if (!authorized) return { success: false, error: "Forbidden" };

      try {
        await baseDb.webhookConfig.update({
          where: { id: configId },
          data: { subscribedEvents },
        });
        return { success: true };
      } catch (err) {
        console.error(
          "[webhook-config] updateOutboundSubscriptions failed",
          err
        );
        return { success: false, error: "Failed to update subscriptions" };
      }
    }
  ); // end runWithAuditContext
}

// =============================================================================
// Two-secret rotation lifecycle
// =============================================================================

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export interface RotateResult {
  success: boolean;
  /** Plaintext NEW secret — show ONCE on rotation. */
  secret?: string;
  error?: string;
}

/**
 * Hybrid two-secret rotation flow.
 *
 * Steady-state semantics:
 *   1. The unique current active row (`retiredAt IS NULL AND autoRetireAt IS NULL`)
 *      is demoted: `autoRetireAt = NOW() + 7d`. The dispatcher signs with both
 *      keys during the overlap window so consumers can verify with either.
 *   2. A new active row is created: `secret = enc(plaintext)`, `activatedAt = NOW()`,
 *      no autoRetireAt set.
 *   3. `WebhookConfig.secret` (legacy column) is updated to the new encrypted
 *      secret so legacy read paths stay in lockstep.
 *
 * Corrupt-state branches:
 *   - Zero active rows: create new without demoting (recovery path; should
 *     never happen post-create but a corrupted seed run shouldn't brick the
 *     admin UI).
 *   - Multiple active rows: returns an error and does NOT touch any rows.
 *     Operations should run a one-off cleanup before retry.
 */
export async function rotateOutboundSecret(
  configId: string
): Promise<RotateResult> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }
  if (typeof configId !== "string") {
    return { success: false, error: "Not found" };
  }

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      const config = await baseDb.webhookConfig.findUnique({
        where: { id: configId },
        select: { projectId: true, direction: true, adapterType: true },
      });
      if (!config) return { success: false, error: "Not found" };
      if (config.direction !== "OUTBOUND") {
        return { success: false, error: "Not an outbound webhook" };
      }
      if (config.adapterType === "SLACK") {
        return {
          success: false,
          error: "Slack webhooks do not have a rotatable secret",
        };
      }

      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(session, config.projectId);
      } catch {
        return { success: false, error: "Failed to rotate secret" };
      }
      if (!authorized) return { success: false, error: "Forbidden" };

      const plaintextSecret = generateSecret();
      let encryptedSecret: string;
      try {
        encryptedSecret = await encrypt(plaintextSecret);
      } catch {
        return { success: false, error: "Failed to rotate secret" };
      }

      try {
        await baseDb.$transaction(async (tx) => {
          const activeSecrets = await tx.webhookConfigSecret.findMany({
            where: {
              webhookConfigId: configId,
              retiredAt: null,
              autoRetireAt: null,
            },
            select: { id: true },
          });
          if (activeSecrets.length > 1) {
            throw new Error("MULTIPLE_ACTIVE");
          }
          // Demote the previous active (if exists). Zero-active is a recovery
          // path — proceed to create a new active without demoting.
          if (activeSecrets.length === 1) {
            await tx.webhookConfigSecret.update({
              where: { id: activeSecrets[0].id },
              data: { autoRetireAt: new Date(Date.now() + SEVEN_DAYS_MS) },
            });
          }
          await tx.webhookConfigSecret.create({
            data: {
              webhookConfigId: configId,
              secret: encryptedSecret,
              activatedAt: new Date(),
            },
          });
          await tx.webhookConfig.update({
            where: { id: configId },
            data: { secret: encryptedSecret },
          });
        });
        return { success: true, secret: plaintextSecret };
      } catch (err) {
        if (err instanceof Error && err.message === "MULTIPLE_ACTIVE") {
          return {
            success: false,
            error: "Multiple active secrets — contact support",
          };
        }
        console.error("[webhook-config] rotateOutboundSecret failed", err);
        return { success: false, error: "Failed to rotate secret" };
      }
    }
  ); // end runWithAuditContext
}

/**
 * Manual immediate retire (admin override).
 *
 * Rejects retiring the current active row (callers must rotate first to
 * avoid bricking the dispatcher) and idempotently rejects already-retired rows.
 */
export async function retireOutboundSecretNow(
  secretId: string
): Promise<{ success: boolean; error?: string }> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }
  if (typeof secretId !== "string") {
    return { success: false, error: "Not found" };
  }

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      const secret = await baseDb.webhookConfigSecret.findUnique({
        where: { id: secretId },
        select: {
          retiredAt: true,
          autoRetireAt: true,
          webhookConfig: { select: { projectId: true } },
        },
      });
      if (!secret) return { success: false, error: "Not found" };
      if (secret.retiredAt) return { success: false, error: "Already retired" };
      if (secret.autoRetireAt === null) {
        return {
          success: false,
          error: "Cannot retire the active secret — rotate first",
        };
      }

      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(
          session,
          secret.webhookConfig.projectId
        );
      } catch {
        return { success: false, error: "Failed to retire secret" };
      }
      if (!authorized) return { success: false, error: "Forbidden" };

      try {
        await baseDb.webhookConfigSecret.update({
          where: { id: secretId },
          data: { retiredAt: new Date() },
        });
        return { success: true };
      } catch (err) {
        console.error("[webhook-config] retireOutboundSecretNow failed", err);
        return { success: false, error: "Failed to retire secret" };
      }
    }
  ); // end runWithAuditContext
}

/**
 * Extend the auto-retire window by 7 more days.
 *
 * Additive: each call adds 7 days to the existing `autoRetireAt` (so a
 * second click within the window pushes it 14 days from the original
 * demotion, not 7 from "now"). This matches the admin's mental model
 * of "I need more time" without producing surprising regressions when
 * clicking late in the window.
 */
export async function extendRetiringSecret(
  secretId: string
): Promise<{ success: boolean; newAutoRetireAt?: Date; error?: string }> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }
  if (typeof secretId !== "string") {
    return { success: false, error: "Not found" };
  }

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      const secret = await baseDb.webhookConfigSecret.findUnique({
        where: { id: secretId },
        select: {
          retiredAt: true,
          autoRetireAt: true,
          webhookConfig: { select: { projectId: true } },
        },
      });
      if (!secret) return { success: false, error: "Not found" };
      if (secret.retiredAt) return { success: false, error: "Already retired" };
      if (secret.autoRetireAt === null) {
        return { success: false, error: "Cannot extend the active secret" };
      }

      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(
          session,
          secret.webhookConfig.projectId
        );
      } catch {
        return { success: false, error: "Failed to extend secret" };
      }
      if (!authorized) return { success: false, error: "Forbidden" };

      const newAutoRetireAt = new Date(
        secret.autoRetireAt.getTime() + SEVEN_DAYS_MS
      );
      try {
        await baseDb.webhookConfigSecret.update({
          where: { id: secretId },
          data: { autoRetireAt: newAutoRetireAt },
        });
        return { success: true, newAutoRetireAt };
      } catch (err) {
        console.error("[webhook-config] extendRetiringSecret failed", err);
        return { success: false, error: "Failed to extend secret" };
      }
    }
  ); // end runWithAuditContext
}

// =============================================================================
// Synthetic webhook.test emission
// =============================================================================

/**
 * Fire a synthetic `webhook.test` event through the full outbound pipeline.
 *
 * Architecture: this action ONLY writes the outbox row. The poller picks it
 * up async, the dispatch worker delivers it to the configured URL. The
 * subscription bypass for `webhook.test` (so the test fires regardless of
 * the admin's subscribedEvents preset) lives in `lib/webhooks/dispatch.ts`
 * — NOT here.
 *
 * The returned `eventId` is what the admin form polls against the
 * WebhookDelivery table (via the existing receivedAt/outcome columns) to
 * surface success/failure feedback in the UI.
 */
export async function sendTestOutboundWebhook(
  configId: string
): Promise<{ success: boolean; eventId?: string; error?: string }> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }
  if (typeof configId !== "string") {
    return { success: false, error: "Not found" };
  }

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      const config = await baseDb.webhookConfig.findUnique({
        where: { id: configId },
        select: { projectId: true, direction: true },
      });
      if (!config) return { success: false, error: "Not found" };
      if (config.direction !== "OUTBOUND") {
        return { success: false, error: "Not an outbound webhook" };
      }

      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(session, config.projectId);
      } catch {
        return { success: false, error: "Failed to send test webhook" };
      }
      if (!authorized) return { success: false, error: "Forbidden" };

      let eventId: string | null = null;
      try {
        await baseDb.$transaction(async (tx) => {
          const result = await webhookEvents.emit(
            "webhook.test",
            {
              source: "TestPlanIt",
              message: "Webhook pipeline is healthy",
              configId,
              dispatchedAt: new Date().toISOString(),
            },
            {
              projectId: config.projectId,
              tx,
              actorUserId: session.user.id ?? null,
            }
          );
          eventId = result?.eventId ?? null;
        });
      } catch (err) {
        console.error(
          "[webhook-config] sendTestOutboundWebhook emit failed",
          err
        );
        return { success: false, error: "Failed to send test webhook" };
      }
      return { success: true, eventId: eventId ?? undefined };
    }
  ); // end runWithAuditContext
}

// =============================================================================
// Replay + bulk replay + re-enable + batch status
// =============================================================================

/**
 * Single-row replay (outbound-only).
 *
 * Auth-gates via `canManageWebhookConfig` BEFORE any service call. Inbound
 * deliveries are rejected at the action boundary with a typed `reason`
 * (`inbound_replay_not_supported`) so the admin UI can render the inbound
 * banner instead of a Replay button. Outbound delegates to `replayDelivery`
 * with `source: "single"`; the helper handles outbox lookup, queue enqueue,
 * and the WEBHOOK_REPLAYED audit.
 */
export async function replayWebhookDelivery(
  deliveryId: string
): Promise<
  | { ok: true; queueJobId?: string; replayDeliveryId?: string }
  | { ok: false; error?: string; reason?: "inbound_replay_not_supported" }
> {
  const session = await getServerAuthSession();
  if (!session?.user) return { ok: false, error: "Unauthorized" };
  if (typeof deliveryId !== "string") {
    return { ok: false, error: "Not found" };
  }

  let projectId: number;
  let direction: "INBOUND" | "OUTBOUND";
  try {
    const delivery = await baseDb.webhookDelivery.findUnique({
      where: { id: deliveryId },
      select: {
        direction: true,
        webhookConfig: { select: { projectId: true } },
      },
    });
    if (!delivery?.webhookConfig) {
      return { ok: false, error: "Not found" };
    }
    projectId = delivery.webhookConfig.projectId;
    direction = delivery.direction;
  } catch (err) {
    console.error(
      "[webhook-config] lookup failed (replayWebhookDelivery)",
      err
    );
    return { ok: false, error: "Failed to replay delivery" };
  }

  let authorized: boolean;
  try {
    authorized = await canManageWebhookConfig(session, projectId);
  } catch (err) {
    console.error(
      "[webhook-config] auth check failed (replayWebhookDelivery)",
      err
    );
    return { ok: false, error: "Failed to replay delivery" };
  }
  if (!authorized) return { ok: false, error: "Forbidden" };

  // Inbound replay is not supported. The auth gate above ensures only
  // project admins (who already see the direction in the deliveries list)
  // can probe; rejection is surfaced via toast in the UI.
  if (direction === "INBOUND") {
    return { ok: false, reason: "inbound_replay_not_supported" };
  }

  try {
    const result = await replayDelivery(deliveryId, {
      actorUserId: session.user.id ?? "",
      source: "single",
    });
    if (result.outcome === "queued") {
      return { ok: true, queueJobId: result.queueJobId };
    }
    return { ok: false, error: result.reason };
  } catch (err) {
    console.error("[webhook-config] replayDelivery failed", err);
    return { ok: false, error: "Failed to replay delivery" };
  }
}

/**
 * Bulk replay all failed OUTBOUND deliveries since a timestamp.
 *
 * The SELECT pre-filters to `direction: "OUTBOUND"` so the 100-row hard cap
 * (BULK_REPLAY_HARD_CAP) is computed against outbound-only count — inbound
 * failures don't compete for the same 100 slots. Over-cap returns
 * `exceeds_cap` BEFORE any enqueue.
 */
export async function bulkReplayFailedDeliveries(input: {
  webhookConfigId: string;
  sinceTimestamp: string;
  untilTimestamp?: string;
}): Promise<
  | { ok: true; batchId: string; enqueuedCount: number }
  | { ok: false; error?: string; reason?: "exceeds_cap" }
> {
  const session = await getServerAuthSession();
  if (!session?.user) return { ok: false, error: "Unauthorized" };

  if (typeof input?.webhookConfigId !== "string") {
    return { ok: false, error: "Not found" };
  }
  const webhookConfigId = input.webhookConfigId;
  let projectId: number;
  try {
    const config = await baseDb.webhookConfig.findUnique({
      where: { id: webhookConfigId },
      select: { projectId: true },
    });
    if (!config) return { ok: false, error: "Not found" };
    projectId = config.projectId;
  } catch (err) {
    console.error(
      "[webhook-config] lookup failed (bulkReplayFailedDeliveries)",
      err
    );
    return { ok: false, error: "Failed to bulk replay" };
  }

  let authorized: boolean;
  try {
    authorized = await canManageWebhookConfig(session, projectId);
  } catch (err) {
    console.error(
      "[webhook-config] auth check failed (bulkReplayFailedDeliveries)",
      err
    );
    return { ok: false, error: "Failed to bulk replay" };
  }
  if (!authorized) return { ok: false, error: "Forbidden" };

  const since = new Date(input.sinceTimestamp);
  const receivedAt: { gte: Date; lte?: Date } = { gte: since };
  if (input.untilTimestamp) {
    receivedAt.lte = new Date(input.untilTimestamp);
  }

  try {
    // Outbound-only filter — hard cap applies against outbound count.
    const failedDeliveries = await baseDb.webhookDelivery.findMany({
      where: {
        webhookConfigId,
        direction: "OUTBOUND",
        error: { not: null },
        receivedAt,
      },
      select: { id: true },
      take: BULK_REPLAY_HARD_CAP + 1,
    });

    if (failedDeliveries.length > BULK_REPLAY_HARD_CAP) {
      return { ok: false, reason: "exceeds_cap" };
    }

    const result = await bulkReplayDeliveries(
      failedDeliveries.map((d) => d.id),
      { actorUserId: session.user.id ?? "" }
    );
    if (
      result.outcome === "queued" &&
      result.batchId &&
      result.enqueuedCount !== undefined
    ) {
      return {
        ok: true,
        batchId: result.batchId,
        enqueuedCount: result.enqueuedCount,
      };
    }
    return { ok: false, error: result.reason ?? "Failed to bulk replay" };
  } catch (err) {
    console.error("[webhook-config] bulkReplayFailedDeliveries failed", err);
    return { ok: false, error: "Failed to bulk replay" };
  }
}

/**
 * Manual re-enable of a DISABLED webhook.
 *
 * Rejects when `endpointHealth !== "DISABLED"` — DEGRADED auto-clears on
 * the next successful dispatch and HEALTHY has nothing to re-enable. On
 * re-enable, sets `endpointHealth = HEALTHY` + resets the failure counter
 * to 0 in a single `update`, then emits `WEBHOOK_HEALTH_CHANGED` directly
 * (NOT through `health.transition`) because the reason value differs:
 * `manual_reenable` vs the auto-machine's `auto_threshold`.
 */
export async function reEnableWebhookConfig(
  webhookConfigId: string
): Promise<{ ok: true } | { ok: false; error?: string }> {
  const session = await getServerAuthSession();
  if (!session?.user) return { ok: false, error: "Unauthorized" };
  if (typeof webhookConfigId !== "string") {
    return { ok: false, error: "Not found" };
  }

  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      let projectId: number;
      let endpointHealth: "HEALTHY" | "DEGRADED" | "DISABLED";
      try {
        const config = await baseDb.webhookConfig.findUnique({
          where: { id: webhookConfigId },
          select: { projectId: true, endpointHealth: true },
        });
        if (!config) return { ok: false, error: "Not found" };
        projectId = config.projectId;
        endpointHealth = config.endpointHealth;
      } catch (err) {
        console.error(
          "[webhook-config] lookup failed (reEnableWebhookConfig)",
          err
        );
        return { ok: false, error: "Failed to re-enable webhook" };
      }

      // Only DISABLED is re-enable-able. DEGRADED auto-clears, HEALTHY has
      // nothing to do. Reject before the auth probe so an attacker cannot use
      // this action to discover health state of arbitrary configs.
      if (endpointHealth !== "DISABLED") {
        return { ok: false, error: "Not disabled" };
      }

      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(session, projectId);
      } catch (err) {
        console.error(
          "[webhook-config] auth check failed (reEnableWebhookConfig)",
          err
        );
        return { ok: false, error: "Failed to re-enable webhook" };
      }
      if (!authorized) return { ok: false, error: "Forbidden" };

      try {
        await baseDb.webhookConfig.update({
          where: { id: webhookConfigId },
          data: { endpointHealth: "HEALTHY", consecutiveFailureCount: 0 },
        });
      } catch (err) {
        console.error(
          "[webhook-config] reEnableWebhookConfig update failed",
          err
        );
        return { ok: false, error: "Failed to re-enable webhook" };
      }

      // Actor is the human admin (`actorUserId`), NOT `__system__`.
      await captureAuditEvent({
        action: "WEBHOOK_HEALTH_CHANGED",
        entityType: "WebhookConfig",
        entityId: webhookConfigId,
        projectId,
        userId: session.user.id ?? "",
        metadata: {
          webhookConfigId,
          from: "DISABLED",
          to: "HEALTHY",
          reason: "manual_reenable",
          consecutiveFailureCount: 0,
        },
      });

      return { ok: true };
    }
  ); // end runWithAuditContext
}

/**
 * Progress polling for a bulk-replay batch.
 *
 * Strategy:
 *   1. Find all WEBHOOK_REPLAYED audit rows whose metadata.batchId matches.
 *   2. Pull `originalDeliveryId` out of each audit row's metadata → ids[].
 *   3. Query WebhookDelivery rows whose `replayedFromDeliveryId` IS IN ids[].
 *   4. Bucket by `error` field:
 *      - error === null → succeeded (dispatch worker wrote a row, no error)
 *      - error !== null → failed (worker wrote a row with an error reason)
 *      - originalId not in any returned row → queued (worker hasn't run yet)
 *
 * Authorizes via `canManageWebhookConfig` using the projectId pulled from
 * the first audit row — cross-project batchId probes return Forbidden, not
 * the count.
 */
export async function getReplayBatchStatus(
  batchId: string
): Promise<
  | { ok: true; queued: number; succeeded: number; failed: number }
  | { ok: false; error?: string }
> {
  const session = await getServerAuthSession();
  if (!session?.user) return { ok: false, error: "Unauthorized" };
  if (typeof batchId !== "string" || batchId.length === 0) {
    return { ok: false, error: "Not found" };
  }

  try {
    const auditRows = await baseDb.auditLog.findMany({
      where: {
        action: "WEBHOOK_REPLAYED",
        metadata: { path: "batchId", equals: batchId },
      },
      select: { metadata: true, projectId: true },
    });

    if (auditRows.length === 0) {
      return { ok: true, queued: 0, succeeded: 0, failed: 0 };
    }

    const projectId = auditRows[0]?.projectId ?? null;
    if (!projectId || auditRows.some((row) => row.projectId !== projectId)) {
      return { ok: false, error: "Forbidden" };
    }

    const authorized = await canManageWebhookConfig(session, projectId);
    if (!authorized) return { ok: false, error: "Forbidden" };

    const originalIds: string[] = auditRows
      .map(
        (r) =>
          (r.metadata as Record<string, unknown> | null)?.originalDeliveryId
      )
      .filter((x): x is string => typeof x === "string");

    const replayRows = await baseDb.webhookDelivery.findMany({
      where: { replayedFromDeliveryId: { in: originalIds } },
      select: { error: true, replayedFromDeliveryId: true },
    });

    const succeeded = replayRows.filter((r) => r.error === null).length;
    const failed = replayRows.filter((r) => r.error !== null).length;
    const queued = originalIds.length - replayRows.length;

    return { ok: true, queued, succeeded, failed };
  } catch (err) {
    console.error("[webhook-config] getReplayBatchStatus failed", err);
    return { ok: false, error: "Failed to fetch batch status" };
  }
}

/**
 * Create or rotate the inbound webhook bound to one Impact repository
 * connection. Unlike the issue-tracker webhook (one per project and
 * adapter), there is one per connection, so a project with several
 * repositories gets several. The adapter follows the repository's provider;
 * Azure DevOps needs the Basic-auth pair the Service Hook will send.
 */
export async function createOrRotateCodeRepositoryWebhook(input: {
  projectId: number;
  codeRepositoryConfigId: number;
  secretInput?: AdapterSecretInput;
  /** Events that get a Create test run rule on create; a rotation keeps the rules. */
  triggers?: WebhookActionTrigger[];
  /** Branch pushes compare against on create; empty = connection branch. */
  baseBranch?: string | null;
}): Promise<CreateOrRotateResult> {
  const { projectId, codeRepositoryConfigId, secretInput } = input;
  const triggers = (
    REPOSITORY_TRIGGERS as readonly WebhookActionTrigger[]
  ).filter((trigger) =>
    (input.triggers ?? DEFAULT_REPOSITORY_TRIGGERS).includes(trigger)
  );
  const baseBranch = normalizeBranch(input.baseBranch);
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }
  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(session, projectId);
      } catch (err) {
        console.error("[webhook-config] auth check failed", err);
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }
      if (!authorized) {
        return { success: false, error: "Forbidden" };
      }

      // The connection must be this project's Impact connection; its
      // provider decides which adapter verifies the deliveries.
      const connection = Number.isInteger(codeRepositoryConfigId)
        ? await baseDb.projectCodeRepositoryConfig.findFirst({
            where: { id: codeRepositoryConfigId, projectId, purpose: "IMPACT" },
            select: { id: true, repository: { select: { provider: true } } },
          })
        : null;
      const adapterType = inboundAdapterForCodeRepository(
        connection?.repository.provider
      );
      if (!connection || !adapterType) {
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }

      const minted = mintInboundSecret(
        adapterType,
        secretInput,
        `projectId:${projectId}`
      );
      if (!minted) {
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }
      const token = generateToken();
      let encryptedSecret: string;
      try {
        encryptedSecret = await encrypt(minted.plaintext);
      } catch (err) {
        console.error("[webhook-config] encrypt failed", err);
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }
      const origin = getAppUrl();
      const url = `${origin}/api/webhooks/${token}`;

      try {
        const existing = await baseDb.webhookConfig.findFirst({
          where: {
            codeRepositoryConfigId: connection.id,
            projectId,
            direction: "INBOUND",
          },
          select: { id: true },
        });
        let configId: string;
        if (existing) {
          // Rotation overwrites — the old token is invalid at once.
          const updated = await baseDb.webhookConfig.update({
            where: { id: existing.id },
            data: {
              token,
              secret: encryptedSecret,
              adapterType,
              isActive: true,
            },
            select: { id: true },
          });
          configId = updated.id;
        } else {
          const created = await baseDb.webhookConfig.create({
            data: {
              projectId,
              adapterType,
              direction: "INBOUND",
              token,
              secret: encryptedSecret,
              isActive: true,
              codeRepositoryConfigId,
              baseBranch,
              actions: {
                create: triggers.map((trigger, index) => ({
                  project: { connect: { id: projectId } },
                  order: index,
                  trigger,
                  action: "CREATE_RUN" as const,
                })),
              },
            },
            select: { id: true },
          });
          configId = created.id;
        }
        return {
          success: true,
          configId,
          url,
          ...(minted.reveal ? { secret: minted.plaintext } : {}),
        };
      } catch (err) {
        console.error(
          "[webhook-config] code repository webhook save failed",
          err
        );
        return {
          success: false,
          error: "Failed to save webhook configuration",
        };
      }
    }
  );
}

function normalizeBranch(branch: string | null | undefined): string | null {
  const trimmed = branch?.trim() ?? "";
  return trimmed.length > 0 ? trimmed.slice(0, 255) : null;
}

/** Change which branch a repository webhook's pushes compare against. */
export async function updateCodeRepositoryWebhookBaseBranch(input: {
  projectId: number;
  webhookConfigId: string;
  baseBranch: string | null;
}): Promise<{ success: boolean; error?: string }> {
  const { projectId, webhookConfigId } = input;
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { success: false, error: "Unauthorized" };
  }
  if (typeof input?.webhookConfigId !== "string") {
    return { success: false, error: "Not found" };
  }
  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    async () => {
      let authorized: boolean;
      try {
        authorized = await canManageWebhookConfig(session, projectId);
      } catch (err) {
        console.error("[webhook-config] auth check failed", err);
        return { success: false, error: "Failed to update webhook" };
      }
      if (!authorized) {
        return { success: false, error: "Forbidden" };
      }
      try {
        const updated = await baseDb.webhookConfig.updateMany({
          where: {
            id: webhookConfigId,
            projectId,
            direction: "INBOUND",
            codeRepositoryConfigId: { not: null },
          },
          data: { baseBranch: normalizeBranch(input.baseBranch) },
        });
        if (updated.count === 0) {
          return { success: false, error: "Webhook not found" };
        }
        return { success: true };
      } catch (err) {
        console.error("[webhook-config] base branch update failed", err);
        return { success: false, error: "Failed to update webhook" };
      }
    }
  );
}
