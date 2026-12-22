import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { IssueTrackerNameDisplay } from "./IssueTrackerNameDisplay";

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
    <span data-testid="type-tooltip">{children}</span>
  ),
}));
vi.mock("@/components/admin/integrations/integration-icon", () => ({
  IntegrationIcon: ({
    provider,
    platform,
  }: {
    provider: string;
    platform?: string;
  }) => (
    <span data-testid="tracker-icon">
      {provider}/{platform ?? "-"}
    </span>
  ),
}));

describe("IssueTrackerNameDisplay", () => {
  it("shows the name with the tracker's type on its icon and in the tooltip", () => {
    render(
      <IssueTrackerNameDisplay
        name="Team Board"
        provider={"AZURE_DEVOPS" as never}
      />
    );

    expect(screen.getByText("Team Board")).toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAccessibleName(
      "admin.integrations.add.azureDevops.name"
    );
    expect(screen.getByTestId("type-tooltip")).toHaveTextContent(
      "admin.integrations.add.azureDevops.name"
    );
    expect(screen.getByTestId("tracker-icon")).toHaveTextContent(
      "AZURE_DEVOPS/-"
    );
  });

  it("names the platform of a Gitea-family tracker and uses its icon", () => {
    render(
      <IssueTrackerNameDisplay
        name="Forge"
        provider={"GITEA" as never}
        settings={{ platform: "forgejo" }}
      />
    );

    expect(screen.getByRole("img")).toHaveAccessibleName("Forgejo");
    expect(screen.getByTestId("tracker-icon")).toHaveTextContent(
      "GITEA/forgejo"
    );
  });

  it("uses the family name for a Gitea tracker with no platform recorded", () => {
    render(<IssueTrackerNameDisplay name="Git" provider={"GITEA" as never} />);

    expect(screen.getByRole("img")).toHaveAccessibleName(
      "admin.integrations.add.gitea.name"
    );
  });
});
