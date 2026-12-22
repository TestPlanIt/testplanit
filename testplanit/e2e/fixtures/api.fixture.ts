import { randomBytes } from "node:crypto";

import { APIRequestContext, APIResponse } from "@playwright/test";

/**
 * The CASES-scope workflow names seeded by db/seed.ts. State-lookup helpers
 * filter to this set so a parallel test that creates its own workflow can't
 * pollute the project-assigned pool and hand back a non-seeded workflow with
 * an unexpected `order`. Mirrors the order/list in seed.ts; if seed adds or
 * renames a CASES workflow, update this constant too.
 */
const SEEDED_CASES_WORKFLOW_NAMES = [
  "Draft",
  "Under Review",
  "Rejected",
  "Active",
  "Done",
  "Archived",
] as const;

/**
 * Name of the seeded default template (db/seed.ts upsert key). Lookups
 * filter to this exact name rather than the `isDefault` flag because parallel
 * tests can — and do — create their own templates with `isDefault: true`,
 * which either races our findFirst or (in some surfaces) flips the seeded
 * row's flag off via single-default cascade.
 */
const SEEDED_DEFAULT_TEMPLATE_NAME = "Default Template";

/**
 * The ids of every resource an ApiHelper has created, kept separate from the
 * helper so the ids can outlive any single helper instance. The `api` fixture
 * shares ONE store per spec file per worker (via the `workerCleanup` fixture
 * in ./index.ts): every helper instantiated for that file — beforeAll hooks
 * and tests alike — pushes into the same store, and the store is flushed only
 * when the worker moves on to the next spec file. That gives file-scoped
 * resource lifetime: a project created in a beforeAll hook or in an early
 * test of a serial describe survives every test in the file, then is
 * reliably deleted.
 */
export interface TrackedResources {
  projectIds: number[];
  folderIds: number[];
  caseIds: number[];
  tagIds: number[];
  issueIds: number[];
  testRunIds: number[];
  testRunCaseIds: number[];
  caseFieldIds: number[];
  resultFieldIds: number[];
  templateIds: number[];
  fieldOptionIds: number[];
  shareLinkIds: string[];
  configurationIds: number[];
  llmIntegrationIds: number[];
  projectLlmIntegrationIds: string[];
  issueIntegrationIds: number[];
  codeRepositoryIds: number[];
  codeRepositoryConfigIds: number[];
  codePinIds: number[];
}

export function createTrackedResources(): TrackedResources {
  return {
    projectIds: [],
    folderIds: [],
    caseIds: [],
    tagIds: [],
    issueIds: [],
    testRunIds: [],
    testRunCaseIds: [],
    caseFieldIds: [],
    resultFieldIds: [],
    templateIds: [],
    fieldOptionIds: [],
    shareLinkIds: [],
    configurationIds: [],
    llmIntegrationIds: [],
    projectLlmIntegrationIds: [],
    issueIntegrationIds: [],
    codeRepositoryIds: [],
    codeRepositoryConfigIds: [],
    codePinIds: [],
  };
}

/** A ProjectCodeRepositoryConfig row as the model API returns it. */
export interface ImpactConfigRow {
  id: number;
  projectId: number;
  repositoryId: number;
  purpose: "QUICKSCRIPT" | "IMPACT";
  branch: string | null;
  cacheEnabled: boolean;
  pathPatterns: Array<{ path: string; pattern: string }>;
}

export type CodePinKind = "FILE" | "RANGE" | "SYMBOL" | "GLOB";

/** A RepositoryCaseCodePin row as the model API returns it. */
export interface CodePinRow {
  id: number;
  caseId: number;
  configId: number;
  kind: CodePinKind;
  filePath: string;
  startLine: number | null;
  endLine: number | null;
  symbol: string | null;
  anchorSha: string | null;
  source: "MANUAL" | "AI" | "ANNOTATION" | "MAPFILE";
  note: string | null;
  createdById: string;
  createdAt: string;
}

/**
 * API Helper for creating and cleaning up test data via the TestPlanIt API.
 * Uses ZenStack auto-generated API endpoints.
 */
export class ApiHelper {
  private request: APIRequestContext;
  // Admin-session context for admin-only setup calls. The `request` above
  // follows the test's own storageState, which auth specs set to signed-out.
  private adminRequest: APIRequestContext;
  private baseURL: string;
  private tracked: TrackedResources;
  private cachedTemplateIds: Map<number, number> = new Map(); // projectId -> templateId
  private cachedStateIds: Map<number, number> = new Map(); // projectId -> stateId
  private cachedRepositoryIds: Map<number, number> = new Map(); // projectId -> repositoryId
  private cachedStatusIds: Map<string, number> = new Map();

  constructor(
    request: APIRequestContext,
    baseURL: string,
    tracked: TrackedResources = createTrackedResources(),
    adminRequest: APIRequestContext = request
  ) {
    this.request = request;
    this.adminRequest = adminRequest;
    this.baseURL = baseURL;
    this.tracked = tracked;
  }

