import type { AuditAction, ReviewEntityType } from "~/zenstack/models";
import { NextRequestHandler } from "@zenstackhq/server/next";
import { RPCApiHandler } from "@zenstackhq/server/api";
import { TransactionIsolationLevel } from "@zenstackhq/orm";
import { schema } from "~/zenstack/schema";
import { AsyncLocalStorage } from "async_hooks";
import { NextRequest, NextResponse } from "next/server";
import {
  AUTO_INJECT_USER_FIELDS,
  injectUserFields,
} from "~/lib/api/injectUserFields";
import {
  authenticateApiTokenForMethod,
  extractBearerToken,
} from "~/lib/api-token-auth";
import { getAuditContext, runWithAuditContext } from "~/lib/auditContext";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { enhanceWithAudit } from "~/lib/audit/enhanceWithAudit";
import {
  enrichFromApiAuth,
  withAuditContext,
} from "~/lib/auditContextWrappers";
import { getCurrentTenantId } from "~/lib/multiTenantDb";
import {
  getPrimaryStickyMs,
  isReplicaRoutingEnabled,
  PRIMARY_STICKY_COOKIE,
} from "~/lib/db/replicaConfig";
import { requestRoutingInit } from "~/lib/db/requestRouting";
import { runWithDbRouting } from "~/lib/db/routingContext";
import { baseDb } from "~/lib/db";
import {
  AUDITED_CONFIG_MODELS,
  AUDITED_RPC_ENTITY_ACCESSORS,
  calculateDiff,
  captureAuditEvent,
  ENTITY_NAME_FIELDS,
  resolveTestRunResultAuditScope,
  RPC_ENTITY_TYPE_MAP,
  type AuditEvent,
} from "~/lib/services/auditLog";
import {
  assertConfigurationGroupCreateAllowed,
  assertConfigurationGroupWriteAllowed,
  dissolveOrphanedGroups,
  isConfigurationGroupError,
  readConfigurationGroupCreateIntents,
  readConfigurationGroupIntent,
  readTargetRecordIds,
  resolveConfigurationGroupModel,
} from "~/lib/services/configurationGroups";
import {
  assertReviewGatePasses,
  resolveCreateStateRemap,
} from "~/lib/services/reviewGate";
import { isReviewFeatureSystemEnabled } from "~/lib/services/reviewFeatureFlag";
import {
  assertCanFlipCompletion,
  type CompletionGateDb,
  isCompletionGatedModel,
  isCompletionPermissionError,
} from "~/lib/services/completionGate";
import {
  assertResultEditWindowOpen,
  isEditWindowExpiredError,
} from "~/lib/services/editWindow";
import { requestHardDeletesIssue } from "~/lib/services/issueHardDeleteGuard";
import { hasMissingRequiredResultField } from "~/lib/services/resultGuards";
import { softDeleteUnexecutedRunCasesForDraftRevert } from "~/lib/services/runCaseEligibility";
import {
  isAlreadyPendingError,
  isReviewGateError,
  ReviewGateError,
} from "~/lib/utils/errors";
import {
  emitCaseCreated,
  emitCaseDeleted,
  emitCaseFieldValueChanged,
  emitCaseUpdated,
} from "~/lib/webhooks/event-emitters/caseEvents";
import {
  emitIssueCreated,
  emitIssueDeleted,
  emitIssueUpdated,
} from "~/lib/webhooks/event-emitters/issueEvents";
import {
  emitSessionCreated,
  emitSessionResultAdded,
  emitSessionUpdateEvents,
} from "~/lib/webhooks/event-emitters/sessionEvents";
import {
  emitTestRunCreated,
  emitTestRunResultAdded,
  emitTestRunUpdateEvents,
} from "~/lib/webhooks/event-emitters/testRunEvents";
import { getServerAuthSession } from "~/server/auth";
import { normalizeSamlCert } from "~/server/saml-cert";
import { syncIssueToElasticsearch } from "~/services/issueSearch";
import { syncMilestoneToElasticsearch } from "~/services/milestoneSearch";
import { syncProjectToElasticsearch } from "~/services/projectSearch";
import { syncRepositoryCaseToElasticsearch } from "~/services/repositoryCaseSync";
import { syncSessionToElasticsearch } from "~/services/sessionSearch";
import { syncSharedStepToElasticsearch } from "~/services/sharedStepSearch";
import { syncTestRunToElasticsearch } from "~/services/testRunSearch";
import { findBlockingPrerequisites } from "~/lib/services/dependencyGate";
import { COOKIE_PATH } from "~/lib/basePath";

// Use AsyncLocalStorage for request-scoped API token auth (thread-safe)
type ApiAuthContext = { userId: string; email?: string; name?: string } | null;
const apiAuthStorage = new AsyncLocalStorage<ApiAuthContext>();

// Helper to get current API auth from AsyncLocalStorage
function getCurrentApiAuth(): ApiAuthContext {
  return apiAuthStorage.getStore() ?? null;
}

const WEBHOOK_EMIT_MODELS = new Set([
  "testRuns",
  "sessions",
  "issue",
  "repositoryCases",
  "caseFieldValues",
  "testRunResults",
  "sessionResults",
]);

/**
 * The workflow state a write moves an entity to, whether it sets the `stateId`
 * scalar (the web UI) or connects the `state` relation (API clients such as
 * the MCP server). Reading only the scalar let the relation form skip the
 * review gate.
 */
function targetStateIdOf(payload: any): unknown {
  if (payload?.stateId !== undefined) return payload.stateId;
  return payload?.state?.connect?.id;
}

// Models whose `stateId` updates are gated by Review & Approval (Plan 01-04).
// When `parsedPath.operation === "update"` AND `requestBody.data.stateId` is
// present for one of these models, the auto-API handler calls
// `assertReviewGatePasses` before invoking the underlying ZenStack handler.
const REVIEW_GATED_MODELS: Record<string, ReviewEntityType> = {
  repositoryCases: "CASE",
  testRuns: "RUN",
  sessions: "SESSION",
};

// Scope each gated model maps to for create-time `resolveCreateStateRemap`
// lookups. Mirrors `REVIEW_GATED_MODELS` but in the WorkflowScope dimension
// so the remap can find the right pool of workflows.
const GATED_MODEL_SCOPE: Record<string, "CASES" | "RUNS" | "SESSIONS"> = {
  repositoryCases: "CASES",
  testRuns: "RUNS",
  sessions: "SESSIONS",
};

function extractEntityIdFromBody(
  body: any,
  operation?: string
): number | string | null {
  if (!body) return null;
  // ZenStack RPC operation shapes:
  //   update / delete:  { where: { id }, data?: { ... } }
  //   upsert:           { where: { id }, create: { ... }, update: { ... } }
  //   updateMany / deleteMany:
  //                     { where: { id: ... }, data?: { ... } } — `where.id`
  //                     may be a value or a Prisma filter (e.g. { in: [...] }).
  //                     We accept the scalar case (single id) and return null
  //                     otherwise so the caller treats the request as un-keyed.
  //   create:           { data: { id?, ... } } — server-generated in practice.
  //
  // CR-03: precedence used to be `body.data.where.id ?? body.where.id
  // ?? body.data.id`, which falls through to the right field for `update`
  // payloads by accident. Make the source explicit per operation so future
  // refactors don't silently regress.
  let candidate: unknown = null;
  switch (operation) {
    case "update":
    case "delete":
    case "upsert":
      candidate = body?.where?.id ?? null;
      break;
    case "updateMany":
    case "deleteMany": {
      // updateMany's `where` may carry a Prisma filter; only accept a
      // scalar id (single-row update) to keep the gate's polymorphic
      // (entityType, entityId) shape well-defined.
      const w = body?.where?.id;
      candidate = typeof w === "number" || typeof w === "string" ? w : null;
      break;
    }
    case "create":
      candidate = body?.data?.id ?? null;
      break;
    default:
      // Back-compat fallback when the caller doesn't know the operation
      // (e.g. webhook pre-snapshot path before this signature change).
      // Probe the same locations the old `??` chain did, in order.
      candidate =
        body?.where?.id ?? body?.data?.where?.id ?? body?.data?.id ?? null;
  }
  if (typeof candidate === "number" || typeof candidate === "string") {
    return candidate;
  }
  return null;
}

// Entity types we want to audit. Two sources, both keyed by real Prisma client
// field (camelCase model name):
//   - AUDITED_RPC_ENTITY_ACCESSORS: project/app + access entities (incl. the
//     ReviewRequest cancel path, promoted to REVIEW_CANCELLED below).
//   - AUDITED_CONFIG_MODELS: admin-config catalog + access models, audited
//     canonically here on the RPC path (the dominant admin mutation path).
// For both, the lib/baseDb.ts `$extends` hooks cover non-RPC paths (workers,
// custom routes, direct baseDb) and are suppressed on this path via
// suppressEntityAudit to avoid a double, partial (`select:{id:true}`-shaped)
// generic row. Both lists live in auditLog.ts and are guarded against the
// datamodel so a singular/plural accessor typo can't silently disable audit.
const AUDITED_ENTITIES = new Set([
  ...AUDITED_RPC_ENTITY_ACCESSORS,
  ...AUDITED_CONFIG_MODELS.map((c) => c.accessor),
]);

