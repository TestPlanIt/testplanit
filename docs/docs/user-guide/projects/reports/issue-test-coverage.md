---
title: Issue Test Coverage
sidebar_position: 5
---

# Issue Test Coverage

Shows test coverage for issues tracked in integrated systems (Azure DevOps, Gitea/Forgejo, GitHub, GitLab, Jira). Track testing progress for issues and ensure critical items have adequate test coverage. Issues classified as requirements are excluded from this report — their coverage is reported by the [Requirement Coverage Gaps and Requirement Traceability](../requirements-traceability.md#reports) reports instead.

## What It Shows

The report joins external issues with the test cases linked to them and reports — per issue–case pair:

- Last execution status
- Last execution time
- Pass / fail counts

A result recorded as Untested is not an execution: the case keeps its earlier result, or reads as untested when it has none.

Per-issue rollups (linked cases, passed / failed / untested counts, pass rate) are surfaced alongside so the table can be grouped or summarized in the UI.

The table loads more issues as you scroll, and an issue's linked cases always arrive together. Sorting by a column reorders the whole result set. The summary tiles and chart always describe every matching issue, not just the rows loaded so far, and **Export CSV** exports every row.

## View Modes

- **Summary (by Issue)** — one row per issue, with metrics rolled up across all linked test cases
- **Detail (by Test Case)** — one row per linked test case, showing each case's individual coverage and last execution

## Data Source

Issues come from the project's active issue integration; linked test cases come from the **Linked Issues** relation on test cases. No traditional filters are applied — coverage is deterministic per integration snapshot. For active integration management, see [Issue Integrations](../../integrations.md).
