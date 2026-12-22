import { expect, test } from "../../../fixtures";

/**
 * LDAP directory sign-in: an administrator adds a directory on
 * Admin > Authentication, and its button appears on the sign-in page.
 *
 * No directory server runs beside the E2E suite, so the directory here points
 * at a closed port: the settings, the Test Connection report and the sign-in
 * dialog are exercised up to "the directory cannot be reached". Signing in
 * against a real directory is covered by the unit tests of the directory
 * check.
 */
const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const UNREACHABLE = "ldaps://127.0.0.1:1";
const BIND_PASSWORD = "e2e-bind-secret";

test.describe("LDAP directory", () => {
  test("an administrator adds a directory and its button opens the sign-in form", async ({
    page,
    request,
    baseURL,
    browser,
  }) => {
    const name = `E2E Directory ${uid()}`;
    let createdId: string | null = null;

    try {
      await test.step("Add an LDAP directory from the Add Provider menu", async () => {
        await page.goto("/en-US/admin/sso");
        await expect(page.getByTestId("sso-page-title")).toBeVisible({
          timeout: 15000,
        });
        await page.getByTestId("add-provider-button").click();
        await page.getByTestId("add-ldap-provider-button").click();
        await page.waitForURL(/\/admin\/sso\/ldap\/[a-z0-9]+$/, {
          timeout: 15000,
        });
        createdId = new URL(page.url()).pathname.split("/").pop() ?? null;
        expect(createdId).toBeTruthy();
        await expect(page.getByTestId("ldap-config-title")).toBeVisible({
          timeout: 15000,
        });
      });

      await test.step("It starts with the usual attributes and creates no accounts", async () => {
        await expect(page.getByTestId("ldap-name")).not.toHaveValue("");
        await expect(page.getByTestId("ldap-login-attribute")).toHaveValue(
          "uid"
        );
        await expect(page.getByTestId("ldap-email-attribute")).toHaveValue(
          "mail"
        );
        await expect(page.getByTestId("ldap-auto-provision")).toHaveAttribute(
          "aria-checked",
          "false"
        );
        await expect(page.getByTestId("ldap-default-access")).toBeDisabled();
      });

      await test.step("An unencrypted server is refused by Test Connection", async () => {
        await page.getByTestId("ldap-url").fill("ldap://127.0.0.1:1");
        await page.getByTestId("ldap-search-base").fill("dc=example,dc=com");
        await expect(page.getByTestId("ldap-starttls")).toBeVisible();
        await page.getByTestId("ldap-test-button").click();
        await expect(page.getByTestId("ldap-test-failure")).toContainText(
          "StartTLS",
          { timeout: 20000 }
        );
      });

      await test.step("A server that does not answer is reported as unreachable", async () => {
        await page.getByTestId("ldap-url").fill(UNREACHABLE);
        await expect(page.getByTestId("ldap-starttls")).toHaveCount(0);
        await page.getByTestId("ldap-test-button").click();
        await expect(page.getByTestId("ldap-test-failure")).toContainText(
          "could not be reached",
          { timeout: 20000 }
        );
      });

      await test.step("Save the settings", async () => {
        await page.getByTestId("ldap-name").fill(name);
        await page
          .getByTestId("ldap-bind-dn")
          .fill("cn=search,dc=example,dc=com");
        await page.getByTestId("ldap-bind-password").fill(BIND_PASSWORD);
        await page.getByTestId("ldap-save-button").click();
        await page.waitForURL(/\/admin\/sso$/, { timeout: 15000 });
        const row = page.locator("tr").filter({ hasText: name });
        await expect(row).toHaveCount(1, { timeout: 15000 });
        await expect(row).toContainText("LDAP");
        await expect(row).toContainText("Configured");
      });

      await test.step("The bind password is stored but never sent back", async () => {
        const summary = await request.get(
          `${baseURL}/api/admin/sso/config-summary`
        );
        expect(summary.ok()).toBeTruthy();
        const text = await summary.text();
        const stored = JSON.parse(text).providers[createdId!].ldap;
        expect(stored).toMatchObject({
          url: UNREACHABLE,
          bindDn: "cn=search,dc=example,dc=com",
          hasBindPassword: true,
          searchBase: "dc=example,dc=com",
          autoProvisionUsers: false,
        });
        expect(text).not.toContain(BIND_PASSWORD);

        const provider = await request.get(
          `${baseURL}/api/model/ssoProvider/findUnique`,
          { params: { q: JSON.stringify({ where: { id: createdId } }) } }
        );
        const providerText = await provider.text();
        expect(JSON.parse(providerText).data).toMatchObject({
          type: "LDAP",
          enabled: false,
        });
        expect(providerText).not.toContain(BIND_PASSWORD);
      });

      await test.step("Reopening shows the settings and a blank password", async () => {
        await page
          .locator("tr")
          .filter({ hasText: name })
          .getByRole("button", { name: /configure/i })
          .click();
        await expect(page.getByTestId("ldap-url")).toHaveValue(UNREACHABLE, {
          timeout: 15000,
        });
        await expect(page.getByTestId("ldap-bind-password")).toHaveValue("");
        await page.goto("/en-US/admin/sso");
      });

      await test.step("Switch the directory on", async () => {
        const toggle = page.getByTestId(`sign-in-provider-switch-${createdId}`);
        await expect(toggle).toBeVisible({ timeout: 15000 });
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-checked", "true", {
          timeout: 10000,
        });
      });

      await test.step("The sign-in page offers the directory and explains a failure", async () => {
        const visitorContext = await browser.newContext({
          storageState: undefined,
        });
        try {
          const visitor = await visitorContext.newPage();
          await visitor.goto(`${baseURL}/en-US/signin`);
          await visitor
            .getByRole("button", { name: `Sign in with ${name}` })
            .click({ timeout: 20000 });
          const dialog = visitor.getByTestId("ldap-signin-dialog");
          await expect(dialog).toBeVisible();
          await expect(
            visitor.getByTestId("ldap-signin-submit")
          ).toBeDisabled();

          await visitor.getByTestId("ldap-username-input").fill("alice");
          await visitor.getByTestId("ldap-password-input").fill("typed-secret");
          await visitor.getByTestId("ldap-signin-submit").click();
          await expect(visitor.getByTestId("ldap-signin-error")).toContainText(
            "cannot be reached",
            { timeout: 20000 }
          );
          // The typed password does not stay in the form, and nobody is signed in.
          await expect(visitor.getByTestId("ldap-password-input")).toHaveValue(
            ""
          );
          const session = await visitor.request.get(
            `${baseURL}/api/auth/session`
          );
          expect((await session.json())?.user).toBeUndefined();
        } finally {
          await visitorContext.close();
        }
      });
    } finally {
      if (createdId) {
        await request
          .delete(`${baseURL}/api/model/ssoProvider/delete`, {
            params: { q: JSON.stringify({ where: { id: createdId } }) },
          })
          .catch(() => {});
      }
    }
  });
});
