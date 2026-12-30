import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "../../fixtures";

/**
 * #930, #931: a Dropdown result field stores the selected option's name.
 * Test Result History showed it blank, and Edit Result neither showed the
 * selected option nor let it be changed. A Number result field next to it
 * stopped the edit from saving.
 */
const sameOrigin = { "sec-fetch-site": "same-origin" };

async function readFieldValues(
  request: APIRequestContext,
  baseURL: string | undefined,
  resultId: number
): Promise<Record<number, unknown>> {
  const res = await request.get(
    `${baseURL}/api/model/resultFieldValues/findMany`,
    {
      params: {
        q: JSON.stringify({
          where: { testRunResultsId: resultId },
          select: { fieldId: true, value: true },
        }),
      },
    }
  );
  expect(res.ok()).toBeTruthy();
  const rows = (await res.json()).data as { fieldId: number; value: unknown }[];
  return Object.fromEntries(rows.map((row) => [row.fieldId, row.value]));
}

async function expandResult(page: Page, resultId: number) {
  const toggle = page.getByTestId(`expand-result-manual-${resultId}`);
  await expect(toggle).toBeVisible({ timeout: 30000 });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

async function openEditResult(page: Page, resultId: number) {
  const toggle = page.getByTestId(`expand-result-manual-${resultId}`);
  await expect(toggle).toBeVisible({ timeout: 30000 });
  await page
    .locator("tr")
    .filter({ has: toggle })
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await expect(page.getByTestId("delete-result-button")).toBeVisible({
    timeout: 15000,
  });
}

test("a Dropdown result field is shown in the history and can be changed in Edit Result", async ({
  api,
  page,
  request,
  baseURL,
}) => {
  const ts = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const critical = `Critical ${ts}`;
  const minor = `Minor ${ts}`;

  const projectId = await api.createProject(`E2E Result Dropdown ${ts}`);
  const folderId = await api.createFolder(projectId, `RD Folder ${ts}`);
  const dropdownFieldId = await api.createResultField({
    displayName: `Severity ${ts}`,
    systemName: `severity_${ts.replace(/-/g, "_")}`,
    typeName: "Dropdown",
    isRequired: true,
  });
  await api.createFieldOption({
    name: critical,
    resultFieldId: dropdownFieldId,
    order: 0,
  });
  await api.createFieldOption({
    name: minor,
    resultFieldId: dropdownFieldId,
    order: 1,
  });
  const numberFieldId = await api.createResultField({
    displayName: `Retries ${ts}`,
    systemName: `retries_${ts.replace(/-/g, "_")}`,
    typeName: "Number",
  });
  const templateId = await api.createTemplate({
    name: `RD Template ${ts}`,
    projectIds: [projectId],
  });
  await api.assignResultFieldToTemplate(templateId, dropdownFieldId);
  await api.assignResultFieldToTemplate(templateId, numberFieldId);
  const caseId = await api.createTestCase(
    projectId,
    folderId,
    `RD Case ${ts}`,
    templateId
  );
  const runId = await api.createTestRun(projectId, `RD Run ${ts}`);
  const testRunCaseId = await api.addTestCaseToTestRun(runId, caseId);

  // The values as the Add Result form sends them.
  const submitted = await request.post(
    `${baseURL}/api/test-runs/submit-result`,
    {
      headers: sameOrigin,
      data: {
        testRunId: runId,
        testRunCaseId,
        statusId: await api.getStatusId("failed"),
        attempt: 1,
        testRunCaseVersion: 1,
        fieldValues: [
          { fieldId: dropdownFieldId, value: critical },
          { fieldId: numberFieldId, value: "3" },
        ],
      },
    }
  );
  expect(submitted.status(), await submitted.text()).toBe(200);
  const resultId = (await submitted.json()).result.id as number;

  const history = page.getByTestId("test-result-history");
  const dropdown = page.getByTestId(`result-field-select-${dropdownFieldId}`);

  await page.goto(
    `/en-US/projects/runs/${projectId}/${runId}?selectedCase=${caseId}`
  );

  await test.step("The history shows the selected option", async () => {
    await expandResult(page, resultId);
    await expect(history.getByText(critical, { exact: true })).toBeVisible({
      timeout: 15000,
    });
  });

  await test.step("Edit Result shows the selected option and saves another one", async () => {
    await openEditResult(page, resultId);
    await expect(dropdown).toHaveText(critical, { timeout: 15000 });

    await dropdown.click();
    await page.getByRole("option", { name: minor, exact: true }).click();
    await expect(dropdown).toHaveText(minor);

    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await expect(page.getByTestId("delete-result-button")).toHaveCount(0, {
      timeout: 15000,
    });

    await expect
      .poll(() => readFieldValues(request, baseURL, resultId), {
        timeout: 15000,
      })
      .toMatchObject({ [dropdownFieldId]: minor, [numberFieldId]: "3" });
  });

  await test.step("After a reload the history and Edit Result show the new option", async () => {
    await page.reload();
    await expandResult(page, resultId);
    await expect(history.getByText(minor, { exact: true })).toBeVisible({
      timeout: 15000,
    });
    await expect(history.getByText(critical, { exact: true })).toHaveCount(0);

    await openEditResult(page, resultId);
    await expect(dropdown).toHaveText(minor, { timeout: 15000 });
  });
});
