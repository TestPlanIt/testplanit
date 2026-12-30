"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { AutomationRunsCard } from "@/components/AutomationRunsCard";
import { CollapsibleSummarySection } from "@/components/CollapsibleSummarySection";
import { SummaryCardGrid } from "@/components/SummaryCardGrid";
import CompletedRunsLineChart from "@/components/dataVisualizations/CompletedRunsLineChart";
import RecentResultsDonut from "@/components/dataVisualizations/RecentResultsDonut";
import SummarySunburstChart, {
  SunburstHierarchyNode,
  SunburstLegendItem,
} from "@/components/dataVisualizations/SummarySunburstChart";
import { DateFormatter } from "@/components/DateFormatter";
import { useDebounce } from "@/components/Debounce";
import { PageFileDropOverlay } from "@/components/PageFileDropOverlay";
import { ProjectIcon } from "@/components/ProjectIcon";
import { Filter } from "@/components/tables/Filter";
import { PaginationComponent } from "@/components/tables/Pagination";
import { PaginationInfo } from "@/components/tables/PaginationControls";
import TestResultsImportDialog from "@/components/TestResultsImportDialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SimpleDndProvider } from "@/components/ui/SimpleDndProvider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageTitle, SectionHeader } from "@/components/ui/typography";
import { HelpPopover } from "@/components/ui/help-popover";
import { ApplicationArea } from "~/zenstack/models";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CircleCheck,
  CircleDot,
  CirclePlus,
  Maximize2,
  Upload,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import * as React from "react";
import { use, useCallback, useEffect, useMemo, useState } from "react";
import type { CompletedTestRunsResponse } from "~/app/api/test-runs/completed/route";
import { Loading } from "~/components/Loading";
import LoadingSpinner from "~/components/LoadingSpinner";
import { usePageFileDrop } from "~/hooks/usePageFileDrop";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { useRequireAuth } from "~/hooks/useRequireAuth";
import { useTabState } from "~/hooks/useTabState";
import {
  PaginationProvider,
  usePagination,
} from "~/lib/contexts/PaginationContext";
import { usePageSizeOptions } from "~/hooks/usePageSizeOptions";
import { usePathname, useRouter } from "~/lib/navigation";
import { toHumanReadable } from "~/utils/duration";
import {
  hasAutomatedResultsView,
  isAutomatedTestRunType,
} from "~/utils/testResultTypes";
import AddTestRunModal from "./AddTestRunModal";
import DuplicateTestRunDialog, {
  AddTestRunModalInitProps,
} from "./DuplicateTestRunDialog";
import { RunFilterChips } from "./RunFilterChips";
import {
  EMPTY_RUN_FILTERS,
  isAnyRunFilterActive,
  parseStoredRunFilters,
  runFiltersStorageKey,
  runTypeFilterFor,
  type RunFilters,
} from "./runFilters";
import TestRunDisplay, { type TestRunsWithDetails } from "./TestRunDisplay";
import { apiFetch } from "~/lib/basePath";

