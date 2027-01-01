---
sidebar_label: 'Trash'
title: 'Trash'
description: Restore or permanently remove soft-deleted records across TestPlanIt
---

# Trash

Almost everything in TestPlanIt is **soft-deleted** — when a record is deleted it is hidden and flagged, not erased. There are two places to get deleted records back:

- **Your Trash**, in the **Trash** section of your own profile, lists the items *you* deleted and lets you restore them yourself for a limited time.
- **Administration → Trash** is where administrators browse every soft-deleted record and either **restore** it or **permanently remove** (purge) it.

## Your Trash

Open your profile (user menu → **View Profile**) and expand the **Trash** section. It lists the items you deleted that are still inside the **self-service restore window** (30 days by default — see [Restore window](#self-service-restore-window)). Each row shows the item's type, its name, the folder, run or other container it belonged to, the project, when it was deleted and how long it can still be restored. Items are always shown by name; you never need to know an id.

Only these kinds of items appear: test cases, folders, shared step groups, test runs, sessions, milestones, issues, datasets and attachments. Administrative records (users, roles, templates, fields, workflows and so on) are restored from Administration → Trash only.

An item is listed only while all of the following hold:

- you deleted it yourself;
- it was deleted inside the restore window;
- it belongs to a project you can still access, and you still have **Add/Edit** or **Delete** permission for that kind of item there;
- whatever contains it is live. A case inside a deleted folder is not listed on its own — restore the folder and the case comes back with it. The same holds for a requirement under a deleted requirement.

The list shows the 200 most recently deleted items of each kind, and says so when a kind has more; restore some to see older ones. Items that sit inside a deleted folder, milestone or requirement do not count toward that number.

Use the search box and the type and project filters to narrow the list. Click **Restore** on a row, or tick several rows and use **Restore selected**, then confirm. **Shift+click** a row's checkbox to select every row between it and the last one you ticked. Restoring brings back what that delete took with the item: a folder returns with the sub-folders and cases that were deleted with it, a milestone with its child milestones, a requirement with the requirements deleted under it. Anything that was removed earlier, or by someone else, stays in the trash: a step removed in an earlier edit, a result deleted before its run was, a dataset row replaced by a save.

If the restore cannot go ahead you are told why: the item's folder or parent is still deleted, an item with the same name now exists in that place, the window has passed, or you no longer have permission in that project.

Your Trash and Administration → Trash are the ways to restore. Clearing the deleted flag of a test case, folder, shared step group, test run, session, result, milestone, dataset or attachment with an API update is refused unless you are a system administrator.

While a test run or a session is in the Trash, it is frozen: its results, their field values and their attachments cannot be added, changed or deleted, in the application or through the API. The same applies to a run's test cases, its imported automated results, and the attachments on the run or session itself. Restore the run or session first.

When an item's window runs out it simply stops appearing in your Trash. **Nothing is purged** — an administrator can still restore it from Administration → Trash.

Administrators see the Trash section on other users' profiles too, showing that user's restorable items.

### Self-service restore window

Administrators set the window at the top of **Administration → Trash** (**Self-service restore window**). The default is **30 days**; set it to **0** to turn self-service restore off, in which case the profile Trash explains that an administrator must restore deleted items. The window never limits Administration → Trash.

## Administration → Trash

:::note
Only system administrators can open this page.
:::

### How to access

1. Open the **Admin** area from the top navigation.
2. Select **Trash** under **System** in the admin menu.

### Browsing deleted records

Trash is a **master-detail** view. A filterable rail on the left lists every record type that can be soft-deleted — projects, templates, fields, workflows, statuses, milestones, configurations, users, groups, roles, tags, issues, test runs, run cases, iterations and results, sessions, repository folders and cases, steps, attachments, comments, review requests, notifications, share links, datasets and parameters, execution targets, import mappings, integrations, prompts, report and traceability snapshots, code repositories, impact analyses and duplicate-scan results. Every table that supports soft deletion appears here, so nothing deleted is unreachable. Each type carries a **count badge** of how many deleted records it holds, and the filter box at the top of the rail narrows the list by name. The page header shows the total across all types.

Select a type to load its deleted records in the detail pane. That table is **virtualized and loads on scroll** — there are no page buttons; the next batch of rows is fetched automatically as you approach the bottom. The **ID** and **Actions** columns stay pinned while the rest of the table scrolls, so a record's identifier and its Restore and Purge controls remain visible. Click a column header to sort.

### Restoring a record

1. Select the record's type in the sidebar, then find it in the detail table.
2. Click **Restore** and confirm.

Restoring clears the deleted flag and returns the record to normal use. Unlike a user's own Trash, this restores the single record only — children that were deleted along with it (a case's steps, a run's results) stay in the Trash under their own type until they are restored too.

A test result of an iteration cannot be restored once its case in the run has taken other parameters, rows or values after the result was deleted: through [Update to latest](./projects/parameterized-test-cases.md#cases-changed-after-they-were-added-to-a-run), or because the case was removed from the run and added again. An iteration that the case no longer has a row for cannot be restored either, and neither can a result recorded on it.

### Purging a record

1. Select the record's type in the sidebar, then find it in the detail table.
2. Click **Purge** and confirm.

:::danger
**Purge is a permanent hard delete and cannot be undone.** Unlike normal deletion, a purged record is removed from the database entirely. Purging an attachment also deletes the underlying file from object storage, unless another attachment still uses the file or its address is not a file in the attachments folder (see [Acting on attachments](../file-storage.md#acting-on-attachments)).
:::

If a record can't be purged because other data still references it, nothing is removed and an error names the table whose records still reference it — remove those records first.

#### Purging a user

Purging a user removes their account along with their sign-in methods, API tokens, preferences, notifications, project and group memberships, import mappings and share links.

Everything the user created is kept — projects, folders, test cases, test runs, results, sessions, milestones, issues, comments, attachments and so on — and is shown as created by **Deleted User**, the same way a deleted user's content already appears. Where the user was only assigned to something, such as a run case or a session, the assignment is cleared.

The built-in **System** and **SCIM Provisioner** users cannot be purged.

### Retention

There is **no automatic cleanup**. Soft-deleted records remain in Trash indefinitely until an administrator restores or purges them. Both restore and purge actions are recorded in the [audit log](audit-logs.md).

## Related pages

- [Audit Logs](audit-logs.md) — every restore and purge is logged.
- [Cold-Storage Archive](audit-log-reliability.md) — long-term retention of audit data.
