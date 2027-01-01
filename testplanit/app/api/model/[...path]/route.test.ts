import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The caller's own client as the route's checks ask it: a signed-in caller
// who can read the row a request names. A test about a row the caller cannot
// read hands the route another one.
const callerReads = vi.hoisted(() => {
  const keyOf = (where: Record<string, unknown> | undefined) =>
    Object.entries(where ?? {}).reduce<Record<string, unknown>>(
      (key, [field, value]) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? { ...key, ...(value as Record<string, unknown>) }
          : { ...key, [field]: value },
      {}
    );
  const model = {
    findFirst: async (args: { where?: Record<string, unknown> }) =>
      keyOf(args?.where),
    findUnique: async (args: { where?: Record<string, unknown> }) =>
      keyOf(args?.where),
  };
  return {
    everyRow: () =>
      new Proxy(
        {},
        { get: (_target, name) => (name === "then" ? undefined : model) }
      ),
  };
});

// Add/Edit on Issues, which is asked for before an issue is created or a
// link to one is written. `mayEdit` is what the user is taken to have.
const issueAccess = vi.hoisted(() => ({
  mayEdit: true,
  projects: new Set<number>(),
}));
vi.mock("~/lib/services/issueAccess", () => ({
  userMayEditIssues: async () => issueAccess.mayEdit,
  userMayLinkIssues: async (
    _userId: string,
    _projectId: number,
    issueIds: readonly number[]
  ) => issueIds.length === 0 || issueAccess.mayEdit,
  resolveIssueProjects: async () => issueAccess.projects,
}));
beforeEach(async () => {
  issueAccess.mayEdit = true;
  issueAccess.projects = new Set<number>();
  const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");
  (enhanceWithAudit as any).mockResolvedValue(callerReads.everyRow());
});
import {
  AUDITED_CONFIG_MODELS,
  AUDITED_RPC_ENTITY_ACCESSORS,
  ENTITY_NAME_FIELDS,
  RPC_ENTITY_TYPE_MAP,
} from "~/lib/services/auditLog";
import {
  getModelApiWriteGate,
  type ModelApiWriteGate,
  type ModelApiWriteRejection,
} from "~/lib/modelApiWriteGate";

// ─────────────────────────────────────────────────────────────────────────────
// Hoisted mocks for the chokepoint route-level mode:read enforcement tests
// (Task 4). Must run BEFORE the route module is imported in the second
// describe block. Mocks for `~/lib/api-token-auth` use vi.fn so individual
// tests can configure return values per case.
// ─────────────────────────────────────────────────────────────────────────────

vi.mock("~/server/auth", () => ({
  getServerAuthSession: vi.fn(),
}));

vi.mock("~/lib/api-token-auth", () => ({
  authenticateApiToken: vi.fn(),
  authenticateApiTokenForMethod: vi.fn(),
  extractBearerToken: vi.fn(),
}));

vi.mock("~/lib/auditContextWrappers", () => ({
  enrichFromApiAuth: vi.fn(),
  // withAuditContext is the HOF wrapper around the inner handler — return
  // the handler unchanged so tests invoke innerHandler logic directly.
  withAuditContext: <T extends (...args: any[]) => any>(handler: T): T =>
    handler,
}));

vi.mock("~/lib/db", () => {
  const dbStub: any = {
    user: {
      findUnique: vi.fn(),
    },
    apiToken: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    // After a successful write the route opens a transaction of its own to
    // emit webhook events. The emitters write the outbox row with
    // tx.$executeRaw, so the tx handed to the callback exposes the raw
    // helpers.
    $transaction: vi.fn(async (cb: (tx: any) => Promise<unknown>) =>
      cb({
        $executeRaw: vi.fn(async () => []),
        $queryRaw: vi.fn(async () => []),
      })
    ),
  };
  return { baseDb: dbStub };
});

vi.mock("~/lib/multiTenantDb", () => ({
  getCurrentTenantId: vi.fn(() => undefined),
}));

vi.mock("~/lib/services/auditLog", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/lib/services/auditLog")>();
  // Keep the real AUDITED_CONFIG_MODELS / ENTITY_NAME_FIELDS / calculateDiff
  // (consumed at module load to build the route's audit maps); only the
  // queue-backed emitter is stubbed.
  return {
    ...actual,
    captureAuditEvent: vi.fn(async () => undefined),
  };
});

vi.mock("~/lib/services/reviewGate", () => ({
  resolveCreateStateRemap: vi.fn(
    async (_db: unknown, _projectId: number, _scope: string, state: number) =>
      state
  ),
}));

vi.mock("~/lib/services/editWindow", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/lib/services/editWindow")>();
  // Keep the real error class and its type guard; only the question itself
  // is stubbed, and it answers "open" unless a test says otherwise.
  return {
    ...actual,
    assertResultEditWindowOpen: vi.fn(async () => undefined),
  };
});

vi.mock("~/lib/services/completionAccess", () => ({
  // Answers "nothing resolved" unless a test says otherwise.
  resolveCanCloseForWrite: vi.fn(async () => new Map<string, boolean>()),
}));

vi.mock("~/lib/services/restrictedFieldAccess", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("~/lib/services/restrictedFieldAccess")
    >();
  return {
    ...actual,
    // Which requests are asked about is the real rule; the answer is "in no
    // project" unless a test says otherwise.
    resolveRestrictedFieldProjects: vi.fn(async () => new Map()),
  };
});

vi.mock("~/lib/services/dependencyGate", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/lib/services/dependencyGate")>();
  return {
    ...actual,
    findBlockingPrerequisites: vi.fn(async () => []),
  };
});

vi.mock("~/lib/audit/enhanceWithAudit", () => ({
  enhanceWithAudit: vi.fn(),
}));

vi.mock("~/services/issueSearch", () => ({
  syncIssueToElasticsearch: vi.fn(),
}));
vi.mock("~/services/milestoneSearch", () => ({
  syncMilestoneToElasticsearch: vi.fn(),
}));
vi.mock("~/services/projectSearch", () => ({
  syncProjectToElasticsearch: vi.fn(),
}));
vi.mock("~/services/repositoryCaseSync", () => ({
  syncRepositoryCaseToElasticsearch: vi.fn(),
}));
vi.mock("~/services/sessionSearch", () => ({
  syncSessionToElasticsearch: vi.fn(),
}));
vi.mock("~/services/sharedStepSearch", () => ({
  syncSharedStepToElasticsearch: vi.fn(),
}));
vi.mock("~/services/testRunSearch", () => ({
  syncTestRunToElasticsearch: vi.fn(),
}));

// Mock ZenStack runtime + server adapter so importing the route does NOT
// pull in the real database/policy layer. The base handler is replaced
// by a vi.fn so tests can assert call-through.
const baseHandlerMock = vi.fn(
  async () => new Response(JSON.stringify({ data: { id: 1 } }), { status: 200 })
);
vi.mock("@zenstackhq/runtime", () => ({
  enhance: vi.fn((p: unknown) => p),
}));
vi.mock("@zenstackhq/server/next", () => ({
  NextRequestHandler: vi.fn(() => baseHandlerMock),
}));

// Since we can't directly import private functions from route.ts,
// we'll test the audit interception logic by replicating the pure functions
// and testing the integration through mocks

// Replicate AUDITED_ENTITIES exactly as route.ts builds it: spread the shared
// source-of-truth lists so the test cannot drift from the route (and so the
// singular/plural accessor typo class — `issues`/`sharedStepGroups` — can never
// silently reappear here).
const AUDITED_ENTITIES = new Set([
  ...AUDITED_RPC_ENTITY_ACCESSORS,
  // Admin-config catalog + access models — audited canonically on the RPC path.
  ...AUDITED_CONFIG_MODELS.map((c) => c.accessor),
]);

// Replicate getAuditAction
function getAuditAction(operation: string): string | null {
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
      return "UPDATE";
    default:
      return null;
  }
}

// Replicate extractEntityName (WR-08 keeps the apiToken fallback in sync)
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
    ...Object.fromEntries(
      AUDITED_CONFIG_MODELS.flatMap((c) => {
        const f = ENTITY_NAME_FIELDS[c.entityType];
        return f ? [[c.accessor, f] as const] : [];
      })
    ),
  };

  const field = nameFields[entityType];
  if (!field) return undefined;

  if (Array.isArray(field)) {
    return field
      .map((f) => result[f])
      .filter(Boolean)
      .join(":");
  }

  const value = result[field];
  if (entityType === "apiToken" && (value === null || value === undefined)) {
    return result.tokenPrefix ?? "(unnamed token)";
  }
  return value;
}

// Replicate parseZenStackPath
function parseZenStackPath(
  path: string[]
): { model: string; operation: string } | null {
  const parts = path
    .join("/")
    .split("/")
    .filter((part) => part !== "");
  if (parts.length >= 2) {
    const model = parts[0].charAt(0).toLowerCase() + parts[0].slice(1);
    return { model, operation: parts[1] };
  }
  return null;
}

// Entity type map — built from the shared source (mirrors route.ts) so the
// accessor -> PascalCase entity-type mapping cannot drift from auditLog.ts.
const entityTypeMap: Record<string, string> = {
  ...RPC_ENTITY_TYPE_MAP,
  ...Object.fromEntries(
    AUDITED_CONFIG_MODELS.map((c) => [c.accessor, c.entityType])
  ),
};

