import { baseDb } from "@/lib/db";
import { NextRequest, NextResponse } from "next/server";
import { authenticateApiTokenForMethod } from "~/lib/api-token-auth";
import {
  enrichFromApiAuth,
  withAuditContext,
} from "~/lib/auditContextWrappers";
import { instanceSearchIndexNames } from "~/lib/searchIndexNames";
import { sharedClusterReplicaCount } from "~/lib/searchReplicaCount";
import { auditSystemConfigChange } from "~/lib/services/auditLog";
import { isTenantDeployment } from "~/lib/tenantDeployment";
import { getServerAuthSession } from "~/server/auth";
import { getElasticsearchClient } from "~/services/elasticsearchService";
import { withRequestRouting } from "~/lib/db/requestRouting";

// Helper to check admin authentication (session or API token)
async function checkAdminAuth(
  request: NextRequest
): Promise<{ error?: NextResponse; userId?: string }> {
  const session = await getServerAuthSession();
  let userId = session?.user?.id;
  let userAccess: string | undefined;

  if (!userId) {
    const apiAuth = await authenticateApiTokenForMethod(request);
    if (!apiAuth.authenticated) {
      return {
        error: NextResponse.json(
          { error: apiAuth.error, code: apiAuth.errorCode },
          { status: apiAuth.errorCode === "READ_ONLY_TOKEN" ? 403 : 401 }
        ),
      };
    }
    userId = apiAuth.userId;
    userAccess = apiAuth.access;

    if (apiAuth.userId) {
      enrichFromApiAuth({
        userId: apiAuth.userId,
        userName: apiAuth.userName,
        userEmail: apiAuth.userEmail,
      });
    }
  }

  if (!userId) {
    return {
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  if (!userAccess) {
    const user = await baseDb.user.findUnique({
      where: { id: userId },
      select: { access: true },
    });
    userAccess = user?.access;
  }

  if (userAccess !== "ADMIN") {
    return {
      error: NextResponse.json(
        { error: "Admin access required" },
        { status: 403 }
      ),
    };
  }

  return { userId };
}

const SHARED_CLUSTER_REFUSAL =
  "Search replica settings cannot be changed on an instance that shares its search cluster";

// GET: Retrieve current replica settings
const handleGET = withAuditContext(async (request: NextRequest) => {
  try {
    const auth = await checkAdminAuth(request);
    if (auth.error) return auth.error;

    const sharedCluster = sharedClusterReplicaCount();
    if (sharedCluster !== null) {
      return NextResponse.json({ numberOfReplicas: sharedCluster });
    }

    // Get settings from database
    const config = await baseDb.appConfig.findUnique({
      where: { key: "elasticsearch_replicas" },
    });

    return NextResponse.json({
      numberOfReplicas: config?.value ? (config.value as number) : 0,
    });
  } catch (error: any) {
    console.error("Error fetching Elasticsearch settings:", error);
    return NextResponse.json(
      { error: error.message || "Internal server error" },
      { status: 500 }
    );
  }
});

export const GET = withRequestRouting(handleGET);

// POST: Save replica settings to database
const handlePOST = withAuditContext(async (request: NextRequest) => {
  try {
    const auth = await checkAdminAuth(request);
    if (auth.error) return auth.error;

    if (isTenantDeployment()) {
      return NextResponse.json(
        { error: SHARED_CLUSTER_REFUSAL },
        { status: 403 }
      );
    }

    const { numberOfReplicas } = await request.json();

    // Validate input
    if (
      typeof numberOfReplicas !== "number" ||
      numberOfReplicas < 0 ||
      numberOfReplicas > 10
    ) {
      return NextResponse.json(
        { error: "Invalid number of replicas. Must be between 0 and 10." },
        { status: 400 }
      );
    }

    // Get old value for audit
    const oldConfig = await baseDb.appConfig.findUnique({
      where: { key: "elasticsearch_replicas" },
    });
    const oldValue = oldConfig?.value ?? null;

    // Save to database
    await baseDb.appConfig.upsert({
      where: { key: "elasticsearch_replicas" },
      update: { value: numberOfReplicas },
      create: {
        key: "elasticsearch_replicas",
        value: numberOfReplicas,
      },
    });

    // Audit the config change
    await auditSystemConfigChange(
      "elasticsearch_replicas",
      oldValue,
      numberOfReplicas
    );

    return NextResponse.json({ success: true, numberOfReplicas });
  } catch (error: any) {
    console.error("Error saving Elasticsearch settings:", error);
    return NextResponse.json(
      { error: error.message || "Internal server error" },
      { status: 500 }
    );
  }
});

export const POST = withRequestRouting(handlePOST);

// PUT: Update existing indices with new replica settings
const handlePUT = withAuditContext(async (request: NextRequest) => {
  try {
    const auth = await checkAdminAuth(request);
    if (auth.error) return auth.error;

    if (isTenantDeployment()) {
      return NextResponse.json(
        { error: SHARED_CLUSTER_REFUSAL },
        { status: 403 }
      );
    }

    const { numberOfReplicas } = await request.json();

    // Validate input
    if (
      typeof numberOfReplicas !== "number" ||
      numberOfReplicas < 0 ||
      numberOfReplicas > 10
    ) {
      return NextResponse.json(
        { error: "Invalid number of replicas. Must be between 0 and 10." },
        { status: 400 }
      );
    }

    const esClient = getElasticsearchClient();
    if (!esClient) {
      return NextResponse.json(
        { error: "Elasticsearch is not configured" },
        { status: 503 }
      );
    }

    try {
      // The instance's own indices, by name: the cluster can hold others.
      await esClient.indices.putSettings({
        index: instanceSearchIndexNames(),
        ignore_unavailable: true,
        settings: {
          index: {
            number_of_replicas: numberOfReplicas,
          },
        },
      });

      // Get updated health status
      const health = await esClient.cluster.health();

      return NextResponse.json({
        success: true,
        numberOfReplicas,
        clusterHealth: health.status,
      });
    } catch (esError: any) {
      console.error("Error updating Elasticsearch indices:", esError);
      return NextResponse.json(
        {
          error: "Failed to update Elasticsearch indices",
          details: esError.message,
        },
        { status: 500 }
      );
    }
  } catch (error: any) {
    console.error("Error updating Elasticsearch replica settings:", error);
    return NextResponse.json(
      { error: error.message || "Internal server error" },
      { status: 500 }
    );
  }
});

export const PUT = withRequestRouting(handlePUT);
