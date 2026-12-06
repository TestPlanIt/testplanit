import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "../../fixtures";
import {
  isMailpitReachable,
  messagesTo,
  waitForMessageTo,
} from "../../utils/mailpit";
import { uniqueEmail } from "../../utils/unique-email";

/**
 * Registration through Magic Link: an address with no account asks for a
 * sign-in email on the sign-in page, and the account is created when the
 * emailed link is opened or the emailed code is entered.
 *
 * The emails are read from Mailpit (docker-compose.e2e.yml); the spec skips
 * when it is not running. Runs with the instance-settings specs because the
 * switch changes the sign-in page for everyone.
 */

const TEST_EMAIL_DOMAIN = process.env.TEST_EMAIL_DOMAIN || "example.com";
const DEFAULT_SETTINGS_ID = "default";

type Settings = {
  id: string;
  allowOpenRegistration: boolean;
  allowMagicLinkRegistration: boolean;
  restrictEmailDomains: boolean;
  defaultAccess: string;
};

async function readSettings(
  request: APIRequestContext,
  baseURL: string
): Promise<Settings | null> {
  const res = await request.get(
    `${baseURL}/api/model/registrationSettings/findFirst`,
    {
      params: {
        q: JSON.stringify({
          select: {
            id: true,
            allowOpenRegistration: true,
            allowMagicLinkRegistration: true,
            restrictEmailDomains: true,
            defaultAccess: true,
          },
        }),
      },
    }
  );
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json())?.data ?? null;
}

async function writeSettings(
  request: APIRequestContext,
  baseURL: string,
  id: string,
  values: Omit<Settings, "id">
): Promise<void> {
  const res = await request.post(
    `${baseURL}/api/model/registrationSettings/upsert`,
    {
      data: {
        where: { id },
        create: { id: DEFAULT_SETTINGS_ID, ...values },
        update: values,
      },
    }
  );
  expect(res.ok(), await res.text()).toBeTruthy();
}

/** Id of a Magic Link provider this call created, or null if one existed. */
async function ensureMagicLinkProvider(
  request: APIRequestContext,
  baseURL: string
): Promise<string | null> {
  const found = await request.get(
    `${baseURL}/api/model/ssoProvider/findFirst`,
    {
      params: {
        q: JSON.stringify({
          where: { type: "MAGIC_LINK" },
          select: { id: true, enabled: true },
        }),
      },
    }
  );
  const existing = (await found.json())?.data;
  if (existing?.enabled) return null;
  if (existing) {
    const enabled = await request.patch(
      `${baseURL}/api/model/ssoProvider/update`,
      { data: { where: { id: existing.id }, data: { enabled: true } } }
    );
    expect(enabled.ok(), await enabled.text()).toBeTruthy();
    return null;
  }
  const created = await request.post(
    `${baseURL}/api/model/ssoProvider/create`,
    {
      data: {
        data: {
          name: "Magic Link",
          type: "MAGIC_LINK",
          enabled: true,
          config: {},
        },
      },
    }
  );
  expect(created.ok(), await created.text()).toBeTruthy();
  return (await created.json())?.data?.id ?? null;
}

