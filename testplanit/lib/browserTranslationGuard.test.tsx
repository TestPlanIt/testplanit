import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { translateTextNode } from "~/__tests__/helpers/translateTextNode";

import { installBrowserTranslationGuard } from "./browserTranslationGuard";

const originalRemoveChild = Node.prototype.removeChild;
const originalInsertBefore = Node.prototype.insertBefore;

function uninstall() {
  Node.prototype.removeChild = originalRemoveChild;
  Node.prototype.insertBefore = originalInsertBefore;
}

function Title({ page }: { page: number }) {
  return (
    <p>
      {page === 1 && "First"}
      {page === 2 && "Second"}
    </p>
  );
}

function Label({ error }: { error: boolean }) {
  return (
    <p>
      {error && <b>Required</b>}
      {"Name"}
    </p>
  );
}

describe("installBrowserTranslationGuard", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    uninstall();
    vi.restoreAllMocks();
  });

  it("without it, React throws when it removes a translated text node", () => {
    const { container, rerender } = render(<Title page={1} />);
    translateTextNode(container, "First", "第一");

    expect(() => rerender(<Title page={2} />)).toThrow(
      "not a child of this node"
    );
  });

  it("lets React remove a translated text node", () => {
    installBrowserTranslationGuard(globalThis);
    const { container, rerender } = render(<Title page={1} />);
    translateTextNode(container, "First", "第一");

    rerender(<Title page={2} />);

    expect(container.querySelector("p")!.textContent).toContain("Second");
  });

  it("lets React insert before a translated text node", () => {
    installBrowserTranslationGuard(globalThis);
    const { container, rerender } = render(<Label error={false} />);
    translateTextNode(container, "Name", "名称");

    rerender(<Label error />);

    expect(container.querySelector("b")!.textContent).toBe("Required");
  });

  it("still removes and inserts children normally", () => {
    installBrowserTranslationGuard(globalThis);
    const parent = document.createElement("div");
    const a = parent.appendChild(document.createElement("span"));
    const b = document.createElement("span");

    expect(parent.insertBefore(b, a)).toBe(b);
    expect(Array.from(parent.childNodes)).toEqual([b, a]);
    expect(parent.removeChild(a)).toBe(a);
    expect(Array.from(parent.childNodes)).toEqual([b]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("installs once", () => {
    installBrowserTranslationGuard(globalThis);
    const guarded = Node.prototype.removeChild;
    installBrowserTranslationGuard(globalThis);

    expect(Node.prototype.removeChild).toBe(guarded);
  });
});
