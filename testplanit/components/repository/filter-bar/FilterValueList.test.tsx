import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { MAX_VALUES_PER_PREDICATE } from "~/lib/schemas/repositoryFilterPredicates";
import { FilterValueList } from "./FilterValueList";
import type { FilterValueOption } from "./valueOptions";

beforeAll(() => {
  // cmdk scrolls the selected item into view; jsdom has no implementation.
  Element.prototype.scrollIntoView = vi.fn();
});

const shortOptions: FilterValueOption[] = [
  { id: 1, name: "smoke", count: 4 },
  { id: 2, name: "regression", count: 9 },
];

const manyOptions: FilterValueOption[] = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1,
  name: `Tag ${i + 1}`,
  count: i,
}));

describe("FilterValueList", () => {
  it("renders option rows with counts and no search input under the threshold", () => {
    render(
      <FilterValueList
        options={shortOptions}
        selectedValues={[]}
        onToggle={() => {}}
      />
    );
    expect(screen.getByTestId("filter-value-option-1")).toHaveTextContent(
      "smoke"
    );
    expect(screen.getByTestId("filter-value-option-1")).toHaveTextContent("4");
    expect(screen.queryByTestId("filter-value-search")).not.toBeInTheDocument();
  });

  it("draws an unfilled option as a dashed ring and the rest in their colour", () => {
    render(
      <FilterValueList
        options={[
          {
            id: "untested",
            name: "Pending",
            color: { value: "#B1B2B3" },
            unfilled: true,
          },
          { id: 1, name: "Untested", color: { value: "#B1B2B3" } },
        ]}
        selectedValues={[]}
        onToggle={() => {}}
      />
    );
    expect(
      screen
        .getByTestId("filter-value-option-untested")
        .querySelector("[data-status-unfilled]")
    ).toHaveClass("border-dashed");
    expect(
      screen
        .getByTestId("filter-value-option-1")
        .querySelector("[data-status-unfilled]")
    ).toBeNull();
  });

  it("shows the search input above the threshold and filters rows", () => {
    render(
      <FilterValueList
        options={manyOptions}
        selectedValues={[]}
        onToggle={() => {}}
      />
    );
    const search = screen.getByTestId("filter-value-search");
    fireEvent.change(search, { target: { value: "Tag 12" } });
    expect(screen.getByTestId("filter-value-option-12")).toBeInTheDocument();
    expect(
      screen.queryByTestId("filter-value-option-1")
    ).not.toBeInTheDocument();
  });

  it("shows the no-matches empty state for a search with no hits", () => {
    render(
      <FilterValueList
        options={manyOptions}
        selectedValues={[]}
        onToggle={() => {}}
      />
    );
    fireEvent.change(screen.getByTestId("filter-value-search"), {
      target: { value: "zzz" },
    });
    expect(
      screen.getByText("common.ui.search.noResultsFound")
    ).toBeInTheDocument();
  });

  it("reports clicks through onToggle with the option id", () => {
    const onToggle = vi.fn();
    render(
      <FilterValueList
        options={shortOptions}
        selectedValues={[]}
        onToggle={onToggle}
      />
    );
    fireEvent.click(screen.getByTestId("filter-value-option-2"));
    expect(onToggle).toHaveBeenCalledWith(2);
  });

  it("marks selected options", () => {
    render(
      <FilterValueList
        options={shortOptions}
        selectedValues={[2]}
        onToggle={() => {}}
      />
    );
    expect(screen.getByTestId("filter-value-option-2")).toHaveAttribute(
      "data-checked",
      "true"
    );
    expect(screen.getByTestId("filter-value-option-1")).not.toHaveAttribute(
      "data-checked"
    );
  });

  it("supports a custom option label renderer", () => {
    render(
      <FilterValueList
        options={shortOptions}
        selectedValues={[]}
        onToggle={() => {}}
        renderOptionLabel={(option) => <em>custom-{option.name}</em>}
      />
    );
    expect(screen.getByText("custom-smoke")).toBeInTheDocument();
  });
});

describe("FilterValueList at the value cap", () => {
  const atCap = Array.from(
    { length: MAX_VALUES_PER_PREDICATE },
    (_, i) => i + 100
  );

  it("blocks further selections and says so", () => {
    const onToggle = vi.fn();
    render(
      <FilterValueList
        options={shortOptions}
        selectedValues={atCap}
        onToggle={onToggle}
      />
    );

    fireEvent.click(screen.getByTestId("filter-value-option-1"));
    expect(onToggle).not.toHaveBeenCalled();
    expect(screen.getByTestId("filter-value-limit")).toHaveTextContent(
      // vitest.setup.tsx carries its own message fixture, so t() echoes the key.
      "repository.filterBar.valueLimitReached"
    );
  });

  it("still allows deselecting an already-selected value at the cap", () => {
    const onToggle = vi.fn();
    render(
      <FilterValueList
        options={shortOptions}
        selectedValues={[1, ...atCap.slice(1)]}
        onToggle={onToggle}
      />
    );

    fireEvent.click(screen.getByTestId("filter-value-option-1"));
    expect(onToggle).toHaveBeenCalledWith(1);
  });

  it("shows no notice below the cap", () => {
    render(
      <FilterValueList
        options={shortOptions}
        selectedValues={[1]}
        onToggle={() => {}}
      />
    );
    expect(screen.queryByTestId("filter-value-limit")).not.toBeInTheDocument();
  });
});
