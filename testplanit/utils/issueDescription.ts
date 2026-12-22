import { markdownToText, type MarkdownOptions } from "./markdownHtml";
import { stripHtmlTags } from "./stripHtmlTags";

/**
 * Trackers whose adapters store an issue description as Markdown, and whether
 * the tracker itself shows a single newline as a line break.
 */
const MARKDOWN_TRACKERS = new Map<string, MarkdownOptions>([
  ["GITHUB", { breaks: true }],
  ["GITLAB", { breaks: false }],
  ["GITEA", { breaks: true }],
  ["CLICKUP", { breaks: true }],
  ["OPENPROJECT", { breaks: true }],
]);

/**
 * How to read a tracker's descriptions as Markdown, or null for a tracker
 * that stores HTML or plain text.
 */
export function issueDescriptionMarkdownOptions(
  provider: string | null | undefined
): MarkdownOptions | null {
  return MARKDOWN_TRACKERS.get(provider?.toUpperCase() ?? "") ?? null;
}

/** The description as plain text, for a table cell or a one-line preview. */
export function issueDescriptionText(
  description: string | null | undefined,
  provider: string | null | undefined
): string {
  const markdown = issueDescriptionMarkdownOptions(provider);
  return markdown
    ? markdownToText(description, markdown)
    : stripHtmlTags(description);
}
