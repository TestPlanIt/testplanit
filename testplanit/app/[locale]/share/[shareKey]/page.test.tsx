import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  pendingSignInStepOfCookies: vi.fn(),
  redirect: vi.fn(),
  notFound: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/auth/completedSignIn", () => ({
  pendingSignInStepOfCookies: mocks.pendingSignInStepOfCookies,
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) => (key: string) =>
    `${namespace}.${key}`,
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: "next-auth.session-token=v" }),
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("~/lib/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("~/lib/internalAppUrl", () => ({
  internalAppUrl: () => "http://app.internal",
}));
vi.mock("@/components/share/ShareContent", () => ({
  ShareContent: () => null,
}));
vi.mock("@/components/share/SharedReportLoading", () => ({
  SharedReportLoading: () => null,
}));

import SharePage from "./page";

const SIGN_IN = {
  href: "/signin?callbackUrl=/share/abc123",
  locale: "en-US",
};
const finishedSession = { user: { id: "u1", access: "USER" } };

class Navigated extends Error {}

function metadataAnswers(status: number, body: unknown) {
  global.fetch = vi.fn(async () => ({
    ok: status < 400,
    status,
    json: async () => {
      if (body === undefined) throw new Error("not json");
      return body;
    },
  })) as never;
}

const open = () =>
  SharePage({
    params: Promise.resolve({ shareKey: "abc123", locale: "en-US" }),
  });

/** What the page hands its content component, or null when it renders none. */
function shownSession(page: unknown) {
  const props = (page as { props?: { children?: { props?: unknown } } })?.props
    ?.children?.props as { session?: unknown } | undefined;
  return props && "session" in props ? props.session : undefined;
}

/** Every text in the element the page returns, in order. */
function textOf(node: unknown): string[] {
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(textOf);
  const children = (node as { props?: { children?: unknown } } | null)?.props
    ?.children;
  return children === undefined ? [] : textOf(children);
}

describe("the share page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pendingSignInStepOfCookies.mockResolvedValue(null);
    mocks.getServerSession.mockResolvedValue(finishedSession);
    // Both end the render in the app, as a thrown signal.
    mocks.redirect.mockImplementation(() => {
      throw new Navigated("redirect");
    });
    mocks.notFound.mockImplementation(() => {
      throw new Navigated("notFound");
    });
  });

  describe("a sign-in that still owes a step", () => {
    beforeEach(() => {
      mocks.pendingSignInStepOfCookies.mockResolvedValue("two_factor");
    });

    it("is no session: a share that requires sign-in sends it to sign in", async () => {
      metadataAnswers(200, { mode: "AUTHENTICATED" });

      await expect(open()).rejects.toThrow("redirect");

      expect(mocks.redirect).toHaveBeenCalledWith(SIGN_IN);
      expect(mocks.getServerSession).not.toHaveBeenCalled();
    });

    it.each(["PUBLIC", "PASSWORD_PROTECTED"])(
      "opens a %s share like a visitor without a session",
      async (mode) => {
        metadataAnswers(200, { mode });

        const page = await open();

        expect(shownSession(page)).toBeNull();
        expect(mocks.redirect).not.toHaveBeenCalled();
        expect(mocks.getServerSession).not.toHaveBeenCalled();
      }
    );

    it.each([
      ["no link", { error: "Share link not found" }],
      ["a deleted link", { error: "Share link not found", deleted: true }],
    ])(
      "is sent to finish signing in before it is told there is %s",
      async (_label, body) => {
        metadataAnswers(404, body);

        await expect(open()).rejects.toThrow("redirect");

        expect(mocks.redirect).toHaveBeenCalledWith(SIGN_IN);
        expect(mocks.notFound).not.toHaveBeenCalled();
      }
    );
  });

  it("tells a sign-in that still owes a step that a link is no longer available", async () => {
    mocks.pendingSignInStepOfCookies.mockResolvedValue("two_factor");
    metadataAnswers(403, { error: "unavailable", unavailable: true });

    const page = await open();

    expect(textOf(page)).toEqual([
      "linkPreview.shareReportLabel",
      "linkPreview.shareUnavailable",
    ]);
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.notFound).not.toHaveBeenCalled();
  });

  describe("a finished session, or none", () => {
    it("is handed to the content of a share that requires sign-in", async () => {
      metadataAnswers(200, { mode: "AUTHENTICATED" });

      const page = await open();

      expect(shownSession(page)).toBe(finishedSession);
      expect(mocks.redirect).not.toHaveBeenCalled();
    });

    it("is sent to sign in for such a share when there is no session", async () => {
      mocks.getServerSession.mockResolvedValue(null);
      metadataAnswers(200, { mode: "AUTHENTICATED" });

      await expect(open()).rejects.toThrow("redirect");

      expect(mocks.redirect).toHaveBeenCalledWith(SIGN_IN);
    });

    describe.each([
      ["a finished session", finishedSession],
      ["no session", null],
    ])("with %s", (_who, session) => {
      beforeEach(() => {
        mocks.getServerSession.mockResolvedValue(session);
      });

      it.each([
        ["an unknown key", 404, { error: "Share link not found" }],
        [
          "a deleted link",
          404,
          { error: "Share link not found", deleted: true },
        ],
        ["an answer that is not a share", 200, {}],
        ["an answer that cannot be read", 404, undefined],
      ])("says not found for %s", async (_label, status, body) => {
        metadataAnswers(status, body);

        await expect(open()).rejects.toThrow("notFound");

        expect(mocks.redirect).not.toHaveBeenCalled();
      });

      it.each([
        ["revoked", { error: "revoked", revoked: true }],
        ["expired", { error: "expired", expired: true }],
      ])("says so for a %s link", async (label, body) => {
        metadataAnswers(403, body);

        const page = await open();

        expect(textOf(page)).toEqual([
          `reports.shareDialog.status.${label}.title`,
          `reports.shareDialog.status.${label}.description`,
        ]);
        expect(mocks.notFound).not.toHaveBeenCalled();
        expect(mocks.redirect).not.toHaveBeenCalled();
      });

      it("says a link that can no longer show its report is no longer available", async () => {
        metadataAnswers(403, { error: "unavailable", unavailable: true });

        const page = await open();

        expect(textOf(page)).toEqual([
          "linkPreview.shareReportLabel",
          "linkPreview.shareUnavailable",
        ]);
        expect(mocks.notFound).not.toHaveBeenCalled();
        expect(mocks.redirect).not.toHaveBeenCalled();
      });
    });

    it.each([
      ["a failure of the lookup", 500, { error: "Failed to fetch share link" }],
      ["a gateway error", 502, undefined],
    ])(
      "fails, and does not say not found, for %s",
      async (_label, status, body) => {
        metadataAnswers(status, body);

        await expect(open()).rejects.toThrow(
          "The share link could not be looked up"
        );

        expect(mocks.notFound).not.toHaveBeenCalled();
      }
    );

    it("fails when the lookup cannot be reached", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      global.fetch = vi.fn(async () => {
        throw new Error("connection refused");
      }) as never;

      await expect(open()).rejects.toThrow(
        "The share link could not be looked up"
      );

      expect(mocks.notFound).not.toHaveBeenCalled();
    });
  });

  it("looks the link up with the visitor's own cookies", async () => {
    metadataAnswers(200, { mode: "PUBLIC" });

    await open();

    expect(global.fetch).toHaveBeenCalledWith(
      "http://app.internal/api/share/abc123",
      expect.objectContaining({
        headers: { cookie: "next-auth.session-token=v" },
      })
    );
  });
});
