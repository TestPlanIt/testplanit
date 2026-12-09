import { beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("~/lib/basePath", () => ({ apiFetch: apiFetchMock }));

import {
  fetchTestRunSummaries,
  TEST_RUN_SUMMARIES_BATCH_SIZE,
} from "./fetchTestRunSummaries";

const ids = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

const idsOf = (url: string) =>
  new URL(url, "http://localhost").searchParams
    .get("testRunIds")!
    .split(",")
    .map(Number);

describe("fetchTestRunSummaries", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
    apiFetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () => ({
        summaries: Object.fromEntries(
          idsOf(url).map((id) => [id, { testRunId: id }])
        ),
      }),
    }));
  });

  it("asks for nothing when there are no runs", async () => {
    expect(await fetchTestRunSummaries([])).toEqual({ summaries: {} });
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it("sends one request for a list within the route's limit", async () => {
    const result = await fetchTestRunSummaries(
      ids(TEST_RUN_SUMMARIES_BATCH_SIZE)
    );

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(Object.keys(result.summaries)).toHaveLength(
      TEST_RUN_SUMMARIES_BATCH_SIZE
    );
  });

  it("never puts more ids in a request than the route accepts", async () => {
    const runIds = ids(TEST_RUN_SUMMARIES_BATCH_SIZE * 10 + 1);

    const result = await fetchTestRunSummaries(runIds);

    expect(apiFetchMock).toHaveBeenCalledTimes(11);
    const requested = apiFetchMock.mock.calls.map(([url]) => idsOf(url));
    for (const batch of requested) {
      expect(batch.length).toBeLessThanOrEqual(TEST_RUN_SUMMARIES_BATCH_SIZE);
    }
    expect(requested.flat().sort((a, b) => a - b)).toEqual(runIds);
    expect(Object.keys(result.summaries)).toHaveLength(runIds.length);
  });

  it("fails as a whole when one request fails", async () => {
    apiFetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({}) });

    await expect(
      fetchTestRunSummaries(ids(TEST_RUN_SUMMARIES_BATCH_SIZE * 2))
    ).rejects.toThrow("Failed to fetch batch test run summaries");
  });
});
