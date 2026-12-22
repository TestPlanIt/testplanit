---
sidebar_label: 'Prompt Configurations'
title: 'Prompt Configurations'
---

# Prompt Configurations

Prompt Configurations allow administrators to customize the AI prompts used across TestPlanIt's LLM-powered features. By defining different prompt configurations, you can fine-tune how AI generates test cases, parses markdown imports, selects test cases, and assists with writing.

## Overview

Each prompt configuration contains prompts for the following AI features:

- **Test Case Generation** — Controls how AI generates test cases from requirements and documents
- **Markdown Test Case Parsing** — Controls how AI maps markdown content to test case fields during import
- **Smart Test Case Selection** — Controls how AI selects relevant test cases when building test runs
- **Editor Writing Assistant** — Controls how AI assists with writing and improving content in rich text editors
- **LLM Connection Test** — A simple prompt used to verify the AI provider connection is working
- **Automation Candidates Report** — Controls how AI ranks manual test cases for automation in the [Automation Candidates report](../projects/reports/automation-candidates)
- **Export Code Generation** — Controls how AI turns test cases into automation scripts in [QuickScript](./llm-quickscript.md)
- **AI Tag Suggestions** — Controls how AI suggests tags in [Auto Tag](./llm-auto-tag.md)
- **Duplicate Detection** — Controls how AI judges whether test cases are duplicates in [Duplicate Detection](./projects/duplicate-detection.md)
- **Generate Test Cases from URL (Requirements)** and **Generate Test Cases from URL (Application Testing)** — Control how AI generates test cases from a crawled page
- **AI Step Derivation** — Controls how AI derives test steps for automated cases in [AI Step Derivation](./llm-step-derivation.md)
- **Impact: Affected Test Selection** — Controls how AI selects the test cases a code change affects in [Impact Analysis](./impact.md)
- **Failure Patterns: Root Cause** — Controls how AI suggests the root cause of a [failure pattern](./failure-patterns.md)
- **Test Case Updates from Issue Changes** — Controls how AI decides what a changed issue means for the test cases linked to it in [Keeping test cases current](./webhooks.md#keeping-test-cases-current)

## Prompt Resolution

When an AI feature is invoked, TestPlanIt resolves which prompt to use in the following order:

1. **Webhook action** — A **Generate Test Cases with AI** or **Update Test Cases with AI** [webhook action](./webhooks.md#issue-tracker-actions) that names its own configuration uses that configuration's prompt
2. **Template** — If the template of the test case has a prompt configuration assigned, that configuration's prompt is used
3. **Project-specific** — If the project has a prompt configuration assigned, that configuration's prompt is used
4. **System default** — If none of the above applies, the system default prompt configuration is used
5. **Hard-coded fallback** — If no database configurations exist, built-in fallback prompts are used as a safety net

The lookup is made for each AI feature separately. A configuration that has no prompt for the feature is skipped, and so is one that is inactive or deleted; the next level is used.

The template level applies where AI creates or updates test cases of a known template: the Generate wizard, generation from the Jira panel, the two webhook actions, and step derivation for imported automated results. Features that work without a template (Markdown import, auto-tagging, the editor assistant and code export) use the project's configuration.

This resolution chain ensures AI features always work, even before any prompt configurations are created.

## Managing Prompt Configurations

### Accessing the Page

Navigate to **Administration** → **Prompt Configs** in the admin menu (under the **AI Tools** section).

### Creating a Configuration

1. Click the **Add Prompt Configuration** button
2. Fill in the configuration details:
   - **Name** — A unique name for this configuration (required)
   - **Description** — Optional description of the configuration's purpose
   - **Is Default** — Whether this should be the system-wide default configuration. When no configuration is currently the default, the switch is locked on and the new configuration becomes the default
   - **Is Active** — Whether this configuration is available for use
3. Configure prompts for each feature using the accordion sections:
   - **LLM Integration** — Optionally assign a specific LLM integration to this prompt (see [Per-Prompt LLM Assignment](#per-prompt-llm-assignment) below)
   - **Model Override** — Optionally override the model used by the selected LLM integration
   - **System Prompt** — Instructions that set the AI's behavior and context (required)
   - **User Prompt** — The template sent with each request, supporting `{{variable}}` placeholders
   - **Temperature** — Controls randomness (0 = deterministic, 2 = most creative). Pre-filled with each feature's own default; 0.7 where a feature has none
   - **Max Output Tokens** — Maximum length of AI responses. Pre-filled with each feature's own default; 2048 where a feature has none. Used by Export Code Generation, AI Tag Suggestions, AI Step Derivation, and the Automation Candidates Report. Test Case Generation, Markdown Test Case Parsing, the Editor Writing Assistant, and Smart Test Case Selection use the AI model's **Default Max Tokens** instead (see [Token Limits](./llm-integrations.md#token-limits))
4. Click **Create** to create the configuration

Default prompts are pre-filled for each feature when creating a new configuration.

### Editing a Configuration

Click the edit icon on any configuration row to modify its settings. All fields can be updated, including individual feature prompts.

### Setting a Default

Use the **Default** toggle in the table to set a configuration as the system default. Only one configuration can be the default at a time. Setting a new default automatically:

- Removes the default flag from the previous default
- Forces the new default to be active

The default configuration cannot be deleted.

### Deleting a Configuration

Click the delete icon to remove a configuration. Deletion is a soft delete — the configuration is marked as deleted but retained in the database. Any projects using a deleted configuration will fall back to the system default, and any templates using it will fall back to the project's configuration.

## Per-Prompt LLM Assignment

Each prompt within a configuration can optionally use a different LLM integration and model, allowing teams to optimize cost, speed, and quality per AI feature. For example, you might assign a fast, low-cost model to connection tests and a powerful model to test case generation — all within the same prompt configuration.

### How to Configure

1. Open the prompt config editor by clicking **Add Prompt Configuration** or the edit icon on an existing configuration
2. Expand any feature accordion (Test Case Generation, Markdown Parsing, etc.)
3. At the top of each accordion, two selectors are available:
   - **LLM Integration** — A dropdown listing all active LLM integrations. Select an integration to assign it to this specific prompt. Choose **Project Default (clear)** to remove the assignment and fall back to the project's default integration.
   - **Model Override** — A dropdown listing models available from the selected integration. This selector is disabled until an integration is chosen. Choose **Integration Default (clear)** to remove the model override and use the integration's default model.
4. Repeat for any other feature accordions you want to customize
5. Click **Save** to persist the configuration

### Behavior Notes

- Clearing the LLM Integration also clears the Model Override, preventing a stale model value from persisting against a different integration
- When no per-prompt integration is assigned, the resolution chain falls back to the next level (see below)
- The prompt configuration table shows an **LLM** column with one of three states:
  - **Project Default** — No prompts in this configuration have a per-prompt assignment
  - **Integration name** — All prompts use the same integration
  - **N LLMs** badge — Prompts use different integrations across features

See [LLM Resolution Chain](../llm-integrations#llm-resolution-chain) for how TestPlanIt determines which LLM is used when multiple levels of configuration exist.

## Project Assignment

Prompt configurations can be assigned to individual projects:

1. Go to **Project Settings** → **AI Models**
2. In the **Prompt Configuration** section, select the desired configuration from the dropdown
3. Choose **Use system default** to inherit the system default, or select a specific configuration

This allows different projects to use different AI behaviors — for example, a security-focused project might use prompts that emphasize security test scenarios.

When one of the project's templates has a prompt configuration of its own, the section names it, because AI work on that template's test cases uses the template's configuration.

## Template Assignment

A prompt configuration can also be assigned to a template, so test cases of that template are generated and updated with their own prompts in every project that uses the template:

1. Go to **Administration** → **Templates & Fields**
2. Add or edit a template
3. In **Prompt Configuration**, select the configuration, or **None (use the project's)**

The Templates table shows each template's configuration in the **Prompt Configuration** column. The Prompt Configurations table lists the templates using each configuration in its **Templates** column.

## Prompt Variables

User prompts can include `{{variable}}` placeholders that are replaced at runtime with actual values. The available variables depend on the feature:

| Feature                                                                                                                   | Common Variables                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Test Case Generation                                                                                                      | `{{EXAMPLE_STRUCTURE}}`, `{{REQUIRED_FIELDS_LIST}}`, `{{OPTIONAL_FIELDS_LIST}}`, `{{EXCLUDED_FIELDS_LIST}}`, `{{QUANTITY_GUIDANCE}}`, `{{STEPS_INSTRUCTION}}`, `{{TAG_INSTRUCTIONS}}`, `{{ISSUE_KEY}}`, `{{ISSUE_TITLE}}`, `{{ISSUE_DESCRIPTION}}`, `{{ISSUE_STATUS}}`, `{{ISSUE_PRIORITY}}`, `{{COMMENTS_SECTION}}`, `{{LINKED_ISSUES_SECTION}}`, `{{USER_NOTES_SECTION}}`, `{{EXISTING_CASES_SECTION}}` |
| Automation Candidates Report                                                                                              | `{{PROJECT_NAME}}`, `{{CASE_COUNT}}`, `{{CASES_JSON}}`                                                                                                                                                                                                                                                                                                                                                                                |
| Export Code Generation                                                                                                    | `{{FRAMEWORK}}`, `{{LANGUAGE}}`, `{{CASE_NAME}}`, `{{CASE_ID}}`, `{{STEPS_TEXT}}`, `{{CODE_CONTEXT}}`                                                                                                                                                                                                                                                                                                                                 |
| AI Step Derivation                                                                                                        | `{{TEST_NAME}}`, `{{CLASS_NAME}}`, `{{FAILURE}}`, `{{SYSTEM_OUT}}`, `{{COMMANDS}}`                                                                                                                                                                                                                                                                                                                                                    |
| Impact: Affected Test Selection                                                                                           | `{{BASE_SHA}}`, `{{HEAD_SHA}}`, `{{USER_NOTES_SECTION}}`, `{{CHANGED_FILE_COUNT}}`, `{{EXCLUDED_FILE_NOTE}}`, `{{DIFF_SUMMARY}}`, `{{PINNED_CASES_NOTE}}`, `{{CANDIDATE_COUNT}}`, `{{BATCH_NOTE}}`, `{{CANDIDATE_CASES}}`                                                                                                                                                                                                             |
| Failure Patterns: Root Cause                                                                                              | `{{CLASSIFICATIONS}}`, `{{EXCEPTION_TYPE}}`, `{{FAILURE_MESSAGE}}`, `{{STACK_TRACE}}`, `{{SYSTEM_ERR}}`, `{{OCCURRENCE_COUNT}}`, `{{CASE_COUNT}}`, `{{RUN_COUNT}}`, `{{FIRST_SEEN}}`, `{{LAST_SEEN}}`, `{{FLAKY_CANDIDATE}}`, `{{AFFECTED_CASES}}`                                                                                                                                                                                    |
| Test Case Updates from Issue Changes                                                                                      | `{{FIELDS}}`, `{{ISSUE}}`, `{{ISSUE_CHANGES}}`, `{{OTHER_ISSUES}}`, `{{CASES}}` |
| Generate from URL (Requirements and Application Testing)                                                                  | The same variables as Test Case Generation; the crawled page stands in for the issue                                                                                                                                                                                                                                                                                                                                                  |
| Markdown Parsing, Smart Test Case Selection, Editor Writing Assistant, Auto Tag, Duplicate Detection, LLM Connection Test | None — the content being worked on is sent as the user message                                                                                                                                                                                                                                                                                                                                                                        |

The editor's **Insert variable** picker lists every variable available for the
feature you are editing — use it rather than typing placeholders by hand.

A Test Case Generation or Generate from URL system prompt that does not place
`{{EXAMPLE_STRUCTURE}}` has the template's output format appended automatically,
so the model is always told which fields to fill and in what shape. Place the
variable yourself when you want to control where that section appears.

### Excluded fields

`{{EXCLUDED_FIELDS_LIST}}` renders the template fields the user deselected in
the generation wizard, as a bulleted list (or `- (none)`). Use it when you want
to control where and how the exclusion appears in your prompt:

```text
Never populate these fields:
{{EXCLUDED_FIELDS_LIST}}
```

If your prompt does not include the variable, an exclusion section is appended
automatically, so deselected fields are honored either way. Values for
deselected fields are discarded regardless of what the model returns.

## Best Practices

- **Start with defaults** — The built-in prompts are well-tested. Create custom configurations only when you need specific behavior.
- **Test before deploying** — After creating a new configuration, assign it to a test project first to verify the AI output quality.
- **Use descriptive names** — Name configurations based on their purpose (e.g., "Security Testing Focus", "API Testing Optimized").
- **Keep one default** — Always maintain a system default configuration as a reliable fallback.
- **Document your changes** — Use the description field to explain what makes each configuration different from the default.
