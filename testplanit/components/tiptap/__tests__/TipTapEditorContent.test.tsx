import { act, render, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { describe, expect, it, vi } from "vitest";
import type { ParameterChipMeta } from "~/lib/tiptap/parameterMentionExtension";
import TipTapEditor from "../TipTapEditor";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en-US",
}));
vi.mock("~/hooks/useProjectAi", () => ({
  useProjectAi: () => ({ isLoading: false, enabled: false, model: null }),
}));

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const COUNT: ParameterChipMeta[] = [
  { id: 1, name: "count", type: "INTEGER", defaultValue: null },
];

const editorOf = (container: HTMLElement) =>
  (
    container.querySelector(".ProseMirror") as
      (HTMLElement & { editor: Editor }) | null
  )?.editor;

describe("TipTapEditor when its parameters change", () => {
  it("keeps text typed before the parameters were added", async () => {
    const props = { content: doc("saved"), projectId: "1", onUpdate: vi.fn() };
    const { container, rerender } = render(
      <TipTapEditor {...props} parameters={undefined} />
    );
    await waitFor(() => expect(editorOf(container)).toBeTruthy());
    act(() => {
      editorOf(container)!.commands.setContent(doc("typed, not saved"), {
        emitUpdate: true,
      });
    });

    const before = editorOf(container);
    rerender(<TipTapEditor {...props} parameters={COUNT} />);
    await waitFor(() => expect(editorOf(container)).not.toBe(before));

    expect(editorOf(container)!.getText()).toBe("typed, not saved");
  });
});

describe("TipTapEditor content passed to onUpdate", () => {
  it("has plain attribute objects, which a server action can carry", async () => {
    const onUpdate = vi.fn();
    const { container } = render(
      <TipTapEditor content={doc("x")} projectId="1" onUpdate={onUpdate} />
    );
    await waitFor(() => expect(editorOf(container)).toBeTruthy());
    act(() => {
      editorOf(container)!.commands.setContent(
        {
          type: "doc",
          content: [
            {
              type: "heading",
              attrs: { level: 2 },
              content: [{ type: "text", text: "Setup" }],
            },
          ],
        },
        { emitUpdate: true }
      );
    });

    const heading = onUpdate.mock.lastCall![0].content[0];
    expect(heading.attrs.level).toBe(2);
    expect(Object.getPrototypeOf(heading.attrs)).toBe(Object.prototype);
  });
});
