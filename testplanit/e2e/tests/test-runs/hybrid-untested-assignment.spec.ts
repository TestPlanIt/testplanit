import type { APIRequestContext } from "@playwright/test";

import { expect, test } from "../../fixtures";

/**
 * A hybrid run marks a run case completed when a result lands on it. A result
 * recorded as Untested is not an execution: it leaves the case not completed
 * and in its assignee's work, while a passed case leaves that work until its
 * result is deleted.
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
  test("a case recorded as Untested is not completed and stays in the assignee's work", async ({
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
          testRunCaseVersion: 1,
        },
      });

    const completion = (id: number) =>
      findFirst<{ isCompleted: boolean; completedAt: string | null }>(
        request,
        baseURL!,
        "testRunCases",
        { where: { id }, select: { isCompleted: true, completedAt: true } }
      );

    const myCasesInRun = async () => {
      const res = await request.get(
        `${baseURL}/api/users/${userId}/dashboard`,
        { headers: sameOrigin }
      );
      expect(res.ok()).toBe(true);
      const data = (await res.json()) as DashboardData;
      return {
        untestedStatusId: data.untestedStatusId,
        cases: data.testRunCasesAssigned.filter(
          (runCase) => runCase.testRunId === runId
        ),
      };
    };

    await test.step("Record Untested on one case and Passed on the other", async () => {
      expect((await submit(untestedRunCaseId, untestedStatus!.id)).ok()).toBe(
        true
      );
      expect((await submit(passedRunCaseId, passedStatusId)).ok()).toBe(true);
    });

    await test.step("Only the passed case is marked completed", async () => {
      expect(await completion(untestedRunCaseId)).toEqual({
        isCompleted: false,
        completedAt: null,
      });
      const passed = await completion(passedRunCaseId);
      expect(passed?.isCompleted).toBe(true);
      expect(passed?.completedAt).not.toBeNull();
    });

    await test.step("The dashboard keeps the Untested case and drops the passed one", async () => {
      const mine = await myCasesInRun();
      expect(mine.cases.map((runCase) => runCase.id)).toEqual([
        untestedRunCaseId,
      ]);
      expect(mine.cases[0].latestResultStatusId).toBe(mine.untestedStatusId);
    });

    await test.step("Untested recorded after a pass returns the case to not completed", async () => {
      expect((await submit(untestedRunCaseId, passedStatusId)).ok()).toBe(true);
      expect((await completion(untestedRunCaseId))?.isCompleted).toBe(true);
      expect((await myCasesInRun()).cases).toEqual([]);

      expect((await submit(untestedRunCaseId, untestedStatus!.id)).ok()).toBe(
        true
      );
      expect(await completion(untestedRunCaseId)).toEqual({
        isCompleted: false,
        completedAt: null,
      });
    });

    await test.step("A case marked completed while Untested still shows", async () => {
      await api.completeTestRunCase(untestedRunCaseId);
      expect((await completion(untestedRunCaseId))?.isCompleted).toBe(true);

      const mine = await myCasesInRun();
      expect(mine.cases.map((runCase) => runCase.id)).toEqual([
        untestedRunCaseId,
      ]);
    });

    await test.step("A case whose only result is deleted returns to the assignee's work", async () => {
      const pass = await findFirst<{ id: number }>(
        request,
        baseURL!,
        "testRunResults",
        {
          where: { testRunCaseId: passedRunCaseId, isDeleted: false },
          select: { id: true },
        }
      );
      const res = await request.post(`${baseURL}/api/test-runs/delete-result`, {
        headers: sameOrigin,
        data: { resultId: pass!.id },
      });
      expect(res.ok()).toBe(true);

      const mine = await myCasesInRun();
      expect(mine.cases.map((runCase) => runCase.id)).toEqual([
        untestedRunCaseId,
        passedRunCaseId,
      ]);
      expect(
        mine.cases.find((runCase) => runCase.id === passedRunCaseId)
          ?.latestResultStatusId
      ).toBeNull();
    });
  });
});
