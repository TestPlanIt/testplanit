import { TooltipProvider } from "@/components/ui/tooltip";
import { render, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useReportColumns } from "./useReportColumns";

// Mock next/navigation first
vi.mock("next/navigation", () => ({
  redirect: vi.fn(),
  permanentRedirect: vi.fn(),
  usePathname: () => "/test",
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
  }),
}));

// Mock lib/navigation
vi.mock("~/lib/navigation", () => ({
  Link: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
  }),
  usePathname: () => "/test",
  redirect: vi.fn(),
}));

// Mock dependencies
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => {
    // Return proper capitalization for the "unknown" key
    if (key === "unknown") return "Unknown";
    return key;
  },
  useLocale: () => "en",
}));

vi.mock("@/components/tables/tableFeatures", () => ({
  createColumnHelper: () => ({
    accessor: (accessor: any, config: any) => ({ accessor, ...config }),
  }),
}));

// Mock components
vi.mock("~/components/UserNameCell", () => ({
  UserNameCell: ({ userId }: { userId: string }) => <span>User: {userId}</span>,
}));

vi.mock("~/components/StatusDisplay", () => ({
  default: ({ name, color }: { name: string; color?: string }) => (
    <span>
      Status: {name} ({color})
    </span>
  ),
}));

vi.mock("~/components/TemplateNameDisplay", () => ({
  TemplateNameDisplay: ({ name }: { name: string }) => (
    <span>Template: {name}</span>
  ),
}));

vi.mock("~/components/WorkflowStateDisplay", () => ({
  WorkflowStateDisplay: ({ state }: { state: any }) => (
    <span>State: {state.name}</span>
  ),
}));

vi.mock("~/components/RelativeTimeTooltip", () => ({
  RelativeTimeTooltip: ({ date }: { date: string }) => (
    <span>Date: {date}</span>
  ),
}));

// Mock HelpPopover component
vi.mock("~/components/ui/help-popover", () => ({
  HelpPopover: ({ helpKey }: { helpKey: string }) => (
    <span>Help: {helpKey}</span>
  ),
}));

