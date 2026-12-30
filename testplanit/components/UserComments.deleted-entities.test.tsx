import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), count: vi.fn() }));

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    comment: { useInfiniteFindMany: mocks.findMany, useCount: mocks.count },
  }),
}));
vi.mock("next-intl", () => ({
  useLocale: () => "en-US",
  useTranslations:
    (namespace?: string) => (key: string, values?: { total?: string }) =>
      [namespace, key, values?.total].filter(Boolean).join("."),
}));
vi.mock("~/lib/navigation", () => ({
  Link: ({ href, children }: any) => <a href={href}>{children}</a>,
}));
vi.mock("@tiptap/react", () => ({
  useEditor: () => null,
  EditorContent: () => null,
}));
vi.mock("~/lib/tiptap/mentionExtension", () => ({
  createMentionExtension: vi.fn(),
}));
vi.mock("@/components/tables/UserNameCell", () => ({
  UserNameCell: () => null,
}));
vi.mock("@/components/tables/Filter", () => ({ Filter: () => null }));
vi.mock("@/components/DynamicIcon", () => ({ default: () => null }));
vi.mock("~/hooks/useVirtualizedInfiniteList", () => ({
  useVirtualizedInfiniteList: ({ count }: { count: number }) => ({
    scrollRef: vi.fn(),
    sentinelRef: vi.fn(),
    measureElement: vi.fn(),
    totalSize: 100,
    virtualItems: Array.from({ length: count }, (_, index) => ({
      index,
      start: 0,
    })),
  }),
}));

import { UserComments } from "./UserComments";

const entities = [
  ["repositoryCase", "repositoryCaseId", "/projects/repository/7/3"],
  ["testRun", "testRunId", "/projects/runs/7/3"],
  ["session", "sessionId", "/projects/sessions/7/3"],
  ["milestone", "milestoneId", "/projects/milestones/7/3"],
] as const;

const show = (relation: string, idField: string, isDeleted: boolean) => {
  mocks.findMany.mockReturnValue({
    data: {
      pages: [
        [
          {
            id: "c1",
            content: {},
            createdAt: new Date(),
            isEdited: false,
            projectId: 7,
            project: { id: 7, name: "Shop" },
            creator: { id: "u1" },
            [idField]: 3,
            [relation]: { id: 3, name: "Checkout", isDeleted },
          },
        ],
      ],
    },
    hasNextPage: false,
    isFetchingNextPage: false,
    isLoading: false,
  });
  mocks.count.mockReturnValue({ data: 1 });
  render(
    <TooltipProvider>
      <UserComments userId="u1" />
    </TooltipProvider>
  );
};

describe.each(entities)("a comment on a %s", (relation, idField, href) => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("links to it while it is live", () => {
    show(relation, idField, false);

    const name = screen.getByText("Checkout");
    expect(name.closest("a")).toHaveAttribute("href", href);
    expect(name.closest(".line-through")).toBeNull();
  });

  it("stays listed and counted, crossed out and without a link, once it is deleted", () => {
    show(relation, idField, true);

    const name = screen.getByText("Checkout");
    expect(name.closest("a")).toBeNull();
    expect(name.closest(".line-through")).not.toBeNull();
    expect(
      screen.getByText("users.profile.myComments.showing.1")
    ).toBeInTheDocument();
  });
});
