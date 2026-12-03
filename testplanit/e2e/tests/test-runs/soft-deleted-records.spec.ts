import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "../../fixtures";

/**
 * Soft-deleted records must stop being shown.
 *
 * A soft delete only flips `isDeleted`; nothing hides the row unless the read
 * that loads it says so. Two reads did not:
 *
 *   #804  the result history listed a deleted result after a reload, and
 *         deleting it a second time failed.
 *   #805  an attachment deleted while editing a run was back after Save.
 *
 * The attachment tests also pin what the fix must NOT do: unlink the deleted
 * attachment. The pages write their attachments back with a relation `set`,
 * which unlinks whatever it does not list, and Trash finds a deleted
 * attachment through its run or session.
 */
const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const historyRow = (page: Page, resultId: number) =>
  page.getByTestId(`expand-result-manual-${resultId}`);

async function findFirst<T>(
  request: APIRequestContext,
  baseURL: string | undefined,
  model: string,
  args: Record<string, unknown>
): Promise<T> {
  const res = await request.get(`${baseURL}/api/model/${model}/findFirst`, {
    params: { q: JSON.stringify(args) },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).data as T;
}

async function createAttachment(
  request: APIRequestContext,
  baseURL: string | undefined,
  userId: string,
  name: string,
  parent: Record<string, unknown>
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
        ...parent,
      },
    },
  });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).data.id as number;
}

/**
 * Marks an attachment for deletion in an edit form (it is deleted on Save).
 * The edit page shows its loader again while its permission queries settle,
 * which remounts the form and closes an open popover, so wait for the page
 * to go quiet first.
 */
async function markAttachmentForDelete(page: Page, attachmentId: number) {
  await page.waitForLoadState("networkidle");
  await page.getByTestId(`attachment-delete-${attachmentId}`).click();
  await page.getByTestId(`attachment-delete-confirm-${attachmentId}`).click();
  await expect(
    page.getByTestId(`attachment-pending-delete-${attachmentId}`)
  ).toBeVisible();
}

