/**
 * Shared types and functions used by both the sync and streaming
 * test-case-generation endpoints.
 */

import type { DbClient } from "~/lib/zenstack";
import { z } from "zod/v4";
import { FIELD_GUIDANCE_MAX_LENGTH } from "~/lib/llm/constants";
import type {
  IssueAdapter,
  IssueComment,
  LinkedIssueRef,
} from "~/lib/integrations/adapters/IssueAdapter";
import { parameterCreateSchema } from "~/lib/schemas/parameterSchema";
import { normalizeGeneratedSteps } from "~/utils/generatedSteps";

// Hard cap on starter dataset rows emitted by the LLM (DoS guard).
// Rows beyond this index are truncated with a `dataset_capped` warning.
const STARTER_DATASET_ROW_CAP = 50;

// Names the LLM is never allowed to propose as a parameter name (JS
// prototype-pollution defense in depth on top of the snake_case regex).
const RESERVED_PARAMETER_NAMES = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

// LLM-side superset of parameterCreateSchema (testCaseId is injected at save
// time, not by the LLM). Mirrors the Phase 1 canonical export from
// ~/lib/schemas/parameterSchema verbatim for SELECT-XOR semantics and the
// exact field name `allowedValuesJson`. Keep in sync with that file —
// the type-only assertion below catches drift at compile time.
const llmParameterSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .regex(/^[a-z][a-z0-9_]*$/, {
        message: "name must be snake_case lowercase (a-z, 0-9, _)",
      })
      .refine((v) => !RESERVED_PARAMETER_NAMES.has(v), {
        message: "reserved name",
      }),
    type: z.enum(["STRING", "INTEGER", "BOOLEAN", "SELECT"]),
    sensitive: z.boolean().default(false),
    allowedValuesJson: z.array(z.string()).optional(),
  })
  .superRefine((val, ctx) => {
    const isSelect = val.type === "SELECT";
    const hasInline =
      val.allowedValuesJson != null && val.allowedValuesJson.length > 0;
    if (isSelect && !hasInline) {
      ctx.addIssue({
        code: "custom",
        message:
          "SELECT parameters require a non-empty allowedValuesJson array",
        path: ["allowedValuesJson"],
      });
    }
    if (!isSelect && val.allowedValuesJson != null) {
      ctx.addIssue({
        code: "custom",
        message: "Non-SELECT parameters must not specify allowedValuesJson",
        path: ["allowedValuesJson"],
      });
    }
  });

// Type-only assertion: LLM-side shape must structurally subset the Phase 1
// canonical type (sans testCaseId, which is injected at save time). This is
// load-bearing — if parameterCreateSchema is renamed or its fields change,
// this assertion breaks the build and forces a deliberate sync here.
type _PhaseOneShape = Omit<z.infer<typeof parameterCreateSchema>, "testCaseId">;
type _LlmShape = z.infer<typeof llmParameterSchema>;
// Field-by-field structural check: every LLM-side field must be assignable
// to the same field on the Phase 1 schema (modulo nullish ⇄ optional).
type _AssertNameCompatible = _LlmShape["name"] extends _PhaseOneShape["name"]
  ? true
  : never;
type _AssertTypeCompatible = _LlmShape["type"] extends _PhaseOneShape["type"]
  ? true
  : never;
type _AssertSensitiveCompatible =
  _LlmShape["sensitive"] extends _PhaseOneShape["sensitive"] ? true : never;
// Force evaluation so unused-type lints don't strip the assertions away.
const _llmShapeAssertion: _AssertNameCompatible &
  _AssertTypeCompatible &
  _AssertSensitiveCompatible = true;
void _llmShapeAssertion;

const llmStarterDatasetRowSchema = z.object({
  label: z.string().optional(),
  values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});

export interface ParseWarning {
  caseIndex: number;
  message: string;
}

export interface LlmParameter {
  name: string;
  type: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
  sensitive: boolean;
  allowedValuesJson?: string[];
}

export interface LlmStarterDatasetRow {
  label?: string;
  values: Record<string, string | number | boolean>;
}

export interface IssueData {
  key: string;
  title: string;
  description?: string;
  status: string;
  priority?: string;
  comments?: IssueComment[];
}

export interface TemplateData {
  id: number;
  name: string;
  fields: Array<{
    id: number;
    name: string;
    type: string;
    required: boolean;
    options?: string[];
    /**
     * What an administrator wrote about this field for the model. Set on the
     * server by `withFieldGuidance`; a value sent by a client is discarded.
     */
    guidance?: string;
    /**
     * The option an administrator marked as the field's default. Set on the
     * server by `withFieldGuidance`, and only when it is one of `options`; a
     * value sent by a client is discarded.
     */
    defaultOption?: string;
  }>;
  /**
   * Display names of fields the caller left out of `fields`, named in the
   * prompt as forbidden keys. Advisory — `stripUnknownFieldValues` is the
   * enforcement.
   */
  excludedFields?: string[];
}

export interface GenerationContext {
  userNotes?: string;
  existingTestCases?: Array<{
    name: string;
    template: string;
    description?: string;
    steps?: Array<{
      step: string;
      expectedResult: string;
    }>;
    /** Option names the case holds in the template's option fields. */
    fieldValues?: Record<string, string | string[]>;
    source?: ExistingCaseSource;
  }>;
  folderContext: number;
  linkedIssues?: LinkedIssueContext[];
}

/**
 * One linked issue's title + body + comments, suitable for slotting into
 * the LLM prompt's RELATED LINKED ISSUES section.
 */
export interface LinkedIssueContext {
  ref: LinkedIssueRef;
  title: string;
  body?: string;
  comments: IssueComment[];
}

export interface GeneratedTestCase {
  id: string;
  name: string;
  /** @deprecated Use fieldValues instead */
  description?: string;
  /** @deprecated Steps now live inside fieldValues */
  steps?: Array<{
    step: string;
    expectedResult: string;
  }>;
  fieldValues: Record<string, any>;
  /** @deprecated Priority now lives inside fieldValues */
  priority?: string;
  /** @deprecated No longer produced by LLM */
  automated?: boolean;
  tags?: string[];
  /**
   * INT-06: optional parameter schema proposed by the LLM. Present only when
   * the route was called with includeParameters=true. Validated via the
   * LLM-side superset of parameterCreateSchema; SELECT entries always carry
   * an inline `allowedValuesJson` (the LLM has no knowledge of existing
   * project DataSets, so it never proposes a `lookupDataSetId`).
   */
  parameters?: LlmParameter[];
  /**
   * INT-06: optional starter dataset rows proposed by the LLM. Row count is
   * LLM-decided (D-11). Hard cap at STARTER_DATASET_ROW_CAP — excess rows are
   * truncated with a `dataset_capped` warning.
   */
  starterDataset?: LlmStarterDatasetRow[];
}

// ---------------------------------------------------------------------------
// Server-side context: fetch test cases from folder hierarchy
// ---------------------------------------------------------------------------

/**
 * Where a context case came from. `linked` and `hierarchy` cases sit next to
 * the generated ones and are rendered as coverage not to duplicate; `related`
 * cases were matched by content from elsewhere in the project and are
 * rendered as examples of the project's style.
 */
export type ExistingCaseSource = "linked" | "hierarchy" | "related";

/** A single existing test case as context for the LLM prompt. */
export interface ExistingTestCaseContext {
  name: string;
  template: string;
  description?: string;
  steps?: Array<{ step: string; expectedResult: string }>;
  /** Option names the case holds in the template's option fields. */
  fieldValues?: Record<string, string | string[]>;
  source?: ExistingCaseSource;
}

/**
 * A Dropdown or Multi-Select field of the template being generated for.
 * Example cases show their values in these fields, so the model sees how the
 * project sets them and not only how it writes steps.
 */
export interface OptionFieldRef {
  id: number;
  name: string;
  options: string[];
}

export function optionFieldsOf(template: TemplateData): OptionFieldRef[] {
  if (!Array.isArray(template?.fields)) return [];
  return template.fields
    .filter(
      (field) =>
        Number.isInteger(field.id) &&
        Array.isArray(field.options) &&
        field.options.length > 0 &&
        ["dropdown", "multi-select"].includes(field.type.toLowerCase())
    )
    .map((field) => ({
      id: field.id,
      name: field.name,
      options: field.options!,
    }));
}

/** The option ids a stored Dropdown (a number) or Multi-Select (an array) value holds. */
function storedOptionIds(value: unknown): number[] {
  return [value].flat().filter((id): id is number => Number.isInteger(id));
}

/**
 * Names of every option the rows hold in `optionFields`, by option id: one
 * query for the whole batch of rows.
 */
async function loadOptionNames(
  db: DbClient,
  rows: Array<Record<string, any>>,
  optionFields: OptionFieldRef[] | undefined
): Promise<Map<number, string>> {
  if (!optionFields || optionFields.length === 0) return new Map();
  const fieldIds = new Set(optionFields.map((field) => field.id));
  const optionIds = new Set<number>();
  for (const row of rows) {
    for (const cfv of row.caseFieldValues ?? []) {
      if (!fieldIds.has(cfv.fieldId)) continue;
      for (const id of storedOptionIds(cfv.value)) optionIds.add(id);
    }
  }
  if (optionIds.size === 0) return new Map();
  const options: Array<{ id: number; name: string }> =
    await db.fieldOptions.findMany({
      where: { id: { in: [...optionIds] } },
      select: { id: true, name: true },
    });
  return new Map(options.map((option) => [option.id, option.name]));
}

/** Extract plain text from a TipTap JSON or string value. */
function extractPlainText(value: any): string {
  if (!value) return "";
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed?.type === "doc" && parsed?.content) {
        return extractPlainText(parsed);
      }
    } catch {
      return value;
    }
    return value;
  }
  if (typeof value === "object" && value?.content) {
    return value.content
      .map((node: any) => {
        if (node.type === "text") return node.text || "";
        if (node.content) return extractPlainText(node);
        return "";
      })
      .join(" ")
      .trim();
  }
  return "";
}

/**
 * Map a raw DB case row to the lightweight context shape. With
 * `optionFields`, the case's values in those fields are kept as option names;
 * a value that is no longer one of the field's options is left out, so an
 * example never shows a value the model cannot choose.
 */
