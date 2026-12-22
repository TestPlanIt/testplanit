import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: (ns?: string) => (key: string) =>
    `${ns ? `${ns}.` : ""}${key}`,
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: any) => <>{children}</>,
  TooltipTrigger: ({ children }: any) => <>{children}</>,
  TooltipContent: ({ children }: any) => (
    <span data-testid="tooltip">{children}</span>
  ),
}));

import { PromptConfigNameDisplay } from "./PromptConfigNameDisplay";

describe("PromptConfigNameDisplay", () => {
  it("shows the name behind the prompt configuration icon", () => {
    render(<PromptConfigNameDisplay name="API & Microservices" />);

    const display = screen.getByTestId("prompt-config-name");
    expect(display).toHaveTextContent("API & Microservices");
    const icon = display.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("class")).toContain("lucide-message-square-code");
    // The icon comes first.
    expect(display.firstElementChild).toBe(icon);
  });

  it("takes extra classes for the wrapper and the icon", () => {
    render(
      <PromptConfigNameDisplay
        name="Default"
        className="font-medium"
        iconClassName="text-muted-foreground"
      />
    );

    const display = screen.getByTestId("prompt-config-name");
    expect(display.className).toContain("font-medium");
    expect(display.querySelector("svg")?.getAttribute("class")).toContain(
      "text-muted-foreground"
    );
  });

  it("marks the system default with a star that says so, after the name", () => {
    render(<PromptConfigNameDisplay name="Default" isDefault />);

    const display = screen.getByTestId("prompt-config-name");
    const badge = screen.getByTestId("prompt-config-default-badge");
    expect(display).toContainElement(badge);
    expect(badge.querySelector("svg")?.getAttribute("class")).toContain(
      "lucide-star"
    );
    expect(screen.getByTestId("tooltip")).toHaveTextContent(
      "common.defaultOption"
    );
    // Icon, name, then the star.
    expect(display.lastElementChild?.textContent).toBe("common.defaultOption");
  });

  it("shows no star on any other configuration", () => {
    render(<PromptConfigNameDisplay name="API & Microservices" />);

    expect(screen.queryByTestId("prompt-config-default-badge")).toBeNull();
  });
});
