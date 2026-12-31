import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRepositoryGranted, mockEnsureRepositoryGrant } = vi.hoisted(() => ({
  mockRepositoryGranted: vi.fn().mockResolvedValue(true),
  mockEnsureRepositoryGrant: vi.fn().mockResolvedValue(undefined),
}));
// The project is on the repository's list unless a test says otherwise.
vi.mock("~/lib/services/connectionGrants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/services/connectionGrants")>()),
  codeRepositoryGranted: mockRepositoryGranted,
  ensureCodeRepositoryGrant: mockEnsureRepositoryGrant,
}));

vi.mock("~/server/auth", () => ({
  authOptions: {},
  getServerAuthSession: vi.fn(),
}));

vi.mock("~/lib/execution/auth", () => ({
  canManageExecutionTargets: vi.fn(),
}));

vi.mock("~/lib/services/projectPermissions", () => ({
  userCanAddEditArea: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    executionTarget: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    codeRepository: { findFirst: vi.fn() },
    configurations: { findMany: vi.fn() },
    $executeRaw: vi.fn(),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn("tx")),
  },
}));

// The real helper AES-encrypts with the app master key. The stand-in is a
// deterministic digest so the tests can both predict the stored value and
// assert the plaintext does not survive into it.
const { fakeEncrypt } = vi.hoisted(() => ({
  fakeEncrypt: (text: string) =>
    `enc:${createHash("sha256").update(text).digest("hex")}`,
}));

vi.mock("~/utils/encryption", () => ({
  encrypt: vi.fn(async (text: string) => fakeEncrypt(text)),
  decrypt: vi.fn(async (text: string) => text),
}));

vi.mock("~/lib/execution/adapters", () => ({
  createCiDispatchAdapter: vi.fn(),
  REPOSITORY_PROVIDER_FOR: { GITHUB_ACTIONS: "GITHUB", GITLAB_CI: "GITLAB" },
}));

vi.mock("~/lib/integrations/adapters/GitRepoAdapter", () => ({
  createGitRepoAdapter: vi.fn(),
}));

vi.mock("~/lib/integrations/credentials", () => ({
  resolveStoredCredentials: vi.fn(async () => ({ personalAccessToken: "pat" })),
}));

vi.mock("~/lib/execution/service", () => ({
  resolveTargetCredentials: vi.fn(async () => ({ personalAccessToken: "pat" })),
  sanitizeExecutionError: vi.fn((err: unknown) =>
    err instanceof Error ? err.message : "Unknown error"
  ),
}));

vi.mock("~/lib/execution/http", () => ({
  assertOutboundUrlAllowed: vi.fn(),
}));

vi.mock("~/lib/services/auditLog", () => ({
  captureAuditEvent: vi.fn(),
}));

import { baseDb } from "~/lib/db";
import { createCiDispatchAdapter } from "~/lib/execution/adapters";
import { canManageExecutionTargets } from "~/lib/execution/auth";
import { resolveTargetCredentials } from "~/lib/execution/service";
import { createGitRepoAdapter } from "~/lib/integrations/adapters/GitRepoAdapter";
import { captureAuditEvent } from "~/lib/services/auditLog";
import { userCanAddEditArea } from "~/lib/services/projectPermissions";
import { encrypt } from "~/utils/encryption";
import { getServerAuthSession } from "~/server/auth";
import {
  createExecutionTarget,
  deleteExecutionTarget,
  getRepositoryDispatchOptions,
  listExecutionTargetChoices,
  listExecutionTargets,
  setExecutionTargetEnabled,
  updateExecutionTarget,
  verifyExecutionTarget,
} from "./execution-targets";

const mockedSession = vi.mocked(getServerAuthSession);
const mockedCanManage = vi.mocked(canManageExecutionTargets);
const mockedCanEdit = vi.mocked(userCanAddEditArea);
const mockedEncrypt = vi.mocked(encrypt);
const mockedCreateDispatchAdapter = vi.mocked(createCiDispatchAdapter);
const mockedCreateGitAdapter = vi.mocked(createGitRepoAdapter);
const mockedResolveTargetCredentials = vi.mocked(resolveTargetCredentials);
const mockedAudit = vi.mocked(captureAuditEvent);
const findFirst = vi.mocked(baseDb.executionTarget.findFirst) as any;
const findMany = vi.mocked(baseDb.executionTarget.findMany) as any;
const createTarget = vi.mocked(baseDb.executionTarget.create) as any;
const updateTarget = vi.mocked(baseDb.executionTarget.update) as any;
const findConfigurations = vi.mocked(baseDb.configurations.findMany) as any;
const findRepo = vi.mocked(baseDb.codeRepository.findFirst) as any;

