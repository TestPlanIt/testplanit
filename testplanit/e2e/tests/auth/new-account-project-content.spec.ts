import { createRawDbClient } from "~/lib/rawDbClient";
import { expect, test } from "../../fixtures";
import { SigninPage } from "../../page-objects/signin.page";
import { uniqueEmail } from "../../utils/unique-email";

const TEST_EMAIL_DOMAIN = process.env.TEST_EMAIL_DOMAIN || "example.com";

/**
 * A person who registers through the sign-up page gets an account with no
 * access to any project. Signed in with that account, the API must hand out
 * nothing of a project: not through the model API and not through the
 * dedicated routes.
 */
test.describe("A newly registered account and project content", () => {
  test("reads no project content through the API", async ({
    api,
    browser,
    page: adminPage,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL || "http://localhost:3002";
    const stamp = Date.now();
    const projectName = `New Account Project ${stamp}`;
    const caseName = `New Account Case ${stamp}`;
    const runName = `New Account Run ${stamp}`;
    const stepText = `new-account-step-${stamp}`;
    const email = uniqueEmail("new-account", TEST_EMAIL_DOMAIN);
    const password = "SecurePassword123!";

    let projectId = 0;
    let caseId = 0;
    let runId = 0;

    await test.step("An administrator creates a project with a case and a run", async () => {
      projectId = await api.createProject(projectName);
      const folderId = await api.getRootFolderId(projectId);
      caseId = await api.createTestCase(projectId, folderId, caseName);
      await api.addStepsToTestCase(caseId, [
        {
          step: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: stepText }],
              },
            ],
          },
          expectedResult: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: stepText }],
              },
            ],
          },
          order: 0,
        },
      ]);
      runId = await api.createTestRun(projectId, runName);
      await api.addTestCaseToTestRun(runId, caseId);
    });

    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const page = await context.newPage();

    try {
      await test.step("A visitor registers through the sign-up page", async () => {
        await page.goto(`${baseURL}/en-US/signup`);
        await page.getByLabel(/^name/i).fill(`New Account ${stamp}`);
        await page.getByLabel(/^email/i).fill(email);
        await page.getByLabel(/^password$/i).fill(password);
        await page.getByLabel(/confirm.*password/i).fill(password);
        await page.getByRole("button", { name: /sign up/i }).click();
        await page.waitForURL(/\/en-US\/(verify-email|$|\?)/, {
          timeout: 30000,
        });
      });

      await test.step("The account has no access level and confirms its address", async () => {
        const db = createRawDbClient();
        try {
          const user = await db.user.findFirstOrThrow({
            where: { email, isDeleted: false },
            select: {
              access: true,
              emailVerified: true,
              emailVerifToken: true,
            },
          });
          expect(user.access).toBe("NONE");
          if (!user.emailVerified) {
            expect(user.emailVerifToken).toBeTruthy();
            await page.goto(
              `${baseURL}/en-US/verify-email?token=${encodeURIComponent(
                user.emailVerifToken!
              )}&email=${encodeURIComponent(email)}`
            );
            await page.waitForURL(/\/en-US\/signin/, { timeout: 30000 });
          }
        } finally {
          await db.$disconnect();
        }
      });

      await test.step("The account signs in", async () => {
        if (/\/signin/.test(page.url())) {
          const signin = new SigninPage(page);
          await signin.fillCredentials(email, password);
          await signin.submit();
          await page.waitForURL((url) => !/\/signin/.test(url.pathname), {
            timeout: 30000,
          });
        }
        const session = await context.request.get(
          `${baseURL}/api/auth/session`
        );
        expect((await session.json())?.user?.email).toBe(email);
      });

      // The calls are made by the page itself, as the app's own screens make
      // them: a request from outside a browser is refused earlier for every
      // account without API access, whatever it asks for.
      type Call = { method: "GET" | "POST"; path: string; body?: unknown };
      const fetchInPage = (target: typeof page, call: Call) =>
        target.evaluate(async ({ method, path, body }) => {
          const response = await fetch(path, {
            method,
            headers: body ? { "Content-Type": "application/json" } : undefined,
            body: body ? JSON.stringify(body) : undefined,
          });
          return { status: response.status, text: await response.text() };
        }, call);
      const markers = [projectName, caseName, runName, stepText];

      const caseQuery = encodeURIComponent(
        JSON.stringify({ where: { projectId }, include: { steps: true } })
      );
      const calls: Array<[string, Call, { mayAnswer?: boolean }]> = [
        [
          "model API, cases",
          {
            method: "GET",
            path: `/api/model/repositoryCases/findMany?q=${caseQuery}`,
          },
          { mayAnswer: true },
        ],
        [
          "cases of a project",
          {
            method: "POST",
            path: "/api/repository-cases/by-project",
            body: { projectId },
          },
          {},
        ],
        [
          "cases by id",
          {
            method: "POST",
            path: `/api/projects/${projectId}/cases/fetch-many`,
            body: { caseIds: [caseId] },
          },
          {},
        ],
        [
          "summary of a run",
          {
            method: "GET",
            path: `/api/test-runs/${runId}/summary?includeCaseDetails=true`,
          },
          {},
        ],
        [
          "changed parameters of a run's cases",
          {
            method: "GET",
            path: `/api/test-runs/${runId}/outdated-iterations`,
          },
          {},
        ],
        [
          "report drill-down without a project",
          {
            method: "POST",
            path: "/api/report-builder/drill-down",
            body: {
              context: {
                reportType: "repository-stats",
                metricId: "testCaseCount",
                dimensions: {},
              },
              limit: 10000,
            },
          },
          {},
        ],
      ];
      for (const report of [
        "test-case-health",
        "execution-log",
        "issue-test-coverage",
      ]) {
        for (const badId of ["abc", "0", []]) {
          calls.push([
            `${report} report, project ${JSON.stringify(badId)}`,
            {
              method: "POST",
              path: `/api/report-builder/${report}`,
              body: { projectId: badId, pageSize: 100 },
            },
            {},
          ]);
        }
      }

      await test.step("An administrator gets the project's content the same way", async () => {
        await adminPage.goto(`${baseURL}/en-US`);
        for (const label of ["cases of a project", "summary of a run"]) {
          const call = calls.find(([name]) => name === label)![1];
          const answer = await fetchInPage(adminPage, call);
          expect(answer.status, label).toBe(200);
          expect(answer.text, label).toContain(caseName);
        }
      });

      await test.step("The API hands the new account nothing of the project", async () => {
        const leaks: string[] = [];
        for (const [label, call, options] of calls) {
          const answer = await fetchInPage(page, call);
          const shows = markers.filter((marker) =>
            answer.text.includes(marker)
          );
          if (shows.length > 0) {
            leaks.push(`${label}: returned ${shows.join(", ")}`);
          } else if (!options.mayAnswer && answer.status === 200) {
            leaks.push(`${label}: answered 200`);
          }
        }
        expect(leaks).toEqual([]);
      });

      await test.step("Stored files are closed to the new account", async () => {
        const closed: Call[] = [
          { method: "GET", path: "/api/storage/uploads/attachments/any.png" },
          {
            method: "GET",
            path: "/api/storage/uploads/document-images/any.png",
          },
          { method: "GET", path: "/api/storage/uploads/avatars/other_1.png" },
          {
            method: "GET",
            path: "/api/get-attachment-url?contentType=image%2Fpng",
          },
          {
            method: "GET",
            path: "/api/get-docimage-url?contentType=image%2Fpng",
          },
          {
            method: "GET",
            path: "/api/get-project-icon-url?contentType=image%2Fpng",
          },
          {
            method: "GET",
            path: "/api/get-avatar-url?contentType=image%2Fpng",
          },
        ];
        for (const call of closed) {
          expect((await fetchInPage(page, call)).status, call.path).toBe(403);
        }

        for (const call of [closed[3], closed[6]]) {
          expect(
            (await fetchInPage(adminPage, call)).status,
            call.path
          ).not.toBe(403);
        }
      });
    } finally {
      await context.close();
    }
  });
});
