import { expect, test } from "../../fixtures";

/**
 * Never-executed cases: Pending vs Untested
 *
 * A run-case with no result keeps a null status. While the run is open the
 * case is still Pending; once the run is completed it is locked, so the same
 * case is Untested. Both summary endpoints (per-run and batch) derive that
 * label from the run's completion state, in the status counts and in the
 * per-case details, and expose `isCompleted` alongside.
 *
 * Model-API calls send `sec-fetch-site: same-origin` (the proxy blocks
 * header-less calls as external API).
 */
const sameOrigin = { "sec-fetch-site": "same-origin" };

type Summary = {
  isCompleted?: boolean;
  totalCases: number;
  statusCounts: Array<{
    statusId: number | null;
    statusName: string;
    count: number;
  }>;
  caseDetails?: Array<{
    statusId: number | null;
    statusName: string;
    isPending: boolean;
    executedAt?: string | null;
    executedByName?: string | null;
    elapsed?: number | null;
    resultCount?: number;
  }>;
};

test("never-executed cases read Pending on an open run and Untested once it is completed", async ({
  api,
  request,
  baseURL,
}) => {
  const ts = Date.now();

  let projectId: number | undefined;
  let runId: number | undefined;
  let passedId: number | undefined;

  await test.step("Create a run with one executed and one never-executed case", async () => {
    projectId = await api.createProject(`E2E Unexecuted ${ts}`);
    const folderId = await api.createFolder(projectId, `UL Folder ${ts}`);
    const executed = await api.createTestCase(
      projectId,
      folderId,
      `UL Executed ${ts}`
    );
    const unexecuted = await api.createTestCase(
      projectId,
      folderId,
      `UL Unexecuted ${ts}`
    );
    runId = await api.createTestRun(projectId, `UL Run ${ts}`);
    passedId = await api.getStatusId("passed");
    const trc = await api.addTestCaseToTestRun(runId, executed, {
      statusId: passedId,
    });
    await api.addTestCaseToTestRun(runId, unexecuted);
    await api.createTestResult(runId, trc, passedId);
  });

  const readBoth = async (): Promise<Record<"single" | "batch", Summary>> => {
    const single = await request.get(
      `/api/test-runs/${runId}/summary?includeCaseDetails=true`
    );
    expect(single.ok(), await single.text()).toBeTruthy();
    const batch = await request.get(
      `/api/test-runs/summaries?testRunIds=${runId}`
    );
    expect(batch.ok(), await batch.text()).toBeTruthy();
    return {
      single: await single.json(),
      batch: (await batch.json()).summaries[runId!],
    };
  };

  const expectUnexecutedLabel = (summary: Summary, label: string) => {
    expect(summary.totalCases).toBe(2);
    const unexecuted = summary.statusCounts.filter((c) => c.statusId === null);
    expect(unexecuted).toEqual([
      expect.objectContaining({ statusName: label, count: 1 }),
    ]);
    expect(
      summary.statusCounts.find((c) => c.statusId === passedId)?.count
    ).toBe(1);
    expect(
      summary
        .caseDetails!.filter((c) => c.statusId === null)
        .map((c) => c.statusName)
    ).toEqual([label]);
  };

  await test.step("While open, both endpoints report the case as Pending", async () => {
    const { single, batch } = await readBoth();
    for (const summary of [single, batch]) {
      expect(summary.isCompleted).toBe(false);
      expectUnexecutedLabel(summary, "Pending");
    }
  });

  await test.step("Complete the run", async () => {
    const complete = await request.patch(
      `${baseURL}/api/model/testRuns/update`,
      {
        headers: sameOrigin,
        data: {
          where: { id: runId },
          data: { isCompleted: true, completedAt: new Date().toISOString() },
        },
      }
    );
    expect(complete.status(), await complete.text()).toBeLessThan(300);
  });

  await test.step("Once completed, both endpoints report the same case as Untested", async () => {
    const { single, batch } = await readBoth();
    for (const summary of [single, batch]) {
      expect(summary.isCompleted).toBe(true);
      expectUnexecutedLabel(summary, "Untested");
    }
  });

  await test.step("Clean up", async () => {
    await api.deleteProject(projectId!);
  });
});

