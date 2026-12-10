import { z } from "zod/v4";
import {
  filterPredicateInputSchema,
  MAX_FILTER_PREDICATES,
  MAX_VALUES_PER_PREDICATE,
  type FilterPredicateInput,
} from "~/lib/schemas/repositoryFilterPredicates";
import type {
  WebhookActionTrigger,
  WebhookActionType,
} from "~/zenstack/models";

/** Which webhooks a trigger belongs to. */
export type WebhookActionSource = "tracker" | "repository";

export const TRACKER_TRIGGERS = [
  "ISSUE_EVENT",
  "ISSUE_CREATED",
  "ISSUE_STATUS_ENTERED",
  "ISSUE_CONTENT_CHANGED",
] as const satisfies readonly WebhookActionTrigger[];

export const REPOSITORY_TRIGGERS = [
  "CODE_PULL_REQUEST",
  "CODE_PUSH",
  "CODE_BRANCH_PUSH",
] as const satisfies readonly WebhookActionTrigger[];

/** The events a new repository webhook composes runs for. */
export const DEFAULT_REPOSITORY_TRIGGERS: readonly WebhookActionTrigger[] = [
  "CODE_PULL_REQUEST",
  "CODE_PUSH",
];

export const WEBHOOK_ACTION_TYPES = [
  "IMPORT_ISSUE",
  "CREATE_RUN",
  "DRAFT_CASES",
  "UPDATE_CASES",
] as const satisfies readonly WebhookActionType[];

export function triggersFor(
  source: WebhookActionSource
): readonly WebhookActionTrigger[] {
  return source === "repository" ? REPOSITORY_TRIGGERS : TRACKER_TRIGGERS;
}

/** The actions each trigger can perform. */
export const ACTIONS_BY_TRIGGER: Record<
  WebhookActionTrigger,
  readonly WebhookActionType[]
> = {
  ISSUE_EVENT: ["IMPORT_ISSUE"],
  ISSUE_CREATED: ["IMPORT_ISSUE", "CREATE_RUN", "DRAFT_CASES"],
  ISSUE_STATUS_ENTERED: ["IMPORT_ISSUE", "CREATE_RUN", "DRAFT_CASES"],
  ISSUE_CONTENT_CHANGED: ["UPDATE_CASES"],
  CODE_PULL_REQUEST: ["CREATE_RUN"],
  CODE_PUSH: ["CREATE_RUN"],
  CODE_BRANCH_PUSH: ["CREATE_RUN"],
};

/** The actions this version can perform; a rule can only be saved with one. */
export const AVAILABLE_ACTIONS: readonly WebhookActionType[] = [
  "IMPORT_ISSUE",
  "CREATE_RUN",
  "DRAFT_CASES",
  "UPDATE_CASES",
];

/** The actions a trigger offers that this version can perform. */
export function availableActionsFor(
  trigger: WebhookActionTrigger
): WebhookActionType[] {
  return ACTIONS_BY_TRIGGER[trigger].filter((action) =>
    AVAILABLE_ACTIONS.includes(action)
  );
}

export function isRepositoryTrigger(trigger: WebhookActionTrigger): boolean {
  return (REPOSITORY_TRIGGERS as readonly string[]).includes(trigger);
}

const MAX_FILTER_VALUES = 50;
const filterValues = z
  .array(z.string().trim().min(1).max(255))
  .max(MAX_FILTER_VALUES);

/** Narrows which tracker issues a rule acts on. Empty lists match everything. */
export const webhookActionFilterSchema = z.object({
  statuses: filterValues.optional(),
  issueTypeIds: filterValues.optional(),
  /** Display names for the chosen issue type ids; never matched on. */
  issueTypeNames: z.record(z.string(), z.string().max(255)).optional(),
  labels: filterValues.optional(),
  requirementsOnly: z.boolean().optional(),
});
export type WebhookActionFilter = z.infer<typeof webhookActionFilterSchema>;

export const autoExecuteOptionsSchema = z.object({
  targetId: z.number().int().positive(),
  ref: z.string().trim().max(255).optional(),
  inputs: z.record(z.string(), z.string()).optional(),
});
export type AutoExecuteOptions = z.infer<typeof autoExecuteOptionsSchema>;

/**
 * The repository's filter predicates, in the shape the FilterBar and saved
 * views store them. Checked structurally here; which dimensions exist is the
 * project's business, so the save path validates against its registry and
 * the run path reads leniently, as a saved view is.
 */
export const caseFilterSchema = z
  .array(
    filterPredicateInputSchema.extend({
      values: z
        .array(z.union([z.string(), z.number()]))
        .max(MAX_VALUES_PER_PREDICATE),
    })
  )
  .max(MAX_FILTER_PREDICATES);
export type CaseFilter = FilterPredicateInput[];

export const createRunOptionsSchema = z.object({
  /** Repository rules: take every suggested case scoring at least this. */
  minScore: z.number().int().min(0).max(100).optional(),
  /** Tracker rules: also take the cases linked to the issue's child issues. */
  includeChildIssues: z.boolean().optional(),
  /** Only the selected cases matching every one of these go in the run. */
  caseFilter: caseFilterSchema.optional(),
  autoExecute: autoExecuteOptionsSchema.optional(),
});
export type CreateRunOptions = z.infer<typeof createRunOptionsSchema>;

/** How many cases to draft, in the Generate wizard's terms. */
export const DRAFT_QUANTITIES = [
  "just_one",
  "couple",
  "few",
  "several",
  "many",
  "all",
] as const;
export type DraftQuantity = (typeof DRAFT_QUANTITIES)[number];

