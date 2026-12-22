import { describe, expect, it } from "vitest";
import { afterXmlProlog } from "./xmlProlog";

describe("afterXmlProlog", () => {
  it("returns a document that starts with its root unchanged", () => {
    expect(afterXmlProlog("<suite><id>1</id></suite>")).toBe(
      "<suite><id>1</id></suite>"
    );
  });

  it("skips white space, the declaration and comments", () => {
    expect(
      afterXmlProlog(
        '\uFEFF  <?xml version="1.0" encoding="UTF-8"?>\n<!-- one -->\n<!-- two -->\n<suite>'
      )
    ).toBe("<suite>");
  });

  it("stops at the first element, whatever follows it", () => {
    expect(afterXmlProlog("<!-- a --><a/><!-- b --><suite>")).toBe(
      "<a/><!-- b --><suite>"
    );
  });

  it("does not skip text between comments", () => {
    expect(afterXmlProlog("<!-- a --> text <!-- b --><suite>")).toBe(
      "text <!-- b --><suite>"
    );
  });

  it("returns nothing for a declaration or a comment that is not closed", () => {
    expect(afterXmlProlog('<?xml version="1.0"<suite>')).toBe("");
    expect(afterXmlProlog("<!-- never closed <suite>")).toBe("");
  });

  it("reads a long run of comments in linear time", () => {
    const xml = "<!--" + "--><!--".repeat(200_000) + "x";
    const started = performance.now();
    expect(afterXmlProlog(xml)).toBe("");
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
