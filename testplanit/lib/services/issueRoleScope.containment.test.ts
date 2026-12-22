// Unit-lane structural gate for HYG-01's read-side containment — the
// read-side mirror of PROV-06's write-side gate
// (lib/services/linkedIssueUpsert.containment.test.ts): same technique (a
// repo-wide structural search over tracked source, a reviewed allowlist
// with a written reason per entry, a throw-with-actionable-message before
// the final empty-array assertion), pointed at reads instead of writes.
// Co-located under lib/services/ so it runs inside `pnpm precommit`, the
// always-on unit lane — the read-side leak this gate defends against has
// no live-DB precondition, so gating it behind the slower CI database lane
// would let a regression sit uncaught for an entire review cycle.
//
// THE PATTERN TRAP: an earlier research pass grepped a flattened symbol
// name for the generated per-model list hook and found it nowhere in this
// codebase — that symbol does not exist here. The real shape is a dynamic
// property access: a shared client-queries object is indexed by the issue
// model's name at runtime, and a specific listing method (find-many,
// find-first, count, or group-by, in either its raw or its generated-hook
// form) is called off that property. A grep built against the flattened
// symbol silently matches zero of the real call sites and reports a false
// "clean" result while every real consumer keeps leaking. The two patterns
// below were confirmed against this codebase's actual consumers before
// being written here, and the pattern self-test further down re-confirms
// that on every run rather than trusting it once.
//
// THE COMMENT-TEXT TRAP (this file's own hazard): `git grep` cannot tell
// code from comment. A structural gate whose own explanatory comment
// reproduces the literal substring it greps for becomes a self-inflicted
// false positive — this happened for real on an earlier phase's write-side
// gate, when a "do NOT do this" comment reproduced the exact matched call
// shape. Every comment in this file describes forbidden shapes in prose;
// the two shapes themselves live only in the String.raw literals passed to
// gitGrep below, and nowhere else in this file.
//
// COVERAGE BOUNDARY: gitGrep below runs with cwd = process.cwd() (vitest's
// cwd for this package is testplanit/) and relative pathspecs, so it can
// never see packages/mcp-server — that surface is out of this gate's reach
// by construction, not by omission, and is covered by its own package
// tests instead. A dedicated assertion below asserts no hit path begins
// with "packages/", so this boundary stays visible in the gate itself
// rather than assumed.
//
// DYNAMIC-DISPATCH BLIND SPOT: a query executed by indexing a db client
// with a runtime-resolved model name (rather than spelling the model name
// in source text) is invisible to every pattern below, by construction —
// no regex over source text can see a property name that only exists at
// runtime. utils/drillDownQueryBuilders.ts's issue query is executed
// exactly this way, from the report-builder drill-down route. The only
// guard possible for a site like that is a content assertion that checks
// for the shared predicate by name rather than by call shape — see the
// per-file threshold table further down, which also covers a second file
// that IS grep-visible but has no behavioral test of its own.

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  ISSUE_ROLE_SCOPE_COLUMN,
  ISSUE_ROLE_SCOPE_SQL_DEFECT,
  ISSUE_ROLE_SCOPE_SQL_REQUIREMENT,
} from "./issueRoleScope";

interface GrepHit {
  file: string;
  line: string;
}

/**
 * Run `git grep -nE <pattern>` scoped to tracked *.ts/*.tsx files from
 * process.cwd() (vitest runs with cwd = testplanit/, so relative pathspecs
 * stay inside this package). git grep exits 1 when there are no matches —
 * that is a valid empty result, not a real failure, so it is caught here
 * rather than allowed to throw.
 */
function gitGrep(pattern: string): GrepHit[] {
  let raw = "";
  try {
    raw = execSync(`git grep -nE '${pattern}' -- '*.ts' '*.tsx'`, {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error: unknown) {
    const execError = error as { stdout?: string };
    raw = execError.stdout ?? "";
  }
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const match = /^(.+?):(\d+):/.exec(line);
      return match
        ? { file: match[1], line: match[2] }
        : { file: line, line: "?" };
    });
}

const TEST_PATH_MARKERS = ["__tests__/", ".test.ts", ".spec.ts", "e2e/"];

