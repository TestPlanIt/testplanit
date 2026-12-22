---
sidebar_label: 'AI Models'
title: 'AI Models (Project Settings)'
description: Turn AI on or off for a project, and choose its default AI model, prompt configuration, and per-feature LLM overrides
---

# AI Models

The project-level **Settings → AI Models** page chooses how AI features behave for this project: whether **AI features** are on at all, the **default AI model**, the **prompt configuration**, and **per-feature overrides**. The models and prompt sets themselves are created globally by a system administrator under [Administration → AI Models](../../llm-integrations.md); here you select from them for your project.

:::note
Only system administrators and project administrators can open this page.
:::

## How to access

1. Open the project and expand **Settings** in the project menu.
2. Select **AI Models**.

## AI features

The **AI features** switch turns AI on or off for the whole project. While it is off:

- No AI feature runs in the project. This includes features that run in the background, such as failure root causes, case upkeep, and deriving steps on import.
- AI actions are hidden on the project's screens.
- The other settings on this page are disabled. They are kept, and apply again when the switch is turned back on.

New projects start with the switch on.

## Project Default

The **Default AI Model** dropdown chooses the model the project uses:

- **Use System Default** — use the model a system administrator marked as the system default. That model carries a **System Default** badge in the list. If no system default is set, the project has no model until one is.
- A specific model — use that model for this project.

A project that has never had a model chosen shows **Select a model**. Until one is chosen, AI actions are not offered on the project's screens, and features that run in the background use the system default model.

If no models are available, contact your system administrator to configure them.

## Prompt Configuration

The **Prompt Configuration** dropdown selects which prompt set this project uses. Choose **Use System Default** to inherit the system default, or pick a specific configuration.

## Per-Feature LLM Overrides

The overrides table lets you route individual AI features to a specific model — or turn a feature off — for this project. Each row offers:

- **No override** — use the resolved default (the normal behavior).
- **No LLM (disabled)** — turn the feature off for this project.
- A specific model — force this feature to use it.

The **Effective LLM** and **Source** columns show what each feature will actually use and why.

The table lists every AI feature TestPlanIt has, so a feature added in a later release appears here without anything to configure first.

### How the model is resolved

If **AI features** is off, no feature has a model. Otherwise, for any AI feature, TestPlanIt picks the model in this order:

1. **Per-feature override** on this page (highest priority).
2. **Prompt configuration** assignment for that prompt.
3. **Project default** model: the specific model chosen, or the system default.
4. If none apply, the feature has no model and is unavailable.

## Related pages

- [AI Models (Administration)](../../llm-integrations.md) — configure providers, models, and budgets globally.
- [Prompt Configurations](../../prompt-configurations.md) — manage the prompt sets selected here.
