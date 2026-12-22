import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en-US",
}));

vi.mock("@/components/ui/async-combobox", () => ({
  AsyncCombobox: ({
    renderTrigger,
  }: {
    renderTrigger: () => React.ReactNode;
  }) => renderTrigger(),
}));

import {
  IssueLabelColorsContext,
  IssueLabelsDisplay,
} from "./IssueLabelsDisplay";

describe("IssueLabelsDisplay", () => {
  it("renders nothing for an issue without labels", () => {
    const { container } = render(<IssueLabelsDisplay labels={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("shows every label when they are few", () => {
    render(<IssueLabelsDisplay labels={["bug", "backend", "P1"]} />);

    expect(screen.getByText("bug")).toBeInTheDocument();
    expect(screen.getByText("backend")).toBeInTheDocument();
    expect(screen.getByText("P1")).toBeInTheDocument();
    expect(screen.queryByTestId("issue-labels-more")).not.toBeInTheDocument();
  });

  it("draws a label in the colour its tracker gives it", () => {
    render(
      <IssueLabelsDisplay
        labels={["bug", "P1"]}
        colors={{ P1: "#ff0000", gone: "#00ff00" }}
      />
    );

    expect(screen.getByText("P1").closest("[title]")).toHaveStyle({
      borderColor: "rgb(255, 0, 0)",
    });
    expect(
      (screen.getByText("bug").closest("[title]") as HTMLElement).style
        .borderColor
    ).toBe("");
  });

  it("falls back to the list's colour for a label the issue stores none for", () => {
    render(
      <IssueLabelColorsContext.Provider
        value={{ bug: "#0000ff", P1: "#00ff00" }}
      >
        <IssueLabelsDisplay labels={["bug", "P1"]} colors={{ P1: "#ff0000" }} />
      </IssueLabelColorsContext.Provider>
    );

    expect(screen.getByText("bug").closest("[title]")).toHaveStyle({
      borderColor: "rgb(0, 0, 255)",
    });
    expect(screen.getByText("P1").closest("[title]")).toHaveStyle({
      borderColor: "rgb(255, 0, 0)",
    });
  });

  it("puts the labels past the third behind a count", () => {
    render(
      <IssueLabelsDisplay
        labels={["bug", "backend", "P1", "mobile", "regression"]}
      />
    );

    expect(screen.getByText("P1")).toBeInTheDocument();
    expect(screen.queryByText("mobile")).not.toBeInTheDocument();
    expect(screen.getByTestId("issue-labels-more")).toHaveTextContent("+2");
  });
});
