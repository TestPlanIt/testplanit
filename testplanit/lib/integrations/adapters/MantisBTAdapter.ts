import { tiptapToMarkdown } from "~/lib/tiptap/tiptapToMarkdown";
import { BaseAdapter } from "./BaseAdapter";
import {
  AuthenticationData,
  CreateIssueData,
  ExternalMilestone,
  IssueAdapterCapabilities,
  IssueAttachmentMeta,
  IssueComment,
  IssueData,
  IssueSearchOptions,
  LinkedIssueRef,
  UpdateIssueData,
} from "./IssueAdapter";

const MAX_ATTACHMENT_DOWNLOAD_BYTES = 10 * 1024 * 1024;

/**
 * MantisBT cannot list the issues of a version, so membership is read by
 * walking the whole project. One walk serves every version of the project
 * until `VERSION_SCAN_TTL_MS` after it finishes, and a project of more than
 * `VERSION_SCAN_MAX_PAGES` full pages is not walked.
 */
const VERSION_SCAN_PAGE_SIZE = 1000;
const VERSION_SCAN_MAX_PAGES = 20;
const VERSION_SCAN_TTL_MS = 60_000;

/** The issue fields a version scan asks for: what mapIssue reads, plus the versions. */
const VERSION_SCAN_FIELDS = [
  "id",
  "summary",
  "description",
  "status",
  "priority",
  "category",
  "handler",
  "reporter",
  "tags",
  "custom_fields",
  "created_at",
  "updated_at",
  "target_version",
  "fixed_in_version",
].join(",");

interface MantisRef {
  id: number;
  name?: string;
  label?: string;
}

interface MantisUser {
  id: number;
  name?: string;
  real_name?: string;
  email?: string;
}

interface MantisCustomField {
  field: { id: number; name: string };
  value: unknown;
}

/** `content` (base64) is only present when read through `/issues/:id/files`. */
interface MantisAttachment {
  id: number;
  filename?: string;
  size?: number;
  content_type?: string;
  created_at?: string;
  content?: string;
}

interface MantisNote {
  id?: number;
  reporter?: MantisUser;
  text?: string;
  created_at?: string;
  attachments?: MantisAttachment[];
}

interface MantisRelationship {
  id: number;
  type?: MantisRef;
  issue?: { id: number };
}

interface MantisTag {
  id: number;
  name: string;
}

interface MantisIssue {
  id: number;
  summary?: string;
  description?: string;
  project?: MantisRef;
  category?: MantisRef;
  status?: MantisRef;
  resolution?: MantisRef;
  priority?: MantisRef;
  severity?: MantisRef;
  reporter?: MantisUser;
  handler?: MantisUser;
  tags?: MantisTag[];
  custom_fields?: MantisCustomField[];
  created_at?: string;
  updated_at?: string;
  notes?: MantisNote[];
  relationships?: MantisRelationship[];
  attachments?: MantisAttachment[];
  target_version?: MantisRef;
  fixed_in_version?: MantisRef;
}

/** A custom field definition as listed on a project (`GET /projects/:id`). */
interface MantisCustomFieldDef {
  id: number;
  name: string;
  /** A type name ("string", "enum", …); types the API has no name for (radio) arrive as their numeric id. */
  type?: string | number;
  default_value?: string;
  /** Pipe-separated, or a formula such as `=versions` when Mantis computes the list itself. */
  possible_values?: string;
  display_report?: boolean;
  require_report?: boolean;
}

interface MantisVersion {
  id?: number;
  name?: string;
  description?: string;
  released?: boolean;
  obsolete?: boolean;
  timestamp?: string;
}

interface MantisProject {
  id: number;
  name: string;
  categories?: MantisRef[];
  versions?: MantisVersion[];
  custom_fields?: MantisCustomFieldDef[];
}

const MANTIS_RADIO_TYPE_ID = 9;

type MantisFieldKind =
  "text" | "textarea" | "number" | "date" | "choice" | "multichoice";

function fieldKind(def: MantisCustomFieldDef): MantisFieldKind {
  switch (def.type) {
    case "textarea":
      return "textarea";
    case "numeric":
    case "float":
      return "number";
    case "date":
      return "date";
    case "enum":
    case "list":
    case "radio":
    case MANTIS_RADIO_TYPE_ID:
    case String(MANTIS_RADIO_TYPE_ID):
      return "choice";
    case "checkbox":
    case "multilist":
      return "multichoice";
    default:
      return "text";
  }
}