test("a case recorded as Untested is apart from Pending on an open run and joins it once the run is completed", async ({
  api,
  request,
  baseURL,
  page,
}) => {
  const ts = Date.now();
  const projectId = await api.createProject(`E2E Unexecuted Recorded ${ts}`);
  const folderId = await api.createFolder(projectId, `ULR Folder ${ts}`);
  const noStatus = await api.createTestCase(
    projectId,
    folderId,
    `ULR No status ${ts}`
  );
  const recorded = await api.createTestCase(
    projectId,
    folderId,
    `ULR Recorded ${ts}`
  );
  const runId = await api.createTestRun(projectId, `ULR Run ${ts}`);

  const untestedRes = await request.get(
    `${baseURL}/api/model/status/findFirst`,
    {
      headers: sameOrigin,
      params: {
        q: JSON.stringify({
          where: { systemName: "untested" },
          select: { id: true },
        }),
      },
    }
  );
  expect(untestedRes.ok(), await untestedRes.text()).toBeTruthy();
  const untestedId = (await untestedRes.json()).data.id as number;

  await api.addTestCaseToTestRun(runId, noStatus, { order: 0 });
  const recordedTrc = await api.addTestCaseToTestRun(runId, recorded, {
    order: 1,
    statusId: untestedId,
  });
  await api.createTestResult(runId, recordedTrc, untestedId, { elapsed: 90 });

  const readBoth = async (): Promise<Summary[]> => {
    const single = await request.get(
      `/api/test-runs/${runId}/summary?includeCaseDetails=true`
    );
    expect(single.ok(), await single.text()).toBeTruthy();
    const batch = await request.get(
      `/api/test-runs/summaries?testRunIds=${runId}`
    );
    expect(batch.ok(), await batch.text()).toBeTruthy();
    return [await single.json(), (await batch.json()).summaries[runId]];
  };
  const buckets = (summary: Summary) =>
    summary.statusCounts
      .map((c) => [c.statusId, c.statusName, c.count])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  await test.step("Open run: Pending and Untested are two buckets", async () => {
    for (const summary of await readBoth()) {
      expect(summary.totalCases).toBe(2);
      expect(buckets(summary)).toEqual([
        [untestedId, "Untested", 1],
        [null, "Pending", 1],
      ]);
      expect(
        summary.caseDetails!.map((c) => [c.statusId, c.statusName])
      ).toEqual([
        [null, "Pending"],
        [untestedId, "Untested"],
      ]);
    }
  });

  await test.step("Open run: both endpoints show the recorded case's result in its tooltip", async () => {
    const [single, batch] = await readBoth();
    const tooltip = (summary: Summary) =>
      summary.caseDetails!.map((c) => ({
        isPending: c.isPending,
        executedAt: c.executedAt ?? null,
        executedByName: c.executedByName ?? null,
        elapsed: c.elapsed ?? null,
        resultCount: c.resultCount ?? 0,
      }));
    const [pending, recordedCase] = tooltip(batch);
    expect(pending).toEqual({
      isPending: true,
      executedAt: null,
      executedByName: null,
      elapsed: null,
      resultCount: 0,
    });
    expect(recordedCase).toMatchObject({
      isPending: false,
      elapsed: 90,
      resultCount: 1,
    });
    expect(recordedCase.executedAt).toBeTruthy();
    expect(recordedCase.executedByName).toBeTruthy();
    expect(tooltip(single)).toEqual(tooltip(batch));
  });

  const statusBar = page.getByTestId("test-run-cases-status-bar");
  const caseRow = (name: string) =>
    page.locator("tr").filter({ hasText: name });

  await test.step("Open run: Pending is drawn as an outline, Untested filled", async () => {
    await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);
    await expect(statusBar.locator("a")).toHaveCount(2);
    await expect(statusBar.locator("[data-pending-segment]")).toHaveCount(1);
    await expect(
      caseRow(`ULR No status ${ts}`).locator("[data-status-unfilled]")
    ).toHaveCount(1);
    await expect(caseRow(`ULR Recorded ${ts}`)).toBeVisible();
    await expect(
      caseRow(`ULR Recorded ${ts}`).locator("[data-status-unfilled]")
    ).toHaveCount(0);
  });

  await test.step("Complete the run", async () => {
    const complete = await request.patch(
      `${baseURL}/api/model/testRuns/update`,
      {
        headers: sameOrigin,
        data: {
          where: { id: runId },
          data: { isCompleted: true, completedAt: new Date().toISOString() },
        },
      }
    );
    expect(complete.status(), await complete.text()).toBeLessThan(300);
  });

  await test.step("Completed run: nothing is drawn as an outline", async () => {
    await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);
    await expect(statusBar.locator("a")).toHaveCount(2);
    await expect(statusBar.locator("[data-pending-segment]")).toHaveCount(0);
    await expect(caseRow(`ULR No status ${ts}`)).toBeVisible();
    await expect(page.locator("tr [data-status-unfilled]")).toHaveCount(0);
  });

  await test.step("Completed run: both are one Untested bucket", async () => {
    for (const summary of await readBoth()) {
      expect(summary.totalCases).toBe(2);
      expect(buckets(summary)).toEqual([[null, "Untested", 2]]);
      expect(
        summary.caseDetails!.map((c) => [c.statusId, c.statusName])
      ).toEqual([
        [null, "Untested"],
        [null, "Untested"],
      ]);
    }
  });

  await api.deleteProject(projectId);
});
