/**
 * TestPlanIt API Types
 * Based on the TestPlanIt OpenAPI schema and Prisma models
 */

// ============================================================================
// Enums
// ============================================================================

export type TestRunType =
  | 'REGULAR'
  | 'HYBRID'
  | 'JUNIT'
  | 'TESTNG'
  | 'XUNIT'
  | 'NUNIT'
  | 'MSTEST'
  | 'MOCHA'
  | 'CUCUMBER';

export type RepositoryCaseSource =
  | 'MANUAL'
  | 'JUNIT'
  | 'TESTNG'
  | 'XUNIT'
  | 'NUNIT'
  | 'MSTEST'
  | 'MOCHA'
  | 'CUCUMBER'
  | 'API';

// ============================================================================
// Core Models
// ============================================================================

/**
 * Test status definition
 */
export interface Status {
  id: number;
  name: string;
  systemName: string;
  aliases?: string | null;
  isSuccess: boolean;
  isFailure: boolean;
  isCompleted: boolean;
  isEnabled: boolean;
  isDeleted: boolean;
  colorId: number;
  position: number;
}

/**
 * Project information
 */
export interface Project {
  id: number;
  name: string;
  key: string;
  description?: string | null;
  isArchived: boolean;
  isDeleted: boolean;
  createdAt: string;
  createdById: string;
}

/**
 * Configuration (browser/environment combination)
 */
export interface Configuration {
  id: number;
  projectId: number;
  name: string;
  description?: string | null;
  isDeleted: boolean;
}

/**
 * Milestone (release/sprint)
 */
export interface Milestone {
  id: number;
  projectId: number;
  name: string;
  description?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  isCompleted: boolean;
  isDeleted: boolean;
  stateId?: number | null;
  createdAt: string;
  createdById: string;
}

/**
 * Workflow state
 */
export interface WorkflowState {
  id: number;
  projectId: number;
  name: string;
  colorId: number;
  position: number;
  isDeleted: boolean;
  isDefault: boolean;
}

/**
 * Repository folder
 */
export interface RepositoryFolder {
  id: number;
  projectId: number;
  repositoryId: number;
  parentId?: number | null;
  name: string;
  order: number;
  isDeleted: boolean;
}

/**
 * Options for creating a folder
 */
export interface CreateFolderOptions {
  projectId: number;
  name: string;
  parentId?: number;
}

/**
 * Test case template
 */
export interface Template {
  id: number;
  templateName: string;
  isDefault: boolean;
  isEnabled: boolean;
  isDeleted: boolean;
}

/**
 * Tag (global, not project-scoped)
 */
export interface Tag {
  id: number;
  name: string;
  isDeleted: boolean;
}

/**
 * Options for creating a tag
 */
export interface CreateTagOptions {
  name: string;
}

/**
 * Test run (execution session)
 */
export interface TestRun {
  id: number;
  projectId: number;
  name: string;
  note?: Record<string, unknown> | null;
  docs?: Record<string, unknown> | null;
  configId?: number | null;
  milestoneId?: number | null;
  stateId: number;
  forecastManual?: number | null;
  forecastAutomated?: number | null;
  elapsed?: number | null;
  isCompleted: boolean;
  isDeleted: boolean;
  completedAt?: string | null;
  createdAt: string;
  createdById: string;
  testRunType: TestRunType;
  configurationGroupId?: string | null;
  /** Prisma virtual count field */
  _count?: {
    testCases?: number;
    results?: number;
    attachments?: number;
    tags?: number;
    issues?: number;
    junitTestSuites?: number;
    comments?: number;
  };
}

/**
 * Test case in repository
 */
export interface RepositoryCase {
  id: number;
  projectId: number;
  repositoryId: number;
  folderId: number;
  templateId: number;
  name: string;
  className?: string | null;
  source: RepositoryCaseSource;
  stateId: number;
  estimate?: number | null;
  forecastManual?: number | null;
  forecastAutomated?: number | null;
  order: number;
  createdAt: string;
  creatorId: string;
  automated: boolean;
  isArchived: boolean;
  isDeleted: boolean;
  currentVersion: number;
  /** @deprecated Use createdAt instead */
  updatedAt?: string;
  /** Prisma virtual count field */
  _count?: {
    repositoryCaseVersions?: number;
    caseFieldValues?: number;
    resultFieldValues?: number;
    attachments?: number;
    steps?: number;
    testRuns?: number;
    tags?: number;
    issues?: number;
    junitResults?: number;
    junitProperties?: number;
  };
}

