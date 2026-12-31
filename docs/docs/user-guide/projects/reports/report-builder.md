---
title: Report Builder
sidebar_position: 8
---

# Report Builder

The Report Builder lets you compose a custom report by picking a data source, then choosing dimensions to group by and metrics to measure. The chart type follows from the dimensions you choose. It sits alongside the pre-built reports on the project's Reports page.

## Data Sources

| Source                  | What it covers                                                                                                                                                                                                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Test Execution**      | Test results across runs — both results entered in the app and imported automated results — with status counts, pass rates and elapsed times, plus Impact Analysis counts, selected cases, and selection precision, grouped by trigger or code repository when the project uses [Impact Analysis](../../impact.md) |
| **Repository Stats**    | Cases in the project's test repository (counts, automation status, custom fields)                                                                                                                                                                                                                                  |
| **User Engagement**     | Per-user activity across the project (executions, sessions, results)                                                                                                                                                                                                                                               |
| **Project Health**      | Project-level health metrics (pass rates, churn, recent activity)                                                                                                                                                                                                                                                  |
| **Milestone Readiness** | Release readiness per milestone — % of in-scope issues fully passing, plus per-state counts (passed, failed, in progress, not run, uncovered, total). Supports a date-range filter on each milestone's effective date, and a Date dimension that plots readiness chronologically as a line chart                   |
| **Session Analysis**    | Exploratory testing sessions (durations, findings, executions)                                                                                                                                                                                                                                                     |
| **Issue Tracking**      | Linked external issues and their associated test cases                                                                                                                                                                                                                                                             |

In **Test Execution**, the **Test Cases Count** metric counts each case with results once and leaves out deleted test cases, whatever dimensions you group by.

## Workflow

1. Open the project's **Reports** page.
2. Switch to the **Report Builder** tab.
3. Pick a **Report Type** — this determines the available dimensions and metrics.
4. Choose **Dimensions** to group by (e.g., assigned user, priority, week ending). You can stack multiple dimensions; the dimension order controls the grouping hierarchy.
5. Choose **Metrics** to measure (e.g., Test Results count, Pass Rate, Average Elapsed Time).
6. Apply any **Filters** (date range, tags, custom fields).
7. Click **Run Report**.

Every selected dimension except **Date** gets a value filter in the **Filters** section, with an **Include** / **Exclude** mode switch. Include keeps only the picked values; Exclude keeps everything but them, so a report like "every project except the sandboxes" stays correct as new values appear — projects created later are covered automatically. The mode is kept with saved reports, share links and the report URL. The Date dimension is filtered by the date range picker instead.

The date range picker's **Last N days, weeks or months…** choice also offers **calendar weeks** and **calendar months** units, which align the window's start to the period boundary: _last 3 calendar months_ runs from the first of the month two months back through today, so a monthly trend's first bucket is a complete month rather than a partial one.

