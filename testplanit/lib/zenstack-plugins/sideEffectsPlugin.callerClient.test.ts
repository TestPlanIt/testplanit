/**
 * The query hook runs before the access rules decide about a write. A check
 * that runs the caller's own `where` gets the caller's client without this
 * plugin, on which it finds only rows the caller can read.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/queues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/queues")>()),
  getNotificationQueue: () => ({ add: vi.fn(async () => ({ id: "job" })) }),
}));
vi.mock("~/lib/webhooks/event-emitters/testRunEvents", () => ({
  emitTestRunCreated: vi.fn(() => Promise.resolve()),
  emitTestRunDuplicated: vi.fn(() => Promise.resolve()),
  emitTestRunUpdateEvents: vi.fn(() => Promise.resolve()),
}));
vi.mock("~/lib/runReopenGuard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/runReopenGuard")>()),
  assertRunNotReopened: vi.fn(async () => undefined),
}));
vi.mock("~/lib/runCaseEligibilityGuard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/runCaseEligibilityGuard")>()),
  applyRunCaseEligibility: vi.fn(async () => undefined),
}));
vi.mock("~/lib/runCaseRestoreReset", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/runCaseRestoreReset")>()),
  findRunCasesToRestore: vi.fn(async () => []),
}));
vi.mock("~/lib/runCaseAssignmentHook", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/runCaseAssignmentHook")>()),
  prepareRunCaseAssignment: vi.fn(async () => null),
}));
vi.mock("~/lib/services/stepReferenceWrites", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("~/lib/services/stepReferenceWrites")
  >()),
  linkStepReferencesOnWrite: vi.fn(async () => undefined),
}));
vi.mock("~/lib/restrictedFieldGuard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/restrictedFieldGuard")>()),
  assertRestrictedFieldWrite: vi.fn(async () => undefined),
  assertRestrictedSessionResultFieldWrite: vi.fn(async () => undefined),
}));
vi.mock("~/lib/richTextColumns", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/richTextColumns")>()),
  normalizeTextLongFieldValueWrite: vi.fn(async () => undefined),
}));

import {
  assertRestrictedFieldWrite,
  assertRestrictedSessionResultFieldWrite,
} from "~/lib/restrictedFieldGuard";
import { normalizeTextLongFieldValueWrite } from "~/lib/richTextColumns";
import { prepareRunCaseAssignment } from "~/lib/runCaseAssignmentHook";
import { applyRunCaseEligibility } from "~/lib/runCaseEligibilityGuard";
import { findRunCasesToRestore } from "~/lib/runCaseRestoreReset";
import { assertRunNotReopened } from "~/lib/runReopenGuard";
import { linkStepReferencesOnWrite } from "~/lib/services/stepReferenceWrites";
import { sideEffectsPlugin } from "./sideEffectsPlugin";

const onQuery = (sideEffectsPlugin as any).onQuery;

const CALLER = { is: "the caller's client without this plugin" };
const PLAIN = { is: "a client without plugins" };
const AUTH = { id: "user-1", access: "USER" };

async function write(model: string, operation: string, args: unknown) {
  const client = {
    $unuse: vi.fn(() => CALLER),
    $unuseAll: vi.fn(() => PLAIN),
    $auth: AUTH,
  };
  await onQuery({
    model,
    operation,
    args,
    proceed: vi.fn(async () => ({ id: 1 })),
    client,
  });
  return client;
}

describe("sideEffectsPlugin — whose client a check reads on", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("derives the caller's client by taking only this plugin off", async () => {
    const client = await write("TestRuns", "update", {
      where: { id: 1 },
      data: { isCompleted: false },
    });

    expect(client.$unuse).toHaveBeenCalledWith("testplanit-side-effects");
    expect(sideEffectsPlugin.id).toBe("testplanit-side-effects");
  });

  it("finds the row of a credential write on the caller's client and reads its stored value by key on a plain one", async () => {
    const found = { codeRepository: { findUnique: vi.fn(async () => null) } };
    const stored = { codeRepository: { findUnique: vi.fn(async () => null) } };
    const where = { id: 9, name: { startsWith: "repo" } };

    await onQuery({
      model: "CodeRepository",
      operation: "update",
      args: { where, data: { credentials: { token: "new" } } },
      proceed: vi.fn(async () => ({ id: 9 })),
      client: {
        $unuse: vi.fn(() => found),
        $unuseAll: vi.fn(() => stored),
        $auth: AUTH,
      },
    });

    expect(found.codeRepository.findUnique).toHaveBeenCalledWith({
      where,
      select: { id: true },
    });
    expect(stored.codeRepository.findUnique).not.toHaveBeenCalled();
  });

  it("hands the reopen check of a run the caller's client", async () => {
    const args = { where: { id: 1 }, data: { isCompleted: false } };
    await write("TestRuns", "update", args);

    expect(assertRunNotReopened).toHaveBeenCalledWith(
      "TestRuns",
      "update",
      args,
      CALLER
    );
  });

  it("hands the run case checks the caller's client", async () => {
    const args = {
      where: { testRun: { projectId: 7 } },
      data: { isDeleted: false, assignedToId: "user-2" },
    };
    await write("TestRunCases", "updateMany", args);

    expect(applyRunCaseEligibility).toHaveBeenCalledWith(
      "TestRunCases",
      "updateMany",
      args,
      CALLER
    );
    expect(findRunCasesToRestore).toHaveBeenCalledWith(
      "TestRunCases",
      "updateMany",
      args,
      CALLER
    );
    expect(prepareRunCaseAssignment).toHaveBeenCalledWith(
      "TestRunCases",
      "updateMany",
      args,
      CALLER
    );
  });

  it("hands the step and field value checks the caller's client", async () => {
    const step = { where: { id: 3 }, data: { step: "open @page" } };
    await write("Steps", "update", step);
    expect(linkStepReferencesOnWrite).toHaveBeenCalledWith(step, CALLER);

    const value = { where: { id: 4 }, data: { value: "text" } };
    await write("CaseFieldValues", "update", value);
    expect(assertRestrictedFieldWrite).toHaveBeenCalledWith(
      "CaseFieldValues",
      "update",
      value,
      AUTH,
      CALLER
    );
    expect(normalizeTextLongFieldValueWrite).toHaveBeenCalledWith(
      "CaseFieldValues",
      "update",
      value,
      CALLER
    );
  });

  it("hands the session result check the caller's client", async () => {
    const args = { where: { id: 5 }, data: { value: "text" } };
    await write("ResultFieldValues", "update", args);

    expect(assertRestrictedSessionResultFieldWrite).toHaveBeenCalledWith(
      "ResultFieldValues",
      "update",
      args,
      AUTH,
      CALLER
    );
  });
});
