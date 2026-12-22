import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ProjectDefaultAccessDisplay } from "./ProjectDefaultAccessDisplay";

vi.mock("next-intl", () => ({
  useTranslations: (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));

describe("ProjectDefaultAccessDisplay", () => {
  it("names the role every user gets", () => {
    render(
      <ProjectDefaultAccessDisplay
        accessType="SPECIFIC_ROLE"
        role={{ id: 7, name: "Tester" }}
      />
    );

    const cell = screen.getByTestId("project-default-access");
    expect(cell).toHaveAttribute("data-access", "SPECIFIC_ROLE");
    expect(cell).toHaveTextContent("Tester");
  });

  it("says a closed project gives no access", () => {
    render(<ProjectDefaultAccessDisplay accessType="NO_ACCESS" />);

    const cell = screen.getByTestId("project-default-access");
    expect(cell).toHaveAttribute("data-access", "NO_ACCESS");
    expect(cell).toHaveTextContent("common.labels.access.noAccess");
  });

  it("says an open project uses each user's global role", () => {
    render(<ProjectDefaultAccessDisplay accessType="GLOBAL_ROLE" />);

    const cell = screen.getByTestId("project-default-access");
    expect(cell).toHaveAttribute("data-access", "GLOBAL_ROLE");
    expect(cell).toHaveTextContent("common.labels.access.usersGlobalRole");
  });

  it("falls back to the global role when a specific role is missing", () => {
    render(
      <ProjectDefaultAccessDisplay accessType="SPECIFIC_ROLE" role={null} />
    );

    expect(screen.getByTestId("project-default-access")).toHaveAttribute(
      "data-access",
      "GLOBAL_ROLE"
    );
  });
});
