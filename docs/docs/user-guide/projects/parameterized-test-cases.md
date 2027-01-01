---
title: Parameterized Test Cases
sidebar_position: 7 # Position after Sessions, before Tags
---

# Parameterized Test Cases

Parameterized test cases let a single test case run multiple times in one test run, once per row of input data. Each run is an **iteration** and gets its own status. This is the right model for table-driven testing — login flows with different credentials, payment flows with different amounts, validation rules with positive + negative inputs — without duplicating the case for every combination.

This page covers the whole feature top to bottom: authoring, datasets, execution, reporting, CI imports, issue linking, settings, and permissions.

## Spotting Parameterized Cases

Parameterized cases carry a **stacked-squares badge** next to their type icon wherever a case is rendered — the repository list, test run case lists, the case detail header, tag pages, the matrix grid, comment mentions, the selected-cases drawer, review queues, and report drill-downs. Hover the badge for the "Has parameterized steps" tooltip.

To find every parameterized case in a project at once, open the repository's left-panel view selector, choose **Parameterization**, and click the **Parameterized** row (or **Not Parameterized** for the inverse). Clicking a row adds a matching filter chip above the case table, and each option carries a live count of the cases it would return. The chip combines with any other filters already applied. See [Repository](./repository.md).

## Concepts

A **parameter** is a named typed input declared on a test case (e.g. `username`, `attempts`, `isAdmin`). Parameters are referenced inside step text using `@param` chips and resolve to values at run time.

An **iteration** is one execution of a parameterized case for one row of values. A case with three rows produces three iterations per test run. Iterations have their own per-row status (Passed / Failed / Blocked / etc.); the case-level status is the **worst-of** rollup across iterations.

A **dataset** is the table of input rows that drives iterations. Datasets come in two shapes:

- **Owner-bound** — created and edited inline on a single case. Lives with the case and is only used by that case.
- **Shared** — project-scoped, can be assigned to many cases. Each case maps the shared dataset's columns to its own parameter names.

Datasets are **versioned**: every save creates a new immutable version. A run captures a **snapshot** of the dataset version at the moment the run was created, so historical results stay readable even if the dataset is later edited or deleted.

## Authoring a Parameterized Case

There are two entry points:

- **Inline on Add Case** — when you create a new case from the repository, a **Configure parameters** button appears above the Steps field in the Add Case form, in the same spot it lives on the case details page. The button shows on templates that include a **Steps** field (parameter `@chip` references need a step to live in) and is hidden otherwise. Clicking opens a sheet from the right with a slimmed-down editor — parameter columns, dataset rows, type, required/sensitive flags, and the allowed values of a `SELECT`. The button label updates to `Parameters (N)` once columns are authored. When you save the case, its parameters, and its dataset rows all land in one atomic write. The full editor (CSV import, lookup datasets for `SELECT`, per-cell sensitive masking) is available on the created case.
- **Full editor on an existing case** — open the test case, then click **Configure Parameters** at the top of the case editor. The sheet that opens has two tabs:

### Parameters tab

Declare the parameters your case needs. Each parameter has:

