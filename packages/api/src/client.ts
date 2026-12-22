import type {
  TestPlanItClientConfig,
  ApiError,
  TestRun,
  RepositoryCase,
  TestRunCase,
  TestRunResult,
  Status,
  Project,
  Configuration,
  Milestone,
  WorkflowState,
  RepositoryFolder,
  Template,
  Tag,
  Attachment,
  CreateTestRunOptions,
  UpdateTestRunOptions,
  CreateTestCaseOptions,
  SetTestCaseTagsOptions,
  UpdateTestCaseOptions,
  CreateTestCasesOptions,
  CreateTestCasesResult,
  CreateStepOptions,
  CreateStepsOptions,
  RequestStepDerivationOptions,
  GenerateQuickScriptOptions,
  GenerateQuickScriptResult,
  Step,
  CreateTagOptions,
  CreateFolderOptions,
  AddTestCaseToRunOptions,
  CreateTestResultOptions,
  SubmitTestResultOptions,
  SubmitTestResultResponse,
  ListTestRunsOptions,
  PaginatedResponse,
  FindTestCaseOptions,
  FindTestCaseByCustomFieldOptions,
  FindOrCreateTestCaseResult,
  ImportTestResultsOptions,
  ImportProgressEvent,
  NormalizedStatus,
  JUnitTestSuite,
  JUnitTestResult,
  CreateJUnitTestSuiteOptions,
  CreateJUnitTestResultOptions,
  UpdateJUnitTestSuiteOptions,
  AutomationPlan,
  ExecutionConclusion,
} from "./types.js";
import { tipTapDoc } from "./tipTapDoc.js";
import {
  mergeRunMetadataIntoDoc,
  parseRunMetadataFromDoc,
  type RunMetadata,
} from "./runMetadata.js";

/**
 * Custom error class for TestPlanIt API errors
 */
export class TestPlanItError extends Error {
  public statusCode?: number;
  public code?: string;
  public details?: unknown;

  constructor(message: string, options?: Partial<ApiError>) {
    super(message);
    this.name = "TestPlanItError";
    this.statusCode = options?.statusCode;
    this.code = options?.code;
    this.details = options?.details;
  }
}

/**
 * Detect a unique-constraint violation regardless of how the server phrases it.
 * Prefers stable signals — Postgres SQLSTATE 23505 surfaced as `dbErrorCode`
 * in the ZenStack error body, or a Prisma P2002 code — and falls back to the
 * known message phrasings for servers that only send text.
 */
export function isUniqueConstraintViolation(error: unknown): boolean {
  if (!(error instanceof TestPlanItError)) return false;

  const detailsError =
    typeof error.details === "object" && error.details !== null
      ? (error.details as { error?: { dbErrorCode?: string; code?: string } })
          .error
      : undefined;
  if (detailsError?.dbErrorCode === "23505") return true;
  if (detailsError?.code === "P2002" || error.code === "P2002") return true;

  const message = error.message ?? "";
  return (
    message.includes("Unique constraint failed") ||
    message.includes("duplicate key value violates unique constraint")
  );
}

/**
 * ZenStack response wrapper
 */
interface ZenStackResponse<T> {
  data?: T;
  error?: {
    message: string;
    code?: string;
  };
}

/**
 * CLI Lookup request
 */
interface LookupRequest {
  projectId?: number;
  type:
    "project" | "state" | "config" | "milestone" | "tag" | "folder" | "testRun";
  name: string;
  createIfMissing?: boolean;
}

/**
 * CLI Lookup response
 */
interface LookupResponse {
  id: number;
  name: string;
  created?: boolean;
}

/**
 * TestPlanIt API Client
 *
 * Official JavaScript/TypeScript client for interacting with the TestPlanIt API.
 * Uses the ZenStack /api/model endpoints for CRUD operations and /api/cli/lookup for name lookups.
 *
 * @example
 * ```typescript
 * import { TestPlanItClient } from '@testplanit/api';
 *
 * const client = new TestPlanItClient({
 *   baseUrl: 'https://testplanit.example.com',
 *   apiToken: 'tpi_your_token_here',
 * });
 *
 * // Create a test run
 * const testRun = await client.createTestRun({
 *   projectId: 1,
 *   name: 'Automated Test Run',
 * });
 * ```
 */
export class TestPlanItClient {
  private readonly baseUrl: string;
  private readonly apiToken: string;
  private readonly timeout: number;
  private readonly maxRetries: number;
  private readonly retryDelay: number;
  private readonly headers: Record<string, string>;

  // Cache for statuses to avoid repeated lookups
  private statusCache: Map<number, Status[]> = new Map();
  /**
   * Set after a create is rejected while carrying `worker` — an older server
   * (schema without JUnitTestResult.worker) fails the whole create over this
   * optional metadata, so stop sending it for the rest of the run.
   */
  private junitWorkerFieldUnsupported = false;

  constructor(config: TestPlanItClientConfig) {
    if (!config.baseUrl) {
      throw new TestPlanItError("baseUrl is required");
    }
    if (!config.apiToken) {
      throw new TestPlanItError("apiToken is required");
    }

    // Normalize base URL (remove trailing slash)
    this.baseUrl = config.baseUrl.replace(/\/$/, "");
    this.apiToken = config.apiToken;
    this.timeout = config.timeout ?? 30000;
    this.maxRetries = config.maxRetries ?? 3;
    this.retryDelay = config.retryDelay ?? 1000;
    this.headers = config.headers ?? {};
  }

  // ============================================================================
  // HTTP Methods
  // ============================================================================

