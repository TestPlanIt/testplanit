import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A write that changes what the cached project scopes are computed from drops
 * them, so a revoked permission stops applying on the next request instead of
 * when the cache entry expires.
 */

const mocks = vi.hoisted(() => ({
  invalidateAllAccessibleProjectIds: vi.fn(),
}));

vi.mock("~/lib/authContext", () => ({
  invalidateAllAccessibleProjectIds: mocks.invalidateAllAccessibleProjectIds,
}));

import { aclCachePlugin } from "./aclCachePlugin";

const hooks = (aclCachePlugin as any).onEntityMutation.$all;

const project = (over: Record<string, unknown> = {}) => ({
  id: 1,
  name: "Apollo",
  defaultAccessType: "GLOBAL_ROLE",
  defaultRoleId: null,
  createdBy: "u1",
  isDeleted: false,
  ...over,
});

beforeEach(() => {
  mocks.invalidateAllAccessibleProjectIds
    .mockReset()
    .mockResolvedValue(undefined);
});

describe("aclCachePlugin", () => {
  it("runs after the transaction commits", () => {
    expect(hooks.runAfterMutationWithinTransaction).toBe(false);
  });

  it.each([
    "ProjectAssignment",
    "UserProjectPermission",
    "GroupProjectPermission",
    "GroupAssignment",
    "RolePermission",
  ])("drops the cached scopes on any write to %s", async (model) => {
    for (const action of ["create", "update", "delete"]) {
      await hooks.afterEntityMutation({
        model,
        action,
        loadAfterMutationEntities: async () => [],
        beforeMutationEntities: undefined,
      });
    }
    expect(mocks.invalidateAllAccessibleProjectIds).toHaveBeenCalledTimes(3);
  });

  it("loads the before image of an updated project or role, nothing else", async () => {
    const loadBeforeMutationEntities = vi.fn();
    await hooks.beforeEntityMutation({
      model: "Projects",
      action: "update",
      loadBeforeMutationEntities,
    });
    await hooks.beforeEntityMutation({
      model: "Roles",
      action: "update",
      loadBeforeMutationEntities,
    });
    expect(loadBeforeMutationEntities).toHaveBeenCalledTimes(2);

    await hooks.beforeEntityMutation({
      model: "Projects",
      action: "create",
      loadBeforeMutationEntities,
    });
    await hooks.beforeEntityMutation({
      model: "RepositoryCases",
      action: "update",
      loadBeforeMutationEntities,
    });
    expect(loadBeforeMutationEntities).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["defaultAccessType", "NO_ACCESS"],
    ["defaultRoleId", 4],
    ["createdBy", "u2"],
    ["isDeleted", true],
  ])("drops them when a project's %s changes", async (field, value) => {
    await hooks.afterEntityMutation({
      model: "Projects",
      action: "update",
      loadAfterMutationEntities: async () => [project({ [field]: value })],
      beforeMutationEntities: [project()],
    });
    expect(mocks.invalidateAllAccessibleProjectIds).toHaveBeenCalledTimes(1);
  });

  it("keeps them when a project update touches nothing they depend on", async () => {
    await hooks.afterEntityMutation({
      model: "Projects",
      action: "update",
      loadAfterMutationEntities: async () => [project({ name: "Renamed" })],
      beforeMutationEntities: [project()],
    });
    expect(mocks.invalidateAllAccessibleProjectIds).not.toHaveBeenCalled();
  });

  it("drops them when a project update cannot be compared", async () => {
    await hooks.afterEntityMutation({
      model: "Projects",
      action: "update",
      loadAfterMutationEntities: async () => [project()],
      beforeMutationEntities: undefined,
    });
    expect(mocks.invalidateAllAccessibleProjectIds).toHaveBeenCalledTimes(1);
  });

  it("drops them when a project is created or deleted", async () => {
    for (const action of ["create", "delete"]) {
      await hooks.afterEntityMutation({
        model: "Projects",
        action,
        loadAfterMutationEntities: async () => [project()],
        beforeMutationEntities: undefined,
      });
    }
    expect(mocks.invalidateAllAccessibleProjectIds).toHaveBeenCalledTimes(2);
  });

  it("drops them when a role is soft-deleted, not when it is renamed", async () => {
    const role = { id: 3, name: "Manager", isDeleted: false };
    await hooks.afterEntityMutation({
      model: "Roles",
      action: "update",
      loadAfterMutationEntities: async () => [{ ...role, name: "Lead" }],
      beforeMutationEntities: [role],
    });
    expect(mocks.invalidateAllAccessibleProjectIds).not.toHaveBeenCalled();

    await hooks.afterEntityMutation({
      model: "Roles",
      action: "update",
      loadAfterMutationEntities: async () => [{ ...role, isDeleted: true }],
      beforeMutationEntities: [role],
    });
    expect(mocks.invalidateAllAccessibleProjectIds).toHaveBeenCalledTimes(1);
  });

  it("leaves unrelated models alone", async () => {
    const loadAfterMutationEntities = vi.fn();
    await hooks.afterEntityMutation({
      model: "RepositoryCases",
      action: "update",
      loadAfterMutationEntities,
      beforeMutationEntities: undefined,
    });
    expect(loadAfterMutationEntities).not.toHaveBeenCalled();
    expect(mocks.invalidateAllAccessibleProjectIds).not.toHaveBeenCalled();
  });

  it("shares one follow-up drop among writes that land while a drop is running", async () => {
    const release: Array<() => void> = [];
    mocks.invalidateAllAccessibleProjectIds.mockImplementation(
      () => new Promise<void>((resolve) => release.push(resolve))
    );
    const write = () =>
      hooks.afterEntityMutation({
        model: "ProjectAssignment",
        action: "create",
        loadAfterMutationEntities: async () => [],
        beforeMutationEntities: undefined,
      });
    const settled: number[] = [];
    const writes = [write(), write(), write(), write()].map((p, i) =>
      p.then(() => settled.push(i))
    );

    // The first write's drop is running; the other three wait for one more.
    await vi.waitFor(() => expect(release).toHaveLength(1));
    release[0]();
    await vi.waitFor(() => expect(release).toHaveLength(2));
    // Nobody but the first has been told the cache is clear yet.
    expect(settled).toEqual([0]);
    release[1]();
    await Promise.all(writes);

    expect(mocks.invalidateAllAccessibleProjectIds).toHaveBeenCalledTimes(2);
    expect(settled.sort()).toEqual([0, 1, 2, 3]);
  });

  it("does not fail the write when the cache cannot be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.invalidateAllAccessibleProjectIds.mockRejectedValue(
      new Error("valkey down")
    );
    await expect(
      hooks.afterEntityMutation({
        model: "UserProjectPermission",
        action: "delete",
        loadAfterMutationEntities: async () => [],
        beforeMutationEntities: undefined,
      })
    ).resolves.toBeUndefined();
  });
});
