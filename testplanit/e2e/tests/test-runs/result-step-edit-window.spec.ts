import type { APIRequestContext, Page } from "@playwright/test";

import { expect, stubBellSSE, test } from "../../fixtures";

/**
 * Step results follow their result's edit window. They are recorded and
 * edited together with the result (`submit-result`, `edit-result`), so a
 * result with steps can be recorded while editing is off, and the step
 * results cannot be changed through the model API once the window closes.
 */
const sameOrigin = { "sec-fetch-site": "same-origin" };

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

type StepResultRow = { id: number; stepId: number; statusId: number };

async function stepResultsOf(
  request: APIRequestContext,
  baseURL: string | undefined,
  testRunCaseId: number
) {
  const res = await request.get(
    `${baseURL}/api/model/testRunResults/findFirst`,
    {
      headers: sameOrigin,
      params: {
        q: JSON.stringify({
          where: { testRunCaseId, isDeleted: false },
          orderBy: { id: "desc" },
          select: {
            id: true,
            stepResults: {
              where: { isDeleted: false },
              select: { id: true, stepId: true, statusId: true },
            },
          },
        }),
      },
    }
  );
  expect(res.ok()).toBeTruthy();
  return (await res.json()).data as {
    id: number;
    stepResults: StepResultRow[];
  } | null;
}

async function statusName(
  request: APIRequestContext,
  baseURL: string | undefined,
  id: number
) {
  const res = await request.get(`${baseURL}/api/model/status/findUnique`, {
    headers: sameOrigin,
    params: { q: JSON.stringify({ where: { id }, select: { name: true } }) },
  });
  return (await res.json()).data.name as string;
}

async function chooseStatus(page: Page, triggerTestId: string, name: string) {
  await page.getByTestId(triggerTestId).click();
  await page.getByRole("option", { name, exact: true }).click();
  await expect(page.getByTestId(triggerTestId)).toContainText(name);
}

test("records a result with its step results while editing is off, and they stay as recorded", async ({
  api,
  request,
  baseURL,
  browser,
}) => {
  const ts = Date.now();
  const projectId = await api.createProject(`E2E StepWindow ${ts}`);
  const folderId = await api.createFolder(projectId, `SW Folder ${ts}`);
  const caseId = await api.createTestCase(projectId, folderId, `SW Case ${ts}`);
  const stepIds = await api.addStepsToTestCase(caseId, [
    { step: doc("Open the page"), expectedResult: doc("It opens"), order: 0 },
    { step: doc("Press save"), expectedResult: doc("It saves"), order: 1 },
  ]);
  const runId = await api.createTestRun(projectId, `SW Run ${ts}`);
  const testRunCaseId = await api.addTestCaseToTestRun(runId, caseId);
  const passedId = await api.getStatusId("passed");
  const failedId = await api.getStatusId("failed");
  const passedName = await statusName(request, baseURL, passedId);
  const failedName = await statusName(request, baseURL, failedId);

  await request.patch(`${baseURL}/api/model/projects/update`, {
    headers: sameOrigin,
    data: {
      where: { id: projectId },
      data: { editResultsDurationSeconds: 0 },
    },
  });

  const roleId = await api.createRole(`sw_role_${ts}`);
  for (const area of ["TestCaseRepository", "TestRuns", "TestRunResults"]) {
    await api.setRolePermission({ roleId, area, canAddEdit: true });
  }
  const email = `sw-user-${ts}@example.com`;
  const password = "testpassword123";
  const userResult = await api.createUser({
    name: "Step Window User",
    email,
    password,
    access: "USER",
    roleId,
  });
  await api.giveUserProjectAccess({
    userId: userResult.data.id,
    projectId,
    accessType: "GLOBAL_ROLE",
  });
  await api.updateUserPreferences({
    userId: userResult.data.id,
    hasCompletedWelcomeTour: true,
  });

  const userContext = await browser.newContext();
  // The project's storageState seeds every new context with the admin session.
  await userContext.clearCookies();
  const userPage = await userContext.newPage();
  try {
    await test.step("Sign in as the non-admin user", async () => {
      await stubBellSSE(userPage);
      await userPage.goto(`${baseURL}/en-US/signin`);
      await userPage.waitForLoadState("networkidle");
      await userPage.getByTestId("email-input").fill(email);
      await userPage.getByTestId("password-input").fill(password);
      await userPage.getByTestId("signin-button").click();
      await userPage.waitForURL(/\/en-US\/?$/, { timeout: 30000 });
    });

    const modal = userPage.getByRole("dialog", { name: "Add Result" });
    await test.step("Record a failed result with one passed and one failed step", async () => {
      await userPage.goto(
        `${baseURL}/en-US/projects/runs/${projectId}/${runId}?selectedCase=${caseId}`
      );
      await userPage
        .getByRole("button", { name: "Add Result" })
        .first()
        .click({ timeout: 30000 });
      await expect(modal).toBeVisible({ timeout: 15000 });
      await chooseStatus(userPage, `step-status-${stepIds[0]}`, passedName);
      await chooseStatus(userPage, `step-status-${stepIds[1]}`, failedName);
      await modal.getByRole("button", { name: "Save" }).click();
      await expect(modal).toBeHidden({ timeout: 15000 });
    });

    let recorded: Awaited<ReturnType<typeof stepResultsOf>> = null;
    await test.step("Both step results were recorded with the result", async () => {
      await expect(async () => {
        recorded = await stepResultsOf(request, baseURL, testRunCaseId);
        expect(
          recorded?.stepResults
            .map(({ stepId, statusId }) => ({ stepId, statusId }))
            .sort((a, b) => a.stepId - b.stepId)
        ).toEqual([
          { stepId: stepIds[0], statusId: passedId },
          { stepId: stepIds[1], statusId: failedId },
        ]);
      }).toPass({ timeout: 15000 });
    });

    await test.step("The step results cannot be changed or added to afterwards", async () => {
      const passedStep = recorded!.stepResults.find(
        (row) => row.stepId === stepIds[0]
      )!;
      const changed = await userContext.request.patch(
        `${baseURL}/api/model/testRunStepResults/update`,
        {
          headers: sameOrigin,
          data: {
            where: { id: passedStep.id },
            data: { statusId: failedId },
          },
        }
      );
      expect(changed.status()).toBe(403);
      expect((await changed.json())?.error?.code).toBe("EDIT_WINDOW_EXPIRED");

      const nestedChange = await userContext.request.patch(
        `${baseURL}/api/model/testRunResults/update`,
        {
          headers: sameOrigin,
          data: {
            where: { id: recorded!.id },
            data: {
              stepResults: {
                updateMany: {
                  where: { id: passedStep.id },
                  data: { statusId: failedId },
                },
              },
            },
          },
        }
      );
      expect(nestedChange.status()).toBe(403);

      const after = await stepResultsOf(request, baseURL, testRunCaseId);
      expect(
        after?.stepResults.find((row) => row.id === passedStep.id)?.statusId
      ).toBe(passedId);
    });
  } finally {
    await userContext.close();
  }
});