/**
 * The values of a list Mantis computes from the project, for the formulas it
 * ships with. Like Mantis's own form, version lists leave out obsolete
 * versions. A formula backed by a site's own custom function has no values
 * the API exposes.
 */
function computedValues(
  formula: string,
  project: MantisProject | undefined
): string[] {
  const versions = (project?.versions ?? []).filter((v) => !v.obsolete);
  const names = (items: { name?: string }[]) =>
    items.map((i) => i.name ?? "").filter((n) => n !== "");
  switch (formula) {
    case "=versions":
      return names(versions);
    case "=released_versions":
      return names(versions.filter((v) => v.released === true));
    case "=future_versions":
      return names(versions.filter((v) => v.released !== true));
    case "=categories":
      return names(project?.categories ?? []);
    default:
      return [];
  }
}

/** The selectable values of a choice field; empty when they cannot be listed. */
function possibleValues(
  def: MantisCustomFieldDef,
  project: MantisProject | undefined
): string[] {
  const raw = (def.possible_values ?? "").trim();
  if (raw.startsWith("=")) return computedValues(raw, project);
  return raw
    .split("|")
    .map((v) => v.trim())
    .filter((v) => v !== "");
}

/**
 * Mantis stores a date field as a Unix timestamp and shows it in each
 * viewer's timezone. Noon UTC keeps the picked calendar day the same for
 * viewers in every timezone from UTC-12 to UTC+11.
 */
function dateToMantisTimestamp(value: unknown): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!match) return undefined;
  const ms = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    12
  );
  return Number.isNaN(ms) ? undefined : String(Math.floor(ms / 1000));
}

function isTiptapDoc(value: unknown): value is { type: "doc"; content: any[] } {
  return (
    value !== null &&
    typeof value === "object" &&
    "type" in value &&
    (value as { type: unknown }).type === "doc"
  );
}

/**
 * The issue description as the text MantisBT stores: a TipTap doc becomes
 * Markdown, a string passes through.
 */
function renderMantisDescription(description: unknown): string {
  if (description === undefined || description === null) return "";
  if (isTiptapDoc(description)) return tiptapToMarkdown(description);
  if (typeof description === "string") return description;
  return String(description);
}

/** `image/png; charset=binary` → `image/png`. */
function mimeTypeOf(contentType: string | undefined): string | undefined {
  const mimeType = contentType?.split(";")[0]?.trim().toLowerCase();
  return mimeType || undefined;
}

function milestoneExternalId(projectId: string, versionId: number): string {
  return `${projectId}:${versionId}`;
}

function parseMilestoneRef(
  id: string
): { projectId: string; versionId: number } | null {
  const match = id.match(/^(\d+):(\d+)$/);
  return match ? { projectId: match[1], versionId: Number(match[2]) } : null;
}

/**
 * A version is ACTIVE until it is released or marked obsolete. Its date is
 * the release date, planned or actual; MantisBT has no start date.
 */
function mapMantisVersion(
  version: MantisVersion & { id: number },
  projectId: string,
  baseUrl: string
): ExternalMilestone {
  const rawState = version.obsolete
    ? "obsolete"
    : version.released
      ? "released"
      : "unreleased";
  const date = version.timestamp ? new Date(version.timestamp) : undefined;
  const page = version.released ? "changelog_page" : "roadmap_page";
  return {
    id: milestoneExternalId(projectId, version.id),
    kind: "RELEASE",
    name: version.name || String(version.id),
    description: version.description || undefined,
    endDate: date && !Number.isNaN(date.getTime()) ? date : undefined,
    state: rawState === "unreleased" ? "ACTIVE" : "CLOSED",
    rawState,
    url: `${baseUrl}/${page}.php?version_id=${version.id}`,
  };
}