/**
 * Authored step on a test case.
 * `step`/`expectedResult` hold a TipTap rich-text document (matching the
 * in-app step editor).
 */
export interface Step {
  id: number;
  testCaseId: number;
  step?: unknown;
  expectedResult?: unknown;
  order: number;
  isDeleted: boolean;
}

/**
 * Test case linked to a test run
 */
export interface TestRunCase {
  id: number;
  testRunId: number;
  repositoryCaseId: number;
  order: number;
  statusId?: number | null;
  assignedToId?: string | null;
  isCompleted: boolean;
  notes?: Record<string, unknown> | null;
  startedAt?: string | null;
  completedAt?: string | null;
  elapsed?: number | null;
  createdAt: string;
  /** Prisma virtual count field */
  _count?: {
    results?: number;
  };
}

/**
 * Individual test result
 */
export interface TestRunResult {
  id: number;
  testRunId: number;
  testRunCaseId: number;
  testRunCaseVersion: number;
  statusId: number;
  executedById: string;
  executedAt: string;
  editedById?: string | null;
  editedAt?: string | null;
  elapsed?: number | null;
  notes?: Record<string, unknown> | null;
  evidence?: Record<string, unknown> | null;
  attempt: number;
  isDeleted: boolean;
  /** Prisma virtual count field */
  _count?: {
    attachments?: number;
    resultFieldValues?: number;
    stepResults?: number;
    issues?: number;
  };
}

/**
 * Step-level result within a test
 */
export interface TestRunStepResult {
  id: number;
  testRunResultId: number;
  stepId: number;
  sharedStepItemId?: number | null;
  statusId: number;
  notes?: Record<string, unknown> | null;
  evidence?: Record<string, unknown> | null;
  executedAt: string;
  elapsed?: number | null;
  isDeleted: boolean;
  /** Prisma virtual count field */
  _count?: {
    attachments?: number;
    issues?: number;
  };
}

/**
 * File attachment
 */
export interface Attachment {
  id: number;
  name: string;
  url: string;
  size: number;
  mimeType: string;
  note?: string | null;
  createdAt: string;
  createdById: string;
  isDeleted: boolean;
  // Foreign keys (one of these will be set)
  testRunResultsId?: number | null;
  junitTestResultId?: number | null;
  repositoryCaseId?: number | null;
  repositoryCaseVersionId?: number | null;
  testRunId?: number | null;
  stepResultId?: number | null;
  sessionResultId?: number | null;
}

/**
 * User information
 */
export interface User {
  id: string;
  name?: string | null;
  email?: string | null;
  image?: string | null;
  isDeleted: boolean;
}

/**
 * Comment on a test run or other entity
 */
export interface Comment {
  id: number;
  content: Record<string, unknown>;
  createdAt: string;
  createdById: string;
  updatedAt?: string | null;
  isDeleted: boolean;
  // Foreign keys
  testRunId?: number | null;
  repositoryCaseId?: number | null;
  sessionId?: number | null;
}

/**
 * Issue/defect linked to test results
 */
export interface Issue {
  id: number;
  name: string;
  title: string;
  description?: string | null;
  status?: string | null;
  priority?: string | null;
  externalId?: string | null;
  externalKey?: string | null;
  externalUrl?: string | null;
  createdAt: string;
  createdById: string;
  isDeleted: boolean;
}

// ============================================================================
// JUnit Models
// ============================================================================

/**
 * JUnit result type enum
 */
export type JUnitResultType = 'PASSED' | 'FAILURE' | 'ERROR' | 'SKIPPED';

/**
 * JUnit test suite (for automated test results)
 */
