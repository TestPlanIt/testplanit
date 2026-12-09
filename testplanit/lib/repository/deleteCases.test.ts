import { beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("~/lib/basePath", () => ({ apiFetch: apiFetchMock }));

import { deleteCases } from "./deleteCases";

describe("deleteCases", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it("sends nothing for an empty list", async () => {
    expect(await deleteCases(7, [])).toBe(0);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it("sends every case in one request", async () => {
    apiFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ deleted: 10000 }),
    });
    const caseIds = Array.from({ length: 10000 }, (_, index) => index + 1);

    expect(await deleteCases(7, caseIds)).toBe(10000);

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = apiFetchMock.mock.calls[0];
    expect(url).toBe("/api/projects/7/cases/bulk-delete");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ caseIds });
  });

  it("throws the server's message when the delete is refused", async () => {
    apiFetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({
        error: "You do not have permission to delete test cases",
      }),
    });

    await expect(deleteCases(7, [1])).rejects.toThrow(
      "You do not have permission to delete test cases"
    );
  });

  it("throws with the status when the answer has no message", async () => {
    apiFetchMock.mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error("not json");
      },
    });

    await expect(deleteCases(7, [1])).rejects.toThrow("502");
  });
});
