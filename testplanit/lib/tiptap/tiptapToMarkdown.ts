import { emojiText } from "~/lib/tiptap/emojiText";
import { parameterReferenceText } from "~/lib/tiptap/parameterReferenceText";
// TipTap-doc → GitHub-flavored markdown serializer for issue descriptions:
// the body built from a test result and what a user writes in the
// description editor of the create-issue form.
//
// Hand-rolled per W5 investigation (06-03-PLAN.md interfaces block):
// `@tiptap/markdown` is a TipTap *Extension*, not a server-safe serializer —
// using it on the API path would require pulling a headless editor + DOM
// polyfills into Node. This module is intentionally a pure visitor that
// runs in Edge / Node API routes without any DOM.

// ── Type shape ────────────────────────────────────────────────────────
// We accept the structural TipTap doc shape (`{ type, content?, attrs?,
// marks?, text? }`) and dispatch by `type`. The input is `unknown` so
// callers can pass `Prisma.JsonValue` results directly without import
// gymnastics; the serializer narrows internally. A node type it does not
// know keeps its text and loses its structure.

interface TiptapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

interface TiptapNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: TiptapNode[];
  marks?: TiptapMark[];
  text?: string;
}

// ── escapeMarkdown ────────────────────────────────────────────────────
// Escape a character only where it would start markdown structure, so
// adversarial text in case names, labels, and parameter values cannot
// inject any (T-06-03-03) while ordinary prose stays readable:
//   - `\`, backtick, `*`, `[`, `]`, `|` anywhere;
//   - `_` unless it sits inside a word (snake_case is not emphasis);
//   - `#`, `+`, `-`, `=`, `>` at the start of a line (heading, list, rule,
//     quote);
//   - `.` or `)` after a number that starts a line and before a space
//     (ordered list);
//   - `#` before a digit anywhere (a tracker's issue reference).
// The start of the text counts as the start of a line: a text node cannot
// tell whether it opens its block. Parentheses, braces, `!` and other full
// stops need no escape, because a link or image needs the `[` and `]` that
// are always escaped.

