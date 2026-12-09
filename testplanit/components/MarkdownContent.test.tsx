import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MarkdownContent } from "./MarkdownContent";

describe("MarkdownContent", () => {
  it("shows Markdown formatted", () => {
    const { container } = render(
      <MarkdownContent
        markdown={"## Title\n\n- [x] done\n\n| A | B |\n|---|---|\n| 1 | 2 |"}
      />
    );

    expect(container.querySelector("h2")?.textContent).toBe("Title");
    expect(
      container.querySelector<HTMLInputElement>("input[type=checkbox]")?.checked
    ).toBe(true);
    expect(container.querySelectorAll("td")).toHaveLength(2);
  });

  it("keeps single line breaks only when asked to", () => {
    const joined = render(<MarkdownContent markdown={"one\ntwo"} />);
    expect(joined.container.querySelectorAll("br")).toHaveLength(0);

    const kept = render(<MarkdownContent markdown={"one\ntwo"} breaks />);
    expect(kept.container.querySelectorAll("br")).toHaveLength(1);
  });

  it("passes its class name on, next to its own formatting classes", () => {
    const { container } = render(
      <MarkdownContent markdown="text" className="line-clamp-3" />
    );

    const classes = (container.firstElementChild as HTMLElement).className;
    expect(classes).toContain("line-clamp-3");
    expect(classes).toContain("[&_ul]:list-disc");
  });

  it("renders nothing without Markdown", () => {
    expect(
      render(<MarkdownContent markdown={null} />).container.innerHTML
    ).toBe("");
  });
});
