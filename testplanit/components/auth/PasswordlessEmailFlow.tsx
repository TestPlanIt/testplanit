"use client";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { Asterisk, Loader2, Mail } from "lucide-react";
import { getCsrfToken, signIn } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod/v4";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import { clearSessionCookies } from "~/lib/auth/clearSessionCookies";
import { apiFetch, withBasePath } from "~/lib/basePath";

/** Seconds before the same browser may ask for another email. */
const RESEND_COOLDOWN_SECONDS = 60;
/** Requests for one address after which the page suggests spam or another way in. */
const HINT_AFTER_REQUESTS = 3;

export interface PasswordlessEmailFlowProps {
  /** Inside the Magic Link dialog, or inline in the sign-in card. */
  layout: "dialog" | "inline";
  /** An address with no account may register through this flow. */
  selfRegistration: boolean;
  /** The app path to go to after signing in: no install prefix, no locale. */
  callbackUrl: string;
  /** Sets the locale cookie and redirects once signed in. */
  onSignedIn: () => Promise<void>;
  /** Dialog layout: closes the dialog. */
  onClose?: () => void;
}

/**
 * Magic Link sign-in by email: the request form, the check-your-email view
 * with the relay code entry, and "Already have a sign-in code?". Watches for
 * the sign-in completing in another tab of this browser.
 */