const PROJECT_ID = 7;
const TARGET_ID = 31;
const REPO_ID = 5;

function targetRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TARGET_ID,
    projectId: PROJECT_ID,
    name: "Nightly",
    provider: "GENERIC_WEBHOOK",
    workflowRef: null,
    defaultRef: "main",
    url: "https://ci.example.com/hooks/tpi",
    staticInputs: { suite: "smoke" },
    timeoutMinutes: 120,
    isEnabled: true,
    credentials: { encrypted: fakeEncrypt('{"secret":"old"}') },
    lastVerifiedAt: null,
    lastVerifyError: null,
    createdAt: new Date("2026-09-01T00:00:00Z"),
    updatedAt: new Date("2026-09-01T00:00:00Z"),
    codeRepository: null,
    ...overrides,
  };
}

/**
 * `nameTaken` shares `executionTarget.findFirst` with the row lookups; it is
 * the only caller that filters on `name`, so route by that.
 */
function mockTargetLookup(row: unknown, nameIsTaken = false) {
  findFirst.mockImplementation((args: any) =>
    Promise.resolve(
      args?.where?.name ? (nameIsTaken ? { id: 999 } : null) : row
    )
  );
}

function asManager(id = "manager-1") {
  mockedSession.mockResolvedValue({
    user: { id, name: "Manager", email: "m@example.com", access: "USER" },
  } as any);
  mockedCanManage.mockResolvedValue(true);
}

function asNonManager(id = "viewer-1") {
  mockedSession.mockResolvedValue({
    user: { id, name: "Viewer", email: "v@example.com", access: "USER" },
  } as any);
  mockedCanManage.mockResolvedValue(false);
}

