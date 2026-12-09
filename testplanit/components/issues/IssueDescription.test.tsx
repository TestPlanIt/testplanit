import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IssueDescription } from "./IssueDescription";

const markdown = `## Steps to reproduce

1. Open the **Settings** page.
2. Click **Save**.`;

describe("IssueDescription", () => {
  it("renders a GitLab description's heading, numbered list and bold text", () => {
    const { container } = render(
      <IssueDescription description={markdown} provider="GITLAB" />
    );

    expect(container.querySelector("h2")?.textContent).toBe(
      "Steps to reproduce"
    );
    const items = container.querySelectorAll("ol > li");
    expect(items).toHaveLength(2);
    expect(items[0].textContent).toBe("Open the Settings page.");
    expect(
      Array.from(container.querySelectorAll("strong")).map(
        (el) => el.textContent
      )
    ).toEqual(["Settings", "Save"]);
    expect(container.textContent).not.toContain("**");
    expect(container.textContent).not.toContain("##");
  });

  it("keeps a single line break for GitHub and joins the lines for GitLab", () => {
    const description = "Expected: saved\nActual: nothing";

    const github = render(
      <IssueDescription description={description} provider="GITHUB" />
    );
    expect(github.container.querySelectorAll("p")).toHaveLength(1);
    expect(github.container.querySelectorAll("br")).toHaveLength(1);

    const gitlab = render(
      <IssueDescription description={description} provider="GITLAB" />
    );
    expect(gitlab.container.querySelectorAll("br")).toHaveLength(0);
    expect(gitlab.container.querySelector("p")?.textContent).toBe(
      "Expected: saved\nActual: nothing"
    );
  });

  it("shows a task list as ticked and empty checkboxes that cannot be changed", () => {
    const { container } = render(
      <IssueDescription
        description={
          "- [x] Reproduced on staging\n- [ ] Reproduced on production"
        }
        provider="GITLAB"
      />
    );

    const boxes = Array.from(
      container.querySelectorAll<HTMLInputElement>("li input[type=checkbox]")
    );
    expect(boxes.map((box) => box.checked)).toEqual([true, false]);
    expect(boxes.every((box) => box.disabled)).toBe(true);
    expect(
      Array.from(container.querySelectorAll("li")).map((li) =>
        li.textContent?.trim()
      )
    ).toEqual(["Reproduced on staging", "Reproduced on production"]);
    expect(container.textContent).not.toContain("[x]");
  });

  it("renders stored HTML for a tracker that writes HTML", () => {
    const { container } = render(
      <IssueDescription
        description="<h3>Summary</h3><p>Body <strong>text</strong></p>"
        provider="JIRA"
      />
    );

    expect(container.querySelector("h3")?.textContent).toBe("Summary");
    expect(container.querySelector("strong")?.textContent).toBe("text");
  });

  it("keeps a plain-text description as text with its line breaks", () => {
    const { container } = render(
      <IssueDescription
        description={"**not** markdown\nsecond line"}
        provider="MANTISBT"
      />
    );

    const paragraph = container.querySelector("p");
    expect(paragraph?.className).toContain("whitespace-pre-wrap");
    expect(paragraph?.textContent).toBe("**not** markdown\nsecond line");
  });

  it("removes scripts, event handlers and markup outside the allowed tags", () => {
    const { container } = render(
      <IssueDescription
        description={`Hello <img src=x onerror="alert(1)"> <script>alert(2)</script> <b onclick="alert(3)">there</b> [x](javascript:alert(4))`}
        provider="GITLAB"
      />
    );

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.innerHTML).not.toContain("onerror");
    expect(container.innerHTML).not.toContain("onclick");
    expect(container.innerHTML).not.toContain("javascript:");
    expect(container.textContent).toContain("Hello");
    expect(container.textContent).toContain("there");
  });

  it("opens a Markdown link in a new tab", () => {
    const { container } = render(
      <IssueDescription
        description="[the log](https://example.com/log)"
        provider="GITHUB"
      />
    );

    const link = container.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://example.com/log");
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toContain("noopener");
  });

  it("passes the caller's classes to the Markdown and the plain-text form", () => {
    const formatted = render(
      <IssueDescription
        description="**bold**"
        provider="GITLAB"
        className="line-clamp-3"
      />
    );
    expect(formatted.container.firstElementChild?.className).toContain(
      "line-clamp-3"
    );

    const plain = render(
      <IssueDescription
        description="plain"
        provider="MANTISBT"
        className="line-clamp-3"
      />
    );
    expect(plain.container.firstElementChild?.className).toContain(
      "line-clamp-3"
    );
  });

  it("renders nothing for an empty description", () => {
    const { container } = render(
      <IssueDescription description={null} provider="GITLAB" />
    );
    expect(container.firstChild).toBeNull();
  });
});