export interface JUnitTestSuite {
  id: number;
  testRunId: number;
  parentId?: number | null;
  name: string;
  time?: number | null;
  tests?: number | null;
  failures?: number | null;
  errors?: number | null;
  skipped?: number | null;
  assertions?: number | null;
  timestamp?: string | null;
  file?: string | null;
  hostname?: string | null;
  systemOut?: string | null;
  systemErr?: string | null;
  createdAt: string;
  createdById: string;
  /** Prisma virtual count field */
  _count?: {
    children?: number;
    testResults?: number;
    properties?: number;
  };
}

/**
 * JUnit test result (for automated test results)
 */
export interface JUnitTestResult {
  id: number;
  testSuiteId: number;
  repositoryCaseId: number;
  type: JUnitResultType;
  message?: string | null;
  content?: string | null;
  statusId?: number | null;
  executedAt?: string | null;
  time?: number | null;
  assertions?: number | null;
  file?: string | null;
  line?: number | null;
  worker?: string | null;
  systemOut?: string | null;
  systemErr?: string | null;
  createdAt: string;
  createdById: string;
  /** Prisma virtual count field */
  _count?: {
    attachments?: number;
    steps?: number;
    properties?: number;
  };
}

/**
 * JUnit property (key-value metadata)
 */
export interface JUnitProperty {
  id: number;
  name: string;
  value?: string | null;
  testSuiteId?: number | null;
  testResultId?: number | null;
  repositoryCaseId?: number | null;
}

/**
 * JUnit test step (for detailed test execution)
 */
export interface JUnitTestStep {
  id: number;
  testResultId: number;
  order: number;
  name?: string | null;
  status: JUnitResultType;
  duration?: number | null;
  message?: string | null;
  stackTrace?: string | null;
  screenshot?: string | null;
  createdAt: string;
}

// ============================================================================
// API Request/Response Types
// ============================================================================

/**
 * Options for creating a test run
 */
export interface CreateTestRunOptions {
  projectId: number;
  name: string;
  testRunType?: TestRunType;
  configId?: number;
  milestoneId?: number;
  stateId?: number;
  tagIds?: number[];
  note?: Record<string, unknown>;
  docs?: Record<string, unknown>;
}

/**
 * Options for updating a test run
 */
export interface UpdateTestRunOptions {
  name?: string;
  isCompleted?: boolean;
  completedAt?: Date | string | null;
  configId?: number | null;
  milestoneId?: number | null;
  stateId?: number;
  note?: Record<string, unknown> | null;
  docs?: Record<string, unknown> | null;
  /** ZenStack relation syntax for updating the workflow state */
  state?: { connect: { id: number } };
}

/**
 * Options for creating a test case
 */
export interface CreateTestCaseOptions {
  projectId: number;
  folderId: number;
  templateId: number;
  name: string;
  className?: string;
  source?: RepositoryCaseSource;
  automated?: boolean;
  stateId?: number;
  estimate?: number;
}

/**
 * Options for {@link TestPlanItClient.updateTestCase} — a minimal,
 * forward-compatible partial update of an existing test case. Only the fields
 * present here are written, so more fields can be added later without a
 * breaking change. Relation fields (folder, template, state, …) are out of
 * scope; use the dedicated helpers for those.
 */
export interface UpdateTestCaseOptions {
  /** Whether the case is driven by automation (shown as "automated" in the UI). */
  automated?: boolean;
}

/** Options for {@link TestPlanItClient.setTestCaseTags}. */
export interface SetTestCaseTagsOptions {
  /**
   * Remove every tag on the case that is not in the given list, so the case
   * ends up with exactly those tags. Off by default: tags are only added.
   */
  replace?: boolean;
}

/**
 * A single step on a case created via {@link TestPlanItClient.createTestCases}.
 * Plain-text `text`/`expectedResult` are stored as TipTap rich-text documents
 * server-side so they render in the in-app step editor.
 */
export interface BulkTestCaseStep {
  /** Step instruction (plain text). */
  text?: string;
  /** Expected result (plain text). */
  expectedResult?: string;
  /** Zero-based position; inferred from array order when omitted. */
  order?: number;
}

