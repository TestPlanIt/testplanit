import { describe, expect, it } from "vitest";
import { liveOnly, setKeepingDeleted } from "./softDeleted";

const row = (id: number, isDeleted = false) => ({ id, isDeleted });

describe("liveOnly", () => {
  it("drops the soft-deleted rows and keeps the order", () => {
    expect(liveOnly([row(1), row(2, true), row(3)])).toEqual([row(1), row(3)]);
  });

  it("treats a missing list as empty", () => {
    expect(liveOnly(null)).toEqual([]);
    expect(liveOnly(undefined)).toEqual([]);
  });
});

// #805: the run and session pages write their attachments back with a
// relation `set`, which unlinks every row it does not list. The form only
// holds the live attachments, so a save without the deleted ones cut them
// loose from the run or session and Trash could no longer restore them.
describe("setKeepingDeleted", () => {
  it("lists the form's rows and the soft-deleted rows the form never showed", () => {
    const loaded = [row(1), row(2, true), row(3)];

    expect(setKeepingDeleted(liveOnly(loaded), loaded)).toEqual([
      { id: 1 },
      { id: 3 },
      { id: 2 },
    ]);
  });

  it("leaves out a live row the form dropped", () => {
    const loaded = [row(1), row(2), row(3, true)];

    expect(setKeepingDeleted([row(1)], loaded)).toEqual([{ id: 1 }, { id: 3 }]);
  });

  it("keeps a row the form added", () => {
    expect(setKeepingDeleted([row(1), row(9)], [row(1)])).toEqual([
      { id: 1 },
      { id: 9 },
    ]);
  });

  it("lists a row once", () => {
    expect(setKeepingDeleted([row(2)], [row(2, true)])).toEqual([{ id: 2 }]);
  });

  it("treats missing lists as empty", () => {
    expect(setKeepingDeleted(undefined, null)).toEqual([]);
  });

  it("carries nothing but the id", () => {
    const loaded = [{ id: 4, isDeleted: true, name: "old.png" }];

    expect(setKeepingDeleted([], loaded)).toEqual([{ id: 4 }]);
  });
});
