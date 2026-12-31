import { Header } from "@/components/Header";
import { ReviewGateMutationListener } from "@/components/reviews/ReviewGateMutationListener";
import { SessionEndedGuard } from "@/components/SessionEndedGuard";
import { RunGenerationProgressMount } from "@/components/runs/RunGenerationProgressToast";
import { UpdateAvailableBanner } from "@/components/UpdateAvailableBanner";
import { UpgradeNotificationChecker } from "@/components/UpgradeNotificationChecker";
import { Direction } from "radix-ui";
import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";

import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Toaster } from "sonner";
import { NextStepOnboarding } from "~/components/onboarding/NextStepOnboarding";
import { getLocaleDirection } from "~/i18n/direction";
import { locales } from "~/i18n/navigation";
import "~/styles/globals.css";
import "~/styles/tiptap-mentions.css";
import { CSP_NONCE_HEADER } from "~/lib/contentSecurityPolicy";
import Providers from "../providers";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: import("~/i18n/navigation").Locale }>;
}): Promise<Metadata> {
  const { locale } = await params;
  if (!locales.includes(locale as any)) return {};
  const t = await getTranslations({ locale });
  const appName = t("common.pageTitles.appName");
  const dashboard = t("common.pageTitles.dashboard");
  return {
    title: {
      template: `%s | ${appName}`,
      default: `${dashboard} | ${appName}`,
    },
  };
}

// Force dynamic rendering to reduce memory usage during Docker builds
// This prevents Next.js from attempting to statically generate pages at build time
export const dynamic = "force-dynamic";
export const dynamicParams = true;

export default async function RootLayout(props: any) {
  // The header below is set by the proxy; a path that reached this layout
  // under any other first segment is not a page.
  const { locale: segment } = await props.params;
  if (!locales.includes(segment)) notFound();
  const headerList = await headers();
  const locale = (headerList.get("x-next-intl-locale") || "en-US") as
    "en-US" | "es-ES";
  if (!locales.includes(locale as any)) notFound();
  const messages = (await import(`../../messages/${locale}.json`)).default;
  const dir = getLocaleDirection(locale);
  const nonce = headerList.get(CSP_NONCE_HEADER) ?? undefined;

  return (
    <Providers nonce={nonce}>
      <NextIntlClientProvider messages={messages} locale={locale}>
        <Direction.Provider dir={dir}>
          <NextStepOnboarding>
            <SessionEndedGuard />
            <UpgradeNotificationChecker />
            <UpdateAvailableBanner />
            <ReviewGateMutationListener />
            <div className="m-4">
              <div>
                <Header />
              </div>
              {props.children}
              <Toaster richColors className="!z-[9999]" />
              <RunGenerationProgressMount />
            </div>
          </NextStepOnboarding>
        </Direction.Provider>
      </NextIntlClientProvider>
    </Providers>
  );
}
