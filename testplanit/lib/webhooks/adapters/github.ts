import { createHmac, timingSafeEqual } from "node:crypto";
import { githubIssueStatus } from "~/lib/integrations/githubIssueStatus";
import { repositoryIssueId } from "~/lib/integrations/repositoryIssueId";
import type { AdapterType } from "~/zenstack/models";
import type {
  ParsedWebhookPayload,
  VerifyResult,
  WebhookAdapter,
} from "./types";

const SIGNATURE_HEADER = "x-hub-signature-256";
const EVENT_HEADER = "x-github-event";
const SIGNATURE_PREFIX = "sha256=";
const HEX_64_RE = /^[0-9a-f]{64}$/;

/**
 * Synthetic binding sentinel: the self-loop server action emits this exact
 * (repository.full_name, issue.number) combination in its synthetic
 * GitHub-shaped payload. Real GitHub instances cannot legitimately produce
 * a repo with double-underscore segments AND issue.number === 0 (GitHub
 * issue numbers are positive integers ≥ 1), so the synthetic flag is
 * non-forgeable from the wire even by a caller holding a valid HMAC.
 */
const SYNTHETIC_REPO_FULL_NAME = "__synthetic__/__synthetic__";
const SYNTHETIC_ISSUE_NUMBER = 0;

interface GithubIssuesPayload {
  action?: string;
  issue?: {
    number?: number;
    state?: string;
    state_reason?: string | null;
    title?: string;
    /** Present when the comment belongs to a pull request. */
    pull_request?: unknown;
    milestone?: { number?: number } | null;
  };
  /** On `milestone` events, and on `issues` milestoned/demilestoned. */
  milestone?: { number?: number } | null;
  repository?: { full_name?: string };
}

/**
 * GitHub's `milestone` event (created, edited, opened, closed, deleted) and
 * the two `issues` actions that change a milestone's membership become a
 * `milestone_<action>` event type, the shape the receiver route dispatches
 * to milestone sync. Everything else keeps the raw header value.
 */
const MEMBERSHIP_ACTIONS = new Set(["milestoned", "demilestoned"]);

function milestoneEventType(
  headerEvent: string,
  action: string | undefined
): string | null {
  if (headerEvent === "milestone" && action) return `milestone_${action}`;
  if (headerEvent === "issues" && action && MEMBERSHIP_ACTIONS.has(action)) {
    return `milestone_${action}`;
  }
  return null;
}

/**
 * Events that carry the issue they concern. `issue_comment` is also sent for
 * pull request comments, which the status extractor leaves alone.
 */
const ISSUE_EVENTS = new Set(["issues", "issue_comment"]);

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export const githubAdapter: WebhookAdapter = {
  adapterType: "GITHUB" satisfies AdapterType,

  verify(rawBody: Buffer, headers: Headers, secret: string): VerifyResult {
    const sig = headers.get(SIGNATURE_HEADER);
    if (!sig) return { valid: false, reason: "missing-signature" };
    if (!sig.startsWith(SIGNATURE_PREFIX)) {
      return { valid: false, reason: "malformed-signature" };
    }
    const provided = sig.slice(SIGNATURE_PREFIX.length).toLowerCase();
    if (!HEX_64_RE.test(provided)) {
      return { valid: false, reason: "malformed-signature" };
    }
    const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
    if (!constantTimeEqualHex(provided, expected)) {
      return { valid: false, reason: "signature-mismatch" };
    }

    const headerEvent = headers.get(EVENT_HEADER);
    if (!headerEvent) return { valid: false, reason: "missing-required-field" };

    let parsed: GithubIssuesPayload;
    try {
      parsed = JSON.parse(rawBody.toString("utf8")) as GithubIssuesPayload;
    } catch {
      return { valid: false, reason: "unparseable-body" };
    }

    const eventType =
      milestoneEventType(headerEvent, parsed.action) ?? headerEvent;

    const repo = parsed.repository?.full_name;
    const num = parsed.issue?.number;
    const issueKey =
      typeof repo === "string" && typeof num === "number"
        ? `${repo}#${num}`
        : "";
    const externalStatus = parsed.issue
      ? (githubIssueStatus(parsed.issue) ?? "")
      : "";
    const synthetic =
      repo === SYNTHETIC_REPO_FULL_NAME && num === SYNTHETIC_ISSUE_NUMBER;

    const payload: ParsedWebhookPayload = {
      eventType,
      issueKey,
      externalStatus,
      synthetic,
      data: parsed,
    };
    return { valid: true, payload };
  },

  extractLinkedIssueRef(payload) {
    const raw = (payload as ParsedWebhookPayload).data ?? payload;
    const p = raw as GithubIssuesPayload;
    const repo = p.repository?.full_name;
    const num = p.issue?.number;
    if (typeof repo !== "string" || typeof num !== "number") return null;
    return {
      externalKey: `${repo}#${num}`,
      externalSystem: "GITHUB" satisfies AdapterType,
      externalId: repositoryIssueId(repo, num),
    };
  },

  extractExternalStatus(payload, eventType) {
    if (!ISSUE_EVENTS.has(eventType)) return null;
    const raw = (payload as ParsedWebhookPayload).data ?? payload;
    const p = raw as GithubIssuesPayload;
    if (!p.issue) return null;
    if (eventType === "issue_comment" && p.issue.pull_request) return null;
    return githubIssueStatus(p.issue);
  },

  extractMilestoneEventRef(payload, eventType) {
    if (!eventType.startsWith("milestone_")) return null;
    const raw = (payload as ParsedWebhookPayload).data ?? payload;
    const p = raw as GithubIssuesPayload;
    const repo = p.repository?.full_name;
    // `milestone` events carry the milestone at the top level; so do the
    // issues milestoned/demilestoned actions (the one added or removed).
    const number = p.milestone?.number ?? p.issue?.milestone?.number;
    if (typeof repo !== "string" || typeof number !== "number") return null;
    return {
      kind: "RELEASE",
      externalId: `${repo}#${number}`,
      externalProjectId: repo,
      merge: false,
    };
  },
};
