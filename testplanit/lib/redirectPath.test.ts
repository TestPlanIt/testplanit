// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

// An install under /testplanit, to see the prefix and the locale come off in
// that order.
vi.mock("~/lib/basePath", () => ({
  stripBasePath: (path: string) =>
    path === "/testplanit"
      ? "/"
      : path.startsWith("/testplanit/")
        ? path.slice("/testplanit".length)
        : path,
}));

import { appPathOf, callbackPathInBrowser } from "./redirectPath";

const APP = ["https://app.example.com"];

// What the helper has to refuse: other origins and schemes, addresses that
// change meaning between two parsers, and values that are not a rooted path
// or carry an empty segment.
const OUTSIDE = [
  "https://evil.example/login",
  "http://evil.example/",
  "//evil.example/x",
  "/\\evil.example",
  "\\\\evil.example",
  "https:evil.example",
  "https:/evil.example",
  "https:\\evil.example",
  "HTTPS:evil.example",
  "https:@evil.example",
  "https://app.example.com@evil.example/",
  "https://app.example.com.evil.example/",
  "https://app.example.com\\@evil.example/x",
  "http://app.example.com/x",
  "https://app.example.com:8443/x",
  "https://app.example.com//evil.example/x",
  "https://app.example.com/.//evil.example/x",
  "/.//evil.example/login",
  "/..//evil.example",
  "/../..//evil.example",
  "/%2e//evil.example",
  "/%2E%2E//evil.example",
  "/.%2e//evil.example",
  "/x/..//evil.example",
  "/;/../..//evil.example",
  "/a//b",
  "javascript:alert(1)",
  "data:text/html,<script>",
  "/\tevil.example",
  "/x\ny",
  "evil.example",
  "projects/3",
  " /x",
  "",
];

