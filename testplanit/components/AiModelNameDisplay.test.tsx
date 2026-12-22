import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AiModelNameDisplay } from "./AiModelNameDisplay";

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <span data-testid="provider-tooltip">{children}</span>
  ),
}));

describe("AiModelNameDisplay", () => {
  it("shows the name, and names the provider on its icon and in the tooltip", () => {
    render(<AiModelNameDisplay name="Team Claude" provider="AZURE_OPENAI" />);

    expect(screen.getByText("Team Claude")).toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAccessibleName(
      "admin.llm.add.azureOpenai"
    );
    expect(screen.getByTestId("provider-tooltip")).toHaveTextContent(
      "admin.llm.add.azureOpenai"
    );
  });

  it("falls back to the provider's own name for one it has no label for", () => {
    render(<AiModelNameDisplay name="Lab model" provider="SOME_NEW_ONE" />);

    expect(screen.getByRole("img")).toHaveAccessibleName("SOME NEW ONE");
  });

  it("shows only the name when the provider is unknown", () => {
    render(<AiModelNameDisplay name="Lab model" />);

    expect(screen.getByText("Lab model")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.queryByTestId("provider-tooltip")).not.toBeInTheDocument();
  });
});
