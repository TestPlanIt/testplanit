import {
  RefreshTokenRevokedError,
  isDeadRefreshTokenResponse,
} from "../errors";
import { tiptapToMarkdown } from "~/lib/tiptap/tiptapToMarkdown";
import { calendarDateToInstant, parseUpstreamDate } from "~/utils/calendarDate";
import { BaseAdapter } from "./BaseAdapter";
import {
  AuthenticationData,
  CreateIssueData,
  ExternalMilestone,
  IssueAdapterCapabilities,
  IssueAttachmentMeta,
  IssueComment,
  IssueCountOptions,
  IssueCountResult,
  IssueData,
  IssueSearchOptions,
  LinkedIssueRef,
  UpdateIssueData,
} from "./IssueAdapter";
import { trackerFetch } from "../trackerFetch";

const MAX_ATTACHMENT_DOWNLOAD_BYTES = 10 * 1024 * 1024;

/** The page size asked for on list endpoints; an instance may allow less. */
const MAX_PAGE_SIZE = 100;

/** How long a looked-up project id, field name or priority list is reused. */
const LOOKUP_TTL_MS = 5 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

interface HalLink {
  href?: string | null;
  title?: string | null;
}

type HalLinks = Record<string, HalLink | HalLink[] | null | undefined>;

interface Formattable {
  format?: string;
  raw?: string | null;
}

interface OpCollection<T> {
  total?: number;
  count?: number;
  pageSize?: number;
  offset?: number;
  _embedded?: { elements?: T[]; schemas?: OpCollection<OpSchema> };
}

/** One property of a work package schema, e.g. `customField12`. */
interface OpSchemaProperty {
  type?: string;
  name?: string;
  required?: boolean;
  writable?: boolean;
  hasDefault?: boolean;
  /** `_links` when the value is a link to another resource. */
  location?: string | null;
  _links?: { allowedValues?: HalLink | HalLink[] | null };
  _embedded?: { allowedValues?: OpResource[] | null };
}

type OpSchema = Record<string, unknown> & {
  _links?: { self?: HalLink };
};

interface OpResource {
  id?: number | string;
  name?: string;
  value?: string;
  _links?: HalLinks & { self?: HalLink };
}

interface OpWorkPackage extends Record<string, unknown> {
  id: number;
  /** `PROJ-12` when project-based ids are on (17.5), else the number. */
  displayId?: string | number | null;
  subject?: string;
  description?: Formattable | null;
  lockVersion?: number;
  createdAt?: string;
  updatedAt?: string;
  _links?: HalLinks;
}

interface OpVersion {
  id: number;
  name?: string;
  description?: Formattable | null;
  startDate?: string | null;
  endDate?: string | null;
  /** open, locked or closed. */
  status?: string;
}

interface OpSprint {
  id: number;
  name?: string;
  startDate?: string | null;
  finishDate?: string | null;
  /**
   * `status` links to `urn:openproject-org:api:v3:sprints:status:<status>`,
   * where the status is in_planning, active or completed.
   * `definingWorkspace` links to the project the sprint belongs to.
   */
  _links?: HalLinks;
}

interface OpActivity {
  id?: number;
  _type?: string;
  internal?: boolean;
  createdAt?: string;
  comment?: Formattable | null;
  _links?: HalLinks;
}

interface OpRelation {
  id?: number;
  type?: string;
  _links?: HalLinks;
}

interface OpAttachment {
  id: number;
  fileName?: string;
  fileSize?: number;
  contentType?: string;
  createdAt?: string;
}

interface OpUser {
  id: number;
  name?: string;
  login?: string;
  email?: string | null;
  _type?: string;
}

type Filter = Record<string, { operator: string; values: string[] }>;

type FieldOption = { id: string; name: string };

type Expiring<T> = { value: Promise<T>; at: number };

/** Form keys the adapter fills from the request's own fields. */
const CORE_FORM_KEYS = new Set([
  "subject",
  "description",
  "project",
  "type",
  "status",
  "author",
  // Added by the create route for trackers that take a reporter.
  "reporter",
]);

/**
 * Built-in fields the create form always offers when the project has them,
 * in the order it shows them, ahead of every other field.
 */
const OFFERED_FORM_KEYS = ["priority", "assignee", "version", "targetVersions"];

const CUSTOM_FIELD_KEY = /^customField\d+$/;

/** What the generic create form calls each priority, by OpenProject's names. */
const PRIORITY_ALIASES: Record<string, string[]> = {
  low: ["low"],
  medium: ["normal", "medium"],
  high: ["high"],
  urgent: ["immediate", "urgent"],
};

function isTiptapDoc(value: unknown): value is { type: "doc"; content: any[] } {
  return (
    value !== null &&
    typeof value === "object" &&
    "type" in value &&
    (value as { type: unknown }).type === "doc"
  );
}

/** A TipTap doc becomes markdown; a string passes through unchanged. */
function renderOpenProjectDescription(description: unknown): string {
  if (description === undefined || description === null) return "";
  if (isTiptapDoc(description)) return tiptapToMarkdown(description);
  if (typeof description === "string") return description;
  return String(description);
}

function linkOf(
  links: HalLinks | undefined,
  name: string
): HalLink | undefined {
  const link = links?.[name];
  if (!link) return undefined;
  return Array.isArray(link) ? link[0] : link;
}

function linksOf(links: HalLinks | undefined, name: string): HalLink[] {
  const link = links?.[name];
  if (!link) return [];
  return (Array.isArray(link) ? link : [link]).filter((l) => !!l?.href);
}

/** The id an API link ends in: `/api/v3/users/5` gives `5`. */
function hrefId(href: string | null | undefined): string | undefined {
  if (!href) return undefined;
  const last = href.split("?")[0].split("/").filter(Boolean).pop();
  return last ? decodeURIComponent(last) : undefined;
}

function isEmptyValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * Adapter for OpenProject (https://www.openproject.org) via its API v3
 * (HAL+JSON), for OpenProject 17.5 and later.
 *
 * Auth is a user's API token or an OAuth access token, both sent as a Bearer
 * token. OpenProject concepts map onto the IssueAdapter contract as: work
 * packages → issues, types → issue types, activities with a comment →
 * comments, relations → linked issues, versions → release milestones and
 * sprints → iteration milestones.
 *
 * A work package's numeric id never changes and addresses every API call.
 * The key shown to people is its display id, which is `PROJ-12` on an
 * instance with project-based ids and the number otherwise.
 */
export class OpenProjectAdapter extends BaseAdapter {
  public supportsOAuth = true;

  private baseUrl: string = "";

  // OAuth client credentials, plumbed per-integration by IntegrationManager.
  private clientId?: string;
  private clientSecret?: string;
  private redirectUri?: string;

  private projectIds = new Map<string, Expiring<string>>();
  private fieldNames = new Map<string, Expiring<Map<string, string>>>();
  private priorityList?: Expiring<FieldOption[]>;
  private userNames = new Map<string, Expiring<string>>();

  constructor(config: any) {
    super(config);
    const base = config.baseUrl || config.instanceUrl;
    if (base) this.baseUrl = String(base).replace(/\/$/, "");

    this.clientId = config.clientId;
    this.clientSecret = config.clientSecret;
    this.redirectUri = config.redirectUri;
  }

  getCapabilities(): IssueAdapterCapabilities {
    return {
      createIssue: true,
      updateIssue: true,
      linkIssue: true,
      syncIssue: true,
      searchIssues: true,
      webhooks: true,
      customFields: true,
      attachments: true,
      linkedIssues: true,
      comments: true,
      // Versions map onto RELEASE and sprints onto ITERATION. OpenProject
      // sends no webhook when a version or sprint itself changes.
      milestones: { kinds: ["RELEASE", "ITERATION"], webhooks: false },
    };
  }

  protected async performAuthentication(
    authData: AuthenticationData
  ): Promise<void> {
    if (authData.baseUrl) {
      this.baseUrl = authData.baseUrl.replace(/\/$/, "");
    }
    if (!this.baseUrl) {
      throw new Error(
        "OpenProject instance URL is required (e.g. https://openproject.example.com)"
      );
    }

    if (authData.type === "oauth") {
      if (!authData.accessToken) {
        throw new Error(
          "OpenProject OAuth authentication requires an access token"
        );
      }
      try {
        await this.makeRequest(this.api("/users/me"));
      } catch {
        throw new Error(
          "Invalid OpenProject OAuth access token or instance URL"
        );
      }
      return;
    }

    if (authData.type !== "api_key") {
      throw new Error(
        "OpenProject adapter only supports OAuth and API token authentication"
      );
    }
    // The admin form may store the token under either credential field.
    const apiKey = authData.apiKey ?? authData.apiToken;
    if (!apiKey) {
      throw new Error("OpenProject API token is required");
    }
    this.authData!.apiKey = apiKey;

    try {
      await this.makeRequest(this.api("/users/me"));
    } catch {
      throw new Error("Invalid OpenProject API token or instance URL");
    }
  }

  /**
   * Build the OAuth authorization URL the user is redirected to for consent.
   */
  getAuthorizationUrl(state: string): string {
    const params = new URLSearchParams({
      client_id: this.clientId || "",
      redirect_uri: this.redirectUri || "",
      response_type: "code",
      scope: "api_v3",
      state,
    });
    return `${this.baseUrl}/oauth/authorize?${params.toString()}`;
  }

  /**
   * Exchange the authorization code for access and refresh tokens.
   */
  async exchangeCodeForTokens(code: string): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresAt?: Date;
  }> {
    return this.requestToken({
      grant_type: "authorization_code",
      code,
      redirect_uri: this.redirectUri || "",
    });
  }

  /**
   * Refresh an expired access token using the stored refresh token.
   */
  async refreshTokens(refreshToken: string): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresAt?: Date;
  }> {
    return this.requestToken({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
  }

  private async requestToken(extra: Record<string, string>): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresAt?: Date;
  }> {
    const response = await trackerFetch(`${this.baseUrl}/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        client_id: this.clientId || "",
        client_secret: this.clientSecret || "",
        ...extra,
      }).toString(),
    });

    if (!response.ok) {
      const error = await response.text();
      if (
        extra.grant_type === "refresh_token" &&
        isDeadRefreshTokenResponse(response.status, error)
      ) {
        throw new RefreshTokenRevokedError("OPENPROJECT", error);
      }
      throw new Error(`Failed to obtain OpenProject tokens: ${error}`);
    }

    const data = await response.json();
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: data.expires_in
        ? new Date(Date.now() + data.expires_in * 1000)
        : undefined,
    };
  }

  async searchIssues(options: IssueSearchOptions): Promise<{
    issues: IssueData[];
    total: number;
    hasMore: boolean;
    nextPageToken?: string;
  }> {
    const query = options.query?.trim();

    // A typed number, `#12` or a display id such as `PROJ-12` names one work
    // package. OpenProject matches a display id by its exact capitals, and
    // writes them in upper case. One that does not resolve is searched as text.
    if (query) {
      const numeric = /^#?\d+$/.test(query);
      if (numeric || /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(query)) {
        for (const ref of new Set([query, query.toUpperCase()])) {
          try {
            const issue = await this.getIssue(ref);
            return { issues: [issue], total: 1, hasMore: false };
          } catch {
            // Try the next spelling.
          }
        }
        if (numeric) return { issues: [], total: 0, hasMore: false };
      }
    }

    const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, options.limit || 25));
    const page = options.pageToken
      ? Math.max(1, Number(options.pageToken) || 1)
      : Math.floor((options.offset || 0) / limit) + 1;

    const filters = await this.scopeFilters(options);
    if (query) {
      filters.push({ subjectOrId: { operator: "**", values: [query] } });
    }

    const resp = await this.listWorkPackages(filters, {
      pageSize: limit,
      page,
      // A search shows the most recently changed first; a walk through every
      // work package needs an order that later changes cannot shuffle.
      sortBy: query ? [["updatedAt", "desc"]] : [["id", "asc"]],
    });
    return {
      issues: resp.issues,
      total: resp.total,
      hasMore: resp.hasMore,
      nextPageToken: resp.hasMore ? String(page + 1) : undefined,
    };
  }

  async countIssues(options: IssueCountOptions): Promise<IssueCountResult> {
    try {
      const filters = await this.scopeFilters(options);
      const resp = await this.makeRequest<OpCollection<OpWorkPackage>>(
        this.api(`/work_packages?${this.listQuery(filters, 1, 1)}`)
      );
      if (typeof resp.total !== "number") {
        return { count: 0, exactness: "unknown" };
      }
      return { count: resp.total, exactness: "exact" };
    } catch {
      return { count: 0, exactness: "unknown" };
    }
  }

  async getIssue(issueId: string): Promise<IssueData> {
    const wp = await this.fetchWorkPackage(issueId);
    const names = await this.fieldNamesFor(wp);
    return this.mapWorkPackage(wp, names);
  }

  async createIssue(data: CreateIssueData): Promise<IssueData> {
    const projectId = await this.resolveProjectId(data.projectId);
    const links: Record<string, unknown> = {
      project: { href: this.apiPath(`/projects/${projectId}`) },
    };
    if (data.issueType && /^\d+$/.test(data.issueType)) {
      links.type = { href: this.apiPath(`/types/${data.issueType}`) };
    }
    const priorityHref = await this.resolvePriorityHref(data.priority);
    if (priorityHref) links.priority = { href: priorityHref };
    const assigneeId = data.assigneeIds?.[0] ?? data.assigneeId;
    if (assigneeId && /^\d+$/.test(assigneeId)) {
      links.assignee = { href: this.apiPath(`/users/${assigneeId}`) };
    }

    const body: Record<string, unknown> = { subject: data.title };
    if (data.description !== undefined) {
      body.description = {
        format: "markdown",
        raw: renderOpenProjectDescription(data.description),
      };
    }

    const fields = Object.entries(data.customFields ?? {}).filter(
      ([key, value]) => !CORE_FORM_KEYS.has(key) && !isEmptyValue(value)
    );
    if (fields.length > 0) {
      // The form says which fields this project and type take, and whether
      // each value is plain or a link to another resource.
      const form = await this.loadForm(links).catch(() => null);
      for (const [key, value] of fields) {
        const property = form?.schema[key] as OpSchemaProperty | undefined;
        if (form && !property) continue;
        if (
          !form &&
          !CUSTOM_FIELD_KEY.test(key) &&
          !OFFERED_FORM_KEYS.includes(key)
        ) {
          continue;
        }
        this.applyFieldValue(body, links, key, value, property);
      }
    }
    body._links = links;

    const created = await this.makeRequest<OpWorkPackage>(
      this.api("/work_packages"),
      { method: "POST", body: JSON.stringify(body) }
    );
    return this.mapWorkPackage(created, await this.fieldNamesFor(created));
  }

  async updateIssue(
    issueId: string,
    data: UpdateIssueData
  ): Promise<IssueData> {
    const links: Record<string, unknown> = {};
    const body: Record<string, unknown> = {};
    if (data.title !== undefined) body.subject = data.title;
    if (data.description !== undefined) {
      body.description = {
        format: "markdown",
        raw: renderOpenProjectDescription(data.description),
      };
    }
    if (data.status !== undefined) {
      const statusId = await this.resolveStatusId(data.status);
      if (statusId !== null) {
        links.status = { href: this.apiPath(`/statuses/${statusId}`) };
      }
    }
    if (data.priority !== undefined) {
      const priorityHref = await this.resolvePriorityHref(data.priority);
      if (priorityHref) links.priority = { href: priorityHref };
    }
    const assigneeId = data.assigneeIds?.[0] ?? data.assigneeId;
    if (assigneeId !== undefined && /^\d+$/.test(assigneeId)) {
      links.assignee = { href: this.apiPath(`/users/${assigneeId}`) };
    }
    if (Object.keys(links).length > 0) body._links = links;

    // OpenProject refuses an update that does not carry the version it was
    // read at (409). Someone else may save in between, so try once more.
    let current = await this.fetchWorkPackage(issueId);
    for (let attempt = 0; ; attempt++) {
      try {
        const updated = await this.makeRequest<OpWorkPackage>(
          this.api(`/work_packages/${current.id}`),
          {
            method: "PATCH",
            body: JSON.stringify({
              ...body,
              lockVersion: current.lockVersion ?? 0,
            }),
          }
        );
        return this.mapWorkPackage(updated, await this.fieldNamesFor(updated));
      } catch (error) {
        if (attempt > 0 || this.parseStatusFromError(error) !== 409) {
          throw error;
        }
        current = await this.fetchWorkPackage(String(current.id));
      }
    }
  }

  /** The work package's comments, oldest first. Internal comments are left out. */
  async getIssueComments(issueId: string): Promise<IssueComment[]> {
    try {
      const wp = await this.fetchWorkPackage(issueId);
      const resp = await this.makeRequest<OpCollection<OpActivity>>(
        this.api(`/work_packages/${wp.id}/activities`)
      );
      const comments: IssueComment[] = [];
      for (const activity of resp._embedded?.elements ?? []) {
        if (
          activity.internal === true ||
          (activity.comment?.raw ?? "").trim().length === 0
        ) {
          continue;
        }
        comments.push({
          id: activity.id != null ? String(activity.id) : undefined,
          author: await this.userName(linkOf(activity._links, "user")),
          body: activity.comment?.raw ?? "",
          created: activity.createdAt ?? "",
        });
      }
      return comments;
    } catch (error) {
      const status = this.parseStatusFromError(error);
      const level = status === null || status >= 500 ? "error" : "warn";
      console[level](
        `[OpenProjectAdapter] getIssueComments failed for %s:`,
        issueId,
        error
      );
      return [];
    }
  }

  async getLinkedIssues(issueId: string): Promise<LinkedIssueRef[]> {
    try {
      const wp = await this.fetchWorkPackage(issueId);
      const self = String(wp.id);
      const filters: Filter[] = [
        { involved: { operator: "=", values: [self] } },
      ];
      const resp = await this.makeRequest<OpCollection<OpRelation>>(
        this.api(
          `/relations?filters=${encodeURIComponent(JSON.stringify(filters))}`
        )
      );
      const refs: LinkedIssueRef[] = [];
      for (const relation of resp._embedded?.elements ?? []) {
        const from = hrefId(linkOf(relation._links, "from")?.href);
        const to = hrefId(linkOf(relation._links, "to")?.href);
        if (!from || !to || !relation.type) continue;
        const outward = from === self;
        refs.push({
          id: outward ? to : from,
          linkType: relation.type,
          direction: outward ? "outward" : "inward",
        });
      }
      // A relation names the other work package by number only. Where the
      // instance shows project-based ids, those are read in one more request.
      const displayIds = isProjectBasedId(wp.displayId)
        ? await this.displayIdsOf(refs.map((ref) => ref.id))
        : null;
      return refs.map((ref) => {
        const key = displayIds ? displayIds.get(ref.id) : `#${ref.id}`;
        return key ? { ...ref, key } : ref;
      });
    } catch (error) {
      console.warn("[OpenProjectAdapter] getLinkedIssues failed:", error);
      return [];
    }
  }

  /**
   * Attaches a file to the work package. OpenProject refuses a file larger
   * than its "Maximum attachment size" setting (422).
   */
  async uploadAttachment(
    issueId: string,
    file: Buffer,
    filename: string
  ): Promise<{ id: string; url: string }> {
    const wp = await this.fetchWorkPackage(issueId);
    const form = new FormData();
    // The metadata part has to come first.
    form.append("metadata", JSON.stringify({ fileName: filename }));
    form.append("file", new Blob([new Uint8Array(file)]), filename);

    const uploaded = await this.makeRequest<OpAttachment>(
      this.api(`/work_packages/${wp.id}/attachments`),
      { method: "POST", body: form }
    );
    if (uploaded?.id == null) {
      throw new Error("OpenProject did not return the attachment");
    }
    const id = String(uploaded.id);
    return { id, url: this.attachmentDownloadUrl(id) };
  }

  async listAttachments(issueId: string): Promise<IssueAttachmentMeta[]> {
    const wp = await this.fetchWorkPackage(issueId);
    const resp = await this.makeRequest<OpCollection<OpAttachment>>(
      this.api(`/work_packages/${wp.id}/attachments`)
    );
    return (resp._embedded?.elements ?? []).map((a) => ({
      id: String(a.id),
      filename: a.fileName || `attachment-${a.id}`,
      mimeType: a.contentType || undefined,
      byteSize: typeof a.fileSize === "number" ? a.fileSize : undefined,
      createdAt: a.createdAt ? new Date(a.createdAt) : undefined,
      contentUrl: this.attachmentDownloadUrl(String(a.id)),
    }));
  }

  /**
   * The download address is rebuilt from the configured instance URL, so the
   * token is only ever sent to that host.
   */
  async downloadAttachment(
    meta: IssueAttachmentMeta
  ): Promise<{ buffer: Buffer; mimeType?: string }> {
    const { buffer, contentType } = await this.makeBinaryRequest(
      this.attachmentDownloadUrl(meta.id),
      MAX_ATTACHMENT_DOWNLOAD_BYTES
    );
    const mimeType =
      contentType && contentType !== "application/octet-stream"
        ? contentType
        : meta.mimeType;
    return { buffer, mimeType };
  }

  private attachmentDownloadUrl(attachmentId: string): string {
    return this.api(`/attachments/${encodeURIComponent(attachmentId)}/content`);
  }

  /**
   * A project's versions as RELEASE milestones, including versions other
   * projects share with it, and its sprints as ITERATION milestones.
   */
  async getExternalMilestones(options: {
    projectKey: string;
    kind?: "RELEASE" | "ITERATION";
    includeClosed?: boolean;
    pageToken?: string;
  }): Promise<{
    items: ExternalMilestone[];
    hasMore: boolean;
    nextPageToken?: string;
    warnings?: string[];
  }> {
    const project = encodeURIComponent(options.projectKey);
    const items: ExternalMilestone[] = [];
    const warnings: string[] = [];

    if (options.kind !== "ITERATION") {
      const versions = await this.listAll<OpVersion>(
        `/projects/${project}/versions`
      );
      for (const version of versions) {
        if (!options.includeClosed && version.status === "closed") continue;
        items.push(this.mapVersion(version));
      }
    }

    if (options.kind !== "RELEASE") {
      try {
        const sprints = await this.listAll<OpSprint>(
          `/projects/${project}/sprints`
        );
        for (const sprint of sprints) {
          if (!options.includeClosed && sprintStatus(sprint) === "completed") {
            continue;
          }
          items.push(this.mapSprint(sprint));
        }
      } catch (error) {
        // A project without the Backlogs module, a token that may not view
        // sprints, or a release from before sprints had an API.
        const status = this.parseStatusFromError(error);
        if (status !== 403 && status !== 404) throw error;
        if (options.kind === "ITERATION") {
          warnings.push(
            "OpenProject did not list this project's sprints. The Backlogs module may be off for the project, or the account may not be allowed to view sprints."
          );
        }
      }
    }

    return {
      items,
      hasMore: false,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  /** The work packages in a version or sprint, open and closed, a page at a time. */
  async getMilestoneIssues(
    ref: { id: string; kind: "RELEASE" | "ITERATION" },
    options?: { pageToken?: string; limit?: number }
  ): Promise<{
    issues: IssueData[];
    total?: number;
    hasMore: boolean;
    nextPageToken?: string;
  }> {
    const parsed = parseMilestoneRef(ref.id);
    const wanted = ref.kind === "RELEASE" ? "version" : "sprint";
    if (!parsed || parsed.type !== wanted) {
      return { issues: [], hasMore: false };
    }
    const page = Math.max(1, Number(options?.pageToken) || 1);
    const pageSize = Math.min(
      MAX_PAGE_SIZE,
      Math.max(1, options?.limit ?? MAX_PAGE_SIZE)
    );
    const filters: Filter[] = [
      { status: { operator: "*", values: [] } },
      { [parsed.type]: { operator: "=", values: [parsed.id] } },
    ];
    const resp = await this.listWorkPackages(filters, {
      pageSize,
      page,
      sortBy: [["id", "asc"]],
    });
    return {
      issues: resp.issues,
      total: resp.total,
      hasMore: resp.hasMore,
      nextPageToken: resp.hasMore ? String(page + 1) : undefined,
    };
  }

  async getProjects(): Promise<
    Array<{ id: string; key: string; name: string }>
  > {
    const projects = await this.listAll<{
      id: number;
      identifier?: string;
      name?: string;
      active?: boolean;
    }>(`/projects?sortBy=${encodeURIComponent('[["name","asc"]]')}`);
    return projects
      .filter((p) => p.active !== false)
      .map((p) => ({
        id: String(p.id),
        key: p.identifier || String(p.id),
        name: p.name || p.identifier || String(p.id),
      }));
  }

  /** The work package types switched on for one project. */
  async getIssueTypes(
    projectId: string
  ): Promise<Array<{ id: string; name: string }>> {
    const types = await this.listAll<{ id: number; name?: string }>(
      projectId ? `/projects/${encodeURIComponent(projectId)}/types` : "/types"
    );
    return types.map((t) => ({ id: String(t.id), name: t.name ?? "" }));
  }

  /**
   * The fields the create dialog offers for one type in one project, beyond
   * the title, description and type it always shows: priority, assignee,
   * version, every custom field, and anything else OpenProject requires.
   * A choice's id is the API link of the resource it stands for.
   */
  async getIssueTypeFields(
    projectKey: string,
    issueTypeId: string
  ): Promise<any[]> {
    try {
      const projectId = await this.resolveProjectId(projectKey);
      const links: Record<string, unknown> = {
        project: { href: this.apiPath(`/projects/${projectId}`) },
      };
      if (/^\d+$/.test(issueTypeId)) {
        links.type = { href: this.apiPath(`/types/${issueTypeId}`) };
      }
      const { schema, payload } = await this.loadForm(links);

      const keys = [
        ...OFFERED_FORM_KEYS.filter((key) => key in schema),
        ...Object.keys(schema).filter(
          (key) => !OFFERED_FORM_KEYS.includes(key)
        ),
      ];
      const fields: any[] = [];
      for (const key of keys) {
        if (key.startsWith("_") || CORE_FORM_KEYS.has(key)) continue;
        const property = schema[key] as OpSchemaProperty;
        if (!property || typeof property !== "object") continue;
        if (property.writable !== true || !property.type) continue;
        const required = property.required === true;
        const offered =
          OFFERED_FORM_KEYS.includes(key) ||
          CUSTOM_FIELD_KEY.test(key) ||
          (required && property.hasDefault !== true);
        if (!offered) continue;

        const field = await this.formField(key, property, payload);
        if (field) fields.push(field);
      }
      return fields;
    } catch (error) {
      console.error("[OpenProjectAdapter] getIssueTypeFields failed:", error);
      return [];
    }
  }

  async getStatuses(): Promise<Array<{ id: string; name: string }>> {
    const statuses = await this.listAll<{ id: number; name?: string }>(
      "/statuses"
    );
    return statuses.map((s) => ({ id: String(s.id), name: s.name ?? "" }));
  }

  async getPriorities(): Promise<Array<{ id: string; name: string }>> {
    return this.loadPriorities();
  }

  /**
   * People a work package can be assigned to. With a project, its available
   * assignees; without one, every user the account may list.
   */
  async searchUsers(
    query: string,
    projectKey?: string
  ): Promise<
    Array<{
      accountId: string;
      displayName: string;
      emailAddress?: string;
    }>
  > {
    try {
      const users = await this.listAll<OpUser>(
        projectKey
          ? `/projects/${encodeURIComponent(projectKey)}/available_assignees`
          : "/users"
      );
      const needle = query.trim().toLowerCase();
      return users
        .filter(
          (u) =>
            !needle ||
            (u.name ?? "").toLowerCase().includes(needle) ||
            (u.login ?? "").toLowerCase().includes(needle) ||
            (u.email ?? "").toLowerCase().includes(needle)
        )
        .slice(0, 50)
        .map((u) => ({
          accountId: String(u.id),
          displayName: u.name || u.login || String(u.id),
          emailAddress: u.email || undefined,
        }));
    } catch (error) {
      // Listing every user needs the "manage users" permission. Fail soft
      // so issue linking still works without user lookups.
      console.warn("[OpenProjectAdapter] searchUsers failed:", error);
      return [];
    }
  }

  async getCurrentUser(): Promise<{
    accountId: string;
    displayName: string;
    emailAddress?: string;
  } | null> {
    try {
      const user = await this.makeRequest<OpUser>(this.api("/users/me"));
      return {
        accountId: String(user.id),
        displayName: user.name || user.login || String(user.id),
        emailAddress: user.email || undefined,
      };
    } catch {
      return null;
    }
  }

  async linkToTestCase(
    issueId: string,
    testCaseId: string,
    metadata?: any
  ): Promise<void> {
    try {
      const wp = await this.fetchWorkPackage(issueId);
      const raw = `Linked to TestPlanIt test case: ${testCaseId}${
        metadata ? `\n\n${JSON.stringify(metadata, null, 2)}` : ""
      }`;
      await this.makeRequest(this.api(`/work_packages/${wp.id}/activities`), {
        method: "POST",
        body: JSON.stringify({ comment: { raw } }),
      });
    } catch (error) {
      console.warn("[OpenProjectAdapter] linkToTestCase failed:", error);
    }
  }

  async syncIssue(issueId: string): Promise<IssueData> {
    return this.getIssue(issueId);
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  /** The full address of an API v3 path on the configured instance. */
  private api(path: string): string {
    return `${this.baseUrl}/api/v3${path}`;
  }

  /**
   * An API v3 path as OpenProject writes it in links: from the host's root,
   * so it carries the path prefix of an instance served from a subfolder.
   */
  private apiPath(path: string): string {
    let prefix = "";
    try {
      prefix = new URL(this.baseUrl).pathname.replace(/\/$/, "");
    } catch {
      prefix = "";
    }
    return `${prefix}/api/v3${path}`;
  }

  /** The full address of a link OpenProject returned. */
  private linkUrl(href: string): string {
    if (/^https?:\/\//i.test(href)) return href;
    try {
      return `${new URL(this.baseUrl).origin}${href}`;
    } catch {
      return `${this.baseUrl}${href}`;
    }
  }

  private isApiHref(value: unknown): value is string {
    return typeof value === "string" && value.startsWith(this.apiPath("/"));
  }

  private remember<T>(
    cache: Map<string, Expiring<T>>,
    key: string,
    load: () => Promise<T>
  ): Promise<T> {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < LOOKUP_TTL_MS) return hit.value;
    const value = load();
    cache.set(key, { value, at: Date.now() });
    // A failed lookup is not kept.
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key);
    });
    return value;
  }

  /** The name behind a user link, which carries no title of its own. */
  private async userName(link: HalLink | undefined): Promise<string> {
    if (link?.title) return link.title;
    const href = link?.href;
    if (!this.isApiHref(href)) return "Unknown";
    try {
      return await this.remember(this.userNames, href, async () => {
        const user = await this.makeRequest<OpUser>(this.linkUrl(href));
        return user.name || user.login || "Unknown";
      });
    } catch {
      return "Unknown";
    }
  }

  /** The display ids of the given work packages, by numeric id. */
  private async displayIdsOf(ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const unique = [...new Set(ids)].filter((id) => /^\d+$/.test(id));
    if (unique.length === 0) return out;
    try {
      const filters: Filter[] = [
        { status: { operator: "*", values: [] } },
        { id: { operator: "=", values: unique } },
      ];
      const resp = await this.makeRequest<OpCollection<OpWorkPackage>>(
        this.api(
          `/work_packages?${this.listQuery(filters, Math.min(MAX_PAGE_SIZE, unique.length), 1)}`
        )
      );
      for (const wp of resp._embedded?.elements ?? []) {
        if (isProjectBasedId(wp.displayId)) {
          out.set(String(wp.id), String(wp.displayId));
        }
      }
    } catch {
      // One that the account may not view makes the whole filter invalid.
    }
    return out;
  }

  /** Accepts a number, `#12` or a display id. */
  private parseRef(issueId: string): string {
    return issueId.replace(/^#/, "").trim();
  }

  private async fetchWorkPackage(issueId: string): Promise<OpWorkPackage> {
    return this.makeRequest<OpWorkPackage>(
      this.api(`/work_packages/${encodeURIComponent(this.parseRef(issueId))}`)
    );
  }

  /**
   * The numeric id of a project given as its id or its identifier. Work
   * package filters only take the number.
   */
  private resolveProjectId(project: string): Promise<string> {
    const ref = project.trim();
    if (/^\d+$/.test(ref)) return Promise.resolve(ref);
    return this.remember(this.projectIds, ref, async () => {
      const resp = await this.makeRequest<{ id: number }>(
        this.api(`/projects/${encodeURIComponent(ref)}`)
      );
      return String(resp.id);
    });
  }

  private loadPriorities(): Promise<FieldOption[]> {
    const hit = this.priorityList;
    if (hit && Date.now() - hit.at < LOOKUP_TTL_MS) return hit.value;
    const value = this.listAll<{
      id: number;
      name?: string;
      isActive?: boolean;
    }>("/priorities").then((priorities) =>
      priorities
        .filter((p) => p.isActive !== false)
        .map((p) => ({ id: String(p.id), name: p.name ?? "" }))
    );
    this.priorityList = { value, at: Date.now() };
    value.catch(() => {
      if (this.priorityList?.value === value) this.priorityList = undefined;
    });
    return value;
  }

  /**
   * The link for a priority given as its id, its name, or one of the generic
   * create form's four names. Nothing when it matches none, so OpenProject
   * applies its default.
   */
  private async resolvePriorityHref(
    priority: string | undefined
  ): Promise<string | null> {
    const wanted = priority?.trim().toLowerCase();
    if (!wanted) return null;
    try {
      const priorities = await this.loadPriorities();
      const names = PRIORITY_ALIASES[wanted] ?? [wanted];
      const match =
        priorities.find((p) => p.id === wanted) ??
        priorities.find((p) => names.includes(p.name.toLowerCase()));
      return match ? this.apiPath(`/priorities/${match.id}`) : null;
    } catch {
      return null;
    }
  }

  /**
   * Resolve a status name (or numeric id) to a status id for updates.
   */
  private async resolveStatusId(status: string): Promise<string | null> {
    if (/^\d+$/.test(status.trim())) return status.trim();
    try {
      const statuses = await this.getStatuses();
      const match = statuses.find(
        (s) => s.name.toLowerCase() === status.trim().toLowerCase()
      );
      return match ? match.id : null;
    } catch {
      return null;
    }
  }

  /** Project, type and recency filters, with closed work packages included. */
  private async scopeFilters(options: {
    projectId?: string;
    issueTypeIds?: string[];
    updatedWithinDays?: number;
  }): Promise<Filter[]> {
    // Without a status filter OpenProject returns open work packages only.
    const filters: Filter[] = [{ status: { operator: "*", values: [] } }];
    if (options.projectId) {
      filters.push({
        project: {
          operator: "=",
          values: [await this.resolveProjectId(options.projectId)],
        },
      });
    }
    const typeIds = (options.issueTypeIds ?? []).filter((id) =>
      /^\d+$/.test(id)
    );
    if (typeIds.length > 0) {
      filters.push({ type: { operator: "=", values: typeIds } });
    }
    if (options.updatedWithinDays && options.updatedWithinDays > 0) {
      const since = new Date(Date.now() - options.updatedWithinDays * DAY_MS);
      filters.push({
        updatedAt: { operator: "<>d", values: [since.toISOString(), ""] },
      });
    }
    return filters;
  }

  /** `offset` is a page number starting at 1, not a count of items. */
  private listQuery(
    filters: Filter[],
    pageSize: number,
    page: number,
    sortBy?: Array<[string, "asc" | "desc"]>
  ): string {
    const params = new URLSearchParams({
      filters: JSON.stringify(filters),
      pageSize: String(pageSize),
      offset: String(page),
    });
    if (sortBy) params.set("sortBy", JSON.stringify(sortBy));
    return params.toString();
  }

  private async listWorkPackages(
    filters: Filter[],
    paging: {
      pageSize: number;
      page: number;
      sortBy?: Array<[string, "asc" | "desc"]>;
    }
  ): Promise<{ issues: IssueData[]; total: number; hasMore: boolean }> {
    const resp = await this.makeRequest<OpCollection<OpWorkPackage>>(
      this.api(
        `/work_packages?${this.listQuery(filters, paging.pageSize, paging.page, paging.sortBy)}`
      )
    );
    const elements = resp._embedded?.elements ?? [];
    // A list carries the schemas of the work packages on it, which name
    // their custom fields.
    const namesBySchema = new Map<string, Map<string, string>>();
    for (const schema of resp._embedded?.schemas?._embedded?.elements ?? []) {
      const href = schema._links?.self?.href;
      if (href) namesBySchema.set(href, fieldNamesOf(schema));
    }
    const issues = elements.map((wp) =>
      this.mapWorkPackage(
        wp,
        namesBySchema.get(linkOf(wp._links, "schema")?.href ?? "")
      )
    );
    const total = resp.total ?? issues.length;
    // An instance may hand out fewer per page than was asked for.
    const served = resp.pageSize || paging.pageSize;
    return {
      issues,
      total,
      hasMore: elements.length > 0 && paging.page * served < total,
    };
  }

  /** Every element of a collection, following its pages. */
  private async listAll<T>(path: string): Promise<T[]> {
    const all: T[] = [];
    const joiner = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= 50; page++) {
      const resp = await this.makeRequest<OpCollection<T>>(
        this.api(`${path}${joiner}pageSize=${MAX_PAGE_SIZE}&offset=${page}`)
      );
      const elements = resp._embedded?.elements ?? [];
      all.push(...elements);
      if (
        elements.length === 0 ||
        resp.total == null ||
        all.length >= resp.total
      ) {
        break;
      }
    }
    return all;
  }

  /**
   * The names of a work package's custom fields, from its schema. Only
   * asked for when the work package has a custom field filled in.
   */
  private async fieldNamesFor(
    wp: OpWorkPackage
  ): Promise<Map<string, string> | undefined> {
    const href = linkOf(wp._links, "schema")?.href;
    if (!href || !hasCustomFieldValue(wp)) return undefined;
    try {
      return await this.remember(this.fieldNames, href, async () =>
        fieldNamesOf(await this.makeRequest<OpSchema>(this.linkUrl(href)))
      );
    } catch {
      return undefined;
    }
  }

  /**
   * Asks OpenProject what a new work package in this project and type takes:
   * the schema of its fields and the payload with their defaults filled in.
   */
  private async loadForm(links: Record<string, unknown>): Promise<{
    schema: Record<string, unknown>;
    payload: Record<string, unknown> & { _links?: HalLinks };
  }> {
    const resp = await this.makeRequest<{
      _embedded?: {
        schema?: Record<string, unknown>;
        payload?: Record<string, unknown> & { _links?: HalLinks };
      };
    }>(this.api("/work_packages/form"), {
      method: "POST",
      body: JSON.stringify({ _links: links }),
    });
    return {
      schema: resp._embedded?.schema ?? {},
      payload: resp._embedded?.payload ?? {},
    };
  }

  /** One schema property in the shape the create dialog renders. */
  private async formField(
    key: string,
    property: OpSchemaProperty,
    payload: Record<string, unknown> & { _links?: HalLinks }
  ): Promise<Record<string, unknown> | null> {
    const multiple = property.type!.startsWith("[]");
    const type = property.type!.replace(/^\[\]/, "");
    const base = {
      key,
      name: property.name ?? key,
      required: property.required === true,
    };

    if (property.location === "_links") {
      const options = await this.allowedValues(property);
      if (options.length === 0) return null;
      const chosen = linksOf(payload._links, key)
        .map((link) => link.href!)
        .filter((href) => options.some((option) => option.id === href));
      if (multiple) {
        return {
          ...base,
          hasDefaultValue: chosen.length > 0,
          schema: { type: "array" },
          input: "multiselect",
          allowedValues: options,
          ...(chosen.length > 0 ? { defaultValue: chosen } : {}),
        };
      }
      return {
        ...base,
        hasDefaultValue: chosen.length > 0,
        schema: { type: "option" },
        allowedValues: options,
        ...(chosen.length > 0 ? { defaultValue: chosen[0] } : {}),
      };
    }

    const value = payload[key];
    const filled = !isEmptyValue(value);
    switch (type) {
      case "String":
        return {
          ...base,
          hasDefaultValue: filled,
          schema: { type: "string" },
          ...(filled ? { defaultValue: String(value) } : {}),
        };
      case "Formattable": {
        const text = (value as Formattable | null)?.raw ?? "";
        return {
          ...base,
          hasDefaultValue: text !== "",
          schema: { type: "string" },
          // Formatted text, which OpenProject shows as Markdown.
          input: "richtext",
          ...(text !== "" ? { defaultValue: text } : {}),
        };
      }
      case "Integer":
      case "Float":
        return {
          ...base,
          hasDefaultValue: filled,
          schema: { type: "number" },
          ...(filled && !Number.isNaN(Number(value))
            ? { defaultValue: Number(value) }
            : {}),
        };
      case "Boolean":
        return {
          ...base,
          hasDefaultValue: typeof value === "boolean",
          schema: { type: "option" },
          allowedValues: [
            { id: "true", name: "Yes" },
            { id: "false", name: "No" },
          ],
          ...(typeof value === "boolean"
            ? { defaultValue: String(value) }
            : {}),
        };
      case "Date":
        return {
          ...base,
          hasDefaultValue: filled,
          schema: { type: "date" },
          input: "date",
          ...(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
            ? { defaultValue: value }
            : {}),
        };
      default:
        // Hierarchy, weighted item, link and calculated fields have no
        // control on the create form.
        return null;
    }
  }

  /** A linked field's choices; each id is the link of the resource. */
  private async allowedValues(
    property: OpSchemaProperty
  ): Promise<FieldOption[]> {
    const toOption = (href: unknown, name: unknown): FieldOption | null =>
      this.isApiHref(href) && typeof name === "string" && name !== ""
        ? { id: href, name }
        : null;
    const fromResources = (resources: OpResource[]): FieldOption[] =>
      resources
        .map((r) =>
          toOption(
            r._links?.self?.href,
            r.name ?? r.value ?? r._links?.self?.title
          )
        )
        .filter((o): o is FieldOption => o !== null);

    const embedded = property._embedded?.allowedValues;
    if (Array.isArray(embedded) && embedded.length > 0) {
      return fromResources(embedded);
    }
    const linked = property._links?.allowedValues;
    if (Array.isArray(linked)) {
      return linked
        .map((link) => toOption(link.href, link.title))
        .filter((o): o is FieldOption => o !== null);
    }
    // One link names a collection to read, such as a project's assignees.
    if (linked?.href && this.isApiHref(linked.href)) {
      try {
        const resp = await this.makeRequest<OpCollection<OpResource>>(
          this.linkUrl(linked.href)
        );
        return fromResources(resp._embedded?.elements ?? []);
      } catch {
        return [];
      }
    }
    return [];
  }

  /** Writes one create-form value where the schema says it belongs. */
  private applyFieldValue(
    body: Record<string, unknown>,
    links: Record<string, unknown>,
    key: string,
    value: unknown,
    property: OpSchemaProperty | undefined
  ): void {
    const values = Array.isArray(value) ? value : [value];
    const asLink = property
      ? property.location === "_links"
      : values.every((v) => this.isApiHref(v));
    const multiple = property
      ? (property.type ?? "").startsWith("[]")
      : Array.isArray(value);

    if (asLink) {
      const hrefs = values.filter((v) => this.isApiHref(v)) as string[];
      if (hrefs.length === 0) return;
      links[key] = multiple
        ? hrefs.map((href) => ({ href }))
        : { href: hrefs[0] };
      return;
    }

    const first = values[0];
    switch ((property?.type ?? "").replace(/^\[\]/, "")) {
      case "Integer":
      case "Float": {
        const number = Number(first);
        if (!Number.isNaN(number)) body[key] = number;
        return;
      }
      case "Boolean":
        body[key] = first === true || first === "true" || first === "1";
        return;
      case "Formattable":
        // A doc from the rich text editor becomes Markdown.
        body[key] = { raw: renderOpenProjectDescription(first) };
        return;
      default:
        body[key] =
          typeof first === "number" || typeof first === "boolean"
            ? first
            : String(first);
    }
  }

  /**
   * Open and locked versions are ACTIVE unless their start date is still
   * ahead; closed ones are CLOSED.
   */
  private mapVersion(version: OpVersion): ExternalMilestone {
    const status = version.status ?? "open";
    const startDate = version.startDate
      ? parseUpstreamDate(version.startDate).date
      : undefined;
    const closed = status === "closed";
    const upcoming =
      !closed && startDate !== undefined && startDate.getTime() > Date.now();
    return {
      id: `version:${version.id}`,
      kind: "RELEASE",
      name: version.name ?? String(version.id),
      description: version.description?.raw || undefined,
      startDate,
      endDate: version.endDate
        ? parseUpstreamDate(version.endDate).date
        : undefined,
      state: closed ? "CLOSED" : upcoming ? "FUTURE" : "ACTIVE",
      rawState: status,
      url: `${this.baseUrl}/versions/${version.id}`,
    };
  }

  /** A sprint in planning is FUTURE, an active one ACTIVE, a completed one CLOSED. */
  private mapSprint(sprint: OpSprint): ExternalMilestone {
    const status = sprintStatus(sprint);
    const projectId = hrefId(linkOf(sprint._links, "definingWorkspace")?.href);
    return {
      id: `sprint:${sprint.id}`,
      kind: "ITERATION",
      name: sprint.name ?? String(sprint.id),
      startDate: sprint.startDate ? sprintDay(sprint.startDate) : undefined,
      endDate: sprint.finishDate ? sprintDay(sprint.finishDate) : undefined,
      state:
        status === "completed"
          ? "CLOSED"
          : status === "active"
            ? "ACTIVE"
            : "FUTURE",
      rawState: status.replace(/_/g, " "),
      // Sprints have no page of their own; the project's backlog shows them.
      url: projectId
        ? `${this.baseUrl}/projects/${projectId}/backlogs`
        : undefined,
    };
  }

  private mapWorkPackage(
    wp: OpWorkPackage,
    fieldNames?: Map<string, string>
  ): IssueData {
    const links = wp._links;
    const semantic = isProjectBasedId(wp.displayId);
    const key = semantic ? String(wp.displayId) : `#${wp.id}`;

    const type = linkOf(links, "type");
    const typeId = hrefId(type?.href);
    const assignee = linkOf(links, "assignee");
    const assigneeId = hrefId(assignee?.href);
    const author = linkOf(links, "author");
    const authorId = hrefId(author?.href);
    const parentId = hrefId(linkOf(links, "parent")?.href);
    const projectId = hrefId(linkOf(links, "project")?.href);
    const version =
      linksOf(links, "targetVersions")[0] ?? linksOf(links, "version")[0];
    const versionId = hrefId(version?.href);
    const category = linkOf(links, "category");
    const labels = [
      ...(category?.href && category.title ? [category.title] : []),
      ...linksOf(links, "labels")
        .map((label) => label.title ?? "")
        .filter((title) => title !== ""),
    ];

    return {
      id: String(wp.id),
      key,
      title: wp.subject ?? "",
      description: wp.description?.raw ?? undefined,
      status: linkOf(links, "status")?.title ?? "",
      priority: linkOf(links, "priority")?.title ?? undefined,
      issueType:
        typeId && type?.title ? { id: typeId, name: type.title } : undefined,
      assignee:
        assigneeId && assignee?.title
          ? { id: assigneeId, name: assignee.title }
          : undefined,
      reporter:
        authorId && author?.title
          ? { id: authorId, name: author.title }
          : undefined,
      labels,
      milestone:
        versionId && version?.title
          ? { id: `version:${versionId}`, name: version.title }
          : undefined,
      customFields: customFieldValues(wp, fieldNames),
      // A parent's display id is not in the link; on an instance without
      // project-based ids its key is the number.
      parent: parentId
        ? { id: parentId, ...(semantic ? {} : { key: `#${parentId}` }) }
        : undefined,
      project: projectId ? { id: projectId } : undefined,
      createdAt: wp.createdAt ? new Date(wp.createdAt) : new Date(),
      updatedAt: wp.updatedAt ? new Date(wp.updatedAt) : new Date(),
      url: `${this.baseUrl}/work_packages/${wp.id}`,
    };
  }
}

