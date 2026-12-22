/**
 * Upgrade notifications configuration
 *
 * Add entries here when you want to notify users about new features
 * after they upgrade to a specific version.
 *
 * The key is the version number (must match package.json version format)
 * The value contains the notification title and message (TipTap JSON format supported),
 * or a list of them when one version needs separate notifications (for example
 * one for everyone and one only for administrators).
 *
 * Example:
 * "0.3.43": {
 *   title: "New Feature: Dark Mode",
 *   message: "You can now switch to dark mode in your user preferences...",
 *   // Only notify project and system administrators about this one:
 *   access: [Access.PROJECTADMIN, Access.ADMIN],
 * }
 */

import { Access } from "~/zenstack/models";

export interface UpgradeNotification {
  title: string;
  /** Message content - can include HTML tags for rich text formatting */
  message: string;
  /**
   * Which user access levels should receive this notification. Accepts any
   * combination of the Access enum values.
   *
   * Omit the field to notify every access level (the default). Provide an
   * explicit list to target a subset; an empty array notifies no one.
   */
  access?: Access[];
}

export const upgradeNotifications: Record<
  string,
  UpgradeNotification | UpgradeNotification[]
> = {
  "0.3.0": {
    title: "New Feature: Magic Select",
    message: `
      <p>Use AI to automatically select relevant test cases when creating a test run.</p>
      <ul>
        <li>Click the <strong>Magic Select</strong> button when creating a test run</li>
        <li>AI analyzes your test run name, description, documentation, tags, and linked issues to find the best matches</li>
        <li>Review and adjust the suggested test cases before accepting</li>
      </ul>
      <p>Requires an LLM integration configured in your project settings.</p>
    `,
  },
  "0.5.0": {
    title: "New Feature: Audit Logs",
    message: `
      <p>TestPlanIt now includes comprehensive <strong>audit logging</strong> for enhanced security and compliance.</p>
      <ul>
        <li>Track all user actions including logins, data changes, and permission modifications</li>
        <li>View detailed change history with before/after values</li>
        <li>Filter logs by user, action type, entity, or date range</li>
        <li>Export audit logs for compliance reporting</li>
      </ul>
      <p>Administrators can access audit logs from <strong>Admin → Audit Logs</strong>.</p>
    `,
  },
  "0.6.0": {
    title: "New Feature: Two-Factor Authentication",
    message: `
      <p>TestPlanIt now supports <strong>Two-Factor Authentication (2FA)</strong> for enhanced account security.</p>
      <ul>
        <li>Enable TOTP-based 2FA from your <strong>User Profile</strong></li>
        <li>Works with any authenticator app (Google Authenticator, Authy, etc.)</li>
        <li>Backup codes provided for account recovery</li>
        <li>Regenerate backup codes at any time from your profile</li>
      </ul>
      <p><strong>For Administrators:</strong></p>
      <ul>
        <li>Enforce 2FA for password-based logins via <strong>Admin → SSO → Registration Settings</strong></li>
        <li>Optionally require 2FA for all logins, including SSO users</li>
      </ul>
    `,
  },
  "0.7.0": {
    title: "New Feature: Import Automated Test Results from more frameworks",
    message: `
      <p>Import automated test results from <strong>7 popular testing frameworks</strong> directly into TestPlanIt.</p>
      <ul>
        <li><strong>JUnit XML</strong> - Java, Python (pytest), and many CI systems</li>
        <li><strong>TestNG XML</strong> - Java projects using TestNG</li>
        <li><strong>NUnit XML</strong> - .NET projects using NUnit v2/v3</li>
        <li><strong>xUnit XML</strong> - .NET projects using xUnit.net</li>
        <li><strong>MSTest TRX</strong> - Visual Studio Test Results</li>
        <li><strong>Mocha JSON</strong> - JavaScript/Node.js projects</li>
        <li><strong>Cucumber JSON</strong> - BDD frameworks (Cucumber, SpecFlow)</li>
      </ul>
      <p>Navigate to <strong>Test Runs → Import Results</strong> to get started. Auto-detection identifies your file format automatically.</p>
    `,
  },
  "0.8.0": {
    title: "New Feature: CLI Tool & API Tokens",
    message: `
      <p>TestPlanIt now includes a <strong>CLI tool</strong> and <strong>API token authentication</strong> for seamless CI/CD integration.</p>
      <h4>CLI Tool</h4>
      <ul>
        <li>Import test results directly from your terminal or CI/CD pipelines</li>
        <li>Standalone binaries for Linux, macOS, and Windows - no Node.js required</li>
        <li>Reference projects, milestones, and configurations by name or ID</li>
        <li>Environment variable support for secure CI/CD configuration</li>
      </ul>
      <h4>API Tokens</h4>
      <ul>
        <li>Create tokens from your <strong>User Profile → API Tokens</strong></li>
        <li>Use tokens for programmatic API access in scripts and integrations</li>
        <li>Administrators can manage all tokens from <strong>Admin → API Tokens</strong></li>
        <li>Set expiration dates and track token usage</li>
      </ul>
      <p>See the <a href="https://docs.testplanit.com/docs/cli" target="_blank">CLI documentation</a> and <a href="https://docs.testplanit.com/docs/api-tokens" target="_blank">API Tokens documentation</a> for details.</p>
    `,
  },
  "0.9.14": {
    title: "New Features: Enhanced Repository Navigation & Editor Improvements",
    message: `
      <p>This release focuses on improving your daily workflow with editor enhancements and streamlined folder navigation.</p>
      <h4>Rich Text Editor Drag Handles</h4>
      <ul>
        <li>Drag and reorder content blocks in test case documentation</li>
        <li>Hover over any content block to reveal the drag handle</li>
      </ul>
      <h4>"Last Test Result" Column</h4>
      <ul>
        <li>New column in the repository shows the most recent test result status for each test case</li>
        <li>Hover to see when it was tested and which test run it was part of</li>
      </ul>
      <h4>Folder Tree Improvements</h4>
      <ul>
        <li>Press <strong>Shift+N</strong> to quickly open the Add Folder dialog</li>
        <li>Click anywhere on a folder row to expand/collapse</li>
        <li>Alt+click on a root folder to expand/collapse ALL root folders at once</li>
        <li>New drop zone at bottom of tree for moving folders to root level</li>
        <li>Newly created folders are automatically selected</li>
        <li>Override parent folder when creating to place new folders at root level</li>
      </ul>
    `,
  },
  "0.11.0": {
    title: "New Feature: Share Links",
    message: `
      <p>Share reports securely with team members, clients, and stakeholders through customizable URLs without requiring a TestPlanIt account.</p>
      <h4>Three Access Modes</h4>
      <ul>
        <li><strong>Authenticated</strong> - Requires login with project access for full interactive experience</li>
        <li><strong>Public</strong> - No authentication required, read-only view with filtered data</li>
        <li><strong>Password-Protected</strong> - Requires password with rate limiting and auth bypass for team members</li>
      </ul>
      <h4>Key Features</h4>
      <ul>
        <li>Customizable titles, descriptions, and expiration dates</li>
        <li>Access analytics with view tracking and detailed logs</li>
        <li>Notifications when links are accessed</li>
      </ul>
      <p>Click the <strong>Share</strong> button in Report Builder to create your first share link. See the <a href="https://docs.testplanit.com/user-guide/share-links" target="_blank">documentation</a> for details.</p>
    `,
  },
  "0.12.0": {
    title: "New Feature: Microsoft SSO & Demo Project",
    message: `
      <p>This release adds <strong>Microsoft (Azure AD) Single Sign-On</strong> and a pre-populated <strong>Demo Project</strong> for new installations.</p>
      <h4>Microsoft SSO</h4>
      <ul>
        <li>Sign in with Microsoft / Azure Active Directory accounts</li>
        <li>Supports single-tenant and multi-tenant configurations</li>
        <li>Configure via the Admin UI at <strong>Admin → SSO</strong> or environment variables</li>
      </ul>
      <p>See the <a href="https://docs.testplanit.com/user-guide/sso" target="_blank">SSO documentation</a> for Microsoft setup instructions.</p>
      <h4>Demo Project</h4>
      <ul>
        <li>A pre-populated Demo Project showcasing all major features</li>
        <li>Includes sample test cases, test runs, sessions, milestones, tags, and issues</li>
        <li>Use <strong>Help → Start Demo Project Tour</strong> for a guided walkthrough</li>
      </ul>
    `,
  },
  "0.14.0": {
    title: "New Feature: Configurable AI Prompts",
    message: `
      <p>TestPlanIt now gives you <strong>full control over every AI prompt</strong> — view, edit, and customize them per project directly in the admin UI.</p>
      <h4>Configurable AI Features</h4>
      <ul>
        <li><strong>Test Case Generation</strong> — Control the system prompt, user prompt template, temperature, and token limits</li>
        <li><strong>Markdown Test Case Parsing</strong> — Customize how markdown documents are converted into structured test cases</li>
        <li><strong>Smart Test Case Selection</strong> — Tune how AI selects relevant test cases for test runs</li>
        <li><strong>Editor Writing Assistant</strong> — Adjust the in-editor AI for descriptions, steps, and expected results</li>
      </ul>
      <h4>Per-Project Customization</h4>
      <ul>
        <li>Create prompt configurations tailored to specific teams or domains</li>
        <li>Project Administrators assign configurations per project in <strong>Settings → AI Models</strong></li>
        <li>Three-level resolution: project-specific → system default → built-in fallback</li>
      </ul>
      <p>System Administrators get started at <strong>Admin → Prompt Configs</strong> (Tools & Integrations section). See the <a href="https://docs.testplanit.com/user-guide/llm-integrations#prompt-configurations" target="_blank">documentation</a> for details.</p>
    `,
  },
  "0.15.0": {
    title: "New Feature: QuickScript",
    message: `
      <p>Convert your manual test cases into automation scripts right from the Repository.</p>
      <ul>
        <li>Select test cases and click <strong>QuickScript</strong> to export as real, reviewable code</li>
        <li>40 built-in templates covering popular frameworks and languages</li>
        <li>Export as a single file or individual files bundled in a ZIP</li>
        <li>Toggle <strong>Generate with AI</strong> for complete, framework-idiomatic test files</li>
        <li>Connect a code repository for AI output that uses your actual page objects, fixtures, and helpers</li>
      </ul>
      <p>Manage templates at <strong>Admin → QuickScript Templates</strong>. See the <a href="https://docs.testplanit.com/user-guide/projects/quickscript" target="_blank">documentation</a> or watch the <a href="https://www.youtube.com/watch?v=ZUByrgED-ao" target="_blank">demo video</a>.</p>
    `,
  },
  "0.16.0": {
    title: "New Feature: Auto Tag",
    message: `
      <p>Automatically suggest and apply tags to your test cases, test runs, and sessions using AI — keeping your repository organized without the manual effort.</p>
      <ul>
        <li>Access Auto Tag from the <strong>Tags</strong> page (top menu), <strong>Project → Tags</strong>, or by selecting cases in the <strong>Repository</strong></li>
        <li>AI analyzes test case steps and custom fields, run notes and docs, and session mission and notes</li>
        <li>Review suggestions before applying — accept all or pick individual tags</li>
        <li>Reuses your existing tags when they fit, and creates new ones when needed</li>
      </ul>
      <p>Requires an LLM integration configured in your project settings.</p>
    `,
  },
  "0.17.0": {
    title: "New Feature: Copy/Move Test Cases",
    message: `
      <p>Copy/Move test cases and entire folder trees directly between projects. No more export/import cycles.</p>
      <ul>
        <li>Select cases or use the folder menu to choose <strong>Copy/Move</strong></li>
        <li>Template and workflow compatibility handled automatically</li>
        <li>Steps, custom fields, tags, issue links, and attachments all carry over</li>
      </ul>
    `,
  },
  "0.18.0": {
    title: "New Feature: Duplicate Detection",
    message: `
      <p>Find and resolve <strong>duplicate test cases</strong> and <strong>repeated step sequences</strong> across your repository.</p>
      <h4>Duplicate Test Cases</h4>
      <ul>
        <li>Click <strong>Find Duplicates</strong> in the Repository toolbar to scan your project</li>
        <li>Review candidate pairs side-by-side with confidence scores (High / Medium / Low)</li>
        <li>Resolve each pair by <strong>merging</strong>, <strong>linking as related</strong>, or <strong>dismissing</strong></li>
        <li>Get a soft warning when saving a new test case that resembles an existing one</li>
      </ul>
      <h4>Duplicate Steps</h4>
      <ul>
        <li>Navigate to <strong>Shared Steps</strong> and click <strong>Find Duplicates</strong> to scan for repeated step sequences</li>
        <li>Preview and edit steps before converting, then create a Shared Step Group in one click</li>
        <li>Dismiss false positives individually or in bulk</li>
      </ul>
      <p>Projects with an LLM integration can enable <strong>semantic analysis</strong> for test case detection. See the <a href="https://docs.testplanit.com/blog/duplicate-detection" target="_blank">blog post</a> for details.</p>
    `,
  },
  "0.21.0": {
    title: "New Feature: Generate Test Cases from URL",
    message: `
      <p>Point the AI at any web page to generate test cases — with optional multi-page crawling.</p>
      <ul>
        <li>Select <strong>From URL</strong> in the Generate Test Cases wizard</li>
        <li>Choose <strong>Application</strong> or <strong>Requirements</strong> mode</li>
        <li>Enable <strong>Follow Links</strong> to crawl same-domain pages automatically</li>
      </ul>
    `,
  },
  "0.25.0": {
    title:
      "New Feature: MCP Server — Talk to Your Test Data from Any AI Assistant",
    message: `
      <p>The <strong>TestPlanIt MCP Server</strong> lets AI assistants like Claude and Cursor read your live test data directly — no copy-pasting, no manual lookups.</p>
      <h4>What You Can Ask</h4>
      <ul>
        <li>"Which test cases haven't been run since the last release?"</li>
        <li>"How much work is left in the current milestone?"</li>
        <li>"Summarize today's exploratory sessions and flag any patterns."</li>
        <li>"How many test cases did I write last month?"</li>
      </ul>
      <h4>What It Covers</h4>
      <ul>
        <li>Test cases, test runs, and step results</li>
        <li>Exploratory sessions and session notes</li>
        <li>Milestones, repositories, and linked issues</li>
        <li>Link test cases (and other entities) to issues in a single call — no manual UI step</li>
      </ul>
      <p>All reads are scoped to your API token permissions — the AI only sees what your account can see.</p>
      <p>See the <a href="https://docs.testplanit.com/docs/sdk/mcp-overview/" target="_blank">MCP Server documentation</a> to install and connect your AI assistant.</p>
    `,
  },
  "0.22.0": {
    title: "New Feature: Password Policy & Security Hardening",
    message: `
      <p>A new <strong>Security</strong> page in the Admin panel gives you full control over password policy, account lockout, and password enforcement actions.</p>
      <h4>Password Policy</h4>
      <ul>
        <li>Set minimum password length, require uppercase, lowercase, numbers, or specific special characters</li>
        <li>Configure password history depth to prevent reuse of recent passwords</li>
        <li>Set password expiration — users are prompted to change their password after a configurable number of days</li>
      </ul>
      <h4>Account Lockout</h4>
      <ul>
        <li>Configure failed login attempt threshold and lockout duration</li>
      </ul>
      <h4>Enforcement Actions</h4>
      <ul>
        <li><strong>Force Password Change</strong> — require individual users or all internal users to set a new password on next login</li>
        <li><strong>Revoke Password</strong> — remove a user's password entirely, requiring them to use SSO or Magic Link</li>
      </ul>
      <h4>Password Strength Indicator</h4>
      <ul>
        <li>Real-time strength bar and policy checklist on signup, change password, and forced change forms</li>
        <li>Powered by <strong>zxcvbn</strong> for intelligent strength estimation beyond simple rule checks</li>
      </ul>
      <p>Administrators can access the new page at <strong>Admin → Security</strong>.</p>
    `,
  },
  "0.29.0": {
    title: "New Feature: Parameterized Test Cases",
    message: `
      <p>Drive a single test case from a table of input rows. Each row runs as its own iteration with its own status, so you stop maintaining six near-duplicate cases for the same flow.</p>
      <p>See the <a href="https://docs.testplanit.com/docs/user-guide/projects/parameterized-test-cases/" target="_blank">documentation</a> to get started.</p>
    `,
  },
  "0.30.0": {
    title: "New Feature: Review & Approval",
    message: `
      <p>Gate workflow transitions behind reviewer sign-off. Mark any state as <strong>requires review</strong> and transitions into (or across) that state need an approved request from the assigned reviewer — a specific user or any holder of a chosen role — before they can land.</p>
      <p><strong>Opt in to enable:</strong> turn on the system kill switch at <strong>Administration → Workflows</strong>, then flip <strong>Review Workflow</strong> on each project at <strong>Project Settings → Advanced</strong>. The feature is off by default on upgrade so nothing changes for your existing projects until you choose to enable it.</p>
      <p>See the <a href="https://docs.testplanit.com/docs/user-guide/review-approvals" target="_blank">documentation</a> or the <a href="https://docs.testplanit.com/blog/introducing-review-and-approval" target="_blank">announcement post</a>.</p>
    `,
  },
  "0.36.0": {
    title: "New Feature: Playwright Reporter",
    message: `
      <p>Send your <strong>Playwright</strong> test results straight to TestPlanIt with the new official <strong>@testplanit/playwright-reporter</strong> — no JUnit export/import step.</p>
      <ul>
        <li>Link tests to cases with a Playwright <strong>annotation</strong> (no renaming) — or a tag or <strong>[1234]</strong> title — or <strong>auto-create</strong> cases and folders from your <code>describe</code> structure</li>
        <li>Uploads Playwright attachments — screenshots, videos, and traces — to each result</li>
      </ul>
      <p>Add it to your <code>playwright.config.ts</code> reporter list. See the <a href="https://docs.testplanit.com/docs/sdk/playwright-overview" target="_blank">Playwright Reporter documentation</a>.</p>
    `,
  },
  "0.37.0": {
    title: "New Feature: SCIM 2.0 Provisioning",
    message: `
      <p>Provision and de-provision users and groups directly from your identity provider with <strong>SCIM 2.0</strong>. Manage the user lifecycle in your IdP — Okta, Microsoft Entra, OneLogin, and other SCIM-capable providers — instead of TestPlanIt's user-management screen.</p>
      <ul>
        <li>Full <strong>Users</strong> and <strong>Groups</strong> support — provision, update, and de-provision automatically</li>
        <li>Mint a bearer token in the admin UI and use <strong>Test SCIM</strong> to verify the connection before you save your IdP configuration</li>
        <li>De-provisioning <strong>soft-deletes</strong> accounts, so users keep their audit trail</li>
        <li>SCIM-managed users and groups show a <strong>SCIM</strong> badge — their core identity attributes stay IdP-owned</li>
      </ul>
      <p>Get started at <strong>Admin → Authentication → SCIM Provisioning</strong>. See the <a href="https://docs.testplanit.com/docs/user-guide/scim" target="_blank">SCIM Provisioning documentation</a> for IdP setup instructions.</p>
    `,
    access: [Access.ADMIN],
  },
  "0.37.13": {
    title: "New Feature: Redmine Integration",
    message: `
      <p>Connect TestPlanIt to a self-hosted <strong>Redmine</strong> instance to link, create, and sync issues — alongside the existing Jira, GitHub, GitLab, Gitea, and Azure DevOps integrations.</p>
      <ul>
        <li>Create and link Redmine issues from test cases, runs, results, and sessions</li>
        <li>Search by text or by issue reference (e.g. <strong>#42</strong>); Redmine trackers map to issue types, with statuses and priorities read from your instance</li>
        <li>Inbound status sync via the <code>redmine_webhook</code> plugin</li>
      </ul>
      <p>Configure it at <strong>Admin → Integrations</strong> with your Redmine URL and API key (enable the REST API in Redmine first). See the <a href="https://docs.testplanit.com/docs/user-guide/integrations" target="_blank">documentation</a>.</p>
    `,
    access: [Access.ADMIN],
  },
  "0.37.14": {
    title: "New Feature: Saved Searches",
    message: `
      <p>Save any search you run from global search and reopen it in one click.</p>
      <ul>
        <li>Build a search then open the <strong>bookmark menu</strong> in the search toolbar and choose <strong>Save search</strong></li>
        <li>Reopen a saved search any time to re-run it against the latest data</li>
        <li>Edit or delete your saved searches from the same menu</li>
      </ul>
      <p>Open global search with <strong>Cmd/Ctrl + K</strong>. See the <a href="https://docs.testplanit.com/docs/user-guide/advanced-search#saved-searches" target="_blank">documentation</a>.</p>
    `,
  },
  "0.38.1": {
    title: "New Feature: MantisBT Integration",
    message: `
      <p>Connect TestPlanIt to a self-hosted <strong>MantisBT</strong> instance to link, create, and sync issues — alongside the existing Jira, GitHub, GitLab, Gitea, Azure DevOps, and Redmine integrations.</p>
      <ul>
        <li>Create and link MantisBT issues from test cases, runs, results, and sessions</li>
        <li>Search by text or by issue reference (e.g. <strong>#42</strong>); MantisBT categories map to issue types, with statuses and priorities read from your instance</li>
        <li>Inbound status sync via a MantisBT webhook plugin</li>
      </ul>
      <p>Configure it at <strong>Admin → Integrations</strong> with your MantisBT URL and API token (create one under your MantisBT account settings → API Tokens). See the <a href="https://docs.testplanit.com/docs/user-guide/integrations" target="_blank">documentation</a>.</p>
    `,
    access: [Access.ADMIN],
  },
  "0.40.6": {
    title: "New Feature: Activity History on Test Cases, Runs & Sessions",
    message: `
      <p>See the complete change history for an individual <strong>test case</strong>, <strong>test run</strong>, or <strong>session</strong>.</p>
      <h4>Per-Item Activity</h4>
      <ul>
        <li>Click the new <strong>Activity</strong> button on any test case, test run, or session to open its <strong>Activity Log</strong></li>
        <li>See every recorded change scoped to that item — who changed what, when, with before/after values</li>
        <li>Filter by action type and date range, and open any entry for full details</li>
      </ul>
      <h4>Activity on User Profiles</h4>
      <ul>
        <li>User profiles now include an <strong>Audit Log</strong> section showing the actions a user has performed</li>
        <li>Review your own activity from your profile; administrators can review any user's</li>
      </ul>
    `,
  },
  "1.0.0": {
    title: "TestPlanIt 1.0 Is Here",
    message: `
      <p>TestPlanIt reaches <strong>1.0</strong> — the release that completes the feature set we set out to build.</p>
      <h4>Highlights</h4>
      <ul>
        <li><strong>Jira, end to end</strong> — milestone sync, a release cockpit with burndown and readiness rollups, and AI generation from the TestPlanIt panel on an issue</li>
        <li><strong>AI generation that can see your app</strong> — screenshots from linked issues, rich-text images, and crawled pages feed the model alongside the text</li>
        <li><strong>Automated runs, analyzed</strong> — per-run metrics, an execution timeline, flaky detection, and automated status counted correctly everywhere</li>
        <li><strong>A revamped repository</strong> — dockable case details, a sortable latest-result column, reorderable columns, and saved views</li>
        <li><strong>Review workflows</strong> — bulk approval requests, a dedicated review inbox, and a pending queue with reminders</li>
        <li><strong>A rebuilt data and access layer</strong> — access control enforced at the query layer, with the heaviest lists dropping from ~22s to ~270ms</li>
      </ul>
      <p>Read the <a href="https://docs.testplanit.com/blog/v1.0-release" target="_blank">1.0 release announcement</a> for the complete list of what's new.</p>
    `,
  },
  "1.1.0": [
    {
      title: "What's New in TestPlanIt 1.1",
      message: `
        <p>TestPlanIt <strong>1.1</strong> delivers requirements management — our most-requested feature — alongside test impact analysis, auto-save, and a hardened SCIM.</p>
        <h4>Highlights</h4>
        <ul>
          <li><strong>Requirements</strong> — build a requirements tree per project or sync requirements from your issue tracker, link test cases from either side, and watch coverage roll up through the hierarchy. Suspect flags, content history, traceability reports, and point-in-time snapshots make release sign-off auditable. Opt in under <strong>Project Settings → Advanced</strong>.</li>
          <li><strong>Impact Analysis</strong> — connect the repository of the application under test, compare two commits or a pull request, and select the Affected Tests when composing a run. Code Pins tie test cases to files, lines, symbols, or glob patterns. Enable it under <strong>Project Settings → Impact Analysis</strong>.</li>
          <li><strong>Auto-save</strong> — test case edits are kept as you type and offered back after a crash, an expired session, or an accidental close.</li>
          <li><strong>DeepSeek</strong> — DeepSeek V4 joins the supported LLM providers.</li>
          <li><strong>Automated execution</strong> — dispatch a run's automated cases to GitHub Actions, GitLab CI or a signed webhook and collect the results back into the same run; manual and automated cases now live in one hybrid run. Configure targets under <strong>Project Settings → Automated Execution</strong>.</li>
          <li><strong>Saved and frozen reports</strong> — save any report and reopen it from <strong>Saved Reports</strong> on the Reports page. Saved reports and share links can be live or frozen: a frozen report keeps the exact results from when it was captured, with who captured it and when.</li>
          <li><strong>Saved import mappings</strong> — save the column mapping from the Test Cases, Shared Steps, or dataset CSV import and apply it to later imports.</li>
        </ul>
        <p>Read the <a href="https://docs.testplanit.com/blog/v1.1-release" target="_blank">1.1 release announcement</a> for the complete list of what's new.</p>
      `,
    },
    {
      title: "File storage now runs on RustFS",
      access: [Access.ADMIN],
      message: `
        <p>MinIO no longer publishes Docker images, so TestPlanIt's bundled file storage now runs on <strong>RustFS</strong>, an open-source S3-compatible server.</p>
        <ul>
          <li>Check that attachments and images load as expected.</li>
          <li>Once they do, delete the old <code>docker-data/minio</code> directory (or your MinIO volume snapshot) to free disk space.</li>
          <li>If you started with <code>STORAGE_MIGRATION_SKIP=true</code>, files from before the upgrade are not in the new storage yet.</li>
        </ul>
        <p>See the <a href="https://docs.testplanit.com/docs/migrating-from-minio" target="_blank">migration guide</a> for details.</p>
      `,
    },
  ],
  "1.2.0": [
    {
      title: "What's New in TestPlanIt 1.2",
      message: `
        <p>TestPlanIt <strong>1.2</strong> turns a wall of red automated results into a short list of problems, and adds alerts that tell you when a metric crosses a line.</p>
        <h4>Highlights</h4>
        <ul>
          <li><strong>Failure Patterns</strong> — every failed automated result is fingerprinted and grouped, so a run with two hundred red rows comes down to a handful of patterns. Each one gets a root cause from a configurable catalogue, picked by AI or by hand, the issue that explains it, and team notes. Link an issue and the pattern becomes a <strong>known issue</strong>, badged on the run page so the next person sees it is already tracked.</li>
          <li><strong>Quarantine</strong> — a case failing for a known reason keeps running, but its failures are counted in a separate Quarantined bucket instead of against your pass rate. It releases itself once the case passes five times in a row, or stays until you release it by hand.</li>
          <li><strong>Alerts</strong> — pick a metric, set a threshold, and choose who hears about it: a case that keeps failing or starts to flake, a pass rate under your bar, a stalled run, a milestone falling behind. In the app, by email, in the digest, or through webhooks.</li>
          <li><strong>Risk Scores</strong> — every test case carries a score from 0 to 100 for how much it deserves a run right now, blending failure history, flakiness, staleness, the criticality of the requirements it covers, and its open defects. Sort or filter the repository by it, pick a run's cases by it, weigh it beside Impact Analysis, and click any score to see which signals produced it. Deterministic — it never calls an AI model.</li>
          <li><strong>Choose what you're notified about</strong> — every kind of notification has its own switch, so you can silence milestone reminders and still hear about review requests and mentions.</li>
          <li><strong>Test case dependencies</strong> — hold a case in a run until its prerequisites have passed, then tell the next tester it is their turn.</li>
          <li><strong>Runs offer to close themselves</strong> — record the result that completes the last case and TestPlanIt asks whether to complete the run, so finished runs stop sitting open.</li>
          <li><strong>Steps and expected results side by side</strong> — one click puts each expected result beside its step instead of beneath it. Your choice follows you everywhere you read, write and execute steps.</li>
          <li><strong>Staged test cases</strong> — write cases over several sittings in the Add Case dialog, review them, and add them to the repository together.</li>
          <li><strong>ClickUp</strong> — connect ClickUp as fully as Jira: create and link tasks, fill in your List's custom fields, and keep status in sync.</li>
          <li><strong>Failure rate trend report</strong> — answers one question: is the failure rate of your results getting better or worse, by day, week, month, quarter or year.</li>
          <li><strong>Revert a review decision</strong> — undo an approval or rejection made in error, within a time limit each project can tighten. Requesters cannot revert decisions on their own requests.</li>
          <li><strong>Restore your own deletes</strong> — a <strong>Trash</strong> section on your profile lists the test cases, folders, runs, sessions, milestones, issues, datasets and attachments you recently deleted, by name, and restores them together with everything that went with them. No administrator required; your administrator sets how long deleted items stay restorable.</li>
        </ul>
        <p>Failure Patterns is on for new projects and groups failures with no AI cost; assign an AI model to the <strong>Failure Patterns: Root Cause</strong> feature to get suggested root causes. Risk scoring is on by default and costs nothing — turn it off per project under <strong>Project Settings &rarr; Risk Scoring</strong>, and add the Risk Score column from the repository's column picker. See the <a href="https://docs.testplanit.com/docs/user-guide/failure-patterns" target="_blank">Failure Patterns documentation</a>, <a href="https://docs.testplanit.com/docs/user-guide/alerts" target="_blank">Alerts documentation</a> and <a href="https://docs.testplanit.com/docs/user-guide/risk-scores" target="_blank">Risk Scores documentation</a> to get started.</p>
      `,
    },
    {
      title: "Roles now include a Failure Patterns permission",
      access: [Access.ADMIN],
      message: `
        <p>Setting a root cause, resolving or ignoring a pattern, linking issues and quarantining test cases are controlled by a new <strong>Failure Patterns</strong> application area rather than Test Runs.</p>
        <ul>
          <li>Each role was granted the right it already had in effect — its <strong>Test Runs</strong> Add/Edit setting — so nobody gains or loses access on upgrade.</li>
          <li>Review it at <strong>Administration &rarr; Roles</strong>. The area has Add/Edit only; anyone with access to a project can see its failure patterns.</li>
          <li>The root cause catalogue is yours to change at <strong>Administration &rarr; Root Causes</strong>. A new installation starts with Product bug, Test bug, Environment and Flaky, and the AI picks from the catalogue using each entry's description.</li>
          <li>Per-project settings, including automatic quarantine release and how many consecutive passes it takes, live under <strong>Project Settings &rarr; Failure Patterns</strong>. Results recorded before the upgrade are grouped with <strong>Analyze existing results</strong> there.</li>
        </ul>
        <p>See the <a href="https://docs.testplanit.com/docs/user-guide/root-causes" target="_blank">Root Causes documentation</a> for details.</p>
      `,
    },
    {
      title: "Users can now restore their own deletes",
      access: [Access.ADMIN],
      message: `
        <p>Every user has a <strong>Trash</strong> section on their profile that restores what they deleted themselves, for <strong>30 days</strong> by default.</p>
        <ul>
          <li>Change the window, or set it to <strong>0</strong> to turn self-service restore off, from <strong>Administration &rarr; Trash</strong>.</li>
          <li>Users only ever see their own deletes, and only in projects where they can still edit that kind of item. Restoring brings back everything deleted along with the item &mdash; a folder's cases and steps, a run's results.</li>
          <li>Items deleted before this upgrade have no recorded deleter, so they stay admin-only. <strong>Administration &rarr; Trash</strong> is unchanged: it shows everything and is never bound by the window.</li>
        </ul>
        <p>See the <a href="https://docs.testplanit.com/docs/user-guide/trash" target="_blank">Trash documentation</a> for details.</p>
      `,
    },
    {
      title: "One API relation was renamed",
      access: [Access.ADMIN],
      message: `
        <p>On the test case model, the relation to a run's cases is now <code>testRunCases</code> rather than <code>testRuns</code> — it returns <code>TestRunCases</code> records, and the old name read as though it returned test runs.</p>
        <ul>
          <li>Update any direct model API calls that <code>include</code> or <code>select</code> <code>testRuns</code> on <code>repositoryCases</code>.</li>
          <li>Nothing changes in the UI, in saved column layouts, or in CSV import mappings.</li>
          <li>The <code>testRuns</code> relation on issues, milestones, tags and projects is a different relation and keeps its name.</li>
        </ul>
      `,
    },
  ],
  "1.3.0": [
    {
      title: "What's New in TestPlanIt 1.3",
      message: `
        <p>TestPlanIt <strong>1.3</strong> keeps test cases in line with the issues they were written from and adds passkey sign-in.</p>
        <h4>Ready to use</h4>
        <ul>
          <li><strong>Save and Report Issue</strong> — record a failure and open the tracker's create form filled in from it, with the failed steps and a link to the result.</li>
          <li><strong>Automatic execution time</strong> — opening a test case in a run starts a clock, and its time is saved with the result. You can pause or correct it.</li>
          <li><strong>Passkeys</strong> — sign in with your fingerprint, face or device PIN. If you sign in with a password, you can add a passkey in the <strong>Account</strong> section of your profile, unless your administrator has turned passkeys off.</li>
        </ul>
        <h4>When your administrator has set it up</h4>
        <ul>
          <li><strong>AI updates when an issue changes</strong> — when an issue's title or description is edited, AI compares it with the linked test cases. It rewrites its own unconfirmed drafts and suggests changes to everything else. A suggestion appears at the top of the test case as a diff, for you to apply or dismiss.</li>
        </ul>
        <p>Some report figures can differ from before the upgrade, because earlier versions miscounted in some grouped reports. Read the <a href="https://docs.testplanit.com/blog/v1.3-release" target="_blank">1.3 release announcement</a> for the complete list of what's new.</p>
      `,
    },
    {
      title: "New in 1.3 for administrators to set up",
      access: [Access.ADMIN],
      message: `
        <p>These need to be set up before anyone can use them. A project's webhooks can also be set up by its project administrators; the rest takes a system administrator.</p>
        <ul>
          <li><strong>AI updates when an issue changes</strong> — in <strong>Project Settings &rarr; Webhooks</strong>, give the project's issue tracker webhook an <strong>Issue text changes</strong> trigger with the <strong>Update Test Cases with AI</strong> action. The project needs an AI model. See <a href="https://docs.testplanit.com/docs/user-guide/webhooks#keeping-test-cases-current" target="_blank">Keeping test cases current</a>.</li>
          <li><strong>OpenProject and GitHub Apps</strong> — connect them under <strong>Administration &rarr; Integrations</strong>.</li>
          <li><strong>Qase import</strong> — under <strong>Administration &rarr; Data Imports</strong>, bring in projects, test cases, runs and results through Qase's API.</li>
          <li><strong>LDAP sign-in</strong> — add your Active Directory or OpenLDAP directory under <strong>Administration &rarr; Authentication</strong>.</li>
        </ul>
      `,
    },
    {
      title: "Review your roles after upgrading to 1.3",
      access: [Access.ADMIN],
      message: `
        <p>Some actions now need a permission that a role may not have yet. Review your roles at <strong>Administration &rarr; Roles</strong>.</p>
        <ul>
          <li><strong>Datasets</strong> is new and starts off for every existing role. Until you grant it, only system and project administrators can create or edit datasets, including the data rows of a test case.</li>
          <li><strong>Issues</strong> Add/Edit is now needed to create, link or unlink an issue. Roles keep the setting they have, and the built-in <code>user</code> role has it off.</li>
          <li><strong>Project Access Control</strong> is new and starts off for every role. It lets a role add users to a project, change their roles and remove them. Project administrators need it too.</li>
          <li>Creating a tag, and changing restricted fields on results and sessions, now follow each role's own setting for them.</li>
          <li>Deleting a role that is still assigned now asks which role takes its place.</li>
        </ul>
        <p>See the <a href="https://docs.testplanit.com/docs/user-guide/roles" target="_blank">Roles documentation</a> for details.</p>
      `,
    },
    {
      title: "Check your integrations and scripts after upgrading to 1.3",
      access: [Access.ADMIN],
      message: `
        <ul>
          <li><strong>Issue search needs a linked external project.</strong> With an integration that connects through one account, such as an API key, a project can only search the external projects linked to it. Add them under <strong>Project Settings &rarr; Issue Integrations &rarr; Linked External Projects</strong>.</li>
          <li><strong>The Content Security Policy is now enforced.</strong> If something on a page no longer loads, add its host to <code>CSP_ALLOWED_ORIGINS</code>.</li>
          <li><strong>GitHub, GitLab and Gitea issue ids now include the repository</strong> in webhook payloads and API responses: <code>&lt;repository path&gt;#&lt;number&gt;</code>.</li>
          <li><strong>Leasing a row of a dataset with sensitive columns</strong> needs <strong>Read Sensitive</strong> on <strong>Test Case Restricted Fields</strong>. Check the account behind your CI token.</li>
          <li><strong>Deleted items are restored from Trash.</strong> The API refuses to restore them with an update, except for system administrators.</li>
        </ul>
        <p>See <a href="https://docs.testplanit.com/blog/v1.3-release#upgrading" target="_blank">Upgrading in the 1.3 release announcement</a> for every change to check.</p>
      `,
    },
  ],
};

