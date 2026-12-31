import { describe, expect, it } from "vitest";
import { TRIGGER_REGISTRY } from "~/scripts/trigger-registry";
import {
  NEVER_AUDITED_COLUMNS,
  withoutNeverAuditedColumns,
} from "./neverAuditedColumns";

describe("columns that are never audited", () => {
  it("are on the trigger registry's denylist for their table", () => {
    for (const [table, columns] of Object.entries(NEVER_AUDITED_COLUMNS)) {
      const entry = TRIGGER_REGISTRY.find((config) => config.table === table);
      expect(entry, table).toBeDefined();
      expect(entry?.denylist, table).toEqual(
        expect.arrayContaining([...columns])
      );
    }
  });

  it("are dropped from a change row captured before the triggers were updated", () => {
    expect(
      withoutNeverAuditedColumns("TestRunCaseIteration", {
        valuesJson: { new: { password: "p1" }, old: null },
        statusId: { new: 2, old: 1 },
      })
    ).toEqual({ statusId: { new: 2, old: 1 } });
    expect(
      withoutNeverAuditedColumns("TestCaseParameter", {
        defaultValue: { new: "dflt", old: null },
        name: { new: "password", old: null },
      })
    ).toEqual({ name: { new: "password", old: null } });
    expect(
      withoutNeverAuditedColumns("User", {
        pendingEmailToken: { new: "a".repeat(64), old: null },
        pendingEmail: { new: "new@example.test", old: null },
      })
    ).toEqual({ pendingEmail: { new: "new@example.test", old: null } });
    expect(
      withoutNeverAuditedColumns("ShareLink", {
        passwordHash: { new: "$2b$10$hash", old: null },
        mode: { new: "PASSWORD_PROTECTED", old: "PUBLIC" },
      })
    ).toEqual({ mode: { new: "PASSWORD_PROTECTED", old: "PUBLIC" } });
  });

  it("leave other tables' columns of the same name alone", () => {
    const row = { defaultValue: { new: "x", old: null } };
    expect(withoutNeverAuditedColumns("CaseFields", row)).toBe(row);
  });
});