/**
 * A sprint's first or last day. The day is widened to an instant because an
 * iteration's dates are shown in the reader's timezone.
 */
function sprintDay(value: string): Date {
  const parsed = parseUpstreamDate(value);
  return parsed.isCalendarDate
    ? calendarDateToInstant(parsed.date)
    : parsed.date;
}

/** A sprint's status, read from the last part of its status link. */
function sprintStatus(sprint: OpSprint): string {
  const href = linkOf(sprint._links, "status")?.href ?? "";
  return href.split(":").pop() || "in_planning";
}

/** True for a display id such as `PROJ-12`; false for a plain number. */
function isProjectBasedId(displayId: unknown): boolean {
  const text = displayId != null ? String(displayId) : "";
  return text !== "" && !/^\d+$/.test(text);
}

/** `version:12` or `sprint:12`, the ids milestones are stored under. */
function parseMilestoneRef(
  id: string
): { type: "version" | "sprint"; id: string } | null {
  const match = id.match(/^(version|sprint):(\d+)$/);
  return match
    ? { type: match[1] as "version" | "sprint", id: match[2] }
    : null;
}

function hasCustomFieldValue(wp: OpWorkPackage): boolean {
  const filled = (source: Record<string, unknown> | undefined) =>
    Object.entries(source ?? {}).some(
      ([key, value]) =>
        CUSTOM_FIELD_KEY.test(key) &&
        !isEmptyValue(value) &&
        !(
          typeof value === "object" &&
          !Array.isArray(value) &&
          !(value as HalLink).href &&
          !(value as Formattable).raw
        )
    );
  return filled(wp) || filled(wp._links as Record<string, unknown> | undefined);
}

