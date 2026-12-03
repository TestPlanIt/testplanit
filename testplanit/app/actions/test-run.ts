"use server";

import { baseDb } from "~/lib/db";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { getServerAuthSession } from "~/server/auth";

// Define a new response type for getMaxOrderInTestRun
export type GetMaxOrderResponse =
  | { success: true; data: number }
  | { success: false; error: string; data: number };

/**
 * Gets the maximum order value for cases in a specific test run.
 * @param testRunId - ID of the test run
 * @returns The maximum order value, or 0 if no cases exist or have an order.
 *
 * NOT wrapped in withActionAuditContext — read-only aggregate, emits
 * no audit events.
 */
export async function getMaxOrderInTestRun(
  testRunId: number
): Promise<GetMaxOrderResponse> {
  const session = await getServerAuthSession();
  if (!session?.user?.id) {
    return { success: false, error: "User not authenticated", data: 0 };
  }

  const run = Number.isInteger(testRunId)
    ? await baseDb.testRuns.findFirst({
        where: { id: testRunId, isDeleted: false },
        select: { projectId: true },
      })
    : null;
  if (!run || !(await userHasProjectAccess(session.user, run.projectId))) {
    return { success: false, error: "Test run not found", data: 0 };
  }

  try {
    const maxOrderResult = await baseDb.testRunCases.aggregate({
      where: { testRunId, isDeleted: false },
      _max: { order: true },
    });
    return { success: true, data: maxOrderResult._max.order ?? 0 };
  } catch (error) {
    console.error("Error getting max order in test run:", error);
    return { success: false, error: "Failed to get max order", data: 0 };
  }
}
