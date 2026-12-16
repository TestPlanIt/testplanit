import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReportMultiLineChart } from "./ReportMultiLineChart";

vi.mock("next-intl", () => ({ useLocale: () => "en-US" }));

// The plot area of a laptop-sized report panel.
vi.mock("~/hooks/useResponsiveSVG", () => ({
  default: () => ({ width: 640, height: 200 }),
}));

const point = (date: string, value: number) => ({
  date: new Date(date),
  value,
  formattedValue: String(value),
});

const data = [
  {
    name: "Automated",
    values: [point("2026-01-01", 2), point("2026-02-01", 4)],
  },
  { name: "Manual", values: [point("2026-01-01", 6), point("2026-02-01", 5)] },
];

describe("ReportMultiLineChart", () => {
  const proto = SVGElement.prototype as unknown as {
    getTotalLength?: () => number;
  };
  const original = proto.getTotalLength;

  beforeEach(() => {
    proto.getTotalLength = () => 100;
  });
  afterEach(() => {
    proto.getTotalLength = original;
  });

  it("draws every line and both axes in a short plot area", () => {
    render(<ReportMultiLineChart data={data} />);
    const plot = screen.getByTestId("multi-line-chart-plot");

    expect(plot.querySelectorAll("path.line")).toHaveLength(2);
    expect(plot.querySelectorAll(".tick").length).toBeGreaterThan(2);
  });

  it("keeps the legend outside the measured plot area", () => {
    render(<ReportMultiLineChart data={data} />);
    const legend = screen.getByTestId("multi-line-chart-legend");

    expect(legend).toHaveTextContent("Automated");
    expect(legend).toHaveTextContent("Manual");
    expect(screen.getByTestId("multi-line-chart-plot")).not.toContainElement(
      legend
    );
  });
});