test.describe("Deleted results leave the result history (#804)", () => {
  test("a deleted result is gone from the history and stays gone after a reload", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = uid();
    const projectId = await api.createProject(`E2E Deleted Result ${ts}`);
    const folderId = await api.createFolder(projectId, `DR Folder ${ts}`);
    const caseId = await api.createTestCase(
      projectId,
      folderId,
      `DR Case ${ts}`
    );
    const runId = await api.createTestRun(projectId, `DR Run ${ts}`);
    const testRunCaseId = await api.addTestCaseToTestRun(runId, caseId);
    const keptResultId = await api.createTestResult(
      runId,
      testRunCaseId,
      await api.getStatusId("passed")
    );
    const deletedResultId = await api.createTestResult(
      runId,
      testRunCaseId,
      await api.getStatusId("failed")
    );

    await test.step("Delete one of the two results from the history", async () => {
      await page.goto(
        `/en-US/projects/runs/${projectId}/${runId}?selectedCase=${caseId}`
      );
      await expect(historyRow(page, keptResultId)).toBeVisible({
        timeout: 30000,
      });
      await expect(historyRow(page, deletedResultId)).toBeVisible();

      await page
        .locator("tr")
        .filter({ has: historyRow(page, deletedResultId) })
        .getByRole("button", { name: "Edit", exact: true })
        .click();
      await page.getByTestId("delete-result-button").click();
      await page.getByTestId("confirm-delete-result-button").click();

      await expect(historyRow(page, deletedResultId)).toHaveCount(0, {
        timeout: 15000,
      });
      await expect(historyRow(page, keptResultId)).toBeVisible();
    });

    await test.step("It is still gone after a reload", async () => {
      await page.reload();
      await expect(historyRow(page, keptResultId)).toBeVisible({
        timeout: 30000,
      });
      await expect(historyRow(page, deletedResultId)).toHaveCount(0);
    });

    await test.step("The row is soft-deleted, and the API reports a second delete as not found", async () => {
      const row = await findFirst<{ isDeleted: boolean }>(
        request,
        baseURL,
        "testRunResults",
        { where: { id: deletedResultId }, select: { isDeleted: true } }
      );
      expect(row.isDeleted).toBe(true);

      const again = await request.post(
        `${baseURL}/api/test-runs/delete-result`,
        { data: { resultId: deletedResultId } }
      );
      expect(again.status()).toBe(404);
      expect((await again.json()).code).toBe("RESULT_NOT_FOUND");
    });
  });

  test("deleting a result that was already deleted elsewhere refreshes the list instead of failing", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = uid();
    const projectId = await api.createProject(`E2E Stale Result ${ts}`);
    const folderId = await api.createFolder(projectId, `SR Folder ${ts}`);
    const caseId = await api.createTestCase(
      projectId,
      folderId,
      `SR Case ${ts}`
    );
    const runId = await api.createTestRun(projectId, `SR Run ${ts}`);
    const testRunCaseId = await api.addTestCaseToTestRun(runId, caseId);
    const keptResultId = await api.createTestResult(
      runId,
      testRunCaseId,
      await api.getStatusId("passed")
    );
    const resultId = await api.createTestResult(
      runId,
      testRunCaseId,
      await api.getStatusId("failed")
    );

    await page.goto(
      `/en-US/projects/runs/${projectId}/${runId}?selectedCase=${caseId}`
    );
    await expect(historyRow(page, resultId)).toBeVisible({ timeout: 30000 });

    // Open the dialog first, then delete the result behind its back: this is
    // the second tab or the other user, without depending on when the list
    // would refresh on its own.
    await page
      .locator("tr")
      .filter({ has: historyRow(page, resultId) })
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    await expect(page.getByTestId("delete-result-button")).toBeVisible({
      timeout: 15000,
    });

    const elsewhere = await request.post(
      `${baseURL}/api/test-runs/delete-result`,
      { data: { resultId } }
    );
    expect(elsewhere.ok()).toBeTruthy();

    await page.getByTestId("delete-result-button").click();
    await page.getByTestId("confirm-delete-result-button").click();

    await expect(page.getByTestId("delete-result-button")).toHaveCount(0, {
      timeout: 15000,
    });
    await expect(historyRow(page, resultId)).toHaveCount(0, {
      timeout: 15000,
    });
    await expect(historyRow(page, keptResultId)).toBeVisible();
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
  });

  test("a case removed from a run is not listed as Pending in that run", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = uid();
    const projectId = await api.createProject(`E2E Removed Case ${ts}`);
    const folderId = await api.createFolder(projectId, `RC Folder ${ts}`);
    const caseId = await api.createTestCase(
      projectId,
      folderId,
      `RC Case ${ts}`
    );
    const keptRunName = `RC Kept Run ${ts}`;
    const removedRunName = `RC Removed Run ${ts}`;
    const keptRunId = await api.createTestRun(projectId, keptRunName);
    const removedRunId = await api.createTestRun(projectId, removedRunName);
    await api.addTestCaseToTestRun(keptRunId, caseId);
    const removedRunCaseId = await api.addTestCaseToTestRun(
      removedRunId,
      caseId
    );

    // Removing a case from a run soft-deletes the run case.
    const removed = await request.patch(
      `${baseURL}/api/model/testRunCases/update`,
      {
        data: { where: { id: removedRunCaseId }, data: { isDeleted: true } },
      }
    );
    expect(removed.ok()).toBeTruthy();

    await page.goto(`/en-US/projects/repository/${projectId}/${caseId}`);
    const history = page.getByTestId("test-result-history");
    await expect(history.getByText(keptRunName)).toBeVisible({
      timeout: 30000,
    });
    await expect(history.getByText(removedRunName)).toHaveCount(0);
  });
});

