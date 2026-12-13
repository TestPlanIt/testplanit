import { expect, test } from "../../fixtures";

/**
 * Viewing a case's result from a test run
 *
 * The result of a case is in the result history at the bottom of the case
 * panel. A run's case table and the panel, beside the case's status, each
 * have a View Result Details control that goes straight there: the panel
 * opens the history, expands the result recorded in this run and scrolls to
 * it. Stepping to the previous or next case opens that case from the top.
 *
 * A link can also name one saved result. It keeps opening that result after a
 * retest, from the run and from the case's own page.
 */

const COLLAPSED_KEY = "case-panel-collapsed:test-result-history";

test.describe("View a result from a test run", () => {
  // Short enough that the result history starts below the fold of the panel.
  test.use({ viewport: { width: 1280, height: 360 } });

  test("goes from the run table to the result, and stepping opens the next case from the top", async ({
    api,
    page,
  }) => {
    const ts = Date.now();
    const sheet = page.locator(".test-run-details-sheet");
    const notes1 = `Token refresh returns 500 ${ts}`;
    const notes3 = `Export drops the filter ${ts}`;
    let projectId: number | undefined;
    let runId: number | undefined;
    const caseIds: number[] = [];
    const resultIds: number[] = [];

    await test.step("Seed a run with a failed, an untouched and a failed case", async () => {
      projectId = await api.createProject(`E2E View Result ${ts}`);
      const folderId = await api.createFolder(projectId, `Folder ${ts}`);
      for (const n of [1, 2, 3]) {
        caseIds.push(
          await api.createTestCase(
            projectId,
            folderId,
            `Result Case ${n} ${ts}`
          )
        );
      }
      runId = await api.createTestRun(projectId, `View Result Run ${ts}`);
      const failedId = await api.getStatusId("failed");
      const runCase1 = await api.addTestCaseToTestRun(runId, caseIds[0]);
      await api.addTestCaseToTestRun(runId, caseIds[1], { order: 1 });
      const runCase3 = await api.addTestCaseToTestRun(runId, caseIds[2], {
        order: 2,
      });
      resultIds.push(
        await api.createTestResult(runId, runCase1, failedId, { notes: notes1 })
      );
      await api.setTestRunCaseStatus(runCase1, failedId);
      // No status on the run case: the recorded result alone earns the icon.
      resultIds.push(
        await api.createTestResult(runId, runCase3, failedId, { notes: notes3 })
      );
    });

    await test.step("Only the rows with a result offer it", async () => {
      await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);
      await expect(
        page.getByTestId(`testrun-view-result-${caseIds[0]}`)
      ).toBeVisible({ timeout: 20000 });
      await expect(
        page.getByTestId(`testrun-view-result-${caseIds[2]}`)
      ).toBeVisible();
      await expect(
        page.getByTestId(`testrun-view-result-${caseIds[1]}`)
      ).toHaveCount(0);
    });

    await test.step("The row's icon opens the panel at the result", async () => {
      await page.getByTestId(`testrun-view-result-${caseIds[0]}`).click();
      await expect(page).toHaveURL(/showResult=1/);
      await expect(page).toHaveURL(new RegExp(`selectedCase=${caseIds[0]}`));
      await expect(sheet).toBeVisible({ timeout: 15000 });
      await expect(
        sheet.getByTestId(`expand-result-manual-${resultIds[0]}`)
      ).toHaveAttribute("aria-expanded", "true", { timeout: 15000 });
      await expect(sheet.getByText(notes1)).toBeInViewport({ timeout: 15000 });
    });

    await test.step("Next opens the next case from the top and drops the result from the URL", async () => {
      await sheet.getByRole("button", { name: "Next Case" }).click();
      await expect(page).toHaveURL(new RegExp(`selectedCase=${caseIds[1]}`));
      await expect(page).not.toHaveURL(/showResult/);
      await expect(sheet.getByText(`Result Case 2 ${ts}`)).toBeInViewport({
        timeout: 15000,
      });
      await expect(sheet.getByTestId("run-case-view-result")).toHaveCount(0);
    });

    await test.step("Next onto a case with a result leaves the result collapsed", async () => {
      await sheet.getByRole("button", { name: "Next Case" }).click();
      await expect(page).toHaveURL(new RegExp(`selectedCase=${caseIds[2]}`));
      await expect(page).not.toHaveURL(/showResult/);
      await expect(sheet.getByText(`Result Case 3 ${ts}`)).toBeInViewport({
        timeout: 15000,
      });
      await expect(
        sheet.getByTestId(`expand-result-manual-${resultIds[1]}`)
      ).toHaveAttribute("aria-expanded", "false", { timeout: 15000 });
    });

    await test.step("The icon beside its status goes to that result", async () => {
      await sheet.getByTestId("run-case-view-result").click();
      await expect(page).toHaveURL(/showResult=1/);
      await expect(
        sheet.getByTestId(`expand-result-manual-${resultIds[1]}`)
      ).toHaveAttribute("aria-expanded", "true");
      await expect(sheet.getByText(notes3)).toBeInViewport({ timeout: 15000 });
    });
  });

  test("goes from the panel to the result, opening a collapsed history", async ({
    api,
    page,
  }) => {
    const ts = Date.now();
    const sheet = page.locator(".test-run-details-sheet");
    const notes = `Login keeps the old session ${ts}`;
    let projectId: number | undefined;
    let runId: number | undefined;
    let caseId: number | undefined;
    let resultId: number | undefined;

    await test.step("Seed a run with one failed case", async () => {
      projectId = await api.createProject(`E2E View Result Panel ${ts}`);
      const folderId = await api.createFolder(projectId, `Folder ${ts}`);
      caseId = await api.createTestCase(
        projectId,
        folderId,
        `Panel Result Case ${ts}`
      );
      runId = await api.createTestRun(projectId, `Panel Result Run ${ts}`);
      const failedId = await api.getStatusId("failed");
      const runCaseId = await api.addTestCaseToTestRun(runId, caseId);
      resultId = await api.createTestResult(runId, runCaseId, failedId, {
        notes,
      });
      await api.setTestRunCaseStatus(runCaseId, failedId);
    });

    await test.step("Opened the plain way, the case shows from the top", async () => {
      await page.goto(
        `/en-US/projects/runs/${projectId}/${runId}?selectedCase=${caseId}`
      );
      await expect(sheet).toBeVisible({ timeout: 15000 });
      const expander = sheet.getByTestId(`expand-result-manual-${resultId}`);
      await expect(expander).toHaveAttribute("aria-expanded", "false", {
        timeout: 15000,
      });
      await expect(expander).not.toBeInViewport();
    });

    await test.step("View Result Details beside the status goes to the result", async () => {
      await sheet.getByTestId("run-case-view-result").click();
      await expect(
        sheet.getByTestId(`expand-result-manual-${resultId}`)
      ).toHaveAttribute("aria-expanded", "true");
      await expect(sheet.getByText(notes)).toBeInViewport({ timeout: 15000 });
      await expect(page).toHaveURL(/showResult=1/);
    });

    await test.step("A shared link opens a collapsed history at the result", async () => {
      await page.evaluate(
        (key) => window.localStorage.setItem(key, "true"),
        COLLAPSED_KEY
      );
      await page.reload();
      await expect(sheet).toBeVisible({ timeout: 15000 });
      await expect(sheet.getByText(notes)).toBeInViewport({ timeout: 20000 });
      await expect(
        sheet.getByTestId("result-history-collapse-toggle")
      ).toHaveAttribute("aria-expanded", "true");
    });

    await test.step("Closing the panel drops the result from the URL", async () => {
      await sheet.getByRole("button", { name: "Close" }).click();
      await expect(sheet).toBeHidden({ timeout: 15000 });
      await expect(page).not.toHaveURL(/showResult/);
      await expect(page).not.toHaveURL(/selectedCase/);
    });
  });

  test("a link to one result keeps opening that result after a retest", async ({
    api,
    page,
  }) => {
    const ts = Date.now();
    const sheet = page.locator(".test-run-details-sheet");
    const failureNotes = `Total ignores the discount ${ts}`;
    const retestNotes = `Total is right after the fix ${ts}`;
    let projectId: number | undefined;
    let runId: number | undefined;
    let caseId: number | undefined;
    let failureId: number | undefined;
    let retestId: number | undefined;

    await test.step("Seed a case that failed and then passed a retest", async () => {
      projectId = await api.createProject(`E2E Result Link ${ts}`);
      const folderId = await api.createFolder(projectId, `Folder ${ts}`);
      caseId = await api.createTestCase(
        projectId,
        folderId,
        `Result Link Case ${ts}`
      );
      runId = await api.createTestRun(projectId, `Result Link Run ${ts}`);
      const runCaseId = await api.addTestCaseToTestRun(runId, caseId);
      failureId = await api.createTestResult(
        runId,
        runCaseId,
        await api.getStatusId("failed"),
        { notes: failureNotes }
      );
      const passedId = await api.getStatusId("passed");
      retestId = await api.createTestResult(runId, runCaseId, passedId, {
        notes: retestNotes,
      });
      await api.setTestRunCaseStatus(runCaseId, passedId);
    });

    const expander = (resultId: number | undefined) =>
      page.getByTestId(`expand-result-manual-${resultId}`);

    await test.step("The link opens the failure, not the retest", async () => {
      await page.goto(
        `/en-US/projects/runs/${projectId}/${runId}?selectedCase=${caseId}&showResult=manual-${failureId}`
      );
      await expect(sheet).toBeVisible({ timeout: 15000 });
      await expect(expander(failureId)).toHaveAttribute(
        "aria-expanded",
        "true",
        { timeout: 20000 }
      );
      await expect(expander(retestId)).toHaveAttribute(
        "aria-expanded",
        "false"
      );
      await expect(sheet.getByText(failureNotes)).toBeInViewport({
        timeout: 15000,
      });
      await expect(page).toHaveURL(
        new RegExp(`showResult=manual-${failureId}(&|$)`)
      );
    });

    await test.step("Each saved result offers its own link", async () => {
      await expect(
        sheet.getByTestId(`copy-result-link-manual-${failureId}`)
      ).toBeVisible();
      await expect(
        sheet.getByTestId(`copy-result-link-manual-${retestId}`)
      ).toBeVisible();
    });

    await test.step("View Result Details goes on to the run's latest result", async () => {
      await sheet.getByTestId("run-case-view-result").click();
      await expect(page).toHaveURL(/showResult=1(&|$)/);
      await expect(expander(retestId)).toHaveAttribute(
        "aria-expanded",
        "true",
        { timeout: 15000 }
      );
    });

    await test.step("The case's own page opens at a named result too", async () => {
      await page.goto(
        `/en-US/projects/repository/${projectId}/${caseId}?showResult=manual-${failureId}`
      );
      await expect(expander(failureId)).toHaveAttribute(
        "aria-expanded",
        "true",
        { timeout: 20000 }
      );
      await expect(expander(retestId)).toHaveAttribute(
        "aria-expanded",
        "false"
      );
      await expect(page.getByText(failureNotes)).toBeVisible({
        timeout: 15000,
      });
    });

    await test.step("A link to a result that does not exist says so", async () => {
      await page.goto(
        `/en-US/projects/repository/${projectId}/${caseId}?showResult=manual-999999999`
      );
      await expect(
        page
          .locator("[data-sonner-toast]")
          .filter({ hasText: "The linked result could not be found." })
      ).toBeVisible({ timeout: 20000 });
      await expect(expander(failureId)).toHaveAttribute(
        "aria-expanded",
        "false"
      );
      await expect(expander(retestId)).toHaveAttribute(
        "aria-expanded",
        "false"
      );
    });
  });
});