describe("ZenStack API Route Audit Interception", () => {
  describe("AUDITED_ENTITIES", () => {
    it("should include the access/config entities the RPC shim still audits", () => {
      // Project/app entities (repositoryCases, testRuns, sessions, projects,
      // issue, sharedStepGroup, …) are now recorded solely by the trigger-based
      // CDC substrate, so the RPC app-layer shim no longer audits them — only
      // the access-control + admin-config accessors remain on this path.
      expect(AUDITED_ENTITIES.has("user")).toBe(true);
      expect(AUDITED_ENTITIES.has("userProjectPermission")).toBe(true);
      expect(AUDITED_ENTITIES.has("groupProjectPermission")).toBe(true);
      // The decommissioned project/app accessors must NOT be in the shim set.
      expect(AUDITED_ENTITIES.has("repositoryCases")).toBe(false);
      expect(AUDITED_ENTITIES.has("testRuns")).toBe(false);
      expect(AUDITED_ENTITIES.has("sessions")).toBe(false);
      expect(AUDITED_ENTITIES.has("projects")).toBe(false);
      expect(AUDITED_ENTITIES.has("issue")).toBe(false);
      expect(AUDITED_ENTITIES.has("sharedStepGroup")).toBe(false);
    });

    it("should include permission entities", () => {
      expect(AUDITED_ENTITIES.has("userProjectPermission")).toBe(true);
      expect(AUDITED_ENTITIES.has("groupProjectPermission")).toBe(true);
    });

    it("should include admin/config entities", () => {
      expect(AUDITED_ENTITIES.has("ssoProvider")).toBe(true);
      expect(AUDITED_ENTITIES.has("allowedEmailDomain")).toBe(true);
      expect(AUDITED_ENTITIES.has("appConfig")).toBe(true);
    });

    it("should include apiToken entity", () => {
      expect(AUDITED_ENTITIES.has("apiToken")).toBe(true);
    });

    it("no longer audits test run results on the RPC shim path (CDC owns them)", () => {
      // Test run results are captured by the CDC trigger now; the RPC shim set
      // carries neither the plural nor the singular accessor.
      expect(AUDITED_ENTITIES.has("testRunResults")).toBe(false);
      expect(AUDITED_ENTITIES.has("testRunResult")).toBe(false);
    });

    it("should not include non-audited entities", () => {
      expect(AUDITED_ENTITIES.has("verificationToken")).toBe(false);
      expect(AUDITED_ENTITIES.has("session")).toBe(false);
      expect(AUDITED_ENTITIES.has("account")).toBe(false);
    });

    it("no longer audits admin-config catalog models on the RPC shim path (CDC owns them)", () => {
      // The app-layer config audit was decommissioned: AUDITED_CONFIG_MODELS is
      // intentionally empty so the CDC trigger is the sole source and the shim
      // never double-audits. The former catalog/join accessors are absent here.
      expect(AUDITED_CONFIG_MODELS).toHaveLength(0);
      for (const accessor of [
        "workflows",
        "status",
        "configurations",
        "roles",
        "tags",
        "caseFields",
        "samlConfiguration",
        "rolePermission",
        "groupAssignment",
        "projectStatusAssignment",
      ]) {
        expect(AUDITED_ENTITIES.has(accessor)).toBe(false);
      }
      // Exhaustive: every config model that DOES remain (none today) must still
      // be in the set — keeps the assertion correct if the list is repopulated.
      for (const cfg of AUDITED_CONFIG_MODELS) {
        expect(AUDITED_ENTITIES.has(cfg.accessor)).toBe(true);
      }
    });
  });

  describe("parseZenStackPath", () => {
    it("should parse a valid path with model and operation", () => {
      expect(parseZenStackPath(["repositoryCases", "create"])).toEqual({
        model: "repositoryCases",
        operation: "create",
      });
    });

    it("should parse findMany operation", () => {
      expect(parseZenStackPath(["projects", "findMany"])).toEqual({
        model: "projects",
        operation: "findMany",
      });
    });

    it("should handle paths with additional segments", () => {
      expect(parseZenStackPath(["user", "update", "extra"])).toEqual({
        model: "user",
        operation: "update",
      });
    });

    it("should lower-case the first letter of a capitalised model segment", () => {
      expect(parseZenStackPath(["TestRuns", "update"])).toEqual({
        model: "testRuns",
        operation: "update",
      });
    });

    it("should read a segment that holds a slash the way the handler does, as two parts", () => {
      expect(parseZenStackPath(["testRuns/update"])).toEqual({
        model: "testRuns",
        operation: "update",
      });
      expect(parseZenStackPath(["TestRuns/update", "extra"])).toEqual({
        model: "testRuns",
        operation: "update",
      });
      expect(parseZenStackPath(["$transaction/sequential"])).toEqual({
        model: "$transaction",
        operation: "sequential",
      });
      expect(parseZenStackPath(["testRuns/"])).toBeNull();
    });

    it("should leave the $transaction segment unchanged", () => {
      expect(parseZenStackPath(["$transaction", "sequential"])).toEqual({
        model: "$transaction",
        operation: "sequential",
      });
    });

    it("should return null for paths with only one segment", () => {
      expect(parseZenStackPath(["repositoryCases"])).toBeNull();
    });

    it("should return null for empty paths", () => {
      expect(parseZenStackPath([])).toBeNull();
    });
  });

  describe("getAuditAction", () => {
    it("should map create to CREATE", () => {
      expect(getAuditAction("create")).toBe("CREATE");
    });

    it("should map createMany to BULK_CREATE", () => {
      expect(getAuditAction("createMany")).toBe("BULK_CREATE");
    });

    it("should map update to UPDATE", () => {
      expect(getAuditAction("update")).toBe("UPDATE");
    });

    it("should map updateMany to BULK_UPDATE", () => {
      expect(getAuditAction("updateMany")).toBe("BULK_UPDATE");
    });

    it("should map delete to DELETE", () => {
      expect(getAuditAction("delete")).toBe("DELETE");
    });

    it("should map deleteMany to BULK_DELETE", () => {
      expect(getAuditAction("deleteMany")).toBe("BULK_DELETE");
    });

    it("should map upsert to UPDATE", () => {
      expect(getAuditAction("upsert")).toBe("UPDATE");
    });

    it("should return null for read operations", () => {
      expect(getAuditAction("findMany")).toBeNull();
      expect(getAuditAction("findUnique")).toBeNull();
      expect(getAuditAction("findFirst")).toBeNull();
      expect(getAuditAction("count")).toBeNull();
      expect(getAuditAction("aggregate")).toBeNull();
    });

    it("should return null for unknown operations", () => {
      expect(getAuditAction("unknown")).toBeNull();
    });
  });

  describe("extractEntityName", () => {
    it("should extract name for repositoryCases", () => {
      expect(
        extractEntityName("repositoryCases", { id: 1, name: "Test Case" })
      ).toBe("Test Case");
    });

    it("should extract name for testRuns", () => {
      expect(
        extractEntityName("testRuns", { id: 1, name: "Sprint 1 Run" })
      ).toBe("Sprint 1 Run");
    });

    it("should extract name for sessions", () => {
      // The Sessions display column is `name` (there is no `title` column); a
      // prior `title` mapping silently produced null entityName for sessions.
      expect(
        extractEntityName("sessions", { id: 1, name: "Exploratory Session" })
      ).toBe("Exploratory Session");
    });

    it("should extract title for issue", () => {
      expect(extractEntityName("issue", { id: 1, title: "Bug Report" })).toBe(
        "Bug Report"
      );
    });

    it("should extract name for sharedStepGroup", () => {
      expect(
        extractEntityName("sharedStepGroup", { id: 1, name: "Login Steps" })
      ).toBe("Login Steps");
    });

    it("should extract name for projects", () => {
      expect(extractEntityName("projects", { id: 1, name: "My Project" })).toBe(
        "My Project"
      );
    });

    it("should extract email for user", () => {
      expect(
        extractEntityName("user", { id: "abc", email: "user@example.com" })
      ).toBe("user@example.com");
    });

    it("should extract name for ssoProvider", () => {
      expect(
        extractEntityName("ssoProvider", {
          id: 1,
          name: "saml-okta",
          type: "SAML",
        })
      ).toBe("saml-okta");
    });

    it("should extract domain for allowedEmailDomain", () => {
      expect(
        extractEntityName("allowedEmailDomain", {
          id: 1,
          domain: "example.com",
        })
      ).toBe("example.com");
    });

    it("should extract key for appConfig", () => {
      expect(extractEntityName("appConfig", { key: "FEATURE_FLAG" })).toBe(
        "FEATURE_FLAG"
      );
    });

    it("should extract name for apiToken", () => {
      expect(
        extractEntityName("apiToken", { id: "token-1", name: "CI Token" })
      ).toBe("CI Token");
    });

    it("WR-08 — falls back to tokenPrefix when apiToken.name is null", () => {
      expect(
        extractEntityName("apiToken", {
          id: "token-2",
          name: null,
          tokenPrefix: "tpi_abc",
        })
      ).toBe("tpi_abc");
    });

    it("WR-08 — falls back to (unnamed token) when apiToken has no name AND no tokenPrefix", () => {
      expect(
        extractEntityName("apiToken", {
          id: "token-3",
          name: null,
        })
      ).toBe("(unnamed token)");
    });

    it("should return undefined for entities without name mapping", () => {
      expect(
        extractEntityName("comment", { id: 1, content: "Test comment" })
      ).toBeUndefined();
      // Attachments audit solely via the dedicated lib/baseDb.ts hook, so the
      // RPC shim has no name mapping for them (real accessor is `attachments`).
      expect(
        extractEntityName("attachments", { id: 1, filename: "test.pdf" })
      ).toBeUndefined();
    });

    it("no longer resolves names for decommissioned admin-config catalog models", () => {
      // AUDITED_CONFIG_MODELS is empty (CDC owns these), so the shim's name map
      // carries no entry for the former catalog accessors.
      expect(
        extractEntityName("workflows", { id: 1, name: "Release Flow" })
      ).toBeUndefined();
      expect(
        extractEntityName("caseFields", { id: 1, displayName: "Priority" })
      ).toBeUndefined();
      expect(
        extractEntityName("samlConfiguration", {
          id: "c1",
          issuer: "https://idp.example.com",
        })
      ).toBeUndefined();
    });

    it("no longer resolves composite names for decommissioned admin-config join models", () => {
      // Join-table name derivation lived in AUDITED_CONFIG_MODELS, now empty.
      expect(
        extractEntityName("rolePermission", { roleId: 75, area: "TestRuns" })
      ).toBeUndefined();
      expect(
        extractEntityName("groupAssignment", { userId: "u1", groupId: 3 })
      ).toBeUndefined();
    });

    it("should return undefined for null result", () => {
      expect(extractEntityName("repositoryCases", null)).toBeUndefined();
    });

    it("should return undefined for undefined result", () => {
      expect(extractEntityName("repositoryCases", undefined)).toBeUndefined();
    });
  });

  describe("entityTypeMap", () => {
    it("should map the access/config accessors the RPC shim still labels", () => {
      // The shim's entity-type map mirrors the audited RPC accessors. Project/
      // app accessors moved to CDC, so they are no longer mapped here.
      expect(entityTypeMap["user"]).toBe("User");
      expect(entityTypeMap["apiToken"]).toBe("ApiToken");
      expect(entityTypeMap["repositoryCases"]).toBeUndefined();
      expect(entityTypeMap["testRuns"]).toBeUndefined();
      expect(entityTypeMap["sessions"]).toBeUndefined();
      expect(entityTypeMap["sharedStepGroup"]).toBeUndefined();
      expect(entityTypeMap["issue"]).toBeUndefined();
    });

    it("should map permission models correctly", () => {
      expect(entityTypeMap["userProjectPermission"]).toBe(
        "UserProjectPermission"
      );
      expect(entityTypeMap["groupProjectPermission"]).toBe(
        "GroupProjectPermission"
      );
    });

    it("should map config models correctly", () => {
      expect(entityTypeMap["ssoProvider"]).toBe("SsoProvider");
      expect(entityTypeMap["allowedEmailDomain"]).toBe("AllowedEmailDomain");
      expect(entityTypeMap["appConfig"]).toBe("AppConfig");
    });
  });

  describe("Audit Event Construction", () => {
    // Helper to simulate how the route constructs audit events
    function constructAuditEvent(
      method: string,
      path: string[],
      responseStatus: number,
      responseData: any
    ) {
      const parsedPath = parseZenStackPath(path);
      const isMutation = ["POST", "PUT", "PATCH", "DELETE"].includes(method);

      if (
        !isMutation ||
        responseStatus < 200 ||
        responseStatus >= 300 ||
        !parsedPath ||
        !AUDITED_ENTITIES.has(parsedPath.model)
      ) {
        return null;
      }

      const auditAction = getAuditAction(parsedPath.operation);
      if (!auditAction) return null;

      const data = responseData?.data;
      if (!data) return null;

      const entityId =
        data.id || data.key || `${parsedPath.operation}-fallback`;
      const mappedEntityType =
        entityTypeMap[parsedPath.model] || parsedPath.model;
      let entityName = extractEntityName(parsedPath.model, data);
      const projectId =
        typeof data.projectId === "number" ? data.projectId : undefined;

      // Mirror the route's bulk-op naming: a `{ count }` aggregate has no row
      // to name, so the entry is named after the affected count + entity type.
      if (auditAction.startsWith("BULK_") && typeof data.count === "number") {
        entityName = `${data.count} ${mappedEntityType}`;
      }

      // Special handling for API token operations - use specific audit actions
      let finalAuditAction = auditAction;
      if (parsedPath.model === "apiToken") {
        if (parsedPath.operation === "create") {
          finalAuditAction = "API_KEY_CREATED";
        } else if (parsedPath.operation === "delete") {
          finalAuditAction = "API_KEY_DELETED";
        }
        // Note: revocation check requires requestBody which isn't passed to this helper
      }

      return {
        action: finalAuditAction,
        entityType: mappedEntityType,
        entityId: String(entityId),
        entityName,
        projectId,
        metadata: {
          operation: parsedPath.operation,
          ...(auditAction.startsWith("BULK_") && data.count
            ? { count: data.count }
            : {}),
        },
      };
    }

    it("should construct a CREATE event for a project permission grant", () => {
      const event = constructAuditEvent(
        "POST",
        ["userProjectPermission", "create"],
        200,
        {
          data: { id: 123, userId: "u-1", projectId: 1 },
        }
      );

      expect(event).toEqual({
        action: "CREATE",
        entityType: "UserProjectPermission",
        entityId: "123",
        entityName: undefined,
        projectId: 1,
        metadata: { operation: "create" },
      });
    });

    it("should construct an UPDATE event for a user", () => {
      const event = constructAuditEvent("PATCH", ["user", "update"], 200, {
        data: { id: "u-456", email: "updated@example.com" },
      });

      expect(event).toEqual({
        action: "UPDATE",
        entityType: "User",
        entityId: "u-456",
        entityName: "updated@example.com",
        projectId: undefined,
        metadata: { operation: "update" },
      });
    });

    it("should construct a DELETE event for a project permission", () => {
      const event = constructAuditEvent(
        "DELETE",
        ["userProjectPermission", "delete"],
        200,
        {
          data: { id: 789, userId: "u-1", projectId: 3 },
        }
      );

      expect(event).toEqual({
        action: "DELETE",
        entityType: "UserProjectPermission",
        entityId: "789",
        entityName: undefined,
        projectId: 3,
        metadata: { operation: "delete" },
      });
    });

    it("should construct a BULK_CREATE event with count", () => {
      const event = constructAuditEvent(
        "POST",
        ["userProjectPermission", "createMany"],
        200,
        {
          data: { count: 10 },
        }
      );

      expect(event).toEqual({
        action: "BULK_CREATE",
        entityType: "UserProjectPermission",
        entityId: "createMany-fallback",
        entityName: "10 UserProjectPermission",
        projectId: undefined,
        metadata: { operation: "createMany", count: 10 },
      });
    });

    it("should return null for GET requests", () => {
      const event = constructAuditEvent(
        "GET",
        ["repositoryCases", "findMany"],
        200,
        {
          data: [{ id: 1 }],
        }
      );

      expect(event).toBeNull();
    });

    it("should return null for failed mutations", () => {
      const event = constructAuditEvent(
        "POST",
        ["repositoryCases", "create"],
        500,
        {
          error: "Server error",
        }
      );

      expect(event).toBeNull();
    });

    it("should return null for non-audited entities", () => {
      const event = constructAuditEvent(
        "POST",
        ["verificationToken", "create"],
        200,
        {
          data: { id: 1 },
        }
      );

      expect(event).toBeNull();
    });

    it("should return null for read operations even with POST method", () => {
      // ZenStack uses POST for findMany queries
      const event = constructAuditEvent(
        "POST",
        ["repositoryCases", "findMany"],
        200,
        {
          data: [{ id: 1 }],
        }
      );

      expect(event).toBeNull();
    });

    it("should return null when response has no data", () => {
      const event = constructAuditEvent(
        "POST",
        ["repositoryCases", "create"],
        200,
        {}
      );

      expect(event).toBeNull();
    });

    it("should handle user entity with string id", () => {
      const event = constructAuditEvent("PUT", ["user", "update"], 200, {
        data: { id: "user-uuid-123", email: "updated@example.com" },
      });

      expect(event).toEqual({
        action: "UPDATE",
        entityType: "User",
        entityId: "user-uuid-123",
        entityName: "updated@example.com",
        projectId: undefined,
        metadata: { operation: "update" },
      });
    });

    it("should handle appConfig with key as id", () => {
      const event = constructAuditEvent("POST", ["appConfig", "create"], 200, {
        data: { key: "FEATURE_X_ENABLED", value: "true" },
      });

      expect(event).toEqual({
        action: "CREATE",
        entityType: "AppConfig",
        entityId: "FEATURE_X_ENABLED",
        entityName: "FEATURE_X_ENABLED",
        projectId: undefined,
        metadata: { operation: "create" },
      });
    });

    it("should handle permission entities", () => {
      const event = constructAuditEvent(
        "POST",
        ["userProjectPermission", "create"],
        200,
        {
          data: { id: 100, userId: "user-1", projectId: 5, role: "ADMIN" },
        }
      );

      expect(event).toEqual({
        action: "CREATE",
        entityType: "UserProjectPermission",
        entityId: "100",
        entityName: undefined,
        projectId: 5,
        metadata: { operation: "create" },
      });
    });

    it("should handle BULK_DELETE with count", () => {
      const event = constructAuditEvent(
        "DELETE",
        ["userProjectPermission", "deleteMany"],
        200,
        {
          data: { count: 5 },
        }
      );

      expect(event).toEqual({
        action: "BULK_DELETE",
        entityType: "UserProjectPermission",
        entityId: "deleteMany-fallback",
        entityName: "5 UserProjectPermission",
        projectId: undefined,
        metadata: { operation: "deleteMany", count: 5 },
      });
    });

    it("should use API_KEY_CREATED for apiToken create operations", () => {
      const event = constructAuditEvent("POST", ["apiToken", "create"], 200, {
        data: { id: "token-123", name: "CI Token", tokenPrefix: "tpi_abc" },
      });

      expect(event).toEqual({
        action: "API_KEY_CREATED",
        entityType: "ApiToken",
        entityId: "token-123",
        entityName: "CI Token",
        projectId: undefined,
        metadata: { operation: "create" },
      });
    });

    it("should use API_KEY_DELETED for apiToken delete operations", () => {
      const event = constructAuditEvent("DELETE", ["apiToken", "delete"], 200, {
        data: { id: "token-123", name: "CI Token", tokenPrefix: "tpi_abc" },
      });

      expect(event).toEqual({
        action: "API_KEY_DELETED",
        entityType: "ApiToken",
        entityId: "token-123",
        entityName: "CI Token",
        projectId: undefined,
        metadata: { operation: "delete" },
      });
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Task 4: route-level mode:read enforcement at the ZenStack chokepoint.
// Verifies that innerHandler calls authenticateApiTokenForMethod (NOT the
// bare authenticateApiToken) and that READ_ONLY_TOKEN errors short-circuit
// before any baseDb/baseHandler call. Empty-scopes tokens still pass through.
// ─────────────────────────────────────────────────────────────────────────────
describe("ZenStack chokepoint mode:read enforcement", () => {
  function makeRequest(
    method: string,
    authHeader = "Bearer tpi_test_token"
  ): NextRequest {
    const headers = new Headers();
    headers.set("authorization", authHeader);
    return {
      method,
      headers,
      url: "http://localhost:3000/api/model/repositoryCases/create",
      clone() {
        return this;
      },
      async text() {
        return "";
      },
    } as unknown as NextRequest;
  }

  beforeEach(async () => {
    vi.clearAllMocks();

    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue(null);

    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue("tpi_test_token");

    baseHandlerMock.mockClear();
    baseHandlerMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 1 } }), { status: 200 })
    );
  });

  async function importRoute() {
    return await import("./route");
  }

  it("blocks POST with READ_ONLY_TOKEN errorCode when token has mode:read", async () => {
    const { authenticateApiTokenForMethod, authenticateApiToken } =
      await import("~/lib/api-token-auth");
    (authenticateApiTokenForMethod as any).mockResolvedValue({
      authenticated: false,
      error: "Token is read-only; write operations are not permitted.",
      errorCode: "READ_ONLY_TOKEN",
    });
    const { baseDb } = await import("~/lib/db");
    const { POST } = await importRoute();

    const req = makeRequest("POST");
    const res = await POST(req, {
      params: Promise.resolve({ path: ["repositoryCases", "create"] }),
    });
    const body = await res.json();

    // 403 Forbidden — token is authenticated but lacks write permission. 401
    // would be wrong (semantically "not authenticated") and the E2E spec
    // catches the mismatch.
    expect(res.status).toBe(403);
    expect(body.code).toBe("READ_ONLY_TOKEN");
    // The swap MUST have happened — bare authenticateApiToken not called.
    expect(authenticateApiToken).not.toHaveBeenCalled();
    expect(authenticateApiTokenForMethod).toHaveBeenCalledWith(req);
    // No mutation reached the underlying ZenStack handler.
    expect(baseHandlerMock).not.toHaveBeenCalled();
    // No baseDb write touched.
    expect((baseDb as any).apiToken.update).not.toHaveBeenCalled();
  });

  it("allows POST through to ZenStack handler when token has empty scopes (TOK-06 regression)", async () => {
    const { authenticateApiTokenForMethod, authenticateApiToken } =
      await import("~/lib/api-token-auth");
    (authenticateApiTokenForMethod as any).mockResolvedValue({
      authenticated: true,
      userId: "user-123",
      access: "USER",
      scopes: [],
    });
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({
      id: "user-123",
      email: "u@e.com",
      name: "U",
    });
    const { POST } = await importRoute();

    const req = makeRequest("POST");
    const res = await POST(req, {
      params: Promise.resolve({ path: ["repositoryCases", "create"] }),
    });

    expect(res.status).toBe(200);
    expect(authenticateApiTokenForMethod).toHaveBeenCalledWith(req);
    expect(authenticateApiToken).not.toHaveBeenCalled();
    expect(baseHandlerMock).toHaveBeenCalled();
  });

  it("allows GET through when token has mode:read scope (read allowed)", async () => {
    const { authenticateApiTokenForMethod, authenticateApiToken } =
      await import("~/lib/api-token-auth");
    (authenticateApiTokenForMethod as any).mockResolvedValue({
      authenticated: true,
      userId: "user-123",
      access: "USER",
      scopes: ["mode:read"],
    });
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({
      id: "user-123",
      email: "u@e.com",
      name: "U",
    });
    const { GET } = await importRoute();

    const req = makeRequest("GET");
    const res = await GET(req, {
      params: Promise.resolve({ path: ["repositoryCases", "findMany"] }),
    });

    expect(res.status).toBe(200);
    expect(authenticateApiTokenForMethod).toHaveBeenCalledWith(req);
    expect(authenticateApiToken).not.toHaveBeenCalled();
    expect(baseHandlerMock).toHaveBeenCalled();
  });

  it("verifies the swap: route never calls bare authenticateApiToken", async () => {
    // Independent assertion: across both blocked and allowed flows, the
    // bare authenticateApiToken function must remain uncalled. This is the
    // W-11 verification at the route layer (separate from the file-grep gate
    // documented in the plan acceptance criteria).
    const { authenticateApiTokenForMethod, authenticateApiToken } =
      await import("~/lib/api-token-auth");
    (authenticateApiTokenForMethod as any).mockResolvedValue({
      authenticated: false,
      error: "Invalid API token",
      errorCode: "INVALID_TOKEN",
    });
    const { POST } = await importRoute();

    const req = makeRequest("POST");
    await POST(req, {
      params: Promise.resolve({ path: ["repositoryCases", "create"] }),
    });

    expect(authenticateApiToken).not.toHaveBeenCalled();
    expect(authenticateApiTokenForMethod).toHaveBeenCalled();
  });
});

describe("search sync after step and custom field writes", () => {
  function makeRequest(model: string, body: unknown): NextRequest {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    const json = JSON.stringify(body);
    return {
      method: "PATCH",
      headers,
      url: `http://localhost:3000/api/model/${model}/update`,
      clone() {
        return this;
      },
      async text() {
        return json;
      },
    } as unknown as NextRequest;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U" },
    });
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue(null);
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@e.com",
      name: "U",
    });
    baseHandlerMock.mockClear();
  });

  it.each(["caseFieldValues", "steps"])(
    "reindexes the case a %s write belongs to",
    async (model) => {
      // The written row names its case through testCaseId; reading a
      // repositoryCaseId that doesn't exist left the index stale.
      baseHandlerMock.mockResolvedValue(
        new Response(JSON.stringify({ data: { id: 3, testCaseId: 77 } }), {
          status: 200,
        })
      );
      const { syncRepositoryCaseToElasticsearch } =
        await import("~/services/repositoryCaseSync");
      (syncRepositoryCaseToElasticsearch as any).mockResolvedValue(undefined);

      const { PATCH } = await import("./route");
      await PATCH(makeRequest(model, { where: { id: 3 }, data: {} }), {
        params: Promise.resolve({ path: [model, "update"] }),
      });

      expect(syncRepositoryCaseToElasticsearch).toHaveBeenCalledWith(
        77,
        undefined
      );
    }
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// Review & Approval at the auto-API chokepoint. The route itself only remaps
// the state of a create that asks for a gated state. State changes on existing
// records are checked by writeGatePlugin, inside the frame the route opens
// around the handler (see "model API write gate frame" below).
// ─────────────────────────────────────────────────────────────────────────────
describe("ZenStack chokepoint Review & Approval create-time state remap", () => {
  function makeUpdateRequest(body: unknown): NextRequest {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    const json = JSON.stringify(body);
    return {
      method: "PATCH",
      headers,
      url: "http://localhost:3000/api/model/repositoryCases/update",
      clone() {
        return this;
      },
      async text() {
        return json;
      },
    } as unknown as NextRequest;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U" },
    });
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue(null);
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@e.com",
      name: "U",
    });
    baseHandlerMock.mockClear();
    baseHandlerMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 7 } }), { status: 200 })
    );
  });

  it("sends the handler a create whose gated state was remapped", async () => {
    const { resolveCreateStateRemap } =
      await import("~/lib/services/reviewGate");
    (resolveCreateStateRemap as any).mockResolvedValueOnce(11);

    const { POST } = await import("./route");
    const req = makeUpdateRequest({
      data: {
        name: "Gated",
        project: { connect: { id: 5 } },
        state: { connect: { id: 99 } },
      },
    });
    (req as any).method = "POST";
    await POST(req, {
      params: Promise.resolve({ path: ["repositoryCases", "create"] }),
    });

    expect(baseHandlerMock).toHaveBeenCalled();
    const forwarded = (
      baseHandlerMock.mock.calls[0] as unknown[]
    )[0] as Request;
    const body = JSON.parse(await forwarded.text());
    expect(body.data.state.connect.id).toBe(11);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SessionResults required-result-field guard at the auto-API chokepoint.
// Closes the bypass that the placeholder in
// `.planning/backlog/999.17-session-result-required-field-enforcement/`
// documents: raw-API callers POSTing to /api/model/sessionResults could
// previously skip a server-required Result Field. The handler-level gate
// runs `hasMissingRequiredResultField` before the ZenStack pipeline executes,
// so first-party and raw-API callers go through the same check.
// ─────────────────────────────────────────────────────────────────────────────
describe("ZenStack chokepoint SessionResults required-field gate", () => {
  function makeCreateRequest(body: unknown): NextRequest {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    headers.set("authorization", "Bearer tpi_test_token");
    const json = JSON.stringify(body);
    return {
      method: "POST",
      headers,
      url: "http://localhost:3000/api/model/sessionResults/create",
      clone() {
        return this;
      },
      async text() {
        return json;
      },
    } as unknown as NextRequest;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U" },
    });
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue("tpi_test_token");
    const { authenticateApiTokenForMethod } =
      await import("~/lib/api-token-auth");
    (authenticateApiTokenForMethod as any).mockResolvedValue({
      authenticated: true,
      userId: "user-1",
      access: "USER",
      scopes: [],
    });
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@e.com",
      name: "U",
    });
    baseHandlerMock.mockClear();
    baseHandlerMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 7 } }), { status: 200 })
    );
  });

  function mockSessionLookup(templateId: number) {
    return async () => {
      const { baseDb } = await import("~/lib/db");
      (baseDb as any).sessions = {
        findUnique: vi.fn().mockResolvedValue({ templateId }),
      };
    };
  }

  function mockRequiredFieldAssignments(
    requiredFieldIds: number[]
  ): () => Promise<void> {
    return async () => {
      const { baseDb } = await import("~/lib/db");
      (baseDb as any).templateResultAssignment = {
        findMany: vi
          .fn()
          .mockResolvedValue(
            requiredFieldIds.map((resultFieldId) => ({ resultFieldId }))
          ),
      };
    };
  }

  it("rejects with REQUIRED_FIELDS_MISSING when the body omits any required field", async () => {
    await mockSessionLookup(5)();
    await mockRequiredFieldAssignments([11, 12])();

    const { POST } = await import("./route");
    const req = makeCreateRequest({
      data: {
        sessionId: 100,
        statusId: 2,
        // no resultFieldValues.create
      },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["sessionResults", "create"] }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("REQUIRED_FIELDS_MISSING");
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("leaves a session the caller cannot read to the access rules", async () => {
    await mockSessionLookup(5)();
    await mockRequiredFieldAssignments([11, 12])();
    const unreadable = { sessions: { findFirst: vi.fn(async () => null) } };
    const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");
    (enhanceWithAudit as any).mockResolvedValue(unreadable);
    const { baseDb } = await import("~/lib/db");

    const { POST } = await import("./route");
    const res = await POST(
      makeCreateRequest({ data: { sessionId: 100, statusId: 2 } }),
      { params: Promise.resolve({ path: ["sessionResults", "create"] }) }
    );

    expect(unreadable.sessions.findFirst).toHaveBeenCalledWith({
      where: { id: 100 },
      select: { id: true },
    });
    expect((baseDb as any).sessions.findUnique).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    expect(baseHandlerMock).toHaveBeenCalledTimes(1);
  });

  it("rejects when only some required fields are supplied", async () => {
    await mockSessionLookup(5)();
    await mockRequiredFieldAssignments([11, 12])();

    const { POST } = await import("./route");
    const req = makeCreateRequest({
      data: {
        sessionId: 100,
        statusId: 2,
        resultFieldValues: { create: [{ fieldId: 11, value: "x" }] },
      },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["sessionResults", "create"] }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("REQUIRED_FIELDS_MISSING");
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("passes through to baseHandler when every required field is supplied via nested create", async () => {
    await mockSessionLookup(5)();
    await mockRequiredFieldAssignments([11, 12])();

    const { POST } = await import("./route");
    const req = makeCreateRequest({
      data: {
        sessionId: 100,
        statusId: 2,
        resultFieldValues: {
          create: [
            { fieldId: 11, value: "a" },
            { fieldId: 12, value: "b" },
          ],
        },
      },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["sessionResults", "create"] }),
    });

    expect(res.status).toBe(200);
    expect(baseHandlerMock).toHaveBeenCalled();
  });

  it("passes through when the template has no required fields", async () => {
    await mockSessionLookup(5)();
    await mockRequiredFieldAssignments([])();

    const { POST } = await import("./route");
    const req = makeCreateRequest({
      data: { sessionId: 100, statusId: 2 },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["sessionResults", "create"] }),
    });

    expect(res.status).toBe(200);
    expect(baseHandlerMock).toHaveBeenCalled();
  });

  it("passes through when sessionId is missing (ZenStack will reject schema-wise)", async () => {
    await mockSessionLookup(5)();
    await mockRequiredFieldAssignments([11])();

    const { POST } = await import("./route");
    const req = makeCreateRequest({ data: { statusId: 2 } });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["sessionResults", "create"] }),
    });

    expect(res.status).toBe(200);
    expect(baseHandlerMock).toHaveBeenCalled();
  });

  it("accepts the `session: { connect: { id } }` body shape (treated same as sessionId)", async () => {
    await mockSessionLookup(5)();
    await mockRequiredFieldAssignments([11])();

    const { POST } = await import("./route");
    const req = makeCreateRequest({
      data: {
        session: { connect: { id: 100 } },
        statusId: 2,
        resultFieldValues: { create: [{ fieldId: 11, value: "x" }] },
      },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["sessionResults", "create"] }),
    });

    expect(res.status).toBe(200);
    expect(baseHandlerMock).toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SamlConfiguration cert normalization (defense-in-depth normalize-on-save).
