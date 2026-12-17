import { assertReviewGatePasses } from "~/lib/services/reviewGate";
import { ReviewGateError } from "~/lib/utils/errors";
import type { TxClient } from "~/lib/zenstack";

/**
 * Moves a run to its in-progress state with its first results. Nothing
 * changes when it had a result before those in `newResultIds`.
 *
 * The caller writes through the unrestricted client, so the review gate that
 * the access rules apply to a state change is checked here. System admins
 * pass it.
 */
export async function moveRunInProgress(
  tx: TxClient,
  {
    testRunId,
    stateId,
    newResultIds,
    userAccess,
  }: {
    testRunId: number;
    stateId: number;
    newResultIds: number[];
    userAccess: Parameters<typeof assertReviewGatePasses>[4];
  }
): Promise<void> {
  const earlier = await tx.testRunResults.findFirst({
    where: { testRunId, isDeleted: false, id: { notIn: newResultIds } },
    select: { id: true },
  });
  if (earlier) return;

  const gateApprovals = await assertReviewGatePasses(
    tx,
    "RUN",
    testRunId,
    stateId,
    userAccess
  );
  await tx.testRuns.update({ where: { id: testRunId }, data: { stateId } });

  // Every approval the gate used is spent. A gate that crosses several states
  // can use more than one, and fewer stamps than that means someone else spent
  // one meanwhile: the whole transaction is rolled back.
  if (gateApprovals && gateApprovals.approvedRequestIds.length > 0) {
    const stamp = await tx.reviewRequest.updateMany({
      where: {
        id: { in: gateApprovals.approvedRequestIds },
        consumedAt: null,
      },
      data: { consumedAt: new Date() },
    });
    if (stamp.count !== gateApprovals.approvedRequestIds.length) {
      throw new ReviewGateError("REVIEW_REQUIRED", "RUN", testRunId, stateId);
    }
  }
}
