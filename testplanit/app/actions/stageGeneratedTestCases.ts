"use server";

import { ApplicationArea } from "~/zenstack/models";
import { baseDb } from "~/lib/db";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { stageGeneratedTestCasesForUser } from "~/lib/services/generatedCaseStaging";
import type {
  StageInput,
  StageResult,
} from "~/lib/services/stagedCaseFromGenerated";
import { getServerAuthSession } from "~/server/auth";

/**
 * The caller must be able to add cases to the project, and a source issue must
 * come from one of the project's active integrations: staging writes the
 * issue's shell on the raw client before any staged case is created.
 */
async function callerMayStage(
  userId: string,
  input: StageInput
): Promise<boolean> {
  const { projectId, issue } = input ?? ({} as StageInput);
  if (!Number.isInteger(projectId)) return false;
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
  if (issue) {
    const integration = await baseDb.projectIntegration.findFirst({
      where: { projectId, integrationId: issue.integrationId, isActive: true },
      select: { id: true },
    });
    if (!integration) return false;
  }
  return true;
}

/**
 * Stage the generation wizard's selected test cases as the signed-in user's
 * staged cases, for review and creation later from My Staged Cases.
 */
export async function stageGeneratedTestCases(
  input: StageInput
): Promise<StageResult> {
  const session = await getServerAuthSession();
  if (!session?.user?.id) {
    return {
      status: "error",
      message: "User not authenticated",
      stagedCount: 0,
      stagedIds: [],
      errors: [],
    };
  }
  if (!(await callerMayStage(session.user.id, input))) {
    return {
      status: "error",
      message: "You do not have permission to add test cases here",
      stagedCount: 0,
      stagedIds: [],
      errors: [],
    };
  }
  return stageGeneratedTestCasesForUser(input, session.user.id);
}