describe("appPathOf", () => {
  it("keeps a rooted path, with its query and hash", () => {
    expect(appPathOf("/en-US/projects/3?tab=runs#top", APP)).toBe(
      "/en-US/projects/3?tab=runs#top"
    );
    expect(
      appPathOf("/verify-email?email=a%40b.example&token=x%2By", APP)
    ).toBe("/verify-email?email=a%40b.example&token=x%2By");
    expect(appPathOf("/", APP)).toBe("/");
  });

  it("leaves no dot segment in the path it returns", () => {
    expect(appPathOf("/a/./b/../c", APP)).toBe("/a/c");
    expect(appPathOf("/en-US/../../x", APP)).toBe("/x");
    expect(appPathOf("/a/%2e%2e/b", APP)).toBe("/b");
  });

  it("does not read an address inside the query as part of the path", () => {
    expect(appPathOf("/go?next=https://other.example//x", APP)).toBe(
      "/go?next=https://other.example//x"
    );
  });

  it("reduces an absolute URL of the app's own origin to its path", () => {
    expect(appPathOf("https://app.example.com/projects/3?x=1#y", APP)).toBe(
      "/projects/3?x=1#y"
    );
    expect(appPathOf("HTTPS://APP.EXAMPLE.COM/projects/3", APP)).toBe(
      "/projects/3"
    );
    expect(appPathOf("https://app.example.com", APP)).toBe("/");
    expect(appPathOf("https:/app.example.com/x", APP)).toBe("/x");
  });

  it("answers null for everything else", () => {
    for (const value of [...OUTSIDE, null, undefined, 3, {}, ["/x"]]) {
      expect(appPathOf(value, APP), JSON.stringify(value)).toBeNull();
    }
  });

  it("returns encoded separators as they are, never decoded", () => {
    for (const value of [
      "/%5Cevil.example",
      "/%5c%5cevil.example",
      "/%09/evil.example",
      "/%2F/evil.example",
      "/%2f%2fevil.example",
      "/..%2f..%2fother-app/x",
      "/%252e%252e/x",
      "/@evil.example",
      "/..;/x",
      "/?//evil.example",
      "/_next/data/b/a/...json",
    ]) {
      expect(appPathOf(value, APP), value).toBe(value);
    }
  });

  it("accepts only a path that stays on the app wherever it is resolved or prefixed", () => {
    const values = [
      ...OUTSIDE,
      "/en-US/projects/3?tab=runs#top",
      "/a/./b/../c",
      "/en-US/../../x",
      "/a/%2e%2e/b",
      "/../../../x",
      "https://app.example.com/share/abc",
      "/%5Cevil.example",
      "/%2F/evil.example",
      "/..%2f..%2fother-app/x",
      "/x/..;/y",
      "/@evil.example",
      "/?//evil.example",
      "/_next/data/b/a/...json",
    ];
    let accepted = 0;

    for (const value of values) {
      const path = appPathOf(value, APP);
      if (path === null) continue;
      accepted += 1;

      // One leading slash, printable ASCII, and the same answer when it is
      // checked again further down a flow.
      expect(path, value).toMatch(/^\/(?![/\\])[\x21-\x7e]*$/);
      expect(path.split(/[?#]/)[0], value).not.toContain("//");
      expect(appPathOf(path, APP), value).toBe(path);

      for (const base of [
        "https://app.example.com/en-US/signin",
        "http://pod-1:3000/testplanit/en-US/signin",
      ]) {
        const origin = new URL(base).origin;
        const resolved = new URL(path, base);
        expect(resolved.origin, value).toBe(origin);
        // As Next sends a same-host redirect back: relative to the origin.
        const relative = resolved.href.slice(origin.length);
        expect(new URL(relative, base).href, value).toBe(resolved.href);
        // Behind the install's prefix and a locale it cannot climb out.
        expect(new URL(`/testplanit/en-US${path}`, base).pathname, value).toBe(
          `/testplanit/en-US${resolved.pathname}`
        );
      }
    }

    expect(accepted).toBe(13);
  });

  it("knows no outside origin when it is given none", () => {
    expect(appPathOf("https://app.example.com/x", [])).toBeNull();
    expect(appPathOf("/x", [])).toBe("/x");
  });
});

describe("callbackPathInBrowser", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("goes home for an address outside the page's own origin", () => {
    vi.stubGlobal("window", { location: { origin: APP[0] } });

    for (const value of OUTSIDE) {
      expect(callbackPathInBrowser(value), JSON.stringify(value)).toBe("/");
    }
  });

  it("gives the router a path without the install's prefix and without a locale", () => {
    vi.stubGlobal("window", { location: { origin: APP[0] } });

    expect(callbackPathInBrowser("/share/abc")).toBe("/share/abc");
    expect(callbackPathInBrowser("/testplanit/share/abc")).toBe("/share/abc");
    expect(callbackPathInBrowser("/en-US/projects/overview/3")).toBe(
      "/projects/overview/3"
    );
    expect(
      callbackPathInBrowser(
        "https://app.example.com/testplanit/en-US/projects/overview/3?tab=1"
      )
    ).toBe("/projects/overview/3?tab=1");
    expect(callbackPathInBrowser("/en-US")).toBe("/");
    expect(callbackPathInBrowser("/en-US?x=1")).toBe("/?x=1");
    expect(callbackPathInBrowser("/en-US#top")).toBe("/#top");
    expect(callbackPathInBrowser("/testplanit")).toBe("/");
    expect(callbackPathInBrowser("/testplanit?x=1")).toBe("/?x=1");
    expect(callbackPathInBrowser("/testplanit/en-US?x=1#y")).toBe("/?x=1#y");
    expect(callbackPathInBrowser("/verify-email?email=a%40b.example")).toBe(
      "/verify-email?email=a%40b.example"
    );
    // A first segment that only looks like a locale stays.
    expect(callbackPathInBrowser("/en-USA/x")).toBe("/en-USA/x");
    expect(callbackPathInBrowser("/enterprise/x")).toBe("/enterprise/x");
  });

  it("takes rooted paths only where there is no window", () => {
    expect(callbackPathInBrowser("/share/abc")).toBe("/share/abc");
    expect(callbackPathInBrowser("https://app.example.com/share/abc")).toBe(
      "/"
    );
  });
});