  /**
   * Make an authenticated request to the API
   */
  private async request<T>(
    method: string,
    path: string,
    options?: {
      body?: unknown;
      query?: Record<string, string | number | boolean | undefined>;
      headers?: Record<string, string>;
      /** Per-call override of the client's default request timeout (ms). */
      timeout?: number;
    }
  ): Promise<T> {
    // Joined as strings: new URL(path, base) would drop a path prefix on base.
    const url = new URL(`${this.baseUrl}${path}`);

    // Add query parameters
    if (options?.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiToken}`,
      "Content-Type": "application/json",
      ...this.headers,
      ...options?.headers,
    };

    const fetchOptions: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(options?.timeout ?? this.timeout),
    };

    if (options?.body && method !== "GET") {
      fetchOptions.body = JSON.stringify(options.body);
    }

    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const response = await fetch(url.toString(), fetchOptions);

        // Honor 429 rate-limit backoff before treating it as an error: wait
        // the server's Retry-After (capped at 60s so a long hourly-reset
        // window can't hang a run) and retry, so transient bursts don't fail
        // otherwise-valid requests.
        if (response.status === 429 && attempt < this.maxRetries) {
          const retryAfter = response.headers.get("retry-after");
          const seconds = retryAfter ? Number(retryAfter) : NaN;
          const waitMs = Number.isFinite(seconds)
            ? Math.min(seconds * 1000, 60000)
            : this.retryDelay * (attempt + 1);
          await this.sleep(waitMs);
          continue;
        }

        if (!response.ok) {
          const errorBody = await response.text();
          let errorMessage = `HTTP ${response.status}: ${response.statusText}`;
          let errorDetails: unknown;

          try {
            const parsed = JSON.parse(errorBody);
            // Extract message from various error response formats
            if (typeof parsed.message === "string") {
              errorMessage = parsed.message;
            } else if (typeof parsed.error === "string") {
              errorMessage = parsed.error;
            } else if (
              typeof parsed.error === "object" &&
              parsed.error !== null
            ) {
              // ZenStack returns { error: { message: 'string', ... } }
              errorMessage =
                parsed.error.message ||
                parsed.error.reason ||
                JSON.stringify(parsed.error);
            } else if (
              parsed.error === undefined &&
              parsed.message === undefined
            ) {
              // Unknown format, include full body
              errorMessage = `HTTP ${response.status}: ${JSON.stringify(
                parsed
              )}`;
            }
            errorDetails = parsed;
          } catch {
            // Body is not JSON
            if (errorBody) {
              // Truncate very long error bodies (like HTML 404 pages)
              errorMessage =
                errorBody.length > 500
                  ? errorBody.slice(0, 500) + "..."
                  : errorBody;
            }
          }

          throw new TestPlanItError(errorMessage, {
            statusCode: response.status,
            details: errorDetails,
          });
        }

        // Handle empty responses
        const text = await response.text();
        if (!text) {
          return undefined as T;
        }

        return JSON.parse(text) as T;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));

        // Don't retry on client errors (4xx) except 429 (rate limit)
        if (error instanceof TestPlanItError) {
          if (
            error.statusCode &&
            error.statusCode >= 400 &&
            error.statusCode < 500 &&
            error.statusCode !== 429
          ) {
            throw error;
          }
        }

        // Wait before retrying
        if (attempt < this.maxRetries) {
          await this.sleep(this.retryDelay * (attempt + 1));
        }
      }
    }

    throw lastError;
  }

  /**
   * Make a ZenStack model API request
   * ZenStack endpoints are: /api/model/{model}/{operation}
   * Based on the OpenAPI spec:
   * - Read operations (findMany, findFirst, findUnique, count, aggregate, groupBy) use GET with ?q= parameter
   * - create, createMany, upsert use POST with body
   * - update, updateMany use PATCH with body
   * - delete, deleteMany use DELETE with body
   */
  private async zenstack<T>(
    model: string,
    operation: string,
    body?: unknown
  ): Promise<T> {
    const readOperations = [
      "findMany",
      "findFirst",
      "findUnique",
      "count",
      "aggregate",
      "groupBy",
    ];
    const postOperations = ["create", "createMany", "upsert"];
    const patchOperations = ["update", "updateMany"];
    const deleteOperations = ["delete", "deleteMany"];

    let response: ZenStackResponse<T>;

    if (readOperations.includes(operation)) {
      // Read operations use GET with ?q= parameter
      if (body) {
        const queryParam = encodeURIComponent(JSON.stringify(body));
        response = await this.request<ZenStackResponse<T>>(
          "GET",
          `/api/model/${model}/${operation}?q=${queryParam}`
        );
      } else {
        response = await this.request<ZenStackResponse<T>>(
          "GET",
          `/api/model/${model}/${operation}`
        );
      }
    } else if (postOperations.includes(operation)) {
      response = await this.request<ZenStackResponse<T>>(
        "POST",
        `/api/model/${model}/${operation}`,
        { body }
      );
    } else if (patchOperations.includes(operation)) {
      response = await this.request<ZenStackResponse<T>>(
        "PATCH",
        `/api/model/${model}/${operation}`,
        { body }
      );
    } else if (deleteOperations.includes(operation)) {
      response = await this.request<ZenStackResponse<T>>(
        "DELETE",
        `/api/model/${model}/${operation}`,
        { body }
      );
    } else {
      // Default to POST for any other operation
      response = await this.request<ZenStackResponse<T>>(
        "POST",
        `/api/model/${model}/${operation}`,
        { body }
      );
    }

    // Handle ZenStack error responses
    if (response && typeof response === "object" && "error" in response) {
      const error = (response as ZenStackResponse<T>).error;
      if (error) {
        // Handle various error formats
        let message: string;
        if (typeof error === "string") {
          message = error;
        } else if (typeof error === "object" && error !== null) {
          message = error.message || JSON.stringify(error);
        } else {
          message = String(error);
        }
        throw new TestPlanItError(message, {
          code:
            typeof error === "object" && error !== null
              ? error.code
              : undefined,
          details: error,
        });
      }
    }

    // Handle case where response is null/undefined
    if (response === null || response === undefined) {
      return undefined as T;
    }

    // Extract data from response
    if (typeof response === "object" && "data" in response) {
      return (response as ZenStackResponse<T>).data as T;
    }

    // If response doesn't have data property, return as-is (shouldn't happen with ZenStack)
    return response as T;
  }

  /**
   * Make a multipart form data request
   */
  private async requestFormData<T>(
    method: string,
    path: string,
    formData: FormData,
    options?: {
      query?: Record<string, string | number | boolean | undefined>;
      /** Per-call override of the client's default request timeout (ms). */
      timeout?: number;
    }
  ): Promise<T> {
    // Joined as strings: new URL(path, base) would drop a path prefix on base.
    const url = new URL(`${this.baseUrl}${path}`);

    if (options?.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiToken}`,
      ...this.headers,
    };

    // Don't set Content-Type - let fetch set it with boundary
    const fetchOptions: RequestInit = {
      method,
      headers,
      body: formData,
      signal: AbortSignal.timeout(options?.timeout ?? this.timeout),
    };

    const response = await fetch(url.toString(), fetchOptions);

    if (!response.ok) {
      const errorBody = await response.text();
      let errorMessage = `HTTP ${response.status}: ${response.statusText}`;

      try {
        const parsed = JSON.parse(errorBody);
        errorMessage = parsed.message || parsed.error || errorMessage;
      } catch {
        if (errorBody) {
          errorMessage = errorBody;
        }
      }

      throw new TestPlanItError(errorMessage, { statusCode: response.status });
    }

    const text = await response.text();
    if (!text) {
      return undefined as T;
    }

    return JSON.parse(text) as T;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // ============================================================================
  // CLI Lookup (for name-to-ID resolution)
  // ============================================================================

  /**
   * Look up an entity by name and get its ID
   * Uses the /api/cli/lookup endpoint
   */
  async lookup(options: LookupRequest): Promise<LookupResponse> {
    return this.request<LookupResponse>("POST", "/api/cli/lookup", {
      body: options,
    });
  }

  // ============================================================================
  // Projects
  // ============================================================================

  /**
   * Get project by ID
   */
  async getProject(projectId: number): Promise<Project> {
    return this.zenstack<Project>("projects", "findUnique", {
      where: { id: projectId },
    });
  }

  /**
   * List all projects accessible to the authenticated user
   */
  async listProjects(): Promise<Project[]> {
    return this.zenstack<Project[]>("projects", "findMany", {
      where: { isDeleted: false },
    });
  }

  // ============================================================================
  // Statuses
  // ============================================================================

  /**
   * Get all statuses for a project (with Automation scope)
   */
  async getStatuses(projectId: number): Promise<Status[]> {
    // Check cache first
    if (this.statusCache.has(projectId)) {
      return this.statusCache.get(projectId)!;
    }

    const statuses = await this.zenstack<Status[]>("status", "findMany", {
      where: {
        isEnabled: true,
        isDeleted: false,
        projects: {
          some: {
            projectId: projectId,
          },
        },
        scope: {
          some: {
            scope: {
              name: "Automation",
            },
          },
        },
      },
      include: {
        color: true,
      },
      orderBy: [{ order: "asc" }, { id: "asc" }],
    });

    this.statusCache.set(projectId, statuses);
    return statuses;
  }

  /**
   * Get the ID of the status a normalized result maps to in a project.
   *
   * A status that carries the word, as its system name, its name or one of
   * its aliases, wins; after those, one with an alias that contains the word.
   * Statuses are admin-defined, so when none does, the status is chosen by its
   * flags: the first success status for `passed`, the first failure status for
   * `failed`, and the first completed status that is neither for `skipped`.
   * `blocked` and `pending` have no flags of their own and are matched by word
   * only.
   */
  async getStatusId(
    projectId: number,
    status: NormalizedStatus
  ): Promise<number | undefined> {
    const statuses = await this.getStatuses(projectId);

    // Map normalized status to system names
    const systemNameMap: Record<NormalizedStatus, string[]> = {
      passed: ["passed", "pass", "success"],
      failed: ["failed", "fail", "failure", "error"],
      skipped: ["skipped", "skip", "ignored"],
      blocked: ["blocked", "block"],
      pending: ["pending", "untested", "not_run"],
    };

    const systemNames = systemNameMap[status];

    for (const systemName of systemNames) {
      const found =
        statuses.find(
          (s) =>
            s.systemName.toLowerCase() === systemName ||
            s.name.toLowerCase() === systemName ||
            (s.aliases ?? "")
              .toLowerCase()
              .split(",")
              .some((alias) => alias.trim() === systemName)
        ) ??
        statuses.find((s) => s.aliases?.toLowerCase().includes(systemName));
      if (found) {
        return found.id;
      }
    }

    const matchesFlags: Partial<
      Record<NormalizedStatus, (s: Status) => boolean>
    > = {
      passed: (s) => s.isSuccess && !s.isFailure,
      failed: (s) => s.isFailure && !s.isSuccess,
      skipped: (s) => !s.isSuccess && !s.isFailure && s.isCompleted,
    };
    const byFlags = matchesFlags[status];

    return byFlags ? statuses.find(byFlags)?.id : undefined;
  }

  /**
   * Clear the status cache (useful if statuses are updated)
   */
  clearStatusCache(): void {
    this.statusCache.clear();
  }

  // ============================================================================
  // Test Runs
  // ============================================================================