// The admin SSO form writes the IdP cert through the generated RPC hooks, so
// this route is the universal mutation seam. A cert whose PEM newlines were
// collapsed to spaces must be re-emitted as canonical PEM before it reaches
// the ZenStack handler (and the DB), matching the normalize-on-use path in
// createSAMLClient.
// ─────────────────────────────────────────────────────────────────────────────
describe("ZenStack chokepoint audit before/after diff capture", () => {
  function makeRequest(
    model: string,
    operation: string,
    body: unknown
  ): NextRequest {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    const method =
      operation === "create"
        ? "POST"
        : operation === "delete"
          ? "DELETE"
          : "PATCH";
    // ZenStack RPC carries a delete's `where` in the ?q= query param with no
    // request body — mirror that so the shim's deleted-row capture is exercised.
    const isDelete = operation === "delete";
    const url = isDelete
      ? `http://localhost:3000/api/model/${model}/${operation}?q=${encodeURIComponent(
          JSON.stringify(body)
        )}`
      : `http://localhost:3000/api/model/${model}/${operation}`;
    const json = isDelete ? "" : JSON.stringify(body);
    return {
      method,
      headers,
      url,
      clone() {
        return this;
      },
      async text() {
        return json;
      },
    } as unknown as NextRequest;
  }

  async function run(
    model: string,
    operation: string,
    body: unknown,
    responseData: unknown
  ) {
    const route = await import("./route");
    const handler =
      operation === "create"
        ? route.POST
        : operation === "delete"
          ? route.DELETE
          : route.PATCH;
    baseHandlerMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: responseData }), { status: 200 })
    );
    return handler(makeRequest(model, operation, body), {
      params: Promise.resolve({ path: [model, operation] }),
    });
  }

  let captureAuditEvent: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U", access: "ADMIN" },
    });
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue(null);
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@e.com",
      name: "U",
      access: "ADMIN",
    });
    const auditLog = await import("~/lib/services/auditLog");
    captureAuditEvent = auditLog.captureAuditEvent as ReturnType<typeof vi.fn>;
  });

  it("records the changed fields for a real UPDATE", async () => {
    const { baseDb } = await import("~/lib/db");
    const row = { userId: "user-2", projectId: 3 };
    (baseDb as any).userProjectPermission = {
      findFirst: vi
        .fn()
        .mockResolvedValueOnce({ ...row, accessType: "READ" }) // pre-snapshot
        .mockResolvedValueOnce({ ...row, accessType: "WRITE" }), // after-read
    };

    const res = await run(
      "userProjectPermission",
      "update",
      {
        where: { userId_projectId: row },
        data: { accessType: "WRITE" },
      },
      row
    );

    expect(res.status).toBe(200);
    expect(
      (baseDb as any).userProjectPermission.findFirst
    ).toHaveBeenNthCalledWith(2, { where: row });
    expect(captureAuditEvent).toHaveBeenCalledTimes(1);
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        entityType: "UserProjectPermission",
        changes: { accessType: { old: "READ", new: "WRITE" } },
      })
    );
  });

  it("reads a row whose key of two fields the update changed by its new key", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).userProjectPermission = {
      findFirst: vi
        .fn()
        .mockResolvedValueOnce({
          userId: "user-2",
          projectId: 3,
          accessType: "READ",
        })
        .mockResolvedValueOnce({
          userId: "user-3",
          projectId: 3,
          accessType: "READ",
        }),
    };

    const res = await run(
      "userProjectPermission",
      "update",
      {
        where: { userId_projectId: { userId: "user-2", projectId: 3 } },
        data: { userId: "user-3" },
      },
      { userId: "user-3", projectId: 3 }
    );

    expect(res.status).toBe(200);
    const { findFirst } = (baseDb as any).userProjectPermission;
    expect(findFirst).toHaveBeenNthCalledWith(1, {
      where: { userId: "user-2", projectId: 3 },
    });
    expect(findFirst).toHaveBeenNthCalledWith(2, {
      where: { userId: "user-3", projectId: 3 },
    });
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        changes: { userId: { old: "user-2", new: "user-3" } },
      })
    );
  });

  it("suppresses a no-op UPDATE (empty diff) instead of logging an empty row", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).userProjectPermission = {
      findFirst: vi
        .fn()
        .mockResolvedValueOnce({ id: 1, accessType: "READ" }) // pre-snapshot
        .mockResolvedValueOnce({ id: 1, accessType: "READ" }), // after-read (unchanged)
    };

    const res = await run(
      "userProjectPermission",
      "update",
      {
        where: { userId_projectId: { userId: "user-2", projectId: 3 } },
        data: { accessType: "READ" },
      },
      { id: 1 }
    );

    expect(res.status).toBe(200);
    expect(captureAuditEvent).not.toHaveBeenCalled();
  });

  it("diffs a BigInt column on UPDATE without throwing it away", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).userProjectPermission = {
      findFirst: vi
        .fn()
        .mockResolvedValueOnce({ id: 1, quota: 100n })
        .mockResolvedValueOnce({ id: 1, quota: 200n }),
    };

    const res = await run(
      "userProjectPermission",
      "update",
      {
        where: { userId_projectId: { userId: "user-2", projectId: 3 } },
        data: { quota: "200" },
      },
      { id: 1 }
    );

    expect(res.status).toBe(200);
    expect(captureAuditEvent).toHaveBeenCalledTimes(1);
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        changes: { quota: { old: "100", new: "200" } },
      })
    );
  });

  it("records created field values for a CREATE", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).userProjectPermission = { findFirst: vi.fn() };

    const res = await run(
      "userProjectPermission",
      "create",
      { data: { accessType: "WRITE" } },
      { id: 9, accessType: "WRITE", isDeleted: false }
    );

    expect(res.status).toBe(200);
    expect(captureAuditEvent).toHaveBeenCalledTimes(1);
    const event = (captureAuditEvent.mock.calls[0] as unknown[])[0] as any;
    expect(event.action).toBe("CREATE");
    expect(event.entityType).toBe("UserProjectPermission");
    expect(event.changes.accessType).toEqual({ old: null, new: "WRITE" });
    expect(event.changes.id).toEqual({ old: null, new: 9 });
  });

  it("emits SSO_CONFIG_CHANGED named from the provider name on an ssoProvider write", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).ssoProvider = { findFirst: vi.fn() };

    const res = await run(
      "ssoProvider",
      "create",
      { data: { name: "saml-okta", type: "SAML" } },
      { id: "sso-1", name: "saml-okta", type: "SAML" }
    );

    expect(res.status).toBe(200);
    expect(captureAuditEvent).toHaveBeenCalledTimes(1);
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "SSO_CONFIG_CHANGED",
        entityType: "SsoProvider",
        entityName: "saml-okta",
      })
    );
  });

  it("emits PASSKEY_REMOVED naming the passkey and its owner when one is deleted", async () => {
    const { baseDb } = await import("~/lib/db");
    const removed = { id: "passkey-1", name: "MacBook", userId: "user-2" };
    (baseDb as any).passkey = {
      findFirst: vi.fn().mockResolvedValue(removed),
    };

    const res = await run(
      "passkey",
      "delete",
      { where: { id: "passkey-1" } },
      removed
    );

    expect(res.status).toBe(200);
    expect(captureAuditEvent).toHaveBeenCalledTimes(1);
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "PASSKEY_REMOVED",
        entityType: "Passkey",
        entityId: "passkey-1",
        entityName: "MacBook",
        metadata: expect.objectContaining({ passkeyOwnerId: "user-2" }),
      })
    );
  });

  it("emits SYSTEM_CONFIG_CHANGED on an appConfig write", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).appConfig = { findFirst: vi.fn() };

    const res = await run(
      "appConfig",
      "create",
      { data: { key: "FEATURE_X", value: true } },
      { key: "FEATURE_X", value: true }
    );

    expect(res.status).toBe(200);
    expect(captureAuditEvent).toHaveBeenCalledTimes(1);
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "SYSTEM_CONFIG_CHANGED",
        entityType: "AppConfig",
        entityName: "FEATURE_X",
      })
    );
  });

  it("reads the row before an audited write by the key its where names, and by nothing else of it", async () => {
    const { baseDb } = await import("~/lib/db");
    const removed = { id: "passkey-1", name: "MacBook", userId: "user-1" };
    (baseDb as any).passkey = {
      findFirst: vi.fn().mockResolvedValue(removed),
      findUnique: vi.fn().mockResolvedValue(removed),
    };

    const res = await run(
      "passkey",
      "delete",
      {
        where: {
          id: "passkey-1",
          user: { email: { startsWith: "someone" } },
        },
      },
      removed
    );

    expect(res.status).toBe(200);
    expect((baseDb as any).passkey.findUnique).not.toHaveBeenCalled();
    expect((baseDb as any).passkey.findFirst).toHaveBeenCalledTimes(1);
    expect((baseDb as any).passkey.findFirst).toHaveBeenCalledWith({
      where: { id: "passkey-1" },
    });
  });

  it("reads the row before an audited update by another unique key of the model, and after it by the row's id", async () => {
    const { baseDb } = await import("~/lib/db");
    const before = { id: "aed-1", domain: "example.com", enabled: true };
    (baseDb as any).allowedEmailDomain = {
      findFirst: vi.fn().mockResolvedValueOnce(before).mockResolvedValueOnce({
        id: "aed-1",
        domain: "example.org",
        enabled: false,
      }),
      findUnique: vi.fn(),
    };

    const res = await run(
      "allowedEmailDomain",
      "update",
      {
        where: { domain: "example.com", creator: { email: { contains: "a" } } },
        data: { domain: "example.org", enabled: false },
      },
      { id: "aed-1" }
    );

    expect(res.status).toBe(200);
    const { findFirst, findUnique } = (baseDb as any).allowedEmailDomain;
    expect(findUnique).not.toHaveBeenCalled();
    expect(findFirst).toHaveBeenCalledTimes(2);
    expect(findFirst).toHaveBeenNthCalledWith(1, {
      where: { domain: "example.com" },
    });
    expect(findFirst).toHaveBeenNthCalledWith(2, { where: { id: "aed-1" } });
    expect(captureAuditEvent).toHaveBeenCalledTimes(1);
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "UPDATE",
        entityType: "AllowedEmailDomain",
        changes: {
          domain: { old: "example.com", new: "example.org" },
          enabled: { old: true, new: false },
        },
      })
    );
  });

  it("reads the row after an update by the id the handler answered with, also where the update changed that id", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).appConfig = {
      findFirst: vi
        .fn()
        .mockResolvedValueOnce({ key: "FEATURE_A", value: true })
        .mockResolvedValueOnce({ key: "FEATURE_B", value: true }),
    };

    const res = await run(
      "appConfig",
      "update",
      { where: { key: "FEATURE_A" }, data: { key: "FEATURE_B" } },
      { key: "FEATURE_B", value: true }
    );

    expect(res.status).toBe(200);
    const { findFirst } = (baseDb as any).appConfig;
    expect(findFirst).toHaveBeenNthCalledWith(1, {
      where: { key: "FEATURE_A" },
    });
    expect(findFirst).toHaveBeenNthCalledWith(2, {
      where: { key: "FEATURE_B" },
    });
    expect(captureAuditEvent).toHaveBeenCalledTimes(1);
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: { key: { old: "FEATURE_A", new: "FEATURE_B" } },
      })
    );
  });

  it("records an update whose row is not found again after the write, without values", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).allowedEmailDomain = {
      findFirst: vi
        .fn()
        .mockResolvedValueOnce({
          id: "aed-1",
          domain: "example.com",
          enabled: true,
        })
        .mockResolvedValueOnce(null),
    };

    const res = await run(
      "allowedEmailDomain",
      "update",
      { where: { id: "aed-1" }, data: { enabled: false } },
      { id: "aed-1" }
    );

    expect(res.status).toBe(200);
    expect((baseDb as any).allowedEmailDomain.findFirst).toHaveBeenCalledTimes(
      2
    );
    expect(captureAuditEvent).toHaveBeenCalledTimes(1);
    const event = (captureAuditEvent.mock.calls[0] as unknown[])[0] as any;
    expect(event.action).toBe("UPDATE");
    expect(event.entityType).toBe("AllowedEmailDomain");
    expect(event.changes).toBeUndefined();
  });

  it("records an update that changes the id when the answer carries no id", async () => {
    const { baseDb } = await import("~/lib/db");
    let renamed = false;
    (baseDb as any).appConfig = {
      findFirst: vi.fn(async ({ where }: any) =>
        where.key === "FEATURE_A" && !renamed
          ? { key: "FEATURE_A", value: true }
          : null
      ),
    };
    baseHandlerMock.mockImplementationOnce(async () => {
      renamed = true;
      return new Response(JSON.stringify({ data: { value: true } }), {
        status: 200,
      });
    });
    const route = await import("./route");

    const res = await route.PATCH(
      makeRequest("appConfig", "update", {
        where: { key: "FEATURE_A" },
        data: { key: "FEATURE_B" },
        select: { value: true },
      }),
      { params: Promise.resolve({ path: ["appConfig", "update"] }) }
    );

    expect(res.status).toBe(200);
    expect(captureAuditEvent).toHaveBeenCalledTimes(1);
    const event = (captureAuditEvent.mock.calls[0] as unknown[])[0] as any;
    expect(event.entityType).toBe("AppConfig");
    expect(event.changes).toBeUndefined();
  });

  it("reads the row after an update by the id of the row read before it when the answer carries no id", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).allowedEmailDomain = {
      findFirst: vi
        .fn()
        .mockResolvedValueOnce({
          id: "aed-1",
          domain: "example.com",
          enabled: true,
        })
        .mockResolvedValueOnce({
          id: "aed-1",
          domain: "example.org",
          enabled: true,
        }),
    };

    const res = await run(
      "allowedEmailDomain",
      "update",
      { where: { domain: "example.com" }, data: { domain: "example.org" } },
      { enabled: true }
    );

    expect(res.status).toBe(200);
    expect(
      (baseDb as any).allowedEmailDomain.findFirst
    ).toHaveBeenNthCalledWith(2, { where: { id: "aed-1" } });
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: { domain: { old: "example.com", new: "example.org" } },
      })
    );
  });

  it.each([
    ["no key", { user: { email: { startsWith: "someone" } } }],
    ["a filter in place of the key", { id: { in: ["passkey-9"] } }],
    [
      "a filter in place of another unique key",
      { credentialId: { startsWith: "cred" } },
    ],
    ["half of a key of two fields", { userId_projectId: { userId: "user-2" } }],
  ])(
    "reads no row before a write whose where names %s",
    async (_case, where) => {
      const { baseDb } = await import("~/lib/db");
      const other = { id: "passkey-9", name: "Other" };
      const model =
        "userId_projectId" in where ? "userProjectPermission" : "passkey";
      (baseDb as any)[model] = {
        findFirst: vi.fn().mockResolvedValue(other),
        findUnique: vi.fn().mockResolvedValue(other),
      };

      const res = await run(model, "delete", { where }, { id: "passkey-1" });

      expect(res.status).toBe(200);
      expect((baseDb as any)[model].findFirst).not.toHaveBeenCalled();
      expect((baseDb as any)[model].findUnique).not.toHaveBeenCalled();
      for (const [event] of captureAuditEvent.mock.calls as any[]) {
        expect(JSON.stringify(event)).not.toContain("Other");
      }
    }
  );

  const deleteRequest = (url: string, body = ""): NextRequest => {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    return {
      method: "DELETE",
      headers,
      url,
      clone() {
        return this;
      },
      async text() {
        return body;
      },
    } as unknown as NextRequest;
  };
  const q = (args: unknown) => encodeURIComponent(JSON.stringify(args));

  it("goes by the query of a DELETE alone: a body sent along names no row", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).passkey = {
      findFirst: vi.fn(async ({ where }: any) => ({
        id: where.id,
        name: where.id === "passkey-own" ? "Own" : "Other",
      })),
    };
    const route = await import("./route");
    baseHandlerMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { id: "passkey-own" } }), {
        status: 200,
      })
    );

    const res = await route.DELETE(
      deleteRequest(
        `http://localhost:3000/api/model/passkey/delete?q=${q({ where: { id: "passkey-own" } })}`,
        JSON.stringify({ where: { id: "passkey-other" } })
      ),
      { params: Promise.resolve({ path: ["passkey", "delete"] }) }
    );

    expect(res.status).toBe(200);
    expect((baseDb as any).passkey.findFirst).toHaveBeenCalledTimes(1);
    expect((baseDb as any).passkey.findFirst).toHaveBeenCalledWith({
      where: { id: "passkey-own" },
    });
    for (const [event] of captureAuditEvent.mock.calls as any[]) {
      expect(JSON.stringify(event)).not.toContain("Other");
    }
  });

  it("refuses a DELETE that carries its query twice, before the handler", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).passkey = { findFirst: vi.fn() };
    const route = await import("./route");
    baseHandlerMock.mockClear();

    const res = await route.DELETE(
      deleteRequest(
        `http://localhost:3000/api/model/passkey/delete?q=&q=${q({ where: { id: "passkey-own" } })}`
      ),
      { params: Promise.resolve({ path: ["passkey", "delete"] }) }
    );

    expect(res.status).toBe(400);
    expect((baseDb as any).passkey.findFirst).not.toHaveBeenCalled();
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("captures the removed row's values on a hard DELETE (where from ?q=)", async () => {
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).userProjectPermission = {
      findFirst: vi.fn().mockResolvedValueOnce({ id: 1, accessType: "WRITE" }),
    };

    const res = await run(
      "userProjectPermission",
      "delete",
      { where: { userId_projectId: { userId: "user-2", projectId: 3 } } },
      { id: 1, accessType: "WRITE" }
    );

    expect(res.status).toBe(200);
    expect(
      (baseDb as any).userProjectPermission.findFirst
    ).toHaveBeenCalledWith({
      where: { userId: "user-2", projectId: 3 },
    });
    expect(captureAuditEvent).toHaveBeenCalledTimes(1);
    expect(captureAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "DELETE",
        entityType: "UserProjectPermission",
        changes: expect.objectContaining({
          accessType: { old: "WRITE", new: null },
        }),
      })
    );
  });
});

