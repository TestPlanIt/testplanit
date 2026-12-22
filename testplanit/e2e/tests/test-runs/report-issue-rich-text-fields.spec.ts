import { expect, test } from "../../fixtures/index";

/**
 * Create Issue form: the description and a tracker field that shows
 * formatting are written in the rich text editor, and what is written is sent
 * as a document for the adapter to convert.
 *
 * The integration points at no real OpenProject. The browser's requests for
 * the tracker's sign-in state, fields and issue creation are answered here,
 * so no issue is created.
 */
test.use({ storageState: "e2e/.auth/admin.json" });

test.describe("Create Issue - rich text description and fields", () => {
  let integrationId: number | undefined;

  test.afterAll(async ({ request, baseURL }) => {
    if (integrationId) {
      await request.delete(`${baseURL}/api/integrations/${integrationId}`);
    }
  });

  test("writes the description and a formatted tracker field in the editor and sends both as documents", async ({
    api,
    page,
    request,
    baseURL,
  }) => {
    const ts = Date.now();
    const caseName = `Rich Text Case ${ts}`;
    const runName = `Rich Text Run ${ts}`;
    const sheet = page.locator(".test-run-details-sheet");
    let projectId: number | undefined;
    let runId: number | undefined;
    let caseId: number | undefined;
    let failedName = "";
    let createBody: Record<string, any> | undefined;

    await test.step("Seed a run with one case in a project linked to OpenProject", async () => {
      projectId = await api.createProject(`E2E Rich Text Issue ${ts}`);
      const folderId = await api.createFolder(projectId, `Rich Folder ${ts}`);
      caseId = await api.createTestCase(projectId, folderId, caseName);
      runId = await api.createTestRun(projectId, runName);
      await api.addTestCaseToTestRun(runId, caseId);

      const integrationResponse = await request.post(
        `${baseURL}/api/integrations`,
        {
          data: {
            name: `E2E Rich Text OpenProject ${ts}`,
            type: "OPENPROJECT",
            authType: "API_KEY",
            config: { apiKey: "fakeKeyForRichTextFields" },
            settings: { baseUrl: "https://openproject.invalid" },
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
              config: {
                externalProjectKey: "demo",
                defaultIssueType: "7",
                defaultIssueTypeName: "Bug",
              },
            },
          },
        }
      );
      expect(linkResponse.ok()).toBe(true);

      const statusResponse = await request.get(
        `${baseURL}/api/model/status/findFirst`,
        {
          params: {
            q: JSON.stringify({
              where: { id: await api.getStatusId("failed") },
              select: { name: true },
            }),
          },
        }
      );
      expect(statusResponse.ok()).toBe(true);
      failedName = (await statusResponse.json()).data.name;
    });

    await test.step("Answer the tracker's requests", async () => {
      const tracker = `**/api/integrations/${integrationId}`;
      await page.route(`${tracker}/auth/check`, (route) =>
        route.fulfill({ json: { authenticated: true } })
      );
      await page.route(`${tracker}/issue-types*`, (route) =>
        route.fulfill({ json: { issueTypes: [{ id: "7", name: "Bug" }] } })
      );
      await page.route(`${tracker}/issue-type-fields*`, (route) =>
        route.fulfill({
          json: {
            fields: [
              {
                key: "customField8",
                name: "Acceptance criteria",
                required: false,
                schema: { type: "string" },
                input: "richtext",
                defaultValue: "Given a **cart**",
              },
              {
                key: "customField9",
                name: "Tester notes",
                required: false,
                schema: { type: "string" },
                input: "richtext",
              },
            ],
          },
        })
      );
      await page.route(`${tracker}/create-issue`, async (route) => {
        createBody = route.request().postDataJSON();
        await route.fulfill({
          status: 500,
          json: { error: "No tracker behind this test" },
        });
      });
    });

    await test.step("Save a failed result and open the Create Issue form", async () => {
      await page.goto(
        `/en-US/projects/runs/${projectId}/${runId}?selectedCase=${caseId}`
      );
      await page.waitForLoadState("load");
      await expect(sheet).toBeVisible({ timeout: 15000 });
      await sheet.getByRole("button", { name: "Add Result" }).click();
      await expect(page.getByTestId("add-result-save")).toBeVisible({
        timeout: 15000,
      });
      await page.getByTestId("add-result-status").click();
      await page.getByRole("option", { name: failedName, exact: true }).click();
      await expect(page.getByTestId("add-result-save-menu")).toBeVisible({
        timeout: 10000,
      });
      await page.getByTestId("add-result-save-menu").click();
      await page.getByTestId("add-result-save-and-report").click();
      await expect(page.getByTestId("create-issue-columns")).toBeVisible({
        timeout: 15000,
      });
    });

    const columns = page.getByTestId("create-issue-columns");
    const description = columns
      .getByTestId("issue-description-editor")
      .locator(".ProseMirror");
    const acceptance = columns
      .getByTestId("tracker-field-editor-customField8")
      .locator(".ProseMirror");
    const notes = columns
      .getByTestId("tracker-field-editor-customField9")
      .locator(".ProseMirror");

    await test.step("The description and the formatted fields are editors", async () => {
      await expect(description).toContainText(caseName);
      // The tracker's default opens with its formatting.
      await expect(acceptance.locator("strong")).toHaveText("cart");
      await expect(notes).toBeVisible();
      await expect(columns.locator("textarea")).toHaveCount(0);
      // OpenProject takes files, so the description editor takes images; a
      // tracker field does not.
      await expect(
        columns
          .getByTestId("issue-description-editor")
          .getByRole("button", { name: "Upload file" })
      ).toBeVisible();
      await expect(
        columns
          .getByTestId("tracker-field-editor-customField9")
          .getByRole("button", { name: "Upload file" })
      ).toHaveCount(0);
    });

    await test.step("What is written goes to the tracker as documents", async () => {
      await description.click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("Fails only after the update");

      await notes.click();
      await page.keyboard.type("Seen on staging");

      await page
        .getByRole("dialog")
        .last()
        .getByRole("button", { name: "Create", exact: true })
        .click();
      await expect.poll(() => createBody).toBeDefined();

      expect(createBody?.description?.type).toBe("doc");
      const descriptionJson = JSON.stringify(createBody?.description);
      expect(descriptionJson).toContain(caseName);
      expect(descriptionJson).toContain("Fails only after the update");

      const fields = createBody?.customFields ?? {};
      // A default left alone goes back as the text the tracker gave.
      expect(fields.customField8).toBe("Given a **cart**");
      expect(fields.customField9?.type).toBe("doc");
      expect(JSON.stringify(fields.customField9)).toContain("Seen on staging");
    });
  });
});
