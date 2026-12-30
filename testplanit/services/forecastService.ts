"use server";

import type { DbClient } from "~/lib/zenstack";
import { isUntestedStatus } from "~/utils/untestedStatus";
import { rawDb as defaultDb } from "../lib/rawDb";
import { syncRepositoryCaseToElasticsearch } from "./repositoryCaseSync";
import { syncTestRunToElasticsearch } from "./testRunSearch";

type UpdateRepositoryCaseForecastOptions = {
  skipTestRunUpdate?: boolean;
  collectAffectedTestRuns?: boolean;
  dbClient?: DbClient; // Optional: use provided client for multi-tenant support
  tenantId?: string; // Optional: the tenant whose search indexes to update
};

type UpdateRepositoryCaseForecastResult = {
  updatedCaseIds: number[];
  affectedTestRunIds: number[];
};

type UpdateTestRunForecastOptions = {
  alreadyRefreshedCaseIds?: Set<number>;
  dbClient?: DbClient; // Optional: use provided client for multi-tenant support
  tenantId?: string; // Optional: the tenant whose search indexes to update
};

type GetUniqueCaseGroupIdsOptions = {
  dbClient?: DbClient; // Optional: use provided client for multi-tenant support
};

/**
 * Calculates the group-averaged forecast for a repository case and all cases linked by SAME_TEST_DIFFERENT_SOURCE.
 * Updates forecastManual and forecastAutomated for all cases in the group.
 * @param repositoryCaseId The ID of the RepositoryCase to update.
 * @returns The unique RepositoryCase IDs whose forecasts were refreshed and affected TestRun IDs.
 */
