import { createRawDbClient } from "~/lib/rawDbClient";
import { expect, test } from "../../fixtures";

/**
 * A case that takes its rows from a shared dataset, from the Dataset tab to
 * the iterations of a run.
 */
test.describe("Parameters - shared dataset @parameters", () => {
  let db: ReturnType<typeof createRawDbClient>;

  test.beforeAll(() => {
    db = createRawDbClient();
  });
  test.afterAll(async () => {
    await db.$disconnect();
  });

  /** A case with one parameter, "user", mapped to a shared dataset's "login". */
  async function seedAssignedCase(
    api: import("../../fixtures/api.fixture").ApiHelper
  ) {
    const projectId = await api.createProject(
      `E2E Shared Dataset ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    );
    const folderId = await api.createFolder(projectId, "Datasets");
    const caseId = await api.createTestCase(projectId, folderId, "Data case");
    const createdById = await api.getCurrentUserId();
    await db.testCaseParameter.create({
      data: { testCaseId: caseId, order: 0, name: "user", type: "STRING" },
    });
    await db.repositoryCases.update({
      where: { id: caseId },
      data: { hasParameters: true },
    });
    const shared = await db.dataSet.create({
      data: { name: "Logins", projectId, isShared: true, createdById },
    });
    await db.dataSetVersion.create({
      data: {
        dataSetId: shared.id,
        version: 1,
        parametersJson: [{ name: "login", type: "STRING", order: 0 }] as never,
        rowsJson: [
          { label: "First", valuesJson: { login: "shared-1" } },
          { label: "Second", valuesJson: { login: "shared-2" } },
        ] as never,
        rowCount: 2,
        createdById,
      },
    });
    await db.caseSharedDataSetAssignment.create({
      data: {
        caseId,
        sharedDataSetId: shared.id,
        createdById,
        mappingJson: { login: "user" },
      },
    });
    return { projectId, caseId };
  }

  /** Generates the iterations of a new run with the case; returns their values. */
  async function runValues(
    api: import("../../fixtures/api.fixture").ApiHelper,
    page: import("@playwright/test").Page,
    projectId: number,
    caseId: number
  ) {
    const runId = await api.createTestRun(projectId, `Run ${Date.now()}`);
    await api.addTestCaseToTestRun(runId, caseId);
    const response = await page.request.post(
      `/api/test-runs/${runId}/generate-iterations`
    );
    expect(response.ok()).toBe(true);
    const iterations = await db.testRunCaseIteration.findMany({
      where: { testRunCase: { testRunId: runId } },
      orderBy: { rowIndex: "asc" },
    });
    return iterations.map((iteration) => iteration.valuesJson);
  }

  test("opening the Dataset tab does not take the shared rows away from a run", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedAssignedCase(api);
    await page.goto(`/en-US/projects/repository/${projectId}/${caseId}`);
    await page.getByTestId("configure-parameters-button").click();
    await page.getByTestId("tab-dataset").click();
    // The shared rows are shown, though opening the tab made a local dataset.
    await expect(page.getByTestId("dataset-shared-header")).toBeVisible();
    await expect(page.locator('input[value="shared-2"]')).toBeVisible();
    await expect(page.getByTestId("dataset-owner-shared-banner")).toHaveCount(
      0
    );
    expect(await db.dataSet.count({ where: { ownerCaseId: caseId } })).toBe(1);

    expect(await runValues(api, page, projectId, caseId)).toEqual([
      { user: "shared-1" },
      { user: "shared-2" },
    ]);
  });

  test("local rows win over the shared ones, whose assignment can be removed", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedAssignedCase(api);
    const local = await db.dataSet.create({
      data: {
        name: "Local",
        projectId,
        ownerCaseId: caseId,
        createdById: await api.getCurrentUserId(),
      },
    });
    await db.dataSetRow.create({
      data: {
        dataSetId: local.id,
        rowIndex: 0,
        valuesJson: { user: "local-1" },
      },
    });
    expect(await runValues(api, page, projectId, caseId)).toEqual([
      { user: "local-1" },
    ]);

    await page.goto(`/en-US/projects/repository/${projectId}/${caseId}`);
    await page.getByTestId("configure-parameters-button").click();
    await page.getByTestId("tab-dataset").click();
    await expect(page.getByTestId("dataset-owner-shared-banner")).toBeVisible();
    await page.getByTestId("dataset-source-shared").click();
    await page.getByTestId("dataset-shared-remove-assignment").click();
    await page.getByTestId("dataset-source-switch-confirm").click();
    await expect
      .poll(() => db.caseSharedDataSetAssignment.count({ where: { caseId } }))
      .toBe(0);
    await expect(page.getByTestId("dataset-owner-shared-banner")).toHaveCount(
      0
    );
  });

  type Column = {
    name: string;
    type?: string;
    required?: boolean;
    sensitive?: boolean;
  };

  /** A shared dataset as the editor saves one: live rows and a version. */
  async function seedDataset(
    api: import("../../fixtures/api.fixture").ApiHelper,
    columns: Column[],
    rows: Array<Record<string, unknown>>,
    project?: number
  ) {
    const projectId =
      project ??
      (await api.createProject(
        `E2E Shared Editor ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      ));
    const createdById = await api.getCurrentUserId();
    const dataset = await db.dataSet.create({
      data: {
        name: `Set ${Math.random().toString(36).slice(2, 7)}`,
        projectId,
        isShared: true,
        createdById,
      },
    });
    await addVersion(dataset.id, 1, columns, rows, createdById);
    for (const [rowIndex, valuesJson] of rows.entries()) {
      await db.dataSetRow.create({
        data: {
          dataSetId: dataset.id,
          rowIndex,
          label: `Row ${rowIndex + 1}`,
          valuesJson: valuesJson as never,
        },
      });
    }
    return { projectId, dataSetId: dataset.id, name: dataset.name };
  }

  async function addVersion(
    dataSetId: number,
    version: number,
    columns: Column[],
    rows: Array<Record<string, unknown>>,
    createdById: string
  ) {
    await db.dataSetVersion.create({
      data: {
        dataSetId,
        version,
        parametersJson: columns.map((column, order) => ({
          type: "STRING",
          ...column,
          order,
        })) as never,
        rowsJson: rows.map((valuesJson, index) => ({
          label: `Row ${index + 1}`,
          valuesJson,
        })) as never,
        rowCount: rows.length,
        createdById,
      },
    });
    await db.dataSet.update({ where: { id: dataSetId }, data: { version } });
  }

  const liveRows = (dataSetId: number) =>
    db.dataSetRow.findMany({
      where: { dataSetId, isDeleted: false },
      orderBy: { rowIndex: "asc" },
    });
  const newest = (dataSetId: number) =>
    db.dataSetVersion.findFirstOrThrow({
      where: { dataSetId },
      orderBy: { version: "desc" },
    });
  const values = (rowsJson: unknown) =>
    (rowsJson as { valuesJson: unknown }[]).map((row) => row.valuesJson);

  type Page = import("@playwright/test").Page;
  async function openEditor(page: Page, projectId: number, dataSetId: number) {
    await page.goto(
      `/en-US/projects/settings/${projectId}/datasets/${dataSetId}`
    );
    await expect(page.getByTestId("shared-dataset-editor-grid")).toBeVisible();
  }
  const cellOf = (page: Page, rowId: number, index: number) =>
    page
      .getByTestId(`dataset-row-${rowId}`)
      .locator("td")
      .nth(index + 2);
  async function type(page: Page, rowId: number, index: number, value: string) {
    await cellOf(page, rowId, index)
      .getByTestId("dataset-cell-display")
      .click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(value);
    await page.keyboard.press("Enter");
  }
  const save = (page: Page) =>
    page.getByTestId("shared-dataset-editor-save").click();

  test("a save keeps the rows it did not remove, and a lease on them", async ({
    api,
    page,
  }) => {
    const { projectId, dataSetId } = await seedDataset(
      api,
      [{ name: "login" }],
      [{ login: "a" }, { login: "b" }]
    );
    const [first, second] = await liveRows(dataSetId);
    await db.dataSetRow.update({
      where: { id: second.id },
      data: {
        leaseToken: "lease_test",
        leasedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + 600_000),
      },
    });
    await openEditor(page, projectId, dataSetId);
    await type(page, first.id, 1, "changed");
    await page.getByTestId("dataset-add-row-button").click();
    await save(page);
    await expect.poll(async () => (await newest(dataSetId)).version).toBe(2);

    const rows = await liveRows(dataSetId);
    expect(rows.slice(0, 2).map((row) => row.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect(rows.map((row) => row.valuesJson)).toEqual([
      { login: "changed" },
      { login: "b" },
      {},
    ]);
    expect(rows[1].leaseToken).toBe("lease_test");
  });

  test("a save on top of someone else's asks first, and can overwrite", async ({
    api,
    page,
  }) => {
    const { projectId, dataSetId } = await seedDataset(
      api,
      [{ name: "login" }],
      [{ login: "a" }]
    );
    const [row] = await liveRows(dataSetId);
    await openEditor(page, projectId, dataSetId);
    await type(page, row.id, 1, "mine");
    // Someone else saves meanwhile.
    await addVersion(
      dataSetId,
      2,
      [{ name: "login" }],
      [{ login: "theirs" }],
      await api.getCurrentUserId()
    );
    await save(page);
    await expect(
      page.getByTestId("shared-dataset-editor-conflict")
    ).toContainText("Version 2");
    expect((await newest(dataSetId)).version).toBe(2);

    await page.getByTestId("shared-dataset-editor-conflict-overwrite").click();
    await expect.poll(async () => (await newest(dataSetId)).version).toBe(3);
    expect(values((await newest(dataSetId)).rowsJson)).toEqual([
      { login: "mine" },
    ]);
  });

  test("values that do not fit are named and not saved", async ({
    api,
    page,
  }) => {
    const { projectId, dataSetId } = await seedDataset(
      api,
      [{ name: "login", required: true }],
      [{ login: "a" }]
    );
    await openEditor(page, projectId, dataSetId);
    await page.getByTestId("dataset-add-row-button").click();
    await save(page);
    await expect(page.getByTestId("csv-problem-list")).toContainText(
      "Row 2 · @login"
    );
    expect((await newest(dataSetId)).version).toBe(1);

    const refused = await page.request.post(
      `/api/projects/${projectId}/datasets/${dataSetId}/save`,
      {
        data: {
          parametersJson: [{ name: "n", type: "INTEGER", order: 0 }],
          rowsJson: [{ valuesJson: { n: "x" } }],
        },
      }
    );
    expect(refused.status()).toBe(422);
    expect((await refused.json()).errors[0].issues[0].path).toEqual(["n"]);
  });

  test("the values of a deleted column do not come back with its name", async ({
    api,
    page,
  }) => {
    const { projectId, dataSetId } = await seedDataset(
      api,
      [{ name: "login" }, { name: "old" }],
      [{ login: "a", old: "secret" }]
    );
    await openEditor(page, projectId, dataSetId);
    await page.getByTestId("dataset-column-menu-old").click();
    await page.getByTestId("dataset-column-delete-old").click();
    await page.getByTestId("dataset-column-delete-confirm").click();
    await page.getByTestId("dataset-add-column-button").click();
    await page.getByTestId("dataset-add-column-input").fill("old");
    await page.getByTestId("dataset-add-column-submit").click();
    await save(page);
    await expect.poll(async () => (await newest(dataSetId)).version).toBe(2);
    expect(values((await newest(dataSetId)).rowsJson)).toEqual([
      { login: "a" },
    ]);
    expect((await liveRows(dataSetId))[0].valuesJson).toEqual({ login: "a" });
  });

  test("a renamed column keeps its values and the cases mapped to it", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedAssignedCase(api);
    const assignment = await db.caseSharedDataSetAssignment.findUniqueOrThrow({
      where: { caseId },
    });
    const dataSetId = assignment.sharedDataSetId;
    await db.dataSetRow.create({
      data: { dataSetId, rowIndex: 0, valuesJson: { login: "kept" } },
    });
    await openEditor(page, projectId, dataSetId);
    await page.getByTestId("dataset-column-menu-login").click();
    await page.getByTestId("dataset-column-rename-login").click();
    await page.getByTestId("dataset-column-rename-input").fill("account");
    await page.getByTestId("dataset-column-rename-confirm").click();
    await save(page);
    await expect.poll(async () => (await newest(dataSetId)).version).toBe(2);
    expect((await liveRows(dataSetId))[0].valuesJson).toEqual({
      account: "kept",
    });
    expect(
      (
        await db.caseSharedDataSetAssignment.findUniqueOrThrow({
          where: { caseId },
        })
      ).mappingJson
    ).toEqual({ account: "user" });
    expect(await runValues(api, page, projectId, caseId)).toEqual([
      { user: "kept" },
    ]);
  });

  test("CSV rows can be pasted and imported", async ({ api, page }) => {
    const { projectId, dataSetId } = await seedDataset(
      api,
      [{ name: "login" }, { name: "count", type: "INTEGER" }],
      [{ login: "a", count: 1 }]
    );
    await openEditor(page, projectId, dataSetId);
    await page.getByTestId("dataset-paste-csv-button").click();
    await page
      .getByTestId("paste-csv-textarea")
      .fill("label,Login,count\nSecond,b,2");
    await page.getByTestId("paste-csv-parse-button").click();
    await page.getByTestId("paste-csv-mode-append").click();
    await page.getByTestId("paste-csv-submit").click();

    await page.getByTestId("dataset-import-csv-button").click();
    await page.getByTestId("dataset-import-wizard-file-input").setInputFiles({
      name: "rows.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("login,count\nc,\n"),
    });
    await page.getByTestId("dataset-import-wizard-next").click();
    await page.getByTestId("dataset-import-wizard-next").click();
    await page.getByLabel("Append to existing rows").click();
    await page.getByTestId("dataset-import-wizard-commit").click();
    await save(page);
    await expect
      .poll(async () => values((await newest(dataSetId)).rowsJson))
      .toEqual([
        { login: "a", count: 1 },
        { login: "b", count: 2 },
        { login: "c", count: null },
      ]);
    expect((await liveRows(dataSetId)).map((row) => row.label)).toEqual([
      "Row 1",
      "Second",
      null,
    ]);
  });

  test("an older version is restored as it is, and unsaved edits are asked about", async ({
    api,
    page,
  }) => {
    const { projectId, dataSetId } = await seedDataset(
      api,
      [{ name: "login" }],
      [{ login: "new" }]
    );
    const first = await newest(dataSetId);
    await db.dataSetVersion.update({
      where: { id: first.id },
      data: {
        rowsJson: [{ label: null, valuesJson: { login: "old" } }] as never,
      },
    });
    await addVersion(
      dataSetId,
      2,
      [{ name: "login" }],
      [{ login: "new" }],
      await api.getCurrentUserId()
    );
    const [row] = await liveRows(dataSetId);
    await openEditor(page, projectId, dataSetId);
    await type(page, row.id, 1, "edited");

    const pickFirst = async () => {
      await page.getByTestId("shared-dataset-version-picker").click();
      await page
        .getByTestId(`shared-dataset-version-picker-item-${first.id}`)
        .click();
    };
    await pickFirst();
    const ask = page.getByTestId("shared-dataset-editor-discard-dialog");
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator('input[value="edited"]')).toBeVisible();
    await pickFirst();
    await page.getByTestId("shared-dataset-editor-discard-confirm").click();
    await expect(page.locator('input[value="old"]')).toBeVisible();

    await expect(page.getByTestId("shared-dataset-editor-save")).toHaveText(
      "Restore"
    );
    await save(page);
    await expect.poll(async () => (await newest(dataSetId)).version).toBe(3);
    expect((await liveRows(dataSetId)).map((r) => r.valuesJson)).toEqual([
      { login: "old" },
    ]);
  });

  test("a long dataset is shown a page at a time, and can be renamed", async ({
    api,
    page,
  }) => {
    const { projectId, dataSetId } = await seedDataset(
      api,
      [{ name: "login" }],
      Array.from({ length: 60 }, (_, i) => ({ login: `u${i + 1}` }))
    );
    await openEditor(page, projectId, dataSetId);
    const shown = page.locator('[data-testid^="dataset-row-select-"]');
    await expect(shown).toHaveCount(50);
    await page.getByTestId("dataset-page-next").click();
    await expect(shown).toHaveCount(10);
    await expect(page.locator('input[value="u60"]')).toBeVisible();

    await page.getByTestId("shared-dataset-editor-rename").click();
    await page
      .getByTestId("shared-dataset-editor-rename-input")
      .fill("New name");
    await page.getByTestId("shared-dataset-editor-rename-confirm").click();
    await expect
      .poll(
        async () =>
          (await db.dataSet.findUniqueOrThrow({ where: { id: dataSetId } }))
            .name
      )
      .toBe("New name");
    await expect(
      page.getByTestId("shared-dataset-editor-rename-dialog")
    ).toHaveCount(0);
    await expect(page.getByText("New name")).toBeVisible();
  });

  test("the assignment opens as stored, and another dataset starts anew", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedAssignedCase(api);
    const stored = await db.caseSharedDataSetAssignment.findUniqueOrThrow({
      where: { caseId },
    });
    const version = await newest(stored.sharedDataSetId);
    await db.caseSharedDataSetAssignment.update({
      where: { caseId },
      data: { pinnedVersionId: version.id },
    });
    const other = await seedDataset(
      api,
      [{ name: "user" }, { name: "note" }],
      [{ user: "x", note: "y" }],
      projectId
    );
    await page.goto(`/en-US/projects/repository/${projectId}/${caseId}`);
    await page.getByTestId("configure-parameters-button").click();
    await page.getByTestId("tab-dataset").click();
    await page.getByTestId("dataset-shared-edit-assignment").click();
    await expect(
      page.getByTestId("assign-shared-pin-specific-picker")
    ).toContainText("v1");
    await expect(page.getByTestId("assign-shared-save")).toBeEnabled();

    await page.getByTestId("assign-shared-dataset-select").click();
    await page.getByRole("option", { name: other.name }).click();
    await page.getByTestId("assign-shared-pin-follow-latest").click();
    // Shift redraws the grid behind the dialog, which must not reset it.
    await page.keyboard.press("Shift");
    await page.getByTestId("assign-shared-save").click();
    await expect
      .poll(async () => {
        const { sharedDataSetId, pinnedVersionId, mappingJson } =
          await db.caseSharedDataSetAssignment.findUniqueOrThrow({
            where: { caseId },
          });
        return { sharedDataSetId, pinnedVersionId, mappingJson };
      })
      .toEqual({
        sharedDataSetId: other.dataSetId,
        pinnedVersionId: null,
        mappingJson: { user: "user", note: "__skip__" },
      });
  });
});
