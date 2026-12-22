---
title: FAQ
sidebar_position: 4
slug: /faq
---

# Frequently Asked Questions

## General

### What is TestPlanIt?

TestPlanIt is an open-source test management platform for creating, managing, and executing test plans. It supports manual testing, automated test result integration, exploratory testing sessions, and integrates with popular issue trackers like Azure DevOps, ClickUp, GitHub, GitLab, Jira, MantisBT, OpenProject, and Redmine.

### Is TestPlanIt free?

Yes, TestPlanIt is **open-source** and **free** to use. You can self-host it on your own infrastructure at no cost. The source code is available on [GitHub](https://github.com/TestPlanIt/testplanit).

The TestPlanIt Team also offers a hosted solution for users who do not want to self-host. There is a charge for hosting, but we will never charge for the use of the software, and no features are paywalled because you've chosen to host with us. See [pricing](https://testplanit.com/pricing) for details.

### What are the system requirements?

TestPlanIt requires:

- **RAM** 8GB to build, 8GB to run the whole stack (14GB recommended)
- **Disk** 25GB+ space for data and file attachments
- **Node.js** 24 or later
- **PostgreSQL** 15 or later
- **Redis/Valkey** for background job processing
- **Elasticsearch** for advanced search
- **S3-compatible storage** for file attachments (AWS S3, RustFS, MinIO, or other S3-compatible storage solutions)

For Docker deployments, you just need Docker and Docker Compose installed.

### Can I use TestPlanIt in the cloud?

Yes, you can deploy TestPlanIt to any cloud provider that supports Docker containers or Node.js applications. See the [deployment guide](/docs/deployment) for detailed instructions.

## Installation & Setup

### How do I install TestPlanIt?

You have several options:

1. **Docker** - The easiest way to get started. See the [Docker setup guide](/docs/docker-setup).
2. **Manual installation** - For more control over your environment. See the [manual setup guide](/docs/manual-setup).

### How do I upgrade TestPlanIt?

Pull the latest Docker image or code from the repository and run the database migrations. The application will automatically apply any necessary schema changes on startup.

Administrators are told when a newer release is published: a notification, and a notice in the Administration area that stays until the instance is upgraded. Set `RELEASE_CHECK_ENABLED=false` to turn this off. See [Release Check](/docs/environment-variables#release-check).

### Why does TestPlanIt ask me to refresh the page?

When TestPlanIt is updated while you have it open, a banner at the top of the page says so. Until you refresh, a page loaded before the update can show empty search results in pickers and fail to save some changes. Select **Refresh** to load the new version. Refreshing discards unsaved changes on the page, so finish or copy them first. If you dismiss the banner, it comes back the next time the page hits the update.

### Can I migrate from another test management tool?

Yes. TestPlanIt imports test cases from CSV and Markdown files, imports the test cases and sections of a TestRail suite from its [XML export](/docs/import-testrail), and has a full migration for [Testmo](/docs/import-testmo). See the [import guide](/docs/import-export). If you need to migrate from a tool that isn't directly supported, you can use the API to programmatically import your data.

## Features

### Does TestPlanIt support automated testing?

Yes, in both directions. TestPlanIt does not contain a test runner; it works with the automation you already have.

- **Results in**: push automated results with the [Playwright reporter](/docs/sdk/playwright-overview), the [WebdriverIO reporter](/docs/sdk/wdio-overview), the [CLI](/docs/cli) (JUnit, TestNG, xUnit, NUnit, MSTest, Mocha and Cucumber reports), or the [SDK](/docs/sdk/) and REST API.
- **Execution out**: a test run can dispatch its automated cases to a GitHub Actions workflow, a GitLab CI pipeline, or any system behind a signed webhook, and the results come back into the same run. See [Automated Execution](/docs/user-guide/automated-execution).

A run can hold manual and automated cases together; see [Hybrid Test Runs](/docs/user-guide/projects/run-details#hybrid-test-runs).

### Can I integrate with Jira/GitHub/Azure DevOps?

Yes, TestPlanIt has built-in integrations with:

- **Azure DevOps** - Sync with Azure Boards work items
- **ClickUp** - Create and sync ClickUp tasks through an OAuth app
- **Gitea / Forgejo / Gogs** - Connect to self-hosted Gitea-family issue trackers
- **GitHub** - Connect with GitHub Issues for defect tracking
- **GitLab** - Link to GitLab.com or self-hosted GitLab issues
- **Jira** - Link test cases to Jira issues and create issues from failed tests
- **MantisBT** - Connect to a self-hosted MantisBT instance for issue tracking
- **OpenProject** - Create and sync OpenProject work packages, cloud or self-hosted
- **Redmine** - Connect to a self-hosted Redmine instance for issue tracking

See the [integrations documentation](/docs/user-guide/integrations) for setup instructions.

### Does TestPlanIt support exploratory testing?

Yes, TestPlanIt includes session-based exploratory testing features. You can create timed testing sessions with defined charters, capture notes and findings in real-time, and generate session reports. See the [sessions documentation](/docs/user-guide/projects/sessions) for details.

### Can I use AI to generate test cases?

Yes, TestPlanIt integrates with various LLM providers including OpenAI, Azure OpenAI, Anthropic, Google Gemini, DeepSeek, Ollama (for local/private deployments). The AI features can help generate test cases from requirements and suggest test steps. See the [LLM integrations guide](/docs/user-guide/llm-integrations).

### Does TestPlanIt support multiple languages?

The TestPlanIt interface supports 17 languages: English (US), Čeština (Czech), Deutsch (German), Español (Spanish), Français (French), Italiano (Italian), Nederlands (Dutch), Polski (Polish), Português (Portuguese Brazil), Türkçe (Turkish), Tiếng Việt (Vietnamese), العربية (Arabic), Русский (Russian), 中文简体 (Chinese Simplified), 中文繁體 (Chinese Traditional), 日本語 (Japanese), and 한국어 (Korean). Right-to-left languages such as Arabic render with a fully mirrored right-to-left layout. Contributions for additional languages are welcome.

## Administration

### How do I manage user access?

TestPlanIt includes role-based access control:

- Create custom roles with specific permissions
- Organize users into groups
- Assign roles at the global or project level

See the [roles documentation](/docs/user-guide/roles) for details.

### Does TestPlanIt support SSO?

Yes, TestPlanIt supports:

- **Google OAuth** - Sign in with Google accounts
- **Apple Sign In** - Sign in with Apple IDs
- **Microsoft (Azure AD)** - Sign in with Microsoft / Azure AD accounts
- **SAML 2.0** - For enterprise identity providers (Okta, Azure AD, OneLogin, etc.)
- **LDAP** - Sign in with a directory username and password (Active Directory, OpenLDAP)
- **Magic Links** - Passwordless email authentication

See the [SSO configuration guide](/docs/user-guide/sso) for setup instructions.

### How do I back up my data?

Since TestPlanIt uses PostgreSQL, you can use standard PostgreSQL backup tools like `pg_dump`. For file attachments stored in S3, use your S3 provider's backup features.

### Where are audit logs stored?

Audit logs are stored in the database and accessible through the administration interface. They track user actions, configuration changes, and data modifications. See the [audit logs documentation](/docs/user-guide/audit-logs).

## Troubleshooting

### The application won't start

Check the following:

1. Ensure all required environment variables are set (see `.env.example`)
2. Verify PostgreSQL is running and accessible
3. Verify Redis/Valkey is running and accessible
4. Check the application logs for specific error messages

### Search isn't working

If you're using Elasticsearch:

1. Verify Elasticsearch is running and accessible
2. Check that the `ELASTICSEARCH_NODE` environment variable is correctly set
3. Rebuild the search index if needed

If you're not using Elasticsearch, global search is unavailable. List filters and the rest of the application keep working.

### The application hangs when several tabs are open

If TestPlanIt stops responding to clicks when you have more than one tab or window open, and recovers when you close the extra ones, browsers are reaching the instance over HTTP/1.1. That is always the case over plain `http://`, and it is also the case over HTTPS when HTTP/2 is not enabled on the reverse proxy. Each tab holds long-lived connections for live updates, and over HTTP/1.1 a browser allows only six connections to a host at a time, shared across all of its tabs and windows. Once they are used up, other requests wait.

Serve TestPlanIt over HTTPS behind a reverse proxy with HTTP/2 enabled (nginx, Caddy, Traefik). See [HTTPS and HTTP/2](./sse-notifications.md#https-and-http2).

### Background jobs aren't processing

Check the following:

1. Ensure the worker processes are running (`pnpm workers`)
2. Verify Redis/Valkey is running and the `VALKEY_URL` is correct
3. Check the worker logs for error messages

### How do I report a bug or request a feature?

Please open an issue on the [GitHub repository](https://github.com/testplanit/testplanit). Include:

- A clear description of the issue or feature request
- Steps to reproduce (for bugs)
- Your environment details (version, deployment method, etc.)

## Contributing

### How can I contribute to TestPlanIt?

We welcome contributions! You can:

- Report bugs and suggest features via GitHub Issues
- Submit pull requests for bug fixes or new features
- Help with documentation improvements
- Contribute translations for additional languages

See the contribution guidelines in the GitHub repository for more details.

### Where can I get help?

- **Documentation** - You're already here!
- **GitHub Issues** - For [bug reports and feature requests](https://github.com/TestPlanIt/testplanit/issues)
- **Twitter/X** - Follow [@TestPlanItHQ](https://x.com/TestPlanItHQ) for updates
