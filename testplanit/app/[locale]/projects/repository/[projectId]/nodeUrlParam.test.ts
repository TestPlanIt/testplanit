import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  notePendingNavigation,
  resetPendingNavigation,
} from "~/utils/pendingNavigation";
import { composeUrlSearch, resetUrlWriteOverlay } from "~/utils/urlParamWrite";
import { syncNodeUrlParam } from "./nodeUrlParam";

describe("syncNodeUrlParam", () => {
  const original = window.history.replaceState.bind(window.history);
  let replaceState: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetPendingNavigation();
    resetUrlWriteOverlay();
    original({}, "", "/en-US/projects/repository/1?page=1&pageSize=10&node=5");
    replaceState = vi.spyOn(window.history, "replaceState");
  });

  afterEach(() => {
    replaceState.mockRestore();
  });

  it("does not touch history when the URL already carries the folder", () => {
    expect(syncNodeUrlParam(5)).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("writes a different folder and keeps the other params", () => {
    expect(syncNodeUrlParam(7)).toBe(true);
    expect(replaceState).toHaveBeenCalledTimes(1);
    const params = new URL(window.location.href).searchParams;
    expect(params.get("node")).toBe("7");
    expect(params.get("page")).toBe("1");
    expect(params.get("pageSize")).toBe("10");
  });

  it("removes the param for null and is a no-op once it is gone", () => {
    expect(syncNodeUrlParam(null)).toBe(true);
    expect(new URL(window.location.href).searchParams.has("node")).toBe(false);
    expect(new URL(window.location.href).searchParams.get("page")).toBe("1");

    replaceState.mockClear();
    expect(syncNodeUrlParam(null)).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  });

  // A router write (here the run page's "assigned to me" filter) is still in
  // flight when the folder is written. Next.js discards that navigation, so
  // the folder write has to take its params along.
  it("carries the params of a router write still in flight", () => {
    composeUrlSearch("/projects/repository/1", window.location.search, (p) =>
      p.append("f", "assignedTo:in:u1")
    );

    expect(syncNodeUrlParam(7)).toBe(true);

    const params = new URL(window.location.href).searchParams;
    expect(params.get("node")).toBe("7");
    expect(params.get("f")).toBe("assignedTo:in:u1");
    expect(params.get("page")).toBe("1");
  });

  it("does not touch history when the write in flight already carries the folder", () => {
    composeUrlSearch("/projects/repository/1", window.location.search, (p) => {
      p.set("node", "7");
      p.set("view", "folders");
    });

    expect(syncNodeUrlParam(7)).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("leaves history alone once a move to another page has started", () => {
    notePendingNavigation("/en-US/projects/shared-steps/1");
    expect(syncNodeUrlParam(7)).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  });
});
