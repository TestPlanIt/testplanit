import { expect, test } from "../../../fixtures";

/**
 * Project AI Models Per-Feature Override E2E Tests
 *
 * Tests for assigning, verifying, and clearing per-feature LLM overrides
 * on the Project Settings > AI Models page.
 *
 * Covers TEST-04: E2E coverage for project AI Models per-feature override workflow.
 */

test.describe("Project AI Models - Feature Overrides Table", () => {
  test("Feature overrides table shows all 7 features", async ({
    page,
    api,
  }) => {
    await test.step("Open the AI Models page for a fresh project", async () => {
      // Create a fresh project so we have a valid projectId
      const projectId = await api.createProject(
        `E2E AI Models Features ${Date.now()}`
      );

      await page.goto(`/en-US/projects/settings/${projectId}/ai-models`);
      await page.waitForLoadState("networkidle");
    });

    await test.step("Verify all 7 LLM features are listed in the table", async () => {
      const featureNames = [
        "Markdown Test Case Parsing",
        "Test Case Generation",
        "Smart Test Case Selection",
        "Editor Writing Assistant",
        "LLM Connection Test",
        "Export Code Generation",
        "AI Tag Suggestions",
      ];

      for (const name of featureNames) {
        await expect(page.locator("td", { hasText: name }).first()).toBeVisible(
          {
            timeout: 10000,
          }
        );
      }
    });
  });
});

test.describe("Project AI Models - Assign Per-Feature Override", () => {
  test("Assign LLM override for a feature", async ({ page, api }) => {
    const ts = Date.now();
    const llmName = `E2E Override ${ts}`;

    let row: ReturnType<ReturnType<typeof page.locator>["filter"]> | undefined;

    await test.step("Create a project with a linked LLM integration", async () => {
      // Create a fresh project and LLM integration
      const projectId = await api.createProject(`E2E AI Override ${ts}`);
      const llmId = await api.createLlmIntegration(llmName);
      await api.linkLlmToProject(projectId, llmId);

      await page.goto(`/en-US/projects/settings/${projectId}/ai-models`);
      await page.waitForLoadState("networkidle");
    });

    await test.step("Locate the Test Case Generation row in the overrides table", async () => {
      // Find the Feature Overrides table — it's the last table on the page
      const lastTable = page.locator("table").last();

      // Find the row for "Test Case Generation"
      row = lastTable.locator("tr").filter({ hasText: "Test Case Generation" });
    });

    await test.step("Assign the LLM integration as the feature override", async () => {
      // Click the override Select trigger in that row
      const selectTrigger = row!.locator('button[role="combobox"]');
      await selectTrigger.scrollIntoViewIfNeeded();
      await selectTrigger.click();

      // Select the created integration from the portal dropdown
      const option = page.getByRole("option", { name: llmName });
      await option.click();

      // Wait for the mutation to complete
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1000);
    });

    await test.step("Verify the override is applied with a Project Override source", async () => {
      // Verify the "Effective LLM" column shows the integration name
      await expect(row!).toContainText(llmName);

      // Verify the "Source" column shows "Project Override" badge text
      await expect(row!.getByText("Project Override")).toBeVisible({
        timeout: 5000,
      });
    });
  });
});

