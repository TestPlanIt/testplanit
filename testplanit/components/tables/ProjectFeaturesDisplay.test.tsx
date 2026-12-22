import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  ProjectFeaturesDisplay,
  type ProjectFeatureFlags,
} from "./ProjectFeaturesDisplay";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
  TooltipContent: () => null,
}));

const ALL_OFF: ProjectFeatureFlags = {
  requirementsEnabled: false,
  reviewWorkflowEnabled: false,
  failureTriageEnabled: false,
  riskScoringEnabled: false,
  quickScriptEnabled: false,
  impactEnabled: false,
};

describe("ProjectFeaturesDisplay", () => {
  it("shows one named icon per feature that is on, and none for the rest", () => {
    render(
      <ProjectFeaturesDisplay
        project={{
          ...ALL_OFF,
          requirementsEnabled: true,
          failureTriageEnabled: true,
          impactEnabled: true,
        }}
      />
    );

    expect(
      screen.getAllByRole("img").map((icon) => icon.getAttribute("aria-label"))
    ).toEqual([
      "common.fields.requirements",
      "common.pageTitles.triage",
      "common.pageTitles.impact",
    ]);
    expect(
      screen.queryByTestId("project-feature-riskScoringEnabled")
    ).toBeNull();
  });

  it("names every feature it knows when all are on", () => {
    render(
      <ProjectFeaturesDisplay
        project={{
          requirementsEnabled: true,
          reviewWorkflowEnabled: true,
          failureTriageEnabled: true,
          riskScoringEnabled: true,
          quickScriptEnabled: true,
          impactEnabled: true,
        }}
      />
    );

    expect(screen.getAllByRole("img")).toHaveLength(6);
  });

  it("says None when nothing is on", () => {
    render(<ProjectFeaturesDisplay project={ALL_OFF} />);

    expect(screen.getByTestId("project-features")).toHaveTextContent(
      "common.access.none"
    );
    expect(screen.queryByRole("img")).toBeNull();
  });
});
