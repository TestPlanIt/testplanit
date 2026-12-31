import { ShareContent } from "@/components/share/ShareContent";
import { SharedReportLoading } from "@/components/share/SharedReportLoading";
import { PageTitle } from "@/components/ui/typography";
import { getServerSession } from "next-auth";
import { pendingSignInStepOfCookies } from "~/lib/auth/completedSignIn";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { internalAppUrl } from "~/lib/internalAppUrl";
import { withBasePath } from "~/lib/basePath";
import { redirect } from "~/lib/navigation";
import { authOptions } from "~/server/auth";

interface SharePageProps {
  params: Promise<{
    shareKey: string;
    locale: string;
  }>;
}

export const dynamic = "force-dynamic";

async function fetchShareMetadata(shareKey: string) {
  // The server's own address, not the browser-facing NEXTAUTH_URL.
  const baseUrl = internalAppUrl();

  try {
    // Forward the viewer's session so a saved report resolves for its owner.
    const cookie = (await headers()).get("cookie");
    const response = await fetch(
      `${baseUrl}${withBasePath(`/api/share/${shareKey}`)}`,
      {
        cache: "no-store",
        headers: cookie ? { cookie } : undefined,
      }
    );

    // Parse response body even for error status codes (403 for revoked/expired, 404 for not found)
    const data = await response.json().catch(() => null);

    return { status: response.status, data };
  } catch (error) {
    console.error("Error fetching share metadata:", error);
    return null;
  }
}

export default async function SharePage({ params }: SharePageProps) {
  const { shareKey } = await params;
  // This page is public for the proxy: a session that still owes a sign-in
  // step is no session here.
  const owesSignInStep = Boolean(await pendingSignInStepOfCookies());
  const session = owesSignInStep ? null : await getServerSession(authOptions);
  const t = await getTranslations("reports.shareDialog.status");
  const tPreview = await getTranslations("linkPreview");
  const toSignIn = () =>
    redirect({
      href: `/signin?callbackUrl=${withBasePath(`/share/${shareKey}`)}`,
      locale: "en-US",
    });

  // Fetch share link metadata
  const metadata = await fetchShareMetadata(shareKey);

  // No answer, or the server's own failure: not a link that does not exist.
  if (!metadata || metadata.status >= 500) {
    throw new Error("The share link could not be looked up");
  }
  const shareData = metadata.data;

  if (
    !shareData ||
    shareData.deleted ||
    (!shareData.mode &&
      !shareData.revoked &&
      !shareData.expired &&
      !shareData.unavailable)
  ) {
    // A link only its owner may open answers the same as one that does not
    // exist, so an unfinished sign-in is finished before either is said.
    if (owesSignInStep) toSignIn();
    notFound();
  }

  // Check if revoked
  if (shareData.revoked) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="max-w-md text-center">
          <PageTitle as="h1" className="mb-2">
            {t("revoked.title")}
          </PageTitle>
          <p className="text-muted-foreground">{t("revoked.description")}</p>
        </div>
      </div>
    );
  }

  // Check if expired
  if (shareData.expired) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="max-w-md text-center">
          <PageTitle as="h1" className="mb-2">
            {t("expired.title")}
          </PageTitle>
          <p className="text-muted-foreground">{t("expired.description")}</p>
        </div>
      </div>
    );
  }

  if (shareData.unavailable) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="max-w-md text-center">
          <PageTitle as="h1" className="mb-2">
            {tPreview("shareReportLabel")}
          </PageTitle>
          <p className="text-muted-foreground">
            {tPreview("shareUnavailable")}
          </p>
        </div>
      </div>
    );
  }

  // Handle AUTHENTICATED mode
  if (shareData.mode === "AUTHENTICATED") {
    if (!session) {
      // Redirect to signin with callback
      toSignIn();
    }

    // User is authenticated, ShareContent will handle project access check
  }

  // For PUBLIC and PASSWORD_PROTECTED modes, ShareContent will handle the logic
  return (
    <Suspense fallback={<SharedReportLoading />}>
      <ShareContent
        shareKey={shareKey}
        shareData={shareData}
        session={session}
      />
    </Suspense>
  );
}
