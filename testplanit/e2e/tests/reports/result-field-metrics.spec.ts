import { expect, test } from "../../fixtures";

/**
 * Report Builder — metrics made from number result fields (live DB)
 *
 * Records scores on results the way the app and the API store them (numbers
 * and numeric strings), then checks that the Test Execution report offers the
 * field's figures, computes them, and drills into the results behind them.
 * All API calls send sec-fetch-site: same-origin (the proxy blocks
 * header-less calls as external API).
 */
const sameOrigin = { "sec-fetch-site": "same-origin" };

test.describe("Report Builder result field metrics", () => {
  test("offers, computes and drills into a number result field's figures", async ({
    api,
    request,
    baseURL,
    page,
  }) => {
    const ts = Date.now();
    const fieldName = `Judge score ${ts}`;
    let projectId: number | undefined;
    let fieldId: number | undefined;
    let runId: number | undefined;

    const metricId = (figure: string) => `resultField_${fieldId}_${figure}`;
    const label = (figure: string) =>
      ({
        avg: `Avg. ${fieldName}`,
        median: `Median ${fieldName}`,
        p90: `P90 ${fieldName}`,
        min: `Min. ${fieldName}`,
        max: `Max. ${fieldName}`,
        count: `${fieldName} count`,
      })[figure] as string;

    await test.step("Record scores on three results of one run", async () => {
      projectId = await api.createProject(`E2E Result Field Report ${ts}`);
      fieldId = await api.createResultField({
        displayName: fieldName,
        typeName: "Number",
      });
      await api.createTemplate({
        name: `Scored Template ${ts}`,
        resultFieldIds: [fieldId],
        projectIds: [projectId],
      });

      const folderId = await api.createFolder(projectId, `Folder ${ts}`);
      const caseA = await api.createTestCase(
        projectId,
        folderId,
        `Answer quality ${ts}`
      );
      const caseB = await api.createTestCase(
        projectId,
        folderId,
        `Refusal ${ts}`
      );
      runId = await api.createTestRun(projectId, `Eval run ${ts}`);
      const runCaseA = await api.addTestCaseToTestRun(runId, caseA);
      const runCaseB = await api.addTestCaseToTestRun(runId, caseB);
      const passedId = await api.getStatusId("passed");
      const failedId = await api.getStatusId("failed");

      // A failed first attempt, its retest, another case, and a result with
      // no score. The form stores a value as text; the API may store a number.
      const scored: Array<[number, number, unknown]> = [
        [runCaseA, failedId, 0.5],
        [runCaseA, passedId, "0.9"],
        [runCaseB, passedId, "0.7"],
      ];
      for (const [runCaseId, statusId, value] of scored) {
        const resultId = await api.createTestResult(runId, runCaseId, statusId);
        const response = await request.post(
          `${baseURL}/api/model/resultFieldValues/create`,
          {
            headers: sameOrigin,
            data: {
              data: {
                value,
                field: { connect: { id: fieldId } },
                testRunResults: { connect: { id: resultId } },
              },
            },
          }
        );
        expect(response.ok(), await response.text()).toBe(true);
      }
      await api.createTestResult(runId, runCaseB, passedId);
    });

    await test.step("The metric list offers the field's six figures", async () => {
      const response = await request.get(
        `${baseURL}/api/report-builder/test-execution?projectId=${projectId}`,
        { headers: sameOrigin }
      );
      expect(response.status(), await response.text()).toBe(200);
      const metrics = (await response.json()).metrics as Array<{
        id: string;
        label: string;
        resultField?: { id: number; name: string };
        figure?: string;
      }>;
      const ours = metrics.filter((m) => m.resultField?.id === fieldId);
      expect(ours.map((m) => m.id)).toEqual(
        ["avg", "median", "p90", "min", "max", "count"].map(metricId)
      );
      expect(ours[0]).toMatchObject({
        label: label("avg"),
        resultField: { id: fieldId, name: fieldName },
        figure: "avg",
      });
      // The fixed metrics are still there.
      expect(metrics.some((m) => m.id === "passRate")).toBe(true);
    });

    await test.step("The report computes the figures for the run", async () => {
      const response = await request.post(
        `${baseURL}/api/report-builder/test-execution`,
        {
          headers: sameOrigin,
          data: {
            projectId,
            dimensions: ["testRun"],
            metrics: [
              "testResults",
              ...["avg", "median", "p90", "min", "max", "count"].map(metricId),
            ],
            pageSize: "All",
          },
        }
      );
      expect(response.status(), await response.text()).toBe(200);
      const body = await response.json();
      expect(body.results).toHaveLength(1);
      // Four results, three of them scored: 0.5, 0.9 and 0.7.
      expect(body.results[0]).toMatchObject({
        "Test Results Count": 4,
        [label("avg")]: 0.7,
        [label("median")]: 0.7,
        [label("p90")]: 0.86,
        [label("min")]: 0.5,
        [label("max")]: 0.9,
        [label("count")]: 3,
      });
    });

    await test.step("A status with no scored result shows no average, and a count of 0", async () => {
      const response = await request.post(
        `${baseURL}/api/report-builder/test-execution`,
        {
          headers: sameOrigin,
          data: {
            projectId,
            dimensions: ["status"],
            metrics: ["testResults", metricId("avg"), metricId("count")],
            pageSize: "All",
          },
        }
      );
      expect(response.status(), await response.text()).toBe(200);
      const rows = (await response.json()).results as any[];
      const failed = rows.find((row) => row.status?.name === "Failed");
      const passed = rows.find((row) => row.status?.name === "Passed");
      expect(failed).toMatchObject({
        "Test Results Count": 1,
        [label("avg")]: 0.5,
        [label("count")]: 1,
      });
      expect(passed).toMatchObject({
        "Test Results Count": 3,
        [label("avg")]: 0.8,
        [label("count")]: 2,
      });
    });

    await test.step("Drilling into a figure lists the scored results with their values", async () => {
      const response = await request.post(
        `${baseURL}/api/report-builder/drill-down`,
        {
          headers: sameOrigin,
          data: {
            context: {
              metricId: metricId("avg"),
              metricLabel: label("avg"),
              metricValue: 0.7,
              reportType: "test-execution",
              mode: "project",
              projectId,
              dimensions: { testRun: { id: runId } },
            },
            offset: 0,
            limit: 50,
          },
        }
      );
      expect(response.status(), await response.text()).toBe(200);
      const body = await response.json();
      expect(body.total).toBe(3);
      expect(body.data.map((row: any) => row.resultFieldValue).sort()).toEqual([
        0.5, 0.7, 0.9,
      ]);
    });

    await test.step("The Report Builder shows the figure, and its drill-down, on screen", async () => {
      await page.goto(
        `/en-US/projects/reports/${projectId}?reportType=test-execution&tab=builder&dimensions=testRun&metrics=${metricId("avg")},${metricId("count")}`
      );
      const averageHeader = page.getByRole("columnheader", {
        name: label("avg"),
      });
      await expect(averageHeader).toBeVisible({ timeout: 30000 });
      const row = page.getByRole("row").filter({ hasText: `Eval run ${ts}` });
      await expect(row).toBeVisible({ timeout: 30000 });
      await expect(row.getByText("0.7", { exact: true })).toBeVisible();
      await expect(row.getByText("3", { exact: true })).toBeVisible();

      await row.getByText("0.7", { exact: true }).click();
      const values = page.getByTestId("drill-down-result-field-value");
      await expect(values).toHaveCount(3, { timeout: 30000 });
      expect((await values.allInnerTexts()).sort()).toEqual([
        "0.5",
        "0.7",
        "0.9",
      ]);
    });
  });
});