export function PasswordlessEmailFlow({
  layout,
  selfRegistration,
  callbackUrl,
  onSignedIn,
  onClose,
}: PasswordlessEmailFlowProps) {
  const t = useTranslations();
  const locale = useLocale();

  const [isSending, setIsSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [sentTo, setSentTo] = useState("");
  // Device-bound flow: id of the pending sign-in this browser requested.
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [error, setError] = useState("");
  // "Already have a code?" mode: code entry without client-side pending
  // state. The HttpOnly verifier cookie identifies the pending sign-in
  // server-side, so this works even after the dialog was closed and reopened.
  const [showCodeEntry, setShowCodeEntry] = useState(false);
  const [resendAt, setResendAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [requestCounts, setRequestCounts] = useState<Record<string, number>>(
    {}
  );

  const submitLabel = selfRegistration
    ? t("auth.signin.magicLink.continueWithEmail")
    : t("auth.signin.magicLink.sendLink");

  const schema = z.object({
    email: z.email({ message: t("common.errors.emailInvalid") }),
  });
  const form = useForm<z.infer<typeof schema>>({
    resolver: standardSchemaResolver(schema),
    defaultValues: { email: "" },
  });

  // Countdown until Resend is offered again.
  const resendSecondsLeft =
    resendAt === null ? 0 : Math.max(0, Math.ceil((resendAt - now) / 1000));
  useEffect(() => {
    if (resendAt === null || resendAt <= Date.now()) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [resendAt]);

  async function requestEmail(email: string): Promise<void> {
    setIsSending(true);
    setError("");
    try {
      // Clear any existing session cookies first to ensure clean state
      clearSessionCookies();
      // Small delay to ensure cookies are fully cleared before making API calls
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Device-bound links are the default (PASSWORDLESS_DEVICE_BOUND). Only
      // an explicit { enabled: false } selects the stock EmailProvider flow; a
      // failed request does not.
      let request: { enabled?: boolean; pendingId?: string } | null = null;
      let status: number | null = null;
      try {
        const csrfToken = await getCsrfToken();
        const res = await apiFetch("/api/auth/passwordless/request", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email,
            callbackUrl: withBasePath(callbackUrl),
            csrfToken,
            locale,
          }),
        });
        if (res.ok) {
          request = await res.json();
        } else {
          status = res.status;
        }
      } catch (requestError) {
        console.error("Passwordless request error:", requestError);
      }

      if (request?.enabled === true) {
        setPendingId(request.pendingId ?? null);
      } else if (request?.enabled === false) {
        await signIn("email", {
          email,
          redirect: false,
          callbackUrl: withBasePath(callbackUrl),
        });
      } else {
        setError(
          status === 429
            ? t("auth.signin.passwordless.tooManyRequests")
            : t("auth.signin.magicLink.error")
        );
        return;
      }

      // Always show success message regardless of result
      // This prevents email enumeration attacks
      setSent(true);
      setSentTo(email);
      setResendAt(Date.now() + RESEND_COOLDOWN_SECONDS * 1000);
      setNow(Date.now());
      const key = email.trim().toLowerCase();
      setRequestCounts((counts) => ({
        ...counts,
        [key]: (counts[key] ?? 0) + 1,
      }));
    } catch (flowError) {
      console.error("Magic Link error:", flowError);
      // Still show success message even on error to prevent enumeration
      setSent(true);
      setSentTo(email);
    } finally {
      setIsSending(false);
    }
  }

  async function verifyCode() {
    if (isVerifying) return;
    const normalized = code.replace(/[\s-]/g, "");
    if (normalized.length < 8) return;

    setIsVerifying(true);
    setError("");

    // pendingId is optional: without it the server resolves the pending
    // sign-in from this browser's verifier cookie ("Already have a code?"
    // after the dialog was closed).
    const result = await signIn("passwordless-complete", {
      redirect: false,
      ...(pendingId ? { pendingId } : {}),
      code: normalized,
    });

    if (result?.ok) {
      await onSignedIn();
      return;
    }

    switch (result?.error) {
      case "PASSWORDLESS_EXPIRED":
        setError(t("auth.signin.passwordless.codeExpired"));
        break;
      case "PASSWORDLESS_LOCKED":
        setError(t("auth.signin.passwordless.tooManyAttempts"));
        break;
      case "PASSWORDLESS_NO_VERIFIER":
        setError(t("auth.signin.passwordless.windowLost"));
        break;
      default:
        setError(t("auth.signin.passwordless.invalidCode"));
    }
    setIsVerifying(false);
  }

  function switchEmail() {
    setSent(false);
    setPendingId(null);
    setCode("");
    setError("");
    setIsVerifying(false);
  }

  // While the device-bound waiting screen is up, watch for the sign-in
  // completing in another tab of this browser (user clicked the emailed link)
  // and advance this window too.
  useEffect(() => {
    if (!sent || !pendingId) return;
    const interval = setInterval(async () => {
      try {
        const res = await apiFetch("/api/auth/session");
        const session = await res.json();
        if (session?.user?.id) {
          clearInterval(interval);
          await onSignedIn();
        }
      } catch {
        // Transient network error — keep polling.
      }
    }, 3000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sent, pendingId]);

  const errorBox = error ? (
    <div className="rounded-md border border-destructive bg-destructive/10 p-3">
      <p className="text-center text-sm text-destructive">{error}</p>
    </div>
  ) : null;

  // Shared relay-code entry (error + OTP slots + verify button), used by both
  // the post-request waiting view and the standalone "Already have a code?"
  // view.
  const codeEntry = (
    <>
      {errorBox}
      <div className="space-y-2">
        <label className="flex items-center text-sm font-medium">
          {t("auth.signin.passwordless.codeLabel")}
          <sup>
            <Asterisk className="h-3 w-3 text-destructive" />
          </sup>
        </label>
        <div className="flex justify-center">
          <InputOTP
            maxLength={8}
            value={code}
            onChange={(value) => setCode(value.toUpperCase())}
            onComplete={() => void verifyCode()}
            pattern="^[a-zA-Z0-9]*$"
            pasteTransformer={(pasted) => pasted.replace(/[\s-]/g, "")}
            autoComplete="one-time-code"
            disabled={isVerifying}
            data-testid="passwordless-code-input"
          >
            <InputOTPGroup>
              <InputOTPSlot index={0} />
              <InputOTPSlot index={1} />
              <InputOTPSlot index={2} />
              <InputOTPSlot index={3} />
            </InputOTPGroup>
            <InputOTPSeparator />
            <InputOTPGroup>
              <InputOTPSlot index={4} />
              <InputOTPSlot index={5} />
              <InputOTPSlot index={6} />
              <InputOTPSlot index={7} />
            </InputOTPGroup>
          </InputOTP>
        </div>
      </div>
      <Button
        type="button"
        className="w-full"
        onClick={verifyCode}
        disabled={isVerifying || code.replace(/[\s-]/g, "").length < 8}
        data-testid="passwordless-verify-code-button"
      >
        {isVerifying ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("auth.signin.passwordless.verifying")}
          </>
        ) : (
          t("auth.signin.passwordless.verifyCode")
        )}
      </Button>
    </>
  );

  const closeButton =
    layout === "dialog" && onClose ? (
      <DialogFooter>
        <Button
          type="button"
          variant={pendingId || showCodeEntry ? "outline" : "default"}
          className="w-full"
          onClick={onClose}
          disabled={isVerifying}
        >
          {t("common.actions.close")}
        </Button>
      </DialogFooter>
    ) : null;

  if (!sent && showCodeEntry) {
    return (
      <>
        <div className="space-y-3 py-4">
          <p className="text-center text-sm text-muted-foreground">
            {t("auth.signin.passwordless.codeEntryDescription")}
          </p>
          {codeEntry}
          <button
            type="button"
            onClick={() => {
              setShowCodeEntry(false);
              setCode("");
              setError("");
            }}
            className="w-full text-center text-xs text-primary hover:underline"
          >
            {t("auth.signin.passwordless.backToRequest")}
          </button>
        </div>
        {closeButton}
      </>
    );
  }

  if (!sent) {
    return (
      <Form {...form}>
        <form
          onSubmit={form.handleSubmit((data) => requestEmail(data.email))}
          className="space-y-4"
          data-testid="passwordless-request-form"
        >
          {errorBox}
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
                </FormLabel>
                <FormControl>
                  <Input
                    type="email"
                    placeholder={t("auth.signin.magicLink.emailPlaceholder")}
                    disabled={isSending}
                    data-testid="passwordless-email-input"
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          {layout === "inline" && (
            <Button
              type="submit"
              className="w-full"
              disabled={isSending}
              data-testid="passwordless-submit-button"
            >
              {isSending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t("auth.signin.magicLink.sending")}
                </>
              ) : (
                <>
                  <Mail className="h-4 w-4" />
                  {submitLabel}
                </>
              )}
            </Button>
          )}
          <button
            type="button"
            onClick={() => {
              setShowCodeEntry(true);
              setError("");
            }}
            className="w-full text-center text-xs text-primary hover:underline"
            data-testid="passwordless-have-code-button"
          >
            {t("auth.signin.passwordless.haveCode")}
          </button>
          {layout === "dialog" && (
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
                disabled={isSending}
              >
                {t("auth.signin.magicLink.backToSignIn")}
              </Button>
              <Button
                type="submit"
                disabled={isSending}
                data-testid="passwordless-submit-button"
              >
                {isSending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t("auth.signin.magicLink.sending")}
                  </>
                ) : (
                  submitLabel
                )}
              </Button>
            </DialogFooter>
          )}
        </form>
      </Form>
    );
  }

  const requestCount = requestCounts[sentTo.trim().toLowerCase()] ?? 0;

  return (
    <>
      <div
        className={layout === "dialog" ? "py-6 text-center" : "text-center"}
        data-testid="passwordless-sent"
      >
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-success/10">
          <Mail className="h-6 w-6 text-success" />
        </div>
        <h3 className="mb-2 text-lg font-semibold">
          {t("auth.signin.magicLink.checkEmail")}
        </h3>
        <p className="text-sm text-muted-foreground">
          {selfRegistration
            ? t("auth.signin.magicLink.sentLinkAndCode", { email: sentTo })
            : t("auth.signin.magicLink.success", { email: sentTo })}
        </p>
        {pendingId && (
          <div className="mt-6 space-y-3 text-start">
            <p className="text-center text-sm text-muted-foreground">
              {t("auth.signin.passwordless.waitingInstructions")}
            </p>
            {codeEntry}
          </div>
        )}
        {pendingId && (
          <div className="mt-4 space-y-3">
            {requestCount >= HINT_AFTER_REQUESTS && (
              <p
                className="text-sm text-muted-foreground"
                data-testid="passwordless-spam-hint"
              >
                {t("auth.signin.magicLink.stillNothing")}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={() => void requestEmail(sentTo)}
                disabled={isSending || resendSecondsLeft > 0}
                data-testid="passwordless-resend-button"
              >
                {isSending && <Loader2 className="h-4 w-4 animate-spin" />}
                {resendSecondsLeft > 0
                  ? t("auth.signin.magicLink.resendIn", {
                      seconds: resendSecondsLeft,
                    })
                  : t("auth.signin.magicLink.resend")}
              </Button>
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={switchEmail}
                disabled={isSending || isVerifying}
                data-testid="passwordless-different-email-button"
              >
                {t("auth.signin.magicLink.useDifferentEmail")}
              </Button>
            </div>
          </div>
        )}
      </div>
      {closeButton}
    </>
  );
}
