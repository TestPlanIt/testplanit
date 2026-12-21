import { describe, expect, it } from "vitest";
import { tiptapToMarkdown } from "~/lib/tiptap/tiptapToMarkdown";
import {
  descriptionBlocks,
  markdownToDescriptionDoc,
  richFieldDoc,
  withTemplateBlocks,
  writesRichDescription,
} from "./issueDescriptionDoc";

const paragraph = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

describe("writesRichDescription", () => {
  it("is on for the trackers that show formatting", () => {
    for (const provider of [
      "GITHUB",
      "GITLAB",
      "GITEA",
      "CLICKUP",
      "OPENPROJECT",
      "AZURE_DEVOPS",
      "JIRA",
    ]) {
      expect(writesRichDescription(provider), provider).toBe(true);
    }
  });

  it("is off where a description stays the text that was typed", () => {
    for (const provider of ["MANTISBT", "REDMINE", "SIMPLE_URL", "", null]) {
      expect(writesRichDescription(provider), String(provider)).toBe(false);
    }
  });
});

describe("markdownToDescriptionDoc", () => {
  it("round-trips an issue template through the editor document", () => {
    const template = [
      "## What happened",
      "",
      "Describe the **bug** in `one` line.",
      "",
      "- [ ] Reproduced on main",
      "- [x] Logs attached",
      "",
      "```sh",
      "pnpm test",
      "```",
      "",
      "> Expected: it passes",
    ].join("\n");

    expect(tiptapToMarkdown(markdownToDescriptionDoc(template))).toBe(template);
  });

  it("leaves a task marker inside a code block alone", () => {
    const markdown = "```\n- [ ] not a task\n```";
    expect(tiptapToMarkdown(markdownToDescriptionDoc(markdown))).toBe(markdown);
  });

  it("leaves out a template's HTML comments, which a tracker never shows", () => {
    const template = "<!-- Describe the bug below -->\n\n## What happened";
    expect(tiptapToMarkdown(markdownToDescriptionDoc(template))).toBe(
      "## What happened"
    );
  });

  it("gives an empty document for no text", () => {
    expect(descriptionBlocks(markdownToDescriptionDoc(""))).toEqual([]);
  });
});

describe("richFieldDoc", () => {
  const doc = { type: "doc", content: [paragraph("Typed")] };

  it("keeps a document as it is", () => {
    expect(richFieldDoc(doc)).toBe(doc);
  });

  it("reads a tracker's default as Markdown", () => {
    expect(tiptapToMarkdown(richFieldDoc("Given a **cart**"))).toBe(
      "Given a **cart**"
    );
  });

  it("reads a tracker's default as HTML when it is HTML", () => {
    expect(
      tiptapToMarkdown(richFieldDoc("<p>Given a <strong>cart</strong></p>"))
    ).toBe("Given a **cart**");
  });

  it("gives an empty document for no value", () => {
    for (const value of [undefined, null, "", 3, {}]) {
      expect(descriptionBlocks(richFieldDoc(value))).toEqual([]);
    }
  });
});

describe("withTemplateBlocks", () => {
  const bug = markdownToDescriptionDoc("## Bug\n\nSteps:").content ?? [];
  const feature = markdownToDescriptionDoc("## Feature").content ?? [];
  const markdown = (doc: object) => tiptapToMarkdown(doc);

  it("puts the template before what was already written", () => {
    const doc = { type: "doc", content: [paragraph("Seen in run 12")] };
    expect(markdown(withTemplateBlocks(doc, [], bug))).toBe(
      "## Bug\n\nSteps:\n\nSeen in run 12"
    );
  });

  it("replaces the template applied before and keeps what follows it", () => {
    const first = withTemplateBlocks(
      { type: "doc", content: [paragraph("Seen in run 12")] },
      [],
      bug
    );
    expect(markdown(withTemplateBlocks(first, bug, feature))).toBe(
      "## Feature\n\nSeen in run 12"
    );
  });

  it("recognises the applied template after the editor added its own attributes", () => {
    const edited = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2, textAlign: null },
          content: [{ type: "text", text: "Bug" }],
        },
        {
          type: "paragraph",
          attrs: { textAlign: null },
          content: [{ type: "text", text: "Steps:" }],
        },
        paragraph("Mine"),
        { type: "paragraph" },
      ],
    };
    expect(markdown(withTemplateBlocks(edited, bug, []))).toBe("Mine");
  });

  it("keeps a template the user changed and adds the new one before it", () => {
    const changed = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Bug, edited" }],
        },
      ],
    };
    expect(markdown(withTemplateBlocks(changed, bug, feature))).toBe(
      "## Feature\n\n## Bug, edited"
    );
  });

  it("does not add a template the document already starts with", () => {
    const doc = { type: "doc", content: [...bug, paragraph("Mine")] };
    expect(markdown(withTemplateBlocks(doc, [], bug))).toBe(
      "## Bug\n\nSteps:\n\nMine"
    );
  });

  it("leaves one empty paragraph when nothing is left", () => {
    expect(withTemplateBlocks({ type: "doc", content: bug }, bug, [])).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
  });
});