/** One case in a {@link TestPlanItClient.createTestCases} batch. */
export interface BulkTestCaseInput {
  name: string;
  /** Override the batch folder for this case. */
  folderId?: number;
  /** Override the batch workflow state (by name) for this case. */
  stateName?: string;
  steps?: BulkTestCaseStep[];
  /** Tag IDs (numbers) or tag names (strings, created if missing). */
  tags?: Array<number | string>;
  /**
   * Custom field values keyed by display name (e.g. `{ Priority: "High" }`).
   * Validated against the chosen template; a field not on the template is
   * reported as a per-case error, never silently dropped.
   */
  customFields?: Record<string, unknown>;
}

/** Options for {@link TestPlanItClient.createTestCases} (bulk create). */
export interface CreateTestCasesOptions {
  projectId: number;
  /**
   * Default folder for the batch. Each case may override it via
   * {@link BulkTestCaseInput.folderId}.
   */
  folderId: number;
  /**
   * Template for the batch. Defaults to the project's default template, then
   * the template marked Default, else the project's first enabled template.
   */
  templateId?: number;
  /**
   * Default CASES workflow state name; each case may override it. Defaults to
   * the state marked Default, else the first by order.
   */
  stateName?: string;
  cases: BulkTestCaseInput[];
}

/** Per-case outcome from {@link TestPlanItClient.createTestCases}. */
export interface BulkTestCaseResult {
  /** Index-based id echoing the case's position in the request (`"0"`, `"1"`, …). */
  id: string;
  name: string;
  status: "success" | "error";
  /** Present on success — the created RepositoryCase id. */
  caseId?: number;
  /** Present on error — the failure message for this case. */
  error?: string;
}

/** Result of {@link TestPlanItClient.createTestCases}. */
export interface CreateTestCasesResult {
  success: boolean;
  importedCount: number;
  failedCount: number;
  results: BulkTestCaseResult[];
}

/**
 * Options for creating an authored step on a test case.
 * Plain-text `step`/`expectedResult` are stored as TipTap rich-text documents
 * so they render in the in-app step editor.
 */
export interface CreateStepOptions {
  testCaseId: number;
  /** Step instruction (plain text). */
  step: string;
  /** Expected result (plain text). Omitted when empty. */
  expectedResult?: string;
  /** Zero-based position of the step within the case. */
  order: number;
}

/**
 * Options for creating multiple authored steps on a test case in one request.
 * Each step's plain-text `step`/`expectedResult` is stored as a TipTap doc.
 */
export interface CreateStepsOptions {
  testCaseId: number;
  steps: Array<{
    /** Step instruction (plain text). */
    step: string;
    /** Expected result (plain text). Omitted when empty. */
    expectedResult?: string;
    /** Zero-based position of the step within the case. */
    order: number;
  }>;
}

/** One case to request server-side LLM step derivation for. */
export interface RequestStepDerivationCase {
  testCaseId: number;
  /** The automated test's name — the primary signal the LLM derives from. */
  name: string;
  /** Suite/class the test belongs to, if any. */
  className?: string | null;
  /** Failure message from the result, if any. */
  failure?: string | null;
  /** Captured output from the result, if any. */
  systemOut?: string | null;
  /**
   * Ordered low-level automation commands the test executed (e.g. navigate,
   * find element, click, type, assert), if captured. When present, the model
   * derives steps from what the test actually did rather than only its name.
   */
  commands?: string[];
}

export interface RequestStepDerivationOptions {
  projectId: number;
  /** Test run the resulting "steps ready" notification links to. */
  testRunId: number;
  cases: RequestStepDerivationCase[];
  /**
   * Destructive opt-in: re-derive cases that already have steps (replace them).
   * Default false (only stepless cases are enriched).
   */
  overwrite?: boolean;
}

/** Whether QuickScript emits one combined file or one file per case. */
export type QuickScriptOutputMode = 'combined' | 'perCase';