async function findUser(
  request: APIRequestContext,
  baseURL: string,
  email: string
) {
  const res = await request.get(`${baseURL}/api/model/user/findFirst`, {
    params: {
      q: JSON.stringify({
        where: { email },
        select: {
          id: true,
          name: true,
          authMethod: true,
          emailVerified: true,
          access: true,
        },
      }),
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  return (await res.json())?.data ?? null;
}

/**
 * A signed-out browser with its own source address, so the hourly limit per
 * IP address never carries over from an earlier test or run.
 */
async function becomeNewVisitor(page: Page): Promise<void> {
  const octet = () => 1 + Math.floor(Math.random() * 254);
  await page.context().clearCookies();
  await page.context().setExtraHTTPHeaders({
    "x-forwarded-for": `10.${octet()}.${octet()}.${octet()}`,
  });
}

/** Asks for the sign-in email from the sign-in page's Magic Link dialog. */
async function requestSignInEmail(
  page: Page,
  baseURL: string,
  email: string
): Promise<void> {
  await page.goto(`${baseURL}/en-US/signin`);
  await page.getByRole("button", { name: "Continue with email" }).click();
  await page.getByTestId("passwordless-email-input").fill(email);
  await page.getByTestId("passwordless-submit-button").click();
  await expect(page.getByTestId("passwordless-sent")).toBeVisible();
}

function linkIn(text: string): string {
  const link = text.match(
    /https?:\/\/\S*\/api\/auth\/passwordless\/callback\S*/
  );
  if (!link) throw new Error("No sign-in link in the email");
  return link[0];
}

function codeIn(text: string): string {
  const code = text.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/);
  if (!code) throw new Error("No sign-in code in the email");
  return code[0].replace("-", "");
}

test.describe.configure({ mode: "serial" });

test.describe("Registration through Magic Link", () => {
  let before: Settings | null = null;
  let createdProviderId: string | null = null;

  test.beforeAll(async ({ request, baseURL }) => {
    test.skip(
      !(await isMailpitReachable()),
      "Mailpit is not running; start it with docker-compose.e2e.yml"
    );
    before = await readSettings(request, baseURL!);
    await writeSettings(request, baseURL!, before?.id ?? DEFAULT_SETTINGS_ID, {
      allowOpenRegistration: true,
      allowMagicLinkRegistration: true,
      restrictEmailDomains: false,
      defaultAccess: "USER",
    });
    createdProviderId = await ensureMagicLinkProvider(request, baseURL!);
  });

  test.afterAll(async ({ request, baseURL }) => {
    if (before) {
      const { id, ...values } = before;
      await writeSettings(request, baseURL!, id, values);
    }
    if (createdProviderId) {
      await request.delete(`${baseURL}/api/model/ssoProvider/delete`, {
        params: {
          q: JSON.stringify({ where: { id: createdProviderId } }),
        },
      });
    }
  });

  test("a new address registers by opening the emailed link", async ({
    page,
    request,
    baseURL,
  }) => {
    const email = uniqueEmail("magic-reg-link", TEST_EMAIL_DOMAIN);
    await becomeNewVisitor(page);

    await test.step("Ask for the sign-in email", async () => {
      await requestSignInEmail(page, baseURL!, email);
    });

    const message = await test.step("Read the email", async () => {
      const caught = await waitForMessageTo(email);
      expect(caught.text).toContain("no account has been created");
      return caught;
    });

    await test.step("No account exists before the link is opened", async () => {
      expect(await findUser(request, baseURL!, email)).toBeNull();
    });

    await test.step("Open the link in the browser that asked", async () => {
      await page.goto(linkIn(message.text));
      await page.waitForURL(
        (url) =>
          !url.pathname.includes("/signin") &&
          !url.pathname.includes("/passwordless"),
        { timeout: 30_000 }
      );
    });

    await test.step("The account now exists, verified, with the default access", async () => {
      const user = await findUser(request, baseURL!, email);
      expect(user).toMatchObject({
        name: email.split("@")[0],
        authMethod: "SSO",
        access: "USER",
      });
      expect(user.emailVerified).toBeTruthy();
    });

    await test.step("The first-visit dialog takes a display name", async () => {
      const nameInput = page.getByTestId("initial-preferences-name-input");
      await expect(nameInput).toHaveValue(email.split("@")[0]);
      await nameInput.fill("Magic Link Registrant");
      await page.getByTestId("initial-preferences-save-button").click();
      await expect(nameInput).toBeHidden();
      await expect
        .poll(async () => (await findUser(request, baseURL!, email))?.name)
        .toBe("Magic Link Registrant");
    });
  });

  test("the link opened elsewhere shows the code, and the code registers", async ({
    page,
    browser,
    request,
    baseURL,
  }) => {
    const email = uniqueEmail("magic-reg-code", TEST_EMAIL_DOMAIN);
    await becomeNewVisitor(page);

    await requestSignInEmail(page, baseURL!, email);
    const message = await waitForMessageTo(email);
    const code = codeIn(message.text);

    await test.step("Another browser sees the code and creates nothing", async () => {
      const elsewhere = await browser.newContext({
        storageState: { cookies: [], origins: [] },
      });
      try {
        const other = await elsewhere.newPage();
        await other.goto(linkIn(message.text));
        await expect(
          other.getByTestId("passwordless-code-display")
        ).toBeVisible();
      } finally {
        await elsewhere.close();
      }
      expect(await findUser(request, baseURL!, email)).toBeNull();
    });

    await test.step("The code typed in the tab that asked signs in", async () => {
      // The eighth character submits the code.
      await page.getByTestId("passwordless-code-input").fill(code);
      await page.waitForURL((url) => !url.pathname.includes("/signin"), {
        timeout: 30_000,
      });
      expect(await findUser(request, baseURL!, email)).toMatchObject({
        authMethod: "SSO",
      });
    });

    await test.step("Only one email was sent", async () => {
      expect(await messagesTo(email)).toHaveLength(1);
    });
  });

  test("a returning registrant signs in to the same account", async ({
    page,
    request,
    baseURL,
  }) => {
    const email = uniqueEmail("magic-reg-return", TEST_EMAIL_DOMAIN);

    await becomeNewVisitor(page);
    await requestSignInEmail(page, baseURL!, email);
    await page.goto(linkIn((await waitForMessageTo(email)).text));
    await page.waitForURL(
      (url) =>
        !url.pathname.includes("/signin") &&
        !url.pathname.includes("/passwordless"),
      { timeout: 30_000 }
    );
    const first = await findUser(request, baseURL!, email);
    expect(first).not.toBeNull();

    await becomeNewVisitor(page);
    await requestSignInEmail(page, baseURL!, email);
    await expect
      .poll(async () => (await messagesTo(email)).length, { timeout: 20_000 })
      .toBe(2);
    const [latest] = await messagesTo(email);
    expect(latest.text).not.toContain("no account has been created");
    await page.goto(linkIn(latest.text));
    await page.waitForURL(
      (url) =>
        !url.pathname.includes("/signin") &&
        !url.pathname.includes("/passwordless"),
      { timeout: 30_000 }
    );

    expect((await findUser(request, baseURL!, email))?.id).toBe(first.id);
  });
});