function toCaseContext(
  row: any,
  optionFields?: OptionFieldRef[],
  optionNames?: Map<number, string>
): ExistingTestCaseContext {
  const textField = row.caseFieldValues?.find((cfv: any) => {
    const t = cfv.field?.type?.type?.toLowerCase();
    return (t === "text long" || t === "text string") && cfv.value;
  });

  const fieldValues: Record<string, string | string[]> = {};
  for (const field of optionFields ?? []) {
    const stored = row.caseFieldValues?.find(
      (cfv: any) => cfv.fieldId === field.id
    )?.value;
    const names = storedOptionIds(stored)
      .map((id) => optionNames?.get(id))
      .filter((name): name is string => !!name && field.options.includes(name));
    if (names.length === 0) continue;
    fieldValues[field.name] = Array.isArray(stored) ? names : names[0];
  }

  return {
    name: row.name,
    template: row.template?.templateName ?? "",
    description: textField?.value
      ? extractPlainText(textField.value).substring(0, 200)
      : undefined,
    steps:
      row.steps && row.steps.length > 0
        ? row.steps.map((s: any) => ({
            step: extractPlainText(s.step),
            expectedResult: extractPlainText(s.expectedResult),
          }))
        : undefined,
    ...(Object.keys(fieldValues).length > 0 ? { fieldValues } : {}),
  };
}

/** Lightweight context shape used by the outline path (names only). */
function toNameOnlyCaseContext(row: any): ExistingTestCaseContext {
  return {
    name: row.name,
    template: row.template?.templateName ?? "",
  };
}

/** Rough token estimate for a single context case. */
function estimateCaseTokens(c: ExistingTestCaseContext): number {
  let chars =
    c.name.length + (c.template?.length ?? 0) + (c.description?.length ?? 0);
  if (c.steps) {
    for (const s of c.steps) {
      chars += s.step.length + s.expectedResult.length;
    }
  }
  for (const [name, value] of Object.entries(c.fieldValues ?? {})) {
    chars += name.length + [value].flat().join(", ").length + 4;
  }
  return Math.ceil(chars / 4);
}

/** Token estimate for a name-only context entry. */
function estimateNameOnlyTokens(c: ExistingTestCaseContext): number {
  // Mirror what the outline prompt actually renders: "N. <name>\n" — so
  // budget by the name length plus a few overhead chars per line.
  return Math.ceil((c.name.length + 6) / 4);
}

export type HierarchyContextMode = "full" | "names";

/** Shared `select` shape for the existing-case context queries. */
function buildCaseSelect(namesOnly: boolean): Record<string, any> {
  const caseSelect: Record<string, any> = {
    id: true,
    name: true,
    template: { select: { templateName: true } },
  };
  if (!namesOnly) {
    caseSelect.caseFieldValues = {
      select: {
        value: true,
        fieldId: true,
        field: {
          select: { displayName: true, type: { select: { type: true } } },
        },
      },
    };
    caseSelect.steps = {
      select: { step: true, expectedResult: true, order: true },
      orderBy: { order: "asc" as const },
    };
  }
  return caseSelect;
}

/** Identifies the Issue whose linked cases to use as context. */
export interface IssueCaseLinkRef {
  /** Internal `Issue.id` — exact, preferred when the caller knows it. */
  issueId?: number | null;
  issueKey?: string | null;
  externalId?: string | null;
  integrationId?: number | null;
}

/** Null when the ref carries no usable identity. */
function buildIssueMatchWhere(
  ref: IssueCaseLinkRef
): Record<string, any> | null {
  if (ref.issueId != null) return { id: ref.issueId };

  const or: Record<string, any>[] = [];
  if (ref.externalId) or.push({ externalId: ref.externalId });
  if (ref.issueKey) {
    // A synced issue carries the key in `externalKey`; a manual one carries it
    // in `name`. Match both — the caller doesn't know which it has.
    or.push({ externalKey: ref.issueKey }, { name: ref.issueKey });
  }
  if (or.length === 0) return null;

  return {
    OR: or,
    ...(ref.integrationId != null ? { integrationId: ref.integrationId } : {}),
  };
}

/**
 * Fetch the test cases already linked to `ref`'s issue as generation context.
 * The folder hierarchy comes up empty when generation starts without a folder
 * (the Jira panel and the milestone issue list both pass folderId 0), where
 * these are the only existing cases available — and the ones not to duplicate.
 *
 * Returned case ids let the caller skip them in the hierarchy pass. `db` must
 * be the *raw* client — the caller has already verified project access.
 */
export async function fetchIssueLinkedCasesContext(
  db: DbClient,
  projectId: number,
  ref: IssueCaseLinkRef,
  tokenBudget: number,
  mode: HierarchyContextMode = "full",
  optionFields?: OptionFieldRef[]
): Promise<{
  cases: ExistingTestCaseContext[];
  caseIds: Set<number>;
  tokensUsed: number;
}> {
  const empty = { cases: [], caseIds: new Set<number>(), tokensUsed: 0 };
  if (tokenBudget <= 0) return empty;

  const issueWhere = buildIssueMatchWhere(ref);
  if (!issueWhere) return empty;

  const namesOnly = mode === "names";
  const rows = await db.repositoryCases.findMany({
    where: {
      projectId,
      isDeleted: false,
      isArchived: false,
      caseIssues: { some: { issue: issueWhere } },
    },
    select: buildCaseSelect(namesOnly),
    orderBy: { order: "asc" },
    take: 100, // generous upper bound; the token budget trims
  });
  const optionNames = namesOnly
    ? undefined
    : await loadOptionNames(db, rows, optionFields);

  const cases: ExistingTestCaseContext[] = [];
  const caseIds = new Set<number>();
  let tokensUsed = 0;

  for (const row of rows) {
    const ctx = namesOnly
      ? toNameOnlyCaseContext(row)
      : toCaseContext(row, optionFields, optionNames);
    ctx.source = "linked";
    const tokens = namesOnly
      ? estimateNameOnlyTokens(ctx)
      : estimateCaseTokens(ctx);
    if (tokensUsed + tokens > tokenBudget) break;
    cases.push(ctx);
    caseIds.add(row.id);
    tokensUsed += tokens;
  }

  return { cases, caseIds, tokensUsed };
}

/** What the generation is about, for the content-matched related-case tier. */
export interface RelatedCasesSource {
  title: string;
  description?: string;
  notes?: string;
  templateId?: number;
  tenantId?: string;
  /**
   * Ranks the project's cases by relevance — `makeRelatedCaseFinder` in
   * ./related-cases. Injected because this module is also loaded by the
   * wizard in the browser and must not import the search client itself.
   */
  find: RelatedCaseFinder;
}

/** The finder's input: who is generating what, and which cases to skip. */
export interface RelatedCasesQuery {
  projectId: number;
  /** Issue title, document title, or page title. */
  title: string;
  description?: string;
  /** The user's extra guidance — usually names the feature under test. */
  notes?: string;
  /** Cases on this template are ranked ahead of otherwise equal matches. */
  templateId?: number;
  excludeCaseIds?: Set<number>;
  tenantId?: string;
  limit?: number;
}

/** Ranked case ids, best match first. */
export type RelatedCaseFinder = (query: RelatedCasesQuery) => Promise<number[]>;

/** How many related cases to hydrate before the token budget trims. */
const RELATED_CASES_LIMIT: Record<HierarchyContextMode, number> = {
  full: 8,
  names: 20,
};

/**
 * Cases from anywhere in the project that read like the issue, in the order
 * the finder ranked them (see ./related-cases for what that means with and
 * without Elasticsearch), hydrated from the database within the budget.
 */
export async function fetchRelatedCasesContext(
  db: DbClient,
  projectId: number,
  related: RelatedCasesSource,
  tokenBudget: number,
  mode: HierarchyContextMode = "full",
  excludeCaseIds?: Set<number>,
  maxCases?: number,
  optionFields?: OptionFieldRef[]
): Promise<ExistingTestCaseContext[]> {
  if (tokenBudget <= 0 || maxCases === 0) return [];

  const limit = Math.min(
    RELATED_CASES_LIMIT[mode],
    maxCases ?? Number.POSITIVE_INFINITY
  );
  const query: RelatedCasesQuery = {
    projectId,
    title: related.title,
    description: related.description,
    notes: related.notes,
    templateId: related.templateId,
    tenantId: related.tenantId,
    excludeCaseIds,
    limit,
  };

  const ids = await related.find(query);
  if (ids.length === 0) return [];

  const namesOnly = mode === "names";
  const rows: Array<Record<string, any>> = await db.repositoryCases.findMany({
    where: {
      id: { in: ids },
      projectId,
      isDeleted: false,
      isArchived: false,
    },
    select: buildCaseSelect(namesOnly),
  });
  const rank = new Map(ids.map((id, i) => [id, i]));
  rows.sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
  const optionNames = namesOnly
    ? undefined
    : await loadOptionNames(db, rows, optionFields);

  const results: ExistingTestCaseContext[] = [];
  let tokensUsed = 0;
  for (const row of rows) {
    if (results.length >= limit) break;
    const ctx = namesOnly
      ? toNameOnlyCaseContext(row)
      : toCaseContext(row, optionFields, optionNames);
    ctx.source = "related";
    const tokens = namesOnly
      ? estimateNameOnlyTokens(ctx)
      : estimateCaseTokens(ctx);
    if (tokensUsed + tokens > tokenBudget) break;
    results.push(ctx);
    tokensUsed += tokens;
  }
  return results;
}

/**
 * Existing-case context in three tiers sharing one token budget: cases linked
 * to the issue, then the folder hierarchy, then — when the caller describes
 * what is being generated — cases from elsewhere in the project matched by
 * content. The first two render as coverage not to duplicate, the third as
 * style examples. A case is emitted at most once across the tiers.
 *
 * `maxCases` caps the total; the expand phase uses it to pull a few full
 * exemplars without paying for the whole folder.
 */
export async function fetchExistingCasesContext(
  db: DbClient,
  projectId: number,
  source: {
    folderId?: number | null;
    issueRef?: IssueCaseLinkRef | null;
    related?: RelatedCasesSource | null;
  },
  tokenBudget: number,
  mode: HierarchyContextMode = "full",
  options?: {
    maxCases?: number;
    /** The template's option fields, whose values full examples show. */
    optionFields?: OptionFieldRef[];
  }
): Promise<ExistingTestCaseContext[]> {
  if (tokenBudget <= 0) return [];
  const maxCases = options?.maxCases ?? Number.POSITIVE_INFINITY;
  const optionFields = options?.optionFields;

  const linked = source.issueRef
    ? await fetchIssueLinkedCasesContext(
        db,
        projectId,
        source.issueRef,
        tokenBudget,
        mode,
        optionFields
      )
    : { cases: [], caseIds: new Set<number>(), tokensUsed: 0 };
  const results = linked.cases.slice(0, maxCases);
  const seenIds = new Set(linked.caseIds);
  let tokensUsed = linked.tokensUsed;

  if (typeof source.folderId === "number" && tokensUsed < tokenBudget) {
    const hierarchy = await fetchHierarchyContextDetailed(
      db,
      projectId,
      source.folderId,
      tokenBudget - tokensUsed,
      mode,
      seenIds,
      optionFields
    );
    for (const c of hierarchy.cases) {
      if (results.length >= maxCases) break;
      results.push(c);
    }
    for (const id of hierarchy.caseIds) seenIds.add(id);
    tokensUsed += hierarchy.tokensUsed;
  }

  if (source.related && tokensUsed < tokenBudget && results.length < maxCases) {
    const related = await fetchRelatedCasesContext(
      db,
      projectId,
      source.related,
      tokenBudget - tokensUsed,
      mode,
      seenIds,
      Number.isFinite(maxCases) ? maxCases - results.length : undefined,
      optionFields
    );
    results.push(...related);
  }

  return results;
}

