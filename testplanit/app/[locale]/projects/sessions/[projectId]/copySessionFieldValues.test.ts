import { beforeEach, describe, expect, it, vi } from "vitest";

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("~/lib/basePath", () => ({ apiFetch }));

import { copySessionFieldValues } from "./copySessionFieldValues";

function answer(status: number, body: unknown = {}) {
  return { status, json: async () => body };
}

describe("copySessionFieldValues", () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it("creates one value per field on the session", async () => {
    apiFetch.mockResolvedValue(answer(201));

    const refused = await copySessionFieldValues(40, [
      { fieldId: 7, value: "Chrome" },
      { fieldId: 8, value: ["a", "b"] },
    ]);

    expect(refused).toEqual([]);
    expect(apiFetch).toHaveBeenCalledTimes(2);
    // The model API takes the operation in the path; without it the request
    // is answered "invalid request path" and nothing is created.
    expect(apiFetch.mock.calls[0][0]).toBe(
      "/api/model/sessionFieldValues/create"
    );
    expect(JSON.parse(apiFetch.mock.calls[0][1].body)).toEqual({
      data: {
        session: { connect: { id: 40 } },
        field: { connect: { id: 7 } },
        value: "Chrome",
      },
    });
  });

  it("reports the fields the server refused as restricted, and copies the rest", async () => {
    apiFetch
      .mockResolvedValueOnce(answer(201))
      .mockResolvedValueOnce(
        answer(403, { error: { code: "RESTRICTED_FIELD", message: "no" } })
      )
      .mockResolvedValueOnce(answer(201));

    const refused = await copySessionFieldValues(40, [
      { fieldId: 7, value: "one" },
      { fieldId: 8, value: "two" },
      { fieldId: 9, value: "three" },
    ]);

    expect(refused).toEqual([8]);
    expect(apiFetch).toHaveBeenCalledTimes(3);
  });

  it("does not report a refusal for any other reason", async () => {
    apiFetch
      .mockResolvedValueOnce(answer(403, { error: { code: "FORBIDDEN" } }))
      .mockResolvedValueOnce({
        status: 403,
        json: async () => {
          throw new Error("not JSON");
        },
      })
      .mockResolvedValueOnce(answer(500));

    const refused = await copySessionFieldValues(40, [
      { fieldId: 7, value: "one" },
      { fieldId: 8, value: "two" },
      { fieldId: 9, value: "three" },
    ]);

    expect(refused).toEqual([]);
  });

  it("carries on when a request fails outright", async () => {
    apiFetch
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(
        answer(403, { error: { code: "RESTRICTED_FIELD" } })
      );

    const refused = await copySessionFieldValues(40, [
      { fieldId: 7, value: "one" },
      { fieldId: 8, value: "two" },
    ]);

    expect(refused).toEqual([8]);
  });
});
