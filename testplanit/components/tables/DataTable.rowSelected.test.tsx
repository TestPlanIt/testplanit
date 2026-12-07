import { type ColumnDef } from "@/components/tables/tableFeatures";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "~/test/test-utils";
import { isSelectedRunCaseRow } from "~/utils/runCaseSelection";
import { DataTable } from "./DataTable";

vi.mock("~/lib/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  NextIntlClientProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));

interface RunCaseRow {
  id: number;
  name: string;
  testRunCaseId: number;
  testRunId: number;
}

const columns: ColumnDef<RunCaseRow, any>[] = [
  {
    id: "name",
    accessorKey: "name",
    header: "Name",
    cell: ({ getValue }) => String(getValue()),
  },
];

// One case in two member runs of a configuration group: both rows carry the
// repository case id.
const data: RunCaseRow[] = [
  { id: 7, name: "Login", testRunCaseId: 101, testRunId: 14 },
  { id: 7, name: "Login", testRunCaseId: 202, testRunId: 15 },
];

function renderTable(
  props: Partial<React.ComponentProps<typeof DataTable<RunCaseRow>>>
) {
  render(
    <DataTable
      columns={columns}
      data={data}
      getRowId={(row: RunCaseRow) => String(row.testRunCaseId)}
      scrollToSelectedRow={false}
      columnVisibility={{}}
      onColumnVisibilityChange={vi.fn()}
      onSortChange={vi.fn()}
      {...props}
    />
  );
  return screen.getAllByTestId("case-row-7");
}

describe("DataTable selected row", () => {
  it("highlights every row sharing the selected id by default", () => {
    const rows = renderTable({ selectedRowId: 7 });

    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute("data-row-selected")).toBe("true");
    expect(rows[1].getAttribute("data-row-selected")).toBe("true");
  });

  it("highlights only the row isRowSelected picks", () => {
    const rows = renderTable({
      selectedRowId: 7,
      isRowSelected: (row) => isSelectedRunCaseRow(row, 7, 15),
    });

    expect(rows[0].getAttribute("data-row-selected")).toBeNull();
    expect(rows[1].getAttribute("data-row-selected")).toBe("true");
    expect(rows[1].className).toContain("bg-primary/20");
    expect(rows[0].className).not.toContain("bg-primary/20");
  });
});
