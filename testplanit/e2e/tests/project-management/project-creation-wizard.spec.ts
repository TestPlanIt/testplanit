import type { APIRequestContext, Page } from "@playwright/test";

import { expect, test } from "../../fixtures";
import { pickSelectOption } from "../../utils/select-option";

/**
 * The Create New Project dialog on /admin/projects.
 *
 * One dialog with seven sections listed down the left (Details, Templates,
 * Workflows, Integrations, Rules, Features, Access). Each section shows a
 * one-line summary of its current choice. Only the name is required: Create
 * Project is available from any section once the project has a name.
 */

const SECTIONS = [
  "details",
  "templates",
  "workflows",
  "integrations",
  "rules",
  "features",
  "access",
] as const;

const uniqueName = (label: string) =>
  `E2E Wizard ${label} ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function openWizard(page: Page) {
  await page.goto("/en-US/admin/projects");
  await page.waitForLoadState("networkidle");
  await page.getByRole("button", { name: /add/i }).first().click();
  const dialog = page.getByTestId("create-project-wizard");
  await expect(dialog).toBeVisible({ timeout: 10000 });
  return dialog;
}

async function openWizardWithName(page: Page, projectName: string) {
  const dialog = await openWizard(page);
  const nameInput = dialog.getByTestId("wizard-project-name-input");
  const createButton = dialog.getByTestId("project-wizard-create");
  await expect(async () => {
    if ((await nameInput.inputValue()) !== projectName) {
      await nameInput.fill(projectName);
    }
    await expect(nameInput).toHaveValue(projectName);
    await expect(createButton).toBeEnabled();
  }).toPass({ timeout: 30000 });
  return dialog;
}

async function createAndClose(page: Page) {
  const dialog = page.getByTestId("create-project-wizard");
  await dialog.getByTestId("project-wizard-create").click();
  await expect(dialog).not.toBeVisible({ timeout: 30000 });
}

async function findProject(
  request: APIRequestContext,
  baseURL: string | undefined,
  projectName: string,
  select: Record<string, unknown>
) {
  const response = await request.get(
    `${baseURL}/api/model/projects/findFirst`,
    {
      params: { q: JSON.stringify({ where: { name: projectName }, select }) },
    }
  );
  expect(response.ok()).toBe(true);
  return (await response.json()).data;
}

test.describe("Project Creation Wizard", () => {
  test("lists its sections with a summary each and waits for a name", async ({
    page,
  }) => {
    const dialog = await openWizard(page);

    await test.step("Every section is listed with a summary of its default", async () => {
      for (const section of SECTIONS) {
        await expect(
          dialog.getByTestId(`project-wizard-section-${section}`)
        ).toBeVisible();
        await expect(
          dialog.getByTestId(`project-wizard-summary-${section}`)
        ).not.toBeEmpty();
      }
      await expect(
        dialog.getByTestId("project-wizard-summary-details")
      ).toHaveText("Name needed");
      await expect(
        dialog.getByTestId("project-wizard-summary-workflows")
      ).toHaveText("All states and statuses", { timeout: 15000 });
    });

    await test.step("Details is open and Create Project is off until there is a name", async () => {
      await expect(
        dialog.getByTestId("project-wizard-section-details")
      ).toHaveAttribute("aria-current", "step");
      await expect(
        dialog.getByTestId("wizard-project-name-input")
      ).toBeVisible();
      await expect(dialog.getByTestId("project-wizard-create")).toBeDisabled();
      await expect(
        dialog.getByTestId("project-wizard-previous")
      ).toBeDisabled();
    });
  });

  test("creates a project from a name alone, with the defaults", async ({
    page,
    request,
    baseURL,
  }) => {
    const projectName = uniqueName("Defaults");
    const dialog = await openWizardWithName(page, projectName);

    await test.step("The summary follows the name", async () => {
      await expect(
        dialog.getByTestId("project-wizard-summary-details")
      ).toHaveText(projectName);
    });

    await test.step("Create without opening another section", async () => {
      await createAndClose(page);
    });

    await test.step("The project has the default settings and assignments", async () => {
      const project = await findProject(request, baseURL, projectName, {
        requirementsEnabled: true,
        reviewWorkflowEnabled: true,
        excludeNotStartedFromRuns: true,
        requireResultFlipJustification: true,
        requireIssueOnFailure: true,
        editResultsDurationSeconds: true,
        revertDecisionDurationSeconds: true,
        abandonedRunIdleMinutes: true,
        failureTriageEnabled: true,
        failureTriageAutoClassify: true,
        quarantineAutoRelease: true,
        quarantineAutoReleasePasses: true,
        riskScoringEnabled: true,
        quickScriptEnabled: true,
        defaultTemplateId: true,
        promptConfigId: true,
        aiEnabled: true,
        aiUseSystemDefault: true,
        projectLlmIntegrations: { select: { id: true } },
        assignedTemplates: { select: { templateId: true } },
        assignedWorkflows: { select: { workflowId: true } },
        assignedStatuses: { select: { statusId: true } },
        repositories: { select: { id: true } },
      });
      expect(project).toMatchObject({
        requirementsEnabled: false,
        reviewWorkflowEnabled: false,
        excludeNotStartedFromRuns: false,
        requireResultFlipJustification: false,
        requireIssueOnFailure: false,
        editResultsDurationSeconds: null,
        revertDecisionDurationSeconds: null,
        abandonedRunIdleMinutes: null,
        failureTriageEnabled: true,
        failureTriageAutoClassify: true,
        quarantineAutoRelease: true,
        quarantineAutoReleasePasses: 5,
        riskScoringEnabled: true,
        quickScriptEnabled: true,
        defaultTemplateId: null,
        promptConfigId: null,
        aiEnabled: true,
        aiUseSystemDefault: true,
        projectLlmIntegrations: [],
      });
      expect(project.assignedTemplates.length).toBeGreaterThan(0);
      expect(project.assignedWorkflows.length).toBeGreaterThan(0);
      expect(project.assignedStatuses.length).toBeGreaterThan(0);
      expect(project.repositories).toHaveLength(1);
    });

    await test.step("The project is in the list", async () => {
      const filterInput = page.getByPlaceholder(/filter projects/i);
      await expect(filterInput).toBeVisible({ timeout: 15000 });
      await filterInput.fill(projectName);
      await expect(page.getByText(projectName).first()).toBeVisible({
        timeout: 15000,
      });
    });
  });

  test("opens sections in any order and keeps what was entered", async ({
    page,
  }) => {
    const projectName = uniqueName("Sections");
    const dialog = await openWizardWithName(page, projectName);
    const title = dialog.getByTestId("project-wizard-section-title");

    await test.step("Next and Previous walk the sections in order", async () => {
      await dialog.getByTestId("project-wizard-next").click();
      await expect(
        dialog.getByTestId("project-wizard-panel-templates")
      ).toBeVisible();
      await expect(title).toHaveText("Templates");
      await dialog.getByTestId("project-wizard-previous").click();
      await expect(
        dialog.getByTestId("project-wizard-panel-details")
      ).toBeVisible();
    });

    await test.step("Any section opens straight from the list", async () => {
      for (const section of [...SECTIONS].reverse()) {
        await dialog.getByTestId(`project-wizard-section-${section}`).click();
        await expect(
          dialog.getByTestId(`project-wizard-panel-${section}`)
        ).toBeVisible();
        await expect(
          dialog.getByTestId(`project-wizard-section-${section}`)
        ).toHaveAttribute("aria-current", "step");
      }
    });

    await test.step("The last section has no Next, and the name is still there", async () => {
      await dialog.getByTestId("project-wizard-section-access").click();
      await expect(dialog.getByTestId("project-wizard-next")).toBeDisabled();
      await dialog.getByTestId("project-wizard-section-details").click();
      await expect(dialog.getByTestId("wizard-project-name-input")).toHaveValue(
        projectName
      );
    });
  });

  test("saves the default template chosen in Templates", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const projectName = uniqueName("Default Template");
    const templateName = `${projectName} template`;
    const templateId = await api.createTemplate({ name: templateName });
    const dialog = await openWizardWithName(page, projectName);

    await test.step("Pick the template as the default without ticking it first", async () => {
      await dialog.getByTestId("project-wizard-section-templates").click();
      const defaultSelect = dialog.getByTestId(
        "wizard-default-template-select"
      );
      await expect(defaultSelect).toBeVisible({ timeout: 15000 });
      await expect(defaultSelect).toHaveText(/use system default/i);
      await pickSelectOption(page, defaultSelect, templateName);
      await expect(
        dialog.getByTestId(`wizard-template-${templateId}`)
      ).toBeChecked();
      await expect(
        dialog.getByTestId("project-wizard-summary-templates")
      ).toHaveText("2 templates");
    });

    await test.step("Resting on a field count lists that template's fields", async () => {
      const fieldCount = dialog
        .locator('[data-testid^="wizard-template-fields-"]')
        .first();
      await expect(fieldCount).toBeVisible({ timeout: 15000 });
      await expect(fieldCount).toHaveText(/\d+ case fields?/);
      await fieldCount.hover();
      await expect(
        page.locator(
          '[data-testid^="wizard-template-fields-"][data-testid$="-list"]'
        )
      ).toBeVisible();
      await dialog.getByTestId("project-wizard-section-title").hover();
    });

    await createAndClose(page);

    await test.step("The new project has the template assigned and as its default", async () => {
      const project = await findProject(request, baseURL, projectName, {
        defaultTemplateId: true,
        assignedTemplates: { select: { templateId: true } },
      });
      expect(project.defaultTemplateId).toBe(templateId);
      expect(
        project.assignedTemplates.map(
          (assignment: { templateId: number }) => assignment.templateId
        )
      ).toContain(templateId);
    });
  });

  test("gives the new project an AI-draft state that is switched off", async ({
    page,
    request,
    baseURL,
  }) => {
    const projectName = uniqueName("AI State");
    const stateName = `${projectName} drafts`;
    const findFirst = async (model: string, args: Record<string, unknown>) => {
      const response = await request.get(
        `${baseURL}/api/model/${model}/findFirst`,
        { params: { q: JSON.stringify(args) } }
      );
      expect(response.ok()).toBe(true);
      return (await response.json()).data;
    };
    const created = await request.post(
      `${baseURL}/api/model/workflows/create`,
      {
        data: {
          data: {
            name: stateName,
            scope: "CASES",
            workflowType: "NOT_STARTED",
            isEnabled: false,
            isDefault: false,
            isAiDraft: true,
            iconId: (
              await findFirst("fieldIcon", {
                where: { name: "layout-list" },
                select: { id: true },
              })
            ).id,
            colorId: (await findFirst("color", { select: { id: true } })).id,
          },
        },
      }
    );
    expect(created.ok()).toBe(true);
    const workflowId = (await created.json()).data.id as number;

    try {
      const dialog = await openWizardWithName(page, projectName);

      await test.step("Workflows does not offer the switched-off state", async () => {
        await dialog.getByTestId("project-wizard-section-workflows").click();
        const caseStates = dialog.getByTestId("wizard-case-workflows-group");
        await expect(caseStates).toBeVisible({ timeout: 15000 });
        await expect(
          caseStates.getByText("Draft", { exact: true }).first()
        ).toBeVisible();
        await expect(dialog.getByText(stateName)).toHaveCount(0);
      });

      await createAndClose(page);

      await test.step("The new project has the switched-off state assigned", async () => {
        const project = await findProject(request, baseURL, projectName, {
          assignedWorkflows: { select: { workflowId: true } },
        });
        const assigned: number[] = project.assignedWorkflows.map(
          (assignment: { workflowId: number }) => assignment.workflowId
        );
        expect(assigned).toContain(workflowId);
        expect(assigned.length).toBeGreaterThan(1);
      });
    } finally {
      await request
        .patch(`${baseURL}/api/model/workflows/update`, {
          data: { where: { id: workflowId }, data: { isDeleted: true } },
        })
        .catch(() => {});
    }
  });

  test("clears and restores a list of states in one click", async ({
    page,
  }) => {
    const dialog = await openWizardWithName(page, uniqueName("Lists"));
    await dialog.getByTestId("project-wizard-section-workflows").click();

    const statuses = dialog.getByTestId("wizard-statuses-group");
    await expect(statuses).toBeVisible({ timeout: 15000 });
    const boxes = statuses.getByRole("checkbox");
    const total = await boxes.count();
    expect(total).toBeGreaterThan(1);

    await test.step("Clear unticks every status and the summary stops saying All", async () => {
      await dialog.getByTestId("wizard-statuses-clear").click();
      await expect(
        statuses.getByRole("checkbox", { checked: true })
      ).toHaveCount(0);
      await expect(
        dialog.getByTestId("project-wizard-summary-workflows")
      ).toContainText("0 statuses");
    });

    await test.step("Create is refused and Workflows is marked", async () => {
      await dialog.getByTestId("project-wizard-section-details").click();
      await dialog.getByTestId("project-wizard-create").click();
      await expect(
        dialog.getByTestId("project-wizard-panel-workflows")
      ).toBeVisible({ timeout: 15000 });
      await expect(
        statuses.getByText("At least one status must be selected")
      ).toBeVisible();
    });

    await test.step("Select All ticks them again", async () => {
      await dialog.getByTestId("wizard-statuses-select-all").click();
      await expect(
        statuses.getByRole("checkbox", { checked: true })
      ).toHaveCount(total);
      await expect(
        dialog.getByTestId("project-wizard-summary-workflows")
      ).toHaveText("All states and statuses");
    });
  });

  test("saves the rules and features that were changed", async ({
    page,
    request,
    baseURL,
  }) => {
    const projectName = uniqueName("Settings");
    const dialog = await openWizardWithName(page, projectName);

    await test.step("Change rules", async () => {
      await dialog.getByTestId("project-wizard-section-rules").click();
      await expect(
        dialog.getByTestId("project-wizard-summary-rules")
      ).toHaveText("No extra rules");
      await dialog.getByTestId("wizard-exclude-not-started-toggle").click();
      await dialog.getByTestId("wizard-flip-justification-toggle").click();
      await expect(
        dialog.getByTestId("wizard-issue-on-failure-toggle")
      ).toBeDisabled();

      await pickSelectOption(
        page,
        dialog.getByTestId("wizard-revert-window-mode-select"),
        "Custom window"
      );
      await dialog.getByTestId("wizard-revert-window-minutes-input").fill("30");
      await expect(
        dialog.getByTestId("project-wizard-summary-rules")
      ).toHaveText("3 rules changed");
    });

    await test.step("Change features", async () => {
      await dialog.getByTestId("project-wizard-section-features").click();
      await expect(
        dialog.getByTestId("project-wizard-summary-features")
      ).toHaveText("3 of 4 on");
      await dialog.getByTestId("wizard-requirements-toggle").click();
      await dialog.getByTestId("wizard-risk-enabled-toggle").click();
      await dialog.getByTestId("wizard-triage-auto-release-passes").fill("3");
      await expect(
        dialog.getByTestId("project-wizard-summary-features")
      ).toHaveText("3 of 4 on");
    });

    await createAndClose(page);

    await test.step("The project was created with those settings", async () => {
      const project = await findProject(request, baseURL, projectName, {
        excludeNotStartedFromRuns: true,
        requireResultFlipJustification: true,
        revertDecisionDurationSeconds: true,
        requirementsEnabled: true,
        riskScoringEnabled: true,
        quarantineAutoReleasePasses: true,
        reviewWorkflowEnabled: true,
        failureTriageEnabled: true,
      });
      expect(project).toMatchObject({
        excludeNotStartedFromRuns: true,
        requireResultFlipJustification: true,
        revertDecisionDurationSeconds: 1800,
        requirementsEnabled: true,
        riskScoringEnabled: false,
        quarantineAutoReleasePasses: 3,
        reviewWorkflowEnabled: false,
        failureTriageEnabled: true,
      });
    });
  });

  test("turns AI off for the new project", async ({
    page,
    request,
    baseURL,
  }) => {
    const projectName = uniqueName("AI Off");
    const dialog = await openWizardWithName(page, projectName);

    await test.step("Integrations starts with AI on and the system default model", async () => {
      await dialog.getByTestId("project-wizard-section-integrations").click();
      await expect(
        dialog.getByTestId("wizard-ai-enabled-switch")
      ).toHaveAttribute("data-state", "checked");
    });

    await test.step("Switching AI off disables the prompt configuration and says so in the list", async () => {
      await dialog.getByTestId("wizard-ai-enabled-switch").click();
      await expect(
        dialog.getByTestId("wizard-prompt-config-select")
      ).toBeDisabled();
      await expect(
        dialog.getByTestId("project-wizard-summary-integrations")
      ).toHaveText("AI off");
    });

    await test.step("Features cannot suggest root causes with AI while it is off", async () => {
      await dialog.getByTestId("project-wizard-section-features").click();
      const rootCauses = dialog.getByTestId(
        "wizard-triage-auto-classify-toggle"
      );
      await expect(rootCauses).toBeDisabled();
      await expect(rootCauses).toHaveAttribute("data-state", "unchecked");
      await expect(
        dialog.getByTestId("wizard-triage-auto-classify-needs-ai")
      ).toBeVisible();
    });

    await test.step("The project is created with AI switched off", async () => {
      await createAndClose(page);
      const project = await findProject(request, baseURL, projectName, {
        aiEnabled: true,
        aiUseSystemDefault: true,
        failureTriageAutoClassify: true,
      });
      expect(project).toMatchObject({
        aiEnabled: false,
        aiUseSystemDefault: true,
        failureTriageAutoClassify: true,
      });
    });
  });

  test("sends the admin to the section that still needs an answer", async ({
    page,
  }) => {
    const dialog = await openWizardWithName(page, uniqueName("Invalid"));

    await test.step("Leave a custom time limit without minutes", async () => {
      await dialog.getByTestId("project-wizard-section-rules").click();
      await pickSelectOption(
        page,
        dialog.getByTestId("wizard-revert-window-mode-select"),
        "Custom window"
      );
      await dialog.getByTestId("project-wizard-section-details").click();
    });

    await test.step("Create opens Rules and says what is wrong", async () => {
      await dialog.getByTestId("project-wizard-create").click();
      await expect(
        dialog.getByTestId("project-wizard-panel-rules")
      ).toBeVisible({ timeout: 15000 });
      await expect(
        dialog.getByText("Enter a number of minutes greater than zero")
      ).toBeVisible();
      await expect(dialog).toBeVisible();
    });
  });

  test("refuses a name another project already has", async ({ api, page }) => {
    const projectName = uniqueName("Taken");
    await api.createProject(projectName);
    const dialog = await openWizardWithName(page, projectName);

    await dialog.getByTestId("project-wizard-create").click();

    await expect(
      dialog.getByTestId("project-wizard-panel-details")
    ).toBeVisible();
    await expect(dialog.getByTestId("wizard-project-name-error")).toBeVisible({
      timeout: 15000,
    });
    await expect(dialog).toBeVisible();
  });

  test("closes on Cancel without creating anything", async ({
    page,
    request,
    baseURL,
  }) => {
    const projectName = uniqueName("Cancelled");
    const dialog = await openWizardWithName(page, projectName);

    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).not.toBeVisible({ timeout: 10000 });

    const project = await findProject(request, baseURL, projectName, {
      id: true,
    });
    expect(project).toBeNull();
  });
});
