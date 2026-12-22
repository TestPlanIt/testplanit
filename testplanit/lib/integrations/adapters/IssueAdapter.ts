/**
 * Base interface for all issue tracking integration adapters
 */

import type { IssueTemplate } from "../issueTemplates";

export interface IssueAdapterCapabilities {
  createIssue: boolean;
  updateIssue: boolean;
  linkIssue: boolean;
  syncIssue: boolean;
  searchIssues: boolean;
  webhooks: boolean;
  customFields: boolean;
  attachments: boolean;
  linkedIssues: boolean;
  comments: boolean;
  /**
   * Whether this adapter can fetch time-based tracker artifacts (Jira Fix
   * Versions / Sprints, or the provider's equivalent) for milestone sync.
   * `false` for adapters with no such concept; otherwise the supported
   * kinds and whether the provider can push webhook events for them.
   */
  milestones:
    false | { kinds: Array<"RELEASE" | "ITERATION">; webhooks: boolean };
}

/**
 * A time-based tracker artifact (Jira Fix Version / Sprint, or the
 * provider's equivalent) normalized into a provider-neutral shape for
 * milestone sync. See ADPT-01/ADPT-02.
 */
export interface ExternalMilestone {
  id: string;
  kind: "RELEASE" | "ITERATION";
  name: string;
  description?: string;
  startDate?: Date;
  endDate?: Date;
  /** Normalized 3-value state. */
  state: "FUTURE" | "ACTIVE" | "CLOSED";
  /** Provider-raw state string preserved for display/debugging, e.g.
   *  "released", "archived", "closed", "active", "future". */
  rawState?: string;
  url?: string;
}

export interface IssueSearchOptions {
  query?: string;
  projectId?: string;
  status?: string[];
  assignee?: string;
  labels?: string[];
  limit?: number;
  offset?: number;
  /**
   * Opaque pagination cursor for trackers that page by token rather than
   * offset — notably Jira Cloud's `/search/jql`, which dropped `startAt`.
   * Pass back the `nextPageToken` returned by the previous page. Offset-based
   * adapters ignore this; the orchestrator passes both and lets each adapter
   * use whichever it supports.
   */
  pageToken?: string;
  fullSync?: boolean; // When true, sync all issues; when false, limit to recent items
  /**
   * Recency window for a bulk import: only return issues updated within the
   * last N days. Adapters that can express it push it into the tracker query
   * (Jira JQL, GitHub search qualifier, Azure WIQL); adapters that cannot
   * ignore it, and the import orchestrator applies the same cutoff to each
   * returned page as a client-side fallback. See SyncService.performProjectImport.
   */
  updatedWithinDays?: number;
  /**
   * Restrict a search/import to specific issue types. Values are whatever the
   * provider's own getIssueTypes() returns as `id` — numeric type ids on Jira,
   * work item type names on Azure DevOps, tracker ids on Redmine, the literal
   * issue/incident strings on GitLab, category ids on MantisBT. Adapters that
   * can express it push it into the tracker query; adapters that cannot ignore
   * it, and the import orchestrator applies the same predicate to each returned
   * page as a client-side fallback. See SyncService.performProjectImport.
   */
  issueTypeIds?: string[];
  /**
   * Restrict a search/import to issues carrying at least one of these labels,
   * for a project that classifies requirements by label. Unlike `labels`,
   * which an adapter may treat as "all of". An adapter that cannot express it
   * ignores it, and the import orchestrator applies the predicate to each
   * returned page.
   */
  anyOfLabels?: string[];
}

/**
 * Scope inputs for a tracker-side count probe (SCALE-01 gap-closure,
 * #501/28-22) — the same scope `searchIssues` takes, minus the
 * sampling-only fields (query/status/assignee/labels/pageToken/limit/offset)
 * a count has no use for.
 */
export interface IssueCountOptions {
  projectId?: string;
  issueTypeIds?: string[];
  updatedWithinDays?: number;
}

