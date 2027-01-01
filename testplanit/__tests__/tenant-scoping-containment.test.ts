// Static checks on how the web app scopes work to its tenant. A tenant's web
// instance names its tenant with INSTANCE_TENANT_ID and need not run in
// multi-tenant mode, so a route that asks isMultiTenantMode() skips its
// tenant check there, and a job queued without the tenant id fails on the
// shared worker and shows on no tenant's Job Queues page.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(ROOT, dir))) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const path = join(dir, entry);
    if (statSync(join(ROOT, path)).isDirectory()) {
      files.push(...sourceFiles(path));
    } else if (
      /\.tsx?$/.test(entry) &&
      !/\.(test|spec)\.tsx?$/.test(entry) &&
      !entry.endsWith(".d.ts")
    ) {
      files.push(path);
    }
  }
  return files;
}

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("tenant scoping in the web app", () => {
  it("no route or page decides it from the worker's mode switch", () => {
    const offenders = sourceFiles("app").filter((path) => {
      const source = read(path);
      return (
        /\bisMultiTenantMode\s*\(/.test(source) ||
        /process\.env\.MULTI_TENANT_MODE/.test(source)
      );
    });

    // The root layout picks the storage mode, which is not a tenant check.
    expect(offenders.map((path) => relative("app", path))).toEqual([
      "layout.tsx",
    ]);
  });

  it("every file that puts a job on a queue names the tenant id, once per job at least", () => {
    const addsJob =
      /(?:\b(?:queue|[A-Za-z]*Queue)\b|Queue\(\))\s*[?!]?\s*\.\s*(?:add|addBulk|upsertJobScheduler)\(|\benqueueWithAuditContext\(/g;
    // These hand on a job that their caller built, tenant id included.
    const handsOnABuiltJob = [
      "lib/auditContextEnqueue.ts",
      "lib/webhooks/actions/enqueueDraftCases.ts",
      "lib/webhooks/actions/enqueueTrackerActions.ts",
    ];

    const queued = ["app", "lib", "services", "server", "utils"]
      .flatMap(sourceFiles)
      .map((path) => {
        const source = read(path);
        return {
          path,
          jobs: source.match(addsJob)?.length ?? 0,
          mentions: source.match(/\btenantId\b/g)?.length ?? 0,
        };
      })
      .filter((file) => file.jobs > 0);
    const short = queued
      .filter(
        (file) =>
          !handsOnABuiltJob.includes(file.path) && file.mentions < file.jobs
      )
      .map((file) => file.path);

    expect(queued.length).toBeGreaterThan(20);
    expect(short).toEqual([]);
  });

  it("sees the ways a job is put on a queue", () => {
    const addsJob =
      /(?:\b(?:queue|[A-Za-z]*Queue)\b|Queue\(\))\s*[?!]?\s*\.\s*(?:add|addBulk|upsertJobScheduler)\(|\benqueueWithAuditContext\(/;

    for (const call of [
      'await queue.add("x", data)',
      'await syncQueue?.add("x", data)',
      'getBudgetAlertQueue()?.add("x", data)',
      "await queue\n      .add(name, data)",
      "queue.upsertJobScheduler(id, every, template)",
      "queue.addBulk(jobs)",
      'enqueueWithAuditContext(queue, "x", data)',
    ]) {
      expect(addsJob.test(call), call).toBe(true);
    }
    for (const other of [
      "seen.add(id)",
      "ids.add(row.id)",
      "classList.add(x)",
    ]) {
      expect(addsJob.test(other), other).toBe(false);
    }
  });
});

describe("Valkey keys named by a job id", () => {
  // Job ids count from 1 under each queue prefix, so a key built from one
  // without the prefix is shared by every worker group on the Valkey.
  const jobIdKey =
    /(?<!withBullPrefix\(\s*)`[a-z][\w-]*(?::(?:[\w-]+|\$\{[^}]+\}))*:\$\{\s*(?:String\(\s*)?(?:job[!?]?\.id|\w*[jJ]obId)\b/;
  const code = (source: string) =>
    source
      .split("\n")
      .filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line))
      .join("\n");

  it("carry the queue prefix wherever they are built", () => {
    const offenders = [
      ...["app", "lib", "services", "server", "utils", "workers"].flatMap(
        sourceFiles
      ),
      "scheduler.ts",
    ].filter((path) => jobIdKey.test(code(read(path))));

    expect(offenders).toEqual([]);
  });

  it("sees the ways such a key is written", () => {
    for (const key of [
      "`auto-tag:cancel:${jobId}`",
      "`generate-from-url:pages:${job.id}`",
      "`job:cancel:${queueName}:${jobId}`",
      "`generate-from-url:screenshot:${jobId}:${pageIndex}`",
      "`step-scan:cancel:${String(job.id)}`",
      "`impact:cancel:${ownJobId}`",
    ]) {
      expect(jobIdKey.test(key), key).toBe(true);
    }
    for (const other of [
      "withBullPrefix(`auto-tag:cancel:${jobId}`)",
      "withBullPrefix(\n  `generate-from-url:generated:${jobId}`\n)",
      "`${BULLMQ_PREFIX}:${queue.name}:${jobId}:logs`",
      "`impact:issue-scan:cancel:${configId}`",
      "`Job ${jobId} was cancelled`",
    ]) {
      expect(jobIdKey.test(other), other).toBe(false);
    }
  });
});
