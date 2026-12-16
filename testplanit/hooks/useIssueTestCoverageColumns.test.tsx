import { resolveGroupableCellContent } from "@/components/tables/dataTableShared";
import { dataTableFeatures } from "@/components/tables/tableFeatures";
import { useTable } from "@tanstack/react-table";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useIssueTestCoverageSummaryColumns } from "./useIssueTestCoverageColumns";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en-US",
}));

vi.mock("@/components/tables/IssuesDisplay", () => ({
  IssuesDisplay: ({ name }: { name: string }) => <span>{name}</span>,
}));

vi.mock("@/components/tables/CaseDisplay", () => ({
  CaseDisplay: ({ name }: { name: string }) => <span>{name}</span>,
}));

const row = (
  id: number,
  issueId: number,
  project: { id: number; name: string }
) =>
  ({
    id,
    issueId,
    issueName: `ISSUE-${issueId}`,
    testCaseId: id,
    testCaseName: `Case ${id}`,
    project,
    lastStatusName: "Passed",
    lastExecutedAt: "2026-01-01T00:00:00.000Z",
  }) as any;

const mobile = { id: 10, name: "Mobile App" };
const web = { id: 6, name: "Web Portal" };
const data = [
  row(1, 100, mobile),
  row(2, 100, mobile),
  row(3, 100, mobile),
  row(4, 200, web),
];

// The app's own table features and cell resolver, so the table library's
// default aggregation applies exactly as it does in the report.
function GroupedCells({ columnId }: { columnId: string }) {
  const columns = useIssueTestCoverageSummaryColumns(
    undefined,
    ["project", "issue"],
    true
  );
  const table = useTable({
    features: dataTableFeatures,
    data,
    columns,
    state: { grouping: ["issueId"] },
  });

  return (
    <ul>
      {table.getRowModel().rows.map((groupRow) => {
        const cell = groupRow
          .getAllCells()
          .find((candidate) => candidate.column.id === columnId)!;
        return (
          <li key={groupRow.id}>
            {resolveGroupableCellContent(cell, groupRow, true, (key) => key)}
          </li>
        );
      })}
    </ul>
  );
}

describe("useIssueTestCoverageSummaryColumns", () => {
  it("shows the project name on a row grouped by issue, not a sum of project ids", () => {
    render(<GroupedCells columnId="project" />);

    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent)
    ).toEqual(["Mobile App", "Web Portal"]);
  });

  it.each(["lastStatusName", "lastExecutedAt"])(
    "leaves %s blank on an issue row instead of showing its first test case's",
    (columnId) => {
      render(<GroupedCells columnId={columnId} />);

      for (const item of screen.getAllByRole("listitem")) {
        expect(item).toBeEmptyDOMElement();
      }
    }
  );
});