describe("ZenStack chokepoint SamlConfiguration cert normalization", () => {
  // 48 raw bytes → exactly 64 base64 chars (one PEM line).
  const CERT_BODY = Buffer.from("x".repeat(48)).toString("base64");
  const CANONICAL_PEM = `-----BEGIN CERTIFICATE-----\n${CERT_BODY}\n-----END CERTIFICATE-----\n`;
  const MANGLED = `-----BEGIN CERTIFICATE----- ${CERT_BODY} -----END CERTIFICATE-----`;

  function makeRequest(
    method: string,
    operation: string,
    body: unknown
  ): NextRequest {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    const json = JSON.stringify(body);
    return {
      method,
      headers,
      url: `http://localhost:3000/api/model/samlConfiguration/${operation}`,
      clone() {
        return this;
      },
      async text() {
        return json;
      },
    } as unknown as NextRequest;
  }

  async function forwardedBody(): Promise<any> {
    expect(baseHandlerMock).toHaveBeenCalled();
    const forwardedReq = (
      baseHandlerMock.mock.calls[0] as unknown[]
    )[0] as Request;
    return JSON.parse(await forwardedReq.text());
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U", access: "ADMIN" },
    });
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue(null);
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@e.com",
      name: "U",
      access: "ADMIN",
    });
    // The audited-update path takes a best-effort before/after snapshot of the
    // row; stub it so the test output stays clean (the value is irrelevant to
    // the cert-normalization assertions).
    (baseDb as any).samlConfiguration = {
      findUnique: vi.fn().mockResolvedValue(null),
    };
    baseHandlerMock.mockClear();
    baseHandlerMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 7 } }), { status: 200 })
    );
  });

  it("normalizes the space-mangled cert on create before forwarding", async () => {
    const { POST } = await import("./route");
    const req = makeRequest("POST", "create", {
      data: { providerId: "p1", entryPoint: "https://idp", cert: MANGLED },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["samlConfiguration", "create"] }),
    });

    expect(res.status).toBe(200);
    const body = await forwardedBody();
    expect(body.data.cert).toBe(CANONICAL_PEM);
    // Untouched fields are preserved.
    expect(body.data.providerId).toBe("p1");
  });

  it("normalizes the cert in both branches of an upsert", async () => {
    const { POST } = await import("./route");
    const req = makeRequest("POST", "upsert", {
      where: { providerId: "p1" },
      create: { providerId: "p1", cert: MANGLED },
      update: { cert: MANGLED },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["samlConfiguration", "upsert"] }),
    });

    expect(res.status).toBe(200);
    const body = await forwardedBody();
    expect(body.create.cert).toBe(CANONICAL_PEM);
    expect(body.update.cert).toBe(CANONICAL_PEM);
  });

  it("passes through unchanged when the write carries no cert", async () => {
    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", "update", {
      where: { id: 7 },
      data: { entryPoint: "https://idp/new" },
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["samlConfiguration", "update"] }),
    });

    expect(res.status).toBe(200);
    const body = await forwardedBody();
    expect(body.data).toEqual({ entryPoint: "https://idp/new" });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Configuration-group membership guard. `configurationGroupId` links runs /
