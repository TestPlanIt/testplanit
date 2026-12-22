import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// Use vi.hoisted() for stable mock references to prevent infinite useEffect re-renders
const {
  mockStandardColumns,
  mockAutomationTrendsColumns,
  mockFlakyTestsColumns,
  mockTestCaseHealthColumns,
  mockIssueTestCoverageColumns,
  mockExecutionLogColumns,
} = vi.hoisted(() => {
  const col = (id: string) => ({
    id,
    accessorKey: id,
    header: id,
    cell: ({ row }: any) => row.getValue(id) ?? "",
  });
  return {
    mockStandardColumns: [col("name"), col("value")],
    mockAutomationTrendsColumns: [col("date"), col("automated")],
    mockFlakyTestsColumns: [col("testName"), col("flipCount")],
    mockTestCaseHealthColumns: [col("testCase"), col("health")],
    mockIssueTestCoverageColumns: [col("issue"), col("coverage")],
    mockExecutionLogColumns: [col("testCaseName"), col("statusName")],
  };
});

// Mock next-intl
vi.mock("next-intl", () => ({
  useLocale: () => "en-US",
  useTranslations: () => (key: string) => key.split(".").pop() ?? key,
}));

// Mock column hooks with stable refs
vi.mock("~/hooks/useReportColumns", () => ({
  useReportColumns: () => mockStandardColumns,
}));

vi.mock("~/hooks/useAutomationTrendsColumns", () => ({
  useAutomationTrendsColumns: () => mockAutomationTrendsColumns,
}));

vi.mock("~/hooks/useFlakyTestsColumns", () => ({
  useFlakyTestsColumns: () => mockFlakyTestsColumns,
}));

vi.mock("~/hooks/useTestCaseHealthColumns", () => ({
  useTestCaseHealthColumns: () => mockTestCaseHealthColumns,
}));

vi.mock("~/hooks/useIssueTestCoverageColumns", () => ({
  useIssueTestCoverageSummaryColumns: () => mockIssueTestCoverageColumns,
}));

vi.mock("~/hooks/useExecutionLogColumns", () => ({
  useExecutionLogColumns: () => mockExecutionLogColumns,
}));

// Mock DataTable to render data rows for inspection and capture
// the props ReportRenderer forwards (incl. the infinite-scroll wiring).
const tableMock = vi.hoisted(() => ({ lastProps: null as any }));
vi.mock("~/components/tables/DataTable", () => ({
  DataTable: (props: any) => {
    tableMock.lastProps = props;
    return (
      <div data-testid="data-table">
        {props.data.map((row: any, i: number) => (
          <div key={i} data-testid="data-table-row">
            {props.columns.map((col: any) => (
              <span key={col.id || col.accessorKey}>
                {row[col.accessorKey] ?? ""}
              </span>
            ))}
          </div>
        ))}
      </div>
    );
  },
}));

// Mock ReportChart to avoid D3 complexity
const chartMock = vi.hoisted(() => ({ renders: 0 }));
vi.mock("@/components/dataVisualizations/ReportChart", () => ({
  ReportChart: ({
    results,
    chartSummary,
  }: {
    results: any[];
    chartSummary?: { total: number } | null;
  }) => {
    chartMock.renders += 1;
    return (
      <div data-testid="report-chart">
        chart-data-length:{results.length}
        {chartSummary ? ` summary-total:${chartSummary.total}` : ""}
      </div>
    );
  },
}));

// Mock DateFormatter
vi.mock("@/components/DateFormatter", () => ({
  DateFormatter: ({ date }: { date: any }) => <span>{String(date)}</span>,
}));

// Mock ResizablePanelGroup components to render children directly
vi.mock("@/components/ui/resizable", () => ({
  ResizablePanelGroup: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="resizable-group">{children}</div>
  ),
  ResizablePanel: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="resizable-panel">{children}</div>
  ),
  ResizableHandle: () => <div data-testid="resizable-handle" />,
}));

import { ReportRenderer } from "./ReportRenderer";

