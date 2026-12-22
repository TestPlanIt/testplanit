import { createRawDbClient } from "~/lib/rawDbClient";
import { expect, test } from "../../fixtures";

/**
 * Parameter references that leave the app as text and come back, parameters
 * that come with a new case, and values a user may not read.
 */
test.describe("Parameters - references and masking @parameters", () => {
  type Api = import("../../fixtures/api.fixture").ApiHelper;
  let db: ReturnType<typeof createRawDbClient>;

  test.beforeAll(() => {
    db = createRawDbClient();
  });
  test.afterAll(async () => {
    await db.$disconnect();
  });

  const reference = (name: string) => ({
    type: "parameterMention",
    attrs: { id: name, label: name },
  });
  const stepDoc = (name: string) => ({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Log in as " }, reference(name)],
      },
    ],
  });
  const referencesIn = (value: unknown) =>
    [...JSON.stringify(value).matchAll(/"parameterMention"/g)].length;

  async function seedCase(api: Api, names: string[]) {
    const projectId = await api.createProject(
      `E2E References ${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    );
    const folderId = await api.createFolder(projectId, "Cases");
    const caseId = await api.createTestCase(projectId, folderId, "Case");
    for (const [order, name] of names.entries()) {
      await db.testCaseParameter.create({
        data: { testCaseId: caseId, order, name, type: "STRING" },
      });
    }
    await db.repositoryCases.update({
      where: { id: caseId },
      data: { hasParameters: names.length > 0 },
    });
    return { projectId, folderId, caseId };
  }
  const stepsOf = (testCaseId: number) =>
    db.steps.findMany({
      where: { testCaseId, isDeleted: false },
      orderBy: { order: "asc" },
    });

  test("a step written as text refers to the case's parameters again", async ({
    api,
    page,
  }) => {
    const { caseId } = await seedCase(api, ["user"]);
    const response = await page.request.post("/api/model/steps/create", {
      data: {
        data: {
          testCase: { connect: { id: caseId } },
          order: 0,
          step: "Log in as **@user**, not @nobody",
          expectedResult: "@user is shown",
        },
      },
    });
    expect(response.ok()).toBe(true);
    const [step] = await stepsOf(caseId);
    expect(referencesIn(step.step)).toBe(1);
    expect(referencesIn(step.expectedResult)).toBe(1);
    expect(JSON.stringify(step.step)).toContain("@nobody");
  });

  test("cases created in bulk keep their parameters and rows", async ({
    api,
    page,
  }) => {
    const { projectId, folderId } = await seedCase(api, []);
    const response = await page.request.post(
      `/api/projects/${projectId}/cases/bulk-create`,
      {
        data: {
          folderId,
          cases: [
            {
              name: "Bulk with data",
              steps: [{ text: "Open as @role" }],
              parameters: [
                {
                  name: " role ",
                  type: "SELECT",
                  allowedValuesJson: ["admin", "guest"],
                },
                { name: "tries", type: "INTEGER" },
              ],
              datasetRows: [
                {
                  rowIndex: 0,
                  label: "First",
                  values: { " role ": "admin", tries: "3" },
                },
              ],
            },
          ],
        },
      }
    );
    expect(response.ok()).toBe(true);
    const created = await db.repositoryCases.findFirstOrThrow({
      where: { projectId, name: "Bulk with data" },
      include: { parameters: { orderBy: { order: "asc" } } },
    });
    expect(created.hasParameters).toBe(true);
    expect(created.parameters.map((p) => p.name)).toEqual(["role", "tries"]);
    const rows = await db.dataSetRow.findMany({
      where: { dataSet: { ownerCaseId: created.id } },
    });
    expect(rows.map((row) => row.valuesJson)).toEqual([
      { role: "admin", tries: 3 },
    ]);
    const [step] = await stepsOf(created.id);
    expect(referencesIn(step.step)).toBe(1);
  });

  test("shared steps made from a case hold what was just typed", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedCase(api, ["user"]);
    await db.steps.create({
      data: {
        testCaseId: caseId,
        order: 0,
        step: stepDoc("user") as never,
        expectedResult: stepDoc("user") as never,
      },
    });
    await page.goto(`/en-US/projects/repository/${projectId}/${caseId}`);
    await page.getByTestId("edit-test-case-button").click();
    const editor = page
      .getByTestId("step-editor-0")
      .locator(".ProseMirror")
      .first();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" typed last");
    await page
      .getByTestId("step-editor-0")
      .getByRole("checkbox")
      .first()
      .click();
    await page.getByRole("button", { name: "Create Shared Step" }).click();
    const name = `Shared ${Date.now()}`;
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("textbox").fill(name);
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect
      .poll(async () =>
        JSON.stringify(
          await db.sharedStepItem.findMany({
            where: { sharedStepGroup: { name } },
            select: { step: true },
          })
        )
      )
      .toContain("typed last");
  });

  test("a copy to another project says that parameters stay behind", async ({
    api,
    page,
  }) => {
    const { projectId, caseId } = await seedCase(api, ["user"]);
    const target = await api.createProject(`E2E Target ${Date.now()}`);
    const preflight = async (operation: string, targetProjectId: number) =>
      (
        await page.request.post("/api/repository/copy-move/preflight", {
          data: {
            operation,
            caseIds: [caseId],
            sourceProjectId: projectId,
            targetProjectId,
          },
        })
      ).json();
    expect((await preflight("copy", target)).parameterizedCaseCount).toBe(1);
    expect((await preflight("move", projectId)).parameterizedCaseCount).toBe(0);
  });
});
