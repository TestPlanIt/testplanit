// Structural gate: the reads below must keep excluding soft-deleted rows.
//
// Nothing hides a soft-deleted row on its own. Only Projects and the two
// snapshot models are hidden by an access policy; every other read has to
// say `isDeleted: false` itself, and a read that forgets still returns data
// that looks right until someone deletes something. #804 (a deleted result
// stayed in the result history) and #805 (a deleted attachment came back
// after Save) were both that, and the sweep that followed found the same gap
// at every site listed here.
//
// A mocked unit test cannot see a missing filter (the mock returns whatever
// it is told), so this gate reads the query itself: it parses each file and
// checks the shape of the call. If a listed query moves or is renamed the
// gate fails with "found no ..." and the entry needs to follow it.
//
// Deleting a record does not flag what hangs under it: the results of a
// deleted test run or session keep `isDeleted: false`. A read that counts
// results across runs or sessions therefore has to check the parent as well
// (#928); PARENT_SITES lists those.
//
// Linked issues are NOT listed on purpose. A tracker issue's row is flagged
// deleted when its last link is removed and keeps the flag when the ticket
// is linked again, so for a linked issue the link decides, not the flag.

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

interface RelationSite {
  file: string;
  /** Relation key inside a `select` / `include`. */
  relation: string;
  /** Limits the check to one `<delegate>.<method>` read when the key also names another relation. */
  call?: string;
  /** Where the flag sits when the relation is a join row (`caseTags` -> `tag`). */
  via?: string;
  /** What a missing filter would put on screen. */
  shows: string;
}

interface ReadSite {
  file: string;
  /** `<delegate>.<method>` */
  call: string;
  /** A `where` key that picks the call out when the file has several. */
  whereKey?: string;
  shows: string;
}

interface ParentSite {
  file: string;
  /** `<delegate>.<method>` */
  call: string;
  /** Relation path in the `where` to the record whose flag must be checked. */
  parent: string;
  shows: string;
}

interface KeepLinkedSite {
  file: string;
  /** The read that loads the record the page edits. */
  call: string;
  /** `<record>.<relation>` reads that carry the deleted rows too. */
  guardedReads: Array<{ record: string; relation: string }>;
}

const RELATION_SITES: RelationSite[] = [
  {
    file: "components/TestResultHistory.tsx",
    relation: "testRunCases",
    shows: "a case removed from a run as Pending in that run",
  },
  {
    file: "components/TestResultHistory.tsx",
    relation: "results",
    shows: "deleted results in the result history (#804)",
  },
  {
    file: "app/[locale]/projects/runs/[projectId]/DuplicateTestRunDialog.tsx",
    relation: "results",
    shows: "a deleted result's status as the case's status",
  },
  {
    file: "app/[locale]/projects/runs/[projectId]/TestRunItem.tsx",
    relation: "results",
    shows: "contributors whose only results were deleted",
  },
  {
    file: "lib/services/testRunCaseDetail.ts",
    relation: "results",
    shows: "deleted results in the run case detail",
  },
  {
    file: "components/UserDashboard.tsx",
    relation: "results",
    shows: "a deleted result's status on the dashboard",
  },
  {
    file: "app/[locale]/projects/repository/[projectId]/Cases.tsx",
    relation: "testRunCases",
    shows: "runs a case was removed from in its Test Runs column",
  },
  {
    file: "app/actions/exportActions.ts",
    relation: "testRunCases",
    shows: "runs a case was removed from in the case export",
  },
  {
    file: "app/api/test-runs/completed/route.ts",
    relation: "tags",
    shows: "deleted tags on completed runs",
  },
  {
    file: "app/api/test-runs/completed/route.ts",
    relation: "results",
    shows: "deleted results in a completed run's result count",
  },
  {
    file: "hooks/pdf/useExportTestRunPdf.ts",
    relation: "tags",
    shows: "deleted tags in the run PDF",
  },
  {
    file: "hooks/pdf/useExportTestRunPdf.ts",
    relation: "results",
    shows: "a deleted result as a case's latest result in the run PDF",
  },
  {
    file: "app/[locale]/projects/sessions/[projectId]/SessionDisplay.tsx",
    relation: "tags",
    shows: "deleted tags copied onto a duplicated session",
  },
  {
    file: "app/[locale]/projects/tags/[projectId]/page.tsx",
    relation: "tags",
    shows: "a run or session with only deleted tags as tagged",
  },
  {
    file: "app/[locale]/projects/tags/[projectId]/page.tsx",
    relation: "caseTags",
    via: "tag",
    shows: "a case with only deleted tags as tagged",
  },
  {
    file: "services/sessionSearch.ts",
    relation: "tags",
    shows: "deleted tags in a session's search document",
  },
  {
    file: "services/testRunSearch.ts",
    relation: "tags",
    shows: "deleted tags in a run's search document",
  },
  ...[
    "createdProjects",
    "createdMilestones",
    "createdSessions",
    "testRunCreatedBy",
    "repositoryCases",
  ].map((relation) => ({
    file: "app/[locale]/users/profile/[userId]/page.tsx",
    relation,
    shows: "deleted records in the profile's created counts",
  })),
  {
    file: "app/[locale]/admin/configurations/AddConfigurationWizard.tsx",
    relation: "variants",
    // Configurations.variants in the same file is a join row with no flag.
    call: "configCategories.useFindMany",
    shows: "deleted variants in the Add Configuration wizard",
  },
  {
    file: "components/iterations/IterationResultPanel.tsx",
    relation: "steps",
    shows: "deleted steps in the iteration result form",
  },
  {
    file: "app/[locale]/projects/repository/[projectId]/EditResultModal.tsx",
    relation: "attachments",
    shows: "deleted attachments in the Edit Result dialog (#807)",
  },
];

