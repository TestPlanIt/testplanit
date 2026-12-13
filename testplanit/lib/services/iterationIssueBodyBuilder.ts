// Failed-iteration linked-issue body builder (INT-05).
//
// Produces `{ title, description }` for a "Create linked Issue" flow opened
// from a failed iteration drill-down. The description is a TipTap doc —
// each adapter (Jira, GitHub, Azure DevOps) renders it to the tracker's
// native format at send time (D-15).

import { baseDb as defaultDb } from "~/lib/db";
import { getServerTranslation } from "~/lib/server-translations";
import {
  redactValues,
  type ParameterSchemaEntry,
} from "~/lib/services/parameterRedaction";
import { buildIterationDeepLink } from "~/lib/services/iterationDeepLink";
import {
  sensitiveNamesByRunCase,
  withSensitiveNames,
} from "~/lib/services/sensitiveColumns";
import { getAppUrl } from "~/lib/appUrl";

// ── Type shapes ───────────────────────────────────────────────────────
//
// The `client` shape is intentionally a tiny subset of `DbClient` —
// just enough to load the iteration and count siblings. Tests pass mocks
// without dragging the full Prisma type system in.

export interface DbLike {
  testRunCaseIteration: {
    findFirst: (args: any) => Promise<any>;
    count: (args: any) => Promise<number>;
  };
}

export interface IterationIssueBodyInput {
  iterationId: number;
  /** Whether the viewer (the user creating the issue) is permitted to
   *  see sensitive parameter values. Computed at the caller (per D-13). */
  viewerCanReadSensitive: boolean;
  /**
   * The user's locale (e.g. "en_US", "es_ES"). Drives translation of the
   * title, prose lead, table headers, and deep-link label. Defaults to
   * "en_US" if omitted — the underlying loader also falls back to en-US
   * when an unknown locale is requested.
   */
  locale?: string;
  /**
   * Optional reference to the saved result being reported (`manual-12`): the
   * deep link then opens the iteration's case at that result.
   */
  resultRef?: string | null;
  /** Optional Prisma-like client override (tests). Production callers omit
   *  this and the helper uses the real `~/lib/db` client. */
  client?: DbLike;
}

export interface IterationIssueBody {
  title: string;
  /** TipTap doc shape — typed as `unknown` so the server bundle does not
   *  need to import editor runtime types. Consumers narrow at the
   *  adapter boundary. */
  description: unknown;
}

// ── parametersJson coercion ───────────────────────────────────────────
//
// The snapshot column is `Json`. Only the entries with `name + sensitive`
// are required for redaction; we mirror the helper used in submit-result
// (`parseParameterSchema` there) to stay byte-compatible.

function parseParameterSchema(value: unknown): ParameterSchemaEntry[] {
  if (!Array.isArray(value)) return [];
  const out: ParameterSchemaEntry[] = [];
  for (const entry of value) {
    if (
      entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      typeof (entry as Record<string, unknown>).name === "string"
    ) {
      const e = entry as Record<string, unknown>;
      out.push({
        name: String(e.name),
        sensitive: e.sensitive === true,
      });
    }
  }
  return out;
}

// ── TipTap-doc builders ───────────────────────────────────────────────
//
// Tiny helpers that produce the doc-content nodes. We keep these inline
// (rather than pulling a shared "tiptap-builder" module) so the surface
// is concrete and easy to inspect from tests.

function paragraph(...textNodes: any[]): any {
  return { type: "paragraph", content: textNodes };
}
function text(value: string, marks?: any[]): any {
  const node: any = { type: "text", text: value };
  if (marks && marks.length > 0) node.marks = marks;
  return node;
}
function tableCell(value: string): any {
  // Use a single-space sentinel for empty values (matches the markdown
  // serializer's empty-cell rule and avoids `||` rendering quirks).
  const display = value.length === 0 ? " " : value;
  return {
    type: "tableCell",
    content: [
      { type: "paragraph", content: [{ type: "text", text: display }] },
    ],
  };
}
function tableHeader(value: string): any {
  return {
    type: "tableHeader",
    content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
  };
}
function tableRow(...cells: any[]): any {
  return { type: "tableRow", content: cells };
}

// ── Value rendering ───────────────────────────────────────────────────

