import { expect, test } from "../../../fixtures";

/**
 * Role Management E2E Tests
 *
 * Tests for role CRUD operations and permission editing:
 * - View roles list
 * - Create a new role
 * - Edit a role name
 * - Delete a role
 * - Delete an assigned role, moving its assignments to another role
 * - Toggle default role
 * - Edit role permissions (canAddEdit, canDelete, canClose)
 */

test.describe("Role Management", () => {
  test("Admin can view roles list", async ({ page }) => {
    await test.step("Open the roles admin page", async () => {
      await page.goto("/en-US/admin/roles");
      await page.waitForLoadState("networkidle");

      // The page should render
      await expect(page.locator("main")).toBeVisible();
    });

    await test.step("Verify the roles title is shown", async () => {
      // Should show the Roles title (CardTitle renders as a styled element)
      const rolesTitle = page
        .locator("h1, h2, h3, p, span, div")
        .filter({ hasText: /^roles$/i })
        .first();
      await expect(rolesTitle).toBeVisible({ timeout: 10000 });
    });

    await test.step("Verify the roles table lists at least one role", async () => {
      // The virtualized DataTable renders a div grid (role="table"), not a <table>
      const table = page.getByRole("table");
      await expect(table).toBeVisible({ timeout: 10000 });

      // There should be at least one role row (seeded data); data rows carry
      // data-row-id, which excludes the header row
      const roleRows = page.locator("[data-row-id]");
      await expect(roleRows.first()).toBeVisible({ timeout: 10000 });
    });
  });

  test("Admin can create a new role", async ({ page }) => {
    const roleName = `Test Role ${Date.now()}`;
    let createdRoleId: number | undefined;

    try {
      await page.goto("/en-US/admin/roles");
      await page.waitForLoadState("networkidle");

      // Click the Add Role button (triggers AddRoleModal)
      const addButton = page.getByRole("button", { name: /add/i }).first();
      await expect(addButton).toBeVisible({ timeout: 10000 });
      await addButton.click();

      // Wait for the dialog to open
      const dialog = page.locator('[role="dialog"]');
      await expect(dialog).toBeVisible({ timeout: 5000 });

      // Fill in the role name
      const nameInput = dialog.locator("input").first();
      await expect(nameInput).toBeVisible();
      await nameInput.fill(roleName);

      // Wait for form validation
      await page.waitForTimeout(300);

      // Submit the form
      const submitButton = dialog.getByRole("button", { name: /submit/i });
      await expect(submitButton).toBeVisible();
      await submitButton.click();

      // Wait for dialog to close
      await expect(dialog).not.toBeVisible({ timeout: 15000 });

      // Wait for page to refresh
      await page.waitForLoadState("networkidle");

      // Verify the new role appears in the table
      const newRoleRow = page.getByRole("row").filter({ hasText: roleName });
      await expect(newRoleRow).toBeVisible({ timeout: 10000 });

      // Get the role ID for cleanup
      const roleResponse = await page.request.get(
        `/api/model/roles/findFirst?q=${encodeURIComponent(
          JSON.stringify({ where: { name: roleName } })
        )}`
      );
      if (roleResponse.ok()) {
        const roleData = await roleResponse.json();
        createdRoleId = roleData?.data?.id;
      }
    } finally {
      if (createdRoleId) {
        await page.request.patch(`/api/model/roles/update`, {
          data: {
            where: { id: createdRoleId },
            data: { isDeleted: true },
          },
        });
      }
    }
  });

  test("Admin can edit a role name", async ({ page, api }) => {
    const originalName = `Edit Role ${Date.now()}`;
    const updatedName = `Updated Role ${Date.now()}`;
    let createdRoleId: number | undefined;

    try {
      // Create a role via API helper
      createdRoleId = await api.createRole(originalName);
      expect(createdRoleId).toBeDefined();

      await page.goto("/en-US/admin/roles");
      await page.waitForLoadState("networkidle");

      // Find the role row
      const roleRow = page.getByRole("row").filter({ hasText: originalName });
      await expect(roleRow).toBeVisible({ timeout: 10000 });

      // Click the edit button (SquarePen icon button) in actions cell
      const actionsCell = roleRow.getByRole("cell").last();
      const editButton = actionsCell.locator("button").first();
      await expect(editButton).toBeVisible();
      await editButton.click();

      // Wait for edit dialog
      const dialog = page.locator('[role="dialog"]');
      await expect(dialog).toBeVisible({ timeout: 5000 });

      // Update the name field
      const nameInput = dialog.locator("input").first();
      await expect(nameInput).toBeVisible();
      await nameInput.clear();
      await nameInput.fill(updatedName);

      // Wait for form validation
      await page.waitForTimeout(300);

      // Submit
      const submitButton = dialog.getByRole("button", { name: /submit/i });
      await expect(submitButton).toBeVisible();
      await submitButton.click();

      // Wait for dialog to close
      await expect(dialog).not.toBeVisible({ timeout: 10000 });

      // Reload to confirm update
      await page.reload();
      await page.waitForLoadState("networkidle");

      // Verify updated name appears
      const updatedRow = page.getByRole("row").filter({ hasText: updatedName });
      await expect(updatedRow).toBeVisible({ timeout: 10000 });
    } finally {
      if (createdRoleId) {
        await page.request.patch(`/api/model/roles/update`, {
          data: {
            where: { id: createdRoleId },
            data: { isDeleted: true },
          },
        });
      }
    }
  });

  test("Admin can delete a role", async ({ page, api }) => {
    const roleName = `Delete Role ${Date.now()}`;
    let createdRoleId: number | undefined;

    try {
      createdRoleId = await api.createRole(roleName);
      expect(createdRoleId).toBeDefined();

      await page.goto("/en-US/admin/roles");
      await page.waitForLoadState("networkidle");

      // Find the role row
      const roleRow = page.getByRole("row").filter({ hasText: roleName });
      await expect(roleRow).toBeVisible({ timeout: 10000 });

      // Click the delete button in actions cell
      const actionsCell = roleRow.getByRole("cell").last();
      const deleteButton = actionsCell
        .locator("button[class*='destructive']")
        .first();
      await expect(deleteButton).toBeVisible();
      await deleteButton.click();

      // Wait for the alert dialog
      const alertDialog = page.locator('[role="alertdialog"]');
      await expect(alertDialog).toBeVisible({ timeout: 5000 });

      // Click the confirm delete action button
      const actionButton = alertDialog.locator("button").last();
      await expect(actionButton).toBeVisible();
      await actionButton.click();

      // Wait for dialog to close
      await expect(alertDialog).not.toBeVisible({ timeout: 10000 });

      // Let the soft-delete mutation settle on the server before reloading.
      // Mirrors the passing status-delete test pattern; without this the
      // dialog can close ahead of the final commit and the reload reads a
      // stale row.
      await page.waitForTimeout(1000);

      // Retry the reload + check — under parallel load the table can read
      // a stale row even after a single networkidle, so reload until the
      // row is gone or the budget expires.
      await expect(async () => {
        await page.reload();
        await page.waitForLoadState("networkidle");
        await expect(
          page.getByRole("row").filter({ hasText: roleName })
        ).toHaveCount(0, { timeout: 5000 });
      }).toPass({ timeout: 20000 });

      // Role was deleted, clear ID so cleanup doesn't double-delete
      createdRoleId = undefined;
    } finally {
      if (createdRoleId) {
        await page.request.patch(`/api/model/roles/update`, {
          data: {
            where: { id: createdRoleId },
            data: { isDeleted: true },
          },
        });
      }
    }
  });

  test("Deleting an assigned role moves its assignments to the chosen role", async ({
    page,
    api,
  }) => {
    const stamp = Date.now();
    const doomedName = `Assigned Role ${stamp}`;
    const replacementName = `Replacement Role ${stamp}`;
    let doomedId: number | undefined;
    let replacementId: number | undefined;
    let userId: string | undefined;
    let projectId: number | undefined;

    const softDeleteRole = (id: number) =>
      page.request.patch(`/api/model/roles/update`, {
        data: { where: { id }, data: { isDeleted: true } },
      });
    const read = async (model: string, args: unknown) => {
      const response = await page.request.get(
        `/api/model/${model}/findFirst?q=${encodeURIComponent(
          JSON.stringify(args)
        )}`
      );
      expect(response.ok()).toBeTruthy();
      return (await response.json()).data;
    };

    try {
      doomedId = await api.createRole(doomedName);
      replacementId = await api.createRole(replacementName);
      projectId = await api.createProject(`Role Delete Project ${stamp}`);
      userId = (
        await api.createUser({
          name: `Role Delete User ${stamp}`,
          email: `role-delete-${stamp}@example.com`,
          password: "Password123!",
          roleId: doomedId,
        })
      ).data.id;
      await api.giveUserProjectAccess({
        userId,
        projectId,
        accessType: "SPECIFIC_ROLE",
        roleId: doomedId,
      });

      await page.goto("/en-US/admin/roles");
      await page.waitForLoadState("networkidle");

      const roleRow = page.getByRole("row").filter({ hasText: doomedName });
      await expect(roleRow).toBeVisible({ timeout: 10000 });
      await roleRow
        .getByRole("cell")
        .last()
        .locator("button[class*='destructive']")
        .first()
        .click();

      const alertDialog = page.locator('[role="alertdialog"]');
      await expect(alertDialog).toBeVisible({ timeout: 5000 });
      await expect(
        alertDialog.getByTestId("role-delete-in-use-warning")
      ).toBeVisible({ timeout: 10000 });

      // An assigned role is not deleted until a replacement is chosen.
      const confirm = alertDialog.getByTestId("role-delete-confirm");
      await expect(confirm).toBeDisabled();

      await alertDialog.getByTestId("role-delete-replacement").click();
      const options = page.getByRole("option");
      // The role being deleted is not offered as its own replacement.
      await expect(options.filter({ hasText: doomedName })).toHaveCount(0);
      await options.filter({ hasText: replacementName }).click();

      await expect(confirm).toBeEnabled();
      await confirm.click();
      await expect(alertDialog).not.toBeVisible({ timeout: 10000 });

      await expect(roleRow).toHaveCount(0, { timeout: 10000 });

      const role = await read("roles", {
        where: { id: doomedId },
        select: { isDeleted: true },
      });
      expect(role.isDeleted).toBe(true);
      doomedId = undefined;

      const user = await read("user", {
        where: { id: userId },
        select: { roleId: true },
      });
      expect(user.roleId).toBe(replacementId);

      const grant = await read("userProjectPermission", {
        where: { userId, projectId },
        select: { roleId: true, accessType: true },
      });
      expect(grant).toEqual({
        roleId: replacementId,
        accessType: "SPECIFIC_ROLE",
      });
    } finally {
      if (userId) await api.deleteUser(userId);
      if (projectId) await api.deleteProject(projectId);
      if (doomedId) await softDeleteRole(doomedId);
      if (replacementId) await softDeleteRole(replacementId);
    }
  });

  test("Admin can toggle default role status", async ({ page, api }) => {
    const roleName = `Default Toggle Role ${Date.now()}`;
    let createdRoleId: number | undefined;

    try {
      createdRoleId = await api.createRole(roleName);
      expect(createdRoleId).toBeDefined();

      await page.goto("/en-US/admin/roles");
      await page.waitForLoadState("networkidle");

      // Find the role row
      const roleRow = page.getByRole("row").filter({ hasText: roleName });
      await expect(roleRow).toBeVisible({ timeout: 10000 });

      // The isDefault column has a Switch — find it in the role row
      // The switch is disabled when already default (disabled={row.original.isDefault})
      // Our newly created role is NOT default, so the switch should be enabled
      const defaultSwitch = roleRow.locator('[role="switch"]').first();
      await expect(defaultSwitch).toBeVisible();

      // The switch should be unchecked (new role is not default)
      const initialState = await defaultSwitch.getAttribute("data-state");
      expect(initialState).toBe("unchecked");

      // Click to make it default
      await defaultSwitch.click();

      // Wait for the UI to update — making it default disables the switch
      await expect(defaultSwitch).toHaveAttribute("data-state", "checked", {
        timeout: 15000,
      });

      // The switch should now be disabled (default role cannot be un-defaulted via this switch)
      await expect(defaultSwitch).toBeDisabled({ timeout: 5000 });
    } finally {
      if (createdRoleId) {
        // Restore the SEEDED "user" role as the default. The previous version
        // of this cleanup picked any non-default role and promoted it, which
        // could land on a role created by another parallel test (often with
        // empty rolePermissions). That left the database with a default role
        // that has no permissions, breaking any subsequent test (e.g. ACL-06)
        // whose setup queries `roles/findFirst({where: {isDefault: true}})`
        // and expects the seeded "user" role's permissions.
        const userRoleResp = await page.request.get(
          `/api/model/roles/findFirst?q=${encodeURIComponent(
            JSON.stringify({
              where: { name: "user", isDeleted: false },
            })
          )}`
        );

        if (userRoleResp.ok()) {
          const userRoleData = await userRoleResp.json();
          const userRoleId = userRoleData?.data?.id;
          if (userRoleId) {
            // Promote only: the single-default trigger clears the test role's
            // flag, and clearing it first would trip the keep-default guard.
            await page.request.patch(`/api/model/roles/update`, {
              data: {
                where: { id: userRoleId },
                data: { isDefault: true },
              },
            });
          }
        }

        // Now delete the test role
        await page.request.patch(`/api/model/roles/update`, {
          data: {
            where: { id: createdRoleId },
            data: { isDeleted: true },
          },
        });
      }
    }
  });

  test("Admin can edit role permissions via edit modal", async ({
    page,
    api,
  }) => {
    const roleName = `Permissions Test Role ${Date.now()}`;
    let createdRoleId: number | undefined;

    try {
      createdRoleId = await api.createRole(roleName);
      expect(createdRoleId).toBeDefined();

      await page.goto("/en-US/admin/roles");
      await page.waitForLoadState("networkidle");

      // Find the role row
      const roleRow = page.getByRole("row").filter({ hasText: roleName });
      await expect(roleRow).toBeVisible({ timeout: 10000 });

      // Open the edit modal
      const actionsCell = roleRow.getByRole("cell").last();
      const editButton = actionsCell.locator("button").first();
      await expect(editButton).toBeVisible();
      await editButton.click();

      // Wait for edit dialog
      const dialog = page.locator('[role="dialog"]');
      await expect(dialog).toBeVisible({ timeout: 5000 });

      // Wait for permissions to load (the dialog fetches permissions via useFindManyRolePermission)
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1000);

      // The permissions table has Switches for canAddEdit, canDelete, canClose per application area
      // Find the permissions table
      const permissionsTable = dialog.locator("table");
      await expect(permissionsTable).toBeVisible({ timeout: 10000 });

      // Find the first canAddEdit switch that is visible and enabled (not a '-' placeholder)
      // Switches in the table have aria-label like "{AreaName} Add/Edit"
      const addEditSwitches = permissionsTable.locator('[role="switch"]');
      const switchCount = await addEditSwitches.count();
      expect(switchCount).toBeGreaterThan(0);

      // Toggle the first available switch
      const firstSwitch = addEditSwitches.first();
      await expect(firstSwitch).toBeVisible();
      const initialSwitchState = await firstSwitch.getAttribute("data-state");

      await firstSwitch.click();
      await page.waitForTimeout(300);

      // Verify the switch state changed
      const newSwitchState = await firstSwitch.getAttribute("data-state");
      expect(newSwitchState).not.toBe(initialSwitchState);

      // Submit the form
      const submitButton = dialog.getByRole("button", { name: /submit/i });
      await expect(submitButton).toBeVisible();
      await submitButton.click();

      // Wait for dialog to close
      await expect(dialog).not.toBeVisible({ timeout: 10000 });

      // Verify the dialog closed successfully (permission was saved)
      await expect(page).not.toHaveURL(/error/);
    } finally {
      if (createdRoleId) {
        await page.request.patch(`/api/model/roles/update`, {
          data: {
            where: { id: createdRoleId },
            data: { isDeleted: true },
          },
        });
      }
    }
  });
});