  /**
   * GET with a retry on a reset keep-alive socket. Under parallel load the
   * server occasionally closes an idle connection just as the client reuses
   * it (ECONNRESET); the request never reached a handler, so repeating an
   * idempotent GET is safe.
   */
  private async get(
    url: string,
    options?: Parameters<APIRequestContext["get"]>[1],
    request: APIRequestContext = this.request
  ): Promise<APIResponse> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await request.get(url, options);
      } catch (error: any) {
        if (attempt < 2 && String(error?.message).includes("ECONNRESET")) {
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
          continue;
        }
        throw error;
      }
    }
  }

  /**
   * Remove resources from the auto-cleanup tracking lists. Auto-cleanup is
   * file-scoped (the shared TrackedResources store flushes only after the
   * worker leaves the spec file), so this is only needed when a resource
   * must outlive the FILE — e.g. data another spec depends on. The caller
   * then owns deleting it.
   */
  untrackProject(projectId: number): void {
    const idx = this.tracked.projectIds.indexOf(projectId);
    if (idx >= 0) this.tracked.projectIds.splice(idx, 1);
  }

  untrackCase(caseId: number): void {
    const idx = this.tracked.caseIds.indexOf(caseId);
    if (idx >= 0) this.tracked.caseIds.splice(idx, 1);
  }

  untrackFolder(folderId: number): void {
    const idx = this.tracked.folderIds.indexOf(folderId);
    if (idx >= 0) this.tracked.folderIds.splice(idx, 1);
  }

  untrackTag(tagId: number): void {
    const idx = this.tracked.tagIds.indexOf(tagId);
    if (idx >= 0) this.tracked.tagIds.splice(idx, 1);
  }

  /**
   * Get an available template ID for the project
   * Templates have a many-to-many relationship with projects via TemplateProjectAssignment
   */
  async getTemplateId(projectId: number): Promise<number> {
    // Check cache for this specific project
    if (this.cachedTemplateIds.has(projectId)) {
      return this.cachedTemplateIds.get(projectId)!;
    }

    // Match the seeded "Default Template" by its exact name (the upsert key in
    // db/seed.ts). It's the only template with the Steps caseField +
    // standard four fields the case-page renders. Parallel tests that create
    // their own templates with isDefault: true would otherwise race this
    // lookup, handing back a fields-less template that has no Configure
    // Parameters button.
    const response = await this.get(
      `${this.baseURL}/api/model/templates/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: {
              isDeleted: false,
              templateName: SEEDED_DEFAULT_TEMPLATE_NAME,
              projects: {
                some: { projectId },
              },
            },
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch templates");
    }

    const result = await response.json();
    if (!result.data) {
      throw new Error(
        `Seeded "${SEEDED_DEFAULT_TEMPLATE_NAME}" not assigned to project ${projectId} — was createProject called first?`
      );
    }

    const templateId = result.data.id;
    this.cachedTemplateIds.set(projectId, templateId);
    return templateId;
  }

  /**
   * Get an available workflow ID for the project (used as stateId in RepositoryCases)
   * Workflows have a many-to-many relationship with projects via ProjectWorkflowAssignment
   */
  async getStateId(projectId: number): Promise<number> {
    // Check cache for this specific project
    if (this.cachedStateIds.has(projectId)) {
      return this.cachedStateIds.get(projectId)!;
    }

    // Restrict to the seeded CASES workflows (see SEEDED_CASES_WORKFLOW_NAMES
    // below) so a parallel test that creates its own workflow can't slip in
    // ahead of "Draft" and hand back a state with a non-matching `order`.
    const response = await this.get(
      `${this.baseURL}/api/model/workflows/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: {
              isDeleted: false,
              scope: "CASES",
              name: { in: SEEDED_CASES_WORKFLOW_NAMES },
              projects: {
                some: { projectId },
              },
            },
            orderBy: { order: "asc" },
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch workflows");
    }

    const result = await response.json();
    if (!result.data) {
      throw new Error("No workflows found for project. Run seed first.");
    }

    const stateId = result.data.id;
    this.cachedStateIds.set(projectId, stateId);
    return stateId;
  }

  /**
   * Get multiple workflow IDs for the project (used for creating test cases with different states)
   */
  async getStateIds(projectId: number, count: number = 2): Promise<number[]> {
    const response = await this.get(
      `${this.baseURL}/api/model/workflows/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: {
              isDeleted: false,
              scope: "CASES",
              name: { in: SEEDED_CASES_WORKFLOW_NAMES },
              projects: {
                some: { projectId },
              },
            },
            orderBy: { order: "asc" },
            take: count,
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch workflows");
    }

    const result = await response.json();
    if (result.data.length === 0) {
      throw new Error("No workflows found for project. Run seed first.");
    }

    return result.data.map((w: { id: number }) => w.id);
  }

  /**
   * Create a test case with a specific state via API
   */
  async createTestCaseWithState(
    projectId: number,
    folderId: number,
    name: string,
    stateId: number
  ): Promise<number> {
    const [repositoryId, templateId] = await Promise.all([
      this.getRepositoryId(projectId),
      this.getTemplateId(projectId),
    ]);

    const response = await this.request.post(
      `${this.baseURL}/api/model/repositoryCases/create`,
      {
        data: {
          data: {
            name,
            order: 0,
            automated: false,
            isArchived: false,
            isDeleted: false,
            currentVersion: 1,
            source: "MANUAL",
            project: { connect: { id: projectId } },
            repository: { connect: { id: repositoryId } },
            folder: { connect: { id: folderId } },
            template: { connect: { id: templateId } },
            state: { connect: { id: stateId } },
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create test case: ${error}`);
    }

    const result = await response.json();
    const caseId = result.data.id;
    this.tracked.caseIds.push(caseId);
    return caseId;
  }

  /**
   * Get root folder ID for a project
   */
  async getRootFolderId(projectId: number): Promise<number> {
    const folders = await this.getFolders(projectId);
    const rootFolder = folders.find((f) => f.parentId === null);
    if (!rootFolder) {
      throw new Error("No root folder found for project");
    }
    return rootFolder.id;
  }

  /**
   * Get the repository ID for a project
   */
  async getRepositoryId(projectId: number): Promise<number> {
    // Check cache for this specific project
    if (this.cachedRepositoryIds.has(projectId)) {
      return this.cachedRepositoryIds.get(projectId)!;
    }

    const response = await this.get(
      `${this.baseURL}/api/model/repositories/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: { projectId },
            take: 1,
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch repositories");
    }

    const result = await response.json();
    if (result.data.length === 0) {
      throw new Error(
        "No repositories found in test database. Run seed first."
      );
    }

    const repositoryId = result.data[0].id;
    this.cachedRepositoryIds.set(projectId, repositoryId);
    return repositoryId;
  }

  /**
   * Create a folder via API
   * Uses ZenStack's relation connect syntax
   */
  async createFolder(
    projectId: number,
    name: string,
    parentId?: number
  ): Promise<number> {
    const repositoryId = await this.getRepositoryId(projectId);

    const data: Record<string, unknown> = {
      name,
      order: 0,
      isDeleted: false,
      docs: JSON.stringify({
        type: "doc",
        content: [{ type: "paragraph" }],
      }),
      // Use connect for relations (ZenStack requirement)
      project: { connect: { id: projectId } },
      repository: { connect: { id: repositoryId } },
    };

    // Only add parent connection if provided
    if (parentId) {
      data.parent = { connect: { id: parentId } };
    }

    const response = await this.request.post(
      `${this.baseURL}/api/model/repositoryFolders/create`,
      {
        data: { data },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create folder: ${error}`);
    }

    const result = await response.json();
    const folderId = result.data.id;
    this.tracked.folderIds.push(folderId);
    return folderId;
  }

  /**
   * Create a test case via API
   * Uses ZenStack's relation connect syntax
   * Also creates the initial version 1 record (matching UI behavior)
   * @param creator - Author of the case; defaults to the signed-in user
   */
  async createTestCase(
    projectId: number,
    folderId: number,
    name: string,
    templateIdOverride?: number,
    creator?: { id: string; name: string }
  ): Promise<number> {
    const [repositoryId, templateId, stateId] = await Promise.all([
      this.getRepositoryId(projectId),
      templateIdOverride
        ? Promise.resolve(templateIdOverride)
        : this.getTemplateId(projectId),
      this.getStateId(projectId),
    ]);

    // Get additional info needed for version record
    const [folderInfo, templateInfo, stateInfo, projectInfo, userInfo] =
      await Promise.all([
        this.getFolderInfo(folderId),
        this.getTemplateInfo(templateId),
        this.getWorkflowInfo(stateId),
        this.getProjectInfo(projectId),
        creator ? Promise.resolve(creator) : this.getCurrentUserInfo(),
      ]);

    const response = await this.request.post(
      `${this.baseURL}/api/model/repositoryCases/create`,
      {
        data: {
          data: {
            name,
            order: 0,
            automated: false,
            isArchived: false,
            isDeleted: false,
            currentVersion: 1,
            source: "MANUAL",
            // Use connect for relations (ZenStack requirement)
            project: { connect: { id: projectId } },
            repository: { connect: { id: repositoryId } },
            folder: { connect: { id: folderId } },
            template: { connect: { id: templateId } },
            state: { connect: { id: stateId } },
            creator: { connect: { id: userInfo.id } },
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create test case: ${error}`);
    }

    const result = await response.json();
    const caseId = result.data.id;
    this.tracked.caseIds.push(caseId);

    // Create version 1 record (matching UI behavior)
    const versionResponse = await this.request.post(
      `${this.baseURL}/api/model/repositoryCaseVersions/create`,
      {
        data: {
          data: {
            repositoryCase: { connect: { id: caseId } },
            project: { connect: { id: projectId } },
            staticProjectName: projectInfo.name,
            staticProjectId: projectId,
            repositoryId: repositoryId,
            folderId: folderId,
            folderName: folderInfo.name,
            templateId: templateId,
            templateName: templateInfo.name,
            name: name,
            stateId: stateId,
            stateName: stateInfo.name,
            estimate: 0,
            creatorId: userInfo.id,
            creatorName: userInfo.name,
            automated: false,
            isArchived: false,
            isDeleted: false,
            version: 1,
            steps: [],
            tags: [],
            issues: [],
            attachments: [],
          },
        },
      }
    );

    if (!versionResponse.ok()) {
      // Log warning but don't fail - version record is needed for version selector
      console.warn(
        `Failed to create initial version record for case ${caseId}`
      );
    }

    return caseId;
  }

  /**
   * Create multiple test cases in parallel batches for faster setup.
   * Uses concurrent requests (batch size of 5) to speed up data creation.
   * @returns Array of created case IDs
   */
  async createTestCasesBatch(
    projectId: number,
    folderId: number,
    names: string[],
    batchSize: number = 5
  ): Promise<number[]> {
    const caseIds: number[] = [];

    for (let i = 0; i < names.length; i += batchSize) {
      const batch = names.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        batch.map((name) => this.createTestCase(projectId, folderId, name))
      );
      caseIds.push(...batchResults);
    }

    return caseIds;
  }

  /**
   * Create a test case with field values via API
   */
  async createTestCaseWithFieldValues(
    projectId: number,
    folderId: number,
    name: string,
    fieldValues: Record<string, any>
  ): Promise<number> {
    // First create the test case
    const caseId = await this.createTestCase(projectId, folderId, name);

    // Then create field values for each field
    for (const [fieldIdStr, value] of Object.entries(fieldValues)) {
      const fieldId = parseInt(fieldIdStr, 10);

      const valueResponse = await this.request.post(
        `${this.baseURL}/api/model/caseFieldValues/create`,
        {
          data: {
            data: {
              testCaseId: caseId,
              fieldId: fieldId,
              value: typeof value === "string" ? value : JSON.stringify(value),
            },
          },
        }
      );

      if (!valueResponse.ok()) {
        console.warn(
          `Failed to create field value for field ${fieldId} on case ${caseId}`
        );
      }
    }

    return caseId;
  }

  /**
   * Helper: Get folder info
   */
  private async getFolderInfo(
    folderId: number
  ): Promise<{ id: number; name: string }> {
    const response = await this.get(
      `${this.baseURL}/api/model/repositoryFolders/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { id: folderId },
            select: { id: true, name: true },
          }),
        },
      }
    );
    if (!response.ok()) {
      return { id: folderId, name: "Unknown" };
    }
    const result = await response.json();
    return result.data || { id: folderId, name: "Unknown" };
  }

  /**
   * Helper: Get template info
   */
  private async getTemplateInfo(
    templateId: number
  ): Promise<{ id: number; name: string }> {
    const response = await this.get(
      `${this.baseURL}/api/model/templates/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { id: templateId },
            select: { id: true, templateName: true },
          }),
        },
      }
    );
    if (!response.ok()) {
      return { id: templateId, name: "Unknown" };
    }
    const result = await response.json();
    return {
      id: result.data?.id || templateId,
      name: result.data?.templateName || "Unknown",
    };
  }

  /**
   * Helper: Get workflow/state info
   */
  private async getWorkflowInfo(
    workflowId: number
  ): Promise<{ id: number; name: string }> {
    const response = await this.get(
      `${this.baseURL}/api/model/workflows/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { id: workflowId },
            select: { id: true, name: true },
          }),
        },
      }
    );
    if (!response.ok()) {
      return { id: workflowId, name: "Unknown" };
    }
    const result = await response.json();
    return result.data || { id: workflowId, name: "Unknown" };
  }

  /**
   * Helper: Get project info
   */
  private async getProjectInfo(
    projectId: number
  ): Promise<{ id: number; name: string }> {
    const response = await this.get(
      `${this.baseURL}/api/model/projects/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { id: projectId },
            select: { id: true, name: true },
          }),
        },
      }
    );
    if (!response.ok()) {
      return { id: projectId, name: "Unknown" };
    }
    const result = await response.json();
    return result.data || { id: projectId, name: "Unknown" };
  }

  /**
   * Helper: Get current user info
   */
  private async getCurrentUserInfo(): Promise<{ id: string; name: string }> {
    const response = await this.get(`${this.baseURL}/api/auth/session`);
    if (!response.ok()) {
      return { id: "", name: "Unknown" };
    }
    const session = await response.json();
    return {
      id: session?.user?.id || "",
      name: session?.user?.name || "Unknown",
    };
  }

  /**
   * Create a tag via API
   */
  async createTag(name: string): Promise<number> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/tags/create`,
      {
        data: {
          data: {
            name,
            isDeleted: false,
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create tag: ${error}`);
    }

    const result = await response.json();
    const tagId = result.data.id;
    this.tracked.tagIds.push(tagId);
    return tagId;
  }

  /**
   * Update a test case name via API and create a new version record
   * This properly creates a new version in the system (like the UI does)
   */
  async updateTestCaseName(caseId: number, newName: string): Promise<void> {
    // First, fetch the current test case to get all required data including tags
    const caseResponse = await this.get(
      `${this.baseURL}/api/model/repositoryCases/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { id: caseId },
            include: {
              project: { select: { id: true, name: true } },
              folder: { select: { id: true, name: true } },
              template: { select: { id: true, templateName: true } },
              state: { select: { id: true, name: true } },
              creator: { select: { id: true, name: true } },
              caseTags: {
                select: { tag: { select: { id: true, name: true } } },
              },
            },
          }),
        },
      }
    );

    if (!caseResponse.ok()) {
      const error = await caseResponse.text();
      throw new Error(`Failed to fetch test case: ${error}`);
    }

    const caseResult = await caseResponse.json();
    const testcase = caseResult.data;

    if (!testcase) {
      throw new Error(`Test case ${caseId} not found`);
    }

    const newVersion = testcase.currentVersion + 1;

    // Extract tag names for the version snapshot
    const tagNames = (testcase.caseTags || []).map(
      (ct: { tag: { name: string } }) => ct.tag.name
    );

    // Create the new version record
    const versionResponse = await this.request.post(
      `${this.baseURL}/api/model/repositoryCaseVersions/create`,
      {
        data: {
          data: {
            repositoryCase: { connect: { id: caseId } },
            project: { connect: { id: testcase.project.id } },
            staticProjectName: testcase.project.name || "",
            staticProjectId: testcase.project.id,
            repositoryId: testcase.repositoryId || 0,
            folderId: testcase.folder?.id || 0,
            folderName: testcase.folder?.name || "Unknown",
            templateId: testcase.template?.id || 0,
            templateName: testcase.template?.templateName || "Unknown",
            name: newName,
            stateId: testcase.state?.id || 0,
            stateName: testcase.state?.name || "Unknown",
            estimate: testcase.estimate || 0,
            creatorId: testcase.creatorId,
            creatorName: testcase.creator?.name || "Unknown",
            automated: testcase.automated || false,
            isArchived: false,
            isDeleted: false,
            version: newVersion,
            steps: [],
            tags: tagNames,
            issues: [],
            attachments: [],
          },
        },
      }
    );

    if (!versionResponse.ok()) {
      const error = await versionResponse.text();
      throw new Error(`Failed to create version record: ${error}`);
    }

    // Update the test case with the new name and increment currentVersion
    const updateResponse = await this.request.patch(
      `${this.baseURL}/api/model/repositoryCases/update`,
      {
        data: {
          where: { id: caseId },
          data: {
            name: newName,
            currentVersion: newVersion,
          },
        },
      }
    );

    if (!updateResponse.ok()) {
      const error = await updateResponse.text();
      throw new Error(`Failed to update test case: ${error}`);
    }
  }

  /**
   * Add a tag to a test case via API
   */
  async addTagToTestCase(caseId: number, tagId: number): Promise<void> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/repositoryCaseTag/create`,
      {
        data: {
          data: { caseId, tagId },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to add tag to test case: ${error}`);
    }
  }

  async addTagToSession(sessionId: number, tagId: number): Promise<void> {
    const response = await this.request.patch(
      `${this.baseURL}/api/model/sessions/update`,
      {
        data: {
          where: { id: sessionId },
          data: {
            tags: {
              connect: [{ id: tagId }],
            },
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to add tag to session: ${error}`);
    }
  }

  async addTagToTestRun(testRunId: number, tagId: number): Promise<void> {
    const response = await this.request.patch(
      `${this.baseURL}/api/model/testRuns/update`,
      {
        data: {
          where: { id: testRunId },
          data: {
            tags: {
              connect: [{ id: tagId }],
            },
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to add tag to test run: ${error}`);
    }
  }

  /**
   * Delete a tag via API (soft delete)
   * Waits for completion to ensure the tag is deleted before continuing
   */
  async deleteTag(tagId: number): Promise<void> {
    // Tolerant like every other delete helper: this also runs from the
    // deferred workerCleanup flush during an UNRELATED test's fixture setup,
    // where a tag already removed by its own test (404) must not throw.
    await this.request
      .patch(`${this.baseURL}/api/model/tags/update`, {
        data: {
          where: { id: tagId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Create an issue via API
   * Issues can be linked to test cases, test runs, sessions, etc.
   */
  async createIssue(
    projectId: number,
    name: string,
    title: string
  ): Promise<number> {
    const userId = await this.getCurrentUserId();

    const response = await this.request.post(
      `${this.baseURL}/api/model/issue/create`,
      {
        data: {
          data: {
            name,
            title,
            isDeleted: false,
            project: { connect: { id: projectId } },
            createdBy: { connect: { id: userId } },
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create issue: ${error}`);
    }

    const result = await response.json();
    const issueId = result.data.id;
    this.tracked.issueIds.push(issueId);
    return issueId;
  }

  /**
   * Create a locally-owned requirement — an Issue flagged `isRequirement` —
   * via the model API (the admin policy allows setting the flag directly).
   * Tracked with the issues for cleanup.
   */
  async createRequirement(
    projectId: number,
    name: string,
    title: string,
    options: { parentId?: number; description?: string } = {}
  ): Promise<number> {
    const userId = await this.getCurrentUserId();

    const response = await this.request.post(
      `${this.baseURL}/api/model/issue/create`,
      {
        data: {
          data: {
            name,
            title,
            isRequirement: true,
            isDeleted: false,
            ...(options.description
              ? { description: options.description }
              : {}),
            project: { connect: { id: projectId } },
            createdBy: { connect: { id: userId } },
            ...(options.parentId
              ? { parent: { connect: { id: options.parentId } } }
              : {}),
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create requirement: ${error}`);
    }

    const result = await response.json();
    const issueId = result.data.id;
    this.tracked.issueIds.push(issueId);
    return issueId;
  }

  /**
   * Fabricate a tracker-synced issue without a live tracker: an Issue row
   * connected to an integration with an external key and URL, so the UI
   * treats it as synced (and, when flagged, as a locked requirement).
   */
  async createSyncedIssue(
    projectId: number,
    integrationId: number,
    options: {
      name: string;
      title?: string;
      isRequirement?: boolean;
      externalKey?: string;
      externalUrl?: string;
      issueTypeName?: string;
    }
  ): Promise<number> {
    const userId = await this.getCurrentUserId();
    const externalKey = options.externalKey ?? options.name;
    const response = await this.request.post(
      `${this.baseURL}/api/model/issue/create`,
      {
        data: {
          data: {
            name: options.name,
            title: options.title ?? options.name,
            isRequirement: options.isRequirement ?? false,
            isDeleted: false,
            externalId: `e2e-${externalKey}-${Date.now()}`,
            externalKey,
            externalUrl:
              options.externalUrl ??
              `https://example.atlassian.net/browse/${externalKey}`,
            issueTypeName: options.issueTypeName ?? "Story",
            project: { connect: { id: projectId } },
            createdBy: { connect: { id: userId } },
            integration: { connect: { id: integrationId } },
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create synced issue: ${error}`);
    }

    const result = await response.json();
    const issueId = result.data.id;
    this.tracked.issueIds.push(issueId);
    return issueId;
  }

  /**
   * Link an issue to a test case via API
   * Uses the many-to-many relationship between Issues and RepositoryCases
   */
  async linkIssueToTestCase(issueId: number, caseId: number): Promise<void> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/repositoryCaseIssue/create`,
      {
        data: {
          data: { caseId, issueId },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to link issue to test case: ${error}`);
    }
  }

  /**
   * Delete an issue via API (soft delete)
   * Silently ignores failures - item may already be deleted by the test
   */
  async deleteIssue(issueId: number): Promise<void> {
    await this.request
      .patch(`${this.baseURL}/api/model/issue/update`, {
        data: {
          where: { id: issueId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Delete a folder via API (soft delete)
   * Silently ignores failures - item may already be deleted by the test
   */
  async deleteFolder(folderId: number): Promise<void> {
    // Awaited so the delete actually lands before the fixture's request
    // context disposes; errors are still swallowed - the item may already
    // have been deleted by the test itself
    await this.request
      .patch(`${this.baseURL}/api/model/repositoryFolders/update`, {
        data: {
          where: { id: folderId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Delete a test case via API (soft delete)
   * Silently ignores failures - item may already be deleted by the test
   */
  async deleteTestCase(caseId: number): Promise<void> {
    // Awaited so the delete actually lands before the fixture's request
    // context disposes; errors are still swallowed - the item may already
    // have been deleted by the test itself
    await this.request
      .patch(`${this.baseURL}/api/model/repositoryCases/update`, {
        data: {
          where: { id: caseId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Delete a project via API (soft delete)
   * Silently ignores failures - item may already be deleted by the test
   */
  async deleteProject(projectId: number): Promise<void> {
    // Awaited so the delete actually lands before the fixture's request
    // context disposes; errors are still swallowed - the item may already
    // have been deleted by the test itself
    await this.request
      .patch(`${this.baseURL}/api/model/projects/update`, {
        data: {
          where: { id: projectId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Get the current authenticated user ID
   */
  async getCurrentUserId(): Promise<string> {
    // Retry on transient connection errors (ECONNRESET)
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await this.request.get(
          `${this.baseURL}/api/auth/session`
        );

        if (!response.ok()) {
          throw new Error("Failed to get current user session");
        }

        const session = await response.json();
        if (!session?.user?.id) {
          throw new Error("No authenticated user found in session");
        }

        return session.user.id;
      } catch (error: any) {
        if (attempt < 2 && error.message?.includes("ECONNRESET")) {
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
        throw error;
      }
    }
    throw new Error("Failed to get current user session after retries");
  }

  /**
   * Create a project via API
   * Follows the same pattern as setup-db.ts:
   * - Creates project with createdBy
   * - Creates repository
   * - Assigns default template
   * - Assigns all workflows
   * - Adds user as project member
   */
  async createProject(name: string): Promise<number> {
    // Get current user ID to set as creator
    const userId = await this.getCurrentUserId();

    // Get the seeded Default Template (required for test cases). Match by
    // the seeded name rather than isDefault: true — parallel tests that
    // create their own templates as default would otherwise win this lookup
    // (and ship a fields-less template to every fresh project).
    const templateResponse = await this.get(
      `${this.baseURL}/api/model/templates/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: {
              templateName: SEEDED_DEFAULT_TEMPLATE_NAME,
              isDeleted: false,
            },
          }),
        },
      }
    );

    let defaultTemplateId: number | null = null;
    if (templateResponse.ok()) {
      const templateResult = await templateResponse.json();
      defaultTemplateId = templateResult.data?.id || null;
    }

    // Create the project with explicit createdBy field (matching setup-db.ts pattern)
    const response = await this.request.post(
      `${this.baseURL}/api/model/projects/create`,
      {
        data: {
          data: {
            name,
            isDeleted: false,
            createdBy: userId, // Explicitly set the creator (scalar field)
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create project: ${error}`);
    }

    const result = await response.json();
    const projectId = result.data.id;
    this.tracked.projectIds.push(projectId);

    // Create repository for the project (required for many operations)
    const repoResponse = await this.request.post(
      `${this.baseURL}/api/model/repositories/create`,
      {
        data: {
          data: {
            project: { connect: { id: projectId } },
          },
        },
      }
    );

    let repositoryId: number | null = null;
    if (!repoResponse.ok()) {
      // Repository creation is not critical, log but don't fail
      console.warn(`Failed to create repository for project ${projectId}`);
    } else {
      const repoResult = await repoResponse.json();
      repositoryId = repoResult.data?.id || null;
    }

    // Create root folder for the project (required for test cases)
    if (repositoryId) {
      const folderResponse = await this.request.post(
        `${this.baseURL}/api/model/repositoryFolders/create`,
        {
          data: {
            data: {
              name: "Root Folder",
              order: 0,
              isDeleted: false,
              docs: JSON.stringify({
                type: "doc",
                content: [{ type: "paragraph" }],
              }),
              project: { connect: { id: projectId } },
              repository: { connect: { id: repositoryId } },
              creator: { connect: { id: userId } },
            },
          },
        }
      );

      if (!folderResponse.ok()) {
        console.warn(`Failed to create root folder for project ${projectId}`);
      }
    }

    // Assign default template to project (matching setup-db.ts)
    if (defaultTemplateId) {
      const templateAssignResponse = await this.request.post(
        `${this.baseURL}/api/model/templateProjectAssignment/create`,
        {
          data: {
            data: {
              templateId: defaultTemplateId,
              projectId: projectId,
            },
          },
        }
      );
      // Template assignment is CRITICAL - test cases cannot be created without it
      if (!templateAssignResponse.ok()) {
        const error = await templateAssignResponse.text();
        throw new Error(
          `Failed to assign template to project ${projectId}: ${error}`
        );
      }
    } else {
      // No default template - this is CRITICAL since test cases cannot be created
      throw new Error(
        `No default template found for project ${projectId}. Test cases cannot be created without templates. Run seed first.`
      );
    }

    // Assign workflows to project. Exclude any workflow whose name starts
    // with the "E2E-" prefix used by review-helper-created gated workflows
    // — those are owned by another in-flight test and must not be adopted
    // here, otherwise unrelated specs (add-case, sessions, api/steps) end
    // up with extra workflows assigned to their project and either pick
    // the wrong default state or fail downstream invariants.
    const workflowsResponse = await this.get(
      `${this.baseURL}/api/model/workflows/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: {
              isDeleted: false,
              isEnabled: true,
              NOT: { name: { startsWith: "E2E-" } },
            },
          }),
        },
      }
    );

    if (workflowsResponse.ok()) {
      const workflowsResult = await workflowsResponse.json();
      const workflows = workflowsResult.data || [];

      if (workflows.length > 0) {
        const workflowAssignments = workflows.map((w: { id: number }) => ({
          workflowId: w.id,
          projectId: projectId,
        }));

        const workflowAssignResponse = await this.request.post(
          `${this.baseURL}/api/model/projectWorkflowAssignment/createMany`,
          {
            data: {
              data: workflowAssignments,
            },
          }
        );
        // Workflow assignment failure is not critical for documentation tests
        if (!workflowAssignResponse.ok()) {
          console.warn(`Failed to assign workflows to project ${projectId}`);
        }
      }
    }

    // Assign all statuses to project (required for test runs, sessions, etc.)
    const statusesResponse = await this.get(
      `${this.baseURL}/api/model/status/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: { isDeleted: false, isEnabled: true },
          }),
        },
      }
    );

    if (statusesResponse.ok()) {
      const statusesResult = await statusesResponse.json();
      const statuses = statusesResult.data || [];

      if (statuses.length > 0) {
        const statusAssignments = statuses.map((s: { id: number }) => ({
          statusId: s.id,
          projectId: projectId,
        }));

        const statusAssignResponse = await this.request.post(
          `${this.baseURL}/api/model/projectStatusAssignment/createMany`,
          {
            data: {
              data: statusAssignments,
            },
          }
        );

        if (!statusAssignResponse.ok()) {
          console.warn(`Failed to assign statuses to project ${projectId}`);
        }
      }
    }

    // Assign all milestone types to project (required for milestones)
    const milestoneTypesResponse = await this.get(
      `${this.baseURL}/api/model/milestoneTypes/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: { isDeleted: false },
          }),
        },
      }
    );

    if (milestoneTypesResponse.ok()) {
      const milestoneTypesResult = await milestoneTypesResponse.json();
      const milestoneTypes = milestoneTypesResult.data || [];

      if (milestoneTypes.length > 0) {
        const milestoneTypeAssignments = milestoneTypes.map(
          (mt: { id: number }) => ({
            milestoneTypeId: mt.id,
            projectId: projectId,
          })
        );

        const milestoneTypeAssignResponse = await this.request.post(
          `${this.baseURL}/api/model/milestoneTypesAssignment/createMany`,
          {
            data: {
              data: milestoneTypeAssignments,
            },
          }
        );

        if (!milestoneTypeAssignResponse.ok()) {
          console.warn(
            `Failed to assign milestone types to project ${projectId}`
          );
        }
      }
    }

    // Add user as project member (matching setup-db.ts - critical for access)
    const assignmentResponse = await this.request.post(
      `${this.baseURL}/api/model/projectAssignment/create`,
      {
        data: {
          data: {
            userId: userId,
            projectId: projectId,
          },
        },
      }
    );

    if (!assignmentResponse.ok()) {
      // Project assignment is critical - user won't be able to access the project
      console.warn(
        `Failed to assign user to project ${projectId} - access may be limited`
      );
    }

    return projectId;
  }

  /**
   * Get projects list
   */
  async getProjects(): Promise<Array<{ id: number; name: string }>> {
    const response = await this.get(
      `${this.baseURL}/api/model/projects/findMany`,
      {
        params: { q: JSON.stringify({}) },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch projects");
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Get folders for a project
   */
  async getFolders(
    projectId: number
  ): Promise<Array<{ id: number; name: string; parentId: number | null }>> {
    const response = await this.get(
      `${this.baseURL}/api/model/repositoryFolders/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: { projectId, isDeleted: false },
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch folders");
    }

    const result = await response.json();
    return result.data;
  }

  // ============================================
  // Test Run Methods
  // ============================================

  /**
   * Get an available status ID for test runs
   * Statuses are used for TestRunCases and TestRunResults
   * @param statusType - Optional filter: 'passed', 'failed', 'blocked', or 'any' (default)
   */
  async getStatusId(
    statusType: "passed" | "failed" | "blocked" | "any" = "any"
  ): Promise<number> {
    const cacheKey = statusType;
    if (this.cachedStatusIds.has(cacheKey)) {
      return this.cachedStatusIds.get(cacheKey)!;
    }

    const whereClause: Record<string, unknown> = {
      isDeleted: false,
      isEnabled: true,
    };

    // Filter by status type if specified
    if (statusType === "passed") {
      whereClause.isSuccess = true;
    } else if (statusType === "failed") {
      whereClause.isFailure = true;
    } else if (statusType === "blocked") {
      // Status has no isBlocked column — the blocked state is seeded with
      // systemName "blocked" (isSuccess/isFailure/isCompleted all false).
      whereClause.systemName = "blocked";
    }

    // The model API's per-request auth lookup can transiently fail under
    // parallel E2E load (ZenStack user-fetch deadlock → policy denial), so
    // retry a few times and surface the real HTTP status if it ultimately fails.
    const fetchStatuses = () =>
      this.get(`${this.baseURL}/api/model/status/findMany`, {
        params: { q: JSON.stringify({ where: whereClause, take: 1 }) },
      });
    let response = await fetchStatuses();
    for (let attempt = 0; attempt < 3 && !response.ok(); attempt++) {
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      response = await fetchStatuses();
    }

    if (!response.ok()) {
      const body = await response.text().catch(() => "");
      throw new Error(
        `Failed to fetch statuses (HTTP ${response.status()}): ${body.slice(0, 300)}`
      );
    }

    const result = await response.json();
    if (result.data.length === 0) {
      throw new Error(`No ${statusType} status found. Run seed first.`);
    }

    const statusId = result.data[0].id;
    this.cachedStatusIds.set(cacheKey, statusId);
    return statusId;
  }

  /**
   * Get multiple status IDs for test runs
   * Useful for testing different status scenarios
   */
  async getStatusIds(count: number = 3): Promise<number[]> {
    const response = await this.get(
      `${this.baseURL}/api/model/status/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: {
              isDeleted: false,
              isEnabled: true,
            },
            take: count,
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch statuses");
    }

    const result = await response.json();
    if (result.data.length === 0) {
      throw new Error("No statuses found. Run seed first.");
    }

    return result.data.map((s: { id: number }) => s.id);
  }

  /**
   * Create a configuration via API
   */
  async createConfiguration(name: string, projectId?: number): Promise<number> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/configurations/create`,
      {
        data: {
          data: {
            name,
            isEnabled: true,
            isDeleted: false,
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create configuration: ${error}`);
    }

    const result = await response.json();
    const configId = result.data.id;
    this.tracked.configurationIds.push(configId);

    // Configurations are project-scoped: assign to the project so it shows up
    // in that project's run/session/matrix pickers.
    if (projectId !== undefined) {
      await this.assignConfigurationToProject(configId, projectId);
    }

    return configId;
  }

  /**
   * Assign a configuration to a project so it appears in that project's
   * configuration pickers. Idempotent at the API level (the join row has a
   * composite primary key).
   */
  async assignConfigurationToProject(
    configurationId: number,
    projectId: number
  ): Promise<void> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/projectConfigurationAssignment/create`,
      {
        data: {
          data: { configurationId, projectId },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(
        `Failed to assign configuration ${configurationId} to project ${projectId}: ${error}`
      );
    }
  }

  /**
   * Delete a configuration via API (soft delete)
   */
  private async deleteConfiguration(configId: number): Promise<void> {
    try {
      await this.request.put(
        `${this.baseURL}/api/model/configurations/update`,
        {
          data: {
            where: { id: configId },
            data: { isDeleted: true },
          },
        }
      );
    } catch {
      // Ignore cleanup errors
    }
  }

  /**
   * Create a test run via API
   * Test runs contain test cases and track execution status
   */
  async createTestRun(
    projectId: number,
    name: string,
    options?: {
      stateId?: number;
      milestoneId?: number;
      configId?: number;
      configurationGroupId?: string;
      testRunType?:
        | "REGULAR"
        | "HYBRID"
        | "JUNIT"
        | "TESTNG"
        | "XUNIT"
        | "NUNIT"
        | "MSTEST"
        | "MOCHA"
        | "CUCUMBER";
    }
  ): Promise<number> {
    const userId = await this.getCurrentUserId();
    const stateId = options?.stateId || (await this.getStateId(projectId));

    const data: Record<string, unknown> = {
      name,
      isCompleted: false,
      isDeleted: false,
      testRunType: options?.testRunType || "REGULAR",
      project: { connect: { id: projectId } },
      state: { connect: { id: stateId } },
      createdBy: { connect: { id: userId } },
    };

    if (options?.milestoneId) {
      data.milestone = { connect: { id: options.milestoneId } };
    }

    if (options?.configId) {
      data.configuration = { connect: { id: options.configId } };
    }

    if (options?.configurationGroupId) {
      data.configurationGroupId = options.configurationGroupId;
    }

    const response = await this.request.post(
      `${this.baseURL}/api/model/testRuns/create`,
      {
        data: { data },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create test run: ${error}`);
    }

    const result = await response.json();
    const testRunId = result.data.id;
    this.tracked.testRunIds.push(testRunId);
    return testRunId;
  }

  /**
   * Add a test case to a test run via API
   * Creates a TestRunCases entry linking the case to the run
   * @returns The TestRunCases ID (not the RepositoryCases ID)
   */
  async addTestCaseToTestRun(
    testRunId: number,
    repositoryCaseId: number,
    options?: {
      order?: number;
      statusId?: number;
      assignedToId?: string;
    }
  ): Promise<number> {
    const data: Record<string, unknown> = {
      order: options?.order ?? 0,
      isCompleted: false,
      testRun: { connect: { id: testRunId } },
      repositoryCase: { connect: { id: repositoryCaseId } },
    };

    if (options?.statusId) {
      data.status = { connect: { id: options.statusId } };
    }

    if (options?.assignedToId) {
      data.assignedTo = { connect: { id: options.assignedToId } };
    }

    const response = await this.request.post(
      `${this.baseURL}/api/model/testRunCases/create`,
      {
        data: { data },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to add test case to test run: ${error}`);
    }

    const result = await response.json();
    const testRunCaseId = result.data.id;
    this.tracked.testRunCaseIds.push(testRunCaseId);
    return testRunCaseId;
  }

  /**
   * Add multiple test cases to a test run with sequential order
   * Convenience method for bulk adding cases
   * @returns Array of TestRunCases IDs
   */
  async addTestCasesToTestRun(
    testRunId: number,
    repositoryCaseIds: number[],
    options?: {
      assignedToId?: string;
    }
  ): Promise<number[]> {
    const testRunCaseIds: number[] = [];

    for (let i = 0; i < repositoryCaseIds.length; i++) {
      const testRunCaseId = await this.addTestCaseToTestRun(
        testRunId,
        repositoryCaseIds[i],
        {
          order: i + 1,
          assignedToId: options?.assignedToId,
        }
      );
      testRunCaseIds.push(testRunCaseId);
    }

    return testRunCaseIds;
  }

  /**
   * Assign a user to a test run case
   */
  async assignTestRunCase(
    testRunCaseId: number,
    userId: string
  ): Promise<void> {
    const response = await this.request.patch(
      `${this.baseURL}/api/model/testRunCases/update`,
      {
        data: {
          where: { id: testRunCaseId },
          data: {
            assignedTo: { connect: { id: userId } },
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to assign test run case: ${error}`);
    }
  }

  /**
   * Set the status of a test run case
   */
  async setTestRunCaseStatus(
    testRunCaseId: number,
    statusId: number
  ): Promise<void> {
    const response = await this.request.patch(
      `${this.baseURL}/api/model/testRunCases/update`,
      {
        data: {
          where: { id: testRunCaseId },
          data: {
            status: { connect: { id: statusId } },
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to set test run case status: ${error}`);
    }
  }

  /**
   * Mark a test run case as completed
   */
  async completeTestRunCase(testRunCaseId: number): Promise<void> {
    const response = await this.request.patch(
      `${this.baseURL}/api/model/testRunCases/update`,
      {
        data: {
          where: { id: testRunCaseId },
          data: {
            isCompleted: true,
            completedAt: new Date().toISOString(),
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to complete test run case: ${error}`);
    }
  }

  async updateTestRun(
    testRunId: number,
    data: { isCompleted?: boolean; name?: string }
  ): Promise<void> {
    const updateData: Record<string, unknown> = { ...data };
    if (data.isCompleted) {
      updateData.completedAt = new Date().toISOString();
    }

    const response = await this.request.patch(
      `${this.baseURL}/api/model/testRuns/update`,
      {
        data: {
          where: { id: testRunId },
          data: updateData,
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to update test run: ${error}`);
    }
  }

  async completeTestRunViaStateChange(
    testRunId: number,
    projectId: number
  ): Promise<void> {
    const stateResponse = await this.get(
      `${this.baseURL}/api/model/workflows/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: {
              workflowType: "DONE",
              isDeleted: false,
              projects: { some: { projectId } },
            },
            select: { id: true },
          }),
        },
      }
    );
    if (!stateResponse.ok()) {
      throw new Error(
        `Failed to find DONE workflow: ${await stateResponse.text()}`
      );
    }
    const stateData = await stateResponse.json();
    const completedStateId: number | undefined = stateData?.data?.id;
    if (!completedStateId) {
      throw new Error(
        `No DONE workflow assigned to project ${projectId}. ` +
          `The E2E test requires the project to have at least one Workflows ` +
          `row with workflowType="DONE" assigned via ProjectWorkflowAssignment ` +
          `(db/seed.ts seeds these for every project).`
      );
    }
    const updateResponse = await this.request.patch(
      `${this.baseURL}/api/model/testRuns/update`,
      {
        data: {
          where: { id: testRunId },
          data: {
            state: { connect: { id: completedStateId } },
            isCompleted: true,
            completedAt: new Date().toISOString(),
          },
        },
      }
    );
    if (!updateResponse.ok()) {
      throw new Error(
        `Failed to complete test run: ${await updateResponse.text()}`
      );
    }
  }

  /**
   * Create a test result for a test run case
   * Test results record the outcome of executing a test case
   */
  async createTestResult(
    testRunId: number,
    testRunCaseId: number,
    statusId: number,
    options?: {
      notes?: string;
      elapsed?: number;
    }
  ): Promise<number> {
    const userId = await this.getCurrentUserId();

    const data: Record<string, unknown> = {
      executedAt: new Date().toISOString(),
      testRun: { connect: { id: testRunId } },
      testRunCase: { connect: { id: testRunCaseId } },
      status: { connect: { id: statusId } },
      executedBy: { connect: { id: userId } },
    };

    if (options?.notes) {
      data.notes = JSON.stringify({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: options.notes }],
          },
        ],
      });
    }

    if (options?.elapsed !== undefined) {
      data.elapsed = options.elapsed;
    }

    const response = await this.request.post(
      `${this.baseURL}/api/model/testRunResults/create`,
      {
        data: { data },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create test result: ${error}`);
    }

    const result = await response.json();
    return result.data.id;
  }

  /**
   * Get test run cases for a test run
   */
  async getTestRunCases(testRunId: number): Promise<
    Array<{
      id: number;
      repositoryCaseId: number;
      order: number;
      statusId: number | null;
      assignedToId: string | null;
    }>
  > {
    const response = await this.get(
      `${this.baseURL}/api/model/testRunCases/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: { testRunId },
            orderBy: { order: "asc" },
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch test run cases");
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Get the results recorded in a test run, oldest first
   */
  async getTestRunResults(testRunId: number): Promise<
    Array<{
      id: number;
      testRunCaseId: number;
      statusId: number;
      elapsed: number | null;
    }>
  > {
    const response = await this.get(
      `${this.baseURL}/api/model/testRunResults/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: { testRunId, isDeleted: false },
            orderBy: { id: "asc" },
            select: {
              id: true,
              testRunCaseId: true,
              statusId: true,
              elapsed: true,
            },
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch test run results");
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Delete a test run via API (soft delete)
   * Silently ignores failures - item may already be deleted by the test
   */
  async deleteTestRun(testRunId: number): Promise<void> {
    await this.request
      .patch(`${this.baseURL}/api/model/testRuns/update`, {
        data: {
          where: { id: testRunId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Delete a test run case via API
   * Uses hard delete since TestRunCases doesn't have isDeleted field
   * Silently ignores failures
   */
  async deleteTestRunCase(testRunCaseId: number): Promise<void> {
    await this.request
      .delete(`${this.baseURL}/api/model/testRunCases/delete`, {
        data: {
          where: { id: testRunCaseId },
        },
      })
      .catch(() => {});
  }

  // ============================================
  // Share Link Methods
  // ============================================

  /**
   * Track a share link ID for cleanup
   * Share links are typically created via UI in E2E tests
   * This method allows tests to register share link IDs for automatic cleanup
   */
  trackShareLink(shareLinkId: string): void {
    this.tracked.shareLinkIds.push(shareLinkId);
  }

  /**
   * Get share link by share key via API
   * Useful for verifying share link creation in tests
   */
  async getShareLinkByKey(shareKey: string): Promise<{
    id: string;
    shareKey: string;
    entityType: string;
    mode: string;
    title: string | null;
    isRevoked: boolean;
    viewCount: number;
  } | null> {
    const response = await this.get(
      `${this.baseURL}/api/model/shareLink/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: {
              shareKey,
              isDeleted: false, // Exclude soft-deleted shares
            },
            select: {
              id: true,
              shareKey: true,
              entityType: true,
              mode: true,
              title: true,
              isRevoked: true,
              viewCount: true,
            },
          }),
        },
      }
    );

    if (!response.ok()) {
      return null;
    }

    const result = await response.json();
    return result.data || null;
  }

  /**
   * Delete a share link via API (soft delete)
   * Silently ignores failures - item may already be deleted by the test
   */
  async deleteShareLink(shareLinkId: string): Promise<void> {
    await this.request
      .patch(`${this.baseURL}/api/model/shareLink/update`, {
        data: {
          where: { id: shareLinkId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  // ============================================
  // Templates & Fields Methods
  // ============================================

  /**
   * Get available case field types
   */
  async getCaseFieldTypes(): Promise<Array<{ id: number; type: string }>> {
    const response = await this.get(
      `${this.baseURL}/api/model/caseFieldTypes/findMany`,
      {
        params: {
          q: JSON.stringify({}),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch case field types");
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Get a case field type ID by name
   */
  async getCaseFieldTypeId(typeName: string): Promise<number> {
    const types = await this.getCaseFieldTypes();
    const type = types.find(
      (t) => t.type.toLowerCase() === typeName.toLowerCase()
    );
    if (!type) {
      throw new Error(`Case field type "${typeName}" not found`);
    }
    return type.id;
  }

  /**
   * Create a case field via API
   */
  async createCaseField(options: {
    displayName: string;
    systemName?: string;
    typeName: string;
    hint?: string;
    isEnabled?: boolean;
    isRequired?: boolean;
    isRestricted?: boolean;
    defaultValue?: string;
    minValue?: number;
    maxValue?: number;
    initialHeight?: number;
    isChecked?: boolean;
  }): Promise<number> {
    const typeId = await this.getCaseFieldTypeId(options.typeName);

    // Generate system name from display name if not provided
    const systemName =
      options.systemName ||
      options.displayName.replace(/[^a-zA-Z0-9]/g, "_").replace(/^(\d)/, "_$1");

    const data: Record<string, unknown> = {
      displayName: options.displayName,
      systemName: systemName,
      typeId: typeId,
      isEnabled: options.isEnabled ?? true,
      isDeleted: false,
      isRequired: options.isRequired ?? false,
      isRestricted: options.isRestricted ?? false,
    };

    if (options.hint) data.hint = options.hint;
    if (options.defaultValue !== undefined)
      data.defaultValue = options.defaultValue;
    if (options.minValue !== undefined) data.minValue = options.minValue;
    if (options.maxValue !== undefined) data.maxValue = options.maxValue;
    if (options.initialHeight !== undefined)
      data.initialHeight = options.initialHeight;
    if (options.isChecked !== undefined) data.isChecked = options.isChecked;

    const response = await this.request.post(
      `${this.baseURL}/api/model/caseFields/create`,
      {
        data: { data },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create case field: ${error}`);
    }

    const result = await response.json();
    const fieldId = result.data.id;
    this.tracked.caseFieldIds.push(fieldId);
    return fieldId;
  }

  /**
   * Delete a case field via API (soft delete)
   */
  async deleteCaseField(fieldId: number): Promise<void> {
    await this.request
      .patch(`${this.baseURL}/api/model/caseFields/update`, {
        data: {
          where: { id: fieldId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Create a result field via API
   */
  async createResultField(options: {
    displayName: string;
    systemName?: string;
    typeName: string;
    hint?: string;
    isEnabled?: boolean;
    isRequired?: boolean;
    isRestricted?: boolean;
    defaultValue?: string;
    minValue?: number;
    maxValue?: number;
    initialHeight?: number;
    isChecked?: boolean;
  }): Promise<number> {
    const typeId = await this.getCaseFieldTypeId(options.typeName);

    // Generate system name from display name if not provided
    const systemName =
      options.systemName ||
      options.displayName.replace(/[^a-zA-Z0-9]/g, "_").replace(/^(\d)/, "_$1");

    const data: Record<string, unknown> = {
      displayName: options.displayName,
      systemName: systemName,
      typeId: typeId,
      isEnabled: options.isEnabled ?? true,
      isDeleted: false,
      isRequired: options.isRequired ?? false,
      isRestricted: options.isRestricted ?? false,
    };

    if (options.hint) data.hint = options.hint;
    if (options.defaultValue !== undefined)
      data.defaultValue = options.defaultValue;
    if (options.minValue !== undefined) data.minValue = options.minValue;
    if (options.maxValue !== undefined) data.maxValue = options.maxValue;
    if (options.initialHeight !== undefined)
      data.initialHeight = options.initialHeight;
    if (options.isChecked !== undefined) data.isChecked = options.isChecked;

    const response = await this.request.post(
      `${this.baseURL}/api/model/resultFields/create`,
      {
        data: { data },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create result field: ${error}`);
    }

    const result = await response.json();
    const fieldId = result.data.id;
    this.tracked.resultFieldIds.push(fieldId);
    return fieldId;
  }

  /**
   * Delete a result field via API (soft delete)
   */
  async deleteResultField(fieldId: number): Promise<void> {
    await this.request
      .patch(`${this.baseURL}/api/model/resultFields/update`, {
        data: {
          where: { id: fieldId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Get standard case field IDs (Priority, Description, Steps, Expected)
   * These are the core fields typically needed for test cases
   */
  async getStandardCaseFieldIds(): Promise<number[]> {
    const standardFieldNames = ["Priority", "Description", "Steps", "Expected"];
    const response = await this.get(
      `${this.baseURL}/api/model/caseFields/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: {
              displayName: { in: standardFieldNames },
              isDeleted: false,
            },
            select: { id: true },
          }),
        },
      }
    );

    const result = await response.json();
    return result.data.map((field: { id: number }) => field.id);
  }

  /**
   * Get standard result field IDs (Notes)
   * These are the core fields typically needed for test results
   */
  async getStandardResultFieldIds(): Promise<number[]> {
    const standardFieldNames = ["Notes"];
    const response = await this.get(
      `${this.baseURL}/api/model/resultFields/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: {
              displayName: { in: standardFieldNames },
              isDeleted: false,
            },
            select: { id: true },
          }),
        },
      }
    );

    const result = await response.json();
    return result.data.map((field: { id: number }) => field.id);
  }

  /**
   * Create a template via API
   */
  async createTemplate(options: {
    name: string;
    isEnabled?: boolean;
    isDefault?: boolean;
    caseFieldIds?: number[];
    resultFieldIds?: number[];
    projectIds?: number[];
  }): Promise<number> {
    // Note: We intentionally do NOT clear other templates' isDefault flag here.
    // The application's server-side logic handles the cascade (unsetting previous
    // defaults when a new default is set). Clearing all defaults via updateMany
    // causes race conditions in parallel tests — other tests' createProject calls
    // may fail because they can't find any default template.

    const response = await this.request.post(
      `${this.baseURL}/api/model/templates/create`,
      {
        data: {
          data: {
            templateName: options.name,
            isEnabled: options.isEnabled ?? true,
            isDefault: options.isDefault ?? false,
            isDeleted: false,
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create template: ${error}`);
    }

    const result = await response.json();
    const templateId = result.data.id;
    this.tracked.templateIds.push(templateId);

    // Assign case fields if provided
    if (options.caseFieldIds && options.caseFieldIds.length > 0) {
      await this.request.post(
        `${this.baseURL}/api/model/templateCaseAssignment/createMany`,
        {
          data: {
            data: options.caseFieldIds.map((fieldId, index) => ({
              templateId: templateId,
              caseFieldId: fieldId,
              order: index + 1,
            })),
          },
        }
      );
    }

    // Assign result fields if provided
    if (options.resultFieldIds && options.resultFieldIds.length > 0) {
      await this.request.post(
        `${this.baseURL}/api/model/templateResultAssignment/createMany`,
        {
          data: {
            data: options.resultFieldIds.map((fieldId, index) => ({
              templateId: templateId,
              resultFieldId: fieldId,
              order: index + 1,
            })),
          },
        }
      );
    }

    // Assign projects if provided
    if (options.projectIds && options.projectIds.length > 0) {
      await this.request.post(
        `${this.baseURL}/api/model/templateProjectAssignment/createMany`,
        {
          data: {
            data: options.projectIds.map((projectId) => ({
              templateId: templateId,
              projectId: projectId,
            })),
          },
        }
      );
    }

    return templateId;
  }

  /**
   * Delete a template via API (soft delete)
   */
  async deleteTemplate(templateId: number): Promise<void> {
    await this.request
      .patch(`${this.baseURL}/api/model/templates/update`, {
        data: {
          where: { id: templateId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Create a field option for dropdown/multi-select fields
   */
  async createFieldOption(options: {
    name: string;
    caseFieldId?: number;
    resultFieldId?: number;
    isDefault?: boolean;
    isEnabled?: boolean;
    order?: number;
    iconId?: number;
    iconColorId?: number;
  }): Promise<number> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/fieldOptions/create`,
      {
        data: {
          data: {
            name: options.name,
            isEnabled: options.isEnabled ?? true,
            isDeleted: false,
            isDefault: options.isDefault ?? false,
            order: options.order ?? 0,
            ...(options.iconId && { iconId: options.iconId }),
            ...(options.iconColorId && { iconColorId: options.iconColorId }),
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create field option: ${error}`);
    }

    const result = await response.json();
    const optionId = result.data.id;
    this.tracked.fieldOptionIds.push(optionId);

    // Link to case field if provided
    if (options.caseFieldId) {
      await this.request.post(
        `${this.baseURL}/api/model/caseFieldAssignment/create`,
        {
          data: {
            data: {
              fieldOptionId: optionId,
              caseFieldId: options.caseFieldId,
            },
          },
        }
      );
    }

    // Link to result field if provided
    if (options.resultFieldId) {
      await this.request.post(
        `${this.baseURL}/api/model/resultFieldAssignment/create`,
        {
          data: {
            data: {
              fieldOptionId: optionId,
              resultFieldId: options.resultFieldId,
            },
          },
        }
      );
    }

    return optionId;
  }

  /**
   * Read a field option, soft-deleted or not, with the fields it is linked to
   */
  async getFieldOption(optionId: number): Promise<{
    id: number;
    name: string;
    isDeleted: boolean;
    caseFields: { caseFieldId: number }[];
    resultFields: { resultFieldId: number }[];
  } | null> {
    const response = await this.get(
      `${this.baseURL}/api/model/fieldOptions/findUnique`,
      {
        params: {
          q: JSON.stringify({
            where: { id: optionId },
            include: { caseFields: true, resultFields: true },
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error(`Failed to fetch field option: ${await response.text()}`);
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Delete a field option via API (soft delete)
   */
  async deleteFieldOption(optionId: number): Promise<void> {
    await this.request
      .patch(`${this.baseURL}/api/model/fieldOptions/update`, {
        data: {
          where: { id: optionId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Ensure a template is marked as default. Only sets the given template as
   * default without clearing others — the app's server-side logic handles
   * the cascade. This avoids race conditions where clearing all defaults
   * breaks parallel tests that depend on a default template existing.
   */
  async ensureTemplateIsDefault(templateId: number): Promise<void> {
    await this.request.patch(`${this.baseURL}/api/model/templates/update`, {
      data: {
        where: { id: templateId },
        data: { isDefault: true, isEnabled: true },
      },
    });
  }

  /**
   * Verify a template exists and return its isDefault status
   */
  async verifyTemplate(
    templateId: number
  ): Promise<{ exists: boolean; isDefault: boolean }> {
    const response = await this.get(
      `${this.baseURL}/api/model/templates/findUnique`,
      {
        params: {
          q: JSON.stringify({
            where: { id: templateId },
          }),
        },
      }
    );

    if (!response.ok()) {
      return { exists: false, isDefault: false };
    }

    const result = await response.json();
    const template = result.data;

    if (!template) {
      return { exists: false, isDefault: false };
    }

    return {
      exists: true,
      isDefault: template.isDefault ?? false,
    };
  }

  /**
   * Get case field ID by display name
   */
  async getCaseFieldId(displayName: string): Promise<number | null> {
    const response = await this.get(
      `${this.baseURL}/api/model/caseFields/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { displayName, isDeleted: false },
          }),
        },
      }
    );

    if (!response.ok()) {
      return null;
    }

    const result = await response.json();
    return result.data?.id || null;
  }

  /**
   * Assign a case field to a template
   */
  async assignFieldToTemplate(
    templateId: number,
    caseFieldId: number
  ): Promise<boolean> {
    // Check if already assigned
    const existingResponse = await this.get(
      `${this.baseURL}/api/model/templateCaseAssignment/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: {
              templateId,
              caseFieldId,
            },
          }),
        },
      }
    );

    if (existingResponse.ok()) {
      const result = await existingResponse.json();
      if (result.data) {
        // Already assigned
        return true;
      }
    }

    // Get the highest order number for this template
    const assignmentsResponse = await this.get(
      `${this.baseURL}/api/model/templateCaseAssignment/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: { templateId },
            orderBy: { order: "desc" },
            take: 1,
          }),
        },
      }
    );

    let nextOrder = 1;
    if (assignmentsResponse.ok()) {
      const assignments = await assignmentsResponse.json();
      if (assignments.data && assignments.data.length > 0) {
        nextOrder = assignments.data[0].order + 1;
      }
    }

    // Create the assignment using connect for relations
    const response = await this.request.post(
      `${this.baseURL}/api/model/templateCaseAssignment/create`,
      {
        data: {
          data: {
            caseField: { connect: { id: caseFieldId } },
            template: { connect: { id: templateId } },
            order: nextOrder,
          },
        },
      }
    );

    return response.ok();
  }

  /**
   * Get field options for a case field
   */
  async getCaseFieldOptions(
    caseFieldId: number
  ): Promise<Array<{ id: number; name: string; isDefault: boolean }>> {
    const response = await this.get(
      `${this.baseURL}/api/model/caseFieldAssignment/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: { caseFieldId: caseFieldId },
            include: { fieldOption: true },
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch case field options");
    }

    const result = await response.json();
    return result.data.map(
      (assignment: {
        fieldOption: { id: number; name: string; isDefault: boolean };
      }) => ({
        id: assignment.fieldOption.id,
        name: assignment.fieldOption.name,
        isDefault: assignment.fieldOption.isDefault,
      })
    );
  }

  /**
   * Get all templates
   */
  async getTemplates(): Promise<
    Array<{
      id: number;
      templateName: string;
      isDefault: boolean;
      isEnabled: boolean;
    }>
  > {
    const response = await this.get(
      `${this.baseURL}/api/model/templates/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: { isDeleted: false },
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch templates");
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Assign a case field to an existing template via API
   */
  async assignCaseFieldToTemplate(
    templateId: number,
    caseFieldId: number,
    order?: number
  ): Promise<void> {
    // Get current count to determine order if not provided
    let fieldOrder = order;
    if (fieldOrder === undefined) {
      const response = await this.get(
        `${this.baseURL}/api/model/templateCaseAssignment/findMany`,
        {
          params: {
            q: JSON.stringify({
              where: { templateId: templateId },
            }),
          },
        }
      );
      if (response.ok()) {
        const result = await response.json();
        fieldOrder = (result.data?.length || 0) + 1;
      } else {
        fieldOrder = 1;
      }
    }

    const response = await this.request.post(
      `${this.baseURL}/api/model/templateCaseAssignment/create`,
      {
        data: {
          data: {
            templateId: templateId,
            caseFieldId: caseFieldId,
            order: fieldOrder,
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to assign case field to template: ${error}`);
    }
  }

  /**
   * Assign a result field to an existing template via API
   */
  async assignResultFieldToTemplate(
    templateId: number,
    resultFieldId: number,
    order?: number
  ): Promise<void> {
    // Get current count to determine order if not provided
    let fieldOrder = order;
    if (fieldOrder === undefined) {
      const response = await this.get(
        `${this.baseURL}/api/model/templateResultAssignment/findMany`,
        {
          params: {
            q: JSON.stringify({
              where: { templateId: templateId },
            }),
          },
        }
      );
      if (response.ok()) {
        const result = await response.json();
        fieldOrder = (result.data?.length || 0) + 1;
      } else {
        fieldOrder = 1;
      }
    }

    const response = await this.request.post(
      `${this.baseURL}/api/model/templateResultAssignment/create`,
      {
        data: {
          data: {
            templateId: templateId,
            resultFieldId: resultFieldId,
            order: fieldOrder,
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to assign result field to template: ${error}`);
    }
  }

  /**
   * Get the default template
   */
  async getDefaultTemplate(): Promise<{
    id: number;
    templateName: string;
  } | null> {
    const response = await this.get(
      `${this.baseURL}/api/model/templates/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { isDefault: true, isDeleted: false },
          }),
        },
      }
    );

    if (!response.ok()) {
      return null;
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Get all case fields
   */
  async getCaseFields(): Promise<
    Array<{
      id: number;
      displayName: string;
      systemName: string;
      typeId: number;
    }>
  > {
    const response = await this.get(
      `${this.baseURL}/api/model/caseFields/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: { isDeleted: false },
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch case fields");
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Get all result fields
   */
  async getResultFields(): Promise<
    Array<{
      id: number;
      displayName: string;
      systemName: string;
      typeId: number;
    }>
  > {
    const response = await this.get(
      `${this.baseURL}/api/model/resultFields/findMany`,
      {
        params: {
          q: JSON.stringify({
            where: { isDeleted: false },
          }),
        },
      }
    );

    if (!response.ok()) {
      throw new Error("Failed to fetch result fields");
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Add steps to a test case
   * Steps contain TipTap JSON content for step and expected result
   */
  async addStepsToTestCase(
    testCaseId: number,
    steps: Array<{
      step: Record<string, unknown>;
      expectedResult: Record<string, unknown>;
      order: number;
      sharedStepGroupId?: number | null;
    }>
  ): Promise<number[]> {
    const stepIds: number[] = [];

    for (const stepData of steps) {
      const data: Record<string, unknown> = {
        testCase: { connect: { id: testCaseId } },
        step: JSON.stringify(stepData.step),
        expectedResult: JSON.stringify(stepData.expectedResult),
        order: stepData.order,
        isDeleted: false,
      };

      if (stepData.sharedStepGroupId) {
        data.sharedStepGroup = { connect: { id: stepData.sharedStepGroupId } };
      }

      const response = await this.request.post(
        `${this.baseURL}/api/model/steps/create`,
        {
          data: { data },
        }
      );

      if (!response.ok()) {
        const error = await response.text();
        throw new Error(`Failed to create step: ${error}`);
      }

      const result = await response.json();
      stepIds.push(result.data.id);
    }

    return stepIds;
  }

  /**
   * Assign all statuses to a project
   * This is needed for test runs to work properly
   */
  async assignStatusesToProject(projectId: number): Promise<void> {
    try {
      // Check if project already has statuses assigned (avoid duplicate work)
      const existingAssignments = await this.get(
        `${this.baseURL}/api/model/projectStatusAssignment/findMany`,
        {
          params: {
            q: JSON.stringify({
              where: { projectId },
              take: 1,
            }),
          },
        }
      );

      if (existingAssignments.ok()) {
        const existingResult = await existingAssignments.json();
        if (existingResult.data && existingResult.data.length > 0) {
          // Project already has status assignments, skip
          return;
        }
      }

      // Get all statuses
      const response = await this.get(
        `${this.baseURL}/api/model/status/findMany`,
        {
          params: {
            q: JSON.stringify({
              where: {
                isDeleted: false,
                isEnabled: true,
              },
            }),
          },
        }
      );

      if (!response.ok()) {
        return; // Silently fail
      }

      const result = await response.json();
      const statuses = result.data;

      if (!statuses || statuses.length === 0) {
        return; // No statuses to assign
      }

      // Assign each status to the project
      const assignments = statuses.map((status: any) =>
        this.request
          .post(`${this.baseURL}/api/model/projectStatusAssignment/create`, {
            data: {
              data: {
                project: { connect: { id: projectId } },
                status: { connect: { id: status.id } },
              },
            },
          })
          .catch(() => {
            // Silently ignore individual assignment errors
          })
      );

      // Wait for all assignments to complete (or fail)
      await Promise.allSettled(assignments);
    } catch (_error) {
      // Silently fail - this is not critical
    }
  }

  /**
   * Get a test case with its steps (for debugging)
   */
  async getTestCaseWithSteps(testCaseId: number): Promise<any> {
    const response = await this.get(
      `${this.baseURL}/api/model/repositoryCases/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { id: testCaseId },
            include: { steps: true },
          }),
        },
      }
    );

    if (!response.ok()) {
      return null;
    }

    return await response.json();
  }

  /**
   * Update test case steps (creates a new version)
   * This deletes existing steps and creates new ones
   */
  async updateTestCaseSteps(
    testCaseId: number,
    steps: Array<{
      step: Record<string, unknown>;
      expectedResult: Record<string, unknown>;
      order: number;
    }>
  ): Promise<void> {
    // Delete existing steps
    await this.request.delete(`${this.baseURL}/api/model/steps/deleteMany`, {
      params: { q: JSON.stringify({ where: { testCaseId } }) },
    });

    // Add new steps
    await this.addStepsToTestCase(testCaseId, steps);

    // Update test case to increment version
    await this.request.patch(
      `${this.baseURL}/api/model/repositoryCases/update`,
      {
        data: {
          where: { id: testCaseId },
          data: {
            currentVersion: { increment: 1 },
          },
        },
      }
    );
  }

  /**
   * Create a shared step group with items
   */
  async createSharedStepGroup(
    projectId: number,
    name: string,
    items: Array<{
      step: Record<string, unknown>;
      expectedResult: Record<string, unknown>;
      order: number;
    }>
  ): Promise<number> {
    const userId = await this.getCurrentUserId();

    const response = await this.request.post(
      `${this.baseURL}/api/model/sharedStepGroup/create`,
      {
        data: {
          data: {
            name,
            project: { connect: { id: projectId } },
            createdBy: { connect: { id: userId } },
            isDeleted: false,
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create shared step group: ${error}`);
    }

    const result = await response.json();
    const groupId = result.data.id;

    // Add items to the shared step group
    for (const item of items) {
      await this.request.post(
        `${this.baseURL}/api/model/sharedStepItem/create`,
        {
          data: {
            data: {
              sharedStepGroup: { connect: { id: groupId } },
              step: item.step,
              expectedResult: item.expectedResult,
              order: item.order,
            },
          },
        }
      );
    }

    return groupId;
  }

  /**
   * Add a shared step group reference to a test case
   */
  async addSharedStepGroupToTestCase(
    testCaseId: number,
    sharedStepGroupId: number,
    order: number
  ): Promise<number> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/steps/create`,
      {
        data: {
          // v3 RPC create expects scalar FKs (not relation `connect`) and
          // rejects raw `null` for the nullable Json step/expectedResult columns
          // — omit them so a shared-group placeholder step stores SQL NULL.
          data: {
            testCaseId,
            sharedStepGroupId,
            order,
            isDeleted: false,
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to add shared step group to test case: ${error}`);
    }

    const result = await response.json();
    return result.data.id;
  }

  /**
   * Create a milestone via API
   */
  async createMilestone(
    projectId: number,
    name: string,
    options?: {
      typeId?: number;
      isStarted?: boolean;
      isCompleted?: boolean;
      completedAt?: Date;
      parentId?: number;
    }
  ): Promise<number> {
    const userId = await this.getCurrentUserId();

    const data: Record<string, unknown> = {
      name,
      projectId: projectId,
      milestoneTypesId: options?.typeId ?? 1, // Default to type 1 (Version)
      createdBy: userId,
      isStarted: options?.isStarted ?? false,
      isCompleted: options?.isCompleted ?? false,
      isDeleted: false,
    };

    if (options?.completedAt) {
      data.completedAt = options.completedAt.toISOString();
    }

    if (options?.parentId) {
      data.parentId = options.parentId;
    }

    const response = await this.request.post(
      `${this.baseURL}/api/model/milestones/create`,
      {
        data: { data },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create milestone: ${error}`);
    }

    const result = await response.json();
    return result.data.id;
  }

  /**
   * Create a session via API
   */
  async createSession(
    projectId: number,
    name: string,
    options?: {
      stateId?: number;
      templateId?: number;
      milestoneId?: number;
      configId?: number;
      configurationGroupId?: string;
      isCompleted?: boolean;
      completedAt?: Date;
    }
  ): Promise<number> {
    const userId = await this.getCurrentUserId();
    const [stateId, templateId] = await Promise.all([
      options?.stateId
        ? Promise.resolve(options.stateId)
        : this.getStateId(projectId),
      options?.templateId
        ? Promise.resolve(options.templateId)
        : this.getTemplateId(projectId),
    ]);

    const data: Record<string, unknown> = {
      name,
      project: { connect: { id: projectId } },
      state: { connect: { id: stateId } },
      template: { connect: { id: templateId } },
      createdBy: { connect: { id: userId } },
      isCompleted: options?.isCompleted ?? false,
      isDeleted: false,
    };

    if (options?.milestoneId) {
      data.milestone = { connect: { id: options.milestoneId } };
    }

    if (options?.configId) {
      data.configuration = { connect: { id: options.configId } };
    }

    if (options?.configurationGroupId) {
      data.configurationGroupId = options.configurationGroupId;
    }

    if (options?.completedAt) {
      data.completedAt = options.completedAt.toISOString();
    }

    const response = await this.request.post(
      `${this.baseURL}/api/model/sessions/create`,
      {
        data: { data },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create session: ${error}`);
    }

    const result = await response.json();
    return result.data.id;
  }

  /**
   * Delete a milestone via API (soft delete)
   */
  async deleteMilestone(milestoneId: number): Promise<void> {
    await this.request
      .patch(`${this.baseURL}/api/model/milestones/update`, {
        data: {
          where: { id: milestoneId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Delete a session via API (soft delete)
   */
  async deleteSession(sessionId: number): Promise<void> {
    await this.request
      .patch(`${this.baseURL}/api/model/sessions/update`, {
        data: {
          where: { id: sessionId },
          data: { isDeleted: true },
        },
      })
      .catch(() => {});
  }

  /**
   * Get a milestone by ID
   */
  async getMilestone(milestoneId: number): Promise<any> {
    const response = await this.get(
      `${this.baseURL}/api/model/milestones/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { id: milestoneId },
          }),
        },
      }
    );

    if (!response.ok()) {
      return null;
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Get a session by ID
   */
  async getSession(sessionId: number): Promise<any> {
    const response = await this.get(
      `${this.baseURL}/api/model/sessions/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { id: sessionId },
          }),
        },
      }
    );

    if (!response.ok()) {
      return null;
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Get a test run by ID
   */
  async getTestRun(testRunId: number): Promise<any> {
    const response = await this.get(
      `${this.baseURL}/api/model/testRuns/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { id: testRunId },
          }),
        },
      }
    );

    if (!response.ok()) {
      return null;
    }

    const result = await response.json();
    return result.data;
  }

  /**
   * Create an LLM integration record (ADMIN only).
   * Uses fake credentials — tests mock the actual LLM API routes.
   */
  async createLlmIntegration(name: string): Promise<number> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/llmIntegration/create`,
      {
        data: {
          data: {
            name,
            provider: "OPENAI",
            status: "ACTIVE",
            credentials: { apiKey: "sk-fake-e2e-test-key" },
            settings: {},
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create LLM integration: ${error}`);
    }

    const result = await response.json();
    const id = result.data.id;
    this.tracked.llmIntegrationIds.push(id);
    return id;
  }

  /**
   * Link an LLM integration to a project via ProjectLlmIntegration.
   */
  async linkLlmToProject(
    projectId: number,
    llmIntegrationId: number
  ): Promise<string> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/projectLlmIntegration/create`,
      {
        data: {
          data: {
            projectId,
            llmIntegrationId,
            isActive: true,
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to link LLM to project: ${error}`);
    }

    const result = await response.json();
    const id = result.data.id;
    this.tracked.projectLlmIntegrationIds.push(id);
    return id;
  }

  /**
   * Create an admin-level Issue Integration record (Jira / GitHub /
   * Azure DevOps / ClickUp / OpenProject). Uses fake credentials — webhook E2E specs only need
   * the integration to *exist* and be ACTIVE so the webhook config form
   * unlocks the matching inbound adapter; no real upstream calls are made.
   */
  async createIssueIntegration(
    provider: "JIRA" | "GITHUB" | "AZURE_DEVOPS" | "CLICKUP" | "OPENPROJECT",
    name?: string
  ): Promise<number> {
    const integrationName =
      name ?? `E2E ${provider} Integration ${randomBytes(4).toString("hex")}`;
    const config =
      provider === "JIRA"
        ? {
            email: "test@example.com",
            apiToken: "fake-api-token-for-e2e",
            baseUrl: "https://example.atlassian.net",
          }
        : provider === "GITHUB"
          ? { personalAccessToken: "ghp_fakePATforE2Etesting1234567890" }
          : provider === "CLICKUP"
            ? {
                clientId: "fake-clickup-client-id",
                clientSecret: "fake-clickup-client-secret",
              }
            : provider === "OPENPROJECT"
              ? { apiToken: "fake-openproject-token-for-e2e" }
              : {
                  personalAccessToken: "fake-azure-pat-for-e2e-testing",
                  organizationUrl: "https://dev.azure.com/fakeorg",
                };
    const authType =
      provider === "JIRA" || provider === "OPENPROJECT"
        ? "API_KEY"
        : provider === "CLICKUP"
          ? "OAUTH2"
          : "PERSONAL_ACCESS_TOKEN";
    // ClickUp keeps its workspace id in the clear-text settings, next to
    // the encrypted OAuth client credentials.
    const settings =
      provider === "CLICKUP"
        ? { teamId: "9013456789" }
        : provider === "OPENPROJECT"
          ? { baseUrl: "https://openproject.example.com" }
          : undefined;

    const response = await this.request.post(
      `${this.baseURL}/api/integrations`,
      {
        data: {
          name: integrationName,
          type: provider,
          authType,
          config,
          ...(settings ? { settings } : {}),
          // Creation defaults to INACTIVE until a successful test-connection
          // vouches for the credentials — which fake credentials never pass.
          // The endpoint accepts an explicit status, so vouch here: specs
          // need the integration ACTIVE (project assignment rejects inactive
          // integrations).
          status: "ACTIVE",
        },
      }
    );
    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create ${provider} integration: ${error}`);
    }
    const body = await response.json();
    const id: number = body.id;
    this.tracked.issueIntegrationIds.push(id);
    return id;
  }

  /**
   * Assign an Issue Integration to a project. Mirrors the POST route at
   * `/api/projects/[projectId]/integrations` — the same path the
   * Available Issue Integrations UI hits when an admin clicks Assign.
   */
  async assignIssueIntegrationToProject(
    projectId: number,
    integrationId: number
  ): Promise<void> {
    const response = await this.request.post(
      `${this.baseURL}/api/projects/${projectId}/integrations`,
      { data: { integrationId } }
    );
    if (!response.ok()) {
      const error = await response.text();
      throw new Error(
        `Failed to assign integration ${integrationId} to project ${projectId}: ${error}`
      );
    }
  }

  /**
   * One-shot helper for webhook specs: create an Issue Integration of
   * the given provider and assign it to the project. Returns the
   * integration id so callers can clean up explicitly if needed.
   */
  async setupProjectIssueIntegration(
    projectId: number,
    provider: "JIRA" | "GITHUB" | "AZURE_DEVOPS" | "CLICKUP" | "OPENPROJECT"
  ): Promise<number> {
    const integrationId = await this.createIssueIntegration(provider);
    await this.assignIssueIntegrationToProject(projectId, integrationId);
    return integrationId;
  }

  /**
   * Enable QuickScript on a project.
   */
  /**
   * Turn on the Requirements feature for a project (a per-project opt-in
   * that gates the workspace, the nav item and the requirement report types).
   */
  async enableRequirements(projectId: number): Promise<void> {
    const response = await this.request.patch(
      `${this.baseURL}/api/model/projects/update`,
      {
        data: {
          where: { id: projectId },
          data: { requirementsEnabled: true },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to enable requirements: ${error}`);
    }
  }

  async enableQuickScript(projectId: number): Promise<void> {
    const response = await this.request.patch(
      `${this.baseURL}/api/model/projects/update`,
      {
        data: {
          where: { id: projectId },
          data: { quickScriptEnabled: true },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to enable QuickScript: ${error}`);
    }
  }

  /**
   * Turn on the Impact feature for a project (gates the settings page's
   * repository form, the run-composer Impact button and the Code Pins panel).
   */
  async enableImpact(projectId: number): Promise<void> {
    const response = await this.request.patch(
      `${this.baseURL}/api/model/projects/update`,
      {
        data: {
          where: { id: projectId },
          data: { impactEnabled: true },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to enable Impact: ${error}`);
    }
  }

  /** Mark a case automated (or back to manual) — the kind the risk picker filters on. */
  async setCaseAutomated(caseId: number, automated: boolean): Promise<void> {
    const response = await this.request.patch(
      `${this.baseURL}/api/model/repositoryCases/update`,
      {
        data: { where: { id: caseId }, data: { automated } },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to set case ${caseId} automated: ${error}`);
    }
  }

  /**
   * Queue a full rescore of the project and wait for the worker to finish it.
   *
   * Risk scores are written only by the scorer, never by a client — the
   * columns are update-locked in the schema — so a spec that needs scored
   * cases has to go through the real path and wait for it.
   */
  async backfillRiskScores(projectId: number): Promise<void> {
    const response = await this.request.post(
      `${this.baseURL}/api/projects/${projectId}/risk/backfill`
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to queue the risk backfill: ${error}`);
    }
  }

  /** A case's stored risk score; null until the scorer has reached it. */
  async getRiskScore(caseId: number): Promise<number | null> {
    const response = await this.request.get(
      `${this.baseURL}/api/model/repositoryCases/findFirst`,
      {
        params: {
          q: JSON.stringify({
            where: { id: caseId },
            select: { riskScore: true },
          }),
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to read the risk score: ${error}`);
    }
    const body = await response.json();
    return body?.data?.riskScore ?? null;
  }

  /**
   * Create an admin-level code repository with placeholder credentials.
   * Specs mock the provider-backed routes (branches, commits, compare,
   * files) so no request ever reaches GitHub. Soft-deleted on cleanup.
   */
  async createCodeRepository(name: string): Promise<number> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/codeRepository/create`,
      {
        data: {
          data: {
            name,
            provider: "GITHUB",
            status: "ACTIVE",
            credentials: { token: "e2e-placeholder" },
            settings: { owner: "e2e", repo: "app" },
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create code repository: ${error}`);
    }

    const result = await response.json();
    const id: number = result.data.id;
    this.tracked.codeRepositoryIds.push(id);
    return id;
  }

  /**
   * Bind a code repository to a project for Impact (purpose IMPACT — distinct
   * from the QuickScript binding; a project can hold one IMPACT binding per
   * repository). Returns the row. Hard-deleted on cleanup, the way the
   * settings page's Disconnect does it.
   */
  async createImpactConfig(
    projectId: number,
    repositoryId: number,
    opts: {
      branch?: string | null;
      pathPatterns?: Array<{ path: string; pattern: string }>;
      cacheEnabled?: boolean;
    } = {}
  ): Promise<ImpactConfigRow> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/projectCodeRepositoryConfig/create`,
      {
        data: {
          data: {
            purpose: "IMPACT",
            branch: opts.branch === undefined ? "main" : opts.branch,
            pathPatterns: opts.pathPatterns ?? [
              { path: "src", pattern: "**/*" },
            ],
            cacheEnabled: opts.cacheEnabled ?? true,
            project: { connect: { id: projectId } },
            repository: { connect: { id: repositoryId } },
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create Impact config: ${error}`);
    }

    const result = await response.json();
    const row = result.data as ImpactConfigRow;
    this.tracked.codeRepositoryConfigIds.push(row.id);
    return row;
  }

  /**
   * Register a repository config created through the UI so the file-scoped
   * cleanup removes it.
   */
  trackCodeRepositoryConfig(configId: number): void {
    if (!this.tracked.codeRepositoryConfigIds.includes(configId)) {
      this.tracked.codeRepositoryConfigIds.push(configId);
    }
  }

  /**
   * Create a Code Pin straight through the model API (ADMIN policy). The
   * REST route anchors the pin by reading the file from the provider; this
   * skips that so no git request is made. Soft-deleted on cleanup.
   */
  async createCodePin(
    caseId: number,
    configId: number,
    pin: {
      kind: CodePinKind;
      filePath: string;
      startLine?: number;
      endLine?: number;
      symbol?: string;
      note?: string;
    }
  ): Promise<CodePinRow> {
    const userId = await this.getCurrentUserId();
    const response = await this.request.post(
      `${this.baseURL}/api/model/repositoryCaseCodePin/create`,
      {
        data: {
          data: {
            kind: pin.kind,
            filePath: pin.filePath,
            startLine: pin.startLine ?? null,
            endLine: pin.endLine ?? null,
            symbol: pin.symbol ?? null,
            note: pin.note ?? null,
            source: "MANUAL",
            case: { connect: { id: caseId } },
            config: { connect: { id: configId } },
            createdBy: { connect: { id: userId } },
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create code pin: ${error}`);
    }

    const result = await response.json();
    const row = result.data as CodePinRow;
    this.tracked.codePinIds.push(row.id);
    return row;
  }

  /**
   * Create a DuplicateScanResult record directly in the database.
   * Used by E2E tests to set up deterministic duplicate pairs without
   * relying on Elasticsearch indexing and scan timing.
   */
  async createDuplicateScanResult(
    projectId: number,
    caseAId: number,
    caseBId: number,
    score: number = 0.9,
    matchedFields: string[] = ["name"]
  ): Promise<number> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/duplicateScanResult/create`,
      {
        data: {
          data: {
            project: { connect: { id: projectId } },
            caseA: { connect: { id: caseAId } },
            caseB: { connect: { id: caseBId } },
            score,
            matchedFields,
            detectionMethod: "e2e-test",
            scanJobId: `e2e-${Date.now()}`,
          },
        },
      }
    );
    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create DuplicateScanResult: ${error}`);
    }
    const data = await response.json();
    return data.id;
  }

  /**
   * Create a StepSequenceMatch record with member cases directly in the database.
   * Used by E2E tests to set up deterministic step-duplicate results without
   * relying on the BullMQ scan worker.
   */
  async createStepSequenceMatch(
    projectId: number,
    members: Array<{
      caseId: number;
      startStepId: number;
      endStepId: number;
    }>,
    stepCount: number = 3
  ): Promise<number> {
    const fingerprint = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const response = await this.request.post(
      `${this.baseURL}/api/model/stepSequenceMatch/create`,
      {
        data: {
          data: {
            project: { connect: { id: projectId } },
            fingerprint,
            stepCount,
            scanJobId: `e2e-${Date.now()}`,
            status: "PENDING",
            isDeleted: false,
            members: {
              create: members.map((m) => ({
                case: { connect: { id: m.caseId } },
                startStepId: m.startStepId,
                endStepId: m.endStepId,
              })),
            },
          },
        },
      }
    );
    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create StepSequenceMatch: ${error}`);
    }
    const data = await response.json();
    return data.id;
  }

  /**
   * Clean up all test data created during tests
   */
  async cleanup(): Promise<void> {
    // Delete test run cases first (they reference test runs and repository cases)
    for (const testRunCaseId of this.tracked.testRunCaseIds) {
      await this.deleteTestRunCase(testRunCaseId);
    }
    this.tracked.testRunCaseIds = [];

    // Delete test runs (they reference projects)
    for (const testRunId of this.tracked.testRunIds) {
      await this.deleteTestRun(testRunId);
    }
    this.tracked.testRunIds = [];

    // Delete test cases (they reference folders, tags, and issues)
    for (const caseId of this.tracked.caseIds) {
      await this.deleteTestCase(caseId);
    }
    this.tracked.caseIds = [];

    // Then delete folders
    for (const folderId of this.tracked.folderIds) {
      await this.deleteFolder(folderId);
    }
    this.tracked.folderIds = [];

    // Delete tags
    for (const tagId of this.tracked.tagIds) {
      await this.deleteTag(tagId);
    }
    this.tracked.tagIds = [];

    // Delete issues
    for (const issueId of this.tracked.issueIds) {
      await this.deleteIssue(issueId);
    }
    this.tracked.issueIds = [];

    // Delete project LLM integrations (they reference projects and LLM integrations)
    for (const pliId of this.tracked.projectLlmIntegrationIds) {
      await this.request
        .delete(`${this.baseURL}/api/model/projectLlmIntegration/delete`, {
          data: { where: { id: pliId } },
        })
        .catch(() => {});
    }
    this.tracked.projectLlmIntegrationIds = [];

    // Delete LLM integrations
    for (const llmId of this.tracked.llmIntegrationIds) {
      await this.request
        .delete(`${this.baseURL}/api/model/llmIntegration/delete`, {
          data: { where: { id: llmId } },
        })
        .catch(() => {});
    }
    this.tracked.llmIntegrationIds = [];

    // Delete Issue Integrations (Jira/GitHub/ADO admin records). The
    // ProjectIntegration rows that reference them cascade with the
    // project deletion below, so order doesn't matter strictly, but
    // we still try to clean these up before the project tear-down.
    for (const issueIntegrationId of this.tracked.issueIntegrationIds) {
      await this.request
        .delete(`${this.baseURL}/api/model/integration/delete`, {
          data: { where: { id: issueIntegrationId } },
        })
        .catch(() => {});
    }
    this.tracked.issueIntegrationIds = [];

    // Delete share links (they reference projects)
    for (const shareLinkId of this.tracked.shareLinkIds) {
      await this.deleteShareLink(shareLinkId);
    }
    this.tracked.shareLinkIds = [];

    // Code Pins (soft-delete, matching the app's own delete route) and the
    // project repository bindings they hang off (hard-delete, as the
    // settings page's Disconnect does). Both go before the projects.
    for (const pinId of this.tracked.codePinIds) {
      await this.request
        .patch(`${this.baseURL}/api/model/repositoryCaseCodePin/update`, {
          data: { where: { id: pinId }, data: { isDeleted: true } },
        })
        .catch(() => {});
    }
    this.tracked.codePinIds = [];

    for (const configId of this.tracked.codeRepositoryConfigIds) {
      await this.request
        .delete(
          `${this.baseURL}/api/model/projectCodeRepositoryConfig/delete`,
          { data: { where: { id: configId } } }
        )
        .catch(() => {});
    }
    this.tracked.codeRepositoryConfigIds = [];

    // Finally delete projects (they reference everything else)
    for (const projectId of this.tracked.projectIds) {
      await this.deleteProject(projectId);
    }
    this.tracked.projectIds = [];

    // Code repositories are admin records; soft-delete them once no
    // project binding above references them any more.
    for (const repositoryId of this.tracked.codeRepositoryIds) {
      await this.request
        .patch(`${this.baseURL}/api/model/codeRepository/update`, {
          data: { where: { id: repositoryId }, data: { isDeleted: true } },
        })
        .catch(() => {});
    }
    this.tracked.codeRepositoryIds = [];

    // Delete templates (created test data). A test may have flipped the
    // catalog's single isDefault flag onto its own template (the
    // tpl_single_default trigger clears the seeded default's flag when that
    // happens). The keep-default guard (tpl_keep_default) refuses to
    // soft-delete a live default while other live templates remain, and the
    // app (JUnit import, the project wizard) assumes a default exists — so
    // hand the flag back to the seeded Default Template BEFORE deleting.
    if (this.tracked.templateIds.length > 0) {
      try {
        const liveDefault = await this.get(
          `${this.baseURL}/api/model/templates/findFirst`,
          {
            params: {
              q: JSON.stringify({
                where: { isDefault: true, isDeleted: false },
                select: { id: true },
              }),
            },
          }
        );
        const liveDefaultId: number | undefined = liveDefault.ok()
          ? (await liveDefault.json())?.data?.id
          : undefined;
        const defaultIsTracked =
          liveDefaultId === undefined ||
          this.tracked.templateIds.includes(liveDefaultId);
        if (defaultIsTracked) {
          const seeded = await this.request.get(
            `${this.baseURL}/api/model/templates/findFirst`,
            {
              params: {
                q: JSON.stringify({
                  where: {
                    templateName: SEEDED_DEFAULT_TEMPLATE_NAME,
                    isDeleted: false,
                  },
                  select: { id: true },
                }),
              },
            }
          );
          const seededId = seeded.ok() ? (await seeded.json())?.data?.id : null;
          if (seededId) {
            await this.request
              .patch(`${this.baseURL}/api/model/templates/update`, {
                data: {
                  where: { id: seededId },
                  data: { isDefault: true },
                },
              })
              .catch(() => {});
          }
        }
      } catch {
        // Non-fatal: worst case the next setup-db reseed restores it.
      }
    }
    for (const templateId of this.tracked.templateIds) {
      await this.deleteTemplate(templateId);
    }
    this.tracked.templateIds = [];

    // Delete field options
    for (const optionId of this.tracked.fieldOptionIds) {
      await this.deleteFieldOption(optionId);
    }
    this.tracked.fieldOptionIds = [];

    // Delete case fields
    for (const fieldId of this.tracked.caseFieldIds) {
      await this.deleteCaseField(fieldId);
    }
    this.tracked.caseFieldIds = [];

    // Delete result fields
    for (const fieldId of this.tracked.resultFieldIds) {
      await this.deleteResultField(fieldId);
    }
    this.tracked.resultFieldIds = [];

    // Delete configurations
    for (const configId of this.tracked.configurationIds) {
      await this.deleteConfiguration(configId);
    }
    this.tracked.configurationIds = [];
  }

  /**
   * Create a user via API (for testing user management features)
   *
   * Uses the admin user-create endpoint through the admin-session context,
   * so it works from signed-out specs too. Unverified users
   * (`emailVerified: false`) go through the public signup endpoint instead —
   * it is the one that stores the email verification token — and are then
   * raised to the requested access.
   */
  async createUser(options: {
    name: string;
    email: string;
    password: string;
    access?: string;
    roleId?: number;
    isActive?: boolean;
    emailVerified?: boolean; // Set to false only when testing email verification
  }): Promise<{
    data: { id: string; name: string; email: string; access: string };
  }> {
    const access = options.access || "USER";

    if (options.emailVerified === false) {
      // The signup endpoint assigns the default access and role itself
      const signupResponse = await this.request.post(
        `${this.baseURL}/api/auth/signup`,
        {
          data: {
            name: options.name,
            email: options.email,
            password: options.password,
          },
        }
      );

      if (!signupResponse.ok()) {
        const error = await signupResponse.text();
        throw new Error(`Failed to create user: ${error}`);
      }

      const signupResult = await signupResponse.json();

      if (signupResult.data.access !== access || options.roleId) {
        const updateResponse = await this.adminRequest.patch(
          `${this.baseURL}/api/users/${signupResult.data.id}`,
          {
            data: {
              access,
              ...(options.roleId ? { roleId: options.roleId } : {}),
            },
          }
        );

        if (!updateResponse.ok()) {
          const error = await updateResponse.text();
          throw new Error(`Failed to create user: ${error}`);
        }
        signupResult.data.access = access;
      }

      return signupResult;
    }

    const roleId = options.roleId ?? (await this.getDefaultRoleId());

    const response = await this.adminRequest.post(
      `${this.baseURL}/api/admin/users/create`,
      {
        data: {
          name: options.name,
          email: options.email,
          password: options.password,
          access,
          roleId,
          ...(options.isActive !== undefined
            ? { isActive: options.isActive }
            : {}),
          // null marks the email as verified at creation
          emailVerified: null,
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create user: ${error}`);
    }

    return response.json();
  }

  /**
   * Resolve the role new users get by default: the role flagged isDefault,
   * falling back to the seeded "user" role (same lookup as the signup endpoint).
   */
  private async getDefaultRoleId(): Promise<number> {
    for (const where of [
      { isDefault: true, isDeleted: false },
      { name: "user", isDeleted: false },
    ]) {
      const response = await this.get(
        `${this.baseURL}/api/model/roles/findFirst`,
        {
          params: {
            q: JSON.stringify({ where, select: { id: true } }),
          },
        },
        this.adminRequest
      );

      if (!response.ok()) {
        throw new Error("Failed to fetch roles");
      }

      const result = await response.json();
      if (result.data?.id) {
        return result.data.id;
      }
    }

    throw new Error("No default role found");
  }

  /**
   * Update a user via the dedicated update API endpoint
   * (bypasses ZenStack to avoid nested operation issues)
   */
  async updateUser(options: {
    userId: string;
    data: {
      name?: string;
      email?: string;
      emailVerified?: Date;
      isActive?: boolean;
      isApi?: boolean;
      isDeleted?: boolean;
      image?: string | null;
      access?: string;
      roleId?: number;
      userPreferences?: {
        theme?: string;
        locale?: string;
        itemsPerPage?: string;
        dateFormat?: string;
        timeFormat?: string;
        timezone?: string;
        notificationMode?: string;
        mutedNotificationTypes?: string[];
        stepLayout?: string;
      };
    };
  }): Promise<{ data: any }> {
    const response = await this.request.patch(
      `${this.baseURL}/api/users/${options.userId}`,
      {
        data: options.data,
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to update user: ${error}`);
    }

    const result = await response.json();
    return result;
  }

  /**
   * Set a user's system-level access level (NONE | USER | PROJECTADMIN | ADMIN)
   * through the user-update PATCH endpoint (`app/api/users/[userId]/route.ts`).
   *
   * Caller must hold an ADMIN session (the PATCH endpoint authorizes via
   * `session.user.id === userId || session.user.access === 'ADMIN'`).
   */
  async setUserAccess(
    userId: string,
    access: "NONE" | "USER" | "PROJECTADMIN" | "ADMIN"
  ): Promise<void> {
    await this.updateUser({ userId, data: { access } });
  }

  /**
   * Assign a user to a project as a member (creates a `ProjectAssignment` row).
   *
   * This is what `project.assignedUsers?[user == auth() && auth().access ==
   * 'PROJECTADMIN']` in the WebhookConfig / WebhookDelivery read policies
   * matches against — without this row, a PROJECTADMIN cannot read the
   * project's webhook configs even if they have global PROJECTADMIN access.
   *
   * The schema's `ProjectAssignment.@@allow('all', auth().access == 'ADMIN')`
   * lets the default ADMIN E2E session create assignment rows directly via
   * the model RPC. There is no role concept on `ProjectAssignment` itself —
   * the row simply records membership; the system-level `User.access` field
   * is what differentiates PROJECTADMIN from USER for webhook authorization.
   */
  async assignUserToProject(userId: string, projectId: number): Promise<void> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/projectAssignment/create`,
      {
        data: {
          data: { userId, projectId },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(
        `Failed to assign user ${userId} to project ${projectId}: ${error}`
      );
    }
  }

  /**
   * Delete a user via API (soft delete)
   * Uses dedicated update API endpoint instead of ZenStack
   * (ZenStack 2.21+ has issues with nested update operations)
   */
  async deleteUser(userId: string): Promise<void> {
    await this.request
      .patch(`${this.baseURL}/api/users/${userId}`, {
        headers: { "Content-Type": "application/json" },
        data: { isDeleted: true },
      })
      .catch(() => {});
  }

  /**
   * Create user preferences separately (for testing scenarios where user already exists)
   */
  async createUserPreferences(options: {
    userId: string;
    theme?: string;
    locale?: string;
    itemsPerPage?: string;
  }): Promise<string> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/userPreferences/create`,
      {
        data: {
          data: {
            userId: options.userId,
            theme: options.theme || "Light",
            locale: options.locale || "en_US",
            itemsPerPage: options.itemsPerPage || "P10",
            dateFormat: "MM_DD_YYYY_DASH",
            timeFormat: "HH_MM_A",
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create user preferences: ${error}`);
    }

    const result = await response.json();
    return result.data.id;
  }

  /**
   * Update user preferences
   */
  async updateUserPreferences(options: {
    userId: string;
    hasCompletedWelcomeTour?: boolean;
    theme?: string;
    locale?: string;
    itemsPerPage?: string;
    stepLayout?: string;
  }): Promise<void> {
    const response = await this.request.patch(
      `${this.baseURL}/api/model/userPreferences/update`,
      {
        data: {
          where: { userId: options.userId },
          data: {
            hasCompletedWelcomeTour: options.hasCompletedWelcomeTour,
            theme: options.theme,
            locale: options.locale,
            itemsPerPage: options.itemsPerPage,
            stepLayout: options.stepLayout,
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to update user preferences: ${error}`);
    }
  }

  /**
   * Give a user access to a project
   */
  async giveUserProjectAccess(options: {
    userId: string;
    projectId: number;
    accessType?: "DEFAULT" | "NO_ACCESS" | "GLOBAL_ROLE" | "SPECIFIC_ROLE";
    /** The role for a SPECIFIC_ROLE grant. */
    roleId?: number;
  }): Promise<void> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/userProjectPermission/create`,
      {
        data: {
          data: {
            user: { connect: { id: options.userId } },
            project: { connect: { id: options.projectId } },
            accessType: options.accessType || "DEFAULT",
            ...(options.roleId !== undefined
              ? { role: { connect: { id: options.roleId } } }
              : {}),
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to give user project access: ${error}`);
    }
  }

  /**
   * Create a group
   */
  async createGroup(name: string): Promise<number> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/groups/create`,
      { data: { data: { name } } }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create group: ${error}`);
    }

    const result = await response.json();
    return result.data.id;
  }

  /**
   * Create a role
   */
  async createRole(name: string): Promise<number> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/roles/create`,
      {
        data: {
          data: {
            name,
            isDefault: false,
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to create role: ${error}`);
    }

    const result = await response.json();
    return result.data.id;
  }

  /**
   * Set a role permission for a specific application area
   */
  async setRolePermission(options: {
    roleId: number;
    area: string;
    canAddEdit?: boolean;
    canDelete?: boolean;
    canClose?: boolean;
    canApprove?: boolean;
    canReadSensitive?: boolean;
  }): Promise<void> {
    const response = await this.request.post(
      `${this.baseURL}/api/model/rolePermission/create`,
      {
        data: {
          data: {
            roleId: options.roleId,
            area: options.area,
            canAddEdit: options.canAddEdit ?? false,
            canDelete: options.canDelete ?? false,
            canClose: options.canClose ?? false,
            canApprove: options.canApprove ?? false,
            canReadSensitive: options.canReadSensitive ?? false,
          },
        },
      }
    );

    if (!response.ok()) {
      const error = await response.text();
      throw new Error(`Failed to set role permission: ${error}`);
    }
  }
}
