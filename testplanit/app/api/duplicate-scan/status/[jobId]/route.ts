import { getCurrentTenantId } from "@/lib/multiTenantDb";
import { queuesAreShared } from "~/lib/queueTenancy";
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { getDuplicateScanQueue } from "~/lib/queues";
import { userCanScanForDuplicates } from "~/lib/services/duplicateScanAccess";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { finishedJob } from "~/lib/finishedJob";

async function handleGET(
  _request: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const queue = getDuplicateScanQueue();
    if (!queue) {
      return NextResponse.json(
        { error: "Background job queue is not available" },
        { status: 503 }
      );
    }

    const { jobId } = await params;
    const job = await queue.getJob(jobId);

    if (!job) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    // Multi-tenant isolation: don't reveal job exists to other tenants
    if (queuesAreShared()) {
      const currentTenantId = getCurrentTenantId();
      if (!currentTenantId) {
        return NextResponse.json(
          { error: "Multi-tenant mode enabled but tenant ID not configured" },
          { status: 500 }
        );
      }
      if (job.data?.tenantId !== currentTenantId) {
        return NextResponse.json({ error: "Job not found" }, { status: 404 });
      }
    }

    // One scan runs per project and submit hands the running job to whoever
    // asks next, so the job is open to everyone who could have started it.
    const projectId = job.data?.projectId;
    if (
      typeof projectId !== "number" ||
      !(await userCanScanForDuplicates(session.user.id, projectId))
    ) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    const state = await job.getState();
    const current = await finishedJob(queue, job, state);

    // BullMQ may return returnvalue as a JSON string or parsed object
    // depending on how it was stored/retrieved. Ensure it's always an object.
    let result = null;
    if (state === "completed" && current.returnvalue != null) {
      result =
        typeof current.returnvalue === "string"
          ? JSON.parse(current.returnvalue)
          : current.returnvalue;
    }

    return NextResponse.json({
      jobId: current.id,
      state,
      progress: current.progress,
      result,
      failedReason: state === "failed" ? current.failedReason : null,
      timestamp: current.timestamp,
      processedOn: current.processedOn,
      finishedOn: current.finishedOn,
    });
  } catch (error) {
    console.error("Duplicate scan status error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export const GET = withRequestRouting(handleGET);
