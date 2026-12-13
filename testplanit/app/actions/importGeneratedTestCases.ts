"use server";

import { ApplicationArea } from "~/zenstack/models";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { userMayEditIssues } from "~/lib/services/issueAccess";
import { userMayCreateTags } from "~/lib/services/tagPermission";
import {
  persistGeneratedTestCases,
  type ImportInput,
  type ImportResult,
} from "~/lib/services/testCaseImport";
import { getServerAuthSession } from "~/server/auth";
import { runWithAuditContext } from "~/lib/auditContext";

export type { ImportInput, ImportResult } from "~/lib/services/testCaseImport";

/**
 * The importer writes on the raw client, so the caller must be able to add
 * cases to the project, the repository and folders must be the project's
 * (folder pickers list the project's folders, not one repository's), and
 * a source issue must come from one of the project's active integrations.
 */
async function callerMayImport(
  userId: string,
  input: ImportInput
): Promise<boolean> {
  const { projectId, repositoryId, folderId, destinationFolder, issue } =
    input ?? ({} as ImportInput);
  if (!Number.isInteger(projectId) || !Number.isInteger(repositoryId)) {
    return false;
  }
  // The seeded flows send a placeholder folder id and name the destination.
  const folderIds = [
    ...(destinationFolder ? [destinationFolder.parentId] : []),
    ...(!destinationFolder || folderId > 0 ? [folderId] : []),
  ].filter((id): id is number => id !== null);
  if (!folderIds.every((id) => Number.isInteger(id))) return false;
  if (issue && !Number.isInteger(issue.integrationId)) return false;

  if (
    !(await userHasAreaPermission(
      userId,
      projectId,
      ApplicationArea.TestCaseRepository,
      "canAddEdit"
    ))
  ) {
    return false;
  }
  // Data rows sent with a new case become a dataset, which takes the
  // Datasets permission like any other dataset.
  const createsDataset = (input.testCases ?? []).some(
    (testCase) => (testCase.datasetRows?.length ?? 0) > 0
  );
  if (
    createsDataset &&
    !(await userHasAreaPermission(
      userId,
      projectId,
      ApplicationArea.Datasets,
      "canAddEdit"
    ))
  ) {
    return false;
  }
  const repository = await baseDb.repositories.findFirst({
    where: { id: repositoryId, projectId },
    select: { id: true },
  });
  if (!repository) return false;
  const uniqueFolderIds = Array.from(new Set(folderIds));
  if (uniqueFolderIds.length > 0) {
    const folders = await baseDb.repositoryFolders.count({
      where: { id: { in: uniqueFolderIds }, projectId },
    });
    if (folders !== uniqueFolderIds.length) return false;
  }
  if (issue) {
    const integration = await baseDb.projectIntegration.findFirst({
      where: { projectId, integrationId: issue.integrationId, isActive: true },
      select: { id: true },
    });
    if (!integration) return false;
  }
  return true;
}

export async function importGeneratedTestCases(
  input: ImportInput
): Promise<ImportResult> {
  const session = await getServerAuthSession();
  if (!session?.user?.id) {
    return {
      status: "error",
      message: "User not authenticated",
      importedCount: 0,
      importedIds: [],
      errors: [],
      results: [],
    };
  }

  if (!(await callerMayImport(session.user.id, input))) {
    return {
      status: "error",
      message: "You do not have permission to add test cases here",
      importedCount: 0,
      importedIds: [],
      errors: [],
      results: [],
    };
  }

  // Tags named on the cases are created as needed, which takes its own
  // permission; without it only existing tags are used.
  const mayCreateTags = await userMayCreateTags(session.user.id);
  // Linking an issue to the cases, or creating one for them, takes Add/Edit
  // on Issues; without it the cases are created unlinked.
  const mayEditIssues = await userMayEditIssues(
    session.user.id,
    input.projectId
  );

  // A restricted field takes Add/Edit on Test Case Restricted Fields; without
  // it such a field keeps the value a new case starts with.
  const canEditRestrictedFields = await userHasAreaPermission(
    session.user.id,
    input.projectId,
    ApplicationArea.TestCaseRestrictedFields,
    "canAddEdit"
  );

  // Establish the audit actor frame so trigger-based CDC records who imported.
  // The service mutates through the hooked client; injectAuditGuc reads the
  // actor from this ALS frame, which survives into the $extends hook tx.
  return runWithAuditContext(
    {
      userId: session.user.id,
      userName: session.user.name ?? undefined,
      userEmail: session.user.email ?? undefined,
    },
    () =>
      persistGeneratedTestCases(input, {
        userId: session.user.id,
        userName: session.user.name || "Unknown User",
        access: session.user.access ?? null,
        mayCreateTags,
        mayEditIssues,
        canEditRestrictedFields,
      })
  );
}
