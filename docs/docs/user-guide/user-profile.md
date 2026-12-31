---
title: User Profile
sidebar_position: 5 # After Users List
---

# User Profile Page

This page displays comprehensive information about a specific user. You can reach this page by clicking a user's name on the [Users List](./users-list.md) page, or by selecting "View Profile" from the user menu to view your own profile.

## Page Layout

The profile page features a modern card-based layout with the following sections:

### Header Section

The header features a gradient background and contains:

#### Avatar Display (Left)

- Displays the user's profile picture, or their initials with a colored background if no image is set
- **When viewing your own profile**:
  - A **"Change Profile Picture"** button appears below the image to upload a new profile picture. An account with access level None does not get it; an administrator can set the picture when editing the user
  - If you have an avatar set, an **"X" button** appears in the top-right corner to remove it (with confirmation)

#### User Information & Actions (Right)

- **User Name**: The full name of the user (editable inline when viewing own profile)
- **Email Address**: The user's registered email (editable inline when viewing own profile). A new address has to be unused by any other account and, where registration is restricted to approved email domains, in one of those domains. Accounts that sign in through SSO only, or are provisioned by SCIM, cannot change it here
- **Action Buttons** (own profile only):
  - **Edit**: Enables inline editing of your name and email
  - **Change Password**: Opens a modal to update your password. Changing it signs out every other device and browser where you are logged in; the browser you changed it from stays signed in.

## Information Sections

