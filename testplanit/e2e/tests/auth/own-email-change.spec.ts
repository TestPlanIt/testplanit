import type { Page } from "@playwright/test";
import { createRawDbClient } from "~/lib/rawDbClient";
import { expect, test } from "../../fixtures";
import { SigninPage } from "../../page-objects/signin.page";
import { uniqueEmail } from "../../utils/unique-email";

const TEST_EMAIL_DOMAIN = process.env.TEST_EMAIL_DOMAIN || "example.com";

/**
 * A person who changes their own e-mail address on their profile keeps the
 * old address until the new one is confirmed: the link sent to the new
 * address works only for that account, signed in.
 */
test.describe("A person changing their own e-mail address", () => {
  test("keeps the old address until the new one is confirmed by the account itself", async ({
    browser,
    api,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL || "http://localhost:3002";
    const stamp = Date.now();
    const email = uniqueEmail("own-change", TEST_EMAIL_DOMAIN);
    const secondEmail = uniqueEmail("own-change-second", TEST_EMAIL_DOMAIN);
    const thirdEmail = uniqueEmail("own-change-third", TEST_EMAIL_DOMAIN);
    const fourthEmail = uniqueEmail("own-change-fourth", TEST_EMAIL_DOMAIN);
    const otherEmail = uniqueEmail("own-change-other", TEST_EMAIL_DOMAIN);
    const password = "SecurePassword123!";

    const db = createRawDbClient();
    let userId = "";
    const stored = () =>
      db.user.findFirstOrThrow({
        where: userId ? { id: userId } : { email },
        select: {
          id: true,
          email: true,
          emailVerified: true,
          emailVerifToken: true,
          pendingEmail: true,
          pendingEmailToken: true,
        },
      });
    const linkFor = (address: string, token: string) =>
      `${baseURL}/en-US/verify-email?token=${encodeURIComponent(
        token
      )}&email=${encodeURIComponent(address)}`;

    const context = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const page = await context.newPage();
    const signedOutContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const signedOutPage = await signedOutContext.newPage();
    const otherContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const otherPage = await otherContext.newPage();

    /** Enters a new address on the profile and returns the token it got. */
    async function requestChange(target: Page, address: string) {
      await target.goto(`${baseURL}/en-US/users/profile/${userId}`);
      await target.getByTestId("profile-edit-button").click();
      const emailInput = target.getByTestId("profile-email-input");
      await expect(emailInput).toBeVisible();
      await emailInput.fill(address);
      const submitButton = target.getByTestId("profile-submit-button");
      await expect(submitButton).toBeEnabled();
      await submitButton.click();
      await expect(target.getByTestId("profile-edit-button")).toBeVisible({
        timeout: 15000,
      });
      const pending = target.getByTestId("profile-pending-email");
      await expect(pending).toBeVisible({ timeout: 15000 });
      await expect(pending).toContainText(address);

      const user = await stored();
      expect(user.pendingEmail).toBe(address);
      expect(user.pendingEmailToken).toMatch(/^[0-9a-f]{64}$/);
      return user.pendingEmailToken!;
    }

    try {
      await test.step("A visitor registers and confirms the address", async () => {
        await page.goto(`${baseURL}/en-US/signup`);
        await page.getByLabel(/^name/i).fill(`Own Change ${stamp}`);
        await page.getByLabel(/^email/i).fill(email);
        await page.getByLabel(/^password$/i).fill(password);
        await page.getByLabel(/confirm.*password/i).fill(password);
        await page.getByRole("button", { name: /sign up/i }).click();
        await page.waitForURL(/\/en-US\/(verify-email|$|\?)/, {
          timeout: 30000,
        });

        const user = await stored();
        userId = user.id;
        if (!user.emailVerified) {
          expect(user.emailVerifToken).toBeTruthy();
          await page.goto(linkFor(email, user.emailVerifToken!));
          await page.waitForURL(/\/en-US\/signin/, { timeout: 30000 });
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

      let token = "";

      await test.step("It enters a new address: the old one stays in force", async () => {
        token = await requestChange(page, secondEmail);

        expect((await stored()).email).toBe(email);
      });

      await test.step("A visitor who is not signed in opens the link: nothing changes", async () => {
        await signedOutPage.goto(linkFor(secondEmail, token));
        await signedOutPage.waitForURL(/\/en-US\/signin/, { timeout: 30000 });
        await expect(
          signedOutPage.getByTestId("signin-confirm-email-notice")
        ).toBeVisible();

        const user = await stored();
        expect(user.email).toBe(email);
        expect(user.pendingEmail).toBe(secondEmail);
      });

      await test.step("The sign-in page says so only when it leads back to such a link", async () => {
        await signedOutPage.goto(
          `${baseURL}/en-US/signin?callbackUrl=${encodeURIComponent("/projects")}`
        );
        await expect(signedOutPage.getByTestId("signin-button")).toBeVisible({
          timeout: 30000,
        });
        await expect(
          signedOutPage.getByTestId("signin-confirm-email-notice")
        ).toHaveCount(0);
      });

      await test.step("The account itself opens the link: the new address replaces the old", async () => {
        await page.goto(linkFor(secondEmail, token));
        await expect(page.getByText("Email verified successfully")).toBeVisible(
          { timeout: 30000 }
        );
        await expect(page.getByText("Failed to verify email")).toHaveCount(0);
        await expect
          .poll(async () => (await stored()).email, { timeout: 30000 })
          .toBe(secondEmail);

        const user = await stored();
        expect(user.pendingEmail).toBeNull();
        expect(user.pendingEmailToken).toBeNull();
      });

      await test.step("The profile shows the new address and nothing waiting", async () => {
        await page.goto(`${baseURL}/en-US/users/profile/${userId}`);
        await expect(page.getByTestId("profile-edit-button")).toBeVisible({
          timeout: 15000,
        });
        await expect(page.getByText(secondEmail).first()).toBeVisible();
        await expect(page.getByTestId("profile-pending-email")).toHaveCount(0);
      });

      await test.step("A link opened signed out is confirmed after signing in", async () => {
        const nextToken = await requestChange(page, thirdEmail);

        await signedOutPage.goto(linkFor(thirdEmail, nextToken));
        await signedOutPage.waitForURL(/\/en-US\/signin/, { timeout: 30000 });
        expect((await stored()).email).toBe(secondEmail);

        const signin = new SigninPage(signedOutPage);
        await signin.fillCredentials(secondEmail, password);
        await signin.submit();

        await expect
          .poll(async () => (await stored()).email, { timeout: 30000 })
          .toBe(thirdEmail);
        expect((await stored()).pendingEmail).toBeNull();
      });

      await test.step("Another account that opens the link is told so: nothing changes", async () => {
        const nextToken = await requestChange(page, fourthEmail);

        await api.createUser({
          name: `Own Change Other ${stamp}`,
          email: otherEmail,
          password,
          access: "USER",
        });
        const signin = new SigninPage(otherPage);
        await otherPage.goto(`${baseURL}/en-US/signin`);
        await signin.fillCredentials(otherEmail, password);
        await signin.submit();
        await otherPage.waitForURL((url) => !/\/signin/.test(url.pathname), {
          timeout: 30000,
        });

        await otherPage.goto(linkFor(fourthEmail, nextToken));
        await expect(
          otherPage.getByTestId("verify-email-other-account")
        ).toBeVisible({ timeout: 30000 });
        await expect(otherPage.getByText("Failed to verify email")).toHaveCount(
          0
        );
        await expect(
          otherPage.getByTestId("verify-email-resend-button")
        ).toHaveCount(0);

        const user = await stored();
        expect(user.email).toBe(thirdEmail);
        expect(user.pendingEmail).toBe(fourthEmail);
      });

      await test.step("Signing out there leads back to the link for the account itself", async () => {
        await otherPage.getByTestId("verify-email-signout-button").click();
        await otherPage.waitForURL(/\/en-US\/signin\?callbackUrl=/, {
          timeout: 30000,
        });
        await expect(
          otherPage.getByTestId("signin-confirm-email-notice")
        ).toBeVisible();

        const signin = new SigninPage(otherPage);
        await signin.fillCredentials(thirdEmail, password);
        await signin.submit();

        await expect
          .poll(async () => (await stored()).email, { timeout: 30000 })
          .toBe(fourthEmail);
        expect((await stored()).pendingEmail).toBeNull();
      });
    } finally {
      await db.user
        .deleteMany({
          where: {
            email: {
              in: [email, secondEmail, thirdEmail, fourthEmail, otherEmail],
            },
          },
        })
        .catch(() => undefined);
      await db.$disconnect();
      await context.close();
      await signedOutContext.close();
      await otherContext.close();
    }
  });
});
