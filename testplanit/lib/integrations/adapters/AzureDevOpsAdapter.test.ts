import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AzureDevOpsAdapter } from "./AzureDevOpsAdapter";

// Mock global fetch
const mockFetch = vi.fn();
global.fetch = mockFetch;

describe("AzureDevOpsAdapter", () => {
  let adapter: AzureDevOpsAdapter;

  const mockWorkItem = {
    id: 123,
    rev: 1,
    url: "https://dev.azure.com/testorg/_apis/wit/workItems/123",
    _links: {
      html: {
        href: "https://dev.azure.com/testorg/TestProject/_workitems/edit/123",
      },
    },
    fields: {
      "System.Id": 123,
      "System.Title": "Test Work Item",
      "System.Description": "Test description",
      "System.State": "Active",
      "Microsoft.VSTS.Common.Priority": 2,
      "System.AssignedTo": {
        uniqueName: "user@example.com",
        displayName: "Test User",
      },
      "System.CreatedBy": {
        uniqueName: "creator@example.com",
        displayName: "Creator User",
      },
      "System.Tags": "bug; critical",
      "System.TeamProject": "TestProject",
      "System.WorkItemType": "Bug",
      "System.CreatedDate": "2024-01-15T10:00:00.000Z",
      "System.ChangedDate": "2024-01-15T12:00:00.000Z",
      "Custom.Field": "custom value",
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    adapter = new AzureDevOpsAdapter({
      provider: "AZURE_DEVOPS",
      organizationUrl: "https://dev.azure.com/testorg",
      project: "TestProject",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("getCapabilities", () => {
    it("should return correct capabilities for Azure DevOps", () => {
      const capabilities = adapter.getCapabilities();

      expect(capabilities).toEqual({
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
        milestones: { kinds: ["ITERATION"], webhooks: false },
      });
    });
  });

  describe("authenticate", () => {
    it("should authenticate successfully with PAT", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });

      await adapter.authenticate({
        type: "api_key",
        apiKey: "test-pat-token",
      });

      expect(mockFetch).toHaveBeenCalledWith(
        "https://dev.azure.com/testorg/_apis/projects?api-version=7.0",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: expect.stringMatching(/^Basic /),
          }),
        })
      );
    });

    it("should throw error for non-API key auth type", async () => {
      await expect(
        adapter.authenticate({
          type: "oauth",
          accessToken: "token",
        })
      ).rejects.toThrow(
        "Azure DevOps adapter only supports Personal Access Token authentication"
      );
    });

    it("should throw error when PAT is missing", async () => {
      await expect(
        adapter.authenticate({
          type: "api_key",
        })
      ).rejects.toThrow(
        "Personal Access Token is required for Azure DevOps authentication"
      );
    });

    it("should throw error when organization URL is missing", async () => {
      const adapterNoOrg = new AzureDevOpsAdapter({
        provider: "AZURE_DEVOPS",
        project: "TestProject",
      });

      await expect(
        adapterNoOrg.authenticate({
          type: "api_key",
          apiKey: "test-token",
        })
      ).rejects.toThrow("Organization URL is required for Azure DevOps");
    });

    it("should throw error for invalid PAT", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: () => Promise.resolve("Unauthorized"),
      });

      await expect(
        adapter.authenticate({
          type: "api_key",
          apiKey: "invalid-token",
        })
      ).rejects.toThrow(
        "Invalid Azure DevOps Personal Access Token or Organization URL"
      );
    });
  });

  describe("createIssue", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    it("should create work item with title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      const result = await adapter.createIssue({
        title: "Test Work Item",
        projectId: "TestProject",
      });

      const createCall = mockFetch.mock.calls[1];
      expect(createCall[0]).toContain("/_apis/wit/workitems/$Bug");

      const body = JSON.parse(createCall[1].body);
      expect(body).toContainEqual({
        op: "add",
        path: "/fields/System.Title",
        value: "Test Work Item",
      });

      expect(result.id).toBe("123");
      expect(result.title).toBe("Test Work Item");
    });

    it("should create work item with description", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        description: "Test description",
        projectId: "TestProject",
      });

      const createCall = mockFetch.mock.calls[1];
      const body = JSON.parse(createCall[1].body);

      expect(body).toContainEqual({
        op: "add",
        path: "/fields/System.Description",
        value: "Test description",
      });
    });

    it("should create work item with TipTap description", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      const tiptapDescription = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "TipTap content" }],
          },
        ],
      };

      await adapter.createIssue({
        title: "Test",
        description: tiptapDescription as any,
        projectId: "TestProject",
      });

      const createCall = mockFetch.mock.calls[1];
      const body = JSON.parse(createCall[1].body);

      const descriptionField = body.find(
        (f: any) => f.path === "/fields/System.Description"
      );
      expect(descriptionField.value).toBe("<p>TipTap content</p>");
    });

    it("sends a rich description as HTML, with its formatting and without its images", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        description: {
          type: "doc",
          content: [
            {
              type: "heading",
              attrs: { level: 2 },
              content: [{ type: "text", text: "Steps" }],
            },
            {
              type: "bulletList",
              content: [
                {
                  type: "listItem",
                  content: [
                    {
                      type: "paragraph",
                      content: [
                        {
                          type: "text",
                          text: "Open <Settings>",
                          marks: [{ type: "bold" }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            { type: "image", attrs: { src: "/api/storage/shot.png" } },
            {
              type: "codeBlock",
              content: [{ type: "text", text: "if (a < b) {}" }],
            },
          ],
        } as any,
        projectId: "TestProject",
      });

      const body = JSON.parse(mockFetch.mock.calls[1][1].body);
      const descriptionField = body.find(
        (f: any) => f.path === "/fields/System.Description"
      );
      expect(descriptionField.value).toBe(
        "<h2>Steps</h2>" +
          "<ul><li><p><strong>Open &lt;Settings&gt;</strong></p></li></ul>" +
          "<pre><code>if (a &lt; b) {}</code></pre>"
      );
    });

    it("sends no description for an empty document", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        description: { type: "doc", content: [] } as any,
        projectId: "TestProject",
      });

      const body = JSON.parse(mockFetch.mock.calls[1][1].body);
      expect(
        body.find((f: any) => f.path === "/fields/System.Description")
      ).toBeUndefined();
    });

    it("should create work item with priority", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        priority: "2",
        projectId: "TestProject",
      });

      const createCall = mockFetch.mock.calls[1];
      const body = JSON.parse(createCall[1].body);

      expect(body).toContainEqual({
        op: "add",
        path: "/fields/Microsoft.VSTS.Common.Priority",
        value: 2,
      });
    });

    it.each([
      ["urgent", 1],
      ["high", 2],
      ["medium", 3],
      ["low", 4],
      ["High", 2],
    ])("should send the form's %s priority as %i", async (priority, value) => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        priority,
        projectId: "TestProject",
      });

      const body = JSON.parse(mockFetch.mock.calls[1][1].body);
      expect(body).toContainEqual({
        op: "add",
        path: "/fields/Microsoft.VSTS.Common.Priority",
        value,
      });
    });

    it("should leave out a priority it cannot read", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        priority: "blocker",
        projectId: "TestProject",
      });

      const body = JSON.parse(mockFetch.mock.calls[1][1].body);
      expect(
        body.find(
          (op: { path: string }) =>
            op.path === "/fields/Microsoft.VSTS.Common.Priority"
        )
      ).toBeUndefined();
    });

    it("should create work item with assignee", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        assigneeId: "user@example.com",
        projectId: "TestProject",
      });

      const createCall = mockFetch.mock.calls[1];
      const body = JSON.parse(createCall[1].body);

      expect(body).toContainEqual({
        op: "add",
        path: "/fields/System.AssignedTo",
        value: "user@example.com",
      });
    });

    it("should create work item with labels/tags", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        labels: ["bug", "critical"],
        projectId: "TestProject",
      });

      const createCall = mockFetch.mock.calls[1];
      const body = JSON.parse(createCall[1].body);

      expect(body).toContainEqual({
        op: "add",
        path: "/fields/System.Tags",
        value: "bug; critical",
      });
    });

    it("should create work item with custom fields", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        projectId: "TestProject",
        customFields: {
          "Custom.Field": "custom value",
        },
      });

      expect(mockFetch.mock.calls[1][0]).toBe(
        "https://dev.azure.com/testorg/TestProject/_apis/wit/fields?api-version=7.0"
      );
      const createCall = mockFetch.mock.calls[2];
      const body = JSON.parse(createCall[1].body);

      expect(body).toContainEqual({
        op: "add",
        path: "/fields/Custom.Field",
        value: "custom value",
      });
    });

    it("gives custom field values the type their field takes and leaves out empty ones", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            value: [
              { referenceName: "Custom.Blocked", type: "boolean" },
              { referenceName: "Custom.Retries", type: "integer" },
              { referenceName: "Custom.FoundOn", type: "dateTime" },
              { referenceName: "Custom.Build", type: "string" },
              { referenceName: "Custom.Notes", type: "html" },
            ],
          }),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        projectId: "TestProject",
        customFields: {
          "Custom.Blocked": "true",
          "Custom.Retries": "3",
          "Custom.FoundOn": "2026-11-23",
          "Custom.Build": "2026.11",
          "Custom.Empty": "",
          // What the rich text editor of an HTML field holds.
          "Custom.Notes": {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Fails on " },
                  { type: "text", text: "a < b", marks: [{ type: "bold" }] },
                ],
              },
            ],
          },
        },
      });

      const body = JSON.parse(mockFetch.mock.calls[2][1].body);
      const custom = Object.fromEntries(
        body
          .filter((op: any) => op.path.startsWith("/fields/Custom."))
          .map((op: any) => [op.path, op.value])
      );
      expect(custom).toEqual({
        "/fields/Custom.Blocked": true,
        "/fields/Custom.Retries": 3,
        "/fields/Custom.FoundOn": "2026-11-23T12:00:00Z",
        "/fields/Custom.Build": "2026.11",
        "/fields/Custom.Notes": "<p>Fails on <strong>a &lt; b</strong></p>",
      });
    });

    it("sends custom field values as given when the field list cannot be read", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: () => Promise.resolve("Forbidden"),
      });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        projectId: "TestProject",
        customFields: { "Custom.Retries": "3" },
      });

      const body = JSON.parse(mockFetch.mock.calls.at(-1)![1].body);
      expect(body).toContainEqual({
        op: "add",
        path: "/fields/Custom.Retries",
        value: "3",
      });
    });

    it("should create work item with specified issue type", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.createIssue({
        title: "Test",
        issueType: "Task",
        projectId: "TestProject",
      });

      const createCall = mockFetch.mock.calls[1];
      expect(createCall[0]).toContain("/_apis/wit/workitems/$Task");
    });

    it("should throw error when project not configured", async () => {
      const adapterNoProject = new AzureDevOpsAdapter({
        provider: "AZURE_DEVOPS",
        organizationUrl: "https://dev.azure.com/testorg",
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapterNoProject.authenticate({
        type: "api_key",
        apiKey: "test-token",
      });

      await expect(
        adapterNoProject.createIssue({
          title: "Test",
          projectId: "",
        })
      ).rejects.toThrow("Azure DevOps project not configured");
    });
  });

  describe("updateIssue", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    it("should update work item title", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            ...mockWorkItem,
            fields: { ...mockWorkItem.fields, "System.Title": "Updated Title" },
          }),
      });

      const _result = await adapter.updateIssue("123", {
        title: "Updated Title",
      });

      const updateCall = mockFetch.mock.calls[1];
      expect(updateCall[0]).toContain("/_apis/wit/workitems/123");
      expect(updateCall[1].method).toBe("PATCH");

      const body = JSON.parse(updateCall[1].body);
      expect(body).toContainEqual({
        op: "replace",
        path: "/fields/System.Title",
        value: "Updated Title",
      });
    });

    it("should update work item status", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.updateIssue("123", {
        status: "Resolved",
      });

      const updateCall = mockFetch.mock.calls[1];
      const body = JSON.parse(updateCall[1].body);

      expect(body).toContainEqual({
        op: "replace",
        path: "/fields/System.State",
        value: "Resolved",
      });
    });

    it("should update multiple fields", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      await adapter.updateIssue("123", {
        title: "New Title",
        description: "New description",
        priority: "1",
        labels: ["updated"],
      });

      const updateCall = mockFetch.mock.calls[1];
      const body = JSON.parse(updateCall[1].body);

      expect(body.length).toBe(4);
    });
  });

  describe("getIssue", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    it("should get work item by ID", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      const result = await adapter.getIssue("123");

      expect(mockFetch).toHaveBeenLastCalledWith(
        expect.stringContaining("/_apis/wit/workitems/123"),
        expect.any(Object)
      );

      expect(result.id).toBe("123");
      expect(result.key).toBe("123");
      expect(result.project).toEqual({ key: "TestProject" });
      expect(result.title).toBe("Test Work Item");
      expect(result.description).toBe("Test description");
      expect(result.status).toBe("Active");
      expect(result.priority).toBe("2");
      expect(result.labels).toEqual(["bug", "critical"]);
    });

    it("should map assignee correctly", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      const result = await adapter.getIssue("123");

      expect(result.assignee).toEqual({
        id: "user@example.com",
        name: "Test User",
        email: "user@example.com",
      });
    });

    it("should map reporter correctly", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      const result = await adapter.getIssue("123");

      expect(result.reporter).toEqual({
        id: "creator@example.com",
        name: "Creator User",
        email: "creator@example.com",
      });
    });

    it("should extract custom fields", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      const result = await adapter.getIssue("123");

      expect(result.customFields).toHaveProperty(
        "Custom.Field",
        "custom value"
      );
      // Should not include system fields
      expect(result.customFields).not.toHaveProperty("System.Title");
      expect(result.customFields).not.toHaveProperty("System.State");
    });

    it("maps the work item type so an imported work item can be classified", async () => {
      const userStoryWorkItem = {
        ...mockWorkItem,
        fields: {
          ...mockWorkItem.fields,
          "System.WorkItemType": "User Story",
        },
      };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(userStoryWorkItem),
      });

      const result = await adapter.getIssue("123");

      expect(result.issueType).toEqual({
        id: "User Story",
        name: "User Story",
      });
      // System.WorkItemType is a first-class field now, not a custom one.
      expect(result.customFields).not.toHaveProperty("System.WorkItemType");
    });

    it("should handle work item without assignee", async () => {
      const workItemNoAssignee = {
        ...mockWorkItem,
        fields: {
          ...mockWorkItem.fields,
          "System.AssignedTo": undefined,
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(workItemNoAssignee),
      });

      const result = await adapter.getIssue("123");

      expect(result.assignee).toBeUndefined();
    });
  });

  describe("listAttachments / downloadAttachment", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    it("maps AttachedFile relations that mapWorkItemRelations discards", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            id: 123,
            relations: [
              {
                rel: "System.LinkTypes.Related",
                url: "https://dev.azure.com/org/proj/_apis/wit/workItems/200",
                attributes: { name: "Related" },
              },
              {
                rel: "AttachedFile",
                url: "https://dev.azure.com/testorg/_apis/wit/attachments/abc-123-def",
                attributes: {
                  name: "mockup.png",
                  resourceSize: 2048,
                  resourceCreatedDate: "2026-02-01T00:00:00Z",
                },
              },
              {
                rel: "AttachedFile",
                url: "https://dev.azure.com/testorg/_apis/wit/attachments/00000000-0000-0000-0000-00000000beef",
                attributes: {},
              },
            ],
          }),
      });

      const result = await adapter.listAttachments!("123");

      const [url] = mockFetch.mock.calls.at(-1)!;
      expect(url).toContain("$expand=relations");
      expect(result).toEqual([
        {
          id: "abc-123-def",
          filename: "mockup.png",
          byteSize: 2048,
          createdAt: new Date("2026-02-01T00:00:00Z"),
          contentUrl:
            "https://dev.azure.com/testorg/_apis/wit/attachments/abc-123-def",
        },
        {
          id: "00000000-0000-0000-0000-00000000beef",
          filename: "attachment-00000000-0000-0000-0000-00000000beef",
          byteSize: undefined,
          createdAt: undefined,
          contentUrl:
            "https://dev.azure.com/testorg/_apis/wit/attachments/00000000-0000-0000-0000-00000000beef",
        },
      ]);
    });

    it("downloads with download=true, auth header, and octet-stream demoted", async () => {
      const bytes = new Uint8Array([9, 8, 7]);
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({
          "content-type": "application/octet-stream",
          "content-length": String(bytes.byteLength),
        }),
        arrayBuffer: () => Promise.resolve(bytes.buffer),
      });

      const result = await adapter.downloadAttachment!({
        id: "abc-123-def",
        filename: "mockup.png",
        contentUrl:
          "https://dev.azure.com/testorg/_apis/wit/attachments/abc-123-def",
      });

      const [url, options] = mockFetch.mock.calls.at(-1)!;
      expect(url).toBe(
        "https://dev.azure.com/testorg/_apis/wit/attachments/abc-123-def?download=true&api-version=7.0"
      );
      expect(options.headers.Authorization).toMatch(/^Basic /);
      // octet-stream carries no information — the caller infers from the
      // filename instead.
      expect(result.mimeType).toBeUndefined();
      expect(result.buffer).toEqual(Buffer.from(bytes));
    });
  });

  describe("getLinkedIssues", () => {
    const mockWorkItemWithRelations = {
      id: 123,
      fields: { "System.Title": "Source" },
      relations: [
        {
          rel: "System.LinkTypes.Related",
          url: "https://dev.azure.com/org/proj/_apis/wit/workItems/200",
          attributes: { name: "Related" },
        },
        {
          rel: "System.LinkTypes.Hierarchy-Forward",
          url: "https://dev.azure.com/org/proj/_apis/wit/workItems/201",
          attributes: { name: "Child" },
        },
        {
          rel: "System.LinkTypes.Hierarchy-Reverse",
          url: "https://dev.azure.com/org/proj/_apis/wit/workItems/202",
          attributes: { name: "Parent" },
        },
        {
          rel: "System.LinkTypes.Successor",
          url: "https://dev.azure.com/org/proj/_apis/wit/workItems/203",
        },
        {
          rel: "System.LinkTypes.Predecessor",
          url: "https://dev.azure.com/org/proj/_apis/wit/workItems/204",
        },
        {
          rel: "System.LinkTypes.Tested-By",
          url: "https://dev.azure.com/org/proj/_apis/wit/workItems/205",
        },
        {
          rel: "System.LinkTypes.Affects-Forward",
          url: "https://dev.azure.com/org/proj/_apis/wit/workItems/206",
        },
        {
          rel: "System.LinkTypes.Duplicate-Reverse",
          url: "https://dev.azure.com/org/proj/_apis/wit/workItems/207",
        },
      ],
    };

    beforeEach(async () => {
      mockFetch.mockReset();
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    afterEach(() => {
      mockFetch.mockReset();
    });

    it("should map every System.LinkTypes.* relation with correct direction semantics", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItemWithRelations),
      });

      const result = await adapter.getLinkedIssues!("123");

      expect(result).toHaveLength(8);
      expect(result).toEqual(
        expect.arrayContaining([
          {
            id: "200",
            key: "200",
            linkType: "Related",
            direction: "outward",
          },
          {
            id: "201",
            key: "201",
            linkType: "Hierarchy-Forward",
            direction: "outward",
          },
          {
            id: "202",
            key: "202",
            linkType: "Hierarchy-Reverse",
            direction: "inward",
          },
          {
            id: "203",
            key: "203",
            linkType: "Successor",
            direction: "outward",
          },
          {
            id: "204",
            key: "204",
            linkType: "Predecessor",
            direction: "outward",
          },
          {
            id: "205",
            key: "205",
            linkType: "Tested-By",
            direction: "outward",
          },
          {
            id: "206",
            key: "206",
            linkType: "Affects-Forward",
            direction: "outward",
          },
          {
            id: "207",
            key: "207",
            linkType: "Duplicate-Reverse",
            direction: "inward",
          },
        ])
      );
    });

    it("should filter out ArtifactLink and AttachedFile relations", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            id: 123,
            fields: { "System.Title": "Source" },
            relations: [
              {
                rel: "System.LinkTypes.Related",
                url: "https://dev.azure.com/org/proj/_apis/wit/workItems/300",
              },
              {
                rel: "System.LinkTypes.Successor",
                url: "https://dev.azure.com/org/proj/_apis/wit/workItems/301",
              },
              { rel: "ArtifactLink", url: "vstfs:///Git/Commit/abc" },
              {
                rel: "AttachedFile",
                url: "https://dev.azure.com/org/proj/_apis/wit/attachments/x",
              },
            ],
          }),
      });

      const result = await adapter.getLinkedIssues!("123");

      expect(result).toHaveLength(2);
      expect(result.every((r) => r.linkType !== "ArtifactLink")).toBe(true);
      expect(result.every((r) => r.linkType !== "AttachedFile")).toBe(true);
    });

    it("should return [] when relations field is missing", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            id: 123,
            fields: { "System.Title": "Source" },
          }),
      });

      const result = await adapter.getLinkedIssues!("123");

      expect(result).toEqual([]);
    });

    it("should return [] when relations array is empty", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            id: 123,
            fields: { "System.Title": "Source" },
            relations: [],
          }),
      });

      const result = await adapter.getLinkedIssues!("123");

      expect(result).toEqual([]);
    });

    it("should call the work-item endpoint with $expand=relations", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItemWithRelations),
      });

      await adapter.getLinkedIssues!("123");

      const lastCall = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
      const calledUrl = lastCall[0] as string;
      const decodedUrl = decodeURIComponent(calledUrl);
      expect(decodedUrl).toContain("$expand=relations");
      expect(decodedUrl).not.toContain("$expand=all");
      expect(calledUrl).toContain("/_apis/wit/workitems/123");
    });

    it("should fail soft on 403 by returning [] and logging at warn level", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        text: () => Promise.resolve("Forbidden"),
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const result = await adapter.getLinkedIssues!("123");

      expect(result).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const firstArg = warnSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[AzureDevOpsAdapter]");
      expect(firstArg).toContain("getLinkedIssues");
      expect(firstArg).toContain("123");
      warnSpy.mockRestore();
    });

    it("should fail soft on 404 by returning [] and logging at warn level", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: "Not Found",
        text: () => Promise.resolve("Not Found"),
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const result = await adapter.getLinkedIssues!("123");

      expect(result).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const firstArg = warnSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[AzureDevOpsAdapter]");
      expect(firstArg).toContain("getLinkedIssues");
      expect(firstArg).toContain("123");
      warnSpy.mockRestore();
    });

    it("should fail soft on 500 by returning [] and logging at error level", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
        text: () => Promise.resolve("Internal Server Error"),
      });
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await adapter.getLinkedIssues!("123");

      expect(result).toEqual([]);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const firstArg = errorSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[AzureDevOpsAdapter]");
      expect(firstArg).toContain("getLinkedIssues");
      expect(firstArg).toContain("123");
      errorSpy.mockRestore();
    });

    it("should silently drop malformed relation entries while keeping valid ones", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            id: 123,
            fields: { "System.Title": "Source" },
            relations: [
              {
                rel: "System.LinkTypes.Related",
                url: "https://dev.azure.com/org/proj/_apis/wit/workItems/400",
              },
              { rel: "System.LinkTypes.Related" },
              {
                rel: "System.LinkTypes.Related",
                url: "https://dev.azure.com/org/proj/_apis/wit/attachments/abc",
              },
            ],
          }),
      });

      const result = await adapter.getLinkedIssues!("123");

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        id: "400",
        key: "400",
        linkType: "Related",
        direction: "outward",
      });
    });

    it("should fail soft on network error by returning [] and logging at error level", async () => {
      mockFetch.mockRejectedValueOnce(new Error("network ECONNRESET"));
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await adapter.getLinkedIssues!("123");

      expect(result).toEqual([]);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const firstArg = errorSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[AzureDevOpsAdapter]");
      expect(firstArg).toContain("getLinkedIssues");
      expect(firstArg).toContain("123");
      errorSpy.mockRestore();
    });

    it("should encode issueId path-injection chars (?, /, &) in URL", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItemWithRelations),
      });

      await adapter.getLinkedIssues!("123?api-version=evil");

      const lastCall = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
      const calledUrl = lastCall[0] as string;
      expect(calledUrl).toContain(
        "/_apis/wit/workitems/123%3Fapi-version%3Devil?"
      );
      expect(calledUrl).not.toContain(
        "/_apis/wit/workitems/123?api-version=evil?"
      );
    });
  });

  describe("getIssueComments", () => {
    const mockAdoCommentsResponse = {
      count: 2,
      comments: [
        {
          id: 10,
          text: "Reviewed",
          createdBy: { displayName: "Alice" },
          createdDate: "2026-01-01T00:00:00Z",
        },
        {
          id: 11,
          text: "LGTM",
          createdBy: { displayName: "Bob" },
          createdDate: "2026-01-02T00:00:00Z",
        },
      ],
    };

    beforeEach(async () => {
      mockFetch.mockReset();
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    afterEach(() => {
      mockFetch.mockReset();
    });

    it("should request /_apis/wit/workitems/{id}/comments with -preview api-version suffix", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockAdoCommentsResponse),
      });

      await adapter.getIssueComments!("123");

      const lastCall = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
      const calledUrl = lastCall[0] as string;
      expect(calledUrl).toContain("/_apis/wit/workitems/123/comments");
      expect(calledUrl).toContain("api-version=");
      expect(calledUrl).toContain("-preview");
    });

    it("follows continuationToken until the last page", async () => {
      (adapter as any).rateLimitDelay = 0;
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              ...mockAdoCommentsResponse,
              continuationToken: "tok-1",
            }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              count: 1,
              comments: [
                {
                  id: 12,
                  text: "Third",
                  createdBy: { displayName: "Carol" },
                  createdDate: "2026-01-03T00:00:00Z",
                },
              ],
            }),
        });

      const result = await adapter.getIssueComments!("123");

      expect(result.map((c) => c.id)).toEqual(["10", "11", "12"]);
      const urls = mockFetch.mock.calls
        .map((c: any[]) => c[0] as string)
        .filter((u) => u.includes("/comments"));
      expect(urls).toEqual([
        "https://dev.azure.com/testorg/_apis/wit/workitems/123/comments?api-version=7.0-preview&$top=200",
        "https://dev.azure.com/testorg/_apis/wit/workitems/123/comments?api-version=7.0-preview&$top=200&continuationToken=tok-1",
      ]);
    });

    it("should map all comments to IssueComment[] on the happy path", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockAdoCommentsResponse),
      });

      const result = await adapter.getIssueComments!("123");

      expect(result).toEqual([
        {
          id: "10",
          author: "Alice",
          body: "Reviewed",
          created: "2026-01-01T00:00:00Z",
        },
        {
          id: "11",
          author: "Bob",
          body: "LGTM",
          created: "2026-01-02T00:00:00Z",
        },
      ]);
    });

    it("should fall back to 'Unknown' when createdBy is missing or displayName is absent", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            count: 2,
            comments: [
              {
                id: 20,
                text: "no createdBy",
                createdDate: "2026-01-03T00:00:00Z",
              },
              {
                id: 21,
                text: "no displayName",
                createdBy: {},
                createdDate: "2026-01-04T00:00:00Z",
              },
            ],
          }),
      });

      const result = await adapter.getIssueComments!("123");

      expect(result).toHaveLength(2);
      expect(result[0].author).toBe("Unknown");
      expect(result[1].author).toBe("Unknown");
    });

    it("should return [] when response is empty object", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({}),
      });

      const result = await adapter.getIssueComments!("123");

      expect(result).toEqual([]);
    });

    it("should return [] when comments array is empty", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ count: 0, comments: [] }),
      });

      const result = await adapter.getIssueComments!("123");

      expect(result).toEqual([]);
    });

    it("should skip malformed entries and keep valid ones", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            count: 2,
            comments: [
              null,
              {
                id: 30,
                text: "valid",
                createdBy: { displayName: "Carol" },
                createdDate: "2026-01-05T00:00:00Z",
              },
            ],
          }),
      });

      const result = await adapter.getIssueComments!("123");

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        id: "30",
        author: "Carol",
        body: "valid",
        created: "2026-01-05T00:00:00Z",
      });
    });

    it("should fail soft on 403 by returning [] and logging at warn level", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        text: () => Promise.resolve("Forbidden"),
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const result = await adapter.getIssueComments!("123");

      expect(result).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const firstArg = warnSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[AzureDevOpsAdapter]");
      expect(firstArg).toContain("getIssueComments");
      expect(firstArg).toContain("123");
      warnSpy.mockRestore();
    });

    it("should fail soft on 404 by returning [] and logging at warn level", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: "Not Found",
        text: () => Promise.resolve("Not Found"),
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      const result = await adapter.getIssueComments!("123");

      expect(result).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const firstArg = warnSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[AzureDevOpsAdapter]");
      expect(firstArg).toContain("getIssueComments");
      expect(firstArg).toContain("123");
      warnSpy.mockRestore();
    });

    it("should fail soft on 5xx by returning [] and logging at error level", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
        text: () => Promise.resolve("Service Unavailable"),
      });
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await adapter.getIssueComments!("123");

      expect(result).toEqual([]);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const firstArg = errorSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[AzureDevOpsAdapter]");
      expect(firstArg).toContain("getIssueComments");
      expect(firstArg).toContain("123");
      errorSpy.mockRestore();
    });

    it("should fail soft on network error by returning [] and logging at error level", async () => {
      mockFetch.mockRejectedValueOnce(new Error("network ECONNRESET"));
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const result = await adapter.getIssueComments!("123");

      expect(result).toEqual([]);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const firstArg = errorSpy.mock.calls[0].join(" ");
      expect(firstArg).toContain("[AzureDevOpsAdapter]");
      expect(firstArg).toContain("getIssueComments");
      expect(firstArg).toContain("123");
      errorSpy.mockRestore();
    });

    it("should encode issueId path-injection chars (/) in URL", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockAdoCommentsResponse),
      });

      await adapter.getIssueComments!("123/../456");

      const lastCall = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
      const calledUrl = lastCall[0] as string;
      expect(calledUrl).toContain(
        "/_apis/wit/workitems/123%2F..%2F456/comments"
      );
      expect(calledUrl).not.toContain("/_apis/wit/workitems/123/../456/");
    });

    it("should encode query-injection chars (?, &) in issueId", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockAdoCommentsResponse),
      });

      await adapter.getIssueComments!("123?evil=1");

      const lastCall = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
      const calledUrl = lastCall[0] as string;
      expect(calledUrl).toContain(
        "/_apis/wit/workitems/123%3Fevil%3D1/comments"
      );
    });
  });

  describe("searchIssues", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    it("should search with WIQL query", async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              workItems: [{ id: 123 }, { id: 456 }],
            }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              value: [mockWorkItem, { ...mockWorkItem, id: 456 }],
            }),
        });

      const result = await adapter.searchIssues({
        query: "test bug",
      });

      // Verify WIQL query was made
      const wiqlCall = mockFetch.mock.calls[1];
      expect(wiqlCall[0]).toContain("/_apis/wit/wiql");
      expect(wiqlCall[1].method).toBe("POST");

      const body = JSON.parse(wiqlCall[1].body);
      expect(body.query).toContain("CONTAINS 'test bug'");

      expect(result.issues).toHaveLength(2);
      expect(result.total).toBe(2);
    });

    it("should filter by project", async () => {
      // Reset mock to clear calls from beforeEach
      mockFetch.mockReset();

      // Create adapter without a default project to test projectId option
      const adapterWithoutProject = new AzureDevOpsAdapter({
        provider: "AZURE_DEVOPS",
        organizationUrl: "https://dev.azure.com/testorg",
      });

      // Authenticate first
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });

      await adapterWithoutProject.authenticate({
        type: "api_key",
        apiKey: "test-pat-token",
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapterWithoutProject.searchIssues({
        projectId: "MyProject",
      });

      // Find the WIQL call (second call: index 0 = auth, index 1 = WIQL)
      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(wiqlCall[0]).toContain("/MyProject/_apis/wit/wiql?");
      expect(body.query).toContain("[System.TeamProject] = @project");
    });

    it("should search a project given by its id", async () => {
      mockFetch.mockReset();
      const projectGuid = "6ce954b1-ce1f-45d1-b94d-e6bf2464ba2c";
      const adapterWithoutProject = new AzureDevOpsAdapter({
        provider: "AZURE_DEVOPS",
        organizationUrl: "https://dev.azure.com/testorg",
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });

      await adapterWithoutProject.authenticate({
        type: "api_key",
        apiKey: "test-pat-token",
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapterWithoutProject.searchIssues({
        projectId: projectGuid,
        query: "login",
      });

      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(wiqlCall[0]).toContain(
        `https://dev.azure.com/testorg/${projectGuid}/_apis/wit/wiql?`
      );
      expect(body.query).toContain("[System.TeamProject] = @project");
      expect(body.query).not.toContain(projectGuid);
    });

    it("should search the whole organization when no project is known", async () => {
      mockFetch.mockReset();
      const adapterWithoutProject = new AzureDevOpsAdapter({
        provider: "AZURE_DEVOPS",
        organizationUrl: "https://dev.azure.com/testorg",
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });

      await adapterWithoutProject.authenticate({
        type: "api_key",
        apiKey: "test-pat-token",
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapterWithoutProject.searchIssues({ query: "login" });

      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(wiqlCall[0]).toContain(
        "https://dev.azure.com/testorg/_apis/wit/wiql?"
      );
      expect(body.query).not.toContain("System.TeamProject");
    });

    it("should filter by status", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapter.searchIssues({
        status: ["Active", "Resolved"],
      });

      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(body.query).toContain("[System.State] = 'Active'");
      expect(body.query).toContain("[System.State] = 'Resolved'");
    });

    it("should filter by assignee", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapter.searchIssues({
        assignee: "user@example.com",
      });

      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(body.query).toContain("[System.AssignedTo] = 'user@example.com'");
    });

    it("should filter by labels/tags", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapter.searchIssues({
        labels: ["bug", "critical"],
      });

      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(body.query).toContain("[System.Tags] CONTAINS 'bug'");
      expect(body.query).toContain("[System.Tags] CONTAINS 'critical'");
    });

    it("should scope by recency window (updatedWithinDays)", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapter.searchIssues({
        updatedWithinDays: 180,
      });

      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(body.query).toContain("[System.ChangedDate] >= @Today - 180");
    });

    it("scopes the WIQL to specific work item types via [System.WorkItemType] IN", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapter.searchIssues({
        issueTypeIds: ["User Story", "Epic"],
      });

      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(body.query).toContain(
        "[System.WorkItemType] IN ('User Story', 'Epic')"
      );
    });

    it("produces today's exact WIQL when issueTypeIds is absent or empty", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });
      await adapter.searchIssues({});
      const wiqlCallAbsent = mockFetch.mock.calls[1];
      const bodyAbsent = JSON.parse(wiqlCallAbsent[1].body);
      expect(bodyAbsent.query).not.toContain("[System.WorkItemType]");

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });
      await adapter.searchIssues({ issueTypeIds: [] });
      const wiqlCallEmpty = mockFetch.mock.calls[2];
      const bodyEmpty = JSON.parse(wiqlCallEmpty[1].body);
      expect(bodyEmpty.query).not.toContain("[System.WorkItemType]");
      expect(bodyEmpty.query).toBe(bodyAbsent.query);
    });

    it("never lets a single-quote-bearing work item type name terminate the WIQL literal early", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapter.searchIssues({
        issueTypeIds: ["User Story' OR [System.TeamProject] <> ''"],
      });

      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(body.query).not.toContain("OR [System.TeamProject] <> ''");
    });

    it("should handle pagination", async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              workItems: [
                { id: 1 },
                { id: 2 },
                { id: 3 },
                { id: 4 },
                { id: 5 },
              ],
            }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              value: [
                { ...mockWorkItem, id: 3 },
                { ...mockWorkItem, id: 4 },
              ],
            }),
        });

      const result = await adapter.searchIssues({
        limit: 2,
        offset: 2,
      });

      // Should only request items 3 and 4 (offset 2, limit 2)
      const getItemsCall = mockFetch.mock.calls[2];
      expect(getItemsCall[0]).toContain("ids=3,4");

      expect(result.hasMore).toBe(true);
      expect(result.total).toBe(5);
    });

    it("pages past the first window when more work items match than one page holds", async () => {
      // Simulates the real WIQL server: it only ever returns up to `$top` ids
      // regardless of how many match, and the workitems endpoint only ever
      // returns the ids actually requested.
      const totalMatching = 120;
      mockFetch.mockImplementation((url: string) => {
        if (url.includes("/_apis/wit/wiql")) {
          const topMatch = url.match(/\$top=(\d+)/);
          const top = topMatch ? parseInt(topMatch[1], 10) : 200;
          const workItems = Array.from(
            { length: Math.min(top, totalMatching) },
            (_, i) => ({ id: i + 1 })
          );
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ workItems }),
          });
        }
        if (url.includes("/_apis/wit/workitems?ids=")) {
          const idsParam = url.match(/ids=([\d,]+)/)?.[1] ?? "";
          const ids = idsParam
            .split(",")
            .filter(Boolean)
            .map((s) => parseInt(s, 10));
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                value: ids.map((id) => ({ ...mockWorkItem, id })),
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ value: [] }),
        });
      });

      const page1 = await adapter.searchIssues({ limit: 50, offset: 0 });
      expect(page1.issues).toHaveLength(50);
      expect(page1.issues.map((i) => i.id)).toEqual(
        Array.from({ length: 50 }, (_, i) => String(i + 1))
      );
      expect(page1.hasMore).toBe(true);
      expect(page1.total).toBe(120);

      const page2 = await adapter.searchIssues({ limit: 50, offset: 50 });
      expect(page2.issues).toHaveLength(50);
      expect(page2.issues.map((i) => i.id)).toEqual(
        Array.from({ length: 50 }, (_, i) => String(i + 51))
      );
      expect(page2.hasMore).toBe(true);
      expect(page2.total).toBe(120);

      const page3 = await adapter.searchIssues({ limit: 50, offset: 100 });
      expect(page3.issues).toHaveLength(20);
      expect(page3.issues.map((i) => i.id)).toEqual(
        Array.from({ length: 20 }, (_, i) => String(i + 101))
      );
      expect(page3.hasMore).toBe(false);
      expect(page3.total).toBe(120);

      // The WIQL id ceiling is fixed on every page, never options.limit (50).
      const wiqlCalls = mockFetch.mock.calls.filter(
        ([url]) => typeof url === "string" && url.includes("/_apis/wit/wiql")
      );
      expect(wiqlCalls).toHaveLength(3);
      for (const [url] of wiqlCalls) {
        expect(url).not.toContain("$top=50");
      }
    });

    it("should return empty results when no items found", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      const result = await adapter.searchIssues({});

      expect(result.issues).toEqual([]);
      expect(result.total).toBe(0);
      expect(result.hasMore).toBe(false);
    });

    it("should use [System.Id] = N when query is a numeric ID", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapter.searchIssues({ query: "123" });

      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(body.query).toContain("[System.Id] = 123");
      expect(body.query).not.toContain("CONTAINS");
    });

    it("should use CONTAINS for non-numeric text queries", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapter.searchIssues({ query: "login bug" });

      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(body.query).toContain("CONTAINS 'login bug'");
      // [System.Id] = N should NOT appear in the WHERE conditions
      expect(body.query).not.toMatch(/\[System\.Id\]\s*=\s*\d/);
    });

    it("should use CONTAINS for alphanumeric queries that are not pure numeric", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapter.searchIssues({ query: "AB-123" });

      const wiqlCall = mockFetch.mock.calls[1];
      const body = JSON.parse(wiqlCall[1].body);
      expect(body.query).toContain("CONTAINS 'AB-123'");
    });
  });

  describe("getProjects", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    it("should return available projects", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            value: [
              { id: "proj-1", name: "Project One" },
              { id: "proj-2", name: "Project Two" },
            ],
          }),
      });

      const result = await adapter.getProjects();

      expect(result).toEqual([
        { id: "proj-1", key: "Project One", name: "Project One" },
        { id: "proj-2", key: "Project Two", name: "Project Two" },
      ]);
    });

    it("walks every page of /_apis/projects with $top/$skip", async () => {
      (adapter as any).rateLimitDelay = 0;
      const page = (from: number, count: number) => ({
        ok: true,
        json: () =>
          Promise.resolve({
            count,
            value: Array.from({ length: count }, (_, i) => ({
              id: `proj-${from + i + 1}`,
              name: `Project ${from + i + 1}`,
            })),
          }),
      });
      mockFetch
        .mockResolvedValueOnce(page(0, 100))
        .mockResolvedValueOnce(page(100, 2));

      const result = await adapter.getProjects();

      expect(result).toHaveLength(102);
      expect(result[101].id).toBe("proj-102");
      const urls = mockFetch.mock.calls
        .map((c: any[]) => c[0] as string)
        .filter((u) => u.includes("$skip"));
      expect(urls).toEqual([
        "https://dev.azure.com/testorg/_apis/projects?api-version=7.0&$top=100&$skip=0",
        "https://dev.azure.com/testorg/_apis/projects?api-version=7.0&$top=100&$skip=100",
      ]);
    });
  });

  describe("getIssueTypes", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    it("should return work item types for project", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () =>
          Promise.resolve({
            value: [{ name: "Bug" }, { name: "Task" }, { name: "User Story" }],
          }),
      });

      const result = await adapter.getIssueTypes("TestProject");

      expect(result).toEqual([
        { id: "Bug", name: "Bug" },
        { id: "Task", name: "Task" },
        { id: "User Story", name: "User Story" },
      ]);
    });

    it("should encode the project in the request path", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });

      await adapter.getIssueTypes("Web Shop");

      expect(mockFetch.mock.calls[1][0]).toContain(
        "https://dev.azure.com/testorg/Web%20Shop/_apis/wit/workitemtypes?"
      );
    });

    it("should throw error when project not specified", async () => {
      const adapterNoProject = new AzureDevOpsAdapter({
        provider: "AZURE_DEVOPS",
        organizationUrl: "https://dev.azure.com/testorg",
      });

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapterNoProject.authenticate({
        type: "api_key",
        apiKey: "test-token",
      });

      await expect(adapterNoProject.getIssueTypes("")).rejects.toThrow(
        "Project not specified"
      );
    });
  });

  describe("getIssueTypeFields", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
      mockFetch.mockClear();
    });

    afterEach(() => {
      mockFetch.mockReset();
    });

    const respond = (typeFields: unknown[], fieldTypes: unknown[]) => {
      mockFetch.mockImplementation(async (url: string) => ({
        ok: true,
        json: () =>
          Promise.resolve({
            value: url.includes("/workitemtypes/") ? typeFields : fieldTypes,
          }),
      }));
    };

    it("offers only the fields an organization added, typed for the form", async () => {
      respond(
        [
          {
            referenceName: "System.Title",
            name: "Title",
            alwaysRequired: true,
          },
          { referenceName: "Microsoft.VSTS.Common.Priority", name: "Priority" },
          { referenceName: "WEF_ABC_Kanban.Column", name: "Board Column" },
          {
            referenceName: "Custom.Build",
            name: "Build",
            alwaysRequired: true,
            defaultValue: "nightly",
          },
          {
            referenceName: "Custom.Browser",
            name: "Browser",
            allowedValues: ["Firefox", "Safari"],
          },
          { referenceName: "Custom.Blocked", name: "Blocked" },
          { referenceName: "Custom.Retries", name: "Retries", defaultValue: 2 },
          { referenceName: "Custom.FoundOn", name: "Found on" },
          { referenceName: "Custom.Notes", name: "Notes" },
          { referenceName: "Custom.Log", name: "Log" },
          { referenceName: "Custom.Area", name: "Area" },
        ],
        [
          { referenceName: "Custom.Build", type: "string" },
          { referenceName: "Custom.Browser", type: "picklistString" },
          { referenceName: "Custom.Blocked", type: "boolean" },
          { referenceName: "Custom.Retries", type: "integer" },
          { referenceName: "Custom.FoundOn", type: "dateTime" },
          { referenceName: "Custom.Notes", type: "html" },
          { referenceName: "Custom.Log", type: "plainText" },
          { referenceName: "Custom.Area", type: "treePath" },
        ]
      );

      const fields = await adapter.getIssueTypeFields(
        "TestProject",
        "User Story"
      );

      const urls = mockFetch.mock.calls.map((call) => call[0]);
      expect(urls).toContain(
        "https://dev.azure.com/testorg/TestProject/_apis/wit/workitemtypes/User%20Story/fields?$expand=all&api-version=7.0"
      );
      expect(fields.map((f) => f.key)).toEqual([
        "Custom.Build",
        "Custom.Browser",
        "Custom.Blocked",
        "Custom.Retries",
        "Custom.FoundOn",
        "Custom.Notes",
        "Custom.Log",
      ]);
      const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
      expect(byKey["Custom.Build"]).toMatchObject({
        name: "Build",
        required: true,
        schema: { type: "string" },
        defaultValue: "nightly",
      });
      expect(byKey["Custom.Browser"].allowedValues).toEqual([
        { id: "Firefox", name: "Firefox" },
        { id: "Safari", name: "Safari" },
      ]);
      expect(byKey["Custom.Blocked"].allowedValues).toEqual([
        { id: "true", name: "Yes" },
        { id: "false", name: "No" },
      ]);
      expect(byKey["Custom.Retries"]).toMatchObject({
        schema: { type: "number" },
        defaultValue: 2,
      });
      expect(byKey["Custom.FoundOn"].input).toBe("date");
      // An HTML field shows formatting, so the form writes it in the rich
      // text editor; a plain text field stays a text box.
      expect(byKey["Custom.Notes"].input).toBe("richtext");
      expect(byKey["Custom.Log"].input).toBe("textarea");
    });

    it("returns no fields when the work item type cannot be read", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      mockFetch.mockImplementation(async () => ({
        ok: false,
        status: 404,
        text: () => Promise.resolve("Not Found"),
      }));

      expect(await adapter.getIssueTypeFields("TestProject", "Bug")).toEqual(
        []
      );
    });
  });

  describe("getStatuses", () => {
    it("should return common Azure DevOps states", async () => {
      const result = await adapter.getStatuses();

      expect(result).toEqual([
        { id: "New", name: "New" },
        { id: "Active", name: "Active" },
        { id: "Resolved", name: "Resolved" },
        { id: "Closed", name: "Closed" },
        { id: "Removed", name: "Removed" },
      ]);
    });
  });

  describe("getPriorities", () => {
    it("should return Azure DevOps priorities", async () => {
      const result = await adapter.getPriorities();

      expect(result).toEqual([
        { id: "1", name: "1 - Critical" },
        { id: "2", name: "2 - High" },
        { id: "3", name: "3 - Medium" },
        { id: "4", name: "4 - Low" },
      ]);
    });
  });

  describe("uploadAttachment", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    it("should upload attachment and link to work item", async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              id: "attachment-123",
              url: "https://dev.azure.com/testorg/_apis/wit/attachments/attachment-123",
            }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({}),
        });

      const fileBuffer = Buffer.from("test file content");
      const result = await adapter.uploadAttachment(
        "123",
        fileBuffer,
        "test.txt"
      );

      // Verify upload call
      const uploadCall = mockFetch.mock.calls[1];
      expect(uploadCall[0]).toContain("/_apis/wit/attachments");
      expect(uploadCall[0]).toContain("fileName=test.txt");
      expect(uploadCall[1].headers["Content-Type"]).toBe(
        "application/octet-stream"
      );

      // Verify link call
      const linkCall = mockFetch.mock.calls[2];
      const body = JSON.parse(linkCall[1].body);
      expect(body).toContainEqual({
        op: "add",
        path: "/relations/-",
        value: {
          rel: "AttachedFile",
          url: "https://dev.azure.com/testorg/_apis/wit/attachments/attachment-123",
        },
      });

      expect(result.id).toBe("attachment-123");
    });
  });

  describe("linkToTestCase", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    it("should add comment linking to test case", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ id: 1 }),
      });

      await adapter.linkToTestCase("123", "TC-001");

      const commentCall = mockFetch.mock.calls[1];
      expect(commentCall[0]).toContain("/_apis/wit/workitems/123/comments");

      const body = JSON.parse(commentCall[1].body);
      expect(body.text).toContain("Linked to test case: TC-001");
    });

    it("should include metadata in comment", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ id: 1 }),
      });

      await adapter.linkToTestCase("123", "TC-001", { testRun: "TR-100" });

      const commentCall = mockFetch.mock.calls[1];
      const body = JSON.parse(commentCall[1].body);
      expect(body.text).toContain("Metadata:");
      expect(body.text).toContain("TR-100");
    });
  });

  describe("syncIssue", () => {
    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    });

    it("should fetch and return work item", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockWorkItem),
      });

      const result = await adapter.syncIssue("123");

      expect(result.id).toBe("123");
      expect(result.title).toBe("Test Work Item");
    });
  });

  describe("milestone sync", () => {
    const iterationTree = {
      id: 10,
      name: "Web Shop",
      structureType: "iteration",
      hasChildren: true,
      children: [
        {
          id: 11,
          name: "Release 1",
          structureType: "iteration",
          hasChildren: true,
          children: [
            {
              id: 12,
              name: "Sprint 1",
              attributes: {
                startDate: "2020-01-06T00:00:00Z",
                finishDate: "2020-01-17T00:00:00Z",
              },
            },
            {
              id: 13,
              name: "Sprint 2",
              attributes: {
                startDate: "2020-01-20T00:00:00Z",
                finishDate: "2999-01-31T00:00:00Z",
              },
            },
          ],
        },
        {
          id: 14,
          name: "Sprint O'Brien",
          attributes: {
            startDate: "2999-02-03T00:00:00Z",
            finishDate: "2999-02-14T00:00:00Z",
          },
        },
      ],
    };

    beforeEach(async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ value: [] }),
      });
      await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
      (adapter as any).rateLimitDelay = 0;
    });

    const treeResponse = () =>
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(iterationTree),
      });

    it("flattens the project's iteration tree and reads each state off its dates", async () => {
      treeResponse();

      const result = await adapter.getExternalMilestones({
        projectKey: "Web Shop",
        includeClosed: true,
      });

      expect(mockFetch.mock.calls[1][0]).toBe(
        "https://dev.azure.com/testorg/Web%20Shop/_apis/wit/classificationnodes/Iterations?$depth=10&api-version=7.0"
      );
      expect(result).toEqual({
        hasMore: false,
        items: [
          {
            id: "Web Shop#11",
            kind: "ITERATION",
            name: "Release 1",
            startDate: undefined,
            endDate: undefined,
            state: "FUTURE",
            rawState: "future",
          },
          {
            id: "Web Shop#12",
            kind: "ITERATION",
            name: "Release 1\\Sprint 1",
            startDate: new Date("2020-01-06T00:00:00Z"),
            endDate: new Date("2020-01-17T00:00:00Z"),
            state: "CLOSED",
            rawState: "past",
          },
          {
            id: "Web Shop#13",
            kind: "ITERATION",
            name: "Release 1\\Sprint 2",
            startDate: new Date("2020-01-20T00:00:00Z"),
            endDate: new Date("2999-01-31T00:00:00Z"),
            state: "ACTIVE",
            rawState: "current",
          },
          {
            id: "Web Shop#14",
            kind: "ITERATION",
            name: "Sprint O'Brien",
            startDate: new Date("2999-02-03T00:00:00Z"),
            endDate: new Date("2999-02-14T00:00:00Z"),
            state: "FUTURE",
            rawState: "future",
          },
        ],
      });
    });

    it("leaves past iterations out unless closed ones are wanted", async () => {
      treeResponse();

      const result = await adapter.getExternalMilestones({
        projectKey: "Web Shop",
      });

      expect(result.items.map((item) => item.id)).toEqual([
        "Web Shop#11",
        "Web Shop#13",
        "Web Shop#14",
      ]);
    });

    it("keeps an iteration current through its last day", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2020-01-17T18:00:00Z"));
      (adapter as any).lastRequestTime = 0;
      treeResponse();

      const lastDay = await adapter.getExternalMilestones({
        projectKey: "Web Shop",
        includeClosed: true,
      });

      vi.setSystemTime(new Date("2020-01-18T00:00:00Z"));
      treeResponse();
      const dayAfter = await adapter.getExternalMilestones({
        projectKey: "Web Shop",
        includeClosed: true,
      });
      vi.useRealTimers();

      const sprintOne = (result: typeof lastDay) =>
        result.items.find((item) => item.id === "Web Shop#12")?.state;
      expect(sprintOne(lastDay)).toBe("ACTIVE");
      expect(sprintOne(dayAfter)).toBe("CLOSED");
    });

    it("has no release milestones", async () => {
      const result = await adapter.getExternalMilestones({
        projectKey: "Web Shop",
        kind: "RELEASE",
      });

      expect(result).toEqual({ items: [], hasMore: false });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("pages the work items assigned to the iteration's own path", async () => {
      treeResponse();
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({ workItems: [{ id: 5 }, { id: 6 }, { id: 7 }] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              value: [
                { ...mockWorkItem, id: 6 },
                { ...mockWorkItem, id: 7 },
              ],
            }),
        });

      const result = await adapter.getMilestoneIssues(
        { id: "Web Shop#13", kind: "ITERATION" },
        { pageToken: "1", limit: 2 }
      );

      const [wiqlUrl, wiqlInit] = mockFetch.mock.calls[2];
      expect(wiqlUrl).toBe(
        "https://dev.azure.com/testorg/_apis/wit/wiql?api-version=7.0&$top=20000"
      );
      expect(JSON.parse(wiqlInit.body).query).toBe(
        "SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = 'Web Shop' AND [System.IterationPath] = 'Web Shop\\Release 1\\Sprint 2' ORDER BY [System.Id]"
      );
      expect(mockFetch.mock.calls[3][0]).toBe(
        "https://dev.azure.com/testorg/_apis/wit/workitems?ids=6,7&api-version=7.0&$expand=all"
      );
      expect(result.issues.map((issue) => issue.id)).toEqual(["6", "7"]);
      expect(result.total).toBe(3);
      expect(result.hasMore).toBe(false);
      expect(result.nextPageToken).toBeUndefined();
    });

    it("reports more pages while work items remain", async () => {
      treeResponse();
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({ workItems: [{ id: 5 }, { id: 6 }, { id: 7 }] }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ value: [{ ...mockWorkItem, id: 5 }] }),
        });

      const result = await adapter.getMilestoneIssues(
        { id: "Web Shop#13", kind: "ITERATION" },
        { limit: 1 }
      );

      expect(result.hasMore).toBe(true);
      expect(result.nextPageToken).toBe("1");
    });

    it("escapes a quote in the iteration path", async () => {
      treeResponse();
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      const result = await adapter.getMilestoneIssues({
        id: "Web Shop#14",
        kind: "ITERATION",
      });

      expect(JSON.parse(mockFetch.mock.calls[2][1].body).query).toContain(
        "[System.IterationPath] = 'Web Shop\\Sprint O''Brien'"
      );
      expect(result).toEqual({ issues: [], total: 0, hasMore: false });
    });

    it("reads the tree once for iterations it has already listed", async () => {
      treeResponse();
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ workItems: [] }),
      });

      await adapter.getExternalMilestones({ projectKey: "Web Shop" });
      await adapter.getMilestoneIssues({
        id: "Web Shop#12",
        kind: "ITERATION",
      });

      const urls = mockFetch.mock.calls.map((call: any[]) => call[0] as string);
      expect(
        urls.filter((url) => url.includes("classificationnodes"))
      ).toHaveLength(1);
    });

    it("fails for an iteration that is gone, so its members are not taken to have left", async () => {
      treeResponse();

      await expect(
        adapter.getMilestoneIssues({ id: "Web Shop#99", kind: "ITERATION" })
      ).rejects.toThrow("Azure DevOps iteration Web Shop#99 was not found");
    });

    it("returns no members for another kind or a reference it cannot read", async () => {
      await expect(
        adapter.getMilestoneIssues({ id: "Web Shop#12", kind: "RELEASE" })
      ).resolves.toEqual({ issues: [], hasMore: false });
      await expect(
        adapter.getMilestoneIssues({ id: "no-ref", kind: "ITERATION" })
      ).resolves.toEqual({ issues: [], hasMore: false });
    });
  });
});