export const draftCasesOptionsSchema = z.object({
  templateId: z.number().int().positive().optional(),
  /** The case workflow state the drafts start in; the project's default when unset. */
  stateId: z.number().int().positive().optional(),
  quantity: z.enum(DRAFT_QUANTITIES).optional(),
  autoGenerateTags: z.boolean().optional(),
  /**
   * The prompt configuration this rule generates with. Unset: the template's,
   * then the project's.
   */
  promptConfigId: z.string().min(1).max(64).optional(),
  notifyUserIds: z.array(z.string().min(1)).max(100).optional(),
  notifyGroupIds: z.array(z.number().int().positive()).max(100).optional(),
});
export type DraftCasesOptions = z.infer<typeof draftCasesOptionsSchema>;

/** Which of an issue's linked cases an Update test cases rule looks at. */
export const UPDATE_CASES_SCOPES = ["all_linked", "ai_drafted"] as const;
export type UpdateCasesScope = (typeof UPDATE_CASES_SCOPES)[number];

export const updateCasesOptionsSchema = z.object({
  /** Every linked case when unset. */
  scope: z.enum(UPDATE_CASES_SCOPES).optional(),
  /** The state for cases the update adds; the AI-draft state when unset. */
  stateId: z.number().int().positive().optional(),
  autoGenerateTags: z.boolean().optional(),
  /**
   * The prompt configuration this rule checks cases with, whatever their
   * template. Unset: each template's, then the project's.
   */
  promptConfigId: z.string().min(1).max(64).optional(),
  notifyUserIds: z.array(z.string().min(1)).max(100).optional(),
  notifyGroupIds: z.array(z.number().int().positive()).max(100).optional(),
});
export type UpdateCasesOptions = z.infer<typeof updateCasesOptionsSchema>;

export const importIssueOptionsSchema = z.object({});

export const OPTIONS_SCHEMAS = {
  IMPORT_ISSUE: importIssueOptionsSchema,
  CREATE_RUN: createRunOptionsSchema,
  DRAFT_CASES: draftCasesOptionsSchema,
  UPDATE_CASES: updateCasesOptionsSchema,
} as const satisfies Record<WebhookActionType, z.ZodType>;

export interface WebhookActionInput {
  trigger: WebhookActionTrigger;
  action: WebhookActionType;
  filter?: unknown;
  options?: unknown;
}

export type WebhookActionValidationError =
  | "trigger_not_allowed"
  | "action_not_allowed"
  | "invalid_filter"
  | "invalid_options";

/**
 * Check a rule against the webhook it belongs to and return its filter and
 * options in stored form. Repository rules carry no filter; tracker rules
 * carry no minimum score.
 */
export function parseWebhookAction(
  source: WebhookActionSource,
  input: WebhookActionInput
):
  | {
      ok: true;
      filter: WebhookActionFilter;
      options: Record<string, unknown>;
    }
  | { ok: false; error: WebhookActionValidationError } {
  if (!triggersFor(source).includes(input.trigger)) {
    return { ok: false, error: "trigger_not_allowed" };
  }
  if (!ACTIONS_BY_TRIGGER[input.trigger].includes(input.action)) {
    return { ok: false, error: "action_not_allowed" };
  }
  let filter: WebhookActionFilter = {};
  if (source === "tracker") {
    const parsed = webhookActionFilterSchema.safeParse(input.filter ?? {});
    if (!parsed.success) return { ok: false, error: "invalid_filter" };
    filter = compactFilter(parsed.data);
  }
  const parsed = OPTIONS_SCHEMAS[input.action].safeParse(input.options ?? {});
  if (!parsed.success) return { ok: false, error: "invalid_options" };
  const options: Record<string, unknown> = { ...parsed.data };
  if (input.action === "CREATE_RUN") {
    if (source === "repository") delete options.includeChildIssues;
    else delete options.minScore;
    const autoExecute = options.autoExecute as AutoExecuteOptions | undefined;
    if (autoExecute && !autoExecute.ref) delete autoExecute.ref;
    if (Array.isArray(options.caseFilter) && options.caseFilter.length === 0) {
      delete options.caseFilter;
    }
  }
  return { ok: true, filter, options };
}

function compactFilter(filter: WebhookActionFilter): WebhookActionFilter {
  const out: WebhookActionFilter = {};
  for (const key of ["statuses", "issueTypeIds", "labels"] as const) {
    const values = [...new Set(filter[key] ?? [])];
    if (values.length > 0) out[key] = values;
  }
  if (out.issueTypeIds && filter.issueTypeNames) {
    const names: Record<string, string> = {};
    for (const id of out.issueTypeIds) {
      if (filter.issueTypeNames[id]) names[id] = filter.issueTypeNames[id];
    }
    if (Object.keys(names).length > 0) out.issueTypeNames = names;
  }
  if (filter.requirementsOnly) out.requirementsOnly = true;
  return out;
}

/** Stored options read back leniently: an unparseable row acts with none. */
export function readCreateRunOptions(raw: unknown): CreateRunOptions {
  const parsed = createRunOptionsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : {};
}

export function readDraftCasesOptions(raw: unknown): DraftCasesOptions {
  const parsed = draftCasesOptionsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : {};
}

export function readUpdateCasesOptions(raw: unknown): UpdateCasesOptions {
  const parsed = updateCasesOptionsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : {};
}

export function readWebhookActionFilter(raw: unknown): WebhookActionFilter {
  const parsed = webhookActionFilterSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : {};
}
