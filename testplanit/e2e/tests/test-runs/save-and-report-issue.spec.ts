import { expect, test } from "../../fixtures/index";

/**
 * Save and Report Issue: a failed result is saved, then the Create Issue form
 * opens already filled in from that result.
 *
 * The integration has a fake token, so no issue is created; the test stops at
 * the filled-in form.
 */
test.use({ storageState: "e2e/.auth/admin.json" });

test.describe("Add Result - Save and Report Issue", () => {
  let integrationId: number | undefined;

  test.afterAll(async ({ request, baseURL }) => {
    if (integrationId) {
      await request.delete(`${baseURL}/api/integrations/${integrationId}`);
    }
  });

  test("saves a failed result and opens the Create Issue form filled in from it", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = Date.now();
    const caseName = `Report Case ${ts}`;
    const runName = `Report Run ${ts}`;
    const sheet = page.locator(".test-run-details-sheet");
    let projectId: number | undefined;
    let runId: number | undefined;
    let caseId: number | undefined;
    let failedName = "";
    let passedName = "";

    const statusName = async (id: number) => {
      const response = await request.get(
        `${baseURL}/api/model/status/findFirst`,
        {
          params: {
            q: JSON.stringify({ where: { id }, select: { name: true } }),
          },
        }
      );
      expect(response.ok()).toBe(true);
      return (await response.json()).data.name as string;
    };

    await test.step("Seed a run with one case in a project linked to a tracker", async () => {
      projectId = await api.createProject(`E2E Report Issue ${ts}`);
      const folderId = await api.createFolder(projectId, `Report Folder ${ts}`);
      caseId = await api.createTestCase(projectId, folderId, caseName);
      runId = await api.createTestRun(projectId, runName);
      await api.addTestCaseToTestRun(runId, caseId);

      const integrationResponse = await request.post(
        `${baseURL}/api/integrations`,
        {
          data: {
            name: `E2E Report Issue GitHub ${ts}`,
            type: "GITHUB",
            authType: "PERSONAL_ACCESS_TOKEN",
            config: { personalAccessToken: "ghp_fakeTokenForReportIssue" },
            status: "ACTIVE",
          },
        }
      );
      expect(integrationResponse.status()).toBe(201);
      integrationId = (await integrationResponse.json()).id;

      const linkResponse = await request.post(
        `${baseURL}/api/model/projectIntegration/create`,
        {
          data: {
            data: {
              project: { connect: { id: projectId } },
              integration: { connect: { id: integrationId } },
              isActive: true,
            },
          },
        }
      );
      expect(linkResponse.ok()).toBe(true);

      failedName = await statusName(await api.getStatusId("failed"));
      passedName = await statusName(await api.getStatusId("passed"));
    });

    await test.step("Open Add Result for the case", async () => {
      await page.goto(
        `/en-US/projects/runs/${projectId}/${runId}?selectedCase=${caseId}`
      );
      await page.waitForLoadState("load");
      await expect(sheet).toBeVisible({ timeout: 15000 });
      await sheet.getByRole("button", { name: "Add Result" }).click();
      await expect(page.getByTestId("add-result-save")).toBeVisible({
        timeout: 15000,
      });
    });

    await test.step("A passing result has a plain Save button", async () => {
      await page.getByTestId("add-result-status").click();
      await page.getByRole("option", { name: passedName, exact: true }).click();
      await expect(page.getByTestId("add-result-save")).toBeVisible();
      await expect(page.getByTestId("add-result-save-menu")).toHaveCount(0);
    });

    await test.step("A failed result offers Save and Report Issue", async () => {
      await page.getByTestId("add-result-status").click();
      await page.getByRole("option", { name: failedName, exact: true }).click();
      await expect(page.getByTestId("add-result-save-menu")).toBeVisible({
        timeout: 10000,
      });
    });

    await test.step("The result is saved and the form opens filled in", async () => {
      const saved = page.waitForResponse(
        (response) =>
          response.url().includes("/api/test-runs/submit-result") &&
          response.request().method() === "POST"
      );
      const prefilled = page.waitForResponse((response) =>
        /\/api\/test-runs\/results\/\d+\/issue-body/.test(response.url())
      );
      await page.getByTestId("add-result-save-menu").click();
      await page.getByTestId("add-result-save-and-report").click();

      expect((await saved).ok()).toBe(true);
      expect((await prefilled).ok()).toBe(true);

      await expect(page.getByTestId("add-result-save")).toHaveCount(0);
      const columns = page.getByTestId("create-issue-columns");
      await expect(columns).toBeVisible({ timeout: 15000 });
      await expect(columns.getByRole("textbox").first()).toHaveValue(
        `${failedName}: ${caseName}`
      );
      // GitHub shows formatting, so its description is written in the rich
      // text editor.
      const description = columns
        .getByTestId("issue-description-editor")
        .locator(".ProseMirror");
      await expect(description).toContainText(caseName);
      await expect(description).toContainText(runName);
      await expect(
        description
          .locator(
            `a[href*="/projects/runs/${projectId}/${runId}?selectedCase=${caseId}"]`
          )
          .first()
      ).toBeVisible();
      await expect(columns.locator("textarea")).toHaveCount(0);
    });

    await test.step("Cancelling keeps the saved result and creates no issue", async () => {
      await page
        .getByRole("dialog")
        .last()
        .getByRole("button", { name: "Cancel", exact: true })
        .click();
      await expect(page.getByTestId("create-issue-columns")).toHaveCount(0);

      const resultsResponse = await request.get(
        `${baseURL}/api/model/testRunResults/findMany`,
        {
          params: {
            q: JSON.stringify({
              where: { testRunId: runId, isDeleted: false },
              select: { id: true, issues: { select: { id: true } } },
            }),
          },
        }
      );
      expect(resultsResponse.ok()).toBe(true);
      const results = (await resultsResponse.json()).data as Array<{
        issues: unknown[];
      }>;
      expect(results).toHaveLength(1);
      expect(results[0].issues).toHaveLength(0);
    });
  });
});
