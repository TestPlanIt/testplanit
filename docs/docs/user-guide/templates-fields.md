---
sidebar_position: 4 # Adjust position as needed
title: Templates & Fields
---

# Templates & Fields

This section explains how to manage Templates, Case Fields, and Result Fields within TestPlanIt. These elements allow you to customize the data captured for your test cases and test results across different projects.

- **Templates:** Define collections of Case Fields and Result Fields. Templates can be assigned to specific projects, or a single default template can apply to all projects.
- **Case Fields:** Custom fields that appear on the Test Case form (e.g., "Priority", "Component", "Preconditions").
- **Result Fields:** Custom fields that appear when recording a Test Result (e.g., "Actual Outcome", "Environment", "Build Number").

To access this page, enter the Administration area and select **Templates & Fields** from the left-hand navigation menu. The page displays three main tables: Templates, Case Fields, and Result Fields.

## Templates

Templates group together specific Case Fields and Result Fields to define the structure for test cases and results within assigned projects.

### Viewing Templates

The Templates table lists all defined templates with columns for:

- **Name:** The name of the template.
- **Case Fields:** A count or list of included Case Fields.
- **Result Fields:** A count or list of included Result Fields.
- **Projects:** A count or list of projects this template is assigned to (or "Default" if it's the default template).
- **Prompt Configuration:** The [prompt configuration](prompt-configurations.md#template-assignment) AI uses for test cases of this template, when the template has its own.
- **Enabled:** A switch indicating if the template is active. Turning it off for a template that projects use as their [default template](projects/settings/advanced.md#default-template) first lists those projects and asks you to confirm.
- **Default:** A switch indicating if this is the default template for all projects that don't have a specific template assigned. A project can preselect a different template for its new cases and sessions under **Settings → Advanced → [Default template](projects/settings/advanced.md#default-template)**.
- **Actions:** Buttons to edit or delete the template. (Note: The default template cannot be deleted).

### Adding a New Template

1. Click the "Add Template" button.
2. Enter a unique **Name** for the template.
3. Use the **Enabled** switch to activate the template.
4. Use the **Default** switch if this should be the default template. (Setting a new default will unset the previous one and apply this template to all projects). When no template is currently the default, the switch is locked on and the new template becomes the default.
5. Optionally choose a **Prompt Configuration**. AI then generates and updates test cases of this template with that [prompt configuration](prompt-configurations.md#template-assignment), ahead of the project's. Leave it on **None (use the project's)** otherwise.
6. **Select Case Fields:** Choose available Case Fields from the dropdown and add them to the selected list. You can reorder the selected fields using drag-and-drop. The sparkles toggle on each selected field controls whether it starts selected in the Generate Test Cases wizard — turn it off for fields the AI cannot meaningfully fill in (internal IDs, tester notes, etc.). Users can still select or deselect any non-required field in the wizard. When the system has an active Jira integration, a Jira toggle also appears on each selected field: turn it on to show that field's value with the case in the TestPlanIt Jira issue panel (off by default, so no field data is exposed to Jira unless opted in).
7. **Select Result Fields:** Similarly, choose and order the Result Fields for this template.
8. **Assign Projects:** Use the multi-select dropdown to assign this template to specific projects. If this template is marked as **Default**, it will automatically apply to all projects, and this selection might be disabled or ignored.
9. Click "Submit".

### Editing an Existing Template

1. Click the **Edit** button for the desired template.
2. Modify the **Name**, **Enabled** status, **Default** status, **Prompt Configuration**, assigned **Case Fields**, **Result Fields**, and **Project assignments** as needed. If disabling the template or removing a project from it would take it away from a project that uses it as its [default template](projects/settings/advanced.md#default-template), a warning lists those projects.
3. Click "Submit".

### Deleting a Template

1. Click the **Delete** button for the desired template. (Note: Default templates cannot be deleted).
2. Confirm the deletion in the dialog box. This marks the template as deleted and removes its associations. The dialog lists any projects that use the template as their [default template](projects/settings/advanced.md#default-template).

Projects whose default template is disabled, deleted, or unassigned fall back to the system default template for new test cases and sessions, and their **Settings → Advanced** page shows a warning until a project admin chooses another default or the template is restored.

## Case Fields

Case Fields define the custom data points you want to capture for each Test Case.

### Viewing Case Fields

The Case Fields table lists all defined fields with columns for:

- **Display Name:** The user-friendly label shown on forms.
- **System Name:** The internal identifier (unique, no spaces/special characters).
- **Field Type:** The type of data the field holds (e.g., Text String, Dropdown, Checkbox).
- **Templates:** A count or list of templates using this field.
- **Enabled:** A switch indicating if the field is active and available for use.
- **Required:** A switch indicating if the field must be filled out.
- **Restricted:** A switch indicating if the field is restricted – when enabled, only users with restricted field access may change the value when entering test case results.
- **Actions:** Buttons to edit or delete the field.

### Adding a New Case Field

1. Click the "Add Case Field" button.
2. Fill in the details:

    - **Display Name:** User-friendly label (required).
    - **System Name:** Internal ID, auto-generated from Display Name but can be edited (required, unique, specific format).
    - **Hint:** (Optional) Help text displayed to the user.
    - **AI Generation Guidance:** (Optional) Instructions for the AI when it [generates test cases](./llm-test-generation.md#field-guidance), up to 500 characters. Say what the field means, which end of a scale is highest, and how to choose a value. Testers never see this text. Only system administrators can set it.
    - **Enabled / Required / Restricted:** Toggle switches for these settings:
      - **Enabled:** If checked, the field is active and will appear on forms where its template is used. If unchecked, the field is hidden but retains its configuration.
      - **Required:** If checked, users must provide a value for this field when filling out the corresponding form (Test Case or Test Result).
      - **Restricted:** If checked, only users with specific administrative permissions can set this field's value.
    - **Field Type:** Select the data type from the dropdown (required). Available types include:

      - Checkbox
      - Date
      - Dropdown
      - Integer
      - Link
      - Multi-Select
      - Number
      - Steps (Include individual Steps / Expected Results for Case Fields only)
      - Text Long (Multi-line text)
      - Text String (Single-line text)

      This choice determines which additional options appear below.

3. **Configure Type-Specific Options:** Based on the selected Field Type, configure options like:
    - **Checkbox:** Default Value (checked/unchecked).
    - **Dropdown / Multi-Select:** Add options (Name, Icon, Color), drag to reorder, set a default option (for Dropdown), enable/disable individual options.
    - **Number / Integer:** Minimum Value, Maximum Value.
    - **Text String / Text Long / Link:** Default Value. For Text Long, also Initial Height.
4. Click "Submit".

### Editing an Existing Case Field

1. Click the **Edit** button for the desired field.
2. Modify the **Display Name**, **Hint**, **AI Generation Guidance**, **Enabled/Required/Restricted** status, and **Type-Specific Options** as needed. (Note: System Name and Field Type cannot be changed after creation).
3. Click "Submit".

### Deleting a Case Field

1. Click the **Delete** button for the desired field.
2. Confirm the deletion. This marks the field as deleted and removes it from any templates.

## Result Fields

Result Fields define the custom data points you want to capture when recording the outcome of a Test Case run. They use the same available Field Types and configuration options as Case Fields except Steps are only available as a Case Field. The management process (Viewing, Adding, Editing, Deleting) is identical, using the "Add Result Field", "Edit", and "Delete" buttons within the Result Fields table.

### Required Result Fields

When a Result Field is marked **Required**, a value must be supplied before a result can be recorded for any case whose template includes that field. This is enforced when the result is saved — through the application, the API, or connected agents — so a result cannot be recorded without it.

Because the **Pass & Next** shortcut and per-iteration quick-status buttons don't capture custom fields on their own, clicking one for a case that has a required Result Field opens the full **Add Result** dialog (pre-set to the chosen status) so the required field can be filled in before the result is saved. See [Test Case Execution](./projects/test-case-execution.md) for details.