const READ_SITES: ReadSite[] = [
  {
    file: "app/[locale]/admin/users/AddUser.tsx",
    call: "roles.useFindMany",
    shows: "deleted roles in the Add User role picker",
  },
  {
    file: "app/[locale]/projects/runs/[projectId]/page.tsx",
    call: "testRunResults.useFindFirst",
    shows: "a deleted result as the latest one for the recent results chart",
  },
  {
    file: "app/[locale]/projects/runs/[projectId]/page.tsx",
    call: "testRunResults.useFindMany",
    shows: "deleted results in the recent results chart",
  },
  {
    file: "app/[locale]/projects/runs/[projectId]/page.tsx",
    call: "testRuns.useFindMany",
    whereKey: "completedAt",
    shows: "deleted runs in the completed runs chart",
  },
  {
    file: "components/UserDashboard.tsx",
    call: "testRunCases.useFindMany",
    whereKey: "assignedToId",
    shows: "cases removed from a run as assigned work",
  },
];

const PARENT_SITES: ParentSite[] = [
  {
    file: "app/[locale]/projects/runs/[projectId]/page.tsx",
    call: "testRunResults.useFindFirst",
    parent: "testRun",
    shows:
      "a result of a deleted run as the latest one for the recent manual results chart (#928)",
  },
  {
    file: "app/[locale]/projects/runs/[projectId]/page.tsx",
    call: "testRunResults.useFindMany",
    parent: "testRun",
    shows: "results of deleted runs in the recent manual results chart (#928)",
  },
  {
    file: "app/[locale]/projects/runs/[projectId]/page.tsx",
    call: "jUnitTestResult.useFindFirst",
    parent: "testSuite.testRun",
    shows:
      "a result of a deleted run as the latest one for the recent automated results chart (#928)",
  },
  {
    file: "app/[locale]/projects/runs/[projectId]/page.tsx",
    call: "jUnitTestResult.useFindMany",
    parent: "testSuite.testRun",
    shows:
      "results of deleted runs in the recent automated results chart (#928)",
  },
  {
    file: "app/[locale]/projects/sessions/[projectId]/page.tsx",
    call: "sessionResults.useFindFirst",
    parent: "session",
    shows:
      "a result of a deleted session as the latest one for the recent session results chart",
  },
  {
    file: "app/[locale]/projects/sessions/[projectId]/page.tsx",
    call: "sessionResults.useFindMany",
    parent: "session",
    shows: "results of deleted sessions in the recent session results chart",
  },
  {
    file: "components/parameters/DatasetTab.tsx",
    call: "testRunCases.useCount",
    parent: "testRun",
    shows:
      "the dataset's Last result column for a case whose only runs are deleted",
  },
  {
    file: "components/parameters/DatasetTab.tsx",
    call: "testRunCaseIteration.useFindMany",
    parent: "testRunCase.testRun",
    shows:
      "a deleted run's status, linked to that run, in the dataset's Last result column",
  },
  {
    file: "components/parameters/DatasetTab.tsx",
    call: "testRunCaseDataSetSnapshot.useFindMany",
    parent: "testRunCase.testRun",
    shows:
      "deleted runs among the recent runs behind the dataset's Last result column",
  },
  {
    file: "app/[locale]/projects/triage/[projectId]/[signatureId]/page.tsx",
    call: "jUnitTestResult.useFindFirst",
    parent: "testSuite.testRun",
    shows: "a failure from a deleted run as a failure pattern's sample",
  },
  {
    file: "app/[locale]/projects/triage/[projectId]/[signatureId]/page.tsx",
    call: "jUnitTestResult.useFindMany",
    parent: "testSuite.testRun",
    shows: "occurrences in deleted runs on a failure pattern's page",
  },
];

