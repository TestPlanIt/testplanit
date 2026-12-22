import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userHasAreaPermission: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: mocks.userHasAreaPermission,
}));

import { resolveCanCloseForWrite } from "./completionAccess";

const callerRows = vi.fn(async () => ({ findMany: mocks.findMany }));

const resolve = (
  model: string,
  operation: string,
  body: unknown,
  preSnapshot: { projectId?: unknown; isCompleted?: unknown } | null = null
) =>
  resolveCanCloseForWrite({
    model,
    operation,
    body,
    actorUserId: "u1",
    preSnapshot,
    callerRows,
  });

describe("resolveCanCloseForWrite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userHasAreaPermission.mockResolvedValue(true);
    mocks.findMany.mockResolvedValue([]);
  });

  it("answers for the project of a single run whose flag the update flips", async () => {
    const answers = await resolve(
      "testRuns",
      "update",
      { where: { id: 7 }, data: { isCompleted: true } },
      { projectId: 10, isCompleted: false }
    );

    expect([...answers]).toEqual([["TestRuns:10", true]]);
    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "u1",
      10,
      "TestRuns",
      "canClose"
    );
    expect(callerRows).not.toHaveBeenCalled();
  });

  it("answers for a milestone whose completed flag is written directly", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(false);
    const answers = await resolve(
      "milestones",
      "update",
      { where: { id: 3 }, data: { isCompleted: false, completedAt: null } },
      { projectId: 10, isCompleted: true }
    );

    expect([...answers]).toEqual([["Milestones:10", false]]);
    expect(mocks.userHasAreaPermission).toHaveBeenCalledWith(
      "u1",
      10,
      "Milestones",
      "canClose"
    );
  });

  it("carries a no as well", async () => {
    mocks.userHasAreaPermission.mockResolvedValue(false);
    const answers = await resolve(
      "sessions",
      "upsert",
      { where: { id: 7 }, update: { isCompleted: false }, create: {} },
      { projectId: 10, isCompleted: true }
    );

    expect([...answers]).toEqual([["Sessions:10", false]]);
  });

  it("asks nothing when the update writes the value the record already has", async () => {
    const answers = await resolve(
      "testRuns",
      "update",
      { where: { id: 7 }, data: { isCompleted: false, name: "x" } },
      { projectId: 10, isCompleted: false }
    );

    expect(answers.size).toBe(0);
    expect(mocks.userHasAreaPermission).not.toHaveBeenCalled();
  });

  it("finds the projects of a bulk update through the caller's own client", async () => {
    mocks.findMany.mockResolvedValue([{ projectId: 10 }, { projectId: 11 }]);
    mocks.userHasAreaPermission.mockImplementation(
      async (_user: string, projectId: number) => projectId === 10
    );
    const where = { milestoneId: 3 };

    const answers = await resolve("testRuns", "updateManyAndReturn", {
      where,
      data: { isCompleted: true },
    });

    expect(mocks.findMany).toHaveBeenCalledWith({
      where,
      select: { projectId: true },
      distinct: ["projectId"],
      take: 50,
    });
    expect([...answers]).toEqual([
      ["TestRuns:10", true],
      ["TestRuns:11", false],
    ]);
  });

  it("answers nothing when the caller's client rejects the filter", async () => {
    mocks.findMany.mockRejectedValue(new Error("invalid filter"));

    const answers = await resolve("testRuns", "updateMany", {
      where: { nope: 1 },
      data: { isCompleted: true },
    });

    expect(answers.size).toBe(0);
  });

  it("answers for the project of each record created already completed", async () => {
    const answers = await resolve("sessions", "createMany", {
      data: [
        { projectId: 10, isCompleted: true },
        { project: { connect: { id: 11 } }, isCompleted: true },
        { projectId: 12, isCompleted: false },
        { projectId: 13 },
      ],
    });

    expect([...answers.keys()]).toEqual(["Sessions:10", "Sessions:11"]);
  });

  it("covers both branches of an upsert", async () => {
    mocks.findMany.mockResolvedValue([{ projectId: 20 }]);

    const answers = await resolve("testRuns", "upsert", {
      where: { id: 7 },
      create: { projectId: 10, isCompleted: true },
      update: { isCompleted: true },
    });

    expect([...answers.keys()]).toEqual(["TestRuns:10", "TestRuns:20"]);
  });

  it.each([
    [
      "a write that does not mention the flag",
      "testRuns",
      "update",
      { where: { id: 7 }, data: { name: "x" } },
    ],
    [
      "a model that has no completion",
      "repositoryCases",
      "update",
      { where: { id: 7 }, data: { isCompleted: true } },
    ],
    ["a delete", "testRuns", "delete", null],
    [
      "a flag that is not a boolean",
      "testRuns",
      "update",
      { where: { id: 7 }, data: { isCompleted: "yes" } },
    ],
  ])("asks nothing for %s", async (_label, model, operation, body) => {
    const answers = await resolve(model, operation, body);

    expect(answers.size).toBe(0);
    expect(callerRows).not.toHaveBeenCalled();
    expect(mocks.userHasAreaPermission).not.toHaveBeenCalled();
  });
});