  /**
   * Create a new test run
   */
  async createTestRun(options: CreateTestRunOptions): Promise<TestRun> {
    // Get the IN_PROGRESS workflow state for RUNS (or first available if none)
    const workflows = await this.zenstack<WorkflowState[]>(
      "workflows",
      "findMany",
      {
        where: {
          isEnabled: true,
          isDeleted: false,
          scope: "RUNS",
          workflowType: "IN_PROGRESS",
          projects: {
            some: { projectId: options.projectId },
          },
        },
        orderBy: { order: "asc" },
        take: 1,
      }
    );

    // Fall back to any RUNS workflow if no IN_PROGRESS one exists
    let defaultStateId = options.stateId || workflows[0]?.id;
    if (!defaultStateId) {
      const fallbackWorkflows = await this.zenstack<WorkflowState[]>(
        "workflows",
        "findMany",
        {
          where: {
            isEnabled: true,
            isDeleted: false,
            scope: "RUNS",
            projects: {
              some: { projectId: options.projectId },
            },
          },
          orderBy: { order: "asc" },
          take: 1,
        }
      );
      defaultStateId = fallbackWorkflows[0]?.id;
    }

    if (!defaultStateId) {
      throw new TestPlanItError(
        "No workflow state found for test runs in this project"
      );
    }

    // ZenStack REST API requires relation syntax (connect) instead of scalar FK fields
    const data: Record<string, unknown> = {
      name: options.name,
      testRunType: options.testRunType ?? "REGULAR",
      project: { connect: { id: options.projectId } },
      state: { connect: { id: defaultStateId } },
    };

    // Add optional relations
    if (options.configId) {
      data.configuration = { connect: { id: options.configId } };
    }
    if (options.milestoneId) {
      data.milestone = { connect: { id: options.milestoneId } };
    }
    if (options.tagIds?.length) {
      data.tags = { connect: options.tagIds.map((id) => ({ id })) };
    }
    if (options.note) {
      data.note = options.note;
    }
    if (options.docs) {
      data.docs = options.docs;
    }

    return this.zenstack<TestRun>("testRuns", "create", { data });
  }

  /**
   * Get a test run by ID
   */
  async getTestRun(testRunId: number): Promise<TestRun> {
    return this.zenstack<TestRun>("testRuns", "findUnique", {
      where: { id: testRunId },
    });
  }

  /**
   * The plan a CI job executes for a run: its automated cases with the
   * identifiers a runner filter can match on. `executionId` applies an
   * execution's ad-hoc subset and ref. Read-only tokens are accepted.
   */
  async getAutomationPlan(
    testRunId: number,
    executionId?: number
  ): Promise<AutomationPlan> {
    return this.request<AutomationPlan>(
      "GET",
      `/api/test-runs/${testRunId}/automation-plan`,
      { query: { executionId } }
    );
  }

  /**
   * Report an execution's outcome to TestPlanIt. Needed for generic-webhook
   * targets, which TestPlanIt cannot poll; harmless for the others.
   */
  async finishExecution(
    testRunId: number,
    executionId: number,
    conclusion: ExecutionConclusion,
    message?: string
  ): Promise<{ id: number; status: string }> {
    return this.request(
      "POST",
      `/api/test-runs/${testRunId}/executions/${executionId}/finish`,
      { body: { conclusion, ...(message ? { message } : {}) } }
    );
  }

  /**
   * Update a test run
   */
  async updateTestRun(
    testRunId: number,
    options: UpdateTestRunOptions
  ): Promise<TestRun> {
    return this.zenstack<TestRun>("testRuns", "update", {
      where: { id: testRunId },
      data: options,
    });
  }

  /**
   * Complete a test run
   * Sets isCompleted to true and updates the workflow state to the first DONE state
   * @param testRunId - The test run ID
   * @param projectId - The project ID (required to look up the DONE workflow state)
   */
  async completeTestRun(
    testRunId: number,
    projectId: number
  ): Promise<TestRun> {
    // Get the DONE workflow state for RUNS
    const workflows = await this.zenstack<WorkflowState[]>(
      "workflows",
      "findMany",
      {
        where: {
          isEnabled: true,
          isDeleted: false,
          scope: "RUNS",
          workflowType: "DONE",
          projects: {
            some: { projectId },
          },
        },
        orderBy: { order: "asc" },
        take: 1,
      }
    );

    const doneStateId = workflows[0]?.id;

    // Build update data - completedAt is auto-set by the backend when isCompleted becomes true
    const updateData: UpdateTestRunOptions = {
      isCompleted: true,
    };
    if (doneStateId) {
      updateData.state = { connect: { id: doneStateId } };
    }

    return this.updateTestRun(testRunId, updateData);
  }

  /**
   * List test runs for a project
   * Uses the dedicated /api/test-runs/completed endpoint
   */
  async listTestRuns(
    options: ListTestRunsOptions
  ): Promise<PaginatedResponse<TestRun>> {
    const response = await this.request<{
      runs: TestRun[];
      totalCount: number;
      pageCount: number;
    }>("GET", "/api/test-runs/completed", {
      query: {
        projectId: options.projectId,
        page: options.page ?? 1,
        pageSize: options.pageSize ?? 25,
        search: options.search,
        runType: options.runType,
      },
    });

    return {
      data: response.runs,
      totalCount: response.totalCount,
      pageCount: response.pageCount,
      page: options.page ?? 1,
      pageSize: options.pageSize ?? 25,
    };
  }

  /**
   * Find a test run by name using CLI lookup
   */
  async findTestRunByName(
    projectId: number,
    name: string
  ): Promise<TestRun | undefined> {
    try {
      const result = await this.lookup({ projectId, type: "testRun", name });
      return this.getTestRun(result.id);
    } catch (error) {
      if (error instanceof TestPlanItError && error.statusCode === 404) {
        return undefined;
      }
      throw error;
    }
  }

  // ============================================================================
  // Configurations
  // ============================================================================

  /**
   * List all configurations
   */
  async listConfigurations(_projectId?: number): Promise<Configuration[]> {
    return this.zenstack<Configuration[]>("configurations", "findMany", {
      where: {
        isDeleted: false,
        isEnabled: true,
      },
    });
  }

  /**
   * Find a configuration by name using CLI lookup
   */
  async findConfigurationByName(
    projectId: number,
    name: string
  ): Promise<Configuration | undefined> {
    try {
      const result = await this.lookup({ type: "config", name });
      return this.zenstack<Configuration>("configurations", "findUnique", {
        where: { id: result.id },
      });
    } catch (error) {
      if (error instanceof TestPlanItError && error.statusCode === 404) {
        return undefined;
      }
      throw error;
    }
  }

  // ============================================================================
  // Milestones
  // ============================================================================

  /**
   * List all milestones for a project
   */
  async listMilestones(projectId: number): Promise<Milestone[]> {
    return this.zenstack<Milestone[]>("milestones", "findMany", {
      where: {
        projectId: projectId,
        isDeleted: false,
      },
    });
  }

  /**
   * Find a milestone by name using CLI lookup
   */
  async findMilestoneByName(
    projectId: number,
    name: string
  ): Promise<Milestone | undefined> {
    try {
      const result = await this.lookup({ projectId, type: "milestone", name });
      return this.zenstack<Milestone>("milestones", "findUnique", {
        where: { id: result.id },
      });
    } catch (error) {
      if (error instanceof TestPlanItError && error.statusCode === 404) {
        return undefined;
      }
      throw error;
    }
  }

  // ============================================================================
  // Workflow States
  // ============================================================================

  /**
   * List all workflow states for a project (RUNS scope)
   */
  async listWorkflowStates(projectId: number): Promise<WorkflowState[]> {
    return this.zenstack<WorkflowState[]>("workflows", "findMany", {
      where: {
        isEnabled: true,
        isDeleted: false,
        scope: "RUNS",
        projects: {
          some: { projectId: projectId },
        },
      },
      orderBy: { order: "asc" },
    });
  }

  /**
   * Find a workflow state by name using CLI lookup
   */
  async findWorkflowStateByName(
    projectId: number,
    name: string
  ): Promise<WorkflowState | undefined> {
    try {
      const result = await this.lookup({ projectId, type: "state", name });
      return this.zenstack<WorkflowState>("workflows", "findUnique", {
        where: { id: result.id },
      });
    } catch (error) {
      if (error instanceof TestPlanItError && error.statusCode === 404) {
        return undefined;
      }
      throw error;
    }
  }

  // ============================================================================
  // Repository Folders
  // ============================================================================

  /**
   * List all folders for a project
   */
  async listFolders(projectId: number): Promise<RepositoryFolder[]> {
    return this.zenstack<RepositoryFolder[]>("repositoryFolders", "findMany", {
      where: {
        projectId: projectId,
        isDeleted: false,
      },
    });
  }