describe("execution-targets actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedEncrypt.mockImplementation(async (text: string) => fakeEncrypt(text));
    mockedResolveTargetCredentials.mockResolvedValue({
      personalAccessToken: "pat",
    } as any);
    mockTargetLookup(targetRow());
    createTarget.mockResolvedValue(targetRow());
    updateTarget.mockResolvedValue(targetRow());
    findMany.mockResolvedValue([]);
  });

  describe("manager gate", () => {
    it("refuses every manager action for a non-manager without reading or writing", async () => {
      asNonManager();

      const results = await Promise.all([
        listExecutionTargets(PROJECT_ID),
        createExecutionTarget(PROJECT_ID, {
          name: "New",
          provider: "GENERIC_WEBHOOK",
          url: "https://ci.example.com/hooks/tpi",
        }),
        updateExecutionTarget(TARGET_ID, { name: "Renamed" }),
        setExecutionTargetEnabled(TARGET_ID, false),
        deleteExecutionTarget(TARGET_ID),
        verifyExecutionTarget(TARGET_ID),
        getRepositoryDispatchOptions(PROJECT_ID, REPO_ID),
      ]);

      for (const result of results) {
        expect(result).toEqual({ success: false, error: "Forbidden" });
      }
      expect(createTarget).not.toHaveBeenCalled();
      expect(updateTarget).not.toHaveBeenCalled();
      expect(findRepo).not.toHaveBeenCalled();
      expect(mockedCreateDispatchAdapter).not.toHaveBeenCalled();
      expect(mockedAudit).not.toHaveBeenCalled();
    });

    it("refuses every manager action when there is no session", async () => {
      mockedSession.mockResolvedValue(null as any);

      const results = await Promise.all([
        createExecutionTarget(PROJECT_ID, {
          name: "New",
          provider: "GENERIC_WEBHOOK",
          url: "https://ci.example.com/hooks/tpi",
        }),
        updateExecutionTarget(TARGET_ID, { name: "Renamed" }),
        setExecutionTargetEnabled(TARGET_ID, false),
        deleteExecutionTarget(TARGET_ID),
        verifyExecutionTarget(TARGET_ID),
        getRepositoryDispatchOptions(PROJECT_ID, REPO_ID),
      ]);

      for (const result of results) {
        expect(result).toEqual({ success: false, error: "Unauthorized" });
      }
      expect(mockedCanManage).not.toHaveBeenCalled();
      expect(createTarget).not.toHaveBeenCalled();
      expect(updateTarget).not.toHaveBeenCalled();
    });
  });

  describe("createExecutionTarget", () => {
    it("mints a signing secret, stores it encrypted, and reveals the plaintext exactly once", async () => {
      asManager();
      createTarget.mockImplementation(async (args: any) =>
        targetRow({ credentials: args.data.credentials })
      );

      const result = await createExecutionTarget(PROJECT_ID, {
        name: "Nightly",
        provider: "GENERIC_WEBHOOK",
        url: "https://ci.example.com/hooks/tpi",
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      const secret = result.revealedSecret;
      expect(secret).toMatch(/^[0-9a-f]{64}$/);

      const data = createTarget.mock.calls[0][0].data;
      expect(data.credentials).toEqual({
        encrypted: fakeEncrypt(JSON.stringify({ secret })),
      });
      expect(JSON.stringify(data)).not.toContain(secret);
      expect(mockedEncrypt).toHaveBeenCalledWith(JSON.stringify({ secret }));

      // The view the UI keeps only says a credential exists.
      expect(result.target.hasOwnCredentials).toBe(true);
      expect(JSON.stringify(result.target)).not.toContain(secret);
      expect(mockedAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "CREATE",
          entityType: "ExecutionTarget",
        })
      );
    });

    it("encrypts a CI credential and never writes it in the clear", async () => {
      asManager();
      findRepo.mockResolvedValue({ id: REPO_ID, provider: "GITHUB" });
      createTarget.mockImplementation(async (args: any) =>
        targetRow({
          provider: "GITHUB_ACTIONS",
          credentials: args.data.credentials,
          codeRepository: { id: REPO_ID, name: "acme/web", provider: "GITHUB" },
        })
      );

      const result = await createExecutionTarget(PROJECT_ID, {
        name: "CI",
        provider: "GITHUB_ACTIONS",
        codeRepositoryId: REPO_ID,
        workflowRef: "e2e.yml",
        credentials: { personalAccessToken: "ghp_supersecret" },
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.revealedSecret).toBeUndefined();
      const data = createTarget.mock.calls[0][0].data;
      expect(data.credentials.encrypted).toBe(
        fakeEncrypt(JSON.stringify({ personalAccessToken: "ghp_supersecret" }))
      );
      expect(JSON.stringify(data)).not.toContain("ghp_supersecret");
    });

    it("refuses a repository that is limited to other projects", async () => {
      asManager();
      findRepo.mockResolvedValue({ id: REPO_ID, provider: "GITLAB" });
      mockRepositoryGranted.mockResolvedValueOnce(false);

      const result = await createExecutionTarget(PROJECT_ID, {
        name: "Gitlab Pipeline Runner",
        provider: "GITLAB_CI",
        codeRepositoryId: REPO_ID,
        workflowRef: null,
        defaultRef: "main",
        url: null,
        staticInputs: {},
        paramSchema: [],
        timeoutMinutes: 120,
        rotateSecret: false,
      });

      expect(result).toMatchObject({
        success: false,
        errorCode: "automation.settings.errors.repositoryNotGranted",
      });
      expect(mockRepositoryGranted).toHaveBeenCalledWith(
        expect.anything(),
        REPO_ID,
        PROJECT_ID
      );
      expect(createTarget).not.toHaveBeenCalled();
    });

    it("puts the project on a limited repository's list when a system admin creates the target", async () => {
      mockedSession.mockResolvedValue({
        user: { id: "admin-1", name: "Admin", access: "ADMIN" },
      } as any);
      mockedCanManage.mockResolvedValue(true);
      findRepo.mockResolvedValue({ id: REPO_ID, provider: "GITLAB" });
      createTarget.mockImplementation(async (args: any) =>
        targetRow({
          provider: args.data.provider,
          url: null,
          credentials: null,
          codeRepository: {
            id: REPO_ID,
            name: "group/app",
            provider: "GITLAB",
          },
        })
      );

      const result = await createExecutionTarget(PROJECT_ID, {
        name: "Gitlab Pipeline Runner",
        provider: "GITLAB_CI",
        codeRepositoryId: REPO_ID,
        workflowRef: null,
        defaultRef: "main",
        url: null,
        staticInputs: {},
        paramSchema: [],
        timeoutMinutes: 120,
        rotateSecret: false,
      });

      expect(result.success).toBe(true);
      expect(mockEnsureRepositoryGrant).toHaveBeenCalledWith(
        "tx",
        REPO_ID,
        PROJECT_ID
      );
      // A system admin is not asked whether the project is on the list.
      expect(mockRepositoryGranted).not.toHaveBeenCalled();
    });

    it("creates a GitLab target on a registered repository that no QuickScript or Impact config links to the project", async () => {
      asManager();
      findRepo.mockResolvedValue({ id: REPO_ID, provider: "GITLAB" });
      createTarget.mockImplementation(async (args: any) =>
        targetRow({
          provider: args.data.provider,
          url: null,
          credentials: null,
          codeRepository: {
            id: REPO_ID,
            name: "group/app",
            provider: "GITLAB",
          },
        })
      );

      const result = await createExecutionTarget(PROJECT_ID, {
        name: "Gitlab Pipeline Runner",
        provider: "GITLAB_CI",
        codeRepositoryId: REPO_ID,
        workflowRef: null,
        defaultRef: "main",
        url: null,
        staticInputs: {},
        paramSchema: [],
        timeoutMinutes: 120,
        rotateSecret: false,
      });

      expect(result.success).toBe(true);
      expect(findRepo.mock.calls[0][0].where).toEqual({
        id: REPO_ID,
        isDeleted: false,
      });
      expect(createTarget.mock.calls[0][0].data).toMatchObject({
        projectId: PROJECT_ID,
        provider: "GITLAB_CI",
        codeRepositoryId: REPO_ID,
        defaultRef: "main",
      });
    });

    it("refuses a deleted repository before writing", async () => {
      asManager();
      findRepo.mockResolvedValue(null);

      const result = await createExecutionTarget(PROJECT_ID, {
        name: "CI",
        provider: "GITLAB_CI",
        codeRepositoryId: REPO_ID,
      });

      expect(result).toMatchObject({
        success: false,
        errorCode: "automation.settings.errors.repositoryNotFound",
      });
      expect(createTarget).not.toHaveBeenCalled();
    });

    it("rejects a duplicate name before writing", async () => {
      asManager();
      mockTargetLookup(targetRow(), true);

      const result = await createExecutionTarget(PROJECT_ID, {
        name: "Nightly",
        provider: "GENERIC_WEBHOOK",
        url: "https://ci.example.com/hooks/tpi",
      });

      expect(result).toMatchObject({
        success: false,
        errorCode: "automation.settings.errors.nameTaken",
      });
      expect(createTarget).not.toHaveBeenCalled();
    });
  });

  describe("updateExecutionTarget", () => {
    it("leaves credentials untouched when no rotation is asked for", async () => {
      asManager();
      mockTargetLookup(targetRow());

      const result = await updateExecutionTarget(TARGET_ID, {
        name: "Nightly renamed",
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.revealedSecret).toBeUndefined();
      const data = updateTarget.mock.calls[0][0].data;
      expect("credentials" in data).toBe(false);
      expect(mockedEncrypt).not.toHaveBeenCalled();
      expect(mockedAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            credentialsChanged: false,
            secretRotated: false,
          }),
        })
      );
    });

    it("rotates the webhook secret only when rotateSecret is set", async () => {
      asManager();
      mockTargetLookup(targetRow());
      updateTarget.mockImplementation(async (args: any) =>
        targetRow({ credentials: args.data.credentials })
      );

      const result = await updateExecutionTarget(TARGET_ID, {
        rotateSecret: true,
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      const secret = result.revealedSecret;
      expect(secret).toMatch(/^[0-9a-f]{64}$/);
      const data = updateTarget.mock.calls[0][0].data;
      expect(data.credentials).toEqual({
        encrypted: fakeEncrypt(JSON.stringify({ secret })),
      });
      expect(JSON.stringify(data)).not.toContain(secret);
      expect(mockedAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            credentialsChanged: true,
            secretRotated: true,
          }),
        })
      );
    });

    it("mints a secret for a webhook target that has none yet", async () => {
      asManager();
      mockTargetLookup(targetRow({ credentials: null }));

      const result = await updateExecutionTarget(TARGET_ID, {});

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.revealedSecret).toMatch(/^[0-9a-f]{64}$/);
      expect("credentials" in updateTarget.mock.calls[0][0].data).toBe(true);
    });

    it("clears a CI credential override with an explicit null", async () => {
      asManager();
      const row = targetRow({
        provider: "GITHUB_ACTIONS",
        url: null,
        workflowRef: "e2e.yml",
        codeRepository: { id: REPO_ID, name: "acme/web", provider: "GITHUB" },
      });
      mockTargetLookup(row);
      findRepo.mockResolvedValue({ id: REPO_ID, provider: "GITHUB" });
      updateTarget.mockResolvedValue(row);

      const result = await updateExecutionTarget(TARGET_ID, {
        credentials: null,
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect("credentials" in updateTarget.mock.calls[0][0].data).toBe(false);
      expect(baseDb.$executeRaw).toHaveBeenCalled();
      expect(result.target.hasOwnCredentials).toBe(false);
    });

    it("404s when the target is gone, before any permission check", async () => {
      asManager();
      mockTargetLookup(null);

      const result = await updateExecutionTarget(TARGET_ID, { name: "x" });

      expect(result).toEqual({ success: false, error: "Target not found" });
      expect(mockedCanManage).not.toHaveBeenCalled();
    });
  });

  describe("paramSchema", () => {
    const base = {
      name: "Nightly",
      provider: "GENERIC_WEBHOOK" as const,
      url: "https://ci.example.com/hooks/tpi",
    };
    const browser = {
      name: "BROWSER",
      label: "Browser",
      type: "select" as const,
      values: ["chrome", "edge", "firefox", "safari"],
      default: "chrome",
    };

    it("stores a valid declaration and returns it on the view", async () => {
      asManager();
      createTarget.mockImplementation(async (args: any) =>
        targetRow({ paramSchema: args.data.paramSchema })
      );

      const result = await createExecutionTarget(PROJECT_ID, {
        ...base,
        paramSchema: [
          browser,
          {
            name: "TAGS",
            label: "Tags",
            type: "multiselect",
            values: ["smoke", "regression"],
            default: ["smoke"],
          },
          { name: "NOTE", label: "Note", type: "text" },
        ],
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(createTarget.mock.calls[0][0].data.paramSchema).toHaveLength(3);
      expect(result.target.paramSchema[0]).toEqual(browser);
    });

    it.each([
      [
        "a duplicate name",
        [browser, { ...browser, label: "Again" }],
        "paramNameDuplicate",
      ],
      [
        "a reserved TESTPLANIT_ name",
        [{ ...browser, name: "TESTPLANIT_RUN_ID" }],
        "paramNameReserved",
      ],
      [
        "a default outside the values",
        [{ ...browser, default: "opera" }],
        "paramDefaultNotInValues",
      ],
      [
        "an invalid name",
        [{ ...browser, name: "my-browser" }],
        "paramNameInvalid",
      ],
      ["no values", [{ ...browser, values: [] }], "paramValuesRequired"],
      [
        "a multiselect value containing the separator",
        [
          {
            name: "TAGS",
            label: "Tags",
            type: "multiselect" as const,
            values: ["a,b"],
            default: [],
          },
        ],
        "paramValueHasSeparator",
      ],
    ])("rejects %s at save time", async (_label, paramSchema, code) => {
      asManager();

      const result = await createExecutionTarget(PROJECT_ID, {
        ...base,
        paramSchema: paramSchema as any,
      });

      expect(result).toMatchObject({
        success: false,
        errorCode: `automation.settings.errors.${code}`,
      });
      expect(createTarget).not.toHaveBeenCalled();
    });

    it("stores a configuration parameter whose default is assigned to the project", async () => {
      asManager();
      findConfigurations.mockResolvedValue([
        { id: 12, name: "Chrome on Windows", variants: [] },
      ]);
      createTarget.mockImplementation(async (args: any) =>
        targetRow({ paramSchema: args.data.paramSchema })
      );
      const config = {
        name: "CONFIG",
        label: "Configuration",
        type: "configuration" as const,
        multiple: false,
        default: [12],
      };

      const result = await createExecutionTarget(PROJECT_ID, {
        ...base,
        paramSchema: [config],
      });

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.target.paramSchema[0]).toEqual(config);
      expect(findConfigurations.mock.calls[0][0].where).toMatchObject({
        id: { in: [12] },
        projects: { some: { projectId: PROJECT_ID } },
      });
    });

    it("rejects a configuration default that is not assigned to the project", async () => {
      asManager();
      findConfigurations.mockResolvedValue([]);

      const result = await createExecutionTarget(PROJECT_ID, {
        ...base,
        paramSchema: [
          {
            name: "CONFIG",
            label: "Configuration",
            type: "configuration",
            multiple: true,
            default: [12],
          },
        ],
      });

      expect(result).toMatchObject({
        success: false,
        errorCode: "automation.settings.errors.paramConfigurationNotAssigned",
      });
      expect(createTarget).not.toHaveBeenCalled();
    });

    it("rejects a parameter that shares a name with a static input instead of letting it override silently", async () => {
      asManager();

      const result = await createExecutionTarget(PROJECT_ID, {
        ...base,
        staticInputs: { BROWSER: "chrome" },
        paramSchema: [browser],
      });

      expect(result).toMatchObject({
        success: false,
        errorCode: "automation.settings.errors.paramCollidesWithInput",
      });
      expect(createTarget).not.toHaveBeenCalled();
    });

    it("checks an update against the stored static inputs when only the parameters change", async () => {
      asManager();
      mockTargetLookup(targetRow({ staticInputs: { BROWSER: "chrome" } }));

      const result = await updateExecutionTarget(TARGET_ID, {
        paramSchema: [browser],
      });

      expect(result).toMatchObject({
        success: false,
        errorCode: "automation.settings.errors.paramCollidesWithInput",
      });
      expect(updateTarget).not.toHaveBeenCalled();
    });

    it("keeps the stored declaration when an update omits it", async () => {
      asManager();
      mockTargetLookup(targetRow({ paramSchema: [browser] }));
      updateTarget.mockResolvedValue(targetRow({ paramSchema: [browser] }));

      const result = await updateExecutionTarget(TARGET_ID, {
        name: "Renamed",
      });

      expect(result.success).toBe(true);
      expect(updateTarget.mock.calls[0][0].data.paramSchema).toEqual([browser]);
    });
  });

  describe("listExecutionTargetChoices", () => {
    it("returns only the sanitized fields — never url, credentials or inputs", async () => {
      mockedSession.mockResolvedValue({
        user: { id: "runner-1", access: "USER" },
      } as any);
      mockedCanEdit.mockResolvedValue(true);
      findMany.mockResolvedValue([
        {
          id: TARGET_ID,
          name: "Nightly",
          provider: "GENERIC_WEBHOOK",
          defaultRef: "main",
          isEnabled: true,
          paramSchema: [
            {
              name: "BROWSER",
              label: "Browser",
              type: "select",
              values: ["chrome", "edge"],
              default: "chrome",
            },
            { name: "broken", type: "select" },
          ],
        },
      ]);

      const result = await listExecutionTargetChoices(PROJECT_ID);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { projectId: PROJECT_ID, isDeleted: false },
          select: {
            id: true,
            name: true,
            provider: true,
            defaultRef: true,
            isEnabled: true,
            paramSchema: true,
          },
        })
      );
      const selected = findMany.mock.calls[0][0].select;
      for (const leaked of ["url", "credentials", "staticInputs"]) {
        expect(selected).not.toHaveProperty(leaked);
      }
      expect(Object.keys(result.targets[0]).sort()).toEqual([
        "defaultRef",
        "id",
        "isEnabled",
        "name",
        "paramSchema",
        "provider",
      ]);
      // The dispatcher sees the declared parameters (choices and defaults
      // only); a malformed stored entry is dropped rather than failing the list.
      expect(result.targets[0].paramSchema).toEqual([
        {
          name: "BROWSER",
          label: "Browser",
          type: "select",
          values: ["chrome", "edge"],
          default: "chrome",
        },
      ]);
      // This list is open to run editors, so the manager gate is not consulted.
      expect(mockedCanManage).not.toHaveBeenCalled();
    });

    it("refuses a caller without the AutomatedExecution permission in the project", async () => {
      mockedSession.mockResolvedValue({
        user: { id: "viewer-1", access: "USER" },
      } as any);
      mockedCanEdit.mockResolvedValue(false);

      const result = await listExecutionTargetChoices(PROJECT_ID);

      expect(result).toEqual({ success: false, error: "Forbidden" });
      expect(findMany).not.toHaveBeenCalled();
    });

    it("asks the project ladder for AutomatedExecution add/edit in the requested project", async () => {
      // userCanAddEditArea resolves lib/services/areaPermission.ts, the ladder
      // the UI gets, so creators, assigned project admins, Settings-role
      // admins, group grants and the project default all count.
      mockedSession.mockResolvedValue({
        user: { id: "creator-1", access: "USER" },
      } as any);
      mockedCanEdit.mockResolvedValue(true);
      findMany.mockResolvedValue([]);

      const result = await listExecutionTargetChoices(PROJECT_ID);

      expect(result).toEqual({ success: true, targets: [] });
      expect(mockedCanEdit).toHaveBeenCalledWith(
        "creator-1",
        PROJECT_ID,
        "AutomatedExecution",
        "USER"
      );
      expect(findMany.mock.calls[0][0].where).toEqual({
        projectId: PROJECT_ID,
        isDeleted: false,
      });
    });

    it("refuses an unauthenticated caller", async () => {
      mockedSession.mockResolvedValue(null as any);

      const result = await listExecutionTargetChoices(PROJECT_ID);

      expect(result).toEqual({ success: false, error: "Unauthorized" });
      expect(mockedCanEdit).not.toHaveBeenCalled();
      expect(findMany).not.toHaveBeenCalled();
    });
  });

  describe("verifyExecutionTarget", () => {
    it("stores lastVerifyError when the adapter reports the target unusable", async () => {
      asManager();
      mockTargetLookup(targetRow({ codeRepository: null }));
      mockedCreateDispatchAdapter.mockReturnValue({
        testDispatchCapability: vi.fn(async () => ({
          ok: false,
          error: "Workflow e2e.yml not found",
          warnings: [],
        })),
      } as any);

      const result = await verifyExecutionTarget(TARGET_ID);

      expect(result).toMatchObject({
        success: true,
        capability: { ok: false, error: "Workflow e2e.yml not found" },
      });
      expect(updateTarget).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: TARGET_ID },
          data: expect.objectContaining({
            lastVerifyError: "Workflow e2e.yml not found",
          }),
        })
      );
      expect(updateTarget.mock.calls[0][0].data.lastVerifiedAt).toBeInstanceOf(
        Date
      );
    });

    it("stores the sanitized message when resolving the credential throws", async () => {
      asManager();
      mockTargetLookup(targetRow());
      mockedResolveTargetCredentials.mockRejectedValue(
        new Error("No credential configured")
      );

      const result = await verifyExecutionTarget(TARGET_ID);

      expect(result).toMatchObject({ success: true });
      expect(updateTarget.mock.calls[0][0].data.lastVerifyError).toBe(
        "No credential configured"
      );
      expect(mockedCreateDispatchAdapter).not.toHaveBeenCalled();
    });

    it("clears lastVerifyError on success and does not store warnings", async () => {
      asManager();
      mockTargetLookup(targetRow());
      mockedCreateDispatchAdapter.mockReturnValue({
        testDispatchCapability: vi.fn(async () => ({
          ok: true,
          warnings: ["the workflow does not declare tpi_case_ids"],
        })),
      } as any);

      const result = await verifyExecutionTarget(TARGET_ID);

      expect(result).toMatchObject({ success: true });
      expect(updateTarget.mock.calls[0][0].data.lastVerifyError).toBeNull();
    });

    it("404s when the target is gone", async () => {
      asManager();
      mockTargetLookup(null);

      const result = await verifyExecutionTarget(TARGET_ID);

      expect(result).toEqual({ success: false, error: "Target not found" });
      expect(updateTarget).not.toHaveBeenCalled();
    });
  });

  describe("getRepositoryDispatchOptions", () => {
    it("offers branches and workflows for any registered repository, linked to the project or not", async () => {
      asManager();
      findRepo.mockResolvedValue({
        id: REPO_ID,
        provider: "GITHUB",
        credentials: { encrypted: "x" },
        settings: { owner: "acme" },
      });
      mockedCreateGitAdapter.mockReturnValue({
        listBranches: vi.fn(async () => [
          { name: "main", isDefault: true },
          { name: "dev", isDefault: false },
        ]),
      } as any);
      mockedCreateDispatchAdapter.mockReturnValue({
        listWorkflows: vi.fn(async () => [{ path: "e2e.yml", name: "E2E" }]),
      } as any);

      const result = await getRepositoryDispatchOptions(PROJECT_ID, REPO_ID);

      expect(findRepo.mock.calls[0][0].where).toEqual({
        id: REPO_ID,
        isDeleted: false,
      });
      expect(result).toMatchObject({
        success: true,
        branches: ["main", "dev"],
        defaultBranch: "main",
        workflows: [{ path: "e2e.yml", name: "E2E" }],
      });
    });

    it("refuses a connection limited to other projects without reading it", async () => {
      asManager();
      mockRepositoryGranted.mockResolvedValueOnce(false);

      const result = await getRepositoryDispatchOptions(PROJECT_ID, REPO_ID);

      expect(result).toEqual({
        success: false,
        error: "Code repository not found",
      });
      expect(mockRepositoryGranted).toHaveBeenCalledWith(
        expect.anything(),
        REPO_ID,
        PROJECT_ID
      );
      expect(findRepo).not.toHaveBeenCalled();
      expect(mockedCreateGitAdapter).not.toHaveBeenCalled();
    });

    it.each([[{ not: 0 }], [undefined], ["7"]])(
      "refuses %j in place of the connection id",
      async (repositoryId) => {
        asManager();

        const result = await getRepositoryDispatchOptions(
          PROJECT_ID,
          repositoryId as never
        );

        expect(result).toEqual({
          success: false,
          error: "Code repository not found",
        });
        expect(findRepo).not.toHaveBeenCalled();
      }
    );

    it("refuses a deleted repository and never reaches an adapter", async () => {
      asManager();
      findRepo.mockResolvedValue(null);

      const result = await getRepositoryDispatchOptions(PROJECT_ID, REPO_ID);

      expect(result).toEqual({
        success: false,
        error: "Code repository not found",
      });
      expect(mockedCreateGitAdapter).not.toHaveBeenCalled();
      expect(mockedCreateDispatchAdapter).not.toHaveBeenCalled();
    });

    it("skips the workflow listing for a non-GitHub repository", async () => {
      asManager();
      findRepo.mockResolvedValue({
        id: REPO_ID,
        provider: "GITLAB",
        credentials: { encrypted: "x" },
        settings: null,
      });
      mockedCreateGitAdapter.mockReturnValue({
        listBranches: vi.fn(async () => [{ name: "main", isDefault: true }]),
      } as any);

      const result = await getRepositoryDispatchOptions(PROJECT_ID, REPO_ID);

      expect(result).toMatchObject({ success: true, workflows: [] });
      expect(mockedCreateDispatchAdapter).not.toHaveBeenCalled();
    });

    it("degrades to a warning when the provider call fails", async () => {
      asManager();
      findRepo.mockResolvedValue({
        id: REPO_ID,
        provider: "GITHUB",
        credentials: { encrypted: "x" },
        settings: null,
      });
      mockedCreateGitAdapter.mockReturnValue({
        listBranches: vi.fn(async () => {
          throw new Error("Bad credentials");
        }),
      } as any);

      const result = await getRepositoryDispatchOptions(PROJECT_ID, REPO_ID);

      expect(result).toMatchObject({
        success: true,
        warning: "Bad credentials",
        branches: [],
      });
    });
  });

  describe("setExecutionTargetEnabled / deleteExecutionTarget", () => {
    it("toggles isEnabled and audits the flag change", async () => {
      asManager();
      mockTargetLookup({ id: TARGET_ID, projectId: PROJECT_ID, name: "N" });
      updateTarget.mockResolvedValue(targetRow({ isEnabled: false }));

      const result = await setExecutionTargetEnabled(TARGET_ID, false);

      expect(result).toMatchObject({ success: true });
      expect(updateTarget).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: TARGET_ID },
          data: { isEnabled: false },
        })
      );
      expect(mockedAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          changes: { isEnabled: { old: true, new: false } },
        })
      );
    });

    it("does not switch a target back on while its repository is limited to other projects", async () => {
      asManager();
      mockTargetLookup({
        id: TARGET_ID,
        projectId: PROJECT_ID,
        name: "N",
        codeRepositoryId: REPO_ID,
      });
      mockRepositoryGranted.mockResolvedValueOnce(false);

      const result = await setExecutionTargetEnabled(TARGET_ID, true);

      expect(result).toMatchObject({
        success: false,
        errorCode: "automation.settings.errors.repositoryNotGranted",
      });
      expect(updateTarget).not.toHaveBeenCalled();
    });

    it("still switches such a target off", async () => {
      asManager();
      mockTargetLookup({
        id: TARGET_ID,
        projectId: PROJECT_ID,
        name: "N",
        codeRepositoryId: REPO_ID,
      });
      mockRepositoryGranted.mockResolvedValue(false);
      updateTarget.mockResolvedValue(targetRow({ isEnabled: false }));

      const result = await setExecutionTargetEnabled(TARGET_ID, false);

      expect(result).toMatchObject({ success: true });
      mockRepositoryGranted.mockResolvedValue(true);
    });

    it("soft-deletes and disables rather than removing the row", async () => {
      asManager();
      mockTargetLookup({ id: TARGET_ID, projectId: PROJECT_ID, name: "N" });

      const result = await deleteExecutionTarget(TARGET_ID);

      expect(result).toEqual({ success: true });
      const data = updateTarget.mock.calls[0][0].data;
      expect(data.isDeleted).toBe(true);
      expect(data.isEnabled).toBe(false);
      expect(data).not.toHaveProperty("deletedAt");
      expect(mockedAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: "DELETE" })
      );
    });
  });
});
