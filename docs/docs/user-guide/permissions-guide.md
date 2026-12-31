---
title: Permissions Guide
sidebar_position: 17
---

# Permissions Guide

TestPlanIt uses a sophisticated multi-level permission system that combines system-wide access levels, project-specific permissions, role-based access control, and group assignments. This guide explains how permissions work and how to configure them effectively.

## Overview

TestPlanIt's permission model has four layers:

1. **System Access Levels** - Global access tiers for all users (`ADMIN`, `PROJECTADMIN`, `USER`, `NONE`)
2. **Roles** - Named sets of permissions across application areas (e.g., can add/edit test cases, can delete test runs)
3. **Groups** - Collections of users that can be assigned project-level access in bulk
4. **Project Access Control** - Per-user or per-group overrides that determine which role applies in each project

These layers work together to provide flexible, secure access control across the entire application.

## System Access Levels

Every user has a system-wide access level that determines their baseline permissions across TestPlanIt.

### Access Level Hierarchy

#### ADMIN (System Administrator)

**Capabilities**:

- Full access to all features and data
- Manage all users, groups, and system settings
- Access all projects regardless of assignment
- Configure system-wide settings (statuses, workflows, templates, fields)
- Manage integrations and SSO configuration
- View and modify all data
- Cannot be restricted by project-level permissions

**Use Cases**:

- IT administrators
- Platform owners
- System maintenance personnel

**Permissions**:

- All administrative functions
- All project access automatically
- Override all permission restrictions
- User management
- System configuration

#### PROJECTADMIN (Project Administrator)

**Capabilities**:

