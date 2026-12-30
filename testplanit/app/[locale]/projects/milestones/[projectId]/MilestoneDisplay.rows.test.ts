import { describe, expect, it, vi } from "vitest";

vi.mock("@zenstackhq/tanstack-query/react", () => ({
  useClientQueries: vi.fn(),
}));
vi.mock("~/zenstack/schema", () => ({ schema: {} }));
vi.mock("next-auth/react", () => ({ useSession: vi.fn() }));
vi.mock("next-themes", () => ({ useTheme: vi.fn() }));
vi.mock("~/lib/navigation", () => ({ useRouter: vi.fn() }));
vi.mock("../CompleteMilestoneDialog", () => ({
  CompleteMilestoneDialog: () => null,
}));
vi.mock("./DeleteMilestoneModal", () => ({
  DeleteMilestoneModal: () => null,
}));
vi.mock("./MilestoneItemCard", () => ({ default: () => null }));

import type { MilestonesWithTypes } from "~/utils/milestoneUtils";
import { buildMilestoneRows } from "./MilestoneDisplay";

const milestone = (
  id: number,
  overrides: Partial<MilestonesWithTypes> = {}
): MilestonesWithTypes =>
  ({
    id,
    name: `Milestone ${id}`,
    parentId: null,
    isCompleted: false,
    isStarted: false,
    startedAt: null,
    completedAt: null,
    children: [],
    ...overrides,
  }) as unknown as MilestonesWithTypes;

const shape = (rows: ReturnType<typeof buildMilestoneRows>) =>
  rows.map((row) => [row.milestone.id, row.level, !!row.startsCompleted]);

describe("buildMilestoneRows", () => {
  it("lists open milestones depth-first, each child under its parent", () => {
    const rows = buildMilestoneRows([
      milestone(1),
      milestone(2),
      milestone(3, { parentId: 1 }),
      milestone(4, { parentId: 3 }),
      milestone(5, { parentId: 1 }),
    ]);

    expect(shape(rows)).toEqual([
      [1, 0, false],
      [3, 1, false],
      [4, 2, false],
      [5, 1, false],
      [2, 0, false],
    ]);
  });

  it("lists an open milestone whose parent is not in the list at the top level, with its children", () => {
    const rows = buildMilestoneRows([
      milestone(1),
      milestone(2, { parentId: 99 }),
      milestone(3, { parentId: 2 }),
    ]);

    expect(shape(rows)).toEqual([
      [1, 0, false],
      [2, 0, false],
      [3, 1, false],
    ]);
  });

  it("lists the open children of a completed milestone at the top level", () => {
    const rows = buildMilestoneRows([
      milestone(1, { isCompleted: true }),
      milestone(2, { parentId: 1 }),
    ]);

    expect(shape(rows)).toEqual([
      [2, 0, false],
      [1, undefined, true],
    ]);
  });

  it("lists a completed milestone whose parent is not in the list", () => {
    const rows = buildMilestoneRows([
      milestone(1, { isCompleted: true, parentId: 99 }),
    ]);

    expect(shape(rows)).toEqual([[1, undefined, false]]);
  });

  it("lists completed milestones flat after the open ones and sets the first apart", () => {
    const rows = buildMilestoneRows([
      milestone(1, { isCompleted: true, parentId: 3 }),
      milestone(2, { isCompleted: true }),
      milestone(3),
    ]);

    expect(shape(rows)).toEqual([
      [3, 0, false],
      [1, undefined, true],
      [2, undefined, false],
    ]);
  });

  it("does not set the first completed milestone apart when nothing is open", () => {
    const rows = buildMilestoneRows([
      milestone(1, { isCompleted: true }),
      milestone(2, { isCompleted: true }),
    ]);

    expect(rows.every((row) => !row.startsCompleted)).toBe(true);
  });

  it("does not reorder the list it is given", () => {
    const input = [milestone(2), milestone(1, { isStarted: true })];
    const before = input.map((m) => m.id);

    buildMilestoneRows(input);

    expect(input.map((m) => m.id)).toEqual(before);
  });

  it("handles a list of ten thousand in one pass", () => {
    const input = Array.from({ length: 10000 }, (_, index) =>
      milestone(index + 1, { parentId: index === 0 ? null : index })
    ).slice(0, 2000);
    const wide = Array.from({ length: 8000 }, (_, index) =>
      milestone(10001 + index)
    );

    const rows = buildMilestoneRows([...input, ...wide]);

    expect(rows).toHaveLength(10000);
    expect(rows[1999].level).toBe(1999);
  });
});