/**
 * The tracker's answer to "how many issues match this scope", plus how much
 * to trust it. See SyncService.previewProjectImport (SCALE-01 gap-closure,
 * #501/28-22) — this exists because inferring a "total" from one sampled
 * page silently reported the page size as though it were the tracker's
 * total (the operator's live-UAT finding: "~50" for a project holding 302+).
 *   - "exact": the tracker's own definitive answer to this exact query
 *     (Jira's total/approximate-count endpoints, Redmine's total_count, a
 *     provider's own id-list length, or a sampled page that turned out to
 *     hold everything there was) — safe to present with no qualifier.
 *   - "floor": no tracker-reported total exists; the count is a real,
 *     observed minimum — a sampled page came back full with more known to
 *     follow. Present as "at least N", never as a bare total.
 *   - "unknown": no mechanism (a dedicated count call or a usable fallback)
 *     could determine any count at all.
 */
export interface IssueCountResult {
  count: number;
  exactness: "exact" | "floor" | "unknown";
}

export interface IssueData {
  id: string;
  key?: string;
  title: string;
  description?: string;
  status: string;
  priority?: string;
  issueType?: {
    id: string;
    name: string;
    iconUrl?: string;
  };
  assignee?: {
    id: string;
    name: string;
    email?: string;
    avatarUrl?: string;
  };
  /**
   * Every assignee when the tracker allows more than one (GitHub permits
   * ten); `assignee` stays the first of them.
   */
  assignees?: Array<{
    id: string;
    name: string;
    email?: string;
    avatarUrl?: string;
  }>;
  reporter?: {
    id: string;
    name: string;
    email?: string;
  };
  /** The tracker refused the requested reporter when creating the issue. */
  reporterRejected?: boolean;
  labels?: string[];
  /** Hex colour per label name, for the trackers that colour labels. */
  labelColors?: Record<string, string>;
  /** The tracker milestone the issue belongs to, when it has one. */
  milestone?: {
    id: string;
    name: string;
    state?: string;
    dueDate?: string;
  };
  commentCount?: number;
  /**
   * Jira components (or the provider's equivalent area/ownership taxonomy)
   * by display name. Empty array when the provider has no concept of
   * components or the issue has none assigned. Surfaced as auto-tag prompt
   * context alongside labels — see [[#17 Jira metadata]].
   */
  components?: string[];
  customFields?: Record<string, any>;
  /**
   * Parent issue ref (Jira sub-task/child-of-epic `fields.parent`, or the
   * provider's equivalent hierarchy pointer). Present only when the source
   * issue has a parent — mirrors mapLinkedIssues' `fields.parent && fields.parent.id`
   * guard, surfaced here for the membership-import path (D-14).
   */
  parent?: { id: string; key?: string };
  /**
   * The tracker project the issue belongs to, by the id and key the
   * project list gives it. A value is set only when it names one project on
   * the tracker: a repository's short name, which several owners can share,
   * is left out.
   */
  project?: { id?: string; key?: string };
  createdAt: Date;
  updatedAt: Date;
  url?: string;
}

export interface CreateIssueData {
  title: string;
  description?: string | { type: "doc"; content: any[] };
  projectId: string;
  /**
   * The linked project's full external ID when it differs from `projectId`
   * (e.g. GitHub's "owner/repo" while `projectId` is the repository name).
   */
  externalProjectId?: string;
  issueType?: string;
  priority?: string;
  assigneeId?: string;
  /**
   * Every assignee, for trackers that take more than one (GitHub allows ten).
   * Takes precedence over `assigneeId` when both are given.
   */
  assigneeIds?: string[];
  labels?: string[];
  /** The tracker's milestone id (GitHub: the milestone number). */
  milestone?: string;
  customFields?: Record<string, any>;
}

export interface UpdateIssueData {
  title?: string;
  description?: string | { type: "doc"; content: any[] };
  status?: string;
  priority?: string;
  assigneeId?: string;
  assigneeIds?: string[];
  labels?: string[];
  milestone?: string;
  customFields?: Record<string, any>;
}

/**
 * The choices a tracker offers when an issue is created in one of its
 * projects: everything the create form can show beyond title and body.
 * Each list is empty when the tracker, or this project, has none.
 */
