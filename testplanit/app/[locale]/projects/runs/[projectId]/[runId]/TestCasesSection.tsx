import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { SelectedTestCasesDrawer } from "@/components/SelectedTestCasesDrawer";
import { ApplicationArea } from "~/zenstack/models";
import { CirclePlay, Combine, Lock } from "lucide-react";
import {
  ActionBar,
  ActionButtonContent,
  collapsibleActionClass,
  useContainerCompact,
} from "@/components/ui/action-bar";
import { useTranslations } from "next-intl";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { ConfigurationNameDisplay } from "~/components/ConfigurationNameDisplay";
import { Button } from "~/components/ui/button";
import { MultiAsyncCombobox } from "~/components/ui/multi-async-combobox";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import {
  buildConfigurationGroupMemberLabels,
  buildConfigurationGroupWhere,
  isConfigurationGroupQueryEnabled,
  parseProjectIdParam,
  reconcileConfigurationSelection,
  resolveSelectionFromUrl,
} from "~/lib/configurationGroupSwitcher";
import { setSelectedRunCase } from "~/utils/runCaseSelection";
import { usePathname, useRouter } from "~/lib/navigation";
import type { RunCaseSelection } from "~/lib/execution/selection";
import ProjectRepository from "../../../repository/[projectId]/ProjectRepository";

// Import the TestRunWithRelations type and required related types
type WorkflowStateWithRelations = {
  id: number;
  name: string;
  order: number;
  iconId: number;
  colorId: number;
  isEnabled: boolean;
  isDeleted: boolean;
  isDefault: boolean;
  workflowType: string;
  scope: string;
  icon: {
    id: number;
    name: string;
  } | null;
  color: {
    id: number;
    order: number;
    value: string;
    colorFamilyId: number;
  } | null;
};

type TestRunWithRelations = {
  id: number;
  name: string;
  configId: number | null;
  milestoneId: number | null;
  stateId: number;
  note: any;
  docs: any;
  createdAt: Date;
  isDeleted: boolean;
  isCompleted: boolean;
  completedAt: Date | null;
  project: { id: number; name: string };
  configuration: { id: number; name: string } | null;
  configurationGroupId: string | null;
  milestone: any | null;
  state: WorkflowStateWithRelations;
  createdBy: { id: string; name: string };
  attachments: any[];
  testCases: Array<{
    id: number;
    order: number;
    repositoryCaseId: number;
  }>;
};

// Type for sibling test run in configuration selector
type SiblingTestRun = {
  id: number;
  name: string;
  configuration: { id: number; name: string } | null;
  testCases: Array<{
    repositoryCaseId: number;
  }>;
};

// Type for selected configuration info to pass to parent
export type SelectedConfigurationInfo = {
  id: number;
  name: string;
  configuration: { id: number; name: string } | null;
};

// Test Cases Section Component
interface TestCasesSectionProps {
  testRunData: TestRunWithRelations | null | undefined;
  isEditMode?: boolean;
  onTestCasesChange?: (testCaseIds: number[]) => void;
  canAddEdit: boolean;
  /** When true the run's composition is frozen: cases cannot be added, removed,
   * or reordered even in edit mode (execution & assignment still work). */
  compositionLocked?: boolean;
  refetchTestRun: () => void;
  onMultiConfigSelected?: (isMulti: boolean) => void;
  onSelectedConfigurationsChange?: (
    configs: SelectedConfigurationInfo[]
  ) => void;
  /** Rendered left of "Start manual testing" (e.g. Execute automated cases). */
  headerActions?: React.ReactNode;
  /** The case table's bulk selection in view mode, for `headerActions`. */
  onRunSelectionChange?: (selection: RunCaseSelection) => void;
  /** This run's cases behind the case table's active filters, in run order. */
  onRunFilteredCaseIdsChange?: (
    caseIds: number[] | null,
    runId?: number
  ) => void;
  /** The case "Start manual testing" opens; null when the filtered list has
   * no case to open. Omitted: the run's first case. */
  startCaseId?: number | null;
  /** The run holds automated cases (offers the Manual quick filter). */
  runHasAutomatedCases?: boolean;
  /** The case table's applied filters, as the texts their chips show. */
  onRunFilterTextsChange?: (texts: string[]) => void;
}

