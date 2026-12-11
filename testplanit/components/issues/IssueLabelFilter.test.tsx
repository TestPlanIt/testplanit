import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => (key: string) => {
    const fullKey = namespace ? `${namespace}.${key}` : key;
    const map: Record<string, string> = {
      "common.fields.labels": "Labels",
      "common.filters.allLabels": "All Labels",
      "common.filters.labelMatch": "How the selected labels match",
      "common.filters.labelsAllOf": "All of",
      "common.filters.labelsAnyOf": "Any of",
    };
    return map[fullKey] ?? key.split(".").pop() ?? key;
  },
  useLocale: () => "en-US",
}));

// The real select needs layout the test DOM lacks; a native one stands in.
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: any) => (
    <select
      data-testid="match-select"
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectItem: ({ value, children }: any) => (
    <option value={value}>{children}</option>
  ),
}));

import { IssueLabelFilter } from "./IssueLabelFilter";

class MockIntersectionObserver {
  constructor(_callback: IntersectionObserverCallback) {}
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

const baseProps = {
  labels: ["backend", "bug", "mobile"],
  selected: [] as string[],
  onChange: vi.fn(),
  match: "all" as const,
  onMatchChange: vi.fn(),
};

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("IssueLabelFilter", () => {
  it("renders nothing when there is no label to offer", () => {
    const { container } = render(
      <IssueLabelFilter {...baseProps} labels={[]} />
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("adds a picked label to the selection", async () => {
    const onChange = vi.fn();
    render(
      <IssueLabelFilter {...baseProps} selected={["bug"]} onChange={onChange} />
    );

    fireEvent.click(screen.getByLabelText("Labels"));
    await waitFor(() => {
      expect(screen.getByText("backend")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText("backend"));

    expect(onChange).toHaveBeenCalledWith(["bug", "backend"]);
  });

  it("draws a label in the tracker's colour, in the list and when selected", async () => {
    render(
      <IssueLabelFilter
        {...baseProps}
        selected={["bug"]}
        colors={{ bug: "#d9534f", backend: "#428bca" }}
      />
    );

    // The selected chip.
    expect(
      screen
        .getAllByTitle("bug")
        .some((element) => element.style.borderColor !== "")
    ).toBe(true);

    // The options: coloured where the tracker gives a colour, plain otherwise.
    fireEvent.click(screen.getByLabelText("Labels"));
    const option = await screen.findByRole("option", { name: /backend/ });
    const badge = option.querySelector<HTMLElement>(
      '[data-testid="tracker-label"]'
    );
    expect(badge?.style.borderColor).not.toBe("");
    const plain = (
      await screen.findByRole("option", { name: /mobile/ })
    ).querySelector<HTMLElement>('[data-testid="tracker-label"]');
    expect(plain?.style.borderColor).toBe("");
  });

  it("offers no match choice until a label is selected", () => {
    const { rerender } = render(<IssueLabelFilter {...baseProps} />);
    expect(screen.queryByTestId("match-select")).not.toBeInTheDocument();

    rerender(<IssueLabelFilter {...baseProps} selected={["bug"]} />);
    expect(screen.getByTestId("match-select")).toHaveValue("all");
    expect(screen.getByRole("option", { name: "All of" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Any of" })).toBeInTheDocument();
  });

  it("reports a switch to any of, and back to all of", () => {
    const onMatchChange = vi.fn();
    const { rerender } = render(
      <IssueLabelFilter
        {...baseProps}
        selected={["bug", "backend"]}
        onMatchChange={onMatchChange}
      />
    );

    fireEvent.change(screen.getByTestId("match-select"), {
      target: { value: "any" },
    });
    expect(onMatchChange).toHaveBeenLastCalledWith("any");

    rerender(
      <IssueLabelFilter
        {...baseProps}
        selected={["bug", "backend"]}
        match="any"
        onMatchChange={onMatchChange}
      />
    );
    expect(screen.getByTestId("match-select")).toHaveValue("any");
    fireEvent.change(screen.getByTestId("match-select"), {
      target: { value: "all" },
    });
    expect(onMatchChange).toHaveBeenLastCalledWith("all");
  });

  it("names its controls after the section it sits in", () => {
    render(
      <IssueLabelFilter
        {...baseProps}
        selected={["bug", "backend"]}
        testIdPrefix="found-in-testing"
      />
    );

    expect(
      screen.getByTestId("found-in-testing-label-filter")
    ).toBeInTheDocument();
    expect(screen.getByTestId("match-select")).toBeInTheDocument();
  });
});