  /**
   * Find a folder by name using CLI lookup
   */
  async findFolderByName(
    projectId: number,
    name: string
  ): Promise<RepositoryFolder | undefined> {
    try {
      const result = await this.lookup({ projectId, type: "folder", name });
      return this.zenstack<RepositoryFolder>(
        "repositoryFolders",
        "findUnique",
        {
          where: { id: result.id },
        }
      );
    } catch (error) {
      if (error instanceof TestPlanItError && error.statusCode === 404) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Create a new folder
   */
  async createFolder(options: CreateFolderOptions): Promise<RepositoryFolder> {
    // Get or create repository for the project
    let repositories = await this.zenstack<{ id: number }[]>(
      "repositories",
      "findMany",
      {
        where: {
          projectId: options.projectId,
          isActive: true,
          isDeleted: false,
          isArchived: false,
        },
        take: 1,
      }
    );

    let repositoryId: number;
    if (repositories.length === 0) {
      const newRepo = await this.zenstack<{ id: number }>(
        "repositories",
        "create",
        {
          data: {
            project: { connect: { id: options.projectId } },
            isActive: true,
          },
        }
      );
      repositoryId = newRepo.id;
    } else {
      repositoryId = repositories[0].id;
    }

    const data: Record<string, unknown> = {
      name: options.name,
      project: { connect: { id: options.projectId } },
      repository: { connect: { id: repositoryId } },
    };

    if (options.parentId) {
      data.parent = { connect: { id: options.parentId } };
    }

    return this.zenstack<RepositoryFolder>("repositoryFolders", "create", {
      data,
    });
  }

  /**
   * In-flight and completed folder creations keyed by
   * projectId + parentId + name, so concurrent path walks that share an
   * ancestor (e.g. sibling describes) share a single create per folder.
   */
  private folderCreates = new Map<string, Promise<RepositoryFolder>>();

  /**
   * Create a folder once per (projectId, parentId, name) for this client
   * instance — concurrent callers get the same promise. If another process
   * wins the race anyway, the unique-constraint violation is recovered by
   * re-fetching the existing folder.
   */
  private findOrCreateFolder(
    projectId: number,
    name: string,
    parentId: number | undefined
  ): Promise<RepositoryFolder> {
    const key = `${projectId}:${parentId ?? "root"}:${name}`;
    let pending = this.folderCreates.get(key);
    if (pending) return pending;

    pending = (async () => {
      try {
        return await this.createFolder({ projectId, name, parentId });
      } catch (error) {
        if (!isUniqueConstraintViolation(error)) throw error;
        // The folder was created concurrently by another worker/process —
        // fetch it instead of failing.
        const folders = await this.listFolders(projectId);
        const existing = folders.find(
          (f) => f.name === name && (f.parentId ?? undefined) === parentId
        );
        if (!existing) throw error;
        return existing;
      }
    })();

    this.folderCreates.set(key, pending);
    // A failed create must not poison later attempts (e.g. a transient 5xx).
    pending.catch(() => this.folderCreates.delete(key));
    return pending;
  }

  /**
   * Find or create a folder hierarchy from a path
   * @param projectId - The project ID
   * @param folderPath - Array of folder names representing the path (e.g., ['Suite A', 'Suite B', 'Suite C'])
   * @param rootFolderId - Optional root folder ID to start from
   * @returns The final folder in the path
   *
   * @example
   * // Create nested folders: "Custom Text" > "ADM-649" > "@smoke"
   * const folder = await client.findOrCreateFolderPath(projectId, ['Custom Text', 'ADM-649', '@smoke']);
   */
  async findOrCreateFolderPath(
    projectId: number,
    folderPath: string[],
    rootFolderId?: number
  ): Promise<RepositoryFolder> {
    if (folderPath.length === 0) {
      throw new TestPlanItError("Folder path cannot be empty");
    }

    // Get all folders for this project to enable efficient lookups
    const allFolders = await this.listFolders(projectId);

    let currentParentId: number | undefined = rootFolderId;
    let currentFolder: RepositoryFolder | undefined;

    for (const folderName of folderPath) {
      // Look for existing folder with this name under the current parent
      // Handle both null and undefined for parentId comparison
      const existingFolder = allFolders.find((f) => {
        const folderParentId = f.parentId ?? undefined;
        return f.name === folderName && folderParentId === currentParentId;
      });

      currentFolder =
        existingFolder ??
        (await this.findOrCreateFolder(projectId, folderName, currentParentId));
      currentParentId = currentFolder.id;
    }

    return currentFolder!;
  }

  // ============================================================================
  // Templates
  // ============================================================================

  /**
   * List all templates accessible to the user
   * ZenStack access control handles permission filtering automatically
   */
  async listTemplates(_projectId?: number): Promise<Template[]> {
    return this.zenstack<Template[]>("templates", "findMany", {
      where: {
        isDeleted: false,
        isEnabled: true,
      },
    });
  }

  /**
   * Find a template by name (case-insensitive)
   * Logs available templates if template not found for debugging
   */
  async findTemplateByName(
    projectId: number,
    name: string
  ): Promise<Template | undefined> {
    const templates = await this.listTemplates(projectId);

    const normalizedName = name.toLowerCase().trim();
    const found = templates.find(
      (t) => t.templateName.toLowerCase().trim() === normalizedName
    );

    // Log error only when template not found
    if (!found) {
      if (templates.length === 0) {
        console.error(
          `[TestPlanIt API] Template "${name}" not found. No templates available. This may be a permissions issue - ensure the API token user has access to templates.`
        );
      } else {
        const availableNames = templates.map((t) => t.templateName);
        console.error(
          `[TestPlanIt API] Template "${name}" not found. Available templates: ${availableNames.join(
            ", "
          )}`
        );
      }
    }

    return found;
  }

  // ============================================================================
  // Tags
  // ============================================================================

  /**
   * List all tags
   */
  async listTags(_projectId?: number): Promise<Tag[]> {
    return this.zenstack<Tag[]>("tags", "findMany", {
      where: {
        isDeleted: false,
      },
    });
  }

  /**
   * Create a new tag
   */
  async createTag(options: CreateTagOptions): Promise<Tag> {
    return this.zenstack<Tag>("tags", "create", {
      data: {
        name: options.name,
      },
    });
  }

  /**
   * Find a tag by name using CLI lookup
   */
  async findTagByName(
    projectId: number,
    name: string
  ): Promise<Tag | undefined> {
    try {
      const result = await this.lookup({ type: "tag", name });
      return this.zenstack<Tag>("tags", "findUnique", {
        where: { id: result.id },
      });
    } catch (error) {
      if (error instanceof TestPlanItError && error.statusCode === 404) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Find or create a tag by name using CLI lookup with createIfMissing
   */
  async findOrCreateTag(projectId: number, name: string): Promise<Tag> {
    const result = await this.lookup({
      type: "tag",
      name,
      createIfMissing: true,
    });
    return this.zenstack<Tag>("tags", "findUnique", {
      where: { id: result.id },
    });
  }

  /**
   * Resolve multiple tag IDs or names to numeric IDs
   * If a tag name doesn't exist, it will be created automatically
   */
  async resolveTagIds(
    projectId: number,
    tagIdsOrNames: (number | string)[]
  ): Promise<number[]> {
    const resolvedIds: number[] = [];

    for (const idOrName of tagIdsOrNames) {
      if (typeof idOrName === "number") {
        resolvedIds.push(idOrName);
      } else {
        const result = await this.lookup({
          type: "tag",
          name: idOrName,
          createIfMissing: true,
        });
        resolvedIds.push(result.id);
      }
    }

    return resolvedIds;
  }

  // ============================================================================
  // Test Cases (Repository Cases)
  // ============================================================================

  /**
   * Create a new test case in the repository
   */
  async createTestCase(
    options: CreateTestCaseOptions
  ): Promise<RepositoryCase> {
    // Get or create repository for the project
    let repositories = await this.zenstack<{ id: number }[]>(
      "repositories",
      "findMany",
      {
        where: {
          projectId: options.projectId,
          isActive: true,
          isDeleted: false,
          isArchived: false,
        },
        take: 1,
      }
    );

    let repositoryId: number;
    if (repositories.length === 0) {
      const newRepo = await this.zenstack<{ id: number }>(
        "repositories",
        "create",
        {
          data: {
            project: { connect: { id: options.projectId } },
            isActive: true,
          },
        }
      );
      repositoryId = newRepo.id;
    } else {
      repositoryId = repositories[0].id;
    }

    // Get the workflow state - either provided or default for CASES scope
    let stateId = options.stateId;
    if (!stateId) {
      const workflows = await this.zenstack<{ id: number }[]>(
        "workflows",
        "findMany",
        {
          where: {
            isEnabled: true,
            isDeleted: false,
            scope: "CASES",
            projects: {
              some: { projectId: options.projectId },
            },
          },
          orderBy: [{ isDefault: "desc" }, { order: "asc" }],
          take: 1,
        }
      );

      if (workflows.length === 0) {
        throw new TestPlanItError(
          "No workflow state found for test cases in this project"
        );
      }
      stateId = workflows[0].id;
    }

    // ZenStack REST API requires relation syntax (connect) instead of scalar FK fields
    const data: Record<string, unknown> = {
      name: options.name,
      source: options.source ?? "API",
      automated: options.automated ?? true,
      project: { connect: { id: options.projectId } },
      repository: { connect: { id: repositoryId } },
      folder: { connect: { id: options.folderId } },
      template: { connect: { id: options.templateId } },
      state: { connect: { id: stateId } },
    };
    if (options.className) {
      data.className = options.className;
    }
    if (options.estimate !== undefined) {
      data.estimate = options.estimate;
    }

    return this.zenstack<RepositoryCase>("repositoryCases", "create", { data });
  }

  /**
   * Create many test cases in a single request.
   *
   * POSTs to the bulk-create endpoint, which resolves shared context once and
   * persists each case — with its steps, tags, and custom-field values — in a
   * transaction (one per distinct folder/state group). Far faster than calling
   * {@link createTestCase} per case, and returns a per-case result so partial
   * failures are visible: each entry is `status: "success"` with a `caseId`, or
   * `status: "error"` with a message (e.g. a custom field not on the template).
   *
   * `templateId` defaults to the project's default template, then the template
   * marked Default, else the project's first enabled template; resolve a
   * specific one with
   * {@link findTemplateByName}. `stateName` defaults to the CASES state marked
   * Default, else the first by order. Resolve `folderId` with
   * {@link findFolderByName} / {@link findOrCreateFolderPath}.
   *
   * Requires a TestPlanIt instance (app v0.39.0+) exposing
   * `/api/projects/{projectId}/cases/bulk-create`.
   */
  async createTestCases(
    options: CreateTestCasesOptions
  ): Promise<CreateTestCasesResult> {
    const { projectId, ...body } = options;
    return this.request<CreateTestCasesResult>(
      "POST",
      `/api/projects/${projectId}/cases/bulk-create`,
      { body }
    );
  }

  /**
   * Get a test case by ID
   */
  async getTestCase(caseId: number): Promise<RepositoryCase> {
    return this.zenstack<RepositoryCase>("repositoryCases", "findUnique", {
      where: { id: caseId },
    });
  }

  /**
   * Find test cases matching criteria
   */
  async findTestCases(options: FindTestCaseOptions): Promise<RepositoryCase[]> {
    return this.zenstack<RepositoryCase[]>("repositoryCases", "findMany", {
      where: {
        projectId: options.projectId,
        name: options.name,
        className: options.className,
        source: options.source,
        isDeleted: false,
      },
    });
  }

  /**
   * Find an existing test case by a custom field value, matched by the field's
   * display name.
   *
   * Unlike {@link findTestCases} / {@link findOrCreateTestCase} (which key off
   * name + className + source), this resolves a case purely by a value stored
   * in its `caseFieldValues`. That lets an automated run attach to a
   * manually-authored case — regardless of the case's `source` — when the case
   * carries a legacy external identifier as a custom field (e.g. an ID
   * backfilled onto MANUAL cases after migrating from another test manager).
   *
   * The stored JSON `value` is matched in both its number and string forms:
   * Integer/Number fields persist as a JSON number (`89434`) while Text fields
   * persist as a JSON string (`"89434"`), so resolution never hinges on the
   * field's underlying type.
   *
   * Returns the first active (non-deleted) matching case, or `undefined` when
   * nothing matches — including when the named field does not exist on the
   * project (the relation filter simply matches no rows; it does not throw).
   */
  async findTestCaseByCustomField(
    options: FindTestCaseByCustomFieldOptions
  ): Promise<RepositoryCase | undefined> {
    const { projectId, fieldName, value } = options;

    // Match the value in both its JSON string and number forms. The equality
    // check on the JSONB `value` column is type-sensitive, so a numeric field
    // (stored as 89434) would never match the string "89434" and vice versa.
    const stringValue = String(value);
    const valueVariants: Array<{ value: { equals: unknown } }> = [
      { value: { equals: stringValue } },
    ];
    const numericValue =
      typeof value === "number" ? value : Number(stringValue);
    // Only add the numeric variant for a clean round-trippable integer/decimal
    // (avoids "" -> 0 and "1e3" -> 1000 style surprises from Number()).
    if (
      Number.isFinite(numericValue) &&
      stringValue !== "" &&
      String(numericValue) === stringValue
    ) {
      valueVariants.push({ value: { equals: numericValue } });
    }

    const cases = await this.zenstack<RepositoryCase[]>(
      "repositoryCases",
      "findMany",
      {
        where: {
          projectId,
          isDeleted: false,
          caseFieldValues: {
            some: {
              field: { displayName: fieldName },
              OR: valueVariants,
            },
          },
        },
        take: 1,
      }
    );

    return cases?.[0];
  }

  /**
   * Update mutable scalar fields on an existing test case.
   *
   * A minimal, forward-compatible partial update: only the fields present in
   * `options` are written (currently just `automated`), so more fields can be
   * added later without a breaking change. Relation fields (folder, template,
   * state, …) are intentionally out of scope — use the dedicated helpers for
   * those.
   *
   * Used to flip a manually-authored case to `automated: true` once it starts
   * receiving automated results (see the WDIO reporter's `matchByCustomField`).
   */
  async updateTestCase(
    caseId: number,
    options: UpdateTestCaseOptions
  ): Promise<RepositoryCase> {
    const data: Record<string, unknown> = {};
    if (options.automated !== undefined) data.automated = options.automated;
    return this.zenstack<RepositoryCase>("repositoryCases", "update", {
      where: { id: caseId },
      data,
    });
  }

  /**
   * Put tags on a test case. By default the tags are added to whatever the
   * case already has. With `replace`, the case ends up with exactly these
   * tags: any other tag is removed from it, so an empty list clears them all.
   *
   * @returns How many tag links were added and removed.
   */
  async setTestCaseTags(
    caseId: number,
    tagIds: number[],
    options: SetTestCaseTagsOptions = {}
  ): Promise<{ added: number; removed: number }> {
    const links = await this.zenstack<{ tagId: number }[]>(
      "repositoryCaseTag",
      "findMany",
      { where: { caseId }, select: { tagId: true } }
    );
    const current = new Set((links ?? []).map((link) => link.tagId));
    const wanted = new Set(tagIds);
    const toCreate = [...wanted].filter((id) => !current.has(id));
    const toDelete = options.replace
      ? [...current].filter((id) => !wanted.has(id))
      : [];
    if (toCreate.length === 0 && toDelete.length === 0) {
      return { added: 0, removed: 0 };
    }

    // The two operations touch disjoint rows, so the order the server runs
    // them in does not matter.
    const caseTags: Record<string, unknown> = {};
    if (toDelete.length > 0) {
      caseTags.deleteMany = { tagId: { in: toDelete } };
    }
    if (toCreate.length > 0) {
      caseTags.create = toCreate.map((id) => ({ tag: { connect: { id } } }));
    }
    await this.zenstack<RepositoryCase>("repositoryCases", "update", {
      where: { id: caseId },
      data: { caseTags },
    });
    return { added: toCreate.length, removed: toDelete.length };
  }

  /**
   * Find or create a test case
   * First searches for an active (non-deleted) test case in an active folder, then creates if not found.
   * If a matching case exists in a deleted folder, it will be moved to the specified folder.
   *
   * @returns Object containing the test case and an action indicating what happened:
   *   - 'found': An existing test case was found in an active folder
   *   - 'moved': A test case was found in a deleted folder and moved to the specified folder
   *   - 'created': A new test case was created
   */
  async findOrCreateTestCase(
    options: CreateTestCaseOptions
  ): Promise<FindOrCreateTestCaseResult> {
    // First, check for an existing ACTIVE test case (not deleted) in an ACTIVE folder
    const existingCases = await this.zenstack<
      (RepositoryCase & { folder?: { isDeleted: boolean } })[]
    >("repositoryCases", "findMany", {
      where: {
        projectId: options.projectId,
        name: options.name,
        className: options.className || "",
        source: options.source ?? "API",
        isDeleted: false,
      },
      include: {
        folder: {
          select: { isDeleted: true },
        },
      },
      take: 10, // Get a few to check folder status
    });

    // Find a test case in an active (non-deleted) folder
    const caseInActiveFolder = existingCases.find(
      (c) => c.folder && !c.folder.isDeleted
    );

    if (caseInActiveFolder) {
      // Found an active test case in an active folder. If the caller wants an
      // automated case (the default) but this one isn't flagged automated yet
      // — e.g. a manually-authored case now receiving automated results — flip
      // it so it stops showing as "not automated". Skip the write when it is
      // already automated to avoid a redundant update on every run.
      const wantAutomated = options.automated ?? true;
      if (wantAutomated && caseInActiveFolder.automated !== true) {
        const updated = await this.updateTestCase(caseInActiveFolder.id, {
          automated: true,
        });
        return { testCase: updated, action: "found" };
      }
      return { testCase: caseInActiveFolder, action: "found" };
    }

    // Check if there's a test case in a deleted folder that we should move
    const caseInDeletedFolder = existingCases.find(
      (c) => c.folder && c.folder.isDeleted
    );

    if (caseInDeletedFolder) {
      // Move the test case to the new folder
      const movedCase = await this.zenstack<RepositoryCase>(
        "repositoryCases",
        "update",
        {
          where: { id: caseInDeletedFolder.id },
          data: {
            folder: { connect: { id: options.folderId } },
          },
        }
      );
      return { testCase: movedCase, action: "moved" };
    }

    // No active test case found, create a new one
    // Get or create repository for the project
    let repositories = await this.zenstack<{ id: number }[]>(
      "repositories",
      "findMany",
      {
        where: {
          projectId: options.projectId,
          isActive: true,
          isDeleted: false,
          isArchived: false,
        },
        take: 1,
      }
    );

    let repositoryId: number;
    if (repositories.length === 0) {
      const newRepo = await this.zenstack<{ id: number }>(
        "repositories",
        "create",
        {
          data: {
            project: { connect: { id: options.projectId } },
            isActive: true,
          },
        }
      );
      repositoryId = newRepo.id;
    } else {
      repositoryId = repositories[0].id;
    }

    // Get the workflow state - either provided or default for CASES scope
    let stateId = options.stateId;
    if (!stateId) {
      const workflows = await this.zenstack<{ id: number }[]>(
        "workflows",
        "findMany",
        {
          where: {
            isEnabled: true,
            isDeleted: false,
            scope: "CASES",
            projects: {
              some: { projectId: options.projectId },
            },
          },
          orderBy: { order: "asc" },
          take: 1,
        }
      );

      if (workflows.length === 0) {
        throw new TestPlanItError(
          "No workflow state found for test cases in this project"
        );
      }
      stateId = workflows[0].id;
    }

    // ZenStack REST API requires relation syntax (connect) instead of scalar FK fields
    const createData: Record<string, unknown> = {
      name: options.name,
      source: options.source ?? "API",
      automated: options.automated ?? true,
      project: { connect: { id: options.projectId } },
      repository: { connect: { id: repositoryId } },
      folder: { connect: { id: options.folderId } },
      template: { connect: { id: options.templateId } },
      state: { connect: { id: stateId } },
    };
    if (options.className) {
      createData.className = options.className;
    }
    if (options.estimate !== undefined) {
      createData.estimate = options.estimate;
    }

    // Use upsert to handle race conditions - if a deleted record exists with the same
    // composite key, restore it and move to the new folder; otherwise create new
    const createdCase = await this.zenstack<RepositoryCase>(
      "repositoryCases",
      "upsert",
      {
        where: {
          projectId_name_className_source: {
            projectId: options.projectId,
            name: options.name,
            className: options.className || "",
            source: options.source ?? "API",
          },
        },
        update: {
          automated: options.automated ?? true,
          isDeleted: false,
          isArchived: false,
          // Also move to the new folder when restoring (in case old folder was deleted)
          folder: { connect: { id: options.folderId } },
        },
        create: createData,
      }
    );
    return { testCase: createdCase, action: "created" };
  }

  /**
   * Create an authored step on a test case.
   * `step` and `expectedResult` are stored as TipTap rich-text documents to
   * match the in-app step editor.
   */
  async createStep(options: CreateStepOptions): Promise<Step> {
    const data: Record<string, unknown> = {
      testCase: { connect: { id: options.testCaseId } },
      step: tipTapDoc(options.step),
      order: options.order,
    };
    if (options.expectedResult !== undefined && options.expectedResult !== "") {
      data.expectedResult = tipTapDoc(options.expectedResult);
    }
    return this.zenstack<Step>("steps", "create", { data });
  }

  /**
   * Create many authored steps on a test case in a single request.
   * Preferred over repeated {@link createStep} calls when seeding a case's
   * steps — one `createMany` instead of N creates keeps the call count (and
   * rate-limit pressure) low when reporting large suites. Uses the scalar
   * `testCaseId` FK because `createMany` does not accept nested relations.
   */
  async createSteps(options: CreateStepsOptions): Promise<{ count: number }> {
    const data = options.steps.map((s) => {
      const row: Record<string, unknown> = {
        testCaseId: options.testCaseId,
        step: tipTapDoc(s.step),
        order: s.order,
      };
      if (s.expectedResult !== undefined && s.expectedResult !== "") {
        row.expectedResult = tipTapDoc(s.expectedResult);
      }
      return row;
    });
    return this.zenstack<{ count: number }>("steps", "createMany", { data });
  }

  /**
   * Soft-delete every active step on a test case (sets `isDeleted: true`).
   * Used to replace a case's steps when syncing them from automation.
   * Returns the number of steps that were soft-deleted.
   */
  async softDeleteCaseSteps(testCaseId: number): Promise<number> {
    const result = await this.zenstack<{ count: number }>(
      "steps",
      "updateMany",
      {
        where: { testCaseId, isDeleted: false },
        data: { isDeleted: true },
      }
    );
    return result?.count ?? 0;
  }

  /**
   * Request opt-in, background LLM step derivation for low-structure cases
   * (e.g. Mocha/Jasmine, which have no native steps to map deterministically).
   * Enqueues a server-side job that runs ONLY when an LLM provider is configured
   * for the project; otherwise it is inert. With `overwrite`, cases that already
   * have steps are re-derived (destructive). Returns whether a job was enqueued.
   */
  async requestStepDerivation(
    options: RequestStepDerivationOptions
  ): Promise<{ enqueued: boolean }> {
    return this.request<{ enqueued: boolean }>(
      "POST",
      "/api/test-cases/derive-steps",
      {
        body: {
          projectId: options.projectId,
          testRunId: options.testRunId,
          overwrite: options.overwrite ?? false,
          cases: options.cases.map((c) => ({
            testCaseId: c.testCaseId,
            name: c.name,
            className: c.className ?? null,
            failure: c.failure ?? null,
            systemOut: c.systemOut ?? null,
            ...(c.commands && c.commands.length > 0
              ? { commands: c.commands }
              : {}),
          })),
        },
      }
    );
  }

  // ============================================================================
  // QuickScript (AI test-script generation)
  // ============================================================================

  /**
   * Generate a QuickScript (AI-authored automation script) from one or more
   * stored test cases. The server resolves the project's export template and —
   * when a code repository is connected — pulls repo context so the script
   * follows the repo's existing framework/fixtures/page objects. On LLM failure
   * or when no LLM integration is configured, each file falls back to the
   * deterministic template render (`generatedBy: "template"`).
   */
  async generateQuickScript(
    options: GenerateQuickScriptOptions
  ): Promise<GenerateQuickScriptResult> {
    return this.request<GenerateQuickScriptResult>(
      "POST",
      "/api/export/quickscript",
      {
        body: {
          projectId: options.projectId,
          caseIds: options.caseIds,
          ...(options.templateId != null
            ? { templateId: options.templateId }
            : {}),
          ...(options.outputMode ? { outputMode: options.outputMode } : {}),
        },
        // LLM generation can take much longer than a normal API call; default
        // to a generous timeout unless the caller overrides the client's.
        timeout: options.timeoutMs ?? 180000,
      }
    );
  }

  // ============================================================================
  // Test Run Cases (linking cases to runs)
  // ============================================================================

  /**
   * Add a test case to a test run
   */
  async addTestCaseToRun(
    options: AddTestCaseToRunOptions
  ): Promise<TestRunCase> {
    // ZenStack REST API requires relation syntax (connect) instead of scalar FK fields
    const data: Record<string, unknown> = {
      testRun: { connect: { id: options.testRunId } },
      repositoryCase: { connect: { id: options.repositoryCaseId } },
    };
    if (options.assignedToId) {
      data.assignedTo = { connect: { id: options.assignedToId } };
    }
    const runCase = await this.zenstack<TestRunCase>("testRunCases", "create", {
      data,
    });
    // A data-driven case gets one iteration per dataset row. A server without
    // that endpoint, or a refusal, leaves the case in the run as it is.
    await this.request(
      "POST",
      `/api/test-runs/${options.testRunId}/generate-iterations`
    ).catch(() => undefined);
    return runCase;
  }

  /**
   * Get test run cases for a test run
   */
  async getTestRunCases(testRunId: number): Promise<TestRunCase[]> {
    return this.zenstack<TestRunCase[]>("testRunCases", "findMany", {
      where: { testRunId: testRunId },
    });
  }

  /**
   * Find a test run case by repository case ID
   */
  async findTestRunCase(
    testRunId: number,
    repositoryCaseId: number
  ): Promise<TestRunCase | undefined> {
    const cases = await this.zenstack<TestRunCase[]>(
      "testRunCases",
      "findMany",
      {
        where: {
          testRunId: testRunId,
          repositoryCaseId: repositoryCaseId,
        },
        take: 1,
      }
    );
    return cases[0];
  }

  /**
   * Find or add a test case to a run
   */
  async findOrAddTestCaseToRun(
    options: AddTestCaseToRunOptions
  ): Promise<TestRunCase> {
    // ZenStack REST API requires relation syntax (connect) instead of scalar FK fields
    const createData: Record<string, unknown> = {
      testRun: { connect: { id: options.testRunId } },
      repositoryCase: { connect: { id: options.repositoryCaseId } },
    };
    if (options.assignedToId) {
      createData.assignedTo = { connect: { id: options.assignedToId } };
    }
    return this.zenstack<TestRunCase>("testRunCases", "upsert", {
      where: {
        testRunId_repositoryCaseId: {
          testRunId: options.testRunId,
          repositoryCaseId: options.repositoryCaseId,
        },
      },
      update: {},
      create: createData,
    });
  }

  // ============================================================================
  // Test Results
  // ============================================================================

  /**
   * Create a test result. `elapsed` is in seconds; plain-text `notes` are
   * wrapped into the rich-text document shape the UI renders.
   */
  async createTestResult(
    options: CreateTestResultOptions
  ): Promise<TestRunResult> {
    // ZenStack REST API requires relation syntax (connect) instead of scalar FK fields
    const data: Record<string, unknown> = {
      testRun: { connect: { id: options.testRunId } },
      testRunCase: { connect: { id: options.testRunCaseId } },
      status: { connect: { id: options.statusId } },
    };
    if (options.attempt !== undefined) {
      data.attempt = options.attempt;
    }
    if (options.elapsed !== undefined) {
      data.elapsed = options.elapsed;
    }
    if (options.notes) {
      data.notes =
        typeof options.notes === "string"
          ? plainTextToRichTextDoc(options.notes)
          : options.notes;
    }
    if (options.evidence) {
      data.evidence = options.evidence;
    }
    return this.zenstack<TestRunResult>("testRunResults", "create", { data });
  }

  /**
   * Record a result through the result endpoint. Unlike `createTestResult`, it
   * saves the result together with its custom field values, step results and
   * linked issues in one transaction, can target one dataset row of a
   * parameterized test case, and applies the project's result rules (required
   * fields, issue required on failure). A completed run refuses the result.
   */
  async submitTestResult(
    options: SubmitTestResultOptions
  ): Promise<SubmitTestResultResponse> {
    const asDoc = (notes: string | Record<string, unknown> | undefined) =>
      typeof notes === "string" ? plainTextToRichTextDoc(notes) : notes;
    const body: Record<string, unknown> = {
      ...options,
      notes: asDoc(options.notes),
      stepResults: options.stepResults?.map((step) => ({
        ...step,
        notes: asDoc(step.notes),
      })),
    };
    return this.request<SubmitTestResultResponse>(
      "POST",
      "/api/test-runs/submit-result",
      { body }
    );
  }

  /**
   * Get test results for a test run
   */
  async getTestResults(testRunId: number): Promise<TestRunResult[]> {
    return this.zenstack<TestRunResult[]>("testRunResults", "findMany", {
      where: { testRunId: testRunId },
    });
  }

  // ============================================================================
  // Bulk Import
  // ============================================================================

  /**
   * Import test results from files (JUnit, TestNG, etc.)
   * Returns a stream of progress events
   */
  async importTestResults(
    options: ImportTestResultsOptions,
    onProgress?: (event: ImportProgressEvent) => void
  ): Promise<{ testRunId: number }> {
    const formData = new FormData();

    // Add files
    for (const file of options.files) {
      formData.append("files", file);
    }

    // Add options
    formData.append("projectId", String(options.projectId));
    if (options.format) formData.append("format", options.format);
    if (options.testRunId)
      formData.append("testRunId", String(options.testRunId));
    if (options.name) formData.append("name", options.name);
    if (options.configId) formData.append("configId", String(options.configId));
    if (options.milestoneId)
      formData.append("milestoneId", String(options.milestoneId));
    if (options.stateId) formData.append("stateId", String(options.stateId));
    if (options.parentFolderId)
      formData.append("parentFolderId", String(options.parentFolderId));
    if (options.templateId)
      formData.append("templateId", String(options.templateId));
    if (options.tagIds) {
      for (const tagId of options.tagIds) {
        formData.append("tagIds", String(tagId));
      }
    }

    const url = new URL(`${this.baseUrl}/api/test-results/import`);

    const response = await fetch(url.toString(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        ...this.headers,
      },
      body: formData,
    });

    if (!response.ok) {
      const errorBody = await response.text();
      throw new TestPlanItError(errorBody || `HTTP ${response.status}`, {
        statusCode: response.status,
      });
    }

    // Handle SSE response
    const reader = response.body?.getReader();
    if (!reader) {
      throw new TestPlanItError("No response body");
    }

    const decoder = new TextDecoder();
    let testRunId: number | undefined;
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      // Keep the last potentially incomplete line in the buffer
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6); // Remove 'data: '
        if (!data) continue;

        const event = JSON.parse(data) as ImportProgressEvent;
        onProgress?.(event);

        if (event.complete && event.testRunId) {
          testRunId = event.testRunId;
        }

        if (event.error) {
          throw new TestPlanItError(event.error);
        }
      }
    }

    // Process any remaining data in the buffer
    if (buffer.startsWith("data: ")) {
      const data = buffer.slice(6);
      if (data) {
        const event = JSON.parse(data) as ImportProgressEvent;
        onProgress?.(event);

        if (event.complete && event.testRunId) {
          testRunId = event.testRunId;
        }

        if (event.error) {
          throw new TestPlanItError(event.error);
        }
      }
    }

    if (!testRunId) {
      throw new TestPlanItError("Import completed but no test run ID returned");
    }

    return { testRunId };
  }

