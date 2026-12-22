import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isRefreshTokenRevokedError } from "../errors";
import { OpenProjectAdapter } from "./OpenProjectAdapter";

const mockFetch = vi.fn();
global.fetch = mockFetch;

const BASE_URL = "https://openproject.example.com";
const API = `${BASE_URL}/api/v3`;

function okJson(data: unknown) {
  return { ok: true, status: 200, json: () => Promise.resolve(data) };
}

function httpError(status: number, body = "error") {
  return {
    ok: false,
    status,
    text: () => Promise.resolve(body),
    headers: new Headers(),
  };
}

function binary(bytes: number[], contentType: string) {
  return {
    ok: true,
    status: 200,
    headers: new Headers({
      "content-type": contentType,
      "content-length": String(bytes.length),
    }),
    arrayBuffer: () => Promise.resolve(new Uint8Array(bytes).buffer),
  };
}

function collection(elements: unknown[], extra: Record<string, unknown> = {}) {
  return {
    _type: "Collection",
    total: elements.length,
    count: elements.length,
    _embedded: { elements },
    ...extra,
  };
}

/** The filters a list request was sent with, by filter name. */
function filtersOf(url: string): Record<string, unknown> {
  const raw = new URL(url).searchParams.get("filters");
  const out: Record<string, unknown> = {};
  for (const filter of JSON.parse(raw ?? "[]")) Object.assign(out, filter);
  return out;
}

function queryOf(url: string, name: string): string | null {
  return new URL(url).searchParams.get(name);
}

const TIPTAP_DOC = {
  type: "doc" as const,
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Iteration 2 failed for " },
        { type: "text", text: "Checkout", marks: [{ type: "bold" }] },
      ],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "browser: Firefox" }],
            },
          ],
        },
      ],
    },
  ],
};
const TIPTAP_DOC_MARKDOWN =
  "Iteration 2 failed for **Checkout**\n\n- browser: Firefox";

// Shapes captured from OpenProject 17.9.8.
const WORK_PACKAGE = {
  _type: "WorkPackage",
  id: 38,
  displayId: "38",
  lockVersion: 1,
  subject: "Password reset does not send email",
  description: {
    format: "markdown",
    raw: "Steps to **reproduce**",
    html: "<p>Steps to <strong>reproduce</strong></p>",
  },
  createdAt: "2026-11-30T03:14:35.383Z",
  updatedAt: "2026-11-30T03:14:36.362Z",
  storyPoints: null,
  _links: {
    self: { href: "/api/v3/work_packages/38", title: "Password reset" },
    schema: { href: "/api/v3/work_packages/schemas/2-7" },
    category: { href: null },
    type: { href: "/api/v3/types/7", title: "Bug" },
    priority: { href: "/api/v3/priorities/10", title: "Immediate" },
    status: { href: "/api/v3/statuses/7", title: "In progress" },
    author: { href: "/api/v3/users/4", title: "OpenProject Admin" },
    assignee: { href: "/api/v3/users/5", title: "Tess Tester" },
    targetVersions: [{ href: "/api/v3/versions/3", title: "Sprint 1" }],
    sprint: { href: null },
    project: { href: "/api/v3/projects/2", title: "Scrum project" },
    parent: { href: null },
  },
};

const PRIORITIES = collection([
  { id: 7, name: "Low", isDefault: false, isActive: true },
  { id: 8, name: "Normal", isDefault: true, isActive: true },
  { id: 9, name: "High", isDefault: false, isActive: true },
  { id: 10, name: "Immediate", isDefault: false, isActive: true },
  { id: 11, name: "Retired", isDefault: false, isActive: false },
]);

const STATUSES = collection([
  { id: 1, name: "New", isClosed: false },
  { id: 7, name: "In progress", isClosed: false },
  { id: 12, name: "Closed", isClosed: true },
]);

