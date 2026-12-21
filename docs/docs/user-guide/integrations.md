---
sidebar_label: 'Issue Integrations'
title: 'Issue Tracking and External Integrations'
---

# Issue Tracking and External Integrations

TestPlanIt provides comprehensive issue tracking capabilities, allowing you to track bugs, tasks, and other issues directly within the platform or integrate with external issue tracking systems like Azure DevOps, ClickUp, Gitea/Forgejo/Gogs, GitHub Issues, GitLab, Jira, MantisBT, OpenProject, Redmine, and more.

## Internal Issue Management

TestPlanIt includes a built-in issue tracking system that allows you to:

- Create and manage issues directly within your projects
- Link issues to test cases, test runs, and test results
- Track issue status, priority, and assignments
- Add rich text descriptions with formatting support
- Attach files and screenshots
- Tag issues for better organization

### Creating Internal Issues

1. Open a test case, test run, session, or result and click **Link Issue**
2. In the search dialog, choose **Create New Issue**
3. Fill in the issue details:
   - **Name**: A brief, descriptive title
   - **Description**: Detailed information using the rich text editor
   - **Status**: Current state of the issue
   - **Priority**: Issue importance level
   - **Tags**: Labels for categorization
4. Link the issue to relevant test artifacts as needed

## External Integration System

TestPlanIt's powerful integration system allows you to connect with external issue tracking platforms for seamless workflow integration. As an administrator, you can configure integrations at the system level and make them available to projects.

## Integration Architecture

### System-Level vs Project-Level

- **System-Level**: Integrations are configured once by administrators
- **Project-Level**: Project managers assign integrations to their projects
- **User-Level**: Individual users may need to authorize OAuth integrations

### Authentication Methods

#### API Key Authentication

- Single set of credentials for all users
- Configured at the system level
- Best for: Small teams, internal tools

#### OAuth 2.0 Authentication

- Each user authorizes individually
- More secure and granular permissions
- Best for: Large teams, cloud services

#### Personal Access Tokens

- Similar to API keys but user-specific
- Used by Azure DevOps, Gitea/Forgejo/Gogs, GitHub, and GitLab
- Best for: Developer tools, CI/CD integration

#### GitHub App

- The integration authenticates as a GitHub App installed on your repositories, with no user's token
- Configured at the system level; issues are created by the App's bot account
- Best for: Organizations that do not allow personal access tokens

## Supported Integration Types

### 1. **Azure DevOps Integration**

Connect to Azure DevOps Boards for work item tracking.

**Features:**

- Create work items (bugs, tasks, user stories) from TestPlanIt
- Support for all work item types defined in your Azure DevOps process
- Search work items by text or by exact ID (e.g., `42`)
- Priority field supported (maps to work item priority)
- Custom fields of the selected work item type are offered on the create form (text, rich text, number, date, boolean, and picklist fields). A rich text (HTML) field is written in the rich text editor and sent as HTML; a plain text field is a text box
- Files added on the create form are uploaded to the created work item as attachments
- Iterations (sprints) sync as sprint [Milestones](./projects/milestones.md)
- Personal Access Token authentication
- Inbound webhook support for real-time status sync
- Works with both Azure DevOps Services (cloud) and Azure DevOps Server (on-premises)

### 2. **ClickUp Integration**

Connect to ClickUp for task tracking.

**Features:**

- Create ClickUp tasks directly from TestPlanIt, choosing the task type (ClickUp custom task types) and priority
- Search tasks by name or by exact task ID or custom task ID (e.g., `PROJ-42`)
- Custom fields of the linked List are offered on the create form (text, number, currency, URL, email, phone, date, dropdown, labels, and checkbox fields) and read back on every synced task
- Files added on the create form are uploaded to the created task as attachments
- Task links and dependencies surfaced as linked issues
- Rich text converted to Markdown for the task description
- OAuth 2.0 authentication (per user; ClickUp tokens never expire)
- Inbound webhook support for real-time status sync, registered in ClickUp by TestPlanIt

### 3. **Gitea / Forgejo / Gogs Integration**

Connect to self-hosted Gitea, Forgejo, or Gogs instances for lightweight issue tracking.

**Features:**

