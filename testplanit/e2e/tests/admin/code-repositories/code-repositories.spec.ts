import { expect, test } from "../../../fixtures";

/**
 * Code repositories (admin): a seeded repository is listed and its status
 * switch persists through the model API.
 */
const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

test.describe("Code repositories", () => {
  test("lists a repository and toggles its status", async ({
    page,
    request,
    baseURL,
  }) => {
    const name = `E2E Repo ${uid()}`;
    const created = await request.post(
      `${baseURL}/api/model/codeRepository/create`,
      {
        data: {
          data: {
            name,
            provider: "GITHUB",
            credentials: { token: "e2e-placeholder" },
            settings: { repoIdentifier: "e2e/repo" },
          },
        },
      }
    );
    expect(created.ok()).toBeTruthy();
    const id: number = (await created.json()).data.id;

    try {
      await test.step("The repository appears in the admin list", async () => {
        await page.goto("/en-US/admin/code-repositories");
        await expect(
          page.getByTestId("code-repositories-admin-page-title")
        ).toBeVisible({ timeout: 15000 });
        const row = page.getByTestId(`admin-code-repository-row-${id}`);
        await expect(row).toBeVisible({ timeout: 15000 });
        await expect(row).toContainText(name);
      });

      await test.step("Flipping the status switch deactivates it", async () => {
        await page
          .getByTestId(`admin-code-repository-row-${id}`)
          .getByRole("switch")
          .click();
        await expect
          .poll(
            async () => {
              const res = await request.get(
                `${baseURL}/api/model/codeRepository/findFirst`,
                {
                  params: {
                    q: JSON.stringify({
                      where: { id },
                      select: { status: true },
                    }),
                  },
                }
              );
              return (await res.json()).data?.status;
            },
            { timeout: 15000 }
          )
          .toBe("INACTIVE");
      });
    } finally {
      await request
        .patch(`${baseURL}/api/model/codeRepository/update`, {
          data: { where: { id }, data: { isDeleted: true } },
        })
        .catch(() => {});
    }
  });

  test("limits a repository to selected projects and tells the project that lost it", async ({
    page,
    api,
  }) => {
    const stamp = uid();
    const keptName = `E2E Repo Kept ${stamp}`;
    const droppedName = `E2E Repo Dropped ${stamp}`;
    const repositoryId = await api.createCodeRepository(
      `E2E Limited Repo ${stamp}`
    );
    const keptProjectId = await api.createProject(keptName);
    const droppedProjectId = await api.createProject(droppedName);
    const keptConfig = await api.createImpactConfig(
      keptProjectId,
      repositoryId,
      { cacheEnabled: false }
    );
    const droppedConfig = await api.createImpactConfig(
      droppedProjectId,
      repositoryId,
      { cacheEnabled: false }
    );

    await page.goto("/en-US/admin/code-repositories");
    const row = page.getByTestId(`admin-code-repository-row-${repositoryId}`);
    await expect(row).toBeVisible({ timeout: 15000 });
    await expect(row.getByTestId("connection-available-to-all")).toBeVisible();

    await test.step("Limiting it names what the other project loses before saving", async () => {
      await row.getByRole("button", { name: "Edit" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible({ timeout: 10000 });

      await dialog.getByTestId("connection-limit-to-projects").click();
      const projects = dialog.getByTestId("connection-projects");
      await projects.getByRole("combobox").click();
      await page.keyboard.type(keptName);
      await page.getByRole("option").filter({ hasText: keptName }).click();
      await page.keyboard.press("Escape");

      const notice = dialog.getByTestId(
        "connection-access-impact-projectConfigs"
      );
      await expect(notice).toBeVisible({ timeout: 15000 });
      await expect(notice).toContainText(droppedName);
      await expect(notice).not.toContainText(keptName);

      await dialog.getByRole("button", { name: "Save Changes" }).click();
      await expect(dialog).not.toBeVisible({ timeout: 15000 });
    });

    await test.step("The table shows who can use it", async () => {
      await expect(
        row.getByTestId("connection-available-to-all")
      ).not.toBeVisible({ timeout: 15000 });
    });

    await test.step("The project that lost it is told so; the one that kept it is not", async () => {
      await page.goto(`/en-US/projects/settings/${droppedProjectId}/impact`);
      await expect(
        page.getByTestId(`impact-repo-withdrawn-${droppedConfig.id}`)
      ).toBeVisible({ timeout: 20000 });

      await page.goto(`/en-US/projects/settings/${keptProjectId}/impact`);
      await expect(
        page.getByTestId("impact-connected-repositories")
      ).toBeVisible({ timeout: 20000 });
      await expect(
        page.getByTestId(`impact-repo-withdrawn-${keptConfig.id}`)
      ).toHaveCount(0);
    });
  });
});