/**
 * Returns true when a notification should be delivered to a user with the
 * given access level. Notifications without an `access` restriction target
 * every access level.
 */
export function notificationTargetsAccess(
  notification: UpgradeNotification,
  userAccess: Access
): boolean {
  if (!notification.access) {
    return true;
  }
  return notification.access.includes(userAccess);
}

/**
 * Get all notifications for versions between lastSeenVersion and currentVersion
 * Returns notifications in version order (oldest first)
 *
 * When `userAccess` is provided, notifications are additionally filtered to
 * those targeting that access level (see UpgradeNotification.access). Omit it
 * to skip access filtering entirely.
 */
export function getUpgradeNotificationsBetweenVersions(
  lastSeenVersion: string | null,
  currentVersion: string,
  userAccess?: Access
): { version: string; notification: UpgradeNotification }[] {
  const versions = Object.keys(upgradeNotifications);

  return versions
    .filter((version) => {
      // Include if version is greater than lastSeenVersion (or all if no lastSeenVersion)
      // and less than or equal to currentVersion
      const isAfterLastSeen =
        !lastSeenVersion || compareVersions(version, lastSeenVersion) > 0;
      const isUpToCurrent = compareVersions(version, currentVersion) <= 0;
      return isAfterLastSeen && isUpToCurrent;
    })
    .sort(compareVersions)
    .flatMap((version) =>
      ([] as UpgradeNotification[])
        .concat(upgradeNotifications[version])
        .filter(
          (notification) =>
            userAccess === undefined ||
            notificationTargetsAccess(notification, userAccess)
        )
        .map((notification) => ({ version, notification }))
    );
}

