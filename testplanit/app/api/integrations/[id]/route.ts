import { baseDb } from "@/lib/db";
import { encrypt } from "@/utils/encryption";
import { getServerSession } from "next-auth/next";
import { NextRequest, NextResponse } from "next/server";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { resolveStoredCredentials } from "~/lib/integrations/credentials";
import {
  jiraConnectionChanged,
  mergeJiraCredentials,
  withoutJiraDetectedSettings,
} from "~/lib/integrations/adapters/jiraDeployment";
import { IntegrationManager } from "~/lib/integrations/IntegrationManager";
import {
  parseForgeApiKeyInput,
  withoutForgeApiKey,
} from "~/lib/integrations/forgeApiKey";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * Settings an OAuth sign-in writes for itself: whether anyone has connected,
 * when, and the sign-ins in progress. They are kept as stored on every edit
 * and never taken from the request.
 */
const SIGN_IN_SETTINGS = ["connected", "connectedAt", "oauthState"] as const;

function withStoredSignInSettings(
  incoming: Record<string, unknown>,
  stored: Record<string, unknown>
): Record<string, unknown> {
  const settings = { ...incoming };
  for (const key of SIGN_IN_SETTINGS) {
    delete settings[key];
    if (key in stored) settings[key] = stored[key];
  }
  return settings;
}

const handleGET = withAuditContext(
  async (
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
  ) => {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user?.id) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      // Check if user is admin
      const user = await baseDb.user.findUnique({
        where: { id: session.user.id },
        select: { access: true },
      });

      if (user?.access !== "ADMIN") {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      const { id } = await params;
      const integration = await baseDb.integration.findUnique({
        where: {
          id: parseInt(id),
          isDeleted: false,
        },
        include: {
          userIntegrationAuths: {
            where: { isActive: true },
            select: {
              id: true,
              userId: true,
              user: {
                select: {
                  id: true,
                  name: true,
                  email: true,
                },
              },
              lastUsedAt: true,
            },
          },
        },
      });

      if (!integration) {
        return NextResponse.json(
          { error: "Integration not found" },
          { status: 404 }
        );
      }

      return NextResponse.json(integration);
    } catch (error) {
      console.error("Error fetching integration:", error);
      return NextResponse.json(
        { error: "Failed to fetch integration" },
        { status: 500 }
      );
    }
  }
);

export const GET = withRequestRouting(handleGET);

const handlePUT = withAuditContext(
  async (
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
  ) => {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user?.id) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      // Check if user is admin
      const user = await baseDb.user.findUnique({
        where: { id: session.user.id },
        select: { access: true },
      });

      if (user?.access !== "ADMIN") {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      const body = await request.json();
      const { name, authType, status, settings, credentials } = body;
      const forgeApiKey = parseForgeApiKeyInput(body.forgeApiKey);
      if (!forgeApiKey.ok) {
        return NextResponse.json({ error: forgeApiKey.error }, { status: 400 });
      }

      const updateData: any = {};
      if (name !== undefined) updateData.name = name;
      if (authType !== undefined) updateData.authType = authType;
      if (status !== undefined) updateData.status = status;
      if (settings !== undefined) updateData.settings = settings;

      const { id } = await params;

      const existing =
        credentials !== undefined ||
        settings !== undefined ||
        forgeApiKey.value !== undefined
          ? await baseDb.integration.findUnique({
              where: { id: parseInt(id) },
              select: { credentials: true, provider: true, settings: true },
            })
          : null;
      const isJira = existing?.provider === "JIRA";
      const storedSettings =
        existing?.settings &&
        typeof existing.settings === "object" &&
        !Array.isArray(existing.settings)
          ? (existing.settings as Record<string, unknown>)
          : {};

      // Re-detect the deployment and auth scheme after the connection
      // changes rather than keep the old answer.
      if (
        isJira &&
        jiraConnectionChanged(
          credentials,
          settings?.baseUrl,
          storedSettings.baseUrl
        )
      ) {
        updateData.settings = withoutJiraDetectedSettings(
          settings ?? storedSettings
        );
      }

      if (updateData.settings !== undefined) {
        updateData.settings = withoutForgeApiKey(
          withStoredSignInSettings(updateData.settings, storedSettings)
        );
      }

      if (isJira && forgeApiKey.value !== undefined) {
        updateData.forgeApiKey = forgeApiKey.value;
      }

      // Encrypt credentials if provided.
      //
      // The client sends only the fields the admin actually retyped — secrets
      // are never sent back to the browser, so a blank input means "leave it
      // alone", not "clear it". Writing just those fields would replace the
      // whole credential object and silently drop the rest: re-entering only a
      // clientSecret would take clientId with it and break the integration.
      // Merge over what is already stored instead.
      if (credentials !== undefined) {
        let stored: Record<string, string> = {};
        try {
          stored = await resolveStoredCredentials(
            existing?.credentials,
            existing?.provider ?? "unknown"
          );
        } catch {
          // Unreadable stored credentials are exactly what this save is here
          // to replace, so start from empty rather than refusing the write.
          stored = {};
        }

        const merged = isJira
          ? mergeJiraCredentials(stored, credentials)
          : { ...stored, ...credentials };
        const encryptedCredentials = await encrypt(JSON.stringify(merged));
        updateData.credentials = { encrypted: encryptedCredentials };
      }

      const integration = await baseDb.integration.update({
        where: {
          id: parseInt(id),
          isDeleted: false,
        },
        data: updateData,
      });

      // Drop any cached adapter for this integration. IntegrationManager caches
      // adapters (with their decrypted OAuth client credentials) in memory, and
      // getAdapter serves that cached instance even to the OAuth authorize route
      // — so without this, editing clientId/clientSecret/settings keeps emitting
      // the old client_id in the authorize URL until the process restarts.
      IntegrationManager.getInstance().clearAdapter(id);

      return NextResponse.json(integration);
    } catch (error) {
      console.error("Error updating integration:", error);
      return NextResponse.json(
        { error: "Failed to update integration" },
        { status: 500 }
      );
    }
  }
);

export const PUT = withRequestRouting(handlePUT);

const handleDELETE = withAuditContext(
  async (
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
  ) => {
    try {
      const session = await getServerSession(authOptions);
      if (!session?.user?.id) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      // Check if user is admin
      const user = await baseDb.user.findUnique({
        where: { id: session.user.id },
        select: { access: true },
      });

      if (user?.access !== "ADMIN") {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }

      // Check if integration has active connections
      const { id } = await params;
      const integration = await baseDb.integration.findUnique({
        where: {
          id: parseInt(id),
          isDeleted: false,
        },
        include: {
          _count: {
            select: {
              projectIntegrations: true,
            },
          },
        },
      });

      if (!integration) {
        return NextResponse.json(
          { error: "Integration not found" },
          { status: 404 }
        );
      }

      if (integration._count.projectIntegrations > 0) {
        return NextResponse.json(
          {
            error: "Cannot delete integration with active project integrations",
          },
          { status: 400 }
        );
      }

      // Soft delete
      await baseDb.integration.update({
        where: { id: parseInt(id) },
        data: { isDeleted: true },
      });

      // Evict the cached adapter so a deleted integration can't keep serving
      // requests from memory until the process restarts.
      IntegrationManager.getInstance().clearAdapter(id);

      return NextResponse.json({ success: true });
    } catch (error) {
      console.error("Error deleting integration:", error);
      return NextResponse.json(
        { error: "Failed to delete integration" },
        { status: 500 }
      );
    }
  }
);

export const DELETE = withRequestRouting(handleDELETE);
