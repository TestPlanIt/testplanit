"use client";
import * as d3 from "d3";
// d3 ≥7.9.2 marks itself side-effect-free, so the bundler drops the
// d3-transition module that installs selection.transition(); import it directly.
import "d3-transition";
import { useLocale } from "next-intl";
import React, { useEffect, useRef } from "react";
import useResponsiveSVG from "~/hooks/useResponsiveSVG";
import { durationTickFormat, localeTickFormat } from "~/utils/formatNumber";

export interface MultiLineSeries {
  name: string;
  values: {
    date: Date;
    value: number;
    formattedValue: string;
  }[];
  color?: string;
  /** Drawn heavier and dashed — the total line above the per-series lines. */
  emphasis?: boolean;
}

const EMPHASIS_DASH = "8 4";

interface ReportMultiLineChartProps {
  data: MultiLineSeries[];
  /** Format Y-axis ticks as durations (values are seconds). */
  durationTicks?: boolean;
  /** Tooltip label for a point's date (e.g. the period it covers). */
  formatDate?: (date: Date) => string;
}

export const ReportMultiLineChart: React.FC<ReportMultiLineChartProps> = ({
  data,
  durationTicks = false,
  formatDate,
}) => {
  const locale = useLocale();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const plotRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const { width, height } = useResponsiveSVG(plotRef);

  useEffect(() => {
    const tooltipElement = document.createElement("div");
    tooltipElement.style.position = "fixed";
    tooltipElement.style.display = "none";
    tooltipElement.style.backgroundColor = "rgba(0,0,0,0.75)";
    tooltipElement.style.color = "white";
    tooltipElement.style.padding = "5px 10px";
    tooltipElement.style.borderRadius = "4px";
    tooltipElement.style.fontSize = "12px";
    tooltipElement.style.pointerEvents = "none";
    tooltipElement.style.zIndex = "2000";
    document.body.appendChild(tooltipElement);
    tooltipRef.current = tooltipElement;

    return () => {
      if (tooltipRef.current?.parentNode) {
        tooltipRef.current.parentNode.removeChild(tooltipRef.current);
      }
      tooltipRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (
      !svgRef.current ||
      !data ||
      data.length === 0 ||
      width === 0 ||
      height === 0
    ) {
      if (svgRef.current) d3.select(svgRef.current).selectAll("*").remove();
      return;
    }

    const svg = d3.select(svgRef.current);
    svg.selectAll("*").remove();

    const margin = { top: 20, right: 20, bottom: 70, left: 60 };
    const chartWidth = width - margin.left - margin.right;
    const chartHeight = height - margin.top - margin.bottom;

    // A short container (e.g. mid-resize) makes chartHeight go negative, which
    // SVG rejects; skip rendering until there's room instead of erroring.
    if (chartWidth <= 0 || chartHeight <= 0) {
      svg.selectAll("*").remove();
      return;
    }

    const allDates = data.flatMap((series) => series.values.map((d) => d.date));
    const allValues = data.flatMap((series) =>
      series.values.map((d) => d.value)
    );

    const xScale = d3
      .scaleTime()
      .domain(d3.extent(allDates) as [Date, Date])
      .range([0, chartWidth]);
    const yScale = d3
      .scaleLinear()
      .domain([0, d3.max(allValues) as number])
      .range([chartHeight, 0])
      .nice();
    const color = d3
      .scaleOrdinal(d3.schemeTableau10)
      .domain(data.map((d) => d.name));

    const g = svg
      .append("g")
      .attr("transform", `translate(${margin.left},${margin.top})`);

    g.append("g")
      .attr("transform", `translate(0,${chartHeight})`)
      .call(d3.axisBottom(xScale).ticks(5))
      .selectAll("text")
      .attr("transform", "rotate(-45)")
      .style("text-anchor", "end");

    g.append("g").call(
      d3
        .axisLeft(yScale)
        .tickFormat(
          durationTicks ? durationTickFormat() : localeTickFormat(locale)
        )
    );

    const line = d3
      .line<{ date: Date; value: number }>()
      .x((d) => xScale(d.date))
      .y((d) => yScale(d.value));

    const series = g
      .selectAll(".series")
      .data(data)
      .enter()
      .append("g")
      .attr("class", "series");

    // Create line paths with animation
    const linePaths = series
      .append("path")
      .attr("class", "line")
      .attr("d", (d) => line(d.values))
      .style("fill", "none")
      .style("stroke", (d) => d.color || color(d.name))
      .style("stroke-width", (d) => (d.emphasis ? 3 : 2));

    // Animate each line drawing with stagger. The draw effect borrows the
    // dash array, so an emphasized line takes its dashes once it has drawn.
    linePaths.each(function (d, i) {
      const path = d3.select(this);
      const totalLength = (this as SVGPathElement).getTotalLength();

      path
        .attr("stroke-dasharray", `${totalLength} ${totalLength}`)
        .attr("stroke-dashoffset", totalLength)
        .transition()
        .delay(i * 200) // Stagger each line
        .duration(1000)
        .ease(d3.easeQuadOut)
        .attr("stroke-dashoffset", 0)
        .on("end", function () {
          if (d.emphasis) {
            d3.select(this)
              .attr("stroke-dasharray", EMPHASIS_DASH)
              .attr("stroke-dashoffset", null);
          }
        });
    });

    // Create dots with staggered animation
    const dots = series
      .selectAll(".dot")
      .data((d) => d.values.map((v) => ({ ...v, seriesName: d.name })))
      .enter()
      .append("circle")
      .attr("class", "dot")
      .attr("cx", (d) => xScale(d.date))
      .attr("cy", (d) => yScale(d.value))
      .attr("r", 0) // Start with no radius
      .style("fill", (d) => {
        const seriesData = data.find((s) => s.name === d.seriesName);
        return seriesData?.color || color(d.seriesName);
      })
      .style("opacity", 0); // Start invisible

    // Add event handlers to dots
    dots
      .on("mouseover", (event, d) => {
        if (tooltipRef.current) {
          tooltipRef.current.style.display = "block";
          // Format date in UTC to match the backend data grouping
          const year = d.date.getUTCFullYear();
          const month = d.date.getUTCMonth() + 1;
          const day = d.date.getUTCDate();
          const formattedDate = formatDate
            ? formatDate(d.date)
            : `${month}/${day}/${year}`;
          tooltipRef.current.innerHTML = `<strong>${
            d.seriesName
          }</strong><br/>${formattedDate}<br/>Value: ${d.formattedValue}`;
        }
      })
      .on("mousemove", (event) => {
        if (tooltipRef.current) {
          tooltipRef.current.style.left = `${event.pageX + 10}px`;
          tooltipRef.current.style.top = `${event.pageY - 10}px`;
        }
      })
      .on("mouseout", () => {
        if (tooltipRef.current) {
          tooltipRef.current.style.display = "none";
        }
      });

    // Animate dots appearing after their respective lines start drawing
    dots
      .transition()
      .delay((d, i) => {
        const seriesIndex = data.findIndex((s) => s.name === d.seriesName);
        return seriesIndex * 200 + 600 + i * 50; // Start after line begins
      })
      .duration(300)
      .ease(d3.easeBackOut.overshoot(1.3))
      .attr("r", 4)
      .style("opacity", 1);

    // Legend will be rendered in a separate HTML container below
  }, [data, width, height, locale, durationTicks, formatDate]);

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* The svg is taken out of the flow so that its own height never holds
          the plot area open when the panel gets shorter. */}
      <div
        ref={plotRef}
        data-testid="multi-line-chart-plot"
        style={{ position: "relative", flex: "1 0 220px", minWidth: 0 }}
      >
        <svg
          ref={svgRef}
          width={width}
          height={height}
          style={{ position: "absolute", inset: 0 }}
        ></svg>
      </div>
      <div
        data-testid="multi-line-chart-legend"
        style={{
          flexShrink: 0,
          maxHeight: "120px",
          overflowY: "auto",
          overflowX: "hidden",
          padding: "10px",
          borderTop: "1px solid #e5e7eb",
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
          gap: "8px",
          fontSize: "12px",
        }}
      >
        {data.map((series, i) => {
          const seriesColor =
            series.color ||
            d3.scaleOrdinal(d3.schemeTableau10).domain(data.map((d) => d.name))(
              series.name
            );
          return (
            <div
              key={i}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "6px",
                minWidth: 0,
              }}
            >
              <div
                style={{
                  width: "12px",
                  height: series.emphasis ? "4px" : "12px",
                  backgroundColor: seriesColor as string,
                  borderRadius: "2px",
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={series.name}
              >
                {series.name}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
