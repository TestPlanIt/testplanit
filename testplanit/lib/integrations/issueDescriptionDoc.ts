import type { JSONContent } from "@tiptap/core";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { tiptapToMarkdown } from "~/lib/tiptap/tiptapToMarkdown";
import { issueDescriptionMarkdownOptions } from "~/utils/issueDescription";
import {
  convertHtmlToTipTapJSON,
  convertMarkdownToTipTapJSON,
} from "~/utils/tiptapConversion";

/** Trackers that store a description as something other than Markdown and still show its formatting. */
const RICH_NON_MARKDOWN_TRACKERS = new Set(["AZURE_DEVOPS", "JIRA"]);

/**
 * Whether the create form writes this tracker's description in the rich text
 * editor: the trackers that show Markdown, plus those sent HTML or ADF. The
 * others keep a description as the text that was typed, so they get a plain
 * text box and nothing in it is rewritten.
 */
export function writesRichDescription(
  provider: string | null | undefined
): boolean {
  return (
    issueDescriptionMarkdownOptions(provider) !== null ||
    RICH_NON_MARKDOWN_TRACKERS.has(provider?.toUpperCase() ?? "")
  );
}

const LIST_TASK_MARKER_RE = /^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\](?=\s|$)/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;

/**
 * Markdown as an editor document. The editor has no task list, so a task
 * marker (`- [ ] item`) stays in the item's text, where the Markdown
 * serializer finds it again.
 */
export function markdownToDescriptionDoc(markdown: string): JSONContent {
  let fence: string | null = null;
  const prepared = (markdown ?? "")
    .split("\n")
    .map((line) => {
      const marker = FENCE_RE.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker[0];
        else if (marker[0] === fence) fence = null;
        return line;
      }
      return fence ? line : line.replace(LIST_TASK_MARKER_RE, "$1\\[$2\\]");
    })
    .join("\n");
  return convertMarkdownToTipTapJSON(prepared);
}

/**
 * What a rich text field of the create form holds, as an editor document: a
 * document as it is, and a tracker's default value, which is HTML or
 * Markdown text, converted.
 */
export function richFieldDoc(value: unknown): JSONContent {
  if (value && typeof value === "object") {
    return (value as JSONContent).type === "doc"
      ? (value as JSONContent)
      : markdownToDescriptionDoc("");
  }
  const text = typeof value === "string" ? value : "";
  return /<\/?[a-z][^>]*>/i.test(text)
    ? convertHtmlToTipTapJSON(text)
    : markdownToDescriptionDoc(text);
}

const blockMarkdown = (node: JSONContent): string =>
  tiptapToMarkdown({ type: "doc", content: [node] });

const isBlankBlock = (node: JSONContent): boolean =>
  node.type === "paragraph" && isTiptapEmpty({ type: "doc", content: [node] });

/** The top-level blocks of a document, without the empty paragraphs at its ends. */
export function descriptionBlocks(doc: JSONContent): JSONContent[] {
  const blocks = [...(doc.content ?? [])];
  while (blocks.length > 0 && isBlankBlock(blocks[0])) blocks.shift();
  while (blocks.length > 0 && isBlankBlock(blocks[blocks.length - 1])) {
    blocks.pop();
  }
  return blocks;
}

/**
 * Whether `blocks` opens with `prefix`. Blocks are compared by what they say:
 * the editor adds attributes of its own to the nodes it is given.
 */
function startsWithBlocks(
  blocks: JSONContent[],
  prefix: JSONContent[]
): boolean {
  return (
    prefix.length > 0 &&
    blocks.length >= prefix.length &&
    prefix.every(
      (block, index) => blockMarkdown(block) === blockMarkdown(blocks[index])
    )
  );
}

/**
 * The document with a template's blocks at its start, in place of those of
 * the template applied before. What was written after them is kept.
 */
export function withTemplateBlocks(
  doc: JSONContent,
  applied: JSONContent[],
  template: JSONContent[]
): JSONContent {
  let own = descriptionBlocks(doc);
  if (startsWithBlocks(own, applied)) {
    own = descriptionBlocks({
      type: "doc",
      content: own.slice(applied.length),
    });
  }
  const content = startsWithBlocks(own, template) ? own : [...template, ...own];
  return {
    type: "doc",
    content: content.length > 0 ? content : [{ type: "paragraph" }],
  };
}
