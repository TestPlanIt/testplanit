import { describe, expect, it } from "vitest";
import {
  generateHTMLFallback,
  isTipTapContent,
  tiptapToHtml,
} from "./tiptapToHtml";

describe("tiptapToHtml", () => {
  describe("isTipTapContent", () => {
    it("should return true for valid TipTap JSON", () => {
      const validContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Hello world" }],
          },
        ],
      };

      expect(isTipTapContent(validContent)).toBe(true);
      expect(isTipTapContent(JSON.stringify(validContent))).toBe(true);
    });

    it("should return true for content with content array", () => {
      const contentWithArray = {
        content: [{ type: "paragraph" }],
      };

      expect(isTipTapContent(contentWithArray)).toBe(true);
    });

    it("should return false for invalid content", () => {
      expect(isTipTapContent("plain text")).toBe(false);
      expect(isTipTapContent(null)).toBe(false);
      expect(isTipTapContent(undefined)).toBe(false);
      expect(isTipTapContent({})).toBe(false);
      expect(isTipTapContent({ invalid: "object" })).toBe(false);
    });
  });

  describe("tiptapToHtml", () => {
    it("should convert simple text content to HTML", () => {
      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Hello world" }],
          },
        ],
      };

      const html = tiptapToHtml(content);
      expect(html).toContain(">Hello world</p>");
      expect(html).toContain("font-family:");
    });

    it("should handle bold and italic text", () => {
      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Normal " },
              { type: "text", marks: [{ type: "bold" }], text: "bold" },
              { type: "text", text: " and " },
              { type: "text", marks: [{ type: "italic" }], text: "italic" },
            ],
          },
        ],
      };

      const html = tiptapToHtml(content);
      expect(html).toContain("<strong>bold</strong>");
      expect(html).toContain("<em>italic</em>");
    });

    it("should handle headings", () => {
      const content = {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Heading 1" }],
          },
          {
            type: "heading",
            attrs: { level: 2 },
            content: [{ type: "text", text: "Heading 2" }],
          },
        ],
      };

      const html = tiptapToHtml(content);
      expect(html).toContain(">Heading 1</h1>");
      expect(html).toContain(">Heading 2</h2>");
    });

    it("should handle lists", () => {
      const content = {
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
                    content: [{ type: "text", text: "Item 1" }],
                  },
                ],
              },
              {
                type: "listItem",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "Item 2" }],
                  },
                ],
              },
            ],
          },
        ],
      };

      const html = tiptapToHtml(content);
      expect(html).toContain("ul");
      expect(html).toContain("<li>");
      expect(html).toContain("Item 1");
      expect(html).toContain("Item 2");
    });

    it("should handle links", () => {
      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                marks: [
                  {
                    type: "link",
                    attrs: { href: "https://example.com", target: "_blank" },
                  },
                ],
                text: "Click here",
              },
            ],
          },
        ],
      };

      const html = tiptapToHtml(content);
      expect(html).toContain('href="https://example.com"');
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"'); // cspell:ignore noopener noreferrer
      expect(html).toContain("Click here</a>");
    });

    it("should handle images", () => {
      const content = {
        type: "doc",
        content: [
          {
            type: "image",
            attrs: {
              src: "https://example.com/image.jpg",
              alt: "Test image",
            },
          },
        ],
      };

      const html = tiptapToHtml(content);
      expect(html).toContain("<img");
      expect(html).toContain('src="https://example.com/image.jpg"');
      expect(html).toContain('alt="Test image"');
      // Note: Style attributes may vary between TipTap versions
      // The important thing is that the image element is generated correctly
    });

    it("should handle string input by parsing it", () => {
      const content = JSON.stringify({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "From string" }],
          },
        ],
      });

      const html = tiptapToHtml(content);
      expect(html).toContain(">From string</p>");
    });

    it("should return fallback HTML for invalid content", () => {
      const html = tiptapToHtml("Just plain text");
      expect(html).toBe("<p>Just plain text</p>");
    });

    it("should handle empty content", () => {
      const content = {
        type: "doc",
        content: [],
      };

      const html = tiptapToHtml(content);
      expect(html).toContain("<div");
      expect(html).toContain("</div>");
    });

    it("should handle complex nested content", () => {
      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Welcome to our " }],
          },
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [
                  {
                    type: "paragraph",
                    content: [
                      {
                        type: "text",
                        marks: [{ type: "bold" }],
                        text: "Important",
                      },
                      { type: "text", text: " announcement" },
                    ],
                  },
                ],
              },
            ],
          },
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Visit " },
              {
                type: "text",
                marks: [
                  { type: "link", attrs: { href: "https://example.com" } },
                ],
                text: "our website",
              },
              { type: "text", text: " for more info." },
            ],
          },
        ],
      };

      const html = tiptapToHtml(content);
      expect(html).toContain("Welcome to our");
      expect(html).toContain("<strong>Important</strong>");
      expect(html).toContain("announcement");
      expect(html).toContain('href="https://example.com"');
      expect(html).toContain("our website</a>");
    });
  });

  describe("generateHTMLFallback", () => {
    const paragraph = (...content: object[]) => ({
      type: "doc",
      content: [{ type: "paragraph", content }],
    });

    it("escapes text, so a document adds no markup of its own", () => {
      const html = generateHTMLFallback(
        paragraph({
          type: "text",
          text: 'if (a < b && c > d) say "<b>hi</b>"',
        })
      );
      expect(html).toBe(
        "<p>if (a &lt; b &amp;&amp; c &gt; d) say &quot;&lt;b&gt;hi&lt;/b&gt;&quot;</p>"
      );
    });

    it("escapes a link target and replaces one that runs script", () => {
      const link = (href: string) =>
        generateHTMLFallback(
          paragraph({
            type: "text",
            text: "here",
            marks: [{ type: "link", attrs: { href } }],
          })
        );
      expect(link('https://example.com/?a=1&b="2"')).toContain(
        'href="https://example.com/?a=1&amp;b=&quot;2&quot;"'
      );
      expect(link("javascript:alert(1)")).toContain('href="#"');
      expect(link(" JaVa\tScript:alert(1)")).toContain('href="#"');
    });

    it("writes an emoji as its character", () => {
      const html = generateHTMLFallback(
        paragraph(
          { type: "text", text: "Works " },
          { type: "emoji", attrs: { name: "+1" } }
        )
      );
      expect(html).toBe("<p>Works \u{1F44D}</p>");
    });
  });
});