| Field         | What it means                                                                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Name**      | The chip name you'll use in steps (e.g. `username`). Lowercase + numbers + underscore is conventional.                                                                |
| **Type**      | `STRING`, `INTEGER`, `BOOLEAN`, or `SELECT` (see [SELECT availability](#select-parameter-availability)). Controls cell editing and per-row validation.                |
| **Default**   | Value a run uses for a row that has none.                                                                                                                                |
| **Required**  | When set, rows with no value for this parameter fail validation on save.                                                                                              |
| **Sensitive** | When set, values are masked as `••••••` in the UI for users without the right role permission (see [Permissions & Sensitive Values](#permissions--sensitive-values)). |

Two parameters of a case cannot have the same name. Names that differ only in upper and lower case are different names.

A default value has to fit the parameter's type: a whole number for `INTEGER`, one of the allowed values for `SELECT`.

Renaming a parameter also updates this case's steps, its dataset rows, its mapping to a shared dataset, and the iterations of its runs. It does not change shared steps, as other cases may use them; edit a reference there by hand.

#### SELECT parameter availability

`SELECT` parameters have two sources for their allowed values: an **inline list** typed into the dialog one-per-line, or a **lookup dataset** — a shared dataset of the project, picked by name (useful when the same dropdown values are reused across many cases). The options are the values of the column with the same name as the parameter or, when there is no such column, of the first column.

`SELECT` is offered when adding or editing a parameter through the **Configure Parameters → Parameters tab** on a test case (the owner-bound editing surface). It is intentionally **not** offered in the standalone Shared Dataset Editor's **Add column** dialog because a `SELECT` column needs a secondary list (allowed values or a lookup dataset) that doesn't fit a quick-add inline flow. If you need a SELECT-typed column on a shared dataset today, declare it on a case via Configure Parameters and assign the shared dataset to that case; the cell editor in the shared dataset grid recognizes the SELECT type and renders it as a dropdown driven by the configured options.

### Dataset tab

Each row in this tab becomes one iteration when the case runs. The grid is a spreadsheet-style editor:

- Click a cell to edit it. Tab moves right; Enter moves down; Esc cancels.
- Drag a row by its handle to move it.
- `BOOLEAN` cells are direct-toggle checkboxes.
- A value that does not fit is not saved, and the reason shows under the cell: text in an `INTEGER` cell, or an emptied cell of a required parameter.
- Sensitive cells render as `••••••`; click to reveal (for permitted viewers) before editing.
- The **Label** column is free-text — surfaces on the iteration row in execution so testers can scan the table at a glance ("Good username", "Empty password", etc.).
- **Paste CSV** takes comma- or tab-separated text and matches its columns to the parameters by name.
- **Import CSV** opens a wizard that maps the file's columns to the case's parameters. You can save that mapping and apply it to later imports. See [Saved Column Mappings](../../import-export.md#saved-column-mappings).

Both treat the first line as the column names and match them without regard to upper and lower case. A column named `label` fills the **Label** column. Cells of parameters that are not required can be empty. If any cell does not fit its parameter, nothing is imported, and each problem is listed with its row, parameter and reason. The new rows replace the existing ones or are added after them, as you choose.

![The Configure Parameters sheet open on the Dataset tab, showing a five-row dataset with a Label column and one column per declared parameter](/img/screenshots/user-guide/projects/parameterized/dataset-tab.png)

### @param chips in step text

Inside any step or expected-result field, type `@` to open the parameter picker, or click the **Insert Parameter** toolbar button. The inserted chip displays as `@username` and renders the iteration's value when the step is shown during execution. Sensitive parameter chips render as `••••••` unless the viewer has the right permission.

Where a step leaves the app as text, in a CSV or PDF export, in a prompt to an AI model, or through the API, a chip is written as `@username`. When a step of the case is written back as text, by a CSV import that updates the case, by AI case upkeep, or through the API, `@username` becomes a chip again if the case has a parameter of that name.

A chip that references a parameter name not declared on the case shows a warning underline — fix it by either adding the parameter or removing the chip before saving the case.

## Datasets

### Owner-bound vs Shared

The toggle at the top of the Dataset tab switches between **Local** (owner-bound, edited inline on this case) and **Shared** (a project-scoped dataset assigned to this case). At any time a case has at most one of each: zero or one owner-bound dataset, zero or one shared-dataset assignment.

A run uses the local rows when the case has any, and otherwise the rows of the assigned shared dataset. To let the shared dataset take over, delete the local rows. To go back to local rows only, choose **Remove shared assignment** in the Shared view.

In **Shared** mode you don't edit the dataset rows directly here — you pick a shared dataset and map its columns to this case's parameter names. Click **Manage shared dataset** to open the assignment dialog.

### Mapping columns to parameters

A shared dataset is just a named table; the column names in the dataset don't have to match the parameter names on the case. The **mapping** is a per-case translation: for each column you either point it at a parameter on the case, or mark it **Skip** to ignore it. The mapping is stored on the assignment and used at iteration-generation time. A parameter takes one column. Choosing another shared dataset starts a new mapping.

### Pinning a version

The assignment dialog offers three choices:

- **Pin to current version** keeps the case on the version that is the newest now. This is the default.
- **Follow latest** uses the newest version at the time each run is created.
- **Pin to a specific version** keeps the case on an earlier version.

Test runs that have already snapshotted the dataset are unaffected either way.

## The Standalone Shared Dataset Editor

Shared datasets get their own full-page editor under **Project Settings → Test Case Parameters → Shared Datasets → Open editor**. This is the surface you use to author the dataset itself, independent of any one case. The pencil next to the dataset's name renames it.

### Column actions

**Add column** opens a dialog with Name + Type (STRING / INTEGER / BOOLEAN) + Required + Sensitive. The new column is appended to the right with empty values across every row.

**Rename** is in the three-dot menu on each column header. The column keeps its values. Cases that follow the latest version stay mapped to it; a case pinned to an earlier version keeps that version's column names.

**Delete column** is in the same menu. It removes the column's values from every row. The delete is **blocked** while any case maps a parameter to that column — the dialog lists the referencing cases as links so you can clear those mappings first. Newly-added unsaved columns skip the check (nothing can reference them yet).

### Importing data

**Paste CSV** and **Import CSV** work as they do on the [Dataset tab](#dataset-tab) of a case, and fill the columns the dataset has. Add the columns first. The imported rows are part of the draft until you click **Save**.

### Versioning & save semantics

The editor edits a **draft** of the next version. Save is gated on dirty state (no changes → button is disabled). When you click **Save**:

1. Per-cell validation runs (types, required, allowed values). If a value does not fit, nothing is saved, and each problem is listed with its row, column and reason.
2. A new immutable `DataSetVersion` is written.
3. The dataset's `version` counter is incremented.
4. Earlier versions remain available in the version picker.

To bring back an earlier version, choose it in the version picker and click **Restore**. You can also edit it first and then save. Either way a new version is written. If you have unsaved changes, you are asked before another version replaces them.

If someone else saved the dataset while you were editing it, your save is held back. You can discard your changes and load their version, or overwrite it with yours. Their version stays in the version picker.

A save keeps the leases that running tests hold on rows you did not remove.

### Sensitive cells

Sensitive parameter values render as `••••••` for viewers without the **Test Case Restricted Fields → Read Sensitive** role permission. Permitted viewers see plaintext; clicking the masked cell reveals it before editing. See [Permissions & Sensitive Values](#permissions--sensitive-values) for the full model.

The mask is applied by the server, not only by the screens. A user without the permission receives `[REDACTED]` in place of each sensitive value wherever the rows are read: the dataset editors, a run's iterations and their snapshot, exports, and the REST API with their API token. The screens show it as `••••••`. A system administrator always sees the values.

A user without the permission can still edit a dataset that has sensitive columns:

- Editing another cell of a row leaves its sensitive values as they are stored.
- Click a masked cell to enter a new value. It replaces the stored one and is masked again once saved. Leave the cell empty to keep the stored value.
- A shared dataset cannot be saved while any of its cells still shows the mask, because a saved version takes every value from the editor. The save is refused with a message; a user who can read the values makes the change, or the masked cells are given values.

An automation that leases a dataset row receives the real values. The lease is how a test gets its data.

### Iteration cap

A test case may not have more than **5000** iterations in a single run. The cap protects against runaway imports and oversized datasets. A dataset cannot have more than 5000 rows, whether they are added in the editor or imported, and the [CI import path](#ci-imports) refuses the entire upload if any case requests an iteration index above the cap.

## Iteration Execution

When a test run is created from a parameterized case, TestPlanIt generates one `TestRunCaseIteration` row per dataset row. Each iteration gets its own per-row status; the case row in the run summarises the worst-of status across iterations.

The same happens for a case that is added to a run later, wherever it is added: in the run, from the case's menu or result history, by a CSV import, by a webhook action, for an automated execution, or through the API. A case that is removed from a run and added again gets the rows its dataset has at that moment.

If a case had no rows when it was added to the run, add the rows to its dataset, open the case in the run, and click **Generate iterations**. The button shows until the case has a result. Generating is refused on a completed run and while the run's [composition is locked](./run-details.md#composition-lock).

Results are recorded on the iterations. A result for the case as a whole is refused when the case has iterations.

### Cases changed after they were added to a run

A run keeps the parameters and dataset rows a case had when it was added to the run. When they are changed on the test case afterwards, the case is marked with a warning icon in the run's case table, and its panel in the run shows a notice that lists what changed: the names of the parameters that were added, removed or changed, and the number of rows before and now. This covers a parameter that was added, removed or changed, rows that were added or removed, an edited value or label, and a newer version of a shared dataset the case follows. Cases of a completed run are not marked.

**Update to latest** in the notice replaces the case's iterations in this run with the test case's current parameters and rows. Values that were [overridden](#overriding-values) in the run are discarded. It takes **Add/Edit** on **Test Runs**.

The update is offered while nothing is recorded on the case in this run: no result, no iteration marked with a status, and no result reported by a [CI import](#ci-imports). Reset the recorded results to update a case that has any. It is not offered while the run's [composition is locked](./run-details.md#composition-lock); unlock the cases first.

A test case that no longer has parameters is left without iterations in the run. The update is refused when the test case has more rows than the [iteration cap](#iteration-cap).

Once an update has given the case other parameters, rows or values, a result that was reset before it cannot be restored from the Trash. The same goes for a case that was removed from the run and added again with other parameters, rows or values than the run held, values overridden in the run included. A result recorded on a row that a [CI import](#ci-imports) added cannot be restored once the case has been updated or added again.

### The iteration drill-down

Click a parameterized case row in the run to open the iteration drill-down. The drill-down shows:

- One row per iteration with the dataset row label and the value of each parameter (masked where sensitive).
- The iteration's current status, last result timestamp, and tester.
- Step preview — the case's steps rendered with this iteration's values substituted into the `@param` chips.

### Recording a result

The **Add Result** form on the iteration row is the same form used for non-parameterized cases — same status picker, same notes editor, same step results, same screenshot attachment. The only difference is that the chips in the steps render with this iteration's values.

The **Pass & Next iteration** button is a convenience that records Pass on the current iteration and advances to the next one in the same run — useful for happy-path tables where most rows pass.

The count at the top of the iteration list (for example **2/3**) is the number of completed iterations. An iteration is completed when it holds a recorded result, whether a tester recorded it or a [CI import](#ci-imports) did. An iteration recorded as **Untested** is not completed. **Reset iteration result** removes the results recorded on the iteration: it returns to **Pending** and leaves the count. The removed results go to the trash, where they can be restored. A result a [CI import](#ci-imports) reported for the iteration is not removed, so the iteration then shows that result. Resetting takes **Delete** on **Test Run Results**.

### Overriding values

**Override values** in an iteration's menu changes the values of that one iteration in this run. It takes the same permission as recording a result. The dataset and other runs are not affected.

An iteration that has a result cannot be overridden, as the result was recorded with its values. Reset the result first.

The override is not saved when the iteration changes while it is being saved: it gets a result, it is removed, or its case is [updated to latest](#cases-changed-after-they-were-added-to-a-run). Reload the run and enter the values again.

### Marking with a status

**Mark with status** records a result on one or more iterations at once. The project's rules for results apply: a reason is needed when the outcome changes and the project requires one. Where a result field or a linked issue is required, add the results one by one.

### Worst-of rollup

The case-level status in the run rolls up from its iterations using these rules, in order. An iteration recorded as **Untested** does not count as a recorded result, so it never outvotes a real outcome.

1. **No iteration has a recorded result yet** → the case shows **Untested** when an iteration was recorded that way; otherwise it has no status and shows as **Pending**.
2. **At least one iteration is in a failure status** → the case shows the **most-frequent failure status** across iterations. Ties break to the failure status with the lowest `order`.
3. **No failures, at least one success** → the case shows the most-frequent success status. Same tie-break.
4. **Some iterations recorded but none are success or failure** → the case shows the most-frequent status among all recorded iterations. Same tie-break.

Apart from recognizing the built-in Untested status, the algorithm only looks at the `isSuccess` / `isFailure` / `isCompleted` flags and the `order` field on each Status — status _names_ are admin-defined and never consulted. So if your project defines "Blocked" as neither success nor failure (the default), it's treated like any other non-success / non-failure status in rule 4; it doesn't have a built-in tier of its own. Editing one iteration's status recomputes the rollup immediately.

## Test Result History

Open the **Test Result History** panel on a case to see every result it has ever produced across all runs. For parameterized cases the table adds:

- An **Iterations** column with a stacked-squares icon indicating the result came from a specific iteration of a parameterized run.
- An expanded panel (click the row) that shows the **Run details** (configuration name + tester) and **Parameter values** for that iteration. Sensitive values are masked the same way they are in the run UI.

## Iteration Matrix Report

The **Parameterized Test Iteration Matrix** is a pre-built [report](./reports/iteration-matrix.md) that lays iteration results out in a 3-axis grid: **case × configuration × parameter row**. Rows of a case's own dataset are matched across runs by the dataset row, so adding, deleting or moving other rows does not shift their results. Rows that only older runs had are listed after the current ones. Each cell is colored by the iteration's worst-of status across the filtered runs.

Open the project's **Reports** page and choose **Parameterized Test Iteration Matrix** from the Report Type dropdown. The matrix loads aggregated cells server-side and refuses requests over **10,000 cells** (e.g. 200 cases × 50 configurations × 1 parameter row) — narrow the filters when the cap is hit.

The matrix supports CSV export. Sensitive cells in the export are written as `[REDACTED]` for users without the **Test Run Result Restricted Fields → Read Sensitive** role permission.

## CI Imports

Most CI emitters can mark a test case as one row of a parameterized run by writing a property, attribute, or trait on the test result. TestPlanIt reads that signal and routes the result to the matching iteration row.

| Format     | Where the iteration property lives                             |
| ---------- | -------------------------------------------------------------- |
| JUnit XML  | `<property name="iteration" value="N"/>` child of `<testcase>` |
| TestNG XML | `<attribute name="iteration">N</attribute>`                    |
| xUnit XML  | `<traits><trait name="iteration" value="N"/></traits>`         |
| NUnit XML  | `<property name="iteration" value="N"/>`                       |
| MSTest TRX | Any `metadata` map exposing the configured name                |

The lookup name defaults to `iteration` (case-insensitive). To configure additional names — `iterationIndex`, `dataRow`, whatever your CI emits — open **Project Settings → Test Case Parameters → Iteration Property Mapping** and add the names there. Lookup is case-insensitive across the whole configured list.

### Cap-exceeded refusal

When the imported file requests an iteration index above the 5000 cap, the entire import is refused with `422` and a list of every offending case. This is intentional — refusing the whole import means you fix every offender in one pass rather than fix-one, re-import, fail-on-the-next-one.

### Behavior when no iteration property is present

A test case in a CI emitter without an iteration property routes to the case-level status exactly the way it did before this feature shipped — no behavior change for non-parameterized cases.

## Reserving Dataset Rows for Automated Tests

CI Imports above cover **pushing results back** — routing each automated result to the right iteration. The complementary question is what happens **at execution time**: when several automated jobs run the same suite in parallel, they often draw from a shared pool of real fixtures (test accounts, sandbox records, seat licenses) where only one job may use a given row at a time. Nothing stops two parallel jobs from picking the same dataset row and colliding on the real thing that row describes.

The **[Test-Data Reservation](../../test-data-reservation.md)** API solves this. It turns a dataset into a reservation pool: a job **acquires** the next free row, uses its values to provision the real fixture, and **releases** the row when done — with a TTL so a crashed job never pins a row forever. It's the natural next step once your dataset exists — the machine-facing way to consume those rows safely from an automation harness.

This is deliberately separate from the in-app iteration playback described above: a test run snapshots its own copy of the dataset when the run is created, so runs never contend on the live rows. Reservation operates on the **live** dataset rows for external orchestration. See **[Test-Data Reservation](../../test-data-reservation.md)** for the endpoints, a CI reservation-loop example, and the webhook events.

## Linking Issues from a Failed Iteration

When a parameterized iteration fails, you can link an external issue (Jira, GitHub, Azure DevOps) from inside the **Add Result** form: click **Link `provider` Issue → Create New Issue**. The dialog opens with the description pre-filled:

- **Title** — `Iteration N of M on <row label>.`
- **Body** — a rich-text section with:
  - A prose lead identifying the iteration and dataset row.
  - A `Parameter | Value` table listing every parameter on the case. Sensitive parameter values render as `[REDACTED]` for users without the **Test Run Result Restricted Fields → Read Sensitive** role permission; everyone else sees plaintext.
  - A **View iteration in TestPlanIt** deep link (absolute URL using your `NEXTAUTH_URL`) that opens straight to this iteration's drill-down.

### Edit before submit

The prefill is a starting point — edit the description freely in the rich-text editor before clicking Create. Whatever's in the editor at submit time is what gets sent to the tracker. The three adapters render the TipTap doc natively (real Jira table, real GitHub markdown, real ADO HTML — not literal markdown pipes).

### Localization

Title, prose lead, table headers, and the deep-link label are translated to the issuing user's locale (set in **Account → Preferences**). Parameter names and the row label are user-authored content and stay untranslated.

### Deep link round-trip

Clicking the **View iteration in TestPlanIt** link in the tracker opens the iteration drill-down with the correct case and iteration preselected (the URL carries `?iteration=N&selectedCase=...`).

## Project Settings → Test Case Parameters

This is the project-scoped settings hub for the feature. It lives at **Project Settings → Test Case Parameters** and groups two surfaces:

### Iteration Property Mapping

A small tag-input list of property/attribute/trait names the CI import path will look up on each test case to find the iteration index. Default behavior (empty list) recognizes `iteration` (case-insensitive). Add custom names if your CI uses a different vocabulary.

### Shared Datasets

The CRUD list of shared datasets in this project. Columns: Name, Columns, Rows, Version, Last edited, Owner, In use by (the count of cases assigned to the dataset, clickable to drill into the list), Actions (Open editor / Delete). Delete is blocked by an active confirm if the dataset has assignments; the prompt surfaces the count.

Access to both surfaces:

- **System Admin** — unconditional.
- **Project Admin** — must be assigned to this specific project.

## Permissions & Sensitive Values

Editing a dataset takes **Add/Edit** on the **Datasets** area: a shared dataset, or the data rows of a parameterized test case. Deleting a shared dataset takes **Delete** there. Defining a case's parameters is part of editing the case and takes **Add/Edit** on the **Test Case Repository**. A user without **Datasets** Add/Edit sees the dataset read-only.

Sensitive parameter values are gated by the **Read Sensitive** flag on two role permission areas, in the role that applies to the user in the project:

| Surface                                                                           | Gate                                                     |
| --------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Dataset rows on a case (Configure Parameters → Dataset tab, standalone editor)    | `Test Case Restricted Fields` → `canReadSensitive`       |
| Iteration cells in execution, matrix cells, matrix CSV export, issue-prefill body | `Test Run Result Restricted Fields` → `canReadSensitive` |

Without the relevant grant, sensitive values render as `••••••` in the UI and `[REDACTED]` in the issue body and CSV exports. System admins bypass both gates. For the broader role permission model see the [Roles guide](../roles.md) and [Permissions overview](../permissions-guide.md).

The same gates cover these places:

- **Default values.** The default value of a sensitive parameter is masked like a dataset value, for a viewer without `Test Case Restricted Fields` → `canReadSensitive`. Saving the parameter with the mask in place keeps the stored default. The defaults kept in the test case's [earlier versions](./repository-case-versions.md) are masked the same way.
- **Turning Sensitive off, renaming.** Clearing **Sensitive** on a parameter, renaming a sensitive parameter, renaming a parameter to the name of a deleted sensitive one, and adding a parameter that is not sensitive under such a name take `Test Case Restricted Fields` → `canReadSensitive`. Without it the checkbox in the parameter dialog is disabled, and the change is refused with the reason, in the app and through the API (`SENSITIVE_FLAG`). The API refuses deleting a sensitive parameter permanently the same way. Saving a shared dataset with the setting of one of its columns cleared takes the same permission.
- **Imported cells.** When a `SELECT` parameter takes its options from a sensitive column of a lookup dataset, the cells a user imports are checked against those options only if the user has `Test Case Restricted Fields` → `canReadSensitive`.
- **Flags set after a run was created.** A value is masked in a run when its parameter is flagged sensitive now, even if it was not when the run was created.
- **Shared datasets.** A column flagged sensitive in a shared dataset is masked in every run that uses it, under the parameter the column is mapped to, whether or not that parameter is flagged on the test case. Flagging a column also masks it in the dataset's earlier versions.
- **Cases changed after they were added to a run.** The [warning icon and the notice](#cases-changed-after-they-were-added-to-a-run) count a changed sensitive value, and a changed default value of a sensitive parameter, only for a viewer with `canReadSensitive` on both areas. An iteration that is removed because its row is gone, by **Update to latest** or when a case is put back into a run, keeps none of the row's values.
- **Reserving rows.** Leasing a row through the [test data reservation API](../../test-data-reservation.md) returns the row's real values, so a dataset with sensitive columns can only be leased by a caller with `Test Case Restricted Fields` → `canReadSensitive` in the project.
- **Audit log.** Audit entries never hold the values an iteration ran with or a parameter's default value as row changes. The entries written when a result is recorded on an iteration, iterations are skipped, or an iteration's values are changed hold the values with the sensitive ones masked, whoever made the change.
- **API queries.** A query through the API that filters, sorts or groups on stored dataset values, iteration values, parameter default values, or the parameter list kept with a dataset version, a run or a test case version is refused (`SENSITIVE_VALUE_FILTER`) unless the caller may read sensitive values in every project the query can reach.

### What "sensitive" actually means

Marking a parameter sensitive masks its value in the UI and redacts it in exports + issue bodies. It is **not** an encryption-at-rest guarantee, and a determined user with access to the browser's DOM inspector or the underlying database can still read the value. The tradeoff is intentional: cleartext in memory keeps the testing UX simple (editing, copy-paste, comparison) while masking covers the everyday over-the-shoulder and "share my screen in a meeting" cases. Treat the flag as a UX-level signal, not a secrets manager. For real secrets — production credentials, API keys, payment card data — fetch from a secrets store at test execution time rather than embedding them in dataset rows.
