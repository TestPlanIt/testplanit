/**
 * Heights of the rich text editors on the create-issue forms. An editor is as
 * tall as what it holds, between a minimum and a maximum, and scrolls inside
 * once it reaches the maximum.
 */

/** The description: up to what the dialog (90vh) has left beside its other parts. */
export const DESCRIPTION_EDITOR_HEIGHT =
  "max-h-[max(14rem,calc(90vh-24rem))] min-h-40";

/**
 * The description on the Jira form, which has the project and issue type
 * pickers above it and so less of the dialog left.
 */
export const JIRA_DESCRIPTION_EDITOR_HEIGHT =
  "max-h-[max(14rem,calc(90vh-28rem))] min-h-40";

/** Any other field that takes formatted text. */
export const FIELD_EDITOR_HEIGHT = "max-h-80 min-h-32";
