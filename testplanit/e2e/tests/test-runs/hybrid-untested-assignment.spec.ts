import type { APIRequestContext } from "@playwright/test";

import { expect, test } from "../../fixtures";

/**
 * A hybrid run marks a run case completed when any result lands on it. A
 * result recorded as Untested is not an execution, so that case stays in its
 * assignee's work; a passed one leaves it.
 *
 * All calls send `sec-fetch-site: same-origin` (the proxy blocks header-less
 * calls as external API).
 */
const sameOrigin = { "sec-fetch-site": "same-origin" };

interface DashboardData {
  untestedStatusId: number | null;
  testRunCasesAssigned: Array<{
    id: number;
    testRunId: number;
    latestResultStatusId: number | null;
  }>;
}

async function findFirst<T>(
  request: APIRequestContext,
  baseURL: string,
  model: string,
  args: Record<string, unknown>
): Promise<T | null> {
  const q = encodeURIComponent(JSON.stringify(args));
  const res = await request.get(
    `${baseURL}/api/model/${model}/findFirst?q=${q}`,
    { headers: sameOrigin }
  );
  expect(res.ok()).toBe(true);
  return (await res.json()).data as T | null;
}

test.describe("Assigned cases on a hybrid run", () => {
  test("a case recorded as Untested stays in the assignee's work", async ({
    api,
    request,
    baseURL,
  }) => {
    const stamp = Date.now();
    const userId = await api.getCurrentUserId();
    const passedStatusId = await api.getStatusId("passed");
    const untestedStatus = await findFirst<{ id: number }>(
      request,
      baseURL!,
      "status",
      { where: { systemName: "untested" }, select: { id: true } }
    );
    expect(untestedStatus).not.toBeNull();

    const projectId = await api.createProject(`Hybrid Untested ${stamp}`);
    const folderId = await api.createFolder(projectId, `Folder ${stamp}`);
    const untestedCaseId = await api.createTestCase(
      projectId,
      folderId,
      `Recorded untested ${stamp}`
    );
    const passedCaseId = await api.createTestCase(
      projectId,
      folderId,
      `Passed ${stamp}`
    );
    const runId = await api.createTestRun(projectId, `Hybrid run ${stamp}`, {
      testRunType: "HYBRID",
    });
    const untestedRunCaseId = await api.addTestCaseToTestRun(
      runId,
      untestedCaseId,
      { order: 0, assignedToId: userId }
    );
    const passedRunCaseId = await api.addTestCaseToTestRun(
      runId,
      passedCaseId,
      { order: 1, assignedToId: userId }
    );

    const submit = (testRunCaseId: number, statusId: number) =>
      request.post(`${baseURL}/api/test-runs/submit-result`, {
        headers: sameOrigin,
        data: {
          testRunId: runId,
          testRunCaseId,
          statusId,
          attempt: 1,
          testRunCaseVersion: 1,
        },
      });

    await test.step("Record Untested on one case and Passed on the other", async () => {
      expect((await submit(untestedRunCaseId, untestedStatus!.id)).ok()).toBe(
        true
      );
      expect((await submit(passedRunCaseId, passedStatusId)).ok()).toBe(true);
    });

    await test.step("Both run cases were marked completed by the hybrid run", async () => {
      for (const id of [untestedRunCaseId, passedRunCaseId]) {
        const runCase = await findFirst<{ isCompleted: boolean }>(
          request,
          baseURL!,
          "testRunCases",
          { where: { id }, select: { isCompleted: true } }
        );
        expect(runCase?.isCompleted).toBe(true);
      }
    });

    await test.step("The dashboard keeps the Untested case and drops the passed one", async () => {
      const res = await request.get(
        `${baseURL}/api/users/${userId}/dashboard`,
        { headers: sameOrigin }
      );
      expect(res.ok()).toBe(true);
      const data = (await res.json()) as DashboardData;
      const mine = data.testRunCasesAssigned.filter(
        (runCase) => runCase.testRunId === runId
      );
      expect(mine.map((runCase) => runCase.id)).toEqual([untestedRunCaseId]);
      expect(mine[0].latestResultStatusId).toBe(data.untestedStatusId);
    });
  });
});