export function TestCasesSection({
  testRunData,
  isEditMode = false,
  onTestCasesChange,
  canAddEdit,
  compositionLocked = false,
  refetchTestRun: _refetchTestRun,
  onMultiConfigSelected,
  onSelectedConfigurationsChange,
  headerActions,
  onRunSelectionChange,
  onRunFilteredCaseIdsChange,
  startCaseId,
  runHasAutomatedCases,
  onRunFilterTextsChange,
}: TestCasesSectionProps) {
  const t = useTranslations();
  // Below this width the header's action buttons fall back to icons that
  // reveal their label on hover, like the run header's action bar.
  const { ref: headerRef, compact: headerCompact } = useContainerCompact(560);
  const router = useRouter();
  const params = useParams<{ projectId: string; runId: string }>();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const selectedCaseId = searchParams.get("selectedCase")
    ? parseInt(searchParams.get("selectedCase")!)
    : null;

  const selectedRunParam = searchParams.get("selectedRun");

  // Parse configurations from URL
  const configurationsFromUrl = useMemo(() => {
    const configsParam = searchParams.get("configs");
    if (!configsParam) return null;
    return configsParam
      .split(",")
      .map((id) => parseInt(id))
      .filter((id) => !isNaN(id));
  }, [searchParams]);

  const [selectedTestCases, setSelectedTestCases] = useState<number[]>(
    testRunData?.testCases.map((tc) => tc.repositoryCaseId) || []
  );
  const [isTableReady, setIsTableReady] = useState(false);
  const scrollAttempts = useRef(0);
  const maxScrollAttempts = 10; // Maximum number of attempts to scroll
  const scrollInterval = useRef<NodeJS.Timeout | null>(null);
  const hasInitializedFromUrl = useRef(false);

  // State for multi-config test run configuration selection
  const [selectedConfigurations, setSelectedConfigurations] = useState<
    SiblingTestRun[]
  >([]);

  // Fetch permissions
  const {
    permissions: testRunResultPermissions,
    isLoading: isLoadingPermissions,
  } = useProjectPermissions(params.projectId, "TestRunResults");
  const canAddEditResults = testRunResultPermissions?.canAddEdit ?? false;

  // Group membership is editable, so the sibling query is scoped to this run's
  // project: a stale or hand-written group id must not surface runs from
  // another project.
  const groupProjectId =
    testRunData?.project?.id ?? parseProjectIdParam(params.projectId);
  const siblingQueryScope = {
    configurationGroupId: testRunData?.configurationGroupId,
    projectId: groupProjectId,
  };

  // Fetch sibling test runs for multi-config test runs
  const { data: siblingTestRunsData } = useClientQueries(
    schema
  ).testRuns.useFindMany(
    {
      where: buildConfigurationGroupWhere(siblingQueryScope),
      select: {
        id: true,
        name: true,
        configuration: {
          select: {
            id: true,
            name: true,
          },
        },
        testCases: {
          where: { isDeleted: false },
          select: {
            repositoryCaseId: true,
          },
        },
      },
      // Two members may share a configuration, so break ties on id to keep the
      // switcher's order stable.
      orderBy: [{ configuration: { name: "asc" } }, { id: "asc" }],
    },
    {
      enabled: isConfigurationGroupQueryEnabled(siblingQueryScope),
    }
  );

  // Transform the data to match our SiblingTestRun type
  const siblingTestRuns: SiblingTestRun[] = useMemo(() => {
    if (!siblingTestRunsData) return [];
    return siblingTestRunsData.map((run) => ({
      id: run.id,
      name: run.name,
      configuration: run.configuration,
      testCases: run.testCases,
    }));
  }, [siblingTestRunsData]);

  // Two runs in a group may share a configuration, so a configuration name is
  // not always enough to tell members apart — those entries carry the run name.
  const memberLabels = useMemo(
    () =>
      buildConfigurationGroupMemberLabels(siblingTestRuns, {
        noConfiguration: t("common.labels.noConfiguration"),
        withMemberName: (values) =>
          t("common.labels.configurationWithName", values),
      }),
    [siblingTestRuns, t]
  );

  const memberLabel = (run: SiblingTestRun) =>
    memberLabels.get(run.id) ?? run.name;

  // Initialize the selection from the URL (or the viewed run) once, then keep it
  // reconciled: membership can change while the page is open, and a run that
  // left the group must not stay selected.
  useEffect(() => {
    if (!testRunData) return;

    const reconciled = reconcileConfigurationSelection(
      selectedConfigurations,
      siblingTestRuns
    );

    if (
      reconciled.length === 0 &&
      siblingTestRuns.length > 0 &&
      !hasInitializedFromUrl.current
    ) {
      // Ids from the URL are resolved against real membership, so an unrelated
      // run id in `?configs=` is ignored.
      const fromUrl = resolveSelectionFromUrl(
        siblingTestRuns,
        configurationsFromUrl
      );
      const currentRun = siblingTestRuns.find(
        (run) => run.id === testRunData.id
      );
      const seeded =
        fromUrl.length > 0 ? fromUrl : currentRun ? [currentRun] : [];

      if (seeded.length > 0) {
        hasInitializedFromUrl.current = true;
        setSelectedConfigurations(seeded);
        return;
      }
    }

    if (reconciled !== selectedConfigurations) {
      setSelectedConfigurations([...reconciled]);
    }
  }, [
    siblingTestRuns,
    testRunData,
    selectedConfigurations,
    configurationsFromUrl,
  ]);

  // Compute the selected run IDs for multi-config runs. Depends on the run's
  // id fields rather than `testRunData`: that object changes identity on every
  // live wake-up, and a new array here rebuilds the case table's columns
  // (remounting every cell of every row).
  const testRunId = testRunData?.id;
  const configurationGroupId = testRunData?.configurationGroupId;
  const selectedRunIds = useMemo(() => {
    if (!configurationGroupId || selectedConfigurations.length === 0) {
      // Not a multi-config run or no configurations selected, use current run only
      return testRunId ? [testRunId] : [];
    }
    return selectedConfigurations.map((run) => run.id);
  }, [testRunId, configurationGroupId, selectedConfigurations]);

  // The run's case ids, keyed on their contents for the same reason: a result
  // recorded by anyone changes a case's status and so `testRunData.testCases`,
  // but only adding or removing a case should reach the case table.
  const runCaseIdsKey = (testRunData?.testCases ?? [])
    .map((tc) => tc.repositoryCaseId)
    .join(",");
  const runCaseIds = useMemo(
    () => (runCaseIdsKey ? runCaseIdsKey.split(",").map(Number) : []),
    [runCaseIdsKey]
  );

  // Compute the combined test cases count from all selected configurations (for display)
  const combinedTestCasesCount = useMemo(() => {
    if (
      !testRunData?.configurationGroupId ||
      selectedConfigurations.length === 0
    ) {
      return testRunData?.testCases.length || 0;
    }
    // Sum up test cases from all selected configurations
    return selectedConfigurations.reduce(
      (total, run) => total + run.testCases.length,
      0
    );
  }, [testRunData, selectedConfigurations]);

  // Compute the unique test cases count across all selected configurations
  const uniqueTestCasesCount = useMemo(() => {
    if (
      !testRunData?.configurationGroupId ||
      selectedConfigurations.length <= 1
    ) {
      return testRunData?.testCases.length || 0;
    }
    // Get unique repository case IDs across all selected configurations
    const uniqueCaseIds = new Set<number>();
    selectedConfigurations.forEach((run) => {
      run.testCases.forEach((tc) => {
        uniqueCaseIds.add(tc.repositoryCaseId);
      });
    });
    return uniqueCaseIds.size;
  }, [testRunData, selectedConfigurations]);

  // Check if this is a multi-config test run
  const isMultiConfigRun =
    !!testRunData?.configurationGroupId && (siblingTestRuns?.length || 0) > 1;

  // Notify parent when multiple configurations are selected
  useEffect(() => {
    if (onMultiConfigSelected) {
      onMultiConfigSelected(selectedConfigurations.length > 1);
    }
  }, [selectedConfigurations.length, onMultiConfigSelected]);

  // Notify parent when selected configurations change. Once the selection has
  // been seeded, an empty selection is reported too: the group can be dissolved
  // while the page is open and the parent must not keep querying ex-members.
  useEffect(() => {
    if (
      onSelectedConfigurationsChange &&
      (selectedConfigurations.length > 0 || hasInitializedFromUrl.current)
    ) {
      const configInfos: SelectedConfigurationInfo[] =
        selectedConfigurations.map((run) => ({
          id: run.id,
          name: run.name,
          configuration: run.configuration,
        }));
      onSelectedConfigurationsChange(configInfos);
    }
  }, [selectedConfigurations, onSelectedConfigurationsChange]);

  // Sync selected configurations to URL and handle navigation
  useEffect(() => {
    if (selectedConfigurations.length === 0 || !testRunData) return;

    const newSearchParams = new URLSearchParams(searchParams.toString());

    if (selectedConfigurations.length === 1) {
      // Single configuration selected
      newSearchParams.delete("configs");

      if (selectedConfigurations[0].id !== testRunData.id) {
        // Navigate to the different run
        router.push(
          `/projects/runs/${params.projectId}/${selectedConfigurations[0].id}?${newSearchParams.toString()}`
        );
      } else {
        // Same run, just update URL to remove configs param if present
        const currentConfigs = searchParams.get("configs");
        if (currentConfigs) {
          router.replace(`${pathname}?${newSearchParams.toString()}`, {
            scroll: false,
          });
        }
      }
    } else {
      // Multiple configurations selected - update URL with configs param
      const configIds = selectedConfigurations.map((run) => run.id).join(",");
      const currentConfigs = searchParams.get("configs");

      if (currentConfigs !== configIds) {
        newSearchParams.set("configs", configIds);
        router.replace(`${pathname}?${newSearchParams.toString()}`, {
          scroll: false,
        });
      }
    }
  }, [
    selectedConfigurations,
    testRunData,
    router,
    params.projectId,
    searchParams,
    pathname,
  ]);

  // Update the parent component when selected test cases change
  useEffect(() => {
    if (onTestCasesChange) {
      onTestCasesChange(selectedTestCases);
    }
  }, [selectedTestCases, onTestCasesChange]);

  // Scroll to selected test case when component mounts and table is ready
  useEffect(() => {
    if (selectedCaseId && isTableReady) {
      // Clear any existing interval
      if (scrollInterval.current) {
        clearInterval(scrollInterval.current);
      }

      // Reset scroll attempts
      scrollAttempts.current = 0;

      // Set up an interval to attempt scrolling
      scrollInterval.current = setInterval(() => {
        // With several configurations listed the case has one row per run;
        // only the highlighted one is the row that was opened.
        const selectedRow = document.querySelector(
          selectedRunParam
            ? `[data-row-id="${selectedCaseId}"][data-row-selected="true"]`
            : `[data-row-id="${selectedCaseId}"]`
        );

        if (selectedRow) {
          selectedRow.scrollIntoView({ behavior: "smooth", block: "center" });
          // Successfully found and scrolled to the element
          if (scrollInterval.current) {
            clearInterval(scrollInterval.current);
          }
        } else {
          scrollAttempts.current += 1;
          if (scrollAttempts.current >= maxScrollAttempts) {
            // Give up after max attempts
            if (scrollInterval.current) {
              clearInterval(scrollInterval.current);
            }
          }
        }
      }, 100); // Try every 100ms

      // Cleanup function
      return () => {
        if (scrollInterval.current) {
          clearInterval(scrollInterval.current);
        }
      };
    }
  }, [selectedCaseId, selectedRunParam, isTableReady]);

  // Set table ready state after a short delay to ensure rendering is complete
  useEffect(() => {
    const timer = setTimeout(() => {
      setIsTableReady(true);
    }, 500); // Wait for 500ms after mount

    return () => clearTimeout(timer);
  }, []);

  if (!testRunData) return null;

  const handleStartTesting = () => {
    if (testRunData && testRunData.testCases.length > 0) {
      const sortedTestCases = [...testRunData.testCases].sort(
        (a, b) => a.order - b.order
      );
      const firstTestCaseId =
        startCaseId !== undefined
          ? startCaseId
          : sortedTestCases[0]?.repositoryCaseId;
      if (firstTestCaseId) {
        const newSearchParams = new URLSearchParams(searchParams.toString());
        setSelectedRunCase(newSearchParams, firstTestCaseId);
        router.push(`${pathname}?${newSearchParams.toString()}`);
      }
    }
  };

  // Helper function to fetch configurations for the combobox
  const fetchConfigurations = async (
    query: string,
    page: number,
    pageSize: number
  ) => {
    // Filter by search query if provided
    let filtered = siblingTestRuns;
    if (query) {
      const lowerQuery = query.toLowerCase();
      filtered = siblingTestRuns.filter(
        (run) =>
          run.name.toLowerCase().includes(lowerQuery) ||
          run.configuration?.name?.toLowerCase().includes(lowerQuery) ||
          memberLabel(run).toLowerCase().includes(lowerQuery)
      );
    }

    // Apply pagination
    const start = page * pageSize;
    const end = start + pageSize;
    const results = filtered.slice(start, end);

    return {
      results,
      total: filtered.length,
    };
  };

  return (
    <div className="space-y-4">
      <div ref={headerRef} className="flex items-center justify-between">
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-md font-semibold">
            {isMultiConfigRun && selectedConfigurations.length > 1
              ? t("common.labels.casesInRunMultiConfig", {
                  uniqueCount: uniqueTestCasesCount,
                  configCount: selectedConfigurations.length,
                  totalCount: combinedTestCasesCount,
                })
              : t("common.labels.casesInRun", {
                  count: isEditMode
                    ? selectedTestCases.length
                    : testRunData.testCases.length,
                })}
          </span>
          {isEditMode &&
            canAddEdit &&
            !compositionLocked &&
            selectedTestCases.length > 0 && (
              <SelectedTestCasesDrawer
                selectedTestCases={selectedTestCases}
                onSelectionChange={setSelectedTestCases}
                projectId={Number(params.projectId)}
              />
            )}
        </div>
        <ActionBar compact={headerCompact} className="shrink-0 gap-2">
          {!isEditMode && headerActions}
          {!isEditMode &&
            !testRunData.isCompleted &&
            testRunData.testCases.length > 0 &&
            !isLoadingPermissions &&
            canAddEditResults && (
              <Button
                variant="default"
                size="sm"
                onClick={handleStartTesting}
                disabled={isLoadingPermissions || startCaseId === null}
                className={headerCompact ? collapsibleActionClass(true) : ""}
                aria-label={t("common.actions.startTesting")}
                data-testid="start-manual-testing-button"
              >
                {headerCompact ? (
                  <ActionButtonContent
                    icon={CirclePlay}
                    label={t("common.actions.startTesting")}
                  />
                ) : (
                  <>
                    <CirclePlay className="h-4 w-4" />
                    {t("common.actions.startTesting")}
                  </>
                )}
              </Button>
            )}
        </ActionBar>
      </div>

      {/* Configuration selector for multi-config test runs */}
      {isMultiConfigRun && !isEditMode && (
        <div className="flex items-center gap-2">
          <div className="flex shrink-0 items-center gap-1 font-semibold">
            <Combine className="h-4 w-4" />
            <span>{t("common.fields.configurations")}:</span>
          </div>
          <MultiAsyncCombobox<SiblingTestRun>
            value={selectedConfigurations}
            onValueChange={setSelectedConfigurations}
            fetchOptions={fetchConfigurations}
            renderOption={(option) => (
              <div className="flex w-11/12 items-center justify-between gap-2">
                <ConfigurationNameDisplay
                  configuration={option.configuration}
                  name={memberLabel(option)}
                  truncate
                />
                <span className="text-xs whitespace-nowrap text-muted-foreground">
                  {"("}
                  {t("charts.testCases", { count: option.testCases.length })}
                  {")"}
                </span>
              </div>
            )}
            renderSelectedOption={(option) => (
              <span>{memberLabel(option)}</span>
            )}
            getOptionValue={(option) => option.id}
            getOptionLabel={(option) => memberLabel(option)}
            placeholder={t("common.placeholders.selectConfigurations")}
            className="flex-1"
          />
        </div>
      )}

      {/* Composition-lock notice: the case set is frozen; execution continues. */}
      {compositionLocked && (
        <div className="flex items-center gap-2 rounded-md border border-border bg-muted/50 p-2 text-sm text-muted-foreground">
          <Lock className="h-4 w-4 shrink-0" />
          <span>{t("runs.composition.frozenNotice")}</span>
        </div>
      )}

      <div className="space-y-4">
        {(isEditMode || testRunData.testCases.length > 0) && (
          <ProjectRepository
            isSelectionMode={isEditMode && canAddEdit && !compositionLocked}
            selectedTestCases={
              isEditMode && !compositionLocked ? selectedTestCases : runCaseIds
            }
            selectedRunIds={
              isMultiConfigRun && (!isEditMode || compositionLocked)
                ? selectedRunIds
                : undefined
            }
            onSelectionChange={setSelectedTestCases}
            hideHeader={true}
            // A composition-locked run's case set is frozen, so render it in
            // read-only run mode even in edit mode — same as an unlocked run's
            // view — which also hides the repository management buttons that the
            // non-run, non-selection mode would otherwise show.
            isRunMode={!isEditMode || compositionLocked}
            onRunSelectionChange={onRunSelectionChange}
            onRunFilteredCaseIdsChange={onRunFilteredCaseIdsChange}
            runHasAutomatedCases={runHasAutomatedCases}
            onRunFilterTextsChange={onRunFilterTextsChange}
            isCompleted={testRunData.isCompleted}
            compositionLocked={compositionLocked}
            projectId={params.projectId}
            ApplicationArea={ApplicationArea.TestRuns}
          />
        )}
        {!isEditMode && testRunData.testCases.length === 0 && (
          <div className="py-8 text-center text-sm text-muted-foreground">
            <p>{t("common.labels.noTestCasesSelected")}</p>
            <p className="mt-2">{t("common.labels.editToSelectTestCases")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
