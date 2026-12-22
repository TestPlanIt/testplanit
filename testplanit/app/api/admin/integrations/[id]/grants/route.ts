import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { withRequestRouting } from "~/lib/db/requestRouting";
import {
  previewIntegrationGrants,
  saveIntegrationGrants,
} from "~/lib/services/connectionGrants";
import { getServerAuthSession } from "~/server/auth";

/**
 * PUT /api/admin/integrations/[id]/grants[?preview=1]
 *
 * Which projects may use an issue integration, and which external projects
 * each may link there. Saving switches off every link the list no longer
 * covers; with `preview=1` nothing is written and the answer says how many
 * links that would be. System administrators only.
 */

const bodySchema = z.object({
  limitToProjects: z.boolean(),
  grants: z
    .array(
      z.object({
        projectId: z.number().int().positive(),
        externalProjects: z.array(z.string().max(300)).max(200).default([]),
      })
    )
    .max(5000)
    .default([]),
});

const handlePUT = withAuditContext(
  async (
    request: NextRequest,
    context: { params: Promise<{ id: string }> }
  ) => {
    const session = await getServerAuthSession();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (session.user.access !== "ADMIN") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { id } = await context.params;
    const integrationId = Number(id);
    if (!Number.isInteger(integrationId) || integrationId <= 0) {
      return NextResponse.json(
        { error: "Invalid integration id" },
        { status: 400 }
      );
    }

    let input: z.infer<typeof bodySchema>;
    try {
      const parsed = bodySchema.safeParse(await request.json());
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid input", details: parsed.error.issues },
          { status: 400 }
        );
      }
      input = parsed.data;
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const integration = await baseDb.integration.findFirst({
      where: { id: integrationId, isDeleted: false },
      select: { id: true },
    });
    if (!integration) {
      return NextResponse.json(
        { error: "Integration not found" },
        { status: 404 }
      );
    }

    try {
      if (request.nextUrl.searchParams.get("preview") === "1") {
        return NextResponse.json({
          switchedOff: await previewIntegrationGrants(
            baseDb,
            integrationId,
            input
          ),
        });
      }
      const switchedOff = await auditedTransaction((tx) =>
        saveIntegrationGrants(tx, integrationId, input)
      );
      return NextResponse.json({ switchedOff });
    } catch (error) {
      console.error("[admin/integrations/grants] error:", error);
      return NextResponse.json(
        { error: "Failed to save the integration's projects" },
        { status: 500 }
      );
    }
  }
);

export const PUT = withRequestRouting(handlePUT);
