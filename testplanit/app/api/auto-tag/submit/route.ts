import { getCurrentTenantId } from "@/lib/multiTenantDb";
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { getAutoTagQueue } from "~/lib/queues";
import { checkAutoTagAccess } from "~/lib/services/autoTagAccess";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

const submitSchema = z.object({
  entityIds: z.array(z.number()).min(1),
  entityType: z.enum(["repositoryCase", "testRun", "session"]),
  projectId: z.number(),
  allowNewTags: z.boolean().optional().default(true),
});

async function handlePOST(request: Request) {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const parsed = submitSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid request", details: z.flattenError(parsed.error) },
        { status: 400 }
      );
    }

    // The job reads these items and proposes tags for them, so the user has
    // to be able to tag every one of them, and they all belong to the project.
    const access = await checkAutoTagAccess(
      session.user.id,
      parsed.data.entityIds.map((entityId) => ({
        entityType: parsed.data.entityType,
        entityId,
      })),
      parsed.data.projectId
    );
    if (access === "not_found") {
      return NextResponse.json(
        { error: "Some items were not found in this project" },
        { status: 404 }
      );
    }
    if (access === "forbidden") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const queue = getAutoTagQueue();
    if (!queue) {
      return NextResponse.json(
        { error: "Background job queue is not available" },
        { status: 503 }
      );
    }

    const job = await queue.add("analyze-tags", {
      ...parsed.data,
      userId: session.user.id,
      tenantId: getCurrentTenantId(),
    });

    return NextResponse.json({ jobId: job.id });
  } catch (error) {
    console.error("Auto-tag submit error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
