import { gitHubEmojis } from "@tiptap/extension-emoji";

let charactersByName: Map<string, string> | null = null;

function emojiCharacter(name: string): string | undefined {
  if (!charactersByName) {
    charactersByName = new Map();
    for (const item of gitHubEmojis) {
      if (!item.emoji) continue;
      charactersByName.set(item.name, item.emoji);
      for (const shortcode of item.shortcodes ?? []) {
        if (!charactersByName.has(shortcode)) {
          charactersByName.set(shortcode, item.emoji);
        }
      }
    }
  }
  return charactersByName.get(name);
}

/**
 * What an emoji node reads as in text, or null for any other node: the emoji
 * character, or `:name:` for an emoji that has no character of its own.
 */
export function emojiText(node: unknown): string | null {
  const { type, attrs } = (node ?? {}) as {
    type?: unknown;
    attrs?: { name?: unknown };
  };
  if (type !== "emoji") return null;
  const name = typeof attrs?.name === "string" ? attrs.name : "";
  if (!name) return "";
  return emojiCharacter(name) ?? `:${name}:`;
}