export interface CreateIssueMetadata {
  labels: Array<{ id: string; name: string; color?: string }>;
  milestones: Array<{
    id: string;
    title: string;
    state: string;
    dueOn?: string | null;
    /** The id `getExternalMilestones` gives the same milestone. */
    externalId?: string;
  }>;
  assignees: Array<{
    id: string;
    name: string;
    avatarUrl?: string;
  }>;
  issueTypes: Array<{
    id: string;
    name: string;
    description?: string | null;
    color?: string | null;
  }>;
  /** The tracker's own issue fields, where it defines them per project. */
  fields?: CreateIssueField[];
  /** The project's issue templates and issue forms. */
  templates?: IssueTemplate[];
  /** False when the project asks for every issue to start from a template. */
  blankIssuesEnabled?: boolean;
}

/** Stands for "issues without a type" in `CreateIssueField.pinnedTo`. */
export const NO_ISSUE_TYPE = "";

/** A tracker field the create form renders and sends back by `key`. */
export interface CreateIssueField {
  key: string;
  name: string;
  required: boolean;
  schema: { type: "string" | "number" | "date" | "option" | "array" };
  input?: "date" | "multiselect";
  allowedValues?: Array<{ id: string; name: string }>;
  /**
   * The issue type ids the tracker shows the field on by default, with
   * `NO_ISSUE_TYPE` for issues that have none. The form offers the rest
   * on request.
   */
  pinnedTo: string[];
}

export interface AuthenticationData {
  type: "oauth" | "api_key" | "basic";
  accessToken?: string;
  refreshToken?: string;
  apiKey?: string;
  username?: string;
  password?: string;
  baseUrl?: string;
  expiresAt?: Date;
  email?: string;
  apiToken?: string;
  /** `apiKey` is a GitHub App installation token, which is no user's. */
  installation?: boolean;
  /**
   * Returns a fresh `apiKey` when the current one is about to expire, for a
   * credential the adapter can renew by itself.
   */
  renew?: () => Promise<{ apiKey: string; expiresAt?: Date }>;
}

export interface WebhookData {
  id: string;
  url: string;
  events: string[];
  secret?: string;
  active: boolean;
}

export interface LinkedIssueRef {
  id: string;
  key?: string;
  linkType: string;
  direction: "outward" | "inward";
}

export interface IssueComment {
  id?: string;
  author: string;
  body: string;
  created: string;
}

export interface FieldMapping {
  sourceField: string;
  targetField: string;
  transformation?: (value: any) => any;
}

/**
 * Metadata for one issue attachment, as returned by `listAttachments`.
 * `contentUrl` is the provider's download URL — server-internal (requires
 * the adapter's auth); strip it before returning metadata to a client.
 */
export interface IssueAttachmentMeta {
  id: string;
  filename: string;
  mimeType?: string;
  byteSize?: number;
  createdAt?: Date;
  contentUrl?: string;
}

export interface IssueAdapter {
  /**
   * Get the capabilities of this adapter
   */
  getCapabilities(): IssueAdapterCapabilities;

  /**
   * Authenticate with the issue tracking system
   */
  authenticate(authData: AuthenticationData): Promise<void>;

  /**
   * Check if the current authentication is valid
   */
  isAuthenticated(): Promise<boolean>;

  /**
   * Create a new issue
   */
  createIssue(data: CreateIssueData): Promise<IssueData>;

  /**
   * Update an existing issue
   */
  updateIssue(issueId: string, data: UpdateIssueData): Promise<IssueData>;

  /**
   * Get a single issue by ID
   */
  getIssue(issueId: string): Promise<IssueData>;

  /**
   * Search for issues
   */
  searchIssues(options: IssueSearchOptions): Promise<{
    issues: IssueData[];
    total: number;
    hasMore: boolean;
    /**
     * Cursor for the next page, for token-paginated trackers (Jira Cloud).
     * Absent on offset-paginated adapters — callers fall back to `offset`.
     */
    nextPageToken?: string;
  }>;