/**
 * Fetch existing test cases from the folder hierarchy as context for LLM
 * generation, prioritised: current folder → ancestors → descendants.
 *
 * `mode: "full"` (default) loads names, descriptions, steps, and field
 * values — used by the single-shot and stream generators where the LLM
 * benefits from rich examples.
 *
 * `mode: "names"` loads names only and bills the budget per name length.
 * Use this for the outline phase where the prompt only renders titles
 * (descriptions and steps would add latency without improving dedup).
 *
 * Returns at most `tokenBudget` estimated tokens worth of cases.
 * `db` must be the *raw* (non-enhanced) client so access control
 * does not interfere — the caller has already verified project access.
 */
export async function fetchHierarchyContext(
  db: DbClient,
  projectId: number,
  folderId: number,
  tokenBudget: number,
  mode: HierarchyContextMode = "full",
  excludeCaseIds?: Set<number>,
  optionFields?: OptionFieldRef[]
): Promise<ExistingTestCaseContext[]> {
  const detailed = await fetchHierarchyContextDetailed(
    db,
    projectId,
    folderId,
    tokenBudget,
    mode,
    excludeCaseIds,
    optionFields
  );
  return detailed.cases;
}

/** `fetchHierarchyContext` plus the ids and budget it consumed. */
async function fetchHierarchyContextDetailed(
  db: DbClient,
  projectId: number,
  folderId: number,
  tokenBudget: number,
  mode: HierarchyContextMode = "full",
  excludeCaseIds?: Set<number>,
  optionFields?: OptionFieldRef[]
): Promise<{
  cases: ExistingTestCaseContext[];
  caseIds: Set<number>;
  tokensUsed: number;
}> {
  const namesOnly = mode === "names";

  const caseSelect = buildCaseSelect(namesOnly);

  const caseWhere = {
    projectId,
    isDeleted: false,
    isArchived: false,
  };

  // 1. Load all folder ids + parentIds for the project (lightweight)
  const allFolders: { id: number; parentId: number | null }[] =
    await db.repositoryFolders.findMany({
      where: { projectId, isDeleted: false },
      select: { id: true, parentId: true },
    });

  const folderMap = new Map(allFolders.map((f) => [f.id, f]));

  // 2. Walk up to collect ancestor folder IDs (nearest parent first)
  const ancestorIds: number[] = [];
  let current = folderMap.get(folderId);
  while (current?.parentId) {
    ancestorIds.push(current.parentId);
    current = folderMap.get(current.parentId);
  }

  // 3. BFS down to collect descendant folder IDs
  const descendantIds: number[] = [];
  const childrenMap = new Map<number, number[]>();
  for (const f of allFolders) {
    if (f.parentId !== null) {
      const list = childrenMap.get(f.parentId);
      if (list) list.push(f.id);
      else childrenMap.set(f.parentId, [f.id]);
    }
  }
  const queue = childrenMap.get(folderId) ?? [];
  let qi = 0;
  while (qi < queue.length) {
    const id = queue[qi++];
    descendantIds.push(id);
    const kids = childrenMap.get(id);
    if (kids) queue.push(...kids);
  }

  // 4. Fetch cases in priority order. We batch into one query per group
  //    to avoid N+1, then concatenate in priority order.
  const groups: number[][] = [
    [folderId], // highest priority
    ancestorIds, // next
    descendantIds, // lowest
  ];

  const results: ExistingTestCaseContext[] = [];
  const caseIds = new Set<number>();
  let tokensUsed = 0;

  for (const folderIds of groups) {
    if (folderIds.length === 0 || tokensUsed >= tokenBudget) continue;

    const rows: Array<Record<string, any>> = await db.repositoryCases.findMany({
      where: { ...caseWhere, folderId: { in: folderIds } },
      select: { ...caseSelect, folderId: true },
      take: 100, // generous upper bound; token budget will trim
    });

    // For ancestors, sort nearest-first (match ancestorIds order)
    if (folderIds === ancestorIds && ancestorIds.length > 1) {
      const orderMap = new Map(ancestorIds.map((id, i) => [id, i]));
      rows.sort(
        (a: any, b: any) =>
          (orderMap.get(a.folderId) ?? 999) - (orderMap.get(b.folderId) ?? 999)
      );
    }

    const optionNames = namesOnly
      ? undefined
      : await loadOptionNames(db, rows, optionFields);

    for (const row of rows) {
      // Already emitted by the issue-linked pass — don't list it twice.
      if (excludeCaseIds?.has(row.id)) continue;
      const ctx = namesOnly
        ? toNameOnlyCaseContext(row)
        : toCaseContext(row, optionFields, optionNames);
      ctx.source = "hierarchy";
      const tokens = namesOnly
        ? estimateNameOnlyTokens(ctx)
        : estimateCaseTokens(ctx);
      if (tokensUsed + tokens > tokenBudget) break;
      results.push(ctx);
      caseIds.add(row.id);
      tokensUsed += tokens;
    }
  }

  return { cases: results, caseIds, tokensUsed };
}

// ---------------------------------------------------------------------------
// Server-side context: fetch linked issues (refs + bodies + comments)
// ---------------------------------------------------------------------------

/** Per-issue char count -> token estimate (consistent with fetchHierarchyContext). */
function estimateLinkedIssueTokens(c: LinkedIssueContext): number {
  let chars = c.title.length + (c.body?.length ?? 0);
  for (const cmt of c.comments) {
    chars += cmt.body.length;
  }
  return Math.ceil(chars / 4);
}

function sumLinkedTokens(items: LinkedIssueContext[]): number {
  let total = 0;
  for (const item of items) {
    total += estimateLinkedIssueTokens(item);
  }
  return total;
}

/**
 * Fetch linked-issue context (title + body + comments per ref) within a
 * token budget. Mirrors `fetchHierarchyContext` — same char/4 token heuristic,
 * same accumulator style.
 *
 * `tokensUsed` is the accumulator across all `included` items
 * (`ceil((title + body + comments-bodies-concat) / 4)`). Callers use it to
 * compute downstream budgets without recomputing.
 */
export async function fetchLinkedIssuesContext(
  adapter: IssueAdapter,
  sourceIssueKey: string,
  tokenBudget: number
): Promise<{
  included: LinkedIssueContext[];
  dropped: LinkedIssueRef[];
  tokensUsed: number;
}> {
  if (!adapter.getLinkedIssues) {
    return { included: [], dropped: [], tokensUsed: 0 };
  }

  let refs: LinkedIssueRef[];
  try {
    refs = await adapter.getLinkedIssues(sourceIssueKey);
  } catch {
    return { included: [], dropped: [], tokensUsed: 0 };
  }

  if (!Array.isArray(refs) || refs.length === 0) {
    return { included: [], dropped: [], tokensUsed: 0 };
  }

  // Fetch issue + comments for every ref in parallel, preserving array order.
  const issuePromises = refs.map((ref) =>
    adapter.getIssue
      ? adapter.getIssue(ref.id).then(
          (i) => i,
          () => null
        )
      : Promise.resolve(null)
  );
  const commentsPromises = refs.map((ref) =>
    adapter.getIssueComments
      ? adapter.getIssueComments(ref.id).then(
          (c) => c,
          () => [] as IssueComment[]
        )
      : Promise.resolve([] as IssueComment[])
  );

  let issues: Array<Awaited<
    ReturnType<NonNullable<IssueAdapter["getIssue"]>>
  > | null>;
  let commentLists: IssueComment[][];
  try {
    issues = await Promise.all(issuePromises);
    commentLists = await Promise.all(commentsPromises);
  } catch {
    // Should not happen — per-ref handlers swallow rejections — but be defensive.
    return { included: [], dropped: [], tokensUsed: 0 };
  }

  const included: LinkedIssueContext[] = refs.map((ref, i) => {
    const issue = issues[i];
    return {
      ref,
      title: issue?.title ?? ref.key ?? ref.id,
      body: issue?.description,
      comments: commentLists[i] ?? [],
    };
  });

  const dropped: LinkedIssueRef[] = [];

  // Apply drop policy until under budget.
  // Bound the loop conservatively: at worst we drop every comment + every issue.
  let totalSafetyIterations = 0;
  let initialCommentCount = 0;
  for (const item of included) {
    initialCommentCount += item.comments.length;
  }
  const maxIterations = initialCommentCount + included.length + 1;

  while (
    sumLinkedTokens(included) > tokenBudget &&
    included.length > 0 &&
    totalSafetyIterations < maxIterations
  ) {
    totalSafetyIterations++;

    // Tier 2: any included issue still has comments -> drop one from the
    // issue with the largest comment count (tied -> longest comment among ties).
    const withComments = included.filter((c) => c.comments.length > 0);
    if (withComments.length > 0) {
      let target = withComments[0];
      let targetLongest = target.comments.reduce(
        (m, cmt) => (cmt.body.length > m ? cmt.body.length : m),
        0
      );
      for (let i = 1; i < withComments.length; i++) {
        const candidate = withComments[i];
        if (candidate.comments.length > target.comments.length) {
          target = candidate;
          targetLongest = candidate.comments.reduce(
            (m, cmt) => (cmt.body.length > m ? cmt.body.length : m),
            0
          );
        } else if (candidate.comments.length === target.comments.length) {
          const candidateLongest = candidate.comments.reduce(
            (m, cmt) => (cmt.body.length > m ? cmt.body.length : m),
            0
          );
          if (candidateLongest > targetLongest) {
            target = candidate;
            targetLongest = candidateLongest;
          }
        }
      }
      // Within target, drop the longest comment first.
      let longestIdx = 0;
      for (let i = 1; i < target.comments.length; i++) {
        if (
          target.comments[i].body.length >
          target.comments[longestIdx].body.length
        ) {
          longestIdx = i;
        }
      }
      target.comments.splice(longestIdx, 1);
      continue;
    }

    // Tier 3: all comments exhausted -> drop the LAST linked-issue context
    // (tracker iteration order — last-returned first per D-04).
    const removed = included.pop();
    if (removed) {
      dropped.push(removed.ref);
    } else {
      break;
    }
  }

  return { included, dropped, tokensUsed: sumLinkedTokens(included) };
}

