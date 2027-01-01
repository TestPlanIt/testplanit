"use client";
/* eslint-disable react-hooks/incompatible-library -- This file consumes a library API (TanStack Table / TanStack Virtual / react-hook-form watch) that returns unstable function references by design; React Compiler auto-skips memoization here and the lint rule reports it. */

import { signOut, useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { Link, useRouter } from "~/lib/navigation";

import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { useForm } from "react-hook-form";
import { z } from "zod/v4";
import { verifyEmail } from "~/lib/verifyEmail";

import { resendVerificationEmail } from "@/components/EmailVerifications";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Asterisk } from "lucide-react";
import { toast } from "sonner";
import { TestPlanItLogo } from "@/components/TestPlanItLogo";
import { withBasePath } from "~/lib/basePath";

const VerifyEmail = () => {
  const t = useTranslations("auth.verifyEmail");
  const tGlobal = useTranslations();
  const tCommon = useTranslations("common");
  const router = useRouter();
  const locale = useLocale();
  const { data: session, status } = useSession();
  // The link the server refused because another account asked for the change.
  const [otherAccountLink, setOtherAccountLink] = useState<string | null>(null);

  const searchParams = useSearchParams();
  const tokenParam = searchParams.get("token");
  const emailParam = searchParams.get("email");

  const FormSchema = z.object({
    token: z.string().min(1, {
      message: tCommon("errors.tokenRequired"),
    }),
    email: z.email().min(1, { message: tCommon("errors.emailRequired") }),
  });

  const form = useForm<z.infer<typeof FormSchema>>({
    resolver: standardSchemaResolver(FormSchema),
    defaultValues: {
      token: tokenParam || "",
      email: emailParam || "",
    },
  });

  const { watch } = form;

  const email = watch("email");

  // The link is single-use: a second submit of the same link would fail.
  const submittedLinkRef = useRef<string | null>(null);
  useEffect(() => {
    if (tokenParam && emailParam) {
      const link = `${emailParam} ${tokenParam}`;
      if (submittedLinkRef.current === link) return;
      submittedLinkRef.current = link;
      void onSubmit({ token: tokenParam, email: emailParam });
    }
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [tokenParam, emailParam]);

  // A verified session with a link in the address is confirming a change of
  // address: the link has to be submitted first.
  const leaves =
    Boolean(session?.user.emailVerified) && !(tokenParam && emailParam);
  useEffect(() => {
    if (leaves) router.replace("/signin");
  }, [leaves, router]);
  if (leaves) return null;

  async function onResend(email: string) {
    if (email) {
      const result = await resendVerificationEmail(email);
      if (result) {
        toast.success(t("toast.resendSuccess.title"), {
          description: t("toast.resendSuccess.description"),
          position: "bottom-right",
        });
      } else {
        toast.success(t("toast.resendSuccess.title"), {
          description: t("toast.resendSuccess.description"),
          position: "top-center",
        });
      }
    } else {
      toast.error(t("toast.resendError.title"), {
        description: t("toast.resendError.description"),
        position: "top-center",
      });
    }
  }

  async function onSubmit(data: z.infer<typeof FormSchema>) {
    try {
      const result = await verifyEmail(data.email, data.token);
      const link = `/verify-email?email=${encodeURIComponent(data.email)}&token=${encodeURIComponent(data.token)}`;
      const otherAccount =
        typeof result === "object" && "otherAccount" in result;
      setOtherAccountLink(otherAccount ? link : null);
      if (otherAccount) return;
      if (typeof result === "object" && "signInRequired" in result) {
        router.replace(`/signin?callbackUrl=${encodeURIComponent(link)}`);
        return;
      }
      if (typeof result === "object" && "id" in result) {
        await toast.success(tGlobal("auth.verifyEmail.success"), {
          description: t("toast.verifySuccess.description"),
          position: "top-center",
        });
        router.replace("/signin");
      } else {
        await toast.error(tGlobal("auth.verifyEmail.error"), {
          description: t("toast.verifyError.description"),
          position: "top-center",
        });
      }
    } catch {
      setOtherAccountLink(null);
      await toast.error(tGlobal("auth.verifyEmail.error"), {
        description: t("toast.verifyError.description"),
        position: "top-center",
      });
    }
  }

  async function onSignout() {
    // After another account signs out, signing in leads back to the link.
    const target = otherAccountLink
      ? `/signin?callbackUrl=${encodeURIComponent(otherAccountLink)}`
      : "/signin";
    await signOut({ redirect: false });
    // One full load in place of this page: Back does not submit the link again.
    window.location.replace(withBasePath(`/${locale}${target}`));
  }

  // Resend serves the first link of a new account only.
  const offersResend = status !== "loading" && !session?.user.emailVerified;

  return (
    <div className="flex items-center justify-center">
      <Suspense fallback={<div>{t("loading")}</div>}>
        <Card className="w-3/4">
          <CardHeader className="flex w-full flex-col items-center justify-center">
            {}
            <div className="flex items-center py-5">
              <TestPlanItLogo className="h-10 lg:h-13" />
            </div>
            <CardTitle
              data-testid="verify-email-page-title"
              className="flex scroll-m-20 py-5 tracking-tight text-primary lg:text-3xl"
            >
              {tCommon("pageTitles.verifyEmail")}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col items-center justify-center">
            {otherAccountLink && (
              <div
                role="alert"
                data-testid="verify-email-other-account"
                className="mb-4 w-full rounded-md border border-destructive bg-destructive/10 p-3 sm:w-1/2"
              >
                <p className="text-center text-sm text-destructive">
                  {t("otherAccount")}
                </p>
              </div>
            )}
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
                        {tCommon("fields.email")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                        <HelpPopover helpKey="user.email" />
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder={tCommon("placeholders.email")}
                          className="resize-none"
                          maxLength={256}
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="token"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {tCommon("fields.token")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                        <HelpPopover helpKey="user.token" />
                      </FormLabel>
                      <FormControl>
                        <Input {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <Button type="submit">{tCommon("actions.verify")}</Button>
                <div className="flex items-baseline gap-2">
                  <Button
                    type="button"
                    data-testid="verify-email-signout-button"
                    onClick={onSignout}
                  >
                    {tCommon("actions.signOut")}
                  </Button>
                  {offersResend && (
                    <div>
                      {tCommon("or")}
                      <Button
                        type="button"
                        variant="link"
                        data-testid="verify-email-resend-button"
                        onClick={() => onResend(email)}
                      >
                        {tCommon("actions.resend")}
                      </Button>
                    </div>
                  )}
                </div>
                <div>
                  <Link
                    href="/signin"
                    className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
                  >
                    {tGlobal("auth.signin.magicLink.backToSignIn")}
                  </Link>
                </div>
              </form>
            </Form>
          </CardContent>
        </Card>
      </Suspense>
    </div>
  );
};

export default VerifyEmail;
