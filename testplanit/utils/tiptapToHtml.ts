import { emojiText } from "~/lib/tiptap/emojiText";
import { parameterReferenceText } from "~/lib/tiptap/parameterReferenceText";
// Extensions that are safe for email rendering - defined as a plain object to avoid importing extensions on client
const _extensionConfig = {
  starterKit: {
    link: false, // We'll configure this separately
  },
  link: {
    openOnClick: false,
    HTMLAttributes: {
      target: "_blank",
      rel: "noopener noreferrer",
    },
  },
  image: {
    inline: true,
    allowBase64: true,
    HTMLAttributes: {
      style: "max-width: 100%; height: auto;",
    },
  },
};

const escapeHtml = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** A link target that runs script is replaced by one that goes nowhere. */
const safeHref = (value: unknown): string => {
  const href = String(value ?? "").trim();
  if (!href || /^(javascript|vbscript|data):/i.test(href.replace(/\s+/g, ""))) {
    return "#";
  }
  return href;
};

/**
 * Minimal HTML generation fallback for when TipTap fails. Text and attribute
 * values are escaped: a document says what it says, it adds no markup.
 */
export function generateHTMLFallback(content: any): string {
  if (!content || !content.content) {
    return "<div></div>";
  }

  function processNode(node: any): string {
    if (!node) return "";

    switch (node.type) {
      case "doc":
        return node.content?.map(processNode).join("") || "";

      case "paragraph":
        const pContent = node.content?.map(processNode).join("") || "";
        return `<p>${pContent}</p>`;

      case "text":
        let text = escapeHtml(node.text || "");
        if (node.marks) {
          for (const mark of node.marks) {
            switch (mark.type) {
              case "bold":
                text = `<strong>${text}</strong>`;
                break;
              case "italic":
                text = `<em>${text}</em>`;
                break;
              case "code":
                text = `<code>${text}</code>`;
                break;
              case "strike":
                text = `<s>${text}</s>`;
                break;
              case "underline":
                text = `<u>${text}</u>`;
                break;
              case "highlight":
                text = `<mark>${text}</mark>`;
                break;
              case "subscript":
                text = `<sub>${text}</sub>`;
                break;
              case "superscript":
                text = `<sup>${text}</sup>`;
                break;
              case "link":
                const href = escapeHtml(safeHref(mark.attrs?.href));
                const target = escapeHtml(mark.attrs?.target || "_blank");
                text = `<a href="${href}" target="${target}" rel="noopener noreferrer">${text}</a>`;
                break;
            }
          }
        }
        return text;

      case "heading":
        const level = Math.max(1, Math.min(6, Number(node.attrs?.level) || 1));
        const hContent = node.content?.map(processNode).join("") || "";
        return `<h${level}>${hContent}</h${level}>`;

      case "bulletList":
        const ulContent = node.content?.map(processNode).join("") || "";
        return `<ul>${ulContent}</ul>`;

      case "orderedList":
        const olContent = node.content?.map(processNode).join("") || "";
        const start = Math.floor(Number(node.attrs?.start)) || 1;
        return start > 1
          ? `<ol start="${start}">${olContent}</ol>`
          : `<ol>${olContent}</ol>`;

      case "listItem":
        const liContent = node.content?.map(processNode).join("") || "";
        return `<li>${liContent}</li>`;

      case "blockquote":
        const bqContent = node.content?.map(processNode).join("") || "";
        return `<blockquote>${bqContent}</blockquote>`;

      case "codeBlock":
        const cbContent = node.content?.map(processNode).join("") || "";
        return `<pre><code>${cbContent}</code></pre>`;

      case "hardBreak":
        return "<br>";

      case "horizontalRule":
        return "<hr>";

      case "table":
        const tableContent = node.content?.map(processNode).join("") || "";
        return `<table>${tableContent}</table>`;

      case "tableRow":
        const trContent = node.content?.map(processNode).join("") || "";
        return `<tr>${trContent}</tr>`;

      case "tableCell":
        const tdContent = node.content?.map(processNode).join("") || "";
        return `<td>${tdContent}</td>`;

      case "tableHeader":
        const thContent = node.content?.map(processNode).join("") || "";
        return `<th>${thContent}</th>`;

      case "image":
        const src = escapeHtml(node.attrs?.src || "");
        const alt = escapeHtml(node.attrs?.alt || "");
        return `<img src="${src}" alt="${alt}" style="max-width: 100%; height: auto;" />`;

      case "parameterMention":
        return escapeHtml(parameterReferenceText(node) ?? "");

      case "emoji":
        return escapeHtml(emojiText(node) ?? "");

      default:
        return node.content?.map(processNode).join("") || "";
    }
  }

  return processNode(content);
}

// Server-side functionality moved to separate file to avoid bundling server dependencies

/**
 * Client-safe TipTap to HTML conversion
 * Uses fallback implementation that works in browser environments
 * @param json - The TipTap JSON content
 * @returns HTML string
 */
export function tiptapToHtml(json: any): string {
  try {
    // If it's already a string, try to parse it as JSON
    let content;
    if (typeof json === "string") {
      try {
        content = JSON.parse(json);
      } catch {
        // If JSON parsing fails, treat as plain text
        return `<p>${json}</p>`;
      }
    } else {
      content = json;
    }

    // Use fallback HTML generation for client-side
    const html = generateHTMLFallback(content);

    // Add some basic styling for email compatibility
    return `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #333;">${html}</div>`;
  } catch (error) {
    console.error("Failed to convert TipTap to HTML:", error);
    // Return plain text fallback
    return `<p>${String(json)}</p>`;
  }
}

/**
 * Checks if content is TipTap JSON
 */
export function isTipTapContent(content: any): boolean {
  try {
    const parsed = typeof content === "string" ? JSON.parse(content) : content;
    return !!(
      parsed &&
      typeof parsed === "object" &&
      (parsed.type === "doc" || parsed.content)
    );
  } catch {
    return false;
  }
}
