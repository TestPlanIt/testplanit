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

import { IssueLabelsDisplay } from "./IssueLabelsDisplay";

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