/**
 * Adapter for MantisBT (https://www.mantisbt.org) via its REST API (Mantis 2.x).
 *
 * Auth is an API token sent verbatim in the `Authorization` header (no "Bearer"
 * prefix) — handled by BaseAdapter. Mantis has no OAuth, so this adapter is API
 * token only. The REST API lives under `<baseUrl>/api/rest`.
 *
 * MantisBT concepts map onto the IssueAdapter contract as: per-project
 * categories → issue types (Mantis requires a category on every new issue, so
 * the create dialog's "type" selector picks the category), status/priority/
 * severity → config enums passed by name, notes → comments, relationships →
 * linked issues, tags → labels, versions → RELEASE milestones. Single-issue
 * GETs return `{ issues: [issue] }`.
 */
export class MantisBTAdapter extends BaseAdapter {
  private baseUrl: string = "";

  /** Version membership per project, keyed by project id. */
  private versionScans = new Map<
    string,
    { expiresAt: number; members: Promise<Map<number, IssueData[]>> }
  >();

  constructor(config: any) {
    super(config);
    const base = config.baseUrl || config.instanceUrl;
    if (base) this.baseUrl = String(base).replace(/\/$/, "");
  }

  private get apiBase(): string {
    return `${this.baseUrl}/api/rest`;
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
      milestones: { kinds: ["RELEASE"], webhooks: false },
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
        "MantisBT instance URL is required (e.g. https://mantis.example.com)"
      );
    }
    if (authData.type !== "api_key") {
      throw new Error(
        "MantisBT adapter only supports API token authentication"
      );
    }
    const apiKey = authData.apiKey ?? authData.apiToken;
    if (!apiKey) {
      throw new Error("MantisBT API token is required");
    }
    this.authData!.apiKey = apiKey;

    try {
      await this.makeRequest(`${this.apiBase}/users/me`);
    } catch {
      throw new Error("Invalid MantisBT API token or instance URL");
    }
  }

  async searchIssues(options: IssueSearchOptions): Promise<{
    issues: IssueData[];
    total: number;
    hasMore: boolean;
  }> {
    const limit = options.limit || 25;

    // Direct reference lookup: "#123" or "123" fetches that issue directly.
    if (options.query) {
      const idMatch = options.query.trim().match(/^#?(\d+)$/);
      if (idMatch) {
        try {
          const issue = await this.getIssue(idMatch[1]);
          return { issues: [issue], total: 1, hasMore: false };
        } catch {
          return { issues: [], total: 0, hasMore: false };
        }
      }
    }

    // The Mantis REST API has no free-text issue search; it lists issues by
    // project. Without a project scope we cannot list, so return empty. With a
    // project we fetch a page and filter client-side by summary substring.
    if (!options.projectId) {
      return { issues: [], total: 0, hasMore: false };
    }

    // NOTE ON options.issueTypeIds (SCALE-01): deliberately NOT read here.
    // MantisBT's REST API has no category/type filter parameter (MEDIUM/LOW
    // confidence — forum-sourced, MantisBT's own official REST docs are thin
    // on this) — its "issue types" are really project categories surfaced by
    // getIssueTypes. Type-scoping for this provider is therefore applied by
    // the import orchestrator against each returned page (28-04 owns it),
    // never inside this method. Filtering here instead would let a page
    // filter down to zero and trip SyncService's unconditional
    // `if (result.issues.length === 0) break`, silently ending an import
    // that still had thousands of matching issues behind it — the same trap
    // this method's `hasMore` fix (28-02) already had to route around for
    // the query-text filter below. That's why this stays a no-op.
    const pageSize = options.query ? Math.max(limit, 100) : limit;
    const page = options.offset ? Math.floor(options.offset / pageSize) + 1 : 1;
    const params = new URLSearchParams({
      project_id: options.projectId,
      page_size: String(pageSize),
      page: String(page),
    });

    const resp = await this.makeRequest<{ issues?: MantisIssue[] }>(
      `${this.apiBase}/issues?${params.toString()}`
    );
    const rawCount = resp.issues?.length ?? 0;
    let issues = (resp.issues ?? []).map((i) => this.mapIssue(i));

    if (options.query) {
      const q = options.query.toLowerCase();
      issues = issues
        .filter((i) => i.title.toLowerCase().includes(q))
        .slice(0, limit);
    }

    // Mantis' REST API reports no total, so `hasMore` is inferred from a
    // full raw tracker page (rawCount >= pageSize), captured before the
    // client-side text filter runs above — a full page that the filter
    // happens to empty must still signal more pages exist. The import
    // orchestrator's own empty-page break (SyncService.performProjectImport)
    // is what actually terminates the walk once a short page arrives.
    return { issues, total: issues.length, hasMore: rawCount >= pageSize };
  }

  async getIssue(issueId: string): Promise<IssueData> {
    const id = this.parseId(issueId);
    // Mantis wraps even a single-issue GET in an `issues` array.
    const resp = await this.makeRequest<{ issues?: MantisIssue[] }>(
      `${this.apiBase}/issues/${id}`
    );
    const issue = resp.issues?.[0];
    if (!issue) {
      throw new Error(`MantisBT issue ${id} not found`);
    }
    return this.mapIssue(issue);
  }

  async createIssue(data: CreateIssueData): Promise<IssueData> {
    const issue: Record<string, unknown> = {
      summary: data.title,
      // Mantis requires a non-empty description on create.
      description: renderMantisDescription(data.description),
      project: this.refFromValue(data.projectId),
    };
    // The create dialog's "type" selector maps to the (mandatory) Mantis
    // category — numeric value → category id, otherwise category name.
    if (data.issueType) {
      issue.category = this.refFromValue(data.issueType);
    }
    if (data.priority) {
      issue.priority = { name: data.priority };
    }
    if (data.assigneeId) {
      const handler = this.refFromValue(data.assigneeId);
      if (handler) issue.handler = handler;
    }
    const customFields = await this.buildCustomFieldValues(
      data.projectId,
      data.customFields
    );
    if (customFields.length > 0) {
      issue.custom_fields = customFields;
    }

    const resp = await this.makeRequest<{ issue: MantisIssue }>(
      `${this.apiBase}/issues`,
      { method: "POST", body: JSON.stringify(issue) }
    );
    return this.mapIssue(resp.issue);
  }

  async updateIssue(
    issueId: string,
    data: UpdateIssueData
  ): Promise<IssueData> {
    const id = this.parseId(issueId);
    const issue: Record<string, unknown> = {};
    if (data.title !== undefined) issue.summary = data.title;
    if (data.description !== undefined) {
      issue.description = renderMantisDescription(data.description);
    }
    // Statuses/priorities are Mantis config enums with no list endpoint; pass
    // them through by name and let the server resolve them.
    if (data.status !== undefined) issue.status = { name: data.status };
    if (data.priority !== undefined) issue.priority = { name: data.priority };
    if (data.assigneeId !== undefined) {
      const handler = this.refFromValue(data.assigneeId);
      if (handler) issue.handler = handler;
    }

    await this.makeRequest(`${this.apiBase}/issues/${id}`, {
      method: "PATCH",
      body: JSON.stringify(issue),
    });
    // Re-GET so we return a normalized representation regardless of the PATCH
    // response shape.
    return this.getIssue(id);
  }

  async getIssueComments(issueId: string): Promise<IssueComment[]> {
    try {
      const id = this.parseId(issueId);
      const resp = await this.makeRequest<{ issues?: MantisIssue[] }>(
        `${this.apiBase}/issues/${id}`
      );
      const notes = resp.issues?.[0]?.notes ?? [];
      return notes
        .filter((n) => n.text && n.text.trim().length > 0)
        .map((n) => ({
          id: n.id != null ? String(n.id) : undefined,
          author: this.userDisplayName(n.reporter),
          body: n.text ?? "",
          created: n.created_at ?? "",
        }));
    } catch (error) {
      const status = this.parseStatusFromError(error);
      const level = status === null || status >= 500 ? "error" : "warn";
      console[level](
        `[MantisBTAdapter] getIssueComments failed for %s:`,
        issueId,
        error
      );
      return [];
    }
  }

  async getLinkedIssues(issueId: string): Promise<LinkedIssueRef[]> {
    try {
      const id = this.parseId(issueId);
      const resp = await this.makeRequest<{ issues?: MantisIssue[] }>(
        `${this.apiBase}/issues/${id}`
      );
      const relationships = resp.issues?.[0]?.relationships ?? [];
      return relationships
        .filter((r) => r.issue?.id != null)
        .map((r) => ({
          id: String(r.issue!.id),
          key: `#${r.issue!.id}`,
          linkType: r.type?.name ?? r.type?.label ?? "related",
          // Mantis relationships are directionless from the REST shape; the
          // related issue is always the "other" side.
          direction: "outward" as const,
        }));
    } catch (error) {
      console.warn("[MantisBTAdapter] getLinkedIssues failed:", error);
      return [];
    }
  }

  /**
   * Attach a file to an issue. MantisBT answers with an empty body, so the
   * new file's id is not known.
   */
  async uploadAttachment(
    issueId: string,
    file: Buffer,
    filename: string
  ): Promise<{ id: string; url: string }> {
    const id = this.parseId(issueId);
    try {
      await this.makeRequest(`${this.apiBase}/issues/${id}/files`, {
        method: "POST",
        body: JSON.stringify({
          files: [{ name: filename, content: file.toString("base64") }],
        }),
      });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    return { id: "", url: "" };
  }

  /**
   * The issue carries the metadata of its own files and of the files added
   * with each note; the files endpoint would return every file's bytes too.
   */
  async listAttachments(issueId: string): Promise<IssueAttachmentMeta[]> {
    const id = this.parseId(issueId);
    const resp = await this.makeRequest<{ issues?: MantisIssue[] }>(
      `${this.apiBase}/issues/${id}?select=id,attachments,notes`
    );
    const issue = resp.issues?.[0];
    const byId = new Map<number, MantisAttachment>();
    for (const attachment of [
      ...(issue?.attachments ?? []),
      ...(issue?.notes ?? []).flatMap((note) => note.attachments ?? []),
    ]) {
      if (attachment?.id != null && !byId.has(attachment.id)) {
        byId.set(attachment.id, attachment);
      }
    }
    return [...byId.values()]
      .sort((a, b) => a.id - b.id)
      .map((a) => ({
        id: String(a.id),
        filename: a.filename || `attachment-${a.id}`,
        mimeType: mimeTypeOf(a.content_type),
        byteSize: typeof a.size === "number" ? a.size : undefined,
        createdAt: a.created_at ? new Date(a.created_at) : undefined,
        contentUrl: `${this.apiBase}/issues/${id}/files/${a.id}`,
      }));
  }

  /** MantisBT returns a file's bytes as base64 inside a JSON document. */
  async downloadAttachment(
    meta: IssueAttachmentMeta
  ): Promise<{ buffer: Buffer; mimeType?: string }> {
    if (
      !meta.contentUrl ||
      !meta.contentUrl.startsWith(`${this.apiBase}/issues/`)
    ) {
      throw new Error("MantisBT attachment has no download URL");
    }
    if (meta.byteSize && meta.byteSize > MAX_ATTACHMENT_DOWNLOAD_BYTES) {
      throw new Error(
        `Binary response too large: ${meta.byteSize} bytes (max ${MAX_ATTACHMENT_DOWNLOAD_BYTES})`
      );
    }
    const resp = await this.makeRequest<{ files?: MantisAttachment[] }>(
      meta.contentUrl
    );
    const file = resp.files?.[0];
    if (!file || typeof file.content !== "string") {
      throw new Error(`MantisBT attachment ${meta.id} has no content`);
    }
    const buffer = Buffer.from(file.content, "base64");
    if (buffer.byteLength > MAX_ATTACHMENT_DOWNLOAD_BYTES) {
      throw new Error(
        `Binary response too large: ${buffer.byteLength} bytes (max ${MAX_ATTACHMENT_DOWNLOAD_BYTES})`
      );
    }
    const mimeType = mimeTypeOf(file.content_type);
    return {
      buffer,
      mimeType:
        mimeType && mimeType !== "application/octet-stream"
          ? mimeType
          : meta.mimeType,
    };
  }

  /**
   * The project's versions as RELEASE milestones. The external id is
   * `projectId:versionId`, which is what `getMilestoneIssues` needs to find
   * the project again. MantisBT has nothing like a sprint.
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
  }> {
    if (options.kind === "ITERATION") {
      return { items: [], hasMore: false };
    }
    const project = await this.loadProject(options.projectKey);
    if (!project) {
      throw new Error(`MantisBT project ${options.projectKey} not found`);
    }
    const projectId = String(project.id);
    const items = (project.versions ?? [])
      .filter(
        (version): version is MantisVersion & { id: number } =>
          typeof version.id === "number"
      )
      .map((version) => mapMantisVersion(version, projectId, this.baseUrl))
      .filter((item) => options.includeClosed || item.state !== "CLOSED");
    return { items, hasMore: false };
  }

  /**
   * The issues targeted at a version or fixed in it, all in one page.
   */
  async getMilestoneIssues(
    ref: { id: string; kind: "RELEASE" | "ITERATION" },
    _options?: { pageToken?: string; limit?: number }
  ): Promise<{
    issues: IssueData[];
    total?: number;
    hasMore: boolean;
    nextPageToken?: string;
  }> {
    const parsed = parseMilestoneRef(ref.id);
    if (!parsed || ref.kind !== "RELEASE") {
      return { issues: [], hasMore: false };
    }
    const members = await this.versionMembers(parsed.projectId);
    const issues = [...(members.get(parsed.versionId) ?? [])];
    return { issues, total: issues.length, hasMore: false };
  }

  /**
   * Version membership for a project, from a walk shared by every caller
   * that asks within `VERSION_SCAN_TTL_MS` of its completion.
   */
  private versionMembers(projectId: string): Promise<Map<number, IssueData[]>> {
    const cached = this.versionScans.get(projectId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.members;
    }
    const entry = {
      expiresAt: Number.POSITIVE_INFINITY,
      members: this.scanVersionMembers(projectId),
    };
    this.versionScans.set(projectId, entry);
    const forget = () => {
      if (this.versionScans.get(projectId) === entry) {
        this.versionScans.delete(projectId);
      }
    };
    entry.members.then(() => {
      entry.expiresAt = Date.now() + VERSION_SCAN_TTL_MS;
      setTimeout(forget, VERSION_SCAN_TTL_MS).unref?.();
    }, forget);
    return entry.members;
  }

  /**
   * Walks the project's issues, most recently updated first, and groups
   * those with a target or fixed-in version by version id. An issue updated
   * while the walk runs moves to the front, behind the pages already read,
   * so a walk of more than one page reads the first page again at the end.
   */
  private async scanVersionMembers(
    projectId: string
  ): Promise<Map<number, IssueData[]>> {
    const versioned = new Map<
      number,
      { issue: IssueData; versions: number[] }
    >();
    const readPage = async (page: number): Promise<number> => {
      const params = new URLSearchParams({
        project_id: projectId,
        page_size: String(VERSION_SCAN_PAGE_SIZE),
        page: String(page),
        select: VERSION_SCAN_FIELDS,
      });
      const resp = await this.makeRequest<{ issues?: MantisIssue[] }>(
        `${this.apiBase}/issues?${params.toString()}`
      );
      const issues = resp.issues ?? [];
      for (const issue of issues) {
        const versions = [
          ...new Set(
            [issue.target_version?.id, issue.fixed_in_version?.id]
              .filter((id) => id !== undefined && id !== null)
              .map(Number)
              .filter((id) => !Number.isNaN(id))
          ),
        ];
        if (versions.length > 0) {
          versioned.set(issue.id, { issue: this.mapIssue(issue), versions });
        } else {
          versioned.delete(issue.id);
        }
      }
      return issues.length;
    };

    let page = 1;
    while ((await readPage(page)) >= VERSION_SCAN_PAGE_SIZE) {
      if (page >= VERSION_SCAN_MAX_PAGES) {
        throw new Error(
          `MantisBT project ${projectId} has ${VERSION_SCAN_PAGE_SIZE * VERSION_SCAN_MAX_PAGES} or more issues, too many to read in full. MantisBT cannot list the issues of a version, so they were not synced.`
        );
      }
      page += 1;
    }
    if (page > 1) {
      await readPage(1);
    }

    const members = new Map<number, IssueData[]>();
    for (const { issue, versions } of versioned.values()) {
      for (const versionId of versions) {
        const list = members.get(versionId);
        if (list) list.push(issue);
        else members.set(versionId, [issue]);
      }
    }
    return members;
  }

  async getProjects(): Promise<
    Array<{ id: string; key: string; name: string }>
  > {
    const resp = await this.makeRequest<{ projects?: MantisProject[] }>(
      `${this.apiBase}/projects`
    );
    return (resp.projects ?? []).map((p) => ({
      id: String(p.id),
      // Mantis has no project slug/key; use the numeric id as the stable key.
      key: String(p.id),
      name: p.name,
    }));
  }

  async getIssueTypes(
    projectId: string
  ): Promise<Array<{ id: string; name: string }>> {
    // Mantis has no issue types; the create flow requires a category, so we
    // surface the project's categories as the selectable "types".
    const resp = await this.makeRequest<{ projects?: MantisProject[] }>(
      `${this.apiBase}/projects/${projectId}`
    );
    const categories = resp.projects?.[0]?.categories ?? [];
    return categories.map((c) => ({
      id: String(c.id),
      name: c.name ?? c.label ?? String(c.id),
    }));
  }

  private async loadProject(
    projectId: string
  ): Promise<MantisProject | undefined> {
    const resp = await this.makeRequest<{ projects?: MantisProject[] }>(
      `${this.apiBase}/projects/${projectId}`
    );
    return resp.projects?.[0];
  }

  /**
   * The project's custom fields that Mantis shows on its own report form, in
   * the shape the create dialog renders. Mantis links custom fields to
   * projects, not categories, so the selected category does not change them.
   */
  async getIssueTypeFields(
    projectKey: string,
    _issueTypeId: string
  ): Promise<any[]> {
    try {
      const project = await this.loadProject(projectKey);
      return (project?.custom_fields ?? [])
        .filter((def) => def.display_report || def.require_report)
        .map((def) => {
          const kind = fieldKind(def);
          const options = possibleValues(def, project);
          const defaultValue = def.default_value ?? "";
          const base = {
            key: String(def.id),
            name: def.name,
            required: def.require_report === true,
            hasDefaultValue: defaultValue !== "",
          };
          const allowedValues = options.map((v) => ({ id: v, name: v }));
          switch (kind) {
            case "choice":
              // A list with no values to offer falls back to a text input.
              if (options.length === 0) {
                return { ...base, schema: { type: "string" } };
              }
              return {
                ...base,
                schema: { type: "option" },
                allowedValues,
                ...(options.includes(defaultValue) ? { defaultValue } : {}),
              };
            case "multichoice": {
              if (options.length === 0) {
                return { ...base, schema: { type: "array" } };
              }
              const defaults = defaultValue
                .split("|")
                .filter((v) => options.includes(v));
              return {
                ...base,
                schema: { type: "array" },
                input: "multiselect",
                allowedValues,
                ...(defaults.length > 0 ? { defaultValue: defaults } : {}),
              };
            }
            case "number":
              return {
                ...base,
                schema: { type: "number" },
                ...(defaultValue !== "" && !Number.isNaN(Number(defaultValue))
                  ? { defaultValue: Number(defaultValue) }
                  : {}),
              };
            case "date":
              // Date defaults are expressions such as `{tomorrow}` that only
              // Mantis can evaluate, so none is offered.
              return { ...base, schema: { type: "date" }, input: "date" };
            case "textarea":
              return {
                ...base,
                schema: { type: "string" },
                input: "textarea",
                ...(defaultValue !== "" ? { defaultValue } : {}),
              };
            default:
              return {
                ...base,
                schema: { type: "string" },
                ...(defaultValue !== "" ? { defaultValue } : {}),
              };
          }
        });
    } catch (error) {
      console.error("[MantisBTAdapter] getIssueTypeFields failed:", error);
      return [];
    }
  }

  /**
   * Turn the form's `{fieldId: value}` map into Mantis's
   * `[{ field: { id }, value }]` list. Mantis takes every value as a string:
   * several choices are joined with `|` and a date is a Unix timestamp. It
   * rejects the whole issue over an entry it does not recognize, so empty
   * values and keys that are not custom fields of the project are left out.
   */
  private async buildCustomFieldValues(
    projectId: string,
    customFields: Record<string, any> | undefined
  ): Promise<MantisCustomField[]> {
    const entries = Object.entries(customFields ?? {}).filter(
      ([id, value]) =>
        /^\d+$/.test(id) &&
        value !== undefined &&
        value !== null &&
        value !== "" &&
        !(Array.isArray(value) && value.length === 0)
    );
    if (entries.length === 0) return [];

    const defs = (await this.loadProject(projectId))?.custom_fields ?? [];
    const byId = new Map(defs.map((def) => [String(def.id), def]));
    const values: MantisCustomField[] = [];

    for (const [id, raw] of entries) {
      const def = byId.get(id);
      if (!def) continue;
      let value: string | undefined;
      if (fieldKind(def) === "date") {
        value = dateToMantisTimestamp(raw);
      } else if (Array.isArray(raw)) {
        value = raw.map(String).join("|");
      } else {
        value = String(raw);
      }
      if (value === undefined) continue;
      values.push({ field: { id: def.id, name: def.name }, value });
    }
    return values;
  }

  async getCurrentUser(): Promise<{
    accountId: string;
    displayName: string;
    emailAddress?: string;
  } | null> {
    try {
      // /users/me returns the user object (some versions wrap it in `user`).
      const resp = await this.makeRequest<MantisUser & { user?: MantisUser }>(
        `${this.apiBase}/users/me`
      );
      const u = resp.user ?? resp;
      if (!u || u.id == null) return null;
      return {
        accountId: String(u.id),
        displayName: this.userDisplayName(u),
        emailAddress: u.email,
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
      const id = this.parseId(issueId);
      const text = `Linked to TestPlanIt test case: ${testCaseId}${
        metadata ? `\n\n${JSON.stringify(metadata, null, 2)}` : ""
      }`;
      await this.makeRequest(`${this.apiBase}/issues/${id}/notes`, {
        method: "POST",
        body: JSON.stringify({ text }),
      });
    } catch (error) {
      console.warn("[MantisBTAdapter] linkToTestCase failed:", error);
    }
  }

  async syncIssue(issueId: string): Promise<IssueData> {
    return this.getIssue(issueId);
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private parseId(issueId: string): string {
    return issueId.replace(/^#/, "").trim();
  }

  /**
   * Build a Mantis object reference from a string value: a numeric value
   * becomes `{ id }`, anything else becomes `{ name }`. Returns undefined for
   * empty input.
   */
  private refFromValue(
    value: string | undefined
  ): { id: number } | { name: string } | undefined {
    if (value === undefined || value === null || value === "") return undefined;
    const num = Number(value);
    return value.trim() !== "" && !Number.isNaN(num)
      ? { id: num }
      : { name: String(value) };
  }

  private userDisplayName(u?: MantisUser): string {
    if (!u) return "Unknown";
    return u.real_name || u.name || String(u.id);
  }

  private mapIssue(issue: MantisIssue): IssueData {
    const customFields =
      Array.isArray(issue.custom_fields) && issue.custom_fields.length > 0
        ? Object.fromEntries(
            issue.custom_fields
              .filter((cf) => cf.field?.name)
              .map((cf) => [cf.field.name, cf.value])
          )
        : undefined;

    return {
      id: String(issue.id),
      key: `#${issue.id}`,
      title: issue.summary ?? "",
      description: issue.description ?? undefined,
      status: issue.status?.name ?? issue.status?.label ?? "",
      priority: issue.priority?.name ?? issue.priority?.label,
      // Mantis has no issue types; surface the category as the nearest analog.
      issueType: issue.category
        ? {
            id: String(issue.category.id),
            name: issue.category.name ?? issue.category.label ?? "",
          }
        : undefined,
      assignee: issue.handler
        ? {
            id: String(issue.handler.id),
            name: this.userDisplayName(issue.handler),
          }
        : undefined,
      reporter: issue.reporter
        ? {
            id: String(issue.reporter.id),
            name: this.userDisplayName(issue.reporter),
          }
        : undefined,
      // Mantis tags are the nearest equivalent to labels.
      labels: (issue.tags ?? []).map((t) => t.name),
      customFields,
      project:
        issue.project?.id != null
          ? { id: String(issue.project.id), key: String(issue.project.id) }
          : undefined,
      createdAt: issue.created_at ? new Date(issue.created_at) : new Date(),
      updatedAt: issue.updated_at ? new Date(issue.updated_at) : new Date(),
      url: `${this.baseUrl}/view.php?id=${issue.id}`,
    };
  }
}