export async function updateRepositoryCaseForecast(
  repositoryCaseId: number,
  options: UpdateRepositoryCaseForecastOptions = {}
): Promise<UpdateRepositoryCaseForecastResult> {
  const rawDb = options.dbClient || defaultDb;

  if (process.env.DEBUG_FORECAST) {
    console.log(
      `Calculating group forecast for RepositoryCase ID: ${repositoryCaseId}`
    );
  }

  try {
    // 1. Find all cases in the SAME_TEST_DIFFERENT_SOURCE link group (including itself)
    const caseAndLinks = await rawDb.repositoryCases.findUnique({
      where: { id: repositoryCaseId },
      select: {
        id: true,
        source: true,
        linksFrom: {
          where: { type: "SAME_TEST_DIFFERENT_SOURCE", isDeleted: false },
          select: { caseBId: true },
        },
        linksTo: {
          where: { type: "SAME_TEST_DIFFERENT_SOURCE", isDeleted: false },
          select: { caseAId: true },
        },
      },
    });
    if (!caseAndLinks) return { updatedCaseIds: [], affectedTestRunIds: [] };
    const linkedIds = [
      caseAndLinks.id,
      ...caseAndLinks.linksFrom.map((l) => l.caseBId),
      ...caseAndLinks.linksTo.map((l) => l.caseAId),
    ];
    const uniqueCaseIds = Array.from(new Set(linkedIds));
    if (process.env.DEBUG_FORECAST)
      console.log("[Forecast] Group case IDs:", uniqueCaseIds);

    // 2. Fetch all NON-DELETED cases in the group with their source.
    // Soft-deleted cases must not pool their historical results into the
    // group average, nor have their own forecast columns recalculated. We
    // still keep `uniqueCaseIds` (which may include a just-deleted member)
    // for affected-test-run discovery below, so a run that contained the
    // deleted case still gets refreshed to drop its contribution.
    const allCases = await rawDb.repositoryCases.findMany({
      where: { id: { in: uniqueCaseIds }, isDeleted: false },
      select: { id: true, source: true },
    });
    // The live (non-deleted) group members — the only cases whose forecast
    // columns we write back below.
    const liveCaseIds = allCases.map((c) => c.id);
    if (process.env.DEBUG_FORECAST)
      console.log("[Forecast] allCases:", allCases);

    // 3. Gather all manual and JUNIT result durations
    // Manual: TestRunResults (isDeleted: false, elapsed > 0)
    const manualCaseIds = allCases
      .filter((c) => c.source === "MANUAL")
      .map((c) => c.id);
    if (process.env.DEBUG_FORECAST)
      console.log("[Forecast] manualCaseIds:", manualCaseIds);
    let manualResults: { elapsed: number | null }[] = [];
    if (manualCaseIds.length) {
      // 1. Find all TestRunCase IDs for these repositoryCaseIds in live runs
      const testRunCases = await rawDb.testRunCases.findMany({
        where: {
          repositoryCaseId: { in: manualCaseIds },
          testRun: { isDeleted: false },
        },
        select: { id: true },
      });
      const testRunCaseIds = testRunCases.map((trc) => trc.id);

      // 2. Find all TestRunResults for those TestRunCase IDs
      manualResults = testRunCaseIds.length
        ? await rawDb.testRunResults.findMany({
            where: {
              testRunCaseId: { in: testRunCaseIds },
              isDeleted: false,
              elapsed: { gt: 0 },
            },
            select: { elapsed: true },
          })
        : [];
    }
    if (process.env.DEBUG_FORECAST)
      console.log("[Forecast] manualResults:", manualResults);
    const manualDurations = manualResults
      .map((r) => r.elapsed)
      .filter((v) => v != null);
    if (process.env.DEBUG_FORECAST)
      console.log("[Forecast] manualDurations:", manualDurations);

    // JUnitTestResult rows only ever exist for cases that actually received
    // automated results, so query every live case in the group rather than
    // filtering by `source` — a MANUAL-source case can still have automated
    // results attached directly (HYBRID: see isHybridTestRunType), and
    // filtering by source alone silently drops those durations.
    const junitCaseIds = allCases.map((c) => c.id);
    if (process.env.DEBUG_FORECAST)
      console.log("[Forecast] junitCaseIds:", junitCaseIds);
    const junitResults = junitCaseIds.length
      ? await rawDb.jUnitTestResult.findMany({
          where: {
            repositoryCaseId: { in: junitCaseIds },
            time: { gt: 0 },
            testSuite: { testRun: { isDeleted: false } },
          },
          select: { time: true },
        })
      : [];
    if (process.env.DEBUG_FORECAST)
      console.log("[Forecast] junitResults:", junitResults);
    const junitDurations = junitResults
      .map((r) => r.time)
      .filter((v) => v != null);
    if (process.env.DEBUG_FORECAST)
      console.log("[Forecast] junitDurations:", junitDurations);

    // 4. Compute averages
    const avgManual =
      manualDurations.length > 0
        ? Math.round(
            manualDurations.reduce((a, b) => a + b, 0) / manualDurations.length
          )
        : null;
    const avgJunit =
      junitDurations.length > 0
        ? parseFloat(
            (
              junitDurations.reduce((a, b) => a + b, 0) / junitDurations.length
            ).toFixed(3)
          )
        : null;
    if (process.env.DEBUG_FORECAST)
      console.log("[Forecast] avgManual:", avgManual, "avgJunit:", avgJunit);

    // 5. Update only live cases whose forecast values have actually changed
    const currentForecasts = await rawDb.repositoryCases.findMany({
      where: { id: { in: liveCaseIds } },
      select: { id: true, forecastManual: true, forecastAutomated: true },
    });
    for (const current of currentForecasts) {
      if (
        current.forecastManual !== avgManual ||
        current.forecastAutomated !== avgJunit
      ) {
        await rawDb.repositoryCases.update({
          where: { id: current.id },
          data: {
            forecastManual: avgManual,
            forecastAutomated: avgJunit,
          },
        });
        // `rawDb` is the no-side-effects client, so `sideEffectsPlugin`'s
        // Elasticsearch hook never fires for this write — and both forecast
        // fields ARE part of the indexed case document
        // (`buildRepositoryCaseDocument`). Without this the index keeps the
        // forecast the case had when something else last happened to reindex
        // it. Best-effort: a stale forecast in search must not fail the
        // forecast recalculation itself.
        await syncRepositoryCaseToElasticsearch(
          current.id,
          options.tenantId,
          rawDb
        ).catch((error: unknown) => {
          console.error(
            "Failed to sync case %s forecast to Elasticsearch:",
            current.id,
            error
          );
        });
      }
    }
    if (process.env.DEBUG_FORECAST) {
      console.log(
        `Updated forecastManual=${avgManual}, forecastAutomated=${avgJunit} for cases: [${uniqueCaseIds.join(", ")}]`
      );
    }

    // --- Update TestRun forecasts for all TestRuns affected by these case updates ---
    const affectedTestRunCases = await rawDb.testRunCases.findMany({
      where: {
        repositoryCaseId: { in: uniqueCaseIds },
      },
      select: {
        testRunId: true,
      },
    });

    const uniqueAffectedTestRunIds = Array.from(
      new Set(affectedTestRunCases.map((trc) => trc.testRunId))
    );

    // If not skipping, update TestRuns now; otherwise just collect their IDs
    if (!options.skipTestRunUpdate && uniqueAffectedTestRunIds.length > 0) {
      for (const testRunId of uniqueAffectedTestRunIds) {
        await updateTestRunForecast(testRunId, {
          alreadyRefreshedCaseIds: new Set(uniqueCaseIds),
          dbClient: rawDb,
          tenantId: options.tenantId,
        });
      }
    }
    // --- End TestRun forecast update ---

    return {
      updatedCaseIds: uniqueCaseIds,
      affectedTestRunIds: options.collectAffectedTestRuns
        ? uniqueAffectedTestRunIds
        : [],
    };
  } catch (error) {
    console.error(
      "Error updating group forecast for RepositoryCase ID %s:",
      repositoryCaseId,
      error
    );
    throw error;
  }
}