  // ============================================================================
  // Attachments
  // ============================================================================

  /**
   * Upload file to storage
   * Uses the /api/upload-attachment endpoint to upload to S3/MinIO
   */
  private async uploadFile(
    file: Blob | Buffer,
    fileName: string,
    mimeType?: string,
    prependString?: string
  ): Promise<{ url: string; key: string }> {
    const formData = new FormData();

    const blob =
      file instanceof Blob
        ? file
        : new Blob([new Uint8Array(file)], { type: mimeType });
    formData.append("file", blob, fileName);
    if (prependString) {
      formData.append("prependString", prependString);
    }

    const response = await this.requestFormData<{
      success: { url: string; key: string };
    }>("POST", "/api/upload-attachment", formData);

    if (!response || !response.success || !response.success.url) {
      throw new TestPlanItError(
        "Upload failed: API returned an empty or invalid response"
      );
    }

    return response.success;
  }

  /**
   * Upload an attachment to a test run result (for regular test runs)
   * Uploads the file to storage and creates an Attachment record
   */
  async uploadAttachment(
    testRunResultId: number,
    file: Blob | Buffer,
    fileName: string,
    mimeType?: string
  ): Promise<Attachment> {
    // Step 1: Upload file to storage
    const { url } = await this.uploadFile(
      file,
      fileName,
      mimeType,
      `result_${testRunResultId}`
    );

    // Step 2: Create attachment record
    const size = Buffer.isBuffer(file) ? file.length : file.size;
    const data: Record<string, unknown> = {
      url,
      name: fileName,
      mimeType: mimeType || "application/octet-stream",
      size,
      testRunResults: { connect: { id: testRunResultId } },
    };

    return this.zenstack<Attachment>("attachments", "create", { data });
  }

