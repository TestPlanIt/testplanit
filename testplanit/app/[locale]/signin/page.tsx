"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import type { NextPage } from "next";
import { signIn } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "~/lib/navigation";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { SsoProviderType } from "~/zenstack/models";
import { useForm } from "react-hook-form";
import { z } from "zod/v4";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { HelpPopover } from "@/components/ui/help-popover";
import { Input } from "@/components/ui/input";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import {
  browserSupportsWebAuthn,
  startAuthentication,
} from "@simplewebauthn/browser";
import {
  Asterisk,
  Fingerprint,
  InfoIcon,
  LinkIcon,
  Loader2,
  Mail,
  Shield,
} from "lucide-react";
import { siApple, siGoogle } from "simple-icons";
import { Link } from "~/lib/navigation";
import { TestPlanItLogo } from "@/components/TestPlanItLogo";
import { apiFetch, stripBasePath, withBasePath } from "~/lib/basePath";
import { callbackPathInBrowser } from "~/lib/redirectPath";
import { clientCookie } from "~/lib/auth/cookieScope";
import { clearSessionCookies } from "~/lib/auth/clearSessionCookies";
import { PasswordlessEmailFlow } from "@/components/auth/PasswordlessEmailFlow";
import { LdapSignInDialog } from "./LdapSignInDialog";
import { LdapSignInForm } from "./LdapSignInForm";

const GoogleIcon = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor">
    <path d={siGoogle.path} />
  </svg>
);

const AppleIcon = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor">
    <path d={siApple.path} />
  </svg>
);

// Browser support never changes while the page is open; reading it through
// useSyncExternalStore keeps the server render and first client render equal.
const subscribeToNothing = () => () => {};
const passkeysUnsupportedOnServer = () => false;

const MicrosoftIcon = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor">
    <path d="M0 0h11.377v11.372H0zm12.623 0H24v11.372H12.623zM0 12.623h11.377V24H0zm12.623 0H24V24H12.623" />
  </svg>
);

// The confirmation page sends a visitor who has to sign in first here, with
// its own link as the way back. Only a rooted path counts, so the server
// render and the browser agree.
function returnsToEmailConfirmation(callbackUrl: string | null): boolean {
  if (!callbackUrl?.startsWith("/")) return false;
  const link = new URL(
    callbackPathInBrowser(callbackUrl),
    "http://path.invalid"
  );
  return (
    link.pathname === "/verify-email" &&
    Boolean(link.searchParams.get("email")) &&
    Boolean(link.searchParams.get("token"))
  );
}