// sessions that cover the same logical work across configurations, and is now
// editable after the fact — so the generic RPC route is the write path and the
// invariants (one project per group, uuid-or-null, addressable targets) are
// enforced here, on update, updateMany AND upsert.
// ─────────────────────────────────────────────────────────────────────────────
describe("ZenStack chokepoint configuration-group guard", () => {
  const GROUP_A = "11111111-1111-4111-8111-111111111111";
  const GROUP_B = "22222222-2222-4222-8222-222222222222";

  type GroupRow = {
    id: number;
    projectId: number;
    configurationGroupId: string | null;
    isDeleted: boolean;
  };

  function installTable(db: any, model: string, rows: GroupRow[]) {
    const matches = (r: GroupRow, where: any): boolean => {
      if (!where) return true;
      if (where.id !== undefined) {
        if (typeof where.id === "object" && Array.isArray(where.id.in)) {
          if (!where.id.in.includes(r.id)) return false;
        } else if (r.id !== where.id) {
          return false;
        }
      }
      if (
        where.configurationGroupId !== undefined &&
        r.configurationGroupId !== where.configurationGroupId
      ) {
        return false;
      }
      if (where.isDeleted !== undefined && r.isDeleted !== where.isDeleted) {
        return false;
      }
      return true;
    };
    const delegate = {
      findUnique: vi.fn(async ({ where }: any) => {
        const hit = rows.find((r) => matches(r, where));
        return hit ? { ...hit } : null;
      }),
      findMany: vi.fn(async ({ where, take }: any) => {
        const hits = rows
          .filter((r) => matches(r, where))
          .map((r) => ({ ...r }));
        return typeof take === "number" ? hits.slice(0, take) : hits;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const hit = rows.find((r) => r.id === where.id);
        if (hit) Object.assign(hit, data);
        return hit ? { ...hit } : null;
      }),
    };
    db[model] = delegate;
    return delegate;
  }

  function makeRequest(
    method: string,
    pathSegments: string[],
    body: unknown
  ): NextRequest {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    const json = JSON.stringify(body);
    return {
      method,
      headers,
      url: `http://localhost:3000/api/model/${pathSegments.join("/")}`,
      clone() {
        return this;
      },
      async text() {
        return json;
      },
    } as unknown as NextRequest;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U" },
    });
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue(null);
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@e.com",
      name: "U",
    });
    baseHandlerMock.mockClear();
    baseHandlerMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 1 } }), { status: 200 })
    );
    // The caller can read the records each test installs.
    const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");
    (enhanceWithAudit as any).mockResolvedValue(baseDb);
  });

  it("leaves a record the caller cannot read out of the check", async () => {
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "testRuns", [
      { id: 1, projectId: 7, configurationGroupId: null, isDeleted: false },
      { id: 2, projectId: 8, configurationGroupId: GROUP_A, isDeleted: false },
    ]);
    const unreadable = { testRuns: { findMany: vi.fn(async () => []) } };
    const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");
    (enhanceWithAudit as any).mockResolvedValue(unreadable);

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["testRuns", "update"], {
      where: { id: 1 },
      data: { configurationGroupId: GROUP_A },
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["testRuns", "update"] }),
    });

    expect(unreadable.testRuns.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: [1] } } })
    );
    expect(res.status).not.toBe(400);
    expect(baseHandlerMock).toHaveBeenCalledTimes(1);
  });

  it("still counts a named record the caller cannot read as a member of its group", async () => {
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "testRuns", [
      { id: 1, projectId: 7, configurationGroupId: null, isDeleted: false },
      { id: 2, projectId: 8, configurationGroupId: GROUP_A, isDeleted: false },
      { id: 3, projectId: 8, configurationGroupId: GROUP_A, isDeleted: false },
    ]);
    const own = {
      testRuns: {
        findMany: vi.fn(async () => [
          { id: 1, projectId: 7, configurationGroupId: null },
        ]),
      },
    };
    const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");
    (enhanceWithAudit as any).mockResolvedValue(own);

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["testRuns", "updateMany"], {
      where: { id: { in: [1, 2, 3] } },
      data: { configurationGroupId: GROUP_A },
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["testRuns", "updateMany"] }),
    });

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("CONFIGURATION_GROUP_INVALID");
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("rejects a cross-project join on update and skips baseHandler", async () => {
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "testRuns", [
      { id: 1, projectId: 7, configurationGroupId: null, isDeleted: false },
      { id: 2, projectId: 8, configurationGroupId: GROUP_A, isDeleted: false },
    ]);

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["testRuns", "update"], {
      where: { id: 1 },
      data: { configurationGroupId: GROUP_A },
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["testRuns", "update"] }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("CONFIGURATION_GROUP_INVALID");
    expect(body.error.message).toMatch(/same project/);
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("allows a same-project join on update", async () => {
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "testRuns", [
      { id: 1, projectId: 7, configurationGroupId: null, isDeleted: false },
      { id: 2, projectId: 7, configurationGroupId: GROUP_A, isDeleted: false },
    ]);

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["testRuns", "update"], {
      where: { id: 1 },
      data: { configurationGroupId: GROUP_A },
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["testRuns", "update"] }),
    });

    expect(res.status).toBe(200);
    expect(baseHandlerMock).toHaveBeenCalled();
  });

  it("gates the upsert update-branch (sessions)", async () => {
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "sessions", [
      { id: 1, projectId: 7, configurationGroupId: null, isDeleted: false },
      { id: 2, projectId: 9, configurationGroupId: GROUP_A, isDeleted: false },
    ]);

    const { POST } = await import("./route");
    const req = makeRequest("POST", ["sessions", "upsert"], {
      where: { id: 1 },
      create: { name: "fresh" },
      update: { configurationGroupId: GROUP_A },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["sessions", "upsert"] }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("CONFIGURATION_GROUP_INVALID");
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("gates updateMany with an { in: [...] } target list", async () => {
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "testRuns", [
      { id: 1, projectId: 7, configurationGroupId: null, isDeleted: false },
      { id: 2, projectId: 8, configurationGroupId: null, isDeleted: false },
    ]);

    const { POST } = await import("./route");
    const req = makeRequest("POST", ["testRuns", "updateMany"], {
      where: { id: { in: [1, 2] } },
      data: { configurationGroupId: GROUP_A },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["testRuns", "updateMany"] }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.message).toMatch(/same project/);
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("rejects a non-null assignment whose targets are an opaque filter", async () => {
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "testRuns", []);

    const { POST } = await import("./route");
    const req = makeRequest("POST", ["testRuns", "updateMany"], {
      where: { projectId: 7 },
      data: { configurationGroupId: GROUP_A },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["testRuns", "updateMany"] }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.message).toMatch(/specific records/);
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("rejects a non-uuid group id", async () => {
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "testRuns", [
      { id: 1, projectId: 7, configurationGroupId: null, isDeleted: false },
    ]);

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["testRuns", "update"], {
      where: { id: 1 },
      data: { configurationGroupId: "not-a-uuid" },
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["testRuns", "update"] }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.message).toMatch(/UUID/);
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("matches the model case-insensitively (TestRuns path casing)", async () => {
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "testRuns", [
      { id: 1, projectId: 7, configurationGroupId: null, isDeleted: false },
      { id: 2, projectId: 8, configurationGroupId: GROUP_A, isDeleted: false },
    ]);

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["TestRuns", "update"], {
      where: { id: 1 },
      data: { configurationGroupId: GROUP_A },
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["TestRuns", "update"] }),
    });

    expect(res.status).toBe(400);
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("pays no query cost when the payload does not touch the field", async () => {
    const { baseDb } = await import("~/lib/db");
    const delegate = installTable(baseDb as any, "testRuns", [
      { id: 1, projectId: 7, configurationGroupId: GROUP_A, isDeleted: false },
      { id: 2, projectId: 7, configurationGroupId: GROUP_A, isDeleted: false },
    ]);

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["testRuns", "update"], {
      where: { id: 1 },
      data: { name: "renamed" },
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["testRuns", "update"] }),
    });

    expect(res.status).toBe(200);
    expect(delegate.findMany).not.toHaveBeenCalled();
    expect(delegate.update).not.toHaveBeenCalled();
  });

  it("auto-dissolves the lone survivor after a member clears its group", async () => {
    const { baseDb } = await import("~/lib/db");
    const rows: GroupRow[] = [
      { id: 1, projectId: 7, configurationGroupId: GROUP_A, isDeleted: false },
      { id: 2, projectId: 7, configurationGroupId: GROUP_A, isDeleted: false },
    ];
    const delegate = installTable(baseDb as any, "testRuns", rows);
    // Stand in for the real write the handler would have committed.
    baseHandlerMock.mockImplementation(async () => {
      rows[0].configurationGroupId = null;
      return new Response(JSON.stringify({ data: { id: 1 } }), { status: 200 });
    });

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["testRuns", "update"], {
      where: { id: 1 },
      data: { configurationGroupId: null },
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["testRuns", "update"] }),
    });

    expect(res.status).toBe(200);
    expect(delegate.update).toHaveBeenCalledWith({
      where: { id: 2 },
      data: { configurationGroupId: null },
    });
    expect(rows[1].configurationGroupId).toBeNull();
  });

  it("dissolves no group for a named record the caller cannot read", async () => {
    const { baseDb } = await import("~/lib/db");
    // A lone member, in a project the caller cannot open.
    const rows: GroupRow[] = [
      { id: 2, projectId: 8, configurationGroupId: GROUP_A, isDeleted: false },
    ];
    const delegate = installTable(baseDb as any, "testRuns", rows);
    const unreadable = { testRuns: { findMany: vi.fn(async () => []) } };
    const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");
    (enhanceWithAudit as any).mockResolvedValue(unreadable);
    // What the access rules answer a write that matched no row.
    baseHandlerMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { count: 0 } }), { status: 200 })
    );

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["testRuns", "updateMany"], {
      where: { id: { in: [2] } },
      data: { configurationGroupId: null },
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["testRuns", "updateMany"] }),
    });

    expect(res.status).toBe(200);
    expect(unreadable.testRuns.findMany).toHaveBeenCalled();
    expect(delegate.update).not.toHaveBeenCalled();
    expect(rows[0].configurationGroupId).toBe(GROUP_A);
  });

  it("leaves a 3-member group intact when one member clears its group", async () => {
    const { baseDb } = await import("~/lib/db");
    const rows: GroupRow[] = [
      { id: 1, projectId: 7, configurationGroupId: GROUP_A, isDeleted: false },
      { id: 2, projectId: 7, configurationGroupId: GROUP_A, isDeleted: false },
      { id: 3, projectId: 7, configurationGroupId: GROUP_A, isDeleted: false },
    ];
    const delegate = installTable(baseDb as any, "testRuns", rows);
    baseHandlerMock.mockImplementation(async () => {
      rows[0].configurationGroupId = null;
      return new Response(JSON.stringify({ data: { id: 1 } }), { status: 200 });
    });

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["testRuns", "update"], {
      where: { id: 1 },
      data: { configurationGroupId: null },
    });
    await PATCH(req, {
      params: Promise.resolve({ path: ["testRuns", "update"] }),
    });

    expect(delegate.update).not.toHaveBeenCalled();
    expect(rows[1].configurationGroupId).toBe(GROUP_A);
    expect(rows[2].configurationGroupId).toBe(GROUP_A);
  });

  it("auto-dissolves the lone survivor after a member is soft-deleted", async () => {
    const { baseDb } = await import("~/lib/db");
    const rows: GroupRow[] = [
      { id: 1, projectId: 7, configurationGroupId: GROUP_B, isDeleted: false },
      { id: 2, projectId: 7, configurationGroupId: GROUP_B, isDeleted: false },
    ];
    const delegate = installTable(baseDb as any, "sessions", rows);
    baseHandlerMock.mockImplementation(async () => {
      rows[0].isDeleted = true;
      return new Response(JSON.stringify({ data: { id: 1 } }), { status: 200 });
    });

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["sessions", "update"], {
      where: { id: 1 },
      data: { isDeleted: true },
    });
    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["sessions", "update"] }),
    });

    expect(res.status).toBe(200);
    expect(delegate.update).toHaveBeenCalledWith({
      where: { id: 2 },
      data: { configurationGroupId: null },
    });
  });

  it("rejects a create that reaches into another project's group", async () => {
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "testRuns", [
      { id: 9, projectId: 8, configurationGroupId: GROUP_A, isDeleted: false },
      { id: 10, projectId: 8, configurationGroupId: GROUP_A, isDeleted: false },
    ]);

    const { POST } = await import("./route");
    const req = makeRequest("POST", ["testRuns", "create"], {
      data: { name: "run", projectId: 7, configurationGroupId: GROUP_A },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["testRuns", "create"] }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("CONFIGURATION_GROUP_INVALID");
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("rejects an upsert whose create branch reaches into another project's group", async () => {
    // `upsert` carries its own create payload, which runs whenever `where`
    // matches nothing — the same rule as `create` has to reach it.
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "testRuns", [
      { id: 9, projectId: 8, configurationGroupId: GROUP_A, isDeleted: false },
      { id: 10, projectId: 8, configurationGroupId: GROUP_A, isDeleted: false },
    ]);

    const { POST } = await import("./route");
    const req = makeRequest("POST", ["testRuns", "upsert"], {
      where: { id: 99999999 },
      create: { name: "run", projectId: 7, configurationGroupId: GROUP_A },
      update: {},
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["testRuns", "upsert"] }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("CONFIGURATION_GROUP_INVALID");
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("allows the create-modal batch that mints a fresh group", async () => {
    const { baseDb } = await import("~/lib/db");
    installTable(baseDb as any, "testRuns", []);

    const { POST } = await import("./route");
    const req = makeRequest("POST", ["testRuns", "create"], {
      data: { name: "run", projectId: 7, configurationGroupId: GROUP_B },
    });
    const res = await POST(req, {
      params: Promise.resolve({ path: ["testRuns", "create"] }),
    });

    expect(res.status).toBe(200);
    expect(baseHandlerMock).toHaveBeenCalled();
  });

  it("skips auto-dissolve when the underlying mutation failed", async () => {
    const { baseDb } = await import("~/lib/db");
    const rows: GroupRow[] = [
      { id: 1, projectId: 7, configurationGroupId: GROUP_A, isDeleted: false },
      { id: 2, projectId: 7, configurationGroupId: GROUP_A, isDeleted: false },
    ];
    const delegate = installTable(baseDb as any, "testRuns", rows);
    baseHandlerMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "denied" } }), {
        status: 403,
      })
    );

    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["testRuns", "update"], {
      where: { id: 1 },
      data: { configurationGroupId: null },
    });
    await PATCH(req, {
      params: Promise.resolve({ path: ["testRuns", "update"] }),
    });

    expect(delegate.update).not.toHaveBeenCalled();
    expect(rows[1].configurationGroupId).toBe(GROUP_A);
  });
});

