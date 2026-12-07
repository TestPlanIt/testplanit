import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  syncRepositoryCaseToElasticsearch: vi.fn(),
  deleteRepositoryCase: vi.fn(),
  syncTestRunToElasticsearch: vi.fn(),
  deleteTestRunFromIndex: vi.fn(),
  syncSessionToElasticsearch: vi.fn(),
  deleteSessionFromIndex: vi.fn(),
  syncIssueToElasticsearch: vi.fn(),
  deleteIssueFromIndex: vi.fn(),
  syncSharedStepToElasticsearch: vi.fn(),
  deleteSharedStep: vi.fn(),
  syncMilestoneToElasticsearch: vi.fn(),
  deleteMilestoneFromIndex: vi.fn(),
  syncProjectToElasticsearch: vi.fn(),
  deleteProjectFromIndex: vi.fn(),
}));

vi.mock("~/services/repositoryCaseSync", () => ({
  syncRepositoryCaseToElasticsearch: mocks.syncRepositoryCaseToElasticsearch,
}));
vi.mock("~/services/elasticsearchIndexing", () => ({
  deleteRepositoryCase: mocks.deleteRepositoryCase,
}));
vi.mock("~/services/testRunSearch", () => ({
  syncTestRunToElasticsearch: mocks.syncTestRunToElasticsearch,
  deleteTestRunFromIndex: mocks.deleteTestRunFromIndex,
}));
vi.mock("~/services/sessionSearch", () => ({
  syncSessionToElasticsearch: mocks.syncSessionToElasticsearch,
  deleteSessionFromIndex: mocks.deleteSessionFromIndex,
}));
vi.mock("~/services/issueSearch", () => ({
  syncIssueToElasticsearch: mocks.syncIssueToElasticsearch,
  deleteIssueFromIndex: mocks.deleteIssueFromIndex,
}));
vi.mock("~/services/sharedStepSearch", () => ({
  syncSharedStepToElasticsearch: mocks.syncSharedStepToElasticsearch,
  deleteSharedStep: mocks.deleteSharedStep,
}));
vi.mock("~/services/milestoneSearch", () => ({
  syncMilestoneToElasticsearch: mocks.syncMilestoneToElasticsearch,
  deleteMilestoneFromIndex: mocks.deleteMilestoneFromIndex,
}));
vi.mock("~/services/projectSearch", () => ({
  syncProjectToElasticsearch: mocks.syncProjectToElasticsearch,
  deleteProjectFromIndex: mocks.deleteProjectFromIndex,
}));

import { esSyncPlugin } from "./esSyncPlugin";

const hooks = (esSyncPlugin as any).onEntityMutation.$all;

// The hook fires the syncs without awaiting them (each behind a dynamic
// import), so settle on the call count rather than a fixed number of ticks.
const settled = (count: number, mock = mocks.syncIssueToElasticsearch) =>
  vi.waitFor(() => expect(mock).toHaveBeenCalledTimes(count));

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockReset().mockResolvedValue(true);
  }
  delete process.env.INSTANCE_TENANT_ID;
});

afterEach(() => {
  delete process.env.INSTANCE_TENANT_ID;
});

/**
 * The issue document indexes every project an issue is visible in, so the
 * join rows that grant that visibility re-index the issue they point at.
 */
describe("esSyncPlugin — issue link rows", () => {
  it.each(["IssueProjectMembership", "RepositoryCaseIssue", "MilestoneIssue"])(
    "re-indexes the issue when a %s row is written",
    async (model) => {
      await hooks.afterEntityMutation({
        model,
        action: "create",
        loadAfterMutationEntities: async () => [
          { issueId: 7, projectId: 2 },
          { issueId: 7, projectId: 3 },
          { issueId: 8, projectId: 2 },
        ],
        beforeMutationEntities: undefined,
      });
      await settled(2);

      expect(mocks.syncIssueToElasticsearch.mock.calls).toEqual([
        [7, undefined, undefined],
        [8, undefined, undefined],
      ]);
      expect(mocks.deleteIssueFromIndex).not.toHaveBeenCalled();
    }
  );

  it("loads the before image of a deleted link so the issue can be re-indexed", async () => {
    const loadBeforeMutationEntities = vi.fn();
    await hooks.beforeEntityMutation({
      model: "IssueProjectMembership",
      action: "delete",
      loadBeforeMutationEntities,
    });
    expect(loadBeforeMutationEntities).toHaveBeenCalledTimes(1);

    await hooks.afterEntityMutation({
      model: "IssueProjectMembership",
      action: "delete",
      loadAfterMutationEntities: async () => {
        throw new Error("deleted rows have no after image");
      },
      beforeMutationEntities: [{ issueId: 9, projectId: 2 }],
    });
    await settled(1);

    // The issue row itself still exists: it is re-indexed, not dropped.
    expect(mocks.syncIssueToElasticsearch).toHaveBeenCalledWith(
      9,
      undefined,
      undefined
    );
    expect(mocks.deleteIssueFromIndex).not.toHaveBeenCalled();
  });

  it("leaves unrelated models alone", async () => {
    const loadAfterMutationEntities = vi.fn();
    await hooks.afterEntityMutation({
      model: "RequirementIssueReference",
      action: "create",
      loadAfterMutationEntities,
      beforeMutationEntities: undefined,
    });
    expect(loadAfterMutationEntities).not.toHaveBeenCalled();
    expect(mocks.syncIssueToElasticsearch).not.toHaveBeenCalled();
  });
});

