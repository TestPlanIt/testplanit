import type { Page } from "@playwright/test";
import { createRawDbClient } from "~/lib/rawDbClient";
import { expect, test } from "../../fixtures";

/**
 * Editing a test case's parameters and dataset in the Configure Parameters
 * sheet, checked against what the database holds afterwards. The component
 * tests mock the requests, so only this shows that an edit is really kept.
 */

type ParameterSeed = {
  name: string;
  type: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
  required?: boolean;
  allowedValuesJson?: string[];
  defaultValue?: string;
};

test.describe("Parameters - dataset editing @parameters", () => {
  let db: ReturnType<typeof createRawDbClient>;

  test.beforeAll(() => {
    db = createRawDbClient();
  });
  test.afterAll(async () => {
    await db.$disconnect();
  });

  /** A case with the given parameters and one dataset row per entry. */
  async function seedCase(
    api: import("../../fixtures/api.fixture").ApiHelper,
    parameters: ParameterSeed[],
    rows: Array<Record<string, unknown>> = []
  ) {
    const projectId = await api.createProject(
      `E2E Dataset Edit ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    );
    const folderId = await api.createFolder(projectId, "Datasets");
    const caseId = await api.createTestCase(projectId, folderId, "Data case");
    const userId = await api.getCurrentUserId();
    for (const [order, p] of parameters.entries()) {
      await db.testCaseParameter.create({
        data: {
          testCaseId: caseId,
          order,
          name: p.name,
          type: p.type,
          required: p.required ?? false,
          ...(p.allowedValuesJson
            ? { allowedValuesJson: p.allowedValuesJson }
            : {}),
          ...(p.defaultValue ? { defaultValue: p.defaultValue } : {}),
        },
      });
    }
    await db.repositoryCases.update({
      where: { id: caseId },
      data: { hasParameters: parameters.length > 0 },
    });
    const dataset = await db.dataSet.create({
      data: {
        name: "Data case dataset",
        ownerCaseId: caseId,
        projectId,
        createdById: userId,
      },
    });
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
    return { projectId, caseId, dataSetId: dataset.id };
  }

  const liveRows = (dataSetId: number) =>
    db.dataSetRow.findMany({
      where: { dataSetId, isDeleted: false },
      orderBy: { rowIndex: "asc" },
      select: { id: true, label: true, rowIndex: true, valuesJson: true },
    });
  const labels = async (dataSetId: number) =>
    (await liveRows(dataSetId)).map((row) => row.label);
  const values = async (dataSetId: number) =>
    (await liveRows(dataSetId)).map((row) => row.valuesJson);

  async function openSheet(page: Page, projectId: number, caseId: number) {
    await page.goto(`/en-US/projects/repository/${projectId}/${caseId}`);
    await page.getByTestId("configure-parameters-button").click();
    await expect(page.getByTestId("configure-parameters-sheet")).toBeVisible();
  }
  async function openDataset(page: Page, projectId: number, caseId: number) {
    await openSheet(page, projectId, caseId);
    await page.getByTestId("tab-dataset").click();
    await expect(page.getByTestId("dataset-tab-toolbar")).toBeVisible();
  }
  /** The cells of one row: the label first, then one per parameter. */
  const cell = (page: Page, rowId: number, index: number) =>
    page
      .getByTestId(`dataset-row-${rowId}`)
      .locator("td")
      .nth(index + 2);

  test("a SELECT option picked in a cell is saved (#905)", async ({
    api,
    page,
  }) => {
    const { projectId, caseId, dataSetId } = await seedCase(
      api,
      [
        {
          name: "mode",
          type: "SELECT",
          allowedValuesJson: ["option_a", "option_b"],
        },
      ],
      [{}]
    );
    const [row] = await liveRows(dataSetId);
    await openDataset(page, projectId, caseId);

    await cell(page, row.id, 1).getByTestId("dataset-cell-display").click();
    await page.getByRole("option", { name: "option_b" }).click();

    await expect(
      cell(page, row.id, 1).getByTestId("dataset-cell-display")
    ).toHaveValue("option_b");
    await expect.poll(() => values(dataSetId)).toEqual([{ mode: "option_b" }]);
  });

  for (const [which, index] of [
    ["first", 0],
    ["last", 2],
  ] as const) {
    test(`a row can be added after the ${which} row was deleted (#906)`, async ({
      api,
      page,
    }) => {
      const { projectId, caseId, dataSetId } = await seedCase(
        api,
        [{ name: "user", type: "STRING" }],
        [{ user: "a" }, { user: "b" }, { user: "c" }]
      );
      const rows = await liveRows(dataSetId);
      await openDataset(page, projectId, caseId);

      await page.getByTestId(`dataset-row-select-${rows[index].id}`).click();
      await page.getByTestId("dataset-row-actions-delete").click();
      await page.getByTestId("dataset-row-actions-confirm-delete").click();
      await expect(
        page.getByTestId(`dataset-row-${rows[index].id}`)
      ).toHaveCount(0);

      await page.getByTestId("dataset-add-row-button").click();
      await expect.poll(async () => (await liveRows(dataSetId)).length).toBe(3);
      await page.getByTestId("dataset-add-row-button").click();
      await expect.poll(async () => (await liveRows(dataSetId)).length).toBe(4);
      await expect(
        page.locator('[data-testid^="dataset-row-select-"]')
      ).toHaveCount(4);
      // No label is given out twice.
      expect(new Set(await labels(dataSetId)).size).toBe(4);
    });
  }

  test("dragging a row to a new place is saved", async ({ api, page }) => {
    const { projectId, caseId, dataSetId } = await seedCase(
      api,
      [{ name: "user", type: "STRING" }],
      [{ user: "a" }, { user: "b" }, { user: "c" }]
    );
    const rows = await liveRows(dataSetId);
    await openDataset(page, projectId, caseId);

    const from = (await page
      .getByTestId(`dataset-row-drag-handle-${rows[0].id}`)
      .boundingBox())!;
    const to = (await page
      .getByTestId(`dataset-row-drag-handle-${rows[2].id}`)
      .boundingBox())!;
    await page.mouse.move(from.x + 5, from.y + 5);
    await page.mouse.down();
    await page.mouse.move(from.x + 5, from.y + 25, { steps: 5 });
    await page.mouse.move(to.x + 5, to.y + 12, { steps: 10 });
    await page.mouse.up();

    await expect
      .poll(() => labels(dataSetId))
      .toEqual(["Row 2", "Row 3", "Row 1"]);
  });

  test("a number is saved as a number, and an emptied one as no value", async ({
    api,
    page,
  }) => {
    const { projectId, caseId, dataSetId } = await seedCase(
      api,
      [{ name: "count", type: "INTEGER" }],
      [{ count: 1 }, { count: 2 }]
    );
    const rows = await liveRows(dataSetId);
    await openDataset(page, projectId, caseId);

    await cell(page, rows[0].id, 1).getByTestId("dataset-cell-display").click();
    await page.getByTestId("dataset-cell-input-integer").fill("42");
    await page.keyboard.press("Enter");
    await expect
      .poll(async () => (await values(dataSetId))[0])
      .toEqual({ count: 42 });

    await page.getByTestId("dataset-cell-input-integer").fill("");
    await page.keyboard.press("Enter");
    await expect
      .poll(async () => (await values(dataSetId))[1])
      .toEqual({ count: null });
  });

  test("a required cell that is emptied says so and keeps its value", async ({
    api,
    page,
  }) => {
    const { projectId, caseId, dataSetId } = await seedCase(
      api,
      [{ name: "user", type: "STRING", required: true }],
      [{ user: "a" }]
    );
    const [row] = await liveRows(dataSetId);
    await openDataset(page, projectId, caseId);

    await cell(page, row.id, 1).getByTestId("dataset-cell-display").click();
    await page.getByTestId("dataset-cell-input-string").fill("");
    await page.keyboard.press("Enter");

    await expect(
      cell(page, row.id, 1).getByTestId("dataset-cell-error")
    ).toBeVisible();
    expect(await values(dataSetId)).toEqual([{ user: "a" }]);

    // The message goes once the next edit is made.
    await cell(page, row.id, 0).getByTestId("dataset-cell-display").click();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("dataset-cell-error")).toHaveCount(0);
  });

  test("Tab moves through every column, a checkbox included", async ({
    api,
    page,
  }) => {
    const { projectId, caseId, dataSetId } = await seedCase(
      api,
      [
        { name: "user", type: "STRING" },
        { name: "active", type: "BOOLEAN" },
        { name: "note", type: "STRING" },
      ],
      [{ user: "a", active: false, note: "" }]
    );
    const [row] = await liveRows(dataSetId);
    await openDataset(page, projectId, caseId);

    await cell(page, row.id, 1).getByTestId("dataset-cell-display").click();
    await page.keyboard.press("Tab");
    const checkbox = cell(page, row.id, 2).getByRole("checkbox");
    await expect(checkbox).toBeVisible();
    await expect(checkbox).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab");
    await page.keyboard.type("done");
    await page.keyboard.press("Enter");

    await expect
      .poll(() => values(dataSetId))
      .toEqual([{ user: "a", active: true, note: "done" }]);
  });

  test("two cells edited quickly one after the other are both kept", async ({
    api,
    page,
  }) => {
    const { projectId, caseId, dataSetId } = await seedCase(
      api,
      [
        { name: "user", type: "STRING" },
        { name: "pass", type: "STRING" },
      ],
      [{ user: "old-user", pass: "old-pass" }]
    );
    const [row] = await liveRows(dataSetId);
    await openDataset(page, projectId, caseId);
    // A slow connection, so that the second save starts before the first ends.
    await page.route("**/dataset/rows", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.continue();
    });

    await cell(page, row.id, 1).getByTestId("dataset-cell-display").click();
    await page.getByTestId("dataset-cell-input-string").fill("new-user");
    await page.keyboard.press("Tab");
    await page.getByTestId("dataset-cell-input-string").fill("new-pass");
    await page.keyboard.press("Enter");

    await page.waitForTimeout(2500);
    expect(await values(dataSetId)).toEqual([
      { user: "new-user", pass: "new-pass" },
    ]);
  });

  test("pasted CSV rows show in the grid at once", async ({ api, page }) => {
    const { projectId, caseId, dataSetId } = await seedCase(
      api,
      [{ name: "user", type: "STRING" }],
      [{ user: "a" }]
    );
    await openDataset(page, projectId, caseId);

    await page.getByTestId("dataset-paste-csv-button").click();
    await page.getByTestId("paste-csv-textarea").fill("user\nann\nbob");
    await page.getByTestId("paste-csv-parse-button").click();
    await page.getByTestId("paste-csv-submit").click();

    await expect
      .poll(() => values(dataSetId))
      .toEqual([{ user: "ann" }, { user: "bob" }]);
    await expect(
      page.locator('[data-testid="dataset-cell-display"][value="bob"]')
    ).toBeVisible();
  });

  test("pasted rows that cannot be imported are named, and then corrected", async ({
    api,
    page,
  }) => {
    const { projectId, caseId, dataSetId } = await seedCase(api, [
      { name: "user", type: "STRING", required: true },
      { name: "mode", type: "SELECT", allowedValuesJson: ["a", "b"] },
      { name: "active", type: "BOOLEAN" },
    ]);
    await openDataset(page, projectId, caseId);
    await page.getByTestId("dataset-paste-csv-button").click();
    const text = page.getByTestId("paste-csv-textarea");
    const parse = page.getByTestId("paste-csv-parse-button");
    const submit = page.getByTestId("paste-csv-submit");

    await text.fill("name,other\nalice,1");
    await parse.click();
    await expect(page.getByTestId("paste-csv-unmatched")).toContainText(
      "name, other"
    );
    await expect(submit).toBeDisabled();

    await text.fill("user,mode\nalice,a\nbob,z");
    await expect(page.getByTestId("paste-csv-summary")).toHaveCount(0);
    await parse.click();
    await expect(page.getByTestId("csv-problem-list")).toContainText(
      "Row 2 · @mode"
    );
    await expect(submit).toBeDisabled();

    // Tab-separated, headers in another case, optional cells left empty.
    await text.fill(
      "Label\tUSER\tMode\tactive\nFirst\talice\t\t\nSecond\tbob\tb\tTRUE"
    );
    await parse.click();
    await submit.click();
    await expect
      .poll(() => values(dataSetId))
      .toEqual([
        { user: "alice", mode: null, active: null },
        { user: "bob", mode: "b", active: true },
      ]);
    expect(await labels(dataSetId)).toEqual(["First", "Second"]);
  });

  test("a default value can be removed", async ({ api, page }) => {
    const { projectId, caseId } = await seedCase(api, [
      { name: "user", type: "STRING", defaultValue: "guest" },
    ]);
    await openSheet(page, projectId, caseId);
    await page.getByTestId("parameter-row-edit-button").click();
    await page.getByTestId("parameter-edit-default").fill("");
    await page.getByTestId("parameter-edit-submit").click();
    await expect(page.getByTestId("parameter-edit-dialog")).toBeHidden();

    const stored = await db.testCaseParameter.findFirstOrThrow({
      where: { testCaseId: caseId, name: "user" },
    });
    expect(stored.defaultValue).toBeNull();
  });

  test("a SELECT can be changed to another type", async ({ api, page }) => {
    const { projectId, caseId } = await seedCase(api, [
      { name: "mode", type: "SELECT", allowedValuesJson: ["a", "b"] },
    ]);
    await openSheet(page, projectId, caseId);
    await page.getByTestId("parameter-row-edit-button").click();
    await page.getByTestId("parameter-edit-type").click();
    await page.getByRole("option", { name: "STRING" }).click();
    await page.getByTestId("parameter-edit-submit").click();
    await expect(page.getByTestId("parameter-edit-dialog")).toBeHidden();

    const stored = await db.testCaseParameter.findFirstOrThrow({
      where: { testCaseId: caseId, name: "mode" },
    });
    expect(stored.type).toBe("STRING");
    expect(stored.allowedValuesJson).toBeNull();
  });

  test("adding a name that is already in use is refused and changes nothing", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedCase(api, [
      { name: "user", type: "INTEGER", required: true },
    ]);
    await openSheet(page, projectId, caseId);
    await page.getByTestId("parameter-form-name").fill("user");
    await page.getByTestId("parameter-form-submit").click();
    await expect(page.getByTestId("parameter-form-error")).toBeVisible();

    const stored = await db.testCaseParameter.findMany({
      where: { testCaseId: caseId },
    });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ type: "INTEGER", required: true });
  });

  test("a deleted parameter's name can be used again, without its old settings", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedCase(api, [
      {
        name: "mode",
        type: "SELECT",
        allowedValuesJson: ["a", "b"],
        defaultValue: "a",
      },
      { name: "user", type: "STRING" },
    ]);
    await openSheet(page, projectId, caseId);
    await page.getByTestId("parameter-row-delete-button").first().click();
    await page.getByTestId("parameter-delete-confirm").click();
    await expect(page.getByTestId("parameter-row-delete-button")).toHaveCount(
      1
    );

    await page.getByTestId("parameter-form-name").fill("mode");
    await page.getByTestId("parameter-form-submit").click();
    await expect(page.getByTestId("parameter-row-delete-button")).toHaveCount(
      2
    );

    const stored = await db.testCaseParameter.findFirstOrThrow({
      where: { testCaseId: caseId, name: "mode" },
    });
    expect(stored).toMatchObject({
      type: "STRING",
      isDeleted: false,
      allowedValuesJson: null,
      defaultValue: null,
    });
  });

  test("renaming to a name in use is refused; to a deleted one it works", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedCase(api, [
      { name: "user", type: "STRING" },
      { name: "login", type: "STRING" },
      { name: "gone", type: "STRING" },
    ]);
    await db.testCaseParameter.updateMany({
      where: { testCaseId: caseId, name: "gone" },
      data: { isDeleted: true },
    });
    const names = async () =>
      (
        await db.testCaseParameter.findMany({
          where: { testCaseId: caseId, isDeleted: false },
          orderBy: { order: "asc" },
        })
      ).map((p) => p.name);
    await openSheet(page, projectId, caseId);

    await page.getByTestId("parameter-row-name").first().click();
    await page.getByTestId("parameter-row-name-input").fill("login");
    await page.keyboard.press("Enter");
    await expect(page.getByText(/already/i).first()).toBeVisible();
    expect(await names()).toEqual(["user", "login"]);

    await page.reload();
    await page.getByTestId("configure-parameters-button").click();
    await page.getByTestId("parameter-row-name").first().click();
    await page.getByTestId("parameter-row-name-input").fill("gone");
    await page.keyboard.press("Enter");
    await expect.poll(names).toEqual(["gone", "login"]);
  });

  test("dragging a parameter to a new place is saved as one new version", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedCase(api, [
      { name: "one", type: "STRING" },
      { name: "two", type: "STRING" },
      { name: "three", type: "STRING" },
    ]);
    const before = await db.repositoryCases.findUniqueOrThrow({
      where: { id: caseId },
      select: { currentVersion: true },
    });
    await openSheet(page, projectId, caseId);
    const handles = page.getByTestId("parameter-row-drag-handle");
    // hover() waits until the sheet has stopped sliding in.
    await handles.nth(0).hover();
    const from = (await handles.nth(0).boundingBox())!;
    const to = (await handles.nth(2).boundingBox())!;
    await page.mouse.move(from.x + 5, from.y + 5);
    await page.mouse.down();
    await page.mouse.move(from.x + 5, from.y + 25, { steps: 5 });
    await page.mouse.move(to.x + 5, to.y + 12, { steps: 10 });
    await page.mouse.up();

    await expect
      .poll(async () =>
        (
          await db.testCaseParameter.findMany({
            where: { testCaseId: caseId },
            orderBy: { order: "asc" },
          })
        ).map((p) => p.name)
      )
      .toEqual(["two", "three", "one"]);
    const after = await db.repositoryCases.findUniqueOrThrow({
      where: { id: caseId },
      select: { currentVersion: true },
    });
    expect(after.currentVersion).toBe(before.currentVersion + 1);
  });

  test("the add form says why it did not add a SELECT without options", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedCase(api, [
      { name: "user", type: "STRING" },
    ]);
    await openSheet(page, projectId, caseId);
    await page.getByTestId("parameter-form-name").fill("mode");
    await page.getByTestId("parameter-form-type").click();
    await page.getByRole("option", { name: "SELECT" }).click();
    await page.getByTestId("parameter-form-submit").click();
    await expect(page.getByTestId("parameter-form-error")).toBeVisible();
    expect(
      await db.testCaseParameter.count({ where: { testCaseId: caseId } })
    ).toBe(1);
  });

  /** A shared dataset as the editor saves one: live rows and a version. */
  async function seedSharedDataset(
    projectId: number,
    userId: string,
    name: string,
    columns: string[],
    rows: Array<Record<string, unknown>>
  ) {
    const dataset = await db.dataSet.create({
      data: { name, projectId, isShared: true, createdById: userId },
    });
    await db.dataSetVersion.create({
      data: {
        dataSetId: dataset.id,
        version: 1,
        parametersJson: columns.map((column, order) => ({
          name: column,
          type: "STRING",
          order,
        })) as never,
        rowsJson: rows.map((valuesJson) => ({
          label: null,
          valuesJson,
        })) as never,
        rowCount: rows.length,
        createdById: userId,
      },
    });
    for (const [rowIndex, valuesJson] of rows.entries()) {
      await db.dataSetRow.create({
        data: {
          dataSetId: dataset.id,
          rowIndex,
          valuesJson: valuesJson as never,
        },
      });
    }
    return dataset.id;
  }

  test("a SELECT takes its options from the lookup dataset picked by name", async ({
    api,
    page,
  }) => {
    const { projectId, caseId, dataSetId } = await seedCase(
      api,
      [{ name: "user", type: "STRING" }],
      [{ user: "a" }]
    );
    const userId = await api.getCurrentUserId();
    // "zone" comes first by its place in the version, not in the alphabet.
    const lookupId = await seedSharedDataset(
      projectId,
      userId,
      "Zones",
      ["zone", "code"],
      [
        { zone: "North", code: "n" },
        { zone: "South", code: "s" },
      ]
    );
    await openSheet(page, projectId, caseId);
    await page.getByTestId("parameter-form-name").fill("area");
    await page.getByTestId("parameter-form-type").click();
    await page.getByRole("option", { name: "SELECT" }).click();
    await page.getByTestId("parameter-form-select-source-lookup").click();
    await page.getByTestId("parameter-form-lookup-dataset").click();
    await page.getByRole("option", { name: "Zones" }).click();
    await page.getByTestId("parameter-form-submit").click();
    await expect(page.getByText("SELECT (lookup: Zones)")).toBeVisible();
    const parameter = await db.testCaseParameter.findFirstOrThrow({
      where: { testCaseId: caseId, name: "area" },
    });
    expect(parameter.lookupDataSetId).toBe(lookupId);

    await page.getByTestId("tab-dataset").click();
    const [row] = await liveRows(dataSetId);
    await cell(page, row.id, 2).getByTestId("dataset-cell-display").click();
    await expect(page.getByRole("option")).toHaveText([/./, "North", "South"]);
    await page.getByRole("option", { name: "South" }).click();
    await expect
      .poll(() => values(dataSetId))
      .toEqual([{ user: "a", area: "South" }]);
  });

  test("renaming a parameter keeps it mapped to its shared dataset column", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedCase(api, [
      { name: "user", type: "STRING" },
    ]);
    const userId = await api.getCurrentUserId();
    const sharedDataSetId = await seedSharedDataset(
      projectId,
      userId,
      "Logins",
      ["login", "other"],
      [{ login: "x", other: "y" }]
    );
    await db.caseSharedDataSetAssignment.create({
      data: {
        caseId,
        sharedDataSetId,
        createdById: userId,
        mappingJson: { login: "user", other: "__skip__" },
      },
    });
    await openSheet(page, projectId, caseId);
    await page.getByTestId("parameter-row-name").click();
    await page.getByTestId("parameter-row-name-input").fill("account");
    await page.keyboard.press("Enter");
    const confirm = page.getByTestId("parameter-rename-confirm");
    if (await confirm.isVisible().catch(() => false)) await confirm.click();

    await expect
      .poll(
        async () =>
          (
            await db.caseSharedDataSetAssignment.findUniqueOrThrow({
              where: { caseId },
            })
          ).mappingJson
      )
      .toEqual({ login: "account", other: "__skip__" });
  });

  test("restoring a case's only parameter from the trash brings parameters back", async ({
    api,
    page,
  }) => {
    const { caseId } = await seedCase(api, [{ name: "user", type: "STRING" }]);
    const parameter = await db.testCaseParameter.findFirstOrThrow({
      where: { testCaseId: caseId },
    });
    await db.testCaseParameter.update({
      where: { id: parameter.id },
      data: { isDeleted: true },
    });
    await db.repositoryCases.update({
      where: { id: caseId },
      data: { hasParameters: false },
    });
    const response = await page.request.patch(
      `/api/admin/trash/TestCaseParameter/${parameter.id}`
    );
    expect(response.ok()).toBe(true);
    expect(
      await db.repositoryCases.findUniqueOrThrow({
        where: { id: caseId },
        select: { hasParameters: true },
      })
    ).toEqual({ hasParameters: true });
  });
});
