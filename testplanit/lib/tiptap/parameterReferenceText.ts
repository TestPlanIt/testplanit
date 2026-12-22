import type { JSONContent } from "@tiptap/core";

/**
 * What a `@parameter` reference reads as in plain text, or null for any other
 * node. The node has no text of its own, only the parameter's name.
 */
export function parameterReferenceText(node: unknown): string | null {
  const { type, attrs } = (node ?? {}) as {
    type?: unknown;
    attrs?: { label?: unknown; id?: unknown };
  };
  if (type !== "parameterMention") return null;
  const name = attrs?.label ?? attrs?.id;
  return name ? `@${name}` : "";
}

const isWordCharacter = (character: string | undefined) =>
  character !== undefined && /[\p{L}\p{N}_]/u.test(character);

/**
 * Turns `@name` in the text of a document back into references, for the given
 * parameter names. Text that was exported, or read by a model or an API
 * client, comes back this way. Other words after an `@`, e-mail addresses and
 * code are left as they are.
 */
export function linkParameterReferences(
  doc: JSONContent,
  names: string[]
): JSONContent {
  // The longest name first: "user name" before "user".
  const byLength = [...new Set(names)]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (byLength.length === 0) return doc;

  const linkText = (node: JSONContent): JSONContent[] => {
    const text = node.text ?? "";
    if (!text.includes("@") || node.marks?.some((m) => m.type === "code")) {
      return [node];
    }
    const parts: JSONContent[] = [];
    let start = 0;
    for (
      let at = text.indexOf("@");
      at !== -1;
      at = text.indexOf("@", at + 1)
    ) {
      if (at < start || isWordCharacter(text[at - 1])) continue;
      const name = byLength.find(
        (candidate) =>
          text.startsWith(candidate, at + 1) &&
          !isWordCharacter(text[at + 1 + candidate.length])
      );
      if (!name) continue;
      if (at > start) parts.push({ ...node, text: text.slice(start, at) });
      parts.push({
        type: "parameterMention",
        attrs: { id: name, label: name },
      });
      start = at + 1 + name.length;
    }
    if (parts.length === 0) return [node];
    if (start < text.length) parts.push({ ...node, text: text.slice(start) });
    return parts;
  };
  const link = (node: JSONContent): JSONContent[] => {
    if (node.type === "codeBlock") return [node];
    if (node.type === "text") return linkText(node);
    return Array.isArray(node.content)
      ? [{ ...node, content: node.content.flatMap(link) }]
      : [node];
  };
  return link(doc)[0];
}
