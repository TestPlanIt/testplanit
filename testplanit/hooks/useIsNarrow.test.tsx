import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIsNarrow } from "./useIsNarrow";

let width = 0;
let notifyResize: () => void = () => {};

function Probe() {
  const [ref, isNarrow] = useIsNarrow(600);
  return (
    <div ref={ref} data-testid="probe">
      {isNarrow ? "narrow" : "wide"}
    </div>
  );
}

const resizeTo = (next: number) =>
  act(() => {
    width = next;
    notifyResize();
  });

describe("useIsNarrow", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          notifyResize = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
      () => width
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("answers from the element's width as soon as it is attached", () => {
    width = 400;
    render(<Probe />);
    expect(screen.getByTestId("probe")).toHaveTextContent("narrow");
  });

  it("does not switch back until the element is clearly wider than the limit", () => {
    width = 700;
    render(<Probe />);
    const probe = screen.getByTestId("probe");
    expect(probe).toHaveTextContent("wide");

    resizeTo(599);
    expect(probe).toHaveTextContent("narrow");
    // A scrollbar that goes away with the narrow layout adds about this much.
    resizeTo(614);
    expect(probe).toHaveTextContent("narrow");
    resizeTo(624);
    expect(probe).toHaveTextContent("wide");
  });

  it("keeps the last answer while the element has no width", () => {
    width = 400;
    render(<Probe />);
    resizeTo(0);
    expect(screen.getByTestId("probe")).toHaveTextContent("narrow");
  });
});
