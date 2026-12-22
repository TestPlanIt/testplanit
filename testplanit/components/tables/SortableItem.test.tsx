import { act } from "@testing-library/react";
import type { CSSProperties } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "~/test/test-utils";
import { getCommonPinningStyles } from "./dataTableShared";
import SortableItem from "./SortableItem";

const dnd = vi.hoisted(() => ({ dropSpec: null as any }));

vi.mock("react-dnd", () => ({
  useDrag: () => [{ isDragging: false }, vi.fn(), vi.fn()],
  useDrop: (spec: () => any) => {
    dnd.dropSpec = spec();
    return [{ handlerId: "handler", isOverCurrent: true }, vi.fn()];
  },
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(),
}));

function column(id: string, pinned: "start" | "end" | false) {
  return {
    id,
    getIsPinned: () => pinned,
    getIsLastColumn: () => false,
    getIsFirstColumn: () => false,
    getStart: () => 0,
    getAfter: () => 0,
    getSize: () => 100,
    columnDef: { cell: () => id },
  } as any;
}

const columns = [
  column("select", "start"),
  column("name", "start"),
  column("state", false),
  column("actions", "end"),
];

const row = {
  original: { id: 1, name: "Alpha", folderId: 1 },
  getVisibleCells: () =>
    columns.map((c) => ({
      id: `1_${c.id}`,
      column: c,
      getContext: () => ({}),
    })),
};

function renderRow() {
  return render(
    <table>
      <tbody>
        <SortableItem
          id="1"
          row={row}
          index={1}
          visibleColumns={columns}
          canDragTestCase
          onReorder={vi.fn()}
          cellPinningStyleFn={
            getCommonPinningStyles as (column: any) => CSSProperties
          }
        />
      </tbody>
    </table>
  );
}

function hoverAt(y: number) {
  act(() => {
    dnd.dropSpec.hover(
      { index: 5 },
      { isOver: () => true, getClientOffset: () => ({ x: 0, y }) }
    );
  });
}

describe("SortableItem drop line", () => {
  beforeEach(() => {
    dnd.dropSpec = null;
  });

  it.each([
    ["top", -1],
    ["bottom", 1],
  ])(
    "stacks the cell holding the %s line above every other cell in the row",
    (edge, y) => {
      renderRow();
      hoverAt(y);

      const cells = Array.from(
        screen.getByTestId("case-row-1").querySelectorAll("td")
      );
      const [first, ...others] = cells;

      expect(first.querySelector(`.${edge}-0.bg-primary`)).not.toBeNull();
      for (const cell of others) {
        expect(Number(first.style.zIndex)).toBeGreaterThan(
          Number(cell.style.zIndex)
        );
      }
    }
  );
});
