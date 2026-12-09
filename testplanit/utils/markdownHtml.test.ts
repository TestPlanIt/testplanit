import { describe, expect, it } from "vitest";
import { markdownToHtml, markdownToText } from "./markdownHtml";

const parse = (markdown: string, breaks = false) => {
  const container = document.createElement("div");
  container.innerHTML = markdownToHtml(markdown, { breaks });
  return container;
};

const texts = (container: Element, selector: string) =>
  Array.from(container.querySelectorAll(selector), (el) => el.textContent);

const document_ = `# Checkout fails for saved carts

Customers **cannot** pay when the cart was _saved_ before the ~~1.2~~ 1.3 upgrade. See [the runbook](https://example.com/runbook) or https://example.com/status.

## Steps to reproduce

1. Sign in as \`qa@example.com\`.
2. Open a cart saved before the upgrade:
   - one with a **discount code**
   - one without
3. Click **Pay now**.

### Checks

- [x] Reproduced on staging
- [ ] Reproduced on production
  - [x] EU region
  - [ ] US region

| Browser | Version | Result |
|:--------|:-------:|-------:|
| Firefox | 141     | fails  |
| Chrome  | 139     | passes |

> **Note**
> Reported by two customers.

\`\`\`js
const total = cart.items
  .map((item) => item.price * item.qty);
if (total < 0) throw new Error("negative <total>");
\`\`\`

Expected: the order is placed
Actual: a \`500\` error page

![Screenshot of the error](https://example.com/error.png)

![Uploaded image](/uploads/abc/error.png)

[Relative link](../wikis/checkout)

<details>
<summary>Server log</summary>

\`TypeError: save is not a function\`

</details>

---

Final line with an entity &amp; a literal 1 < 2.`;

describe("markdownToHtml", () => {
  it("keeps the structure of a long, mixed document", () => {
    const html = parse(document_);

    expect(texts(html, "h1, h2, h3")).toEqual([
      "Checkout fails for saved carts",
      "Steps to reproduce",
      "Checks",
    ]);
    expect(texts(html, "strong")).toEqual([
      "cannot",
      "discount code",
      "Pay now",
      "Note",
    ]);
    expect(texts(html, "em")).toEqual(["saved"]);
    expect(texts(html, "del")).toEqual(["1.2"]);
    expect(html.querySelectorAll("ol > li")).toHaveLength(3);
    expect(texts(html, "ol > li > ul > li")).toEqual([
      "one with a discount code",
      "one without",
    ]);
    expect(html.querySelector("blockquote")?.textContent).toContain(
      "Reported by two customers."
    );
    expect(html.querySelector("pre > code")?.textContent).toContain(
      'throw new Error("negative <total>");'
    );
    expect(html.querySelector("details > summary")?.textContent).toBe(
      "Server log"
    );
    expect(html.querySelectorAll("hr")).toHaveLength(1);
    expect(html.textContent).toContain("an entity & a literal 1 < 2.");
    for (const marker of ["**", "##", "~~", "```", "[x]", "[ ]", "|--"]) {
      expect(html.textContent).not.toContain(marker);
    }
  });

  it("renders a table as a table, with its column alignment", () => {
    const html = parse(document_);

    expect(texts(html, "thead th")).toEqual(["Browser", "Version", "Result"]);
    expect(
      Array.from(html.querySelectorAll("tbody tr"), (row) => texts(row, "td"))
    ).toEqual([
      ["Firefox", "141", "fails"],
      ["Chrome", "139", "passes"],
    ]);
    expect(
      Array.from(html.querySelectorAll("thead th"), (th) =>
        th.getAttribute("align")
      )
    ).toEqual(["left", "center", "right"]);
  });

  it("shows task items as ticked or empty boxes that cannot be changed", () => {
    const html = parse(document_);
    const boxes = Array.from(
      html.querySelectorAll<HTMLInputElement>("input[type=checkbox]")
    );

    expect(boxes.map((box) => box.checked)).toEqual([true, false, true, false]);
    expect(boxes.every((box) => box.disabled)).toBe(true);
    expect(html.querySelectorAll("li[data-task]")).toHaveLength(4);
    expect(html.querySelectorAll("ol > li[data-task]")).toHaveLength(0);
  });

  it("opens links to other sites in a new tab", () => {
    const links = Array.from(parse(document_).querySelectorAll("a"));

    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://example.com/runbook",
      "https://example.com/status",
      "https://example.com/error.png",
    ]);
    for (const link of links) {
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer nofollow");
    }
  });

  it("turns an image into a link to it and loads nothing", () => {
    const html = parse(document_);

    expect(html.querySelectorAll("img")).toHaveLength(0);
    expect(
      html.querySelector('a[href="https://example.com/error.png"]')?.textContent
    ).toBe("Screenshot of the error");
    expect(html.textContent).toContain("Uploaded image");
  });

  it("leaves a link that names no site as text", () => {
    const html = parse(
      "[Relative](../wikis/checkout) [anchor](#top) [mail](mailto:a@example.com)"
    );

    expect(texts(html, "a")).toEqual(["mail"]);
    expect(html.textContent).toBe("Relative anchor mail\n");
  });

  it("removes scripts, event handlers, styles and unsafe links", () => {
    const html = parse(
      [
        'Hello <img src="https://example.com/x.png" onerror="alert(1)">',
        "<script>alert(2)</script>",
        '<b onclick="alert(3)" style="position:fixed">there</b>',
        "[x](javascript:alert(4))",
        '<iframe src="https://example.com"></iframe>',
        '<input type="text" value="typed">',
        '<a href="https://example.com" data-task class="evil">site</a>',
      ].join(" ")
    );

    expect(html.querySelectorAll("script, iframe, img, style")).toHaveLength(0);
    expect(html.querySelectorAll("input")).toHaveLength(0);
    expect(html.innerHTML).not.toMatch(/onerror|onclick|javascript:|style=/);
    expect(html.innerHTML).not.toMatch(/data-task|class=/);
    expect(html.querySelector("b")?.textContent).toBe("there");
    expect(texts(html, "a")).toEqual(["https://example.com/x.png", "site"]);
  });

  it("joins the lines of a paragraph unless asked to keep single line breaks", () => {
    const lines = "Expected: saved\nActual: nothing";

    expect(parse(lines).querySelectorAll("br")).toHaveLength(0);
    expect(parse(lines, true).querySelectorAll("br")).toHaveLength(1);
    expect(parse(lines, true).querySelectorAll("p")).toHaveLength(1);
  });

  it("is empty when there is nothing to show", () => {
    expect(markdownToHtml(null)).toBe("");
    expect(markdownToHtml("")).toBe("");
  });
});