/**
 * Calculates and updates the forecast for a specific TestRun.
 * @param testRunId The ID of the TestRun to update.
 */
export async function updateTestRunForecast(
  testRunId: number,
  options: UpdateTestRunForecastOptions = {}
): Promise<void> {
  const rawDb = options.dbClient || defaultDb;

  if (process.env.DEBUG_FORECAST)
    console.log(`Updating forecast for TestRun ID: ${testRunId}`);
  try {
    // 1. Fetch all TestRunCases for this TestRun, including their status system name
    let testRunCasesWithDetails = await rawDb.testRunCases.findMany({
      // Exclude soft-deleted run memberships (cases removed from the run).
      where: { testRunId: testRunId, isDeleted: false },
      select: {
        repositoryCaseId: true,
        status: {
          select: {
            systemName: true,
          },
        },
      },
    });

    // Ensure repository case forecasts are current before recalculating the run forecast
    if (testRunCasesWithDetails.length > 0) {
      const processedCaseIds = new Set<number>(
        options.alreadyRefreshedCaseIds
          ? Array.from(options.alreadyRefreshedCaseIds)
          : []
      );

      const repositoryCaseIdsInRun = Array.from(
        new Set(testRunCasesWithDetails.map((trc) => trc.repositoryCaseId))
      );

      let refreshedAnyCase = false;

      for (const repositoryCaseId of repositoryCaseIdsInRun) {
        if (processedCaseIds.has(repositoryCaseId)) {
          continue;
        }

        const result = await updateRepositoryCaseForecast(repositoryCaseId, {
          skipTestRunUpdate: true,
          dbClient: rawDb,
          tenantId: options.tenantId,
        });

        if (result.updatedCaseIds.length > 0) {
          refreshedAnyCase = true;
          for (const refreshedId of result.updatedCaseIds) {
            processedCaseIds.add(refreshedId);
          }
        }
      }

      if (refreshedAnyCase) {
        // Refetch to capture any status changes that may have occurred during case refresh
        testRunCasesWithDetails = await rawDb.testRunCases.findMany({
          where: { testRunId: testRunId, isDeleted: false },
          select: {
            repositoryCaseId: true,
            status: {
              select: {
                systemName: true,
              },
            },
          },
        });
      }
    }

    // 2. Keep the cases still to run: no status, or the Untested status
    const repositoryCaseIdsToForecast = testRunCasesWithDetails
      .filter((trc) => isUntestedStatus(trc.status))
      .map((trc) => trc.repositoryCaseId);

    if (!repositoryCaseIdsToForecast.length) {
      // No applicable cases in this test run, so clear its forecasts (only if not already null)
      const currentRun = await rawDb.testRuns.findUnique({
        where: { id: testRunId },
        select: { forecastManual: true, forecastAutomated: true },
      });
      if (
        currentRun &&
        (currentRun.forecastManual !== null ||
          currentRun.forecastAutomated !== null)
      ) {
        await rawDb.testRuns.update({
          where: { id: testRunId },
          data: {
            forecastManual: null,
            forecastAutomated: null,
          },
        });
        // Same rawDb-skips-the-plugin reason as the case write above; the run
        // document carries both forecast fields too (`testRunSearch`).
        await syncTestRunToElasticsearch(
          testRunId,
          options.tenantId,
          rawDb
        ).catch((error: unknown) => {
          console.error(
            "Failed to sync run %s cleared forecast to Elasticsearch:",
            testRunId,
            error
          );
        });
      }
      if (process.env.DEBUG_FORECAST) {
        console.log(
          `Cleared forecasts for TestRun ID: ${testRunId} as no pending/untested cases were found`
        );
      }
      return;
    }

    // 3. Fetch the live RepositoryCases for these filtered IDs. A case that
    // is soft-deleted from the repository must not contribute its forecast
    // to the run total, even if a stale run membership still references it.
    const repositoryCases = await rawDb.repositoryCases.findMany({
      where: { id: { in: repositoryCaseIdsToForecast }, isDeleted: false },
      select: { forecastManual: true, forecastAutomated: true },
    });

    // 4. Calculate the sum of forecasts
    let totalForecastManual = 0;
    let totalForecastAutomated = 0;
    let hasManual = false;
    let hasAutomated = false;

    for (const rc of repositoryCases) {
      if (rc.forecastManual !== null) {
        totalForecastManual += rc.forecastManual;
        hasManual = true;
      }
      if (rc.forecastAutomated !== null) {
        totalForecastAutomated += rc.forecastAutomated;
        hasAutomated = true;
      }
    }

    // 5. Update the TestRun record only if values have changed
    const newForecastManual = hasManual ? totalForecastManual : null;
    const newForecastAutomated = hasAutomated
      ? parseFloat(totalForecastAutomated.toFixed(3))
      : null;

    const currentRun = await rawDb.testRuns.findUnique({
      where: { id: testRunId },
      select: { forecastManual: true, forecastAutomated: true },
    });

    if (
      !currentRun ||
      currentRun.forecastManual !== newForecastManual ||
      currentRun.forecastAutomated !== newForecastAutomated
    ) {
      await rawDb.testRuns.update({
        where: { id: testRunId },
        data: {
          forecastManual: newForecastManual,
          forecastAutomated: newForecastAutomated,
        },
      });
      // See the cleared-forecast write above — same plugin bypass.
      await syncTestRunToElasticsearch(
        testRunId,
        options.tenantId,
        rawDb
      ).catch((error: unknown) => {
        console.error(
          "Failed to sync run %s forecast to Elasticsearch:",
          testRunId,
          error
        );
      });
    }

    if (process.env.DEBUG_FORECAST) {
      console.log(
        `Updated TestRun ID ${testRunId} with forecastManual=${totalForecastManual}, forecastAutomated=${totalForecastAutomated}`
      );
    }
  } catch (error) {
    console.error(
      "Error updating forecast for TestRun ID %s:",
      testRunId,
      error
    );
    throw error;
  }
}

