import { uniqueEmail } from "../../utils/unique-email";
import { expect, test } from "../../fixtures";
import {
  sameOriginRequestHeaders,
  signInSecondaryContext,
} from "../../utils/secondary-context-login";

/**
 * Project → Settings → Access: the roster of who can open the project and the
 * role they hold there. System administrators, and users whose role in the
 * project grants Project Access Control, edit it from the page; other
 * settings holders are told who changes access.
 */
const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

test.describe("Project Settings - Access", () => {
  test("lists members with their effective role and lets an admin edit access", async ({
    api,
    page,
  }) => {
    const ts = uid();
    const projectId = await api.createProject(`E2E Access ${ts}`);
    const adminId = await api.getCurrentUserId();
    const member = await api.createUser({
      name: `Access Member ${ts}`,
      email: uniqueEmail("access-member"),
      password: "Password123!",
      access: "USER",
    });
    await api.assignUserToProject(member.data.id, projectId);

    await test.step("Open the Access settings page", async () => {
      await page.goto(`/en-US/projects/settings/${projectId}/access`);
      await expect(page.getByTestId("project-access-title")).toBeVisible({
        timeout: 15000,
      });
    });

    await test.step("The admin and the assigned member are listed", async () => {
      const filter = page.getByTestId("project-access-filter");
      await filter.fill("admin@example.com");
      const adminRow = page.getByTestId(`project-access-row-${adminId}`);
      await expect(adminRow).toBeVisible({ timeout: 15000 });
      await expect(adminRow).toContainText("Admin");
      await expect(adminRow).toContainText("System Access");

      await filter.fill(member.data.name);
      const memberRow = page.getByTestId(
        `project-access-row-${member.data.id}`
      );
      await expect(memberRow).toBeVisible();
      await expect(memberRow).toContainText(member.data.name);
      // A fresh project defaults to GLOBAL_ROLE, so the member's own global
      // role is the effective one and the project default is the source.
      await expect(memberRow).toContainText("Project Default");
    });

    await test.step("The filter narrows the list by name or email", async () => {
      await page
        .getByTestId("project-access-filter")
        .fill(`access-member-${ts}`);
      await expect(
        page.getByTestId(`project-access-row-${member.data.id}`)
      ).toBeVisible();
      await expect(
        page.getByTestId(`project-access-row-${adminId}`)
      ).toHaveCount(0);
      await page.getByTestId("project-access-filter").fill("admin@example.com");
      await expect(
        page.getByTestId(`project-access-row-${adminId}`)
      ).toBeVisible();
      await page.getByTestId("project-access-filter").fill("");
    });

    await test.step("An admin opens the access editor on the page", async () => {
      await expect(page.getByTestId("project-access-admin-note")).toHaveCount(
        0
      );
      await page.getByTestId("project-access-edit-button").click();
      const dialog = page.getByTestId("project-access-dialog");
      await expect(dialog).toBeVisible({ timeout: 15000 });
      await expect(
        dialog.getByTestId(`project-user-access-row-${member.data.id}`)
      ).toBeVisible({ timeout: 15000 });
      await dialog.getByTestId("project-access-cancel-button").click();
      await expect(page.getByTestId("project-access-dialog")).toHaveCount(0);
    });

    await test.step("The Edit Project deep link opens on the Access section", async () => {
      await page.goto(`/en-US/admin/projects?edit=${projectId}&tab=access`);
      const dialog = page.getByTestId("edit-project-dialog");
      await expect(dialog).toBeVisible({ timeout: 15000 });
      await expect(
        dialog.getByTestId("project-wizard-section-access")
      ).toHaveAttribute("aria-current", "step");
      // The Access section lists the project's members, so the assigned
      // member proves the dialog opened on this project.
      await expect(dialog.getByTestId("wizard-access-users")).toContainText(
        member.data.name
      );
    });

    await test.step("Closing the dialog drops the deep-link params", async () => {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page).toHaveURL(/\/admin\/projects$/);
    });
  });

  test("a project admin without the permission sees who can change access", async ({
    api,
    browser,
    baseURL,
  }) => {
    const ts = uid();
    const email = uniqueEmail("access-pa");
    const password = "Password123!";
    const projectId = await api.createProject(`E2E Access PA ${ts}`);
    // Signup only accepts USER/ADMIN; promote afterwards.
    const projectAdmin = await api.createUser({
      name: `Access PA ${ts}`,
      email,
      password,
      access: "USER",
    });
    await api.setUserAccess(projectAdmin.data.id, "PROJECTADMIN");
    await api.assignUserToProject(projectAdmin.data.id, projectId);

    const context = await signInSecondaryContext(
      browser,
      baseURL!,
      email,
      password
    );
    const page = await context.newPage();
    try {
      await page.goto(`${baseURL}/en-US/projects/settings/${projectId}/access`);
      await expect(page.getByTestId("project-access-title")).toBeVisible({
        timeout: 15000,
      });
      await expect(page.getByTestId("project-access-admin-note")).toContainText(
        "Project access is changed by System Administrators and by users whose role in this project grants Project Access Control."
      );
      await expect(page.getByTestId("project-access-edit-button")).toHaveCount(
        0
      );

      const ownRow = page.getByTestId(
        `project-access-row-${projectAdmin.data.id}`
      );
      await expect(ownRow).toBeVisible({ timeout: 15000 });
      await expect(ownRow).toContainText("Project Admin");
      await expect(ownRow).toContainText("System Access");
    } finally {
      await context.close();
    }
  });

  test("a USER whose role grants Project Access Control manages access in that project only", async ({
    api,
    browser,
    baseURL,
  }) => {
    const ts = uid();
    const password = "Password123!";
    const managerEmail = uniqueEmail("access-manager");
    const managerRoleName = `Access Manager ${ts}`;
    const testerRoleName = `Access Tester ${ts}`;
    const reviewerRoleName = `Access Reviewer ${ts}`;
    const groupName = `Access Group ${ts}`;

    const managerRoleId = await api.createRole(managerRoleName);
    await api.setRolePermission({
      roleId: managerRoleId,
      area: "ProjectAccessControl",
      canAddEdit: true,
    });
    const testerRoleId = await api.createRole(testerRoleName);
    await api.createRole(reviewerRoleName);

    const managedProjectId = await api.createProject(`E2E Managed ${ts}`);
    const otherProjectId = await api.createProject(`E2E Not Managed ${ts}`);

    const manager = await api.createUser({
      name: `Access Manager ${ts}`,
      email: managerEmail,
      password,
      access: "USER",
    });
    await api.assignUserToProject(manager.data.id, managedProjectId);
    await api.giveUserProjectAccess({
      userId: manager.data.id,
      projectId: managedProjectId,
      accessType: "SPECIFIC_ROLE",
      roleId: managerRoleId,
    });
    // The welcome tour starts on a new user's first project page and its
    // overlay takes the clicks meant for the dialog.
    await api.updateUserPreferences({
      userId: manager.data.id,
      hasCompletedWelcomeTour: true,
    });
    const newcomer = await api.createUser({
      name: `Access Newcomer ${ts}`,
      email: uniqueEmail("access-newcomer"),
      password,
      access: "USER",
    });
    const groupId = await api.createGroup(groupName);

    const context = await signInSecondaryContext(
      browser,
      baseURL!,
      managerEmail,
      password
    );
    const page = await context.newPage();
    const newcomerRow = page.getByTestId(
      `project-access-row-${newcomer.data.id}`
    );
    const openEditor = async () => {
      await page.getByTestId("project-access-edit-button").click();
      const dialog = page.getByTestId("project-access-dialog");
      await expect(dialog.getByTestId("project-access-users")).toBeVisible({
        timeout: 15000,
      });
      return dialog;
    };
    const save = async () => {
      await page.getByTestId("project-access-save-button").click();
      await expect(page.getByTestId("project-access-dialog")).toHaveCount(0, {
        timeout: 15000,
      });
    };

    try {
      await test.step("The manager reaches Access, and no other setting, from the menu", async () => {
        await page.goto(
          `${baseURL}/en-US/projects/settings/${managedProjectId}/access`
        );
        await expect(page.getByTestId("project-access-title")).toBeVisible({
          timeout: 15000,
        });
        await expect(page.locator("#settings-access-link")).toBeVisible();
        await expect(page.locator("#settings-integrations-link")).toHaveCount(
          0
        );
        await expect(page.getByTestId("project-access-admin-note")).toHaveCount(
          0
        );
        // The project's default gives every user their global role.
        await page
          .getByTestId("project-access-filter")
          .fill(newcomer.data.name);
        await expect(newcomerRow).toContainText("Project Default");
      });

      await test.step("Add an existing user with a specific role", async () => {
        const dialog = await openEditor();
        await dialog
          .getByTestId("project-user-access-add")
          .getByRole("combobox")
          .click();
        await page.getByPlaceholder("Add User").fill(newcomer.data.name);
        await page.getByRole("option", { name: newcomer.data.name }).click();
        await dialog
          .getByTestId(`project-user-access-select-${newcomer.data.id}`)
          .click();
        await page.getByRole("option", { name: testerRoleName }).click();
        await save();

        await expect(newcomerRow).toContainText(testerRoleName, {
          timeout: 15000,
        });
        await expect(newcomerRow).toContainText("User Override");
      });

      await test.step("Change that user's project role, but not to one that manages access", async () => {
        const dialog = await openEditor();
        // The manager's own grant carries the permission: only a system
        // administrator changes it.
        await expect(
          dialog.getByTestId(`project-user-access-locked-${manager.data.id}`)
        ).toBeVisible();
        await expect(
          dialog.getByTestId(`project-user-access-remove-${manager.data.id}`)
        ).toHaveCount(0);

        await dialog
          .getByTestId(`project-user-access-select-${newcomer.data.id}`)
          .click();
        await expect(
          page.getByRole("option", { name: reviewerRoleName })
        ).toBeVisible();
        await expect(
          page.getByRole("option", { name: managerRoleName })
        ).toHaveCount(0);
        await page.getByRole("option", { name: reviewerRoleName }).click();
        await save();
        await expect(newcomerRow).toContainText(reviewerRoleName, {
          timeout: 15000,
        });
      });

      await test.step("Grant a group a role, leaving its members alone", async () => {
        const dialog = await openEditor();
        await dialog.getByTestId("project-access-tab-groups").click();
        await dialog
          .getByTestId(`project-group-access-select-${groupId}`)
          .click();
        await page.getByRole("option", { name: testerRoleName }).click();
        await save();

        const reopened = await openEditor();
        await reopened.getByTestId("project-access-tab-groups").click();
        await expect(
          reopened.getByTestId(`project-group-access-select-${groupId}`)
        ).toContainText(testerRoleName);
        await reopened.getByTestId("project-access-cancel-button").click();
      });

      await test.step("Removing the user's own grant leaves the access the project default gives", async () => {
        const dialog = await openEditor();
        await dialog
          .getByTestId(`project-user-access-remove-${newcomer.data.id}`)
          .click();
        await save();
        await expect(newcomerRow).toContainText("Project Default", {
          timeout: 15000,
        });
        await expect(newcomerRow).not.toContainText(reviewerRoleName);
      });

      await test.step("The API refuses what the dialog does not offer", async () => {
        const response = await context.request.post(
          `${baseURL}/api/model/userProjectPermission/create`,
          {
            headers: sameOriginRequestHeaders(),
            data: {
              data: {
                userId: newcomer.data.id,
                projectId: managedProjectId,
                accessType: "SPECIFIC_ROLE",
                roleId: managerRoleId,
              },
            },
          }
        );
        expect(response.ok()).toBe(false);
        await page.reload();
        await page
          .getByTestId("project-access-filter")
          .fill(newcomer.data.name);
        await expect(newcomerRow).toContainText("Project Default", {
          timeout: 15000,
        });
      });

      await test.step("The same user cannot see or change access in another project", async () => {
        await page.goto(
          `${baseURL}/en-US/projects/settings/${otherProjectId}/access`
        );
        await expect(page.getByTestId("project-access-title")).toHaveCount(0, {
          timeout: 15000,
        });

        const headers = sameOriginRequestHeaders();
        const roster = await context.request.get(
          `${baseURL}/api/projects/${otherProjectId}/access`,
          { headers }
        );
        expect(roster.status()).toBe(403);

        const write = await context.request.post(
          `${baseURL}/api/model/userProjectPermission/create`,
          {
            headers,
            data: {
              data: {
                userId: newcomer.data.id,
                projectId: otherProjectId,
                accessType: "SPECIFIC_ROLE",
                roleId: testerRoleId,
              },
            },
          }
        );
        expect(write.ok()).toBe(false);
      });
    } finally {
      await context.close();
    }
  });

  test("a plain USER member cannot open the page", async ({
    api,
    browser,
    baseURL,
  }) => {
    const ts = uid();
    const email = uniqueEmail("access-user");
    const password = "Password123!";
    const projectId = await api.createProject(`E2E Access User ${ts}`);
    const member = await api.createUser({
      name: `Access User ${ts}`,
      email,
      password,
      access: "USER",
    });
    await api.assignUserToProject(member.data.id, projectId);

    const context = await signInSecondaryContext(
      browser,
      baseURL!,
      email,
      password
    );
    const page = await context.newPage();
    try {
      await page.goto(`${baseURL}/en-US/projects/settings/${projectId}/access`);
      // The page resolves project-admin authority server-side and 404s
      // everyone else, so neither the title nor any roster row renders.
      await expect(page.getByTestId("project-access-title")).toHaveCount(0, {
        timeout: 15000,
      });
      await expect(
        page.getByTestId(`project-access-row-${member.data.id}`)
      ).toHaveCount(0);

      const direct = await context.request.get(
        `${baseURL}/api/projects/${projectId}/access`,
        { headers: { "Sec-Fetch-Site": "same-origin" } }
      );
      expect(direct.status()).toBe(403);
    } finally {
      await context.close();
    }
  });
});
