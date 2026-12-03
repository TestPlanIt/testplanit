import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import StatusDisplay, { StatusDot } from "./StatusDisplay";

describe("StatusDisplay", () => {
  it("renders the dot variant by default", () => {
    const { container } = render(
      <StatusDisplay name="Passed" color="#2A843F" />
    );

    expect(screen.getByText("Passed")).toBeInTheDocument();
    const dot = container.querySelector("div[style]");
    expect(dot).toHaveStyle({ backgroundColor: "#2A843F" });
    expect(container.querySelector("[data-status-surface]")).toBeNull();
  });

  it("falls back to the untested gray when no color is given", () => {
    const { container } = render(<StatusDisplay name="Untested" />);

    const dot = container.querySelector("div[style]");
    expect(dot).toHaveStyle({ backgroundColor: "#B1B2B3" });
  });

  describe("unfilled", () => {
    it("draws the dot as a dashed ring with no status colour", () => {
      const { container } = render(
        <StatusDisplay name="Pending" color="#2A843F" unfilled />
      );

      const dot = container.querySelector("[data-status-unfilled]");
      expect(dot).toHaveClass("border-dashed");
      expect((dot as HTMLElement).style.backgroundColor).toBe("");
      expect(screen.getByText("Pending")).toBeInTheDocument();
    });

    it("draws the filled variant as an outline badge, not a status surface", () => {
      const { container } = render(
        <StatusDisplay
          variant="filled"
          name="Pending"
          color="#2A843F"
          unfilled
        />
      );

      const badge = container.querySelector("[data-status-unfilled]");
      expect(badge).toHaveTextContent("Pending");
      expect(badge).toHaveClass("border-dashed");
      expect((badge as HTMLElement).style.backgroundColor).toBe("");
      expect(container.querySelector("[data-status-surface]")).toBeNull();
    });

    it("leaves a recorded status filled", () => {
      const { container } = render(
        <StatusDisplay name="Untested" color="#B1B2B3" />
      );

      expect(container.querySelector("[data-status-unfilled]")).toBeNull();
    });
  });

  describe("StatusDot", () => {
    it("paints the status colour", () => {
      const { container } = render(<StatusDot color="#2A843F" />);

      expect(container.firstElementChild).toHaveStyle({
        backgroundColor: "#2A843F",
      });
      expect(container.querySelector("[data-status-unfilled]")).toBeNull();
    });

    it("draws a dashed ring when unfilled", () => {
      const { container } = render(<StatusDot color="#2A843F" unfilled />);

      const dot = container.querySelector("[data-status-unfilled]");
      expect(dot).toHaveClass("border-dashed");
      expect((dot as HTMLElement).style.backgroundColor).toBe("");
    });
  });

  describe("filled variant", () => {
    it("paints the badge and marks it as a status surface", () => {
      const { container } = render(
        <StatusDisplay variant="filled" name="Passed" color="#2A843F" />
      );

      const badge = container.querySelector("[data-status-surface]");
      expect(badge).toHaveTextContent("Passed");
      expect(badge).toHaveStyle({ backgroundColor: "#2A843F" });
      expect(
        (badge as HTMLElement).style.getPropertyValue("--status-surface-fg")
      ).not.toBe("");
    });

    it.each([
      // Same rule on every surface: the better of black or white by measured
      // ratio. The seeded violet is the close one — black wins 4.69:1 to
      // 4.47:1, and it used to be given white by a perceptual preference that
      // left it below AA outside the accessible themes.
      ["#2A843F", "#ffffff"],
      ["#786AC8", "#000000"],
      ["#FFAA00", "#000000"],
      ["#B1B2B3", "#000000"],
    ])("computes the text color for %s", (background, expected) => {
      const { container } = render(
        <StatusDisplay variant="filled" name="Status" color={background} />
      );

      const badge = container.querySelector(
        "[data-status-surface]"
      ) as HTMLElement;
      expect(badge.style.color).toBe(
        expected === "#ffffff" ? "rgb(255, 255, 255)" : "rgb(0, 0, 0)"
      );
    });
  });
});