/**
 * Fetches all RepositoryCase IDs that are not deleted or archived.
 * @param options Optional options including dbClient for multi-tenant support
 * @returns An array of active RepositoryCase IDs.
 */
export async function getActiveRepositoryCaseIds(
  options: GetUniqueCaseGroupIdsOptions = {}
): Promise<number[]> {
  const rawDb = options.dbClient || defaultDb;

  if (process.env.DEBUG_FORECAST)
    console.log("Fetching active repository case IDs...");
  try {
    const cases = await rawDb.repositoryCases.findMany({
      where: {
        isDeleted: false,
        isArchived: false,
      },
      select: {
        id: true,
      },
    });
    const ids = cases.map((c) => c.id);
    if (process.env.DEBUG_FORECAST)
      console.log(`Found ${ids.length} active repository cases.`);
    return ids;
  } catch (error) {
    console.error("Error fetching active repository case IDs:", error);
    throw error; // Propagate error
  }
}

/**
 * Fetches unique case group representatives to avoid recalculating the same linked groups.
 * For each group of cases linked by SAME_TEST_DIFFERENT_SOURCE, returns only one representative case ID.
 * Processes cases in batches to avoid hitting database bind variable limits.
 * @param options Optional options including dbClient for multi-tenant support
 * @returns An array of representative RepositoryCase IDs, one per unique group.
 */
