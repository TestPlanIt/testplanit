import { describe, expect, it } from "vitest";
import { extractTextFromTipTap } from "~/lib/llm/services/tiptap-text";
import {
  extractTextFromNode,
  extractTextWithImageMarkers,
  extractTextWithLineBreaks,
} from "~/utils/extractTextFromJson";
import { tiptapToHtml } from "~/utils/tiptapToHtml";
import { linkParameterReferences } from "./parameterReferenceText";

const text = (value: string, marks?: { type: string }[]) => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});
const chip = (name: string) => ({
  type: "parameterMention",
  attrs: { id: name, label: name },
});
const doc = (...content: object[]) => ({
  type: "doc",
  content: [{ type: "paragraph", content }],
});

describe("a step with a parameter reference as text", () => {
  const step = doc(text("Log in as "), chip("user"), text(" now"));

  it.each([
    ["extractTextFromNode", extractTextFromNode],
    ["extractTextWithImageMarkers", extractTextWithImageMarkers],
    ["extractTextWithLineBreaks", extractTextWithLineBreaks],
    ["tiptapToHtml", tiptapToHtml],
  ])("keeps the name in %s", (_name, convert) => {
    expect(convert(step)).toContain("Log in as @user now");
  });

  it("keeps the name in a prompt", () => {
    expect(extractTextFromTipTap(step)).toContain("@user");
  });
});

describe("linkParameterReferences", () => {
  it("turns names back into references", () => {
    expect(
      linkParameterReferences(doc(text("Log in as @user, then @user.")), [
        "user",
      ])
    ).toEqual(
      doc(
        text("Log in as "),
        chip("user"),
        text(", then "),
        chip("user"),
        text(".")
      )
    );
  });

  it("takes the longest name, and whole words only", () => {
    expect(
      linkParameterReferences(doc(text("@user name @users me@user.com")), [
        "user",
        "user name",
      ])
    ).toEqual(doc(chip("user name"), text(" @users me@user.com")));
  });

  it("leaves code and unknown names alone", () => {
    const step = doc(text("@user", [{ type: "code" }]), text(" @other"));
    expect(linkParameterReferences(step, ["user"])).toEqual(step);
  });

  it("keeps the marks of the text around a reference", () => {
    const bold = [{ type: "bold" }];
    expect(
      linkParameterReferences(doc(text("as @user here", bold)), ["user"])
    ).toEqual(doc(text("as ", bold), chip("user"), text(" here", bold)));
  });
});