describe("useReportColumns", () => {
  const mockData = [
    {
      status: { id: 1, name: "Passed", color: "#10b981" },
      template: {
        id: 2,
        name: "Regression Tests",
        templateName: "Regression Tests",
      },
      project: { id: 3, name: "Test Project", title: "Test Project" },
      state: { id: 4, name: "Active", icon: "play", color: "#3b82f6" },
      configuration: { id: 5, name: "Chrome on Windows" },
      folder: { id: 6, name: "Integration Tests" },
      role: { id: 7, name: "QA Engineer" },
      milestone: { id: 8, name: "Release 2.0" },
      session: { id: 9, name: "Exploratory Session #1" },
      issueType: { id: 10, name: "Bug" },
      testRun: { id: 11, name: "Nightly Run #123" },
      testCase: { id: 12, name: "Login Test Case" },
      testResults: 100,
    },
  ];

  describe("Dimension Display", () => {
    it("should display status dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["status"], ["testResults"])
      );

      const columns = result.current;
      const statusColumn = columns.find((col: any) => col.id === "status");

      // Create a mock info object
      const mockInfo = {
        getValue: () => 1, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      // Render the cell
      const cellContent = statusColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("Status: Passed (#10b981)")).toBeTruthy();
    });

    it("should display template dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["template"], ["testResults"])
      );

      const columns = result.current;
      const templateColumn = columns.find((col: any) => col.id === "template");

      const mockInfo = {
        getValue: () => 2, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      const cellContent = templateColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("Template: Regression Tests")).toBeTruthy();
    });

    it("should display project dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["project"], ["testResults"])
      );

      const columns = result.current;
      const projectColumn = columns.find((col: any) => col.id === "project");

      const mockInfo = {
        getValue: () => 3, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      const cellContent = projectColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("Test Project")).toBeTruthy();
    });

    it("should display state dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["state"], ["testResults"])
      );

      const columns = result.current;
      const stateColumn = columns.find((col: any) => col.id === "state");

      const mockInfo = {
        getValue: () => 4, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      const cellContent = stateColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("State: Active")).toBeTruthy();
    });

    it("should handle missing dimension data gracefully", () => {
      const { result } = renderHook(() =>
        useReportColumns(["status"], ["testResults"])
      );

      const columns = result.current;
      const statusColumn = columns.find((col: any) => col.id === "status");

      const mockInfo = {
        getValue: () => null,
        row: {
          original: { status: null, testResults: 0 },
        },
      };

      const cellContent = statusColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("Status: labels.unknown ()")).toBeTruthy();
    });

    // Tests for dimensions that were showing IDs instead of names
    it("should display configuration dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["configuration"], ["testResults"])
      );

      const columns = result.current;
      const configColumn = columns.find(
        (col: any) => col.id === "configuration"
      );

      const mockInfo = {
        getValue: () => 5, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      const cellContent = configColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("Chrome on Windows")).toBeTruthy();
    });

    it("should display folder dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["folder"], ["testResults"])
      );

      const columns = result.current;
      const folderColumn = columns.find((col: any) => col.id === "folder");

      const mockInfo = {
        getValue: () => 6, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      const cellContent = folderColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("Integration Tests")).toBeTruthy();
    });

    it("should display role dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["role"], ["testResults"])
      );

      const columns = result.current;
      const roleColumn = columns.find((col: any) => col.id === "role");

      const mockInfo = {
        getValue: () => 7, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      const cellContent = roleColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("QA Engineer")).toBeTruthy();
    });

    it("should display milestone dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["milestone"], ["testResults"])
      );

      const columns = result.current;
      const milestoneColumn = columns.find(
        (col: any) => col.id === "milestone"
      );

      const mockInfo = {
        getValue: () => 8, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      const cellContent = milestoneColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("Release 2.0")).toBeTruthy();
    });

    it("should display session dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["session"], ["testResults"])
      );

      const columns = result.current;
      const sessionColumn = columns.find((col: any) => col.id === "session");

      const mockInfo = {
        getValue: () => 9, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      const cellContent = sessionColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("Exploratory Session #1")).toBeTruthy();
    });

    it("should display issueType dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["issueType"], ["testResults"])
      );

      const columns = result.current;
      const issueTypeColumn = columns.find(
        (col: any) => col.id === "issueType"
      );

      const mockInfo = {
        getValue: () => 10, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      const cellContent = issueTypeColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("Bug")).toBeTruthy();
    });

    it("should display testRun dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["testRun"], ["testResults"])
      );

      const columns = result.current;
      const testRunColumn = columns.find((col: any) => col.id === "testRun");

      const mockInfo = {
        getValue: () => 11, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      const cellContent = testRunColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("Nightly Run #123")).toBeTruthy();
    });

    it("should display testCase dimension correctly", () => {
      const { result } = renderHook(() =>
        useReportColumns(["testCase"], ["testResults"])
      );

      const columns = result.current;
      const testCaseColumn = columns.find((col: any) => col.id === "testCase");

      const mockInfo = {
        getValue: () => 12, // Accessor returns just the ID
        row: {
          original: mockData[0],
        },
      };

      const cellContent = testCaseColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("Login Test Case")).toBeTruthy();
    });

    it("should handle missing data for generic dimensions", () => {
      const { result } = renderHook(() =>
        useReportColumns(["configuration"], ["testResults"])
      );

      const columns = result.current;
      const configColumn = columns.find(
        (col: any) => col.id === "configuration"
      );

      const mockInfo = {
        getValue: () => 99, // Non-existent ID
        row: {
          original: { configuration: null, testResults: 0 },
        },
      };

      const cellContent = configColumn.cell(mockInfo);
      const { getByText } = render(cellContent);

      expect(getByText("access.none")).toBeTruthy();
    });
  });

  describe("Accessor Function", () => {
    it("should return ID for object dimensions to enable proper grouping", () => {
      const { result } = renderHook(() =>
        useReportColumns(
          ["status", "template", "configuration", "milestone"],
          ["testResults"]
        )
      );

      const columns = result.current;
      const statusColumn = columns.find((col: any) => col.id === "status");
      const templateColumn = columns.find((col: any) => col.id === "template");
      const configColumn = columns.find(
        (col: any) => col.id === "configuration"
      );
      const milestoneColumn = columns.find(
        (col: any) => col.id === "milestone"
      );

      // Test that accessor returns IDs for grouping
      expect(statusColumn.accessor(mockData[0])).toBe(1);
      expect(templateColumn.accessor(mockData[0])).toBe(2);
      expect(configColumn.accessor(mockData[0])).toBe(5);
      expect(milestoneColumn.accessor(mockData[0])).toBe(8);
    });

    it("should return ID for all dimension types that are objects", () => {
      const allObjectDimensions = [
        "status",
        "template",
        "project",
        "state",
        "configuration",
        "folder",
        "role",
        "milestone",
        "session",
        "issueType",
        "testRun",
        "testCase",
      ];

      const { result } = renderHook(() =>
        useReportColumns(allObjectDimensions, ["testResults"])
      );

      const columns = result.current;

      // Verify each dimension's accessor returns the ID
      allObjectDimensions.forEach((dimId) => {
        const column = columns.find((col: any) => col.id === dimId);
        const dimData = mockData[0][dimId as keyof (typeof mockData)[0]];

        if (dimData && typeof dimData === "object" && "id" in dimData) {
          expect(column.accessor(mockData[0])).toBe(dimData.id);
        }
      });
    });

    it("should handle primitive values in accessor", () => {
      const { result } = renderHook(() =>
        useReportColumns(["status"], ["testResults"])
      );

      const columns = result.current;
      const statusColumn = columns.find((col: any) => col.id === "status");

      // Test string value
      expect(statusColumn.accessor({ status: "passed" })).toBe("passed");

      // Test number value
      expect(statusColumn.accessor({ status: 123 })).toBe(123);
    });
  });

  describe("Critical Behavior: Accessor vs Cell Display", () => {
    it("should ensure accessor returns ID while cell displays name from row.original", () => {
      const dimensionsToTest = [
        "status",
        "template",
        "configuration",
        "milestone",
      ];

      const { result } = renderHook(() =>
        useReportColumns(dimensionsToTest, ["testResults"])
      );

      const columns = result.current;

      dimensionsToTest.forEach((dimId) => {
        const column = columns.find((col: any) => col.id === dimId);
        const mockRowData = mockData[0];

        // Accessor should return just the ID for grouping
        const accessorValue = column.accessor(mockRowData);
        expect(typeof accessorValue).toBe("number");

        // Cell should display the name from row.original
        const mockInfo = {
          getValue: () => accessorValue, // Returns just the ID
          row: {
            original: mockRowData, // Contains full object
          },
        };

        const cellContent = column.cell(mockInfo);
        const { container } = render(cellContent);
        const displayText = container.textContent;

        // Verify the display shows the name, not the ID
        const dimData = mockRowData[dimId as keyof typeof mockRowData];
        if (dimData && typeof dimData === "object" && "name" in dimData) {
          expect(displayText).toContain(dimData.name);
          expect(displayText).not.toBe(String(accessorValue));
        }
      });
    });

    it("should handle grouped rows correctly using original data", () => {
      const { result } = renderHook(() =>
        useReportColumns(["status"], ["testResults"])
      );

      const columns = result.current;
      const statusColumn = columns.find((col: any) => col.id === "status");

      // Mock grouped row with subRows
      const mockGroupedInfo = {
        row: {
          subRows: [
            {
              original: { status: { id: 1, name: "Passed", color: "#10b981" } },
              getValue: () => 1,
            },
            {
              original: { status: { id: 2, name: "Failed", color: "#ef4444" } },
              getValue: () => 2,
            },
          ],
        },
      };

      // The aggregatedCell should use original data, not getValue
      const aggregatedContent = statusColumn.aggregatedCell(mockGroupedInfo);
      expect(aggregatedContent).toBeTruthy();
    });
  });

  describe("Grouped duration totals", () => {
    // Three child rows of 1, 2 and 3 minutes (seconds), like three test cases
    // under one date.
    const groupedInfo = (metricId: string) => ({
      getValue: () => 0,
      row: {
        subRows: [60, 120, 180].map((seconds) => ({
          original: {},
          getValue: (id: string) => (id === metricId ? seconds : undefined),
        })),
      },
    });
    const renderAggregated = (metricId: string) => {
      const { result } = renderHook(() =>
        useReportColumns(["date", "testCase"], [metricId])
      );
      const column = result.current.find((col: any) => col.id === metricId);
      return render(
        <TooltipProvider>
          {column.aggregatedCell(groupedInfo(metricId))}
        </TooltipProvider>
      );
    };

    it("sums an average duration metric across the group and marks it with Σ", () => {
      const { container, getByTestId } = renderAggregated("avgElapsedTime");
      // 360 seconds, not the 120-second mean of the children.
      expect(container.textContent).toContain("6 minutes");
      expect(container.textContent).not.toContain("2 minutes");
      expect(getByTestId("grouped-duration-total").textContent).toContain("Σ");
    });

    it("sums a total duration metric without the marker", () => {
      const { container, queryByTestId } = renderAggregated("totalElapsedTime");
      expect(container.textContent).toContain("6 minutes");
      expect(queryByTestId("grouped-duration-total")).toBeNull();
      expect(container.textContent).not.toContain("Σ");
    });
  });

  describe("Dimensions of the LLM usage report", () => {
    const row = {
      integration: { id: 7, name: "OpenAI Prod" },
      feature: { id: "test_case_generation", name: "Test Case Generation" },
      model: { id: "m-1", name: "Model One" },
      outcome: { id: "false", name: "Failed" },
    } as Record<string, any>;
    const texts = (dimensionId: string, original: Record<string, any>) => {
      const { result } = renderHook(() =>
        useReportColumns([dimensionId], ["llmCallCount"])
      );
      const column = result.current.find((c: any) => c.id === dimensionId);
      const value = original[dimensionId]?.id;
      const leaf = render(
        column.cell({ getValue: () => value, row: { original } })
      ).container.textContent;
      const group = render(
        column.aggregatedCell({
          row: { subRows: [{ original, getValue: () => value }] },
        })
      ).container.textContent;
      return [leaf, group];
    };

    it.each([
      ["integration", "OpenAI Prod"],
      ["feature", "Test Case Generation"],
      ["model", "Model One"],
      ["outcome", "reports.metrics.failed"],
    ])("shows the name of %s, not its id", (dimensionId, name) => {
      expect(texts(dimensionId, row)).toEqual([name, name]);
    });

    it("shows a call with no integration as None", () => {
      const none = { integration: { id: null, name: "None" } };
      expect(texts("integration", none)).toEqual([
        "access.none",
        "access.none",
      ]);
    });
  });

  describe("Group rows whose children do not add up", () => {
    const groupText = (
      metricId: string,
      apiLabel: string,
      values: unknown[],
      groupTotals?: Record<string, number>
    ) => {
      const { result } = renderHook(() =>
        useReportColumns(["template", "creator"], [metricId], undefined, [
          { value: metricId, label: apiLabel, apiLabel },
        ])
      );
      const column = result.current.find((c: any) => c.id === metricId);
      return render(
        column.aggregatedCell({
          getValue: () => 0,
          row: {
            subRows: values.map((value) => ({
              original: groupTotals ? { groupTotals } : {},
              getValue: () => value,
            })),
          },
        })
      ).container.textContent;
    };

    it.each([
      ["passRate", "Pass Rate (%)", "90.0%", "50.0%"],
      ["automationRate", "Automation Rate (%)", "90.0%", "50.0%"],
      ["successRate", "Success Rate (%)", "90.0%", "50.0%"],
      ["averageSteps", "Average Steps per Case", "90.00", "50.00"],
    ])(
      "shows the group's own %s, and the rows' average when none was sent",
      (metricId, label, own, average) => {
        expect(groupText(metricId, label, [0, 100], { [label]: 90 })).toBe(own);
        expect(groupText(metricId, label, [0, 100])).toBe(average);
      }
    );

    it("shows the server's total, and the sum when it sent none", () => {
      const label = "Test Runs Count";
      expect(groupText("testRunCount", label, [3, 2], { [label]: 4 })).toBe(
        "4"
      );
      expect(groupText("testRunCount", label, [3, 2])).toBe("5");
      expect(groupText("testRunCount", label, [3, 2], { Other: 1 })).toBe("5");
    });

    it("shows the earliest first case and the latest last case", () => {
      const days = ["2026-01-05T00:00:00.000Z", "2026-02-07T00:00:00.000Z"];
      expect(groupText("firstCaseCreated", "First", [days[1], days[0]])).toBe(
        `Date: ${days[0]}`
      );
      expect(
        groupText("lastCaseCreated", "Last", [days[1], null, days[0]])
      ).toBe(`Date: ${days[1]}`);
      expect(groupText("lastCaseCreated", "Last", [null])).toBe("-");
    });

    it("shows the group's own creation span, never the sum of its rows", () => {
      const label = "Span";
      const id = "caseCreationSpan";
      expect(groupText(id, label, [10, 10], { [label]: 11 })).toBe("11");
      expect(groupText(id, label, [10, 10])).toBe("\u2014");
      expect(groupText(id, label, [10])).toBe("10");
    });
  });

  describe("Result field metrics", () => {
    // The builder's options: a translated label, and the English label the
    // rows are keyed by.
    const options = (figure: string) => [
      {
        value: `resultField_7_${figure}`,
        label: `Punteggio: ${figure}`,
        apiLabel: `Score: ${figure}`,
      },
    ];
    const column = (figure: string, onMetricClick?: any) => {
      const { result } = renderHook(() =>
        useReportColumns(
          ["testRun"],
          [`resultField_7_${figure}`],
          undefined,
          options(figure),
          onMetricClick
        )
      );
      return result.current.find(
        (col: any) => col.id === `resultField_7_${figure}`
      );
    };
    const cell = (figure: string, value: unknown, onMetricClick?: any) =>
      render(
        <TooltipProvider>
          {column(figure, onMetricClick).cell({
            getValue: () => value,
            row: { original: { [`Score: ${figure}`]: value } },
          })}
        </TooltipProvider>
      );
    const grouped = (figure: string, values: unknown[]) =>
      render(
        <TooltipProvider>
          {column(figure).aggregatedCell({
            getValue: () => 0,
            row: {
              subRows: values.map((value) => ({
                original: {},
                getValue: () => value,
              })),
            },
          })}
        </TooltipProvider>
      );

    it("takes its header from the option and reads its value by the English label", () => {
      const col = column("avg");
      const header = render(col.header()).container.textContent;
      expect(header).toContain("Punteggio: avg");
      // Each figure has its own help text.
      expect(header).toContain("reportMetrics.resultFieldAvg");
      expect(col.accessor({ "Score: avg": 0.74 })).toBe(0.74);
    });

    it("shows decimals, and a name that looks like a rate or a time changes nothing", () => {
      expect(cell("avg", 0.7412).container.textContent).toBe("0.741");
      expect(cell("max", 12).container.textContent).toBe("12");
      expect(cell("min", -3.5).container.textContent).toBe("-3.5");
      expect(cell("avg", 0).container.textContent).toBe("0");

      const { result } = renderHook(() =>
        useReportColumns(["testRun"], ["resultField_7_avg"], undefined, [
          {
            value: "resultField_7_avg",
            label: "Avg. Error Rate / Response Time",
            apiLabel: "Avg. Error Rate / Response Time",
          },
        ])
      );
      const { container } = render(
        <TooltipProvider>
          {result.current
            .find((col: any) => col.id === "resultField_7_avg")
            .cell({ getValue: () => 2.5, row: { original: {} } })}
        </TooltipProvider>
      );
      expect(container.textContent).toBe("2.5");
    });

    it("shows a dash, not 0, for a group with no value", () => {
      expect(cell("avg", null).container.textContent).toBe("\u2014");
      expect(cell("median", undefined).container.textContent).toBe("\u2014");
    });

    it("counts results with a value as a plain count", () => {
      expect(cell("count", 3).container.textContent).toBe("3");
      expect(cell("count", 0).container.textContent).toBe("0");
    });

    it("drills down from a figure, 0 and negative values included, but not from a dash", () => {
      const onMetricClick = vi.fn();
      const zero = cell("avg", 0, onMetricClick);
      zero.container.querySelector("span")!.click();
      const negative = cell("min", -2, onMetricClick);
      negative.container.querySelector("span")!.click();
      expect(onMetricClick).toHaveBeenCalledTimes(2);
      expect(onMetricClick).toHaveBeenLastCalledWith(
        expect.objectContaining({
          metricId: "resultField_7_min",
          metricValue: -2,
        })
      );

      const none = cell("avg", null, onMetricClick);
      none.container.querySelector("span")!.click();
      expect(onMetricClick).toHaveBeenCalledTimes(2);
    });

    it("gives a grouped row its minimum and maximum, and a dash for what cannot be derived", () => {
      expect(grouped("min", [0.5, 0.2, null]).container.textContent).toBe(
        "0.2"
      );
      expect(grouped("max", [0.5, 0.9, null]).container.textContent).toBe(
        "0.9"
      );
      for (const figure of ["avg", "median", "p90"]) {
        expect(grouped(figure, [0.5, 0.9]).container.textContent).toBe(
          "\u2014"
        );
      }
      expect(grouped("min", [null, null]).container.textContent).toBe("\u2014");
    });

    it("sums the count across a grouped row", () => {
      expect(grouped("count", [2, 3, 0]).container.textContent).toBe("5");
    });
  });

  describe("date dimension", () => {
    const value = { executedAt: "2025-03-03T00:00:00.000Z" };
    const info = { getValue: () => value, row: { original: { date: value } } };

    const renderDate = (dateGrouping?: any) => {
      const { result } = renderHook(() =>
        useReportColumns(
          ["date"],
          ["testResults"],
          undefined,
          undefined,
          undefined,
          undefined,
          dateGrouping
        )
      );
      const column = result.current.find((col: any) => col.id === "date");
      return render(<TooltipProvider>{column.cell(info)}</TooltipProvider>);
    };

    it("labels the UTC day by default", () => {
      expect(renderDate().container.textContent).toBe("3/3/2025");
    });

    it("spells out the period the row was grouped by", () => {
      expect(renderDate("weekly").container.textContent).toBe(
        "Mar 3, 2025 - Mar 9, 2025"
      );
      expect(renderDate("monthly").container.textContent).toBe("Mar 2025");
    });
  });
});