export async function getUniqueCaseGroupIds(
  options: GetUniqueCaseGroupIdsOptions = {}
): Promise<number[]> {
  const rawDb = options.dbClient || defaultDb;

  if (process.env.DEBUG_FORECAST)
    console.log("Fetching unique case group representatives...");
  try {
    const BATCH_SIZE = 1000;
    const processedCaseIds = new Set<number>();
    const uniqueRepresentatives: number[] = [];

    // First, get all active case IDs
    const allCaseIds = await rawDb.repositoryCases.findMany({
      where: {
        isDeleted: false,
        isArchived: false,
      },
      select: {
        id: true,
      },
    });

    const totalCases = allCaseIds.length;
    if (process.env.DEBUG_FORECAST)
      console.log(
        `Processing ${totalCases} active cases in batches of ${BATCH_SIZE}...`
      );

    // Process in batches to avoid bind variable limit
    for (let i = 0; i < allCaseIds.length; i += BATCH_SIZE) {
      const batchIds = allCaseIds.slice(i, i + BATCH_SIZE).map((c) => c.id);

      const casesWithLinks = await rawDb.repositoryCases.findMany({
        where: {
          id: { in: batchIds },
        },
        select: {
          id: true,
          linksFrom: {
            where: { type: "SAME_TEST_DIFFERENT_SOURCE", isDeleted: false },
            select: { caseBId: true },
          },
          linksTo: {
            where: { type: "SAME_TEST_DIFFERENT_SOURCE", isDeleted: false },
            select: { caseAId: true },
          },
        },
      });

      for (const caseData of casesWithLinks) {
        // Skip if we've already processed this case as part of another group
        if (processedCaseIds.has(caseData.id)) {
          continue;
        }

        // This case becomes the representative for its group
        uniqueRepresentatives.push(caseData.id);

        // Mark all cases in this group as processed
        const linkedIds = [
          caseData.id,
          ...caseData.linksFrom.map((l) => l.caseBId),
          ...caseData.linksTo.map((l) => l.caseAId),
        ];

        for (const linkedId of linkedIds) {
          processedCaseIds.add(linkedId);
        }
      }

      if (process.env.DEBUG_FORECAST) {
        console.log(
          `Processed batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(totalCases / BATCH_SIZE)}: ${uniqueRepresentatives.length} unique groups so far`
        );
      }
    }

    if (process.env.DEBUG_FORECAST) {
      console.log(
        `Found ${uniqueRepresentatives.length} unique case groups (from ${totalCases} total active cases)`
      );
    }
    return uniqueRepresentatives;
  } catch (error) {
    console.error("Error fetching unique case group IDs:", error);
    throw error;
  }
}

// Optional: Disconnect Prisma client on exit (important for graceful shutdown)
// This might be better handled in the worker's shutdown process
// process.on('exit', async () => {
//   await rawDb.$disconnect();
// });