export interface GenerateQuickScriptOptions {
  projectId: number;
  /** Stored test cases to generate a script from (1–50). */
  caseIds: number[];
  /**
   * Export template to use. Omit to use the project's default/assigned template.
   * When a code repository is connected, generation follows the repo's existing
   * framework/fixtures over the template's framework (intended behavior).
   */
  templateId?: number;
  /**
   * "combined" (default): a single file containing all cases.
   * "perCase": one generated file per case.
   */
  outputMode?: QuickScriptOutputMode;
  /**
   * Override the request timeout (ms) for this call. Generation invokes an LLM
   * and can be slow; defaults to 180000 (well above the client's default).
   */
  timeoutMs?: number;
}

/** One generated script file returned by {@link GenerateQuickScriptResult}. */
export interface QuickScriptFile {
  /** The generated script text. */
  code: string;
  /**
   * "ai" when the LLM produced the script; "template" when generation fell back
   * to the deterministic template render (LLM failure or no integration).
   */
  generatedBy: 'ai' | 'template';
  /** Present when generatedBy=template due to an LLM failure / no integration. */
  error?: string;
  /** True when the AI hit its token limit and output was cut off. */
  truncated?: boolean;
  caseId: number;
  caseName: string;
  /** Repository file paths included as AI context (absent when no repo connected). */
  contextFiles?: string[];
}

export interface GenerateQuickScriptResult {
  projectId: number;
  /** The export template that was resolved and used. */
  templateId: number;
  templateName: string;
  /** Resolved framework (may come from the connected repo, not the template). */
  framework: string;
  language: string;
  /** e.g. ".spec.ts" — suitable for naming the written file. */
  fileExtension: string;
  outputMode: QuickScriptOutputMode;
  /** Whether repository context was available and fed to the model. */
  hasCodeContext: boolean;
  /** Requested caseIds not found in the project (omitted when all resolved). */
  missingCaseIds?: number[];
  results: QuickScriptFile[];
}

// ============================================================================
// Automation Step Mapper Types
// ============================================================================

/**
 * A single normalized automation step, produced by a per-surface adapter
 * (the result importer, or the Playwright / WDIO reporters) and consumed by
 * `automationStepsToCaseSteps`. Format-agnostic: native shapes (Cucumber
 * Gherkin keywords, Playwright `TestStep` trees) are mapped to this
 * intermediate so the shared mapper never parses a native format itself.
 */
export interface AutomationStep {
  /** Plain-text step text (keyword-stripped for Gherkin). */
  title: string;
  /** Role of the step: Given → precondition, When → action, Then → assertion. */
  kind: "precondition" | "action" | "assertion";
  /** Nested steps (e.g. a Playwright `expect` nested under a `test.step`). */
  children?: AutomationStep[];
}

/**
 * A single derived case `Steps` row in plain-text form. The caller wraps
 * `step`/`expectedResult` into TipTap-JSON on write via `tipTapDoc`; the
 * mapper itself stays a pure text transform. Structurally identical to an
 * element of {@link CreateStepsOptions.steps}, so a `CaseStepRow[]` is
 * directly assignable to `createSteps({ testCaseId, steps })`.
 */
export interface CaseStepRow {
  /** Step instruction (plain text). */
  step: string;
  /** Expected result (plain text). Omitted/empty when not applicable — empty is valid. */
  expectedResult?: string;
  /** Zero-based position of the step within the case. */
  order: number;
}

/**
 * Result of findOrCreateTestCase with metadata
 */
export interface FindOrCreateTestCaseResult {
  testCase: RepositoryCase;
  /** How the test case was resolved */
  action: 'found' | 'created' | 'moved';
}

/**
 * Options for adding a test case to a run
 */
export interface AddTestCaseToRunOptions {
  testRunId: number;
  repositoryCaseId: number;
  assignedToId?: string;
}

/**
 * Options for creating a test result
 */
export interface CreateTestResultOptions {
  testRunId: number;
  testRunCaseId: number;
  statusId: number;
  /** Execution time in seconds (the unit the UI, forecasts and exports use). */
  elapsed?: number;
  /**
   * Result notes. Plain text is stored as a rich-text document (one paragraph
   * per line); a Tiptap/ProseMirror document object is stored as-is. Other
   * object shapes are not rendered by the Test Result History panel.
   */
  notes?: string | Record<string, unknown>;
  evidence?: Record<string, unknown>;
  /**
   * Attempt number for this result. Leave it out: the server numbers each
   * attempt per run case (and iteration), and replaces a number that is
   * already taken with the next free one.
   */
  attempt?: number;
}

