import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { auditedTransaction } from "~/lib/audit/auditedTransaction";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { withRequestRouting } from "~/lib/db/requestRouting";
import {
  previewCodeRepositoryGrants,
  saveCodeRepositoryGrants,
} from "~/lib/services/connectionGrants";
import { getServerAuthSession } from "~/server/auth";

/**
 * PUT /api/admin/code-repositories/[id]/grants[?preview=1]
 *
 * Which projects may use a code repository connection. Saving switches off
 * the execution targets of projects that left the list, and their QuickScript
 * and Impact Analysis configurations stop working; with `preview=1` nothing
 * is written and the answer says how many of each that would be. System
 * administrators only.
 */

const bodySchema = z.object({
  limitToProjects: z.boolean(),
  projectIds: z.array(z.number().int().positive()).max(5000).default([]),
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
    const repositoryId = Number(id);
    if (!Number.isInteger(repositoryId) || repositoryId <= 0) {
      return NextResponse.json(
        { error: "Invalid repository id" },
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

    const repository = await baseDb.codeRepository.findFirst({
      where: { id: repositoryId, isDeleted: false },
      select: { id: true },
    });
    if (!repository) {
      return NextResponse.json(
        { error: "Code repository not found" },
        { status: 404 }
      );
    }

    try {
      if (request.nextUrl.searchParams.get("preview") === "1") {
        return NextResponse.json({
          switchedOff: await previewCodeRepositoryGrants(
            baseDb,
            repositoryId,
            input
          ),
        });
      }
      const switchedOff = await auditedTransaction((tx) =>
        saveCodeRepositoryGrants(tx, repositoryId, input)
      );
      return NextResponse.json({ switchedOff });
    } catch (error) {
      console.error("[admin/code-repositories/grants] error:", error);
      return NextResponse.json(
        { error: "Failed to save the repository's projects" },
        { status: 500 }
      );
    }
  }
);

export const PUT = withRequestRouting(handlePUT);
