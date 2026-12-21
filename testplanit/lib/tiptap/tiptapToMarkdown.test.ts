import { describe, expect, it } from "vitest";
import { escapeMarkdown, tiptapToMarkdown } from "./tiptapToMarkdown";

describe("Wave 3 INT-05 tiptap → markdown serializer", () => {
  it("serializes paragraph + heading to markdown", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Failure summary" }],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Iteration 3 of 5 failed." }],
        },
      ],
    };
    const md = tiptapToMarkdown(doc);
    expect(md).toContain("## Failure summary");
    // A full stop in prose starts no markdown structure, so it stays as typed.
    expect(md).toContain("Iteration 3 of 5 failed.");
    expect(md).not.toContain("\\.");
  });

  it("serializes table node to GitHub-flavored pipe-separated rows", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "Parameter" }],
                    },
                  ],
                },
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "Value" }],
                    },
                  ],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "username" }],
                    },
                  ],
                },
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "alice" }],
                    },
                  ],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "password" }],
                    },
                  ],
                },
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "[REDACTED]" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const md = tiptapToMarkdown(doc);
    expect(md).toContain("| Parameter | Value |");
    expect(md).toContain("| --- | --- |");
    expect(md).toContain("| username | alice |");
    expect(md).toMatch(/\| password \| \\\[REDACTED\\\] \|/);
  });

  it("table with empty cell renders single space, not empty string", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "A" }],
                    },
                  ],
                },
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "B" }],
                    },
                  ],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [] }],
                },
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "value" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const md = tiptapToMarkdown(doc);
    // Cell must be a single space, never empty between pipes
    expect(md).toContain("|   | value |");
    // No bare `||` pattern anywhere in the table body
    expect(md).not.toMatch(/\|\|/);
  });

  it("preserves link href with link mark on text node", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "View iteration in TestPlanIt",
              marks: [
                {
                  type: "link",
                  attrs: { href: "https://example.com/projects/runs/1/2" },
                },
              ],
            },
          ],
        },
      ],
    };
    const md = tiptapToMarkdown(doc);
    expect(md).toContain(
      "[View iteration in TestPlanIt](https://example.com/projects/runs/1/2)"
    );
  });

  it("WR-02: encodes structural characters in link href (spaces, parens)", () => {
    // A href with `(`, `)`, and whitespace would break the markdown
    // `[label](url)` syntax if interpolated raw — a `)` in the URL
    // would close the link span prematurely. The helper must
    // percent-encode them.
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "label",
              marks: [
                {
                  type: "link",
                  attrs: {
                    href: "https://example.com/path (with) spaces?x=1",
                  },
                },
              ],
            },
          ],
        },
      ],
    };
    const md = tiptapToMarkdown(doc);
    // No raw paren or space inside the URL part of the link span.
    expect(md).toContain(
      "[label](https://example.com/path%20%28with%29%20spaces?x=1)"
    );
    // Defensive: no unescaped `)` until the closing delimiter.
    const urlPart = md.slice(md.indexOf("(") + 1, md.lastIndexOf(")"));
    expect(urlPart).not.toMatch(/[()]/);
  });

  it("keeps the text of a node type it does not know", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "weirdCustomNode", content: [] },
        {
          type: "callout",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Read *this* first" }],
            },
          ],
        },
      ],
    };
    expect(tiptapToMarkdown(doc)).toBe("Read \\*this\\* first");
  });

  it("refuses anything that is not a document", () => {
    expect(() => tiptapToMarkdown({ type: "paragraph" })).toThrow(
      /must be a TipTap document/
    );
  });

  it("adversarial: markdown injection in text node is escaped", () => {
    // A malicious case-name. If unescaped, ](javascript:alert(1)) could
    // close an existing link span and forge a new one.
    const malicious = "innocent]( javascript:alert(1) )";
    const escaped = escapeMarkdown(malicious);
    // The bracket is escaped, so the parentheses after it cannot form a link.
    expect(escaped).toContain("\\]");
    expect(escaped).not.toMatch(/(?<!\\)\]\(/);
    // And via the full serializer:
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: malicious }],
        },
      ],
    };
    const md = tiptapToMarkdown(doc);
    // The escaped text should appear, but no forged link spans
    expect(md).toContain("innocent\\]( javascript:alert(1) )");
  });

  it("adversarial: pipe injection in table cell does NOT escape parent table", () => {
    const evil = "\n| evil | row |\n";
    const doc = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "A" }],
                    },
                  ],
                },
                {
                  type: "tableHeader",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "B" }],
                    },
                  ],
                },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: evil }],
                    },
                  ],
                },
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "ok" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const md = tiptapToMarkdown(doc);
    // Find the body row line — pipes inside the cell must be escaped, and
    // newlines must NOT appear inside that single row line.
    const lines = md.split("\n");
    const bodyRows = lines.filter(
      (l) => l.startsWith("| ") && !l.includes("---") && !l.includes("A | B")
    );
    expect(bodyRows.length).toBe(1);
    const row = bodyRows[0];
    // Row contains exactly 3 pipe-separators (start/mid/end)
    const pipeCount = (row.match(/(?<!\\)\|/g) || []).length;
    expect(pipeCount).toBe(3);
    // The escaped pipes from the cell content must be present
    expect(row).toContain("\\|");
    expect(row).toContain("evil");
  });

  it("adversarial: an unknown node type adds no markup of its own", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Hello" }],
        },
        {
          type: "mysteryBlock",
          attrs: { html: "<script>alert(1)</script>" },
          content: [{ type: "text", text: "[x](javascript:alert(1))" }],
        },
      ],
    };
    expect(tiptapToMarkdown(doc)).toBe("Hello\n\n\\[x\\](javascript:alert(1))");
  });

  it("serializes bullet list and ordered list", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "First" }],
                },
              ],
            },
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Second" }],
                },
              ],
            },
          ],
        },
      ],
    };
    const md = tiptapToMarkdown(doc);
    expect(md).toContain("- First");
    expect(md).toContain("- Second");
  });

  describe("what a user writes in the description editor", () => {
    const text = (value: string, ...marks: object[]) => ({
      type: "text",
      text: value,
      ...(marks.length > 0 ? { marks } : {}),
    });
    const paragraph = (...content: object[]) => ({
      type: "paragraph",
      content,
    });
    const item = (...content: object[]) => ({ type: "listItem", content });
    const doc = (...content: object[]) => ({ type: "doc", content });

    it("fences a code block and leaves its text as typed", () => {
      const md = tiptapToMarkdown(
        doc({
          type: "codeBlock",
          attrs: { language: "ts" },
          content: [text("const a = b * c;\n// [not a link](x)")],
        })
      );
      expect(md).toBe("```ts\nconst a = b * c;\n// [not a link](x)\n```");
    });

    it("uses a fence longer than any run of backticks inside the block", () => {
      const md = tiptapToMarkdown(
        doc({ type: "codeBlock", content: [text("```\ninner\n```")] })
      );
      expect(md).toBe("````\n```\ninner\n```\n````");
    });

    it("quotes every line of a blockquote, blank lines included", () => {
      const md = tiptapToMarkdown(
        doc({
          type: "blockquote",
          content: [paragraph(text("First")), paragraph(text("Second"))],
        })
      );
      expect(md).toBe("> First\n>\n> Second");
    });

    it("indents a nested list under its item", () => {
      const md = tiptapToMarkdown(
        doc({
          type: "bulletList",
          content: [
            item(paragraph(text("Parent")), {
              type: "orderedList",
              content: [
                item(paragraph(text("Child one"))),
                item(paragraph(text("Child two"))),
              ],
            }),
            item(paragraph(text("Sibling"))),
          ],
        })
      );
      expect(md).toBe("- Parent\n  1. Child one\n  2. Child two\n- Sibling");
    });

    it("keeps a second paragraph and a code block inside their list item", () => {
      const md = tiptapToMarkdown(
        doc({
          type: "orderedList",
          attrs: { start: 3 },
          content: [
            item(paragraph(text("Run it")), paragraph(text("Then wait")), {
              type: "codeBlock",
              content: [text("pnpm test")],
            }),
          ],
        })
      );
      expect(md).toBe(
        "3. Run it\n\n   Then wait\n\n   ```\n   pnpm test\n   ```"
      );
    });

    it("writes a task marker at the start of a list item as typed", () => {
      const md = tiptapToMarkdown(
        doc({
          type: "bulletList",
          content: [
            item(paragraph(text("[ ] Reproduced on main"))),
            item(paragraph(text("[x] Logs attached"))),
            item(paragraph(text("See [ ] in the middle"))),
          ],
        })
      );
      expect(md).toBe(
        "- [ ] Reproduced on main\n- [x] Logs attached\n- See \\[ \\] in the middle"
      );
    });

    it("writes a horizontal rule", () => {
      const md = tiptapToMarkdown(
        doc(paragraph(text("Above")), { type: "horizontalRule" })
      );
      expect(md).toBe("Above\n\n---");
    });

    it("strikes text through and drops styling markdown has no form for", () => {
      const md = tiptapToMarkdown(
        doc(
          paragraph(
            text("gone", { type: "strike" }),
            text(" and "),
            text("underlined", { type: "underline" })
          )
        )
      );
      expect(md).toBe("~~gone~~ and underlined");
    });

    it("leaves inline code unescaped", () => {
      const md = tiptapToMarkdown(
        doc(paragraph(text("Call "), text("a_b * c[0]", { type: "code" })))
      );
      expect(md).toBe("Call `a_b * c[0]`");
    });

    it("fences inline code that holds a backtick", () => {
      const md = tiptapToMarkdown(
        doc(paragraph(text("`tick`", { type: "code" })))
      );
      expect(md).toBe("`` `tick` ``");
    });

    it("wraps a run of bold text once, link included", () => {
      const bold = { type: "bold" };
      const md = tiptapToMarkdown(
        doc(
          paragraph(
            text("See ", bold),
            text("the docs", bold, {
              type: "link",
              attrs: { href: "https://example.com/a" },
            }),
            text(" now", bold)
          )
        )
      );
      expect(md).toBe("**See [the docs](https://example.com/a) now**");
    });

    it("keeps the spaces at the ends of marked text outside the delimiters", () => {
      const md = tiptapToMarkdown(
        doc(paragraph(text("Bold ", { type: "bold" }), text("then plain")))
      );
      expect(md).toBe("**Bold** then plain");
    });

    it("nests italic inside bold", () => {
      const md = tiptapToMarkdown(
        doc(
          paragraph(
            text("a", { type: "bold" }),
            text("b", { type: "bold" }, { type: "italic" })
          )
        )
      );
      expect(md).toBe("**a*b***");
    });

    it("leaves images and videos out and keeps the text around them", () => {
      const md = tiptapToMarkdown(
        doc(
          paragraph(text("Before")),
          { type: "image", attrs: { src: "/api/storage/shot.png" } },
          { type: "video", attrs: { src: "/api/storage/clip.mp4" } },
          paragraph(text("After"))
        )
      );
      expect(md).toBe("Before\n\nAfter");
    });

    it("writes an emoji as its character", () => {
      const md = tiptapToMarkdown(
        doc(paragraph(text("Works "), { type: "emoji", attrs: { name: "+1" } }))
      );
      expect(md).toBe("Works \u{1F44D}");
    });

    it("flattens a list inside a table cell to one line", () => {
      const md = tiptapToMarkdown(
        doc({
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [paragraph(text("Steps"))] },
              ],
            },
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [
                    {
                      type: "bulletList",
                      content: [
                        item(paragraph(text("One"))),
                        item(paragraph(text("Two | three"))),
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        })
      );
      expect(md).toBe("| Steps |\n| --- |\n| One Two \\| three |");
    });

    it("skips paragraphs left empty", () => {
      const md = tiptapToMarkdown(
        doc(
          paragraph(text("One")),
          { type: "paragraph" },
          paragraph(text("Two"))
        )
      );
      expect(md).toBe("One\n\nTwo");
    });
  });

  describe("escapeMarkdown", () => {
    it("escapes inline markup characters anywhere", () => {
      expect(escapeMarkdown("a\\b `c` *d* [e] f|g")).toBe(
        "a\\\\b \\`c\\` \\*d\\* \\[e\\] f\\|g"
      );
    });

    it("escapes an underscore that could start emphasis, not one inside a word", () => {
      expect(escapeMarkdown("user_name")).toBe("user_name");
      expect(escapeMarkdown("_emph_ and a_")).toBe("\\_emph\\_ and a\\_");
    });

    it("escapes block markers at the start of a line only", () => {
      expect(escapeMarkdown("# heading")).toBe("\\# heading");
      expect(escapeMarkdown("  - item\n+ two")).toBe("  \\- item\n\\+ two");
      expect(escapeMarkdown("> quote\n---\n===")).toBe(
        "\\> quote\n\\---\n\\==="
      );
      expect(escapeMarkdown("a - b + c > d = e, C# and #tag")).toBe(
        "a - b + c > d = e, C# and #tag"
      );
    });

    it("escapes an ordered-list marker, not other numbers", () => {
      expect(escapeMarkdown("1. one\n 2) two")).toBe("1\\. one\n 2\\) two");
      expect(escapeMarkdown("3.5 seconds, version 1.2.3")).toBe(
        "3.5 seconds, version 1.2.3"
      );
    });

    it("escapes a number sign before a digit, which a tracker reads as an issue reference", () => {
      expect(escapeMarkdown("see #16")).toBe("see \\#16");
    });

    it("leaves ordinary punctuation as typed", () => {
      const prose =
        'The address "user@" is accepted. It should fail (see {x})!';
      expect(escapeMarkdown(prose)).toBe(prose);
    });

    it("cannot form a link or an image", () => {
      expect(escapeMarkdown("![img](u) [x](javascript:alert(1))")).toBe(
        "!\\[img\\](u) \\[x\\](javascript:alert(1))"
      );
    });
  });
});
