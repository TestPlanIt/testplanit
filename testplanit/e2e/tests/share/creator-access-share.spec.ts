import type { BrowserContext } from "@playwright/test";
import { expect, stubLiveStreams, test } from "../../fixtures";
import {
  sameOriginRequestHeaders,
  signInSecondaryContext,
} from "../../utils/secondary-context-login";
import { uniqueEmail } from "../../utils/unique-email";

/**
 * A live report link shows its report only while the account that created it
 * can open the project. After that it reads like a revoked link, the share
 * list marks it, and it works again once the account is back.
 */
test.describe("Share link and its creator's access", () => {
  test("a live report link follows its creator's access to the project", async ({
    api,
    browser,
    page,
    request,
    baseURL,
  }) => {
    const stamp = Date.now();
    const caseName = `Creator Access Case ${stamp}`;
    const shareKey = `creatoraccess${stamp}${"0".repeat(40)}`.slice(0, 40);
    const projectId = await api.createProject(`Creator Access ${stamp}`);
    const rootFolderId = await api.getRootFolderId(projectId);
    await api.createTestCase(projectId, rootFolderId, caseName);

    const email = uniqueEmail("share-creator");
    const creatorId = (
      await api.createUser({
        name: "Share Creator",
        email,
        password: "password123",
        access: "USER",
      })
    ).data.id;

    const setCreatorAccess = async (
      accessType: "GLOBAL_ROLE" | "NO_ACCESS"
    ) => {
      const response = await request.patch(
        `${baseURL}/api/model/userProjectPermission/updateMany`,
        {
          data: {
            where: { userId: creatorId, projectId },
            data: { accessType },
          },
        }
      );
      expect(response.status()).toBe(200);
    };

    let creatorContext: BrowserContext | undefined;
    let visitorContext: BrowserContext | undefined;
    let shareId = "";

    try {
      await api.giveUserProjectAccess({
        userId: creatorId,
        projectId,
        accessType: "GLOBAL_ROLE",
      });
      creatorContext = await signInSecondaryContext(
        browser,
        baseURL!,
        email,
        "password123"
      );
      visitorContext = await browser.newContext({
        storageState: { cookies: [], origins: [] },
      });
      const visitorPage = await visitorContext.newPage();
      await stubLiveStreams(visitorPage);

      await test.step("The creator shares a live report", async () => {
        const response = await creatorContext!.request.post(
          `${baseURL}/api/model/shareLink/create`,
          {
            headers: sameOriginRequestHeaders(),
            data: {
              data: {
                shareKey,
                entityType: "REPORT",
                entityConfig: {
                  reportType: "repository-stats",
                  dimensions: ["testCase"],
                  metrics: ["testCaseCount"],
                },
                projectId,
                createdById: creatorId,
                mode: "PUBLIC",
                title: `Creator Access Report ${stamp}`,
              },
            },
          }
        );
        expect(response.status()).toBe(201);
        shareId = (await response.json()).data.id;
        api.trackShareLink(shareId);
      });

      const shareRow = page.getByTestId(`share-row-${shareId}`);
      const openShareList = async () => {
        await page.goto(`/en-US/projects/settings/${projectId}/shares`);
        await expect(shareRow).toBeVisible({ timeout: 30000 });
      };

      await test.step("A visitor sees the report, and the list says Active", async () => {
        await visitorPage.goto(`/share/${shareKey}`);
        await expect(
          visitorPage.getByTestId("shared-report-viewer")
        ).toBeVisible({ timeout: 30000 });
        await expect(visitorPage.getByText(caseName).first()).toBeVisible({
          timeout: 30000,
        });

        await openShareList();
        await expect(shareRow.getByText("Active", { exact: true })).toBeVisible(
          {
            timeout: 15000,
          }
        );
      });

      await test.step("Once the creator cannot open the project, the link is no longer available", async () => {
        await setCreatorAccess("NO_ACCESS");

        const metadata = await visitorContext!.request.get(
          `${baseURL}/api/share/${shareKey}`
        );
        expect(metadata.status()).toBe(403);
        expect((await metadata.json()).unavailable).toBe(true);

        await visitorPage.goto(`/share/${shareKey}`);
        await expect(
          visitorPage.getByText("This shared link is no longer available.")
        ).toBeVisible({ timeout: 30000 });
        await expect(
          visitorPage.getByTestId("shared-report-viewer")
        ).toHaveCount(0);
        await expect(visitorPage.getByText(caseName)).toHaveCount(0);

        await openShareList();
        await expect(
          shareRow.getByText("Unavailable", { exact: true })
        ).toBeVisible({ timeout: 15000 });
        await expect(shareRow.getByText("Active", { exact: true })).toHaveCount(
          0
        );
      });

      await test.step("Once the creator can open the project again, the link works again", async () => {
        await setCreatorAccess("GLOBAL_ROLE");

        await visitorPage.goto(`/share/${shareKey}`);
        await expect(
          visitorPage.getByTestId("shared-report-viewer")
        ).toBeVisible({ timeout: 30000 });
        await expect(visitorPage.getByText(caseName).first()).toBeVisible({
          timeout: 30000,
        });
      });
    } finally {
      await visitorContext?.close();
      await creatorContext?.close();
      await api.deleteUser(creatorId);
    }
  });
});