// Derived from AUDITED_CONFIG_MODELS so the shim's entity-type and display-name
// lookups stay in sync with the single source of truth in auditLog.ts.
const CONFIG_ENTITY_TYPE_BY_ACCESSOR: Record<string, string> =
  Object.fromEntries(
    AUDITED_CONFIG_MODELS.map((c) => [c.accessor, c.entityType])
  );
const CONFIG_NAME_FIELD_BY_ACCESSOR: Record<string, string | string[]> =
  Object.fromEntries(
    AUDITED_CONFIG_MODELS.flatMap((c) => {
      const field = ENTITY_NAME_FIELDS[c.entityType];
      return field ? [[c.accessor, field] as const] : [];
    })
  );

// Map ZenStack operations to audit actions
function getAuditAction(operation: string): AuditAction | null {
  switch (operation) {
    case "create":
      return "CREATE";
    case "createMany":
      return "BULK_CREATE";
    case "update":
      return "UPDATE";
    case "updateMany":
      return "BULK_UPDATE";
    case "delete":
      return "DELETE";
    case "deleteMany":
      return "BULK_DELETE";
    case "upsert":
      return "UPDATE"; // Could be CREATE, but we'll use UPDATE as default
    default:
      return null;
  }
}

// Extract entity name from result
function extractEntityName(
  entityType: string,
  result: any
): string | undefined {
  if (!result) return undefined;

  const nameFields: Record<string, string | string[]> = {
    repositoryCases: "name",
    testRuns: "name",
    sessions: "name",
    projects: "name",
    milestones: "name",
    sharedStepGroup: "name",
    issue: "title",
    user: "email",
    ssoProvider: "name",
    allowedEmailDomain: "domain",
    appConfig: "key",
    apiToken: "name",
    passkey: "name",
    ...CONFIG_NAME_FIELD_BY_ACCESSOR,
  };

  const field = nameFields[entityType];
  if (!field) return undefined;

  if (Array.isArray(field)) {
    return field
      .map((f) => result[f])
      .filter(Boolean)
      .join(":");
  }

  // Support dot-notation for nested relation fields (e.g. "llmIntegration.name")
  if (typeof field === "string" && field.includes(".")) {
    const [rel, nestedField] = field.split(".", 2);
    const nested = result[rel];
    if (nested && typeof nested === "object") {
      const nestedValue = (nested as Record<string, unknown>)[nestedField];
      return nestedValue != null ? String(nestedValue) : undefined;
    }
    return undefined;
  }

  const value = result[field];

  // WR-08: ApiToken.name is nullable in the schema. When a token row is
  // saved without a name, audit rows would otherwise record entityName as
  // undefined and become harder to triage. Prefer name -> tokenPrefix ->
  // sentinel so the audit row always carries some human-readable signal.
  if (entityType === "apiToken" && (value === null || value === undefined)) {
    return result.tokenPrefix ?? "(unnamed token)";
  }

  return value;
}

async function getDb() {
  const session = await getServerAuthSession();
  let userId = session?.user?.id;
  let userEmail = session?.user?.email ?? undefined;
  let userName = session?.user?.name ?? undefined;

  // If no session, check for API token auth result stored in AsyncLocalStorage
  const currentApiAuth = getCurrentApiAuth();
  if (!userId && currentApiAuth) {
    userId = currentApiAuth.userId;
    userEmail = currentApiAuth.email;
    userName = currentApiAuth.name;
  }

  if (userId) {
    enrichFromApiAuth({
      userId: userId,
      userEmail: userEmail,
      userName: userName,
    });
  }

  let user;
  if (userId) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        user = await baseDb.user.findUnique({
          where: { id: userId },
          select: {
            id: true,
            name: true,
            email: true,
            access: true,
            roleId: true, // Required by ZenStack authSelector
            isActive: true,
            isDeleted: true,
            role: {
              select: {
                id: true,
                name: true, // referenced by auth().role.name in the policies
                rolePermissions: true,
              },
            },
            groups: {
              include: {
                group: true,
              },
            },
          },
        });
        break;
      } catch (err) {
        if (attempt < 2) {
          await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
        } else {
          console.error("[getDb] user lookup failed after 3 attempts:", err);
        }
      }
    }
  }

  // enhanceWithAudit wraps writes in a GUC-carrying transaction so trigger CDC
  // records the actor (plain enhance() bypasses the lib/baseDb $extends hook).
  return await enhanceWithAudit(user ?? undefined);
}

const baseHandler = NextRequestHandler({
  getClient: getDb,
  useAppDir: true,
  apiHandler: new RPCApiHandler({ schema }),
});

// Parse ZenStack path to extract model and operation
function parseZenStackPath(
  path: string[]
): { model: string; operation: string } | null {
  // ZenStack paths are like: /api/model/{model}/{operation}
  // e.g., ["repositoryCases", "create"] or ["repositoryCases", "findMany"]
  if (path.length >= 2) {
    // The handler accepts a capitalised model segment and lower-cases its
    // first letter, so everything keyed on the model here reads it the same
    // way.
    const model = path[0].charAt(0).toLowerCase() + path[0].slice(1);
    return { model, operation: path[1] };
  }
  return null;
}

// The RPC operation shapes that carry a SamlConfiguration write payload:
//   create / update / updateMany: body.data (object)
//   createMany:                   body.data (array of objects)
//   upsert:                       body.create and body.update (objects)
function collectSamlCertTargets(operation: string, body: any): any[] {
  if (!body) return [];
  if (operation === "upsert") {
    return [body.create, body.update].filter(Boolean);
  }
  const data = body.data;
  if (Array.isArray(data)) return data.filter(Boolean);
  return data ? [data] : [];
}

// Normalize the IdP signing certificate on every SamlConfiguration write.
// Returns a new request body with canonical-PEM cert(s), or null when there's
// no cert string to touch (so the caller skips rebuilding the request).
function normalizeSamlConfigCertBody(operation: string, body: any): any | null {
  const hasCert = collectSamlCertTargets(operation, body).some(
    (target) => typeof target?.cert === "string" && target.cert.length > 0
  );
  if (!hasCert) return null;

  const next = JSON.parse(JSON.stringify(body));
  for (const target of collectSamlCertTargets(operation, next)) {
    if (typeof target?.cert === "string" && target.cert.length > 0) {
      target.cert = normalizeSamlCert(target.cert);
    }
  }
  return next;
}

// DB read/write-routing wrapper. Establishes a per-request routing frame so
// that — when read replicas are configured — reads auto-pin to the primary
// after this request's first write (read-your-own-writes for the route's own
// post-write ES/webhook/audit reads), and a browser carrying the short-lived
// stickiness cookie has ALL its reads pinned to the primary for the cookie's
// window (cross-request read-your-own-writes after a mutation). No-op when
// replicas aren't configured.
async function innerHandler(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  // Only pure-read (GET/HEAD) requests from a browser offload to replicas.
  // Mutations run entirely on the primary so their before-snapshots, the
  // write, and the post-write ES/webhook/audit reads are all consistent, and
  // so does anything sent with a Bearer token (see requestRoutingInit).
  if (!isReplicaRoutingEnabled()) return handleRequest(req, context);
  return runWithDbRouting(
    () => handleRequest(req, context),
    requestRoutingInit(req)
  );
}

