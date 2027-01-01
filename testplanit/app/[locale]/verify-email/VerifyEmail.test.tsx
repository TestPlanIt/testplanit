import { waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "~/test/test-utils";

const mockRouterPush = vi.fn();
const mockRouterReplace = vi.fn();
vi.mock("~/lib/navigation", () => ({
  useRouter: () => ({ push: mockRouterPush, replace: mockRouterReplace }),
  Link: ({ children, href, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const mockUseSession = vi.fn();
const mockSignOut = vi.fn();
vi.mock("next-auth/react", () => ({
  useSession: () => mockUseSession(),
  signOut: (...args: any[]) => mockSignOut(...args),
}));

const mockVerifyEmail = vi.fn();
vi.mock("~/lib/verifyEmail", () => ({
  verifyEmail: (...args: any[]) => mockVerifyEmail(...args),
}));

const mockResend = vi.fn();
vi.mock("@/components/EmailVerifications", () => ({
  resendVerificationEmail: (...args: any[]) => mockResend(...args),
}));

const mockToast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: mockToast }));

vi.mock("@/components/ui/help-popover", () => ({
  HelpPopover: () => null,
}));

vi.mock("@/components/TestPlanItLogo", () => ({
  TestPlanItLogo: () => null,
}));

import VerifyEmail from "./VerifyEmail";

const LINK = "/verify-email?email=new%40b.example&token=tok-123";
const signInFor = (link: string) =>
  `/signin?callbackUrl=${encodeURIComponent(link)}`;

const signedOut = { data: null, status: "unauthenticated" };
const confirmedAccount = {
  data: { user: { id: "u2", emailVerified: "2026-01-01T00:00:00.000Z" } },
  status: "authenticated",
};
const unconfirmedAccount = {
  data: { user: { id: "u3" } },
  status: "authenticated",
};

describe("VerifyEmail page", () => {
  let searchParams: { mockRestore: () => void } | undefined;
  const browserLocation = window.location;
  const mockLocationReplace = vi.fn();

  async function open(search: string, ui = <VerifyEmail />) {
    const navigation = await import("next/navigation");
    searchParams = vi
      .spyOn(navigation, "useSearchParams")
      .mockReturnValue(new URLSearchParams(search) as never);
    return render(ui);
  }

  const withLink = "email=new%40b.example&token=tok-123";
  const otherAccountBox = () =>
    screen.queryByTestId("verify-email-other-account");
  const button = (name: RegExp) => screen.getByRole("button", { name });

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseSession.mockReturnValue(signedOut);
    mockVerifyEmail.mockResolvedValue("Error verifying email");
    mockSignOut.mockResolvedValue(undefined);
    mockResend.mockResolvedValue(true);
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { origin: browserLocation.origin, replace: mockLocationReplace },
    });
  });

  afterEach(() => {
    searchParams?.mockRestore();
    searchParams = undefined;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: browserLocation,
    });
  });

  it("submits the link in the address once when effects run twice", async () => {
    mockVerifyEmail.mockResolvedValue({ id: "u1" });

    await open(
      withLink,
      <StrictMode>
        <VerifyEmail />
      </StrictMode>
    );

    await waitFor(() => {
      expect(mockRouterReplace).toHaveBeenCalledWith("/signin");
    });
    expect(mockVerifyEmail).toHaveBeenCalledTimes(1);
    expect(mockVerifyEmail).toHaveBeenCalledWith("new@b.example", "tok-123");
    expect(mockToast.success).toHaveBeenCalledTimes(1);
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(mockRouterPush).not.toHaveBeenCalled();
  });

  it("submits nothing without a link in the address", async () => {
    await open("");

    expect(screen.getByTestId("verify-email-page-title")).toBeInTheDocument();
    expect(mockVerifyEmail).not.toHaveBeenCalled();
  });

  it.each([
    ["a plain address", withLink, "new@b.example", LINK],
    [
      "an address with a plus sign",
      "email=a%2Bb%40x.example&token=tok-123",
      "a+b@x.example",
      "/verify-email?email=a%2Bb%40x.example&token=tok-123",
    ],
  ])(
    "hands a visitor who has to sign in first over to the sign-in page, which replaces the link in the history (%s)",
    async (_label, search, address, link) => {
      mockVerifyEmail.mockResolvedValue({ signInRequired: true });

      await open(search);

      await waitFor(() => {
        expect(mockRouterReplace).toHaveBeenCalledWith(signInFor(link));
      });
      expect(mockVerifyEmail).toHaveBeenCalledWith(address, "tok-123");
      expect(mockRouterReplace).toHaveBeenCalledTimes(1);
      expect(mockRouterPush).not.toHaveBeenCalled();
      expect(mockToast.error).not.toHaveBeenCalled();
      expect(otherAccountBox()).toBeNull();
    }
  );

  it("reports any other refusal as a failure and stays on the page", async () => {
    await open(withLink);

    await waitFor(() => {
      expect(mockToast.error).toHaveBeenCalledTimes(1);
    });
    expect(mockRouterPush).not.toHaveBeenCalled();
    expect(mockRouterReplace).not.toHaveBeenCalled();
    expect(otherAccountBox()).toBeNull();
  });

  describe("a link another account asked for", () => {
    beforeEach(() => {
      mockUseSession.mockReturnValue(confirmedAccount);
      mockVerifyEmail.mockResolvedValue({ otherAccount: true });
    });

    it("says so on the page, without the generic failure", async () => {
      await open(withLink);

      await waitFor(() => {
        expect(otherAccountBox()).toHaveTextContent(
          "auth.verifyEmail.otherAccount"
        );
      });
      expect(mockToast.error).not.toHaveBeenCalled();
      expect(mockToast.success).not.toHaveBeenCalled();
      expect(mockRouterPush).not.toHaveBeenCalled();
      expect(mockRouterReplace).not.toHaveBeenCalled();
    });

    it("signs out, then loads the sign-in page that leads back to the link in its place", async () => {
      const user = userEvent.setup();
      await open(withLink);
      await waitFor(() => expect(otherAccountBox()).not.toBeNull());

      await user.click(button(/sign ?out/i));

      await waitFor(() => {
        expect(mockLocationReplace).toHaveBeenCalledWith(
          `/en${signInFor(LINK)}`
        );
      });
      expect(mockLocationReplace).toHaveBeenCalledTimes(1);
      expect(mockSignOut).toHaveBeenCalledWith({ redirect: false });
      expect(mockSignOut.mock.invocationCallOrder[0]).toBeLessThan(
        mockLocationReplace.mock.invocationCallOrder[0]
      );
      expect(mockRouterPush).not.toHaveBeenCalled();
      expect(mockRouterReplace).not.toHaveBeenCalled();
    });

    it("leads back to the link that was submitted, not the one in the address", async () => {
      const user = userEvent.setup();
      mockVerifyEmail.mockResolvedValueOnce("Error verifying email");
      await open("email=old%40b.example&token=tok-old");
      await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));

      const token = screen.getByRole("textbox", { name: /token/i });
      await user.clear(token);
      await user.type(token, "tok-123");
      const email = screen.getByRole("textbox", { name: /email/i });
      await user.clear(email);
      await user.type(email, "new@b.example");
      await user.click(button(/verify/i));
      await waitFor(() => expect(otherAccountBox()).not.toBeNull());
      await user.click(button(/sign ?out/i));

      await waitFor(() => {
        expect(mockLocationReplace).toHaveBeenCalledWith(
          `/en${signInFor(LINK)}`
        );
      });
    });

    it("drops the message when the next attempt fails another way", async () => {
      const user = userEvent.setup();
      await open(withLink);
      await waitFor(() => expect(otherAccountBox()).not.toBeNull());

      mockVerifyEmail.mockResolvedValue("Error verifying email");
      await user.click(button(/verify/i));

      await waitFor(() => expect(otherAccountBox()).toBeNull());
      expect(mockToast.error).toHaveBeenCalledTimes(1);

      await user.click(button(/sign ?out/i));
      await waitFor(() => {
        expect(mockLocationReplace).toHaveBeenCalledWith("/en/signin");
      });
      expect(mockSignOut).toHaveBeenCalledWith({ redirect: false });
    });

    it("drops the message when the next attempt cannot reach the server", async () => {
      const user = userEvent.setup();
      await open(withLink);
      await waitFor(() => expect(otherAccountBox()).not.toBeNull());

      mockVerifyEmail.mockRejectedValue(new Error("network down"));
      await user.click(button(/verify/i));

      await waitFor(() => expect(otherAccountBox()).toBeNull());
      expect(mockToast.error).toHaveBeenCalledTimes(1);
    });
  });

  describe("the Resend button", () => {
    const resend = () => screen.queryByRole("button", { name: /resend/i });

    it.each([
      ["a visitor who is not signed in", signedOut],
      ["an account that still has to confirm its address", unconfirmedAccount],
    ])("is offered to %s", async (_who, session) => {
      mockUseSession.mockReturnValue(session);

      await open(withLink);
      await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));

      expect(resend()).toBeInTheDocument();
    });

    it.each([
      ["a signed-in account with a confirmed address", confirmedAccount],
      [
        "a session that is still loading",
        { data: undefined, status: "loading" },
      ],
    ])("is not offered to %s", async (_who, session) => {
      mockUseSession.mockReturnValue(session);

      await open(withLink);
      await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));

      expect(resend()).toBeNull();
      expect(button(/sign ?out/i)).toBeInTheDocument();
    });

    it("asks for a new link for the address in the form", async () => {
      const user = userEvent.setup();
      await open(withLink);
      await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));

      await user.click(button(/resend/i));

      await waitFor(() => {
        expect(mockResend).toHaveBeenCalledWith("new@b.example");
      });
    });
  });

  it("leaves for the sign-in page when a confirmed account opens it without a link", async () => {
    mockUseSession.mockReturnValue(confirmedAccount);

    await open("");

    await waitFor(() => {
      expect(mockRouterReplace).toHaveBeenCalledWith("/signin");
    });
    expect(screen.queryByTestId("verify-email-page-title")).toBeNull();
    expect(mockVerifyEmail).not.toHaveBeenCalled();
  });
});