// These pages edit a record's attachments as a live-only list and write the
// list back with a relation `set`, which unlinks every row it does not name.
// The read must therefore load the deleted attachments too, and the write
// must go through `setKeepingDeleted`, or a Save cuts the deleted ones loose
// and Trash can no longer restore them to their run or session (#805). With
// the deleted rows loaded, every other read of the list has to drop them
// again with `liveOnly`.
const KEEP_LINKED_SITES: KeepLinkedSite[] = [
  {
    file: "app/[locale]/projects/runs/[projectId]/[runId]/page.tsx",
    call: "testRuns.useFindUnique",
    // The read-only view is TestRunFormControls, which has its own test.
    guardedReads: [{ record: "testRunData", relation: "attachments" }],
  },
  {
    file: "app/[locale]/projects/sessions/[projectId]/[sessionId]/page.tsx",
    call: "sessions.useFindFirst",
    // The session's read-only view lives in the page file (`testSession`).
    // `sessionData.tags` is read whole on purpose: the tag picker hides the
    // deleted ones and the save keeps their links.
    guardedReads: [
      { record: "sessionData", relation: "attachments" },
      { record: "testSession", relation: "attachments" },
      { record: "testSession", relation: "tags" },
    ],
  },
];

const QUERY_ARG_KEYS = new Set([
  "select",
  "include",
  "where",
  "orderBy",
  "take",
  "skip",
]);

function parse(file: string): ts.SourceFile {
  const text = fs.readFileSync(path.join(process.cwd(), file), "utf8");
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
}

function unwrap(node: ts.Node | undefined): ts.Node | undefined {
  let current = node;
  while (
    current &&
    (ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isNonNullExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function propertyName(node: ts.ObjectLiteralElementLike): string | undefined {
  const name = node.name;
  if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name))) {
    return name.text;
  }
  return undefined;
}

function property(
  object: ts.ObjectLiteralExpression,
  name: string
): ts.Node | undefined {
  for (const member of object.properties) {
    if (ts.isPropertyAssignment(member) && propertyName(member) === name) {
      return unwrap(member.initializer);
    }
  }
  return undefined;
}

/** `{ isDeleted: false }`, or `{ <via>: { isDeleted: false } }` for a join row. */
function excludesDeleted(where: ts.Node | undefined, via?: string): boolean {
  if (!where || !ts.isObjectLiteralExpression(where)) return false;
  if (via) return excludesDeleted(property(where, via));
  return property(where, "isDeleted")?.kind === ts.SyntaxKind.FalseKeyword;
}

/** `{ testRun: { isDeleted: false } }` for the path `testRun`, one level per dot. */
function excludesDeletedParent(
  where: ts.Node | undefined,
  parent: string
): boolean {
  let current = where;
  for (const relation of parent.split(".")) {
    if (!current || !ts.isObjectLiteralExpression(current)) return false;
    current = property(current, relation);
  }
  return excludesDeleted(current);
}

/** `liveOnly(...)` or `setKeepingDeleted(...)`. */
function isHelperCall(node: ts.Node | undefined): boolean {
  return (
    !!node &&
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    ["liveOnly", "setKeepingDeleted"].includes(node.expression.text)
  );
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function isProjection(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isPropertyAssignment(parent) &&
    ["select", "include"].includes(propertyName(parent) ?? "")
  );
}

