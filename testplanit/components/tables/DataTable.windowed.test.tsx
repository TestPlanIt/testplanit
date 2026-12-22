import { type ColumnDef } from "@/components/tables/tableFeatures";
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "~/test/test-utils";
import { DataTable, WINDOWED_ROWS_MIN } from "./DataTable";

vi.mock("~/lib/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  NextIntlClientProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));

interface Row {
  id: number;
  name: string;
}

const columns: ColumnDef<Row, any>[] = [
  {
    id: "name",
    accessorKey: "name",
    header: "Name",
    cell: ({ getValue }) => String(getValue()),
  },
];

const rowsOf = (count: number): Row[] =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    name: `Case ${index + 1}`,
  }));

function renderTable(
  count: number,
  props: Partial<React.ComponentProps<typeof DataTable<Row>>> = {}
) {
  return render(
    <DataTable
      columns={columns}
      data={rowsOf(count)}
      scrollToSelectedRow={false}
      columnVisibility={{}}
      onColumnVisibilityChange={vi.fn()}
      onSortChange={vi.fn()}
      {...props}
    />
  );
}

const mountedRows = (container: HTMLElement) =>
  container.querySelectorAll("tbody tr[data-row-index]");

describe("DataTable row windowing", () => {
  it("renders every row when windowing is off", () => {
    const { container } = renderTable(500);

    expect(mountedRows(container)).toHaveLength(500);
    expect(container.querySelector("tr[data-row-gap]")).toBeNull();
  });

  it("renders every row of a table at or under the windowing minimum", () => {
    const { container } = renderTable(WINDOWED_ROWS_MIN, { windowRows: true });

    expect(mountedRows(container)).toHaveLength(WINDOWED_ROWS_MIN);
    expect(container.querySelector("tr[data-row-gap]")).toBeNull();
  });

  it("mounts only the rows near the viewport and a spacer for the rest", () => {
    const { container } = renderTable(2000, { windowRows: true });

    const mounted = mountedRows(container);
    expect(mounted.length).toBeGreaterThan(0);
    expect(mounted.length).toBeLessThan(200);
    // The window starts at the first row and its rows are consecutive.
    expect(mounted[0].getAttribute("data-row-index")).toBe("0");
    expect(mounted[mounted.length - 1].getAttribute("data-row-index")).toBe(
      String(mounted.length - 1)
    );
    const gap = container.querySelector<HTMLElement>("tr[data-row-gap]");
    expect(gap).not.toBeNull();
    expect(parseFloat(gap!.style.height)).toBeGreaterThan(0);
  });

  it("keeps the selected row mounted when the table scrolls to it", () => {
    // jsdom has no layout, so it has no scrollIntoView either.
    Element.prototype.scrollIntoView = vi.fn();
    renderTable(2000, {
      windowRows: true,
      scrollToSelectedRow: true,
      selectedRowId: 1500,
    });

    expect(screen.getByTestId("case-row-1500")).toBeInTheDocument();
  });

  it("asks for the next batch when the rendered rows reach the end", () => {
    const onLoadMore = vi.fn();
    renderTable(20, { windowRows: true, hasMore: true, onLoadMore });

    expect(onLoadMore).toHaveBeenCalled();
  });

  it("does not ask for more while the end is far from the viewport", () => {
    const onLoadMore = vi.fn();
    renderTable(2000, { windowRows: true, hasMore: true, onLoadMore });

    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it("does not ask again while a batch is on its way", () => {
    const onLoadMore = vi.fn();
    renderTable(20, {
      windowRows: true,
      hasMore: true,
      isLoadingMore: true,
      onLoadMore,
    });

    expect(onLoadMore).not.toHaveBeenCalled();
  });
});