describe("markdownToText", () => {
  it("gives the text a reader sees, one line per block", () => {
    expect(markdownToText(document_)).toBe(
      [
        "Checkout fails for saved carts",
        "Customers cannot pay when the cart was saved before the 1.2 1.3 upgrade. See the runbook or https://example.com/status.",
        "Steps to reproduce",
        "1. Sign in as qa@example.com.",
        "2. Open a cart saved before the upgrade:",
        "  - one with a discount code",
        "  - one without",
        "3. Click Pay now.",
        "Checks",
        "☑ Reproduced on staging",
        "☐ Reproduced on production",
        "  ☑ EU region",
        "  ☐ US region",
        "Browser | Version | Result",
        "Firefox | 141 | fails",
        "Chrome | 139 | passes",
        "Note Reported by two customers.",
        "const total = cart.items",
        ".map((item) => item.price * item.qty);",
        'if (total < 0) throw new Error("negative <total>");',
        "Expected: the order is placed Actual: a 500 error page",
        "Screenshot of the error",
        "Uploaded image",
        "Relative link",
        "Server log",
        "TypeError: save is not a function",
        "Final line with an entity & a literal 1 < 2.",
      ].join("\n")
    );
  });

  it("follows the line-break setting", () => {
    const lines = "Expected: saved\nActual: nothing\n\nSecond paragraph";

    expect(markdownToText(lines)).toBe(
      "Expected: saved Actual: nothing\nSecond paragraph"
    );
    expect(markdownToText(lines, { breaks: true })).toBe(
      "Expected: saved\nActual: nothing\nSecond paragraph"
    );
  });

  it("numbers a list from where it starts", () => {
    expect(markdownToText("3. third\n4. fourth")).toBe("3. third\n4. fourth");
  });

  it("keeps the state of task items in numbered and widely spaced lists", () => {
    expect(markdownToText("1. [x] first\n2. [ ] second")).toBe(
      "☑ first\n☐ second"
    );
    expect(markdownToText("- [x] one\n\n- [ ] two")).toBe("☑ one\n☐ two");
    expect(markdownToText("- [x] done\n- plain")).toBe("☑ done\n- plain");
  });

  it("keeps characters that only look like markup", () => {
    expect(markdownToText(`it's "a" & b < c`)).toBe(`it's "a" & b < c`);
  });

  it("is empty when there is nothing to show", () => {
    expect(markdownToText(null)).toBe("");
    expect(markdownToText(undefined)).toBe("");
  });
});
