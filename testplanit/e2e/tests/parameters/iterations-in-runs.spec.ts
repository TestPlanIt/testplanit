import type { Page } from "@playwright/test";
import { createRawDbClient } from "~/lib/rawDbClient";
import { expect, test } from "../../fixtures";

/**
 * Data-driven cases in a run: which iterations they get, what values those
 * have, and where their results go.
 */
test.describe("Parameters - iterations in runs @parameters", () => {
  type Api = import("../../fixtures/api.fixture").ApiHelper;
  type Parameter = {
    name: string;
    type?: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
    defaultValue?: unknown;
    allowedValuesJson?: string[];
    required?: boolean;
  };
  let db: ReturnType<typeof createRawDbClient>;

  test.beforeAll(() => {
    db = createRawDbClient();
  });
  test.afterAll(async () => {
    await db.$disconnect();
  });

  async function seedProject(api: Api) {
    const projectId = await api.createProject(
      `E2E Iterations ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    );
    const folderId = await api.createFolder(projectId, "Cases");
    return { projectId, folderId };
  }

  async function seedCase(
    api: Api,
    { projectId, folderId }: { projectId: number; folderId: number },
    name: string,
    parameters: Parameter[],
    rows: Array<Record<string, unknown>>
  ) {
    const caseId = await api.createTestCase(projectId, folderId, name);
    for (const [order, parameter] of parameters.entries()) {
      await db.testCaseParameter.create({
        data: {
          testCaseId: caseId,
          order,
          type: "STRING",
          ...parameter,
        } as never,
      });
    }
    await db.repositoryCases.update({
      where: { id: caseId },
      data: { hasParameters: true },
    });
    const dataset = await db.dataSet.create({
      data: {
        name: `${name} dataset`,
        projectId,
        ownerCaseId: caseId,
        createdById: await api.getCurrentUserId(),
      },
    });
    await addRows(dataset.id, rows);
    return { caseId, dataSetId: dataset.id };
  }

  async function addRows(
    dataSetId: number,
    rows: Array<Record<string, unknown>>,
    from = 0
  ) {
    for (const [index, valuesJson] of rows.entries()) {
      await db.dataSetRow.create({
        data: {
          dataSetId,
          rowIndex: from + index,
          label: `Row ${from + index + 1}`,
          valuesJson: valuesJson as never,
        },
      });
    }
  }

  async function runWith(
    api: Api,
    page: Page,
    projectId: number,
    ids: number[]
  ) {
    const runId = await api.createTestRun(projectId, `Run ${Date.now()}`);
    for (const [order, id] of ids.entries()) {
      await api.addTestCaseToTestRun(runId, id, { order });
    }
    await generate(page, runId);
    return runId;
  }
  async function generate(page: Page, runId: number) {
    const response = await page.request.post(
      `/api/test-runs/${runId}/generate-iterations`
    );
    expect(response.ok()).toBe(true);
  }
  const iterationsOf = (runId: number, caseId: number) =>
    db.testRunCaseIteration.findMany({
      where: {
        isDeleted: false,
        testRunCase: { testRunId: runId, repositoryCaseId: caseId },
      },
      orderBy: { rowIndex: "asc" },
    });
  const valuesOf = async (runId: number, caseId: number) =>
    (await iterationsOf(runId, caseId)).map((it) => it.valuesJson);
  const runCaseOf = (runId: number, caseId: number) =>
    db.testRunCases.findFirstOrThrow({
      where: { testRunId: runId, repositoryCaseId: caseId },
    });
  const passedStatus = () =>
    db.status.findFirstOrThrow({
      where: { isSuccess: true, isDeleted: false },
    });
  const record = async (
    page: Page,
    runId: number,
    caseId: number,
    iterationId?: number
  ) =>
    page.request.post("/api/test-runs/submit-result", {
      data: {
        testRunId: runId,
        testRunCaseId: (await runCaseOf(runId, caseId)).id,
        statusId: (await passedStatus()).id,
        testRunCaseVersion: 1,
        iterationId,
      },
    });

  test("going to another case starts at its first iteration", async ({
    api,
    page,
  }) => {
    const project = await seedProject(api);
    const first = await seedCase(
      api,
      project,
      "First",
      [{ name: "user" }],
      [{ user: "a1" }, { user: "a2" }, { user: "a3" }]
    );
    const second = await seedCase(
      api,
      project,
      "Second",
      [{ name: "user" }],
      [{ user: "b1" }, { user: "b2" }]
    );
    const runId = await runWith(api, page, project.projectId, [
      first.caseId,
      second.caseId,
    ]);
    const open = (caseId: number, iteration: number) =>
      page.goto(
        `/en-US/projects/runs/${project.projectId}/${runId}?selectedCase=${caseId}&iteration=${iteration}`
      );
    await open(first.caseId, 3);
    const header = page.getByTestId("iteration-header");
    await expect(header).toContainText("Iteration 3 of 3");
    await page.getByRole("button", { name: "Next case" }).click();
    await expect(page).toHaveURL(new RegExp(`selectedCase=${second.caseId}`));
    await expect(header).toContainText("Iteration 1 of 2");

    // A link to an iteration that is not there never shows the case's own bar.
    await open(second.caseId, 9);
    await expect(header).toContainText("Iteration 1 of 2");
    await expect(page.getByTestId("case-result-bar")).toHaveCount(0);
  });

  test("a result on the case as a whole is refused", async ({ api, page }) => {
    const project = await seedProject(api);
    const { caseId } = await seedCase(
      api,
      project,
      "Case",
      [{ name: "user" }],
      [{ user: "a" }]
    );
    const runId = await runWith(api, page, project.projectId, [caseId]);
    const refused = await record(page, runId, caseId);
    expect(refused.status()).toBe(422);
    expect((await refused.json()).code).toBe("ITERATION_REQUIRED");
    expect((await runCaseOf(runId, caseId)).statusId).toBeNull();

    const [iteration] = await iterationsOf(runId, caseId);
    expect((await record(page, runId, caseId, iteration.id)).ok()).toBe(true);
    expect((await runCaseOf(runId, caseId)).statusId).not.toBeNull();
  });

  test("a row without a value takes the parameter's default", async ({
    api,
    page,
  }) => {
    const project = await seedProject(api);
    const { caseId } = await seedCase(
      api,
      project,
      "Case",
      [{ name: "user", defaultValue: "guest" }, { name: "note" }],
      [{ user: "a" }, { user: "", gone: "left over" }]
    );
    const runId = await runWith(api, page, project.projectId, [caseId]);
    expect(await valuesOf(runId, caseId)).toEqual([
      { user: "a" },
      { user: "guest" },
    ]);
  });

  test("a case added from the repository gets its iterations", async ({
    api,
    page,
  }) => {
    const project = await seedProject(api);
    const { caseId } = await seedCase(
      api,
      project,
      "Menu case",
      [{ name: "user" }],
      [{ user: "a" }, { user: "b" }]
    );
    const runName = `Menu run ${Date.now()}`;
    const runId = await api.createTestRun(project.projectId, runName);
    await page.goto(
      `/en-US/projects/repository/${project.projectId}?node=${project.folderId}`
    );
    const row = page.getByTestId(`case-row-${caseId}`);
    await row.getByRole("button").last().click();
    await page.getByRole("menuitem", { name: /add to test run/i }).click();
    // The submenu moves while it opens, so the keyboard picks the run.
    const item = page.getByRole("menuitem", { name: runName });
    await expect(item).toBeVisible();
    await item.focus();
    await page.keyboard.press("Enter");
    await expect
      .poll(() => valuesOf(runId, caseId))
      .toEqual([{ user: "a" }, { user: "b" }]);
  });

  test("a run made before the rows were added can generate them", async ({
    api,
    page,
  }) => {
    const project = await seedProject(api);
    const { caseId, dataSetId } = await seedCase(
      api,
      project,
      "Case",
      [{ name: "user" }],
      []
    );
    const runId = await runWith(api, page, project.projectId, [caseId]);
    expect(await valuesOf(runId, caseId)).toEqual([]);
    await addRows(dataSetId, [{ user: "late" }]);

    await page.goto(
      `/en-US/projects/runs/${project.projectId}/${runId}?selectedCase=${caseId}`
    );
    await page.getByTestId("generate-iterations-button").click();
    await expect(page.getByTestId("iteration-header")).toContainText(
      "Iteration 1 of 1"
    );
    expect(await valuesOf(runId, caseId)).toEqual([{ user: "late" }]);
  });

  test("a case put back into a run takes the rows as they are now", async ({
    api,
    page,
  }) => {
    const project = await seedProject(api);
    const { caseId, dataSetId } = await seedCase(
      api,
      project,
      "Case",
      [{ name: "user" }],
      [{ user: "a" }, { user: "b" }]
    );
    const runId = await runWith(api, page, project.projectId, [caseId]);
    const runCase = await runCaseOf(runId, caseId);
    await db.testRunCaseIteration.updateMany({
      where: { testRunCaseId: runCase.id },
      data: { isDeleted: true },
    });
    await db.testRunCases.update({
      where: { id: runCase.id },
      data: { isDeleted: true },
    });
    await db.dataSetRow.updateMany({
      where: { dataSetId },
      data: { isDeleted: true },
    });
    await addRows(dataSetId, [{ user: "c" }, { user: "d" }, { user: "e" }], 2);

    const response = await page.request.post(`/api/test-runs/${runId}/cases`, {
      data: { caseIds: [caseId] },
    });
    expect(response.ok()).toBe(true);
    expect(await valuesOf(runId, caseId)).toEqual([
      { user: "c" },
      { user: "d" },
      { user: "e" },
    ]);
    expect((await runCaseOf(runId, caseId)).totalIterations).toBe(3);
  });

  test("a case changed after the run copied it can be updated until it has a result", async ({
    api,
    page,
  }) => {
    const project = await seedProject(api);
    const { caseId, dataSetId } = await seedCase(
      api,
      project,
      "Case",
      [{ name: "user" }],
      [{ user: "a" }, { user: "b" }]
    );
    const untouched = await seedCase(
      api,
      project,
      "Untouched",
      [{ name: "user" }],
      [{ user: "x" }]
    );
    const runId = await runWith(api, page, project.projectId, [
      caseId,
      untouched.caseId,
    ]);
    const open = () =>
      page.goto(
        `/en-US/projects/runs/${project.projectId}/${runId}?selectedCase=${caseId}`
      );
    const notice = page.getByTestId("outdated-iterations-notice");

    await open();
    await expect(page.getByTestId("iteration-header")).toContainText(
      "Iteration 1 of 2"
    );
    await expect(notice).toHaveCount(0);

    // The test case gets a parameter and a row after the run took its copy.
    await db.testCaseParameter.create({
      data: {
        testCaseId: caseId,
        name: "locale",
        type: "STRING",
        defaultValue: "en",
        order: 1,
      },
    });
    await addRows(dataSetId, [{ user: "c", locale: "fr" }], 2);

    await open();
    await expect(notice).toContainText("Parameters added: locale");
    await expect(notice).toContainText("Dataset rows: 2 → 3");
    // Only the changed case is marked in the run's case table.
    await expect(page.getByTestId("outdated-iterations-icon")).toHaveCount(1);

    // With a result on the case, the update is not offered and is refused.
    const [first] = await iterationsOf(runId, caseId);
    await record(page, runId, caseId, first.id);
    await open();
    await expect(page.getByTestId("outdated-iterations-blocked")).toBeVisible();
    await expect(page.getByTestId("outdated-iterations-update")).toHaveCount(0);
    const runCase = await runCaseOf(runId, caseId);
    const refused = await page.request.post(
      `/api/test-runs/${runId}/cases/${runCase.id}/refresh-iterations`
    );
    expect(refused.status()).toBe(409);
    expect((await refused.json()).code).toBe("CASE_HAS_RESULTS");
    expect(await valuesOf(runId, caseId)).toEqual([
      { user: "a" },
      { user: "b" },
    ]);

    // Once the result is reset, the case takes what its test case has now.
    const reset = await page.request.post("/api/test-runs/delete-result", {
      data: { iterationId: first.id },
    });
    expect(reset.ok()).toBe(true);
    await open();
    await page.getByTestId("outdated-iterations-update").click();
    await page.getByTestId("outdated-iterations-confirm-update").click();
    await expect(page.getByTestId("iteration-header")).toContainText(
      "Iteration 1 of 3"
    );
    await expect(notice).toHaveCount(0);
    await expect(page.getByTestId("outdated-iterations-icon")).toHaveCount(0);
    expect(await valuesOf(runId, caseId)).toEqual([
      { user: "a", locale: "en" },
      { user: "b", locale: "en" },
      { user: "c", locale: "fr" },
    ]);
  });

  test("an override sends only what was changed, and not after a result", async ({
    api,
    page,
  }) => {
    const project = await seedProject(api);
    const { caseId } = await seedCase(
      api,
      project,
      "Case",
      [
        { name: "mode", type: "SELECT", allowedValuesJson: ["fast", "slow"] },
        { name: "active", type: "BOOLEAN" },
        { name: "count", type: "INTEGER", required: true },
      ],
      [{ mode: "fast", count: 3 }]
    );
    const runId = await runWith(api, page, project.projectId, [caseId]);
    await page.goto(
      `/en-US/projects/runs/${project.projectId}/${runId}?selectedCase=${caseId}`
    );
    const menu = page.getByTestId("iteration-header-menu-trigger");
    const override = page.getByTestId("iteration-header-menu-override-values");
    await menu.click();
    await override.click();
    await page.getByTestId("override-field-mode").click();
    await page.getByRole("option", { name: "slow" }).click();
    await page.getByTestId("override-values-save").click();
    // "active" had no value, and still has none.
    await expect
      .poll(() => valuesOf(runId, caseId))
      .toEqual([{ mode: "slow", count: 3 }]);

    const [iteration] = await iterationsOf(runId, caseId);
    expect((await record(page, runId, caseId, iteration.id)).ok()).toBe(true);
    const runCase = await runCaseOf(runId, caseId);
    const refused = await page.request.patch(
      `/api/repository/test-runs/${runId}/cases/${runCase.id}/iterations/${iteration.id}/values`,
      { data: { values: { mode: "fast" } } }
    );
    expect(refused.status()).toBe(409);
    await page.reload();
    await menu.click();
    await expect(override).toHaveAttribute("aria-disabled", "true");
  });

  test("a renamed parameter keeps its values in a run", async ({
    api,
    page,
  }) => {
    const project = await seedProject(api);
    const { caseId } = await seedCase(
      api,
      project,
      "Case",
      [{ name: "user" }, { name: "note" }],
      [{ user: "a", note: "n" }]
    );
    const runId = await runWith(api, page, project.projectId, [caseId]);
    const parameter = await db.testCaseParameter.findFirstOrThrow({
      where: { testCaseId: caseId, name: "user" },
    });
    const response = await page.request.patch(
      `/api/repository/cases/${caseId}/parameters/${parameter.id}`,
      { data: { name: "login" } }
    );
    expect(response.ok()).toBe(true);
    expect(await valuesOf(runId, caseId)).toEqual([{ login: "a", note: "n" }]);
    const snapshot = await db.testRunCaseDataSetSnapshot.findFirstOrThrow({
      where: { testRunCase: { testRunId: runId } },
    });
    expect(
      (snapshot.parametersJson as { name: string }[]).map((p) => p.name)
    ).toEqual(["login", "note"]);
    expect(snapshot.rowsJson).toMatchObject([
      { valuesJson: { login: "a", note: "n" } },
    ]);
  });

  test("the matrix keeps results with their row when another was deleted", async ({
    api,
    page,
  }) => {
    const project = await seedProject(api);
    const { caseId, dataSetId } = await seedCase(
      api,
      project,
      "Case",
      [{ name: "user" }],
      [{ user: "a" }, { user: "b" }, { user: "c" }]
    );
    const older = await runWith(api, page, project.projectId, [caseId]);
    const last = (await iterationsOf(older, caseId))[2];
    expect((await record(page, older, caseId, last.id)).ok()).toBe(true);
    await db.dataSetRow.updateMany({
      where: { dataSetId, label: "Row 1" },
      data: { isDeleted: true },
    });
    await runWith(api, page, project.projectId, [caseId]);

    const csv = await (
      await page.request.get(`/api/projects/${project.projectId}/matrix/export`)
    ).text();
    const passed = (await passedStatus()).name;
    const lineOf = (label: string) =>
      csv.split("\n").find((line) => line.includes(`"${label}"`));
    expect(lineOf("Row 3")).toContain(passed);
    expect(lineOf("Row 2")).not.toContain(passed);
    // The deleted row is still there for the run that had it.
    expect(lineOf("Row 1")).toBeDefined();
  });
});
