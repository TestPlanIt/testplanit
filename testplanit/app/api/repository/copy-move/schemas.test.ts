import { describe, expect, it } from "vitest";

import { MAX_COPY_MOVE_CASES, preflightSchema, submitSchema } from "./schemas";

const ids = (count: number) =>
  Array.from({ length: count }, (_, index) => index + 1);

const preflight = (caseIds: number[]) => ({
  operation: "copy",
  caseIds,
  sourceProjectId: 10,
  targetProjectId: 20,
});

const submit = (caseIds: number[]) => ({
  ...preflight(caseIds),
  targetFolderId: 5,
  conflictResolution: "rename",
  sharedStepGroupResolution: "reuse",
});

describe("copy/move request size", () => {
  it("takes a whole large selection in one request", () => {
    expect(preflightSchema.safeParse(preflight(ids(10000))).success).toBe(true);
    expect(submitSchema.safeParse(submit(ids(10000))).success).toBe(true);
    expect(
      submitSchema.safeParse(submit(ids(MAX_COPY_MOVE_CASES))).success
    ).toBe(true);
  });

  it("refuses an empty list and one past the limit", () => {
    expect(preflightSchema.safeParse(preflight([])).success).toBe(false);
    expect(submitSchema.safeParse(submit([])).success).toBe(false);
    expect(
      preflightSchema.safeParse(preflight(ids(MAX_COPY_MOVE_CASES + 1))).success
    ).toBe(false);
    expect(
      submitSchema.safeParse(submit(ids(MAX_COPY_MOVE_CASES + 1))).success
    ).toBe(false);
  });
});