  /**
   * Upload an attachment to a JUnit test result (for automated test runs)
   * Uploads the file to storage and creates an Attachment record linked to the JUnit result
   */
  async uploadJUnitAttachment(
    junitTestResultId: number,
    file: Blob | Buffer,
    fileName: string,
    mimeType?: string,
    note?: string
  ): Promise<Attachment> {
    // Step 1: Upload file to storage
    const { url } = await this.uploadFile(
      file,
      fileName,
      mimeType,
      `junit_${junitTestResultId}`
    );

    // Step 2: Create attachment record linked to JUnit result
    // Uses dedicated endpoint that handles BigInt conversion for size field
    const size = Buffer.isBuffer(file) ? file.length : file.size;
    const response = await this.request<{ data: Attachment }>(
      "POST",
      "/api/junit/attachment",
      {
        body: {
          junitTestResultId,
          url,
          name: fileName,
          mimeType: mimeType || "application/octet-stream",
          size,
          note,
        },
      }
    );

    return response.data;
  }

  /**
   * Attach an external link to a test run (run-level, not tied to a result).
   *
   * Creates an attachment record with `mimeType: "text/uri-list"` pointing at
   * the given URL — the run detail page renders it as a clickable link. Use
   * this for CI build URLs, dashboards, or any external resource for the run.
   *
   * The attachment's creator is resolved server-side from the API token, so
   * no user ID needs to be supplied.
   *
   * @param testRunId - The test run to attach the link to
   * @param url - The external URL
   * @param name - Display name for the link (defaults to the URL)
   * @param note - Optional note shown with the attachment
   */
  async addTestRunLink(
    testRunId: number,
    url: string,
    name?: string,
    note?: string
  ): Promise<Attachment> {
    if (!url || !url.trim()) {
      throw new TestPlanItError("addTestRunLink: url is required");
    }

    const data: Record<string, unknown> = {
      url,
      name: name && name.trim() ? name : url,
      mimeType: "text/uri-list",
      size: 0,
      testRuns: { connect: { id: testRunId } },
    };
    if (note) {
      data.note = note;
    }

    return this.zenstack<Attachment>("attachments", "create", { data });
  }