/**
 * A custom result field value sent with a result.
 */
export interface SubmitTestResultFieldValue {
  /** A result field of the run case's template. */
  fieldId: number;
  /**
   * The value, stored as sent. Send a number field as a number or a numeric
   * string; a rich-text field as a stringified document.
   */
  value?: unknown;
}

/**
 * The result of one step, sent with a result.
 */
export interface SubmitTestResultStep {
  stepId: number;
  /** The item of a shared step group, when the step is one. */
  sharedStepItemId?: number | null;
  statusId: number;
  notes?: string | Record<string, unknown>;
  evidence?: Record<string, unknown>;
  /** Execution time in seconds. */
  elapsed?: number | null;
  issueIds?: number[];
}

/**
 * Options for recording a result through the result endpoint
 * (`POST /api/test-runs/submit-result`).
 */
export interface SubmitTestResultOptions {
  testRunId: number;
  testRunCaseId: number;
  statusId: number;
  /**
   * The version of the test case the result was executed against, normally the
   * case's `currentVersion`. The server stores the number it is given.
   */
  testRunCaseVersion: number;
  /** Execution time in seconds. */
  elapsed?: number | null;
  /**
   * Result notes. Plain text is stored as a rich-text document (one paragraph
   * per line); a Tiptap/ProseMirror document object is stored as-is.
   */
  notes?: string | Record<string, unknown>;
  evidence?: Record<string, unknown>;
  /** Leave it out: the server numbers each attempt. */
  attempt?: number;
  /** The dataset row (iteration) of a parameterized test case. */
  iterationId?: number;
  /** Custom result field values, for example a score from an evaluator. */
  fieldValues?: SubmitTestResultFieldValue[];
  stepResults?: SubmitTestResultStep[];
  /** Issues to link to the result. */
  issueIds?: number[];
}

/**
 * Response of the result endpoint.
 */
export interface SubmitTestResultResponse {
  result: TestRunResult;
  runProgress: {
    /** True when this result was the last one the run was waiting for. */
    allCasesJustCompleted: boolean;
  };
}

/**
 * Options for uploading attachments
 */
export interface UploadAttachmentOptions {
  testRunResultId: number;
  file: Blob | Buffer;
  fileName: string;
  mimeType?: string;
}

/**
 * Test results import options
 */
export interface ImportTestResultsOptions {
  projectId: number;
  files: File[] | Blob[];
  format?: 'auto' | 'junit' | 'testng' | 'xunit' | 'nunit' | 'mstest' | 'mocha' | 'cucumber';
  testRunId?: number;
  name?: string;
  configId?: number;
  milestoneId?: number;
  stateId?: number;
  parentFolderId?: number;
  templateId?: number;
  tagIds?: number[];
}

/**
 * Import progress event
 */
export interface ImportProgressEvent {
  progress: number;
  status: string;
  complete?: boolean;
  testRunId?: number;
  error?: string;
}

/**
 * Query options for listing test runs
 */
export interface ListTestRunsOptions {
  projectId: number;
  page?: number;
  pageSize?: number;
  search?: string;
  runType?: 'both' | 'manual' | 'automated';
  isCompleted?: boolean;
  isDeleted?: boolean;
}

/**
 * Paginated response
 */
export interface PaginatedResponse<T> {
  data: T[];
  totalCount: number;
  pageCount: number;
  page: number;
  pageSize: number;
}

/**
 * Query options for finding test cases
 */
export interface FindTestCaseOptions {
  projectId: number;
  name?: string;
  className?: string;
  source?: RepositoryCaseSource;
  folderId?: number;
  isDeleted?: boolean;
}

/**
 * Options for {@link TestPlanItClient.findTestCaseByCustomField}.
 *
 * Resolves a case by a custom field value rather than by
 * name/className/source, so an automated run can attach to a manually-authored
 * case that carries a legacy external identifier (e.g. an ID backfilled onto
 * migrated MANUAL cases as an Integer custom field).
 */
