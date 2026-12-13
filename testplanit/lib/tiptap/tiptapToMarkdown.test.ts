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

  it("throws on unknown node type", () => {
    const doc = {
      type: "doc",
      content: [{ type: "weirdCustomNode", content: [] }],
    };
    expect(() => tiptapToMarkdown(doc)).toThrow(/unsupported node type/i);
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

  it("adversarial: unknown node type embedded in known content throws (does not emit partial)", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Hello" }],
        },
        { type: "mysteryBlock", content: [] },
      ],
    };
    expect(() => tiptapToMarkdown(doc)).toThrow(/unsupported node type/i);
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