  /**
   * Ask the tracker for how many issues match a scope, without fetching any
   * of them or writing anything. Optional — adapters without a dedicated,
   * verified count mechanism simply omit this method; previewProjectImport's
   * existing searchIssues-derived fallback (a real sampled page plus an
   * honest exact/floor derivation) covers them instead. See
   * SyncService.previewProjectImport (SCALE-01 gap-closure, #501/28-22).
   */
  countIssues?(options: IssueCountOptions): Promise<IssueCountResult>;

  /**
   * Link an issue to a test case
   */
  linkToTestCase(
    issueId: string,
    testCaseId: string,
    metadata?: any
  ): Promise<void>;

  /**
   * Sync issue data from the external system
   */
  syncIssue(issueId: string): Promise<IssueData>;

  /**
   * Get linked issues 1 level deep (returns lightweight refs only — no body, no comments).
   * Adapters without a tracker-style "linked" concept omit this method and declare
   * `linkedIssues: false` in their capabilities.
   */
  getLinkedIssues?(issueId: string): Promise<LinkedIssueRef[]>;

  /**
   * Get all comments on an issue. Adapters that do not expose comments
   * omit this method and declare `comments: false` in their capabilities.
   */
  getIssueComments?(issueId: string): Promise<IssueComment[]>;

  /**
   * Write a comment the issue should hold once. `marker` is the text the
   * body starts with: the comment that already starts with it is replaced,
   * and one is added when the issue has none. Throws when the tracker
   * cannot be read or refuses the write. Adapters that cannot edit a
   * comment omit this method.
   */
  upsertIssueComment?(
    issueId: string,
    marker: string,
    body: string
  ): Promise<{ id?: string; created: boolean; changed: boolean }>;

  /**
   * Fetch time-based tracker artifacts (Jira Fix Versions / Sprints, or the
   * provider's equivalent) for milestone sync. Adapters without the
   * `milestones` capability omit this method and declare `milestones: false`.
   *
   * `projectKey` is required: every Jira endpoint this method calls
   * (`/project/{key}/version`, board discovery's `projectKeyOrId`) is
   * project-scoped, and the adapter instance itself is integration-scoped,
   * not project-scoped — the same reason `getIssueTypes`/`searchUsers` take
   * `projectKey` as an explicit caller parameter rather than reading it off
   * adapter config.
   */
  getExternalMilestones?(options: {
    projectKey: string;
    kind?: "RELEASE" | "ITERATION";
    includeClosed?: boolean;
    pageToken?: string;
  }): Promise<{
    items: ExternalMilestone[];
    hasMore: boolean;
    nextPageToken?: string;
    /** Why part of the answer is missing, when the rest could be read. */
    warnings?: string[];
  }>;

  /**
   * Get the issues that belong to a given external milestone (Jira Fix
   * Version / Sprint membership, or the provider's equivalent). Interface
   * only this phase — Jira implementation lands in Phase 18.
   */
  getMilestoneIssues?(
    ref: { id: string; kind: "RELEASE" | "ITERATION" },
    options?: { pageToken?: string; limit?: number }
  ): Promise<{
    issues: IssueData[];
    total?: number;
    hasMore: boolean;
    nextPageToken?: string;
  }>;

  /**
   * Resolve a single board's owning project — sprint webhook payloads carry
   * only `originBoardId` (no project reference), so `applyInboundMilestoneEvent`
   * needs board->project resolution to find which TestPlanIt project a
   * `sprint_*` event belongs to. Optional — only adapters with ITERATION
   * milestone support (Jira today) implement this. Returns `null` (never
   * throws) when the board is unmatched/unauthorized — the D-03
   * ack-and-drop path.
   */
  resolveBoardProject?(
    boardId: string
  ): Promise<{ projectId: string; projectKey: string } | null>;

  /**
   * Register a webhook for receiving updates
   */
  registerWebhook?(
    url: string,
    events: string[],
    secret?: string
  ): Promise<WebhookData>;

  /**
   * Unregister a webhook
   */
  unregisterWebhook?(webhookId: string): Promise<void>;

