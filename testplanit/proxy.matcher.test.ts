// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

// Next's server puts this on the global object before any of its modules
// load; the matcher helper below expects it there.
await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??=
    AsyncLocalStorage;
});

import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";

// The matcher is read from the proxy's own config; these keep the import from
// reaching the database, Valkey and the locale files.
vi.mock("next-auth/jwt", () => ({ getToken: vi.fn() }));
vi.mock("next-intl/middleware", () => ({ default: vi.fn(() => vi.fn()) }));
vi.mock("./i18n/navigation", () => ({
  locales: ["en-US"],
  defaultLocale: "en-US",
}));
vi.mock("~/lib/session-cache", () => ({ getCachedSessionUser: vi.fn() }));
vi.mock("~/lib/api-token-auth", () => ({
  extractBearerToken: vi.fn(),
  isLiveApiToken: vi.fn(),
}));
vi.mock("~/lib/api-rate-limit", () => ({ checkApiRateLimit: vi.fn() }));

import { config } from "./proxy";

/**
 * Which requests reach the proxy at all. A page path that does not is
 * rendered, and its server actions run, without any of the proxy's checks.
 */
describe("proxy matcher", () => {
  const matches = (url: string, headers?: Record<string, string>) =>
    unstable_doesMiddlewareMatch({ config, nextConfig: {}, url, headers });

  it.each([
    "/",
    "/en-US",
    "/en-US/projects/overview/5",
    "/api/model/projects/findMany",
    // The first segment of a page route is a parameter: none of these is a file.
    "/scim/verify-email",
    "/scimx/projects/overview/5",
    "/_vercel/verify-email",
    "/_nextx/verify-email",
    "/_next/verify-email",
    "/_next/projects/overview/5",
    "/_next/imagex/verify-email",
    "/_next/image/verify-email",
    "/_next/staticx/verify-email",
    "/favicon.ico/verify-email",
    "/a.b/verify-email",
    "/en-US/projects/overview/5.0",
    "/en-US/projects/repository/5/123/x.png",
    // Static files are passed through inside the proxy, for reads only.
    "/tpi_logo.svg",
    "/icons/gogs.svg",
  ])("runs on %s", (url) => {
    expect(matches(url)).toBe(true);
  });

  it.each([
    "/_next/static/chunks/main.js",
    "/_next/static/media/font.woff2",
    "/_next/image",
    "/_next/image?url=%2Ftpi_logo.svg&w=64&q=75",
  ])("leaves %s, which Next serves itself, alone", (url) => {
    expect(matches(url)).toBe(false);
  });

  it.each([
    ["a server action call", { "next-action": "0123456789abcdef" }],
    ["a form post", { "content-type": "multipart/form-data; boundary=x" }],
    ["a request without either header", undefined],
  ])("runs on %s to any page path", (_label, headers) => {
    for (const url of [
      "/scim/verify-email",
      "/a.b/verify-email",
      "/tpi_logo.svg",
      "/en-US/projects/overview/5.0",
      "/_next/verify-email",
      "/_next/image/verify-email",
    ]) {
      expect(matches(url, headers)).toBe(true);
    }
  });

  it("runs on page paths under a path prefix", () => {
    const prefixed = (url: string) =>
      unstable_doesMiddlewareMatch({
        config,
        nextConfig: { basePath: "/testplanit" },
        url,
      });

    expect(prefixed("/testplanit/scim/verify-email")).toBe(true);
    expect(prefixed("/testplanit/en-US/projects/overview/5.0")).toBe(true);
    expect(prefixed("/testplanit/_next/static/chunks/main.js")).toBe(false);
  });
});