describe("OpenProjectAdapter", () => {
  let adapter: OpenProjectAdapter;

  beforeEach(() => {
    // Reset, not clear: a failed assertion must not leave queued responses
    // behind for the next test.
    mockFetch.mockReset();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    adapter = new OpenProjectAdapter({
      provider: "OPENPROJECT",
      baseUrl: BASE_URL,
      clientId: "client-1",
      clientSecret: "secret-1",
      redirectUri:
        "https://tpi.example.com/api/integrations/oauth/openproject/callback",
    });
    // Strip the inter-request throttle/backoff so multi-request methods don't sleep.
    (adapter as any).rateLimitDelay = 0;
    (adapter as any).maxRetries = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /**
   * Pin the clock for a test that reads today's date. Call it before the
   * first request: the adapter spaces its requests by the clock, so a request
   * made in real time followed by one in pinned time would wait on a timer
   * that never fires.
   */
  function pinClock() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T12:00:00.000Z"));
  }

  /** Authenticate the adapter, consuming one mocked /users/me call. */
  async function authenticate() {
    mockFetch.mockResolvedValueOnce(okJson({ id: 4, name: "Admin" }));
    await adapter.authenticate({ type: "api_key", apiKey: "test-token" });
    mockFetch.mockClear();
  }

  const urlOf = (call: number) => mockFetch.mock.calls[call][0] as string;
  const initOf = (call: number) => mockFetch.mock.calls[call][1] as RequestInit;
  const bodyOf = (call: number) => JSON.parse(initOf(call).body as string);

  describe("getCapabilities", () => {
    it("reports the supported capabilities", () => {
      expect(adapter.getCapabilities()).toEqual({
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
        milestones: { kinds: ["RELEASE", "ITERATION"], webhooks: false },
      });
    });
  });

  describe("authenticate", () => {
    it("checks an API token against /users/me and sends it as a Bearer token", async () => {
      mockFetch.mockResolvedValueOnce(okJson({ id: 4 }));

      await adapter.authenticate({ type: "api_key", apiKey: "abc123" });

      expect(urlOf(0)).toBe(`${API}/users/me`);
      expect(initOf(0).headers).toMatchObject({
        Authorization: "Bearer abc123",
        "Content-Type": "application/json",
      });
    });

    it("accepts the token under apiToken, as the admin form stores it", async () => {
      mockFetch.mockResolvedValueOnce(okJson({ id: 4 }));

      await adapter.authenticate({ type: "api_key", apiToken: "from-form" });

      expect(initOf(0).headers).toMatchObject({
        Authorization: "Bearer from-form",
      });
    });

    it("sends an OAuth access token as a Bearer token", async () => {
      mockFetch.mockResolvedValueOnce(okJson({ id: 4 }));

      await adapter.authenticate({ type: "oauth", accessToken: "oauth-1" });

      expect(initOf(0).headers).toMatchObject({
        Authorization: "Bearer oauth-1",
      });
    });

    it("reports a rejected API token", async () => {
      mockFetch.mockResolvedValueOnce(httpError(401));

      await expect(
        adapter.authenticate({ type: "api_key", apiKey: "bad" })
      ).rejects.toThrow("Invalid OpenProject API token or instance URL");
    });

    it("needs a token and an instance URL", async () => {
      await expect(adapter.authenticate({ type: "api_key" })).rejects.toThrow(
        "OpenProject API token is required"
      );
      const bare = new OpenProjectAdapter({ provider: "OPENPROJECT" });
      await expect(
        bare.authenticate({ type: "api_key", apiKey: "x" })
      ).rejects.toThrow("OpenProject instance URL is required");
      await expect(
        adapter.authenticate({ type: "basic", username: "a", password: "b" })
      ).rejects.toThrow("only supports OAuth and API token");
    });
  });

  describe("OAuth", () => {
    it("builds the authorization URL with the api_v3 scope", () => {
      const url = new URL(adapter.getAuthorizationUrl("state-9"));

      expect(`${url.origin}${url.pathname}`).toBe(
        `${BASE_URL}/oauth/authorize`
      );
      expect(Object.fromEntries(url.searchParams)).toEqual({
        client_id: "client-1",
        redirect_uri:
          "https://tpi.example.com/api/integrations/oauth/openproject/callback",
        response_type: "code",
        scope: "api_v3",
        state: "state-9",
      });
    });

    it("exchanges a code for tokens with a form-encoded request", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            access_token: "at-1",
            refresh_token: "rt-1",
            expires_in: 7200,
          }),
      });

      const before = Date.now();
      const tokens = await adapter.exchangeCodeForTokens("code-1");

      expect(urlOf(0)).toBe(`${BASE_URL}/oauth/token`);
      expect(initOf(0).headers).toMatchObject({
        "Content-Type": "application/x-www-form-urlencoded",
      });
      expect(
        Object.fromEntries(new URLSearchParams(initOf(0).body as string))
      ).toEqual({
        client_id: "client-1",
        client_secret: "secret-1",
        grant_type: "authorization_code",
        code: "code-1",
        redirect_uri:
          "https://tpi.example.com/api/integrations/oauth/openproject/callback",
      });
      expect(tokens.accessToken).toBe("at-1");
      expect(tokens.refreshToken).toBe("rt-1");
      expect(tokens.expiresAt!.getTime()).toBeGreaterThanOrEqual(
        before + 7200 * 1000
      );
    });

    it("reports a dead refresh token so the user is asked to authorize again", async () => {
      // The body OpenProject 17.9.8 answers a revoked refresh token with.
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: () =>
          Promise.resolve(
            JSON.stringify({
              error: "invalid_grant",
              error_description:
                "The provided authorization grant is invalid, expired, revoked, does not match the redirection URI used in the authorization request, or was issued to another client.",
            })
          ),
      });

      const error = await adapter.refreshTokens("dead").catch((e) => e);

      expect(isRefreshTokenRevokedError(error)).toBe(true);
    });

    it("reports any other token failure as it is", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 503,
        text: () => Promise.resolve("down for maintenance"),
      });

      await expect(adapter.refreshTokens("rt")).rejects.toThrow(
        "Failed to obtain OpenProject tokens: down for maintenance"
      );
    });
  });

  describe("searchIssues", () => {
    it("searches titles in one project, closed work packages included", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson({ id: 2, identifier: "scrum" }))
        .mockResolvedValueOnce(
          okJson({
            _type: "WorkPackageCollection",
            total: 1,
            count: 1,
            pageSize: 25,
            offset: 1,
            _embedded: { elements: [WORK_PACKAGE] },
          })
        );

      const result = await adapter.searchIssues({
        projectId: "scrum",
        query: "password",
      });

      expect(urlOf(0)).toBe(`${API}/projects/scrum`);
      expect(urlOf(1).startsWith(`${API}/work_packages?`)).toBe(true);
      expect(filtersOf(urlOf(1))).toEqual({
        status: { operator: "*", values: [] },
        project: { operator: "=", values: ["2"] },
        subjectOrId: { operator: "**", values: ["password"] },
      });
      expect(queryOf(urlOf(1), "pageSize")).toBe("25");
      expect(queryOf(urlOf(1), "offset")).toBe("1");
      expect(queryOf(urlOf(1), "sortBy")).toBe('[["updatedAt","desc"]]');
      expect(result).toMatchObject({ total: 1, hasMore: false });
      expect(result.issues[0]).toMatchObject({
        id: "38",
        key: "#38",
        title: "Password reset does not send email",
        description: "Steps to **reproduce**",
        status: "In progress",
        priority: "Immediate",
        issueType: { id: "7", name: "Bug" },
        assignee: { id: "5", name: "Tess Tester" },
        reporter: { id: "4", name: "OpenProject Admin" },
        milestone: { id: "version:3", name: "Sprint 1" },
        url: `${BASE_URL}/work_packages/38`,
      });
    });

    it("looks a project identifier up once and uses a numeric id as it is", async () => {
      await authenticate();
      const empty = okJson(collection([]));
      mockFetch
        .mockResolvedValueOnce(okJson({ id: 2 }))
        .mockResolvedValueOnce(empty)
        .mockResolvedValueOnce(empty)
        .mockResolvedValueOnce(empty);

      await adapter.searchIssues({ projectId: "scrum" });
      await adapter.searchIssues({ projectId: "scrum" });
      await adapter.searchIssues({ projectId: "7" });

      expect(mockFetch).toHaveBeenCalledTimes(4);
      expect(filtersOf(urlOf(3)).project).toEqual({
        operator: "=",
        values: ["7"],
      });
    });

    it("walks pages by page number in a stable order", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson({
          total: 23,
          count: 10,
          pageSize: 10,
          offset: 3,
          _embedded: { elements: [WORK_PACKAGE] },
        })
      );

      const result = await adapter.searchIssues({
        projectId: "2",
        limit: 10,
        offset: 20,
      });

      expect(queryOf(urlOf(0), "offset")).toBe("3");
      expect(queryOf(urlOf(0), "sortBy")).toBe('[["id","asc"]]');
      expect(result.hasMore).toBe(false);
      expect(result.nextPageToken).toBeUndefined();
    });

    it("offers the next page as a token and reads it back", async () => {
      await authenticate();
      const page = (offset: number) =>
        okJson({
          total: 23,
          count: 10,
          pageSize: 10,
          offset,
          _embedded: { elements: [WORK_PACKAGE] },
        });
      mockFetch.mockResolvedValueOnce(page(1)).mockResolvedValueOnce(page(2));

      const first = await adapter.searchIssues({ projectId: "2", limit: 10 });
      const second = await adapter.searchIssues({
        projectId: "2",
        limit: 10,
        pageToken: first.nextPageToken,
      });

      expect(first.nextPageToken).toBe("2");
      expect(queryOf(urlOf(1), "offset")).toBe("2");
      expect(second.nextPageToken).toBe("3");
    });

    it("counts pages by the size the instance served, which may be smaller", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson({
          total: 30,
          count: 20,
          pageSize: 20,
          offset: 1,
          _embedded: { elements: [WORK_PACKAGE] },
        })
      );

      const result = await adapter.searchIssues({ projectId: "2", limit: 100 });

      expect(result.hasMore).toBe(true);
    });

    it("narrows by type and by how recently a work package changed", async () => {
      pinClock();
      await authenticate();
      mockFetch.mockResolvedValueOnce(okJson(collection([])));

      await adapter.searchIssues({
        projectId: "2",
        issueTypeIds: ["7", "1", "label"],
        updatedWithinDays: 7,
      });

      expect(filtersOf(urlOf(0))).toMatchObject({
        type: { operator: "=", values: ["7", "1"] },
        updatedAt: {
          operator: "<>d",
          values: ["2026-11-23T12:00:00.000Z", ""],
        },
      });
    });

    it.each(["#38", "38"])("fetches %s directly", async (query) => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(okJson(WORK_PACKAGE));

      const result = await adapter.searchIssues({ query });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(urlOf(0)).toBe(`${API}/work_packages/38`);
      expect(result.issues.map((i) => i.key)).toEqual(["#38"]);
    });

    it("returns nothing for a number that names no work package", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(httpError(404));

      const result = await adapter.searchIssues({ query: "#999" });

      expect(result).toEqual({ issues: [], total: 0, hasMore: false });
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("fetches a project-based id directly, and searches it as text when it names nothing", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson({ ...WORK_PACKAGE, displayId: "SHOP-12" })
      );

      const found = await adapter.searchIssues({ query: "SHOP-12" });

      expect(urlOf(0)).toBe(`${API}/work_packages/SHOP-12`);
      expect(found.issues[0].key).toBe("SHOP-12");

      mockFetch.mockClear();
      mockFetch
        .mockResolvedValueOnce(httpError(404))
        .mockResolvedValueOnce(okJson(collection([])));

      await adapter.searchIssues({ query: "COVID-19" });

      expect(filtersOf(urlOf(1)).subjectOrId).toEqual({
        operator: "**",
        values: ["COVID-19"],
      });
    });

    it("retries a project-based id in upper case, as OpenProject writes them", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(httpError(404))
        .mockResolvedValueOnce(
          okJson({ ...WORK_PACKAGE, displayId: "SHOP-12" })
        );

      const found = await adapter.searchIssues({ query: "shop-12" });

      expect(urlOf(0)).toBe(`${API}/work_packages/shop-12`);
      expect(urlOf(1)).toBe(`${API}/work_packages/SHOP-12`);
      expect(found.issues.map((issue) => issue.key)).toEqual(["SHOP-12"]);
    });

    it("names custom fields from the schemas a list carries", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson({
          total: 1,
          count: 1,
          pageSize: 25,
          offset: 1,
          _embedded: {
            elements: [
              {
                ...WORK_PACKAGE,
                customField3: "Chrome 131",
                customField8: { format: "markdown", raw: "Given a cart" },
                customField9: null,
                _links: {
                  ...WORK_PACKAGE._links,
                  customField5: {
                    href: "/api/v3/custom_options/12",
                    title: "Checkout",
                  },
                  customField6: [
                    { href: "/api/v3/custom_options/1", title: "iOS" },
                    { href: "/api/v3/custom_options/2", title: "Android" },
                  ],
                  customField7: { href: null },
                },
              },
            ],
            schemas: {
              _embedded: {
                elements: [
                  {
                    _links: {
                      self: { href: "/api/v3/work_packages/schemas/2-7" },
                    },
                    customField3: { type: "String", name: "Browser" },
                    customField5: { type: "CustomOption", name: "Area" },
                    customField6: { type: "[]CustomOption", name: "Platforms" },
                    customField8: { type: "Formattable", name: "Acceptance" },
                  },
                ],
              },
            },
          },
        })
      );

      const result = await adapter.searchIssues({ projectId: "2" });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result.issues[0].customFields).toEqual({
        Browser: "Chrome 131",
        Acceptance: "Given a cart",
        Area: "Checkout",
        Platforms: ["iOS", "Android"],
      });
    });
  });

  describe("countIssues", () => {
    it("asks for one work package and reads the total", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson({ total: 23, _embedded: { elements: [] } })
      );

      const result = await adapter.countIssues({ projectId: "2" });

      expect(queryOf(urlOf(0), "pageSize")).toBe("1");
      expect(filtersOf(urlOf(0))).toEqual({
        status: { operator: "*", values: [] },
        project: { operator: "=", values: ["2"] },
      });
      expect(result).toEqual({ count: 23, exactness: "exact" });
    });

    it("says it does not know when the tracker cannot be asked", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(httpError(500));

      expect(await adapter.countIssues({ projectId: "2" })).toEqual({
        count: 0,
        exactness: "unknown",
      });
    });
  });

  describe("getIssue", () => {
    it("maps a work package without asking for its schema when it has no custom fields", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(okJson(WORK_PACKAGE));

      const issue = await adapter.getIssue("#38");

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(issue).toMatchObject({
        id: "38",
        key: "#38",
        project: { id: "2" },
        labels: [],
        createdAt: new Date("2026-11-30T03:14:35.383Z"),
        updatedAt: new Date("2026-11-30T03:14:36.362Z"),
      });
      expect(issue.customFields).toBeUndefined();
      expect(issue.parent).toBeUndefined();
    });

    it("reads custom field names from the schema, once per project and type", async () => {
      await authenticate();
      const withField = { ...WORK_PACKAGE, customField3: "Chrome 131" };
      mockFetch
        .mockResolvedValueOnce(okJson(withField))
        .mockResolvedValueOnce(
          okJson({ customField3: { type: "String", name: "Browser" } })
        )
        .mockResolvedValueOnce(okJson(withField));

      const first = await adapter.getIssue("38");
      const second = await adapter.getIssue("38");

      expect(urlOf(1)).toBe(`${API}/work_packages/schemas/2-7`);
      expect(mockFetch).toHaveBeenCalledTimes(3);
      expect(first.customFields).toEqual({ Browser: "Chrome 131" });
      expect(second.customFields).toEqual({ Browser: "Chrome 131" });
    });

    it("keeps the field's key when the schema cannot be read", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(
          okJson({ ...WORK_PACKAGE, customField3: "Chrome 131" })
        )
        .mockResolvedValueOnce(httpError(403));

      const issue = await adapter.getIssue("38");

      expect(issue.customFields).toEqual({ customField3: "Chrome 131" });
    });

    it("shows a project-based id as the key and keeps the number as the id", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson({
          ...WORK_PACKAGE,
          displayId: "SHOP-12",
          _links: {
            ...WORK_PACKAGE._links,
            parent: { href: "/api/v3/work_packages/30", title: "Epic" },
          },
        })
      );

      const issue = await adapter.getIssue("SHOP-12");

      expect(issue.id).toBe("38");
      expect(issue.key).toBe("SHOP-12");
      expect(issue.url).toBe(`${BASE_URL}/work_packages/38`);
      // The parent's own project-based id is not in the link.
      expect(issue.parent).toEqual({ id: "30" });
    });

    it("gives a parent its number as the key on an instance without project-based ids", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson({
          ...WORK_PACKAGE,
          _links: {
            ...WORK_PACKAGE._links,
            parent: { href: "/api/v3/work_packages/30", title: "Epic" },
            category: { href: "/api/v3/categories/1", title: "Backend" },
            labels: [{ href: "/api/v3/labels/2", title: "regression" }],
          },
        })
      );

      const issue = await adapter.getIssue("38");

      expect(issue.parent).toEqual({ id: "30", key: "#30" });
      expect(issue.labels).toEqual(["Backend", "regression"]);
    });

    it("reads a single version link, as releases before multiple versions send it", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson({
          ...WORK_PACKAGE,
          _links: {
            ...WORK_PACKAGE._links,
            targetVersions: undefined,
            version: { href: "/api/v3/versions/9", title: "2.0" },
          },
        })
      );

      const issue = await adapter.getIssue("38");

      expect(issue.milestone).toEqual({ id: "version:9", name: "2.0" });
    });
  });

  describe("createIssue", () => {
    it("creates a work package with type, priority and a markdown description", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson({ id: 2 }))
        .mockResolvedValueOnce(okJson(PRIORITIES))
        .mockResolvedValueOnce(okJson(WORK_PACKAGE));

      const issue = await adapter.createIssue({
        title: "Password reset does not send email",
        description: TIPTAP_DOC,
        projectId: "scrum",
        issueType: "7",
        priority: "high",
        customFields: { reporter: { accountId: "ignored" } },
      });

      expect(urlOf(1)).toBe(`${API}/priorities?pageSize=100&offset=1`);
      expect(urlOf(2)).toBe(`${API}/work_packages`);
      expect(initOf(2).method).toBe("POST");
      expect(bodyOf(2)).toEqual({
        subject: "Password reset does not send email",
        description: { format: "markdown", raw: TIPTAP_DOC_MARKDOWN },
        _links: {
          project: { href: "/api/v3/projects/2" },
          type: { href: "/api/v3/types/7" },
          priority: { href: "/api/v3/priorities/9" },
        },
      });
      expect(issue.key).toBe("#38");
    });

    it.each([
      ["low", "/api/v3/priorities/7"],
      ["medium", "/api/v3/priorities/8"],
      ["urgent", "/api/v3/priorities/10"],
      ["Immediate", "/api/v3/priorities/10"],
      ["9", "/api/v3/priorities/9"],
    ])("sends the priority %s as %s", async (priority, href) => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(PRIORITIES))
        .mockResolvedValueOnce(okJson(WORK_PACKAGE));

      await adapter.createIssue({ title: "t", projectId: "2", priority });

      expect(bodyOf(1)._links.priority).toEqual({ href });
    });

    it("leaves the priority to OpenProject when the name matches none, or names a retired one", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(PRIORITIES))
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(okJson(WORK_PACKAGE));

      await adapter.createIssue({
        title: "t",
        projectId: "2",
        priority: "blocker",
      });
      await adapter.createIssue({
        title: "t",
        projectId: "2",
        priority: "Retired",
      });

      expect(bodyOf(1)._links.priority).toBeUndefined();
      // The priorities are read once and reused.
      expect(bodyOf(2)._links.priority).toBeUndefined();
    });

    it("places each form value where the form says it belongs", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(
          okJson({
            _embedded: {
              payload: {},
              schema: {
                assignee: { type: "User", location: "_links" },
                targetVersions: { type: "[]Version", location: "_links" },
                customField3: { type: "String" },
                customField4: { type: "Integer" },
                customField5: { type: "CustomOption", location: "_links" },
                customField6: { type: "[]CustomOption", location: "_links" },
                customField8: { type: "Formattable" },
                customField9: { type: "Formattable" },
                customField10: { type: "Boolean" },
                customField11: { type: "Date" },
                customField12: { type: "Float" },
              },
            },
          })
        )
        .mockResolvedValueOnce(okJson(WORK_PACKAGE));

      await adapter.createIssue({
        title: "t",
        projectId: "2",
        issueType: "7",
        customFields: {
          assignee: "/api/v3/users/5",
          targetVersions: ["/api/v3/versions/3", "/api/v3/versions/4"],
          customField3: "Chrome 131",
          customField4: "3",
          customField5: "/api/v3/custom_options/12",
          customField6: ["/api/v3/custom_options/1"],
          customField8: "Given a cart",
          // What the rich text editor of a formatted field holds.
          customField9: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "Then it is " },
                  { type: "text", text: "paid", marks: [{ type: "bold" }] },
                ],
              },
            ],
          },
          customField10: "true",
          customField11: "2026-12-01",
          customField12: 1.5,
          customField13: "not on this type",
          customField14: "",
          subject: "not a form field",
        },
      });

      expect(urlOf(0)).toBe(`${API}/work_packages/form`);
      expect(bodyOf(0)).toEqual({
        _links: {
          project: { href: "/api/v3/projects/2" },
          type: { href: "/api/v3/types/7" },
        },
      });
      expect(bodyOf(1)).toEqual({
        subject: "t",
        customField3: "Chrome 131",
        customField4: 3,
        customField8: { raw: "Given a cart" },
        customField9: { raw: "Then it is **paid**" },
        customField10: true,
        customField11: "2026-12-01",
        customField12: 1.5,
        _links: {
          project: { href: "/api/v3/projects/2" },
          type: { href: "/api/v3/types/7" },
          assignee: { href: "/api/v3/users/5" },
          targetVersions: [
            { href: "/api/v3/versions/3" },
            { href: "/api/v3/versions/4" },
          ],
          customField5: { href: "/api/v3/custom_options/12" },
          customField6: [{ href: "/api/v3/custom_options/1" }],
        },
      });
    });

    it("sends the priority chosen on the form, ahead of the generic one", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(PRIORITIES))
        .mockResolvedValueOnce(
          okJson({
            _embedded: {
              schema: { priority: { type: "Priority", location: "_links" } },
            },
          })
        )
        .mockResolvedValueOnce(okJson(WORK_PACKAGE));

      await adapter.createIssue({
        title: "t",
        projectId: "2",
        priority: "low",
        customFields: { priority: "/api/v3/priorities/10" },
      });

      expect(bodyOf(2)._links.priority).toEqual({
        href: "/api/v3/priorities/10",
      });
    });

    it("never sends a link that is not an API link of the instance", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(
          okJson({
            _embedded: {
              schema: { assignee: { type: "User", location: "_links" } },
            },
          })
        )
        .mockResolvedValueOnce(okJson(WORK_PACKAGE));

      await adapter.createIssue({
        title: "t",
        projectId: "2",
        customFields: { assignee: "https://evil.example.com/api/v3/users/1" },
      });

      expect(bodyOf(1)._links.assignee).toBeUndefined();
    });

    it("still sends the known fields when the form cannot be read", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(httpError(500))
        .mockResolvedValueOnce(okJson(WORK_PACKAGE));

      await adapter.createIssue({
        title: "t",
        projectId: "2",
        customFields: {
          assignee: "/api/v3/users/5",
          customField3: "Chrome 131",
          customField6: ["/api/v3/custom_options/1"],
          startDate: "2026-12-01",
        },
      });

      expect(bodyOf(1)).toEqual({
        subject: "t",
        customField3: "Chrome 131",
        _links: {
          project: { href: "/api/v3/projects/2" },
          assignee: { href: "/api/v3/users/5" },
          customField6: [{ href: "/api/v3/custom_options/1" }],
        },
      });
    });

    it("carries the path of an instance served from a subfolder in its links", async () => {
      const nested = new OpenProjectAdapter({
        provider: "OPENPROJECT",
        baseUrl: "https://tools.example.com/openproject/",
      });
      (nested as any).rateLimitDelay = 0;
      (nested as any).maxRetries = 0;
      mockFetch
        .mockResolvedValueOnce(okJson({ id: 4 }))
        .mockResolvedValueOnce(okJson(WORK_PACKAGE));

      await nested.authenticate({ type: "api_key", apiKey: "t" });
      await nested.createIssue({ title: "t", projectId: "2", issueType: "7" });

      expect(urlOf(1)).toBe(
        "https://tools.example.com/openproject/api/v3/work_packages"
      );
      expect(bodyOf(1)._links).toEqual({
        project: { href: "/openproject/api/v3/projects/2" },
        type: { href: "/openproject/api/v3/types/7" },
      });
    });
  });

  describe("updateIssue", () => {
    it("sends the lock version it read, and the status by its id", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(STATUSES))
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(
          okJson({
            ...WORK_PACKAGE,
            lockVersion: 2,
            subject: "Renamed",
          })
        );

      const issue = await adapter.updateIssue("#38", {
        title: "Renamed",
        description: "plain text",
        status: "closed",
        assigneeId: "5",
      });

      expect(urlOf(1)).toBe(`${API}/work_packages/38`);
      expect(urlOf(2)).toBe(`${API}/work_packages/38`);
      expect(initOf(2).method).toBe("PATCH");
      expect(bodyOf(2)).toEqual({
        subject: "Renamed",
        description: { format: "markdown", raw: "plain text" },
        lockVersion: 1,
        _links: {
          status: { href: "/api/v3/statuses/12" },
          assignee: { href: "/api/v3/users/5" },
        },
      });
      expect(issue.title).toBe("Renamed");
    });

    it("reads the work package again and retries once when someone saved in between", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(httpError(409, '{"message":"conflict"}'))
        .mockResolvedValueOnce(okJson({ ...WORK_PACKAGE, lockVersion: 5 }))
        .mockResolvedValueOnce(okJson({ ...WORK_PACKAGE, lockVersion: 6 }));

      await adapter.updateIssue("38", { title: "Renamed" });

      expect(bodyOf(1).lockVersion).toBe(1);
      expect(bodyOf(3).lockVersion).toBe(5);
    });

    it("gives up after a second conflict", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(httpError(409))
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(httpError(409));

      await expect(
        adapter.updateIssue("38", { title: "Renamed" })
      ).rejects.toThrow("HTTP 409");
    });

    it("does not retry any other refusal", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(
          httpError(422, '{"message":"Subject is blank"}')
        );

      await expect(adapter.updateIssue("38", { title: "" })).rejects.toThrow(
        "HTTP 422"
      );
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });

  describe("getIssueComments", () => {
    // An activity names its author by link only (17.9.8).
    const activity = (
      id: number,
      raw: string,
      userId: number,
      internal = false
    ) => ({
      id,
      _type: raw ? "Activity::Comment" : "Activity",
      internal,
      createdAt: `2026-11-30T03:1${id}:00.000Z`,
      comment: { format: "markdown", raw },
      _links: { user: { href: `/api/v3/users/${userId}` } },
    });

    it("returns comments with their authors' names, each looked up once", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(
          okJson(
            collection([
              activity(1, "", 4),
              activity(2, "Reproduced on staging", 4),
              activity(3, "Internal note", 5, true),
              activity(4, "Fixed in 2.1", 5),
              activity(5, "Thanks", 4),
            ])
          )
        )
        .mockResolvedValueOnce(okJson({ id: 4, name: "OpenProject Admin" }))
        .mockResolvedValueOnce(okJson({ id: 5, name: "Tess Tester" }));

      const comments = await adapter.getIssueComments("#38");

      expect(urlOf(1)).toBe(`${API}/work_packages/38/activities`);
      expect(urlOf(2)).toBe(`${API}/users/4`);
      expect(mockFetch).toHaveBeenCalledTimes(4);
      expect(comments).toEqual([
        {
          id: "2",
          author: "OpenProject Admin",
          body: "Reproduced on staging",
          created: "2026-11-30T03:12:00.000Z",
        },
        {
          id: "4",
          author: "Tess Tester",
          body: "Fixed in 2.1",
          created: "2026-11-30T03:14:00.000Z",
        },
        {
          id: "5",
          author: "OpenProject Admin",
          body: "Thanks",
          created: "2026-11-30T03:15:00.000Z",
        },
      ]);
    });

    it("keeps a comment whose author cannot be read", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(okJson(collection([activity(2, "Hello", 9)])))
        .mockResolvedValueOnce(httpError(403));

      const comments = await adapter.getIssueComments("38");

      expect(comments).toMatchObject([{ author: "Unknown", body: "Hello" }]);
    });

    it("returns nothing when the work package cannot be read", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(httpError(404));

      expect(await adapter.getIssueComments("999")).toEqual([]);
    });
  });

  describe("getLinkedIssues", () => {
    // Captured from 17.9.8: a relation names both ends by link.
    const relation = (type: string, from: number, to: number) => ({
      id: from * 100 + to,
      type,
      _links: {
        from: { href: `/api/v3/work_packages/${from}`, title: "from" },
        to: { href: `/api/v3/work_packages/${to}`, title: "to" },
      },
    });

    it("reports each relation with its direction", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(
          okJson(
            collection([
              relation("blocks", 38, 39),
              relation("relates", 12, 38),
            ])
          )
        );

      const refs = await adapter.getLinkedIssues("#38");

      expect(urlOf(1).startsWith(`${API}/relations?`)).toBe(true);
      expect(filtersOf(urlOf(1))).toEqual({
        involved: { operator: "=", values: ["38"] },
      });
      expect(refs).toEqual([
        { id: "39", key: "#39", linkType: "blocks", direction: "outward" },
        { id: "12", key: "#12", linkType: "relates", direction: "inward" },
      ]);
    });

    it("reads the project-based ids of the linked work packages in one request", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(
          okJson({ ...WORK_PACKAGE, displayId: "SHOP-12" })
        )
        .mockResolvedValueOnce(
          okJson(
            collection([
              relation("blocks", 38, 39),
              relation("relates", 12, 38),
            ])
          )
        )
        .mockResolvedValueOnce(
          okJson(
            collection([
              { id: 39, displayId: "SHOP-13" },
              { id: 12, displayId: "WEB-4" },
            ])
          )
        );

      const refs = await adapter.getLinkedIssues("SHOP-12");

      expect(filtersOf(urlOf(2)).id).toEqual({
        operator: "=",
        values: ["39", "12"],
      });
      expect(refs.map((ref) => ref.key)).toEqual(["SHOP-13", "WEB-4"]);
    });

    it("leaves the key out when those ids cannot be read", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(
          okJson({ ...WORK_PACKAGE, displayId: "SHOP-12" })
        )
        .mockResolvedValueOnce(okJson(collection([relation("blocks", 38, 39)])))
        .mockResolvedValueOnce(httpError(400));

      const refs = await adapter.getLinkedIssues("SHOP-12");

      expect(refs).toEqual([
        { id: "39", linkType: "blocks", direction: "outward" },
      ]);
    });

    it("returns nothing when the relations cannot be read", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(httpError(500));

      expect(await adapter.getLinkedIssues("38")).toEqual([]);
    });
  });

  describe("attachments", () => {
    it("uploads a file as multipart with the metadata part first", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(okJson({ id: 3, fileName: "run.log" }));

      const result = await adapter.uploadAttachment(
        "#38",
        Buffer.from("hello"),
        "run.log"
      );

      expect(urlOf(1)).toBe(`${API}/work_packages/38/attachments`);
      const init = initOf(1);
      expect(init.method).toBe("POST");
      const form = init.body as FormData;
      expect(form).toBeInstanceOf(FormData);
      expect([...form.keys()]).toEqual(["metadata", "file"]);
      expect(JSON.parse(form.get("metadata") as string)).toEqual({
        fileName: "run.log",
      });
      expect((form.get("file") as File).name).toBe("run.log");
      expect(await (form.get("file") as File).text()).toBe("hello");
      // fetch sets the multipart boundary itself.
      expect(
        (init.headers as Record<string, string>)["Content-Type"]
      ).toBeUndefined();
      expect(result).toEqual({
        id: "3",
        url: `${API}/attachments/3/content`,
      });
    });

    it("lists a work package's attachments", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(
          okJson(
            collection([
              {
                id: 3,
                fileName: "screenshot.png",
                fileSize: 212482,
                contentType: "image/png",
                createdAt: "2026-11-30T03:14:36.030Z",
              },
              { id: 4 },
            ])
          )
        );

      const attachments = await adapter.listAttachments("38");

      expect(attachments).toEqual([
        {
          id: "3",
          filename: "screenshot.png",
          mimeType: "image/png",
          byteSize: 212482,
          createdAt: new Date("2026-11-30T03:14:36.030Z"),
          contentUrl: `${API}/attachments/3/content`,
        },
        {
          id: "4",
          filename: "attachment-4",
          mimeType: undefined,
          byteSize: undefined,
          createdAt: undefined,
          contentUrl: `${API}/attachments/4/content`,
        },
      ]);
    });

    it("downloads from the configured instance, whatever address the metadata carries", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(binary([1, 2, 3], "image/png"));

      const result = await adapter.downloadAttachment({
        id: "3",
        filename: "screenshot.png",
        mimeType: "image/jpeg",
        contentUrl: "https://evil.example.com/steal",
      });

      expect(urlOf(0)).toBe(`${API}/attachments/3/content`);
      expect(result.buffer).toEqual(Buffer.from([1, 2, 3]));
      expect(result.mimeType).toBe("image/png");
    });
  });

  describe("getExternalMilestones", () => {
    const VERSIONS = collection([
      {
        id: 3,
        name: "2.0",
        description: { format: "plain", raw: "Winter release" },
        startDate: "2026-11-01",
        endDate: "2026-12-15",
        status: "open",
      },
      {
        id: 4,
        name: "3.0",
        description: { format: "plain", raw: "" },
        startDate: "2027-03-01",
        endDate: null,
        status: "locked",
      },
      { id: 5, name: "1.0", startDate: null, endDate: null, status: "closed" },
    ]);

    it("maps versions to releases, with a start date still ahead as future", async () => {
      pinClock();
      await authenticate();
      mockFetch.mockResolvedValueOnce(okJson(VERSIONS));

      const result = await adapter.getExternalMilestones({
        projectKey: "scrum",
        kind: "RELEASE",
        includeClosed: true,
      });

      expect(urlOf(0)).toBe(
        `${API}/projects/scrum/versions?pageSize=100&offset=1`
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        hasMore: false,
        items: [
          {
            id: "version:3",
            kind: "RELEASE",
            name: "2.0",
            description: "Winter release",
            startDate: new Date("2026-11-01T00:00:00.000Z"),
            endDate: new Date("2026-12-15T00:00:00.000Z"),
            state: "ACTIVE",
            rawState: "open",
            url: `${BASE_URL}/versions/3`,
          },
          {
            id: "version:4",
            kind: "RELEASE",
            name: "3.0",
            description: undefined,
            startDate: new Date("2027-03-01T00:00:00.000Z"),
            endDate: undefined,
            state: "FUTURE",
            rawState: "locked",
            url: `${BASE_URL}/versions/4`,
          },
          {
            id: "version:5",
            kind: "RELEASE",
            name: "1.0",
            description: undefined,
            startDate: undefined,
            endDate: undefined,
            state: "CLOSED",
            rawState: "closed",
            url: `${BASE_URL}/versions/5`,
          },
        ],
      });
    });

    it("leaves closed versions out unless asked for them", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(okJson(VERSIONS));

      const result = await adapter.getExternalMilestones({
        projectKey: "scrum",
        kind: "RELEASE",
      });

      expect(result.items.map((item) => item.id)).toEqual([
        "version:3",
        "version:4",
      ]);
    });

    // Captured from 17.5.2: a sprint names its status and its project by link.
    const sprint = (
      id: number,
      name: string,
      status: string,
      startDate: string | null,
      finishDate: string | null
    ) => ({
      _type: "Sprint",
      id,
      name,
      startDate,
      finishDate,
      _links: {
        self: { href: `/api/v3/sprints/${id}`, title: name },
        status: {
          href: `urn:openproject-org:api:v3:sprints:status:${status}`,
          title: status,
        },
        definingWorkspace: {
          href: "/api/v3/projects/2",
          title: "Scrum project",
        },
      },
    });
    const SPRINTS = collection([
      sprint(3, "Sprint 12", "in_planning", null, null),
      sprint(2, "Sprint 11", "active", "2026-11-23", "2026-12-06"),
      sprint(1, "Sprint 10", "completed", "2026-11-09", "2026-11-22"),
    ]);

    it("maps sprints to iterations by their status", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(okJson(SPRINTS));

      const result = await adapter.getExternalMilestones({
        projectKey: "scrum",
        kind: "ITERATION",
        includeClosed: true,
      });

      expect(urlOf(0)).toBe(
        `${API}/projects/scrum/sprints?pageSize=100&offset=1`
      );
      expect(result).toEqual({
        hasMore: false,
        items: [
          {
            id: "sprint:3",
            kind: "ITERATION",
            name: "Sprint 12",
            startDate: undefined,
            endDate: undefined,
            state: "FUTURE",
            rawState: "in planning",
            url: `${BASE_URL}/projects/2/backlogs`,
          },
          {
            id: "sprint:2",
            kind: "ITERATION",
            name: "Sprint 11",
            startDate: new Date("2026-11-23T12:00:00.000Z"),
            endDate: new Date("2026-12-06T12:00:00.000Z"),
            state: "ACTIVE",
            rawState: "active",
            url: `${BASE_URL}/projects/2/backlogs`,
          },
          {
            id: "sprint:1",
            kind: "ITERATION",
            name: "Sprint 10",
            startDate: new Date("2026-11-09T12:00:00.000Z"),
            endDate: new Date("2026-11-22T12:00:00.000Z"),
            state: "CLOSED",
            rawState: "completed",
            url: `${BASE_URL}/projects/2/backlogs`,
          },
        ],
      });
    });

    it("leaves completed sprints out unless asked for them, and returns both kinds when asked for neither", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(VERSIONS))
        .mockResolvedValueOnce(okJson(SPRINTS));

      const result = await adapter.getExternalMilestones({
        projectKey: "scrum",
      });

      expect(result.items.map((item) => item.id)).toEqual([
        "version:3",
        "version:4",
        "sprint:3",
        "sprint:2",
      ]);
    });

    it("says why when a project's sprints cannot be listed", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(httpError(404));

      const result = await adapter.getExternalMilestones({
        projectKey: "scrum",
        kind: "ITERATION",
      });

      expect(urlOf(0)).toBe(
        `${API}/projects/scrum/sprints?pageSize=100&offset=1`
      );
      expect(result.items).toEqual([]);
      expect(result.warnings).toHaveLength(1);
    });

    it("still returns the versions when both kinds are asked for and sprints cannot be listed", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(VERSIONS))
        .mockResolvedValueOnce(httpError(403));

      const result = await adapter.getExternalMilestones({
        projectKey: "scrum",
      });

      expect(result.items).toHaveLength(2);
      expect(result.warnings).toBeUndefined();
    });

    it("does not hide a sprint listing that failed for another reason", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(httpError(500));

      await expect(
        adapter.getExternalMilestones({
          projectKey: "scrum",
          kind: "ITERATION",
        })
      ).rejects.toThrow("HTTP 500");
    });
  });

  describe("getMilestoneIssues", () => {
    it("lists a version's work packages, closed ones included, a page at a time", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson({
          total: 8,
          count: 5,
          pageSize: 5,
          offset: 1,
          _embedded: { elements: [WORK_PACKAGE] },
        })
      );

      const result = await adapter.getMilestoneIssues(
        { id: "version:3", kind: "RELEASE" },
        { limit: 5 }
      );

      expect(filtersOf(urlOf(0))).toEqual({
        status: { operator: "*", values: [] },
        version: { operator: "=", values: ["3"] },
      });
      expect(queryOf(urlOf(0), "pageSize")).toBe("5");
      expect(queryOf(urlOf(0), "offset")).toBe("1");
      expect(result).toMatchObject({
        total: 8,
        hasMore: true,
        nextPageToken: "2",
      });
      expect(result.issues.map((issue) => issue.key)).toEqual(["#38"]);
    });

    it("lists a sprint's work packages from the page it is handed", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson({
          total: 8,
          count: 3,
          pageSize: 5,
          offset: 2,
          _embedded: { elements: [WORK_PACKAGE] },
        })
      );

      const result = await adapter.getMilestoneIssues(
        { id: "sprint:6", kind: "ITERATION" },
        { limit: 5, pageToken: "2" }
      );

      expect(filtersOf(urlOf(0)).sprint).toEqual({
        operator: "=",
        values: ["6"],
      });
      expect(queryOf(urlOf(0), "offset")).toBe("2");
      expect(result.hasMore).toBe(false);
      expect(result.nextPageToken).toBeUndefined();
    });

    it.each([
      [{ id: "3", kind: "RELEASE" as const }],
      [{ id: "sprint:6", kind: "RELEASE" as const }],
      [{ id: "version:3", kind: "ITERATION" as const }],
    ])("asks nothing for the mismatched reference %o", async (ref) => {
      await authenticate();

      expect(await adapter.getMilestoneIssues(ref)).toEqual({
        issues: [],
        hasMore: false,
      });
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  describe("project metadata", () => {
    it("lists active projects by name, following pages", async () => {
      await authenticate();
      const project = (id: number, active = true) => ({
        id,
        identifier: `p${id}`,
        name: `Project ${id}`,
        active,
      });
      mockFetch
        .mockResolvedValueOnce(
          okJson({
            total: 3,
            count: 2,
            _embedded: { elements: [project(1), project(2, false)] },
          })
        )
        .mockResolvedValueOnce(
          okJson({ total: 3, count: 1, _embedded: { elements: [project(3)] } })
        );

      const projects = await adapter.getProjects();

      const sorted = "sortBy=%5B%5B%22name%22%2C%22asc%22%5D%5D";
      expect(urlOf(0)).toBe(`${API}/projects?${sorted}&pageSize=100&offset=1`);
      expect(urlOf(1)).toBe(`${API}/projects?${sorted}&pageSize=100&offset=2`);
      expect(projects).toEqual([
        { id: "1", key: "p1", name: "Project 1" },
        { id: "3", key: "p3", name: "Project 3" },
      ]);
    });

    it("lists the types switched on for a project", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson(
          collection([
            { id: 1, name: "Task" },
            { id: 7, name: "Bug" },
          ])
        )
      );

      const types = await adapter.getIssueTypes("scrum");

      expect(urlOf(0)).toBe(
        `${API}/projects/scrum/types?pageSize=100&offset=1`
      );
      expect(types).toEqual([
        { id: "1", name: "Task" },
        { id: "7", name: "Bug" },
      ]);
    });

    it("lists statuses and the priorities still in use", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(STATUSES))
        .mockResolvedValueOnce(okJson(PRIORITIES));

      expect(await adapter.getStatuses()).toEqual([
        { id: "1", name: "New" },
        { id: "7", name: "In progress" },
        { id: "12", name: "Closed" },
      ]);
      expect((await adapter.getPriorities()).map((p) => p.name)).toEqual([
        "Low",
        "Normal",
        "High",
        "Immediate",
      ]);
    });

    it("searches a project's available assignees by name", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(
        okJson(
          collection([
            { id: 4, name: "OpenProject Admin", email: "admin@example.net" },
            { id: 5, name: "Tess Tester", login: "tess" },
          ])
        )
      );

      const users = await adapter.searchUsers("TESS", "scrum");

      expect(urlOf(0)).toBe(
        `${API}/projects/scrum/available_assignees?pageSize=100&offset=1`
      );
      expect(users).toEqual([
        { accountId: "5", displayName: "Tess Tester", emailAddress: undefined },
      ]);
    });

    it("returns no users when the account may not list them", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(httpError(403));

      expect(await adapter.searchUsers("tess")).toEqual([]);
      expect(urlOf(0)).toBe(`${API}/users?pageSize=100&offset=1`);
    });

    it("returns the token's owner, or null when it cannot be read", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(
          okJson({ id: 4, name: "OpenProject Admin", email: "a@example.net" })
        )
        .mockResolvedValueOnce(httpError(401));

      expect(await adapter.getCurrentUser()).toEqual({
        accountId: "4",
        displayName: "OpenProject Admin",
        emailAddress: "a@example.net",
      });
      expect(await adapter.getCurrentUser()).toBeNull();
    });
  });

  describe("getIssueTypeFields", () => {
    // The form OpenProject 17.9.8 returns for a type in a project, cut down.
    const FORM = {
      _type: "Form",
      _embedded: {
        payload: {
          customField3: "Chrome",
          customField8: { format: "markdown", raw: "" },
          customField10: false,
          _links: {
            assignee: { href: null },
            targetVersions: [],
            customField5: { href: "/api/v3/custom_options/12" },
            priority: { href: "/api/v3/priorities/8", title: "Normal" },
          },
        },
        schema: {
          _type: "Schema",
          subject: {
            type: "String",
            name: "Subject",
            required: true,
            writable: true,
          },
          priority: {
            type: "Priority",
            name: "Priority",
            required: true,
            writable: true,
            hasDefault: true,
            location: "_links",
            _embedded: {
              allowedValues: [
                {
                  id: 8,
                  name: "Normal",
                  _links: { self: { href: "/api/v3/priorities/8" } },
                },
                {
                  id: 9,
                  name: "High",
                  _links: { self: { href: "/api/v3/priorities/9" } },
                },
              ],
            },
          },
          storyPoints: {
            type: "Integer",
            name: "Story Points",
            required: false,
            writable: true,
          },
          startDate: {
            type: "Date",
            name: "Start date",
            required: true,
            writable: true,
          },
          createdAt: {
            type: "DateTime",
            name: "Created on",
            required: true,
            writable: false,
          },
          assignee: {
            type: "User",
            name: "Assignee",
            required: false,
            writable: true,
            location: "_links",
            _links: {
              allowedValues: {
                href: "/api/v3/workspaces/2/available_assignees",
              },
            },
          },
          targetVersions: {
            type: "[]Version",
            name: "Target versions",
            required: false,
            writable: true,
            location: "_links",
            _links: {
              allowedValues: [
                { href: "/api/v3/versions/3", title: "Sprint 1" },
              ],
            },
            _embedded: {
              allowedValues: [
                {
                  id: 3,
                  name: "Sprint 1",
                  _links: { self: { href: "/api/v3/versions/3" } },
                },
              ],
            },
          },
          customField3: {
            type: "String",
            name: "Browser",
            required: true,
            writable: true,
          },
          customField4: {
            type: "Integer",
            name: "Build",
            required: false,
            writable: true,
          },
          customField5: {
            type: "CustomOption",
            name: "Area",
            required: false,
            writable: true,
            location: "_links",
            _embedded: {
              allowedValues: [
                {
                  id: 12,
                  value: "Checkout",
                  _links: { self: { href: "/api/v3/custom_options/12" } },
                },
                {
                  id: 13,
                  value: "Search",
                  _links: { self: { href: "/api/v3/custom_options/13" } },
                },
              ],
            },
          },
          customField7: {
            type: "CustomField::Hierarchy::Item",
            name: "Component tree",
            required: false,
            writable: true,
            location: "_links",
          },
          customField8: {
            type: "Formattable",
            name: "Acceptance",
            required: false,
            writable: true,
          },
          customField9: {
            type: "Link",
            name: "Mockups",
            required: false,
            writable: true,
          },
          customField10: {
            type: "Boolean",
            name: "Regression",
            required: false,
            writable: true,
          },
          customField11: {
            type: "Date",
            name: "Found on",
            required: false,
            writable: true,
          },
          customField12: {
            type: "String",
            name: "Read only",
            required: false,
            writable: false,
          },
        },
      },
    };

    it("offers priority, assignee and version first, then anything else required and the custom fields", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson({ id: 2 }))
        .mockResolvedValueOnce(okJson(FORM))
        .mockResolvedValueOnce(
          okJson(
            collection([
              {
                id: 4,
                name: "OpenProject Admin",
                _links: { self: { href: "/api/v3/users/4" } },
              },
            ])
          )
        );

      const fields = await adapter.getIssueTypeFields("scrum", "7");

      expect(urlOf(1)).toBe(`${API}/work_packages/form`);
      expect(bodyOf(1)).toEqual({
        _links: {
          project: { href: "/api/v3/projects/2" },
          type: { href: "/api/v3/types/7" },
        },
      });
      expect(urlOf(2)).toBe(`${API}/workspaces/2/available_assignees`);
      expect(fields).toEqual([
        {
          key: "priority",
          name: "Priority",
          required: true,
          hasDefaultValue: true,
          schema: { type: "option" },
          allowedValues: [
            { id: "/api/v3/priorities/8", name: "Normal" },
            { id: "/api/v3/priorities/9", name: "High" },
          ],
          defaultValue: "/api/v3/priorities/8",
        },
        {
          key: "assignee",
          name: "Assignee",
          required: false,
          hasDefaultValue: false,
          schema: { type: "option" },
          allowedValues: [{ id: "/api/v3/users/4", name: "OpenProject Admin" }],
        },
        {
          key: "targetVersions",
          name: "Target versions",
          required: false,
          hasDefaultValue: false,
          schema: { type: "array" },
          input: "multiselect",
          allowedValues: [{ id: "/api/v3/versions/3", name: "Sprint 1" }],
        },
        {
          key: "startDate",
          name: "Start date",
          required: true,
          hasDefaultValue: false,
          schema: { type: "date" },
          input: "date",
        },
        {
          key: "customField3",
          name: "Browser",
          required: true,
          hasDefaultValue: true,
          schema: { type: "string" },
          defaultValue: "Chrome",
        },
        {
          key: "customField4",
          name: "Build",
          required: false,
          hasDefaultValue: false,
          schema: { type: "number" },
        },
        {
          key: "customField5",
          name: "Area",
          required: false,
          hasDefaultValue: true,
          schema: { type: "option" },
          allowedValues: [
            { id: "/api/v3/custom_options/12", name: "Checkout" },
            { id: "/api/v3/custom_options/13", name: "Search" },
          ],
          defaultValue: "/api/v3/custom_options/12",
        },
        {
          key: "customField8",
          name: "Acceptance",
          required: false,
          hasDefaultValue: false,
          schema: { type: "string" },
          input: "richtext",
        },
        {
          key: "customField10",
          name: "Regression",
          required: false,
          hasDefaultValue: true,
          schema: { type: "option" },
          allowedValues: [
            { id: "true", name: "Yes" },
            { id: "false", name: "No" },
          ],
          defaultValue: "false",
        },
        {
          key: "customField11",
          name: "Found on",
          required: false,
          hasDefaultValue: false,
          schema: { type: "date" },
          input: "date",
        },
      ]);
    });

    it("returns no fields when the form cannot be read", async () => {
      await authenticate();
      mockFetch.mockResolvedValueOnce(httpError(403));

      expect(await adapter.getIssueTypeFields("2", "7")).toEqual([]);
    });
  });

  describe("linkToTestCase", () => {
    it("posts a comment on the work package", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(okJson({ id: 60 }));

      await adapter.linkToTestCase("#38", "C123");

      expect(urlOf(1)).toBe(`${API}/work_packages/38/activities`);
      expect(initOf(1).method).toBe("POST");
      expect(bodyOf(1)).toEqual({
        comment: { raw: "Linked to TestPlanIt test case: C123" },
      });
    });

    it("does not fail the link when the comment is refused", async () => {
      await authenticate();
      mockFetch
        .mockResolvedValueOnce(okJson(WORK_PACKAGE))
        .mockResolvedValueOnce(httpError(403));

      await expect(
        adapter.linkToTestCase("38", "C123")
      ).resolves.toBeUndefined();
    });
  });
});
