import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => {
  // Stable per namespace, like the real hook: the viewer refetches when `t`
  // changes identity.
  const cache = new Map<string, (key: string) => string>();
  return {
    useTranslations: (namespace = "") => {
      if (!cache.has(namespace)) {
        cache.set(namespace, (key: string) => `${namespace}.${key}`);
      }
      return cache.get(namespace)!;
    },
    useLocale: () => "en-US",
  };
});
vi.mock("~/hooks/useReportCsvExport", () => ({
  useReportCsvExport: () => ({ isExporting: false, exportCsv: vi.fn() }),
}));
vi.mock("~/lib/navigation", () => ({
  Link: ({ href, children, ...props }: any) => (
    <a href={href} data-testid="view-in-full-app-link" {...props}>
      {children}
    </a>
  ),
}));
vi.mock("./FrozenReportBanner", () => ({
  FrozenReportBanner: ({ frozen }: any) => (
    <div data-testid="frozen-report-banner">{frozen.capturedAt}</div>
  ),
}));
vi.mock("@/components/reports/ReportRenderer", () => ({
  ReportRenderer: ({
    results,
    projectId,
    reportType,
    readOnly,
    grouping,
    metrics,
  }: any) => (
    <div data-testid="report-renderer">
      <span data-testid="renderer-metrics">{JSON.stringify(metrics)}</span>
      <span data-testid="renderer-project-id">{String(projectId)}</span>
      <span data-testid="renderer-report-type">{reportType}</span>
      <span data-testid="renderer-read-only">{String(readOnly)}</span>
      <span data-testid="renderer-grouping">{grouping.join(",")}</span>
      <span data-testid="renderer-results">
        {results.map((r: any) => r.id).join(",")}
      </span>
    </div>
  ),
}));

import { StaticReportViewer } from "./StaticReportViewer";

const fetchMock = vi.fn();

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

const reportPayload = {
  results: [{ id: 3 }, { id: 1 }, { id: 2 }],
  dimensions: [],
  metrics: [],
};

const frozenMeta = {
  capturedAt: "2026-09-20T10:00:00.000Z",
  capturedByName: "Morgan Diaz",
  rowCount: 3,
  totalRowCount: 3,
  truncated: false,
};

function shareData(overrides: Record<string, unknown> = {}) {
  return {
    shareKey: "abc",
    entityType: "REPORT",
    title: "Weekly",
    projectId: 7,
    entityConfig: { reportType: "repository-stats", dimensions: ["user"] },
    ...overrides,
  };
}