const defaultProps = {
  results: [],
  reportType: "repository-stats",
  loadedCount: 0,
  totalCount: 0,
  hasMore: false,
  isLoading: false,
  onLoadMore: vi.fn(),
  onSortChange: vi.fn(),
  columnVisibility: {},
  onColumnVisibilityChange: vi.fn(),
};

const sampleResults = [
  { name: "Test A", value: "10" },
  { name: "Test B", value: "20" },
];

describe("ReportRenderer", () => {
  it("renders empty state when results is empty array", () => {
    render(<ReportRenderer {...defaultProps} results={[]} />);
    expect(screen.getByText("noResultsFound")).toBeInTheDocument();
  });

  it("renders the caller's prompt instead of 'no results' for a report that cannot run yet", () => {
    render(
      <ReportRenderer
        {...defaultProps}
        reportType="requirement-coverage-changes"
        results={[]}
        emptyPrompt="Choose a baseline snapshot to run this report."
      />
    );
    expect(screen.getByTestId("report-empty-prompt")).toBeInTheDocument();
    expect(
      screen.getByText("Choose a baseline snapshot to run this report.")
    ).toBeInTheDocument();
    expect(screen.queryByText("noResultsFound")).toBeNull();
  });

  it("keeps the loading state ahead of the prompt while a first run is pending", () => {
    render(
      <ReportRenderer
        {...defaultProps}
        reportType="requirement-coverage-changes"
        results={[]}
        awaitingFirstRun
        emptyPrompt="Choose a baseline snapshot to run this report."
      />
    );
    expect(screen.queryByTestId("report-empty-prompt")).toBeNull();
  });

  it("renders 'select dimension and metric' message when no dimensions or metrics", () => {
    render(
      <ReportRenderer
        {...defaultProps}
        results={[]}
        dimensions={[]}
        metrics={[]}
      />
    );
    expect(
      screen.getByText("selectAtLeastOneDimensionAndMetric")
    ).toBeInTheDocument();
  });

  it("renders 'no data matching criteria' when dimensions and metrics provided but no results", () => {
    render(
      <ReportRenderer
        {...defaultProps}
        results={[]}
        dimensions={[{ value: "user", label: "User" }]}
        metrics={[{ value: "count", label: "Count" }]}
      />
    );
    expect(screen.getByText("noDataMatchingCriteria")).toBeInTheDocument();
  });

  it("renders results table when results array is non-empty", () => {
    render(
      <ReportRenderer
        {...defaultProps}
        results={sampleResults}
        totalCount={2}
        reportType="repository-stats"
      />
    );
    expect(screen.getByTestId("data-table")).toBeInTheDocument();
    expect(screen.getAllByTestId("data-table-row")).toHaveLength(2);
  });

  it("renders chart visualization section when chartData is provided with dimensions and metrics", () => {
    render(
      <ReportRenderer
        {...defaultProps}
        results={sampleResults}
        chartData={sampleResults}
        reportType="repository-stats"
        dimensions={[{ value: "user", label: "User" }]}
        metrics={[{ value: "count", label: "Count" }]}
        totalCount={2}
      />
    );
    expect(screen.getByTestId("report-chart")).toBeInTheDocument();
  });

  it("renders with preGeneratedColumns when provided", () => {
    const preGeneratedColumns = [
      {
        id: "custom1",
        accessorKey: "custom1",
        header: "Custom 1",
        cell: () => "",
      },
    ];
    render(
      <ReportRenderer
        {...defaultProps}
        results={sampleResults}
        reportType="repository-stats"
        preGeneratedColumns={preGeneratedColumns}
        totalCount={2}
      />
    );
    // DataTable rendered, preGenerated cols used (no error)
    expect(screen.getByTestId("data-table")).toBeInTheDocument();
  });

  it("renders automation-trends report type using automation trends columns", () => {
    const trendResults = [
      { date: "2024-01-01", automated: "5" },
      { date: "2024-01-08", automated: "10" },
    ];
    render(
      <ReportRenderer
        {...defaultProps}
        results={trendResults}
        reportType="automation-trends"
        totalCount={2}
      />
    );
    expect(screen.getByTestId("data-table")).toBeInTheDocument();
    // Automation trends renders chart by default (isAutomationTrends = true)
    expect(screen.getByTestId("report-chart")).toBeInTheDocument();
  });

  it("renders reportSummary and reportGeneratedAt when provided", () => {
    render(
      <ReportRenderer
        {...defaultProps}
        results={sampleResults}
        reportType="repository-stats"
        totalCount={2}
        reportSummary="Summary text"
        reportGeneratedAt={new Date("2024-01-01")}
      />
    );
    expect(screen.getByText("Summary text")).toBeInTheDocument();
  });

  it("renders every row it is given (no pagination slicing)", () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      name: `Test ${i + 1}`,
      value: String(i),
    }));
    render(
      <ReportRenderer
        {...defaultProps}
        results={many}
        loadedCount={120}
        totalCount={120}
        reportType="repository-stats"
      />
    );
    expect(screen.getAllByTestId("data-table-row")).toHaveLength(120);
  });

  it("shows a 'Showing X of Y' summary instead of pagination controls", () => {
    render(
      <ReportRenderer
        {...defaultProps}
        results={sampleResults}
        loadedCount={2}
        totalCount={50}
        reportType="repository-stats"
      />
    );
    expect(screen.getByTestId("report-results-summary").textContent).toBe(
      "showing 2 of 50 results"
    );
  });

  it("forwards the infinite-scroll wiring to the virtualized table", () => {
    const onLoadMore = vi.fn();
    render(
      <ReportRenderer
        {...defaultProps}
        results={sampleResults}
        loadedCount={2}
        totalCount={100}
        hasMore={true}
        isLoading={true}
        onLoadMore={onLoadMore}
        reportType="cross-project-execution-log"
      />
    );
    expect(tableMock.lastProps.hasMore).toBe(true);
    expect(tableMock.lastProps.isLoading).toBe(true);
    expect(tableMock.lastProps.onLoadMore).toBe(onLoadMore);
    // Execution-log wires sub-rows (steps) for expansion.
    expect(typeof tableMock.lastProps.getSubRows).toBe("function");
  });

  it("shows a spinner on the disabled export button while the CSV is built", () => {
    const props = {
      ...defaultProps,
      results: sampleResults,
      loadedCount: 2,
      totalCount: 2,
      onExportCsv: vi.fn(),
    };
    const { rerender } = render(<ReportRenderer {...props} />);
    const button = screen.getByTestId("report-export-csv-button");
    expect(button).toBeEnabled();
    expect(button.querySelector(".animate-spin")).toBeNull();

    rerender(<ReportRenderer {...props} isExportingCsv />);
    expect(button).toBeDisabled();
    expect(button.querySelector(".animate-spin")).not.toBeNull();
  });

  it("leaves the execution-log chart alone when the table loads more rows (#915)", () => {
    const breakdown = [
      { statusId: 1, statusName: "Passed", count: 6 },
      { statusId: 2, statusName: "Failed", count: 11 },
    ];
    const page1 = [{ id: 1, testCaseName: "Case 1", statusName: "Passed" }];
    const page2 = [{ id: 2, testCaseName: "Case 2", statusName: "Failed" }];
    // Stable arrays, as ReportBuilder passes its state.
    const props = {
      ...defaultProps,
      reportType: "execution-log",
      chartData: breakdown,
      dimensions: [],
      metrics: [],
      projects: [],
      totalCount: 2,
    };

    const { rerender } = render(
      <ReportRenderer {...props} results={page1} loadedCount={1} hasMore />
    );
    const rendersAfterFirstPage = chartMock.renders;

    rerender(
      <ReportRenderer
        {...props}
        results={[...page1, ...page2]}
        loadedCount={2}
        hasMore={false}
      />
    );
    expect(screen.getAllByTestId("data-table-row")).toHaveLength(2);
    expect(chartMock.renders).toBe(rendersAfterFirstPage);

    // A new run brings a new breakdown, which the chart does draw.
    rerender(
      <ReportRenderer
        {...props}
        chartData={[{ statusId: 1, statusName: "Passed", count: 2 }]}
        results={[...page1, ...page2]}
        loadedCount={2}
        hasMore={false}
      />
    );
    expect(chartMock.renders).toBe(rendersAfterFirstPage + 1);
  });
});