- Manage projects they are assigned to
- Configure project settings (integrations, webhooks, AI models, advanced settings, shares)
- View who can access their projects under **Settings → Access**
- Full access to content within assigned projects
- View the [audit log](./audit-logs.md#viewing-a-projects-activity) for assigned projects

**Use Cases**:

- Team leads
- Project managers
- Department heads

**Permissions**:

- Manage assigned projects
- Configure project settings
- Full access to project data
- Cannot access system-wide administration, such as creating projects
- Changes who can access a project only when their role there grants [**Project Access Control**](#managing-a-projects-access)
- Cannot manage users

#### USER (Standard User)

**Capabilities**:

- Access projects they're assigned to
- Create and modify test content
- Execute tests and record results
- View and use assigned projects
- Basic collaboration features

**Use Cases**:

- Testers
- QA engineers
- Developers
- Contributors

**Permissions**:

- Access assigned projects
- Create test cases, runs, sessions
- Record test results
- Comment and collaborate
- Cannot create projects
- Cannot manage users
- Cannot access system settings

#### NONE (No Access)

**Capabilities**:

- Cannot access any functionality
- Account exists but is inactive
- Can log in but sees no content: no project, no other user, and none of the instance's lists, whatever project roles, groups or assignments the account still has
- Can open its own profile and change its own password, two-factor settings and preferences
- Its API tokens are refused
- Receives no new notifications except [system announcements](./system-announcements.md) and What's New after an upgrade; the notifications it already has stay in its list

**Use Cases**:

- Suspended accounts
- Pending activation
- Disabled users

**Permissions**:

- No project access
- No content access
- Read-only or no access to dashboard

**Setting Access Levels**:

- An ADMIN can set a user's access level manually: navigate to **Administration** > **Users**, edit the user, and select an access level. No further step is needed, though an already–signed-in user may keep their previous access for up to a minute — see [How Quickly Changes Take Effect](#how-quickly-changes-take-effect).
- Access levels can also be assigned **automatically by group role mapping** — a group carries a mapped tier (User, Project Admin, or Admin) that its members inherit, highest-wins, with a configurable fallback default. See [Role mapping](./scim.md#role-mapping) and [Groups → Mapped access tier](./groups.md#mapped-access-tier).
- If your identity provider asserts a `roles` attribute, a **role mapping takes precedence over group mapping** — a user given a mapped role receives that tier even when a group would grant more. See [Map an IdP role to an access tier](./scim.md#map-an-idp-role-to-an-access-tier).
- Editing the access level of a user who is governed by group mapping switches them to manual control.

## Project Access Control

Projects can be configured with different access models to control who can view and modify content.

:::warning By default, every project is open to every user
New projects are created with the default access type **GLOBAL_ROLE** (shown as **Use Global Role**), so every user with access level `USER` or higher can access them with the permissions of their own global role. Adding users or groups to a project does not hide it from anyone else.

To restrict a project to specific people, go to **Administration > Projects**, click **Edit** on the project, set **Default Project Access** to **No Access** in the **Access** section, then add the people who need access under **Users** and/or **Groups**. See [Scenario 2: Confidential Project](#scenario-2-confidential-project).
:::

### Project Access Types

#### GLOBAL_ROLE (Default)

**Behavior**: Every user can access the project, with the permissions of their own global role. New projects use this setting unless you choose another.

**When to Use**:

- Standard project access model
- Role-based permissions needed
- Most common configuration

**Access Rules**:

- Users with access level USER or higher can access
- Permissions determined by their global role
- Can be overridden with specific permissions
- Group assignments still apply

#### SPECIFIC_ROLE

**Behavior**: Every user works with the project's configured default role

**When to Use**:

- Projects where everyone should have the same, project-defined capabilities regardless of their global role
- Standardizing a project's permissions (e.g. a read-only-by-default reference project)

**Access Rules**:

- All users with access level USER or higher can access
- Permissions come from the project's **Default Role**, not each user's global role
- Must have a default role configured
- Explicitly assigned users and groups can still be given different roles, which take precedence for them

:::warning SPECIFIC_ROLE does not make a project private
Every user except those with access level `NONE` (or an explicit NO_ACCESS permission) can access the project with the default role's permissions. To restrict a project to specific people, set the default access type to **NO_ACCESS** and add explicit user or group grants.
:::

#### NO_ACCESS

**Behavior**: As a project's default access type, makes the project private; as a per-user permission, explicitly denies that user

**When to Use**:

- **As the project default**: confidential or restricted projects — only the project creator, explicitly assigned users and groups, and administrators can access
- **As a per-user permission**: revoke access for specific individuals, temporary access removal, overriding inherited permissions

**Access Rules**:

- A per-user NO_ACCESS permission denies that user regardless of every other grant — including being the project's creator, group access, and default access. It has no effect on a system administrator, who keeps access to every project
- A NO_ACCESS project default grants nothing implicitly; access requires an explicit user grant, group grant, or project assignment
- System Administrators (access level `ADMIN`) are **not** affected by NO_ACCESS — they always have full access

### Configuring Project Access

**Setting Default Access Type**:

1. Go to **Administration > Projects** and click **Edit** on the project
2. In the **Access** section, select **Default Project Access**:
   - **Use Global Role** (`GLOBAL_ROLE`, the default — everyone uses their own global role)
   - A role name, such as _Tester_ (`SPECIFIC_ROLE` — everyone uses that role)
   - **No Access** (`NO_ACCESS` — private, explicit grants only)
3. Click **Save**

**Managing Project Members**:

1. Go to **Administration > Projects** and click **Edit** on the project
2. Open the **Access** section. Under **Users**, use **Add User** to add users, and set each user's **Project Access** (**Project Default**, **No Access**, **User's Global Role**, or a specific role)
3. Under **Groups**, set each group's **Project Access**
4. Remove users to revoke access they were given here
5. Click **Save**

Adding members only restricts the project when **Default Project Access** is **No Access**. With any other default, everyone else can still access the project.

## Roles and Permissions

Roles define what actions users can perform within projects. TestPlanIt uses application areas to organize permissions.

### Application Areas

Permissions are granted per application area. The complete list of areas is:

- **Documentation** - Creating and editing project documentation
- **Milestones** - Creating, editing, and deleting project milestones
- **TestCaseRepository** - Creating, editing, deleting, and organizing test case folders and test cases (including test steps)
- **TestCaseRestrictedFields** - Editing restricted field values on test cases, and viewing sensitive parameter values in shared/owner-bound datasets attached to test cases (see [Parameterized Test Cases](./projects/parameterized-test-cases.md))
- **TestRuns** - Creating, editing, and deleting active test runs, including locking a run's composition
- **ClosedTestRuns** - Deleting completed or archived test runs
- **TestRunResults** - Recording and managing results for test cases within a run (works even when the run's composition is locked)
- **TestRunResultRestrictedFields** - Recording restricted field values on test run results, and viewing sensitive parameter values on iteration results, matrix cells, matrix exports, and the issue-prefill body when linking an external issue from a failed iteration (see [Parameterized Test Cases](./projects/parameterized-test-cases.md))
- **AutomatedExecution** - Starting, retrying, and cancelling automated executions on a CI provider. Recording the results still requires `TestRunResults` Add/Edit; starting one from the repository also requires `TestRuns` Add/Edit because it creates or extends a run
- **FailurePatterns** - Setting the root cause, resolving or ignoring, taking notes on, linking issues to (with `Issues` Add/Edit), and quarantining the test cases of [failure patterns](./failure-patterns.md). Seeing patterns needs only project access; the project's Failure Patterns settings stay with project admins and the Root Causes catalogue with system admins
- **Sessions** - Creating and managing active test sessions
- **SessionsRestrictedFields** - Recording restricted field values on test sessions
- **ClosedSessions** - Deleting completed or archived test sessions
- **SessionResults** - Recording and managing results for test cases within a session
- **Tags** - Creating new tags
- **SharedSteps** - Managing shared test step groups
- **Datasets** - Creating and editing datasets and their rows: shared datasets, and the data rows of a parameterized test case
- **Issues** - Creating issues, and linking them to or unlinking them from test cases, test runs, results, sessions, milestones and failure patterns. See [Issues](#issues)
- **Reporting** - Reports and analytics
- **Project Administration** (`Settings`) - Project administration. **Add/Edit** on this area makes the role a _project admin_ role — see [Project admins](#project-admins).
- **Alerts** - Creating [alerts](./alerts.md) in the project and editing, pausing and deleting the ones you created. Every user can follow or leave an alert on their own; managing other users' alerts and subscriptions is project-admin work
- **Project Access Control** (`ProjectAccessControl`) - Changing who can access the project: adding and removing users, and setting the role of a user or a group, on the project's [Access](./projects/settings/access.md) page. See [Managing a project's access](#managing-a-projects-access)

:::note Unlocking a run's composition requires the creator or project admin
Any user with the `TestRuns` **Add/Edit** permission can **lock** a run's composition, but **unlocking** is restricted to the run's **creator** or a [project admin](#project-admins). See [Composition lock](./projects/run-details.md#composition-lock).
:::

:::note Milestone sync actions require project admin
Most milestone actions follow the `Milestones` area's **Add/Edit** permission as described above, including editing milestone fields. Linking or unlinking an individual issue also needs `Issues` **Add/Edit**, unless the issue is a requirement. A few actions that reach out to the external tracker instead require [project admin](#project-admins) status, regardless of the acting user's `Milestones` permission:

- **Import from Jira**
- **Sync now**
- **Unlink from Jira**
- **Import & link** (the member-issues overflow panel)

See [Milestone Details](./projects/milestone-details.md) and [Milestones](./projects/milestones.md) for where these actions appear.
:::

### Issues

**Add/Edit** on the `Issues` area is what lets a user create an issue and link or unlink one. It applies in the project where the user holds the role, and to every place an issue can be attached: test cases, test runs, test run results and their steps, sessions, session results, milestones and failure patterns.

- **Both permissions are needed.** Linking an issue to a test run takes `Issues` Add/Edit and `TestRuns` Add/Edit; the same goes for each other item and its own area.
- **Without it the issue list is read-only.** The linked issues are shown, with no control to add or remove one, and the **Create New Issue** button is hidden. Saving the item leaves its issue links as they are.
- **Requirements are separate.** Linking a requirement to a test case follows `TestCaseRepository` Add/Edit, and a requirement linked to a milestone or a run follows that item's permission. `Issues` Add/Edit is not needed for them.
- **Imports and generated cases.** A CSV import, the Generate Test Cases wizard and staged cases create the test cases and leave out the issue links, with a warning on the CSV rows that named an issue. The bulk create API fails the cases that name an issue. The Jira panel saves its cases linked to the Jira issue, so its **Generate Test Cases** button is hidden.
- **Recording a failure in a project that requires a linked issue.** A user without `Issues` Add/Edit cannot link one, so they cannot record a failed result there. Give testers `Issues` Add/Edit in such projects.
- **The API follows the same rule.** A request that creates, links or unlinks an issue without the permission is answered with 403.

### Permission Types

For each application area, roles can have:

- **canAddEdit** - Create and modify items
- **canDelete** - Delete items
- **canClose** - Mark items as complete/closed. On the **TestRuns**, **Sessions** and **Milestones** areas this is enforced on the write itself, not only by hiding the button — see [Completing runs and sessions](#completing-runs-and-sessions).
- **canReadSensitive** - View values otherwise masked as `••••••` or `[REDACTED]`. Honored by the **TestCaseRestrictedFields** and **TestRunResultRestrictedFields** areas; the other areas ignore it. Without this grant on the right area, a user sees `••••••` in dataset rows / iteration cells and `[REDACTED]` in the issue prefill body and matrix exports. The server applies the mask to everything such a user reads, the REST API included, so the values are not obtainable with their API token either. The grant follows the role that applies to the user in the project being viewed, so a user can see sensitive values in one project and not in another; being a project administrator does not grant it.
- **canApprove** - Eligible to be assigned as a reviewer and to decide review requests in the Review & Approval feature. Honored on the **TestCaseRepository**, **TestRuns**, and **Sessions** areas; the other areas ignore it.

### Completing runs and sessions

Marking a test run or a session **completed** is treated as a privileged, one-way act — a completed run or session is frozen and cannot be reopened in the app — so **canClose** on the matching area is checked on the server every time the completed flag changes, not just when deciding whether to draw the **Complete** button.

This has three consequences worth knowing:

- **Complete goes with Add/Edit.** Completing a run or a session is a change to it, so the role also needs **canAddEdit** on the same area. The [role editor](./roles.md) turns Add/Edit on when Complete is turned on.
- **Every route is covered.** The check applies to the write itself, so it holds for the UI, the [public API](../api-reference.md), the SDKs, and the MCP server alike. Holding **canAddEdit** on Test Runs does not let an integration complete a run through the API.
- **Users see a clear refusal.** If a user's permissions changed while they had a page open, the **Complete** dialog reports that they do not have permission rather than appearing to do nothing.
- **Milestones have the same switch.** A role completes or reopens a milestone with **canClose** on **Milestones**, which the role editor shows as **Complete** and pairs with Add/Edit like the other two.
- **Completing a milestone needs its own grants.** Milestone completion optionally cascades into the milestone's test runs and sessions. Each half of that cascade requires **canClose** on **that** area — **canClose** on Milestones alone is not a side door into closing runs. If a user can close the milestone but not its runs, the milestone still completes and a message tells them which half was left open, so the runs can be closed by someone who holds the permission. (When [review gates](./review-approvals.md#milestone-completion) block a cascade, the behavior is different: the whole cascade is rolled back.)

### Managing Roles

TestPlanIt ships with two roles — `admin` (every permission on every area) and `user` (the default role) — and administrators create more in **Administration** > **Roles**. Two role concepts carry special behavior:

- **The default role** - one role can be marked as the default. Newly provisioned users (including SCIM-provisioned accounts) receive it automatically, and it cannot be deleted while it is the default.
- **Project admin roles** - any role with **Add/Edit** on the **Project Administration** area. See [Project admins](#project-admins).

### Project admins

A user is a **project admin** of a project when any of these hold:

- They have `ADMIN` system access.
- They have `PROJECTADMIN` system access and are assigned to the project.
- They created the project.
- Their effective role on the project has **Add/Edit** on the **Project Administration** area.

The effective role is whatever the [precedence ladder](#resolution-order) resolves for that user on that project — a user-specific role, a group's role, the user's global role, or the project's default role. So a role with **Project Administration** Add/Edit grants project-admin authority however it reaches the user, including through a group.

Project admins hold **Add/Edit**, **Delete** and **Complete** on every application area of that project except **Project Access Control**, see **Settings** and the project audit log in the project menu, and can perform the admin-gated actions: milestone sync, unlocking a run's composition, managing share links and webhooks, and editing project settings. Who can access the project is not among them: neither its users and groups (see below) nor its default access, which only a system administrator changes. **Approve** and **Read Sensitive** are not included either: a project admin reviews or sees sensitive values only when a role grants it.

### Managing a project's access

Changing who can access a project is a permission of its own. A user can add and remove a project's users, and set the role of a user or a group there, when either of these holds:

- They have `ADMIN` system access.
- Their effective role on the project has **Add/Edit** on the **Project Access Control** area.

Being a project admin does not include it: a project's creator, an assigned `PROJECTADMIN`, and a role with **Project Administration** Add/Edit see who has access but cannot change it unless their role on that project also grants **Project Access Control**.

The permission applies project by project. A user whose role grants it in one project and not in another changes access only in the first.

No role has the permission until a system administrator turns it on in the role editor. That includes the built-in `admin` role, on a new installation and after an upgrade.

It covers ordinary project access. These stay with system administrators (`ADMIN`):

- **Handing out project administration or access control.** A user with the permission cannot give anyone, themselves included, a role that has **Add/Edit** on **Project Administration** or **Project Access Control**, and cannot change or remove a user's or group's access that carries such a role. Granting **User's Global Role** counts when the user's own global role is such a role; for a group, when any member's global role is.
- **System project administrators.** Adding a user with `PROJECTADMIN` system access to a project, or removing one, takes a system administrator, because that membership makes them the project's administrator.
- **The project's default access.** The default access type and default role are changed only by a system administrator, under **Administration > Projects**. Project admins cannot change them.
- **Group access created by a SCIM mapping**, which the mapping owns.
- Roles and their permissions, groups and their members, and users' system access and global role.

Only active users whose system access is not `NONE` can be added to a project by someone who is not a system administrator.

Changes are made on the project's [**Settings → Access**](./projects/settings/access.md) page.

This is how a user with `USER` system access administers one project while holding an ordinary role on others: give them a role with **Project Administration** Add/Edit on the project they administer, and any other role elsewhere.

### Example Role Patterns

Roles you may want to create:

#### Project Admin

- **Add/Edit** on **Project Administration**, which makes the role a [project admin](#project-admins) role
- Full access to all application areas
- Add **Add/Edit** on **Project Access Control** if the role should also [manage the project's access](#managing-a-projects-access)
- Recommended for project leads

#### Manager

- Can add/edit in most areas
- Can close items (runs, sessions, milestones)
- Cannot delete critical data
- Good for team leads

#### Contributor

- Can add/edit test content
- Can record test results
- Cannot delete or close
- Standard role for team members

#### Tester

- Can add/edit repository and test runs
- Can record test results
- Limited administrative access
- Focused on test execution

#### Guest (Read-Only)

- Can view content
- Cannot add, edit, or delete
- Cannot record results
- For stakeholders and viewers

### Creating Custom Roles

1. Navigate to **Administration** > **Roles**
2. Click **Add Role**
3. Enter role name
4. For each application area, toggle:
   - **Add/Edit**
   - **Delete**
   - **Complete**
   - **Read sensitive** (Restricted Fields areas only)
   - **Approve** (Test Case Repository, Test Runs, and Sessions only)
5. Click **Submit**
6. Assign to users in projects

### Role Assignment

Roles can be assigned at multiple levels:

1. **Globally** - Every user has a system-wide default role (set in **Administration > Users**)
2. **Per-Project (User)** - A user can be given a specific role for a project (set under **Users** in the **Access** section of **Administration > Projects > Edit**)
3. **Per-Project (Group)** - A group can be given a specific role for a project (set under **Groups** in the **Access** section of **Administration > Projects > Edit**)

**Effective Role Resolution** (highest to lowest priority):

1. System `ADMIN` access level → full permissions everywhere, role is irrelevant
2. System `PROJECTADMIN` access level → full permissions on projects they are assigned to (an explicit NO_ACCESS permission still denies them); on other projects the steps below decide, as for any user
3. Explicit user-project permission with `SPECIFIC_ROLE` → uses the assigned project role
4. Explicit user-project permission with `GLOBAL_ROLE` → uses the user's global role
5. Group-project permission with `SPECIFIC_ROLE` → uses the group's assigned project role
6. Group-project permission with `GLOBAL_ROLE` → uses the user's own global role
7. Project default access with `SPECIFIC_ROLE` → uses the project's default role
8. Project default access with `GLOBAL_ROLE` → uses the user's global role
9. No match → access denied

:::note Access grants are additive
The order above determines **which role** applies when several grants exist. Access itself is additive across paths — holding an explicit grant with a weaker role does not remove capabilities available through a group grant. The only way to take access away from a specific user is an explicit **NO_ACCESS** permission; a weaker role grant is not a denial.
:::

## Group-Based Permissions

Groups provide an efficient way to manage permissions for teams.

### Group Structure

**Creating Groups**:

1. Navigate to **Administration** > **Groups**
2. Click **Add Group**
3. Name the group (e.g., "QA Team", "Engineering")
4. Add users to the group
5. Save

**Assigning Groups to Projects**:

1. Go to **Administration > Projects** and click **Edit** on the project
2. Open the **Access** section and find the group under **Groups**
3. Set the group's **Project Access**: **Project Default**, **User's Global Role** (`GLOBAL_ROLE`), or a specific role (`SPECIFIC_ROLE`). A group only grants access; to deny a person, set **No Access** on the user
4. Click **Save**

### Group Permission Behavior

- **All group members inherit** the group's project permissions
- **Individual user permissions decide the role first** - if a user has an explicit project permission, it determines their effective role before any group grant is considered. Grants remain additive: an explicit grant with a weaker role is not a denial (use NO_ACCESS to deny)
- **Multiple groups** - If a user belongs to multiple groups with access to the same project, the first group with a `SPECIFIC_ROLE` assignment is used
- **NO_ACCESS denial** on a user overrides group permissions
- **Groups with GLOBAL_ROLE** - Each group member uses their own global role for permissions in that project
- **Groups with SPECIFIC_ROLE** - All group members share the same assigned role for that project; if a member also belongs to a GLOBAL_ROLE-granted group, the SPECIFIC_ROLE grant decides their role

:::note
The project permissions described here are assigned **per project** under **Groups** in the **Access** section of **Administration > Projects > Edit**. The **Admin > Groups** page can also grant a group access on specific projects — see [Per-project access](./groups.md#per-project-access) — which materializes into the same group permission rows described above and resolves through the same precedence ladder. Separately, a group's **Mapped Access Tier** drives members' _global_ access level (see [Role mapping](./scim.md#role-mapping)) rather than any per-project role.
:::

### Use Cases

**Department Access**:

```text
Group: "QA Department"
Projects: All testing projects
Role: Tester
Access Type: GLOBAL_ROLE
```

**Project Team**:

```text
Group: "Project Phoenix Team"
Projects: Project Phoenix only
Role: Contributor
Access Type: SPECIFIC_ROLE
```

**Stakeholders**:

```text
Group: "Executives"
Projects: All projects
Role: Guest (Read-Only)
Access Type: GLOBAL_ROLE
```

## Permission Resolution

Understanding how TestPlanIt resolves permissions when multiple rules apply:

### Resolution Order

1. **System Admin Check**
   - If user has ADMIN access level → Full access to everything
   - Overrides all other rules, including NO_ACCESS

2. **Explicit NO_ACCESS Denial**
   - If user has a NO_ACCESS permission for the project → Access denied
   - Overrides the project creator, group, and default access

3. **System Project Admin Check**
   - If user has PROJECTADMIN access level and is assigned to the project → Full permissions on that project
   - On projects they are not assigned to, the checks below decide, as for any user

4. **Project Creator Check**
   - If user created the project → Full project access

   The effective role resolved by the remaining steps is then checked for **Add/Edit** on **Project Administration**; if it has it, the user is a [project admin](#project-admins) with full permissions on that project.

5. **Explicit User Permission**
   - Check user-specific project permission
   - Decides the effective role before group and defaults

6. **Group Permission**
   - Check if user is in groups with project access
   - A `SPECIFIC_ROLE` grant applies the group's assigned role; a `GLOBAL_ROLE` grant applies each member's own global role
   - If multiple groups have access, the first group with a `SPECIFIC_ROLE` assignment is used

7. **Project Default Access**
   - Apply project's default access type
   - Use default role if configured

8. **System Default**
   - If no other rules match → Deny access

### Permission Examples

**Example 1: Simple Access**

```text
User: John (access level: USER)
Global Role: Tester
Project: Default Access Type = GLOBAL_ROLE

Result: John can access, with Tester permissions
```

**Example 2: Specific Role Override**

```text
User: Sarah (access level: USER)
Global Role: Tester
Project: Sarah explicitly assigned a role with Project Administration Add/Edit

Result: Sarah is a project admin of this project (overrides global role)
```

**Example 3: Group Access**

```text
User: Mike (access level: USER, no individual assignment)
Group: "QA Team" (assigned to project with Contributor role)
Project: Default Access Type = SPECIFIC_ROLE

Result: Mike can access via group, with Contributor permissions
```

**Example 4: NO_ACCESS Denial**

```text
User: Jane (access level: PROJECTADMIN)
Project: Jane explicitly set to NO_ACCESS

Result: Jane cannot access, despite being a PROJECTADMIN
```

**Example 5: Multiple Groups**

```text
User: Alex
Group 1: "Testers" → SPECIFIC_ROLE with Tester role
Group 2: "Managers" → SPECIFIC_ROLE with Manager role
Project: Both groups assigned

Result: Alex gets the role from whichever group permission is evaluated first
(the system does not automatically pick the most permissive role)
```

:::tip
To ensure predictable results, avoid assigning a user to multiple groups with different `SPECIFIC_ROLE` assignments on the same project. Instead, assign the user an explicit project-level permission to override group access.
:::

### How Quickly Changes Take Effect

To keep permission checks off the database on every request, TestPlanIt caches each user's resolved list of accessible projects for **60 seconds**. Saving a change that affects it in TestPlanIt clears that cache, so those changes apply on the next request. A change that reaches the database another way waits for the cache to expire.

**Takes effect on the user's next request**

- Granting or revoking a project permission, for a user or for a group
- Adding or removing a project assignment
- Changing a project's default access type or default role
- Adding or removing a user from a group in **Administration > Groups**
- Changing a role's permissions, or deleting a role
- Deactivating a user account. The active check is read from the database on every request and is never cached. This also holds for requests made with the account's API tokens.
- Changing a user's password, which invalidates their existing sessions.

**Can take up to 60 seconds**

- Group membership and group project access that arrive from your identity provider through [SCIM](./scim.md)
- Changing a user's system access level
- Any change in the first list, if the cache could not be reached when it was saved

:::caution
When access needs to be gone **now** — a departing employee, a suspected compromise — deactivate the account. Deactivation is read from the database on every request, so it does not depend on the cache at all. Tidy up the permissions afterwards.
:::

:::note
Logging out and back in refreshes browser state, but it does not clear this cache. For a change that can lag, a user who signs back in within the window can still be served the previous project list until it expires.
:::

## Common Permission Scenarios

### Scenario 1: New Employee Onboarding

**Goal**: Give new QA engineer access to testing projects

**Steps**:

1. Create user account
2. Set access level to USER
3. Assign global role: Tester
4. Add to group: "QA Team"
5. Group provides access to relevant projects

**Result**: User can access and test assigned projects

### Scenario 2: Confidential Project

**Goal**: Restrict project to specific team

**Steps**:

1. Create the project (or open an existing one from **Administration > Projects** and click **Edit**)
2. Set **Default Project Access** to **No Access** — without this step, every user can still access the project
3. Under **Users**, add team members with the appropriate role
4. Or, under **Groups**, give a dedicated group access

**Result**: Only the project creator, assigned users and groups, and administrators can access

### Scenario 3: Temporary Contractor

**Goal**: Grant limited access for external contractor

**Steps**:

1. Create user account
2. Set access level: USER
3. Assign global role: Guest (Read-Only)
4. Add to specific projects with Guest role
5. Set expiration reminder

**Result**: Contractor has view-only access

### Scenario 4: Department Migration

**Goal**: Move team between projects

**Steps**:

1. Create new group: "Team Alpha"
2. Add all team members
3. Assign group to new projects
4. Remove from old projects
5. One change updates entire team

**Result**: Efficient team management

### Scenario 5: Revoking Access

**Goal**: Remove access for departing employee

**Steps**:

1. Navigate to user management
2. Option A: Set access level to NONE
3. Option B: Set NO_ACCESS for all projects
4. Option C: Deactivate account
5. Remove from groups

**Result**: User has no access

**If the removal is urgent, start with Option C.** Deactivating the account applies on the user's very next request, because the active check is never cached. Options A, B and step 5 apply on the user's next request when saved in TestPlanIt, and can lag by up to a minute when they arrive through SCIM. See [How Quickly Changes Take Effect](#how-quickly-changes-take-effect).

## Troubleshooting Permissions

### "Access Denied" to Project

**Check**:

1. User's system access level (must not be NONE)
2. Project's default access type
3. User's explicit project permission
4. Group memberships
5. NO_ACCESS denials

**Solutions**:

- Set access level to USER or higher
- Add user to project explicitly
- Add user to appropriate group
- Remove NO_ACCESS denial
- Change project to GLOBAL_ROLE if too restrictive

### Cannot Modify Content

**Check**:

1. Role permissions for the application area
2. canAddEdit permission enabled
3. User's effective role
4. Item-specific restrictions

**Solutions**:

- Assign role with canAddEdit for relevant area
- Upgrade user's role
- Check if item is archived or locked
- Verify project access type

### Group Members Not Getting Access

**Check**:

1. Group properly assigned to project
2. Group access type configured
3. Role assigned to group (if SPECIFIC_ROLE)
4. Users are active group members

**Solutions**:

- Verify group assignment in project settings
- Set appropriate access type for group
- Assign role if using SPECIFIC_ROLE
- Confirm users are in the group

### Permissions Not Updated

**Check**:

1. Where the change was made — one that came from your identity provider through SCIM can take up to 60 seconds
2. Permission changes actually saved
3. Browser cache
4. Whether the change is one that applies immediately (see below)

**Solutions**:

- Wait up to 60 seconds and retry if the change is one of those that can lag — see [How Quickly Changes Take Effect](#how-quickly-changes-take-effect).
- Verify the change was saved
- Hard refresh browser (Ctrl+Shift+R / Cmd+Shift+R) to rule out stale page state

:::note
Logging out and back in does **not** shorten the 60-second server-side cache — the entry is keyed to the user, not to the session. Use it to rule out browser-side staleness, not as a way to force a permission change through.
:::

If the change still has not applied after a minute, it is not this cache. Confirm the change was saved, then work through [Access Denied to Project](#access-denied-to-project) — the permission may be being overridden by a higher-precedence rule such as a per-user `NO_ACCESS`.

## Best Practices

### Permission Design

1. **Start Restrictive** - Begin with minimal access, add as needed
2. **Use Groups** - Manage teams via groups, not individual assignments
3. **Consistent Roles** - Use same role names across projects
4. **Document Rules** - Document your permission strategy
5. **Regular Audits** - Periodically review access rights

### Role Management

1. **Limit Custom Roles** - Too many roles become confusing
2. **Descriptive Names** - Use clear, descriptive role names
3. **Template Roles** - Create role templates for common patterns
4. **Permission Testing** - Test roles before wide deployment
5. **Version Control** - Track role permission changes

### Group Organization

1. **Functional Groups** - Organize by department or function
2. **Project Groups** - Create project-specific teams when needed
3. **Temporary Groups** - Use for short-term projects
4. **Naming Conventions** - Use consistent group naming

### Security

1. **Principle of Least Privilege** - Grant minimum necessary access
2. **Regular Reviews** - Audit permissions quarterly
3. **Remove Promptly** - Revoke access when no longer needed
4. **Separate Duties** - Don't give one person all permissions
5. **Monitor Access** - Track who accesses sensitive projects

### Compliance

1. **Document Policies** - Write down permission policies
2. **Access Logs** - Enable and review access logs
3. **Separation** - Separate production and test environments
4. **Audit Trail** - Maintain audit trail of permission changes
5. **Compliance Reports** - Generate regular access reports

## Administrator Tools

### User Management

**Administration** > **Users**:

- View all users
- Set system access levels
- Assign global roles
- Deactivate accounts
- Reset passwords (if applicable)

### Role Management

**Administration** > **Roles**:

- Create custom roles
- Edit role permissions
- View role usage
- Delete unused roles
- Set default role

### Group Management

**Administration** > **Groups**:

- Create groups
- Add/remove members
- Set a **Mapped Access Tier** to drive members' global access level (see [Role mapping](./scim.md#role-mapping))
- Grant **Per-project access** so the group reaches specific projects only (see [Per-project access](./groups.md#per-project-access))
- View group projects
- Delete groups
- Audit group access

### Project Settings

**Project Settings** > **Access**:

- View every user who can open the project
- See the role each user holds in the project
- See where each user's access comes from (a user override, a group, the project default, or system access)

System administrators, and users whose role in the project grants **Project Access Control**, also change access on this page:

- Add an existing user to the project, or remove them
- Set a user's access: the project default, their global role, a specific role, or no access
- Set or remove a group's role in the project

## API and Programmatic Access

Permission information is accessible via API:

**Get User Permissions for a Project**:

```http
POST /api/get-user-permissions
Content-Type: application/json

{
  "userId": "abc",
  "projectId": 123,
  "area": "TestCaseRepository"
}
```

Requires an authenticated session. Non-admin callers can only query their own `userId`; system `ADMIN` callers may query any user. `area` is optional — omit it to receive permissions for every application area. Pass `"checkAccessOnly": true` to receive just the access flag and effective role without the permission grid.

**Update User Project Permission** (via ZenStack REST API):

```http
PUT /api/model/userProjectPermission/update
Content-Type: application/json

{
  "where": {"userId_projectId": {"userId": "abc", "projectId": 123}},
  "data": {
    "accessType": "SPECIFIC_ROLE",
    "roleId": 5
  }
}
```

---

**Related Documentation**:

- [User Management](./users.md) - Managing user accounts
- [Groups](./groups.md) - Group configuration
- [Roles](./roles.md) - Role management
- [Projects](./projects.md) - Project settings
- [Administration](./administration.md) - Admin overview
