import { createHmac } from "node:crypto";
import { createRawDbClient } from "~/lib/rawDbClient";
import { expect, test } from "../../fixtures/index";

/**
 * OpenProject inbound webhook.
 *
 *   1. The wizard configures the webhook; the self-test posts the synthetic
 *      payload twice: first `synthetic`, then `duplicate`.
 *   2. A wrong `x-op-signature` is refused with 401 and leaves no delivery row.
 *   3. A delivery without a signature is refused with 401.
 *   4. A correctly signed project event is accepted and recorded as
 *      `no_handler`.
 */

const uniqueId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

function signOpenProjectBody(body: string, secret: string): string {
  return "sha1=" + createHmac("sha1", secret).update(body).digest("hex");
}

const WORK_PACKAGE_UPDATED = JSON.stringify({
  action: "work_package:updated",
  work_package: {
    id: 4242,
    subject: "Checkout fails for saved cards",
    _links: { status: { title: "In progress" } },
  },
});

test.use({ storageState: "e2e/.auth/admin.json" });
test.describe.configure({ mode: "serial" });

test.describe("OpenProject inbound webhook", () => {
  let projectId: number;
  let configToken: string;
  let plainSecret: string;

  test.beforeAll(async ({ api }) => {
    projectId = await api.createProject(`E2E OpenProject Webhook ${uniqueId}`);
    await api.setupProjectIssueIntegration(projectId, "OPENPROJECT");
  });

  test("the wizard creates the webhook and the self-test passes, then dedups", async ({
    page,
    baseURL,
  }) => {
    const card = page.getByTestId("webhook-inbound-card-openproject");
    const result = card.getByTestId("webhook-test-result");

    await test.step("Add an inbound webhook for the project's issue tracker", async () => {
      await page.goto(`${baseURL}/projects/settings/${projectId}/webhooks`);
      await expect(page.getByTestId("webhook-config-form")).toBeVisible();

      await page.getByTestId("webhook-inbound-add-button").click();
      const wizard = page.getByTestId("webhook-inbound-wizard");
      await wizard.getByTestId("webhook-wizard-source-issues").click();
      await wizard.getByTestId("webhook-wizard-next").click();
      await wizard.getByTestId("webhook-create-button").click();
      const revealed = wizard.getByTestId("webhook-inbound-revealed-box");
      await expect(revealed).toBeVisible();
      await expect(revealed.getByTestId("webhook-url")).toBeVisible();
      await expect(revealed.getByTestId("webhook-secret")).toBeVisible();
    });

    await test.step("Keep the webhook URL token and the secret shown once", async () => {
      const revealed = page.getByTestId("webhook-inbound-revealed-box");
      const urlText = await revealed.getByTestId("webhook-url").innerText();
      const tokenMatch = urlText.match(/\/api\/webhooks\/(whk_[0-9a-f]+)/);
      expect(tokenMatch).not.toBeNull();
      configToken = tokenMatch![1];
      plainSecret = await revealed.getByTestId("webhook-secret").innerText();
      expect(plainSecret).toMatch(/^[A-Za-z0-9_-]{60,80}$/);
      await page.getByTestId("webhook-reveal-done-button").click();
      await expect(card).toBeVisible();
    });

    await test.step("Send the self-test once and see a synthetic outcome", async () => {
      await card.getByTestId("webhook-send-test-button").click();
      await expect(result).toContainText("200", { timeout: 10000 });
      await expect(result).toContainText("synthetic");
    });

    await test.step("Send it again and see a duplicate outcome", async () => {
      await card.getByTestId("webhook-send-test-button").click();
      await expect(result).toContainText("200", { timeout: 10000 });
      await expect(result).toContainText("duplicate");
    });
  });

  test("a wrong signature is refused and leaves no delivery row", async ({
    request,
    baseURL,
  }) => {
    await test.step("Post a work package event with a wrong signature and expect 401", async () => {
      const response = await request.post(
        `${baseURL}/api/webhooks/${configToken}`,
        {
          data: WORK_PACKAGE_UPDATED,
          headers: {
            "content-type": "application/json",
            "x-op-signature": "sha1=" + "0".repeat(40),
          },
        }
      );
      expect(response.status()).toBe(401);
    });

    const db = createRawDbClient();
    try {
      await test.step("Check that no delivery was recorded for it", async () => {
        const config = await db.webhookConfig.findFirst({
          where: { token: configToken, direction: "INBOUND" },
          select: { id: true },
        });
        expect(config).not.toBeNull();
        const mismatchRows = await db.webhookDelivery.findMany({
          where: { webhookConfigId: config!.id, error: "signature-mismatch" },
        });
        expect(mismatchRows).toHaveLength(0);
      });
    } finally {
      await db.$disconnect();
    }
  });

  test("a delivery without a signature is refused", async ({
    request,
    baseURL,
  }) => {
    await test.step("Post the same event unsigned and expect 401", async () => {
      const response = await request.post(
        `${baseURL}/api/webhooks/${configToken}`,
        {
          data: WORK_PACKAGE_UPDATED,
          headers: { "content-type": "application/json" },
        }
      );
      expect(response.status()).toBe(401);
    });
  });

  test("a signed project event is accepted and recorded as no_handler", async ({
    request,
    baseURL,
  }) => {
    const body = JSON.stringify({
      action: "project:updated",
      project: { id: 7, identifier: "storefront", name: "Storefront" },
    });

    await test.step("Post a correctly signed project event and expect 200", async () => {
      const response = await request.post(
        `${baseURL}/api/webhooks/${configToken}`,
        {
          data: body,
          headers: {
            "content-type": "application/json",
            "x-op-signature": signOpenProjectBody(body, plainSecret),
          },
        }
      );
      expect(response.status()).toBe(200);
    });

    const db = createRawDbClient();
    try {
      await test.step("Check that the delivery was recorded with error no_handler", async () => {
        const config = await db.webhookConfig.findFirst({
          where: { token: configToken, direction: "INBOUND" },
          select: { id: true },
        });
        expect(config).not.toBeNull();
        const deliveries = await db.webhookDelivery.findMany({
          where: { webhookConfigId: config!.id, error: "no_handler" },
        });
        expect(deliveries.length).toBeGreaterThanOrEqual(1);
      });
    } finally {
      await db.$disconnect();
    }
  });
});