interface ProjectTestRunsProps {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

interface ZoomedChartDetails {
  type: "sunburst" | "donut" | "line";
  data: any;
  title: string;
  projectId?: string;
  isZoomed?: boolean;
  onTestRunClick?: (testRunId: string) => void;
  onLegendDataGenerated?: (items: SunburstLegendItem[]) => void;
  onTotalCalculated?: (total: number) => void;
}

const ProjectTestRuns: React.FC<ProjectTestRunsProps> = ({ params }) => {
  const t = useTranslations("runs");
  const tGlobal = useTranslations();
  const tCommon = useTranslations("common");
  const { projectId } = use(params);
  const router = useRouter();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const [isLoading, setIsLoading] = useState(true);
  const {
    session,
    isLoading: isAuthLoading,
    isAuthenticated,
  } = useRequireAuth();
  const locale = useLocale();

  // Tab State - persisted in URL
  const [activeTab, setActiveTab] = useTabState("tab", "active");
  const queryClient = useQueryClient();

  // Pagination from context (URL-persisted and respects user preferences)
  const {
    currentPage: completedRunsPage,
    setCurrentPage: setCompletedRunsPage,
    pageSize: completedRunsPageSize,
    setPageSize: setCompletedRunsPageSize,
    setTotalItems,
    startIndex: completedRunsStartIndex,
    endIndex: completedRunsEndIndex,
    totalPages: totalCompletedRunsPages,
  } = usePagination();

  // Filter State for Completed Runs
  const [completedRunsSearchString, setCompletedRunsSearchString] =
    useState("");
  const debouncedCompletedRunsSearchString = useDebounce(
    completedRunsSearchString,
    500
  );

  // Run list filters (Manual / Automated / My Test Runs), applied to both the
  // Active and Completed tabs and remembered per project in localStorage: they
  // are a personal working preference on a page people return to constantly,
  // not something to re-pick every visit.
  //
  // "My Test Runs" = the signed-in user created the run, is assigned a case in
  // it, or recorded a result in it — the same three roles the row's
  // contributor avatars credit (see TestRunItem's MemberList).
  const [runFilters, setRunFilters] = useState<RunFilters>(EMPTY_RUN_FILTERS);
  const [filtersHydrated, setFiltersHydrated] = useState(false);

  // Read in an effect, not in the initializer: localStorage isn't available
  // during SSR and reading it inline would hydrate-mismatch.
  useEffect(() => {
    try {
      setRunFilters(
        parseStoredRunFilters(
          window.localStorage.getItem(runFiltersStorageKey(projectId))
        )
      );
    } catch {
      // localStorage unavailable (private mode) — no filters.
    } finally {
      setFiltersHydrated(true);
    }
  }, [projectId]);

  const handleRunFiltersChange = useCallback(
    (next: RunFilters) => {
      setRunFilters(next);
      try {
        window.localStorage.setItem(
          runFiltersStorageKey(projectId),
          JSON.stringify(next)
        );
      } catch {
        // Persistence is best-effort.
      }
    },
    [projectId]
  );

  const runTypeFilter = runTypeFilterFor(runFilters);
  const participantFilterActive = runFilters.mine;
  const participantFilter = participantFilterActive ? "mine" : "all";
  const anyRunFilterActive = isAnyRunFilterActive(runFilters);

  // Calculate pagination for completed runs
  const effectiveCompletedPageSize =
    typeof completedRunsPageSize === "number" ? completedRunsPageSize : 999999; // Large number for "All"
  const _completedRunsSkip =
    (completedRunsPage - 1) * effectiveCompletedPageSize;

  // State for Sunburst Legend
  const [, setSunburstLegendItems] = useState<SunburstLegendItem[]>([]);

  // New state for the total remaining estimate to be displayed below sunburst
  const [
    totalRemainingEstimateForDisplay,
    setTotalRemainingEstimateForDisplay,
  ] = useState<number>(0);

  // Derived values for recent results, automated results, and completed runs
  // charts are computed below via useMemo from query data.

  // State for chart overlay
  const [isChartDialogOpen, setIsChartDialogOpen] = useState(false);
  const [zoomedChartDetails, setZoomedChartDetails] =
    useState<ZoomedChartDetails | null>(null);

  // State for the existing AddTestRunModal (for new runs)
  const [isAddTestRunModalOpen, setIsAddTestRunModalOpen] = useState(false);
  const [modalSelectedTestCases, setModalSelectedTestCases] = useState<
    number[]
  >([]);
  // Optional handoff extras (create-run-from-milestone-issues): issues to
  // pre-link and the milestone to pre-select on the Add Run form.
  const [modalLinkedIssueIds, setModalLinkedIssueIds] = useState<number[]>([]);
  const [modalDefaultMilestoneId, setModalDefaultMilestoneId] = useState<
    number | undefined
  >(undefined);

  // Debug: Log when modalSelectedTestCases changes
  useEffect(() => {
    // console.log("modalSelectedTestCases updated to:", modalSelectedTestCases);
  }, [modalSelectedTestCases]);

  // New handler for the main "Add Test Run" modal open state change
  const handleCloseAddTestRunModal = useCallback(() => {
    setIsAddTestRunModalOpen(false);
    // Clear URL params when closing this specific modal
    router.replace(pathname, { scroll: false });
    // Clear sessionStorage when modal closes
    sessionStorage.removeItem("createTestRun_selectedCases");
    sessionStorage.removeItem("createTestRun_linkedIssues");
    sessionStorage.removeItem("createTestRun_milestoneId");
    // Clear selected test cases
    setModalSelectedTestCases([]);
    setModalLinkedIssueIds([]);
    setModalDefaultMilestoneId(undefined);
  }, [router, setIsAddTestRunModalOpen, pathname]);

  // New state for DuplicateTestRunDialog and subsequent AddTestRunModal for duplication
  const [isDuplicateDialogOpen, setIsDuplicateDialogOpen] = useState(false);
  const [runDetailsForDuplicateDialog, setRunDetailsForDuplicateDialog] =
    useState<{
      testRunId: number;
      projectId: number; // Already available as numericProjectId
      testRunName: string;
    } | null>(null);
  const [isAddRunModalOpenForDuplicate, setIsAddRunModalOpenForDuplicate] =
    useState(false);
  const [
    addRunModalInitPropsForDuplicate,
    setAddRunModalInitPropsForDuplicate,
  ] = useState<AddTestRunModalInitProps | null>(null);

  // Callback for legend data from Sunburst chart - Memoized
  const handleLegendDataGenerated = useCallback(
    (items: SunburstLegendItem[]) => {
      // Prevent unnecessary state updates if items haven't actually changed
      // This is a shallow comparison, for deep comparison a library or custom logic would be needed
      // but for simple legend items (id, name, color strings) this might be sufficient.
      setSunburstLegendItems((currentItems) => {
        if (
          currentItems.length === items.length &&
          currentItems.every(
            (item, index) =>
              item.id === items[index].id &&
              item.name === items[index].name &&
              item.color === items[index].color
          )
        ) {
          return currentItems; // No change, return current state to avoid re-render
        }
        return items; // New items, update state
      });
    },
    [setSunburstLegendItems]
  ); // setSunburstLegendItems is stable

  // Callback for total calculated by Sunburst chart
  const handleSunburstTotalCalculated = useCallback(
    (totalValue: number) => {
      setTotalRemainingEstimateForDisplay(totalValue);
    },
    [setTotalRemainingEstimateForDisplay]
  );

  // Callback for Sunburst Test Run clicks
  const handleTestRunSunburstClick = useCallback(
    (testRunId: string) => {
      if (projectId && testRunId) {
        const href = `/projects/runs/${projectId}/${testRunId}`;
        router.push(href);
      } else {
        console.error("Missing projectId or testRunId for navigation", {
          projectId,
          testRunId,
        });
      }
    },
    [router, projectId]
  );

  const openAddRunParam = searchParams.get("openAddRun");

  useEffect(() => {
    const shouldOpenByUrl = openAddRunParam === "true";

    if (shouldOpenByUrl) {
      // Read selected cases from sessionStorage instead of URL to avoid length limits
      const storedCases = sessionStorage.getItem("createTestRun_selectedCases");
      // console.log("Reading from sessionStorage:", storedCases);
      const casesFromStorage = storedCases ? JSON.parse(storedCases) : [];

      // console.log("Parsed cases from storage:", casesFromStorage);
      setModalSelectedTestCases(casesFromStorage);

      const storedIssues = sessionStorage.getItem("createTestRun_linkedIssues");
      const issuesFromStorage = storedIssues ? JSON.parse(storedIssues) : [];
      setModalLinkedIssueIds(
        Array.isArray(issuesFromStorage) ? issuesFromStorage : []
      );

      const storedMilestoneId = sessionStorage.getItem(
        "createTestRun_milestoneId"
      );
      const parsedMilestoneId = storedMilestoneId
        ? Number(storedMilestoneId)
        : NaN;
      setModalDefaultMilestoneId(
        Number.isInteger(parsedMilestoneId) ? parsedMilestoneId : undefined
      );

      // Don't clear sessionStorage here - clear it when modal closes to avoid fast refresh issues
    }

    // Open modal after setting the cases to ensure they're available
    setIsAddTestRunModalOpen(shouldOpenByUrl);
  }, [openAddRunParam]);

  const numericProjectId = useMemo(() => {
    const id = parseInt(projectId, 10);
    return isNaN(id) ? null : id;
  }, [projectId]);

  // Function to open the DuplicateTestRunDialog
  // This would be called from a UI element (e.g., a button in a TestRunItem context menu)
  const handleOpenDuplicateDialog = useCallback(
    (run: { id: number; name: string }) => {
      if (!numericProjectId) return;
      setRunDetailsForDuplicateDialog({
        testRunId: run.id,
        projectId: numericProjectId, // Use the existing numericProjectId
        testRunName: run.name,
      });
      setIsDuplicateDialogOpen(true);
    },
    [numericProjectId]
  );

  // Callback for DuplicateTestRunDialog to pass data and proceed to AddTestRunModal
  const handlePrepareCloneDataAndProceed = useCallback(
    (props: AddTestRunModalInitProps) => {
      setAddRunModalInitPropsForDuplicate(props);
      setIsAddRunModalOpenForDuplicate(true);
      setIsDuplicateDialogOpen(false);
      setRunDetailsForDuplicateDialog(null);
    },
    []
  );

  // Define the selection structure explicitly (incompleteTestRuns needs to be defined before donutChartData)
  const querySelect = {
    id: true,
    name: true,
    isCompleted: true,
    testRunType: true,
    completedAt: true,
    createdAt: true,
    note: true,
    docs: true,
    projectId: true,
    configId: true,
    configurationGroupId: true,
    milestoneId: true,
    stateId: true,
    forecastManual: true,
    forecastAutomated: true,
    configuration: true,
    milestone: {
      include: {
        milestoneType: {
          include: {
            icon: true,
          },
        },
        children: {
          include: {
            milestoneType: true,
          },
        },
      },
    },
    state: {
      include: {
        icon: true,
        color: true,
      },
    },
    createdBy: true,
    project: true,
    // Removed testCases, tags, issues, results - these are fetched separately
    // by TestRunDisplay and TestRunCasesSummary to avoid N+1 queries
  };

  const {
    data: allIncompleteTestRuns,
    isLoading: isLoadingIncompleteRuns,
    refetch: refetchIncompleteTestRuns,
  } = useClientQueries(schema).testRuns.useFindMany(
    {
      where: {
        AND: [
          { projectId: numericProjectId ?? undefined },
          { isCompleted: false },
          { isDeleted: false },
        ],
      },
      orderBy: [{ createdAt: "asc" }, { completedAt: "asc" }],
      select: querySelect,
    },
    {
      refetchInterval: activeTab === "active" ? 30000 : false, // Refetch every 30s when on active tab
    }
  ) ?? { data: [], isLoading: false, refetch: () => {} };

  // In-progress automated runs for the summary card — unaffected by the
  // list's manual/automated filter; the card always reflects what CI is
  // doing right now.
  const activeAutomatedRuns = useMemo(
    () =>
      (allIncompleteTestRuns ?? []).filter((run) =>
        isAutomatedTestRunType(run.testRunType)
      ),
    [allIncompleteTestRuns]
  );

  // Ids of the ACTIVE runs the signed-in user participates in. Kept as its own
  // id-only query rather than folded into the list query above for two
  // reasons: the AutomationRunsCard reads that list and must keep reflecting
  // every in-progress automated run regardless of this filter, and toggling
  // the filter then costs one small round trip instead of refetching the whole
  // list payload. The completed tab filters server-side instead — it is
  // already paginated there (see /api/test-runs/completed).
  const currentUserId = session?.user?.id;
  const { data: participantRunRows, isLoading: isLoadingParticipantRuns } =
    useClientQueries(schema).testRuns.useFindMany(
      {
        where: {
          projectId: numericProjectId ?? undefined,
          isCompleted: false,
          isDeleted: false,
          OR: [
            { createdById: currentUserId },
            {
              testCases: {
                some: { isDeleted: false, assignedToId: currentUserId },
              },
            },
            {
              results: {
                some: { isDeleted: false, executedById: currentUserId },
              },
            },
          ],
        },
        select: { id: true },
      },
      {
        enabled:
          participantFilterActive &&
          !!numericProjectId &&
          !!currentUserId &&
          activeTab === "active",
        staleTime: 30000,
      }
    ) ?? { data: [], isLoading: false };

  const participantRunIds = useMemo(
    () => new Set((participantRunRows ?? []).map((run) => run.id)),
    [participantRunRows]
  );

  // Apply type + participation filters to incomplete (active) runs
  const incompleteTestRuns = useMemo(() => {
    if (!allIncompleteTestRuns) return [];
    let runs = allIncompleteTestRuns;

    if (runTypeFilter === "manual") {
      runs = runs.filter((run) => !isAutomatedTestRunType(run.testRunType));
    } else if (runTypeFilter === "automated") {
      runs = runs.filter((run) => hasAutomatedResultsView(run.testRunType));
    }

    if (participantFilterActive) {
      runs = runs.filter((run) => participantRunIds.has(run.id));
    }

    return runs;
  }, [
    allIncompleteTestRuns,
    runTypeFilter,
    participantFilterActive,
    participantRunIds,
  ]);

  // Handle tab change with query invalidation
  const handleTabChange = useCallback(
    (newTab: string) => {
      setActiveTab(newTab);
      if (newTab === "completed" && numericProjectId) {
        // Invalidate completed runs query to fetch fresh data
        void queryClient.invalidateQueries({
          queryKey: ["completedTestRuns", numericProjectId],
        });
      } else if (newTab === "active") {
        // Refetch active runs when switching to active tab
        void refetchIncompleteTestRuns();
      }
    },
    [setActiveTab, numericProjectId, queryClient, refetchIncompleteTestRuns]
  );

  // Prepare data for Sunburst Chart
  // NOTE: Disabled due to performance optimization - testCases data is no longer fetched in the main query
  const sunburstChartData: SunburstHierarchyNode = useMemo(() => {
    const root: SunburstHierarchyNode = {
      id: "root",
      name: t("summary.allActiveRuns"),
      itemType: "root",
      children: [],
    };
    return root;
  }, [t]);

  const { permissions, isLoading: isLoadingPermissions } =
    useProjectPermissions(numericProjectId ?? -1, ApplicationArea.TestRuns);

  // Drag/drop from desktop to import test results
  const canAddEdit = permissions?.canAddEdit ?? false;

  const [droppedFiles, setDroppedFiles] = useState<File[]>([]);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const tFileDropZone = useTranslations("common.fileDropZone");

  const { isDragActive } = usePageFileDrop({
    acceptedExtensions: [".xml", ".trx", ".json"],
    enabled: canAddEdit && !importDialogOpen,
    onDrop: (files) => {
      setDroppedFiles(files);
      setImportDialogOpen(true);
    },
    unsupportedMessage: tFileDropZone("unsupportedFileType", {
      expected: ".xml, .trx, .json",
    }),
  });

  const { data: project, isLoading: isProjectLoading } = useClientQueries(
    schema
  ).projects.useFindFirst(
    {
      where: {
        AND: [
          {
            isDeleted: false,
          },
          { id: numericProjectId ?? undefined },
        ],
      },
    },
    {
      enabled: isAuthenticated, // Only query when authenticated
      retry: 3,
      retryDelay: 1000,
    }
  );

  const _createTestRun = useClientQueries(schema).testRuns.useCreate();

  // NOTE: Disabled due to performance optimization - results data is no longer fetched in the main query
  const _numNotStartedActiveTestRuns = 0;

  // NOTE: Disabled due to performance optimization - testCases data is no longer fetched in the main query
  const _totalEstimatedTimeRemainingFirstCard = 0;

  const _totalEstimatedTime =
    incompleteTestRuns?.reduce(
      (sum, run) => sum + (run.forecastManual || 0),
      0
    ) || 0;

  // NOTE: Disabled due to performance optimization - testCases data is no longer fetched in the main query
  const _responsibleUsers = new Set<string>();

  // Query for completed test runs with server-side pagination and filtering
  const { data: completedRunsData, isLoading: isLoadingCompletedRuns } =
    useQuery<CompletedTestRunsResponse | null>({
      queryKey: [
        "completedTestRuns",
        numericProjectId,
        completedRunsPage,
        effectiveCompletedPageSize,
        debouncedCompletedRunsSearchString,
        runTypeFilter,
        participantFilter,
      ],
      queryFn: async () => {
        if (!numericProjectId) return null;

        const params = new URLSearchParams({
          projectId: numericProjectId.toString(),
          page: completedRunsPage.toString(),
          pageSize: effectiveCompletedPageSize.toString(),
          search: debouncedCompletedRunsSearchString,
          runType: runTypeFilter,
          participant: participantFilter,
        });

        const response = await apiFetch(`/api/test-runs/completed?${params}`);
        if (!response.ok) {
          throw new Error("Failed to fetch completed test runs");
        }
        return response.json();
      },
      // Waits for the stored filters so this fires once with them, rather
      // than once unfiltered and again a tick later.
      enabled:
        !!numericProjectId && activeTab === "completed" && filtersHydrated,
      staleTime: 30000, // Cache for 30 seconds
      refetchInterval: activeTab === "completed" ? 30000 : false, // Refetch every 30s when on completed tab
    });

  const completedTestRuns = completedRunsData?.runs || [];
  const totalCompletedRunsCount = completedRunsData?.totalCount || 0;
  const completedRunsPageSizeOptions = usePageSizeOptions(
    totalCompletedRunsCount
  );

  // Update pagination context with total count
  useEffect(() => {
    setTotalItems(totalCompletedRunsCount);
  }, [totalCompletedRunsCount, setTotalItems]);

  // Reset to first page when search changes
  useEffect(() => {
    setCompletedRunsPage(1);
  }, [debouncedCompletedRunsSearchString, setCompletedRunsPage]);

  // Reset to first page when page size or either list filter changes
  useEffect(() => {
    setCompletedRunsPage(1);
  }, [
    completedRunsPageSize,
    runTypeFilter,
    participantFilter,
    setCompletedRunsPage,
  ]);

  const { data: milestones, isLoading: isLoadingMilestones } = useClientQueries(
    schema
  ).milestones.useFindMany({
    where: {
      projectId: numericProjectId ?? undefined,
      isDeleted: false,
    },
    include: {
      milestoneType: {
        include: {
          icon: true,
        },
      },
      children: {
        include: {
          milestoneType: {
            include: {
              icon: true,
            },
          },
        },
      },
    },
  });

  // --- Calculate Date Range for Completed Runs ---
  const sixMonthsAgo = useMemo(() => {
    const date = new Date();
    date.setMonth(date.getMonth() - 6);
    date.setDate(1); // Start from beginning of the month
    date.setHours(0, 0, 0, 0); // Start from midnight
    return date;
  }, []);

  // --- Fetch Completed Test Runs in the Last 6 Months ---
  // Optimized: Only select minimal fields needed for the chart
  const {
    data: completedRunsLast6Months,
    isLoading: isLoadingCompletedRunsData,
  } = useClientQueries(schema).testRuns.useFindMany(
    {
      where: {
        projectId: numericProjectId ?? undefined,
        isDeleted: false,
        isCompleted: true,
        completedAt: { gte: sixMonthsAgo }, // Filter by date
      },
      select: {
        completedAt: true,
        testRunType: true, // Need type to separate manual vs automated
      },
      orderBy: { completedAt: "asc" }, // Order for easier processing
    },
    {
      enabled: activeTab === "active", // Only fetch when viewing active tab (for the chart)
      staleTime: 60000, // Cache for 1 minute
    }
  ) ?? { data: [], isLoading: false };

  // --- Fetch Recent Manual Test Run Results (two-query approach) ---
  // Query 1: Get the most recent result to determine the date range
  const { data: latestManualResult } = useClientQueries(
    schema
  ).testRunResults.useFindFirst(
    {
      where: {
        isDeleted: false,
        testRun: { projectId: numericProjectId ?? undefined, isDeleted: false },
        status: {
          systemName: { not: "untested" },
        },
      },
      orderBy: { executedAt: "desc" },
      select: {
        executedAt: true,
      },
    },
    {
      enabled: !!numericProjectId,
      staleTime: 30000, // Cache for 30 seconds
    }
  );

  // Calculate 7 days before the latest result
  const sevenDaysBeforeLatestManual = useMemo(() => {
    if (!latestManualResult?.executedAt) return undefined;
    const latestDate = new Date(latestManualResult.executedAt);
    const sevenDaysInMillis = 7 * 24 * 60 * 60 * 1000;
    return new Date(latestDate.getTime() - sevenDaysInMillis);
  }, [latestManualResult?.executedAt]);

  // Query 2: Get all results within 7 days of the latest result
  const { data: rawRecentResults, isLoading: isLoadingRecentResults } =
    useClientQueries(schema).testRunResults.useFindMany(
      {
        where: {
          isDeleted: false,
          testRun: {
            projectId: numericProjectId ?? undefined,
            isDeleted: false,
          },
          status: {
            systemName: { not: "untested" },
          },
          executedAt: { gte: sevenDaysBeforeLatestManual },
        },
        orderBy: { executedAt: "desc" },
        select: {
          id: true,
          executedAt: true,
          status: {
            select: {
              id: true,
              name: true,
              isSuccess: true,
              color: { select: { value: true } },
            },
          },
        },
      },
      {
        enabled: !!sevenDaysBeforeLatestManual,
        staleTime: 30000, // Cache for 30 seconds
      }
    );

  // --- Process Recent Manual Results ---
  const {
    recentResultsChartData,
    recentResultsSuccessRate,
    recentResultsDateRange,
  } = useMemo<{
    recentResultsChartData: any[];
    recentResultsSuccessRate: number;
    recentResultsDateRange: { first?: Date; last?: Date };
  }>(() => {
    if (!rawRecentResults || rawRecentResults.length === 0) {
      return {
        recentResultsChartData: [],
        recentResultsSuccessRate: 0,
        recentResultsDateRange: {},
      };
    }

    // Group by status and calculate metrics
    const statusSummary: {
      [key: string]: {
        id: number;
        name: string;
        color: string;
        isSuccess: boolean;
        count: number;
        value: number;
      };
    } = {};
    let successfulCount = 0;
    let firstResultDate: Date | undefined = undefined;
    let lastResultDate: Date | undefined = undefined;

    rawRecentResults.forEach((result) => {
      const status = result.status;
      if (!status) return; // Skip results without status

      const executedAtDate = new Date(result.executedAt);
      if (!firstResultDate || executedAtDate < firstResultDate) {
        firstResultDate = executedAtDate;
      }
      if (!lastResultDate || executedAtDate > lastResultDate) {
        lastResultDate = executedAtDate;
      }

      const statusId = status.id;
      if (!statusSummary[statusId]) {
        statusSummary[statusId] = {
          id: statusId,
          name: status.name,
          color: status.color?.value || "#888888",
          isSuccess: status.isSuccess || false,
          count: 0,
          value: 0,
        };
      }
      statusSummary[statusId].count++;
      statusSummary[statusId].value++;
      if (status.isSuccess) {
        successfulCount++;
      }
    });

    const chartData = Object.values(statusSummary);
    const totalDisplayed = rawRecentResults.length;
    const successRate =
      totalDisplayed > 0 ? (successfulCount / totalDisplayed) * 100 : 0;

    return {
      recentResultsChartData: chartData,
      recentResultsSuccessRate: successRate,
      recentResultsDateRange: {
        first: firstResultDate,
        last: lastResultDate,
      },
    };
  }, [rawRecentResults]);

  // --- Fetch Recent Automated (JUnit) Test Results (two-query approach) ---
  // Query 1: Get the most recent automated result to determine the date range
  const { data: latestAutomatedResult } = useClientQueries(
    schema
  ).jUnitTestResult.useFindFirst(
    {
      where: {
        testSuite: {
          testRun: {
            projectId: numericProjectId ?? undefined,
            isDeleted: false,
          },
        },
      },
      orderBy: { executedAt: "desc" },
      select: {
        executedAt: true,
        createdAt: true,
      },
    },
    {
      enabled: !!numericProjectId,
      staleTime: 30000, // Cache for 30 seconds
    }
  );

  // Calculate 7 days before the latest automated result
  const sevenDaysBeforeLatestAutomated = useMemo(() => {
    if (!latestAutomatedResult) return undefined;
    const latestDate = latestAutomatedResult.executedAt
      ? new Date(latestAutomatedResult.executedAt)
      : new Date(latestAutomatedResult.createdAt);
    const sevenDaysInMillis = 7 * 24 * 60 * 60 * 1000;
    return new Date(latestDate.getTime() - sevenDaysInMillis);
  }, [latestAutomatedResult]);

  // Query 2: Get all automated results within 7 days of the latest result
  const { data: rawAutomatedResults, isLoading: isLoadingAutomatedResults } =
    useClientQueries(schema).jUnitTestResult.useFindMany(
      {
        where: {
          testSuite: {
            testRun: {
              projectId: numericProjectId ?? undefined,
              isDeleted: false,
            },
          },
          executedAt: { gte: sevenDaysBeforeLatestAutomated },
        },
        orderBy: { executedAt: "desc" },
        take: 10000,
        select: {
          id: true,
          executedAt: true,
          createdAt: true,
          status: {
            select: {
              id: true,
              name: true,
              isSuccess: true,
              color: { select: { value: true } },
            },
          },
        },
      },
      {
        enabled: !!sevenDaysBeforeLatestAutomated,
        staleTime: 30000, // Cache for 30 seconds
      }
    );

  // --- Process Automated Results ---
  const {
    automatedResultsChartData,
    automatedResultsSuccessRate,
    automatedResultsDateRange,
  } = useMemo<{
    automatedResultsChartData: any[];
    automatedResultsSuccessRate: number;
    automatedResultsDateRange: { first?: Date; last?: Date };
  }>(() => {
    if (!rawAutomatedResults || rawAutomatedResults.length === 0) {
      return {
        automatedResultsChartData: [],
        automatedResultsSuccessRate: 0,
        automatedResultsDateRange: {},
      };
    }

    // Helper to get the effective date (use executedAt or createdAt)
    const getResultDate = (result: (typeof rawAutomatedResults)[0]) =>
      result.executedAt
        ? new Date(result.executedAt)
        : new Date(result.createdAt);

    // Group by status and calculate metrics
    const statusSummary: {
      [key: string]: {
        id: number;
        name: string;
        color: string;
        isSuccess: boolean;
        count: number;
        value: number;
      };
    } = {};
    let successfulCount = 0;
    let firstResultDate: Date | undefined = undefined;
    let lastResultDate: Date | undefined = undefined;

    rawAutomatedResults.forEach((result) => {
      const status = result.status;
      if (!status) return; // Skip results without status

      const executedAtDate = getResultDate(result);
      if (!firstResultDate || executedAtDate < firstResultDate) {
        firstResultDate = executedAtDate;
      }
      if (!lastResultDate || executedAtDate > lastResultDate) {
        lastResultDate = executedAtDate;
      }

      const statusId = status.id;
      if (!statusSummary[statusId]) {
        statusSummary[statusId] = {
          id: statusId,
          name: status.name,
          color: status.color?.value || "#888888",
          isSuccess: status.isSuccess || false,
          count: 0,
          value: 0,
        };
      }
      statusSummary[statusId].count++;
      statusSummary[statusId].value++;
      if (status.isSuccess) {
        successfulCount++;
      }
    });

    const chartData = Object.values(statusSummary);
    const totalDisplayed = rawAutomatedResults.length;
    const successRate =
      totalDisplayed > 0 ? (successfulCount / totalDisplayed) * 100 : 0;

    return {
      automatedResultsChartData: chartData,
      automatedResultsSuccessRate: successRate,
      automatedResultsDateRange: {
        first: firstResultDate,
        last: lastResultDate,
      },
    };
  }, [rawAutomatedResults]);

  // --- Process Completed Runs for Line Chart ---
  const completedRunsMonthlyData = useMemo(() => {
    const monthCounts: {
      [key: string]: {
        total: number;
        manual: number;
        automated: number;
      };
    } = {};

    // Count runs per month, separated by type
    completedRunsLast6Months?.forEach((run) => {
      if (run.completedAt) {
        const date = new Date(run.completedAt);
        const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`; // Format YYYY-MM

        if (!monthCounts[monthKey]) {
          monthCounts[monthKey] = { total: 0, manual: 0, automated: 0 };
        }

        monthCounts[monthKey].total++;

        if (isAutomatedTestRunType(run.testRunType)) {
          monthCounts[monthKey].automated++;
        } else {
          monthCounts[monthKey].manual++;
        }
      }
    });

    // Generate month keys for the last 6 months
    const monthsData: Array<{
      month: string;
      count: number;
      manual: number;
      automated: number;
    }> = [];
    const today = new Date();
    for (let i = 0; i < 6; i++) {
      const targetDate = new Date(today);
      targetDate.setMonth(today.getMonth() - i);
      const monthKey = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, "0")}`;
      const counts = monthCounts[monthKey] || {
        total: 0,
        manual: 0,
        automated: 0,
      };
      monthsData.push({
        month: monthKey,
        count: counts.total,
        manual: counts.manual,
        automated: counts.automated,
      });
    }

    // Reverse to chronological order
    return monthsData.reverse();
  }, [completedRunsLast6Months]);

  const handleOpenChartOverlay = (details: ZoomedChartDetails) => {
    setZoomedChartDetails(details);
    setIsChartDialogOpen(true);
  };

  const handleDialogCloseOrOpenChange = (open: boolean) => {
    setIsChartDialogOpen(open);
    if (!open) {
      setZoomedChartDetails(null);
    }
  };

  useEffect(() => {
    // Don't make routing decisions until session is loaded
    if (isAuthLoading) {
      return;
    }

    if (
      numericProjectId !== null &&
      !isProjectLoading &&
      !isLoadingPermissions &&
      !isLoadingIncompleteRuns &&
      !isLoadingCompletedRuns
    ) {
      if (project) {
        setIsLoading(false);
      } else if (isAuthenticated) {
        // Only redirect if we're sure the user is authenticated but doesn't have access
        router.push("/404");
      }
    } else if (numericProjectId === null) {
      router.push("/404");
    }
  }, [
    numericProjectId,
    project,
    isProjectLoading,
    isLoadingPermissions,
    isLoadingIncompleteRuns,
    isLoadingCompletedRuns,
    router,
    isAuthLoading,
    isAuthenticated,
  ]);

  // Wait for ALL data to load before making any decisions
  if (isAuthLoading || isLoading || isProjectLoading || isLoadingPermissions) {
    return <Loading />;
  }

  // NOW we can check if project exists - after everything is loaded
  if (!project) {
    return (
      <Card className="flex h-full w-full min-w-[400px] flex-col">
        <CardContent className="flex h-full flex-col items-center justify-center">
          <PageTitle className="mb-2">
            {tCommon("errors.projectNotFound")}
          </PageTitle>
          <p className="text-muted-foreground">
            {tCommon("errors.projectNotFoundDescription")}
          </p>
        </CardContent>
      </Card>
    );
  }

  // Remove blocking summary loading - allow progressive rendering
  // Each card will show its own loading state

  if (session && session.user.access !== "NONE") {
    return (
      <SimpleDndProvider>
        <PageFileDropOverlay
          isDragActive={isDragActive}
          message={tFileDropZone("dropToImportTestResults")}
          subtitle={tFileDropZone("supportedResultFormats")}
        />
        <Card className="flex w-full min-w-[400px]">
          <div className="w-full flex-1">
            <CardHeader id="test-runs-page-header">
              <div className="flex items-center justify-between gap-2">
                <SectionHeader className="flex items-center gap-2">
                  <CardTitle>
                    {tGlobal("enums.ApplicationArea.TestRuns")}
                  </CardTitle>
                  <HelpPopover helpKey="projectRuns" />
                </SectionHeader>
                {canAddEdit && (
                  <div className="flex flex-row gap-2">
                    <Button
                      variant="outline"
                      onClick={() => setImportDialogOpen(true)}
                      aria-label={tCommon("actions.junit.import.title")}
                      className="group gap-0 transition-all duration-200 hover:gap-2"
                    >
                      <Upload className="h-4 w-4" />
                      <span className="max-w-0 overflow-hidden whitespace-nowrap transition-all duration-200 group-hover:max-w-xs">
                        {tCommon("actions.junit.import.title")}
                      </span>
                    </Button>
                    {importDialogOpen && (
                      <TestResultsImportDialog
                        projectId={parseInt(projectId)}
                        onSuccess={() => {
                          router.refresh();
                          void refetchIncompleteTestRuns();
                        }}
                        open={importDialogOpen}
                        onClose={() => {
                          setImportDialogOpen(false);
                          setDroppedFiles([]);
                        }}
                        initialFiles={
                          droppedFiles.length > 0 ? droppedFiles : undefined
                        }
                      />
                    )}
                    <Button
                      type="button"
                      variant="default"
                      data-testid="new-run-button"
                      onClick={() => setIsAddTestRunModalOpen(true)}
                      aria-label={t("add.title")}
                      className="group gap-0 transition-all duration-200 hover:gap-2"
                    >
                      <CirclePlus className="h-4 w-4" />
                      <span className="max-w-0 overflow-hidden whitespace-nowrap transition-all duration-200 group-hover:max-w-xs">
                        {t("add.title")}
                      </span>
                    </Button>
                  </div>
                )}
              </div>
              <CardDescription>
                <span className="flex items-center gap-2">
                  <ProjectIcon iconUrl={project?.iconUrl} />
                  {project?.name}
                </span>
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col">
              {/* Summary Metrics Display */}
              <CollapsibleSummarySection
                storageKey={`tpi.runs.${numericProjectId}.summaryCollapsed`}
              >
                <SummaryCardGrid>
                  {numericProjectId != null &&
                    activeAutomatedRuns.length > 0 && (
                      <AutomationRunsCard
                        projectId={numericProjectId}
                        runs={activeAutomatedRuns}
                      />
                    )}
                  {/* Card 1: Work Distribution - Conditional Render */}
                  {(isLoadingIncompleteRuns ||
                    (sunburstChartData.children &&
                      sunburstChartData.children.length > 0)) && (
                    <Card>
                      <CardHeader className="flex flex-row items-start justify-between pb-2">
                        <div>
                          <CardTitle className="font-medium">
                            {tGlobal("runs.summary.workDistributionTitle")}
                          </CardTitle>
                          <CardDescription>
                            <div className="flex flex-row gap-1">
                              <p>
                                {tGlobal(
                                  "sessions.summary.workDistributionDescription"
                                )}
                              </p>
                              <p>
                                {toHumanReadable(
                                  totalRemainingEstimateForDisplay,
                                  {
                                    isSeconds: true,
                                    locale,
                                  }
                                )}
                              </p>
                            </div>
                          </CardDescription>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() =>
                            handleOpenChartOverlay({
                              type: "sunburst",
                              title: tGlobal(
                                "runs.summary.workDistributionTitle"
                              ),
                              data: sunburstChartData,
                              projectId: projectId,
                              onLegendDataGenerated: handleLegendDataGenerated,
                              onTotalCalculated: handleSunburstTotalCalculated,
                              onTestRunClick: handleTestRunSunburstClick,
                            })
                          }
                        >
                          <Maximize2 className="h-4 w-4" />
                          <span className="sr-only">
                            {tCommon("actions.expand")}
                          </span>
                        </Button>
                      </CardHeader>
                      <CardContent>
                        {isLoadingIncompleteRuns ? (
                          <LoadingSpinner />
                        ) : sunburstChartData.children &&
                          sunburstChartData.children.length > 0 ? (
                          <SummarySunburstChart
                            data={sunburstChartData}
                            projectId={projectId}
                            onLegendDataGenerated={handleLegendDataGenerated}
                            onTotalCalculated={handleSunburstTotalCalculated}
                            onTestRunClick={handleTestRunSunburstClick}
                          />
                        ) : (
                          <p className="flex h-[210px] w-full items-center justify-center text-center text-sm text-muted-foreground">
                            {tGlobal("milestones.empty.forecasts")}
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  )}

                  {/* Card 2: Recent Results - Conditional Render */}
                  {(isLoadingRecentResults ||
                    recentResultsChartData.length > 0) && (
                    <Card>
                      <CardHeader className="flex flex-row items-start justify-between pb-2">
                        <div className="w-full">
                          <CardTitle className="font-medium">
                            {t("summary.recentResultsTitle")}
                          </CardTitle>
                          <CardDescription>
                            {!isLoadingRecentResults &&
                              recentResultsDateRange.first &&
                              recentResultsDateRange.last && (
                                <span>
                                  <DateFormatter
                                    date={recentResultsDateRange.first}
                                    formatString={
                                      session?.user.preferences?.dateFormat +
                                      " " +
                                      session?.user.preferences?.timeFormat
                                    }
                                    timezone={
                                      session?.user.preferences?.timezone
                                    }
                                  />
                                  {" – "}
                                  <DateFormatter
                                    date={recentResultsDateRange.last}
                                    formatString={
                                      session?.user.preferences?.dateFormat +
                                      " " +
                                      session?.user.preferences?.timeFormat
                                    }
                                    timezone={
                                      session?.user.preferences?.timezone
                                    }
                                  />
                                </span>
                              )}
                          </CardDescription>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() =>
                            handleOpenChartOverlay({
                              type: "donut",
                              title: t("summary.recentResultsTitle"),
                              data: recentResultsChartData,
                            })
                          }
                        >
                          <Maximize2 className="h-4 w-4" />
                          <span className="sr-only">
                            {tCommon("actions.expand")}
                          </span>
                        </Button>
                      </CardHeader>
                      <CardContent className="flex items-center justify-center p-2">
                        {isLoadingRecentResults ? (
                          <LoadingSpinner />
                        ) : recentResultsChartData.length > 0 ? (
                          <RecentResultsDonut data={recentResultsChartData} />
                        ) : (
                          <p className="flex h-[210px] items-center justify-center px-4 text-center text-sm text-muted-foreground">
                            {t("summary.noRecentResults")}
                          </p>
                        )}
                      </CardContent>
                      <CardFooter className="flex flex-row items-center justify-center">
                        {!isLoadingRecentResults &&
                          recentResultsChartData.length > 0 && (
                            <span className="font-semibold">{`${recentResultsSuccessRate.toFixed(1)}% ${tCommon("labels.successRate")}`}</span>
                          )}
                      </CardFooter>
                    </Card>
                  )}

                  {/* Card 3: Automated Results - Conditional Render */}
                  {(isLoadingAutomatedResults ||
                    automatedResultsChartData.length > 0) && (
                    <Card>
                      <CardHeader className="flex flex-row items-start justify-between pb-2">
                        <div className="w-full">
                          <CardTitle className="font-medium">
                            {t("summary.recentAutomatedResultsTitle")}
                          </CardTitle>
                          <CardDescription>
                            {!isLoadingAutomatedResults &&
                              automatedResultsDateRange.first &&
                              automatedResultsDateRange.last && (
                                <span>
                                  <DateFormatter
                                    date={automatedResultsDateRange.first}
                                    formatString={
                                      session?.user.preferences?.dateFormat +
                                      " " +
                                      session?.user.preferences?.timeFormat
                                    }
                                    timezone={
                                      session?.user.preferences?.timezone
                                    }
                                  />
                                  {" – "}
                                  <DateFormatter
                                    date={automatedResultsDateRange.last}
                                    formatString={
                                      session?.user.preferences?.dateFormat +
                                      " " +
                                      session?.user.preferences?.timeFormat
                                    }
                                    timezone={
                                      session?.user.preferences?.timezone
                                    }
                                  />
                                </span>
                              )}
                          </CardDescription>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() =>
                            handleOpenChartOverlay({
                              type: "donut",
                              title: t("summary.recentAutomatedResultsTitle"),
                              data: automatedResultsChartData,
                            })
                          }
                        >
                          <Maximize2 className="h-4 w-4" />
                          <span className="sr-only">
                            {tCommon("actions.expand")}
                          </span>
                        </Button>
                      </CardHeader>
                      <CardContent className="flex items-center justify-center p-2">
                        {isLoadingAutomatedResults ? (
                          <LoadingSpinner />
                        ) : automatedResultsChartData.length > 0 ? (
                          <RecentResultsDonut
                            data={automatedResultsChartData}
                          />
                        ) : (
                          <p className="flex h-[210px] items-center justify-center px-4 text-center text-sm text-muted-foreground">
                            {t("summary.noRecentAutomatedResults")}
                          </p>
                        )}
                      </CardContent>
                      <CardFooter className="flex flex-row items-center justify-center">
                        {!isLoadingAutomatedResults &&
                          automatedResultsChartData.length > 0 && (
                            <span className="font-semibold">{`${automatedResultsSuccessRate.toFixed(1)}% ${tCommon("labels.successRate")}`}</span>
                          )}
                      </CardFooter>
                    </Card>
                  )}

                  {/* Card 4: Completion Trend - Conditional Render Updated Check */}
                  {(isLoadingCompletedRunsData ||
                    completedRunsMonthlyData.some(
                      (monthData) => monthData.count > 0
                    )) && (
                    <Card className="flex flex-col">
                      <CardHeader className="flex flex-row items-start justify-between pb-2">
                        <div>
                          <CardTitle className="font-medium">
                            {t("summary.completionTrendTitle")}
                          </CardTitle>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() =>
                            handleOpenChartOverlay({
                              type: "line",
                              title: t("summary.completionTrendTitle"),
                              data: completedRunsMonthlyData,
                            })
                          }
                        >
                          <Maximize2 className="h-4 w-4" />
                          <span className="sr-only">
                            {tCommon("actions.expand")}
                          </span>
                        </Button>
                      </CardHeader>
                      <CardContent className="flex-1 p-2">
                        {isLoadingCompletedRunsData ? (
                          <LoadingSpinner />
                        ) : completedRunsMonthlyData.some(
                            (monthData) => monthData.count > 0
                          ) ? (
                          <CompletedRunsLineChart
                            data={completedRunsMonthlyData}
                          />
                        ) : (
                          <p className="flex h-[210px] items-center justify-center px-4 text-center text-sm text-muted-foreground">
                            {tGlobal("sessions.summary.noCompletedRuns")}
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  )}
                </SummaryCardGrid>
              </CollapsibleSummarySection>

              <RunFilterChips
                filters={runFilters}
                onChange={handleRunFiltersChange}
              />

              <Tabs value={activeTab} onValueChange={handleTabChange}>
                <TabsList className="w-full">
                  <TabsTrigger value="active" className="w-1/2">
                    <CircleDot className="me-2 h-4 w-4" />
                    {tCommon("fields.isActive")}
                  </TabsTrigger>
                  <TabsTrigger value="completed" className="w-1/2">
                    <CircleCheck className="me-2 h-4 w-4" />
                    {tCommon("fields.completed")}
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="active">
                  <div className="flex flex-col">
                    {(participantFilterActive && isLoadingParticipantRuns) ||
                    isLoadingMilestones ? (
                      <div className="mt-4 flex justify-center">
                        <LoadingSpinner />
                      </div>
                    ) : incompleteTestRuns?.length === 0 ? (
                      <div className="mt-4 flex flex-col items-center justify-center gap-4">
                        <p className="text-center text-muted-foreground">
                          {anyRunFilterActive
                            ? t("empty.noMatchingActive")
                            : tCommon("messages.emptyActive")}
                        </p>
                        {canAddEdit && !anyRunFilterActive && (
                          <Button
                            variant="default"
                            onClick={() => setIsAddTestRunModalOpen(true)}
                          >
                            <CirclePlus className="h-4 w-4" />
                            <span className="hidden md:inline">
                              {t("add.title")}
                            </span>
                          </Button>
                        )}
                      </div>
                    ) : (
                      <TestRunDisplay
                        testRuns={
                          (incompleteTestRuns ||
                            []) as unknown as TestRunsWithDetails[]
                        }
                        milestones={milestones || []}
                        onDuplicateTestRun={handleOpenDuplicateDialog}
                      />
                    )}
                  </div>
                </TabsContent>
                <TabsContent value="completed">
                  <div className="flex flex-col">
                    {/* Filter and Pagination Controls */}
                    <div className="mb-4 flex flex-row items-start">
                      <div className="flex w-full min-w-[150px] grow flex-col sm:w-1/3">
                        <Filter
                          key="completed-runs-filter"
                          placeholder={t("filter.placeholder")}
                          initialSearchString={completedRunsSearchString}
                          onSearchChange={setCompletedRunsSearchString}
                        />
                      </div>
                      <div className="flex w-full flex-col items-end sm:w-2/3">
                        {totalCompletedRunsCount > 0 && (
                          <>
                            <div className="justify-end">
                              <PaginationInfo
                                key="completed-runs-pagination-info"
                                startIndex={completedRunsStartIndex}
                                endIndex={completedRunsEndIndex}
                                totalRows={totalCompletedRunsCount}
                                searchString={completedRunsSearchString}
                                pageSize={
                                  typeof completedRunsPageSize === "number"
                                    ? completedRunsPageSize
                                    : "All"
                                }
                                pageSizeOptions={completedRunsPageSizeOptions}
                                handlePageSizeChange={(size) =>
                                  setCompletedRunsPageSize(size)
                                }
                              />
                            </div>
                            <div className="-mx-4 justify-end">
                              <PaginationComponent
                                currentPage={completedRunsPage}
                                totalPages={totalCompletedRunsPages}
                                onPageChange={setCompletedRunsPage}
                              />
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                    {/* Test Runs Display */}
                    {completedTestRuns?.length === 0 ? (
                      <div className="mt-4 text-center text-muted-foreground">
                        {completedRunsSearchString || anyRunFilterActive
                          ? t("empty.noMatchingCompleted")
                          : tCommon("messages.emptyCompleted")}
                      </div>
                    ) : (
                      <TestRunDisplay
                        testRuns={(completedTestRuns as any) || []}
                        milestones={(milestones as any) || []}
                        onDuplicateTestRun={handleOpenDuplicateDialog}
                      />
                    )}
                  </div>
                </TabsContent>
              </Tabs>
            </CardContent>
          </div>
        </Card>

        <Dialog
          open={isChartDialogOpen}
          onOpenChange={handleDialogCloseOrOpenChange}
        >
          <DialogContent className="flex h-[80vh] max-w-[80vw] flex-col p-0 sm:p-6">
            <DialogHeader className="px-4 pt-4 sm:px-0 sm:pt-0">
              <DialogTitle>
                {zoomedChartDetails
                  ? zoomedChartDetails.title
                  : t("summary.completionTrendTitle")}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {zoomedChartDetails
                  ? zoomedChartDetails.title
                  : t("summary.completionTrendTitle")}
              </DialogDescription>
            </DialogHeader>
            {zoomedChartDetails && (
              <>
                <div className="flex-1 overflow-hidden p-4 sm:p-0">
                  <div className="h-full w-full">
                    {zoomedChartDetails.type === "sunburst" && (
                      <SummarySunburstChart
                        data={zoomedChartDetails.data}
                        projectId={zoomedChartDetails.projectId!}
                        onLegendDataGenerated={
                          zoomedChartDetails.onLegendDataGenerated
                        }
                        onTotalCalculated={zoomedChartDetails.onTotalCalculated}
                        onTestRunClick={zoomedChartDetails.onTestRunClick}
                        isZoomed={true}
                      />
                    )}
                    {zoomedChartDetails.type === "donut" && (
                      <RecentResultsDonut data={zoomedChartDetails.data} />
                    )}
                    {zoomedChartDetails.type === "line" && (
                      <CompletedRunsLineChart data={zoomedChartDetails.data} />
                    )}
                  </div>
                </div>
              </>
            )}
          </DialogContent>
        </Dialog>

        {/* Render DuplicateTestRunDialog */}
        {isDuplicateDialogOpen &&
          runDetailsForDuplicateDialog &&
          numericProjectId && (
            <DuplicateTestRunDialog
              open={isDuplicateDialogOpen}
              onOpenChange={setIsDuplicateDialogOpen} // Standard close handler
              testRunId={runDetailsForDuplicateDialog.testRunId}
              testRunName={runDetailsForDuplicateDialog.testRunName}
              onPrepareCloneDataAndProceed={handlePrepareCloneDataAndProceed}
            />
          )}

        {/* Render AddTestRunModal for Duplication */}
        {isAddRunModalOpenForDuplicate && addRunModalInitPropsForDuplicate && (
          <AddTestRunModal
            open={isAddRunModalOpenForDuplicate}
            onClose={() => {
              setIsAddRunModalOpenForDuplicate(false);
              setAddRunModalInitPropsForDuplicate(null);
            }}
            initialSelectedCaseIds={
              addRunModalInitPropsForDuplicate.initialSelectedCaseIds
            }
            onSelectedCasesChange={(cases) => {
              // If needed, update the props for duplication, though typically static after init
              setAddRunModalInitPropsForDuplicate((prev) =>
                prev ? { ...prev, initialSelectedCaseIds: cases } : null
              );
            }}
            duplicationPreset={
              addRunModalInitPropsForDuplicate.duplicationPreset
            }
            defaultMilestoneId={
              addRunModalInitPropsForDuplicate.defaultMilestoneId
            }
          />
        )}

        {/* Existing AddTestRunModal for creating new runs */}
        {isAddTestRunModalOpen && (
          <AddTestRunModal
            open={isAddTestRunModalOpen}
            onClose={handleCloseAddTestRunModal}
            initialSelectedCaseIds={modalSelectedTestCases}
            onSelectedCasesChange={setModalSelectedTestCases}
            initialLinkedIssueIds={modalLinkedIssueIds}
            defaultMilestoneId={modalDefaultMilestoneId}
          />
        )}
      </SimpleDndProvider>
    );
  }

  return null;
};

// Wrapper component to provide pagination context
export default function ProjectTestRunsPage(props: ProjectTestRunsProps) {
  return (
    <PaginationProvider defaultPageSize={25}>
      <ProjectTestRuns
        params={props.params}
        searchParams={props.searchParams}
      />
    </PaginationProvider>
  );
}