// Inner handler. Exports below wrap this with `withAuditContext` per HTTP
// verb so each export carries its own ALS frame for audit correlation (D-01).
async function handleRequest(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  // Check for API token authentication if no session
  const session = await getServerAuthSession();
  let apiAuthContext: ApiAuthContext = null;

  if (!session?.user) {
    // Check if there's a Bearer token
    const token = extractBearerToken(req);
    if (token) {
      const apiAuth = await authenticateApiTokenForMethod(req);
      if (!apiAuth.authenticated) {
        // READ_ONLY_TOKEN is a permissions failure (token is valid; the
        // operation is forbidden), not an authentication failure — map to 403.
        const status = apiAuth.errorCode === "READ_ONLY_TOKEN" ? 403 : 401;
        return NextResponse.json(
          { error: apiAuth.error, code: apiAuth.errorCode },
          { status }
        );
      }
      // Build auth context for AsyncLocalStorage
      apiAuthContext = {
        userId: apiAuth.userId!,
        email: apiAuth.userEmail,
        name: apiAuth.userName,
      };
    }
  }

  // Run the handler logic within AsyncLocalStorage context for thread-safe API auth
  return apiAuthStorage.run(apiAuthContext, async () => {
    const params = await context.params;
    const parsedPath = parseZenStackPath(params.path);
    const isMutation = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method);

    // Get the authenticated user ID (from session or API token)
    const authenticatedUserId = session?.user?.id ?? apiAuthContext?.userId;
    // ...and their display name + email, so the audit frame carries the actor's
    // identity (snapshotted at write time) for paths that build the GUC from the
    // frame rather than an explicit user object.
    const authenticatedUserName =
      session?.user?.name ?? apiAuthContext?.name ?? undefined;
    const authenticatedUserEmail =
      session?.user?.email ?? apiAuthContext?.email ?? undefined;

    // The actor's `User.access`, for the guards below that grant system
    // admins a bypass — the review gate (create remap + transition) and the
    // result edit window. Browser requests read it straight off the session;
    // API-token requests fall back to a DB lookup, since a token carries a
    // userId but no access level. Memoized so a request pays for at most one
    // lookup however many guards ask.
    let actorAccessPromise: Promise<string | null | undefined> | undefined;
    const getActorAccess = (): Promise<string | null | undefined> => {
      if (session?.user?.access) return Promise.resolve(session.user.access);
      if (!authenticatedUserId) return Promise.resolve(undefined);
      actorAccessPromise ??= baseDb.user
        .findUnique({
          where: { id: authenticatedUserId },
          select: { access: true },
        })
        .then((actor) => actor?.access);
      return actorAccessPromise;
    };

    // Whether the caller can read a row through their own client. Every write
    // rule implies that much, so the access rules go on to refuse a caller
    // who cannot. The checks below that run ahead of those rules use this so
    // they neither name rows to such a caller nor spend an approval on one.
    let callerDb: Awaited<ReturnType<typeof getDb>> | undefined;
    const callerCanRead = async (
      model: string,
      id: number
    ): Promise<boolean> => {
      if (!authenticatedUserId) return false;
      callerDb ??= await getDb();
      const row = await (callerDb as any)[model].findFirst({
        where: { id },
        select: { id: true },
      });
      return row !== null;
    };

    // Clone the request body for audit logging and potential modification
    let requestBody: any = null;
    let modifiedReq = req;

    if (isMutation && parsedPath) {
      try {
        const clonedReq = req.clone();
        const text = await clonedReq.text();
        if (text) {
          requestBody = JSON.parse(text);

          // Check if we need to inject user fields for this model/operation
          const needsUserInjection =
            authenticatedUserId &&
            AUTO_INJECT_USER_FIELDS[parsedPath.model] &&
            ["create", "upsert"].includes(parsedPath.operation);

          if (needsUserInjection) {
            const modifiedBody = injectUserFields(
              parsedPath.model,
              parsedPath.operation,
              requestBody,
              authenticatedUserId
            );

            // Create a new request with the modified body
            modifiedReq = new NextRequest(req.url, {
              method: req.method,
              headers: req.headers,
              body: JSON.stringify(modifiedBody),
            });

            // Update requestBody for audit logging
            requestBody = modifiedBody;
          }
        }
      } catch {
        // Ignore body parsing errors
      }
    }

    // ZenStack RPC carries the mutation `where` differently per verb: `update`
    // sends `{ where, data }` in the body, but `delete` sends its `where` in the
    // `?q=` query param with no body at all. Resolve a single `where` from
    // whichever transport carried it so audit before-snapshots (and the update
    // after-read) work for hard-deletes too — not just the soft-delete UPDATE.
    let resolvedWhere: any = requestBody?.where ?? null;
    if (!resolvedWhere && isMutation && parsedPath) {
      try {
        const q = new URL(req.url).searchParams.get("q");
        if (q) {
          const parsedQ = JSON.parse(q);
          if (parsedQ?.where) {
            resolvedWhere = parsedQ.where;
          }
        }
      } catch {
        // Ignore missing URL / malformed q param
      }
    }

    // Issue hard-delete guard. `Issue` is `@@allow('all', ADMIN)`, so this
    // route's RPCApiHandler will happily dispatch `issue.delete` — a real SQL
    // DELETE, and with `Issue.parent`'s `onDelete: Cascade` it takes the whole
    // requirement subtree beneath the row with it. Issues are always
    // soft-deleted (`isDeleted: true`); nothing in the product hard-deletes
    // one. Refused before the review/config gates because a delete that can
    // never proceed should not pay for their lookups, and refused for every
    // shape that reaches the same ORM call — the per-model path, the
    // `$transaction` route, and nested relation deletes under another model's
    // write. See lib/services/issueHardDeleteGuard.ts; the schema `@@deny` is
    // the authoritative layer, this is the chokepoint half of it.
    if (
      isMutation &&
      parsedPath &&
      requestHardDeletesIssue({
        model: parsedPath.model,
        operation: parsedPath.operation,
        requestBody,
      })
    ) {
      return NextResponse.json(
        { error: { code: "ISSUE_HARD_DELETE_FORBIDDEN" } },
        { status: 403 }
      );
    }

    // Normalize the IdP signing certificate on SamlConfiguration writes.
    // Admins paste certs through the generic SSO config form, where a
    // copy/paste or JSON round-trip can collapse the PEM newlines to spaces —
    // leaving a value node-saml later rejects as "not in PEM format or in
    // base64 format". This chokepoint re-emits canonical PEM before the row is
    // persisted (defense in depth alongside the normalize-on-use path in
    // createSAMLClient). The model route is the universal mutation seam for
    // SamlConfiguration (the admin UI writes via the generated RPC hooks), and
    // the lib/baseDb.ts $extends middleware is bypassed by ZenStack's enhance()
    // on this path — same reason the ES-sync shims below live here — so the
    // guard belongs here rather than in a Prisma extension.
    if (
      isMutation &&
      parsedPath &&
      parsedPath.model === "samlConfiguration" &&
      ["create", "createMany", "update", "updateMany", "upsert"].includes(
        parsedPath.operation
      )
    ) {
      const normalizedBody = normalizeSamlConfigCertBody(
        parsedPath.operation,
        requestBody
      );
      if (normalizedBody) {
        requestBody = normalizedBody;
        modifiedReq = new NextRequest(req.url, {
          method: req.method,
          headers: req.headers,
          body: JSON.stringify(normalizedBody),
        });
      }
    }

    // Review & Approval create-time remap. For creates on the three gated
    // models (RepositoryCases / TestRuns / Sessions), rewrite a gated/past-
    // gate stateId to the project default state BEFORE the request reaches
    // ZenStack. The schema `@@deny('create', state.requiresReview && ...)`
    // does not navigate the `state` relation reliably on connect-style
    // inputs in ZenStack 2.x, so we enforce strict-transitive create
    // semantics here. Behavior matches `resolveCreateStateRemap` consumers
    // in the worker/import paths: when gating is active and the candidate
    // is at-or-beyond a gate, the create silently lands in the default
    // state. When gating is off (system flag, project flag, or no gated
    // state in scope) — or the actor is a system admin — the helper returns
    // the candidate unchanged.
    if (
      isMutation &&
      parsedPath &&
      parsedPath.operation === "create" &&
      GATED_MODEL_SCOPE[parsedPath.model] !== undefined
    ) {
      const scope = GATED_MODEL_SCOPE[parsedPath.model];
      const data = requestBody?.data;
      const candidateStateId =
        typeof data?.stateId === "number"
          ? data.stateId
          : typeof data?.state?.connect?.id === "number"
            ? data.state.connect.id
            : null;
      const projectId =
        typeof data?.projectId === "number"
          ? data.projectId
          : typeof data?.project?.connect?.id === "number"
            ? data.project.connect.id
            : null;
      if (
        candidateStateId !== null &&
        projectId !== null &&
        scope !== undefined
      ) {
        const remapped = await resolveCreateStateRemap(
          baseDb,
          projectId,
          scope,
          candidateStateId,
          await getActorAccess()
        );
        if (
          typeof remapped === "number" &&
          remapped !== candidateStateId &&
          requestBody?.data
        ) {
          if (typeof data.stateId === "number") {
            requestBody.data.stateId = remapped;
          }
          if (typeof data.state?.connect?.id === "number") {
            requestBody.data.state.connect.id = remapped;
          }
          // The handler reads the request, not requestBody, so send it the
          // remapped body.
          modifiedReq = new NextRequest(req.url, {
            method: req.method,
            headers: req.headers,
            body: JSON.stringify(requestBody),
          });
        }
      }
    }

    // Review & Approval preflight. For state-changing mutations on
    // RepositoryCases / TestRuns / Sessions, call `assertReviewGatePasses`
    // BEFORE the request reaches `baseHandler`. The
    // schema `@@deny('update', future().state.requiresReview)` rule from
    // Plan 01 is the schema-layer backstop; the app preflight is the
    // friendly-error path that produces a structured 403 with the typed code.
    //
    // CR-03: the gate now covers `update`, `upsert`, and `updateMany` payloads
    // that carry a `stateId`. Previously only `update` was checked, so a
    // caller could route a state flip through `upsert` (data lands in
    // `body.update.stateId`) or `updateMany` and bypass the friendly-error
    // path — the schema @@deny still caught it, but the user got a generic
    // policy-denied response instead of the typed REVIEW_REQUIRED envelope.
    if (isMutation && parsedPath) {
      const gatedEntityType = REVIEW_GATED_MODELS[parsedPath.model];
      // For each operation, locate the stateId field per the ZenStack RPC
      // body shape:
      //   update / updateMany: body.data.stateId
      //   upsert:              body.update.stateId (the update-branch payload;
      //                        upsert.create.stateId is a fresh row and is
      //                        gated at row-creation time by FK + workflow
      //                        rules, not by the review gate which targets
      //                        transitions of existing entities)
      const stateIdFromPayload =
        gatedEntityType !== undefined
          ? parsedPath.operation === "update" ||
            parsedPath.operation === "updateMany"
            ? targetStateIdOf(requestBody?.data)
            : parsedPath.operation === "upsert"
              ? targetStateIdOf(requestBody?.update)
              : undefined
          : undefined;
      const isGatedUpdate =
        gatedEntityType !== undefined && stateIdFromPayload !== undefined;

      if (isGatedUpdate) {
        const rawEntityId = extractEntityIdFromBody(
          requestBody,
          parsedPath.operation
        );
        const entityIdNum =
          typeof rawEntityId === "number"
            ? rawEntityId
            : typeof rawEntityId === "string" && rawEntityId !== ""
              ? Number(rawEntityId)
              : NaN;
        // CR-03: guard the stateId coercion the same way entityIdNum is
        // guarded a few lines up — accept number/numeric-string only, NaN
        // anything else. Today stateId is always a numeric primary key, but
        // any future nullable-stateId payload (e.g. clearing the field) would
        // otherwise pass NaN into `assertReviewGatePasses`.
        const rawStateId = stateIdFromPayload;
        const toStateIdNum =
          typeof rawStateId === "number"
            ? rawStateId
            : typeof rawStateId === "string" && rawStateId !== ""
              ? Number(rawStateId)
              : NaN;

        // An anonymous caller is left to the access rules, which refuse it.
        if (
          Number.isFinite(entityIdNum) &&
          Number.isFinite(toStateIdNum) &&
          authenticatedUserId
        ) {
          // Resolved outside the Serializable transaction below: it is an
          // actor lookup, not part of the gate read that has to stay
          // conflict-serializable with a concurrent decide/consume.
          const actorAccess = await getActorAccess();
          // Likewise resolved out here, and only where a gate can apply at
          // all: a system admin, or an instance with the review feature off,
          // never reaches the stamp. Left unresolved it counts as unreadable.
          const callerReadsEntity =
            actorAccess !== "ADMIN" &&
            (await isReviewFeatureSystemEnabled(baseDb)) &&
            (await callerCanRead(parsedPath.model, entityIdNum));
          try {
            // CR-04: the auto-API path cannot share a transaction with
            // ZenStack's internal handler (baseHandler manages its own
            // connection + tx), so it cannot honor the contract that the
            // sibling chokepoint helpers do — namely "gate-read and
            // entity-update commit together, then stamp consumedAt
            // afterward". The previous Serializable wrapper around the
            // read-only gate provided no atomicity with the later
            // baseHandler write: the tx committed immediately after the
            // read, and a concurrent decide/cancel/consume could slip
            // between commit-of-gate-tx and start-of-entity-tx. Serializable
            // also only conflicts with other Serializable transactions, and
            // the decide path runs at default isolation.
            //
            // The right move is to make the gate write-locked: stamp
            // `consumedAt` atomically inside the same tx that did the gate
            // read, BEFORE handing off to ZenStack. Concurrent callers race
            // on `updateMany({ where: { id, consumedAt: null } })` — exactly
            // one wins, the rest get count=0 and surface as REVIEW_REQUIRED.
            // This preserves the one-shot invariant from Phase 1 D-05.
            //
            // Tradeoff documented: a downstream ZenStack failure (FK
            // violation, policy denial, etc.) leaves an orphan
            // `consumedAt`-stamped row. The user retries by requesting a
            // fresh review (the prior request is "consumed but no entity
            // change shipped" — not the same shape as a clean approval,
            // but cleaner than a double-consume). The bulk-edit /
            // submit-result / milestone paths can hold a single tx across
            // gate + entity update + consume and don't pay this cost; the
            // auto-API path explicitly accepts it.
            await auditedTransaction(
              async (tx) => {
                const gateResult = await assertReviewGatePasses(
                  tx,
                  gatedEntityType,
                  entityIdNum,
                  toStateIdNum,
                  actorAccess
                );
                if (gateResult) {
                  // An approval is spent only on a caller who can read the
                  // entity. One who cannot is answered as if there were no
                  // approval: the access rules would refuse the write, and
                  // the approval would be gone.
                  if (!callerReadsEntity) {
                    throw new ReviewGateError(
                      "REVIEW_REQUIRED",
                      gatedEntityType,
                      entityIdNum,
                      toStateIdNum
                    );
                  }
                  // Strict transitive gates: a single transition can cross
                  // multiple gates (e.g. target 6 with gates at 4 and 5).
                  // Stamp every approval the gate matched in one updateMany
                  // so an interleaved transaction can't slip in and consume
                  // a stale approval the second loop iteration would expect.
                  // If `count` < expected, another caller raced us — surface
                  // REVIEW_REQUIRED so the client sees the typed envelope.
                  const stamp = await tx.reviewRequest.updateMany({
                    where: {
                      id: { in: gateResult.approvedRequestIds },
                      consumedAt: null,
                    },
                    data: { consumedAt: new Date() },
                  });
                  if (stamp.count !== gateResult.approvedRequestIds.length) {
                    throw new ReviewGateError(
                      "REVIEW_REQUIRED",
                      gatedEntityType,
                      entityIdNum,
                      toStateIdNum
                    );
                  }
                }
              },
              { isolationLevel: TransactionIsolationLevel.Serializable }
            );
          } catch (err) {
            if (isReviewGateError(err)) {
              return NextResponse.json(
                {
                  error: {
                    code: err.code,
                    entityType: err.entityType,
                    entityId: err.entityId,
                    toStateId: err.toStateId,
                  },
                },
                { status: 403 }
              );
            }
            if (isAlreadyPendingError(err)) {
              return NextResponse.json(
                { error: { code: "PENDING_REVIEW_EXISTS" } },
                { status: 409 }
              );
            }
            throw err;
          }
        }
      }
    }

    // Edit-window guard. Enforce the admin-configured `edit_results_duration`
    // server-side for in-place result edits (and soft-deletes, which arrive as
    // an `isDeleted` update). System admins always pass; for everyone else the
    // edit is rejected once the window has elapsed since the result was
    // recorded. The client (TestResultHistory) hides the Edit button on the
    // same rule, but this chokepoint makes it structural so a direct model-
    // route call cannot bypass it.
    if (
      isMutation &&
      parsedPath &&
      parsedPath.model === "testRunResults" &&
      ["update", "delete"].includes(parsedPath.operation)
    ) {
      const rawResultId = extractEntityIdFromBody(
        requestBody,
        parsedPath.operation
      );
      const resultId =
        typeof rawResultId === "number"
          ? rawResultId
          : typeof rawResultId === "string" && rawResultId !== ""
            ? Number(rawResultId)
            : NaN;
      if (Number.isFinite(resultId) && authenticatedUserId) {
        const actorAccess = await getActorAccess();
        try {
          await assertResultEditWindowOpen(baseDb, resultId, actorAccess);
        } catch (err) {
          if (isEditWindowExpiredError(err)) {
            return NextResponse.json(
              { error: { code: "EDIT_WINDOW_EXPIRED" } },
              { status: 403 }
            );
          }
          throw err;
        }
      }
    }

    // Configuration-group membership guard (TestRuns + Sessions).
    // `configurationGroupId` links runs/sessions that cover the same logical
    // work across different configurations. Membership is editable after the
    // fact, and the generic RPC route is the write path — so the invariants
    // live here rather than in whichever modal happens to call them:
    //   - the field only ever holds a uuid or null;
    //   - a non-null assignment must be addressable to specific record ids;
    //   - every member of a group shares one projectId.
    // Covered on update / updateMany / upsert. The sibling CR-03 review gate
    // above shipped as update-only and had to be widened for exactly this
    // reason; this gate starts wide.
    //
    // The same block captures the PRE-mutation group ids of the rows being
    // touched so the post-mutation hook (below the ES-sync shims) can apply
    // AUTO-DISSOLVE to any group that just dropped to a single member — a lone
    // member still renders as "multi-configuration" at five badge sites.
    // Payloads that neither assign `configurationGroupId` nor remove the row
    // short-circuit in `readConfigurationGroupIntent` and pay no query cost.
    const configGroupModel =
      isMutation && parsedPath && authenticatedUserId
        ? resolveConfigurationGroupModel(parsedPath.model)
        : null;
    let configGroupVacated: string[] = [];
    if (configGroupModel && parsedPath) {
      // Creates mint membership too (the create modals stamp one fresh uuid
      // across a multi-configuration batch). A fresh group has no members, so
      // the modals always pass; a create that reaches for an EXISTING group in
      // another project is rejected on the same rule as a join.
      const createIntents = readConfigurationGroupCreateIntents(
        parsedPath.operation,
        requestBody
      );
      if (createIntents) {
        try {
          await assertConfigurationGroupCreateAllowed(
            baseDb,
            configGroupModel,
            createIntents
          );
        } catch (err) {
          if (isConfigurationGroupError(err)) {
            return NextResponse.json(
              { error: { code: err.code, message: err.message } },
              { status: 400 }
            );
          }
          throw err;
        }
      }

      const intent = readConfigurationGroupIntent(
        parsedPath.operation,
        requestBody
      );
      if (intent) {
        const recordIds = readTargetRecordIds(
          parsedPath.operation,
          requestBody
        );
        if (intent.touchesGroup) {
          try {
            await assertConfigurationGroupWriteAllowed(
              baseDb,
              configGroupModel,
              { recordIds, groupId: intent.groupId }
            );
          } catch (err) {
            if (isConfigurationGroupError(err)) {
              return NextResponse.json(
                { error: { code: err.code, message: err.message } },
                { status: 400 }
              );
            }
            throw err;
          }
        }
        if (recordIds && recordIds.length > 0) {
          try {
            const priorRows = await (baseDb as any)[configGroupModel].findMany({
              where: { id: { in: recordIds } },
              select: { configurationGroupId: true },
            });
            configGroupVacated = (priorRows ?? [])
              .map(
                (row: { configurationGroupId: string | null }) =>
                  row?.configurationGroupId ?? null
              )
              .filter((g: string | null): g is string => !!g);
          } catch (e) {
            console.error(
              "[ConfigurationGroups] Failed to capture pre-mutation group ids:",
              e
            );
          }
        }
      }
    }

    // Dependency-gate parity for direct `testRunResults` writes (the public
    // API client records results this way, bypassing submit-result). The gate
    // proper runs inside the submit-result transaction; this route cannot
    // share a transaction with ZenStack's handler, so here it is a read-only
    // preflight with the same structured answer. Covers create, createMany
    // and upsert; a nested create through another model, raw SQL, or any
    // other writer is caught by the tpl_dependency_gate_guard trigger
    // (scripts/apply-triggers.ts), which is the authoritative backstop.
    if (
      isMutation &&
      parsedPath &&
      authenticatedUserId &&
      parsedPath.model === "testRunResults" &&
      ["create", "createMany", "upsert"].includes(parsedPath.operation)
    ) {
      const body = requestBody as {
        data?: unknown;
        create?: Record<string, unknown>;
      } | null;
      const payloads: Array<Record<string, unknown>> =
        parsedPath.operation === "upsert"
          ? body?.create
            ? [body.create]
            : []
          : Array.isArray(body?.data)
            ? (body.data as Array<Record<string, unknown>>)
            : body?.data && typeof body.data === "object"
              ? [body.data as Record<string, unknown>]
              : [];
      const runCaseIds = new Set<number>();
      for (const data of payloads) {
        const rawRunCaseId =
          (data.testRunCaseId as number | string | undefined) ??
          (
            data.testRunCase as
              { connect?: { id?: number | string } } | undefined
          )?.connect?.id;
        const runCaseId =
          typeof rawRunCaseId === "number"
            ? rawRunCaseId
            : typeof rawRunCaseId === "string" && rawRunCaseId !== ""
              ? Number(rawRunCaseId)
              : NaN;
        if (Number.isFinite(runCaseId)) runCaseIds.add(runCaseId);
      }
      for (const runCaseId of runCaseIds) {
        // The answer names the prerequisite cases.
        if (!(await callerCanRead("testRunCases", runCaseId))) continue;
        const runCase = await baseDb.testRunCases.findUnique({
          where: { id: runCaseId },
          select: {
            testRunId: true,
            repositoryCaseId: true,
            testRun: {
              select: {
                project: { select: { enforceCaseDependencies: true } },
              },
            },
          },
        });
        if (!runCase?.testRun.project.enforceCaseDependencies) continue;
        const blockedBy = await findBlockingPrerequisites(baseDb, {
          testRunId: runCase.testRunId,
          repositoryCaseId: runCase.repositoryCaseId,
        });
        if (blockedBy.length > 0) {
          return NextResponse.json(
            {
              error: {
                code: "DEPENDENCIES_NOT_PASSED",
                message:
                  "This test case is blocked until its prerequisites in this run have passed",
                blockedBy,
              },
            },
            { status: 409 }
          );
        }
      }
    }

    // Session subject for the audit GUC (applied to this request's runWithAuditContext frame below)
    // so a session result and its nested result-field values record the session's name and project
    // at write time — session results go through this generic route, not a bespoke endpoint, so
    // without this they would materialize with a blank entity name.
    let sessionResultSubjectName: string | undefined;
    let sessionResultSubjectProjectId: number | undefined;

    // Required-result-field guard for SessionResults.create. The model handler
    // is the universal chokepoint — `lib/baseDb.ts`'s `$extends` middleware is
    // bypassed by ZenStack's `enhance()` (see the repositoryCases ES-sync shim
    // above), so a Prisma-extension hook would silently miss raw POSTs landing
    // here. Reading the supplied `resultFieldValues.create[]` from the
    // request body lets the same `hasMissingRequiredResultField` helper that
    // gates the `/api/test-runs/submit-result` path enforce parity against
    // session results too. SessionResults must be created with the field
    // values nested in the same call; the SessionResultForm UI is the canonical
    // first-party caller and uses that shape.
    if (
      isMutation &&
      parsedPath &&
      authenticatedUserId &&
      parsedPath.model === "sessionResults" &&
      parsedPath.operation === "create"
    ) {
      const data = (requestBody as { data?: Record<string, unknown> } | null)
        ?.data;
      const rawSessionId =
        (data?.sessionId as number | string | undefined) ??
        ((data?.session as { connect?: { id?: number | string } } | undefined)
          ?.connect?.id as number | string | undefined);
      const sessionId =
        typeof rawSessionId === "number"
          ? rawSessionId
          : typeof rawSessionId === "string" && rawSessionId !== ""
            ? Number(rawSessionId)
            : NaN;
      if (Number.isFinite(sessionId)) {
        const session = await baseDb.sessions.findUnique({
          where: { id: sessionId },
          select: { templateId: true, name: true, projectId: true },
        });
        if (session) {
          sessionResultSubjectName = session.name ?? undefined;
          sessionResultSubjectProjectId = session.projectId ?? undefined;
          const nestedCreate = (
            data?.resultFieldValues as
              | {
                  create?:
                    Array<Record<string, unknown>> | Record<string, unknown>;
                }
              | undefined
          )?.create;
          const nestedArray = Array.isArray(nestedCreate)
            ? nestedCreate
            : nestedCreate
              ? [nestedCreate]
              : [];
          const suppliedFieldValues = nestedArray
            .map((fv) => {
              const rawFieldId =
                (fv?.fieldId as number | string | undefined) ??
                ((
                  fv?.field as
                    { connect?: { id?: number | string } } | undefined
                )?.connect?.id as number | string | undefined);
              const fieldId =
                typeof rawFieldId === "number"
                  ? rawFieldId
                  : typeof rawFieldId === "string" && rawFieldId !== ""
                    ? Number(rawFieldId)
                    : NaN;
              return Number.isFinite(fieldId)
                ? { fieldId, value: fv?.value }
                : null;
            })
            .filter(
              (entry): entry is { fieldId: number; value: unknown } =>
                entry !== null
            );
          const missing = await hasMissingRequiredResultField(
            baseDb,
            session.templateId,
            suppliedFieldValues
          );
          if (missing) {
            return NextResponse.json(
              {
                error: {
                  code: "REQUIRED_FIELDS_MISSING",
                  message: "A required result field is missing a value",
                },
              },
              { status: 400 }
            );
          }
        }
      }
    }

    // Plan 02-08 webhook-emit shim — pre-mutation snapshot capture.
    // For UPDATE / UPSERT / DELETE on emission-eligible models we need the
    // pre-mutation row state to compute state-transition diffs and pass
    // oldRow into the testRun/session/issue/case emitters. Captured BEFORE
    // the rpcHandler runs so it's not affected by transaction isolation.
    // The post-mutation `lib/baseDb.ts` `$extends` middleware emission is
    // suppressed via auditContext.suppressWebhooks (Plan 02-02 D-01a) to
    // prevent double-emission; this shim is the canonical RPC-path emitter.
    //
    // WR-05: hoist the narrowed parsedPath into a single non-nullable local
    // (`webhookMutation`) so we don't rely on `parsedPath!` non-null
    // assertions to keep the compiler quiet. A future refactor that drops
    // the `parsedPath !== null` clause from `isWebhookEmittingMutation`
    // would now surface as a type error instead of silently masking a null
    // deref at runtime.
    let webhookPreSnapshot: any = null;
    const webhookMutation =
      isMutation && parsedPath && WEBHOOK_EMIT_MODELS.has(parsedPath.model)
        ? parsedPath
        : null;
    const isWebhookEmittingMutation = webhookMutation !== null;
    if (
      webhookMutation &&
      ["update", "upsert", "delete"].includes(webhookMutation.operation)
    ) {
      try {
        const whereId = extractEntityIdFromBody(
          requestBody,
          webhookMutation.operation
        );
        if (whereId !== null) {
          webhookPreSnapshot = await (baseDb as any)[
            webhookMutation.model
          ].findUnique({ where: { id: whereId } });
        }
      } catch (e) {
        console.error("[Webhooks] Failed to capture pre-snapshot:", e);
      }
    }

    // Completion gate. `isCompleted` on a run or a session is UI-gated on
    // `canClose` for the matching area, but the schema @@allow('update') rules
    // also admit the creator and anyone with canAddEdit/canDelete — so the
    // button is hidden while the write still succeeds through this RPC, the
    // SDK, or MCP. This makes the server enforce the rule the UI shows.
    //
    // Raw-client writers (the milestone cascade, the abandoned-run sweeper,
    // the importers) never reach this chokepoint by design; they carry no
    // human actor and are gated where they start.
    //
    // Placed after the webhook pre-snapshot so the single-row path reuses that
    // already-loaded row, and before the handler runs so a rejection
    // short-circuits the write.
    if (
      isMutation &&
      parsedPath &&
      isCompletionGatedModel(parsedPath.model) &&
      authenticatedUserId
    ) {
      try {
        await assertCanFlipCompletion({
          model: parsedPath.model,
          operation: parsedPath.operation,
          body: requestBody,
          actorUserId: authenticatedUserId,
          preSnapshot:
            webhookMutation?.model === parsedPath.model
              ? webhookPreSnapshot
              : null,
          db: (async () =>
            (callerDb ??=
              await getDb())) as unknown as () => Promise<CompletionGateDb>,
        });
      } catch (err) {
        if (isCompletionPermissionError(err)) {
          return NextResponse.json(
            {
              error: {
                code: err.code,
                entityType: err.entityType,
                entityIds: err.entityIds,
              },
            },
            { status: 403 }
          );
        }
        throw err;
      }
    }

    // Audit before-snapshot. For audited update/delete we capture the full
    // pre-mutation row so the audit event can record before/after values.
    // Reuses the webhook snapshot when the model is both webhook-emitting and
    // audited to avoid a second read; uses the request's own `where` so it
    // works for any primary key (id or key).
    let auditPreSnapshot: any = null;
    if (
      isMutation &&
      parsedPath &&
      AUDITED_ENTITIES.has(parsedPath.model) &&
      ["update", "delete"].includes(parsedPath.operation) &&
      resolvedWhere
    ) {
      if (webhookPreSnapshot && webhookMutation?.model === parsedPath.model) {
        auditPreSnapshot = webhookPreSnapshot;
      } else {
        try {
          auditPreSnapshot = await (baseDb as any)[parsedPath.model].findUnique(
            { where: resolvedWhere }
          );
        } catch (e) {
          console.error("[AuditLog] Failed to capture pre-snapshot:", e);
        }
      }
    }

    // Plan 02-08 — wrap the RPC handler call in a nested
    // ALS frame that adds suppressWebhooks=true. The lib/baseDb.ts $extends
    // middleware emission is unreliable for ZenStack RPC mutations because
    // RPC injects `select: { id: true }` into args, leaving the middleware
    // with a partial row that can't compute the state-changed diff. We
    // suppress that emission here and let the post-rpc shim below emit
    // canonically using the response data + pre-snapshot. The nested frame
    // copies the parent's identity/correlation fields so they remain visible
    // to audit code paths inside the RPC handler.
    const parentAuditCtx = getAuditContext() ?? {};
    // Suppress the lib/baseDb.ts `$extends` generic entity-audit emission for
    // models this route audits canonically below (AUDITED_ENTITIES). On the RPC
    // path the `$extends` hook only sees a partial `select:{id:true}` row, so
    // letting it emit would add a second, malformed audit record. Scoped to the
    // audited set so hooked-but-not-shimmed models keep their hook-side audit.
    const auditedByShim =
      isMutation &&
      parsedPath !== null &&
      AUDITED_ENTITIES.has(parsedPath.model);
    let response = await runWithAuditContext(
      {
        ...parentAuditCtx,
        // Attribute the audit actor to the authenticated user so trigger-based
        // CDC records WHO made the change (the GUC actor is read from this ALS
        // frame by injectAuditGuc). Without this the worker-materialized
        // AuditLog row has an empty userId. Genuine system paths have no
        // authenticatedUserId and are recorded as __system__ downstream.
        userId: authenticatedUserId ?? parentAuditCtx.userId ?? undefined,
        userName: authenticatedUserName ?? parentAuditCtx.userName ?? undefined,
        userEmail:
          authenticatedUserEmail ?? parentAuditCtx.userEmail ?? undefined,
        // Session-result subject (see above): names the session on its result + result-field rows.
        subjectEntityName:
          sessionResultSubjectName ?? parentAuditCtx.subjectEntityName,
        subjectProjectId:
          sessionResultSubjectProjectId ?? parentAuditCtx.subjectProjectId,
        suppressWebhooks: true,
        suppressEntityAudit: auditedByShim,
      },
      () =>
        baseHandler(modifiedReq, {
          params: Promise.resolve(params),
        })
    );

    // Clone the response to add headers (NextResponse is immutable)
    const responseBody = await response.clone().text();

    // Remap certain HTTP status codes to prevent nginx ingress from intercepting
    // API error responses. The ingress controller's `custom-http-errors` setting
    // (403,404,500,502,503,504) replaces JSON response bodies with HTML error pages,
    // which breaks API clients that expect JSON. We remap Prisma/ZenStack error
    // responses to status codes that won't be intercepted while preserving the
    // JSON error body for proper client-side error handling.
    let responseStatus = response.status;
    if (!response.ok && responseBody) {
      try {
        const parsed = JSON.parse(responseBody);
        if (parsed.error) {
          // Prisma P2025 (connected record not found) maps to 404 in ZenStack,
          // but 422 (Unprocessable Entity) is more appropriate and avoids interception
          if (response.status === 404) {
            responseStatus = 422;
          }
          // ZenStack returns 403 for constraint violations (access policy),
          // remap to 422 to preserve the JSON error details
          if (response.status === 403) {
            responseStatus = 422;
          }
        }
      } catch {
        // Response body is not JSON (e.g., actual 404 page), leave status as-is
      }
    }

    const newResponse = new NextResponse(responseBody, {
      status: responseStatus,
      statusText: response.statusText,
      headers: response.headers,
    });

    // Get tenant ID for Elasticsearch index routing in multi-tenant deployments
    const tenantId = getCurrentTenantId();

    // Manually trigger Elasticsearch sync for repositoryCases mutations
    // ZenStack's enhance() doesn't preserve Prisma client extensions
    if (
      response.ok &&
      parsedPath &&
      parsedPath.model === "repositoryCases" &&
      isMutation
    ) {
      try {
        const result = responseBody ? JSON.parse(responseBody) : null;
        const data = result?.data;

        if (data?.id) {
          syncRepositoryCaseToElasticsearch(data.id, tenantId).catch(
            (error: any) => {
              console.error(
                `Failed to sync repository case ${data.id} to Elasticsearch:`,
                error
              );
            }
          );

          if (
            parsedPath.operation === "update" &&
            typeof targetStateIdOf(requestBody?.data) === "number" &&
            typeof data.projectId === "number" &&
            typeof data.stateId === "number"
          ) {
            softDeleteUnexecutedRunCasesForDraftRevert(baseDb, {
              projectId: data.projectId,
              repositoryCaseId: data.id,
              newStateId: data.stateId,
            }).catch((err: any) => {
              console.error(
                `[exclude-not-started] soft-delete failed for case ${data.id}:`,
                err
              );
            });
          }
        }
      } catch (e) {
        console.error(
          "[ZenStack] Error parsing response for Elasticsearch sync:",
          e
        );
      }
    }

    // Manually trigger Elasticsearch sync for testRuns mutations
    if (
      response.ok &&
      parsedPath &&
      parsedPath.model === "testRuns" &&
      isMutation
    ) {
      try {
        const result = responseBody ? JSON.parse(responseBody) : null;
        const data = result?.data;

        if (data?.id) {
          syncTestRunToElasticsearch(data.id, tenantId).catch((error: any) => {
            console.error(
              `Failed to sync test run ${data.id} to Elasticsearch:`,
              error
            );
          });
        }
      } catch (e) {
        console.error(
          "[ZenStack] Error parsing response for Elasticsearch sync:",
          e
        );
      }
    }

    // Manually trigger Elasticsearch sync for sessions mutations
    if (
      response.ok &&
      parsedPath &&
      parsedPath.model === "sessions" &&
      isMutation
    ) {
      try {
        const result = responseBody ? JSON.parse(responseBody) : null;
        const data = result?.data;

        if (data?.id) {
          syncSessionToElasticsearch(data.id, tenantId).catch((error: any) => {
            console.error(
              `Failed to sync session ${data.id} to Elasticsearch:`,
              error
            );
          });
        }
      } catch (e) {
        console.error(
          "[ZenStack] Error parsing response for Elasticsearch sync:",
          e
        );
      }
    }

    // Configuration-group AUTO-DISSOLVE. A group with a single live member is
    // meaningless: five badge sites render "multi-configuration" purely on
    // `configurationGroupId` being non-empty, so a lone survivor would keep
    // claiming membership. Whenever a member left a group in this request —
    // explicitly (field cleared), implicitly (joined a different group), or by
    // being soft-deleted (`isDeleted: true`, which every membership read
    // filters out) — clear the survivor's id too. Runs post-commit against
    // `baseDb` like the ES-sync and webhook shims, so the survivor's own audit
    // / ES / webhook side effects still fire.
    if (response.ok && configGroupModel && configGroupVacated.length > 0) {
      try {
        await dissolveOrphanedGroups(
          baseDb,
          configGroupModel,
          configGroupVacated
        );
      } catch (e) {
        console.error("[ConfigurationGroups] Auto-dissolve failed:", e);
      }
    }

    // Manually trigger Elasticsearch sync for sharedStepGroups mutations
    if (
      response.ok &&
      parsedPath &&
      parsedPath.model === "sharedStepGroups" &&
      isMutation
    ) {
      try {
        const result = responseBody ? JSON.parse(responseBody) : null;
        const data = result?.data;

        if (data?.id) {
          syncSharedStepToElasticsearch(data.id, tenantId).catch(
            (error: any) => {
              console.error(
                `Failed to sync shared step ${data.id} to Elasticsearch:`,
                error
              );
            }
          );
        }
      } catch (e) {
        console.error(
          "[ZenStack] Error parsing response for Elasticsearch sync:",
          e
        );
      }
    }

    // Manually trigger Elasticsearch sync for issues mutations
    if (
      response.ok &&
      parsedPath &&
      parsedPath.model === "issues" &&
      isMutation
    ) {
      try {
        const result = responseBody ? JSON.parse(responseBody) : null;
        const data = result?.data;

        if (data?.id) {
          syncIssueToElasticsearch(data.id, undefined, tenantId).catch(
            (error: any) => {
              console.error(
                `Failed to sync issue ${data.id} to Elasticsearch:`,
                error
              );
            }
          );
        }
      } catch (e) {
        console.error(
          "[ZenStack] Error parsing response for Elasticsearch sync:",
          e
        );
      }
    }

    // Manually trigger Elasticsearch sync for milestones mutations
    if (
      response.ok &&
      parsedPath &&
      parsedPath.model === "milestones" &&
      isMutation
    ) {
      try {
        const result = responseBody ? JSON.parse(responseBody) : null;
        const data = result?.data;

        if (data?.id) {
          syncMilestoneToElasticsearch(data.id, tenantId).catch(
            (error: any) => {
              console.error(
                `Failed to sync milestone ${data.id} to Elasticsearch:`,
                error
              );
            }
          );
        }
      } catch (e) {
        console.error(
          "[ZenStack] Error parsing response for Elasticsearch sync:",
          e
        );
      }
    }

    // Manually trigger Elasticsearch sync for projects mutations
    if (
      response.ok &&
      parsedPath &&
      parsedPath.model === "projects" &&
      isMutation
    ) {
      try {
        const result = responseBody ? JSON.parse(responseBody) : null;
        const data = result?.data;

        if (data?.id) {
          syncProjectToElasticsearch(data.id, tenantId).catch((error: any) => {
            console.error(
              `Failed to sync project ${data.id} to Elasticsearch:`,
              error
            );
          });
        }
      } catch (e) {
        console.error(
          "[ZenStack] Error parsing response for Elasticsearch sync:",
          e
        );
      }
    }

    // Manually trigger Elasticsearch sync for steps mutations
    // When a step is updated, we need to resync the parent repository case
    if (
      response.ok &&
      parsedPath &&
      parsedPath.model === "steps" &&
      isMutation
    ) {
      try {
        const result = responseBody ? JSON.parse(responseBody) : null;
        const data = result?.data;

        // Steps and CaseFieldValues point at their case through testCaseId.
        const caseId = data?.testCaseId;
        if (typeof caseId === "number") {
          syncRepositoryCaseToElasticsearch(caseId, tenantId).catch(
            (error: any) => {
              console.error(
                `Failed to sync repository case ${caseId} after step update to Elasticsearch:`,
                error
              );
            }
          );
        }
      } catch (e) {
        console.error(
          "[ZenStack] Error parsing response for Elasticsearch sync after step update:",
          e
        );
      }
    }

    // Manually trigger Elasticsearch sync for caseFieldValues mutations
    // When a custom field is updated, we need to resync the parent repository case
    if (
      response.ok &&
      parsedPath &&
      parsedPath.model === "caseFieldValues" &&
      isMutation
    ) {
      try {
        const result = responseBody ? JSON.parse(responseBody) : null;
        const data = result?.data;

        // Steps and CaseFieldValues point at their case through testCaseId.
        const caseId = data?.testCaseId;
        if (typeof caseId === "number") {
          syncRepositoryCaseToElasticsearch(caseId, tenantId).catch(
            (error: any) => {
              console.error(
                `Failed to sync repository case ${caseId} after custom field update to Elasticsearch:`,
                error
              );
            }
          );
        }
      } catch (e) {
        console.error(
          "[ZenStack] Error parsing response for Elasticsearch sync after custom field update:",
          e
        );
      }
    }

    // webhook-emit shim. Mirrors the ES-sync shim pattern above:
    // ZenStack's enhance() doesn't preserve $extends middleware reliably for
    // RPC mutations because it injects `select: { id: true }` into args and
    // refetches inside the tx see pre-update state. We emit canonically here
    // using the post-mutation refetch + the pre-mutation snapshot captured
    // before rpcHandler ran. The $extends emission was suppressed via
    // auditContext.suppressWebhooks during the rpc call (D-01a) so this is
    // the only emission seam for UI-driven mutations.
    // $extends emission still fires for direct-baseDb callers where
    // suppressWebhooks is false.
    if (
      response.ok &&
      isWebhookEmittingMutation &&
      parsedPath &&
      requestBody !== null
    ) {
      try {
        const result = responseBody ? JSON.parse(responseBody) : null;
        const data = result?.data;
        const entityId =
          (typeof data?.id === "number" || typeof data?.id === "string"
            ? data.id
            : null) ??
          extractEntityIdFromBody(requestBody, parsedPath.operation);

        if (entityId !== null) {
          // Refetch the post-mutation row so we have the FULL set of fields
          // the emitters need (the RPC response may have been narrowed via
          // `select: { id: true }`). For deletes we use the pre-snapshot
          // since the row is gone post-commit.
          const postRow =
            parsedPath.operation === "delete"
              ? null
              : await (baseDb as any)[parsedPath.model]
                  .findUnique({ where: { id: entityId } })
                  .catch(() => null);

          // Open our own transaction — webhookEvents.emit requires a tx
          // (Plan 02-02). The atomicity compromise vs Plan 02-05's
          // entity+emit-in-one-tx is documented in Plan 02-08 CONTEXT D-01a:
          // the entity write committed first, the outbox row is emitted in
          // a separate tx that runs in the same request lifecycle. Same
          // post-commit pattern the route uses for ES sync + audit log.
          await baseDb.$transaction(async (tx) => {
            switch (parsedPath.model) {
              case "testRuns": {
                if (parsedPath.operation === "create" && postRow) {
                  await emitTestRunCreated(postRow, tx);
                } else if (
                  ["update", "upsert"].includes(parsedPath.operation) &&
                  postRow
                ) {
                  await emitTestRunUpdateEvents(
                    webhookPreSnapshot,
                    postRow,
                    tx
                  );
                }
                break;
              }
              case "sessions": {
                if (parsedPath.operation === "create" && postRow) {
                  await emitSessionCreated(postRow, tx);
                } else if (
                  ["update", "upsert"].includes(parsedPath.operation) &&
                  postRow
                ) {
                  await emitSessionUpdateEvents(
                    webhookPreSnapshot,
                    postRow,
                    tx
                  );
                }
                break;
              }
              case "issue": {
                if (parsedPath.operation === "create" && postRow) {
                  await emitIssueCreated(postRow, tx);
                } else if (
                  ["update", "upsert"].includes(parsedPath.operation) &&
                  postRow
                ) {
                  await emitIssueUpdated(webhookPreSnapshot, postRow, tx);
                } else if (
                  parsedPath.operation === "delete" &&
                  webhookPreSnapshot
                ) {
                  await emitIssueDeleted(webhookPreSnapshot, tx);
                }
                break;
              }
              case "repositoryCases": {
                if (parsedPath.operation === "create" && postRow) {
                  await emitCaseCreated(postRow, tx);
                } else if (
                  ["update", "upsert"].includes(parsedPath.operation) &&
                  postRow
                ) {
                  await emitCaseUpdated(webhookPreSnapshot, postRow, tx);
                } else if (
                  parsedPath.operation === "delete" &&
                  webhookPreSnapshot
                ) {
                  await emitCaseDeleted(webhookPreSnapshot, tx);
                }
                break;
              }
              case "caseFieldValues": {
                // Custom field value edits (dropdown / multi-select / text)
                // are the only path that surfaces a field change on a case;
                // resolve happens inside the emitter. Create has no
                // pre-snapshot (new value); delete clears it.
                if (
                  ["create", "update", "upsert"].includes(
                    parsedPath.operation
                  ) &&
                  postRow
                ) {
                  await emitCaseFieldValueChanged(
                    webhookPreSnapshot,
                    postRow,
                    tx
                  );
                } else if (
                  parsedPath.operation === "delete" &&
                  webhookPreSnapshot
                ) {
                  await emitCaseFieldValueChanged(webhookPreSnapshot, null, tx);
                }
                break;
              }
              case "testRunResults": {
                if (parsedPath.operation === "create" && postRow) {
                  await emitTestRunResultAdded(postRow, tx);
                }
                break;
              }
              case "sessionResults": {
                if (parsedPath.operation === "create" && postRow) {
                  await emitSessionResultAdded(postRow, tx);
                }
                break;
              }
            }
          });
        }
      } catch (e) {
        // Best-effort, like the ES-sync shims. Logged but never bubbled up
        // since the entity write already committed.
        console.error("[Webhooks] Error emitting outbox event from shim:", e);
      }
    }

    // Prevent caching of API responses - this is critical to avoid stale 410/error responses
    newResponse.headers.set(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, proxy-revalidate"
    );
    newResponse.headers.set("Pragma", "no-cache");
    newResponse.headers.set("Expires", "0");

    // Read-replica stickiness: after a successful mutation, pin this browser's
    // reads to the primary for a short window so the immediate refetch (a
    // separate request) reads its own write instead of a lagging replica.
    // Presence of the cookie is the signal; innerHandler honors it. No-op when
    // replicas aren't configured or the window is disabled.
    if (isMutation && response.ok && isReplicaRoutingEnabled()) {
      const stickyMs = getPrimaryStickyMs();
      if (stickyMs > 0) {
        newResponse.cookies.set(PRIMARY_STICKY_COOKIE, "1", {
          httpOnly: true,
          sameSite: "lax",
          path: COOKIE_PATH,
          maxAge: Math.ceil(stickyMs / 1000),
          secure: process.env.NODE_ENV === "production",
        });
      }
    }

    // Audit logging for successful mutations
    if (
      isMutation &&
      response.ok &&
      parsedPath &&
      AUDITED_ENTITIES.has(parsedPath.model)
    ) {
      const auditAction = getAuditAction(parsedPath.operation);

      if (auditAction) {
        try {
          const result = responseBody ? JSON.parse(responseBody) : null;
          const data = result?.data;

          if (data) {
            const entityId =
              data.id || data.key || `${parsedPath.operation}-${Date.now()}`;
            let entityName = extractEntityName(parsedPath.model, data);
            let projectId = data.projectId;

            // A test run result has no projectId or name column of its own:
            // it is project-scoped through its run and named after its test
            // case (two relations away). Resolve both from the row's foreign
            // keys so an RPC-driven result mutation (e.g. a soft-delete that
            // arrives as an isDeleted update) is scoped and named identically
            // to one recorded through the submit-result route. The update/
            // delete pre-snapshot carries the FKs; a create returns them on
            // the row itself.
            if (parsedPath.model === "testRunResults") {
              const fkSource = auditPreSnapshot ?? data;
              const scope = await resolveTestRunResultAuditScope(baseDb, {
                testRunId: fkSource?.testRunId,
                testRunCaseId: fkSource?.testRunCaseId,
              });
              entityName = scope.entityName;
              projectId = scope.projectId;
            }

            // Map model names (camelCase accessors) to audit entity types
            // (PascalCase model names) for display. Both maps live in
            // auditLog.ts and are guarded against the datamodel.
            const entityTypeMap: Record<string, string> = {
              ...RPC_ENTITY_TYPE_MAP,
              ...CONFIG_ENTITY_TYPE_BY_ACCESSOR,
            };

            const mappedEntityType =
              entityTypeMap[parsedPath.model] || parsedPath.model;

            // Bulk operations return only a `{ count }` aggregate — there is no
            // row to name or scope, and the synthetic `${op}-${ts}` entityId
            // can't be re-read by the audit worker. Name the entry after the
            // affected count and lift projectId from the request payload
            // (createMany: the first row; updateMany/deleteMany: the where
            // filter) so a bulk admin action reads like its per-row counterpart.
            if (
              auditAction.startsWith("BULK_") &&
              typeof data.count === "number"
            ) {
              entityName = `${data.count} ${mappedEntityType}`;
              if (typeof projectId !== "number") {
                const payloadProjectId = Array.isArray(requestBody?.data)
                  ? requestBody?.data?.[0]?.projectId
                  : (requestBody?.data?.projectId ??
                    requestBody?.where?.projectId);
                if (typeof payloadProjectId === "number") {
                  projectId = payloadProjectId;
                }
              }
            }

            // Specialized semantic actions for security/config models. On this
            // (RPC) path the shim is the canonical emitter — the matching
            // lib/baseDb.ts `$extends` hooks gate on suppressEntityAudit so they
            // don't double-emit here. appConfig/ssoProvider collapse to a single
            // config-changed action (the before/after diff distinguishes the
            // create/update/delete), mirroring those hooks' prior behavior.
            let finalAuditAction = auditAction;
            if (parsedPath.model === "apiToken") {
              if (parsedPath.operation === "create") {
                finalAuditAction = "API_KEY_CREATED";
              } else if (parsedPath.operation === "delete") {
                finalAuditAction = "API_KEY_DELETED";
              } else if (parsedPath.operation === "update") {
                // Check if this is a revocation (isActive changed to false)
                const updateData = requestBody?.data;
                if (updateData?.isActive === false) {
                  finalAuditAction = "API_KEY_REVOKED";
                }
              }
            } else if (parsedPath.model === "passkey") {
              // Rows are only ever removed here: registration and sign-in
              // bookkeeping go through their own routes.
              if (
                parsedPath.operation === "delete" ||
                parsedPath.operation === "deleteMany"
              ) {
                finalAuditAction = "PASSKEY_REMOVED";
              }
            } else if (parsedPath.model === "appConfig") {
              finalAuditAction = "SYSTEM_CONFIG_CHANGED";
            } else if (parsedPath.model === "ssoProvider") {
              finalAuditAction = "SSO_CONFIG_CHANGED";
            }

            // ReviewRequest cancel — the only review status mutation routed
            // through the auto-API. The request / decide paths emit their
            // own audit events from the server action and service layer; the
            // cancel path hits this route as a generic ReviewRequest UPDATE,
            // so we promote it to REVIEW_CANCELLED when the payload sets
            // status to CANCELLED. Other ReviewRequest updates fall through
            // to the default UPDATE action — none ship today (status is the
            // only writable field) but the fall-through keeps the rule
            // safe under future schema additions.
            if (
              parsedPath.model === "reviewRequest" &&
              parsedPath.operation === "update" &&
              requestBody?.data?.status === "CANCELLED"
            ) {
              finalAuditAction = "REVIEW_CANCELLED";
            }

            // Before/after capture (best-effort; never breaks the response).
            // For a create, snapshot the new row's values (old → null) so the
            // entry records what was set. For an update, re-read the row (the
            // RPC response is often a partial `{ id }`) and diff it against the
            // pre-snapshot. For a delete, diff the removed row against null.
            // `calculateDiff` masks sensitive fields and skips timestamp churn.
            // The create snapshot uses the JSON-decoded response `data` (BigInt
            // columns already arrive as strings there) so it stays serializable.
            let auditChanges: AuditEvent["changes"];
            try {
              if (parsedPath.operation === "create") {
                auditChanges = calculateDiff(null, data);
              } else if (
                parsedPath.operation === "update" &&
                auditPreSnapshot
              ) {
                const afterRow = resolvedWhere
                  ? await (baseDb as any)[parsedPath.model].findUnique({
                      where: resolvedWhere,
                    })
                  : null;
                auditChanges = calculateDiff(auditPreSnapshot, afterRow);
              } else if (
                parsedPath.operation === "delete" &&
                auditPreSnapshot
              ) {
                auditChanges = calculateDiff(auditPreSnapshot, null);
              }
            } catch (e) {
              console.error("[AuditLog] Failed to compute before/after:", e);
            }

            const event: AuditEvent = {
              action: finalAuditAction,
              entityType: mappedEntityType,
              entityId: String(entityId),
              entityName,
              ...(auditChanges ? { changes: auditChanges } : {}),
              projectId: typeof projectId === "number" ? projectId : undefined,
              metadata: {
                operation: parsedPath.operation,
                ...(auditAction.startsWith("BULK_") && data.count
                  ? { count: data.count }
                  : {}),
                // Add API token specific metadata
                ...(parsedPath.model === "apiToken"
                  ? {
                      tokenPrefix: data.tokenPrefix,
                      tokenOwnerId: data.userId,
                    }
                  : {}),
                ...(parsedPath.model === "passkey" && data?.userId
                  ? { passkeyOwnerId: data.userId }
                  : {}),
              },
            };

            // A single-row UPDATE whose diff is empty changed nothing the audit
            // log cares about (a no-op write, or one that only touched
            // createdAt/updatedAt). auditUpdate()/auditEntity() drop those; the
            // shim must match so every UPDATE row that survives carries real
            // before/after values. CREATE/DELETE always diff non-empty, and bulk
            // ops carry a count instead of a diff, so only `update` is gated.
            const isEmptyUpdate =
              parsedPath.operation === "update" &&
              (!event.changes || Object.keys(event.changes).length === 0);

            if (!isEmptyUpdate) {
              // Awaiting ensures the event is enqueued before the response ships,
              // which Next.js would otherwise drop via floating-promise handling.
              await captureAuditEvent(event);
            }
          }
        } catch (e) {
          // Don't let audit logging errors affect the response
          console.error("[AuditLog] Error parsing response for audit:", e);
        }
      }
    }

    return newResponse;
  });
}

export const GET = withAuditContext(innerHandler);
export const POST = withAuditContext(innerHandler);
export const PUT = withAuditContext(innerHandler);
export const PATCH = withAuditContext(innerHandler);
export const DELETE = withAuditContext(innerHandler);