/** Every place `relation` is loaded through a select / include, with whether it filters. */
function relationLoads(
  sf: ts.SourceFile,
  root: ts.Node,
  relation: string,
  via?: string
): Array<{ line: number; filtered: boolean }> {
  const loads: Array<{ line: number; filtered: boolean }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node) && propertyName(node) === relation) {
      const value = unwrap(node.initializer);
      if (
        value?.kind === ts.SyntaxKind.TrueKeyword &&
        isProjection(node.parent)
      ) {
        loads.push({ line: lineOf(sf, node), filtered: false });
      } else if (
        value &&
        ts.isObjectLiteralExpression(value) &&
        value.properties.some((member) =>
          QUERY_ARG_KEYS.has(propertyName(member) ?? "")
        )
      ) {
        loads.push({
          line: lineOf(sf, node),
          filtered: excludesDeleted(property(value, "where"), via),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return loads;
}

/** The first argument of every `<delegate>.<method>(...)` call in the file. */
function readCalls(
  sf: ts.SourceFile,
  call: string
): Array<{ line: number; args: ts.ObjectLiteralExpression | undefined }> {
  const [delegate, method] = call.split(".");
  const calls: Array<{
    line: number;
    args: ts.ObjectLiteralExpression | undefined;
  }> = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === method
    ) {
      const target = unwrap(node.expression.expression);
      if (
        target &&
        ts.isPropertyAccessExpression(target) &&
        target.name.text === delegate
      ) {
        const args = unwrap(node.arguments[0]);
        calls.push({
          line: lineOf(sf, node),
          args: args && ts.isObjectLiteralExpression(args) ? args : undefined,
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return calls;
}

describe("soft-delete read filters", () => {
  it.each(RELATION_SITES)(
    "$file loads $relation without the deleted rows",
    ({ file, relation, call, via, shows }) => {
      const sf = parse(file);
      const roots: ts.Node[] = call
        ? readCalls(sf, call).flatMap(({ args }) => (args ? [args] : []))
        : [sf];
      const loads = roots.flatMap((root) =>
        relationLoads(sf, root, relation, via)
      );

      if (loads.length === 0) {
        throw new Error(
          `${file}: found no select/include of "${relation}"${call ? ` in ${call}(...)` : ""}. If the query moved, move its entry in this gate with it.`
        );
      }
      const unfiltered = loads.filter((load) => !load.filtered);
      if (unfiltered.length > 0) {
        const filter = via
          ? `{ ${via}: { isDeleted: false } }`
          : "{ isDeleted: false }";
        throw new Error(
          `${file}:${unfiltered.map((load) => load.line).join(", ")} loads "${relation}" without \`where: ${filter}\`, which shows ${shows}.`
        );
      }
      expect(unfiltered).toEqual([]);
    }
  );

  it.each(READ_SITES)(
    "$file reads $call without the deleted rows",
    ({ file, call, whereKey, shows }) => {
      const calls = readCalls(parse(file), call).filter(({ args }) => {
        if (!whereKey) return true;
        const where = args && property(args, "where");
        return (
          !!where &&
          ts.isObjectLiteralExpression(where) &&
          property(where, whereKey) !== undefined
        );
      });

      if (calls.length === 0) {
        throw new Error(
          `${file}: found no ${call}(...)${whereKey ? ` filtering on "${whereKey}"` : ""}. If the query moved, move its entry in this gate with it.`
        );
      }
      const unfiltered = calls.filter(
        ({ args }) => !excludesDeleted(args && property(args, "where"))
      );
      if (unfiltered.length > 0) {
        throw new Error(
          `${file}:${unfiltered.map(({ line }) => line).join(", ")} calls ${call} without \`isDeleted: false\` in its where, which shows ${shows}.`
        );
      }
      expect(unfiltered).toEqual([]);
    }
  );

  it.each(PARENT_SITES)(
    "$file reads $call without the rows of a deleted $parent",
    ({ file, call, parent, shows }) => {
      const calls = readCalls(parse(file), call);

      if (calls.length === 0) {
        throw new Error(
          `${file}: found no ${call}(...). If the query moved, move its entry in this gate with it.`
        );
      }
      const unfiltered = calls.filter(
        ({ args }) =>
          !excludesDeletedParent(args && property(args, "where"), parent)
      );
      if (unfiltered.length > 0) {
        const filter = parent
          .split(".")
          .reduceRight(
            (inner, relation) => `{ ${relation}: ${inner} }`,
            "{ isDeleted: false }"
          );
        throw new Error(
          `${file}:${unfiltered.map(({ line }) => line).join(", ")} calls ${call} without \`${filter}\` in its where, which shows ${shows}.`
        );
      }
      expect(unfiltered).toEqual([]);
    }
  );

  describe.each(KEEP_LINKED_SITES)("$file", ({ file, call, guardedReads }) => {
    it("loads the record's deleted attachments along with the live ones", () => {
      const loads = readCalls(parse(file), call)
        .map(({ line, args }) => {
          const include = args && property(args, "include");
          const attachments =
            include && ts.isObjectLiteralExpression(include)
              ? property(include, "attachments")
              : undefined;
          return { line, attachments };
        })
        .filter(({ attachments }) => attachments !== undefined);

      if (loads.length === 0) {
        throw new Error(
          `${file}: found no ${call}(...) that includes "attachments". If the query moved, move its entry in this gate with it.`
        );
      }
      const filtered = loads.filter(
        ({ attachments }) => attachments?.kind !== ts.SyntaxKind.TrueKeyword
      );
      if (filtered.length > 0) {
        throw new Error(
          `${file}:${filtered.map(({ line }) => line).join(", ")} must include "attachments: true". A filtered list leaves the save with no deleted attachments to keep linked; hide them where they are shown instead (liveOnly).`
        );
      }
      expect(filtered).toEqual([]);
    });

    it("writes attachments back through setKeepingDeleted", () => {
      const sf = parse(file);
      const writes: Array<{ line: number; kept: boolean }> = [];
      const visit = (node: ts.Node) => {
        if (
          ts.isPropertyAssignment(node) &&
          propertyName(node) === "attachments"
        ) {
          const value = unwrap(node.initializer);
          const set =
            value && ts.isObjectLiteralExpression(value)
              ? property(value, "set")
              : undefined;
          if (set) {
            writes.push({
              line: lineOf(sf, node),
              kept:
                ts.isCallExpression(set) &&
                ts.isIdentifier(set.expression) &&
                set.expression.text === "setKeepingDeleted",
            });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);

      if (writes.length === 0) {
        throw new Error(
          `${file}: found no "attachments: { set: ... }". If the save moved, move its entry in this gate with it.`
        );
      }
      const dropped = writes.filter((write) => !write.kept);
      if (dropped.length > 0) {
        throw new Error(
          `${file}:${dropped.map((write) => write.line).join(", ")} sets attachments without setKeepingDeleted, which unlinks the record's deleted attachments on Save.`
        );
      }
      expect(dropped).toEqual([]);
    });

    it("reads the loaded lists only through liveOnly or setKeepingDeleted", () => {
      const sf = parse(file);
      const reads: Array<{ line: number; name: string; guarded: boolean }> = [];
      const visit = (node: ts.Node) => {
        if (
          ts.isPropertyAccessExpression(node) &&
          ts.isIdentifier(node.expression) &&
          guardedReads.some(
            ({ record, relation }) =>
              (node.expression as ts.Identifier).text === record &&
              node.name.text === relation
          )
        ) {
          reads.push({
            line: lineOf(sf, node),
            name: `${node.expression.text}.${node.name.text}`,
            // A hook's dependency list names the list without showing it.
            guarded:
              isHelperCall(node.parent) ||
              ts.isArrayLiteralExpression(node.parent),
          });
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);

      for (const { record, relation } of guardedReads) {
        if (!reads.some((read) => read.name === `${record}.${relation}`)) {
          throw new Error(
            `${file}: found no ${record}.${relation}. If the code moved, move its entry in this gate with it.`
          );
        }
      }
      const raw = reads.filter((read) => !read.guarded);
      if (raw.length > 0) {
        throw new Error(
          `${file}:${raw.map((read) => read.line).join(", ")} reads ${raw.map((read) => read.name).join(", ")} directly. That list includes the deleted rows (#805): show it through liveOnly(...) and write it back through setKeepingDeleted(...).`
        );
      }
      expect(raw).toEqual([]);
    });
  });
});