  /**
   * Process incoming webhook payload
   */
  processWebhook?(payload: any, signature?: string): Promise<void>;

  /**
   * Get available projects
   */
  getProjects?(): Promise<Array<{ id: string; key: string; name: string }>>;

  /**
   * Get available issue types for a project
   */
  getIssueTypes?(
    projectId: string
  ): Promise<Array<{ id: string; name: string; color?: string }>>;

  /**
   * Get fields for a specific issue type
   */
  getIssueTypeFields?(projectId: string, issueTypeId: string): Promise<any[]>;

  /**
   * Get available priorities
   */
  getPriorities?(): Promise<Array<{ id: string; name: string }>>;

  /**
   * The labels, milestones, assignable users and issue types the create
   * form can offer for one tracker project. Adapters whose trackers take
   * none of these omit the method.
   */
  /**
   * A tracker project's labels as `{ id, name, color }` with `id === name`,
   * for a tracker whose projects may classify requirements by label instead
   * of by issue type (GitLab).
   */
  getProjectLabels?(
    projectKey: string
  ): Promise<Array<{ id: string; name: string; color?: string }>>;

  getCreateIssueMetadata?(projectKey: string): Promise<CreateIssueMetadata>;

  /**
   * Get available statuses. `projectKey` scopes them to one tracker project
   * where the tracker defines statuses per project (Jira); others ignore it.
   */
  getStatuses?(
    projectKey?: string
  ): Promise<Array<{ id: string; name: string }>>;

  /**
   * Search for users with pagination support
   */
  searchUsers?(
    query: string,
    projectKey?: string,
    startAt?: number,
    maxResults?: number
  ): Promise<
    | Array<{
        accountId: string;
        displayName: string;
        emailAddress?: string;
        avatarUrls?: any;
      }>
    | {
        users: Array<{
          accountId: string;
          displayName: string;
          emailAddress?: string;
          avatarUrls?: any;
        }>;
        total: number;
      }
  >;

  /**
   * Get the current authenticated user
   */
  getCurrentUser?(): Promise<{
    accountId: string;
    displayName: string;
    emailAddress?: string;
  } | null>;

  /**
   * Get custom fields for a project
   */
  getCustomFields?(projectId: string): Promise<
    Array<{
      id: string;
      name: string;
      type: string;
      required: boolean;
      options?: Array<{ id: string; value: string }>;
    }>
  >;

  /**
   * Upload attachment to an issue
   */
  uploadAttachment?(
    issueId: string,
    file: Buffer,
    filename: string
  ): Promise<{
    id: string;
    url: string;
  }>;

  /**
   * List an issue's attachments (metadata only — no bytes). Optional:
   * adapters that can't read attachments simply don't implement it and
   * callers degrade to no attachment context.
   */
  listAttachments?(issueId: string): Promise<IssueAttachmentMeta[]>;

  /**
   * Download one attachment's bytes. `meta` must come from this adapter's
   * own `listAttachments` (its `contentUrl` is provider-internal and
   * carries the adapter's auth assumptions — never accept one from a
   * client).
   */
  downloadAttachment?(
    meta: IssueAttachmentMeta
  ): Promise<{ buffer: Buffer; mimeType?: string }>;

  /**
   * Get field mappings for the integration
   */
  getFieldMappings?(): FieldMapping[];

  /**
   * Validate the current configuration
   */
  validateConfiguration?(): Promise<{ valid: boolean; errors?: string[] }>;

  /**
   * OAuth-specific methods (optional - only for adapters that support OAuth)
   */

  /**
   * Check if the adapter supports OAuth authentication
   */
  supportsOAuth?: boolean;

  /**
   * Get the OAuth authorization URL
   */
  getAuthorizationUrl?(state: string): string;

  /**
   * Exchange authorization code for access tokens
   */
  exchangeCodeForTokens?(code: string): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresAt?: Date;
  }>;

  /**
   * Refresh OAuth tokens using refresh token
   */
  refreshTokens?(refreshToken: string): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresAt?: Date;
  }>;
}
