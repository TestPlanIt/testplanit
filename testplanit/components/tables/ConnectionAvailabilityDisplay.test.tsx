import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: (namespace?: string) => (key: string) =>
    namespace ? `${namespace}.${key}` : key,
}));

vi.mock("@/components/tables/ProjectListDisplay", () => ({
  ProjectListDisplay: ({ projects }: { projects: { projectId: number }[] }) => (
    <span data-testid="project-list">
      {projects.map((project) => project.projectId).join(",")}
    </span>
  ),
}));

import {
  ConnectionAvailabilityDisplay,
  ConnectionAvailabilityHeader,
} from "./ConnectionAvailabilityDisplay";

describe("ConnectionAvailabilityDisplay", () => {
  it("says all projects for a connection that is not limited, whatever its list holds", () => {
    render(
      <ConnectionAvailabilityDisplay
        limitToProjects={false}
        grants={[{ projectId: 3 }]}
      />
    );

    expect(screen.getByTestId("connection-available-to-all")).toHaveTextContent(
      "admin.configurations.allProjects"
    );
    expect(screen.queryByTestId("project-list")).not.toBeInTheDocument();
  });

  it("lists the projects of a limited connection", () => {
    render(
      <ConnectionAvailabilityDisplay
        limitToProjects={true}
        grants={[{ projectId: 3 }, { projectId: 4 }]}
      />
    );

    expect(screen.getByTestId("project-list")).toHaveTextContent("3,4");
  });

  it("says none for a limited connection with no project on its list", () => {
    render(
      <ConnectionAvailabilityDisplay limitToProjects={true} grants={[]} />
    );

    expect(
      screen.getByTestId("connection-available-to-none")
    ).toHaveTextContent("common.access.none");
  });

  it("has its own heading", () => {
    render(<ConnectionAvailabilityHeader />);

    expect(
      screen.getByText("admin.connectionAccess.availableTo")
    ).toBeInTheDocument();
  });
});
