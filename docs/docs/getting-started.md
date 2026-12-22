---
title: Getting Started
sidebar_position: 2
---

# Getting Started with TestPlanIt

Welcome! This guide assumes you have successfully installed TestPlanIt either via [Docker](./docker-setup.md) or [manually](./manual-setup.md). Let's dive into the core workflow.

## 1. Logging In

Navigate to the URL where TestPlanIt is hosted. You should be presented with a login screen.

The initial administrator account is created by the database seed script (`pnpm tsx db/seed.ts`). Log in using the credentials configured during setup:

- **Email:** The value of the `ADMIN_EMAIL` environment variable used during seeding (defaults to `admin@example.com` if not set in your `.env`).
- **Password:** The value of the `ADMIN_PASSWORD` environment variable used during seeding (defaults to `admin` if not set in your `.env`).

:::tip Alternative Authentication Methods
TestPlanIt also supports alternative authentication methods including Magic Link (passwordless email authentication), Google OAuth, Apple Sign In, Microsoft (Azure AD), and SAML 2.0. See the [Authentication documentation](./user-guide/sso.md) for setup instructions.
:::

:::warning Important Security Note
If the initial administrator account was created with the **default** credentials (e.g., `admin@example.com` / `admin`) and you plan to use a different personal administrator account, remember to create your own account and delete the default initial one (see Step 4 for instructions).

If you configured your desired admin credentials using the `ADMIN_EMAIL`, `ADMIN_NAME`, and `ADMIN_PASSWORD` variables in your `.env` file **before** the initial setup process, then the created admin account is your intended primary account, and you do not need to delete it unless you create another one later.
:::

## 2. Explore the Demo Project

After your first login, you'll find a pre-populated **Demo Project** that showcases TestPlanIt's key features with sample data. The Demo Project includes:

- **Repository** with organized test cases across folders (Authentication, Dashboard)
- **Shared Steps** demonstrating reusable step sequences
- **Test Runs** with example results (passed, failed, blocked)
- **Exploratory Testing Sessions** with findings
- **Milestones** (sprints and releases)
- **Tags** and **Issues** linked to test results
- **Documentation** pages with a guided overview

Use the **Help menu > Demo Project Tour** to take a guided walkthrough of the project and its features.

:::tip
The Demo Project is a great starting point for learning. When you're ready, you can delete it and create your own projects.
:::

## 3. Exploring Administration

Before creating tests, you might want to familiarize yourself with the administration settings.

1. Click **Administration** from the top navigation menu.
2. Explore sections like:
    - **Projects:** Manage your test projects.
    - **Users**, **Groups**, and **Roles:** Manage user accounts and permissions.
    - **Configurations:** Define test environments (e.g., browsers, OS).
    - **Templates & Fields:** Customize test case and result fields.
    - **Statuses** and **Workflows:** Define custom statuses and state transitions.

See the [Administration section](./user-guide/administration.md) for details.

### Setup checklist

Administrators see a **Set up TestPlanIt** checklist on the home page. It lists the first things to do on a new instance:

- Create your first project
- Invite your team
- Connect an issue tracker
- Connect an AI provider
- Set up single sign-on

An item is ticked off once it is done. The Demo Project does not count as your first project, and magic link sign-in does not count as single sign-on. You can also tick an item yourself, for example one you don't need. Ticks you add apply to every administrator, and you can untick them again.

The checklist goes away when every item is ticked, or when you choose **Hide checklist**. Hiding it only affects your own account. To bring it back, choose **Help menu > Setup Checklist**.

For a walkthrough of the administration area, open any Administration page and choose **Help menu > Admin Tour**. It has one step for each section of the administration menu.

## 4. Creating Your User Account

**(Optional: Skip this step if you configured your desired admin credentials using the `ADMIN_EMAIL`, `ADMIN_NAME`, and `ADMIN_PASSWORD` variables in your `.env` file before running the initial application setup.)**

If you logged in using the default initial credentials and want to create a separate, personal administrator account, follow these steps:

1. While logged in as the default admin, navigate to **Administration > Users** using the top navigation menu.
2. Click the **Add User** button.
3. Fill in the details for your own user account (Name, Email, Password). Assign appropriate **Roles** (e.g., Administrator) and **Groups** if applicable.
4. Click **Submit**.
5. Log out of the default admin account (User Menu > Sign Out).
6. Log back in using the credentials for the **new account** you just created.
7. Navigate back to **Administration > Users**.
8. Find the default `admin@example.com` user in the list.
9. Click the **Delete** icon next to the default admin user.
10. Confirm the deletion.

Now you are logged in as your own administrative user!

## 5. Creating Your First Project

Test cases and runs are organized within Projects.

1. Navigate to **Administration > Projects**.
2. Click the **Add Project** button.
3. Give your project a **Name** (e.g., "My First Project").
4. Optionally add a description, or open any other section of the dialog to change what the project starts with.
5. Click **Create Project**.

See [Managing Projects](./user-guide/projects.md) for more.

## 6. Navigating Your Project

Click the TestPlanIt logo or the main navigation menu to go back to the main application view.

1. Click the **Projects** link in the main navigation (or find your project on the [Dashboard](./user-guide/dashboard.md)).
2. Select "My First Project" from the list.
3. You are now on the [Project Overview](./user-guide/project-overview.md) page.

From here, you can access key project areas via the left-hand sidebar:

- **Repository:** Where you define your test cases.
- **Test Runs & Results:** Where you organize and execute test runs.
- **Milestones:** Track progress against deadlines.
- **Sessions:** Manage test sessions (often used for exploratory testing).
- **Tags:** Organize cases with tags.
- **Documentation:** Project-specific documentation.

## 7. Creating a Basic Test Case

1. Navigate to **Repository** in the project sidebar.
2. Click **Add Test Case**.
3. Enter a **Name** (e.g., "Verify Login Functionality").
4. (Optional) Add steps: Click **Add Step**, type an action (e.g., "Enter username and password"), type an expected result (e.g., "User is logged in successfully").
5. Click **Save**.

See the [Test Case Repository](./user-guide/projects/repository.md) guide for details.

## 8. Creating a Test Run

1. Navigate to **Test Runs & Results** in the project sidebar.
2. Click **Add Test Run**.
3. Enter a **Name** (e.g., "Login Smoke Test - Week 1").
4. Click **Next**.
5. Select the test case(s) you want to include (e.g., "Verify Login Functionality"). You can use the filters or browse the repository structure.
6. Click **Submit**.

See [Test Runs](./user-guide/projects/runs.md) for more.

## 9. Executing the Test Run

1. From the Test Runs list, click on the name of the run you just created ("Login Smoke Test - Week 1").
2. You are now in the execution view.
3. Select the test case ("Verify Login Functionality").
4. Follow the steps displayed.
5. Set the **Status** (e.g., Passed, Failed) for the overall case (and individual steps if applicable).
6. Add **Notes**, **Elapsed Time**, or **Attachments** if needed.
7. The result is saved automatically.

See [Test Case Execution](./user-guide/projects/test-case-execution.md).

## 10. Viewing Results

- Results are visible immediately within the **Test Run** view.
- You can also see the history for a specific test case by navigating back to **Repository**, clicking the test case name, and viewing the **Test Result History** section at the bottom.

## Next Steps

This was a very basic overview. Explore the detailed documentation for each section to understand the full capabilities of TestPlanIt!