  /**
   * Upload a file attachment to a test run (run-level, not tied to a result).
   *
   * Uploads the file to storage and creates an attachment record connected to
   * the run itself, so it shows on the run detail page. For per-result
   * attachments use {@link uploadAttachment} / {@link uploadJUnitAttachment}.
   *
   * @param testRunId - The test run to attach the file to
   * @param file - File content as a Blob or Buffer
   * @param fileName - Name for the attachment
   * @param mimeType - MIME type (defaults to application/octet-stream)
   */
  async uploadTestRunAttachment(
    testRunId: number,
    file: Blob | Buffer,
    fileName: string,
    mimeType?: string
  ): Promise<Attachment> {
    // Step 1: Upload file to storage
    const { url } = await this.uploadFile(
      file,
      fileName,
      mimeType,
      `run_${testRunId}`
    );

    // Step 2: Create attachment record connected to the run
    const size = Buffer.isBuffer(file) ? file.length : file.size;
    const data: Record<string, unknown> = {
      url,
      name: fileName,
      mimeType: mimeType || "application/octet-stream",
      size,
      testRuns: { connect: { id: testRunId } },
    };

    return this.zenstack<Attachment>("attachments", "create", { data });
  }

  /**
   * Set key/value metadata on a test run.
   *
   * Metadata is rendered into the run's `docs` rich-text field (shown on the
   * run detail page) as one `**key:** value` line per entry. Repeated calls
   * merge: existing keys are updated in place, new keys are appended, and any
   * hand-written documentation content is preserved. See
   * {@link mergeRunMetadataIntoDoc} for the exact document shape.
   *
   * Note: the merge is read-modify-write on the run's docs; concurrent calls
   * against the same run may race (last write wins).
   *
   * @param testRunId - The test run to set metadata on
   * @param metadata - Key/value pairs (numbers/booleans are stringified)
   * @returns The updated test run
   */
  async setTestRunMetadata(
    testRunId: number,
    metadata: RunMetadata
  ): Promise<TestRun> {
    const run = await this.getTestRun(testRunId);
    if (!run) {
      throw new TestPlanItError(`Test run ${testRunId} not found`);
    }
    const docs = mergeRunMetadataIntoDoc(run.docs, metadata);
    return this.updateTestRun(testRunId, { docs });
  }

