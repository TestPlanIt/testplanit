---
sidebar_label: 'Issues List'
sidebar_position: 4
---

# Issues List

The Issues List page provides a centralized view of all issues across the projects you have access to. It is accessible from the main navigation bar at the top of the application.

## Overview

This page displays a table listing issues, allowing you to quickly see which issues exist and what entities they are linked to across different projects.

## Features

### Filtering and Searching

- **Search Bar:** Located above the table, you can type into the search bar to filter issues by their **Name**, **Title**, or **Description**. The search is case-insensitive and updates the table dynamically as you type (with a small debounce delay).
- **Status, Priority, and Issue Type:** Three multi-select dropdowns sit beside the search bar, each listing the values currently in use. Selecting several values in one dropdown matches issues with any of them; selections in different dropdowns apply together. Leave a dropdown empty to include every value. Matching is case-insensitive, so values that differ only in capitalization are treated as one.
- **No Issue Type:** The Issue Type dropdown also offers a **No Issue Type** entry when some issues have no type set. Issues only receive a type when they are synced from or created in an external tracker, and not every tracker supplies one, so this entry lets you still find the rest.
- A dropdown is hidden when no issue in view has a value for that field.

### Loading More

- **Continuous Scroll:** Issues load a page at a time and more are appended automatically as you scroll toward the bottom of the list — there are no page controls.
- **Info Display:** A count above the table shows how many issues are currently loaded out of the total matching your filters.

### Sorting

- The table is initially sorted by **Name** in ascending order.
- Clicking on sortable column headers will toggle the sorting direction (ascending/descending) for that column. Every column except **Description** and **Integration** is sortable.

### Data Table Columns

The table displays the following information for each issue:

- **Name:**
    - Displays the issue key/name with its issue-type icon. Always shown.
    - Clicking it opens a popover with the issue's details (status, priority, description) and a link out to the external issue.
- **Title:**
    - The issue title. Clicking it opens a popover with the full formatted content.
- **Description:**
    - The issue description. Clicking it opens a popover with the full formatted content.
- **Status:**
    - The status synced from the external tracker.
- **Priority:**
    - The priority synced from the external tracker.
- **Last Synced:**
    - When the issue was last refreshed from the external system, or `-`.
- **Test Cases:**
    - Shows a count of how many repository test cases are linked to this issue across all accessible projects.
    - Clicking the count opens a modal displaying the list of linked test cases.
- **Test Runs:**
    - Shows a count of how many test runs (directly or via results) are linked to this issue across all accessible projects.
    - Clicking the count opens a modal displaying the list of linked test runs.
- **Sessions:**
    - Shows a count of how many test sessions (directly or via results) are linked to this issue across all accessible projects.
    - Clicking the count opens a modal displaying the list of linked sessions.
- **Milestones:**
    - Shows a count of how many milestones the issue belongs to across all accessible projects.
    - Clicking the count opens a popover that lists those milestones, each shown with its milestone type icon and, for synced milestones, a Jira source badge.
- **Projects:**
    - Shows icons representing the projects associated with the issue through linked test cases, test runs, or sessions.
    - Clicking the project icons opens a modal displaying the list of associated projects.
- **Integration:**
    - The integration the issue was linked through, or `-`.

## Access Control

- **Standard Users:** Will only see issues that were imported into, or are linked to entities (Test Cases, Sessions, Test Runs, Results, Milestones) within, the projects they have been assigned to.
- **Administrators:** Have visibility over all issues across all projects in the system.
- **API:** The limit for standard users applies to this page. Issues that come from an external tracker are shared across projects: through the API, every user with access level `USER` or higher can read them and change their stored fields, and the next sync from the tracker replaces such changes.