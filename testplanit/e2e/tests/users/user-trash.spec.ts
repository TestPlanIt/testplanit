import type { APIRequestContext } from "@playwright/test";

import { expect, test } from "../../fixtures";
import {
  openProfileTrash,
  openRestoreConfirm,
} from "../../utils/profile-trash";
import {
  sameOriginRequestHeaders,
  signInSecondaryContext,
} from "../../utils/secondary-context-login";

/**
 * User Trash (profile > Trash): a user sees the items they deleted inside the
 * self-service restore window and restores them without an admin. The window
 * is a system setting (`user_trash_restore_window_days`, 0 = off) that binds
 * users but never Admin > Trash.
 */
const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
async function completeOnboarding(
  request: APIRequestContext,
  baseURL: string,
  userId: string
) {
  await request
    .patch(`${baseURL}/api/model/userPreferences/update`, {
      data: {
        where: { userId },
        data: { hasCompletedInitialPreferencesSetup: true },
      },
    })
    .catch(() => {});
}

// Serial: every test here works in the same user's Trash.
test.describe.configure({ mode: "serial" });

test.describe("User trash", () => {
  test("lists what I deleted by name and restores it, leaving a step removed earlier in the trash", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const tag = uid();
    const projectId = await api.createProject(`Trash Project ${tag}`);
    const folderId = await api.createFolder(projectId, `Trash Folder ${tag}`);
    const caseName = `Trash Case ${tag}`;
    const caseId = await api.createTestCase(projectId, folderId, caseName);
    const me = await api.getCurrentUserId();

    let stepId = 0;
    await test.step("Remove one of the case's steps, then delete the case", async () => {
      const step = await request.post(`${baseURL}/api/model/steps/create`, {
        data: { data: { testCase: { connect: { id: caseId } }, order: 0 } },
      });
      expect(step.ok()).toBeTruthy();
      stepId = (await step.json()).data.id as number;
      for (const [model, id] of [
        ["steps", stepId],
        ["repositoryCases", caseId],
      ] as const) {
        const res = await request.patch(
          `${baseURL}/api/model/${model}/update`,
          { data: { where: { id }, data: { isDeleted: true } } }
        );
        expect(res.ok()).toBeTruthy();
      }
    });

    await test.step("It appears in my profile's Trash under its name, not its id", async () => {
      await page.goto(`/en-US/users/profile/${me}`);
      await openProfileTrash(page);
      const row = page.getByTestId(`user-trash-row-${caseId}`);
      await expect(row).toBeVisible({ timeout: 15000 });
      await expect(row).toContainText(caseName);
      await expect(row).toContainText(`Trash Project ${tag}`);
      await expect(row).toContainText(`Trash Folder ${tag}`);
      await expect(row).toContainText(/day/);
    });

    await test.step("Restore it and confirm", async () => {
      const alert = await openRestoreConfirm(
        page,
        `user-trash-restore-RepositoryCases:${caseId}`
      );
      await alert.getByTestId("user-trash-confirm-restore").click();
      await expect(alert).toBeHidden({ timeout: 15000 });
      await expect(page.getByTestId(`user-trash-row-${caseId}`)).toBeHidden({
        timeout: 15000,
      });
    });

    await test.step("The case is live again; the step removed before it was deleted is not", async () => {
      const res = await request.get(
        `${baseURL}/api/model/repositoryCases/findFirst`,
        {
          params: {
            q: JSON.stringify({
              where: { id: caseId },
              select: {
                isDeleted: true,
                steps: { where: { isDeleted: true }, select: { id: true } },
              },
            }),
          },
        }
      );
      const data = (await res.json()).data;
      expect(data.isDeleted).toBe(false);
      expect(data.steps).toEqual([{ id: stepId }]);
    });
  });

  test("restores a folder deleted from the repository under its original name, cases included", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const tag = uid();
    const projectId = await api.createProject(`Trash Project ${tag}`);
    const folderName = `Trash Folder ${tag}`;
    const folderId = await api.createFolder(projectId, folderName);
    const caseId = await api.createTestCase(
      projectId,
      folderId,
      `Trash Case ${tag}`
    );
    const me = await api.getCurrentUserId();

    await test.step("Delete the folder the way the repository does", async () => {
      // The subtree route renames the folder to `<name>_deleted_<ts>` so the
      // name frees up under the folder unique index.
      const res = await request.post(
        `${baseURL}/api/projects/${projectId}/folders/delete-subtree`,
        { data: { folderId } }
      );
      expect(res.ok()).toBeTruthy();
      expect(await res.json()).toEqual({ deletedFolders: 1, deletedCases: 1 });
    });

    await test.step("The Trash shows the original name and hides the case inside", async () => {
      await page.goto(`/en-US/users/profile/${me}`);
      await openProfileTrash(page);
      // Row ids are per item type, so a case can share this folder's id.
      const row = page
        .getByTestId(`user-trash-row-${folderId}`)
        .filter({ hasText: folderName });
      await expect(row).toBeVisible({ timeout: 15000 });
      await expect(row).not.toContainText("_deleted_");
      // The case comes back with its folder, so it is not a row of its own.
      await expect(page.getByTestId(`user-trash-row-${caseId}`)).toHaveCount(0);
    });

    await test.step("Restore it", async () => {
      const alert = await openRestoreConfirm(
        page,
        `user-trash-restore-RepositoryFolders:${folderId}`
      );
      await alert.getByTestId("user-trash-confirm-restore").click();
      await expect(alert).toBeHidden({ timeout: 15000 });
      await expect(page.getByTestId(`user-trash-row-${folderId}`)).toBeHidden({
        timeout: 15000,
      });
    });

    await test.step("The folder has its original name back and the case is live", async () => {
      const res = await request.get(
        `${baseURL}/api/model/repositoryFolders/findFirst`,
        {
          params: {
            q: JSON.stringify({
              where: { id: folderId },
              select: {
                name: true,
                isDeleted: true,
                cases: {
                  where: { id: caseId },
                  select: { isDeleted: true },
                },
              },
            }),
          },
        }
      );
      const data = (await res.json()).data;
      expect(data).toMatchObject({ name: folderName, isDeleted: false });
      expect(data.cases).toEqual([{ isDeleted: false }]);
    });
  });

  test("restores several items at once", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const tag = uid();
    const projectId = await api.createProject(`Trash Project ${tag}`);
    const folderId = await api.createFolder(projectId, `Trash Folder ${tag}`);
    const caseIds = [
      await api.createTestCase(projectId, folderId, `Trash Bulk A ${tag}`),
      await api.createTestCase(projectId, folderId, `Trash Bulk B ${tag}`),
    ];
    const me = await api.getCurrentUserId();
    for (const id of caseIds) {
      const res = await request.patch(
        `${baseURL}/api/model/repositoryCases/update`,
        { data: { where: { id }, data: { isDeleted: true } } }
      );
      expect(res.ok()).toBeTruthy();
    }

    await test.step("Select both and restore them together", async () => {
      await page.goto(`/en-US/users/profile/${me}`);
      await openProfileTrash(page);
      // Narrow to this test's rows before select-all; the trash holds other
      // tests' leftovers and only loads its first rows.
      await page.getByTestId("user-trash-search").fill(tag);
      for (const id of caseIds) {
        await expect(page.getByTestId(`user-trash-row-${id}`)).toBeVisible({
          timeout: 15000,
        });
      }
      await page.getByTestId("user-trash-select-all").click();
      const bulk = page.getByTestId("user-trash-restore-selected");
      await expect(bulk).toHaveText("Restore (2)");
      await bulk.click();
      const alert = page.getByRole("alertdialog");
      await expect(alert).toBeVisible({ timeout: 10000 });
      await alert.getByTestId("user-trash-confirm-restore").click();
      await expect(alert).toBeHidden({ timeout: 15000 });
      for (const id of caseIds) {
        await expect(page.getByTestId(`user-trash-row-${id}`)).toBeHidden({
          timeout: 15000,
        });
      }
    });

    await test.step("Both cases are live again", async () => {
      const res = await request.get(
        `${baseURL}/api/model/repositoryCases/findMany`,
        {
          params: {
            q: JSON.stringify({
              where: { id: { in: caseIds } },
              select: { id: true, isDeleted: true },
            }),
          },
        }
      );
      const data = (await res.json()).data as Array<{ isDeleted: boolean }>;
      expect(data).toHaveLength(2);
      expect(data.every((row) => row.isDeleted === false)).toBe(true);
    });
  });

  test("restoring a run leaves a case removed earlier, and its deleted result, in the trash", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const tag = uid();
    const projectId = await api.createProject(`Trash Run Project ${tag}`);
    const folderId = await api.createFolder(
      projectId,
      `Trash Run Folder ${tag}`
    );
    const caseId = await api.createTestCase(
      projectId,
      folderId,
      `Trash Run Case ${tag}`
    );
    const runName = `Trash Run ${tag}`;
    const runId = await api.createTestRun(projectId, runName);
    const testRunCaseId = await api.addTestCaseToTestRun(runId, caseId);
    const passedId = await api.getStatusId("passed");
    const me = await api.getCurrentUserId();

    const runCaseStatus = async () => {
      const res = await request.get(
        `${baseURL}/api/model/testRunCases/findFirst`,
        {
          params: {
            q: JSON.stringify({
              where: { id: testRunCaseId },
              select: {
                statusId: true,
                isDeleted: true,
                results: { select: { id: true, isDeleted: true } },
              },
            }),
          },
        }
      );
      expect(res.ok()).toBeTruthy();
      return (await res.json()).data as {
        statusId: number | null;
        isDeleted: boolean;
        results: { id: number; isDeleted: boolean }[];
      };
    };

    let resultId = 0;
    await test.step("Record a Passed result, then delete it: the case drops back to untested", async () => {
      const submitted = await request.post(
        `${baseURL}/api/test-runs/submit-result`,
        {
          data: {
            testRunId: runId,
            testRunCaseId,
            statusId: passedId,
            testRunCaseVersion: 1,
          },
        }
      );
      expect(submitted.ok()).toBeTruthy();
      let before = await runCaseStatus();
      expect(before.statusId).toBe(passedId);
      resultId = before.results[0].id;

      const removed = await request.post(
        `${baseURL}/api/test-runs/delete-result`,
        { data: { resultId } }
      );
      expect(removed.ok()).toBeTruthy();
      before = await runCaseStatus();
      expect(before.statusId).toBeNull();
    });

    await test.step("Remove the case from the run, then delete the run", async () => {
      for (const [model, id] of [
        ["testRunCases", testRunCaseId],
        ["testRuns", runId],
      ] as const) {
        const res = await request.patch(
          `${baseURL}/api/model/${model}/update`,
          { data: { where: { id }, data: { isDeleted: true } } }
        );
        expect(res.ok()).toBeTruthy();
      }
    });

    await test.step("Restore the run from my Trash", async () => {
      await page.goto(`/en-US/users/profile/${me}`);
      await openProfileTrash(page);
      const row = page.getByTestId(`user-trash-row-${runId}`);
      await expect(row).toBeVisible({ timeout: 15000 });
      await expect(row).toContainText(runName);
      const alert = await openRestoreConfirm(
        page,
        `user-trash-restore-TestRuns:${runId}`
      );
      await alert.getByTestId("user-trash-confirm-restore").click();
      await expect(alert).toBeHidden({ timeout: 15000 });
      await expect(row).toBeHidden({ timeout: 15000 });
    });

    await test.step("The run is live; the case removed before it was deleted, and its result, are not", async () => {
      const run = await request.get(`${baseURL}/api/model/testRuns/findFirst`, {
        params: {
          q: JSON.stringify({
            where: { id: runId },
            select: { isDeleted: true },
          }),
        },
      });
      expect(run.ok()).toBeTruthy();
      expect((await run.json()).data.isDeleted).toBe(false);

      const after = await runCaseStatus();
      expect(after.isDeleted).toBe(true);
      expect(after.results).toEqual([{ id: resultId, isDeleted: true }]);
      expect(after.statusId).toBeNull();
    });
  });

  test("a deleted requirement subtree is one row in my Trash and comes back whole", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const tag = uid();
    const projectId = await api.createProject(`Trash Requirements ${tag}`);
    const rootTitle = `Checkout ${tag}`;
    const rootId = await api.createRequirement(
      projectId,
      `REQ-${tag}`,
      rootTitle
    );
    const childId = await api.createRequirement(
      projectId,
      `REQ-${tag}-1`,
      `Pay by card ${tag}`,
      { parentId: rootId }
    );
    const me = await api.getCurrentUserId();

    const deletedFlags = async () => {
      const res = await request.get(`${baseURL}/api/model/issue/findMany`, {
        params: {
          q: JSON.stringify({
            where: { id: { in: [rootId, childId] } },
            select: { id: true, isDeleted: true },
            orderBy: { id: "asc" },
          }),
        },
      });
      expect(res.ok()).toBeTruthy();
      return (await res.json()).data as { id: number; isDeleted: boolean }[];
    };

    await test.step("Delete the requirement together with the one under it", async () => {
      const res = await request.post(
        `${baseURL}/api/projects/${projectId}/requirements/${rootId}/delete-subtree`
      );
      expect(res.ok()).toBeTruthy();
      expect(await deletedFlags()).toEqual([
        { id: rootId, isDeleted: true },
        { id: childId, isDeleted: true },
      ]);
    });

    await test.step("My Trash lists the top requirement, not the one under it", async () => {
      await page.goto(`/en-US/users/profile/${me}`);
      await openProfileTrash(page);
      const row = page.getByTestId(`user-trash-row-${rootId}`);
      await expect(row).toBeVisible({ timeout: 15000 });
      await expect(row).toContainText(rootTitle);
      await expect(page.getByTestId(`user-trash-row-${childId}`)).toHaveCount(
        0
      );
    });

    await test.step("The one under it cannot be restored while its parent is deleted", async () => {
      const res = await request.patch(`${baseURL}/api/trash/Issues/${childId}`);
      expect(res.status()).toBe(409);
      expect((await res.json()).code).toBe("parent_deleted");
    });

    await test.step("Restoring the top requirement brings both back", async () => {
      const alert = await openRestoreConfirm(
        page,
        `user-trash-restore-Issues:${rootId}`
      );
      await alert.getByTestId("user-trash-confirm-restore").click();
      await expect(alert).toBeHidden({ timeout: 15000 });
      await expect(page.getByTestId(`user-trash-row-${rootId}`)).toBeHidden({
        timeout: 15000,
      });
      expect(await deletedFlags()).toEqual([
        { id: rootId, isDeleted: false },
        { id: childId, isDeleted: false },
      ]);
    });
  });

  test("other users' deletes stay out of my Trash and off limits to the API", async ({
    api,
    browser,
    request,
    baseURL,
  }) => {
    const tag = uid();
    const password = "Password123!";
    const projectId = await api.createProject(`Trash Other ${tag}`);
    const folderId = await api.createFolder(projectId, `F ${tag}`);
    const caseId = await api.createTestCase(
      projectId,
      folderId,
      `Admin's case ${tag}`
    );
    await api.deleteTestCase(caseId);
    const liveCaseId = await api.createTestCase(
      projectId,
      folderId,
      `Live case ${tag}`
    );

    const viewer = await api.createUser({
      name: `Trash Viewer ${tag}`,
      email: `trash-viewer-${tag}@testplanit.com`,
      password,
    });
    await completeOnboarding(request, baseURL!, viewer.data.id);

    const context = await signInSecondaryContext(
      browser,
      baseURL!,
      viewer.data.email,
      password
    );
    try {
      const viewerPage = await context.newPage();
      await viewerPage.goto(`${baseURL}/en-US/users/profile/${viewer.data.id}`);
      await openProfileTrash(viewerPage);
      await expect(viewerPage.getByTestId("user-trash-empty")).toBeVisible({
        timeout: 15000,
      });

      // context.request calls only authenticate when they look same-origin
      // to the proxy (see secondary-context-login.ts).
      const headers = sameOriginRequestHeaders();
      const listed = await context.request.get(`${baseURL}/api/trash`, {
        headers,
      });
      expect(listed.ok()).toBeTruthy();
      expect((await listed.json()).items).toEqual([]);

      const peek = await context.request.get(
        `${baseURL}/api/trash?userId=${await api.getCurrentUserId()}`,
        { headers }
      );
      expect(peek.status()).toBe(403);

      const restore = await context.request.patch(
        `${baseURL}/api/trash/RepositoryCases/${caseId}`,
        { headers }
      );
      expect(restore.status()).toBe(403);
      expect((await restore.json()).code).toBe("not_owner");

      // The viewer may edit test cases here: a rename of a live one lands.
      const renamed = await context.request.patch(
        `${baseURL}/api/model/repositoryCases/update`,
        {
          headers,
          data: {
            where: { id: liveCaseId },
            data: { name: `Renamed by the viewer ${tag}` },
          },
        }
      );
      expect(renamed.ok()).toBeTruthy();

      // Bringing the deleted case back with a plain update is refused...
      const unDelete = await context.request.patch(
        `${baseURL}/api/model/repositoryCases/update`,
        {
          headers,
          data: { where: { id: caseId }, data: { isDeleted: false } },
        }
      );
      expect(unDelete.ok()).toBeFalsy();

      // ...and so is rewriting who deleted it and when, which would move it
      // into the viewer's own Trash.
      const restamp = await context.request.patch(
        `${baseURL}/api/model/repositoryCases/update`,
        {
          headers,
          data: {
            where: { id: caseId },
            data: {
              deletedById: viewer.data.id,
              deletedAt: new Date(Date.now() + 86400000).toISOString(),
            },
          },
        }
      );
      expect(restamp.ok()).toBeFalsy();

      const stillMine = await request.get(
        `${baseURL}/api/model/repositoryCases/findFirst`,
        {
          params: {
            q: JSON.stringify({
              where: { id: caseId },
              select: { isDeleted: true, deletedById: true },
            }),
          },
        }
      );
      expect((await stillMine.json()).data).toEqual({
        isDeleted: true,
        deletedById: await api.getCurrentUserId(),
      });
      const relisted = await context.request.get(`${baseURL}/api/trash`, {
        headers,
      });
      expect((await relisted.json()).items).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