function isTestPath(filePath: string): boolean {
  return TEST_PATH_MARKERS.some((marker) => filePath.includes(marker));
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

// The two real call shapes this codebase actually uses for issue LISTING
// reads (find-many, find-first, count, group-by) — never the flattened
// hook-name symbol an earlier research pass grepped and found nothing for.
// Confirmed against components/issues/search-issues-dialog.tsx and
// app/[locale]/issues/page.tsx by direct read before being written here.
const RAW_ISSUE_READ_PATTERN = String.raw`\.issue\.(findMany|findFirst|count|groupBy)\(`;
const HOOK_ISSUE_READ_PATTERN = String.raw`\.issue\.use(FindMany|InfiniteFindMany|FindFirst|Count|GroupBy)\(`;

// The closure's descendant-arm separator — the SQL keyword that splits the
// requirement rollup's closure CTE's anchor half from its recursive-descent
// half. Exactly one occurrence is expected in the service file; a second
// would make every index-based position assertion below ambiguous about
// which half of the text a given index actually falls in.
const DESCENDANT_ARM_SEPARATOR = "UNION ALL";

// The predicates that ARE supposed to repeat in both the anchor and the
// descendant arm (matching the shipped, tested precedent this closure
// generalizes), plus the recursion depth cap. Asserting these are present
// turns "no role predicate here" into the actual invariant this gate
// exists to prove: the predicates that must repeat did repeat, and the one
// that must not, did not.
const PRESERVED_DESCENDANT_ARM_PREDICATES: Array<{
  needle: string;
  label: string;
}> = [
  { needle: '"projectId"', label: "the project-scoping column" },
  { needle: '"isDeleted"', label: "the soft-delete column" },
  { needle: "depth < 100", label: "the recursion depth cap" },
];

// ---------------------------------------------------------------------------
// Reviewed allowlist, bucketed by REASON. The bucket a file sits in is the
// reason it is allowed to read issues without the shared defect-scope
// predicate — a flat list would lose that. Every entry here was opened and
// read during this gate's construction, not added on the strength of an
// earlier plan's inventory alone.
// ---------------------------------------------------------------------------

// SCOPED — carries lib/services/issueRoleScope.ts's DEFECT_SCOPE_WHERE (or
// the opt-in includeRequirements toggle) at its query boundary. Verified by
// this file's own per-file occurrence-count table further down, not just by
// presence in this array.
const SCOPED_FILES = [
  "app/actions/searchIssues.ts",
  "components/issues/search-issues-dialog.tsx",
  "app/[locale]/issues/page.tsx",
  "app/[locale]/projects/issues/[projectId]/page.tsx",
  "app/[locale]/admin/issues/page.tsx",
  "lib/services/milestoneSummary.ts",
  "utils/reportUtils.ts",
  // Grep-invisible: its issue query is dispatched through a db client
  // indexed by a runtime-resolved model name, so it never appears as a hit
  // from either pattern above. Listed here defensively (if a future edit
  // ever added a directly-spelled call, this entry keeps it reviewed) and
  // guarded for real by the content-assertion table further down.
  "utils/drillDownQueryBuilders.ts",
  // Grep-visible but has no behavioral test of its own — the content
  // assertion further down is the only thing that would catch someone
  // quietly deleting the spread from inside an otherwise-intact call.
  "app/api/report-builder/project-health/route.ts",
  // Bulk case creation links the `issueIds` a caller passes (the Add Case
  // form's defect picker, via the staged-cases list) and spreads
  // DEFECT_SCOPE_WHERE plus projectId into its single issue findMany, so a
  // requirement id or a foreign project's id fails that case.
  "app/api/projects/[projectId]/cases/bulk-create/route.ts",
  // 25-08's load-all requirement list (26.2-05: rebuilt as a DataTable-based
  // tree-table, replacing the earlier react-arborist tree) spreads
  // REQUIREMENT_SCOPE_WHERE (the other half of this module's mirror pair,
  // not DEFECT_SCOPE_WHERE) into its single findMany call — verified by
  // direct read AND by RequirementsListView.test.tsx asserting on the
  // hook's actual `where` argument rather than by source grep alone.
  "app/[locale]/projects/requirements/[projectId]/RequirementsListView.tsx",
  // The requirement reports' filter-options endpoint (9-2) reads requirements
  // once to derive the Priority and Status menus. Spreads
  // REQUIREMENT_SCOPE_WHERE — the same half of the mirror pair as
  // RequirementsListView.tsx above — bounded to the projects the report can
  // anchor on. The rest of this module composes the traceability loader and
  // touches no db client; this options read is its only direct Issue query.
  "utils/requirementCoverageReportUtils.ts",
  // 25-10's detail panel spreads REQUIREMENT_SCOPE_WHERE into its single
  // useFindFirst call (the panel's own read of the selected row) — same
  // predicate, same reasoning as RequirementsListView.tsx above. Verified
  // by direct read; RequirementDetailPanel.test.tsx exercises the mocked
  // hook rather than asserting on the raw `where` argument, so this
  // allowlist entry is the primary guard against the spread being dropped.
  "app/[locale]/projects/requirements/[projectId]/RequirementDetailPanel.tsx",
  // 25-14's case-detail-side panel spreads REQUIREMENT_SCOPE_WHERE into its
  // single findMany call listing the requirements linked to a test case —
  // the deliberate inverse of Phase 23's defect-scoped case-detail
  // surfaces. Verified by direct read; LinkedRequirementsPanel.test.tsx
  // asserts on the mocked hook's own `where` argument for this query.
  "components/requirements/LinkedRequirementsPanel.tsx",
  // The CSV importer's `issues` column resolves issue NAMES, which makes it
  // a listing read wearing an identity lookup's clothes: `Issue.name` is
  // unique across neither projects nor row kinds, so an unscoped match
  // linked a case to a requirement — or to another project's issue — on a
  // name collision alone. Scoped to defects and to the importing project.
  // This is the only issue read the importer performs, which is why
  // app/api/repository/import/route.ts no longer carries a read exemption.
  "lib/services/importCaseIssueLinks.ts",
  // The batch half of that same `issues` column, added when the importer
  // learned to resolve unknown cells as tracker keys. Both of its reads carry
  // the defect scope for the same reason its sibling above does, and the
  // second one is the whole point: a key that resolves through the tracker to
  // a REQUIREMENT row is refused rather than linked, because `replaceExisting`
  // clears only the defect links this column authored, so a requirement link
  // written here is one no later import could clear. The file's own unit test
  // exercises that refusal through a mocked client that returns null either
  // way, so it would still pass if the spread were dropped — the threshold
  // entry further down is the real guard.
  "lib/services/importIssueKeyResolution.ts",
  // The alert evaluator's "issues opened from a run" metric counts the
  // defects linked to a run's results; a requirement linked to a result
  // (traceability) is not something that was opened from the run, so the
  // single count call spreads DEFECT_SCOPE_WHERE. Its unit test mocks the
  // count, so the occurrence floor further down is the guard.
  "lib/services/alertEvaluation.ts",
  // 26-08's traceability matrix loader spreads REQUIREMENT_SCOPE_WHERE (the
  // other half of this module's mirror pair, not DEFECT_SCOPE_WHERE) into
  // its single findMany call reading requirement names and parents for
  // path-building — same predicate, same reasoning as the requirements
  // tree/detail-panel entries above it. Verified by direct read; this
  // file's own route.test.ts asserts on the loader's actual output
  // (requirement rows plus the null-case gap row), not by source grep
  // alone.
  "lib/services/requirementTraceability.ts",
  // The addressable-requirement routes and the breadcrumb's ancestor loader.
  // All three spread REQUIREMENT_SCOPE_WHERE into their single issue read —
  // verified by direct read of each: the project-scoped route also pins
  // `projectId`, the short route resolves by id alone (the predicate is what
  // stops a defect id, or another project's requirement, resolving through
  // it), and the ancestors hook reads names/parents for path-building, the
  // same shape and reasoning as requirementTraceability.ts above.
  "app/[locale]/projects/requirements/[projectId]/[requirementId]/page.tsx",
  "app/[locale]/requirement/[requirementId]/page.tsx",
  "hooks/useRequirementAncestors.ts",
  // The report builder's share-redirect hydration resolves display labels
  // for requirement-scope ids restored from the URL. Spreads
  // REQUIREMENT_SCOPE_WHERE into its single useFindMany — the ids come
  // straight from the URL, so the predicate is what stops a crafted link
  // from resolving a defect's name/title into the scope picker. Verified
  // by direct read; display-only either way, since the report routes
  // scope their own reads server-side.
  "components/reports/ReportBuilder.tsx",
  // The gap report's "Generate Test Cases" seed fetch: resolves the clicked
  // gap row's requirement into the generation wizard's seed. Spreads
  // REQUIREMENT_SCOPE_WHERE AND pins projectId into its single useFindFirst
  // — the row id comes from report data that may be stale, so the predicate
  // is what stops it resolving a defect, or another project's issue, into
  // the seed. Verified by direct read; RequirementGapGenerateCases.test.tsx
  // asserts on the mocked hook's own `where` argument for this query.
  "components/reports/RequirementGapGenerateCases.tsx",
  // 27-09's LINK-03 reference picker forks components/issues/search-issues-dialog.tsx
  // wholesale (D-09/D-12) and inherits its exact DEFECT_SCOPE_WHERE /
  // includeRequirements toggle at the same query boundary, unchanged by the
  // fork. Verified by direct read (the fork is a copy plus a reviewed,
  // narrow set of edits — see the file's own header comment); this file's
  // own containment gate below (the threshold table) is the only guard
  // against the spread being silently dropped, since the fork has no
  // dedicated where-argument assertion of its own (RequirementReferencesPanel.test.tsx
  // exercises the fork only as a mocked child).
  "components/issues/requirement-reference-search-dialog.tsx",
];

// ROLE-AWARE BY DESIGN — queries the role explicitly, in both directions,
// because the surface's whole purpose is to preview how many rows move
// across the requirement/defect line. Scoping it to defects-only would make
// half of it always report zero.
const ROLE_AWARE_BY_DESIGN_FILES = [
  "app/[locale]/projects/settings/[projectId]/integrations/requirements-config-settings.tsx",
];

// EXEMPT — the caller already named the exact rows it wants by id (or by an
// externally-synced key acting as an id), so the requirement/defect
// distinction does not apply: resolving a row the caller already identified
// is not a listing operation that could leak an unintended row kind.
const EXEMPT_IDENTITY_LOOKUP_FILES = [
  "app/api/issues/[issueId]/link/route.ts",
  "app/api/issues/[issueId]/unlink/route.ts",
  // The read-only form of the issue picker: shows the issues an item is
  // linked to, by the ids the form already holds.
  "components/issues/UnifiedIssueManager.tsx",
  // The per-issue classification override route: resolves ONE row the
  // caller addressed by id (project-pinned), and deliberately WITHOUT the
  // requirement-role predicate — its whole purpose is moving that row
  // across the requirement/defect line, so the promotion direction must
  // reach a row that is not a requirement yet.
  "app/api/projects/[projectId]/requirements/[issueId]/override/route.ts",
  "app/api/issues/counts/route.ts",
  "app/api/issues/projects/route.ts",
  "app/api/llm/magic-select-cases/route.ts",
  "app/api/repository-cases/view-options/route.ts",
  "app/api/sessions/[sessionId]/summary/route.ts",
  "lib/repositoryCaseFacetCounts.ts",
  "lib/services/jira-link-service.ts",
  "lib/webhooks/services/applyInboundIssueUpdate.ts",
  // The Draft cases webhook action resolves the one issue its job names by
  // id, narrowed to issues the rule's project can see; a draft can be asked
  // for on either row kind, so no role predicate applies.
  "lib/webhooks/actions/draftCases.ts",
  // The Update test cases webhook action resolves the one issue its job
  // names the same way; test cases can be linked to either row kind, so no
  // role predicate applies.
  "lib/webhooks/actions/updateCases.ts",
  // "Suggest again" resolves the issue a suggested change was made for, by
  // the id stored on that suggestion; either row kind can have one.
  "lib/services/caseUpkeep/regenerate.ts",
  // Result comments resolve, by id, the issues a completed run's case,
  // result and run links name, to learn where each one lives in the
  // tracker. Results are posted on either row kind: the tests of a
  // requirement and the retest of a defect both belong on their issue.
  "lib/integrations/services/ResultCommentService.ts",
  "components/issues/DeferredIssueManager.tsx",
  "components/issues/ManageSimpleUrlIssues.tsx",
  "components/search/FacetedSearchFilters.tsx",
  "app/[locale]/projects/repository/[projectId]/AddResultModal.tsx",
  "app/[locale]/projects/repository/[projectId]/[caseId]/[version]/page.tsx",
  // "Load values from version" in the case edit form: resolves the issue ids
  // a version snapshot recorded for this case, by id, to find which of them
  // the Issues field can still hold (not deleted, owned by an integration).
  // Either row kind applies, as it does for that field's own seed
  // (pickerOwnedIssueIds): a requirement synced from a tracker is a link the
  // picker owns too.
  "app/[locale]/projects/repository/[projectId]/[caseId]/TestCaseDetailsView.tsx",
  // Fetches project-wide, but the result is used ONLY as a name lookup for
  // ids already present in local component state (the same file's
  // linked-issue-id map over the fetched list) — confirmed by reading both
  // sites, not assumed from an earlier inventory.
  "app/[locale]/projects/sessions/[projectId]/AddSessionModal.tsx",
  // Reads issue records for an LLM prompt through a cast client, scoped to
  // the test run's own linked-issue id set — the caller already named the
  // specific rows.
  "workers/magicSelectWorker.ts",
  // Narrows a caller-supplied id list to the issues the user may read,
  // through the policy client and selecting ids only. Either row kind can
  // be named, so no role predicate applies.
  "lib/services/projectAccess.ts",
  // Phase 25's four requirement routes (reparent, delete-subtree, restore,
  // detach) each resolve the addressed row by id via baseDb.issue.findFirst
  // before authorizing/operating on it — an identity lookup, same reasoning
  // as every other entry in this bucket. Unlike most of this bucket, each
  // call site ALSO spreads REQUIREMENT_SCOPE_WHERE (defense-in-depth per
  // T-25-05-03: a route addressed at a non-requirement Issue id must 404,
  // not silently operate on a defect row), so these are strictly more
  // scoped than a bare identity lookup, not less.
  "app/api/projects/[projectId]/requirements/[issueId]/reparent/route.ts",
  "app/api/projects/[projectId]/requirements/[issueId]/delete-subtree/route.ts",
  "app/api/projects/[projectId]/requirements/[issueId]/restore/route.ts",
  "app/api/projects/[projectId]/requirements/[issueId]/detach/route.ts",
  // 26-07's covering-case drill-down resolves the addressed requirement by
  // id via baseDb.issue.findFirst before authorizing the drill-down — an
  // identity lookup, same reasoning as every other entry in this bucket.
  // Like its four siblings immediately above, it ALSO spreads
  // REQUIREMENT_SCOPE_WHERE and binds projectId, so the lookup is strictly
  // more scoped than a bare identity lookup, not less. This entry records
  // the reason; the route's own tests (both 404 pre-check halves
  // mutation-proven RED and reverted) are what prove the predicate is
  // still there.
  "app/api/projects/[projectId]/requirements/[issueId]/covering-cases/route.ts",
  // 28-10's descendant-count route resolves the addressed requirement by id
  // via baseDb.issue.findFirst before authorizing the subtree count -- an
  // identity lookup, same reasoning as every other entry in this bucket.
  // Like its Phase 25/26 siblings above, it ALSO spreads
  // REQUIREMENT_SCOPE_WHERE and binds projectId, so the lookup is strictly
  // more scoped than a bare identity lookup, not less. This entry records
  // the reason; the route's own test (the 404 pre-check's `where` argument
  // assertion, mutation-proven RED and reverted) is what proves the
  // predicate is still there.
  "app/api/projects/[projectId]/requirements/[issueId]/descendant-count/route.ts",
  // The ancestors route resolves the addressed requirement by id via
  // baseDb.issue.findFirst before returning its breadcrumb chain -- the same
  // identity lookup its descendant-count sibling directly above performs,
  // and it ALSO spreads REQUIREMENT_SCOPE_WHERE and binds projectId, so it
  // is strictly more scoped than a bare identity lookup. The chain itself is
  // built by `getRequirementAncestorChain`, raw SQL that carries the role
  // and project predicates in its own recursive walk -- never through the
  // ORM. This entry records the reason; the route's own test asserts the
  // 404 pre-check's `where` argument still carries the predicate.
  "app/api/projects/[projectId]/requirements/[issueId]/ancestors/route.ts",
  // 27-07's manual-traceability-reference POST route resolves two rows by
  // id via baseDb.issue.findFirst before authorizing the attach: the
  // requirement's own identity pre-check (which ALSO spreads
  // REQUIREMENT_SCOPE_WHERE, same reasoning as the four Phase 25 routes
  // and covering-cases above) and, for an internal pick, the referenced
  // issue's own identity + projectId lookup (unscoped by design -- a
  // reference may point at either row kind, D-09/D-10 "reference means
  // related ticket", so REQUIREMENT_SCOPE_WHERE would wrongly reject a
  // defect-typed reference target). Both are identity lookups on an
  // already-addressed id, never a listing read.
  "app/api/projects/[projectId]/requirements/[issueId]/references/route.ts",
  // 27-07's manual-traceability-reference DELETE route shares the POST
  // route's exact requirement identity pre-check (bound to projectId and
  // spread with REQUIREMENT_SCOPE_WHERE) so the two halves of the feature
  // can never disagree about who may edit references — same reasoning as
  // the entry immediately above.
  "app/api/projects/[projectId]/requirements/[issueId]/references/[referencedIssueId]/route.ts",
];

// EXEMPT — milestone membership legitimately spans both row kinds (an Epic
// can be a milestone member and a requirement at once — a perpendicular
// design axis, not a leak). MilestoneIssueManager.tsx, the picker caller
// that opts a milestone member picker IN to seeing requirement rows, never
// appears in either grep pattern above — it only forwards a prop into
// search-issues-dialog.tsx, it never queries directly — so it has no entry
// here. This note exists so a future reader auditing that opt-in prop does
// not go looking for a missing allowlist line.
const EXEMPT_MILESTONE_MEMBERSHIP_FILES = [
  "app/api/report-builder/drill-down/route.ts",
];

// EXEMPT — resolves rows by an externally-synced key against a tracker's
// own result set, the same identity-lookup reasoning as the bucket above,
// kept separate because the identifier is a tracker key rather than a
// local numeric id.
const EXEMPT_EXTERNAL_KEY_LOOKUP_FILES = [
  "app/api/integrations/jira/search/route.ts",
  "app/api/integrations/jira/test-info/route.ts",
  // The Jira panel's on-expand companion to test-info: the same tracker-key
  // lookup (shared panelIssueWhere), reading only the issue's run links to
  // confirm the requested run belongs to it before returning that run's
  // cases. Kind-agnostic for the same reason as test-info: the panel shows
  // whatever row holds the Jira issue.
  "app/api/integrations/jira/test-run-cases/route.ts",
  // Resolves a caller-supplied tracker key to the one row that holds it, so
  // the API, the MCP server, and the import can attach a ticket without a
  // human opening it in the UI first. Deliberately kind-agnostic on both
  // reads: the key names a specific ticket, and the row the tracker owns for
  // it is the answer whichever kind that row happens to be — narrowing to
  // defects here would report a real, resolvable key as missing. Row-kind
  // policy belongs to the callers, and the one caller that has such a policy
  // (importIssueKeyResolution.ts, defects-only) applies it to this module's
  // result rather than asking it to pre-filter. Its second read is the
  // cross-project probe that turns a silent miss into a named owner, which
  // must see every row for the same reason.
  "lib/services/resolveIssueKeys.ts",
  // Impact Analysis's ticket lookup: resolves keys found in commit messages
  // to the rows that already hold them, matched on `externalKey` exactly or
  // by the trailing `#<number>` that number-keyed trackers store, and only
  // among rows that already have a linked case in the project — a commit
  // names a specific ticket, never a row kind. Deliberately kind-agnostic:
  // a case linked to a requirement that a commit implements is exactly the
  // case the analysis exists to surface, so narrowing to defects would drop
  // the stronger half of the signal. Never creates rows (unlike
  // resolveIssueKeys.ts above), and its second read is the case-link join,
  // not an Issue read.
  "lib/services/impact/issueKeys.ts",
  // Impact Analysis's ticket-scan importer. Its two reads answer "does the
  // integration already hold this key?" before asking the tracker: one
  // matches the keys named in commits on `externalKey`/`externalId` for the
  // integration (any project — one local row per tracker ticket, and a case
  // in any project links to it), the other lists the key prefixes the
  // integration already holds as the fallback for a tracker whose project
  // list cannot be read. Both are identity checks on externally-synced keys
  // that select nothing for display; narrowing to defects would re-fetch a
  // requirement row the integration already has and then refuse it.
  "lib/services/repoCacheRefreshService.ts",
  // reconnectUnlinkedIssue: before a writer adds a record for a tracker
  // issue, finds the one a deleted integration left behind, matched on the
  // exact tracker URL plus the id or key, among rows with no integration.
  // It selects only the id, to attach that row to the integration doing the
  // write. Deliberately kind-agnostic: the URL names a specific ticket, and
  // a requirement left behind is reconnected the same way a defect is, so
  // narrowing to either kind would create the duplicate this read exists to
  // prevent.
  "lib/services/linkedIssueUpsert.ts",
];

// EXEMPT — ingestion and import must see every row kind, or importing (or
// re-syncing) a project would silently drop rows.
const EXEMPT_INGESTION_IMPORT_FILES = [
  "lib/integrations/services/SyncService.ts",
  // Its search method doubles as the SIMPLE_URL import enumerator that
  // SyncService pages through — scoping it would stop importing rows, not
  // just narrow a picker.
  "lib/integrations/adapters/SimpleUrlAdapter.ts",
  "lib/services/testCaseImport.ts",
  // The generation wizard's Stage action: the same id + project-scoped
  // lookup of the seeded issue the importer makes (the seeded flows link
  // requirements and defects alike), so the staged case carries the link
  // the imported one would.
  "lib/services/generatedCaseStaging.ts",
  "workers/testmoImport/issueImports.ts",
  "services/imports/qase/runQaseIssues.ts",
];

// EXEMPT — requirement-scoped by design: this module builds the
// requirement hierarchy's own parent/child map, so it necessarily reads
// across both row kinds to walk the tree it is building.
//
// hooks/useIssuePermission.ts is scoped to requirements in the plain sense:
// it asks which of the ids a form holds are requirements, with
// REQUIREMENT_SCOPE_WHERE, and returns ids only.
const EXEMPT_REQUIREMENT_SCOPED_FILES = [
  "lib/services/requirementHierarchy.ts",
  "hooks/useIssuePermission.ts",
];

// SCOPED BY ITS CALLER — this hook holds no scope of its own by design. It
// serves the three issue list pages' filter dropdowns and takes a
// `scopeWhere` it spreads into every one of its groupBy `where` clauses, and
// all three call sites pass `DEFECT_SCOPE_WHERE` (the project page also
// passes its project filter). The predicate therefore lives at the call
// sites, which the content-assertion table further down pins by count, not
// in here. Hard-coding a scope in the hook would be wrong the moment a
// requirement-side filter bar wants the same option lists.
const EXEMPT_CALLER_SCOPED_FILES = ["hooks/useIssueFilterOptions.ts"];

// EXEMPT — the search index must contain every row kind so the in-app role
// filter (a query-time facet against the indexed isRequirement field, not a
// row-kind exclusion at index time) has something to filter against.
// Paired with the "bulk indexer is not scoped" assertion further down,
// which makes the same reasoning structural from the other direction.
const EXEMPT_SEARCH_INDEX_FILES = [
  "services/issueSearch.ts",
  "scripts/reindexAllEntities.ts",
];

// EXEMPT — reads a tracker's status vocabulary, not rows: the distinct
// status names the project's synced issues carry, offered as suggestions for
// a webhook action's status filter. Actions act on tracker issues of either
// row kind (a "requirements only" filter narrows them later), so a
// defect-only read would hide the statuses requirements use.
const EXEMPT_TRACKER_VOCABULARY_FILES = [
  "app/[locale]/projects/settings/[projectId]/webhooks/webhook-action-tracker-filter.tsx",
];

// EXEMPT — an integrity check on a write, not a listing: before a write that
// would unlink issues from test runs, the plugin reads the rows that write
// itself selects (its own `where`) and nothing but their ids and the completed
// runs linked to them. Nothing is returned to a caller, and the rule it
// applies (a completed run keeps its issue links) holds for a requirement and
// a defect alike, so narrowing the read to one row kind would leave the other
// unprotected.
//
// The Issues permission check belongs here too: before a write that attaches
// or detaches issues, it asks whether the issues the write names are
// requirements, whose links follow the permission of what they are attached
// to. It reads the rows the write names and nothing but that flag, and
// returns no issue to a caller.
const EXEMPT_WRITE_GUARD_FILES = [
  "lib/zenstack-plugins/completedRunLinksPlugin.ts",
  "lib/services/issueAccess.ts",
  "lib/services/forge-jira-auth.ts",
  "app/api/integrations/jira/link-issue/route.ts",
];

const ALL_ALLOWED_FILES = [
  ...SCOPED_FILES,
  ...ROLE_AWARE_BY_DESIGN_FILES,
  ...EXEMPT_IDENTITY_LOOKUP_FILES,
  ...EXEMPT_MILESTONE_MEMBERSHIP_FILES,
  ...EXEMPT_EXTERNAL_KEY_LOOKUP_FILES,
  ...EXEMPT_INGESTION_IMPORT_FILES,
  ...EXEMPT_REQUIREMENT_SCOPED_FILES,
  ...EXEMPT_CALLER_SCOPED_FILES,
  ...EXEMPT_SEARCH_INDEX_FILES,
  ...EXEMPT_TRACKER_VOCABULARY_FILES,
  ...EXEMPT_WRITE_GUARD_FILES,
];

describe("Issue read-scope containment (HYG-01, structural)", () => {
  it("every issue read call site is either scoped, opt-in, or exempt with a written reason", () => {
    const hits = [
      ...gitGrep(RAW_ISSUE_READ_PATTERN),
      ...gitGrep(HOOK_ISSUE_READ_PATTERN),
    ].filter((hit) => !isTestPath(hit.file));

    // This gate's reach stops at this package: gitGrep runs with a
    // cwd-relative pathspec, so a hit whose path begins with "packages/"
    // would mean that scoping assumption no longer holds.
    const packageHits = hits.filter((hit) => hit.file.startsWith("packages/"));
    expect(packageHits).toEqual([]);

    const offenders = hits.filter(
      (hit) => !ALL_ALLOWED_FILES.includes(hit.file)
    );

    if (offenders.length > 0) {
      const offenderList = offenders
        .map((hit) => `${hit.file}:${hit.line}`)
        .join(", ");
      throw new Error(
        `Found unreviewed Issue read(s) outside the reviewed allowlist: ${offenderList}. ` +
          "Scope the query with DEFECT_SCOPE_WHERE / REQUIREMENT_SCOPE_WHERE " +
          "(lib/services/issueRoleScope.ts), or add the file to the correct " +
          "bucket array in this file with a written reason after review."
      );
    }
    expect(offenders).toEqual([]);
  });

  it("the grep patterns match the real ZenStack hook call shape", () => {
    const rawHits = gitGrep(RAW_ISSUE_READ_PATTERN).filter(
      (hit) => !isTestPath(hit.file)
    );
    const hookHits = gitGrep(HOOK_ISSUE_READ_PATTERN).filter(
      (hit) => !isTestPath(hit.file)
    );
    const rawFiles = new Set(rawHits.map((hit) => hit.file));
    const hookFiles = new Set(hookHits.map((hit) => hit.file));

    const likelyWrongPattern =
      "matched far fewer issue read sites than this codebase actually has. " +
      "That almost certainly means the pattern no longer matches the " +
      "codebase's real call shape (see the flattened-symbol trap this gate " +
      "exists to close), not that the codebase shrank.";

    if (rawHits.length < 40 || !rawFiles.has("utils/reportUtils.ts")) {
      throw new Error(
        `Raw-shape pattern ${likelyWrongPattern} Expected at least 40 ` +
          `non-test hits including utils/reportUtils.ts; got ${rawHits.length} ` +
          `hits across ${rawFiles.size} files.`
      );
    }
    if (
      hookHits.length < 15 ||
      !hookFiles.has("components/issues/search-issues-dialog.tsx")
    ) {
      throw new Error(
        `Hook-shape pattern ${likelyWrongPattern} Expected at least 15 ` +
          "non-test hits including components/issues/search-issues-dialog.tsx; " +
          `got ${hookHits.length} hits across ${hookFiles.size} files.`
      );
    }

    expect(rawHits.length).toBeGreaterThanOrEqual(40);
    expect(hookHits.length).toBeGreaterThanOrEqual(15);
  });

  it("every scoped consumer carries the shared defect-scope predicate", () => {
    // A MINIMUM, not an exact count: an exact count breaks on a legitimate
    // second use, and that failure looks identical to a real regression —
    // which teaches people to edit thresholds reflexively instead of
    // reading what changed. A floor only fails on removal, which is the
    // thing actually worth failing on. Every minimum below is the real
    // occurrence count of the shared predicate token in the file as of
    // this gate's construction (one import line plus one use per query
    // site) — verified by direct count, not copied from an earlier plan's
    // summary without checking.
    const thresholds: Array<{ file: string; minimum: number; reason: string }> =
      [
        {
          file: "components/issues/search-issues-dialog.tsx",
          minimum: 2,
          reason:
            "1 import + 1 conditional spread guarding the opt-in includeRequirements toggle",
        },
        {
          file: "app/actions/searchIssues.ts",
          minimum: 2,
          reason:
            "1 import + 1 spread into the shared findMany/count where object",
        },
        {
          file: "app/[locale]/issues/page.tsx",
          minimum: 3,
          reason:
            "1 import + 1 scopeWhere handed to useIssueFilterOptions + 1 entry in the issuesWhere builder's conditions array. Was 4 while this page ran its own two useGroupBy calls; those collapsed into the shared hook, which holds no scope of its own",
        },
        {
          file: "app/[locale]/projects/issues/[projectId]/page.tsx",
          minimum: 3,
          reason:
            "1 import + 1 scopeWhere handed to useIssueFilterOptions (alongside the project filter) + 1 entry in the issuesWhere builder's conditions array. Was 4 while this page ran its own two useGroupBy calls",
        },
        {
          file: "app/[locale]/admin/issues/page.tsx",
          minimum: 3,
          reason:
            "1 import + 1 scopeWhere handed to useIssueFilterOptions + 1 entry in the issuesWhere builder's conditions array. Raised from 2: at that floor the builder could silently lose its predicate and still pass, which is exactly what happened when the builder was rewritten from a flat object into a conditions array",
        },
        {
          file: "lib/services/milestoneSummary.ts",
          minimum: 2,
          reason:
            "1 import + 1 spread in getMilestoneLinkedIssues's where object",
        },
        {
          file: "utils/reportUtils.ts",
          minimum: 12,
          reason:
            "1 import + 1 use in findProjectIssues + 10 uses across the file's cross-project raw call sites — this file's named under-fix trap, so the floor is deliberately high",
        },
        {
          file: "utils/drillDownQueryBuilders.ts",
          minimum: 2,
          reason:
            "1 import + 1 use in buildIssuesQuery's base where — the ONLY guard this file has, since its query executes through a dynamically-indexed model property invisible to both grep patterns above",
        },
        {
          file: "app/api/report-builder/project-health/route.ts",
          minimum: 3,
          reason:
            "1 import + 2 uses (issue-creator distribution, issue-date series) — this route has no test file of its own, so this is the only guard against a silent regression",
        },
        {
          file: "app/api/projects/[projectId]/cases/bulk-create/route.ts",
          minimum: 2,
          reason:
            "1 import + 1 use in the issueIds existence check — the route's unit test mocks issue.findMany, so only this floor keeps the defect scope on the query",
        },
        {
          file: "lib/services/alertEvaluation.ts",
          minimum: 2,
          reason:
            "1 import + 1 use in the run-issue count behind the 'issues opened from a run' alert metric — its unit test mocks issue.count, so only this floor keeps the defect scope on the query",
        },
        {
          file: "components/issues/requirement-reference-search-dialog.tsx",
          minimum: 2,
          reason:
            "1 import + 1 conditional spread guarding the opt-in includeRequirements toggle — inherited unchanged from the search-issues-dialog.tsx fork source",
        },
        {
          file: "lib/services/importIssueKeyResolution.ts",
          minimum: 3,
          reason:
            "1 import + 1 use in the local name lookup + 1 use in the post-resolution re-read that refuses to link a requirement. Its own unit test mocks the client to return null on that re-read either way, so the test passes with or without the predicate — this floor is what actually holds the refusal in place",
        },
      ];

    for (const { file, minimum, reason } of thresholds) {
      const content = readFileSync(file, "utf8");
      const actual = countOccurrences(content, "DEFECT_SCOPE_WHERE");
      if (actual < minimum) {
        throw new Error(
          `${file} contains ${actual} occurrence(s) of DEFECT_SCOPE_WHERE; ` +
            `expected at least ${minimum} (${reason}). ` +
            "A count below the floor means a query site lost its scope predicate — " +
            "restore it, or update this threshold only after confirming by reading the file " +
            "that a site was legitimately removed."
        );
      }
      expect(actual).toBeGreaterThanOrEqual(minimum);
    }
  });

  it("the raw-SQL coverage query mirrors the shared predicate literally", () => {
    // Imports the SQL mirror from the shared module rather than retyping
    // it — importing is the entire mechanism that keeps the TypeScript
    // where-object form and the raw-SQL form from drifting apart across a
    // future column rename.
    const file = "utils/issueTestCoverageUtils.ts";
    const content = readFileSync(file, "utf8");
    const occurrences = countOccurrences(content, ISSUE_ROLE_SCOPE_SQL_DEFECT);

    if (occurrences !== 1) {
      throw new Error(
        `${file} contains ${occurrences} occurrence(s) of the raw-SQL defect-scope ` +
          "mirror exported as ISSUE_ROLE_SCOPE_SQL_DEFECT from lib/services/issueRoleScope.ts; " +
          "expected exactly 1. If the discriminator column was renamed, update BOTH the " +
          "SQL fragment in issueRoleScope.ts and this file's raw query in the same commit."
      );
    }
    expect(occurrences).toBe(1);
  });

  it("both Elasticsearch document call sites write the requirement role", () => {
    const searchFile = "services/issueSearch.ts";
    const searchContent = readFileSync(searchFile, "utf8");
    const roleAssignments = countOccurrences(
      searchContent,
      "isRequirement: issue.isRequirement"
    );

    // One shared document builder writes the role; a second literal would
    // be a writer that can drift from it.
    if (roleAssignments !== 1) {
      throw new Error(
        `${searchFile} writes the requirement role in ${roleAssignments} document ` +
          "literal(s); expected exactly 1 (buildIssueDocument, shared by indexIssue and " +
          "syncProjectIssuesToElasticsearch). A second literal means a writer bypasses the " +
          "shared builder and the live index and the app's role filter can disagree — " +
          "route it through buildIssueDocument, or investigate why a second writer exists."
      );
    }
    expect(roleAssignments).toBe(1);

    // ...and both writers go through it: the definition plus two call sites.
    const builderUses = countOccurrences(searchContent, "buildIssueDocument(");
    if (builderUses !== 3) {
      throw new Error(
        `${searchFile} mentions buildIssueDocument( ${builderUses} time(s); expected exactly 3 ` +
          "(its definition, the indexIssue call and the syncProjectIssuesToElasticsearch call). " +
          "A writer that stopped calling it builds its own document and can drift."
      );
    }
    expect(builderUses).toBe(3);

    // The bulk indexer's own source query must NOT carry the defect-scope
    // predicate: the index has to contain every row kind so the in-app
    // role filter (a query-time facet against the indexed field, not a
    // row-kind exclusion at index time) has something to filter against.
    // Scoping this query would silently drop every requirement row from
    // search results.
    const bulkScopedOccurrences = countOccurrences(
      searchContent,
      "DEFECT_SCOPE_WHERE"
    );
    if (bulkScopedOccurrences !== 0) {
      throw new Error(
        `${searchFile} references DEFECT_SCOPE_WHERE ${bulkScopedOccurrences} time(s); ` +
          "expected 0. Scoping the bulk indexer's source query to defects only would " +
          "remove every requirement row from the search index, breaking the role filter " +
          "this phase enabled — this file indexes every row kind by design."
      );
    }
    expect(bulkScopedOccurrences).toBe(0);

    const mappingFile = "services/unifiedElasticsearchService.ts";
    const mappingContent = readFileSync(mappingFile, "utf8");
    const mappingDeclarations = countOccurrences(
      mappingContent,
      'isRequirement: { type: "boolean" as const }'
    );
    if (mappingDeclarations !== 1) {
      throw new Error(
        `${mappingFile} declares the isRequirement field ${mappingDeclarations} time(s) ` +
          "in ENTITY_MAPPINGS; expected exactly 1 (the ISSUE entity's mapping)."
      );
    }
    expect(mappingDeclarations).toBe(1);
  });

  it("the requirement rollup anchors on the shared requirement predicate exactly once", () => {
    const file = "lib/services/requirementCoverage.ts";
    const content = readFileSync(file, "utf8");

    const mirrorOccurrences = countOccurrences(
      content,
      ISSUE_ROLE_SCOPE_SQL_REQUIREMENT
    );
    if (mirrorOccurrences !== 1) {
      throw new Error(
        `${file} contains ${mirrorOccurrences} occurrence(s) of the raw-SQL requirement-scope ` +
          "mirror exported as ISSUE_ROLE_SCOPE_SQL_REQUIREMENT from lib/services/issueRoleScope.ts; " +
          "expected exactly 1, on the closure's anchor. A second occurrence usually means the " +
          "predicate was copied onto the recursive descendant arm as well, which silently stops " +
          "the rollup at the first non-requirement node in every subtree — while every other " +
          "test in this repository stays green."
      );
    }
    expect(mirrorOccurrences).toBe(1);

    const separatorOccurrences = countOccurrences(
      content,
      DESCENDANT_ARM_SEPARATOR
    );
    if (separatorOccurrences !== 1) {
      throw new Error(
        `${file} contains ${separatorOccurrences} occurrence(s) of the closure's descendant-arm ` +
          "separator; expected exactly 1. A second occurrence would make every position " +
          "assertion in this test ambiguous about which half of the text a given index falls in."
      );
    }
    expect(separatorOccurrences).toBe(1);

    const mirrorIndex = content.indexOf(ISSUE_ROLE_SCOPE_SQL_REQUIREMENT);
    const separatorIndex = content.indexOf(DESCENDANT_ARM_SEPARATOR);
    if (!(mirrorIndex < separatorIndex)) {
      throw new Error(
        `${file}'s requirement-scope mirror occurs at index ${mirrorIndex}, which is not before ` +
          `the descendant-arm separator at index ${separatorIndex}. The mirror belongs on the ` +
          "closure's anchor, which is defined before the separator that introduces the " +
          "recursive descendant arm — its predicate must apply only to the row set the anchor " +
          "selects, never to every row reachable from it."
      );
    }
    expect(mirrorIndex).toBeLessThan(separatorIndex);
  });

  it("the requirement rollup's recursive descendant walk carries no requirement-role predicate", () => {
    const file = "lib/services/requirementCoverage.ts";
    const content = readFileSync(file, "utf8");
    const separatorIndex = content.indexOf(DESCENDANT_ARM_SEPARATOR);
    if (separatorIndex === -1) {
      throw new Error(
        `${file} does not contain the closure's descendant-arm separator at all; the rollup's ` +
          "recursive structure may have changed shape and this gate needs to be re-derived " +
          "against the new text."
      );
    }
    const descendantArm = content.slice(separatorIndex);

    const roleOccurrences = countOccurrences(
      descendantArm,
      ISSUE_ROLE_SCOPE_COLUMN
    );
    if (roleOccurrences !== 0) {
      throw new Error(
        `${file}'s text from the descendant-arm separator onward contains ${roleOccurrences} ` +
          "occurrence(s) of the shared role discriminator column name. Adding a role filter to " +
          "the descendant walk makes a requirement silently stop counting any case linked " +
          "through an intermediate node beneath it, while every other test in this repository " +
          "stays green — remove it from the descendant arm; the predicate belongs on the anchor " +
          "only."
      );
    }
    expect(roleOccurrences).toBe(0);

    for (const { needle, label } of PRESERVED_DESCENDANT_ARM_PREDICATES) {
      const preservedOccurrences = countOccurrences(descendantArm, needle);
      if (preservedOccurrences === 0) {
        throw new Error(
          `${file}'s text from the descendant-arm separator onward is missing ${label}. This ` +
            "test exists to prove the two predicates that are supposed to repeat in both arms " +
            "did repeat, and the one that must not, did not — a missing predicate here would " +
            "let this test trivially pass on a broken descendant arm, not only a correct one."
        );
      }
      expect(preservedOccurrences).toBeGreaterThan(0);
    }
  });

  // 26-08: RequirementsListView.tsx / RequirementDetailPanel.tsx /
  // LinkedRequirementsPanel.tsx's own SCOPED_FILES entries above rely
  // entirely on their component tests asserting the mocked hook's `where`
  // argument for proof that REQUIREMENT_SCOPE_WHERE actually reaches the
  // query boundary — a plain grep-shape allowlist registration alone
  // cannot tell "spreads the predicate" apart from "merely imports it and
  // mentions it in a comment." lib/services/requirementTraceability.ts has
  // no dedicated unit test file of its own (its GET route test mocks the
  // whole loader module, so it never touches the loader's internal `where`
  // object), which leaves this floor check as the only guard against the
  // spread being silently dropped from the where object while the import
  // and doc-comment mentions stay behind, keeping every earlier check
  // green. Minimum, not exact, for the same reason as the DEFECT_SCOPE_WHERE
  // thresholds above: an exact count breaks on a legitimate second use.
  it("the traceability loader's requirement read carries the shared requirement-scope predicate", () => {
    const file = "lib/services/requirementTraceability.ts";
    const content = readFileSync(file, "utf8");
    // Real occurrence count as of this gate's construction: 1 import + 1
    // doc-comment mention + 1 spread into the loader's single findMany
    // where object. The comment mention is why the floor is 3, not 2 — a
    // mutation that drops only the spread (leaving the import and comment
    // behind, the realistic shape of this regression) must still read
    // below this floor.
    const minimum = 3;
    const actual = countOccurrences(content, "REQUIREMENT_SCOPE_WHERE");
    if (actual < minimum) {
      throw new Error(
        `${file} contains ${actual} occurrence(s) of REQUIREMENT_SCOPE_WHERE; ` +
          `expected at least ${minimum} (1 import + 1 doc-comment mention + 1 ` +
          "spread into the loader's single findMany where object). A count " +
          "below the floor means the requirement read lost its scope " +
          "predicate — restore it, or update this threshold only after " +
          "confirming by reading the file that a site was legitimately " +
          "removed."
      );
    }
    expect(actual).toBeGreaterThanOrEqual(minimum);
  });

  // 28-10: `lib/services/requirementTree.ts` is this phase's other raw-SQL
  // requirement reader, alongside `requirementCoverage.ts` above -- the same
  // blind spot Phase 22 recorded as PROV-06's open raw-SQL residual (a
  // tagged-template `sql` statement executed via `.execute(db.$qb)` is
  // invisible to both grep patterns this gate greps with, since neither
  // pattern matches a Kysely fragment call shape). This test is the
  // reviewed-extension mechanism that closes that blind spot for this
  // specific file, the way the two tests above already close it for
  // `requirementCoverage.ts`.
  it("the requirement tree service spells the shared role predicate in every statement it builds, and reads no Issue row through the ORM", () => {
    const file = "lib/services/requirementTree.ts";
    const content = readFileSync(file, "utf8");

    // The stable marker for "how many query arms in this file read the
    // Issue table": a literal `FROM "Issue"` (any alias -- this file joins
    // the table under four different aliases: i, c, m, next, parent) is
    // NOT the FROM clause any comment in this file quotes (verified by
    // reading the file at this gate's construction), so a plain substring
    // count cannot be inflated by prose the way the earlier
    // ISSUE_ROLE_SCOPE_SQL_REQUIREMENT check in this file guards against
    // for requirementCoverage.ts. Counting statements this way rather than
    // `.execute(db.$qb)` call sites is deliberate: this file's OWN header
    // comment uses the literal substring ".execute(db.$qb)" in prose,
    // which would inflate that marker by one -- exactly the comment-text
    // trap this gate's own header warns about.
    const fromIssueOccurrences = countOccurrences(content, 'FROM "Issue"');
    if (fromIssueOccurrences === 0) {
      throw new Error(
        `${file} contains no "FROM \\"Issue\\"" occurrences at all -- this ` +
          "file's structure may have changed shape and this gate needs to " +
          "be re-derived against the new text."
      );
    }

    // The predicate this file is supposed to repeat once per FROM clause
    // above: `AND <alias>."isRequirement" = true`, immediately following
    // the alias that FROM clause introduced. A single shared regex catches
    // every alias this file uses (i/c/m/next/parent) rather than four
    // separate literal-substring checks, one per alias -- a fifth alias
    // introduced by a future edit is still caught by this same pattern
    // without this test needing an update. Deliberately excludes the CASE
    // WHEN inside REQUIREMENT_DISPLAY_STATUS_CASE (`WHEN i."isRequirement"
    // = true`, business logic for the requirement-lock check, not a
    // project-scoping predicate) and this test's own doc-comment mentions,
    // neither of which is preceded by "AND ".
    //
    // 28-19: `getRequirementFilterFacets` is this file's first statement to
    // spell the predicate via the shared raw-SQL mirror itself
    // (`sql.raw(ISSUE_ROLE_SCOPE_SQL_REQUIREMENT)`, imported from
    // `issueRoleScope.ts`) rather than restating the literal text inline --
    // genuinely the SAME predicate at query-compile time (proven verbatim
    // by this file's own kysely compiler tests), just spelled through the
    // shared constant instead of retyped. A call-site count of that form is
    // added to the literal-text count below so this gate still counts it
    // as real scoping, not as a query arm that dropped the predicate.
    const rolePredicateMatches =
      content.match(/AND \w+\."isRequirement" = true/g) ?? [];
    const rawMirrorCallSites =
      content.match(/sql\.raw\(ISSUE_ROLE_SCOPE_SQL_REQUIREMENT\)/g) ?? [];
    const totalRolePredicateCount =
      rolePredicateMatches.length + rawMirrorCallSites.length;

    if (totalRolePredicateCount < fromIssueOccurrences) {
      throw new Error(
        `${file} contains ${fromIssueOccurrences} "FROM \\"Issue\\"" ` +
          `occurrence(s) but only ${totalRolePredicateCount} occurrence(s) ` +
          '(inline "AND <alias>.\\"isRequirement\\" = true" text plus ' +
          "sql.raw(ISSUE_ROLE_SCOPE_SQL_REQUIREMENT) call sites combined) " +
          "of the role predicate scoping one. A count below the FROM-clause " +
          "count means at least one query arm in this file reads the Issue " +
          "table without the requirement-role predicate -- restore it, or " +
          "update this threshold only after confirming by reading the file " +
          "that a query arm was legitimately removed. A bare 'contains it " +
          "once' assertion would pass a file where three of four queries " +
          "dropped it; this count does not."
      );
    }
    expect(totalRolePredicateCount).toBeGreaterThanOrEqual(
      fromIssueOccurrences
    );

    // The second half of Task 3's own behavior list: this file must never
    // gain an ORM `issue.findMany`/`findFirst`/`count`/`groupBy` call.
    // `requirementTree.ts` is not listed in ANY allowlist bucket above, so
    // the FIRST test in this describe block ("every issue read call site is
    // either scoped, opt-in, or exempt...") already fails the moment such a
    // call appears anywhere in this file -- this assertion pins that
    // absence directly, in the SAME test as the predicate-count check
    // above, so a reviewer sees both halves of this file's containment
    // proof in one place.
    const ormReadMatches =
      content.match(/\.issue\.(findMany|findFirst|count|groupBy)\(/g) ?? [];
    if (ormReadMatches.length !== 0) {
      throw new Error(
        `${file} contains ${ormReadMatches.length} ORM Issue read call(s) ` +
          "(issue.findMany/findFirst/count/groupBy). This file's own header " +
          "states it performs RAW SQL ONLY, never a generated ZenStack hook " +
          "and never an ORM Issue read -- remove the call, or move it to a " +
          "file this gate's allowlist already reviews."
      );
    }
    expect(ormReadMatches.length).toBe(0);
  });
});