test("changes and adds step results in the Edit Result dialog", async ({
  api,
  page,
  request,
  baseURL,
}) => {
  const ts = Date.now();
  const projectId = await api.createProject(`E2E StepEdit ${ts}`);
  const folderId = await api.createFolder(projectId, `SE Folder ${ts}`);
  const caseId = await api.createTestCase(projectId, folderId, `SE Case ${ts}`);
  const stepIds = await api.addStepsToTestCase(caseId, [
    { step: doc("Open the page"), expectedResult: doc("It opens"), order: 0 },
    { step: doc("Press save"), expectedResult: doc("It saves"), order: 1 },
  ]);
  const runId = await api.createTestRun(projectId, `SE Run ${ts}`);
  const testRunCaseId = await api.addTestCaseToTestRun(runId, caseId);
  const passedId = await api.getStatusId("passed");
  const failedId = await api.getStatusId("failed");
  const passedName = await statusName(request, baseURL, passedId);
  const failedName = await statusName(request, baseURL, failedId);

  let resultId = 0;
  await test.step("Record a result with one step result through submit-result", async () => {
    const res = await request.post(`${baseURL}/api/test-runs/submit-result`, {
      headers: sameOrigin,
      data: {
        testRunId: runId,
        testRunCaseId,
        statusId: passedId,
        testRunCaseVersion: 1,
        stepResults: [{ stepId: stepIds[0], statusId: passedId }],
      },
    });
    expect(res.ok()).toBeTruthy();
    resultId = (await res.json()).result.id;
  });

  await test.step("Change the first step to failed and give the second one a status", async () => {
    await stubBellSSE(page);
    await page.goto(
      `/en-US/projects/runs/${projectId}/${runId}?selectedCase=${caseId}`
    );
    const historyRow = page.getByTestId(`expand-result-manual-${resultId}`);
    await expect(historyRow).toBeVisible({ timeout: 30000 });
    await page
      .locator("tr")
      .filter({ has: historyRow })
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(
      page.getByTestId(`edit-step-status-${stepIds[0]}`)
    ).toBeVisible({ timeout: 15000 });
    await chooseStatus(page, `edit-step-status-${stepIds[0]}`, failedName);
    await chooseStatus(page, `edit-step-status-${stepIds[1]}`, passedName);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByTestId(`edit-step-status-${stepIds[0]}`)).toBeHidden(
      { timeout: 15000 }
    );
  });

  await test.step("The edit changed one step result and added the other", async () => {
    await expect(async () => {
      const saved = await stepResultsOf(request, baseURL, testRunCaseId);
      expect(saved?.id).toBe(resultId);
      expect(
        saved?.stepResults
          .map(({ stepId, statusId }) => ({ stepId, statusId }))
          .sort((a, b) => a.stepId - b.stepId)
      ).toEqual([
        { stepId: stepIds[0], statusId: failedId },
        { stepId: stepIds[1], statusId: passedId },
      ]);
    }).toPass({ timeout: 15000 });
  });
});
