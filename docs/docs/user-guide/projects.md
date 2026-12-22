---
sidebar_position: 3 # Adjust position as needed
title: Projects
---

# Projects Administration

This section allows administrators to manage the projects within TestPlanIt. Projects are the top-level containers for organizing test plans, test cases, and test results.

To access this page, enter the Administration area and select **Projects** from the left-hand navigation menu.

## Viewing Projects

The main view displays a table of all existing projects in the system. It shows these columns to begin with:

- **Name:** The project's name, with its description underneath.
- **Default Project Access:** What every user gets without being added to the project: **User's Global Role**, **No Access**, or the name of a specific role.
- **Members:** The users with access to the project.
- **Issue Tracker:** The issue tracker assigned to the project. Rest the pointer on its icon to see the tracker's type.
- **Default AI Model:** The project's own AI model (rest the pointer on its icon to see the provider), **System Default** for a project that uses the system default model, or **Disabled** when AI features are switched off for the project.
- **Completed:** A switch that marks the project as complete.
- **Actions:** Buttons to edit or delete the project.

Use the **Columns** button to show more:

- **Groups:** The groups given access to the project.
- **Test Cases**, **Test Runs** and **Sessions:** How many of each the project holds. Click a count to list them.
- **Milestone Types** and **Milestones:** The milestone types and milestones of the project.
- **Code Repo:** The code repository connected to the project.
- **Features:** One icon for each feature switched on for the project: Requirements, Reviews, Failure Patterns, Risk Scoring, QuickScript and Impact Analysis. Rest the pointer on an icon to see its name.
- **Completed On:** The date the project was marked as complete.
- **Created** and **Created By:** When the project was created, and by whom.

Your choice of columns is remembered in your browser.

You can usually sort the table by clicking on column headers and may use a search or filter bar (if available) to find specific projects.

## Creating a New Project

Click the **Add Project** button (with a plus icon) to open the **Create New Project** dialog.

The dialog lists seven sections down its left side. Each section shows a one-line summary of its current choice, so you can see what the project will start with without opening it. Only the project name is required: every other section already has a default, and **Create Project** is available as soon as the name is valid. Open the sections in any order, or move through them with **Previous** and **Next**. Everything set here can be changed later in the project's settings.

### Details

- **Name:** A unique name for the project (required).
- **Project code:** Shown when [record keys](./record-keys.md) are enabled. A short code used in the keys of the project's records. The dialog offers a suggested code based on the name, and tells you if a code is already used by another project.
- **Description:** (Optional) A note about the project's purpose.
- **Icon:** (Optional) An image shown next to the project name throughout the application.
- **Completed:** Mark the project as finished and set the date it was completed. New projects are active unless you turn this on.

### Templates

