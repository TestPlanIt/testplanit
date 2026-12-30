import { render, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useDrillDownColumns } from "./useDrillDownColumns";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en-US",
}));

vi.mock("~/lib/navigation", () => ({
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));

// The hook only wires these into cells; their own rendering is not under test.
vi.mock("~/components/ConfigurationNameDisplay", () => ({
  ConfigurationNameDisplay: () => null,
}));
vi.mock("~/components/IssuePriorityDisplay", () => ({
  IssuePriorityDisplay: () => null,
}));
vi.mock("~/components/IssueStatusDisplay", () => ({
  IssueStatusDisplay: () => null,
}));
vi.mock("~/components/MilestoneIconAndName", () => ({
  MilestoneIconAndName: () => null,
}));
vi.mock("~/components/SessionNameDisplay", () => ({
  SessionNameDisplay: ({ session }: { session: { name?: string } }) => (
    <span>{session.name}</span>
  ),
}));
vi.mock("~/components/StatusDisplay", () => ({
  default: ({ name, unfilled }: { name: string; unfilled?: boolean }) => (
    <span
      data-testid="status-display"
      data-unfilled={unfilled ? "" : undefined}
    >
      {name}
    </span>
  ),
}));
vi.mock("~/components/tables/UserNameCell", () => ({
  UserNameCell: () => null,
}));
vi.mock("~/components/tables/CaseDisplay", () => ({
  CaseDisplay: () => null,
}));
vi.mock("~/components/CodeRepositoryName", () => ({
  CodeRepositoryName: () => null,
}));
vi.mock("~/components/TestRunNameDisplay", () => ({
  TestRunNameDisplay: () => null,
}));
vi.mock("~/components/WorkflowStateDisplay", () => ({
  WorkflowStateDisplay: () => null,
}));

function renderStatusCell(row: Record<string, unknown>) {
  const { result } = renderHook(() =>
    useDrillDownColumns({ metricId: "milestoneCompletion" })
  );
  const column = result.current.find((c) => c.id === "status") as any;
  expect(column).toBeDefined();
  const cell = column.cell({
    row: { original: row },
    getValue: () => row.status,
  });
  return render(<>{cell}</>);
}

// Milestone Completion drills into run cases. A case with no status has
// never been executed: Pending while its run is open, Untested once the run
// is completed and locked.
describe("useDrillDownColumns milestoneCompletion status column", () => {
  it("shows Pending for an unexecuted case in an open run", () => {
    const { container } = renderStatusCell({
      id: 1,
      status: null,
      testRun: { id: 10, name: "Open run", isCompleted: false },
    });
    expect(container.textContent).toBe("status.pending");
    expect(container.querySelector("[data-unfilled]")).not.toBeNull();
  });

  it("shows Untested for an unexecuted case in a completed run", () => {
    const { container } = renderStatusCell({
      id: 2,
      status: null,
      testRun: { id: 11, name: "Done run", isCompleted: true },
    });
    expect(container.textContent).toBe("labels.untested");
    expect(container.querySelector("[data-unfilled]")).toBeNull();
  });

  it("falls back to Pending when the row carries no run", () => {
    const { container } = renderStatusCell({ id: 3, status: null });
    expect(container.textContent).toBe("status.pending");
  });

  it("renders the real status regardless of run completion", () => {
    const { getByTestId } = renderStatusCell({
      id: 4,
      status: { name: "Passed", color: { value: "#0f0" } },
      testRun: { id: 11, name: "Done run", isCompleted: true },
    });
    expect(getByTestId("status-display").textContent).toBe("Passed");
  });
});

// A result field's figure drills into the results behind it. The list is the
// one the elapsed-time metrics use, with the field's value first.
describe("useDrillDownColumns result field metrics", () => {
  const columns = (metricId: string) =>
    renderHook(() => useDrillDownColumns({ metricId })).result.current as any[];

  it("lists the value, then the case, run, tester and date", () => {
    expect(columns("resultField_7_p90").map((c) => c.id)).toEqual([
      "resultFieldValue",
      "testCase",
      "testRun",
      "executedBy",
      "executedAt",
    ]);
    // The elapsed-time list keeps its duration column.
    expect(columns("avgElapsedTime")[0].id).toBe("elapsed");
  });

  it("heads the value column with the field's name", () => {
    const header = (resultFieldName?: string) => {
      const column = (
        renderHook(() =>
          useDrillDownColumns({
            metricId: "resultField_7_avg",
            resultFieldName,
          })
        ).result.current as any[]
      )[0];
      return render(<>{column.header()}</>).container.textContent;
    };
    expect(header("Judge score")).toBe("Judge score");
    // A saved link from before the name was passed falls back to "Value".
    expect(header()).toBe(header(undefined));
    expect(header()).not.toBe("");
  });

  it("shows the value with its decimals", () => {
    const column = columns("resultField_7_avg")[0];
    const cell = (value: unknown) =>
      render(<>{column.cell({ getValue: () => value })}</>).container
        .textContent;
    expect(column.accessorFn({ resultFieldValue: 0.9 })).toBe(0.9);
    expect(cell(0.91234)).toBe("0.912");
    expect(cell(0)).toBe("0");
    expect(cell(undefined)).toBe("\u2014");
  });
});

// A session in the Trash has no page to open, so its name is not a link.
describe("useDrillDownColumns session name", () => {
  const sessionCell = (
    metricId: string,
    columnId: string,
    original: Record<string, unknown>
  ) => {
    const columns = renderHook(() => useDrillDownColumns({ metricId })).result
      .current as any[];
    const column = columns.find((c) => c.id === columnId);
    return render(<>{column.cell({ row: { original } })}</>).container;
  };
  const session = (isDeleted: boolean) => ({
    id: 5,
    name: "Checkout tour",
    isDeleted,
    project: { id: 7 },
  });

  it.each([
    ["sessions", "name", session],
    ["averageDuration", "name", session],
    [
      "sessionResultCount",
      "session",
      (isDeleted: boolean) => ({ session: session(isDeleted) }),
    ],
  ] as const)("%s: links a live session only", (metricId, columnId, row) => {
    const live = sessionCell(metricId, columnId, row(false));
    expect(live.querySelector("a")?.getAttribute("href")).toBe(
      "/projects/sessions/7/5"
    );

    const deleted = sessionCell(metricId, columnId, row(true));
    expect(deleted.querySelector("a")).toBeNull();
    expect(deleted.textContent).toBe("Checkout tour");
  });
});
