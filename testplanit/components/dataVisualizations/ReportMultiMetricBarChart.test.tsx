import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReportMultiMetricBarChart } from "./ReportMultiMetricBarChart";

vi.mock("next-intl", () => ({ useLocale: () => "en-US" }));
vi.mock("~/hooks/useResponsiveSVG", () => ({
  default: () => ({ width: 800, height: 500 }),
}));

describe("ReportMultiMetricBarChart", () => {
  const data = ["First run", "Second run"].flatMap((group) =>
    ["Test Results", "Pass Rate", "Avg. Score"].map((metricName, i) => ({
      group,
      metricName,
      value: i + 1,
      formattedValue: String(i + 1),
    }))
  );

  it("colours each bar as the legend shows its metric", () => {
    const { container } = render(<ReportMultiMetricBarChart data={data} />);

    const legendColour = new Map(
      [...container.querySelectorAll(".legend-item")].map((item) => [
        item.querySelector("text")!.textContent!,
        (item.querySelector("rect") as SVGRectElement).style.fill,
      ])
    );
    expect([...legendColour.keys()]).toEqual([
      "Test Results",
      "Pass Rate",
      "Avg. Score",
    ]);
    expect(new Set(legendColour.values()).size).toBe(3);

    const bars = [...container.querySelectorAll("svg > g:not(.legend) rect")];
    expect(bars).toHaveLength(6);
    const fills = bars.map((bar) => bar.getAttribute("fill"));
    const swatch = document.createElement("span");
    const asStyle = (colour: string) => {
      swatch.style.color = colour;
      return swatch.style.color;
    };
    // The same three colours in each group, in legend order.
    expect(fills.map((fill) => asStyle(fill!))).toEqual(
      [...legendColour.values(), ...legendColour.values()].map(asStyle)
    );
  });
});