test.describe("Deleted attachments stay deleted and stay linked (#805)", () => {
  test("an attachment deleted while editing a run is gone after Save and keeps its link to the run", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = uid();
    const userId = await api.getCurrentUserId();
    const projectId = await api.createProject(`E2E Run Attachment ${ts}`);
    const runId = await api.createTestRun(projectId, `RA Run ${ts}`);
    const parent = { testRuns: { connect: { id: runId } } };
    const keptId = await createAttachment(
      request,
      baseURL,
      userId,
      `kept-${ts}.bin`,
      parent
    );
    const deletedId = await createAttachment(
      request,
      baseURL,
      userId,
      `deleted-${ts}.bin`,
      parent
    );

    const card = (id: number) => page.getByTestId(`attachment-card-${id}`);
    const deletedAttachment = () =>
      findFirst<{ isDeleted: boolean; testRunsId: number | null }>(
        request,
        baseURL,
        "attachments",
        {
          where: { id: deletedId },
          select: { isDeleted: true, testRunsId: true },
        }
      );

    await test.step("Delete the attachment in edit mode and save", async () => {
      await page.goto(`/en-US/projects/runs/${projectId}/${runId}?edit=true`);
      await expect(card(deletedId)).toBeVisible({ timeout: 30000 });
      await expect(card(keptId)).toBeVisible();

      await markAttachmentForDelete(page, deletedId);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page).not.toHaveURL(/edit=true/, { timeout: 15000 });

      await expect(card(keptId)).toBeVisible({ timeout: 15000 });
      await expect(card(deletedId)).toHaveCount(0);
    });

    await test.step("It is still gone after a reload, in view and in edit mode", async () => {
      await page.reload();
      await expect(card(keptId)).toBeVisible({ timeout: 30000 });
      await expect(card(deletedId)).toHaveCount(0);

      await page.goto(`/en-US/projects/runs/${projectId}/${runId}?edit=true`);
      await expect(card(keptId)).toBeVisible({ timeout: 30000 });
      await expect(card(deletedId)).toHaveCount(0);
    });

    await test.step("A later save leaves the deleted attachment linked to the run", async () => {
      await expect
        .poll(deletedAttachment, { timeout: 15000 })
        .toEqual({ isDeleted: true, testRunsId: runId });

      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page).not.toHaveURL(/edit=true/, { timeout: 15000 });
      await expect(card(keptId)).toBeVisible({ timeout: 15000 });

      expect(await deletedAttachment()).toEqual({
        isDeleted: true,
        testRunsId: runId,
      });
    });
  });

  test("an attachment deleted while editing a session is gone after Save and keeps its link to the session", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = uid();
    const userId = await api.getCurrentUserId();
    const projectId = await api.createProject(`E2E Session Attachment ${ts}`);
    const sessionId = await api.createSession(projectId, `SA Session ${ts}`);
    const parent = { session: { connect: { id: sessionId } } };
    const keptId = await createAttachment(
      request,
      baseURL,
      userId,
      `kept-${ts}.bin`,
      parent
    );
    const deletedId = await createAttachment(
      request,
      baseURL,
      userId,
      `deleted-${ts}.bin`,
      parent
    );

    const card = (id: number) => page.getByTestId(`attachment-card-${id}`);
    const deletedAttachment = () =>
      findFirst<{ isDeleted: boolean; sessionId: number | null }>(
        request,
        baseURL,
        "attachments",
        {
          where: { id: deletedId },
          select: { isDeleted: true, sessionId: true },
        }
      );
    const editUrl = `/en-US/projects/sessions/${projectId}/${sessionId}?edit=true`;

    await test.step("Delete the attachment in edit mode and save", async () => {
      await page.goto(editUrl);
      await expect(card(deletedId)).toBeVisible({ timeout: 30000 });
      await expect(card(keptId)).toBeVisible();

      await markAttachmentForDelete(page, deletedId);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page).not.toHaveURL(/edit=true/, { timeout: 15000 });

      await expect(card(keptId)).toBeVisible({ timeout: 15000 });
      await expect(card(deletedId)).toHaveCount(0);
      await expect
        .poll(deletedAttachment, { timeout: 15000 })
        .toEqual({ isDeleted: true, sessionId });
    });

    await test.step("A later save leaves the deleted attachment linked to the session", async () => {
      await page.goto(editUrl);
      await expect(card(keptId)).toBeVisible({ timeout: 30000 });
      await expect(card(deletedId)).toHaveCount(0);

      const nameField = page.locator("form textarea").first();
      await nameField.clear();
      await nameField.fill(`SA Session ${ts} renamed`);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page).not.toHaveURL(/edit=true/, { timeout: 15000 });
      await expect(card(keptId)).toBeVisible({ timeout: 15000 });

      expect(await deletedAttachment()).toEqual({
        isDeleted: true,
        sessionId,
      });
    });
  });
});