- Create issues in any repository on your instance
- Labels, assignees and a milestone can be chosen on the create form
- Files added on the create form are uploaded to the created issue as attachments
- Search issues by text or by exact key format (e.g., `owner/repo#7`)
- Issue dependencies surfaced as linked issues
- Images attached to an issue or its comments are offered as context for [AI test case generation](./llm-test-generation.md#images-as-generation-context)
- Repository milestones sync as release [Milestones](./projects/milestones.md)
- Personal Access Token authentication, or OAuth 2.0 on Gitea/Forgejo (OAuth attributes issues to the individual user). Creating issues needs a token with the `write:issue` scope
- Inbound webhook support for real-time status sync
- Configurable instance URL — works with any self-hosted deployment

### 4. **GitHub Integration**

Connect to GitHub for issue tracking and repository integration.

**Features:**

- Create GitHub issues from test failures
- Link test cases to GitHub issues
- Labels, assignees, a milestone and an issue type can be chosen on the create form; the issue types are those of the repository's owner, whether an organization or a personal account
- The repository's issue templates and issue forms are offered on the create form. A template presets the start of the title and description and the labels, assignees and type it names; an issue form shows its fields (input, textarea, dropdown and checkboxes) and their answers become the issue body, with any description after them. A template's body opens in the description editor with its formatting; its HTML comments (`<!-- ... -->`), which GitHub never shows in an issue, are left out. A repository that turns blank issues off starts on its first template. A repository with no templates of its own uses those of its owner's `.github` repository
- Issue fields of the repository's owner are offered on the create form (text, number, date, single select, and multi select fields) and read back on every synced issue. The form shows the fields pinned to the chosen issue type, or to issues without a type when none is chosen; **Show more fields** adds the rest. GitHub reports the fields pinned to each issue type only to a token that can read the organization (the `read:org` scope on a classic token; an OAuth connection does not request it); without it, the form shows the fields pinned to issues without a type whichever type is chosen
- The value of the **Priority** issue field is shown as the issue's priority
- Search issues by text or by exact number format (e.g., `#42`)
- Track issue status across both platforms: Open, Closed, and Not planned or Duplicate for an issue closed for that reason
- The parent issue, sub-issues, "blocked by" and "blocking" dependencies, "relates to" links and mentions from other issues surfaced as linked issues
- Repository milestones sync as Release milestones, and the iterations of the Projects linked to the repository as Sprint milestones (see [Milestone Sync](./projects/settings/integrations.md#milestone-sync))
- A completed test run can post its results as a comment on the issues it covers, one comment per issue that later runs update. A project switches this on in its settings (see [Result Comments](./projects/settings/integrations.md#result-comments)); it needs a Personal Access Token or GitHub App connection
- Personal Access Token, OAuth 2.0 or GitHub App authentication (OAuth attributes issues to the individual user)
- Inbound webhook support for real-time status sync
- Works with both github.com and **GitHub Enterprise Server** — set the integration's optional **API Base URL** to your GHES API root (typically `https://<your-host>/api/v3`) to point the adapter, scope probes, and repository sync at your enterprise instance instead of github.com

### 5. **GitLab Integration**

Connect to GitLab for issue tracking across GitLab.com and self-managed GitLab instances.

**Features:**

- Create GitLab issues directly from TestPlanIt
- Support for issue types: Issue, Incident, and Task where the GitLab project offers it
- Labels, assignees and a milestone can be chosen on the create form
- Files added on the create form are uploaded to the GitLab project and linked from the created issue's description
- Search issues by text or by exact key format (e.g., `group/project#42`)
- Track issue status across both platforms
- Linked-issue support (related issues on every tier; blocking links where the GitLab tier has them)
- Images uploaded into an issue's description or comments are offered as context for [AI test case generation](./llm-test-generation.md#images-as-generation-context)
- Milestones, including those of the project's parent groups, sync as release [Milestones](./projects/milestones.md)
- Personal Access Token or OAuth 2.0 authentication (OAuth attributes issues to the individual user)
- Inbound webhook support for real-time status and milestone sync
- Works with both GitLab.com and self-managed instances

### 6. **Jira Integration**

Full bi-directional integration with Atlassian Jira, supporting both Cloud and Server/Data Center deployments.

**Features:**

- Create Jira issues directly from TestPlanIt
- Rich text formatting preserved using Atlassian Document Format (ADF)
- Images and videos embedded in the issue description are uploaded to the created Jira issue as attachments
- Automatic user matching between TestPlanIt and Jira
- Support for custom fields and issue types
- The **Sprint** field lists the active and future sprints from the project's Jira Software boards
- Real-time status synchronization
- Both OAuth 2.0 and API Key authentication

### 7. **MantisBT Integration**

Connect to a self-hosted MantisBT instance for issue tracking.

**Features:**

- Create MantisBT issues directly from TestPlanIt, choosing the category and priority
- Search issues by text (summary) or by exact reference (e.g., `#42`)
- Maps MantisBT **categories** to issue types; statuses and priorities are discovered from your instance
- Custom fields of the linked project are offered on the create form (string, email, textarea, numeric, float, date, enumeration, list, radio, checkbox, and multi-selection list fields) and read back on every synced issue
- Files added on the create form are uploaded to the created issue as attachments
- Linked-issue (relationships) support
- Images attached to an issue or its notes are offered as context for [AI test case generation](./llm-test-generation.md#images-as-generation-context)
- Versions sync as release [Milestones](./projects/milestones.md); an issue belongs to a version it targets or was fixed in. MantisBT cannot list a version's issues, so TestPlanIt reads the whole project to find them: a project of 20,000 or more issues syncs its versions without their issues
- API token authentication (MantisBT has no OAuth)
- Inbound webhook support for status sync via a MantisBT webhook plugin
- Configurable instance URL — works with any self-hosted MantisBT deployment

### 8. **OpenProject Integration**

Connect to OpenProject, cloud or self-hosted, for work package tracking. OpenProject 17.5 and later is supported.

**Features:**

- Create work packages directly from TestPlanIt, choosing the type and priority
- Search work packages by text (subject) or by exact reference (e.g., `#42`, or `PROJ-42` on an instance that uses project-based identifiers)
- Maps OpenProject **types** to issue types; statuses and priorities are discovered from your instance
- Assignee, version, and the custom fields of the selected type and project are offered on the create form (text, long text, integer, float, date, boolean, list, user, and version fields) and read back on every synced work package. A long text field is written in the rich text editor and sent as Markdown
- Files added on the create form are uploaded to the created work package as attachments
- Relations surfaced as linked issues
- Images attached to a work package are offered as context for [AI test case generation](./llm-test-generation.md#images-as-generation-context)
- Versions, including those other projects share with the project, sync as release [Milestones](./projects/milestones.md), and sprints sync as sprint Milestones
- API token authentication, or OAuth 2.0 (OAuth attributes work packages to the individual user)
- Inbound webhook support for real-time status sync
- Configurable instance URL — works with OpenProject cloud and any self-hosted deployment

### 9. **Redmine Integration**

Connect to a self-hosted Redmine instance for issue tracking.

**Features:**

- Create Redmine issues directly from TestPlanIt, choosing the tracker and priority
- Search issues by text (subject) or by exact reference (e.g., `#42`)
- Maps Redmine **trackers** to issue types; statuses and priorities are discovered from your instance
- Custom fields of the selected tracker and project are offered on the create form (text, long text, integer, float, date, boolean, list, key/value list, version, and user fields) and read back on every synced issue
- Files added on the create form are uploaded to the created issue as attachments
- Linked-issue (relations) support
- Images attached to an issue are offered as context for [AI test case generation](./llm-test-generation.md#images-as-generation-context)
- Versions, including those other projects share with the project, sync as release [Milestones](./projects/milestones.md)
- API key authentication (Redmine has no OAuth)
- Inbound webhook support for status and version sync: Redmine's own signed webhooks on 7.0 and later, the `redmine_webhook` plugin on 6 and older
- Configurable instance URL — works with any self-hosted Redmine deployment

### 10. **Simple URL Integration**

A flexible integration for any issue tracking system that uses URL-based linking.

**Features:**

- Configure a base URL pattern with `{issueId}` placeholder
- Manually link issues by entering issue IDs
- Support for any system with predictable issue URLs
- Minimal configuration required - just a base URL

**How it works:**

- Set a base URL like `https://your-tracker.com/issues/{issueId}`
- When linking issues, enter the issue ID (e.g., "ISSUE-123")
- TestPlanIt replaces `{issueId}` with the actual ID to create the link

## Managing Integrations

### Administrator Setup

1. Navigate to **Administration** → **Issue Integrations**
2. Click **Add Issue Integration**
3. Select your integration type (Azure DevOps, ClickUp, Gitea/Forgejo/Gogs, GitHub, GitLab, Jira, MantisBT, OpenProject, Redmine, or Simple URL)
4. Fill in the integration details:

```yaml
Name: "Production Jira"
Provider: JIRA
Auth Type: API_KEY or OAUTH2
Status: ACTIVE
```

### Configuration by Provider

#### Azure DevOps

1. Generate a Personal Access Token in **Azure DevOps** → **User Settings** → **Personal Access Tokens**
2. Required scopes:
   - `Work Items (Read & Write)` — Create and update work items
   - `Project and Team (Read)` — Read project and team information
3. Configure in TestPlanIt:

```text
Personal Access Token: Generated from Azure DevOps settings
Organization URL: https://dev.azure.com/your-organization
```

**Notes:**

- The Organization URL is required (e.g., `https://dev.azure.com/myorg` or `https://myserver/tfs/DefaultCollection` for on-premises)
- Work item types are discovered dynamically from your Azure DevOps process template
- Priority values (1–4) map directly to Azure DevOps priority field values
- The create form shows the fields your organization added to the selected work item type (every field outside the built-in `System.` and `Microsoft.` namespaces). Built-in fields other than title, description, priority, and tags are not offered.
- Work items are always created as the account that owns the personal access token, regardless of which TestPlanIt user created them — Azure DevOps populates `System.CreatedBy` from the authenticating identity and does not allow setting it on another user's behalf

#### ClickUp with OAuth 2.0

ClickUp integrations are OAuth-only — ClickUp has no personal API token mode in TestPlanIt. Each user authorizes individually and tasks are created as that user.

1. In ClickUp, open **Settings → Apps** (`https://app.clickup.com/settings/apps`) and create a new app.
2. Set the app's **Redirect URL** to:

   ```text
   <your-testplanit-url>/api/integrations/oauth/clickup/callback
   ```

   TestPlanIt shows this exact URL (with a copy button) in the integration dialog when you choose ClickUp.
3. Copy the app's **Client ID** and **Client Secret**.
4. In TestPlanIt, add a ClickUp integration and enter the **Client ID** and **Client Secret**, plus:

   ```text
   ClickUp Team (Workspace) ID: Required — the number after app.clickup.com/ in any ClickUp URL
   Default ClickUp List ID: Optional — the List tasks are created in when a project has no linked List
   ```

5. Finish the shared steps in [Completing the OAuth setup](#completing-the-oauth-setup-all-providers). The **external project** you link to a TestPlanIt project is a ClickUp **List**; the picker shows every List in the workspace as `Space / Folder / List`.

**Notes:**

- ClickUp has no OAuth scopes. Access is granted per workspace on ClickUp's consent screen.
- ClickUp access tokens do not expire and are never refreshed. To cut off access, remove the app under **Settings → Apps** in ClickUp, or deauthorize it in TestPlanIt.
- ClickUp has no flat project concept: the Workspace ID is required so TestPlanIt can walk the Space → Folder → List hierarchy, and issue types are the workspace's **custom task types** (the plain Task is always offered).
- Custom task IDs (available on some ClickUp plans) are used as the issue key when a task has one; otherwise the ClickUp task ID is used.
- Statuses are defined per List in ClickUp and are passed through as-is; priorities map to ClickUp's Urgent / High / Normal / Low.
- ClickUp limits API calls per token (100 requests per minute on most plans). Bulk imports and large List pickers back off automatically.

#### Gitea / Forgejo / Gogs with Personal Access Token

1. Generate a Personal Access Token in your instance's **Settings** → **Applications**
2. No specific scopes required — the token inherits your user's repository permissions
3. Configure in TestPlanIt:

```text
Personal Access Token: Generated from your Gitea/Forgejo/Gogs settings
Instance URL: https://your-gitea-instance.com
```

**Note:** The instance URL is required for Gitea/Forgejo/Gogs. TestPlanIt uses it to
construct all API calls to your self-hosted instance.

With Personal Access Token authentication, issues are always created as the account that owns the token, regardless of which TestPlanIt user created them. For per-user attribution, use OAuth 2.0 below.

#### Gitea / Forgejo with OAuth 2.0

OAuth 2.0 gives **per-user attribution**: each user authorizes individually and issues are created as that user. Supported on Gitea and Forgejo (Gogs has limited OAuth support — use a Personal Access Token there).

1. In Gitea/Forgejo, create an OAuth2 application under **Settings → Applications** (or **Site Administration → Applications** for an instance-wide app).
2. Set the **Redirect URI** to:

   ```text
   <your-testplanit-url>/api/integrations/oauth/gitea/callback
   ```

3. In TestPlanIt, add a Gitea integration, choose **OAuth 2.0**, and enter the **Client ID** and **Client Secret** along with the instance URL.
4. Finish the shared steps in [Completing the OAuth setup](#completing-the-oauth-setup-all-providers) — the integration must be activated, assigned to a project, and have a linked repository before issues can be created.

#### GitHub with Personal Access Token

1. Create Personal Access Token in GitHub Settings
2. Required scopes:
   - `repo` - Full repository access
   - `write:issues` - Create and update issues
   - `read:org` - Optional. Lets the create form follow the issue fields pinned to each issue type
   - `read:project` - Optional. Lets milestone sync read the iterations of the Projects linked to the repository
3. Configure in TestPlanIt:

```text
Personal Access Token: Generated from GitHub settings
```

**Note:** With Personal Access Token authentication, issues are always created as the account that owns the token, regardless of which TestPlanIt user created them — the GitHub API does not allow setting the issue author on another user's behalf. For per-user attribution, use OAuth 2.0 below.

#### GitHub with OAuth 2.0

OAuth 2.0 gives **per-user attribution**: each user authorizes individually and issues are created as that user. Works with github.com and GitHub Enterprise Server.

1. In GitHub, create an OAuth App under **Settings → Developer settings → OAuth Apps** (for an org, **Organization settings → Developer settings**).
2. Set the **Authorization callback URL** to:

   ```text
   <your-testplanit-url>/api/integrations/oauth/github/callback
   ```

3. In TestPlanIt, add a GitHub integration, choose **OAuth 2.0**, and enter the **Client ID** and **Client Secret** from the OAuth App. For GitHub Enterprise Server, also set the optional API Base URL to your GHES API root. TestPlanIt requests the `repo` and `read:user` scopes. They do not cover GitHub Projects, so an OAuth connection syncs repository milestones but not Project iterations.
4. Finish the shared steps in [Completing the OAuth setup](#completing-the-oauth-setup-all-providers) — the integration must be activated, assigned to a project, and have a linked repository before issues can be created.

#### GitHub with a GitHub App

A GitHub App authenticates as itself, so no personal access token is involved. Issues are created by the App's bot account (`<app name>[bot]`), regardless of which TestPlanIt user created them. Works with github.com and GitHub Enterprise Server.

1. In GitHub, create a GitHub App under **Settings → Developer settings → GitHub Apps** (for an organization, **Organization settings → Developer settings → GitHub Apps**). Enter a name and a homepage URL. No callback URL is needed, and the App's own webhook can be switched off (**Webhook → Active**).
2. Give the App these permissions:
   - Repository permissions → **Issues**: Read and write
   - Repository permissions → **Contents**: Read-only (issue templates and issue forms)
   - Repository permissions → **Metadata**: Read-only (GitHub selects it)
   - Organization permissions → **Issue Types** and **Issue Fields**: Read-only, to offer them on the create form
   - Organization permissions → **Projects**: Read-only, to sync the iterations of the organization's Projects as Sprint milestones
3. Create the App and note its **App ID**. Under **Private keys**, generate a private key; GitHub downloads a `.pem` file.
4. Install the App (**Install App**) on the organization or account, and choose the repositories it may use. The **Installation ID** is the number at the end of the installation's settings URL (`…/settings/installations/<id>`).
5. In TestPlanIt, add a GitHub integration, choose **GitHub App**, and enter the **App ID**, the **Installation ID** and the whole contents of the `.pem` file as the **Private Key**. For GitHub Enterprise Server, also set the optional API Base URL to your GHES API root.
6. Click **Test Connection**. TestPlanIt exchanges the key for an installation access token, lists the repositories the App was installed on, and runs an issue search.

Only the repositories the App is installed on can be linked to a project. TestPlanIt renews the installation access token by itself; the private key is stored encrypted and is never shown again.

#### GitLab with Personal Access Token

1. Generate a Personal Access Token in **GitLab** → **User Settings** → **Access Tokens**
2. Required scopes:
   - `api` — Full API access (create/update issues)
   - `read_user` — Read user information for auth verification
3. Configure in TestPlanIt:

```text
Personal Access Token: Generated from GitLab settings
GitLab URL: https://gitlab.com (or your self-managed instance URL)
```

**Notes:**

- Leave GitLab URL blank to default to `https://gitlab.com`
- For self-managed instances, enter the full base URL (e.g., `https://gitlab.yourcompany.com`)
- The **Issue Type** field offers `Issue` and `Incident`, and `Task` when the GitLab project lists it as a work item type
- Priority is not a native GitLab concept and is not shown in the Create Issue form
- With Personal Access Token authentication, issues are always created as the account that owns the token, regardless of which TestPlanIt user created them. For per-user attribution, use OAuth 2.0 below.

#### GitLab with OAuth 2.0

OAuth 2.0 gives **per-user attribution**: each user authorizes individually and issues are created as that user. Works with GitLab.com and self-managed instances.

1. In GitLab, create an OAuth application under **User Settings → Applications** (or **Admin → Applications** for an instance-wide app).
2. Set the **Redirect URI** to:

   ```text
   <your-testplanit-url>/api/integrations/oauth/gitlab/callback
   ```

3. Select the `api` scope.
4. In TestPlanIt, add a GitLab integration, choose **OAuth 2.0**, and enter the **Client ID** (Application ID) and **Client Secret**, plus the instance URL for self-managed deployments.
5. Finish the shared steps in [Completing the OAuth setup](#completing-the-oauth-setup-all-providers) — the integration must be activated, assigned to a project, and have a linked project before issues can be created.

#### Jira with API Key

1. Generate API token from [Atlassian Account Settings](https://id.atlassian.com/manage/api-tokens)
2. Configure in TestPlanIt:

```text
Email: your-email@company.com
API Token: Generated from Atlassian account settings
Jira URL: https://your-domain.atlassian.net
```

:::warning Reporter attribution requires Jira admin permissions

Setting the **reporter** on a created issue calls Jira's `reporter` field, which is only honored when the API token account holds the Jira administrator (**Modify Reporter**) permission. Most accounts with create-issue access do **not** have this permission.

When the account lacks it, or the Reporter field is not on the project's create screen, Jira refuses the supplied reporter. TestPlanIt then creates the issue without it, and Jira records the **API token owner** as the reporter — **even when the TestPlanIt user's email matches a Jira user's email.** The person creating the issue sees a notice when this happens. This is the most common cause of "all issues are created by the same user" reports.

To get accurate per-user reporter attribution, either grant the API token account the Modify Reporter permission and make sure the Reporter field is on the project's create screen, or use [OAuth 2.0](#jira-with-oauth-20) (Jira Cloud only) instead.

:::

When using API key authentication, and assuming the account has the required permission, the issue reporter is determined by:

1. Matching TestPlanIt user email with Jira user email
2. If no email match, matching display names
3. If no match found (or the account lacks the Modify Reporter permission), the API token owner becomes the reporter

#### Jira Server / Data Center

The same **API Key** integration supports self-hosted Jira Server and Data Center instances. TestPlanIt auto-detects the deployment by probing `{jira-url}/rest/api/2/serverInfo` and switches to **REST API v2** (`/rest/api/2/...`) — Jira Server / Data Center does **not** ship the Cloud-only REST API v3, so the integration must use v2.

Two credential shapes are supported (pick one):

- **Personal Access Token (recommended)** — generate a PAT in Jira → *Personal Access Tokens*. Leave **Email** blank and paste the token in **API Token**. TestPlanIt sends it as `Authorization: Bearer <token>`.

  ```text
  API Token: <your-jira-data-center-pat>
  Jira URL: https://jira.mycompany.domain
  ```

- **Username + password (Basic)** — leave **Email** and **API Token** blank and fill in the **Username** and **Password** fields instead. TestPlanIt sends `Authorization: Basic <base64(username:password)>`.

  ```text
  Username: your-username
  Password: your-password
  Jira URL: https://jira.mycompany.domain
  ```

Reporter attribution on Server / Data Center matches users by `name`/`key` (Cloud matches by `accountId`); the same Modify Reporter permission rule above applies.

Rich text in issue descriptions and comments is sent as [Jira Wiki Markup](https://jira.atlassian.com/secure/WikiRendererHelpAction.jspa?section=all) (Server / Data Center's native format) and read back using Jira's own rendering, so formatting — bold, headings, lists, links, code — is preserved. This assumes the Description and Comment fields use the default **Wiki Style Renderer**. If your administrator has switched a field to the **Default Text Renderer** (Administration → Issues → Field Configurations → Renderers), formatting will appear as literal markup there; switch it back to the Wiki Style Renderer to restore rich text.

If auto-detection ever picks the wrong deployment, force it by adding `deploymentType: "server"` (or `"cloud"`) and optionally `authScheme: "bearer"` (or `"basic"`) to the integration's settings.

#### Jira with OAuth 2.0

OAuth 2.0 is Atlassian's preferred authentication path for **Jira Cloud** and is recommended for any team where per-user reporter attribution and granular scoping matter. Each user authorizes individually and issues are created as that user.

:::note OAuth 2.0 is Cloud-only

The Atlassian 3LO OAuth flow used here routes through the `api.atlassian.com` gateway and is not available on Jira Server / Data Center. Self-hosted instances should use [API Key](#jira-server--data-center) (PAT or Basic) instead.

:::

1. Create an OAuth 2.0 (3LO) integration in the [Atlassian Developer Console](https://developer.atlassian.com/console).
2. Under **Permissions**, add scopes from **two** separate APIs — TestPlanIt calls both the Jira platform REST API and the Jira Software (Agile) REST API, and Atlassian governs them independently:

   | Console permission    | Tab                 | Scopes                                                        | Needed for                                                     |
   | --------------------- | ------------------- | ------------------------------------------------------------- | -------------------------------------------------------------- |
   | **Jira API**          | **Classic scopes**  | `read:jira-work`, `write:jira-work`, `read:jira-user`         | Issues, search, comments, and Fix Version (release) milestones |
   | **Jira API**          | **Granular scopes** | `read:project:jira`                                           | Board discovery for sprint import                              |
   | **Jira Software API** | **Granular scopes** | `read:board-scope:jira-software`, `read:sprint:jira-software` | Sprint (iteration) milestones and sprint webhook routing       |

   Note that `read:project:jira` sits on the **Jira API** permission alongside the classic scopes, not with the Jira Software ones — mixing classic and granular scopes on the same permission is expected here. TestPlanIt also requests `offline_access` during authorization so it can refresh tokens; you don't add that one in the console.

   :::caution Sprint import fails without the Jira Software scopes

   Atlassian does not accept classic scopes for the Jira Software REST API, so `read:jira-work` alone never authorizes `/rest/agile/1.0/`. If the three granular scopes are missing, [milestone import](./projects/milestones.md#import-from-the-tracker) fails with:

   ```text
   <PROJECT>: HTTP 401: {"code":401,"message":"Unauthorized; scope does not match"}
   ```

   The failure looks selective — Fix Versions keep working because they come from the platform API, while sprints do not. If the app is missing a scope entirely, authorization stops earlier with a message naming the scope to add.

   :::

3. Under **Authorization**, set the **Callback URL** to:

   ```text
   <your-testplanit-url>/api/integrations/oauth/jira/callback
   ```

   TestPlanIt shows this exact URL (with a copy button) in the integration dialog when you choose OAuth 2.0, so you don't have to construct it by hand.
4. In TestPlanIt, add a Jira integration, choose **OAuth 2.0**, and enter the **Client ID** and **Client Secret** from the app, plus your Jira site URL (e.g. `https://your-domain.atlassian.net`).
5. Finish the shared steps in [Completing the OAuth setup](#completing-the-oauth-setup-all-providers) — the integration must be authorized, activated, assigned to a project, and have a linked project before issues can be created.

#### MantisBT

1. Create an API token in MantisBT under **My Account → API Tokens**
2. Copy the generated token (it is shown only once)
3. Configure in TestPlanIt:

```text
MantisBT API Token: Your API token
MantisBT URL: https://your-mantisbt-instance.com
```

**Notes:**

- The MantisBT URL is required — TestPlanIt appends `/api/rest` to it for all API calls.
- The API token inherits the permissions of the user it belongs to. Use a dedicated **service account** for shared integrations so issue creation and reads are not tied to one person's account.
- MantisBT **categories** are used as the issue type; statuses and priorities are read from your instance.
- MantisBT has no OAuth — issues are always created as the account that owns the API token.
- The linked MantisBT project must have at least one **category** defined, since MantisBT requires a category on every new issue.
- The create form shows the custom fields that MantisBT displays or requires when reporting an issue in the linked project. They appear once a category is selected. Fields marked as required for reporting must be filled in, or MantisBT rejects the issue.
- A custom field whose values MantisBT computes from the project (`=versions`, `=released_versions`, `=future_versions`, or `=categories`) lists the project's versions or categories. Version lists leave out obsolete versions.
- A custom field whose values come from a custom function added to your MantisBT installation is shown as a text input; type the value exactly as MantisBT lists it.
- MantisBT ignores a value for a custom field that the API token's account is not allowed to edit.

#### OpenProject with API Token

1. In OpenProject, open **Account settings → Access tokens** and add an **API token**
2. Copy the generated token (it is shown only once)
3. Configure in TestPlanIt:

```text
OpenProject API Token: Your API token
OpenProject URL: https://your-openproject-instance.com
```

**Notes:**

- OpenProject 17.5 or later is required.
- The OpenProject URL is required — TestPlanIt appends `/api/v3` to it for all API calls.
- The API token has the permissions of the user it belongs to. Use a dedicated **service account** for shared integrations so work package creation and reads are not tied to one person's account.
- With API token authentication, work packages are always created as the account that owns the token, regardless of which TestPlanIt user created them. For per-user attribution, use OAuth 2.0 below.
- OpenProject **types** (Task, Bug, Feature, …) are used as the issue type; statuses and priorities are read from your instance.
- API tokens must be enabled in OpenProject: **Administration → API and webhooks → API → Enable API tokens**, which is on by default.
- A work package is shown by the identifier OpenProject displays: `#42`, or `PROJ-42` when project-based identifiers are turned on (**Administration → Work packages → Identifiers**). Either way, searching for a number such as `#42` finds the work package with that instance-wide number.
- The create form shows the assignee, the version, and the custom fields that apply to the selected type in the linked project, and marks the ones OpenProject requires. Link (URL), hierarchy, weighted item list, and calculated value custom fields are not offered.

#### OpenProject with OAuth 2.0

OAuth 2.0 gives **per-user attribution**: each user authorizes individually and work packages are created as that user.

1. In OpenProject, an administrator adds an OAuth application under **Administration → Authentication → OAuth applications**.
2. Set the **Redirect URI** to:

   ```text
   <your-testplanit-url>/api/integrations/oauth/openproject/callback
   ```

3. Select the **api_v3** scope and keep the application **confidential**.
4. In TestPlanIt, add an OpenProject integration, choose **OAuth 2.0**, and enter the **Client ID** and **Client Secret** along with the OpenProject URL.
5. Finish the shared steps in [Completing the OAuth setup](#completing-the-oauth-setup-all-providers) — the integration must be activated, assigned to a project, and have a linked OpenProject project before work packages can be created.

#### Redmine

1. Enable the REST API in Redmine: **Administration → Settings → API → Enable REST web service**
2. Copy your API key from **My account → API access key**
3. Configure in TestPlanIt:

```text
Redmine API Key: Your API access key
Redmine URL: https://your-redmine-instance.com
```

**Notes:**

- The Redmine URL is required — TestPlanIt uses it for all API calls.
- The API key inherits the permissions of the user it belongs to. Use a dedicated **service account** for shared integrations so issue creation and reads are not tied to one person's account.
- Redmine **trackers** (Bug, Feature, Support, …) are used as the issue type; statuses and priorities are read from your instance.
- The create form shows the custom fields that apply to the selected tracker in the linked project. Redmine only describes custom fields (their format, choices, and whether they are required) to **administrators**. With a non-administrator API key the form shows the project's custom fields as plain text inputs (Redmine 4.2 and later): enter a date as `YYYY-MM-DD`, a boolean as `1` or `0`, and a version, user, or key/value choice by its numeric ID.
- Redmine has no OAuth — issues are always created as the account that owns the API key.
- The linked Redmine project must have **trackers enabled** and the **Issue tracking** module active, or issue creation will fail with a "Tracker cannot be blank" error.

#### Simple URL

```text
Base URL: https://your-tracker.com/issues/{issueId}
```

The `{issueId}` placeholder will be replaced with the actual issue ID when creating links.

**Note:** Simple URL integrations do not authenticate against an external API — they only build link-out URLs. As a result:

- No API Key or authentication credentials are required
- The **Test Connection** action is not available
- **Sync** is not supported (issues are entered manually and do not pull data from the external system)

#### Completing the OAuth setup (all providers)

Creating the OAuth app and entering the Client ID/Secret is only half the setup. Issue creation stays blocked until an administrator (or project manager) finishes these steps **in order**:

1. **Activate the integration by authorizing it.** A new OAuth 2.0 integration shows **Awaiting authorization** — this is expected, not an error. (**Test Connection** cannot check an OAuth Client ID and Secret and reports **OAuth credentials not checked**; they are checked when someone authorizes and signs in.) In **Administration → Issue Integrations**, click **Authorize** on the integration row, and grant access on the provider's consent screen. This connects your account and flips the integration to **Active**. An integration that is not yet Active does not appear when assigning to a project.
2. **Assign it to a project.** In **Project Settings → Issue Integrations**, click **Assign** on the integration.
3. **Link an external project (repository).** In the integration's settings panel, use **Linked External Projects → Add Projects**, select the target repository (e.g. `owner/repo`), click **Add Selected**, then **Save Settings**. This step is required — without a linked external project the Create Issue dialog reports **"Integration Not Configured"** and the **Create** button stays disabled.
4. **Authorize the remaining users — once per user.** Authorization is per-user, so each *additional* person who will create issues clicks **Authenticate** in the Create Issue or Link Issue dialog (project administrators can also authorize from **Project Settings → Issue Integrations**) and grants access on the provider's consent screen. (The admin who activated the integration in step 1 is already authorized.) Every issue is then attributed to the individual who created it.

### Editing Integrations

1. Click the **Edit** button next to an integration
2. Update configuration as needed
3. **Note**: Changing authentication type may require users to re-authorize

### Limiting an Integration to Selected Projects

An integration is available to every project unless you limit it. In the integration's Add or Edit dialog:

1. Turn on **Limit to selected projects**.
2. Choose the projects under **Projects**. With no project selected, no project can use the integration.
3. Optionally, for each selected project, enter the external projects it can link under **External projects**: names, keys or IDs, separated by commas. `*` stands for any text, so `mobile/*` covers `mobile/app` and `mobile/sdk`. Upper and lower case are treated alike. An empty field allows every external project the connection reaches.

For a limited integration:

- **Project Settings → Issue Integrations** offers the integration only in the selected projects, and **Add Projects** lists only the external projects that project is allowed to link.
- Assigning the integration, or linking an external project, outside the list is refused, in the app and through the API.
- A system administrator who assigns the integration to a project, from the project's settings or from **Administration → Projects**, adds that project to the list. The external projects named for a project are changed only here, in the integration's dialog.
- The **Available to** column of the integrations table shows **All projects**, or the projects on the list.

Saving a list that no longer covers something a project uses switches that link off. The dialog shows how many links that is before you save.

- A project that is no longer selected loses the integration: it becomes inactive for that project, and the project's inbound issue webhook is removed.
- An external project that a project is no longer allowed is removed from that project's linked external projects. If it was the default, another linked project becomes the default. If it was the last one, the project loses the integration.

The project's integration settings are kept, and so are the issues and milestones already synced, with their links. Turning **Limit to selected projects** off makes the integration available to every project again and clears the list; links that were switched off stay off until someone assigns them again.

### Deleting Integrations

To delete an integration, click **Delete** next to it in **Administration → Issue Integrations** and confirm.

:::warning
Deleting an integration cannot be undone. It:

- Removes the integration's configuration, credentials and every user's authorization token.
- Removes the integration from every project that uses it, along with each project's settings for it: the linked external projects and the milestone sync, requirement sync and result comment settings.
- Keeps the issues and milestones that came from it, with their links to test cases, runs, sessions and results, but leaves them without an integration. They stop syncing, and synced requirements and milestones become editable.
:::

### Connecting the Same Tracker Again

When you add a new integration for a tracker whose integration was deleted, TestPlanIt reconnects the issues and milestones that were left behind instead of creating duplicates. Reconnected records keep their links to test cases, runs, sessions and results, and sync again.

- **When the integration is assigned to a project**, a background job asks the tracker for each issue in the project that has a tracker link but no integration. An issue is reconnected when the tracker returns it under the same URL. The confirmation message shows how many issues are being checked.
- **When an issue is imported or linked through the integration**, an existing record of the same tracker issue that has no integration is reconnected and updated. No second record is created.
- **When a release or iteration is imported or tracked again**, the project's existing milestone for it is reconnected.

Limitations:

- **Project settings are not restored.** Link the external projects again and set up milestone sync, requirement sync and result comments again in **Project Settings → Issue Integrations**.
- **Tracker values replace local edits.** A reconnected requirement or milestone follows the tracker again. Its title, description, status, priority and parent (for a milestone: name, dates and state) are overwritten with the tracker's values, including edits made while it had no integration. A requirement that was [detached](projects/requirements.md#provenance-manual-synced-and-detached) keeps its local content.
- **An issue is recognized by its tracker URL.** If the URL changed after the integration was deleted (the tracker project or repository was renamed or moved, or the tracker has a new address), the issue is not recognized and importing it creates a new record. GitLab's two addresses of an issue, `/-/issues/<number>` and `/-/work_items/<number>`, count as the same URL.
- **The background check only reconnects issues the integration can read.** An issue the new credentials cannot read stays without an integration until it is imported or linked again.
- **Existing duplicates are not merged.** If the new integration already has its own record of a tracker issue, the older record stays without an integration.
- **Simple URL integrations are not reconnected.** Their issues store an ID only, with no tracker URL to recognize them by.

### Re-syncing Linked Issues

Each integration row exposes a **Re-sync linked issues** action (the refresh icon). It queues a background job that refreshes every issue **already linked into TestPlanIt** for that integration — pulling the latest status, priority, title, and description from the external tracker. A toast confirms the job was queued; the Issues table updates automatically when it finishes.

:::info
This action **re-syncs issues that already exist in TestPlanIt — it does not import new issues from the external tracker.** Issues enter TestPlanIt when you link them (see [Manual Linking](#manual-linking)), when an [inbound webhook](#real-time-updates-via-inbound-webhooks) references them for the first time, or when a project administrator runs a [bulk import](projects/settings/integrations.md#importing-issues-in-bulk) of a linked external project; a re-sync only refreshes that existing set. The action is unavailable for **Simple URL** integrations, which have no upstream API to pull from.
:::

## Project Configuration

After creating an integration, assign it to projects:

1. Go to **Project Settings** → **Issue Integrations**
2. Click **Assign** on the integration you want to use. An integration that a system administrator has [limited to other projects](#limiting-an-integration-to-selected-projects) is not listed.
3. The integration settings panel appears below

### Linking External Projects

**Linking at least one external project is required before you can create issues** through an integration — until you do, the Create Issue dialog reports "Integration Not Configured". A single TestPlanIt project can also connect to **multiple external projects** through one integration. For example, one Jira integration can link to three different Jira projects (e.g., a bug tracking project, a feature project, and an ops project).

The same external project can be linked from more than one TestPlanIt project. An issue that several projects import, resolve by key, or link is **one issue in TestPlanIt, shared by all of them**: each project sees it in its Issues list and can link it to its own test cases, test runs, sessions, and milestones. The project that imported it first is its home project, and only the home project lists it in its Requirements tree.

**To link external projects:**

1. In the integration settings, find the **Linked External Projects** card
2. Click **Add Projects**
3. Search and select one or more external projects from the dropdown
4. Click **Add Selected**
5. The first linked project automatically becomes the **default** (shown with a filled star)

**Managing linked projects:**

- **Set as default**: Hover over a non-default project's star icon and click to make it the default. The default project is pre-selected when creating new issues.
- **Per-project default issue type** (Jira and GitHub): Each linked project can have its own default issue type. Set it using the inline **Default Issue Type** selector on each project row. For GitHub the choices are the issue types of the repository's owner, and the create form starts on the chosen one.
- **Remove a project**: Click the trash icon, then confirm. Removing a project stops syncing issues from it but does not delete previously synced issues. Removed projects can be re-added later.

**What the linked projects limit:**

With an integration that connects through an API key, a personal access token, or a GitHub App, every user works through the integration's one tracker account. For those integrations the linked external projects decide what a user can reach:

- Searching issues, and reading issue types, fields, statuses, sprints, and assignable users, works only for an external project linked to a TestPlanIt project the user can open. A request for any other external project is refused.
- A search has to name a linked external project. A project with no linked external project cannot search the tracker.
- A new issue can only be created in an external project that the TestPlanIt project links.
- An issue's live details and its related issues are read from the tracker only when TestPlanIt already holds the issue, or when the issue belongs to a linked external project. An issue that TestPlanIt holds stays visible to every project, as described above.
- The list under **Add Projects**, which shows every external project the tracker account can see, is available to system administrators and to users who can change the project's integration settings.

System administrators are not limited to the linked projects. With an OAuth integration each user works through their own tracker account, and the tracker decides what that user can reach.

### One Integration per Project

A project has one active issue integration at a time. Assigning a different integration deactivates the previous one. To reach several of a tracker's projects, link multiple external projects through the one integration (see above).

## User Authorization (OAuth)

### Initial Authorization

For OAuth integrations, users must:

1. Open the Create Issue or Link Issue dialog on a test case, run, or result
2. Click **Authenticate**
3. Log in to the external service
4. Grant permissions to TestPlanIt
5. Return to TestPlanIt automatically

### Token Refresh and Re-authorization

When an OAuth access token is expired — or within a few minutes of expiring — TestPlanIt refreshes it automatically the next time the integration is used, including from background issue and milestone syncs, as long as a refresh token is on record (Gitea/Forgejo, GitLab, Jira, OpenProject, and GitHub OAuth apps with expiring user tokens issue these; a GitHub OAuth app without token expiration issues tokens that never expire and need no refresh). The refreshed token is saved transparently, so users normally never notice expiration.

Re-authorization is only required when there is no usable refresh token — for example, the refresh token was revoked, expired from inactivity, or the OAuth app was not granted offline access. When that happens, the connection's owner receives a notification (bell and, depending on their notification preferences, email) with a **Reconnect** link that starts the consent flow directly. They can also re-authorize from anywhere the connection is used:

- When creating an issue, the dialog shows an **Authenticate** button that opens the consent window in place.
- At any time, a project admin can re-authorize from **Project Settings → Issue Integrations**.
- An administrator can re-authorize their own connection from **Administration → Issue Integrations**, by editing the integration and using the **Re-authorize** button. This replaces the existing token in place — there is no need to delete and re-add the integration.

Each user authorizes and refreshes independently, so re-authorizing only affects the user who does it.

:::caution Adding scopes requires everyone to re-authorize

Providers bind the granted scope set to the connection at consent time and carry it unchanged through every refresh. So when an OAuth app gains new scopes — for example, adding the [Jira Software scopes](#jira-with-oauth-20) for sprint import — existing connections keep their old, narrower permissions indefinitely. Refreshing does not widen them. Revoking the app in the provider's account settings invalidates the stored refresh token, so the next time TestPlanIt uses the connection the owner is notified to reconnect — but until each user re-authorizes, their connection keeps its old scope set.

Every user who has authorized the integration must re-authorize before the new scopes take effect for them. This matters even for features that aren't user-specific: milestone import borrows whichever authorized token was refreshed most recently, so a single teammate still holding an old-scope token can make the import fail again after it appeared to be fixed.

:::

## Creating External Issues

### From Test Results

1. After a test failure, click the **Create Issue** button
2. Choose between internal issue or external integration
3. For external issues:
   - If multiple external projects are linked, select the target project from the **External Project** dropdown (the default project is pre-selected)
   - The default issue type for the selected project is automatically applied
   - The form dynamically loads fields from the external system
   - Required fields are marked with asterisks
   - On Azure DevOps, ClickUp, Gitea, GitHub, GitLab, Jira and OpenProject, write the description in the rich text editor. It is converted to the tracker's own format when the issue is created (see [Rich Text and Formatting](#rich-text-and-formatting)). MantisBT and Redmine take the description as plain text, sent as typed
   - On Azure DevOps, ClickUp, GitLab, Gitea, Redmine and MantisBT, add up to 10 files under **Attachments**. They are uploaded to the created issue. If a file cannot be attached, the issue is still created and a message names the file. The Jira form attaches the images and videos embedded in its description instead, and GitHub offers no way to attach files
   - An image or video added in the description editor is uploaded to the created issue as an attachment and is not shown inside the description. The editor takes no images or videos on GitHub, and none while an issue form is selected
   - OpenProject long text fields and Azure DevOps rich text (HTML) fields are also written in the rich text editor, without images or videos. Other long text fields, and the text answers of an issue form, are plain text boxes
4. Submit to create the issue in the external system

To record a failure and report it in one step, use [Save and Report Issue](./projects/test-case-execution.md#save-and-report-issue) in the **Add Result** dialog. It saves the result and opens the form filled in from it.

The Create Issue form shows the title, description, required fields and long-text fields on the left, and the optional fields, such as labels, assignees and milestone, on the right.

### From Test Cases

1. Open a test case
2. Click **Link Issue** or **Create Issue**
3. Select the integration
4. Fill in issue details
5. The issue will be linked to the test case

## Issue Linking and Synchronization

### Automatic Linking

When creating issues from TestPlanIt:

- Issues are automatically linked to the source artifact (test case, test run, etc.)
- Links are bidirectional when supported by the integration
- Issue status updates can trigger test status changes

### Manual Linking

1. Open any test artifact
2. Click **Link Existing Issue**
3. Search for the issue — when multiple external projects are linked, the search automatically fans out across all projects and merges results into one list
4. Each result shows a **project-key badge** (e.g., PROJ, WEB) so you can see which project it came from
5. Use the **filter chips** below the search bar to narrow results to a specific project
6. Select and link the issue

### Issues From Several Repositories

One GitHub, GitLab or Gitea integration can serve several repositories, and each repository numbers its issues from 1. TestPlanIt keeps an issue per repository, so issue 7 of `acme/app` and issue 7 of `acme/docs` are two records, each with its own links, status and sync.

- GitLab and Gitea issues are named with their repository (`acme/app#7`). GitHub issues are named by number alone (`#7`); the issue's link leads to the repository it belongs to.
- When a repository is renamed or moved, its issues follow it the next time each one syncs, as long as the tracker still answers under the old path. An issue that is imported under the new path before it has synced is created as a new record.

### Simple URL Integrations

For projects using a Simple URL integration, the Add/Link flow is slightly different since there is no external API to search:

1. Open the test case in edit mode and click **Link Issue**
2. A Search Issues dialog opens — use the combobox to find an existing issue (previously added under this integration)
3. If the issue has not been added yet, click **+ Add Issue** and enter the ID it has in your tracker and a name. This records the issue in TestPlanIt; it does not create anything in the tracker
4. TestPlanIt constructs the external link at render time from the integration's current Base URL template (with `{issueId}` replaced). The URL is not stored on the issue, so updating the Base URL on the integration instantly updates every linked issue's link.

### Status Synchronization

When enabled, TestPlanIt can:

- Update test status when linked issues are resolved
- Create follow-up issues for recurring failures
- Track issue resolution time for metrics

### Real-time updates via inbound webhooks

For Azure DevOps, ClickUp, Gitea/Forgejo/Gogs, GitHub, GitLab, Jira, MantisBT, OpenProject, and Redmine integrations, TestPlanIt can also subscribe to events emitted by the external tracker so issue changes appear in TestPlanIt without waiting for a manual refresh. When an inbound webhook is configured for a project:

- Status, assignee, and other supported fields on linked issues update within seconds of the change in the external tracker.
- New issues filed directly in the external tracker are imported into TestPlanIt's Issues list automatically the first time they are referenced by a webhook event.
- Open browser tabs reflect the change in near-real time through a project-scoped event stream — no page reload required.

Inbound webhooks are configured per project from **Project Settings** → **Webhooks**. They are 1:1 with the project's active issue integration: switching the integration to a different provider (or removing it) automatically removes the inbound webhook so it cannot drift out of sync. See [Webhooks](./webhooks.md) for setup, secret rotation, health monitoring, delivery replay, and security details.

## Field Mapping and Transformation

### Dynamic Field Discovery

TestPlanIt automatically discovers fields from external systems. The level of dynamic
field support varies by provider:

- **Azure DevOps**: Work item types are discovered per-project; the fields your organization added to a type are discovered per type
- **ClickUp**: Custom task types are discovered as issue types; the linked List's custom fields are discovered per List (ClickUp scopes fields to Lists rather than task types)
- **GitHub**: The issue fields of the repository's owner are discovered per repository, together with the issue types each field is pinned to
- **GitLab / Gitea**: Fixed field set (title, description, labels); no custom fields
- **Jira**: Full dynamic discovery — issue types, required fields, and custom fields
  are fetched per-project and per-issue-type from the create metadata API
- **MantisBT**: Categories are discovered as issue types; statuses, priorities, and the linked project's custom fields are read from the instance
- **OpenProject**: Types are discovered per project as issue types; statuses and priorities are read from the instance, and the fields of the selected type, custom fields included, are read from OpenProject's own create form
- **Redmine**: Trackers are discovered as issue types; statuses, priorities, and custom fields are read from the instance

### Custom Field Support

Supported custom field types:

- Text fields (single/multi-line)
- Select lists (single/multi)
- User pickers
- Date/time fields
- Number fields
- Checkboxes
- Labels

### Rich Text and Formatting

TestPlanIt preserves rich text formatting when creating external issues:

**Supported Formatting:**

- **Bold**, *italic* and ~~strikethrough~~ text
- Bulleted and numbered lists, including nested lists
- Task lists on the Markdown trackers: start a list item with `[ ]` or `[x]`
- Headers and subheaders
- Block quotes and horizontal rules
- Code blocks and inline code
- Tables (when supported by target system)
- Links and mentions

Underline and text colour have no Markdown equivalent. On the Markdown trackers the text is kept and that styling is dropped.

Text typed in the editor is sent as text: a character that Markdown would read as formatting, such as `*` or `#` before a number, is escaped so that it appears in the tracker as typed. To format text, use the toolbar, or paste Markdown into the editor, which converts it.

**Format Conversion:**

TestPlanIt automatically converts between:

- TipTap Editor JSON → Atlassian Document Format (Jira)
- TipTap Editor JSON → Markdown (ClickUp, Gitea/Forgejo/Gogs, GitHub, GitLab, OpenProject; also MantisBT and Redmine for a description filled in from a test result and left unchanged)
- TipTap Editor JSON → HTML (Azure DevOps)
- User references → Account IDs
- Dates → ISO 8601 format
- Files → Attachments (when supported)

### How Issue Descriptions Are Displayed

The description of a linked issue appears in the issue's hover card, in the **Description** column of the issue lists, and in the results of the Search Issues dialog. How it is shown depends on the format the tracker stores it in:

| Tracker                                                  | Shown as                             |
| -------------------------------------------------------- | ------------------------------------ |
| GitHub, GitLab, Gitea/Forgejo/Gogs, ClickUp, OpenProject | Formatted Markdown                   |
| Jira, Azure DevOps                                       | The formatting stored by the tracker |
| Redmine, MantisBT, Simple URL                            | Plain text, with its line breaks     |

For the Markdown trackers:

- Headings, bold and italic text, strikethrough, bulleted and numbered lists, task lists, tables, quotes, and code blocks are shown formatted.
- Task-list checkboxes show whether each item is ticked. They are read-only; change them in the tracker.
- A single line break within a paragraph is kept for GitHub, Gitea/Forgejo/Gogs, ClickUp, and OpenProject, and joined into one line for GitLab, the same as each tracker displays it.
- Images are shown as a link to the image, not loaded inline.
- Links open in a new tab. A link without a full address (for example, a link relative to the repository) is shown as plain text.

Hover cards and search results show the first few lines of the description. Click the **Description** cell in an issue list to read all of it. The Description column itself shows plain text.

## User Management and Permissions

### User Matching

For API key integrations, TestPlanIt attempts to match users between systems:

1. **Email Matching**: Primary method using email addresses
2. **Name Matching**: Falls back to display name comparison
3. **API Key Owner**: Uses integration owner as last resort

For Jira specifically, applying the matched user as the reporter requires the API token account to hold the Jira administrator (**Modify Reporter**) permission. Without it, the reporter falls back to the API key owner regardless of any email or name match. See [Jira with API Key](#jira-with-api-key).

### OAuth Benefits

OAuth integrations (available for ClickUp, Gitea/Forgejo, GitHub, GitLab, Jira, and OpenProject) provide:

- Individual user authentication — each user authorizes their own access
- Accurate reporter/author attribution — issues are created as the actual TestPlanIt user, not a shared service account
- User-specific permissions
- No shared credentials

### Permission Model

```yaml
System Admin:
  - Create/edit/delete integrations
  - View all authorizations
  - Access audit logs

Project Admin:
  - Assign integrations to projects
  - Configure project mappings
  - View project authorizations

Users:
  - Authorize own OAuth access
  - Create issues via integrations
  - View linked issues
```

## Monitoring and Maintenance

### Health Checks

Regular health checks verify:

- Authentication validity
- API endpoint availability
- Rate limit status
- Token expiration

### Audit Logging

Integration and project-integration records are tracked in the [audit log](/docs/user-guide/audit-logs) via the standard CRUD actions:

| Action | Description |
| -------- | ------------- |
| `CREATE` | A new integration or project-integration mapping was created |
| `UPDATE` | An integration was reconfigured (settings, credentials, endpoint changes) |
| `DELETE` | An integration or project-integration mapping was removed |

Admin-triggered operations on integrations (e.g., sync jobs from the admin integrations panel) emit `SYSTEM_CONFIG_CHANGED` events with the target integration and action captured in the metadata.

Stored credentials, OAuth tokens, and API keys are redacted from audit payloads — the audit system masks known sensitive fields (`credentials`, `token`, `apiKey`, etc.) before the row is written.

### Rate Limiting

Respect external API limits:

- Jira: 50 requests/second
- GitHub: 5,000 requests/hour (authenticated)
- GitLab: 600 requests/minute (GitLab.com); self-managed instances vary
- Gitea / Forgejo / Gogs: Configured per-instance (no default limit)
- Azure DevOps: No published hard limit
- Redmine: Configured per-instance (no default limit)
- MantisBT: Configured per-instance (no default limit)
- ClickUp: 100 requests/minute per token (higher on some plans)

## Security Considerations

### Credential Storage

- Credentials are encrypted at rest using AES-256
- Only administrators can read an integration's credentials, and they never reach the browser
- Credentials saved before encryption are encrypted on the next start
- OAuth tokens stored per user
- API keys stored at integration level
- No credentials in logs or error messages

## Troubleshooting

### Connection Issues

```bash
# Test Azure DevOps connection
curl -u ":YOUR_PAT" \
  "https://dev.azure.com/your-org/_apis/projects?api-version=7.0"

# Test ClickUp connection (OAuth access token, no "Bearer" prefix)
curl -H "Authorization: YOUR_ACCESS_TOKEN" \
  https://api.clickup.com/api/v2/user

# Test Gitea connection
curl -H "Authorization: token YOUR_PAT" \
  https://your-gitea-instance.com/api/v1/user

# Test GitHub connection
curl -H "Authorization: token YOUR_PAT" \
  https://api.github.com/user

# Test GitLab connection
curl -H "PRIVATE-TOKEN: YOUR_PAT" \
  https://gitlab.com/api/v4/user

# Test Jira connection
curl -u email@company.com:api_token \
  https://company.atlassian.net/rest/api/3/myself

# Jira Server / Data Center (REST API v2). PAT as Bearer:
curl -H "Authorization: Bearer YOUR_PAT" \
  https://jira.mycompany.domain/rest/api/2/myself

# Test MantisBT connection
curl -H "Authorization: YOUR_API_TOKEN" \
  https://your-mantisbt-instance.com/api/rest/users/me

# Test OpenProject connection
curl -H "Authorization: Bearer YOUR_API_TOKEN" \
  https://your-openproject-instance.com/api/v3/users/me

# Test Redmine connection
curl -H "X-Redmine-API-Key: YOUR_API_KEY" \
  https://your-redmine-instance.com/users/current.json
```

### Common Issues

**Issue: Created issues show wrong reporter**

- Ensure TestPlanIt and external system users have matching emails
- **For Jira API key integrations:** confirm the API token account has the Jira administrator (**Modify Reporter**) permission. Without it, Jira ignores the reporter and records the token owner as the creator even when emails match — this is the most common cause.
- Consider using OAuth instead of API keys for accurate per-user attribution without administrator permissions
- Check user permissions in the external system

**Issue: "The stored credentials for this integration could not be read"**

- The credentials were encrypted with a different `ENCRYPTION_KEY` than the one the instance is running with, most often after a key rotation or a restore onto a new deployment.
- The integration refuses to make outbound requests in this state rather than sending a value it could not read, so no partial or malformed request reaches the provider.
- Recover by editing the integration, re-entering its credentials, and saving. That rewrites them with the current key. Every integration stored under the old key needs the same treatment.

**Issue: Rich text formatting lost**

- Verify the integration supports rich text
- Check that the description field accepts formatted content
- Update to the latest TestPlanIt version

**Issue: Cannot see external project**

- Verify integration credentials are valid
- Check project permissions in external system
- Ensure the project is not archived

**Users can't see integration:**

- Check project assignment
- Verify user project membership
- Confirm integration is active

**Fields not loading:**

- Verify project/issue type selection
- Check API permissions
- Clear browser cache

### Integration Testing

1. Use **Test Connection** to verify credentials
2. Create a test issue to confirm field mapping
3. Check that status synchronization works
4. Verify user attribution is correct

## Migration Guide

### Migrating from Simple URL to Full Integration

1. Export existing issue links
2. Create new integration
3. Map issue IDs to external keys
4. Update links in database
5. Remove old configuration

### Switching Authentication Methods

1. Create new integration with desired auth
2. Have users authorize (if OAuth)
3. Update project assignments
4. Migrate existing issues
5. Deactivate old integration

## Best Practices

1. **Prefer OAuth 2.0** when possible — for ClickUp, Gitea/Forgejo, GitHub, GitLab, Jira, and OpenProject it provides per-user attribution (issues are reported as the actual user) and granular scoping. Personal Access Tokens create every issue as a single shared account.
2. **Standardize naming** between TestPlanIt and external systems
3. **Configure field mappings** to capture all relevant data
4. **Enable status sync** for automated workflow
5. **Regular credential rotation** for API key integrations (every 90 days minimum)
6. **Document custom fields** used in integrations
7. **Test integrations** in a sandbox environment first
8. **Limit scope** - Request minimum permissions needed
9. **Monitor usage** - Check audit logs for anomalies

## Appendix

### Jira Cloud vs Server Differences

| Feature | Cloud | Server/DC |
| --------- | ------- | ----------- |
| Authentication | OAuth 2.0, API Key | Basic Auth, PAT |
| API Version | v3 | v2 |
| User IDs | accountId | username |
| Webhooks | Yes | Yes (different format) |

### Required Permissions by Provider

**Azure DevOps:**

- `Work Items (Read & Write)` — Create and update work items
- `Project and Team (Read)` — List projects and teams

**ClickUp:**

- An OAuth app created under **Settings → Apps** in ClickUp, with TestPlanIt's callback as its Redirect URL
- Each authorizing user must be a member of the workspace with permission to view and create tasks in the linked List; inbound webhooks are registered with that user's authorization and stop when it is revoked

**Gitea / Forgejo / Gogs:**

- Personal Access Token with repository read/write access (inherited from user permissions)
- No specific scope configuration — access is governed by repository membership

**GitHub:**

- `repo` scope — Read/write repository access (includes issues)
- `read:user` — Read user information

**GitLab:**

- `api` scope — Full API access (create/update issues, read user)
- `read_user` scope — Verify authentication

**Jira:**

- Browse Projects
- Create Issues
- Edit Issues (optional)
- Add Comments

**MantisBT:**

- An API token belonging to a user with permission to view and report issues in the linked project(s)

**OpenProject:**

- API token: a token belonging to a user who may view and add work packages in the linked project(s)
- OAuth 2.0: an OAuth application with the `api_v3` scope and TestPlanIt's callback as its Redirect URI; each authorizing user needs the same project permissions

**Redmine:**

- REST API enabled on the instance (**Administration → Settings → API**)
- An API key belonging to a user with permission to view and add issues in the linked project(s)

## API Reference

For programmatic access to issue and integration features, see the [API Documentation](/docs/api-reference).

### Key Endpoints

**Issues:**

- `POST /api/issues/{issueId}/link` - Link issue to entity
- `POST /api/issues/{issueId}/unlink` - Unlink issue from entity
- `POST /api/issues/{issueId}/sync` - Refresh an issue from its tracker

**Integrations:**

- `POST /api/integrations/{id}/create-issue` - Create external issue
- `GET /api/integrations/{id}/search` - Search external issues
- `GET /api/integrations/{id}/issue-types` - Get available issue types
- `GET /api/integrations/{id}/issue-type-fields` - Get field definitions for an issue type
- `POST /api/integrations/test-connection` - Test integration connection

**Project Integrations:**

- `GET /api/projects/{projectId}/integrations` - Get project integrations
- `POST /api/projects/{projectId}/integrations` - Assign integration to project
- `PATCH /api/projects/{projectId}/integrations/{id}` - Update project integration settings
- `DELETE /api/projects/{projectId}/integrations/{id}` - Remove integration from project