/**
 * Compare two semantic version strings by SemVer 2.0 precedence, including
 * pre-release tags such as `1.0.0-beta.5`.
 * Returns: negative if a < b, positive if a > b, 0 if equal.
 *
 * Pre-release handling matters on the beta channel: the current version can be
 * a tag like `1.0.0-beta.5`, which must rank below `1.0.0` and order against
 * sibling betas by their numeric identifier. A plain `split(".").map(Number)`
 * turns the `0-beta` segment into `NaN`, and every `NaN` comparison is false —
 * which silently drops in-range notifications from the upgrade window — so the
 * release core and the pre-release tag are parsed separately here.
 */
export function compareVersions(a: string, b: string): number {
  const [aCore, aPre] = splitVersion(a);
  const [bCore, bPre] = splitVersion(b);

  // Compare the numeric release core (major.minor.patch), padding the shorter.
  for (let i = 0; i < Math.max(aCore.length, bCore.length); i++) {
    const diff = (aCore[i] ?? 0) - (bCore[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }

  // Equal cores: a version WITH a pre-release ranks below one without.
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  // Both pre-release: compare identifiers left to right; a longer set of
  // identifiers outranks a shorter prefix (`1.0.0-beta` < `1.0.0-beta.1`).
  for (let i = 0; i < Math.max(aPre.length, bPre.length); i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const diff = comparePreReleaseIds(aPre[i], bPre[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Split "1.0.0-beta.5" into its numeric release core ([1, 0, 0]) and its
 * dot-separated pre-release identifiers (["beta", "5"]). Build metadata
 * (`+...`) is discarded per SemVer.
 */
function splitVersion(version: string): [number[], string[]] {
  const [coreAndPre] = version.split("+");
  const dash = coreAndPre.indexOf("-");
  const core = dash === -1 ? coreAndPre : coreAndPre.slice(0, dash);
  const pre = dash === -1 ? "" : coreAndPre.slice(dash + 1);
  const coreNums = core.split(".").map((part) => {
    const n = parseInt(part, 10);
    return Number.isNaN(n) ? 0 : n;
  });
  return [coreNums, pre.length === 0 ? [] : pre.split(".")];
}

/**
 * Compare two pre-release identifiers per SemVer: numeric identifiers compare
 * numerically and always rank below alphanumeric ones; alphanumeric compare in
 * ASCII order.
 */
function comparePreReleaseIds(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const diff = parseInt(a, 10) - parseInt(b, 10);
    return diff === 0 ? 0 : diff < 0 ? -1 : 1;
  }
  if (aNum) return -1;
  if (bNum) return 1;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