describe("StaticReportViewer", () => {
  beforeEach(() => {
    window.history.pushState({}, "", "/share/abc");
    sessionStorage.clear();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(jsonResponse(reportPayload));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.pushState({}, "", "/");
  });

  it("loads the report from the share's report endpoint and renders it in server order", async () => {
    render(<StaticReportViewer shareData={shareData()} shareMode="PUBLIC" />);

    expect(await screen.findByTestId("report-renderer")).toBeInTheDocument();
    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe("/api/share/abc/report");
    expect(url.searchParams.get("token")).toBeNull();
    expect(screen.getByTestId("renderer-results")).toHaveTextContent("3,1,2");
    expect(screen.getByTestId("renderer-project-id")).toHaveTextContent("7");
    expect(screen.getByTestId("renderer-read-only")).toHaveTextContent("true");
  });

  it.each([
    ["issue-test-coverage", "issueId"],
    ["cross-project-issue-test-coverage", "issueId"],
    ["repository-stats", ""],
  ])("groups a shared %s report by '%s'", async (reportType, grouping) => {
    render(
      <StaticReportViewer
        shareData={shareData({ entityConfig: { reportType } })}
        shareMode="PUBLIC"
      />
    );

    expect(await screen.findByTestId("renderer-grouping")).toHaveTextContent(
      grouping
    );
    expect(screen.getByTestId("renderer-grouping").textContent).toBe(grouping);
  });

  it("gives the table the label each metric's values are stored under", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        ...reportPayload,
        metrics: [
          { value: "testCaseCount", label: "Test Case Count" },
          {
            value: "resultField_12_avg",
            label: "Score: Average",
            resultField: { id: 12, name: "Score" },
            figure: "avg",
          },
        ],
      })
    );

    render(<StaticReportViewer shareData={shareData()} shareMode="PUBLIC" />);

    const metrics = JSON.parse(
      (await screen.findByTestId("renderer-metrics")).textContent ?? "[]"
    );
    expect(metrics).toEqual([
      {
        value: "testCaseCount",
        label: "Test Case Count",
        apiLabel: "Test Case Count",
      },
      expect.objectContaining({
        value: "resultField_12_avg",
        label: ".reports.resultFieldMetrics.avg",
        apiLabel: "Score: Average",
      }),
    ]);
  });

  it("accepts a saved report share", async () => {
    render(
      <StaticReportViewer
        shareData={shareData({ entityType: "SAVED_REPORT" })}
        shareMode="AUTHENTICATED"
      />
    );

    expect(await screen.findByTestId("report-renderer")).toBeInTheDocument();
    expect(
      screen.queryByText("reports.sharedReport.errors.onlyReportSharing")
    ).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects entity types other than reports", async () => {
    render(
      <StaticReportViewer
        shareData={shareData({ entityType: "SEARCH" })}
        shareMode="PUBLIC"
      />
    );

    expect(
      await screen.findByText("reports.sharedReport.errors.onlyReportSharing")
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("takes a saved report's project from its config", async () => {
    render(
      <StaticReportViewer
        shareData={shareData({
          entityType: "SAVED_REPORT",
          projectId: null,
          entityConfig: { reportType: "repository-stats", projectId: 42 },
        })}
        shareMode="AUTHENTICATED"
        isAuthenticatedUser
      />
    );

    expect(await screen.findByTestId("renderer-project-id")).toHaveTextContent(
      "42"
    );
    expect(await screen.findByTestId("view-in-full-app-link")).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/projects\/reports\/42\?/)
    );
  });

  it("links a signed-in viewer of a live report to the full app", async () => {
    render(
      <StaticReportViewer
        shareData={shareData()}
        shareMode="PASSWORD_PROTECTED"
        isAuthenticatedUser
      />
    );

    await screen.findByTestId("report-renderer");
    expect(await screen.findByTestId("view-in-full-app-link")).toHaveAttribute(
      "href",
      expect.stringMatching(/^\/projects\/reports\/7\?/)
    );
    expect(screen.queryByTestId("frozen-report-banner")).toBeNull();
  });

  it("names a relative range and the dates it currently covers on a live report", async () => {
    render(
      <StaticReportViewer
        shareData={shareData({
          entityConfig: {
            reportType: "repository-stats",
            startDate: "2026-01-05T00:00:00.000Z",
            endDate: "2026-01-11T23:59:59.999Z",
            dateRangePreset: "lastWeek",
            dateRangeTimezone: "Etc/UTC",
          },
        })}
        shareMode="PUBLIC"
      />
    );

    const range = await screen.findByTestId("shared-report-date-range");
    expect(range).toHaveTextContent("reports.ui.dateRange.lastWeek");
    expect(range).toHaveTextContent("reports.sharedReport.currentlyReporting");
    // Resolved for today, not the stored January dates.
    expect(range).not.toHaveTextContent("Jan 5, 2026");
  });

  it("shows the captured dates of a frozen relative range as reported", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ ...reportPayload, frozen: frozenMeta })
    );
    render(
      <StaticReportViewer
        shareData={shareData({
          entityConfig: {
            reportType: "repository-stats",
            startDate: "2026-09-14T00:00:00.000Z",
            endDate: "2026-09-20T23:59:59.999Z",
            dateRangePreset: "lastWeek",
            dateRangeTimezone: "Etc/UTC",
          },
        })}
        shareMode="PUBLIC"
      />
    );

    const range = await screen.findByTestId("shared-report-date-range");
    expect(range).toHaveTextContent("reports.sharedReport.reportedRange");
    expect(range).toHaveTextContent("Sep 14, 2026 – Sep 20, 2026");
  });

  it("labels a fixed range as a plain date range", async () => {
    render(
      <StaticReportViewer
        shareData={shareData({
          entityConfig: {
            reportType: "repository-stats",
            startDate: "2026-09-14T00:00:00.000Z",
            endDate: "2026-09-20T23:59:59.999Z",
          },
        })}
        shareMode="PUBLIC"
      />
    );

    const range = await screen.findByTestId("shared-report-date-range");
    expect(range).toHaveTextContent("reports.sharedReport.dateRange");
    expect(range).not.toHaveTextContent("currentlyReporting");
  });

  it("moves the builder selection into a state row for the full-app link", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      String(url) === "/api/reports/state"
        ? jsonResponse({ id: "state-1" })
        : jsonResponse(reportPayload)
    );
    render(
      <StaticReportViewer
        shareData={shareData({
          entityConfig: {
            reportType: "test-execution",
            dimensions: ["testRun"],
            metrics: ["testCaseCount"],
            dimensionFilters: { testRun: [1, 2, 3] },
          },
        })}
        shareMode="PASSWORD_PROTECTED"
        isAuthenticatedUser
      />
    );

    const link = await screen.findByTestId("view-in-full-app-link");
    const href = link.getAttribute("href")!;
    expect(href.startsWith("/projects/reports/7?")).toBe(true);
    const params = new URLSearchParams(href.split("?")[1]);
    expect(params.get("state")).toBe("state-1");
    expect(params.get("reportType")).toBe("test-execution");
    expect(params.has("dimensionFilters")).toBe(false);
    expect(params.has("dimensions")).toBe(false);
    const stateCall = fetchMock.mock.calls.find(
      ([url]) => String(url) === "/api/reports/state"
    )!;
    expect(JSON.parse(stateCall[1].body)).toEqual({
      projectId: 7,
      reportType: "test-execution",
      config: {
        dimensions: ["testRun"],
        metrics: ["testCaseCount"],
        dimensionFilters: { testRun: [1, 2, 3] },
      },
    });
  });

  it("does not save a state for an anonymous viewer", async () => {
    render(<StaticReportViewer shareData={shareData()} shareMode="PUBLIC" />);
    await screen.findByTestId("report-renderer");
    expect(
      fetchMock.mock.calls.some(([url]) => String(url) === "/api/reports/state")
    ).toBe(false);
    expect(screen.queryByTestId("view-in-full-app-link")).toBeNull();
  });

  it("shows the frozen banner and no full-app link for a frozen report", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ ...reportPayload, frozen: frozenMeta })
    );
    render(
      <StaticReportViewer
        shareData={shareData()}
        shareMode="PASSWORD_PROTECTED"
        isAuthenticatedUser
      />
    );

    expect(await screen.findByTestId("frozen-report-banner")).toHaveTextContent(
      frozenMeta.capturedAt
    );
    expect(screen.queryByTestId("view-in-full-app-link")).toBeNull();
  });

  it("sends the verified password token with the report request", async () => {
    sessionStorage.setItem(
      "share_token_abc",
      JSON.stringify({ token: "tok-123" })
    );
    render(
      <StaticReportViewer
        shareData={shareData()}
        shareMode="PASSWORD_PROTECTED"
      />
    );

    await screen.findByTestId("report-renderer");
    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe("/api/share/abc/report");
    expect(url.searchParams.get("token")).toBe("tok-123");
  });

  it("shows the server's error when the report request fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValue(jsonResponse({ error: "Link expired" }, false));
    render(<StaticReportViewer shareData={shareData()} shareMode="PUBLIC" />);

    expect(await screen.findByText("Link expired")).toBeInTheDocument();
    expect(screen.queryByTestId("report-renderer")).toBeNull();
  });
});
