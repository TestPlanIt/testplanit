import { beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("~/lib/basePath", () => ({ apiFetch: apiFetchMock }));

import { saveCasePositions } from "./saveCasePositions";

describe("saveCasePositions", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it("sends nothing when no position changed", async () => {
    expect(await saveCasePositions(7, [])).toBe(0);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it("sends every changed position in one request", async () => {
    apiFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ updated: 5000 }),
    });
    const positions = Array.from({ length: 5000 }, (_, index) => ({
      id: index + 1,
      order: index + 1,
    }));

    expect(await saveCasePositions(7, positions)).toBe(5000);

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = apiFetchMock.mock.calls[0];
    expect(url).toBe("/api/projects/7/cases/reorder");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ positions });
  });

  it("names the run for a run's case list", async () => {
    apiFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ updated: 1 }),
    });

    await saveCasePositions(7, [{ id: 900, order: 2 }], 44);

    expect(JSON.parse(apiFetchMock.mock.calls[0][1].body)).toEqual({
      positions: [{ id: 900, order: 2 }],
      testRunId: 44,
    });
  });

  it("throws the route's error", async () => {
    apiFetchMock.mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: "This test run's cases are locked" }),
    });

    await expect(
      saveCasePositions(7, [{ id: 1, order: 1 }], 44)
    ).rejects.toThrow("This test run's cases are locked");
  });

  it("names the status when a failed response has no error body", async () => {
    apiFetchMock.mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error("not json");
      },
    });

    await expect(saveCasePositions(7, [{ id: 1, order: 1 }])).rejects.toThrow(
      "(502)"
    );
  });
});
