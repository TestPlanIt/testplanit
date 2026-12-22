import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSelectedRunCases } from "./fetchSelectedRunCases";

/** Run 7 holds cases 1..5000, each under the run-case id 10000 + case id. */
const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body));
  const byRow = body.where.id?.in as number[] | undefined;
  const ids = byRow
    ? byRow.map((id) => id - 10000)
    : (body.where.repositoryCaseId.in as number[]);
  return {
    ok: true,
    json: async () => ({
      cases: ids
        .filter((id) => id <= 5000)
        .reverse()
        .map((id) => ({
          id: 10000 + id,
          testRunId: 7,
          repositoryCase: {
            id,
            name: `Case ${id}`,
            templateId: 1,
            currentVersion: 2,
          },
        })),
    }),
  } as any;
});
const bodies = () =>
  fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)));

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const loadedRow = (id: number) => ({
  id,
  name: `Loaded ${id}`,
  templateId: 1,
  currentVersion: 2,
  testRunCaseId: 10000 + id,
  testRunId: 7,
});

describe("fetchSelectedRunCases", () => {
  it("asks for nothing when every selected case is loaded", async () => {
    const rows = await fetchSelectedRunCases({
      projectId: 4,
      testRunIds: [7],
      selection: { ids: [2, 1], keyedBy: "repositoryCaseId" },
      loaded: [loadedRow(1), loadedRow(2), loadedRow(3)],
    });
    expect(rows.map((row) => row.name)).toEqual(["Loaded 2", "Loaded 1"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reads the unloaded cases in groups and keeps the selection's order", async () => {
    const ids = Array.from({ length: 2500 }, (_, index) => index + 1);
    const rows = await fetchSelectedRunCases({
      projectId: 4,
      testRunIds: [7],
      selection: { ids, keyedBy: "repositoryCaseId" },
      loaded: ids.slice(0, 200).map(loadedRow),
    });
    expect(rows.map((row) => row.id)).toEqual(ids);
    expect(rows.every((row) => row.testRunCaseId === 10000 + row.id)).toBe(
      true
    );
    expect(
      bodies().map((body) => body.where.repositoryCaseId.in.length)
    ).toEqual([1000, 1000, 300]);
    expect(bodies()[0].testRunIds).toEqual([7]);
  });

  it("looks cases up by run case in a several-configuration view", async () => {
    const rows = await fetchSelectedRunCases({
      projectId: 4,
      testRunIds: [7, 8],
      selection: { ids: [10001, 10002], keyedBy: "testRunCaseId" },
      loaded: [loadedRow(1)],
    });
    expect(rows.map((row) => row.testRunCaseId)).toEqual([10001, 10002]);
    expect(bodies()[0].where.id.in).toEqual([10002]);
  });

  it("leaves out a case that is no longer in the run", async () => {
    const rows = await fetchSelectedRunCases({
      projectId: 4,
      testRunIds: [7],
      selection: { ids: [1, 9999], keyedBy: "repositoryCaseId" },
      loaded: [],
    });
    expect(rows.map((row) => row.id)).toEqual([1]);
  });

  it("fails rather than answering for part of the selection", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 } as any);
    await expect(
      fetchSelectedRunCases({
        projectId: 4,
        testRunIds: [7],
        selection: { ids: [1], keyedBy: "repositoryCaseId" },
        loaded: [],
      })
    ).rejects.toThrow("status 500");
  });
});
