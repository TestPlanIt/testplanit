import type { Page } from "@playwright/test";
import { expect, test } from "../../fixtures/index";

/**
 * A run with more cases than one batch of the "All" view (200): scrolling
 * reaches the last case even when the list refreshes meanwhile, "select all"
 * covers the cases that are not loaded, and a bulk assignment or result
 * reaches every one of them.
 */

test.use({ storageState: "e2e/.auth/admin.json" });
test.describe.configure({ mode: "serial" });

const CASES = 450;
let projectId: number;
let runId: number;
let runUrl: string;
let lastCaseId: number;

/** Scroll whatever holds the case table to its end. */
const scrollToEnd = (page: Page) =>
  page.evaluate(() => {
    let node = document.querySelector<HTMLElement>("tr[data-row-index]");
    while (node) {
      node.scrollTop = node.scrollHeight;
      node = node.parentElement;
    }
    window.scrollTo(0, document.body.scrollHeight);
  });

const openRun = async (page: Page) => {
  await page.goto(runUrl);
  await expect(page.locator("tr[data-row-index]").first()).toBeVisible({
    timeout: 30000,
  });
};

const selectEveryCase = async (page: Page) => {
  await page
    .getByTestId("select-all-cases-checkbox")
    .click({ modifiers: ["Shift"] });
  await expect(page.getByTestId("all-matches-selected")).toBeVisible({
    timeout: 15000,
  });
};

const openFirstRowMenu = (page: Page) =>
  page
    .locator("tr[data-row-index='0']")
    .locator("button[aria-haspopup='menu']")
    .last()
    .click();

test.describe("A run listing more cases than one batch", () => {
  test("setup: a run with 450 cases", async ({ api, request, baseURL }) => {
    test.setTimeout(180000);
    const stamp = Date.now();
    projectId = await api.createProject(`E2E Run Select All ${stamp}`);
    const folderId = await api.getRootFolderId(projectId);
    const caseIds = await api.createTestCasesBatch(
      projectId,
      folderId,
      Array.from({ length: CASES }, (_, index) => `Case ${index + 1} ${stamp}`),
      15
    );
    lastCaseId = caseIds[caseIds.length - 1];
    runId = await api.createTestRun(projectId, `Run ${stamp}`);
    const added = await request.post(
      `${baseURL}/api/test-runs/${runId}/cases`,
      { data: { caseIds } }
    );
    expect(added.ok()).toBe(true);
    runUrl = `/en-US/projects/runs/${projectId}/${runId}?page=1&pageSize=All&view=status`;
  });

  test("scrolling reaches the last case while the list refreshes", async ({
    page,
  }) => {
    test.setTimeout(90000);
    // Re-reads of the first batch are slow, so a refresh is still running when
    // the reader reaches the end of the loaded cases.
    let firstBatchReads = 0;
    await page.route("**/cases/query", async (route) => {
      const body = route.request().postDataJSON();
      if (body?.take === 200 && body?.skip === 0 && ++firstBatchReads > 1) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }
      await route.continue();
    });
    await openRun(page);

    const refresh = page.waitForRequest(
      (request) =>
        request.url().includes("/cases/query") &&
        request.postDataJSON()?.take === 200 &&
        request.postDataJSON()?.skip === 0
    );
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("repositoryCasesChanged"))
    );
    await refresh;
    await scrollToEnd(page);

    // The reader stays at the end of what is loaded: nothing asks again.
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Math.max(
              ...Array.from(
                document.querySelectorAll<HTMLElement>("tr[data-row-index]"),
                (row) => Number(row.dataset.rowIndex)
              )
            )
          ),
        { timeout: 15000 }
      )
      .toBeGreaterThan(199);

    await expect(async () => {
      await scrollToEnd(page);
      await expect(page.getByTestId(`case-row-${lastCaseId}`)).toBeVisible({
        timeout: 1000,
      });
    }).toPass({ timeout: 30000 });
  });

  test("Shift+click selects every case and an assignment reaches them all", async ({
    page,
    api,
    request,
    baseURL,
  }) => {
    test.setTimeout(90000);
    const userId = await api.getCurrentUserId();
    await openRun(page);
    await selectEveryCase(page);

    await openFirstRowMenu(page);
    await page
      .getByRole("menuitem", { name: new RegExp(`Assign.*${CASES}`) })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(String(CASES));
    await dialog.getByRole("combobox").click();
    await page
      .getByRole("option")
      .filter({ hasText: /admin/i })
      .first()
      .click();

    // The saving message stays, and the dialog with it, until the list has
    // been re-read: here that read is held back.
    let releaseReread = () => {};
    const rereadHeld = new Promise<void>((resolve) => {
      releaseReread = resolve;
    });
    await page.route("**/cases/query", async (route) => {
      await rereadHeld;
      await route.continue();
    });
    const saved = page.waitForResponse((response) =>
      response.url().includes("/testRunCases/updateMany")
    );
    const reread = page.waitForRequest((r) => r.url().includes("/cases/query"));
    await dialog.getByRole("button", { name: "Save" }).click();
    expect((await saved).ok()).toBe(true);
    await reread;
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("button", { name: "Saving" })).toBeVisible();

    releaseReread();
    await expect(dialog).toBeHidden({ timeout: 30000 });

    const count = await request.get(
      `${baseURL}/api/model/testRunCases/count?q=${encodeURIComponent(
        JSON.stringify({
          where: { testRunId: runId, assignedToId: userId },
        })
      )}`
    );
    expect((await count.json()).data).toBe(CASES);
  });

  test("a bulk result is recorded on every selected case", async ({
    page,
    request,
    baseURL,
  }) => {
    test.setTimeout(240000);
    await openRun(page);
    await selectEveryCase(page);

    await openFirstRowMenu(page);
    await page
      .getByRole("menuitem", { name: new RegExp(`Result.*${CASES}`) })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(String(CASES));
    await dialog.getByRole("combobox").first().click();
    await page.getByRole("option", { name: "Passed" }).click();
    await dialog.getByTestId("add-result-save").click();
    // With a result on every case, the page offers to complete the run. It
    // does that only once the last result is in.
    await expect(
      page.getByRole("dialog", { name: "Complete Test Run" })
    ).toBeVisible({ timeout: 180000 });
    await expect(page.getByTestId("add-result-save")).toHaveCount(0);

    const count = await request.get(
      `${baseURL}/api/model/testRunResults/count?q=${encodeURIComponent(
        JSON.stringify({ where: { testRunId: runId, isDeleted: false } })
      )}`
    );
    expect((await count.json()).data).toBe(CASES);
  });
});
