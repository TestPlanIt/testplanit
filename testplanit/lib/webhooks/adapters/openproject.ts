import { createHmac, timingSafeEqual } from "node:crypto";
import type { AdapterType } from "~/zenstack/models";
import type {
  ParsedWebhookPayload,
  VerifyOptions,
  VerifyResult,
  WebhookAdapter,
} from "./types";

/**
 * Inbound webhook adapter for OpenProject.
 *
 * An OpenProject administrator adds the webhook under Administration → API
 * and webhooks. A webhook that has a signature secret signs each delivery:
 * `X-OP-Signature: sha1=<hex HMAC-SHA1 of the raw body>`. The secret is
 * optional there, so a delivery without a signature is accepted only when
 * the config allows unsigned deliveries; one that carries a signature is
 * always verified.
 *
 *   { action: "work_package:updated",
 *     work_package: { id, displayId, subject,
 *                     _links: { status: { title } },
 *                     _embedded: { status: { name } } } }
 *
 * issueKey matches OpenProjectAdapter.mapWorkPackage's `key`: the display id
 * on an instance with project-based ids (`PROJ-12`), `#<id>` otherwise. The
 * numeric id rides along as externalId, so a work package still matches after
 * its display id changes.
 */

const SIGNATURE_HEADER = "x-op-signature";
const SIGNATURE_PREFIX = "sha1=";
const HEX_40_RE = /^[0-9a-f]{40}$/;

// Sentinel id for self-test pings — real work package ids are >= 1.
const SYNTHETIC_WORK_PACKAGE_ID = 0;

interface OpenProjectWorkPackageBody {
  id?: number;
  displayId?: string | number | null;
  _links?: { status?: { title?: string | null } | null };
  _embedded?: { status?: { name?: string | null } | null };
}

interface OpenProjectWebhookBody {
  /** "<resource>:<action>", e.g. "work_package:updated". */
  action?: string;
  work_package?: OpenProjectWorkPackageBody;
}

const WORK_PACKAGE_STATUS_EVENTS = new Set([
  "openproject:work_package_created",
  "openproject:work_package_updated",
]);

function issueKeyFor(workPackage: OpenProjectWorkPackageBody): string {
  const displayId =
    workPackage.displayId != null ? String(workPackage.displayId) : "";
  return displayId !== "" && !/^\d+$/.test(displayId)
    ? displayId
    : `#${workPackage.id}`;
}

function statusOf(workPackage: OpenProjectWorkPackageBody): string | null {
  const name =
    workPackage._embedded?.status?.name ?? workPackage._links?.status?.title;
  return typeof name === "string" ? name : null;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** The delivery body, whether handed over raw or inside a parsed payload. */
function bodyOf(payload: unknown): OpenProjectWebhookBody {
  const parsed = payload as ParsedWebhookPayload | null;
  const body =
    typeof parsed?.eventType === "string" && parsed.data
      ? parsed.data
      : payload;
  return (body ?? {}) as OpenProjectWebhookBody;
}

export const openProjectAdapter: WebhookAdapter = {
  adapterType: "OPENPROJECT" satisfies AdapterType,

  verify(
    rawBody: Buffer,
    headers: Headers,
    secret: string,
    options?: VerifyOptions
  ): VerifyResult {
    const sig = headers.get(SIGNATURE_HEADER);
    if (!sig) {
      if (!options?.allowUnsigned) {
        return { valid: false, reason: "missing-signature" };
      }
    } else {
      if (!sig.startsWith(SIGNATURE_PREFIX)) {
        return { valid: false, reason: "malformed-signature" };
      }
      const provided = sig.slice(SIGNATURE_PREFIX.length).toLowerCase();
      if (!HEX_40_RE.test(provided)) {
        return { valid: false, reason: "malformed-signature" };
      }
      const expected = createHmac("sha1", secret).update(rawBody).digest("hex");
      if (!constantTimeEqualHex(provided, expected)) {
        return { valid: false, reason: "signature-mismatch" };
      }
    }

    let parsed: OpenProjectWebhookBody;
    try {
      parsed = JSON.parse(rawBody.toString("utf8")) as OpenProjectWebhookBody;
    } catch {
      return { valid: false, reason: "unparseable-body" };
    }
    if (!parsed || typeof parsed !== "object") {
      return { valid: false, reason: "missing-required-field" };
    }

    const [resource, action] = (parsed.action ?? "").split(":");
    if (!resource || !action) {
      return { valid: false, reason: "missing-required-field" };
    }
    const eventType = `openproject:${resource}_${action}`;

    if (resource !== "work_package") {
      // Project, comment, time entry and attachment events carry nothing
      // TestPlanIt tracks.
      return {
        valid: true,
        payload: {
          eventType,
          issueKey: "",
          externalStatus: "",
          synthetic: false,
          data: parsed,
        },
      };
    }

    const workPackage = parsed.work_package;
    if (typeof workPackage?.id !== "number") {
      return { valid: false, reason: "missing-required-field" };
    }
    return {
      valid: true,
      payload: {
        eventType,
        issueKey: issueKeyFor(workPackage),
        externalStatus: statusOf(workPackage) ?? "",
        synthetic: workPackage.id === SYNTHETIC_WORK_PACKAGE_ID,
        data: parsed,
      },
    };
  },

  extractLinkedIssueRef(payload) {
    const workPackage = bodyOf(payload).work_package;
    if (typeof workPackage?.id !== "number") return null;
    return {
      externalKey: issueKeyFor(workPackage),
      externalSystem: "OPENPROJECT" satisfies AdapterType,
      externalId: String(workPackage.id),
    };
  },

  extractExternalStatus(payload, eventType) {
    if (!WORK_PACKAGE_STATUS_EVENTS.has(eventType)) return null;
    const workPackage = bodyOf(payload).work_package;
    return workPackage ? statusOf(workPackage) : null;
  },
};
