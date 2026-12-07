---
sidebar_label: 'Access'
title: 'Access (Project Settings)'
description: See who can open a project and the role each person holds there, and change it
---

# Access

The project-level **Settings → Access** page lists every user who can open the project and the role that decides what they can do in it. Users who are allowed to change the project's access also edit it here.

:::note
The page opens for system administrators, project administrators, and users whose role in the project grants **Project Access Control**. Changing access takes a system administrator or the **Project Access Control** permission; a project administrator without it sees the list and a note saying who can change it.
:::

## How to access

1. Open the project and expand **Settings** in the project menu.
2. Select **Access**.

## The access list

Each user is listed with these columns:

| Column          | Description                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**        | The user's name and avatar, linking to their profile.                                                                                       |
| **Email**       | The user's email address.                                                                                                                   |
| **Role**        | The [role](../../permissions-guide.md) that governs the user in this project. Admins and Project Admins show their system access instead.   |
| **Access From** | Where the access comes from: **User Override**, the name of the group that gives it, **Project Default**, or **System Access** (see below). |

Type in the filter box to narrow the list by name or email; the count beside it shows how many of the project's users match. Click a column header to sort.

### Where access comes from

A user's role in a project is resolved in this order, and the first match wins:

1. **User override** — an access setting made for the user themselves on this project, set under [Changing access](#changing-access). It decides which role applies to them. It does not take away what their groups or the project default allow; only **No Access** does that (see [Role Assignment](../../permissions-guide.md#role-assignment)).
2. **Group permission** — an access setting on a group the user belongs to. The **Access From** column names the group.
3. **Project default** — the project's default access type: the user's global role, or a specific role chosen for the project.

Users whose access resolves to **No Access** are not listed. System administrators can open every project and are always listed; system project administrators are listed for the projects they are assigned to.

## Changing access

Select **Edit Project Access** at the top of the page. The button is shown to system administrators and to users whose [role](../../roles.md) in this project grants **Project Access Control**.

The dialog has two tabs:

- **Users** — the users added to the project. Search for an existing user to add them, choose their access (the project default, their global role, a specific role, or no access), or remove them from the project.
- **Groups** — every group, with the access it has in this project. Choose a role for a group, or set it back to the project default to remove its grant. Group membership is managed under **Administration → Groups** and does not change here.

Select **Save** to apply the changes. They take effect on the affected users' next request.

Removing a user from the project removes only their own access setting. If a group they belong to or the project's default access still grants them access, they stay in the list, and the **Access From** column shows where their access now comes from.

### What only a system administrator can change

The **Project Access Control** permission applies only in projects where the user's role grants it, and it covers ordinary project access. The following stay with system administrators:

- **Roles that include Project Administration or Project Access Control.** A user with the permission cannot give such a role to anyone, themselves included, and cannot change or remove access that carries one. The same holds for **User's Global Role** when the user's own global role is one of these. Those roles are left out of the role list, and access that carries one is shown with a lock.
- **System project administrators.** Adding one to the project, or removing one, is done by a system administrator. They are not offered in the user search, and their rows are shown with a lock.
- **Group access that came from a SCIM mapping.** It is shown with a lock.
- **The project's default access**, which is set under **Administration → Projects → Edit Project**.
- Roles, groups and their members, and users' system access.

Only active users whose system access is not **None** can be added.
