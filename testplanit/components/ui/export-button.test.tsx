import { fireEvent, render, screen } from "@testing-library/react";
import { FileDown } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import { ExportButton } from "./export-button";

vi.mock("next-intl", () => ({
  useTranslations: vi.fn(() => (key: string) => key.split(".").pop() ?? key),
}));

describe("ExportButton", () => {
  it("shows its icon and label and runs the export when idle", () => {
    const onClick = vi.fn();
    render(
      <ExportButton isExporting={false} label="Export CSV" onClick={onClick} />
    );

    const button = screen.getByRole("button", { name: "Export CSV" });
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute("aria-busy", "false");
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button.querySelector(".animate-spin")).toBeNull();

    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("disables itself, spins and reads Exporting while the export runs", () => {
    render(<ExportButton isExporting label="Export CSV" />);

    const button = screen.getByRole("button");
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button.querySelector(".animate-spin")).not.toBeNull();
    expect(button).toHaveTextContent("exportingPdf");
    expect(button).not.toHaveTextContent("Export CSV");
  });

  it("stays disabled when the caller disables it", () => {
    render(<ExportButton isExporting={false} disabled label="Export CSV" />);

    expect(screen.getByRole("button", { name: "Export CSV" })).toBeDisabled();
  });

  it("uses the icon it is given", () => {
    render(
      <ExportButton isExporting={false} icon={FileDown} label="Export PDF" />
    );

    expect(
      screen
        .getByRole("button", { name: "Export PDF" })
        .querySelector(".lucide-file-down")
    ).not.toBeNull();
  });

  it("is text-only at rest without an icon, and still spins while exporting", () => {
    const { rerender } = render(
      <ExportButton isExporting={false} icon={null} label="Export" />
    );
    expect(
      screen.getByRole("button", { name: "Export" }).querySelector("svg")
    ).toBeNull();

    rerender(<ExportButton isExporting icon={null} label="Export" />);
    expect(
      screen.getByRole("button").querySelector(".animate-spin")
    ).not.toBeNull();
  });

  it("keeps the label in a hover-revealed span when labelOnHover is set", () => {
    render(
      <ExportButton isExporting={false} label="Export CSV" labelOnHover />
    );

    const button = screen.getByRole("button", { name: "Export CSV" });
    expect(button.className).toContain("group");
    expect(screen.getByText("Export CSV").className).toContain(
      "group-hover:max-w-40"
    );
  });
});