const MARKDOWN_ESCAPE_RE =
  /([\\`*[\]|])|(_)|^([ \t]*)([#+\->=])|^([ \t]*\d+)([.)])(?=[ \t]|$)|#(?=\d)/gm;

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

export function escapeMarkdown(text: string): string {
  return text.replace(
    MARKDOWN_ESCAPE_RE,
    (
      match: string,
      always: string | undefined,
      underscore: string | undefined,
      indent: string | undefined,
      lineStart: string | undefined,
      listNumber: string | undefined,
      listMarker: string | undefined,
      offset: number,
      whole: string
    ) => {
      if (always) return `\\${always}`;
      if (underscore) {
        const before = whole[offset - 1] ?? "";
        const after = whole[offset + 1] ?? "";
        return WORD_CHAR_RE.test(before) && WORD_CHAR_RE.test(after)
          ? "_"
          : "\\_";
      }
      if (lineStart) return `${indent}\\${lineStart}`;
      if (listMarker) return `${listNumber}\\${listMarker}`;
      return `\\${match}`;
    }
  );
}

// Table-cell extra pass: strip newlines (collapsed to spaces) so a cell
// value with embedded `\n` cannot break out and forge an adjacent row
// (T-06-03-04). Pipes are already escaped by escapeMarkdown above.

function escapeForTableCell(text: string): string {
  return escapeMarkdown(text).replace(/\n+/g, " ");
}

// ── Inline content ────────────────────────────────────────────────────
// A mark wraps the whole run of neighbouring text that carries it, so bold
// text with a link in the middle is one `**…**` span, not three.

const MARK_ALIASES: Record<string, string> = { strong: "bold", em: "italic" };

/** Marks that wrap a run of text, outermost first. */
const WRAPPING_MARKS = ["bold", "italic", "strike", "link"];

const INLINE_TYPES = new Set([
  "text",
  "hardBreak",
  "parameterMention",
  "emoji",
  "mention",
]);

/**
 * Images and videos are left out: the file is in TestPlanIt storage, which
 * the tracker cannot read. The create-issue route attaches it to the issue.
 */
const MEDIA_TYPES = new Set(["image", "video"]);

function markName(mark: TiptapMark): string {
  return MARK_ALIASES[mark.type] ?? mark.type;
}

function sameMark(a: TiptapMark, b: TiptapMark): boolean {
  if (markName(a) !== markName(b)) return false;
  return (
    markName(a) !== "link" ||
    String(a.attrs?.href ?? "") === String(b.attrs?.href ?? "")
  );
}

function outermostMark(node: TiptapNode): TiptapMark | undefined {
  if (node.type !== "text") return undefined;
  for (const name of WRAPPING_MARKS) {
    const mark = node.marks?.find((candidate) => markName(candidate) === name);
    if (mark) return mark;
  }
  return undefined;
}

function linkHref(mark: TiptapMark): string {
  const rawHref = String(mark.attrs?.href ?? "");
  // WR-02: defend the markdown URL syntax against hrefs that contain `(`,
  // `)`, whitespace, or other structural characters that would let the URL
  // escape the `[label](url)` boundary. `encodeURI` preserves legal URL
  // delimiters (`;,/?:@&=+$-_.!~*'#`) but does NOT encode parentheses, so
  // they get a second pass with explicit percent encoding.
  let href: string;
  try {
    href = encodeURI(rawHref);
  } catch {
    // Malformed input (e.g. lone surrogate) — fall back to the raw string;
    // the explicit char replace below still runs.
    href = rawHref;
  }
  return href.replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/**
 * `inner` inside the mark's delimiters. Spaces at either end stay outside
 * them: `**bold **` is not emphasis in markdown.
 */
function wrapRun(inner: string, mark: TiptapMark): string {
  const [, before = "", body = "", after = ""] =
    /^(\s*)([\s\S]*?)(\s*)$/.exec(inner) ?? [];
  if (!body) return inner;
  switch (markName(mark)) {
    case "bold":
      return `${before}**${body}**${after}`;
    case "italic":
      return `${before}*${body}*${after}`;
    case "strike":
      return `${before}~~${body}~~${after}`;
    case "link":
      return `${before}[${body}](${linkHref(mark)})${after}`;
    default:
      return inner;
  }
}

/** Code is literal: nothing in it is escaped, and the fence outgrows it. */
function codeSpan(raw: string, cellContext: boolean): string {
  let text = raw.replace(/\n+/g, " ");
  if (cellContext) text = text.split("|").join("\\|");
  const longestRun = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((run) => run.length)
  );
  const fence = "`".repeat(longestRun + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

function escapeText(text: string, cellContext: boolean): string {
  return cellContext ? escapeForTableCell(text) : escapeMarkdown(text);
}

function serializeLeaf(node: TiptapNode, cellContext: boolean): string {
  if (node.type === "text") {
    const raw = node.text ?? "";
    // Marks other than the wrapping ones and code (underline, colour) have
    // no markdown form: the text is kept and the styling is lost.
    return node.marks?.some((mark) => mark.type === "code")
      ? codeSpan(raw, cellContext)
      : escapeText(raw, cellContext);
  }
  if (node.type === "hardBreak") return cellContext ? " " : "  \n";
  if (MEDIA_TYPES.has(node.type)) return "";
  const reference = parameterReferenceText(node);
  if (reference !== null) return reference;
  const emoji = emojiText(node);
  if (emoji !== null) return emoji;
  if (node.type === "mention") {
    const name = node.attrs?.label ?? node.attrs?.id;
    return name ? escapeText(`@${String(name)}`, cellContext) : "";
  }
  if (node.content?.length) return serializeInline(node.content, cellContext);
  return node.text ? escapeText(node.text, cellContext) : "";
}

function serializeInline(
  nodes: TiptapNode[] | undefined,
  cellContext: boolean
): string {
  if (!nodes || nodes.length === 0) return "";
  let out = "";
  let index = 0;
  while (index < nodes.length) {
    const mark = outermostMark(nodes[index]);
    if (!mark) {
      out += serializeLeaf(nodes[index], cellContext);
      index += 1;
      continue;
    }
    let end = index;
    while (
      end < nodes.length &&
      nodes[end].type === "text" &&
      nodes[end].marks?.some((candidate) => sameMark(candidate, mark))
    ) {
      end += 1;
    }
    const run = nodes.slice(index, end).map((node) => ({
      ...node,
      marks: node.marks?.filter((candidate) => !sameMark(candidate, mark)),
    }));
    out += wrapRun(serializeInline(run, cellContext), mark);
    index = end;
  }
  return out;
}

// ── Block-level serialization ─────────────────────────────────────────

function holdsInline(node: TiptapNode): boolean {
  return (node.content ?? []).some((child) => INLINE_TYPES.has(child.type));
}

function serializeBlocks(nodes: TiptapNode[] | undefined): string[] {
  return (nodes ?? []).map(serializeNode).filter((part) => part.length > 0);
}

/** Every line after the first moved in under the block's first character. */
function indentContinuation(text: string, width: number): string {
  const pad = " ".repeat(width);
  return text
    .split("\n")
    .map((line, index) => (index === 0 || !line ? line : pad + line))
    .join("\n");
}

function longestBacktickRun(text: string): number {
  return Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
}

// A list item that starts with `[ ]` or `[x]` is a task: the marker is
// written as typed, which is how a tracker's issue template writes one.
const TASK_MARKER_RE = /^\[[ xX]\](?=\s|$)/;

function serializeItemParagraph(node: TiptapNode, opensItem: boolean): string {
  const content = node.content ?? [];
  const head = content[0];
  if (opensItem && head?.type === "text" && !head.marks?.length) {
    const marker = TASK_MARKER_RE.exec(head.text ?? "")?.[0];
    if (marker) {
      const rest = (head.text ?? "").slice(marker.length);
      return (
        marker +
        serializeInline(
          rest
            ? [{ ...head, text: rest }, ...content.slice(1)]
            : content.slice(1),
          false
        )
      );
    }
  }
  return serializeInline(content, false);
}

function serializeListItem(node: TiptapNode, marker: string): string {
  let body = "";
  (node.content ?? []).forEach((child, index) => {
    const text =
      child.type === "paragraph"
        ? serializeItemParagraph(child, index === 0)
        : serializeNode(child);
    if (!text) return;
    const nestedList =
      child.type === "bulletList" || child.type === "orderedList";
    if (body) body += nestedList ? "\n" : "\n\n";
    body += text;
  });
  return body
    ? `${marker} ${indentContinuation(body, marker.length + 1)}`
    : marker;
}

function serializeList(node: TiptapNode, ordered: boolean): string {
  const start = ordered ? Math.floor(Number(node.attrs?.start ?? 1)) || 1 : 0;
  return (node.content ?? [])
    .map((child, index) => {
      const marker = ordered ? `${start + index}.` : "-";
      return serializeListItem(
        child.type === "listItem"
          ? child
          : { type: "listItem", content: [child] },
        marker
      );
    })
    .join("\n");
}

function serializeCodeBlock(node: TiptapNode): string {
  const text = (node.content ?? [])
    .map((child) => (child.type === "hardBreak" ? "\n" : (child.text ?? "")))
    .join("")
    // Markdown parsed into a document leaves the block's last line break in.
    .replace(/\n$/, "");
  const language =
    typeof node.attrs?.language === "string"
      ? node.attrs.language.replace(/[^\w+#.-]/g, "")
      : "";
  const fence = "`".repeat(Math.max(3, longestBacktickRun(text) + 1));
  return `${fence}${language}\n${text}\n${fence}`;
}

/**
 * A table cell is one line of text, so whatever it holds (paragraphs, a
 * list, a code block) is flattened to its text, joined by a space.
 */
function serializeTableCellLike(node: TiptapNode): string {
  const flatten = (child: TiptapNode): string => {
    if (MEDIA_TYPES.has(child.type)) return "";
    if (INLINE_TYPES.has(child.type)) return serializeInline([child], true);
    if (holdsInline(child)) return serializeInline(child.content, true);
    return (child.content ?? []).map(flatten).filter(Boolean).join(" ");
  };
  const text = (node.content ?? [])
    .map(flatten)
    .filter(Boolean)
    .join(" ")
    .trim();
  // Empty cells render as a single space — some markdown renderers parse
  // `||` (empty between pipes) as a malformed row.
  return text.length === 0 ? " " : text;
}

function serializeTable(node: TiptapNode): string {
  const rows = (node.content ?? []).filter((row) => row.type === "tableRow");
  if (rows.length === 0) return "";
  const renderedRows: string[][] = rows.map((row) =>
    (row.content ?? []).map(serializeTableCellLike)
  );
  // GitHub markdown requires the first row to be a header row. If the
  // first row's cells are all tableHeader nodes we use them as-is; if not,
  // we still emit the first row as the header.
  const headerCells = renderedRows[0];
  const widestRowLen = renderedRows.reduce(
    (max, r) => Math.max(max, r.length),
    0
  );
  // Pad short rows with empty single-space cells so the table is square
  for (const r of renderedRows) {
    while (r.length < widestRowLen) r.push(" ");
  }
  const lines: string[] = [];
  lines.push(`| ${headerCells.join(" | ")} |`);
  lines.push(`| ${headerCells.map(() => "---").join(" | ")} |`);
  for (let i = 1; i < renderedRows.length; i++) {
    lines.push(`| ${renderedRows[i].join(" | ")} |`);
  }
  return lines.join("\n");
}

function serializeNode(node: TiptapNode): string {
  switch (node.type) {
    case "doc":
      // Blocks are separated by a blank line for legibility in the rendered
      // markdown body.
      return serializeBlocks(node.content).join("\n\n");
    case "paragraph":
      return serializeInline(node.content, false);
    case "heading": {
      const level = Number(
        (node.attrs as Record<string, unknown> | undefined)?.level ?? 1
      );
      const clampedLevel = Math.max(1, Math.min(6, Math.floor(level)));
      const prefix = "#".repeat(clampedLevel);
      // A heading is one line.
      const text = serializeInline(node.content, false).replace(/\s*\n/g, " ");
      return `${prefix} ${text}`;
    }
    case "bulletList":
      return serializeList(node, false);
    case "orderedList":
      return serializeList(node, true);
    case "blockquote":
      return serializeBlocks(node.content)
        .join("\n\n")
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n")
        .replace(/^>$/, "");
    case "codeBlock":
      return serializeCodeBlock(node);
    case "horizontalRule":
      return "---";
    case "table":
      return serializeTable(node);
    case "hardBreak":
      return "  \n";
    default:
      if (MEDIA_TYPES.has(node.type)) return "";
      if (INLINE_TYPES.has(node.type)) return serializeInline([node], false);
      if (!node.content?.length) return "";
      return holdsInline(node)
        ? serializeInline(node.content, false)
        : serializeBlocks(node.content).join("\n\n");
  }
}

/**
 * Serializes a TipTap document to GitHub-flavored markdown.
 *
 * Pure function — no DOM, no I/O. Safe to call from API routes, workers,
 * and Edge runtime.
 *
 * Text is always escaped, so nothing a document says can add markdown
 * structure of its own. A node type the serializer does not know keeps its
 * text and loses its structure: the document comes from an editor a user
 * typed into, and an issue with a plainer description is better than no
 * issue. Images and videos are left out (see MEDIA_TYPES).
 */
export function tiptapToMarkdown(doc: unknown): string {
  if (
    !doc ||
    typeof doc !== "object" ||
    Array.isArray(doc) ||
    (doc as TiptapNode).type !== "doc"
  ) {
    throw new Error(
      "tiptapToMarkdown: input must be a TipTap document object with type === 'doc'"
    );
  }
  return serializeNode(doc as TiptapNode);
}