describe("ZenStack chokepoint Issue hard-delete guard", () => {
  // A stand-in Issue table with the parent edges that make this dangerous.
  // `Issue.parent` is `onDelete: Cascade`, so a hard delete of the root takes
  // the whole subtree with it — which is what the simulated handler below
  // reproduces. Every assertion in this block reads the SURVIVING rows: a
  // guard that refuses with the right status while still letting the write
  // through would leave this table empty and fail.
  interface IssueRow {
    id: number;
    projectId: number;
    parentId: number | null;
  }

  let issueRows: IssueRow[] = [];

  const ROOT_ID = 100;
  const CHILD_ID = 101;
  const GRANDCHILD_ID = 102;
  const ALL_IDS = [ROOT_ID, CHILD_ID, GRANDCHILD_ID];

  const surviving = () => issueRows.map((row) => row.id).sort((a, b) => a - b);

  /** The FK cascade: removing a row removes everything beneath it. */
  function cascadeDelete(ids: number[]): void {
    const doomed = new Set<number>();
    const queue = [...ids];
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (doomed.has(id)) continue;
      doomed.add(id);
      for (const row of issueRows) {
        if (row.parentId === id) queue.push(row.id);
      }
    }
    issueRows = issueRows.filter((row) => !doomed.has(row.id));
  }

  /** Resolves the ids an `issue.delete` / `issue.deleteMany` `where` addresses. */
  function idsFromWhere(where: any): number[] {
    if (!where) return issueRows.map((row) => row.id);
    if (typeof where.id === "number") return [where.id];
    if (Array.isArray(where.id?.in)) return where.id.in;
    if (typeof where.projectId === "number") {
      return issueRows
        .filter((row) => row.projectId === where.projectId)
        .map((row) => row.id);
    }
    return issueRows.map((row) => row.id);
  }

  /**
   * Stands in for the ZenStack RPC handler + ORM for exactly the shapes under
   * test, so "the delete reached the database" is observable as missing rows
   * rather than as a spy call count.
   */
  async function simulateOrm(req: any, ctx: any): Promise<Response> {
    const { path } = await ctx.params;
    const [model, operation] = path as string[];
    const q = new URL(req.url).searchParams.get("q");
    const parsedQ = q ? JSON.parse(q) : null;
    let body: any = null;
    try {
      const text = await req.text();
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }

    const applyOperation = (
      opModel: string,
      opName: string,
      args: any
    ): void => {
      const normalized = opModel.charAt(0).toLowerCase() + opModel.slice(1);
      if (normalized === "issue" && ["delete", "deleteMany"].includes(opName)) {
        cascadeDelete(idsFromWhere(args?.where));
        return;
      }
      // The nested shape: `projects.update` with `data.issues.deleteMany`.
      if (normalized === "projects" && args?.data?.issues?.deleteMany) {
        cascadeDelete(
          issueRows
            .filter((row) => row.projectId === args?.where?.id)
            .map((row) => row.id)
        );
      }
    };

    if (model === "$transaction") {
      for (const item of Array.isArray(body) ? body : []) {
        applyOperation(item.model, item.op, item.args);
      }
    } else {
      applyOperation(model, operation, parsedQ ?? body);
    }

    return new Response(JSON.stringify({ data: { id: 1 } }), { status: 200 });
  }

  function makeRequest(
    method: string,
    path: string[],
    options: { body?: unknown; q?: unknown } = {}
  ): NextRequest {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    const json = options.body === undefined ? "" : JSON.stringify(options.body);
    const search =
      options.q === undefined
        ? ""
        : `?q=${encodeURIComponent(JSON.stringify(options.q))}`;
    return {
      method,
      headers,
      url: `http://localhost:3000/api/model/${path.join("/")}${search}`,
      clone() {
        return this;
      },
      async text() {
        return json;
      },
    } as unknown as NextRequest;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    issueRows = [
      { id: ROOT_ID, projectId: 7, parentId: null },
      { id: CHILD_ID, projectId: 7, parentId: ROOT_ID },
      { id: GRANDCHILD_ID, projectId: 7, parentId: CHILD_ID },
    ];
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "admin-1", email: "a@e.com", name: "A", access: "ADMIN" },
    });
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue(null);
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({
      id: "admin-1",
      email: "a@e.com",
      name: "A",
      access: "ADMIN",
    });
    // The webhook/audit pre-snapshot reads take a best-effort look at the row
    // on the allowed paths; stub them so the test output stays clean.
    (baseDb as any).issue = { findUnique: vi.fn().mockResolvedValue(null) };
    baseHandlerMock.mockClear();
    baseHandlerMock.mockImplementation(simulateOrm as any);
  });

  it("leaves the whole requirement subtree standing when an admin calls issue/delete", async () => {
    const { DELETE } = await import("./route");
    const req = makeRequest("DELETE", ["issue", "delete"], {
      q: { where: { id: ROOT_ID } },
    });

    const res = await DELETE(req, {
      params: Promise.resolve({ path: ["issue", "delete"] }),
    });

    expect(surviving()).toEqual(ALL_IDS);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("ISSUE_HARD_DELETE_FORBIDDEN");
  });

  it("leaves the subtree standing when an admin calls issue/deleteMany", async () => {
    const { DELETE } = await import("./route");
    const req = makeRequest("DELETE", ["issue", "deleteMany"], {
      q: { where: { projectId: 7 } },
    });

    const res = await DELETE(req, {
      params: Promise.resolve({ path: ["issue", "deleteMany"] }),
    });

    expect(surviving()).toEqual(ALL_IDS);
    expect(res.status).toBe(403);
  });

  it("leaves the subtree standing when the delete is smuggled through $transaction", async () => {
    const { POST } = await import("./route");
    const req = makeRequest("POST", ["$transaction", "sequential"], {
      body: [
        { model: "Issue", op: "delete", args: { where: { id: ROOT_ID } } },
      ],
    });

    const res = await POST(req, {
      params: Promise.resolve({ path: ["$transaction", "sequential"] }),
    });

    expect(surviving()).toEqual(ALL_IDS);
    expect(res.status).toBe(403);
  });

  it("leaves the subtree standing when the delete is nested under another model's update", async () => {
    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["projects", "update"], {
      body: { where: { id: 7 }, data: { issues: { deleteMany: {} } } },
    });

    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["projects", "update"] }),
    });

    expect(surviving()).toEqual(ALL_IDS);
    expect(res.status).toBe(403);
  });

  it("still lets the soft delete the product actually performs through", async () => {
    const { PATCH } = await import("./route");
    const req = makeRequest("PATCH", ["issue", "update"], {
      body: { where: { id: ROOT_ID }, data: { isDeleted: true } },
    });

    const res = await PATCH(req, {
      params: Promise.resolve({ path: ["issue", "update"] }),
    });

    expect(res.status).toBe(200);
    expect(surviving()).toEqual(ALL_IDS);
  });

  it("still lets other models be hard-deleted", async () => {
    const { DELETE } = await import("./route");
    const req = makeRequest("DELETE", ["repositoryCaseIssue", "deleteMany"], {
      q: { where: { issueId: ROOT_ID } },
    });

    const res = await DELETE(req, {
      params: Promise.resolve({ path: ["repositoryCaseIssue", "deleteMany"] }),
    });

    expect(res.status).toBe(200);
    expect(surviving()).toEqual(ALL_IDS);
  });
});

// After a successful write the route reindexes the row and reads it again to
// emit webhook events. Tests that are about neither give both nothing to find.
async function stubPostWriteWork(): Promise<void> {
  const { baseDb } = await import("~/lib/db");
  for (const model of [
    "repositoryCases",
    "testRuns",
    "sessions",
    "testRunResults",
  ]) {
    (baseDb as any)[model] = {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn(),
    };
  }
  const { syncRepositoryCaseToElasticsearch } =
    await import("~/services/repositoryCaseSync");
  const { syncTestRunToElasticsearch } =
    await import("~/services/testRunSearch");
  const { syncSessionToElasticsearch } =
    await import("~/services/sessionSearch");
  const { syncMilestoneToElasticsearch } =
    await import("~/services/milestoneSearch");
  (syncRepositoryCaseToElasticsearch as any).mockResolvedValue(undefined);
  (syncTestRunToElasticsearch as any).mockResolvedValue(undefined);
  (syncSessionToElasticsearch as any).mockResolvedValue(undefined);
  (syncMilestoneToElasticsearch as any).mockResolvedValue(undefined);
}

