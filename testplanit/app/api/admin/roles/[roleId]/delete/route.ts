import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { withAuditContext } from "~/lib/auditContextWrappers";
import { baseDb } from "~/lib/db";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { deleteRoleWithReassignment } from "~/lib/services/roleDeletion";
import { getServerAuthSession } from "~/server/auth";

/**
 * Delete a role and move everything assigned to it to another role, in one
 * transaction. System administrators only.
 *
 *   - 200 + { moved }                               deleted
 *   - 400                                           invalid input, or the
 *                                                   replacement is this role,
 *                                                   deleted or missing
 *   - 404                                           no such live role
 *   - 409 + { code: "DEFAULT_ROLE" }                the default role
 *   - 409 + { code: "REPLACEMENT_REQUIRED", assignments }
 *                                                   still assigned, and no
 *                                                   replacement was given
 */

const bodySchema = z.object({
  replacementRoleId: z.number().int().positive().nullish(),
});

const handlePOST = withAuditContext(
  async (
    request: NextRequest,
    context: { params: Promise<{ roleId: string }> }
  ) => {
    const session = await getServerAuthSession();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (session.user.access !== "ADMIN") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { roleId: rawRoleId } = await context.params;
    const roleId = Number(rawRoleId);
    if (!Number.isInteger(roleId) || roleId <= 0) {
      return NextResponse.json({ error: "Invalid role id" }, { status: 400 });
    }

    let replacementRoleId: number | null;
    try {
      const parsed = bodySchema.safeParse(await request.json());
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid input", details: parsed.error.issues },
          { status: 400 }
        );
      }
      replacementRoleId = parsed.data.replacementRoleId ?? null;
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    try {
      const outcome = await baseDb.$transaction((tx) =>
        deleteRoleWithReassignment(tx, roleId, replacementRoleId)
      );
      switch (outcome.status) {
        case "deleted":
          return NextResponse.json({ moved: outcome.moved });
        case "not_found":
          return NextResponse.json(
            { error: "Role not found" },
            { status: 404 }
          );
        case "is_default":
          return NextResponse.json(
            {
              code: "DEFAULT_ROLE",
              error: "The default role cannot be deleted",
            },
            { status: 409 }
          );
        case "replacement_required":
          return NextResponse.json(
            {
              code: "REPLACEMENT_REQUIRED",
              error:
                "The role is still assigned. Choose a role to move its assignments to.",
              assignments: outcome.assignments,
            },
            { status: 409 }
          );
        case "invalid_replacement":
          return NextResponse.json(
            {
              error: "The replacement must be another role that is not deleted",
            },
            { status: 400 }
          );
      }
    } catch (error) {
      console.error("[admin/roles/delete] error:", error);
      return NextResponse.json(
        { error: "Failed to delete role" },
        { status: 500 }
      );
    }
  }
);

export const POST = withRequestRouting(handlePOST);
