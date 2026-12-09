import { beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("~/lib/basePath", () => ({ apiFetch: apiFetchMock }));

import { addCasesToRun, MAX_RUN_CASES_PER_REQUEST } from "./addCasesToRun";

const ok = (body: unknown) => ({
  ok: true,
  status: 200,
  json: async () => body,
});

const ids = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

describe("addCasesToRun", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it("sends nothing for an empty list", async () => {
    const result = await addCasesToRun(7, []);

    expect(apiFetchMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      added: 0,
      restored: 0,
      alreadyInRun: 0,
      skipped: 0,
    });
  });

  it("splits a long list into requests of the route's limit, in order", async () => {
    apiFetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const { caseIds } = JSON.parse(String(init.body));
      return ok({
        added: caseIds.length,
        restored: 0,
        alreadyInRun: 0,
        skipped: 0,
      });
    });
    const caseIds = ids(MAX_RUN_CASES_PER_REQUEST * 2 + 5);
    const onProgress = vi.fn();

    const result = await addCasesToRun(7, caseIds, { onProgress });

    expect(apiFetchMock).toHaveBeenCalledTimes(3);
    const sent = apiFetchMock.mock.calls.map(
      ([, init]) => JSON.parse(String(init.body)).caseIds as number[]
    );
    expect(sent.map((batch) => batch.length)).toEqual([
      MAX_RUN_CASES_PER_REQUEST,
      MAX_RUN_CASES_PER_REQUEST,
      5,
    ]);
    expect(sent.flat()).toEqual(caseIds);
    expect(apiFetchMock.mock.calls[0][0]).toBe("/api/test-runs/7/cases");
    expect(result.added).toBe(caseIds.length);
    expect(onProgress.mock.calls).toEqual([
      [MAX_RUN_CASES_PER_REQUEST, caseIds.length],
      [MAX_RUN_CASES_PER_REQUEST * 2, caseIds.length],
      [caseIds.length, caseIds.length],
    ]);
  });

  it("adds up the counts of every request", async () => {
    apiFetchMock
      .mockResolvedValueOnce(
        ok({ added: 1990, restored: 6, alreadyInRun: 3, skipped: 1 })
      )
      .mockResolvedValueOnce(
        ok({ added: 1, restored: 0, alreadyInRun: 0, skipped: 0 })
      );

    const result = await addCasesToRun(7, ids(MAX_RUN_CASES_PER_REQUEST + 1));

    expect(result).toEqual({
      added: 1991,
      restored: 6,
      alreadyInRun: 3,
      skipped: 1,
    });
  });

  it("sends each request only the assignments of its own cases", async () => {
    apiFetchMock.mockResolvedValue(
      ok({ added: 0, restored: 0, alreadyInRun: 0, skipped: 0 })
    );
    const caseIds = ids(MAX_RUN_CASES_PER_REQUEST + 2);
    const lastId = caseIds[caseIds.length - 1];

    await addCasesToRun(7, caseIds, {
      assignments: { 1: "user-a", [lastId]: "user-b" },
    });

    const bodies = apiFetchMock.mock.calls.map(([, init]) =>
      JSON.parse(String(init.body))
    );
    expect(bodies[0].assignments).toEqual({ "1": "user-a" });
    expect(bodies[1].assignments).toEqual({ [String(lastId)]: "user-b" });
  });

  it("stops at the first failed request and reports the route's error", async () => {
    apiFetchMock
      .mockResolvedValueOnce(
        ok({ added: 2000, restored: 0, alreadyInRun: 0, skipped: 0 })
      )
      .mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({ error: "This test run's cases are locked" }),
      });

    await expect(
      addCasesToRun(7, ids(MAX_RUN_CASES_PER_REQUEST * 3))
    ).rejects.toThrow("This test run's cases are locked");
    expect(apiFetchMock).toHaveBeenCalledTimes(2);
  });

  it("names the status when a failed response has no error body", async () => {
    apiFetchMock.mockResolvedValueOnce({
      ok: false,
      status: 504,
      json: async () => {
        throw new Error("not json");
      },
    });

    await expect(addCasesToRun(7, [1])).rejects.toThrow("(504)");
  });
});
