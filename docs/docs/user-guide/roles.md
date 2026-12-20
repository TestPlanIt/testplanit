---
sidebar_position: 9
title: Roles
---

# Roles Administration

Roles define sets of permissions within TestPlanIt, controlling what actions users assigned to that role can perform (e.g., creating projects, editing test cases, managing users). This section covers how to manage these roles.

To access this page, enter the Administration area and select **Roles** from the left-hand navigation menu.

## Viewing Roles

The Roles page displays a table listing all defined roles (excluding those marked as deleted). Key features include:

- **Filtering**: Use the filter input to search for roles by name.
- **Loading More**: The list loads more roles automatically as you scroll if it is long; there are no page controls.
- **Columns**: The table includes columns for:
  - **Name**: The name of the Role.
  - **Default**: A switch indicating if this is the default Role assigned to new users. Only one role can be the default.
  - **Users**: The users who hold this Role as their global role.
  - **Groups**: The groups that hold this Role in a project.
  - **Projects**: The projects that use this Role, as their default role or as the role of a user or a group in the project.
  - **Actions**: Buttons to **Edit** or **Delete** the Role. (The default role cannot be deleted).

## Adding a New Role

1. Click the **Add Role** button located above the table.
2. A modal dialog will appear.
3. Enter a unique **Name** for the new Role (e.g., "Tester", "Test Lead", "Read Only").
4. Use the **Default** switch to designate this role as the default for new users. If another role is currently the default, setting this will automatically unset the default status for the other role. When no role is currently the default, the switch is locked on and the new role becomes the default.
5. In the **Permissions** table, tick the actions the role can perform on each Application Area. Every permission starts off; assign them deliberately.
6. Click **Submit** to create the role.

## Editing an Existing Role

1. Locate the Role you wish to modify in the table.
2. Click the **Edit** icon in the **Actions** column.
3. A modal dialog will appear. You can modify:
   - **Name**: Change the name of the Role.
   - **Default**: Change the default status (cannot be unset directly if it is the current default; set another role as default instead).
   - **Per-area permissions**: For every Application Area (see the list below), toggle which actions the role can perform — **Add/Edit**, **Delete**, **Complete**, **Read Sensitive**, and **Approve**. Not every column is meaningful on every row; the UI hides toggles that don't apply (for example, **Approve** only shows on Test Case Repository, Test Runs, and Sessions, and **Read Sensitive** only shows on the two Restricted Fields areas).
4. Click **Submit**. Changes apply immediately to every user who effectively holds this role on a project.

## Deleting a Role

Deleting a role marks it as inactive. A role that is still assigned cannot be deleted without choosing the role that takes its place. Everything assigned to the deleted role moves to the role you choose:

- users who have it as their global role
- users and groups who have it as their role in a project
- projects that use it as their default role
- open review requests assigned to it

A role that is not assigned anywhere is deleted without this choice.

:::warning Important
You cannot delete the **Default** Role. To delete the current default, you must first designate another role as the default.
:::

1. Locate the Role you wish to remove in the table.
2. Click the **Delete** icon in the **Actions** column. The button will be disabled if the role is the default.
3. A confirmation dialog will appear. If the role is still assigned, the dialog shows a warning and a list of the other roles: select the role that takes its place.
4. Click **Confirm Delete** to confirm.

# Roles

Roles define the permissions users have within the application and specific projects. TestPlanIt ships with two roles, `admin` (every permission on every area) and `user` (the default role), and administrators can create custom roles to fit their organization's needs.

## System Access Levels

Every user has one system access level, separate from their role:

