import { expect, test } from "../../fixtures";
import { SigninPage } from "../../page-objects/signin.page";
import {
  sameOriginRequestHeaders,
  signInSecondaryContext,
} from "../../utils/secondary-context-login";

/**
 * Sign-in and Sign-out E2E Tests
 *
 * Tests for credential-based authentication:
 * - Valid credentials redirect to home
 * - Invalid credentials show error and stay on signin
 * - Non-existent email shows error
 * - Deactivated user cannot sign in
 * - Deleted user cannot sign in, and deleting or purging a signed-in user ends
 *   their session
 * - Sign-out clears session and redirects to signin
 * - Session persists across page refresh
 *
 * NOTE ON RATE LIMITING: The NextAuth credentials provider in this codebase
 * does NOT have rate limiting applied. Rate limiting only applies to SAML routes,
 * programmatic API requests via proxy.ts, and 2FA verify routes. Therefore, no
 * rate-limit test is included here — there is no behavior to trigger or assert.
 */

test.describe("Sign In and Sign Out", () => {
  // Unauthenticated tests: override storageState to empty so we start logged out
  test.describe("Unauthenticated sign-in flows", () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("Sign-in with valid credentials redirects to home", async ({
      page,
      api,
    }) => {
      const timestamp = Date.now();
      const testEmail = `signin-valid-${timestamp}@example.com`;
      const testPassword = "TestPassword123!";
      const signinPage = new SigninPage(page);

      let userId: string | undefined;
      await test.step("Create an active user", async () => {
        const userResult = await api.createUser({
          name: "SignIn Valid Test",
          email: testEmail,
          password: testPassword,
          access: "USER",
        });
        userId = userResult.data.id;
      });

      try {
        await test.step("Sign in with valid credentials", async () => {
          await signinPage.goto();
          await signinPage.fillCredentials(testEmail, testPassword);
          await signinPage.submit();
        });

        await test.step("Verify redirect away from the sign-in page", async () => {
          await page.waitForURL(
            /\/en-US\/?$|\/en-US\/projects|\/en-US\/verify-email/,
            {
              timeout: 30000,
            }
          );
          expect(page.url()).not.toContain("/signin");
        });
      } finally {
        if (userId) await api.deleteUser(userId);
      }
    });

    test("Sign-in with invalid password shows error and stays on signin page", async ({
      page,
      api,
    }) => {
      const timestamp = Date.now();
      const testEmail = `signin-invalid-pw-${timestamp}@example.com`;
      const signinPage = new SigninPage(page);

      let userId: string | undefined;
      await test.step("Create a user with a known password", async () => {
        const userResult = await api.createUser({
          name: "SignIn Invalid PW Test",
          email: testEmail,
          password: "CorrectPassword123!",
          access: "USER",
        });
        userId = userResult.data.id;
      });

      try {
        await test.step("Attempt sign-in with the wrong password", async () => {
          await signinPage.goto();
          await signinPage.fillCredentials(testEmail, "WrongPassword999!");
          await signinPage.submit();
        });

        await test.step("Verify an error shows and we stay on the sign-in page", async () => {
          await signinPage.verifyErrorMessage();
          expect(page.url()).toContain("/signin");
        });
      } finally {
        if (userId) await api.deleteUser(userId);
      }
    });

    test("Sign-in with non-existent email shows error and stays on signin page", async ({
      page,
    }) => {
      const signinPage = new SigninPage(page);

      await test.step("Attempt sign-in with a non-existent email", async () => {
        await signinPage.goto();
        await signinPage.fillCredentials(
          `nonexistent-${Date.now()}@example.com`,
          "AnyPassword123!"
        );
        await signinPage.submit();
      });

      await test.step("Verify an error shows and we stay on the sign-in page", async () => {
        await signinPage.verifyErrorMessage();
        expect(page.url()).toContain("/signin");
      });
    });

    test("Session persists across page refresh", async ({ page, api }) => {
      const timestamp = Date.now();
      const testEmail = `signin-persist-${timestamp}@example.com`;
      const testPassword = "TestPassword123!";
      const signinPage = new SigninPage(page);

      let userId: string | undefined;
      await test.step("Create an active user", async () => {
        const userResult = await api.createUser({
          name: "SignIn Persist Test",
          email: testEmail,
          password: testPassword,
          access: "USER",
        });
        userId = userResult.data.id;
      });

      try {
        await test.step("Sign in with valid credentials", async () => {
          await signinPage.goto();
          await signinPage.fillCredentials(testEmail, testPassword);
          await signinPage.submit();
        });

        await test.step("Verify we land on an authenticated page", async () => {
          await page.waitForURL(
            /\/en-US\/?$|\/en-US\/verify-email|\/en-US\/projects/,
            { timeout: 30000 }
          );
          expect(page.url()).not.toContain("/signin");
        });

        await test.step("Reload and verify the session persists", async () => {
          await page.reload();
          await page.waitForLoadState("networkidle");
          expect(page.url()).not.toContain("/signin");
        });
      } finally {
        if (userId) await api.deleteUser(userId);
      }
    });
  });

  // Deactivated user test: uses admin storageState for api.updateUser, but clears
  // page cookies before attempting to sign in, so the browser is unauthenticated.
  test.describe("Deactivated user access", () => {
    test("Deactivated user cannot sign in", async ({ page, api }) => {
      const timestamp = Date.now();
      const testEmail = `signin-inactive-${timestamp}@example.com`;
      const testPassword = "TestPassword123!";
      const signinPage = new SigninPage(page);

      let userId: string | undefined;
      await test.step("Create an active user", async () => {
        const userResult = await api.createUser({
          name: "SignIn Inactive Test",
          email: testEmail,
          password: testPassword,
          access: "USER",
        });
        userId = userResult.data.id;
      });

      try {
        await test.step("Deactivate the user", async () => {
          // Requires an admin session in the request fixture.
          await api.updateUser({ userId: userId!, data: { isActive: false } });
        });

        await test.step("Sign in as the deactivated user from a clean session", async () => {
          // Clear browser cookies so we sign in as an unauthenticated user.
          await page.context().clearCookies();
          await signinPage.goto();
          await signinPage.fillCredentials(testEmail, testPassword);
          await signinPage.submit();
        });

        await test.step("Verify sign-in is denied", async () => {
          // Deactivated users are denied by the NextAuth authorize callback;
          // wait for the page to settle before inspecting the outcome.
          await page.waitForTimeout(3000);
          const currentUrl = page.url();

          // Either an error is shown on signin, or we were redirected with an error param.
          const hasError =
            currentUrl.includes("/signin") || currentUrl.includes("error=");
          expect(hasError).toBe(true);

          // If still on signin without error= in the URL, the error message should be shown.
          if (
            currentUrl.includes("/signin") &&
            !currentUrl.includes("error=")
          ) {
            await signinPage.verifyErrorMessage();
          }
        });
      } finally {
        if (userId) await api.deleteUser(userId);
      }
    });
  });

  // Deleted user tests: the admin storageState drives the API, and the user
  // signs in from a clean browser context of their own.
  test.describe("Deleted user access", () => {
    const testPassword = "TestPassword123!";

    test("Deleted user cannot sign in", async ({ page, api, baseURL }) => {
      const testEmail = `signin-deleted-${Date.now()}@example.com`;
      const signinPage = new SigninPage(page);

      const created = await api.createUser({
        name: "SignIn Deleted Test",
        email: testEmail,
        password: testPassword,
        access: "USER",
      });

      await test.step("Delete the user", async () => {
        // Requires an admin session in the request fixture.
        await api.updateUser({
          userId: created.data.id,
          data: { isDeleted: true },
        });
      });

      await test.step("Sign in as the deleted user from a clean session", async () => {
        await page.context().clearCookies();
        await signinPage.goto();
        await signinPage.fillCredentials(testEmail, testPassword);
        await signinPage.submit();
      });

      await test.step("Verify sign-in is denied", async () => {
        // The form's own message, which only appears once the credentials
        // round trip has come back refused. `signinPage.errorMessage` also
        // matches the required-field asterisks that are always on the form.
        await expect(
          page.getByText("Invalid username or password")
        ).toBeVisible({ timeout: 15000 });
        expect(page.url()).toContain("/signin");

        const session = await page
          .context()
          .request.get(`${baseURL}/api/auth/session`);
        expect(await session.json()).toEqual({});
      });
    });

    test("Deleting a signed-in user ends their session", async ({
      api,
      browser,
      baseURL,
    }) => {
      const testEmail = `signin-deleted-live-${Date.now()}@example.com`;
      const created = await api.createUser({
        name: "SignIn Deleted Live Test",
        email: testEmail,
        password: testPassword,
        access: "USER",
      });

      const context = await signInSecondaryContext(
        browser,
        baseURL!,
        testEmail,
        testPassword
      );
      try {
        await test.step("The session works before the delete", async () => {
          const session = await context.request.get(
            `${baseURL}/api/auth/session`,
            { headers: sameOriginRequestHeaders() }
          );
          expect((await session.json()).user?.id).toBe(created.data.id);
        });

        await test.step("Delete the user", async () => {
          await api.updateUser({
            userId: created.data.id,
            data: { isDeleted: true },
          });
        });

        await test.step("The session is over", async () => {
          const session = await context.request.get(
            `${baseURL}/api/auth/session`,
            { headers: sameOriginRequestHeaders() }
          );
          expect(await session.json()).toEqual({});
        });

        await test.step("The user's next page load lands on sign-in", async () => {
          const userPage = await context.newPage();
          await userPage.goto(`${baseURL}/en-US/projects`);
          await userPage.waitForURL(/\/signin\?error=SessionEnded/, {
            timeout: 15000,
          });
          await expect(userPage.getByTestId("email-input")).toBeVisible({
            timeout: 30000,
          });
        });
      } finally {
        await context.close();
      }
    });

    test("A purged user's browser returns to sign-in instead of a broken session", async ({
      api,
      browser,
      request,
      baseURL,
    }) => {
      const testEmail = `signin-purged-${Date.now()}@example.com`;
      const created = await api.createUser({
        name: "SignIn Purged Test",
        email: testEmail,
        password: testPassword,
        access: "USER",
      });

      const context = await signInSecondaryContext(
        browser,
        baseURL!,
        testEmail,
        testPassword
      );
      try {
        await test.step("Delete the user, then purge them from the Trash", async () => {
          await api.updateUser({
            userId: created.data.id,
            data: { isDeleted: true },
          });
          const purge = await request.delete(
            `${baseURL}/api/admin/trash/User/${created.data.id}`
          );
          expect(purge.ok()).toBe(true);
        });

        await test.step("The session is over", async () => {
          const session = await context.request.get(
            `${baseURL}/api/auth/session`,
            { headers: sameOriginRequestHeaders() }
          );
          expect(await session.json()).toEqual({});
        });

        await test.step("The user's next page load lands on sign-in and stays there", async () => {
          const userPage = await context.newPage();
          await userPage.goto(`${baseURL}/en-US/projects`);
          await userPage.waitForURL(/\/signin\?error=SessionEnded/, {
            timeout: 15000,
          });
          await expect(userPage.getByTestId("email-input")).toBeVisible({
            timeout: 30000,
          });
          await userPage.waitForLoadState("networkidle");
          expect(userPage.url()).toContain("/signin");
          expect(userPage.url()).not.toContain("/verify-email");
        });
      } finally {
        await context.close();
      }
    });
  });

  // Authenticated tests: use the default admin storage state
  test.describe("Authenticated sign-out flow", () => {
    test("Sign-out clears session and redirects to signin", async ({
      page,
    }) => {
      await test.step("Open an authenticated page and confirm we're signed in", async () => {
        await page.goto("/en-US/projects");
        await page.waitForLoadState("networkidle");
        expect(page.url()).not.toContain("/signin");
        expect(page.url()).toContain("/projects");
      });

      await test.step("Open the user menu", async () => {
        const userMenu = page
          .locator(
            'button[aria-label*="User menu" i], [data-testid="user-menu"], [data-testid="user-avatar"], button:has([data-testid="avatar"])'
          )
          .first();
        await expect(userMenu).toBeVisible({ timeout: 10000 });
        await userMenu.click();
      });

      await test.step("Click sign out", async () => {
        const signOutButton = page
          .locator(
            '[role="menuitem"]:has-text("Sign out"), [role="menuitem"]:has-text("Sign Out"), [role="menuitem"]:has-text("Logout"), [role="menuitem"]:has-text("Log out")'
          )
          .first();
        await expect(signOutButton).toBeVisible({ timeout: 5000 });
        await signOutButton.click();
      });

      await test.step("Verify redirect to the sign-in page", async () => {
        await page.waitForURL(/\/signin/, { timeout: 15000 });
        expect(page.url()).toContain("/signin");
      });

      await test.step("Verify protected pages now redirect to sign-in", async () => {
        await page.goto("/en-US/projects");
        await page.waitForURL(/\/signin/, { timeout: 10000 });
        expect(page.url()).toContain("/signin");
      });
    });
  });
});
