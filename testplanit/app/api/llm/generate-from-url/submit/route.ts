import { getCurrentTenantId } from "@/lib/multiTenantDb";
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { getGenerateFromUrlQueue } from "~/lib/queues";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

const submitSchema = z.object({
  projectId: z.number(),
  url: z.url(),
  mode: z.enum(["requirements", "application"]).default("requirements"),
  templateId: z.number().optional(),
  selectedFieldIds: z.array(z.number()).optional(),
  folderId: z.number().optional(),
  userNotes: z.string().optional(),
  quantity: z.string().optional(),
  autoGenerateTags: z.boolean().optional(),
  options: z
    .object({
      followLinks: z.boolean().default(false),
      maxDepth: z.number().int().min(1).max(5).default(2),
      maxPages: z.number().int().min(1).max(50).default(10),
    })
    .default({ followLinks: false, maxDepth: 2, maxPages: 10 }),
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

    if (!(await userHasProjectAccess(session.user, parsed.data.projectId))) {
      return NextResponse.json(
        { error: "Project not found or access denied" },
        { status: 404 }
      );
    }

    const queue = getGenerateFromUrlQueue();
    if (!queue) {
      return NextResponse.json(
        { error: "Background job queue is not available" },
        { status: 503 }
      );
    }

    const job = await queue.add("generate-from-url", {
      ...parsed.data,
      userId: session.user.id,
      tenantId: getCurrentTenantId(),
    });

    return NextResponse.json({ jobId: job.id });
  } catch (error) {
    console.error("Generate from URL submit error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