export interface FindTestCaseByCustomFieldOptions {
  projectId: number;
  /** Custom field display name to match on (e.g. `"External ID"`). */
  fieldName: string;
  /**
   * Value to match against the field. Compared against the stored JSON value
   * in both its number and string forms, so resolution does not depend on
   * whether the field type persists as a JSON number (Integer/Number) or a
   * JSON string (Text).
   */
  value: string | number;
}

/**
 * API client configuration
 */
export interface TestPlanItClientConfig {
  /**
   * Base URL of your TestPlanIt instance
   * @example 'https://testplanit.example.com'
   */
  baseUrl: string;

  /**
   * API token for authentication (starts with 'tpi_')
   */
  apiToken: string;

  /**
   * Request timeout in milliseconds
   * @default 30000
   */
  timeout?: number;

  /**
   * Number of retries for failed requests
   * @default 3
   */
  maxRetries?: number;

  /**
   * Delay between retries in milliseconds
   * @default 1000
   */
  retryDelay?: number;

  /**
   * Custom headers to include in all requests
   */
  headers?: Record<string, string>;
}

/**
 * API error
 */
export interface ApiError {
  message: string;
  statusCode?: number;
  code?: string;
  details?: unknown;
}

/**
 * Normalized test status for mapping
 */
export type NormalizedStatus = 'passed' | 'failed' | 'skipped' | 'blocked' | 'pending';

/**
 * Options for creating a JUnit test suite
 */
export interface CreateJUnitTestSuiteOptions {
  testRunId: number;
  name: string;
  time?: number;
  tests?: number;
  failures?: number;
  errors?: number;
  skipped?: number;
  assertions?: number;
  timestamp?: Date;
  file?: string;
  hostname?: string;
  systemOut?: string;
  systemErr?: string;
  parentId?: number;
}

/**
 * Options for creating a JUnit test result
 */
export interface CreateJUnitTestResultOptions {
  testSuiteId: number;
  repositoryCaseId: number;
  type: JUnitResultType;
  message?: string;
  content?: string;
  statusId?: number;
  executedAt?: Date;
  time?: number;
  assertions?: number;
  file?: string;
  line?: number;
  /** Worker/thread id the test ran on (Playwright parallelIndex, WDIO cid). */
  worker?: string;
  systemOut?: string;
  systemErr?: string;
}

/**
 * Options for updating a JUnit test suite
 */
export interface UpdateJUnitTestSuiteOptions {
  name?: string;
  time?: number;
  tests?: number;
  failures?: number;
  errors?: number;
  skipped?: number;
  assertions?: number;
  systemOut?: string;
  systemErr?: string;
}

/**
 * Options for creating a JUnit property
 */
export interface CreateJUnitPropertyOptions {
  name: string;
  value?: string;
  testSuiteId?: number;
  testResultId?: number;
  repositoryCaseId?: number;
}

/**
 * Options for creating a JUnit test step
 */
export interface CreateJUnitTestStepOptions {
  testResultId: number;
  order: number;
  name?: string;
  status: JUnitResultType;
  duration?: number;
  message?: string;
  stackTrace?: string;
  screenshot?: string;
}

// ============================================================================
// Automated execution (runs dispatched from TestPlanIt)
// ============================================================================

export interface AutomationPlanCase {
  id: number;
  title: string;
  className: string | null;
  source: string;
  automated: boolean;
  selector: {
    name: string;
    className: string | null;
    fullName: string;
    idTokens: { brackets: string; c: string; tc: string };
  };
  tags: string[];
}

/** The plan a CI job pulls after TestPlanIt dispatches it (GET /api/test-runs/{id}/automation-plan). */
export interface AutomationPlan {
  runId: number;
  projectId: number;
  executionId: number | null;
  ref: string | null;
  run: {
    name: string;
    testRunType: string;
    configuration: string | null;
    milestone: string | null;
  };
  generatedAt: string;
  cases: AutomationPlanCase[];
  totals: { cases: number };
}

export type ExecutionConclusion = 'success' | 'failure' | 'cancelled';