function fieldNamesOf(schema: OpSchema): Map<string, string> {
  const names = new Map<string, string>();
  for (const [key, property] of Object.entries(schema)) {
    if (!CUSTOM_FIELD_KEY.test(key)) continue;
    const name = (property as OpSchemaProperty | null)?.name;
    if (typeof name === "string" && name !== "") names.set(key, name);
  }
  return names;
}

/** A work package's filled-in custom fields, by field name. */
function customFieldValues(
  wp: OpWorkPackage,
  fieldNames?: Map<string, string>
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  const nameOf = (key: string) => fieldNames?.get(key) ?? key;

  for (const [key, value] of Object.entries(wp)) {
    if (!CUSTOM_FIELD_KEY.test(key) || isEmptyValue(value)) continue;
    if (typeof value === "object" && !Array.isArray(value)) {
      const raw = (value as Formattable).raw;
      if (typeof raw === "string" && raw !== "") out[nameOf(key)] = raw;
      continue;
    }
    out[nameOf(key)] = value;
  }
  for (const key of Object.keys(wp._links ?? {})) {
    if (!CUSTOM_FIELD_KEY.test(key)) continue;
    const titles = linksOf(wp._links, key)
      .map((link) => link.title ?? "")
      .filter((title) => title !== "");
    if (titles.length === 0) continue;
    out[nameOf(key)] = Array.isArray(wp._links?.[key]) ? titles : titles[0];
  }

  return Object.keys(out).length > 0 ? out : undefined;
}
