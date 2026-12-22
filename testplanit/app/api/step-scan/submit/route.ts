import { getCurrentTenantId } from "@/lib/multiTenantDb";
import { getAuthDb } from "~/lib/zenstack";
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { baseDb } from "~/lib/db";
import { getStepScanQueue } from "~/lib/queues";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { authOptions } from "~/server/auth";
import { ApplicationArea } from "~/zenstack/models";
import { type StepScanJobData } from "~/workers/stepSequenceScanWorker";
import { withRequestRouting } from "~/lib/db/requestRouting";

const submitSchema = z.object({
  projectId: z.number().int().positive(),
  folderId: z.number().int().positive().optional(),
  minSteps: z.number().int().min(2).max(20).default(3),
});

async function handlePOST(request: Request) {
  // 1. Auth
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // 2. Validate request body
  let body: z.output<typeof submitSchema>;
  try {
    const raw = await request.json();
    const parsed = submitSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid request", details: z.flattenError(parsed.error) },
        { status: 400 }
      );
    }
    body = parsed.data;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // 3. Queue check
  const queue = getStepScanQueue();
  if (!queue) {
    return NextResponse.json(
      { error: "Background job queue is not available" },
      { status: 503 }
    );
  }

  try {
    // 4. User fetch + enhance for access control
    const user = await baseDb.user.findUnique({
      where: { id: session.user.id },
      include: { role: { include: { rolePermissions: true } } },
    });

    const enhancedDb = await getAuthDb(user ?? undefined);

    // 5. Project access check. The scan worker writes match rows with the
    // raw client, so the same Shared Steps add/edit the page needs is
    // required here.
    const project = await enhancedDb.projects.findFirst({
      where: { id: body.projectId },
    });
    if (
      !project ||
      !(await userHasAreaPermission(
        session.user.id,
        body.projectId,
        ApplicationArea.SharedSteps,
        "canAddEdit"
      ))
    ) {
      return NextResponse.json(
        { error: "No access to project" },
        { status: 403 }
      );
    }

    // 6. If folderId provided: validate it belongs to the project
    if (body.folderId !== undefined) {
      const folder = await enhancedDb.repositoryFolders.findFirst({
        where: {
          id: body.folderId,
          projectId: body.projectId,
          isDeleted: false,
        },
      });
      if (!folder) {
        return NextResponse.json(
          { error: "Folder not found in project" },
          { status: 404 }
        );
      }
    }

    // 7. Enqueue the step-scan job
    const jobData: StepScanJobData = {
      projectId: body.projectId,
      folderId: body.folderId,
      minSteps: body.minSteps,
      userId: session.user.id,
      tenantId: getCurrentTenantId(),
    };

    const job = await queue.add("step-scan", jobData);

    // 8. Return jobId with 202 Accepted
    return NextResponse.json({ jobId: job.id }, { status: 202 });
  } catch (error) {
    console.error("[step-scan/submit] error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