/**
 * Every write and hard delete names the tenant this instance is pinned to, so
 * the document lands in (or leaves) that tenant's index, never the unprefixed
 * one.
 */
describe("esSyncPlugin — tenant id", () => {
  const INDEXED = [
    {
      model: "RepositoryCases",
      sync: mocks.syncRepositoryCaseToElasticsearch,
      remove: mocks.deleteRepositoryCase,
    },
    {
      model: "TestRuns",
      sync: mocks.syncTestRunToElasticsearch,
      remove: mocks.deleteTestRunFromIndex,
    },
    {
      model: "Sessions",
      sync: mocks.syncSessionToElasticsearch,
      remove: mocks.deleteSessionFromIndex,
    },
    {
      model: "SharedStepGroup",
      sync: mocks.syncSharedStepToElasticsearch,
      remove: mocks.deleteSharedStep,
    },
    {
      model: "Milestones",
      sync: mocks.syncMilestoneToElasticsearch,
      remove: mocks.deleteMilestoneFromIndex,
    },
    {
      model: "Projects",
      sync: mocks.syncProjectToElasticsearch,
      remove: mocks.deleteProjectFromIndex,
    },
  ];

  it.each(INDEXED)(
    "indexes a written $model row under the instance's tenant",
    async ({ model, sync, remove }) => {
      process.env.INSTANCE_TENANT_ID = "acme";

      for (const action of ["create", "update"]) {
        await hooks.afterEntityMutation({
          model,
          action,
          loadAfterMutationEntities: async () => [{ id: 5 }],
          beforeMutationEntities: undefined,
        });
      }
      await settled(2, sync);

      expect(sync.mock.calls).toEqual([
        [5, "acme"],
        [5, "acme"],
      ]);
      expect(remove).not.toHaveBeenCalled();
    }
  );

  it.each(INDEXED)(
    "drops a hard-deleted $model row from the instance's tenant",
    async ({ model, sync, remove }) => {
      process.env.INSTANCE_TENANT_ID = "acme";

      await hooks.afterEntityMutation({
        model,
        action: "delete",
        loadAfterMutationEntities: async () => [],
        beforeMutationEntities: [{ id: 5 }],
      });
      await settled(1, remove);

      expect(remove).toHaveBeenCalledWith(5, "acme");
      expect(sync).not.toHaveBeenCalled();
    }
  );

  it("names the tenant for issues, whose indexer takes it third", async () => {
    process.env.INSTANCE_TENANT_ID = "acme";

    await hooks.afterEntityMutation({
      model: "Issue",
      action: "update",
      loadAfterMutationEntities: async () => [{ id: 5 }],
      beforeMutationEntities: undefined,
    });
    await hooks.afterEntityMutation({
      model: "Issue",
      action: "delete",
      loadAfterMutationEntities: async () => [],
      beforeMutationEntities: [{ id: 6 }],
    });
    await settled(1);
    await settled(1, mocks.deleteIssueFromIndex);

    expect(mocks.syncIssueToElasticsearch).toHaveBeenCalledWith(
      5,
      undefined,
      "acme"
    );
    expect(mocks.deleteIssueFromIndex).toHaveBeenCalledWith(6, "acme");
  });

  it("re-indexes a case under the tenant when one of its tags changes", async () => {
    process.env.INSTANCE_TENANT_ID = "acme";

    await hooks.afterEntityMutation({
      model: "RepositoryCaseTag",
      action: "create",
      loadAfterMutationEntities: async () => [{ caseId: 11, tagId: 1 }],
      beforeMutationEntities: undefined,
    });
    await settled(1, mocks.syncRepositoryCaseToElasticsearch);

    expect(mocks.syncRepositoryCaseToElasticsearch).toHaveBeenCalledWith(
      11,
      "acme"
    );
  });
});
