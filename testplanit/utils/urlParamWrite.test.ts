import { beforeEach, describe, expect, it } from "vitest";

import {
  composeImmediateUrlSearch,
  composeUrlSearch,
  releaseUrlWriteOverlay,
  resetUrlWriteOverlay,
} from "./urlParamWrite";

const PATH = "/en-US/projects/repository/1";

describe("composeUrlSearch", () => {
  beforeEach(() => resetUrlWriteOverlay());

  it("composes from the current URL when nothing is pending", () => {
    expect(
      composeUrlSearch(PATH, "?page=1", (p) => p.set("view", "states"))
    ).toBe("page=1&view=states");
  });

  it("returns null when the mutation changes nothing, so the caller does not navigate", () => {
    expect(
      composeUrlSearch(PATH, "?view=states", (p) => p.set("view", "states"))
    ).toBeNull();
  });

  // The regression this module exists for: two writers composing from the same
  // pre-write URL. Without the overlay the second drops the first's param.
  it("keeps an earlier write's param when a second writer composes from the same stale URL", () => {
    composeUrlSearch(PATH, "?page=1", (p) => p.set("view", "states"));
    const second = composeUrlSearch(PATH, "?page=1", (p) =>
      p.set("columns", "name")
    );
    expect(second).toBe("page=1&view=states&columns=name");
  });

  it("chains across three writers landing in the same tick", () => {
    composeUrlSearch(PATH, "", (p) => p.set("view", "states"));
    composeUrlSearch(PATH, "", (p) => p.set("columns", "name"));
    const third = composeUrlSearch(PATH, "", (p) => p.set("page", "2"));
    expect(new URLSearchParams(third!).get("view")).toBe("states");
    expect(new URLSearchParams(third!).get("columns")).toBe("name");
  });

  it("composes from the real URL again once the browser has caught up", () => {
    composeUrlSearch(PATH, "?page=1", (p) => p.set("view", "states"));
    // The router committed: window.location now shows the written value.
    expect(
      composeUrlSearch(PATH, "?page=1&view=states", (p) =>
        p.set("columns", "name")
      )
    ).toBe("page=1&view=states&columns=name");
  });

  it("never applies an overlay left by another path", () => {
    composeUrlSearch("/en-US/projects/repository/1", "", (p) =>
      p.set("node", "9")
    );
    const other = composeUrlSearch("/en-US/projects/runs/2", "", (p) =>
      p.set("page", "1")
    );
    expect(other).toBe("page=1");
    expect(new URLSearchParams(other!).has("node")).toBe(false);
  });
});

describe("composeImmediateUrlSearch", () => {
  // The router keys the overlay on its own pathname; the browser's carries the
  // locale prefix (and any base path) in front of it.
  const ROUTER_PATH = "/projects/runs/1/2";
  const BROWSER_PATH = "/en-US/projects/runs/1/2";

  beforeEach(() => resetUrlWriteOverlay());

  it("composes from the current URL when nothing is pending", () => {
    expect(
      composeImmediateUrlSearch(BROWSER_PATH, "?page=1", (p) =>
        p.set("node", "9")
      )
    ).toBe("page=1&node=9");
  });

  // The regression: a raw write landing while a router write is in flight
  // discards that navigation, so it has to carry the navigation's params.
  it("carries the params of a router write still in flight", () => {
    composeUrlSearch(ROUTER_PATH, "?page=1", (p) =>
      p.append("f", "assignedTo:in:u1")
    );
    const written = composeImmediateUrlSearch(BROWSER_PATH, "?page=1", (p) =>
      p.set("node", "9")
    );
    const params = new URLSearchParams(written!);
    expect(params.get("f")).toBe("assignedTo:in:u1");
    expect(params.get("node")).toBe("9");
    expect(params.get("page")).toBe("1");
  });

  it("matches the overlay behind a base path as well as a locale prefix", () => {
    composeUrlSearch(ROUTER_PATH, "", (p) => p.set("view", "status"));
    expect(
      composeImmediateUrlSearch(`/tpi${BROWSER_PATH}`, "", (p) =>
        p.set("node", "9")
      )
    ).toBe("view=status&node=9");
  });

  it("spends the overlay, so a later router write composes from the real URL", () => {
    composeUrlSearch(ROUTER_PATH, "?page=1", (p) => p.set("view", "status"));
    composeImmediateUrlSearch(BROWSER_PATH, "?page=1", (p) =>
      p.set("node", "9")
    );
    // A writer still holding the stale read gets no overlay: the raw write
    // already put the pending params in the URL.
    expect(
      composeUrlSearch(ROUTER_PATH, "?page=1", (p) => p.set("columns", "name"))
    ).toBe("page=1&columns=name");
  });

  it("returns null and keeps the overlay when the write in flight already has the value", () => {
    composeUrlSearch(ROUTER_PATH, "", (p) => p.set("node", "9"));
    expect(
      composeImmediateUrlSearch(BROWSER_PATH, "", (p) => p.set("node", "9"))
    ).toBeNull();
    // Still pending: the next router write builds on it.
    expect(composeUrlSearch(ROUTER_PATH, "", (p) => p.set("page", "1"))).toBe(
      "node=9&page=1"
    );
  });

  it("ignores a write left pending by another page", () => {
    composeUrlSearch("/projects/repository/1", "", (p) => p.set("view", "x"));
    expect(
      composeImmediateUrlSearch(BROWSER_PATH, "", (p) => p.set("node", "9"))
    ).toBe("node=9");
  });

  it("ignores a pending write once the browser has moved off the URL it was composed against", () => {
    composeUrlSearch(ROUTER_PATH, "?page=1", (p) => p.set("view", "status"));
    expect(
      composeImmediateUrlSearch(BROWSER_PATH, "?page=2", (p) =>
        p.set("node", "9")
      )
    ).toBe("page=2&node=9");
  });
});

describe("releaseUrlWriteOverlay", () => {
  beforeEach(() => resetUrlWriteOverlay());

  it("drops the overlay once the URL moves off what it was composed against", () => {
    composeUrlSearch(PATH, "?page=1", (p) => p.set("view", "states"));
    releaseUrlWriteOverlay(PATH, "?page=1&view=states");
    // Overlay gone: a writer composing from a now-stale read gets no help.
    expect(
      composeUrlSearch(PATH, "?page=1", (p) => p.set("columns", "name"))
    ).toBe("page=1&columns=name");
  });

  it("keeps the overlay while the URL still shows the pre-write value", () => {
    composeUrlSearch(PATH, "?page=1", (p) => p.set("view", "states"));
    releaseUrlWriteOverlay(PATH, "?page=1");
    expect(
      composeUrlSearch(PATH, "?page=1", (p) => p.set("columns", "name"))
    ).toBe("page=1&view=states&columns=name");
  });
});
