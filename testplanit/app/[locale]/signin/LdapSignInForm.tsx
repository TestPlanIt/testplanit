"use client";

import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2 } from "lucide-react";
import { signIn } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { LDAP_ERRORS, LDAP_PROVIDER_ID } from "~/lib/auth/ldapConstants";

interface LdapSignInFormProps {
  /** The directory that checks the password. */
  providerId: string | undefined;
  /** Inside the directory's dialog, or inline in the sign-in card. */
  layout: "dialog" | "inline";
  /** Called once the session exists, to move on to the app. */
  onSignedIn: () => Promise<void>;
  /** Clears any earlier session before a new sign-in. */
  beforeSignIn?: () => void;
  /** Dialog layout: closes the dialog. */
  onCancel?: () => void;
}

/**
 * Username and password for one LDAP directory. The password goes to the
 * app's directory check and is not kept in the page after the attempt.
 */
export function LdapSignInForm({
  providerId,
  layout,
  onSignedIn,
  beforeSignIn,
  onCancel,
}: LdapSignInFormProps) {
  const t = useTranslations();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  const cancel = () => {
    setUsername("");
    setPassword("");
    setError("");
    onCancel?.();
  };

  const messageFor = (code: string | null | undefined): string => {
    switch (code) {
      case LDAP_ERRORS.rate_limited:
        return t("auth.signin.passkey.tooManyRequests");
      case LDAP_ERRORS.unavailable:
        return t("auth.signin.ldap.unavailable");
      case LDAP_ERRORS.no_email:
        return t("auth.signin.ldap.noEmail");
      case LDAP_ERRORS.no_account:
        return t("auth.signin.ldap.noAccount");
      case LDAP_ERRORS.account_disabled:
        return t("auth.signin.ldap.accountDisabled");
      case LDAP_ERRORS.domain_not_allowed:
        return t("auth.signin.ldap.domainNotAllowed");
      default:
        return t("common.errors.invalidCredentials");
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!providerId || !username.trim() || !password) return;
    setError("");
    setIsLoading(true);
    try {
      beforeSignIn?.();
      const result = await signIn(LDAP_PROVIDER_ID, {
        redirect: false,
        providerId,
        username: username.trim(),
        password,
      });
      if (result?.ok && !result.error) {
        setPassword("");
        await onSignedIn();
        return;
      }
      setPassword("");
      setError(messageFor(result?.error));
    } catch (signInError) {
      console.error("LDAP sign-in error:", signInError);
      setPassword("");
      setError(t("auth.signin.ldap.unavailable"));
    } finally {
      setIsLoading(false);
    }
  };

  const submitButton = (
    <Button
      type="submit"
      className={layout === "inline" ? "w-full" : undefined}
      disabled={isLoading || !username.trim() || !password}
      data-testid="ldap-signin-submit"
    >
      {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
      {t("common.actions.signIn")}
    </Button>
  );

  return (
    <form
      onSubmit={submit}
      className="space-y-4"
      data-testid="ldap-signin-form"
    >
      {error && (
        <div
          className="rounded-md border border-destructive bg-destructive/10 p-3"
          data-testid="ldap-signin-error"
          role="alert"
        >
          <p className="text-sm text-destructive">{error}</p>
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor="ldap-username">
          {t("admin.integrations.config.username")}
        </Label>
        <Input
          id="ldap-username"
          data-testid="ldap-username-input"
          autoComplete="username"
          autoCapitalize="none"
          autoFocus
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          disabled={isLoading}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="ldap-password">{t("common.fields.password")}</Label>
        <Input
          id="ldap-password"
          data-testid="ldap-password-input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={isLoading}
        />
      </div>
      {layout === "dialog" ? (
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={cancel}
            disabled={isLoading}
          >
            {t("common.cancel")}
          </Button>
          {submitButton}
        </DialogFooter>
      ) : (
        submitButton
      )}
    </form>
  );
}