The following collapsible sections are displayed when viewing your own profile or as an admin (project admins viewing another user's profile see only the Assignments section). They appear in this order:

### Account Information

Displays core account details:

- **System Access**: The user's access level (ADMIN, PROJECTADMIN, USER, or NONE), set either manually by an admin or automatically via [group role mapping](./scim.md#role-mapping)
- **Authentication Method**: Internal (email/password), SSO Only, Email & SSO, or **SCIM Provisioned** (the row is owned by an upstream identity provider)
- **Default Role**: The default role assigned to the user
- **API User**: Indicates if this is an API account (shown as a disabled switch)
- **Two-Factor Authentication (2FA)**: Toggle, QR code setup, backup code management, and regeneration controls
- **Passkeys**: Shown for accounts with the Internal or Email & SSO authentication method. Lists the account's passkeys with the dates they were created and last used. On your own profile you can add a passkey; you and administrators can remove one.

:::note
If your organization has enforced 2FA, you will not be able to disable it. A notice will appear if SSO logins bypass your personal 2FA settings.
:::

For detailed 2FA setup instructions, see [Two-Factor Authentication](./two-factor-authentication.md). For passkeys, see [Passkeys](./passkeys.md).

### Assignments

A compact view of the same information the [dashboard's](./dashboard.md) "Your Assignments" card shows, rendered as sortable tables:

- **Reviews**: pending review requests waiting on the user, with a count-first heading (e.g. "3 Reviews"). Each row shows the entity under review (test case, test run, or session) and its project, linking to the entity page where the review can be decided.
- **Active Test Runs**: open test runs with cases assigned to the user that still need attention. The heading totals the workload (e.g. "2 Active Test Runs include 14 test cases"), and each row shows the run, its project, the number of pending cases, and the estimated effort.
- **Active Sessions**: incomplete sessions assigned to the user, with the project and the remaining time (estimate minus time already recorded).

A **Total Work Effort** line above the tables sums the estimated time across pending run cases and session remainders. Column headers sort each table; entity and project names use the same linked displays as the rest of the app.

Assignments are private to the user, with two exceptions:

- **Administrators** see any user's assignments in full.
- **Project admins** see another user's assignments only within the projects they can access; the reviews list follows the same access policy.

### Directory Profile

Shown only for users provisioned through [SCIM 2.0](./scim.md). These fields are read-only — they are synced from your identity provider and any edits must be made there.

The section surfaces whatever your IdP sent on the last `POST` / `PUT` / `PATCH`:

- **First name** and **Last name** (`name.givenName` / `name.familyName`)
- **Directory username** (`userName`) and **IdP user ID** (`externalId`) — useful for matching this account against your IdP's view of the same person
- **Title** and **User type** from the SCIM core attributes
- From the [SCIM Enterprise User extension](https://datatracker.ietf.org/doc/html/rfc7643#section-4.3): **Employee number**, **Department**, **Division**, **Organization**, **Cost center**, and **Manager** (display name)

Rows render only when the IdP actually sent a value; an empty bucket renders the message "Your identity provider has not sent any enterprise directory attributes for this account." instead of a wall of em-dashes.

### Access

Shows what the user can reach in the system:

- **Projects**: All projects the user is assigned to
- **Groups**: All groups the user belongs to

### User Preferences

When viewing your own profile, you can view and edit these preferences:

#### Display Preferences

- **Theme**: Choose from Light, Dark, System, Green, Orange, Purple, **Accessible**, or **Accessible (Dark)** themes (with color indicators). Accessible (light) and Accessible (Dark) are high-contrast options tuned for [WCAG 2.2](https://www.w3.org/TR/WCAG22/) Level AA — see [Accessibility](./user-menu.md#accessibility)
- **Locale**: Language preference (English, Czech, German, Spanish, French, Italian, Dutch, Polish, Portuguese, Turkish, Vietnamese, Arabic, Russian, Chinese Simplified, Chinese Traditional, Japanese, Korean). Right-to-left languages such as Arabic switch the entire interface to a mirrored right-to-left layout.
- **Items Per Page**: Number of items to show in paginated tables (10, 25, 50, 100, 250)
- **Open Details In**: Where an item's details open when you click it in the test case repository, the review inbox, or requirements. **Docked panel** (the default) shows them beside the list; **New window** opens the item's own page in a new window.

#### Date & Time Formatting

- **Date Format**: Choose from MM/DD/YYYY, MM-DD-YYYY, DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD, MMM D, YYYY, or D MMM YYYY formats
- **Time Format**: 12-hour (HH:MM AM/PM) or 24-hour (HH:MM) format, each with or without the timezone abbreviation
- **Timezone**: Select your timezone from a searchable list

#### Notification Settings

Notification settings are managed on the [Notifications & Alerts](./alerts.md) page (**Notifications & Alerts** in the user menu); the Preferences section links there.

- **Notification Mode**: Control how you receive notifications:
  - Use Global Settings
  - None (no notifications)
  - In-App Only
  - In-App + Email (Immediate)
  - In-App + Email (Daily Digest)
- **What to notify me about**: Every notification type has a switch that is on by default; switch off the ones you do not want. Two types are always on, administrator-only types appear only for administrators, and **Reset to defaults** turns everything back on. See [Notifications](notifications-inbox.md#notification-preferences) for the list of types.

### API Tokens

Shown only when viewing your own profile and the account has API access. Lets you create, view, and revoke personal access tokens used to authenticate against the TestPlanIt REST API.

For details on token scopes and lifecycle, see [API Tokens](../../api-tokens).

### Activity Statistics

Shows user activity metrics in a grid layout:

- Projects Created
- Test Cases Created
- Sessions Created
- Test Runs Created
- Milestones Created
- Last Active date

### Trash

Shown on your own profile, or on any user's profile when you're an administrator. Lists the items that user deleted that can still be restored. See [Your Trash](./trash.md#your-trash) for details.

### Audit Log

Shown on your own profile, or on any user's profile when you're an administrator. Expands to an **Audit Log** of the actions that user has performed — logins, data changes, permission changes, and more — scoped automatically to that user. The search box and the action, entity-type, project, and date-range filters work just like the system-wide viewer. See [Viewing your own activity](./audit-logs.md#viewing-your-own-activity) for details.

### Account History

Shows historical account information:

- **Date Created**: When the account was created
- **Created By**: Who created the account (or "Self Registered")
- **Email Verified**: The verification date or "Unverified" status
- **Users Created**: List of users created by this account

### My Comments

Shown only on your own profile. Lists comments you've written and comments where you've been @-mentioned across the system, with links back to the originating test case, run, session, or milestone. A test case, run, session, or milestone that has been deleted is shown crossed out and without a link. Useful for catching up on conversations that need your input.

Controls above the list narrow it down:

- **Scope filter**: Show **All Comments**, only comments **Mentioning Me**, or only comments **Written by Me**
- **Search**: Filter to comments whose text matches — @-mentioned names count as text, so searching a teammate's name finds the comments that mention them

The list loads more comments automatically as you scroll, and a counter at the top right shows how many are loaded (and, while searching, how many match).

Comments created by the [review workflow](reviews-inbox.md) carry the same badge and color accent here as in the entity's own thread — **Review request**, or the decision outcome (**Approved**, **Changes requested**, **Rejected**, or **Cancelled**) — so review activity stands out in the list.

## Editing Mode

Your name and email, and your preferences, are edited and saved separately. Each has its own Edit button, shown only on your own profile.

To change your name or email, click the **Edit** button in the header:

1. The name and email fields become editable input fields
2. Cancel and Submit buttons replace the Edit button
3. Changes are saved when you click Submit

### Changing Your Email Address

On an instance that has an email server and requires email verification, a new address has to be confirmed before it replaces the current one:

1. After you click Submit, a verification link is sent to the new address. The profile shows the new address with a **Pending** badge under the current one.
2. Your current address stays in use for signing in and for notifications.
3. Open the link while you are signed in to the account. If you are not signed in, you are asked to sign in first, with your current address. If you are signed in to a different account, sign out on that page and sign in to the account that requested the change. If signing in asks for a further step, such as a two-factor code or a new password, complete it and open the link again. The new address then replaces the current one.

The link is valid for 24 hours. Submit the new address again to get a new link. An administrator's change of an address, their own included, takes effect immediately.

On an instance without an email server, or with email verification turned off, the new address takes effect when you click Submit.

To change your preferences, click the **Edit** button in the **Preferences** section:

1. The preferences switch to form controls (dropdowns)
2. Cancel and Submit buttons replace the Edit button
3. Changes are saved when you click Submit. Changing the locale reloads the page in the new language.

Editing one does not affect the other: you can have both open at once, and each Submit saves only its own fields.

:::note SCIM-provisioned users
If your account was provisioned through [SCIM 2.0](./scim.md), the **name** and **email** inputs stay disabled in edit mode with a "managed by your identity provider via SCIM" hint, and the save call omits those fields server-side. Preferences, avatar, password (when the account also has Internal auth), API tokens, and 2FA are still yours to change locally. Update your name or email in the IdP — the next sync will pull it into TestPlanIt.
:::

## Permissions

- Users can only edit their own profiles
- Admins can view additional private information for all users
- Project admins viewing another user's profile see only the [Assignments](#assignments) section, scoped to the projects they can access
- Regular users viewing other profiles see limited public information
