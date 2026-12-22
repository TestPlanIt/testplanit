import { describe, expect, it } from "vitest";

import { ROLLUP_MAP } from "~/lib/audit/rollupMap";

import { DEFAULT_TRIGGER_EVENTS, TRIGGER_REGISTRY } from "../trigger-registry";

const entry = (table: string) =>
  TRIGGER_REGISTRY.find((candidate) => candidate.table === table);

describe("trigger registry: which writes each table's trigger fires on", () => {
  it("fires on every write unless an entry says otherwise", () => {
    expect(DEFAULT_TRIGGER_EVENTS).toEqual(["INSERT", "UPDATE", "DELETE"]);
    expect(entry("TestRunResults")?.events).toBeUndefined();
  });

  // An import writes one row per result; its route audits the import as one
  // event. A trigger row per insert would bury the log under every CI run.
  it.each(["JUnitTestSuite", "JUnitTestResult"])(
    "audits a later change or delete of %s, not its insert",
    (table) => {
      const registered = entry(table);
      expect(registered).toBeDefined();
      expect(registered?.events).toEqual(["UPDATE", "DELETE"]);
      expect(ROLLUP_MAP[table]?.ownerTable).toBe("TestRuns");
    }
  );

  it("keeps machine-written columns of imported results out of the diff", () => {
    expect(entry("JUnitTestResult")?.denylist).toEqual(
      expect.arrayContaining(["failureSignatureId", "iterationId"])
    );
    expect(entry("JUnitTestSuite")?.denylist).toEqual(
      expect.arrayContaining(["time", "tests", "failures", "errors", "skipped"])
    );
  });

  it("only ever names INSERT, UPDATE or DELETE", () => {
    for (const registered of TRIGGER_REGISTRY) {
      for (const event of registered.events ?? []) {
        expect(DEFAULT_TRIGGER_EVENTS).toContain(event);
      }
      expect(registered.events?.length ?? 1).toBeGreaterThan(0);
    }
  });
});
