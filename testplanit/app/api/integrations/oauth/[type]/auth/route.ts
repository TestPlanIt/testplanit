import { getEnhancedDb } from "@/lib/auth/utils";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { AuthenticationService } from "~/lib/integrations/AuthenticationService";
import { IntegrationManager } from "~/lib/integrations/IntegrationManager";
import { externalProjectScope } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";
import {
  integrationErrorBody,
  responseStatusForIntegrationError,
  toIntegrationError,
} from "~/lib/integrations/errors";
import { withPrimaryRequestRouting } from "~/lib/db/requestRouting";
import { appPathOf } from "~/lib/redirectPath";

async function handleGET(
  request: NextRequest,
  { params }: { params: Promise<{ type: string }> }
) {
  try {
    // Check if user is authenticated
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Get integration ID from query params
    const integrationId = request.nextUrl.searchParams.get("integrationId");
    if (!integrationId) {
      return NextResponse.json(
        { error: "Integration ID is required" },
        { status: 400 }
      );
    }

    // Get enhanced Prisma client for the user
    const db = await getEnhancedDb(session);

    // Verify the integration exists and user has access
    const integration = await db.integration.findUnique({
      where: { id: parseInt(integrationId) },
    });

    if (!integration) {
      return NextResponse.json(
        { error: "Integration not found" },
        { status: 404 }
      );
    }

    // Authorizing puts the caller's own tracker account behind this
    // integration: that is for people who can open a project that uses it.
    if (!(await externalProjectScope(session.user, integration.id))) {
      return NextResponse.json(
        { error: "Integration not found" },
        { status: 404 }
      );
    }

    // Verify the integration provider matches the URL parameter
    const { type } = await params;
    const providerType = type.toUpperCase();
    if (integration.provider !== providerType) {
      return NextResponse.json(
        { error: "Provider type mismatch" },
        { status: 400 }
      );
    }

    // A provider's adapter answers for OAuth whichever way this integration
    // authenticates, so the integration itself has to be an OAuth one.
    if (integration.authType !== "OAUTH2") {
      return NextResponse.json(
        { error: "This integration does not use OAuth" },
        { status: 400 }
      );
    }

    // Get the appropriate adapter based on the integration
    const manager = IntegrationManager.getInstance();
    // The integration is intentionally inactive until this authorization
    // completes, so allow building the adapter to generate the authorize URL.
    // The URL comes from the integration's settings alone — a stored token
    // must not be touched, or a dead one blocks the flow that replaces it.
    const adapter = await manager.getAdapter(
      integrationId,
      undefined,
      undefined,
      { allowInactive: true, skipAuthentication: true }
    );

    if (!adapter) {
      return NextResponse.json(
        { error: "Failed to initialize adapter" },
        { status: 500 }
      );
    }

    // Check if the adapter supports OAuth
    if (!adapter.supportsOAuth || !adapter.getAuthorizationUrl) {
      return NextResponse.json(
        { error: "This provider does not support OAuth" },
        { status: 400 }
      );
    }

    // Where to send the user after the callback finishes: a path inside the
    // app. Anything else would turn the OAuth callback into an open redirect.
    const returnUrl =
      appPathOf(request.nextUrl.searchParams.get("returnUrl"), []) ?? undefined;

    // Generate state token and store it
    const state = AuthenticationService.generateState();
    await AuthenticationService.storeOAuthState(
      session.user.id,
      integration.id,
      state,
      undefined,
      returnUrl
    );

    // Get the authorization URL
    const authUrl = adapter.getAuthorizationUrl(state);

    // Redirect to the provider's authorization URL
    return NextResponse.redirect(authUrl);
  } catch (error) {
    const { type } = await params;
    console.error(`Error in OAuth auth endpoint for ${type}:`, error);

    // Most failures here originate from building the adapter — decrypting the
    // stored client credentials, or reaching the provider. Those are all
    // admin-fixable configuration problems, so surface what to fix instead of
    // a bare 500.
    const integrationError = toIntegrationError(error, type.toUpperCase());
    return NextResponse.json(integrationErrorBody(integrationError), {
      status: responseStatusForIntegrationError(integrationError),
    });
  }
}

export const GET = withPrimaryRequestRouting(handleGET);