- **Admin:** Full access to all application settings and all projects.
- **Project Admin:** Full access to administrative functions for a project to which the user has access.
- **User:** Standard access. Can view and interact with every project whose default access is not **No Access**, plus any project they are added to. See [Project Access Control](./projects.md#project-access-control).
- **No Access:** The user's access to the system is revoked. The user can log in, but not interact with any projects.

Users who register themselves receive the **Default Access Level** set in the **Registration Settings** card under **Administration -> Authentication -> Authentication**, which is **No Access** unless an administrator changes it.

## Custom Roles

Administrators can create custom roles under **Administration -> Roles**. This allows for granular control over what users can do.

## Project Permissions and Application Areas

When a user is assigned to a project, they are also assigned a project-specific role for that project. This role determines their access level within different functional areas of the project, known as **Application Areas**.

:::info Application Areas
**Application Areas** defined in the system include:

- **Documentation**: Creating and editing project documentation.
- **Milestones**: Creating, editing, and deleting project milestones.
- **Test Case Repository**: Creating, editing, deleting, and organizing test case folders and test cases.
- **Test Case Restricted Fields**: Editing restricted field values on test cases (the server refuses a changed restricted value without it, in the app and through the API; a new test case, an imported one, or an applied AI suggestion then leaves restricted fields as they were), and (via the role's `Read Sensitive` grant on this area) viewing sensitive parameter values in datasets attached to test cases.
- **Test Runs**: Creating, Editing and Deleting active test runs.
- **Closed Test Runs**: Deleting completed/archived test runs.
- **Test Run Results**: Recording and managing results for test cases within a run.
- **Test Run Result Restricted Fields**: Recording restricted field values on test run results (the server refuses a changed restricted value without it, in the app and through the API), and (via the role's `Read Sensitive` grant on this area) viewing sensitive parameter values on iteration results, matrix cells, matrix CSV exports, and the auto-prefilled body when linking an external issue from a failed iteration.
- **Automated Execution**: Starting, retrying, and cancelling automated executions on a CI provider.
- **Failure Patterns**: Setting the root cause of, resolving or ignoring, and linking issues to [failure patterns](./failure-patterns.md). Linking an issue also needs Add/Edit on **Issues**.
- **Sessions**: Creating and managing active test sessions.
- **Sessions Restricted Fields**: Recording restricted field values on sessions and session results. The server refuses a changed restricted value without it, in the app and through the API.
- **Closed Sessions**: Deleting completed/archived test sessions.
- **Session Results**: Recording and Managing results for test cases within a session.
- **Tags**: Creating new tags. Tags are shared by every project, so a user with this in at least one project can create a tag. Putting an existing tag on a test case, run or session follows that item's own Add/Edit.
- **Shared Steps**: Managing shared test step groups.
- **Datasets**: Creating and editing datasets and their rows: shared datasets, and the data rows of a parameterized test case. Delete removes a shared dataset.
- **Issues**: Creating issues, and linking them to or unlinking them from test cases, test runs, results, sessions, milestones and failure patterns (Add/Edit only). Linking also needs Add/Edit on the item the issue is attached to. Linking a requirement follows that item's permission alone. The server refuses these without it, in the app and through the API.
- **Reporting**: Reports and analytics.
- **Project Administration**: Project administration. Add/Edit on this area makes the role a [project admin](./permissions-guide.md#project-admins) role.
- **Alerts**: Creating [alerts](./alerts.md) in the project and editing, pausing and deleting the ones you created (Add/Edit only). Anyone can follow or leave an alert themselves; project administrators manage every alert and other users' subscriptions.
- **Project Access Control**: Adding users to a project, changing a user's or group's role there, and removing them, from the project's [Access](./projects/settings/access.md) page (Add/Edit only). It applies in the projects where the user holds the role. Project administrators need it too; only system administrators can change access without it. No role has it until a system administrator turns it on, the built-in `admin` role included, and a user who has it cannot hand out roles that include it or **Project Administration**.
  :::

Each role defines specific permissions (e.g., Add/Edit, Delete, Complete, Read Sensitive, Approve) for these areas.

**Add/Edit** and **Delete** are separate, in the app and through the API:

- **Add/Edit** lets a role create and change items in the area. It does not let the role delete them.
- **Delete** lets a role delete items in the area: milestones, test cases and folders, test runs, sessions, session results, shared step groups and datasets. It does not let the role create or change them.
- A completed test run or session is deleted with **Delete** on **Closed Test Runs** or **Closed Sessions**, not with **Delete** on **Test Runs** or **Sessions**.
- A test run result is deleted from its edit dialog. That takes **Delete** on **Test Run Results** and the right to change the result: **Add/Edit** on **Test Run Results**, or being the run's creator or the case's assignee.
- Removing a test case from a test run deletes the results recorded for it in that run, so it takes **Delete** on **Test Run Results** when the case has results. A case with no results is removed with **Add/Edit** on **Test Runs**.
- Moving test cases to another project deletes them from the project they leave, so it takes **Delete** on the **Test Case Repository** there. Copying, and moving between folders of one project, take **Add/Edit**.
- Merging duplicate test cases deletes the case that is not kept, so it takes **Delete** on the **Test Case Repository** as well as **Add/Edit**.

System administrators and project administrators can delete in every area.

**Complete** is offered on **Test Runs**, **Sessions** and **Milestones**. It needs **Add/Edit** on the same area, because completing a test run, a session or a milestone is a change to it. The role editor keeps the two together: turning **Complete** on turns **Add/Edit** on, turning **Add/Edit** off turns **Complete** off, and a notice says which switch was changed for you. A role saved earlier with **Complete** and without **Add/Edit** keeps its settings, and cannot complete until **Add/Edit** is turned on.

The `Read Sensitive` permission is only honored on the **Test Case Restricted Fields** and **Test Run Result Restricted Fields** areas, where it controls whether the role can view sensitive parameter values; the other areas ignore it. Without this grant, sensitive values render as `••••••` in dataset rows and iteration cells, and as `[REDACTED]` in the issue-prefill body and CSV exports. The grant follows the role that applies to the user in the project being viewed (their own setting there, then a group's, then the project default), so a user can see sensitive values in one project and not in another. Project administrators do not get it automatically.

The `Approve` permission is only honored on the **Test Case Repository**, **Test Runs**, and **Sessions** areas (approval is meaningless outside the three review-relevant scopes, so the UI hides the toggle on every other area row). It gates eligibility under [Review & Approval](./review-approvals.md): only users whose effective project role grants `Approve` on the entity's area appear in the assignee picker, the `requestReview` server action rejects mismatched assignees with a typed error, and the same check runs again at decision time on the reviewer's side. System administrators (access = `ADMIN`) bypass the decision-time check so they can always unblock stalled reviews — but they still only appear as eligible assignees if their role grants `Approve` for the area.

**Example:** A "Tester" role might have `Add/Edit` permissions for `TestRunResults` and `SessionResults` but not for `TestCaseRepository` and `Milestones`.

The specific permissions granted by each role are configured when the role is created or edited in the **Administration -> Roles** section. When viewing different parts of a project, the UI will adapt based on the user's permissions for that specific Application Area (e.g., hiding "Edit" or "Delete" buttons, disabling drag-and-drop).

## Effective Project Permissions Hierarchy

A user's final permissions within a specific project are determined by a hierarchy, ensuring the most specific assignment takes precedence:

1. **User-Specific Project Role:** If a user has been explicitly assigned a specific role _for that project_ (under **Users** in the **Access** section of **Administration -> Projects -> Edit**), that role's permissions are used, overriding all other settings.

2. **Group-Specific Project Role(s):** If the user hasn't been assigned a specific role directly, the system checks the groups they belong to. If one or more of their groups have been assigned a specific role _for that project_ (under **Groups** in the **Access** section of **Administration -> Projects -> Edit**), that role is used. If several groups have one, the first one found is used; the most permissive role is not picked automatically. Otherwise, a group set to **User's Global Role** applies the user's own global role.

3. **Project Default Role:** If neither the user nor their groups have a specific role assigned for the project, the system checks the project's **Default Project Access** (in the **Access** section of **Administration -> Projects -> Edit**):
   - If the default access is set to a role, that role is used.

4. **User's Global Role:** If none of the above apply (e.g., the project's default access is set to **"Use Global Role"**, the default for new projects), the user's _global_ role (assigned in **Administration -> Users**) determines their permissions within the project.

5. **No Access:** If the project's default access is set to **"No Access"** and the user hasn't been granted access via steps 1 or 2, they will not have access to the project.

This hierarchy allows administrators flexible control, from broad default access based on global roles to highly specific overrides for individual users or groups within particular projects.