describe("ZenStack chokepoint checks ahead of the handler", () => {
  function makeRequest(
    method: string,
    pathSegments: string[],
    body?: unknown
  ): NextRequest {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    const json = body === undefined ? "" : JSON.stringify(body);
    return {
      method,
      headers,
      url: `http://localhost:3000/api/model/${pathSegments.join("/")}`,
      clone() {
        return this;
      },
      async text() {
        return json;
      },
    } as unknown as NextRequest;
  }

  const callerDb = {
    testRunCases: { findFirst: vi.fn() },
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U" },
    });
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue(null);
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@e.com",
      name: "U",
    });
    callerDb.testRunCases.findFirst.mockImplementation(
      async ({ where }: { where: { id: number } }) => ({ id: where.id })
    );
    const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");
    (enhanceWithAudit as any).mockResolvedValue(callerDb);
    baseHandlerMock.mockClear();
    baseHandlerMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 1 } }), { status: 200 })
    );
  });

  describe("dependency preflight on a direct result write", () => {
    const blockedBy = [
      { testRunCaseId: 54, repositoryCaseId: 3, name: "Log in" },
    ];
    const readabilityQuestion = { where: { id: 55 }, select: { id: true } };

    async function createResult() {
      const { POST } = await import("./route");
      return POST(
        makeRequest("POST", ["testRunResults", "create"], {
          data: { testRunCaseId: 55, statusId: 2 },
        }),
        { params: Promise.resolve({ path: ["testRunResults", "create"] }) }
      );
    }

    beforeEach(async () => {
      const { baseDb } = await import("~/lib/db");
      (baseDb as any).testRunCases = {
        findUnique: vi.fn().mockResolvedValue({
          testRunId: 9,
          repositoryCaseId: 4,
          testRun: { project: { enforceCaseDependencies: true } },
        }),
        findFirst: vi.fn(),
      };
      (baseDb as any).testRunResults = {
        findUnique: vi.fn().mockResolvedValue(null),
      };
      const { findBlockingPrerequisites } =
        await import("~/lib/services/dependencyGate");
      (findBlockingPrerequisites as any).mockResolvedValue(blockedBy);
    });

    it("answers 409 naming the blocking prerequisites to a caller whose own client can read the run case", async () => {
      const { findBlockingPrerequisites } =
        await import("~/lib/services/dependencyGate");
      const { baseDb } = await import("~/lib/db");

      const res = await createResult();
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.error.code).toBe("DEPENDENCIES_NOT_PASSED");
      expect(body.error.blockedBy).toEqual(blockedBy);
      expect(callerDb.testRunCases.findFirst).toHaveBeenCalledWith(
        readabilityQuestion
      );
      expect((baseDb as any).testRunCases.findFirst).not.toHaveBeenCalled();
      expect(findBlockingPrerequisites).toHaveBeenCalledWith(baseDb, {
        testRunId: 9,
        repositoryCaseId: 4,
      });
      expect(baseHandlerMock).not.toHaveBeenCalled();
    });

    it("asks whether the caller can read the run case through a client built for the signed-in user", async () => {
      const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");

      const res = await createResult();

      expect(res.status).toBe(409);
      expect(enhanceWithAudit).toHaveBeenCalledTimes(1);
      expect(enhanceWithAudit).toHaveBeenCalledWith({
        id: "user-1",
        email: "u@e.com",
        name: "U",
      });
      expect(callerDb.testRunCases.findFirst).toHaveBeenCalledWith(
        readabilityQuestion
      );
    });

    it("asks through a client built for the token's user when the caller has no session", async () => {
      const { getServerAuthSession } = await import("~/server/auth");
      (getServerAuthSession as any).mockResolvedValue(null);
      const { extractBearerToken, authenticateApiTokenForMethod } =
        await import("~/lib/api-token-auth");
      (extractBearerToken as any).mockReturnValue("tpi_test_token");
      (authenticateApiTokenForMethod as any).mockResolvedValue({
        authenticated: true,
        userId: "token-user",
        scopes: [],
      });
      const { baseDb } = await import("~/lib/db");
      (baseDb as any).user.findUnique.mockImplementation(
        async ({ where }: { where: { id: string } }) => ({ id: where.id })
      );
      const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");

      const res = await createResult();

      expect(res.status).toBe(409);
      expect(enhanceWithAudit).toHaveBeenCalledTimes(1);
      expect(enhanceWithAudit).toHaveBeenCalledWith({ id: "token-user" });
      expect(callerDb.testRunCases.findFirst).toHaveBeenCalledWith(
        readabilityQuestion
      );
    });

    it("names no prerequisite and reads nothing about a run case the signed-in caller's own client cannot read, leaving the write to the handler", async () => {
      callerDb.testRunCases.findFirst.mockResolvedValue(null);
      const { findBlockingPrerequisites } =
        await import("~/lib/services/dependencyGate");
      const { baseDb } = await import("~/lib/db");

      const res = await createResult();

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { id: 1 } });
      expect(callerDb.testRunCases.findFirst).toHaveBeenCalledWith(
        readabilityQuestion
      );
      expect((baseDb as any).testRunCases.findFirst).not.toHaveBeenCalled();
      expect((baseDb as any).testRunCases.findUnique).not.toHaveBeenCalled();
      expect(findBlockingPrerequisites).not.toHaveBeenCalled();
      expect(baseHandlerMock).toHaveBeenCalledTimes(1);
    });

    it("refuses a write by a caller with no session and no token, having read nothing and built no client", async () => {
      const { getServerAuthSession } = await import("~/server/auth");
      (getServerAuthSession as any).mockResolvedValue(null);
      const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");
      const { findBlockingPrerequisites } =
        await import("~/lib/services/dependencyGate");
      const { baseDb } = await import("~/lib/db");

      const res = await createResult();

      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({
        error: "No Bearer token provided",
        code: "NO_TOKEN",
      });
      expect(enhanceWithAudit).not.toHaveBeenCalled();
      expect(callerDb.testRunCases.findFirst).not.toHaveBeenCalled();
      expect((baseDb as any).testRunCases.findUnique).not.toHaveBeenCalled();
      expect(findBlockingPrerequisites).not.toHaveBeenCalled();
      expect(baseHandlerMock).not.toHaveBeenCalled();
    });

    it("asks about every run case of a batch on one client and reads only the ones the caller can read", async () => {
      callerDb.testRunCases.findFirst.mockImplementation(
        async ({ where }: { where: { id: number } }) =>
          where.id === 56 ? { id: 56 } : null
      );
      const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");
      const { baseDb } = await import("~/lib/db");

      const { POST } = await import("./route");
      const res = await POST(
        makeRequest("POST", ["testRunResults", "createMany"], {
          data: [
            { testRunCaseId: 55, statusId: 2 },
            { testRunCaseId: 56, statusId: 2 },
          ],
        }),
        { params: Promise.resolve({ path: ["testRunResults", "createMany"] }) }
      );

      expect(res.status).toBe(409);
      expect(enhanceWithAudit).toHaveBeenCalledTimes(1);
      expect(
        callerDb.testRunCases.findFirst.mock.calls.map(
          ([args]) => args.where.id
        )
      ).toEqual([55, 56]);
      expect(
        (baseDb as any).testRunCases.findUnique.mock.calls.map(
          ([args]: [{ where: { id: number } }]) => args.where.id
        )
      ).toEqual([56]);
      expect(baseHandlerMock).not.toHaveBeenCalled();
    });
  });

  describe("capitalised model segment", () => {
    const createSegments: Array<[string, "CASES" | "RUNS" | "SESSIONS"]> = [
      ["repositoryCases", "CASES"],
      ["RepositoryCases", "CASES"],
      ["testRuns", "RUNS"],
      ["TestRuns", "RUNS"],
      ["sessions", "SESSIONS"],
      ["Sessions", "SESSIONS"],
    ];

    it.each(createSegments)(
      "remaps the gated state of a create sent to %s/create",
      async (segment, scope) => {
        await stubPostWriteWork();
        const { resolveCreateStateRemap } =
          await import("~/lib/services/reviewGate");
        (resolveCreateStateRemap as any).mockResolvedValueOnce(11);
        const { baseDb } = await import("~/lib/db");

        const { POST } = await import("./route");
        const res = await POST(
          makeRequest("POST", [segment, "create"], {
            data: { name: "Gated", projectId: 5, stateId: 99 },
          }),
          { params: Promise.resolve({ path: [segment, "create"] }) }
        );

        expect(res.status).toBe(200);
        expect(resolveCreateStateRemap).toHaveBeenCalledWith(
          baseDb,
          5,
          scope,
          99,
          undefined
        );
        expect(baseHandlerMock).toHaveBeenCalledTimes(1);
        const forwarded = (
          baseHandlerMock.mock.calls[0] as unknown[]
        )[0] as Request;
        expect(JSON.parse(await forwarded.text()).data.stateId).toBe(11);
      }
    );

    it("applies the checks to a write whose path arrives as one segment holding a slash", async () => {
      await stubPostWriteWork();
      const { resolveCreateStateRemap } =
        await import("~/lib/services/reviewGate");
      (resolveCreateStateRemap as any).mockResolvedValueOnce(11);
      const { baseDb } = await import("~/lib/db");

      const { POST } = await import("./route");
      const res = await POST(
        makeRequest("POST", ["repositoryCases%2Fcreate"], {
          data: { name: "Gated", projectId: 5, stateId: 99 },
        }),
        { params: Promise.resolve({ path: ["repositoryCases/create"] }) }
      );

      expect(res.status).toBe(200);
      expect(resolveCreateStateRemap).toHaveBeenCalledWith(
        baseDb,
        5,
        "CASES",
        99,
        undefined
      );
      const forwarded = (
        baseHandlerMock.mock.calls[0] as unknown[]
      )[0] as Request;
      expect(JSON.parse(await forwarded.text()).data.stateId).toBe(11);
    });

    it("still hands a read on a capitalised model segment to the handler, with the path as sent", async () => {
      const { GET } = await import("./route");
      const req = makeRequest("GET", ["TestRuns", "findMany"]);

      const res = await GET(req, {
        params: Promise.resolve({ path: ["TestRuns", "findMany"] }),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ data: { id: 1 } });
      expect(baseHandlerMock).toHaveBeenCalledTimes(1);
      const [forwardedRequest, forwardedContext] = baseHandlerMock.mock
        .calls[0] as unknown as [
        NextRequest,
        { params: Promise<{ path: string[] }> },
      ];
      expect(forwardedRequest).toBe(req);
      expect(await forwardedContext.params).toEqual({
        path: ["TestRuns", "findMany"],
      });
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The frame the route opens around the handler (lib/modelApiWriteGate.ts).
// writeGatePlugin reads it while it checks the rows a write changed, and
// records a refusal on it. The handler mock stands in for the plugin here: it
// copies the frame it runs in and, where a test needs one, records a refusal.
// ─────────────────────────────────────────────────────────────────────────────
describe("model API write gate frame", () => {
  type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  type RequestOptions = { body?: unknown; q?: unknown };

  function makeRequest(
    method: Method,
    pathSegments: string[],
    options: RequestOptions = {}
  ): NextRequest {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    const json = options.body === undefined ? "" : JSON.stringify(options.body);
    const search =
      options.q === undefined
        ? ""
        : `?q=${encodeURIComponent(JSON.stringify(options.q))}`;
    return {
      method,
      headers,
      url: `http://localhost:3000/api/model/${pathSegments.join("/")}${search}`,
      clone() {
        return this;
      },
      async text() {
        return json;
      },
    } as unknown as NextRequest;
  }

  async function send(
    method: Method,
    pathSegments: string[],
    options: RequestOptions = {}
  ) {
    const route = await import("./route");
    return route[method](makeRequest(method, pathSegments, options), {
      params: Promise.resolve({ path: pathSegments }),
    });
  }

  const callerDb = {
    testRunResults: { findFirst: vi.fn() },
  };

  // One entry per handler run: a copy, taken while the handler ran, of the
  // frame it ran in, or undefined when it ran in none.
  let framesSeen: Array<ModelApiWriteGate | undefined>;

  function frameSeenNow(): ModelApiWriteGate | undefined {
    const gate = getModelApiWriteGate();
    return (
      gate && {
        ...gate,
        canCloseByProject: new Map(gate.canCloseByProject),
        resolvedCreateStates: new Set(gate.resolvedCreateStates),
      }
    );
  }

  const signedInFrame: ModelApiWriteGate = {
    actorUserId: "user-1",
    actorAccess: "USER",
    canCloseByProject: new Map(),
    resolvedCreateStates: new Set(),
  };

  const stateChange = { where: { id: 42 }, data: { stateId: 99 } };
  const newRecord = { data: { name: "New", projectId: 5, stateId: 99 } };
  const resultEdit = { where: { id: 55 }, data: { notes: "edited" } };
  const readabilityQuestion = { where: { id: 55 }, select: { id: true } };

  beforeEach(async () => {
    vi.clearAllMocks();
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U", access: "USER" },
    });
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue(null);
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({
      id: "user-1",
      email: "u@e.com",
      name: "U",
      access: "USER",
    });
    await stubPostWriteWork();
    callerDb.testRunResults.findFirst.mockImplementation(
      async ({ where }: { where: { id: number } }) => ({ id: where.id })
    );
    const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");
    (enhanceWithAudit as any).mockResolvedValue(callerDb);
    // Back to the implementations these mocks were made with, with nothing
    // left queued by an earlier test.
    const { resolveCreateStateRemap } =
      await import("~/lib/services/reviewGate");
    (resolveCreateStateRemap as any).mockReset();
    const { assertResultEditWindowOpen } =
      await import("~/lib/services/editWindow");
    (assertResultEditWindowOpen as any).mockReset();
    const { resolveCanCloseForWrite } =
      await import("~/lib/services/completionAccess");
    (resolveCanCloseForWrite as any).mockReset();
    (resolveCanCloseForWrite as any).mockImplementation(
      async () => new Map<string, boolean>()
    );
    framesSeen = [];
    baseHandlerMock.mockReset();
    baseHandlerMock.mockImplementation(async () => {
      framesSeen.push(frameSeenNow());
      return new Response(JSON.stringify({ data: { id: 7 } }), { status: 200 });
    });
  });

  const writes: Array<[string, Method, string[], RequestOptions]> = [
    [
      "an update that changes the state",
      "PATCH",
      ["repositoryCases", "update"],
      { body: stateChange },
    ],
    [
      "a state change sent as a relation connect",
      "PUT",
      ["testRuns", "update"],
      { body: { where: { id: 5 }, data: { state: { connect: { id: 88 } } } } },
    ],
    [
      "an upsert",
      "POST",
      ["sessions", "upsert"],
      {
        body: {
          where: { id: 3 },
          create: { name: "New", projectId: 5, stateId: 1 },
          update: { stateId: 77 },
        },
      },
    ],
    [
      "an updateMany over several rows",
      "POST",
      ["testRuns", "updateMany"],
      { body: { where: { id: { in: [1, 2, 3] } }, data: { stateId: 99 } } },
    ],
    [
      "an update that clears the state",
      "PATCH",
      ["repositoryCases", "update"],
      { body: { where: { id: 7 }, data: { stateId: null } } },
    ],
    [
      "an update of a model with no review states",
      "PATCH",
      ["milestones", "update"],
      { body: { where: { id: 1 }, data: { stateId: 9 } } },
    ],
    [
      "a delete",
      "DELETE",
      ["repositoryCases", "delete"],
      { q: { where: { id: 42 } } },
    ],
    [
      "a batch sent to $transaction",
      "POST",
      ["$transaction", "sequential"],
      { body: [{ model: "RepositoryCases", op: "update", args: stateChange }] },
    ],
    [
      "a write to a capitalised model segment",
      "PATCH",
      ["RepositoryCases", "update"],
      { body: stateChange },
    ],
  ];

  it.each(writes)(
    "runs %s inside a frame naming the signed-in caller and the access their session carries",
    async (_label, method, pathSegments, options) => {
      const { baseDb } = await import("~/lib/db");
      const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");

      const res = await send(method, pathSegments, options);

      expect(res.status).toBe(200);
      expect(framesSeen).toEqual([signedInFrame]);
      // The access came off the session, and the route asked nothing about
      // the rows through a client of the caller's.
      expect((baseDb as any).user.findUnique).not.toHaveBeenCalled();
      expect(enhanceWithAudit).not.toHaveBeenCalled();
    }
  );

  it("names an API-token caller in the frame, with the access looked up from their user row", async () => {
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue(null);
    const { extractBearerToken, authenticateApiTokenForMethod } =
      await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue("tpi_test_token");
    (authenticateApiTokenForMethod as any).mockResolvedValue({
      authenticated: true,
      userId: "token-user",
      scopes: [],
    });
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        access: "ADMIN",
      })
    );

    const res = await send("PATCH", ["repositoryCases", "update"], {
      body: stateChange,
    });

    expect(res.status).toBe(200);
    expect((baseDb as any).user.findUnique).toHaveBeenCalledWith({
      where: { id: "token-user" },
      select: { access: true },
    });
    expect(framesSeen).toEqual([
      {
        actorUserId: "token-user",
        actorAccess: "ADMIN",
        canCloseByProject: new Map(),
        resolvedCreateStates: new Set(),
      },
    ]);
  });

  it("looks the access up for a signed-in caller whose session carries none", async () => {
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U" },
    });
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue({ access: "ADMIN" });

    const res = await send("PATCH", ["repositoryCases", "update"], {
      body: stateChange,
    });

    expect(res.status).toBe(200);
    expect(framesSeen).toEqual([
      {
        actorUserId: "user-1",
        actorAccess: "ADMIN",
        canCloseByProject: new Map(),
        resolvedCreateStates: new Set(),
      },
    ]);
  });

  it("asks who may close before the handler runs, and hands the answer to the frame", async () => {
    const { resolveCanCloseForWrite } =
      await import("~/lib/services/completionAccess");
    let handlerStarted = false;
    (resolveCanCloseForWrite as any).mockImplementation(async () => {
      expect(handlerStarted).toBe(false);
      return new Map([["TestRuns:5", true]]);
    });
    baseHandlerMock.mockImplementation(async () => {
      handlerStarted = true;
      framesSeen.push(frameSeenNow());
      return new Response(JSON.stringify({ data: { id: 7 } }), { status: 200 });
    });
    const body = { where: { id: 7 }, data: { isCompleted: true } };

    const res = await send("PATCH", ["testRuns", "update"], { body });

    expect(res.status).toBe(200);
    expect(resolveCanCloseForWrite).toHaveBeenCalledTimes(1);
    expect((resolveCanCloseForWrite as any).mock.calls[0][0]).toMatchObject({
      model: "testRuns",
      operation: "update",
      body,
      actorUserId: "user-1",
    });
    expect(framesSeen).toEqual([
      { ...signedInFrame, canCloseByProject: new Map([["TestRuns:5", true]]) },
    ]);
  });

  it("does not ask who may close for a system administrator", async () => {
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U", access: "ADMIN" },
    });
    const { resolveCanCloseForWrite } =
      await import("~/lib/services/completionAccess");

    const res = await send("PATCH", ["testRuns", "update"], {
      body: { where: { id: 7 }, data: { isCompleted: true } },
    });

    expect(res.status).toBe(200);
    expect(resolveCanCloseForWrite).not.toHaveBeenCalled();
    expect(framesSeen).toEqual([{ ...signedInFrame, actorAccess: "ADMIN" }]);
  });

  it("opens no frame for a read", async () => {
    const res = await send("GET", ["repositoryCases", "findMany"]);

    expect(res.status).toBe(200);
    expect(framesSeen).toHaveLength(1);
    expect(framesSeen[0]).toBeUndefined();
  });

  it.each([
    ["POST", ["repositoryCases", "create"]],
    ["PUT", ["repositoryCases", "update"]],
    ["DELETE", ["repositoryCases", "delete"]],
    ["POST", ["$transaction", "sequential"]],
  ] as const)(
    "refuses a %s to %j by a caller with no session and no token",
    async (method, path) => {
      const { getServerAuthSession } = await import("~/server/auth");
      (getServerAuthSession as any).mockResolvedValue(null);

      const res = await send(method as Method, [...path], {
        body: stateChange,
      });

      expect(res.status).toBe(401);
      expect(framesSeen).toHaveLength(0);
    }
  );

  it("refuses a write by a caller with no session and no token before the handler, opening no frame", async () => {
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue(null);
    const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");

    const res = await send("PATCH", ["repositoryCases", "update"], {
      body: stateChange,
    });

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: "No Bearer token provided",
      code: "NO_TOKEN",
    });
    expect(framesSeen).toHaveLength(0);
    expect(enhanceWithAudit).not.toHaveBeenCalled();
  });

  const refusals: Array<{
    rejection: ModelApiWriteRejection;
    method: Method;
    pathSegments: string[];
    body: unknown;
    answer: unknown;
  }> = [
    {
      rejection: {
        code: "REVIEW_REQUIRED",
        entityType: "CASE",
        entityId: 42,
        toStateId: 99,
      },
      method: "PATCH",
      pathSegments: ["repositoryCases", "update"],
      body: stateChange,
      answer: {
        error: {
          code: "REVIEW_REQUIRED",
          entityType: "CASE",
          entityId: 42,
          toStateId: 99,
        },
      },
    },
    {
      rejection: {
        code: "COMPLETE_NOT_PERMITTED",
        entityType: "RUN",
        entityIds: [5, 6],
      },
      method: "POST",
      pathSegments: ["testRuns", "updateMany"],
      body: { where: { milestoneId: 7 }, data: { isCompleted: true } },
      answer: {
        error: {
          code: "COMPLETE_NOT_PERMITTED",
          entityType: "RUN",
          entityIds: [5, 6],
        },
      },
    },
    {
      // Not the plain update of one result: the route answers that one
      // itself, before the handler.
      rejection: { code: "EDIT_WINDOW_EXPIRED" },
      method: "POST",
      pathSegments: ["testRunResults", "updateMany"],
      body: { where: { testRunId: 9 }, data: { notes: "edited" } },
      answer: { error: { code: "EDIT_WINDOW_EXPIRED" } },
    },
    {
      rejection: { code: "ID_CHANGE_NOT_PERMITTED" },
      method: "PATCH",
      pathSegments: ["testRuns", "updateMany"],
      body: { where: { id: { in: [5] } }, data: { id: { decrement: 1 } } },
      answer: { error: { code: "ID_CHANGE_NOT_PERMITTED" } },
    },
    {
      rejection: { code: "ISSUES_NOT_PERMITTED" },
      method: "PATCH",
      pathSegments: ["testRuns", "update"],
      body: { where: { id: 5 }, data: { issues: { connect: [{ id: 1 }] } } },
      answer: {
        error: {
          code: "ISSUES_NOT_PERMITTED",
          message:
            "You do not have permission to add or edit issues in this project.",
        },
      },
    },
  ];

  it.each(refusals)(
    "answers 403 $rejection.code in the shape clients read when the write gate refused the write",
    async ({ rejection, method, pathSegments, body, answer }) => {
      // A write the gate refuses fails inside the handler, which answers with
      // an error of its own.
      baseHandlerMock.mockImplementation(async () => {
        getModelApiWriteGate()!.rejection = rejection;
        return new Response(
          JSON.stringify({ error: { message: rejection.code } }),
          { status: 500 }
        );
      });
      const { syncRepositoryCaseToElasticsearch } =
        await import("~/services/repositoryCaseSync");
      const { syncTestRunToElasticsearch } =
        await import("~/services/testRunSearch");
      const { baseDb } = await import("~/lib/db");

      const res = await send(method, pathSegments, { body });

      expect(res.status).toBe(403);
      expect(await res.json()).toEqual(answer);
      expect(baseHandlerMock).toHaveBeenCalledTimes(1);
      expect(syncRepositoryCaseToElasticsearch).not.toHaveBeenCalled();
      expect(syncTestRunToElasticsearch).not.toHaveBeenCalled();
      expect((baseDb as any).$transaction).not.toHaveBeenCalled();
    }
  );

  it("asks where the user may edit issues only for a write that can reach one", async () => {
    await send("PATCH", ["testRuns", "update"], {
      body: { where: { id: 5 }, data: { issues: { connect: [{ id: 1 }] } } },
    });
    await send("POST", ["repositoryCaseIssue", "create"], {
      body: { data: { caseId: 1, issueId: 2 } },
    });
    await send("PATCH", ["testRuns", "update"], {
      body: { where: { id: 5 }, data: { name: "Renamed" } },
    });

    expect(framesSeen[0]?.issueProjects).toEqual(new Set());
    expect(framesSeen[1]?.issueProjects).toEqual(new Set());
    expect(framesSeen[2]?.issueProjects).toBeUndefined();
  });

  // Refused by plugins that act on every write of a signed-in user. They
  // throw their own error, which the handler alone would answer with a 500.
  it.each([
    {
      rejection: {
        code: "RUN_COMPLETED",
        message: "This test run is completed.",
      } as ModelApiWriteRejection,
      status: 409,
      pathSegments: ["testRuns", "update"],
      body: { where: { id: 5 }, data: { issues: { disconnect: [{ id: 1 }] } } },
    },
    {
      rejection: {
        code: "SENSITIVE_VALUE_MASKED",
        message: "A masked value cannot be saved.",
      } as ModelApiWriteRejection,
      status: 422,
      pathSegments: ["dataSetRow", "update"],
      body: { where: { id: 5 }, data: { valuesJson: { pw: "[REDACTED]" } } },
    },
    {
      rejection: {
        code: "SENSITIVE_FLAG",
        message: "This change would show sensitive values in clear.",
      } as ModelApiWriteRejection,
      status: 403,
      pathSegments: ["testCaseParameter", "update"],
      body: { where: { id: 5 }, data: { sensitive: false } },
    },
    {
      rejection: {
        code: "RESULT_OF_EARLIER_ROWS",
        message: "This result cannot be restored.",
      } as ModelApiWriteRejection,
      status: 409,
      pathSegments: ["testRunResults", "update"],
      body: { where: { id: 5 }, data: { isDeleted: false } },
    },
  ])(
    "answers $status $rejection.code with the reason when a plugin refused the write",
    async ({ rejection, status, pathSegments, body }) => {
      baseHandlerMock.mockImplementation(async () => {
        getModelApiWriteGate()!.rejection = rejection;
        return new Response(
          JSON.stringify({ error: { message: "plugin error" } }),
          { status: 500 }
        );
      });

      const res = await send("PATCH", pathSegments, { body });

      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error: rejection });
    }
  );

  it("does not report success, reindex or emit anything for a write the gate refused, whatever the handler answered", async () => {
    // The gate fails every write it refuses, so the handler has no reason to
    // answer 200 here. The route does not count on that.
    baseHandlerMock.mockImplementation(async () => {
      getModelApiWriteGate()!.rejection = {
        code: "REVIEW_REQUIRED",
        entityType: "CASE",
        entityId: 42,
        toStateId: 99,
      };
      return new Response(JSON.stringify({ data: { id: 42 } }), {
        status: 200,
      });
    });
    const { syncRepositoryCaseToElasticsearch } =
      await import("~/services/repositoryCaseSync");
    const { baseDb } = await import("~/lib/db");

    const res = await send("PATCH", ["repositoryCases", "update"], {
      body: stateChange,
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: {
        code: "REVIEW_REQUIRED",
        entityType: "CASE",
        entityId: 42,
        toStateId: 99,
      },
    });
    expect(syncRepositoryCaseToElasticsearch).not.toHaveBeenCalled();
    expect((baseDb as any).$transaction).not.toHaveBeenCalled();
  });

  it("passes the handler's own answer on, and reindexes the row, when the write gate refused nothing", async () => {
    const { syncRepositoryCaseToElasticsearch } =
      await import("~/services/repositoryCaseSync");

    const res = await send("PATCH", ["repositoryCases", "update"], {
      body: stateChange,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { id: 7 } });
    expect(syncRepositoryCaseToElasticsearch).toHaveBeenCalledWith(
      7,
      undefined
    );
  });

  it("passes the handler's own refusal on, in the handler's words, when the write gate recorded none", async () => {
    const denied = { error: { message: "denied", rejectedByPolicy: true } };
    baseHandlerMock.mockImplementation(
      async () => new Response(JSON.stringify(denied), { status: 403 })
    );

    const res = await send("PATCH", ["repositoryCases", "update"], {
      body: stateChange,
    });

    // The route sends a 403 from the handler on as 422.
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual(denied);
  });

  const createScopes: Array<[string, "CASES" | "RUNS" | "SESSIONS"]> = [
    ["repositoryCases", "CASES"],
    ["testRuns", "RUNS"],
    ["sessions", "SESSIONS"],
  ];

  it.each(createScopes)(
    "records the state resolved for a %s create in the frame, under the %s scope",
    async (model, scope) => {
      const { resolveCreateStateRemap } =
        await import("~/lib/services/reviewGate");
      (resolveCreateStateRemap as any).mockResolvedValueOnce(11);
      const { baseDb } = await import("~/lib/db");

      const res = await send("POST", [model, "create"], { body: newRecord });

      expect(res.status).toBe(200);
      expect(resolveCreateStateRemap).toHaveBeenCalledWith(
        baseDb,
        5,
        scope,
        99,
        "USER"
      );
      expect(framesSeen).toEqual([
        { ...signedInFrame, resolvedCreateStates: new Set([`${scope}:5:11`]) },
      ]);
    }
  );

  it("records the state a create asked for when that state needs no remap", async () => {
    const res = await send("POST", ["repositoryCases", "create"], {
      body: newRecord,
    });

    expect(res.status).toBe(200);
    expect(framesSeen).toEqual([
      { ...signedInFrame, resolvedCreateStates: new Set(["CASES:5:99"]) },
    ]);
  });

  it("records nothing in the frame when no state could be resolved for the create", async () => {
    const { resolveCreateStateRemap } =
      await import("~/lib/services/reviewGate");
    (resolveCreateStateRemap as any).mockResolvedValueOnce(null);

    const res = await send("POST", ["repositoryCases", "create"], {
      body: newRecord,
    });

    expect(res.status).toBe(200);
    expect(resolveCreateStateRemap).toHaveBeenCalledTimes(1);
    expect(framesSeen).toEqual([signedInFrame]);
  });

  it("passes an update of a result the caller cannot read to the handler without asking about its edit window", async () => {
    callerDb.testRunResults.findFirst.mockResolvedValue(null);
    const { assertResultEditWindowOpen } =
      await import("~/lib/services/editWindow");
    const { baseDb } = await import("~/lib/db");

    const res = await send("PATCH", ["testRunResults", "update"], {
      body: resultEdit,
    });

    expect(res.status).toBe(200);
    expect(callerDb.testRunResults.findFirst).toHaveBeenCalledWith(
      readabilityQuestion
    );
    expect((baseDb as any).testRunResults.findFirst).not.toHaveBeenCalled();
    expect(assertResultEditWindowOpen).not.toHaveBeenCalled();
    expect(framesSeen).toEqual([signedInFrame]);
  });

  it.each(["testRunResults", "TestRunResults"])(
    "answers 403 EDIT_WINDOW_EXPIRED before the handler to an update of a readable result past its edit window, sent to %s/update",
    async (segment) => {
      const { assertResultEditWindowOpen, EditWindowExpiredError } =
        await import("~/lib/services/editWindow");
      (assertResultEditWindowOpen as any).mockRejectedValueOnce(
        new EditWindowExpiredError()
      );
      const { baseDb } = await import("~/lib/db");

      const res = await send("PATCH", [segment, "update"], {
        body: resultEdit,
      });

      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: { code: "EDIT_WINDOW_EXPIRED" },
      });
      expect(callerDb.testRunResults.findFirst).toHaveBeenCalledWith(
        readabilityQuestion
      );
      expect(assertResultEditWindowOpen).toHaveBeenCalledWith(
        baseDb,
        55,
        "USER"
      );
      expect(baseHandlerMock).not.toHaveBeenCalled();
    }
  );

  it("answers 403 EDIT_WINDOW_EXPIRED before the handler to a delete whose where is in the query string", async () => {
    const { assertResultEditWindowOpen, EditWindowExpiredError } =
      await import("~/lib/services/editWindow");
    (assertResultEditWindowOpen as any).mockRejectedValueOnce(
      new EditWindowExpiredError()
    );
    const { baseDb } = await import("~/lib/db");

    const res = await send("DELETE", ["testRunResults", "delete"], {
      q: { where: { id: 55 } },
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: "EDIT_WINDOW_EXPIRED" },
    });
    expect(callerDb.testRunResults.findFirst).toHaveBeenCalledWith(
      readabilityQuestion
    );
    expect(assertResultEditWindowOpen).toHaveBeenCalledWith(baseDb, 55, "USER");
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("passes an update of a readable result inside its edit window to the handler", async () => {
    const { assertResultEditWindowOpen } =
      await import("~/lib/services/editWindow");
    const { baseDb } = await import("~/lib/db");

    const res = await send("PATCH", ["testRunResults", "update"], {
      body: resultEdit,
    });

    expect(res.status).toBe(200);
    expect(assertResultEditWindowOpen).toHaveBeenCalledWith(baseDb, 55, "USER");
    expect(framesSeen).toEqual([signedInFrame]);
  });
});

