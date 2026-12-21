import { expect, test } from "../../fixtures";

/**
 * Duplicating a test run keeps the order its cases have in the source run.
 */
test.describe("Duplicate Test Run - Case Order", () => {
  test("The duplicate lists its cases in the source run's order", async ({
    page,
    api,
    request,
    baseURL,
  }) => {
    const ts = Date.now();
    const projectId = await api.createProject(`E2E Dup Order ${ts}`);
    const folderId = await api.createFolder(projectId, `Dup Order ${ts}`);

    const caseIds: number[] = [];
    for (const letter of ["A", "B", "C", "D", "E"]) {
      caseIds.push(
        await api.createTestCase(projectId, folderId, `Case ${letter} ${ts}`)
      );
    }
    const [caseA, caseB, caseC, caseD, caseE] = caseIds;

    // The run's own order differs from the order the cases were created in.
    const sourceOrder = [caseD, caseE, caseA, caseB, caseC];
    const runName = `Dup Order Run ${ts}`;
    const sourceRunId = await api.createTestRun(projectId, runName);
    for (const caseId of caseIds) {
      await api.addTestCaseToTestRun(sourceRunId, caseId, {
        order: sourceOrder.indexOf(caseId),
      });
    }

    const readRunCaseIds = async (testRunId: number): Promise<number[]> => {
      const response = await request.get(
        `${baseURL}/api/model/testRunCases/findMany`,
        {
          params: {
            q: JSON.stringify({
              where: { testRunId, isDeleted: false },
              orderBy: [{ order: "asc" }, { id: "asc" }],
              select: { repositoryCaseId: true },
            }),
          },
        }
      );
      expect(response.ok()).toBe(true);
      const rows: Array<{ repositoryCaseId: number }> = (await response.json())
        .data;
      return rows.map((row) => row.repositoryCaseId);
    };

    expect(await readRunCaseIds(sourceRunId)).toEqual(sourceOrder);

    await test.step("Open the duplicate dialog from the run's actions", async () => {
      await page.goto(`/en-US/projects/runs/${projectId}`);
      await page.waitForLoadState("load");
      await page.getByTestId(`testrun-actions-${sourceRunId}`).click();
      await page.getByTestId(`testrun-duplicate-${sourceRunId}`).click();
    });

    await test.step("Keep every status and continue to the new run", async () => {
      const optionsDialog = page.getByRole("dialog");
      await expect(optionsDialog).toBeVisible();
      await optionsDialog.getByRole("button", { name: "Next" }).click();
      await expect(page.getByTestId("run-name-input")).toHaveValue(
        `${runName} - Duplicate`
      );
    });

    await test.step("Create the duplicate with the cases as offered", async () => {
      await page.getByTestId("run-next-button").click();
      await page.getByTestId("run-save-button").click();
      await expect(page.getByTestId("run-save-button")).toBeHidden({
        timeout: 30000,
      });
    });

    let duplicateRunId = 0;
    await expect
      .poll(async () => {
        const response = await request.get(
          `${baseURL}/api/model/testRuns/findFirst`,
          {
            params: {
              q: JSON.stringify({
                where: { duplicatedFromId: sourceRunId, isDeleted: false },
                select: { id: true },
              }),
            },
          }
        );
        duplicateRunId = (await response.json()).data?.id ?? 0;
        return duplicateRunId;
      })
      .toBeGreaterThan(0);

    expect(await readRunCaseIds(duplicateRunId)).toEqual(sourceOrder);
  });
});
