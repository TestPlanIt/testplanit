import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { ApplicationArea } from "~/zenstack/models";

/**
 * Whether the user may start a duplicate scan of the project, or follow one.
 * A scan replaces the project's pending pairs, so it needs what resolving a
 * pair needs: Add/Edit on the Test Case Repository, in a project outside the
 * trash.
 */
export async function userCanScanForDuplicates(
  userId: string,
  projectId: number
): Promise<boolean> {
  const project = await baseDb.projects.findFirst({
    where: { id: projectId, isDeleted: false },
    select: { id: true },
  });
  if (!project) return false;
  return userHasAreaPermission(
    userId,
    projectId,
    ApplicationArea.TestCaseRepository,
    "canAddEdit"
  );
}