test.describe("Project AI Models - Clear Per-Feature Override", () => {
  test("Clear per-feature override returns to fallback", async ({
    page,
    api,
    baseURL,
  }) => {
    const ts = Date.now();
    const llmName = `E2E Override Clear ${ts}`;
    const apiBase = baseURL || "http://localhost:3002";

    let row: ReturnType<ReturnType<typeof page.locator>["filter"]> | undefined;

    await test.step("Create a project with a pre-assigned feature override", async () => {
      // Create a fresh project and LLM integration
      const projectId = await api.createProject(`E2E AI Clear ${ts}`);
      const llmId = await api.createLlmIntegration(llmName);
      await api.linkLlmToProject(projectId, llmId);

      // Pre-assign override via API by creating an LlmFeatureConfig
      const featureConfigResponse = await api["request"].post(
        `${apiBase}/api/model/llmFeatureConfig/create`,
        {
          data: {
            data: {
              projectId,
              feature: "test_case_generation",
              llmIntegrationId: llmId,
              enabled: true,
            },
          },
        }
      );

      if (!featureConfigResponse.ok()) {
        const errorText = await featureConfigResponse.text();
        throw new Error(
          `Failed to create feature config: ${featureConfigResponse.status()} - ${errorText}`
        );
      }

      await page.goto(`/en-US/projects/settings/${projectId}/ai-models`);
      await page.waitForLoadState("networkidle");
    });

    await test.step("Verify the Test Case Generation row shows a Project Override", async () => {
      // Find the Feature Overrides table (last table on the page)
      const lastTable = page.locator("table").last();

      // Find the "Test Case Generation" row
      row = lastTable.locator("tr").filter({ hasText: "Test Case Generation" });

      // Verify the row shows "Project Override" badge (the override is set)
      await expect(row.getByText("Project Override")).toBeVisible({
        timeout: 10000,
      });
    });

    await test.step("Clear the override by choosing No override", async () => {
      // Click the Select to open the dropdown and choose "No override" to clear
      const selectTrigger = row!.locator('button[role="combobox"]');
      await selectTrigger.scrollIntoViewIfNeeded();
      await selectTrigger.click();

      // Select "No override" to clear the override
      const noOverrideOption = page.getByRole("option", {
        name: "No override",
      });
      await noOverrideOption.click();

      // Wait for mutation to complete
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1000);
    });

    await test.step("Verify the Project Override badge is gone", async () => {
      // Verify the "Project Override" badge is gone from the Source column
      await expect(row!.getByText("Project Override")).not.toBeVisible({
        timeout: 5000,
      });
    });
  });
});

test.describe("Project AI Models - AI features switch", () => {
  test("turns AI off for the project and back on, keeping its model", async ({
    page,
    api,
    request,
    baseURL,
  }) => {
    const ts = Date.now();
    const llmName = `E2E AI Switch ${ts}`;
    let projectId = 0;

    const readProject = async () => {
      const response = await request.get(
        `${baseURL}/api/model/projects/findFirst`,
        {
          params: {
            q: JSON.stringify({
              where: { id: projectId },
              select: {
                aiEnabled: true,
                aiUseSystemDefault: true,
                projectLlmIntegrations: {
                  select: { llmIntegration: { select: { name: true } } },
                },
              },
            }),
          },
        }
      );
      expect(response.ok()).toBe(true);
      return (await response.json()).data;
    };

    const aiSwitch = page.getByTestId("project-ai-enabled-switch");
    const modelSelect = page.getByTestId("project-ai-model-select");
    const overrides = page.locator("table").last();

    await test.step("Open the AI Models page for a project with its own model", async () => {
      projectId = await api.createProject(`E2E AI Switch ${ts}`);
      const llmId = await api.createLlmIntegration(llmName);
      await api.linkLlmToProject(projectId, llmId);

      await page.goto(`/en-US/projects/settings/${projectId}/ai-models`);
      await page.waitForLoadState("networkidle");
      await expect(aiSwitch).toHaveAttribute("data-state", "checked", {
        timeout: 15000,
      });
      await expect(modelSelect).toContainText(llmName);
    });

    await test.step("Switching AI off disables the model and every override", async () => {
      await aiSwitch.click();
      await expect(aiSwitch).toHaveAttribute("data-state", "unchecked");
      await expect(modelSelect).toBeDisabled();
      const firstRow = overrides.locator("tbody tr").first();
      await expect(firstRow.getByRole("combobox")).toBeDisabled();
      await expect(firstRow.getByText("AI is off").first()).toBeVisible();
      await expect
        .poll(async () => (await readProject()).aiEnabled)
        .toBe(false);
    });

    await test.step("The model is kept while AI is off", async () => {
      const project = await readProject();
      expect(project.projectLlmIntegrations).toEqual([
        { llmIntegration: { name: llmName } },
      ]);
    });

    await test.step("Switching AI back on brings the model back", async () => {
      await aiSwitch.click();
      await expect(aiSwitch).toHaveAttribute("data-state", "checked");
      await expect(modelSelect).toBeEnabled();
      await expect(modelSelect).toContainText(llmName);
      await expect.poll(async () => (await readProject()).aiEnabled).toBe(true);
    });

    await test.step("Choosing Use System Default drops the project's own model", async () => {
      await modelSelect.click();
      await page.getByTestId("project-ai-model-select-system-default").click();
      await expect(modelSelect).toContainText("Use System Default");
      await expect
        .poll(async () => {
          const project = await readProject();
          return {
            usesDefault: project.aiUseSystemDefault,
            ownModels: project.projectLlmIntegrations.length,
          };
        })
        .toEqual({ usesDefault: true, ownModels: 0 });
    });
  });
});