const Signin: NextPage = () => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const confirmsEmailChange = returnsToEmailConfirmation(
    searchParams.get("callbackUrl")
  );
  const [submissionError, setSubmissionError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isSsoLoading, setIsSsoLoading] = useState<string | null>(null);
  const [isPasskeyLoading, setIsPasskeyLoading] = useState(false);
  const passkeySupported = useSyncExternalStore(
    subscribeToNothing,
    browserSupportsWebAuthn,
    passkeysUnsupportedOnServer
  );
  const [showDelayedLoader, setShowDelayedLoader] = useState(false);
  const [showMagicLinkInput, setShowMagicLinkInput] = useState(false);
  // The LDAP directory whose username and password form is open.
  const [ldapProvider, setLdapProvider] = useState<{
    id: string;
    name: string;
  } | null>(null);
  // Magic Link self-registration: whether an address with no account may
  // register. Unknown until the config answers.
  const [passwordlessConfig, setPasswordlessConfig] = useState<{
    selfRegistration: boolean;
  } | null>(null);
  const [adminEmail, setAdminEmail] = useState<string | null>(null);
  // Hidden until /api/admin-contact answers, so the line never flashes on
  // deployments that turned it off (SIGNIN_ADMIN_CONTACT=false).
  const [showAdminContact, setShowAdminContact] = useState(false);
  const [sessionCleared, setSessionCleared] = useState(false);
  // 2FA state
  const [show2FAInput, setShow2FAInput] = useState(false);
  const [pendingAuthToken, setPendingAuthToken] = useState<string | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState("");
  const [is2FALoading, setIs2FALoading] = useState(false);
  const [useBackupCode, setUseBackupCode] = useState(false);
  const t = useTranslations();
  const tCommon = useTranslations("common");

  // Clear any stale session cookies on page load to prevent 410 errors
  // This must happen before any authenticated API calls are made
  // We use direct cookie manipulation instead of signOut() because signOut()
  // itself makes API calls that can fail with a corrupted session
  useEffect(() => {
    clearSessionCookies();
    setSessionCleared(true);
  }, []);

  // Fetch admin contact email (wait for session to be cleared first)
  useEffect(() => {
    if (!sessionCleared) return;
    apiFetch("/api/admin-contact")
      .then((res) => res.json())
      .then((data) => {
        setShowAdminContact(data.enabled !== false);
        setAdminEmail(data.email ?? null);
      })
      .catch(() => {
        setShowAdminContact(true);
        setAdminEmail(null);
      });
  }, [sessionCleared]);

  // Whether Magic Link self-registration is on (read at run time, since
  // prebuilt images cannot bake in NEXT_PUBLIC_* values). Anything other than
  // a clear yes means off.
  useEffect(() => {
    if (!sessionCleared) return;
    apiFetch("/api/auth/passwordless/config")
      .then((res) => res.json())
      .then((data) =>
        setPasswordlessConfig({
          selfRegistration: data?.selfRegistration === true,
        })
      )
      .catch(() => setPasswordlessConfig({ selfRegistration: false }));
  }, [sessionCleared]);
  const selfRegistration = passwordlessConfig?.selfRegistration === true;

  // Check for error query parameter
  useEffect(() => {
    const error = searchParams.get("error");
    if (error === "AccessDenied") {
      setSubmissionError(t("auth.errors.accessDenied"));
    } else if (error === "Configuration") {
      setSubmissionError(t("auth.errors.configuration"));
    } else if (error === "Verification") {
      setSubmissionError(t("auth.errors.verification"));
    } else if (error === "SessionEnded") {
      setSubmissionError(t("auth.errors.sessionEnded"));
    } else if (error) {
      // Generic error fallback
      setSubmissionError(t("common.errors.invalidCredentials"));
    }
  }, [searchParams, t]);

  // Fetch ALL SSO providers (we need all to check forceSso)
  // Sort by name at the database level to help with SAML providers
  const { data: registrationSettings, isSuccess: registrationSettingsLoaded } =
    useClientQueries(schema).registrationSettings.useFindFirst(undefined, {
      enabled: sessionCleared,
    });

  // Wait for session to be cleared before fetching to prevent 410 errors with stale sessions
  const { data: ssoProviders, isLoading: isLoadingSsoProviders } =
    useClientQueries(schema).ssoProvider.useFindMany(
      {
        include: { samlConfig: true },
        orderBy: { name: "asc" },
      },
      {
        enabled: sessionCleared,
      }
    );

  // Filter for configured providers only and sort by priority
  const configuredProviders =
    ssoProviders
      ?.filter((provider) => {
        if (provider.type === SsoProviderType.GOOGLE) {
          // Google OAuth credentials are configured via the admin UI
          return provider.enabled;
        }
        if (provider.type === SsoProviderType.SAML) {
          return provider.enabled && provider.samlConfig;
        }
        if (provider.type === SsoProviderType.APPLE) {
          // Apple Sign In credentials are configured via the admin UI
          return provider.enabled;
        }
        if (provider.type === SsoProviderType.MICROSOFT) {
          // Microsoft SSO credentials are configured via the admin UI
          return provider.enabled;
        }
        if (provider.type === SsoProviderType.MAGIC_LINK) {
          // Magic Link requires email server configuration
          return provider.enabled;
        }
        if (provider.type === SsoProviderType.LDAP) {
          // A directory is configured in the admin UI before it is enabled
          return provider.enabled;
        }
        return false;
      })
      .sort((a, b) => {
        // Define sort order: Google, Apple, Microsoft, SAML providers, then Magic Link last
        const typeOrder = {
          [SsoProviderType.GOOGLE]: 1,
          [SsoProviderType.APPLE]: 2,
          [SsoProviderType.MICROSOFT]: 3,
          [SsoProviderType.SAML]: 4,
          [SsoProviderType.LDAP]: 4,
          [SsoProviderType.MAGIC_LINK]: 5,
        };

        const orderA = typeOrder[a.type] || 999;
        const orderB = typeOrder[b.type] || 999;

        // Sort by type order (name is already sorted by database)
        return orderA - orderB;
      }) || [];

  // Check if force SSO is enabled (same logic as admin page)
  const forceSsoEnabled =
    ssoProviders?.some((provider) => provider.forceSso) || false;

  const magicLinkButtonLabel = selfRegistration
    ? t("auth.signin.magicLink.continueWithEmail")
    : t("auth.signin.sso.magicLink");

  // With only provider buttons (Force SSO) and self-registration on, the
  // email field sits in the card instead of behind the Magic Link button.
  // The button waits for the config so it never turns into the form.
  const magicLinkEnabled = configuredProviders.some(
    (provider) => provider.type === SsoProviderType.MAGIC_LINK
  );
  const showInlineEmailFlow = magicLinkEnabled && selfRegistration;
  const forceSsoButtonProviders = configuredProviders.filter(
    (provider) =>
      provider.type !== SsoProviderType.MAGIC_LINK ||
      (passwordlessConfig !== null && !selfRegistration)
  );

  // Under Force SSO, a directory that is the only way to sign in has its
  // username and password fields in the card instead of behind a button.
  const onlyLdapProvider =
    forceSsoEnabled &&
    configuredProviders.length === 1 &&
    configuredProviders[0].type === SsoProviderType.LDAP
      ? configuredProviders[0]
      : null;

  // Shown only once the settings have answered, so the button never flashes
  // on installs that switched passkeys off.
  const showPasskey =
    passkeySupported &&
    registrationSettingsLoaded &&
    registrationSettings?.allowPasskeys !== false;

  // Delayed loading state to prevent loader flash
  // Show loader after 500ms if we're still loading SSO providers or waiting for session to clear
  const isStillLoading = !sessionCleared || isLoadingSsoProviders;
  useEffect(() => {
    if (isStillLoading) {
      const timer = setTimeout(() => {
        setShowDelayedLoader(true);
      }, 500);

      return () => {
        clearTimeout(timer);
        setShowDelayedLoader(false);
      };
    } else {
      setShowDelayedLoader(false);
    }
  }, [isStillLoading]);

  const FormSchema = z.object({
    email: z
      .email({ message: t("common.errors.emailInvalid") })
      .min(1, { message: t("common.errors.emailRequired") }),
    password: z.string().min(4, t("common.errors.passwordRequired")),
  });

  const form = useForm<z.infer<typeof FormSchema>>({
    resolver: standardSchemaResolver(FormSchema),
    defaultValues: {
      email: "",
      password: "",
    },
  });

  async function onSubmit(data: z.infer<typeof FormSchema>) {
    setIsLoading(true);
    setSubmissionError("");
    // Clear any existing session cookies first to ensure clean state
    clearSessionCookies();

    const result = await signIn("credentials", {
      redirect: false,
      email: data.email,
      password: data.password,
    });

    if (result?.ok) {
      // Get user preferences from session
      const response = await apiFetch("/api/auth/session");
      const session = await response.json();

      // Set language cookie if user has a locale preference
      if (session?.user?.preferences?.locale) {
        const urlLocale = session.user.preferences.locale.replace("_", "-");
        document.cookie = clientCookie("NEXT_LOCALE", urlLocale, [
          "max-age=31536000",
        ]);
      }

      // Redirect to callback URL if present, otherwise home
      // An unverified account goes to the verification page first; pushing
      // the callback URL here would race the header's own redirect and win.
      const isSSO =
        session?.user?.authMethod === "SSO" ||
        session?.user?.authMethod === "BOTH";
      if (!session?.user?.emailVerified && session?.user?.email && !isSSO) {
        router.push(
          "/verify-email?email=" + encodeURIComponent(session.user.email)
        );
        return;
      }

      const callbackUrl = callbackPathInBrowser(
        searchParams.get("callbackUrl")
      );
      router.push(stripBasePath(callbackUrl));
    } else if (result?.error === "EMAIL_NOT_VERIFIED") {
      router.push("/verify-email?email=" + encodeURIComponent(data.email));
    } else if (result?.error?.startsWith("2FA_REQUIRED:")) {
      // Extract pending auth token and show 2FA input
      const token = result.error.replace("2FA_REQUIRED:", "");
      setPendingAuthToken(token);
      setShow2FAInput(true);
      setIsLoading(false);
    } else if (result?.error?.startsWith("2FA_SETUP_REQUIRED:")) {
      // 2FA is required by system but user hasn't set it up - redirect to setup page
      const token = result.error.replace("2FA_SETUP_REQUIRED:", "");
      router.push(`/auth/two-factor-setup?token=${encodeURIComponent(token)}`);
    } else {
      setSubmissionError(t("common.errors.invalidCredentials"));
      setIsLoading(false);
    }
  }

  async function handle2FASubmit() {
    if (!pendingAuthToken || !twoFactorCode) return;

    setIs2FALoading(true);
    setSubmissionError("");

    const result = await signIn("credentials", {
      redirect: false,
      pendingAuthToken,
      twoFactorToken: twoFactorCode,
    });

    if (result?.ok) {
      // Get user preferences from session
      const response = await apiFetch("/api/auth/session");
      const session = await response.json();

      // Set language cookie if user has a locale preference
      if (session?.user?.preferences?.locale) {
        const urlLocale = session.user.preferences.locale.replace("_", "-");
        document.cookie = clientCookie("NEXT_LOCALE", urlLocale, [
          "max-age=31536000",
        ]);
      }

      // Redirect to callback URL if present, otherwise home
      const callbackUrl = callbackPathInBrowser(
        searchParams.get("callbackUrl")
      );
      router.push(stripBasePath(callbackUrl));
    } else {
      setSubmissionError(
        t("auth.errors.invalid2FACode") || "Invalid verification code"
      );
      setIs2FALoading(false);
    }
  }

  function cancel2FA() {
    setShow2FAInput(false);
    setPendingAuthToken(null);
    setTwoFactorCode("");
    setSubmissionError("");
  }

  async function handleSsoSignIn(provider: any) {
    if (provider.type === SsoProviderType.MAGIC_LINK) {
      // Show Magic Link email input
      setShowMagicLinkInput(true);
      return;
    }
    if (provider.type === SsoProviderType.LDAP) {
      setSubmissionError("");
      setLdapProvider({ id: provider.id, name: provider.name });
      return;
    }

    setIsSsoLoading(provider.id);
    try {
      // Clear any existing session cookies first to ensure clean state
      clearSessionCookies();
      // Small delay to ensure cookies are fully cleared before making API calls
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Get callback URL from search params, default to "/"
      const callbackUrl = callbackPathInBrowser(
        searchParams.get("callbackUrl")
      );

      if (provider.type === SsoProviderType.GOOGLE) {
        await signIn("google", { callbackUrl: withBasePath(callbackUrl) });
      } else if (provider.type === SsoProviderType.APPLE) {
        await signIn("apple", { callbackUrl: withBasePath(callbackUrl) });
      } else if (provider.type === SsoProviderType.MICROSOFT) {
        await signIn("azure-ad", { callbackUrl: withBasePath(callbackUrl) });
      } else if (provider.type === SsoProviderType.SAML) {
        // Redirect to SAML login endpoint
        window.location.href = withBasePath(
          `/api/auth/saml/login/${provider.id}`
        );
      }
    } catch (error) {
      console.error("SSO sign-in error:", error);
      setIsSsoLoading(null);
    }
  }

  // Shared post-sign-in handling (locale cookie + redirect), mirroring the
  // credentials flow above.
  async function completeSignedInRedirect() {
    const response = await apiFetch("/api/auth/session");
    const session = await response.json();
    if (session?.user?.preferences?.locale) {
      const urlLocale = session.user.preferences.locale.replace("_", "-");
      document.cookie = clientCookie("NEXT_LOCALE", urlLocale, [
        "max-age=31536000",
      ]);
    }
    const callbackUrl = callbackPathInBrowser(searchParams.get("callbackUrl"));
    router.push(stripBasePath(callbackUrl));
  }

  async function handlePasskeySignIn() {
    setSubmissionError("");
    setIsPasskeyLoading(true);
    try {
      clearSessionCookies();
      const res = await apiFetch("/api/auth/passkey/authenticate/options", {
        method: "POST",
      });
      if (res.status === 429) {
        setSubmissionError(t("auth.signin.passkey.tooManyRequests"));
        return;
      }
      const body = res.ok ? await res.json() : null;
      if (!body?.enabled) {
        setSubmissionError(
          body?.reason === "address_mismatch"
            ? t("auth.signin.passkey.addressMismatch")
            : t("auth.signin.passkey.unavailable")
        );
        return;
      }

      let assertion;
      try {
        assertion = await startAuthentication({ optionsJSON: body.options });
      } catch (error) {
        // Dismissing the browser's prompt is not an error worth reporting.
        const dismissed =
          error instanceof Error &&
          (error.name === "NotAllowedError" || error.name === "AbortError");
        if (!dismissed) {
          setSubmissionError(t("auth.signin.passkey.failed"));
        }
        return;
      }

      const result = await signIn("passkey", {
        redirect: false,
        response: JSON.stringify(assertion),
        challengeToken: body.challengeToken,
      });
      if (result?.ok && !result.error) {
        await completeSignedInRedirect();
        return;
      }
      switch (result?.error) {
        case "PASSKEY_RATE_LIMITED":
          setSubmissionError(t("auth.signin.passkey.tooManyRequests"));
          break;
        case "PASSKEY_UNAVAILABLE":
          setSubmissionError(t("auth.signin.passkey.unavailable"));
          break;
        default:
          setSubmissionError(t("auth.signin.passkey.failed"));
      }
    } catch (error) {
      console.error("Passkey sign-in error:", error);
      setSubmissionError(t("auth.signin.passkey.failed"));
    } finally {
      setIsPasskeyLoading(false);
    }
  }

  return (
    <div className="flex items-center justify-center">
      <Card className="w-3/4">
        <CardHeader className="flex w-full flex-col items-center justify-center">
          <div className="flex items-center py-5">
            <TestPlanItLogo className="h-10 lg:h-13" />
          </div>
          <CardTitle className="flex scroll-m-20 py-5 tracking-tight text-primary lg:text-3xl">
            {t("common.actions.signIn")}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col items-center justify-center">
          {confirmsEmailChange && (
            <Alert
              role="status"
              className="mb-4 w-full sm:w-1/2"
              data-testid="signin-confirm-email-notice"
            >
              <InfoIcon className="h-4 w-4" />
              <AlertDescription>
                {t("auth.signin.confirmEmailChange")}
              </AlertDescription>
            </Alert>
          )}
          {/* Show error message prominently at the top */}
          {submissionError && (
            <div className="mb-4 w-1/2 rounded-md border border-destructive bg-destructive/10 p-3">
              <p className="text-center text-sm text-destructive">
                {submissionError}
              </p>
            </div>
          )}
          {(!sessionCleared || isLoadingSsoProviders) && showDelayedLoader ? (
            <div className="flex w-1/2 flex-col items-center justify-center space-y-6 py-8">
              <Loader2 className="h-8 w-8 animate-spin" />
              <p className="text-center text-muted-foreground">
                {tCommon("loading")}
              </p>
            </div>
          ) : !sessionCleared || isLoadingSsoProviders ? (
            // Show nothing during the 500ms delay
            <div className="flex w-1/2 flex-col items-center justify-center space-y-6 py-8">
              {/* Invisible placeholder to prevent layout shift */}
            </div>
          ) : !forceSsoEnabled ? (
            <Form {...form}>
              <form
                className="w-1/2 space-y-6"
                onSubmit={form.handleSubmit(onSubmit)}
              >
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {t("common.fields.email")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                        <HelpPopover helpKey="user.email" tabIndex={4} />
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder={t("common.placeholders.email")}
                          data-testid="email-input"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {t("common.fields.password")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                        <HelpPopover helpKey="user.password" tabIndex={5} />
                      </FormLabel>
                      <FormControl>
                        <Input
                          type="password"
                          data-testid="password-input"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <div className="flex flex-col items-start justify-center">
                  <Button
                    type="submit"
                    data-testid="signin-button"
                    disabled={isLoading}
                  >
                    {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                    {isLoading ? tCommon("loading") : tCommon("actions.signIn")}
                  </Button>
                </div>

                {/* Passkey and SSO options */}
                {(showPasskey || configuredProviders.length > 0) && (
                  <>
                    <div className="relative">
                      <div className="absolute inset-0 flex items-center">
                        <span className="w-full border-t" />
                      </div>
                      <div className="relative flex justify-center text-xs uppercase">
                        <span className="bg-background px-2 text-muted-foreground">
                          {t("common.or")}
                        </span>
                      </div>
                    </div>

                    <div className="min-w-fit space-y-2">
                      {showPasskey && (
                        <Button
                          type="button"
                          variant="outline"
                          className="w-full shrink-0"
                          onClick={handlePasskeySignIn}
                          disabled={isPasskeyLoading}
                          data-testid="passkey-signin-button"
                        >
                          {isPasskeyLoading ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Fingerprint className="h-4 w-4" />
                          )}
                          {isPasskeyLoading
                            ? tCommon("loading")
                            : t("auth.signin.passkey.signIn")}
                        </Button>
                      )}
                      {configuredProviders.map((provider) => (
                        <Button
                          key={provider.id}
                          type="button"
                          variant="outline"
                          className="w-full shrink-0"
                          onClick={() => handleSsoSignIn(provider)}
                          disabled={isSsoLoading === provider.id}
                        >
                          {isSsoLoading === provider.id ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : provider.type === SsoProviderType.GOOGLE ? (
                            <GoogleIcon className="h-4 w-4" />
                          ) : provider.type === SsoProviderType.APPLE ? (
                            <AppleIcon className="h-4 w-4" />
                          ) : provider.type === SsoProviderType.MICROSOFT ? (
                            <MicrosoftIcon className="h-4 w-4" />
                          ) : provider.type === SsoProviderType.MAGIC_LINK ? (
                            <Mail className="h-4 w-4" />
                          ) : (
                            <Shield className="h-4 w-4" />
                          )}
                          {isSsoLoading === provider.id
                            ? tCommon("loading")
                            : provider.type === SsoProviderType.GOOGLE
                              ? t("auth.signin.sso.googleOAuth")
                              : provider.type === SsoProviderType.APPLE
                                ? t("auth.signin.sso.apple")
                                : provider.type === SsoProviderType.MICROSOFT
                                  ? t("auth.signin.sso.microsoft")
                                  : provider.type === SsoProviderType.MAGIC_LINK
                                    ? magicLinkButtonLabel
                                    : t("auth.signin.sso.samlProvider", {
                                        name: provider.name,
                                      })}
                        </Button>
                      ))}
                    </div>
                  </>
                )}

                {registrationSettings?.allowOpenRegistration !== false && (
                  <div className="text-center text-sm">
                    {t("common.or")}{" "}
                    <Link href="/signup" className="group underline">
                      {t("auth.signin.createAccount")}
                      <LinkIcon className="ms-1 inline h-4 w-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
                    </Link>
                  </div>
                )}
              </form>
            </Form>
          ) : onlyLdapProvider ? (
            <div className="w-1/2 space-y-6">
              <p
                className="text-center text-sm text-muted-foreground"
                data-testid="ldap-signin-directory"
              >
                {t("auth.signin.ldap.description", {
                  name: onlyLdapProvider.name,
                })}
              </p>
              <LdapSignInForm
                key={onlyLdapProvider.id}
                layout="inline"
                providerId={onlyLdapProvider.id}
                onSignedIn={completeSignedInRedirect}
                beforeSignIn={() => {
                  setSubmissionError("");
                  clearSessionCookies();
                }}
              />
            </div>
          ) : (
            <div className="w-1/2 space-y-6">
              {forceSsoButtonProviders.length > 0 && (
                <div className="space-y-2">
                  {forceSsoButtonProviders.map((provider) => (
                    <Button
                      key={provider.id}
                      type="button"
                      variant="outline"
                      className="w-full"
                      onClick={() => handleSsoSignIn(provider)}
                      disabled={isSsoLoading === provider.id}
                    >
                      {isSsoLoading === provider.id ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : provider.type === SsoProviderType.GOOGLE ? (
                        <GoogleIcon className="h-4 w-4" />
                      ) : provider.type === SsoProviderType.APPLE ? (
                        <AppleIcon className="h-4 w-4" />
                      ) : provider.type === SsoProviderType.MICROSOFT ? (
                        <MicrosoftIcon className="h-4 w-4" />
                      ) : provider.type === SsoProviderType.MAGIC_LINK ? (
                        <Mail className="h-4 w-4" />
                      ) : (
                        <Shield className="h-4 w-4" />
                      )}
                      {isSsoLoading === provider.id
                        ? tCommon("loading")
                        : provider.type === SsoProviderType.GOOGLE
                          ? t("auth.signin.sso.googleOAuth")
                          : provider.type === SsoProviderType.APPLE
                            ? t("auth.signin.sso.apple")
                            : provider.type === SsoProviderType.MICROSOFT
                              ? t("auth.signin.sso.microsoft")
                              : provider.type === SsoProviderType.MAGIC_LINK
                                ? magicLinkButtonLabel
                                : t("auth.signin.sso.samlProvider", {
                                    name: provider.name,
                                  })}
                    </Button>
                  ))}
                </div>
              )}
              {showInlineEmailFlow && (
                <>
                  {forceSsoButtonProviders.length > 0 && (
                    <div className="relative">
                      <div className="absolute inset-0 flex items-center">
                        <span className="w-full border-t" />
                      </div>
                      <div className="relative flex justify-center text-xs uppercase">
                        <span className="bg-background px-2 text-muted-foreground">
                          {t("common.or")}
                        </span>
                      </div>
                    </div>
                  )}
                  <PasswordlessEmailFlow
                    layout="inline"
                    selfRegistration
                    callbackUrl={callbackPathInBrowser(
                      searchParams.get("callbackUrl")
                    )}
                    onSignedIn={completeSignedInRedirect}
                  />
                </>
              )}
            </div>
          )}

          {/* Trouble signing in message */}
          {sessionCleared && !isLoadingSsoProviders && showAdminContact && (
            <div
              className="mt-6 w-full text-center text-sm text-muted-foreground"
              data-testid="signin-admin-contact"
            >
              {t("auth.signin.troubleSigningIn")}{" "}
              {adminEmail ? (
                <a
                  href={`mailto:${adminEmail}`}
                  className="underline hover:text-primary"
                >
                  {t("auth.signin.contactAdmin")}
                </a>
              ) : (
                <span>{t("auth.signin.contactAdmin")}</span>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Magic Link Email Input Dialog */}
      <Dialog open={showMagicLinkInput} onOpenChange={setShowMagicLinkInput}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>
              {selfRegistration
                ? t("auth.signin.magicLink.continueWithEmail")
                : t("auth.signin.sso.magicLink")}
            </DialogTitle>
            <DialogDescription>
              {selfRegistration
                ? t("auth.signin.magicLink.descriptionSelfRegistration")
                : t("auth.signin.magicLink.description")}
            </DialogDescription>
          </DialogHeader>
          <PasswordlessEmailFlow
            layout="dialog"
            selfRegistration={selfRegistration}
            callbackUrl={callbackPathInBrowser(searchParams.get("callbackUrl"))}
            onSignedIn={completeSignedInRedirect}
            onClose={() => setShowMagicLinkInput(false)}
          />
        </DialogContent>
      </Dialog>

      <LdapSignInDialog
        provider={ldapProvider}
        onClose={() => setLdapProvider(null)}
        onSignedIn={completeSignedInRedirect}
        beforeSignIn={clearSessionCookies}
      />

      {/* 2FA Verification Dialog */}
      <Dialog open={show2FAInput} onOpenChange={(open) => !open && cancel2FA()}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5" />
              {t("auth.signin.twoFactor.title")}
            </DialogTitle>
            <DialogDescription>
              {t("auth.signin.twoFactor.description")}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-4">
            {submissionError && (
              <div className="rounded-md border border-destructive bg-destructive/10 p-3">
                <p className="text-center text-sm text-destructive">
                  {submissionError}
                </p>
              </div>
            )}

            <div className="space-y-2">
              <label className="flex items-center text-sm font-medium">
                {useBackupCode
                  ? t("auth.twoFactorVerify.backupCodeLabel")
                  : t("auth.twoFactorSetup.verifyLabel")}
                <sup>
                  <Asterisk className="h-3 w-3 text-destructive" />
                </sup>
              </label>
              {useBackupCode ? (
                <Input
                  type="text"
                  placeholder="XXXXXXXX"
                  value={twoFactorCode}
                  onChange={(e) =>
                    setTwoFactorCode(e.target.value.toUpperCase().slice(0, 8))
                  }
                  className="text-center font-mono text-lg tracking-widest"
                  autoComplete="one-time-code"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && twoFactorCode.length === 8) {
                      void handle2FASubmit();
                    }
                  }}
                />
              ) : (
                <div className="flex justify-center">
                  <InputOTP
                    maxLength={6}
                    value={twoFactorCode}
                    onChange={(value) => setTwoFactorCode(value)}
                    onComplete={() => handle2FASubmit()}
                    autoFocus
                  >
                    <InputOTPGroup>
                      <InputOTPSlot index={0} />
                      <InputOTPSlot index={1} />
                      <InputOTPSlot index={2} />
                      <InputOTPSlot index={3} />
                      <InputOTPSlot index={4} />
                      <InputOTPSlot index={5} />
                    </InputOTPGroup>
                  </InputOTP>
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  setUseBackupCode(!useBackupCode);
                  setTwoFactorCode("");
                }}
                className="w-full text-center text-xs text-primary hover:underline"
              >
                {useBackupCode
                  ? t("auth.twoFactorVerify.useAuthenticator")
                  : t("auth.twoFactorVerify.useBackupCode")}
              </button>
            </div>
          </div>

          <DialogFooter className="flex gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={cancel2FA}
              disabled={is2FALoading}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="button"
              onClick={handle2FASubmit}
              disabled={
                is2FALoading || twoFactorCode.length < (useBackupCode ? 8 : 6)
              }
            >
              {is2FALoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {tCommon("loading")}
                </>
              ) : (
                tCommon("actions.verify")
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Signin;
