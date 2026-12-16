import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CollapsibleFilters } from "./CollapsibleFilters";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const renderFilters = (collapsed: boolean, active: boolean[]) =>
  render(
    <CollapsibleFilters
      collapsed={collapsed}
      active={active}
      inlineClassName="flex"
      testIdPrefix="things"
    >
      <input aria-label="status" />
    </CollapsibleFilters>
  );

describe("CollapsibleFilters", () => {
  it("shows the controls in place when there is room", () => {
    renderFilters(false, [true]);
    expect(screen.getByLabelText("status")).toBeInTheDocument();
    expect(
      screen.queryByTestId("things-filters-button")
    ).not.toBeInTheDocument();
  });

  it("opens the controls from one button when collapsed", () => {
    renderFilters(true, [false, false]);
    expect(screen.queryByLabelText("status")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("things-filters-button"));
    expect(screen.getByLabelText("status")).toBeInTheDocument();
  });

  it("counts only the controls that are set", () => {
    const { unmount } = renderFilters(true, [true, false, true]);
    expect(screen.getByTestId("things-filters-count")).toHaveTextContent("2");
    unmount();

    renderFilters(true, [false, false]);
    expect(
      screen.queryByTestId("things-filters-count")
    ).not.toBeInTheDocument();
  });
});