// ---------------------------------------------------------------------------
// Prompt builders
// ---------------------------------------------------------------------------

/** The field's default option, when it has one and it is among its options. */
function defaultOptionOf(
  field: TemplateData["fields"][number]
): string | undefined {
  return field.defaultOption && field.options?.includes(field.defaultOption)
    ? field.defaultOption
    : undefined;
}

/**
 * How the issue's priority reads in a prompt. An issue without one says so,
 * so that field guidance such as "if the issue has none" has something to
 * match.
 */
function issuePriorityText(issue: IssueData): string {
  return ` | PRIORITY: ${issue.priority?.trim() || "not set"}`;
}

/**
 * One field's line in the prompt's field list, with the administrator's
 * guidance for it on the line below. Guidance is advice about what to write:
 * the format rules elsewhere in the prompt still decide the value's shape.
 */
export function describeField(field: TemplateData["fields"][number]): string {
  const options = field.options
    ? ` - options: [${field.options.join(", ")}]`
    : "";
  const multiSelect =
    field.type.toLowerCase() === "multi-select"
      ? " - provide array of selected options"
      : "";
  const guidance = (field.guidance ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, FIELD_GUIDANCE_MAX_LENGTH);
  return `- ${field.name} (${field.type})${options}${multiSelect}${
    guidance ? `\n  guidance: ${guidance}` : ""
  }`;
}