- **Default Template:** The template new test cases and sessions in the project start with. Keep **Use System Default**, or pick a template (picking one also adds it to the project). You can change it later under **Settings → Advanced → [Default template](./projects/settings/advanced.md#default-template)**.
- **Templates:** Tick the templates the project can use. The system default template is always included. Rest the pointer on a template's field count to see its fields.

### Workflows

Every workflow state, status and milestone type is selected to begin with. Clear the ones the project does not need.

- **Case, run and session workflow states:** The states available to test cases, test runs and sessions. Each group's default state is marked **Default** and cannot be cleared.
- **Statuses:** The result statuses available in the project. At least one is required.
- **Milestone Types:** The types of milestone that can be created in the project.
- **Configurations:** (Optional) Search for and select the [Configurations](./configurations.md) available in the project's run, session and search pickers. New projects start with none.

### Integrations

- **Issue Trackers:** (Optional) The issue tracker the project uses. A project uses one tracker. Rest the pointer on a tracker's icon to see its type.
- **AI Models:**
  - **AI features:** Turns AI on or off for the whole project. See [AI Models](./projects/settings/ai-models.md#ai-features).
  - **Default AI Model:** **Use System Default**, or one specific model.
  - **Prompt Configuration:** **Use System Default**, or one specific [prompt configuration](./prompt-configurations.md).

### Rules

Rules for reviews, test runs and results. They are all off, or follow the system policy, unless you change them. Each one is described under [Advanced Settings](#advanced-settings).

- **Reviews:** The review workflow, and how long a reviewer can undo a decision.
- **Test runs:** Excluding draft cases, locking a run's composition once execution starts, enforcing test case dependencies, and cleaning up abandoned automated runs.
- **Results:** Requiring a justification when a result flips, requiring a linked issue on failure (available once an issue tracker is chosen under **Integrations**), and how long a result stays editable.

### Features

- **Requirements:** Off to begin with.
- **[Failure Patterns](./failure-patterns.md):** On to begin with, with AI root cause suggestions and automatic quarantine release. Root cause suggestions need **AI features** to be on under **Integrations**.
- **[Risk Scoring](./risk-scores.md):** On to begin with.
- **[QuickScript](./llm-quickscript.md):** On to begin with. Optionally choose which export templates the project offers and which one is the default; leave both alone to offer every template.

### Access

- **Default Project Access:** The baseline access for every user:
  - **Use Global Role** (default): Every user can access the project, with the permissions of their own global role.
  - **No Access:** Only users and groups you add to the project can access it.
  - **A specific role** (for example, _Tester_): Every user can access the project, with that role's permissions.
- **Users:** (Optional) Give individual users access that differs from the default. The project's creator is listed to begin with.
- **Groups:** (Optional) Give a group access that differs from the default.

:::warning New projects are visible to everyone by default
Unless you change **Default Project Access**, a new project uses **Use Global Role**, so every user who can sign in can open it. Choosing a specific role does not restrict the project either. To limit a project to certain people, set **Default Project Access** to **No Access** and add those users or groups. See [Restricted Project (Team-Only Access)](#restricted-project-team-only-access).
:::

## Editing an Existing Project

1. Locate the project you wish to modify in the table.
2. Click the **Edit** button in the corresponding row.
3. The **Edit Project** dialog opens with the same seven sections as the **Create New Project** dialog, each filled with the project's current settings and showing a one-line summary of its current choice. Open the sections in any order, or move through them with **Previous** and **Next**. See [Creating a New Project](#creating-a-new-project) for what each section holds.
4. Click **Save** to apply the changes. Nothing is saved before that, and only what you changed is written. When something still needs an answer, **Save** opens that section and says what.

When editing a project:

- **Templates, workflow states, statuses, milestone types and configurations:** Clearing one removes it from what the project offers. Records that already use it are not changed. The last template, workflow state or status cannot be cleared.
- **Items no longer offered:** A template, workflow state, status or export template that was switched off or deleted after it was added to the project is not listed, and saving leaves it as it is.
- **Issue Trackers:** Choosing a different tracker, or **None**, disconnects the issues linked through the current tracker (the issues themselves are kept) and removes an inbound webhook configured for it. The dialog lists what will happen under the picker before you save.

The same settings can also be changed from the project's own **Settings** pages.

See [Setting Up Access Control](#setting-up-access-control) for how the default access, users and groups work together.

## Deleting a Project

Deleting a project marks it as inactive and typically hides it from standard views. While the underlying data might not be immediately purged, consider this a permanent action from a user perspective.

1. Locate the project you wish to delete in the table.
2. Click the **Delete** button in the corresponding row.
3. A confirmation dialog with a warning icon will appear, asking you to confirm the deletion of the project named **`{Project Name}`**. It emphasizes that this action cannot be undone.
4. If you are certain, click the **Confirm Delete** button.

## Project Access Control

### Overview

The project access system uses a hierarchical permission model that determines who can access projects based on three levels: project defaults, user-specific permissions, and group permissions.

:::warning Projects are open to all users unless you set No Access
Every new project starts with **Default Project Access** set to **Use Global Role**, which means **every user who can sign in can access the project**. Their permissions in it come from their own global role.

Adding users or groups to such a project does **not** hide it from anyone else. To restrict a project:

1. Go to **Administration > Projects** and click **Edit** on the project.
2. Open the **Access** section and set **Default Project Access** to **No Access**.
3. Under **Users**, add the users who should have access, and/or under **Groups**, give the right groups access.
4. Click **Save**.

System administrators (access level `ADMIN`) can always access every project.
:::

### Access Types

#### Project-Level Default Access

Every project has a default access type that applies to all users unless overridden:

- **`GLOBAL_ROLE`** (shown as **Use Global Role**; the default for new projects): **Every user with site access can access this project.** Their permissions in the project come from their global role. Use this for projects anyone in your organization should be able to use.

- **`SPECIFIC_ROLE`** (shown as the name of a role, such as _Tester_): **Every user with site access can access this project**, with the permissions of the selected role instead of their own global role. Users and groups you add to the project can be given a different role. This setting controls _what_ people can do in the project, not _who_ can see it.

- **`NO_ACCESS`** (shown as **No Access**): **Nobody gets access by default.** Only the project creator, users added under **Users**, members of groups given access under **Groups**, and system administrators can access the project. **This is the only default that restricts who can see a project.**

:::tip Choosing a default

- Use **Use Global Role** when everyone should be able to use the project, with their usual permissions.
- Use **a specific role** when everyone should be able to use the project, but with the same set of permissions (for example, a read-only reference project).
- Use **No Access** when only certain teams or people should be able to see the project.

:::

#### User-Specific Permissions

Individual users can have explicit permissions that override project defaults:

- **`PROJECT_DEFAULT`**: Inherit from project's default settings
- **`NO_ACCESS`**: Explicitly deny access (highest priority)
- **`GLOBAL_ROLE`**: Use the user's global system role
- **`SPECIFIC_ROLE`**: Assign a specific role for this project

#### Group Permissions

Groups can have permissions that apply to all their members:

- **`PROJECT_DEFAULT`**: Inherit from project's default settings
- **`GLOBAL_ROLE`** (shown as **User's Global Role**): Each member uses their own global role in this project
- **`SPECIFIC_ROLE`**: All group members get a specific role

A group only grants access. It does not block access members get from the project default or another group — to deny a person, set **No Access** on the user. A group that already shows **No Access** grants nothing on the project, the same as **Project Default**; the option is listed only for such a group.

### Access Resolution Order

The system evaluates access in this priority order:

1. **Admin Override**: System admins always have full access
2. **Project Admin**: Users with Project Admin access who are assigned to the project have full control
3. **Explicit User Denial**: If a user has `NO_ACCESS` permission, they are denied (highest priority for non-admins)
4. **Explicit User Permission**: User-specific `GLOBAL_ROLE` or `SPECIFIC_ROLE` permissions grant access
5. **Direct Assignment**: Users explicitly assigned to the project have read access
6. **Group Permissions**: A group's specific role, or the member's own global role when the group is set to User's Global Role
7. **Project Default**: If the project default is `GLOBAL_ROLE` or `SPECIFIC_ROLE`, every user with site access gets access; if it is `NO_ACCESS`, nobody gets access from this step

### Setting Up Access Control

When creating or editing a project, you configure access control in the dialog's **Access** section, which has three parts:

#### Default Project Access

- Determines the baseline permission for all users
- Choose **No Access**, **Use Global Role**, or a role from the dropdown
- Only **No Access** keeps the project hidden from users who are not added under **Users** or **Groups**

#### Users

- View all system users and their current access settings
- Override default permissions for specific users
- Assign users directly to the project
- Each user shows their effective access based on the combination of project defaults and user-specific overrides

#### Groups

- Configure permissions for entire groups
- All members of a group inherit the group's permission settings
- Groups can be set to Project Default, No Access, User's Global Role, or a specific role

### Common Scenarios

#### Open Project (Company-Wide Access)

Leave `Default Project Access` at **Use Global Role** (the default for new projects) - all users with system roles can access the project with their existing permissions. This is ideal for shared test repositories, company-wide projects, or when you want maximum visibility.

**Key points:**

- Everyone who can log into the system can see and access this project
- Users' permissions are based on their globally assigned role
- No additional user or group assignments are required for basic access

#### Restricted Project (Team-Only Access)

Set `Default Project Access` to **No Access**, then add the people who need access. Only explicitly added users and groups can access the project. This is ideal for confidential projects, department-specific work, or when you need to control exactly who has access.

**Steps:**

1. Go to **Administration > Projects** and click **Edit** on the project.
2. Open the **Access** section and set **Default Project Access** to **No Access**.
3. Under **Users**, use **Add User** to add each person, and choose their project access (their global role or a specific role).
4. Under **Groups**, set the project access for each group whose members should have access.
5. Click **Save**.

**Key points:**

- **No Access** is the only default that restricts who can see a project. Choosing a specific role as the default does not.
- Users must be explicitly added (directly or via groups) to access the project
- The project creator and system administrators keep access

#### Uniform Role Project

Set `Default Project Access` to a role - every user can access the project and works with that role's permissions regardless of their global role. Users and groups added to the project can be given a different role. To also limit _who_ can access the project, use [Restricted Project (Team-Only Access)](#restricted-project-team-only-access) instead.

#### Mixed Access

Use the default setting combined with user and group overrides for granular control over who can access the project and what they can do.

### Special Considerations

- The user creating a project is automatically assigned to it
- Groups automatically apply their permissions to all members
- Permission changes take effect immediately
- When `SPECIFIC_ROLE` is selected, you must choose a valid role from the dropdown
- User-specific `NO_ACCESS` overrides all other permissions (except for system admins)

## Share Management

View and manage all Share Links created for reports and other content within the project.

### Accessing Share Management

**From Project Settings:**

1. Navigate to your project
2. Click **Settings** in the project menu
3. Click **Manage Shares**
4. View all active, expired, and revoked shares

### Features

**Share Overview:**

- See all share links for the project and who created them
- View access mode (Authenticated, Public, Password-Protected) and whether report data is live or frozen
- Monitor view counts
- Track notification settings for each share
- Check expiration dates and status (Active, Expired, Revoked)

**Share Actions:**

- **Copy Link**: Copy share URL to clipboard for distribution
- **Edit** (active shares): Change title, description, share mode, password, expiration date, and notifications
- **Toggle Notifications** (active shares): Enable/disable view notifications
- **Revoke** (active shares): Immediately disable access; cannot be undone
- **Delete**: Remove the share; the link stops working

Every access to a share is recorded in the [audit log](./audit-logs.md). See [Share Links](./share-links.md) for details.

### Share Management Best Practices

**Regular Review:**

- Review active shares monthly
- Delete unused or outdated shares
- Update expiration dates for ongoing shares
- Monitor access patterns for anomalies

**Security:**

- Revoke shares when no longer needed
- Use expiration dates for temporary access
- Enable notifications for sensitive shares
- Review access logs periodically

**Organization:**

- Use descriptive titles for easy identification
- Add descriptions explaining share purpose
- Tag or categorize shares by stakeholder type
- Document password distribution for protected shares

[Learn more about Share Links →](./share-links.md)

## Advanced Settings

A project's **Advanced** settings tab governs how reviews and results are handled within that project. To open it, navigate to your project, click **Settings** in the project menu, and choose **Advanced** in the settings navigation.

### Enable Review Workflow

When enabled, transitions into states that require review are gated by an approved review request: testers see a **Request Review** button, and reviewers receive notifications. This is off by default for each project.

The review workflow must also be turned on system-wide. If a system administrator has disabled it under **Administration → Workflows**, the project's preference is still saved, but nothing is gated until the feature is re-enabled — a warning is shown in that case.

[Learn more about Review & Approvals →](./review-approvals.md)

### Result Edit Window

Controls how long after a result is recorded it can still be edited in place or deleted within this project. After the window closes, corrections require a new attempt rather than overwriting the existing result.

- **Inherit system default**: Follow the system-wide [Result editing policy](./statuses.md#result-editing-policy). This is the default.
- **Disable editing for this project**: Turn off in-place editing here, even if the system policy would allow it.
- **Custom window**: Set how many minutes a result stays editable.

When the system administrator has set a maximum window, the project can only **tighten** it — a shorter window or disabled editing. The current ceiling is shown as a **System maximum** hint, and a custom value cannot exceed it. If editing has been disabled system-wide, this setting is locked and the project cannot re-enable it.

System administrators can always edit or delete a result regardless of this setting, and every edit is recorded in the [Audit Log](./audit-logs.md).

### Require Justification on Result Flip

When enabled, recording a result that **flips** a completed outcome — for example changing a case from Passed to Failed — requires **Result Details** explaining the change.

The result details note is mandatory only when **both** the previous and new statuses are _completed_ statuses **and** their pass/fail judgment differs. A status counts as completed when its **Completed** flag is set on the [Statuses](./statuses.md) admin page. In the default configuration **Skipped** is a completed status, so changing between Skipped and a Passed or Failed result is treated as a flip and requires justification too, not just Passed ↔ Failed. Recording the first result, or moving to or from a _non-completed_ status (such as Untested, Retest, or Blocked), is never blocked.

This setting is off by default and applies to results recorded through the application, the API, and connected agents. Automated result imports (for example CLI or CI result uploads) are not affected.

### Require a Linked Issue on Failure

When enabled, recording a **failure** result requires at least one linked issue, so every failure is tied to a tracked defect.

A status counts as a failure when its **Failure** flag is set on the [Statuses](./statuses.md) admin page so any custom failed-type status is covered. An issue satisfies the requirement whether it is linked to the result itself or to one of its failing steps. Non-failure results (Passed, Blocked, and the like) are never blocked.

This setting depends on an [issue integration](./integrations.md). A project can only enforce it if it has an active issue integration to link issues from; without one the toggle is disabled and a warning is shown, since there would be no way to attach an issue.

When a tester selects a failure status from the quick-status menu on a project that requires an issue, TestPlanIt opens the **Add Result** dialog with an inline prompt to link an issue rather than silently rejecting the result. The prompt clears as soon as an issue is linked.

This setting is off by default and applies to results recorded through the application, the API, and connected agents. Automated result imports (for example CLI or CI result uploads) are not affected.

### Exclude Draft Cases from Test Runs

When enabled, test cases whose current workflow state is a **Not Started** type are treated as drafts and kept out of test runs.

This setting is off by default — opt in per project. It is independent of [Review & Approval](./review-approvals.md), so projects that have not turned R&A on can still use it for draft-quality hygiene. A workflow state counts as "Not Started" when its **Type** is set to `NOT_STARTED` on the [Workflows](./workflows.md) admin page.

While the setting is on:

- **Adding cases to a run** — Not Started cases are hidden from the Add Cases picker and cannot be added through the [Add Test Run modal](./projects/add-test-run-modal.md). The same filter is enforced server-side, so direct API calls, Testmo imports, and copy/move into a run also drop draft cases. [Magic Select](./llm-magic-select.md) honors the toggle too — when it runs against a project with this setting on, draft cases are excluded from the LLM's candidate pool before scoring. If a tester's selection included any draft cases, a toast names how many were skipped.
- **Creating a run from the repository** — when the picker filter would discard every case in your multi-select, **Create Test Run** is short-circuited: no new run is created, and a toast explains how many drafts were skipped. If at least one non-draft case is selected, the new run opens pre-populated with only those cases, and the skip toast still surfaces the dropped count.
- **Adding a single case from the kebab menu** — the row-level **Add to Test Run** submenu is replaced with a disabled item on draft cases, with a tooltip explaining why. The submenu reappears the moment the case transitions to any non–Not Started workflow state.
- **Reverting a case to Not Started** — when a case already attached to one or more open runs is moved back into a Not Started state (typically by a [Review & Approval](./review-approvals.md) rejection, but any state change qualifies), TestPlanIt automatically removes the case from any open run where it has **not yet been executed**. Run-cases that already have a recorded result are kept in place so the historical outcome remains visible; the result becomes read-only and cannot be edited further.
- **Restoring a removed case** — moving a case back out of Not Started (e.g. Draft → Active) **does not** automatically re-add it to the runs it was removed from. The removal is treated as a deliberate cleanup, not a reversible side-effect: silently resurrecting the case could undo a manual remove the tester did on purpose. To put the case back in a run, add it again through the Add Cases picker — the case is now eligible, so it appears there for selection.
- **Completed runs are untouched** — only open runs are reconciled. Once a run is completed its case set is frozen.

### Abandoned Automation Cleanup

Controls whether automated runs in this project that stopped receiving results are closed automatically. See the system-wide [Abandoned automation cleanup](./statuses.md#abandoned-automation-cleanup) policy for how the sweep works; manual runs are never affected.

- **Inherit system default**: Follow the system-wide policy (the current system threshold — or _off_ — is shown in the option label). This is the default.
- **Disable for this project**: Never sweep this project's runs, even when the system policy is on.
- **Custom idle threshold**: Set a project-specific idle time in minutes. A project can opt in this way even when the system policy is off.

Below the threshold, **Move closed runs to** picks the run state a swept run is moved into. It defaults to the project's first enabled **Done**-type run workflow state, marked with a star in the list. Choose a different state if the project distinguishes, say, an _Aborted_ state from _Done_; only run states assigned to this project are offered.