Results render as a single, continuously-scrolling list (no page controls) and the columns are sortable. Use **Export CSV** above the table to download the full result set — see [Exporting Results](./index.md#exporting-results).

With more than one dimension, rows group by the first dimension and each group row totals its children: counts and elapsed times are summed, and rates and **Average Steps per Case** are worked out again from all the records in the group, so a row with many records weighs more than a row with few. A record that appears in several rows counts once in the group's total, such as a test run with both passed and failed results, or a case with two tags, so the total can be lower than the sum of the rows. Date metrics show the earliest **First Case Created** and the latest **Last Case Created** of the group, and **Case Creation Span** covers the whole group. An averaged metric such as Avg. Elapsed Time is summed too — the group row is one run of everything beneath it, the same figure as the chart's total line — and carries a **Σ** marker whose tooltip gives the number of rows totalled.

With a single metric, the figure at the center of a donut or sunburst chart covers the whole report and counts a shared record once as well. For a rate or **Average Steps per Case**, it is the value for all the records in the report; for a duration, or a figure of a result field, it is the average of the rows. These are labeled **Average**.

When the **Date** dimension (or **Milestone**, which plots chronologically by each milestone's date) is combined with another dimension — for example Date and Test Case with Avg. Elapsed Time — the chart draws one line per value of the other dimension. Turn on **Show total line** to add a dashed line that sums the plotted series at each point on the time axis, counting a record shared by several series once; with Avg. Elapsed Time by Test Case, that is the time one run of all the selected cases would take. The option is not offered for percentage metrics such as Pass Rate, since rates do not add up.

When the **Date** dimension is selected, a **Group By** option appears below the date range. It buckets each row by day (the default), week, month, quarter or year, the same choice the [Automated Test Cases Trend](./automation-trends.md) report offers. The table labels each row with the period it covers (a week shows its first and last days), the chart plots one point per period, and drilling into a row lists every record in that period. The choice is kept with the report's URL, saved reports and share links.

The builder keeps its configuration in the page URL, so other parts of the app can link into a pre-configured report. For example, the **Elapsed time report** action on a case's [Test Result History](../repository-case-details.mdx#test-result-history) opens a Test Execution report with **Date** and **Test Case** dimensions, the **Avg. Elapsed Time** metric, and the Test Case filter set to that case.

## Drill-Down

The Report Builder supports interactive drill-down on every metric cell. Click any metric value in a report table to open a drawer showing the underlying records that contributed to that value.

### How It Works

1. **Click any metric cell** in a report row.
2. The drawer slides in from the right with:
   - Metric name being explored
   - Applied filters summary (dimension values, dates)
   - Total record count
   - For pass rates: status breakdown with colored indicators and the calculated percentage
   - **Export to CSV** button
3. The drawer shows a table with clickable links to view individual records in context.
4. Scroll to load more records (500 at a time).

### What You Can Drill Into

**Test Execution Metrics:**

- Test Results count — view individual test executions with details
- Pass Rate — see pass / fail breakdown with status distribution
- Average Elapsed Time — view test executions with their durations
- Total Elapsed Time — see all executions contributing to the total
- A [result field's figures](#result-field-metrics) — view the results that have a value, each with its value
- Impact Analysis Count — view the analyses in the group, with their trigger and the run each composed
- Affected Cases Selected — the same analyses, whose pinned and affected counts make up the total
- Selection Precision — the analyses whose composed runs were executed

**Test Case Metrics:**

- Test Case Count — view repository cases with metadata
- Automated / Manual Counts — see breakdown by automation status
- Average Steps — view test cases with step counts
- Automation Rate — see which cases are automated vs. manual
- Case Creation Span — view the group's cases whose creation dates bound the span

**Test Run Metrics:**

- Test Run Count — view runs with status and progress
- Milestone Test Cases — see cases included in milestone runs

**Session Metrics:**

- Session Count — view exploratory testing sessions
- Session Duration — see sessions with time spent
- Session Results — view findings and outcomes

**Other Metrics:**

- User activity metrics
- Milestone progress details
- Issue counts and details
- Linked Cases — view the test cases linked to the group's issues

### Impact Dimensions

With [Impact Analysis](../../impact.md) enabled, the Test Execution source offers two more dimensions. **Trigger** groups by how the analysis that composed a test run was started: **Manual**, or **Pull request** / **Push** when a [repository webhook](../../webhooks.md#repository-webhooks) started it. **Code Repository** groups by the connected repository whose analysis composed the run. In both dimensions, runs no analysis composed fall into **None**. Three Impact metrics accompany them: **Impact Analysis Count**, **Affected Cases Selected** (pinned plus affected cases, summed), and **Selection Precision (%)** — of the selected cases that were executed, the share that failed. Precision stays empty until something selected has run. Deleted test runs do not count toward precision.

### Result Source Dimension

Test Execution counts both results entered in the app and imported automated results (JUnit and the other formats [automated execution](../../automated-execution.md) collects). The **Result Source** dimension splits them: each execution groups under **Manual** or **Automated**, and the dimension's filter restricts a report to one source — for example, a manual-executions-per-month trend that leaves imported automated results out. Rows that are not executions, such as runs counted without results, fall into **None**.

### Result Field Metrics

The Test Execution source offers metrics for every **Number** and **Integer** [result field](../../templates-fields.md#result-fields), so a recorded number such as a score can be averaged, charted and trended. Each field adds six metrics, named after the field. For a field called Judge score:

| Metric             | What it shows                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Avg. Judge score   | The mean of the field's values in the group                                                                        |
| Median Judge score | The middle value: half of the values are lower and half are higher                                                 |
| P90 Judge score    | The 90th percentile: the value that 90% of the values are at or below, interpolated between the two nearest values |
| Min. Judge score   | The lowest value                                                                                                   |
| Max. Judge score   | The highest value                                                                                                  |
| Judge score count  | The number of results that have a number in the field; the other five are calculated from these results            |

- A project's report lists the enabled fields of the templates assigned to the project. A cross-project report lists every enabled field that a template uses.
- Every result in the date range that has a number in the field is counted, including each retest of a case. A value that is not a number is skipped.
- Imported automated results have no result fields and are not counted.
- A group in which no result has a value shows **—**, not 0. The chart draws nothing for that metric in the group and leaves it out of any average it shows; the group's other metrics are still drawn.
- On a group row, the minimum, maximum and count are those of the rows beneath it. The average, median and percentile show **—**, because they cannot be derived from the rows beneath.
- **Show total line** is not offered for a result field's average, median, percentile, minimum or maximum.
- A field that is later disabled or deleted leaves the metric list. Saved and shared reports that use it keep showing its figures.

### Root Cause Dimension

The **Root Cause** dimension groups automated results by the root cause of their [failure pattern](../../failure-patterns.md) — a person's classification when one was made, otherwise the AI's, drawn from the [root causes catalogue](../../root-causes.md). Combined with the Date dimension it trends failures by cause over time; its filter narrows a report to specific causes. Manual results, passing results and unclassified failures fall into **None**, and drilling into a classified cell lists the automated results carrying that cause.

### Issue Dimension and Linked Cases

On Test Execution and Repository Stats, the **Issue** dimension groups rows by the [issues linked to the test case](../issues.md), labeled by issue key and title — cases written per ticket, or executions per ticket, read straight off the report. A case linked to several issues counts in each; cases with no linked issues fall into **None**. The dimension's filter picker searches issues by key or title. On Issue Tracking, the **Linked Cases** metric counts the distinct test cases linked to each group's issues — a case linked to two issues in the same group counts once. An issue can be linked to test cases in several projects: the count, the totals and the list behind the count cover the projects you can open, so the numbers can differ between viewers with different project access. An issue written in TestPlanIt for a project you cannot open is left out of Issue Tracking. A live [share link](../../share-links.md) counts the test cases of the shared project only.

### Case Creation Metrics

Repository Stats offers three metrics over each group's creation dates: **First Case Created** and **Last Case Created** (the earliest and latest creation in the group) and **Case Creation Span (days)** — the days between them, so with the Issue dimension a row shows how long a ticket's cases took to write.

### Folder Drill-Down

When a report is grouped by Folder with **Include Descendants** enabled, drilling into a folder cell resolves to all cases in that folder's subtree — not just direct children — so the drawer matches what the rolled-up metric was actually measuring.

## Saving and Sharing

**Save** stores the report — data source, dimensions, metrics, filters, and date range — in your private [Saved Reports](./index.md#saved-reports). **Share** creates a [Share Link](../../share-links.md) with the same configuration. Either can be live, re-running the report on every open, or frozen, keeping the results from the moment you saved or shared. See [Live and Frozen Data](../../share-links.md#live-and-frozen-data).

A date range picked from a preset (**Last week**, **This month**, **Last 14 days**, and so on) is saved as that preset by default, so the dates move with the date a live saved report or share link is opened; the picker says so under the selected range. The Save and Share dialogs offer a **Date range** choice between **Relative** and **Fixed dates** for such a range. Dates picked on the calendar are always fixed.
