import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { signIn } = vi.hoisted(() => ({ signIn: vi.fn() }));
vi.mock("next-auth/react", () => ({ signIn }));
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values?.name ? `${key}:${values.name}` : key,
}));

import { LdapSignInDialog } from "./LdapSignInDialog";

const provider = { id: "p1", name: "Corp Directory" };
const PASSWORD = "correct horse battery staple";

function open(overrides: Partial<Parameters<typeof LdapSignInDialog>[0]> = {}) {
  const props = {
    provider,
    onClose: vi.fn(),
    onSignedIn: vi.fn().mockResolvedValue(undefined),
    beforeSignIn: vi.fn(),
    ...overrides,
  };
  render(<LdapSignInDialog {...props} />);
  return props;
}
const type = (username: string, password: string) => {
  fireEvent.change(screen.getByTestId("ldap-username-input"), {
    target: { value: username },
  });
  fireEvent.change(screen.getByTestId("ldap-password-input"), {
    target: { value: password },
  });
};
const submit = () => fireEvent.click(screen.getByTestId("ldap-signin-submit"));
const passwordField = () =>
  screen.getByTestId("ldap-password-input") as HTMLInputElement;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("LdapSignInDialog", () => {
  it("is named after the directory and stays closed without one", () => {
    const { unmount } = render(
      <LdapSignInDialog
        provider={null}
        onClose={vi.fn()}
        onSignedIn={vi.fn()}
      />
    );
    expect(screen.queryByTestId("ldap-signin-dialog")).toBeNull();
    unmount();
    open();
    expect(
      screen.getByText("auth.signin.sso.samlProvider:Corp Directory")
    ).toBeInTheDocument();
  });

  it("cannot be submitted without a username and a password", () => {
    open();
    expect(screen.getByTestId("ldap-signin-submit")).toBeDisabled();
    type("alice", "");
    expect(screen.getByTestId("ldap-signin-submit")).toBeDisabled();
    type("  ", PASSWORD);
    expect(screen.getByTestId("ldap-signin-submit")).toBeDisabled();
    type("alice", PASSWORD);
    expect(screen.getByTestId("ldap-signin-submit")).toBeEnabled();
  });

  it("signs in through the chosen directory and moves on", async () => {
    signIn.mockResolvedValue({ ok: true, error: null });
    const props = open();
    type(" alice ", PASSWORD);
    submit();
    await waitFor(() => expect(props.onSignedIn).toHaveBeenCalled());
    expect(props.beforeSignIn).toHaveBeenCalled();
    expect(signIn).toHaveBeenCalledWith("ldap", {
      redirect: false,
      providerId: "p1",
      username: "alice",
      password: PASSWORD,
    });
    expect(screen.queryByTestId("ldap-signin-error")).toBeNull();
  });

  it.each([
    ["LDAP_SIGNIN_FAILED", "common.errors.invalidCredentials"],
    ["CredentialsSignin", "common.errors.invalidCredentials"],
    ["LDAP_RATE_LIMITED", "auth.signin.passkey.tooManyRequests"],
    ["LDAP_UNAVAILABLE", "auth.signin.ldap.unavailable"],
    ["LDAP_NO_EMAIL", "auth.signin.ldap.noEmail"],
    ["LDAP_NO_ACCOUNT", "auth.signin.ldap.noAccount"],
    ["LDAP_ACCOUNT_DISABLED", "auth.signin.ldap.accountDisabled"],
    ["LDAP_DOMAIN_NOT_ALLOWED", "auth.signin.ldap.domainNotAllowed"],
  ])("explains %s and forgets the password", async (code, message) => {
    signIn.mockResolvedValue({ ok: false, error: code });
    const props = open();
    type("alice", PASSWORD);
    submit();
    expect(await screen.findByTestId("ldap-signin-error")).toHaveTextContent(
      message
    );
    expect(passwordField().value).toBe("");
    expect(props.onSignedIn).not.toHaveBeenCalled();
  });

  it("says the directory is unavailable when the request itself fails", async () => {
    signIn.mockRejectedValue(new Error("network down"));
    open();
    type("alice", PASSWORD);
    submit();
    expect(await screen.findByTestId("ldap-signin-error")).toHaveTextContent(
      "auth.signin.ldap.unavailable"
    );
    expect(passwordField().value).toBe("");
  });

  it("clears what was typed when it is cancelled", () => {
    const props = open();
    type("alice", PASSWORD);
    fireEvent.click(screen.getByText("common.cancel"));
    expect(props.onClose).toHaveBeenCalled();
    expect(passwordField().value).toBe("");
  });
});
