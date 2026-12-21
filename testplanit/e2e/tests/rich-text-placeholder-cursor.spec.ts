import type { Locator } from "@playwright/test";
import { expect, test } from "../fixtures";

/**
 * In an empty rich-text field the cursor sits at the start of the line, on
 * top of the placeholder, not after it.
 */

/**
 * How far into its line an empty editor puts the cursor, in pixels, and the
 * placeholder it shows. The empty paragraph holds a single line break, which
 * sits where the cursor is drawn.
 */
async function emptyEditorCursor(editor: Locator) {
  return editor.evaluate((element) => {
    const paragraph = element.firstElementChild as HTMLElement;
    const lineBreak = paragraph.querySelector("br") as HTMLElement;
    const placeholder = getComputedStyle(paragraph, "::before");
    return {
      offset: Math.abs(
        lineBreak.getBoundingClientRect().x -
          paragraph.getBoundingClientRect().x
      ),
      placeholder: placeholder.content,
      placeholderWidth: parseFloat(placeholder.width),
    };
  });
}

test.describe("Rich Text Placeholder - Cursor Position", () => {
  test("An empty rich-text field starts the cursor at the edge of the line", async ({
    page,
    api,
  }) => {
    const projectId = await api.createProject(`E2E Placeholder ${Date.now()}`);

    await page.goto(`/en-US/projects/runs/${projectId}`);
    await page.waitForLoadState("load");
    await page.getByTestId("new-run-button").click();
    await expect(page.getByTestId("run-name-input")).toBeVisible();

    const editor = page
      .getByRole("dialog")
      .locator('.ProseMirror[contenteditable="true"]')
      .first();
    await expect(editor).toBeVisible();

    const cursor = await emptyEditorCursor(editor);
    expect(cursor.placeholder).not.toBe("none");
    expect(cursor.placeholderWidth).toBeGreaterThan(20);
    expect(cursor.offset).toBeLessThan(2);
  });

  test("An empty comment field starts the cursor at the edge of the line", async ({
    page,
    api,
  }) => {
    const ts = Date.now();
    const projectId = await api.createProject(`E2E Comment Placeholder ${ts}`);
    const folderId = await api.createFolder(projectId, `Placeholder ${ts}`);
    const caseId = await api.createTestCase(
      projectId,
      folderId,
      `Placeholder Case ${ts}`
    );

    await page.goto(`/en-US/projects/repository/${projectId}/${caseId}`);
    await page.waitForLoadState("load");

    const editor = page.locator(".comment-editor .ProseMirror").first();
    await expect(editor).toBeVisible();

    const cursor = await emptyEditorCursor(editor);
    expect(cursor.placeholder).not.toBe("none");
    expect(cursor.placeholderWidth).toBeGreaterThan(20);
    expect(cursor.offset).toBeLessThan(2);
  });
});