describe("ZenStack chokepoint webhook event after an upsert", () => {
  const FOREIGN = { id: 5, title: "Another project's issue", projectId: 8 };
  const WRITTEN = { id: 9, title: "New", projectId: 7 };

  async function upsertIssue(writtenId: number) {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    const body = JSON.stringify({
      where: { id: FOREIGN.id },
      create: { title: "New", projectId: 7, name: "N-1" },
      update: { title: "New" },
    });
    baseHandlerMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { id: writtenId } }), { status: 200 })
    );
    const { POST } = await import("./route");
    return POST(
      {
        method: "POST",
        headers,
        url: "http://localhost:3000/api/model/issue/upsert",
        clone() {
          return this;
        },
        async text() {
          return body;
        },
      } as unknown as NextRequest,
      { params: Promise.resolve({ path: ["issue", "upsert"] }) }
    );
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U", access: "ADMIN" },
    });
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue(null);
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).issue = {
      findUnique: vi.fn(async ({ where }: any) =>
        where.id === FOREIGN.id ? { ...FOREIGN } : { ...WRITTEN }
      ),
    };
  });

  it("gives the event no earlier state when the upsert created another row than its where named", async () => {
    const events = await import("~/lib/webhooks/event-emitters/issueEvents");
    const updated = vi
      .spyOn(events, "emitIssueUpdated")
      .mockResolvedValue(undefined as never);

    const res = await upsertIssue(WRITTEN.id);

    expect(res.status).toBe(200);
    expect(updated).toHaveBeenCalledTimes(1);
    expect(updated.mock.calls[0][0]).toBeNull();
    expect(updated.mock.calls[0][1]).toEqual(WRITTEN);
    updated.mockRestore();
  });

  it("gives the event the earlier state of the row the upsert updated", async () => {
    const events = await import("~/lib/webhooks/event-emitters/issueEvents");
    const updated = vi
      .spyOn(events, "emitIssueUpdated")
      .mockResolvedValue(undefined as never);

    const res = await upsertIssue(FOREIGN.id);

    expect(res.status).toBe(200);
    expect(updated).toHaveBeenCalledTimes(1);
    expect(updated.mock.calls[0][0]).toEqual(FOREIGN);
    expect(updated.mock.calls[0][1]).toEqual(FOREIGN);
    updated.mockRestore();
  });
});

describe("ZenStack chokepoint reads the args the handler runs", () => {
  function makeRequest(
    method: string,
    url: string,
    body?: unknown
  ): NextRequest {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    const json = body === undefined ? "" : JSON.stringify(body);
    return {
      method,
      headers,
      url,
      clone() {
        return this;
      },
      async text() {
        return json;
      },
    } as unknown as NextRequest;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({
      user: { id: "user-1", email: "u@e.com", name: "U", access: "ADMIN" },
    });
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue(null);
    baseHandlerMock.mockClear();
    baseHandlerMock.mockResolvedValue(
      new Response(JSON.stringify({ data: { id: 7 } }), { status: 200 })
    );
  });

  it("refuses an issue hard delete that only the serialization metadata adds", async () => {
    const { PATCH } = await import("./route");
    const res = await PATCH(
      makeRequest("PATCH", "http://localhost:3000/api/model/testRuns/update", {
        where: { id: 1 },
        data: { issues: { connect: { id: 2 } } },
        meta: {
          serialization: {
            referentialEqualities: {
              "data.issues.connect": ["data.issues.delete"],
            },
          },
        },
      }),
      { params: Promise.resolve({ path: ["testRuns", "update"] }) }
    );

    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("ISSUE_HARD_DELETE_FORBIDDEN");
    expect(baseHandlerMock).not.toHaveBeenCalled();
  });

  it("sends the handler the decoded args, encoded again", async () => {
    const { decodeModelApiArgs } = await import("~/lib/api/modelApiArgs");
    const { PATCH } = await import("./route");
    await PATCH(
      makeRequest("PATCH", "http://localhost:3000/api/model/tags/update", {
        where: { id: 3 },
        data: { name: "x", createdAt: "2026-01-02T00:00:00.000Z" },
        meta: {
          serialization: {
            values: { "data.createdAt": ["Date"], "where.id": ["undefined"] },
          },
        },
      }),
      { params: Promise.resolve({ path: ["tags", "update"] }) }
    );

    const forwarded = (
      baseHandlerMock.mock.calls[0] as unknown[]
    )[0] as Request;
    expect(decodeModelApiArgs(JSON.parse(await forwarded.text()))).toEqual({
      where: { id: undefined },
      data: { name: "x", createdAt: new Date("2026-01-02T00:00:00.000Z") },
    });
  });

  it.each([
    [
      "metadata it cannot apply",
      {
        data: { a: 1 },
        meta: { serialization: { values: { "data.a": ["no-such-type"] } } },
      },
    ],
    ["a body that is not JSON", "{not json"],
  ])(
    "refuses a payload with %s instead of passing it on unchecked",
    async (_label, body) => {
      const { PATCH } = await import("./route");
      const req = makeRequest(
        "PATCH",
        "http://localhost:3000/api/model/tags/update",
        {}
      );
      (req as any).text = async () =>
        typeof body === "string" ? body : JSON.stringify(body);
      const res = await PATCH(req, {
        params: Promise.resolve({ path: ["tags", "update"] }),
      });

      expect(res.status).toBe(400);
      expect(baseHandlerMock).not.toHaveBeenCalled();
    }
  );

  it("sends a delete its q encoded again, with no separate meta parameter", async () => {
    const { decodeModelApiQuery } = await import("~/lib/api/modelApiArgs");
    const { DELETE } = await import("./route");
    const q = encodeURIComponent(JSON.stringify({ where: { id: 4 } }));
    const meta = encodeURIComponent(
      JSON.stringify({
        serialization: { values: { "where.id": ["undefined"] } },
      })
    );
    await DELETE(
      makeRequest(
        "DELETE",
        `http://localhost:3000/api/model/tags/delete?q=${q}&meta=${meta}`
      ),
      { params: Promise.resolve({ path: ["tags", "delete"] }) }
    );

    const forwarded = (
      baseHandlerMock.mock.calls[0] as unknown[]
    )[0] as Request;
    const params = new URL(forwarded.url).searchParams;
    expect(params.get("meta")).toBeNull();
    expect(decodeModelApiQuery(params.get("q")!, null)).toEqual({
      where: { id: undefined },
    });
  });
});

describe("ZenStack chokepoint reconnects an unlinked issue before an upsert", () => {
  const URL_12 = "https://gitlab.example.com/group/app/-/issues/12";
  const upsertBody = {
    where: { externalId_integrationId: { externalId: "12", integrationId: 9 } },
    create: {
      name: "group/app#12",
      title: "Issue 12",
      externalId: "12",
      externalKey: "group/app#12",
      externalUrl: URL_12,
      integration: { connect: { id: 9 } },
      project: { connect: { id: 3 } },
    },
    update: { externalUrl: URL_12 },
  };
  let issue: { findFirst: any; updateMany: any; findUnique: any };
  let order: string[];

  function makeRequest(pathSegments: string[], body: unknown): NextRequest {
    const headers = new Headers();
    headers.set("content-type", "application/json");
    return {
      method: "POST",
      headers,
      url: `http://localhost:3000/api/model/${pathSegments.join("/")}`,
      clone() {
        return this;
      },
      async text() {
        return JSON.stringify(body);
      },
    } as unknown as NextRequest;
  }

  async function send(pathSegments: string[], body: unknown) {
    const route = await import("./route");
    return route.POST(makeRequest(pathSegments, body), {
      params: Promise.resolve({ path: pathSegments }),
    });
  }

  async function signIn(access: "USER" | "ADMIN") {
    const user = { id: "user-1", email: "u@e.com", name: "U", access };
    const { getServerAuthSession } = await import("~/server/auth");
    (getServerAuthSession as any).mockResolvedValue({ user });
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).user.findUnique.mockResolvedValue(user);
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    const { extractBearerToken } = await import("~/lib/api-token-auth");
    (extractBearerToken as any).mockReturnValue(null);
    await stubPostWriteWork();
    const { enhanceWithAudit } = await import("~/lib/audit/enhanceWithAudit");
    (enhanceWithAudit as any).mockResolvedValue({});
    const { resolveCanCloseForWrite } =
      await import("~/lib/services/completionAccess");
    (resolveCanCloseForWrite as any).mockReset();
    (resolveCanCloseForWrite as any).mockImplementation(
      async () => new Map<string, boolean>()
    );

    const { syncIssueToElasticsearch } = await import("~/services/issueSearch");
    (syncIssueToElasticsearch as any).mockResolvedValue(undefined);

    order = [];
    issue = {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn().mockResolvedValue({ id: 40 }),
      updateMany: vi.fn(async () => {
        order.push("reconnect");
        return { count: 1 };
      }),
    };
    const { baseDb } = await import("~/lib/db");
    (baseDb as any).issue = issue;
    baseHandlerMock.mockReset();
    baseHandlerMock.mockImplementation(async () => {
      order.push("upsert");
      return new Response(JSON.stringify({ data: { id: 40 } }), {
        status: 200,
      });
    });
  });

  it("reconnects the project's record first, for a user who may write issues there", async () => {
    await signIn("USER");
    issueAccess.projects = new Set([3]);

    const res = await send(["issue", "upsert"], upsertBody);

    expect(res.status).toBe(200);
    const where = issue.findFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({
      integrationId: null,
      externalUrl: {
        in: [URL_12, "https://gitlab.example.com/group/app/-/work_items/12"],
      },
      projectVisibility: { some: { projectId: 3 } },
    });
    expect(issue.updateMany).toHaveBeenCalledWith({
      where: { id: 40, integrationId: null },
      data: { integrationId: 9, externalId: "12" },
    });
    expect(order).toEqual(["reconnect", "upsert"]);
  });

  it("leaves the records alone for a user who may not write issues in the project", async () => {
    await signIn("USER");
    issueAccess.projects = new Set([4]);

    await send(["issue", "upsert"], upsertBody);

    expect(issue.findFirst).not.toHaveBeenCalled();
    expect(issue.updateMany).not.toHaveBeenCalled();
  });

  it("reconnects for a system administrator, still inside the project", async () => {
    await signIn("ADMIN");

    await send(["issue", "upsert"], upsertBody);

    expect(issue.findFirst.mock.calls[0][0].where.projectVisibility).toEqual({
      some: { projectId: 3 },
    });
    expect(issue.updateMany).toHaveBeenCalledTimes(1);
  });

  it("does nothing for an upsert that carries no tracker URL", async () => {
    await signIn("ADMIN");
    const { externalUrl: _externalUrl, ...create } = upsertBody.create;

    await send(["issue", "upsert"], { ...upsertBody, create });

    expect(issue.findFirst).not.toHaveBeenCalled();
  });

  it("does nothing for a write to another model", async () => {
    await signIn("ADMIN");

    await send(["milestones", "upsert"], upsertBody);

    expect(issue.findFirst).not.toHaveBeenCalled();
  });
});
