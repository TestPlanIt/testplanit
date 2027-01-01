import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  signIn: vi.fn(),
  getSession: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock("~/lib/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => mocks.searchParams,
}));
vi.mock("next-auth/react", () => ({
  signIn: (...args: unknown[]) => mocks.signIn(...args),
  getSession: () => mocks.getSession(),
}));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

import PasswordlessCompletePage from "./page";

const open = (callbackUrl: string) => {
  mocks.searchParams = new URLSearchParams({
    pid: "pending-1",
    token: "link-token",
    callbackUrl,
  });
  return render(<PasswordlessCompletePage />);
};

describe("the page that completes an e-mailed sign-in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.signIn.mockResolvedValue({ ok: true, error: null });
    mocks.getSession.mockResolvedValue({ user: {} });
  });

  it.each([
    ["https://evil.example/phish", "/"],
    ["https:evil.example", "/"],
    ["//evil.example/x", "/"],
    ["/.//evil.example/login", "/"],
    ["/\\evil.example", "/"],
    ["/share/abc", "/share/abc"],
    ["/en-US/projects/overview/3", "/projects/overview/3"],
  ])("with callbackUrl %s goes to %s", async (callbackUrl, target) => {
    open(callbackUrl);

    await waitFor(() => {
      expect(mocks.push).toHaveBeenCalledWith(target);
    });
    expect(mocks.push).toHaveBeenCalledTimes(1);
    expect(mocks.signIn).toHaveBeenCalledWith("passwordless-complete", {
      redirect: false,
      pendingId: "pending-1",
      linkToken: "link-token",
    });
  });

  it("goes nowhere when the sign-in is refused", async () => {
    mocks.signIn.mockResolvedValue({
      ok: false,
      error: "PASSWORDLESS_EXPIRED",
    });
    mocks.getSession.mockResolvedValue(null);

    const { findByText } = open("/share/abc");

    expect(
      await findByText("auth.signin.passwordless.codeExpired")
    ).toBeInTheDocument();
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
