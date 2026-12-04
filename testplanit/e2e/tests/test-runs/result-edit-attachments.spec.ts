import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "../../fixtures";

/**
 * #807: the Edit Result dialog only offered the upload control, so the
 * attachments a result already had could not be seen, renamed or removed.
 *
 * The dialog now lists them. Changes made there are applied on Save, and a
 * removed attachment is soft-deleted and stays linked to its result, which is
 * how Trash finds it.
 */
const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

type AttachmentRow = {
  name: string;
  note: string | null;
  isDeleted: boolean;
  testRunResultsId: number | null;
};

async function readAttachment(
  request: APIRequestContext,
  baseURL: string | undefined,
  id: number
): Promise<AttachmentRow> {
  const res = await request.get(`${baseURL}/api/model/attachments/findFirst`, {
    params: {
      q: JSON.stringify({
        where: { id },
        select: {
          name: true,
          note: true,
          isDeleted: true,
          testRunResultsId: true,
        },
      }),
    },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).data as AttachmentRow;
}

async function createResultAttachment(
  request: APIRequestContext,
  baseURL: string | undefined,
  userId: string,
  resultId: number,
  name: string
): Promise<number> {
  const res = await request.post(`${baseURL}/api/model/attachments/create`, {
    data: {
      data: {
        name,
        url: `https://example.com/${name}`,
        // No preview is fetched for this type, so the page makes no request
        // to the placeholder host.
        mimeType: "application/octet-stream",
        size: 1,
        createdBy: { connect: { id: userId } },
        testRunResults: { connect: { id: resultId } },
      },
    },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).data.id as number;
}

async function openEditResult(page: Page, resultId: number) {
  const historyRow = page.getByTestId(`expand-result-manual-${resultId}`);
  await expect(historyRow).toBeVisible({ timeout: 30000 });
  await page
    .locator("tr")
    .filter({ has: historyRow })
    .getByRole("button", { name: "Edit", exact: true })
    .click();
  await expect(page.getByTestId("delete-result-button")).toBeVisible({
    timeout: 15000,
  });
}

test.describe("Edit Result lists the result's attachments (#807)", () => {
  test("an existing attachment is listed, and a rename and a removal are applied on Save", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = uid();
    const userId = await api.getCurrentUserId();
    const projectId = await api.createProject(`E2E Result Attachment ${ts}`);
    const folderId = await api.createFolder(projectId, `RA Folder ${ts}`);
    const caseId = await api.createTestCase(
      projectId,
      folderId,
      `RA Case ${ts}`
    );
    const runId = await api.createTestRun(projectId, `RA Run ${ts}`);
    const testRunCaseId = await api.addTestCaseToTestRun(runId, caseId);
    const resultId = await api.createTestResult(
      runId,
      testRunCaseId,
      await api.getStatusId("passed")
    );
    const keptId = await createResultAttachment(
      request,
      baseURL,
      userId,
      resultId,
      `kept-${ts}.bin`
    );
    const removedId = await createResultAttachment(
      request,
      baseURL,
      userId,
      resultId,
      `removed-${ts}.bin`
    );
    const renamed = `renamed-${ts}.bin`;

    const list = page.getByTestId("edit-result-attachments");
    const card = (id: number) => list.getByTestId(`attachment-card-${id}`);

    await page.goto(
      `/en-US/projects/runs/${projectId}/${runId}?selectedCase=${caseId}`
    );

    await test.step("Both attachments are listed in the dialog", async () => {
      await openEditResult(page, resultId);
      await expect(card(keptId)).toBeVisible({ timeout: 15000 });
      await expect(card(removedId)).toBeVisible();
    });

    await test.step("Rename one, remove the other, and nothing changes before Save", async () => {
      await card(keptId).getByRole("textbox", { name: "Name" }).fill(renamed);

      await list.getByTestId(`attachment-delete-${removedId}`).click();
      await page.getByTestId(`attachment-delete-confirm-${removedId}`).click();
      await expect(
        list.getByTestId(`attachment-pending-delete-${removedId}`)
      ).toBeVisible();

      expect(await readAttachment(request, baseURL, keptId)).toMatchObject({
        name: `kept-${ts}.bin`,
        isDeleted: false,
      });
      expect(await readAttachment(request, baseURL, removedId)).toMatchObject({
        isDeleted: false,
      });
    });

    await test.step("Save applies both and keeps the removed attachment linked to its result", async () => {
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Save", exact: true })
        .click();
      await expect(page.getByTestId("delete-result-button")).toHaveCount(0, {
        timeout: 15000,
      });

      await expect
        .poll(() => readAttachment(request, baseURL, removedId), {
          timeout: 15000,
        })
        .toMatchObject({ isDeleted: true, testRunResultsId: resultId });
      expect(await readAttachment(request, baseURL, keptId)).toMatchObject({
        name: renamed,
        isDeleted: false,
        testRunResultsId: resultId,
      });
    });

    await test.step("Reopening the dialog shows the renamed attachment and not the removed one", async () => {
      await openEditResult(page, resultId);
      await expect(card(keptId)).toBeVisible({ timeout: 15000 });
      await expect(
        card(keptId).getByRole("textbox", { name: "Name" })
      ).toHaveValue(renamed);
      await expect(card(removedId)).toHaveCount(0);

      await page.reload();
      await openEditResult(page, resultId);
      await expect(card(keptId)).toBeVisible({ timeout: 15000 });
      await expect(card(removedId)).toHaveCount(0);
    });
  });

  test("closing the dialog without saving changes nothing", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = uid();
    const userId = await api.getCurrentUserId();
    const projectId = await api.createProject(`E2E Result Att Cancel ${ts}`);
    const folderId = await api.createFolder(projectId, `RC Folder ${ts}`);
    const caseId = await api.createTestCase(
      projectId,
      folderId,
      `RC Case ${ts}`
    );
    const runId = await api.createTestRun(projectId, `RC Run ${ts}`);
    const testRunCaseId = await api.addTestCaseToTestRun(runId, caseId);
    const resultId = await api.createTestResult(
      runId,
      testRunCaseId,
      await api.getStatusId("passed")
    );
    const attachmentId = await createResultAttachment(
      request,
      baseURL,
      userId,
      resultId,
      `cancelled-${ts}.bin`
    );

    const list = page.getByTestId("edit-result-attachments");
    const card = list.getByTestId(`attachment-card-${attachmentId}`);

    await page.goto(
      `/en-US/projects/runs/${projectId}/${runId}?selectedCase=${caseId}`
    );
    await openEditResult(page, resultId);
    await expect(card).toBeVisible({ timeout: 15000 });

    await list.getByTestId(`attachment-delete-${attachmentId}`).click();
    await page.getByTestId(`attachment-delete-confirm-${attachmentId}`).click();
    await expect(
      list.getByTestId(`attachment-pending-delete-${attachmentId}`)
    ).toBeVisible();

    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(page.getByTestId("delete-result-button")).toHaveCount(0, {
      timeout: 15000,
    });

    expect(await readAttachment(request, baseURL, attachmentId)).toMatchObject({
      isDeleted: false,
      testRunResultsId: resultId,
    });

    await openEditResult(page, resultId);
    await expect(card).toBeVisible({ timeout: 15000 });
  });
});
