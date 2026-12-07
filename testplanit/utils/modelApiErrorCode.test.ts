import { describe, expect, it } from "vitest";

import { isCompleteNotPermittedError } from "./completionError";
import {
  hasModelApiErrorCode,
  isModelApiPolicyRejection,
} from "./modelApiErrorCode";

describe("isModelApiPolicyRejection", () => {
  it.each([
    ["on the error itself", { rejectedByPolicy: true }],
    ["in the response body", { error: { rejectedByPolicy: true } }],
    ["in the hook's info", { info: { rejectedByPolicy: true } }],
    [
      "in the body under the hook's info",
      { info: { error: { message: "denied", rejectedByPolicy: true } } },
    ],
  ])("recognises a policy refusal %s", (_where, error) => {
    expect(isModelApiPolicyRejection(error)).toBe(true);
  });

  it("does not take another refusal, or something that is no error, for one", () => {
    expect(
      isModelApiPolicyRejection({
        info: { error: { code: "EDIT_WINDOW_EXPIRED" } },
      })
    ).toBe(false);
    expect(isModelApiPolicyRejection(new Error("Network error"))).toBe(false);
    expect(isModelApiPolicyRejection(null)).toBe(false);
    expect(isModelApiPolicyRejection("rejectedByPolicy")).toBe(false);
  });
});

describe("hasModelApiErrorCode", () => {
  it.each([
    ["on the error itself", { code: "EDIT_WINDOW_EXPIRED" }],
    ["in the response body", { error: { code: "EDIT_WINDOW_EXPIRED" } }],
    ["in the hook's info", { info: { code: "EDIT_WINDOW_EXPIRED" } }],
    [
      "in the body under the hook's info",
      { info: { error: { code: "EDIT_WINDOW_EXPIRED" } } },
    ],
    ["in the message", new Error("403: EDIT_WINDOW_EXPIRED")],
  ])("finds the code %s", (_where, error) => {
    expect(hasModelApiErrorCode(error, "EDIT_WINDOW_EXPIRED")).toBe(true);
  });

  it("does not match another code, or something that is no error", () => {
    expect(
      hasModelApiErrorCode(
        { info: { error: { code: "REVIEW_REQUIRED" } } },
        "EDIT_WINDOW_EXPIRED"
      )
    ).toBe(false);
    expect(hasModelApiErrorCode(null, "EDIT_WINDOW_EXPIRED")).toBe(false);
    expect(
      hasModelApiErrorCode("EDIT_WINDOW_EXPIRED", "EDIT_WINDOW_EXPIRED")
    ).toBe(false);
  });

  it("still recognises a refused completion", () => {
    expect(
      isCompleteNotPermittedError({
        info: { error: { code: "COMPLETE_NOT_PERMITTED" } },
      })
    ).toBe(true);
    expect(isCompleteNotPermittedError({ code: "OTHER" })).toBe(false);
  });
});