function renderValue(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

// ── Main entry point ──────────────────────────────────────────────────

export async function buildIterationIssueBody(
  input: IterationIssueBodyInput
): Promise<IterationIssueBody> {
  const client: DbLike = (input.client ?? defaultDb) as unknown as DbLike;

  // 1. Load the iteration with the data we need for title + body.
  //    WR-03: `isDeleted: false` matches the sibling count query at
  //    step 2 — a soft-deleted iteration must not be readable here
  //    either, otherwise the title can render "Iteration 8 of 3 failed"
  //    (N > M) as the count excludes deleted rows while the findFirst
  //    would otherwise still return them.
  const iteration = await client.testRunCaseIteration.findFirst({
    where: { id: input.iterationId, isDeleted: false },
    select: {
      id: true,
      rowIndex: true,
      label: true,
      valuesJson: true,
      ciExtended: true,
      testRunCase: {
        select: {
          id: true,
          testRunId: true,
          repositoryCase: { select: { id: true, name: true } },
          testRun: { select: { id: true, projectId: true } },
          dataSetSnapshot: { select: { parametersJson: true } },
        },
      },
    },
  });

  if (!iteration) {
    throw new Error(
      `buildIterationIssueBody: iteration ${input.iterationId} not found`
    );
  }

  const trc = iteration.testRunCase;
  const caseName: string = trc?.repositoryCase?.name ?? "Test case";
  const projectId: number = trc?.testRun?.projectId ?? 0;
  const runId: number = trc?.testRun?.id ?? 0;
  const testRunCaseId: number = trc?.id ?? 0;
  // The drill-down route's `?selectedCase=` param is consumed as the
  // RepositoryCases.id (matched against `data-row-id` on each case row);
  // the TestRunCases.id above is still used for the iteration `count`
  // query because that's the column it's the FK against.
  const repositoryCaseId: number = trc?.repositoryCase?.id ?? 0;
  const iterationNumber = iteration.rowIndex + 1;
  const isCiExtended: boolean = iteration.ciExtended === true;

  // 2. Total iteration count for the "of M" suffix on snapshot-born rows.
  const totalIterations = isCiExtended
    ? null
    : await client.testRunCaseIteration.count({
        where: {
          testRunCaseId,
          isDeleted: false,
        },
      });

  // 3. Title. Neutralized to "issue:" so the same prefill is reusable
  // for any result status the tester chooses inside Add Result (status
  // is picked in the form, not by this builder). Localized to the
  // viewer's locale so the issue body ships to the tracker in their
  // language; falls back to en-US when locale is unset.
  const locale = input.locale ?? "en_US";
  const title = await getServerTranslation(
    locale,
    isCiExtended
      ? "parameters.iterationIssueTitleCiExtended"
      : "parameters.iterationIssueTitleSnapshot",
    {
      n: iterationNumber,
      total: totalIterations ?? 0,
      caseName,
    }
  );

  // 4. Redact values per the viewer permission (D-13).
  const sensitive = trc
    ? (await sensitiveNamesByRunCase(client as never, [trc.id])).get(trc.id)
    : undefined;
  const paramSchema = parseParameterSchema(
    withSensitiveNames(
      trc?.dataSetSnapshot?.parametersJson,
      sensitive ?? new Set()
    )
  );
  const rawValues = (iteration.valuesJson ?? {}) as Record<string, unknown>;
  const displayValues = redactValues(
    rawValues,
    paramSchema,
    input.viewerCanReadSensitive
  );

  // 5. Build the TipTap doc.
  //    - paragraph: prose lead
  //    - table: parameter name → value
  //    - paragraph: deep link
  const content: any[] = [];

  const leadLabel = iteration.label ?? `Row ${iterationNumber}`;
  // Prose lead identifies the iteration without committing to a status
  // verb. Matches the neutralized title above so the prefill works for
  // any result status the tester selects in Add Result. The label is
  // embedded inline in the localized template (we lose the `code` mark
  // we previously applied to the label — Crowdin translators get a
  // single clean template per locale instead of two-part splits).
  const proseText = await getServerTranslation(
    locale,
    isCiExtended
      ? "parameters.iterationIssueProseCiExtended"
      : "parameters.iterationIssueProseSnapshot",
    {
      n: iterationNumber,
      total: totalIterations ?? 0,
      label: leadLabel,
    }
  );
  content.push(paragraph(text(proseText)));

  // Table: only when we have parameter values to render. CI-extended rows
  // (no snapshot) skip the table.
  const valueEntries = Object.entries(displayValues);
  if (!isCiExtended && valueEntries.length > 0) {
    const [paramHeader, valueHeader] = await Promise.all([
      getServerTranslation(
        locale,
        "parameters.iterationIssueTableHeaderParameter"
      ),
      getServerTranslation(locale, "common.fields.value"),
    ]);
    const rows: any[] = [];
    rows.push(tableRow(tableHeader(paramHeader), tableHeader(valueHeader)));
    for (const [name, value] of valueEntries) {
      rows.push(tableRow(tableCell(name), tableCell(renderValue(value))));
    }
    content.push({ type: "table", content: rows });
  }

  // Deep link. INT-05 embeds this URL in an external tracker's issue
  // body (Jira/GitHub/Azure DevOps), so a relative path can't resolve —
  // the link MUST be absolute. NEXTAUTH_URL is the canonical app origin.
  const origin =
    process.env.APP_URL || process.env.NEXTAUTH_URL ? getAppUrl() : null;
  const href = buildIterationDeepLink({
    projectId,
    runId,
    iterationNumber,
    repositoryCaseId,
    origin,
    resultRef: input.resultRef,
  });
  const deepLinkLabel = await getServerTranslation(
    locale,
    "parameters.iterationIssueDeepLinkLabel"
  );
  content.push(
    paragraph(text(deepLinkLabel, [{ type: "link", attrs: { href } }]))
  );

  return {
    title,
    description: { type: "doc", content },
  };
}