  /**
   * Read the key/value metadata previously written to a test run's `docs`
   * field (by {@link setTestRunMetadata} or hand-authored in the same
   * `**key:** value` shape). Values are always strings.
   */
  async getTestRunMetadata(testRunId: number): Promise<Record<string, string>> {
    const run = await this.getTestRun(testRunId);
    return parseRunMetadataFromDoc(run?.docs);
  }

  // ============================================================================
  // JUnit Test Results (for automated test runs)
  // ============================================================================

  /**
   * Create a JUnit test suite
   * Used for storing test results from automated test frameworks (Mocha, JUnit, etc.)
   */
  async createJUnitTestSuite(
    options: CreateJUnitTestSuiteOptions
  ): Promise<JUnitTestSuite> {
    const data: Record<string, unknown> = {
      name: options.name,
      testRun: { connect: { id: options.testRunId } },
    };

    if (options.time !== undefined) data.time = options.time;
    if (options.tests !== undefined) data.tests = options.tests;
    if (options.failures !== undefined) data.failures = options.failures;
    if (options.errors !== undefined) data.errors = options.errors;
    if (options.skipped !== undefined) data.skipped = options.skipped;
    if (options.assertions !== undefined) data.assertions = options.assertions;
    if (options.timestamp) data.timestamp = options.timestamp;
    if (options.file) data.file = options.file;
    if (options.systemOut) data.systemOut = options.systemOut;
    if (options.systemErr) data.systemErr = options.systemErr;
    if (options.parentId) data.parent = { connect: { id: options.parentId } };

    return this.zenstack<JUnitTestSuite>("jUnitTestSuite", "create", { data });
  }

  /**
   * Create a JUnit test result
   * Used for storing individual test case results within a test suite
   */
  async createJUnitTestResult(
    options: CreateJUnitTestResultOptions
  ): Promise<JUnitTestResult> {
    const data: Record<string, unknown> = {
      type: options.type,
      testSuite: { connect: { id: options.testSuiteId } },
      repositoryCase: { connect: { id: options.repositoryCaseId } },
    };

    if (options.message) data.message = options.message;
    if (options.content) data.content = options.content;
    if (options.statusId) data.status = { connect: { id: options.statusId } };
    if (options.executedAt) data.executedAt = options.executedAt;
    if (options.time !== undefined) data.time = options.time;
    if (options.assertions !== undefined) data.assertions = options.assertions;
    if (options.file) data.file = options.file;
    if (options.line !== undefined) data.line = options.line;
    if (options.worker && !this.junitWorkerFieldUnsupported) {
      data.worker = options.worker;
    }
    if (options.systemOut) data.systemOut = options.systemOut;
    if (options.systemErr) data.systemErr = options.systemErr;

    try {
      return await this.zenstack<JUnitTestResult>("jUnitTestResult", "create", {
        data,
      });
    } catch (error) {
      if (data.worker === undefined) throw error;
      // Retry once without the optional worker metadata rather than losing
      // the result to a server that doesn't know the field yet.
      this.junitWorkerFieldUnsupported = true;
      delete data.worker;
      return this.zenstack<JUnitTestResult>("jUnitTestResult", "create", {
        data,
      });
    }
  }

  /**
   * Update a JUnit test suite
   * Used to update statistics (tests, failures, errors, skipped, time) after all results are reported
   */
  async updateJUnitTestSuite(
    testSuiteId: number,
    options: UpdateJUnitTestSuiteOptions
  ): Promise<JUnitTestSuite> {
    const data: Record<string, unknown> = {};

    if (options.time !== undefined) data.time = options.time;
    if (options.tests !== undefined) data.tests = options.tests;
    if (options.failures !== undefined) data.failures = options.failures;
    if (options.errors !== undefined) data.errors = options.errors;
    if (options.skipped !== undefined) data.skipped = options.skipped;
    if (options.assertions !== undefined) data.assertions = options.assertions;
    if (options.systemOut) data.systemOut = options.systemOut;
    if (options.systemErr) data.systemErr = options.systemErr;

    return this.zenstack<JUnitTestSuite>("jUnitTestSuite", "update", {
      where: { id: testSuiteId },
      data,
    });
  }

  /**
   * Get JUnit test suites for a test run
   */
  async getJUnitTestSuites(testRunId: number): Promise<JUnitTestSuite[]> {
    return this.zenstack<JUnitTestSuite[]>("jUnitTestSuite", "findMany", {
      where: { testRunId },
      orderBy: { id: "asc" },
    });
  }

  /**
   * Get JUnit test results for a test suite
   */
  async getJUnitTestResults(testSuiteId: number): Promise<JUnitTestResult[]> {
    return this.zenstack<JUnitTestResult[]>("jUnitTestResult", "findMany", {
      where: { testSuiteId },
      orderBy: { id: "asc" },
    });
  }

  // ============================================================================
  // Utilities
  // ============================================================================

  /**
   * Test the API connection by listing projects
   */
  async testConnection(): Promise<boolean> {
    try {
      await this.listProjects();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Get the base URL
   */
  getBaseUrl(): string {
    return this.baseUrl;
  }
}

/**
 * Wrap plain text in the minimal Tiptap/ProseMirror document the TestPlanIt
 * UI renders for rich-text columns, one paragraph per line. A bare string in
 * `TestRunResults.notes` shows as an empty editor.
 */
function plainTextToRichTextDoc(text: string): Record<string, unknown> {
  return {
    type: "doc",
    content: text
      .split(/\r?\n/)
      .map((line) =>
        line === ""
          ? { type: "paragraph" }
          : { type: "paragraph", content: [{ type: "text", text: line }] }
      ),
  };
}
