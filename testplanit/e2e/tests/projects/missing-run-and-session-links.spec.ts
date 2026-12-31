import { expect, stubLiveStreams, test } from "../../fixtures";
import { signInSecondaryContext } from "../../utils/secondary-context-login";
import { uniqueEmail } from "../../utils/unique-email";

/**
 * A link to a test run or session that cannot be opened must not leave the
 * page on its loader: the id does not exist, is not a number, the record is
 * in the Trash, or the account cannot read it. A request that fails is not
 * reported as a missing record.
 */
const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const RUN_NOT_FOUND = "Test run not found.";
const SESSION_NOT_FOUND = "Session not found";
const FETCH_FAILED = "Failed to fetch data. Please try again later.";

test.describe("Run and session links that cannot be opened", () => {
  test("a run link without a run says so", async ({ page, api }) => {
    const ts = uid();
    const projectId = await api.createProject(`E2E Missing Run ${ts}`);
    const deletedRunId = await api.createTestRun(projectId, `Deleted ${ts}`);
    await api.deleteTestRun(deletedRunId);

    for (const runId of [
      "999999999",
      "not-a-number",
      "12.5",
      "3000000000",
      String(deletedRunId),
    ]) {
      await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);
      await expect(page.getByText(RUN_NOT_FOUND, { exact: true })).toBeVisible({
        timeout: 30000,
      });
      expect(page.url()).toContain(`/projects/runs/${projectId}/${runId}`);
    }
    await expect(page.getByText(`Deleted ${ts}`)).toHaveCount(0);
  });

  test("a session link without a session says so", async ({ page, api }) => {
    const projectId = await api.createProject(`E2E Missing Session ${uid()}`);

    for (const sessionId of [
      "999999999",
      "not-a-number",
      "12.5",
      "3000000000",
    ]) {
      await page.goto(`/en-US/projects/sessions/${projectId}/${sessionId}`);
      await expect(
        page.getByText(SESSION_NOT_FOUND, { exact: true })
      ).toBeVisible({ timeout: 30000 });
    }
  });

  test("an existing run and an existing session still open", async ({
    page,
    api,
  }) => {
    const ts = uid();
    const projectId = await api.createProject(`E2E Record Opens ${ts}`);
    const runId = await api.createTestRun(projectId, `Run ${ts}`);
    const sessionId = await api.createSession(projectId, `Session ${ts}`);

    await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);
    await expect(page.getByText(`Run ${ts}`).first()).toBeVisible({
      timeout: 30000,
    });
    await expect(page.getByText(RUN_NOT_FOUND, { exact: true })).toHaveCount(0);

    await page.goto(`/en-US/projects/sessions/${projectId}/${sessionId}`);
    await expect(page.getByText(`Session ${ts}`).first()).toBeVisible({
      timeout: 30000,
    });
    await expect(
      page.getByText(SESSION_NOT_FOUND, { exact: true })
    ).toHaveCount(0);
  });

  test("a run or session opened under another project's address moves to its own", async ({
    page,
    api,
  }) => {
    const ts = uid();
    const projectId = await api.createProject(`E2E Own Project ${ts}`);
    const otherProjectId = await api.createProject(`E2E Other Project ${ts}`);
    const runId = await api.createTestRun(projectId, `Run ${ts}`);
    const sessionId = await api.createSession(projectId, `Session ${ts}`);

    await page.goto(
      `/en-US/projects/runs/${otherProjectId}/${runId}?view=status`
    );
    await expect(page).toHaveURL(
      new RegExp(`/projects/runs/${projectId}/${runId}\\?view=status`),
      { timeout: 30000 }
    );
    await expect(page.getByText(`Run ${ts}`).first()).toBeVisible({
      timeout: 30000,
    });

    await page.goto(`/en-US/projects/sessions/${otherProjectId}/${sessionId}`);
    await expect(page).toHaveURL(
      new RegExp(`/projects/sessions/${projectId}/${sessionId}`),
      { timeout: 30000 }
    );
    await expect(page.getByText(`Session ${ts}`).first()).toBeVisible({
      timeout: 30000,
    });
  });

  test("a request that fails is not reported as a missing record", async ({
    page,
    api,
  }) => {
    const ts = uid();
    const projectId = await api.createProject(`E2E Failed Load ${ts}`);
    const runId = await api.createTestRun(projectId, `Run ${ts}`);
    const sessionId = await api.createSession(projectId, `Session ${ts}`);
    const fail = (route: { fulfill: (response: object) => Promise<void> }) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: { message: "unavailable" } }),
      });

    await page.route(/\/api\/model\/testRuns\/findUnique/, fail);
    await page.goto(`/en-US/projects/runs/${projectId}/${runId}`);
    await expect(page.getByText(FETCH_FAILED, { exact: true })).toBeVisible({
      timeout: 60000,
    });
    await expect(page.getByText(RUN_NOT_FOUND, { exact: true })).toHaveCount(0);
    await page.unroute(/\/api\/model\/testRuns\/findUnique/);

    await page.route(/\/api\/model\/sessions\/findFirst/, fail);
    await page.goto(`/en-US/projects/sessions/${projectId}/${sessionId}`);
    await expect(page.getByText(FETCH_FAILED, { exact: true })).toBeVisible({
      timeout: 60000,
    });
    await expect(
      page.getByText(SESSION_NOT_FOUND, { exact: true })
    ).toHaveCount(0);
    await page.unroute(/\/api\/model\/sessions\/findFirst/);
  });

  test("an account without access is told the record is not found", async ({
    api,
    browser,
    baseURL,
  }) => {
    const ts = uid();
    const email = uniqueEmail("locked-out");
    const password = "Password123!";
    const projectId = await api.createProject(`E2E Locked Out ${ts}`);
    const runId = await api.createTestRun(projectId, `Run ${ts}`);
    const sessionId = await api.createSession(projectId, `Session ${ts}`);
    const user = await api.createUser({
      name: `Locked Out ${ts}`,
      email,
      password,
      access: "NONE",
    });

    const context = await signInSecondaryContext(
      browser,
      baseURL!,
      email,
      password
    );
    const page = await context.newPage();
    await stubLiveStreams(page);
    try {
      await page.goto(`${baseURL}/en-US/projects/runs/${projectId}/${runId}`);
      await expect(page.getByText(RUN_NOT_FOUND, { exact: true })).toBeVisible({
        timeout: 30000,
      });
      await expect(page.getByText(`Run ${ts}`)).toHaveCount(0);

      await page.goto(
        `${baseURL}/en-US/projects/sessions/${projectId}/${sessionId}`
      );
      await expect(
        page.getByText(SESSION_NOT_FOUND, { exact: true })
      ).toBeVisible({ timeout: 30000 });
      await expect(page.getByText(`Session ${ts}`)).toHaveCount(0);
    } finally {
      await context.close();
      await api.deleteUser(user.data.id);
    }
  });
});
