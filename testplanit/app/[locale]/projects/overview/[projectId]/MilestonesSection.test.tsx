import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindMany = vi.fn();
vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    milestones: { useFindMany: (...args: any[]) => mockFindMany(...args) },
  }),
}));
vi.mock("~/zenstack/schema", () => ({ schema: {} }));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
}));

vi.mock("~/lib/navigation", () => ({
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));

const displayProps = vi.fn();
vi.mock("@/projects/milestones/[projectId]/MilestoneDisplay", () => ({
  default: (props: any) => {
    displayProps(props);
    return <div data-testid="milestone-display" />;
  },
}));

import MilestonesSection from "./MilestonesSection";

const milestones = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    name: `Milestone ${index + 1}`,
  }));

describe("MilestonesSection", () => {
  beforeEach(() => {
    mockFindMany.mockReset();
    displayProps.mockReset();
  });

  it("windows the list, so a project with thousands of milestones mounts only the cards in view", () => {
    mockFindMany.mockReturnValue({ data: milestones(3), isLoading: false });

    render(<MilestonesSection projectId={7} />);

    expect(screen.getByTestId("milestone-display")).toBeInTheDocument();
    expect(displayProps).toHaveBeenCalledWith(
      expect.objectContaining({ windowed: true, projectId: 7 })
    );
  });

  it("reads the active milestones once and counts them from that list", () => {
    mockFindMany.mockReturnValue({ data: milestones(3), isLoading: false });

    render(<MilestonesSection projectId={7} />);

    expect(mockFindMany).toHaveBeenCalledTimes(1);
    expect(mockFindMany.mock.calls[0][0].where).toEqual({
      AND: [{ projectId: 7 }, { isCompleted: false }, { isDeleted: false }],
    });
    expect(
      screen.getByText('projects.overview.seeAllMilestones {"count":3}')
    ).toBeInTheDocument();
  });

  it("links to the Milestones page when there is none", () => {
    mockFindMany.mockReturnValue({ data: [], isLoading: false });

    render(<MilestonesSection projectId={7} />);

    expect(screen.queryByTestId("milestone-display")).toBeNull();
    expect(screen.getByText("milestones.empty.active")).toBeInTheDocument();
  });
});
