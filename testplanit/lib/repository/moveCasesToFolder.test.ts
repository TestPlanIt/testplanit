import { beforeEach, describe, expect, it, vi } from "vitest";

const apiFetchMock = vi.hoisted(() => vi.fn());
vi.mock("~/lib/basePath", () => ({ apiFetch: apiFetchMock }));

import { moveCasesToFolder } from "./moveCasesToFolder";

describe("moveCasesToFolder", () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it("sends nothing for an empty list", async () => {
    expect(await moveCasesToFolder(7, [], 50)).toBe(0);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it("sends every case in one request", async () => {
    apiFetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ moved: 10000 }),
    });
    const caseIds = Array.from({ length: 10000 }, (_, index) => index + 1);

    expect(await moveCasesToFolder(7, caseIds, 50)).toBe(10000);

    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = apiFetchMock.mock.calls[0];
    expect(url).toBe("/api/projects/7/cases/move");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ caseIds, folderId: 50 });
  });

  it("throws the server's message when the move is refused", async () => {
    apiFetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: "Forbidden" }),
    });

    await expect(moveCasesToFolder(7, [1], 50)).rejects.toThrow("Forbidden");
  });

  it("throws with the status when the answer has no message", async () => {
    apiFetchMock.mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error("not json");
      },
    });

    await expect(moveCasesToFolder(7, [1], 50)).rejects.toThrow("502");
  });
});
