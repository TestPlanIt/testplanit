import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useLocale: () => "en-US",
  useTranslations: () => (key: string) => key,
}));
vi.mock("~/lib/navigation", () => ({
  Link: ({ href, children }: any) => <a href={href}>{children}</a>,
}));
vi.mock("@/components/DynamicIcon", () => ({
  default: () => <span data-testid="type-icon" />,
}));

import { MilestoneIconAndName } from "./MilestoneIconAndName";
import { MilestoneNameDisplay } from "./MilestoneNameDisplay";
import { SessionNameDisplay } from "./SessionNameDisplay";

const displays = [
  [
    "MilestoneIconAndName",
    (isDeleted: boolean) => (
      <MilestoneIconAndName
        milestone={{
          id: 3,
          name: "Checkout",
          milestoneType: { icon: null },
          isDeleted,
        }}
        projectId={7}
      />
    ),
  ],
  [
    "MilestoneNameDisplay",
    (isDeleted: boolean) => (
      <MilestoneNameDisplay
        milestone={{ id: 3, name: "Checkout", isDeleted }}
      />
    ),
  ],
  [
    "SessionNameDisplay",
    (isDeleted: boolean) => (
      <SessionNameDisplay session={{ id: 3, name: "Checkout", isDeleted }} />
    ),
  ],
] as const;

describe.each(displays)("%s", (_name, display) => {
  it("is plain while the entity is live", () => {
    const { container } = render(display(false));

    expect(screen.getByText("Checkout").closest(".line-through")).toBeNull();
    expect(container.querySelector(".lucide-trash")).toBeNull();
  });

  it("is struck through with a trash icon once it is deleted", () => {
    const { container } = render(display(true));

    expect(
      screen.getByText("Checkout").closest(".line-through")
    ).not.toBeNull();
    expect(container.querySelector(".lucide-trash")).not.toBeNull();
    expect(screen.queryByTestId("type-icon")).toBeNull();
  });
});

describe("MilestoneIconAndName", () => {
  it("links to a live milestone and not to a deleted one", () => {
    const { rerender } = render(displays[0][1](false));
    expect(screen.getByText("Checkout").closest("a")).toHaveAttribute(
      "href",
      "/projects/milestones/7/3"
    );

    rerender(displays[0][1](true));
    expect(screen.getByText("Checkout").closest("a")).toBeNull();
  });
});
