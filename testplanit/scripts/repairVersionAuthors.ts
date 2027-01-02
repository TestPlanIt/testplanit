#!/usr/bin/env tsx
import { readFileSync, writeFileSync } from "node:fs";

import { createRawDbClient } from "~/lib/rawDbClient";
import {
  applyVersionAuthorRepairs,
  findVersionAuthorCandidates,
  undoVersionAuthorRepairs,
  type VersionAuthorCandidate,
  type VersionAuthorOutcome,
  type VersionAuthorUndoEntry,
} from "~/lib/services/versionAuthorRepair";

/**
 * repairVersionAuthors.ts — credit old case versions to the user who saved
 * them, taken from the audit log. See lib/services/versionAuthorRepair.ts for
 * which versions are repaired and which are skipped.
 *
 * Usage:
 *   tsx scripts/repairVersionAuthors.ts                    # dry run (default)
 *   tsx scripts/repairVersionAuthors.ts --apply            # write
 *   tsx scripts/repairVersionAuthors.ts --project 9        # one project only
 *   tsx scripts/repairVersionAuthors.ts --undo <file>      # put back a run
 *
 * --apply writes every change it makes to an undo file in $HOME, named after
 * the time of the run (set UNDO_PATH to choose the file).
 */

const db = createRawDbClient();
const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const projectArg = args.indexOf("--project");
const PROJECT_ID = projectArg >= 0 ? Number(args[projectArg + 1]) : null;
const undoArg = args.indexOf("--undo");
const UNDO_FILE = undoArg >= 0 ? args[undoArg + 1] : null;
const UNDO_PATH =
  process.env.UNDO_PATH ??
  `${process.env.HOME ?? "."}/repairVersionAuthors-${new Date().toISOString().replace(/[:.]/g, "-")}.undo.json`;

const SAMPLE = 20;

const LABELS: Record<VersionAuthorOutcome, string> = {
  repair: "Will be credited to the user who saved them",
  severalUsers: "Skipped: more than one user saved that version number",
  noUser:
    "Skipped: saved by the system, a webhook or a script, or the user no longer exists",
  merge: "Skipped: renumbered by a case merge",
  import: "Skipped: written by an import that user ran",
};

function count(n: number): string {
  return n.toLocaleString();
}

function report(candidates: readonly VersionAuthorCandidate[]): void {
  console.log("\n=== VERSIONS CREDITED TO THE CASE CREATOR ===");
  for (const outcome of Object.keys(LABELS) as VersionAuthorOutcome[]) {
    const rows = candidates.filter((c) => c.outcome === outcome);
    const cases = new Set(rows.map((c) => c.caseId)).size;
    console.log(
      `${LABELS[outcome]}: ${count(rows.length)} versions, ${count(cases)} cases`
    );
  }

  const repairs = candidates.filter((c) => c.outcome === "repair");
  if (repairs.length) {
    const byProject = new Map<string, number>();
    for (const c of repairs) {
      const key = `${c.projectName} (${c.projectId})`;
      byProject.set(key, (byProject.get(key) ?? 0) + 1);
    }
    console.log("\nTo repair, per project:");
    for (const [name, n] of [...byProject].sort((a, b) => b[1] - a[1]))
      console.log(`  ${name.padEnd(40)} ${count(n)}`);

    console.log(`\nFirst ${Math.min(SAMPLE, repairs.length)} to repair:`);
    for (const c of repairs.slice(0, SAMPLE))
      console.log(
        `  case ${c.caseId} v${c.version} (${c.createdAt.toISOString()}): ${c.creatorName} -> ${c.auditUserName}`
      );
  }

  for (const outcome of [
    "severalUsers",
    "noUser",
    "merge",
    "import",
  ] as const) {
    const ids = [
      ...new Set(
        candidates.filter((c) => c.outcome === outcome).map((c) => c.caseId)
      ),
    ];
    if (ids.length)
      console.log(
        `\n${LABELS[outcome]}, case ids: ${ids.slice(0, SAMPLE).join(", ")}${ids.length > SAMPLE ? " …" : ""}`
      );
  }
}

async function undo(file: string): Promise<void> {
  const entries = JSON.parse(
    readFileSync(file, "utf8")
  ) as VersionAuthorUndoEntry[];
  console.log(`Mode: UNDO from ${file} (${count(entries.length)} versions)`);
  const { restored, changedSince } = await undoVersionAuthorRepairs(
    db,
    entries
  );
  console.log(`Restored ${count(restored)} versions.`);
  if (changedSince.length)
    console.log(
      `Left alone, author changed since the repair: ${count(changedSince.length)} (version ids ${changedSince.slice(0, SAMPLE).join(", ")})`
    );
}

async function main(): Promise<void> {
  if (UNDO_FILE) return undo(UNDO_FILE);
  if (undoArg >= 0) throw new Error("--undo needs the path of an undo file");
  if (PROJECT_ID !== null && !Number.isInteger(PROJECT_ID))
    throw new Error("--project needs a project id");

  console.log(APPLY ? "Mode: APPLY" : "Mode: DRY RUN, nothing is written.");
  if (PROJECT_ID !== null) console.log(`Project: ${PROJECT_ID}`);

  const candidates = await findVersionAuthorCandidates(db, {
    projectId: PROJECT_ID,
  });
  report(candidates);

  if (!APPLY) {
    console.log("\nDry run complete. Run again with --apply to write.");
    return;
  }
  if (!candidates.some((c) => c.outcome === "repair")) {
    console.log("\nNothing to repair.");
    return;
  }

  const flush = (rows: readonly VersionAuthorUndoEntry[]) =>
    writeFileSync(UNDO_PATH, JSON.stringify(rows, null, 2));
  const { repaired, changedSince } = await applyVersionAuthorRepairs(
    db,
    candidates,
    flush
  );
  flush(repaired);

  console.log(`\nRepaired ${count(repaired.length)} versions.`);
  if (changedSince.length)
    console.log(
      `Left alone, author changed since the dry run: ${count(changedSince.length)}`
    );
  console.log(`Undo file: ${UNDO_PATH}`);
}

void main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
