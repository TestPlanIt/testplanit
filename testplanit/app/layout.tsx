import type { Metadata } from "next";
import { Noto_Sans } from "next/font/google";
import { getLocale } from "next-intl/server";
import { headers } from "next/headers";
import Script from "next/script";
import { getLocaleDirection } from "~/i18n/direction";
import "~/styles/globals.css";
import { getAppUrl } from "~/lib/appUrl";
import { withBasePath } from "~/lib/basePath";
import { CSP_NONCE_HEADER } from "~/lib/contentSecurityPolicy";
import { PREVIEW_IMAGE } from "~/lib/linkPreview";

export const metadata: Metadata = {
  title: {
    template: "%s | TestPlanIt",
    default: "TestPlanIt - Modern Test Management Platform",
  },
  description:
    "Streamline your software testing with TestPlanIt's powerful test case management, execution tracking, and comprehensive reporting tools.",
  // Next does not prefix icon paths or absolute-URL metadata with basePath.
  icons: {
    icon: { url: withBasePath("/tpi_app_icon.svg"), type: "image/svg+xml" },
    apple: withBasePath("/tpi_logo_square.png"),
  },
  metadataBase: new URL(
    process.env.APP_URL || process.env.NEXTAUTH_URL
      ? `${getAppUrl()}/`
      : "https://app.testplanit.com"
  ),
  openGraph: {
    title: "TestPlanIt - Modern Test Management Platform",
    description:
      "Streamline your software testing with TestPlanIt's powerful test case management, execution tracking, and comprehensive reporting tools.",
    siteName: "TestPlanIt",
    images: [PREVIEW_IMAGE],
    locale: "en_US",
    type: "website",
  },
  twitter: {
    card: "summary",
    title: "TestPlanIt - Modern Test Management Platform",
    description:
      "Streamline your software testing with TestPlanIt's powerful test case management, execution tracking, and comprehensive reporting tools.",
    images: [PREVIEW_IMAGE],
  },
};

const notoSans = Noto_Sans({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700", "800"],
  display: "swap",
  variable: "--font-noto-sans",
});

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Determine storage mode: "proxy" for multi-tenant/hosted instances without public MinIO, "direct" for self-hosted or public S3
  const isMultiTenant = process.env.MULTI_TENANT_MODE === "true";
  const isHosted = process.env.IS_HOSTED === "true";
  const hasPublicEndpoint = !!process.env.AWS_PUBLIC_ENDPOINT_URL;

  // Use proxy mode when:
  // 1. Multi-tenant mode is enabled (always needs proxy for storage isolation), OR
  // 2. IS_HOSTED is true and no public endpoint is configured
  const storageMode =
    isMultiTenant || (isHosted && !hasPublicEndpoint) ? "proxy" : "direct";

  const locale = await getLocale();
  const dir = getLocaleDirection(locale);
  // Set by the proxy for this request; the Content-Security-Policy only lets
  // inline scripts carrying it run.
  const nonce = (await headers()).get(CSP_NONCE_HEADER) ?? undefined;

  return (
    <html
      lang={locale}
      dir={dir}
      className={`${notoSans.variable}`}
      suppressHydrationWarning
    >
      <head>
        <meta name="storage-mode" content={storageMode} />
        <Script
          id="storage-mode"
          nonce={nonce}
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{
            __html: `window.__STORAGE_MODE__ = "${storageMode}";`,
          }}
        />
      </head>
      {/* `flow-root` establishes a block formatting context so descendant top
          margins (e.g. the app shell's `m-4`) don't collapse out through the
          body. That keeps `document.body.getBoundingClientRect().top` at 0, which
          the onboarding tour's spotlight positioning relies on to align with its
          target elements. */}
      <body className="underline:text-link flow-root w-full bg-background text-foreground">
        {children}
      </body>
    </html>
  );
}
