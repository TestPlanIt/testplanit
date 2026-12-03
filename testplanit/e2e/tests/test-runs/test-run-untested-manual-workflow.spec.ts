import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "../../fixtures";

/**
 * A run that mixes automated and manual cases: hand out only the cases a
 * tester still has to run, then execute them without leaving the filtered
 * list.
 *
 * Covers:
 * - Distribute assignments defaults to manual cases with no result (and any
 *   recorded as Untested) and reports what it left out, by reason
 * - "Start manual testing" and the execution panel's Next/Previous follow the
 *   case list's active filters
 * - The Assigned to me filter is applied on opening a run that has cases
 *   assigned to the viewer
 * - The Untested and Manual quick filters: Untested covers cases with no
 *   result (Pending) and cases recorded with the Untested status
 */
const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function findFirst<T>(
  request: APIRequestContext,
  baseURL: string,
  model: string,
  args: Record<string, unknown>
): Promise<T> {
  const res = await request.get(`${baseURL}/api/model/${model}/findFirst`, {
    params: { q: JSON.stringify(args) },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()).data as T;
}

const row = (page: Page, caseId: number) =>
  page.locator(`[data-row-id="${caseId}"]`);

test.describe("Untested and manual cases in a mixed run", () => {
  test("distributes only untested manual cases by default", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = uid();
    const userId = await api.getCurrentUserId();
    const user = await findFirst<{ name: string }>(request, baseURL!, "user", {
      where: { id: userId },
      select: { name: true },
    });
    const passedId = await api.getStatusId("passed");

    const projectId = await api.createProject(`E2E Distribute ${ts}`);
    const folderId = await api.createFolder(projectId, `Folder ${ts}`);
    const manualA = await api.createTestCase(projectId, folderId, `M-A ${ts}`);
    const manualB = await api.createTestCase(projectId, folderId, `M-B ${ts}`);
    const manualPassed = await api.createTestCase(
      projectId,
      folderId,
      `M-Passed ${ts}`
    );
    const autoUntested = await api.createTestCase(
      projectId,
      folderId,
      `A-Untested ${ts}`
    );
    const autoPassed = await api.createTestCase(
      projectId,
      folderId,
      `A-Passed ${ts}`
    );
    await api.setCaseAutomated(autoUntested, true);
    await api.setCaseAutomated(autoPassed, true);

    const runId = await api.createTestRun(projectId, `Run ${ts}`);
    await api.addTestCaseToTestRun(runId, manualA, { order: 0 });
    await api.addTestCaseToTestRun(runId, manualB, { order: 1 });
    await api.addTestCaseToTestRun(runId, manualPassed, {
      order: 2,
      statusId: passedId,
    });
    await api.addTestCaseToTestRun(runId, autoUntested, { order: 3 });
    await api.addTestCaseToTestRun(runId, autoPassed, {
      order: 4,
      statusId: passedId,
    });

    await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);
    await page.getByTestId("run-distribute-assignments").click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByTestId("distribute-status-list")).toBeVisible({
      timeout: 15000,
    });

    await test.step("Pending and Only manual cases are on by default", async () => {
      await expect(
        dialog.getByTestId("distribute-status-pending")
      ).toBeChecked();
      await expect(
        dialog.getByTestId(`distribute-status-${passedId}`)
      ).not.toBeChecked();
      await expect(dialog.getByTestId("distribute-only-manual")).toBeChecked();
    });

    await test.step("Pick a team member", async () => {
      await dialog.getByRole("combobox").click();
      await page.getByRole("option", { name: user.name }).first().click();
      await page.keyboard.press("Escape");
    });

    const previewCount = dialog.getByTestId(
      `distribute-preview-cases-${userId}`
    );
    const skipped = dialog.getByTestId("distribute-skipped");

    await test.step("The preview counts the two untested manual cases and what it left out", async () => {
      await expect(previewCount).toHaveText("2", { timeout: 15000 });
      await expect(skipped).toContainText(
        "2 cases are left out because their status is not selected."
      );
      await expect(skipped).toContainText("1 automated case is left out.");
    });

    await test.step("Turning Only manual cases off adds the untested automated case", async () => {
      await dialog.getByTestId("distribute-only-manual").click();
      await expect(previewCount).toHaveText("3", { timeout: 15000 });
      await expect(skipped).not.toContainText("automated");
      await dialog.getByTestId("distribute-only-manual").click();
      await expect(previewCount).toHaveText("2", { timeout: 15000 });
    });

    await test.step("Select All ticks every status and Deselect All clears them", async () => {
      const selectAll = dialog.getByTestId("distribute-status-select-all");
      await expect(selectAll).toHaveText("Select All");
      await selectAll.click();
      await expect(
        dialog.getByTestId(`distribute-status-${passedId}`)
      ).toBeChecked();
      await expect(selectAll).toHaveText("Deselect All");
      await expect(previewCount).toHaveText("3", { timeout: 15000 });

      await selectAll.click();
      await expect(
        dialog.getByTestId("distribute-status-pending")
      ).not.toBeChecked();
      await expect(selectAll).toHaveText("Select All");
      await expect(
        dialog.getByRole("button", { name: "Assign", exact: true })
      ).toBeDisabled();

      await dialog.getByTestId("distribute-status-pending").click();
      await expect(previewCount).toHaveText("2", { timeout: 15000 });
    });

    await test.step("Assign", async () => {
      await dialog.getByRole("button", { name: "Assign", exact: true }).click();
      await expect(dialog).toBeHidden({ timeout: 15000 });
    });

    await test.step("Only the untested manual cases were assigned", async () => {
      await expect
        .poll(
          async () => {
            const runCases = await api.getTestRunCases(runId);
            return runCases
              .filter((runCase) => runCase.assignedToId === userId)
              .map((runCase) => runCase.repositoryCaseId)
              .sort((a, b) => a - b);
          },
          { timeout: 15000 }
        )
        .toEqual([manualA, manualB].sort((a, b) => a - b));
      const runCases = await api.getTestRunCases(runId);
      const unassigned = runCases
        .filter((runCase) => runCase.assignedToId === null)
        .map((runCase) => runCase.repositoryCaseId)
        .sort((a, b) => a - b);
      expect(unassigned).toEqual(
        [manualPassed, autoUntested, autoPassed].sort((a, b) => a - b)
      );
    });
  });

  test("distributes a picked status for a retest round", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = uid();
    const userId = await api.getCurrentUserId();
    const user = await findFirst<{ name: string }>(request, baseURL!, "user", {
      where: { id: userId },
      select: { name: true },
    });
    const failedId = await api.getStatusId("failed");

    const projectId = await api.createProject(`E2E Retest ${ts}`);
    const folderId = await api.createFolder(projectId, `Folder ${ts}`);
    const untested = await api.createTestCase(projectId, folderId, `U ${ts}`);
    const failed = await api.createTestCase(projectId, folderId, `F ${ts}`);
    const runId = await api.createTestRun(projectId, `Run ${ts}`);
    await api.addTestCaseToTestRun(runId, untested, { order: 0 });
    await api.addTestCaseToTestRun(runId, failed, {
      order: 1,
      statusId: failedId,
    });

    await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);
    await page.getByTestId("run-distribute-assignments").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByTestId("distribute-status-list")).toBeVisible({
      timeout: 15000,
    });
    // No automated cases in this run, so the switch has nothing to offer.
    await expect(dialog.getByTestId("distribute-only-manual")).toHaveCount(0);

    await dialog.getByTestId("distribute-status-pending").click();
    await dialog.getByTestId(`distribute-status-${failedId}`).click();
    await dialog.getByRole("combobox").click();
    await page.getByRole("option", { name: user.name }).first().click();
    await page.keyboard.press("Escape");

    await expect(
      dialog.getByTestId(`distribute-preview-cases-${userId}`)
    ).toHaveText("1", { timeout: 15000 });
    await dialog.getByRole("button", { name: "Assign", exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 15000 });

    await expect
      .poll(
        async () => {
          const runCases = await api.getTestRunCases(runId);
          return runCases
            .filter((runCase) => runCase.assignedToId === userId)
            .map((runCase) => runCase.repositoryCaseId);
        },
        { timeout: 15000 }
      )
      .toEqual([failed]);
  });

  test("Start manual testing and Next follow the filtered list", async ({
    api,
    page,
  }) => {
    const ts = uid();
    const userId = await api.getCurrentUserId();
    const passedId = await api.getStatusId("passed");

    const projectId = await api.createProject(`E2E Start ${ts}`);
    const folderId = await api.createFolder(projectId, `Folder ${ts}`);
    const automated = await api.createTestCase(projectId, folderId, `A ${ts}`);
    const passed = await api.createTestCase(projectId, folderId, `P ${ts}`);
    const othersFirst = await api.createTestCase(
      projectId,
      folderId,
      `Other-1 ${ts}`
    );
    const mineFirst = await api.createTestCase(
      projectId,
      folderId,
      `Mine-1 ${ts}`
    );
    const othersSecond = await api.createTestCase(
      projectId,
      folderId,
      `Other-2 ${ts}`
    );
    const mineSecond = await api.createTestCase(
      projectId,
      folderId,
      `Mine-2 ${ts}`
    );
    await api.setCaseAutomated(automated, true);

    const runId = await api.createTestRun(projectId, `Run ${ts}`);
    await api.addTestCaseToTestRun(runId, automated, { order: 0 });
    await api.addTestCaseToTestRun(runId, passed, {
      order: 1,
      statusId: passedId,
    });
    await api.addTestCaseToTestRun(runId, othersFirst, { order: 2 });
    await api.addTestCaseToTestRun(runId, mineFirst, {
      order: 3,
      assignedToId: userId,
    });
    await api.addTestCaseToTestRun(runId, othersSecond, { order: 4 });
    await api.addTestCaseToTestRun(runId, mineSecond, {
      order: 5,
      assignedToId: userId,
    });

    // The filter is given in the link, as a shared or bookmarked run URL
    // carries it, so the test does not depend on it being applied on arrival.
    const assignedToMeFilter = encodeURIComponent(`assignedTo:in:${userId}`);
    await page.goto(
      `/en-US/projects/runs/${projectId}/${runId}?f=${assignedToMeFilter}`
    );
    const assignedToMe = page.getByTestId("filter-quick-assigned-me");
    await expect(assignedToMe).toHaveAttribute("aria-pressed", "true", {
      timeout: 20000,
    });
    await expect(row(page, mineFirst)).toBeVisible({ timeout: 15000 });
    await expect(row(page, othersFirst)).toHaveCount(0);

    const sheet = page.locator(".test-run-details-sheet");
    const start = page.getByTestId("start-manual-testing-button");

    await test.step("Start opens my first untested manual case", async () => {
      await start.click();
      await expect(page).toHaveURL(new RegExp(`selectedCase=${mineFirst}\\b`), {
        timeout: 15000,
      });
      await expect(sheet).toBeVisible({ timeout: 15000 });
    });

    await test.step("Next skips the case assigned to nobody", async () => {
      await sheet.getByRole("button", { name: "Next Case" }).click();
      await expect(page).toHaveURL(
        new RegExp(`selectedCase=${mineSecond}\\b`),
        { timeout: 15000 }
      );
      await expect(
        sheet.getByRole("button", { name: "Next Case" })
      ).toBeDisabled({ timeout: 15000 });
      await sheet.getByRole("button", { name: "Previous Case" }).click();
      await expect(page).toHaveURL(new RegExp(`selectedCase=${mineFirst}\\b`), {
        timeout: 15000,
      });
    });

    await test.step("Without the filter, Start skips the automated and the passed case", async () => {
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden({ timeout: 15000 });
      await assignedToMe.click();
      await expect(assignedToMe).toHaveAttribute("aria-pressed", "false", {
        timeout: 15000,
      });
      await expect(row(page, othersFirst)).toBeVisible({ timeout: 15000 });
      await start.click();
      await expect(page).toHaveURL(
        new RegExp(`selectedCase=${othersFirst}\\b`),
        { timeout: 15000 }
      );
    });
  });

  test("applies the Assigned to me filter when a run with my cases is opened", async ({
    api,
    page,
  }) => {
    const ts = uid();
    const userId = await api.getCurrentUserId();
    const projectId = await api.createProject(`E2E Auto Filter ${ts}`);
    const folderId = await api.createFolder(projectId, `Folder ${ts}`);
    const others = await api.createTestCase(projectId, folderId, `O ${ts}`);
    const mine = await api.createTestCase(projectId, folderId, `M ${ts}`);
    const runId = await api.createTestRun(projectId, `Run ${ts}`);
    await api.addTestCaseToTestRun(runId, others, { order: 0 });
    await api.addTestCaseToTestRun(runId, mine, {
      order: 1,
      assignedToId: userId,
    });

    await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);

    // The filter and the folder tree's own URL write land together on
    // arrival; the filter has to survive that.
    await expect(page.getByTestId("filter-quick-assigned-me")).toHaveAttribute(
      "aria-pressed",
      "true",
      { timeout: 20000 }
    );
    await expect(row(page, mine)).toBeVisible({ timeout: 15000 });
    await expect(row(page, others)).toHaveCount(0);
    await expect(page).toHaveURL(/[?&]f=assignedTo/);
    await expect(page).toHaveURL(/[?&]node=\d+/);

    await test.step("Start opens my case", async () => {
      await page.getByTestId("start-manual-testing-button").click();
      await expect(page).toHaveURL(new RegExp(`selectedCase=${mine}\\b`), {
        timeout: 15000,
      });
    });
  });

  test("names the viewer in the Assigned To chip when nothing is assigned to them", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = uid();
    const userId = await api.getCurrentUserId();
    const user = await findFirst<{ name: string }>(request, baseURL!, "user", {
      where: { id: userId },
      select: { name: true },
    });
    const projectId = await api.createProject(`E2E Chip Name ${ts}`);
    const folderId = await api.createFolder(projectId, `Folder ${ts}`);
    const caseId = await api.createTestCase(projectId, folderId, `C ${ts}`);
    const runId = await api.createTestRun(projectId, `Run ${ts}`);
    await api.addTestCaseToTestRun(runId, caseId, { order: 0 });

    await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);
    await expect(row(page, caseId)).toBeVisible({ timeout: 20000 });
    await page.getByTestId("filter-quick-assigned-me").click();

    const bar = page.getByTestId("filter-bar");
    await expect(bar).toContainText(user.name.trim(), { timeout: 15000 });
    await expect(bar).not.toContainText(userId);
    await expect(row(page, caseId)).toHaveCount(0);
  });

  test("Untested and Manual quick filters narrow the run's case list", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = uid();
    const passedId = await api.getStatusId("passed");
    const seededUntested = await findFirst<{ id: number }>(
      request,
      baseURL!,
      "status",
      { where: { systemName: "untested" }, select: { id: true } }
    );

    const projectId = await api.createProject(`E2E Quick Filters ${ts}`);
    const folderId = await api.createFolder(projectId, `Folder ${ts}`);
    const manualSeeded = await api.createTestCase(
      projectId,
      folderId,
      `M-Seeded ${ts}`
    );
    const manualPassed = await api.createTestCase(
      projectId,
      folderId,
      `M-Passed ${ts}`
    );
    const autoUntested = await api.createTestCase(
      projectId,
      folderId,
      `A-Untested ${ts}`
    );
    await api.setCaseAutomated(autoUntested, true);

    const runId = await api.createTestRun(projectId, `Run ${ts}`);
    // Recorded as Untested: on an open run a status of its own, apart from
    // the cases with no status (Pending). Both are still to be tested.
    await api.addTestCaseToTestRun(runId, manualSeeded, {
      order: 0,
      statusId: seededUntested.id,
    });
    await api.addTestCaseToTestRun(runId, manualPassed, {
      order: 1,
      statusId: passedId,
    });
    await api.addTestCaseToTestRun(runId, autoUntested, { order: 2 });

    await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);
    await expect(row(page, manualPassed)).toBeVisible({ timeout: 20000 });

    await test.step("Untested keeps the Pending case and the one recorded as Untested", async () => {
      await page.getByTestId("filter-quick-untested").click();
      await expect(row(page, manualPassed)).toHaveCount(0, { timeout: 15000 });
      await expect(row(page, manualSeeded)).toBeVisible();
      await expect(row(page, autoUntested)).toBeVisible();
    });

    await test.step("Manual drops the automated case", async () => {
      await page.getByTestId("filter-quick-manual").click();
      await expect(row(page, autoUntested)).toHaveCount(0, { timeout: 15000 });
      await expect(row(page, manualSeeded)).toBeVisible();
    });

    await test.step("Start opens the one case left in the list", async () => {
      await page.getByTestId("start-manual-testing-button").click();
      await expect(page).toHaveURL(
        new RegExp(`selectedCase=${manualSeeded}\\b`),
        { timeout: 15000 }
      );
    });
  });
});
