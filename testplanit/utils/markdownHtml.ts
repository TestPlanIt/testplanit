import DOMPurify from "dompurify";
import { marked } from "marked";
import { stripHtmlTags } from "./stripHtmlTags";

export interface MarkdownOptions {
  /** Show a single newline as a line break instead of joining the lines. */
  breaks?: boolean;
}

const ALLOWED_TAGS = [
  "p",
  "br",
  "hr",
  "a",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "del",
  "s",
  "sub",
  "sup",
  "kbd",
  "code",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "details",
  "summary",
  "input",
  "img",
];

const ALLOWED_ATTR = [
  "href",
  "title",
  "align",
  "start",
  "type",
  "checked",
  "disabled",
  "src",
  "alt",
];

const EXTERNAL_URL = /^(https?:|mailto:)/i;

/**
 * Links open in a new tab, and one that does not name a site is left as text:
 * it was written relative to where the Markdown came from, not to this app.
 */
function tidyLinks(root: ParentNode) {
  root.querySelectorAll("a").forEach((link) => {
    if (EXTERNAL_URL.test(link.getAttribute("href") ?? "")) {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer nofollow");
    } else {
      link.replaceWith(...Array.from(link.childNodes));
    }
  });
}

/** An image becomes a link to it, so nothing loads from another site. */
function replaceImages(root: ParentNode, document: Document) {
  root.querySelectorAll("img").forEach((image) => {
    const source = image.getAttribute("src") ?? "";
    const label = image.getAttribute("alt") ?? "";
    if (EXTERNAL_URL.test(source)) {
      const link = document.createElement("a");
      link.setAttribute("href", source);
      link.textContent = label || source;
      image.replaceWith(link);
    } else {
      image.replaceWith(document.createTextNode(label));
    }
  });
}

/** Task items show their state and cannot be ticked: nothing would save it. */
function tidyCheckboxes(root: ParentNode) {
  root.querySelectorAll("input").forEach((input) => {
    if (input.getAttribute("type") !== "checkbox") {
      input.remove();
      return;
    }
    input.setAttribute("disabled", "");
    input.closest("li")?.setAttribute("data-task", "");
  });
}

const BLOCK_TAGS = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "PRE",
  "BLOCKQUOTE",
  "UL",
  "OL",
  "LI",
  "TABLE",
  "THEAD",
  "TBODY",
  "TR",
  "HR",
  "DETAILS",
  "SUMMARY",
]);

const INDENT = "\t";

const tidyLines = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.replace(/^ +| +$/g, ""))
    .filter(Boolean)
    .join("\n");

/**
 * The text a reader sees, one line per block: list items keep a marker (a
 * ticked or empty box for a task item), table rows keep their cells apart.
 */
function textOf(node: Node): string {
  if (node.nodeType === 3) {
    return (node.textContent ?? "").replace(/\s+/g, " ");
  }
  if (node.nodeType !== 1 && node.nodeType !== 11) return "";

  const element = node as Element;
  const tag = element.tagName;
  if (tag === "BR") return "\n";
  if (tag === "PRE") return element.textContent ?? "";
  if (tag === "TR") {
    return Array.from(element.children, (cell) => tidyLines(textOf(cell)))
      .map((cell) => cell.replace(/\n/g, " "))
      .join(" | ");
  }
  if (tag === "UL" || tag === "OL") {
    const start = Number(element.getAttribute("start")) || 1;
    return Array.from(element.children)
      .map((item, index) => {
        const box = item.querySelector(
          ":scope > input, :scope > p:first-child > input"
        );
        const marker = box
          ? box.hasAttribute("checked")
            ? "☑ "
            : "☐ "
          : tag === "OL"
            ? `${start + index}. `
            : "- ";
        return marker + tidyLines(textOf(item)).replace(/\n/g, `\n${INDENT}`);
      })
      .join("\n");
  }

  let text = "";
  node.childNodes.forEach((child) => {
    const piece = textOf(child);
    text += BLOCK_TAGS.has((child as Element).tagName) ? `\n${piece}\n` : piece;
  });
  return text;
}

interface Rendered {
  html: string;
  text: string;
}

// Table cells ask on every render (a column resize re-renders each row), so
// a document is converted once.
const CACHE_LIMIT = 500;
const cache = new Map<string, Rendered>();

function render(markdown: string, options: MarkdownOptions): Rendered {
  const key = `${options.breaks ? "breaks" : "joined"}:${markdown}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const fragment = DOMPurify.sanitize(
    marked.parse(markdown, {
      async: false,
      gfm: true,
      breaks: options.breaks ?? false,
    }) as string,
    {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      RETURN_DOM_FRAGMENT: true,
    }
  );
  const container = document.createElement("div");
  if (fragment) {
    // Images go while the fragment is still in the sanitiser's inert
    // document: an <img> adopted into this one would start loading.
    replaceImages(fragment, document);
    tidyLinks(fragment);
    tidyCheckboxes(fragment);
    container.appendChild(fragment);
  }
  const rendered = {
    html: container.innerHTML,
    text: tidyLines(textOf(container)).replace(/\t/g, "  "),
  };
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, rendered);
  return rendered;
}

const canRender = () => typeof window !== "undefined";

/**
 * Sanitised HTML for Markdown from outside the app (GitHub-flavoured: tables,
 * task lists, strikethrough, autolinks). Client-only: the sanitiser needs a
 * window, so the server gets an empty string.
 */
export function markdownToHtml(
  markdown: string | null | undefined,
  options: MarkdownOptions = {}
): string {
  if (!markdown || !canRender()) return "";
  return render(markdown, options).html;
}

/**
 * The same Markdown as plain text, for a table cell or a one-line preview.
 * On the server, where nothing can be rendered, the Markdown is returned with
 * any HTML tags removed.
 */
export function markdownToText(
  markdown: string | null | undefined,
  options: MarkdownOptions = {}
): string {
  if (!markdown) return "";
  if (!canRender()) return stripHtmlTags(markdown);
  return render(markdown, options).text;
}
