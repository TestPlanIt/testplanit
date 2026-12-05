import { expect, test } from "../../fixtures";

/**
 * Completed Test Run immutability (structural)
 *
 * Once a run is completed, its composition (test cases) and results are frozen
 * at the policy layer (ZenStack `@@deny` keyed on `TestRuns.isCompleted`), with
 * the raw-client result routes enforcing the same lock. This verifies, against
 * a live database:
 *  - before completion, adding cases and recording results works;
 *  - after completion, adding / reordering / removing cases is rejected, and
 *    recording results (model API and the submit-result route) is rejected;
 *  - completing and deleting the run still work.
 *
 * Model-API calls send `sec-fetch-site: same-origin` (the proxy blocks
 * header-less calls as external API).
 */
const sameOrigin = { "sec-fetch-site": "same-origin" };

test("completed runs structurally reject composition and result changes", async ({
  api,
  request,
  baseURL,
}) => {
  const ts = Date.now();

  let projectId: number | undefined;
  let folderId: number | undefined;
  let case1: number | undefined;
  let case2: number | undefined;
  let runId: number | undefined;
  let passedId: number | undefined;
  let trc1: number | undefined;

  await test.step("Create project, folder, cases, run and resolve passed status", async () => {
    projectId = await api.createProject(`E2E CompletedLock ${ts}`);
    folderId = await api.createFolder(projectId, `CL Folder ${ts}`);
    case1 = await api.createTestCase(projectId!, folderId!, `CL Case A ${ts}`);
    case2 = await api.createTestCase(projectId!, folderId!, `CL Case B ${ts}`);
    runId = await api.createTestRun(projectId!, `CL Run ${ts}`);
    passedId = await api.getStatusId("passed");
  });

  await test.step("Before completion, add a case and record a result", async () => {
    // Before completion: adding a case and recording a result both work.
    trc1 = await api.addTestCaseToTestRun(runId!, case1!);
    await api.createTestResult(runId!, trc1!, passedId!);
  });

  await test.step("Complete the run", async () => {
    // Complete the run.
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

  await test.step("Verify composition is frozen: add, reorder and remove are rejected", async () => {
    // Composition is frozen ----------------------------------------------------

    // Add a case (model API create) → policy-denied.
    await expect(api.addTestCaseToTestRun(runId!, case2!)).rejects.toThrow();

    // Reorder a case (update order) → policy-denied.
    const reorder = await request.patch(
      `${baseURL}/api/model/testRunCases/update`,
      { headers: sameOrigin, data: { where: { id: trc1 }, data: { order: 5 } } }
    );
    expect(reorder.status()).toBeGreaterThanOrEqual(400);

    // Remove a case (soft-delete) → policy-denied.
    const remove = await request.patch(
      `${baseURL}/api/model/testRunCases/update`,
      {
        headers: sameOrigin,
        data: { where: { id: trc1 }, data: { isDeleted: true } },
      }
    );
    expect(remove.status()).toBeGreaterThanOrEqual(400);
  });

  await test.step("Verify results are frozen: model API and submit-result route are rejected", async () => {
    // Results are frozen -------------------------------------------------------

    // Recording a result via the model API → policy-denied.
    await expect(
      api.createTestResult(runId!, trc1!, passedId!)
    ).rejects.toThrow();

    // Recording via the submit-result route → 409 RUN_COMPLETED.
    const submit = await request.post(
      `${baseURL}/api/test-runs/submit-result`,
      {
        headers: sameOrigin,
        data: {
          testRunId: runId,
          testRunCaseId: trc1,
          statusId: passedId,
          attempt: 2,
          testRunCaseVersion: 1,
        },
      }
    );
    expect(submit.status()).toBe(409);
    expect((await submit.json())?.code).toBe("RUN_COMPLETED");
  });

  await test.step("Verify a completed run can still be deleted", async () => {
    // Completing-related lifecycle still works: the run can still be deleted.
    const del = await request.patch(`${baseURL}/api/model/testRuns/update`, {
      headers: sameOrigin,
      data: { where: { id: runId }, data: { isDeleted: true } },
    });
    expect(del.status(), await del.text()).toBeLessThan(300);
  });
});

/**
 * A completed run is frozen, but evidence can still be added to it: a file or
 * link attached, an issue linked. Nothing already on the run is changed or
 * removed, and its own description (name, workflow state, tags) is locked.
 */
test("a completed run takes new evidence and gives none up", async ({
  api,
  request,
  baseURL,
  page,
}) => {
  const ts = Date.now();
  const update = (data: Record<string, unknown>, id: number) =>
    request.patch(`${baseURL}/api/model/testRuns/update`, {
      headers: sameOrigin,
      data: { where: { id }, data },
    });

  let projectId: number | undefined;
  let runId: number | undefined;
  let tagId: number | undefined;
  let linkedIssueId: number | undefined;
  let lateIssueId: number | undefined;

  await test.step("Create a run with an issue linked, then complete it", async () => {
    projectId = await api.createProject(`E2E CompletedEvidence ${ts}`);
    runId = await api.createTestRun(projectId, `CE Run ${ts}`);
    tagId = await api.createTag(`ce-tag-${ts}`);
    linkedIssueId = await api.createIssue(
      projectId,
      `CE-LINKED-${ts}`,
      `Linked before completion ${ts}`
    );
    lateIssueId = await api.createIssue(
      projectId,
      `CE-LATE-${ts}`,
      `Linked after completion ${ts}`
    );
    const link = await update(
      { issues: { connect: { id: linkedIssueId } } },
      runId
    );
    expect(link.status(), await link.text()).toBeLessThan(300);
    const complete = await update(
      { isCompleted: true, completedAt: new Date().toISOString() },
      runId
    );
    expect(complete.status(), await complete.text()).toBeLessThan(300);
  });

  await test.step("The run's own description is locked", async () => {
    expect(
      (await update({ name: `Renamed ${ts}` }, runId!)).status()
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await update({ tags: { connect: { id: tagId } } }, runId!)).status()
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await update({ note: { rewritten: true } }, runId!)).status()
    ).toBeGreaterThanOrEqual(400);
  });

  await test.step("An issue can be linked, none unlinked", async () => {
    const add = await update(
      { issues: { connect: { id: lateIssueId } } },
      runId!
    );
    expect(add.status(), await add.text()).toBeLessThan(300);

    const remove = await update(
      { issues: { disconnect: { id: linkedIssueId } } },
      runId!
    );
    expect(remove.status()).toBeGreaterThanOrEqual(400);
    const empty = await update({ issues: { set: [] } }, runId!);
    expect(empty.status()).toBeGreaterThanOrEqual(400);

    const read = await request.get(`${baseURL}/api/model/testRuns/findFirst`, {
      headers: sameOrigin,
      params: {
        q: JSON.stringify({
          where: { id: runId },
          select: { name: true, issues: { select: { id: true } } },
        }),
      },
    });
    const run = (await read.json()).data as {
      name: string;
      issues: Array<{ id: number }>;
    };
    expect(run.name).toBe(`CE Run ${ts}`);
    expect(run.issues.map((issue) => issue.id).sort()).toEqual(
      [linkedIssueId!, lateIssueId!].sort()
    );
  });

  await test.step("A link is attached from the completed run's page and cannot be removed there", async () => {
    await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);
    await page.waitForLoadState("load");

    // The attach control stays closed until it is asked for.
    const open = page.getByTestId("completed-run-attach-open");
    const evidence = page.getByTestId("completed-run-attach-evidence");
    await expect(open).toBeVisible({ timeout: 15000 });
    await expect(evidence).toHaveCount(0);
    await open.click();
    await expect(evidence).toBeVisible();
    const attach = page.getByTestId("completed-run-attach-button");
    await expect(attach).toBeDisabled();

    // Cancel closes it again and attaches nothing.
    await page.getByTestId("completed-run-attach-cancel").click();
    await expect(evidence).toHaveCount(0);
    await open.click();

    await evidence.getByRole("button", { name: /add link/i }).click();
    await evidence
      .getByPlaceholder("https://example.com/...")
      .fill(`https://example.com/sign-off/${ts}`);
    await evidence
      .getByPlaceholder("Defaults to the URL when blank")
      .fill(`Sign-off ${ts}`);
    // The form's own confirm button carries the same label as the one that
    // opened it, which is gone while the form is open.
    await evidence.getByRole("button", { name: /add link/i }).click();

    await expect(attach).toBeEnabled();
    await attach.click();
    await expect(page.getByText(`Sign-off ${ts}`).first()).toBeVisible({
      timeout: 15000,
    });
    // Saved at once; the control closes.
    await expect(evidence).toHaveCount(0);
    await expect(open).toBeVisible();

    // It is stored on the run, and survives a reload.
    await page.reload();
    await page.waitForLoadState("load");
    await expect(page.getByText(`Sign-off ${ts}`).first()).toBeVisible({
      timeout: 15000,
    });
  });

  await test.step("The attached link cannot be changed or removed through the API", async () => {
    const found = await request.get(
      `${baseURL}/api/model/attachments/findFirst`,
      {
        headers: sameOrigin,
        params: {
          q: JSON.stringify({
            where: { testRunsId: runId, name: `Sign-off ${ts}` },
            select: { id: true },
          }),
        },
      }
    );
    const attachmentId = (await found.json()).data?.id as number | undefined;
    expect(attachmentId).toBeTruthy();

    const rename = await request.patch(
      `${baseURL}/api/model/attachments/update`,
      {
        headers: sameOrigin,
        data: { where: { id: attachmentId }, data: { name: "renamed" } },
      }
    );
    expect(rename.status()).toBeGreaterThanOrEqual(400);
    const remove = await request.patch(
      `${baseURL}/api/model/attachments/update`,
      {
        headers: sameOrigin,
        data: { where: { id: attachmentId }, data: { isDeleted: true } },
      }
    );
    expect(remove.status()).toBeGreaterThanOrEqual(400);
  });
});
