import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockUpdateMilestone, mockFindMany } = vi.hoisted(() => ({
  mockUpdateMilestone: vi.fn(),
  mockFindMany: vi.fn(),
}));

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: () => ({
    milestones: {
      useUpdate: () => ({ mutateAsync: mockUpdateMilestone }),
      useFindMany: mockFindMany,
    },
  }),
}));

vi.mock("next-intl", () => ({
  // Echo the key tail plus any interpolation values so ICU-plural keys
  // (childrenWarning's {count}) can be asserted without a full formatter.
  useTranslations: () => (key: string, values?: Record<string, unknown>) => {
    const tail = key.split(".").pop() ?? key;
    return values ? `${tail}:${JSON.stringify(values)}` : tail;
  },
}));

import { DeleteMilestoneModal } from "./DeleteMilestoneModal";

const makeMilestone = (id: number, parentId: number | null = null) =>
  ({
    id,
    parentId,
    name: `Milestone ${id}`,
  }) as any;

describe("DeleteMilestoneModal — descendant warning", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateMilestone.mockResolvedValue({});
    mockFindMany.mockReturnValue({ data: undefined });
  });

  it("mentions the recursive delete with the full descendant count (children + grandchildren)", () => {
    const parent = makeMilestone(1);
    const milestones = [
      parent,
      makeMilestone(2, 1), // child
      makeMilestone(3, 2), // grandchild
      makeMilestone(4, null), // unrelated root
    ];

    render(
      <DeleteMilestoneModal
        milestone={parent}
        open={true}
        onOpenChange={() => {}}
        milestones={milestones}
      />
    );

    expect(screen.getByText(/childrenWarning:\{"count":2\}/)).toBeTruthy();
  });

  it("shows no descendant warning for a leaf milestone", () => {
    const leaf = makeMilestone(4);
    const milestones = [makeMilestone(1), makeMilestone(2, 1), leaf];

    render(
      <DeleteMilestoneModal
        milestone={leaf}
        open={true}
        onOpenChange={() => {}}
        milestones={milestones}
      />
    );

    expect(screen.queryByText(/childrenWarning/)).toBeNull();
  });

  it("counts and deletes the descendants that are on the other tab", async () => {
    const parent = { ...makeMilestone(1), projectId: 7 };
    // The caller's list: the open tab only.
    const openTab = [parent, makeMilestone(2, 1)];
    // The project's live milestones: a completed child and its own child too.
    mockFindMany.mockReturnValue({
      data: [
        { id: 1, parentId: null },
        { id: 2, parentId: 1 },
        { id: 5, parentId: 1 },
        { id: 6, parentId: 5 },
        { id: 9, parentId: null },
      ],
    });

    render(
      <DeleteMilestoneModal
        milestone={parent}
        open={true}
        onOpenChange={() => {}}
        milestones={openTab}
      />
    );

    expect(mockFindMany).toHaveBeenCalledWith(
      {
        where: { projectId: 7, isDeleted: false },
        select: { id: true, parentId: true },
      },
      { enabled: true }
    );
    expect(screen.getByText(/childrenWarning:\{"count":3\}/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "confirm" }));

    await waitFor(() =>
      expect(
        mockUpdateMilestone.mock.calls.map(([args]) => args.where.id).sort()
      ).toEqual([1, 2, 5, 6])
    );
  });
});