export function buildSystemPrompt(
  template: TemplateData,
  _context: GenerationContext,
  quantity?: string,
  autoGenerateTags?: boolean,
  baseTemplate?: string,
  includeParameters?: boolean
): string {
  // Separate required and optional fields
  const requiredFields = template.fields.filter((f) => f.required);
  const optionalFields = template.fields.filter((f) => !f.required);

  // Build the fieldValues object with proper handling for different field types
  const fieldValuesExample = template.fields.reduce(
    (acc, field) => {
      let exampleValue: any;

      if (field.options && field.options.length > 0) {
        const fieldType = field.type.toLowerCase();
        // The example shows the field's default option where it has one: the
        // first option is only first in sort order, and a model copies what
        // the example shows.
        const defaultOption = defaultOptionOf(field);
        if (fieldType === "multi-select") {
          exampleValue = defaultOption
            ? [defaultOption]
            : field.options.slice(0, Math.min(3, field.options.length));
        } else {
          exampleValue = defaultOption ?? field.options[0];
        }
      } else {
        const fieldNameLower = field.name.toLowerCase();

        if (fieldNameLower.includes("description")) {
          exampleValue =
            "One or two sentences on what this test case validates.";
        } else if (
          fieldNameLower.includes("precondition") ||
          fieldNameLower.includes("pre-condition")
        ) {
          exampleValue =
            "Short list of the state, test data, and permissions needed before the first step.";
        } else if (
          fieldNameLower.includes("postcondition") ||
          fieldNameLower.includes("post-condition") ||
          fieldNameLower.includes("post condition")
        ) {
          exampleValue =
            "System state that matters after the test, such as data to clean up.";
        } else {
          switch (field.type.toLowerCase()) {
            case "text string":
              exampleValue = `Specific ${field.name.toLowerCase()} value relevant to this issue`;
              break;
            case "number":
            case "integer":
              exampleValue = 1;
              break;
            case "checkbox":
              exampleValue = false;
              break;
            case "date":
              exampleValue = "2024-01-01";
              break;
            case "text long":
              exampleValue = `Concise ${field.name.toLowerCase()} specific to this issue`;
              break;
            case "multi-select":
              exampleValue = ["Option 1", "Option 2"];
              break;
            case "dropdown":
              exampleValue = "Option 1";
              break;
            case "steps":
              exampleValue = [
                {
                  step: "Specific action to perform",
                  expectedResult: "Expected outcome",
                },
                {
                  step: "Another action to verify",
                  expectedResult: "Another expected outcome",
                },
              ];
              break;
            default:
              exampleValue = `${field.name} value for this specific issue`;
          }
        }
      }

      acc[field.name] = exampleValue;
      return acc;
    },
    {} as Record<string, any>
  );

  const fieldValuesJson = JSON.stringify(fieldValuesExample, null, 8).replace(
    /^/gm,
    "        "
  );

  const quantityGuidance = quantity ? getQuantityGuidance(quantity) : "3-5";

  const hasStepsField = template.fields.some(
    (f) =>
      f.type.toLowerCase() === "steps" ||
      f.name.toLowerCase().includes("step") ||
      f.name.toLowerCase() === "steps"
  );
  const includeSteps = hasStepsField;

  // Build the example structure with ONLY the fields the template defines.
  // No hardcoded priority, automated, or top-level steps — these only appear
  // if the template includes corresponding fields in fieldValues.
  const baseStructure: any = {
    id: "tc_1",
    name: "Specific test case name based on the issue",
    fieldValues: JSON.parse(fieldValuesJson.trim()),
  };

  if (autoGenerateTags) {
    baseStructure.tags = ["UI", "Functional", "Smoke"];
  }

  const exampleStructureJson = JSON.stringify(baseStructure, null, 8).replace(
    /^/gm,
    "    "
  );

  const exampleStructure = exampleStructureJson.substring(
    exampleStructureJson.indexOf("{")
  );
  const requiredFieldsList = requiredFields.map(describeField).join("\n");
  const optionalFieldsList = optionalFields.map(describeField).join("\n");
  const stepsInstruction = includeSteps
    ? "\n- For the Steps field in fieldValues, provide an ARRAY of step objects, each with a 'step' and an 'expectedResult' key. Emit one object per individual action — a test case normally needs several. Never return the steps as a string, and never pack a numbered list of actions into a single step object.\n- Start the steps in the application under test. Environment, account, and permission setup are prerequisites, not steps. Keep each case to one scenario, usually no more than about 8 steps; checks that belong to a different scenario (such as comparing with another user role) belong in their own test case."
    : "";
  const tagInstructions = autoGenerateTags
    ? '- TAGS: Include 2-4 relevant tags per test case that categorize the test (e.g., "UI", "API", "Security", "Performance", "Integration", "Smoke", "Regression", "Functional", "Edge Case", "Mobile", "Desktop", etc.)'
    : "";

  // INT-06: parameter + starter dataset extension. The block is APPENDED
  // (not interleaved) so omitted/false produces byte-identical output to
  // legacy callers. CRITICAL: emit `parameters` BEFORE `starterDataset` in
  // the per-case JSON output — truncation degrades params-last, not first
  // (Pitfall 6 mitigation).
  const parameterInstructions = includeParameters
    ? buildParameterInstructionBlock(STARTER_DATASET_ROW_CAP)
    : "";

  // Listing only the wanted fields is not enough: a model that sees
  // "Preconditions" on the folder's existing cases will add it back.
  const excludedFieldNames = Array.from(
    new Set(
      (template.excludedFields ?? [])
        .map((name) => name?.trim())
        .filter((name): name is string => Boolean(name))
    )
  ).filter((name) => !template.fields.some((f) => f.name === name));
  const exclusionInstruction =
    excludedFieldNames.length > 0
      ? `EXCLUDED FIELDS (the user deselected these — NEVER emit them):
${excludedFieldNames.map((name) => `- ${name}`).join("\n")}

- CRITICAL: fieldValues must contain ONLY the field names listed under REQUIRED FIELDS and ADDITIONAL FIELDS. Never add a key for an excluded field — not as text, not as an empty string, not as null, not as a placeholder.
- Do not mention excluded fields anywhere else in the JSON either. Any excluded key is discarded before the response is shown, so emitting one only wastes output.`
      : "";

  // Keep each test case's top-level `name` in the same language as its
  // fieldValues. Injected for every prompt source (the marker check below
  // avoids duplicating it when a customized prompt already carries the line).
  const languageConsistencyInstruction =
    "- LANGUAGE CONSISTENCY: Write the top-level `name` of every test case in the SAME language you use for the values inside `fieldValues`. The `name` is human-readable content — never leave it in English (or reuse the English wording from this prompt) when the field values are generated in another language.";

  if (baseTemplate) {
    // A prompt that renders the variable itself owns the wording.
    const usesExclusionVariable = baseTemplate.includes(
      "{{EXCLUDED_FIELDS_LIST}}"
    );
    const rendered = baseTemplate
      .replace("{{EXAMPLE_STRUCTURE}}", exampleStructure)
      .replace("{{REQUIRED_FIELDS_LIST}}", requiredFieldsList)
      .replace("{{OPTIONAL_FIELDS_LIST}}", optionalFieldsList)
      .replace(
        "{{EXCLUDED_FIELDS_LIST}}",
        excludedFieldNames.map((name) => `- ${name}`).join("\n") || "- (none)"
      )
      .replace("{{QUANTITY_GUIDANCE}}", quantityGuidance)
      .replace("{{STEPS_INSTRUCTION}}", stepsInstruction)
      // Removed variable: prompts customised before field guidance existed
      // may still contain it.
      .replace("{{PRIORITY_INSTRUCTION}}", "")
      .replace("{{TAG_INSTRUCTIONS}}", tagInstructions);
    const languageTail = rendered.includes("LANGUAGE CONSISTENCY")
      ? ""
      : languageConsistencyInstruction;
    // A prompt that does not place {{EXAMPLE_STRUCTURE}} never shows the
    // model the template's fields, so the model answers in a shape of its
    // own (top-level `description` and `steps`, say) and every field value
    // is lost before the preview. The output format is appended for such a
    // prompt, worded to override any structure the prompt text describes.
    const outputFormat = baseTemplate.includes("{{EXAMPLE_STRUCTURE}}")
      ? ""
      : `OUTPUT FORMAT (the only accepted response shape; it replaces any JSON structure described above):
{
  "testCases": [
${exampleStructure}
  ]
}

REQUIRED FIELDS (must be included in every test case):
${requiredFieldsList || "- (none)"}

ADDITIONAL FIELDS (include ALL of these in fieldValues):
${optionalFieldsList || "- (none)"}

- Each test case object must contain ONLY: id, name, fieldValues${autoGenerateTags ? ", tags" : ""}. Do NOT include description, priority, automated, steps, or any other top-level keys.
- ALL data belongs inside fieldValues using the exact field names shown above${stepsInstruction}
- For single-select fields with options, use exactly one of the provided options
- For multiselect fields, provide an array of 1-3 relevant options from the list
- CRITICAL: Never create new option values for dropdown/select fields - always use provided options exactly${tagInstructions ? `\n${tagInstructions}` : ""}`;
    return [
      rendered,
      outputFormat,
      usesExclusionVariable ? "" : exclusionInstruction,
      parameterInstructions,
      languageTail,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  return `You are an expert test case generator. Analyze the provided issue and create specific, targeted test cases that validate the exact requirements and functionality described in that issue.

CRITICAL: You must respond with ONLY valid JSON. No explanations, no comments, no text before or after the JSON.

JSON structure (EXACT format required):
{
  "testCases": [
${exampleStructure}
  ]
}

REQUIRED FIELDS (must be included in every test case):
${requiredFieldsList}

ADDITIONAL FIELDS (include ALL of these in fieldValues):
${optionalFieldsList}
${exclusionInstruction ? `\n${exclusionInstruction}\n` : ""}
REQUIREMENTS:
- Generate ${quantityGuidance} that are SPECIFIC to the provided issue
- Each test case object must contain ONLY: id, name, fieldValues${autoGenerateTags ? ", tags" : ""}. Do NOT include priority, automated, steps, or any other top-level keys.
- ALL data belongs inside fieldValues using the exact field names shown above
- Each test case name should reference the actual feature/functionality being tested${stepsInstruction}
${languageConsistencyInstruction}
- CRITICAL: ALL REQUIRED FIELDS must be included in fieldValues with meaningful content
- IMPORTANT: Include ALL optional fields in fieldValues
- For every text/textarea field listed above (and ONLY those), keep the content short and specific to the issue: write only what a tester needs, with no filler and no restating of the steps
- When a field listed above has a "guidance:" line, follow it for that field's content. Guidance never changes the field's type, format or allowed options.
- For single-select fields with options, use exactly one of the provided options
- For multiselect fields, provide an array of 1-3 relevant options from the list
- CRITICAL: Never create new option values for dropdown/select fields - always use provided options exactly
${tagInstructions}
- DO NOT create generic test cases - they must validate the specific issue requirements
- Fill optional text fields only with useful content - a short entry is better than padding
- TEST DATA: When the issue or the additional testing guidance names users, groups, accounts, or other test data, use those names exactly. Never invent email addresses, IDs, or credentials.
- IMPORTANT: If existing test cases are provided, use them to understand the testing patterns, step granularity, and domain terminology used in this project. Generate new cases that complement the existing coverage — do NOT duplicate or substantially overlap with them.
${parameterInstructions ? `\n${parameterInstructions}\n` : ""}
Return ONLY the JSON.`;
}

/**
 * INT-06: append parameter + starterDataset instructions to the case-generation
 * prompt. Pitfall 6: instructs the LLM to emit `parameters` BEFORE
 * `starterDataset` so truncation drops the dataset (recoverable) rather than
 * the parameter schema (foundational).
 */
function buildParameterInstructionBlock(rowCap: number): string {
  return `PARAMETERS AND STARTER DATASET (additional per-case keys):
- For EACH test case object, add two NEW top-level keys AFTER fieldValues:
  1. "parameters": an array of parameter objects (emit this BEFORE starterDataset).
  2. "starterDataset": an array of dataset rows that exercise the parameters.
- CRITICAL: emit "parameters" BEFORE "starterDataset" in the JSON. If the
  response is truncated, parameters must still parse — the dataset can be
  rebuilt manually but the schema cannot.

Parameter object shape (per entry in parameters[]):
{
  "name": "snake_case_lowercase",          // letters/digits/underscores, starts with a letter
  "type": "STRING" | "INTEGER" | "BOOLEAN" | "SELECT",
  "sensitive": false,                       // true ONLY for secrets/PII
  "allowedValuesJson": ["a", "b", "c"]     // REQUIRED for SELECT, OMIT for non-SELECT
}

- Use snake_case lowercase names (e.g., "user_role", "max_attempts").
- For SELECT type, "allowedValuesJson" MUST be a non-empty array of strings —
  the values the SELECT can take. Use the field name "allowedValuesJson"
  exactly (NOT "allowedValues").
- For STRING, INTEGER, BOOLEAN: OMIT "allowedValuesJson" entirely.
- Mark "sensitive": true ONLY if the parameter carries credentials, tokens,
  PII, or similar — sensitive values render as [REDACTED] in audit logs.

- Use every parameter in the steps: write "@" and its name where its value goes,
  in "step" or "expectedResult" (e.g., "Log in as @user_role").

Starter dataset row shape (per entry in starterDataset[]):
{
  "label": "optional human-readable label",
  "values": { "param_name_1": <value>, "param_name_2": <value> }
}

- Row count is your call based on coverage needs:
  * 2-10 rows for simple scenarios (happy path + one-or-two edge cases).
  * Up to 20 rows for combinatorial cases that exercise multiple params.
  * Hard cap: ${rowCap} rows. Anything beyond will be truncated.
- "values" keys MUST match the "name" fields you defined in parameters[].
- Value types must match the parameter type: STRING → string, INTEGER → number,
  BOOLEAN → true/false, SELECT → one of the allowedValuesJson strings.

Worked example (single test case for a login feature with a "role" SELECT and a "remember_me" BOOLEAN):
{
  "id": "tc_1",
  "name": "Login succeeds for each role with remember-me toggled",
  "fieldValues": { /* template fields here */ },
  "parameters": [
    { "name": "role", "type": "SELECT", "sensitive": false, "allowedValuesJson": ["admin", "user", "guest"] },
    { "name": "remember_me", "type": "BOOLEAN", "sensitive": false }
  ],
  "starterDataset": [
    { "label": "admin, remember on",  "values": { "role": "admin", "remember_me": true } },
    { "label": "user, remember off",  "values": { "role": "user",  "remember_me": false } },
    { "label": "guest, remember off", "values": { "role": "guest", "remember_me": false } }
  ]
}`;
}

/**
 * Render the source issue's comment thread as a prompt section. Shared by the
 * single-shot, outline, and expand prompt builders so issue-based generation
 * enriches identically regardless of which path assembles the prompt.
 * Returns "" when there are no comments.
 */
export function buildCommentsSection(comments?: IssueComment[]): string {
  if (!comments || comments.length === 0) return "";
  let section = `\n\nRELEVANT COMMENTS:`;
  comments.forEach((c, i) => {
    section += `\n${i + 1}. ${c.author}: ${c.body}`;
  });
  return section;
}

/**
 * Render one-hop linked issues (title + body + comments each) as a prompt
 * section. Shared by the single-shot, outline, and expand prompt builders.
 * Returns "" when there are no linked issues.
 */
export function buildLinkedIssuesSection(
  linkedIssues?: LinkedIssueContext[]
): string {
  if (!linkedIssues || linkedIssues.length === 0) return "";
  let section = `\n\nRELATED LINKED ISSUES:`;
  linkedIssues.forEach((li, i) => {
    const idLabel = li.ref.key ?? li.ref.id;
    section += `\n${i + 1}. ${idLabel} (${li.ref.linkType}, ${li.ref.direction}): ${li.title}`;
    if (li.body) {
      section += `\n   Body: ${li.body}`;
    }
    if (li.comments.length > 0) {
      li.comments.forEach((c, ci) => {
        section += `\n   Comment ${ci + 1} (${c.author}): ${c.body}`;
      });
    }
  });
  return section;
}

/**
 * Configs written before `{{LINKED_ISSUES_SECTION}}` existed would silently
 * drop linked issues, so slot the section in after the comments (or at the
 * end) when the template does not place it itself.
 */
function withLinkedIssuesSlot(baseTemplate: string): string {
  if (baseTemplate.includes("{{LINKED_ISSUES_SECTION}}")) return baseTemplate;
  if (baseTemplate.includes("{{COMMENTS_SECTION}}")) {
    return baseTemplate.replace(
      "{{COMMENTS_SECTION}}",
      "{{COMMENTS_SECTION}}{{LINKED_ISSUES_SECTION}}"
    );
  }
  return `${baseTemplate}{{LINKED_ISSUES_SECTION}}`;
}

type PromptCase = NonNullable<GenerationContext["existingTestCases"]>[number];

/** Folder and issue-linked cases on one side, content-matched cases on the other. */
function splitCasesBySource(cases: PromptCase[] | undefined): {
  local: PromptCase[];
  related: PromptCase[];
} {
  const local: PromptCase[] = [];
  const related: PromptCase[] = [];
  for (const tc of cases ?? []) {
    if (tc.source === "related") related.push(tc);
    else local.push(tc);
  }
  return { local, related };
}

/** Numbered list of cases with description, option field values and steps. */
function renderFullCases(cases: PromptCase[]): string {
  let out = "";
  cases.forEach((tc, i) => {
    out += `\n${i + 1}. ${tc.name}`;
    if (tc.description) {
      out += `\n   Description: ${tc.description}`;
    }
    const fieldValues = Object.entries(tc.fieldValues ?? {});
    if (fieldValues.length > 0) {
      out += `\n   Fields: ${fieldValues
        .map(([name, value]) => `${name}: ${[value].flat().join(", ")}`)
        .join("; ")}`;
    }
    if (tc.steps && tc.steps.length > 0) {
      out += `\n   Steps:`;
      tc.steps.forEach((step, stepIndex) => {
        out += `\n     ${stepIndex + 1}. ${step.step}`;
        if (step.expectedResult) {
          out += ` → Expected: ${step.expectedResult}`;
        }
      });
    }
  });
  return out;
}

export function buildUserPrompt(
  issue: IssueData,
  context: GenerationContext,
  baseTemplate?: string
): string {
  const commentsSection = buildCommentsSection(issue.comments);
  const linkedIssuesSection = buildLinkedIssuesSection(context.linkedIssues);

  let userNotesSection = "";
  if (context.userNotes) {
    userNotesSection = `\n\nADDITIONAL TESTING GUIDANCE: ${context.userNotes}`;
  }

  const { local, related } = splitCasesBySource(context.existingTestCases);
  let existingCasesSection = "";
  if (local.length > 0) {
    existingCasesSection += `\n\nEXISTING TEST CASES IN FOLDER:`;
    existingCasesSection += renderFullCases(local);
    existingCasesSection += `\n\nUse these existing test cases to understand the testing patterns, step granularity, and domain terminology used in this project. Generate new cases that complement — not duplicate — the existing coverage. Each new test case must cover different functionality, scenarios, or edge cases not already tested.`;
  }
  if (related.length > 0) {
    existingCasesSection += `\n\nRELATED TEST CASES ELSEWHERE IN THIS PROJECT:`;
    existingCasesSection += renderFullCases(related);
    existingCasesSection += `\n\nThese cases live in other folders and were matched to this issue by content. Use them as examples of this project's naming, step granularity, and expected-result style. Treat any scenario they already cover as existing coverage — do not generate it again.`;
  }

  if (baseTemplate) {
    return withLinkedIssuesSlot(baseTemplate)
      .replace("{{ISSUE_KEY}}", issue.key)
      .replace("{{ISSUE_TITLE}}", issue.title)
      .replace(
        "{{ISSUE_DESCRIPTION}}",
        issue.description || "No description provided"
      )
      .replace("{{ISSUE_STATUS}}", issue.status)
      .replace("{{ISSUE_PRIORITY}}", issuePriorityText(issue))
      .replace("{{COMMENTS_SECTION}}", commentsSection)
      .replace("{{LINKED_ISSUES_SECTION}}", linkedIssuesSection)
      .replace("{{USER_NOTES_SECTION}}", userNotesSection)
      .replace("{{EXISTING_CASES_SECTION}}", existingCasesSection);
  }

  let prompt = `ISSUE TO TEST: ${issue.key} - "${issue.title}"

ISSUE DETAILS:
${issue.description || "No description provided"}

STATUS: ${issue.status}${issuePriorityText(issue)}`;

  prompt += commentsSection;
  prompt += linkedIssuesSection;
  prompt += userNotesSection;
  prompt += existingCasesSection;

  prompt += `\n\nBased on this issue, generate specific test cases that validate the requirements and functionality described above. Make test case names and descriptions specific to this issue, not generic. Focus on what needs to be tested to verify this specific feature/fix works correctly.`;

  return prompt;
}

export function getQuantityGuidance(quantity: string): string {
  switch (quantity.toLowerCase()) {
    case "just_one":
      return "1 test case";
    case "couple":
      return "2 test cases";
    case "few":
      return "2-3 test cases";
    case "several":
      return "4-6 test cases";
    case "many":
      return "7-10 test cases";
    case "all":
    case "maximum":
      return "as many test cases as needed for comprehensive coverage — the user wants full coverage including edge cases, error scenarios, and boundary conditions";
    default:
      return "3-5 test cases";
  }
}

// ---------------------------------------------------------------------------
// Two-phase generation: outline + expand
// ---------------------------------------------------------------------------

export interface TestCaseOutline {
  title: string;
  summary: string;
}

export function buildOutlineSystemPrompt(
  quantity?: string,
  styleGuidance?: string
): string {
  const quantityGuidance = quantity ? getQuantityGuidance(quantity) : "3-5";
  // The outline title becomes the test case `name`. Forward the project's
  // resolved generation prompt so any language/tone/terminology preferences
  // (e.g. "respond in Spanish") also shape the titles — the structure-specific
  // parts are explicitly out of scope here.
  const guidanceBlock = styleGuidance?.trim()
    ? `PROJECT GENERATION INSTRUCTIONS — apply ONLY their language, tone, and domain terminology when writing the titles and summaries. Ignore anything below about JSON shape, output format, or field values; the required output format is defined further down.
---
${styleGuidance.trim()}
---

`
    : "";
  const languageRequirement = styleGuidance?.trim()
    ? "\n- Write the titles and summaries in the language and terminology called for by the project instructions above"
    : "";
  return `${guidanceBlock}You are a test case planning assistant. Given a software issue, generate a concise list of test case titles and one-sentence summaries.

CRITICAL: Respond with ONLY valid JSON. No explanations, no text before or after.

JSON structure (EXACT format required):
{
  "outlines": [
    { "title": "Descriptive test case name", "summary": "One sentence describing what this test validates." }
  ]
}

REQUIREMENTS:
- Generate ${quantityGuidance}
- Each title must be specific to the issue — no generic names
- Each summary must be a single sentence explaining what the test validates
- Titles and summaries must be distinct — no duplicates or overlapping coverage
- Do NOT include field values, steps, or any other detail — only title and summary${languageRequirement}

Return ONLY the JSON.`;
}

export function buildOutlineUserPrompt(
  issue: IssueData,
  context: GenerationContext
): string {
  let prompt = `ISSUE TO TEST: ${issue.key} - "${issue.title}"

ISSUE DETAILS:
${issue.description || "No description provided"}

STATUS: ${issue.status}${issuePriorityText(issue)}`;

  // Enrich scenario selection with the source issue's comments and one-hop
  // linked issues (title/body/comments). This is where the SET of test cases
  // is chosen, so it's the highest-value place for this context. Both sections
  // are "" when the issue has no comments / no linked issues (e.g. manual
  // issues), so this is a no-op for the un-enriched case.
  prompt += buildCommentsSection(issue.comments);
  prompt += buildLinkedIssuesSection(context.linkedIssues);

  if (context.userNotes) {
    prompt += `\n\nADDITIONAL TESTING GUIDANCE: ${context.userNotes}`;
  }

  // Names-only on purpose: keeps the outline prompt small so the LLM
  // returns quickly even when the folder has many cases. Titles are
  // enough signal for the model to avoid generating overlapping
  // outlines — full case detail would just inflate latency.
  const { local, related } = splitCasesBySource(context.existingTestCases);
  if (local.length > 0) {
    prompt += `\n\nEXISTING TEST CASE TITLES — DO NOT DUPLICATE OR SUBSTANTIALLY OVERLAP:`;
    local.forEach((tc, i) => {
      prompt += `\n${i + 1}. ${tc.name}`;
    });
    prompt += `\n\nThe titles and summaries you generate must cover scenarios NOT already represented above. Skip any scenario that is already covered, even if your wording would be slightly different.`;
  }
  if (related.length > 0) {
    prompt += `\n\nRELATED TEST CASE TITLES ELSEWHERE IN THIS PROJECT:`;
    related.forEach((tc, i) => {
      prompt += `\n${i + 1}. ${tc.name}`;
    });
    prompt += `\n\nThese were matched to the issue by content from other folders. Match their naming style, and skip any scenario they already cover.`;
  }

  prompt += `\n\nGenerate a list of test case titles and one-sentence summaries that cover the key scenarios for this issue.`;
  return prompt;
}

export function buildExpandSystemPrompt(
  template: TemplateData,
  autoGenerateTags?: boolean,
  baseTemplate?: string,
  includeParameters?: boolean
): string {
  return buildSystemPrompt(
    template,
    { folderContext: 0 },
    "just_one",
    autoGenerateTags,
    baseTemplate,
    includeParameters
  );
}

/** Every case of one generation, and which of them an expand call writes. */
export interface ExpandBatch {
  outlines: TestCaseOutline[];
  /** Zero-based position in `outlines` of the case being written. */
  index: number;
}

export const EXPAND_BATCH_MAX_CASES = 60;
export const EXPAND_BATCH_TITLE_MAX_LENGTH = 200;
export const EXPAND_BATCH_SUMMARY_MAX_LENGTH = 300;

function oneLine(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

/**
 * The batch an expand request sent, trimmed to what the prompt will print.
 * Undefined when there is nothing usable: no list, an entry without a title,
 * or an index outside the first `EXPAND_BATCH_MAX_CASES` entries. The prompt
 * is then the same as for a request without a batch.
 */
export function sanitizeExpandBatch(
  batch: unknown,
  batchIndex: unknown
): ExpandBatch | undefined {
  if (!Array.isArray(batch) || batch.length === 0) return undefined;
  if (typeof batchIndex !== "number" || !Number.isInteger(batchIndex)) {
    return undefined;
  }
  const outlines: TestCaseOutline[] = [];
  for (const entry of batch.slice(0, EXPAND_BATCH_MAX_CASES)) {
    const title = oneLine(entry?.title, EXPAND_BATCH_TITLE_MAX_LENGTH);
    if (!title) return undefined;
    outlines.push({
      title,
      summary: oneLine(entry?.summary, EXPAND_BATCH_SUMMARY_MAX_LENGTH),
    });
  }
  if (batchIndex < 0 || batchIndex >= outlines.length) return undefined;
  return { outlines, index: batchIndex };
}

export function buildExpandUserPrompt(
  issue: IssueData,
  outline: TestCaseOutline,
  context: GenerationContext,
  baseTemplate?: string,
  batch?: ExpandBatch
): string {
  // A few full cases from the project so the written steps match the
  // team's granularity and wording. The expand route fetches these server-
  // side; a client-supplied context carries none.
  let exemplarsSection = "";
  if (context.existingTestCases && context.existingTestCases.length > 0) {
    exemplarsSection = `\n\nEXAMPLE TEST CASES FROM THIS PROJECT:`;
    exemplarsSection += renderFullCases(context.existingTestCases);
    exemplarsSection += `\n\nMatch the step granularity, wording, and expected-result style of these examples. Do not copy their content — they show how this project writes test cases, not what to test.`;
  }

  // Each expand call writes one case and would otherwise see only that one.
  // Guidance that compares cases ("the main path highest, edge cases lower")
  // needs the rest of the batch to mean anything.
  let batchSection = "";
  if (batch && batch.outlines.length > 0) {
    const number = batch.index + 1;
    batchSection = `\n\nALL TEST CASES BEING GENERATED FOR THIS ISSUE (you are writing #${number}):`;
    batch.outlines.forEach((entry, i) => {
      batchSection += `\n${i + 1}. ${entry.title}${
        entry.summary ? ` — ${entry.summary}` : ""
      }`;
    });
    batchSection += `\n\nUse this list to judge where this case sits among the others when a field's guidance compares cases. Write only case #${number}.`;
  }

  const outlineSection = `${exemplarsSection}${batchSection}\n\nTEST CASE TO GENERATE:\nTitle: "${outline.title}"\nSummary: ${outline.summary}\n\nGenerate a complete test case for the title and summary above. The test case must match that title exactly.`;

  // Ground each expanded case in the same issue context the outline saw:
  // source comments + one-hop linked issues. The enrichment is fetched once
  // during the outline phase and threaded back in via `issue.comments` /
  // `context.linkedIssues`, so expand does not re-hit the integration adapter.
  // Both sections are "" when the issue is un-enriched.
  const commentsSection = buildCommentsSection(issue.comments);
  const linkedIssuesSection = buildLinkedIssuesSection(context.linkedIssues);

  if (baseTemplate) {
    return withLinkedIssuesSlot(baseTemplate)
      .replace("{{ISSUE_KEY}}", issue.key)
      .replace("{{ISSUE_TITLE}}", issue.title)
      .replace(
        "{{ISSUE_DESCRIPTION}}",
        issue.description || "No description provided"
      )
      .replace("{{ISSUE_STATUS}}", issue.status)
      .replace("{{ISSUE_PRIORITY}}", issuePriorityText(issue))
      .replace("{{COMMENTS_SECTION}}", commentsSection)
      .replace("{{LINKED_ISSUES_SECTION}}", linkedIssuesSection)
      .replace(
        "{{USER_NOTES_SECTION}}",
        context.userNotes
          ? `\n\nADDITIONAL TESTING GUIDANCE: ${context.userNotes}`
          : ""
      )
      .replace("{{EXISTING_CASES_SECTION}}", outlineSection);
  }

  let prompt = `ISSUE TO TEST: ${issue.key} - "${issue.title}"

ISSUE DETAILS:
${issue.description || "No description provided"}

STATUS: ${issue.status}${issuePriorityText(issue)}`;

  prompt += commentsSection;
  prompt += linkedIssuesSection;

  if (context.userNotes) {
    prompt += `\n\nADDITIONAL TESTING GUIDANCE: ${context.userNotes}`;
  }

  prompt += outlineSection;
  return prompt;
}

// ---------------------------------------------------------------------------
// Response parsing & validation
// ---------------------------------------------------------------------------

/**
 * Parse the raw LLM text into a testCases array and validate field values
 * against the template definition.
 *
 * Returns `{ testCases, parseError }`.  When `parseError` is set the caller
 * should decide how to surface it (JSON 500 vs SSE error event, etc.).
 */
export function parseAndValidateTestCases(
  rawContent: string,
  template: TemplateData,
  issue: IssueData,
  autoGenerateTags?: boolean,
  quantity?: string,
  finishReason?: string
): {
  testCases: GeneratedTestCase[];
  warnings?: ParseWarning[];
  parseError?: {
    userError: string;
    userSuggestions: string[];
    errorMessage: string;
    responseLength: number;
    seemsTruncated: boolean;
    responsePreview: string;
  };
} {
  let parsedResponse: { testCases: GeneratedTestCase[] } = { testCases: [] };

  try {
    const cleanContent = rawContent.trim();

    // A bare array of cases, `[ {...}, {...} ]`, fenced or not, is what a
    // model falls back to when nothing pinned the structure. The object
    // matcher would take the first "{" through the last "}" of it and fail
    // on the comma between the cases, so the array is matched whole; the
    // parsed-array branch below already accepts it.
    const unfenced = cleanContent
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/```\s*$/, "")
      .trim();
    let jsonMatch = unfenced.startsWith("[")
      ? unfenced.match(/\[[\s\S]*\]/)
      : cleanContent.match(/\{[\s\S]*\}/);

    if (!jsonMatch) {
      const codeBlockMatch = cleanContent.match(
        /```(?:json)?\s*(\{[\s\S]*?\})[\s\S]*?```/
      );
      if (codeBlockMatch) {
        jsonMatch = [codeBlockMatch[1]];
      } else {
        let incompleteMatch = cleanContent.match(/\{[\s\S]*$/);

        if (!incompleteMatch) {
          const afterCodeBlock = cleanContent.match(
            /```(?:json)?\s*(\{[\s\S]*)/
          );
          if (afterCodeBlock) {
            incompleteMatch = [afterCodeBlock[1]];
          }
        }

        if (incompleteMatch) {
          let incompleteJson = incompleteMatch[0];

          if (
            incompleteJson.includes('"step":') &&
            !incompleteJson.endsWith('"')
          ) {
            const lastQuoteIndex = incompleteJson.lastIndexOf('"');
            const beforeLastQuote = incompleteJson.substring(
              0,
              lastQuoteIndex + 1
            );
            const afterLastQuote = incompleteJson.substring(lastQuoteIndex + 1);

            if (afterLastQuote.trim() && !afterLastQuote.trim().endsWith('"')) {
              incompleteJson =
                beforeLastQuote + afterLastQuote.split(/[,}\]]/)[0] + '"';
            }
          }

          const openBraces = (incompleteJson.match(/\{/g) || []).length;
          const closeBraces = (incompleteJson.match(/\}/g) || []).length;
          const bracesNeeded = openBraces - closeBraces;

          const openBrackets = (incompleteJson.match(/\[/g) || []).length;
          const closeBrackets = (incompleteJson.match(/\]/g) || []).length;
          const bracketsNeeded = openBrackets - closeBrackets;

          if (incompleteJson.includes('"steps":') && bracketsNeeded > 0) {
            incompleteJson += "        }\n      ]";
            const newBracketsNeeded = bracketsNeeded - 1;
            if (newBracketsNeeded > 0) {
              incompleteJson += "]".repeat(newBracketsNeeded);
            }
          } else if (bracketsNeeded > 0) {
            incompleteJson += "]".repeat(bracketsNeeded);
          }

          if (bracesNeeded > 0) {
            incompleteJson += "    }\n  ]".repeat(Math.min(bracesNeeded, 2));
            const remainingBraces = bracesNeeded - 2;
            if (remainingBraces > 0) {
              incompleteJson += "}".repeat(remainingBraces);
            }
          }

          jsonMatch = [incompleteJson];
        } else {
          parsedResponse = {
            testCases: [
              {
                id: "fallback_tc_1",
                name: `Test case for ${issue.title.substring(0, 50)}`,
                fieldValues: template.fields.reduce(
                  (acc, field) => {
                    // An option field takes its default or stays empty: the
                    // first option would look like a deliberate choice.
                    if (field.options && field.options.length > 0) {
                      const defaultOption = defaultOptionOf(field);
                      if (defaultOption) acc[field.name] = defaultOption;
                    } else {
                      acc[field.name] = "To be determined";
                    }
                    return acc;
                  },
                  {} as Record<string, string>
                ),
                ...(autoGenerateTags && {
                  tags: ["Fallback", "Manual", "Review"],
                }),
              },
            ],
          };
        }
      }
    }

    if (jsonMatch) {
      const rawParsed = JSON.parse(jsonMatch[0]);

      if (rawParsed.testCases && Array.isArray(rawParsed.testCases)) {
        parsedResponse = rawParsed;
      } else if (
        rawParsed.testCase ||
        rawParsed.testCase1 ||
        rawParsed.testCase2
      ) {
        const testCases: GeneratedTestCase[] = [];
        for (const [key, value] of Object.entries(rawParsed)) {
          if (
            key.startsWith("testCase") &&
            typeof value === "object" &&
            value !== null
          ) {
            testCases.push(value as GeneratedTestCase);
          }
        }
        parsedResponse = { testCases };
      } else {
        parsedResponse = {
          testCases: Array.isArray(rawParsed)
            ? (rawParsed as GeneratedTestCase[])
            : [rawParsed as GeneratedTestCase],
        };
      }
    }
  } catch (parseError) {
    console.error("\n=== PARSE ERROR ===");
    console.error("Failed to parse LLM response:", parseError);
    console.error("Raw response length:", rawContent.length);
    console.error("Raw response preview:", rawContent.substring(0, 500));

    const errorMessage =
      parseError instanceof Error ? parseError.message : String(parseError);

    const responseLength = rawContent.length;
    // A trailing code fence is formatting, not a truncation signal.
    const trimmedRaw = rawContent
      .trim()
      .replace(/```\s*$/, "")
      .trim();
    const structurallyCut =
      errorMessage.includes("Unexpected end") ||
      (!trimmedRaw.endsWith("}") && !trimmedRaw.endsWith("]"));
    // The provider's finish reason wins when known: "length" is a truncation,
    // and a completed ("stop") response only counts as one when the JSON is
    // visibly cut off.
    const seemsTruncated =
      finishReason === "length" ||
      (finishReason === "stop"
        ? structurallyCut
        : responseLength > 20000 ||
          structurallyCut ||
          (errorMessage.includes("Expected") && errorMessage.includes("JSON")));

    let userError: string;
    let userSuggestions: string[];

    if (seemsTruncated) {
      userError = "AI response was too long and got truncated";
      userSuggestions = [
        `Try reducing the number of test cases (currently "${quantity}" - try "Few" or "Couple")`,
        "Simplify your requirements or notes to generate shorter test cases",
        "Select fewer template fields to populate",
        "Break down complex requirements into smaller, separate generation requests",
        "Disable auto-tagging to reduce response length",
      ];
    } else if (
      errorMessage.includes("JSON") ||
      errorMessage.includes("parse")
    ) {
      userError = "AI generated invalid response format";
      userSuggestions = [
        "Try regenerating with different notes or guidance",
        "Ensure your issue description is clear and well-formatted",
        "Try generating fewer test cases at once",
      ];
    } else {
      userError = "Unexpected error processing AI response";
      userSuggestions = [
        "Try generating again - this was likely a temporary issue",
        "If the problem persists, try with fewer test cases or simpler requirements",
      ];
    }

    return {
      testCases: [],
      parseError: {
        userError,
        userSuggestions,
        errorMessage,
        responseLength,
        seemsTruncated,
        responsePreview: rawContent.substring(0, 1000),
      },
    };
  }

  // Validate and sanitize
  const warnings: ParseWarning[] = [];
  const testCases =
    parsedResponse.testCases?.map((tc, index) => {
      const validatedFieldValues = stripUnknownFieldValues(
        tc.fieldValues,
        template
      );
      liftTopLevelFieldValues(tc, template, validatedFieldValues);

      normalizeOptionValues(validatedFieldValues, template);

      normalizeStepsFieldValue(validatedFieldValues, template, tc.steps);

      // INT-06: extract + validate parameters and starterDataset when
      // present. ABSENT keys preserve legacy behavior (no fields, no
      // warnings). PRESENT-but-invalid degrades per Pitfall 6.
      const rawTc = tc as GeneratedTestCase & {
        parameters?: unknown;
        starterDataset?: unknown;
      };
      const out: GeneratedTestCase = {
        id: tc.id || `generated_${Date.now()}_${index}`,
        name: tc.name || `Test Case ${index + 1}`,
        fieldValues: validatedFieldValues,
        tags: Array.isArray(tc.tags)
          ? tc.tags
              .filter((tag) => typeof tag === "string" && tag.trim().length > 0)
              .map((tag) => tag.trim())
          : [],
      };

      if (rawTc.parameters !== undefined) {
        const { parameters, paramWarnings } = validateLlmParameters(
          rawTc.parameters,
          index
        );
        out.parameters = parameters;
        warnings.push(...paramWarnings);
      }

      if (rawTc.starterDataset !== undefined) {
        const { rows, datasetWarnings } = validateLlmStarterDataset(
          rawTc.starterDataset,
          index
        );
        out.starterDataset = rows;
        warnings.push(...datasetWarnings);
      }

      return out;
    }) || [];

  return warnings.length > 0 ? { testCases, warnings } : { testCases };
}

/**
 * INT-06: validate the LLM-emitted parameters[] array against the LLM-side
 * superset of parameterCreateSchema. Per-parameter validation failures
 * surface as `invalid_parameter:<name>` warnings and the bad entry is
 * dropped — they do NOT reject the whole case (per Pitfall 6 / D-12).
 */
function validateLlmParameters(
  raw: unknown,
  caseIndex: number
): { parameters: LlmParameter[]; paramWarnings: ParseWarning[] } {
  const paramWarnings: ParseWarning[] = [];
  if (!Array.isArray(raw)) {
    paramWarnings.push({
      caseIndex,
      message: "parameters_truncated",
    });
    return { parameters: [], paramWarnings };
  }

  const parameters: LlmParameter[] = [];
  for (const entry of raw) {
    const parsed = llmParameterSchema.safeParse(entry);
    if (parsed.success) {
      const value: LlmParameter = {
        name: parsed.data.name,
        type: parsed.data.type,
        sensitive: parsed.data.sensitive,
      };
      if (parsed.data.allowedValuesJson) {
        value.allowedValuesJson = parsed.data.allowedValuesJson;
      }
      parameters.push(value);
    } else {
      const name =
        entry && typeof entry === "object" && "name" in entry
          ? String((entry as { name: unknown }).name)
          : "<unknown>";
      paramWarnings.push({
        caseIndex,
        message: `invalid_parameter:${name}`,
      });
    }
  }

  return { parameters, paramWarnings };
}

/**
 * INT-06: validate the LLM-emitted starterDataset[] array. Pitfall 6:
 * a structurally-broken dataset (truncation) surfaces a `dataset_truncated`
 * warning and returns an empty array — the parameters survive. Excess
 * rows beyond the cap are truncated with a `dataset_capped` warning.
 */
function validateLlmStarterDataset(
  raw: unknown,
  caseIndex: number
): { rows: LlmStarterDatasetRow[]; datasetWarnings: ParseWarning[] } {
  const datasetWarnings: ParseWarning[] = [];
  if (!Array.isArray(raw)) {
    datasetWarnings.push({
      caseIndex,
      message: "dataset_truncated",
    });
    return { rows: [], datasetWarnings };
  }

  const rows: LlmStarterDatasetRow[] = [];
  const cap = STARTER_DATASET_ROW_CAP;
  let capped = false;
  for (let i = 0; i < raw.length; i++) {
    if (rows.length >= cap) {
      capped = true;
      break;
    }
    const parsed = llmStarterDatasetRowSchema.safeParse(raw[i]);
    if (parsed.success) {
      const row: LlmStarterDatasetRow = { values: parsed.data.values };
      if (parsed.data.label !== undefined) row.label = parsed.data.label;
      rows.push(row);
    } else {
      datasetWarnings.push({
        caseIndex,
        message: `invalid_dataset_row:${i}`,
      });
    }
  }

  if (capped) {
    datasetWarnings.push({ caseIndex, message: "dataset_capped" });
  }

  return { rows, datasetWarnings };
}

// ---------------------------------------------------------------------------
// Incremental (streaming) extraction
// ---------------------------------------------------------------------------

/**
 * Scan `text` for top-level `{…}` blocks inside a `"testCases": [` array,
 * respecting JSON string escaping. Returns the raw substring of each complete
 * object *without* attempting to close incomplete trailing content.
 *
 * This is intentionally separate from `parseAndValidateTestCases` because the
 * latter tries to recover from truncated JSON (closing unbalanced braces,
 * etc.) — exactly the behaviour that breaks mid-stream incremental parsing.
 */
function extractRawTestCaseStrings(text: string): string[] {
  // Find the start of the testCases array
  const arrayStart = text.indexOf("[", text.indexOf("testCases"));
  if (arrayStart === -1) return [];

  const results: string[] = [];
  let i = arrayStart + 1;
  const len = text.length;

  while (i < len) {
    // Skip whitespace and commas between objects
    while (
      i < len &&
      (text[i] === " " ||
        text[i] === "\n" ||
        text[i] === "\r" ||
        text[i] === "\t" ||
        text[i] === ",")
    )
      i++;
    if (i >= len || text[i] !== "{") break;

    // Track brace depth to find the matching closing brace
    const objStart = i;
    let depth = 0;
    let inString = false;
    let escaped = false;

    while (i < len) {
      const ch = text[i];

      if (escaped) {
        escaped = false;
        i++;
        continue;
      }

      if (ch === "\\") {
        escaped = true;
        i++;
        continue;
      }

      if (ch === '"') {
        inString = !inString;
        i++;
        continue;
      }

      if (!inString) {
        if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            // Complete object found
            results.push(text.substring(objStart, i + 1));
            i++;
            break;
          }
        }
      }
      i++;
    }

    // If we exited the inner loop without depth reaching 0, the object is
    // incomplete — stop (don't include it).
    if (depth !== 0) break;
  }

  return results;
}

/**
 * Keep only the fieldValues keys naming a field in `template.fields` (already
 * narrowed to the user's selection), so a deselected field cannot reach the
 * preview or the import. Exact match by display name — what the import does.
 */
/**
 * Settle the Steps field on the canonical array of `{ step, expectedResult }`
 * pairs. Sources it from fieldValues, or from a top-level `steps` key when the
 * model put it there, and normalizes the shape — a model answers with a single
 * object, a numbered-list string, or `action`/`expected` keys as readily as
 * with the requested array, and every one of those renders as one step (or
 * none) downstream.
 */
function normalizeStepsFieldValue(
  fieldValues: Record<string, any>,
  template: TemplateData,
  topLevelSteps: unknown
): void {
  const stepsFieldDef = template.fields.find(
    (f) => f.type.toLowerCase() === "steps" || f.name.toLowerCase() === "steps"
  );
  if (!stepsFieldDef) return;

  const raw = fieldValues[stepsFieldDef.name] ?? topLevelSteps;
  const steps = normalizeGeneratedSteps(raw);
  if (steps.length > 0) fieldValues[stepsFieldDef.name] = steps;
}

/** Keys of a generated case that are never field values. */
const TOP_LEVEL_CASE_KEYS = new Set([
  "id",
  "name",
  "fieldValues",
  "tags",
  "steps",
  "automated",
  "parameters",
  "starterDataset",
]);

/** `Post Conditions`, `post_conditions` and `postConditions` compare equal. */
const canonicalFieldKey = (key: string): string =>
  key.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Field values a model put at the top level of a case instead of under
 * `fieldValues`: `"description": …` for a Description field, `"priority"`
 * for a priority-like one. Matched by field name with case, spaces and
 * punctuation ignored; a value already present under fieldValues wins, and
 * steps keep their own normalization.
 */
function liftTopLevelFieldValues(
  tc: GeneratedTestCase,
  template: TemplateData,
  fieldValues: Record<string, any>
): void {
  const topLevel = tc as unknown as Record<string, unknown>;
  const byCanonical = new Map<string, unknown>();
  for (const [key, value] of Object.entries(topLevel)) {
    if (TOP_LEVEL_CASE_KEYS.has(key) || value === null || value === undefined)
      continue;
    const canonical = canonicalFieldKey(key);
    if (!byCanonical.has(canonical)) byCanonical.set(canonical, value);
  }
  if (byCanonical.size === 0) return;

  for (const field of template.fields) {
    if (field.type.toLowerCase() === "steps") continue;
    const current = fieldValues[field.name];
    if (current !== undefined && current !== null && current !== "") continue;
    let value = byCanonical.get(canonicalFieldKey(field.name));
    if (
      value === undefined &&
      field.name.toLowerCase().includes("priority") &&
      typeof topLevel.priority === "string"
    ) {
      value = topLevel.priority;
    }
    if (value !== undefined) fieldValues[field.name] = value;
  }
}

function stripUnknownFieldValues(
  fieldValues: Record<string, any> | undefined,
  template: TemplateData
): Record<string, any> {
  const allowedNames = new Set(template.fields.map((f) => f.name));
  const kept: Record<string, any> = {};
  for (const [name, value] of Object.entries(fieldValues ?? {})) {
    if (allowedNames.has(name)) kept[name] = value;
  }
  return kept;
}

/**
 * Validate and sanitize a single raw test case object against the template.
 */
/**
 * Keep only values the template's option fields offer. A single value that
 * matches no option, not even loosely, becomes the field's default option; a
 * field without one is left empty, so the reviewer sees a blank and not a
 * value that looks chosen.
 */
function normalizeOptionValues(
  fieldValues: Record<string, any>,
  template: TemplateData
): void {
  template.fields.forEach((field) => {
    if (!field.options || !fieldValues[field.name]) return;
    const fieldValue = fieldValues[field.name];
    if (Array.isArray(fieldValue)) {
      fieldValues[field.name] = fieldValue.filter((value) =>
        field.options!.includes(value)
      );
      return;
    }
    if (typeof fieldValue !== "string" || field.options.includes(fieldValue)) {
      return;
    }
    const lowerValue = fieldValue.toLowerCase();
    const replacement =
      field.options.find(
        (option) =>
          option.toLowerCase() === lowerValue ||
          option.toLowerCase().includes(lowerValue) ||
          lowerValue.includes(option.toLowerCase())
      ) ?? defaultOptionOf(field);
    if (replacement) fieldValues[field.name] = replacement;
    else delete fieldValues[field.name];
  });
}

export function validateTestCase(
  tc: GeneratedTestCase,
  index: number,
  template: TemplateData
): GeneratedTestCase {
  const validatedFieldValues = stripUnknownFieldValues(
    tc.fieldValues,
    template
  );
  liftTopLevelFieldValues(tc, template, validatedFieldValues);
  normalizeOptionValues(validatedFieldValues, template);

  normalizeStepsFieldValue(validatedFieldValues, template, tc.steps);

  return {
    id: tc.id || `generated_${Date.now()}_${index}`,
    name: tc.name || `Test Case ${index + 1}`,
    fieldValues: validatedFieldValues,
    tags: Array.isArray(tc.tags)
      ? tc.tags
          .filter((tag) => typeof tag === "string" && tag.trim().length > 0)
          .map((tag) => tag.trim())
      : [],
  };
}

/**
 * Extract and validate complete test cases from a *still-growing* SSE stream.
 *
 * Unlike `parseAndValidateTestCases` (which tries to recover truncated JSON),
 * this function only returns test cases whose JSON object is fully closed.
 * It is safe to call repeatedly as `accumulated` grows — just pass
 * `alreadyYielded` to skip previously returned cases.
 */
export function extractStreamedTestCases(
  accumulated: string,
  template: TemplateData,
  alreadyYielded: number
): GeneratedTestCase[] {
  const rawStrings = extractRawTestCaseStrings(accumulated);

  // Only process objects beyond what we've already yielded
  const newStrings = rawStrings.slice(alreadyYielded);
  const results: GeneratedTestCase[] = [];

  for (let i = 0; i < newStrings.length; i++) {
    try {
      const raw = JSON.parse(newStrings[i]);
      results.push(validateTestCase(raw, alreadyYielded + i, template));
    } catch {
      // Malformed object — skip it (shouldn't happen since we only
      // extract brace-balanced substrings, but be defensive).
    }
  }

  return results;
}
