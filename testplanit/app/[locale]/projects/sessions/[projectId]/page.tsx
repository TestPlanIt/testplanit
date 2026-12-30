"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { useDebounce } from "@/components/Debounce";
import { ProjectIcon } from "@/components/ProjectIcon";
import { Filter } from "@/components/tables/Filter";
import { PaginationComponent } from "@/components/tables/Pagination";
import { PaginationInfo } from "@/components/tables/PaginationControls";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ApplicationArea } from "~/zenstack/models";
import { CircleCheck, CircleDot, CirclePlus, Maximize2 } from "lucide-react";
import { useTranslations } from "next-intl";
import * as React from "react";
import { use, useCallback, useEffect, useMemo, useState } from "react";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { useRequireAuth } from "~/hooks/useRequireAuth";
import { useTabState } from "~/hooks/useTabState";
import {
  PaginationProvider,
  usePagination,
} from "~/lib/contexts/PaginationContext";
import { usePageSizeOptions } from "~/hooks/usePageSizeOptions";
import { useRouter } from "~/lib/navigation";
import { AddSessionModal } from "./AddSessionModal";
import SessionDisplay from "./SessionDisplay";
import { SessionFilterChips } from "./SessionFilterChips";
import {
  EMPTY_SESSION_FILTERS,
  isAnySessionFilterActive,
  isMySession,
  parseStoredSessionFilters,
  sessionFiltersStorageKey,
} from "./sessionFilters";
import { usePersistedFilter } from "~/hooks/usePersistedFilter";

import { CollapsibleSummarySection } from "@/components/CollapsibleSummarySection";
import { SummaryCardGrid } from "@/components/SummaryCardGrid";
import CompletedRunsLineChart, {
  type MonthlyCount,
} from "@/components/dataVisualizations/CompletedRunsLineChart";
import RecentResultsDonut, {
  type RecentResultStatusItem,
} from "@/components/dataVisualizations/RecentResultsDonut";
import SummarySunburstChart, {
  type SunburstHierarchyNode,
  type SunburstLegendItem,
} from "@/components/dataVisualizations/SummarySunburstChart";
import { DateFormatter } from "@/components/DateFormatter";
import LoadingSpinner from "~/components/LoadingSpinner";
import { toHumanReadable } from "~/utils/duration";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PageTitle, SectionHeader } from "@/components/ui/typography";
import { HelpPopover } from "@/components/ui/help-popover";

interface ProjectSessionsProps {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

// Interface for Zoomed Chart Details (adapted for Sessions page)
interface ZoomedChartDetails {
  type: "sunburst" | "donut" | "line";
  data: any;
  title: string;
  projectId?: string;
  isZoomed?: boolean;
  // Sunburst specific for Sessions page
  onSessionClick?: (sessionId: string) => void;
  onLegendDataGenerated?: (items: SunburstLegendItem[]) => void;
  onTotalCalculated?: (total: number) => void;
  // Add other chart-specific props as needed
}

const ProjectSessions: React.FC<ProjectSessionsProps> = ({ params }) => {
  const t = useTranslations();
  const tCommon = useTranslations("common");
  const { projectId } = use(params);

  const router = useRouter();
  const [isLoading, setIsLoading] = useState(true);
  const [isAddSessionOpen, setIsAddSessionOpen] = useState(false);
  const [isEmptyAddSessionOpen, setIsEmptyAddSessionOpen] = useState(false);
  const {
    session: sessionData,
    isLoading: isAuthLoading,
    isAuthenticated,
  } = useRequireAuth();

  // Tab State - persisted in URL
  const [activeTab, setActiveTab] = useTabState("tab", "active");

  // Dialog State
  const [isChartDialogOpen, setIsChartDialogOpen] = useState(false);
  const [zoomedChartDetails, setZoomedChartDetails] =
    useState<ZoomedChartDetails | null>(null);

  // Pagination from context (URL-persisted and respects user preferences)
  const {
    currentPage: completedSessionsPage,
    setCurrentPage: setCompletedSessionsPage,
    pageSize: completedSessionsPageSize,
    setPageSize: setCompletedSessionsPageSize,
    setTotalItems,
    startIndex: completedSessionsStartIndex,
    endIndex: completedSessionsEndIndex,
    totalPages: totalCompletedSessionsPages,
  } = usePagination();

  // Filter State for Completed Sessions
  const [completedSessionsSearchString, setCompletedSessionsSearchString] =
    useState("");
  const debouncedCompletedSessionsSearchString = useDebounce(
    completedSessionsSearchString,
    500
  );

  // Session list filter ("My Sessions"), applied to both the Active and
  // Completed tabs and remembered per project in localStorage — the same
  // treatment the runs page gives its chips.
  const [sessionFilters, setSessionFilters] = usePersistedFilter(
    sessionFiltersStorageKey(projectId),
    EMPTY_SESSION_FILTERS,
    parseStoredSessionFilters
  );
  const sessionFiltersActive = isAnySessionFilterActive(sessionFilters);
  const currentUserId = sessionData?.user?.id;

  // Calculate pagination for completed sessions
  const effectiveCompletedPageSize =
    typeof completedSessionsPageSize === "number"
      ? completedSessionsPageSize
      : 999999; // Large number for "All"
  const completedSessionsSkip =
    (completedSessionsPage - 1) * effectiveCompletedPageSize;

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

  const numericProjectId = useMemo(() => {
    const id = parseInt(projectId, 10);
    return isNaN(id) ? null : id;
  }, [projectId]);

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
      enabled: isAuthenticated, // Only query when session is authenticated
      retry: 3, // Retry a few times in case of race conditions
      retryDelay: 1000, // Wait 1 second between retries
    }
  );

  const { permissions, isLoading: isLoadingPermissions } =
    useProjectPermissions(numericProjectId ?? -1, ApplicationArea.Sessions);
  const canAddEditSession = permissions?.canAddEdit ?? false;
  const canCloseSession = permissions?.canClose ?? false;
  const isSuperAdmin = sessionData?.user?.access === "ADMIN";

  const showAddButtonPerm = canAddEditSession || isSuperAdmin;
  const showCompleteOptionPerm = canCloseSession || isSuperAdmin;

  const queryInclude = {
    template: true,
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
    assignedTo: true,
    createdBy: true,
    project: true,
  };

  const {
    data: incompleteSessions,
    isLoading: isLoadingIncomplete,
    refetch: refetchIncompleteSessions,
  } = useClientQueries(schema).sessions.useFindMany(
    {
      where: {
        AND: [
          { projectId: numericProjectId ?? undefined },
          { isCompleted: false },
          { isDeleted: false },
        ],
      },
      orderBy: [{ createdAt: "asc" }, { completedAt: "asc" }],
      include: queryInclude,
    },
    {
      refetchInterval: activeTab === "active" ? 30000 : false, // Refetch every 30s when on active tab
    }
  ) ?? { data: [], isLoading: false, refetch: () => {} };

  // Query for ALL completed sessions (used ONLY for summary cards and initial data)
  // This query runs once and is never affected by filtering
  const {
    data: allCompletedSessions,
    isLoading: isLoadingAllCompleted,
    refetch: refetchCompletedSessions,
  } = useClientQueries(schema).sessions.useFindMany(
    {
      where: {
        AND: [
          { projectId: numericProjectId ?? undefined },
          { isCompleted: true },
          { isDeleted: false },
        ],
      },
      orderBy: [{ completedAt: "desc" }],
      include: queryInclude,
    },
    {
      refetchInterval: activeTab === "completed" ? 30000 : false, // Refetch every 30s when on completed tab
    }
  ) ?? { data: [], isLoading: false, refetch: () => {} };

  // Optimized query ONLY for completion trend chart (last 6 months)
  // Only fetches completedAt field to minimize data transfer
  const sixMonthsAgo = useMemo(() => {
    const date = new Date();
    date.setMonth(date.getMonth() - 6);
    date.setDate(1);
    date.setHours(0, 0, 0, 0);
    return date;
  }, []);

  const { data: completedSessionsForChart, isLoading: isLoadingChartData } =
    useClientQueries(schema).sessions.useFindMany(
      {
        where: {
          AND: [
            { projectId: numericProjectId ?? undefined },
            { isCompleted: true },
            { isDeleted: false },
            { completedAt: { gte: sixMonthsAgo } },
          ],
        },
        select: {
          id: true,
          completedAt: true,
        },
      },
      {
        enabled: activeTab === "active", // Only fetch when viewing active tab (for the chart)
        staleTime: 60000, // Cache for 1 minute
      }
    ) ?? { data: [], isLoading: false };

  // Determine if we need to filter
  const hasFilter = debouncedCompletedSessionsSearchString.trim().length > 0;

  // The chips narrow the two lists only. `incompleteSessions` itself stays
  // whole: the work-distribution sunburst below reads it and must keep
  // reflecting every in-flight session, not just the current user's.
  const visibleIncompleteSessions = useMemo(() => {
    if (!incompleteSessions) return [];
    if (!sessionFilters.mine) return incompleteSessions;
    return incompleteSessions.filter((session) =>
      isMySession(session, currentUserId)
    );
  }, [incompleteSessions, sessionFilters.mine, currentUserId]);

  // Client-side filtering when filter is active (avoids extra query on every keystroke)
  // The chip predicate folds in here rather than after the page slice below,
  // because the count, page-size options and pagination all read this array.
  const filteredData = useMemo(() => {
    let sessions = allCompletedSessions || [];

    if (sessionFilters.mine) {
      sessions = sessions.filter((session) =>
        isMySession(session, currentUserId)
      );
    }

    if (!hasFilter) return sessions;

    const searchLower = debouncedCompletedSessionsSearchString.toLowerCase();
    return sessions.filter((session) =>
      session.name.toLowerCase().includes(searchLower)
    );
  }, [
    allCompletedSessions,
    debouncedCompletedSessionsSearchString,
    hasFilter,
    sessionFilters.mine,
    currentUserId,
  ]);

  // Pagination on filtered data
  const totalCompletedSessionsCount = filteredData.length;
  const completedSessionsPageSizeOptions = usePageSizeOptions(
    totalCompletedSessionsCount
  );
  const completedSessions = filteredData.slice(
    completedSessionsSkip,
    completedSessionsSkip + effectiveCompletedPageSize
  );

  // Update pagination context with total count
  useEffect(() => {
    setTotalItems(totalCompletedSessionsCount);
  }, [totalCompletedSessionsCount, setTotalItems]);

  // Use the all completed sessions loading state for summary cards
  const isLoadingCompleted = isLoadingAllCompleted;

  // Handle tab change with query invalidation
  const handleTabChange = useCallback(
    (newTab: string) => {
      setActiveTab(newTab);
      if (newTab === "completed") {
        // Refetch completed sessions when switching to completed tab
        void refetchCompletedSessions();
      } else if (newTab === "active") {
        // Refetch active sessions when switching to active tab
        void refetchIncompleteSessions();
      }
    },
    [setActiveTab, refetchCompletedSessions, refetchIncompleteSessions]
  );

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

  // Reset to first page when search changes
  useEffect(() => {
    setCompletedSessionsPage(1);
  }, [debouncedCompletedSessionsSearchString, setCompletedSessionsPage]);

  // Reset to first page when page size or the list filter changes
  useEffect(() => {
    setCompletedSessionsPage(1);
  }, [
    completedSessionsPageSize,
    sessionFilters.mine,
    setCompletedSessionsPage,
  ]);

  useEffect(() => {
    const isDataLoading =
      isAuthLoading ||
      isProjectLoading ||
      isLoadingPermissions ||
      isLoadingIncomplete ||
      isLoadingCompleted ||
      isLoadingMilestones;

    setIsLoading(isDataLoading);

    // Don't make routing decisions until session is loaded
    if (isAuthLoading) {
      return;
    }

    // Only redirect to 404 if we're sure the user doesn't have access
    if (
      !isDataLoading &&
      numericProjectId !== null &&
      !project &&
      isAuthenticated
    ) {
      router.push("/404");
    }
    if (numericProjectId === null) {
      router.push("/404");
    }
  }, [
    isAuthLoading,
    isAuthenticated,
    isProjectLoading,
    isLoadingPermissions,
    isLoadingIncomplete,
    isLoadingCompleted,
    isLoadingMilestones,
    project,
    numericProjectId,
    router,
  ]);

  const transformedMilestones =
    milestones?.map((milestone) => ({
      ...milestone,
      children: milestone.children.map((child) => ({
        ...child,
        children: [],
      })),
    })) || [];

  // --- Data for Work Distribution Sunburst Chart (Replaces Session States) ---
  const [, setSunburstLegendData] = useState<SunburstLegendItem[]>([]);
  const [totalSunburstEstimate, setTotalSunburstEstimate] = useState(0);

  const workDistributionChartData = useMemo(() => {
    if (!incompleteSessions || incompleteSessions.length === 0) {
      return {
        name: t("runs.summary.noWorkDistributionData"),
        id: "root-empty-work-distribution",
        itemType: "root",
        children: [],
      } as SunburstHierarchyNode;
    }

    const filteredSessions = incompleteSessions.filter(
      (s) => s.estimate && s.estimate > 0
    );
    if (filteredSessions.length === 0) {
      return {
        name: t("runs.summary.noWorkDistributionData"),
        id: "root-empty-filtered-work-distribution",
        itemType: "root",
        children: [],
      } as SunburstHierarchyNode;
    }

    const rootNode: SunburstHierarchyNode = {
      name: t("sessions.title", { count: filteredSessions.length }),
      id: "root-sessions-work-distribution",
      itemType: "root",
      children: [],
      // value will be calculated by D3's .sum()
    };

    filteredSessions.forEach((session) => {
      // We've already filtered, so session.estimate is guaranteed to be > 0
      const currentSessionEstimate = session.estimate as number;

      const sessionNodeChildren: SunburstHierarchyNode[] = [];
      let valueForSessionNodeItself: number | undefined = undefined;

      if (session.assignedTo && session.assignedTo.id) {
        const assigneeName =
          session.assignedTo.name || t("common.labels.unassigned");
        const assigneeId = `user-${session.assignedTo.id}`;

        sessionNodeChildren.push({
          name: assigneeName,
          id: `session-${session.id}-assignee-${assigneeId}`, // More unique ID
          value: currentSessionEstimate,
          originalValue: currentSessionEstimate,
          itemType: "user",
          imageUrl: session.assignedTo.image ?? undefined,
        });
        // valueForSessionNodeItself remains undefined; D3 will sum from child.
      } else {
        // This session is unassigned, so it acts as a leaf for D3 summation.
        valueForSessionNodeItself = currentSessionEstimate;
      }

      const sessionNode: SunburstHierarchyNode = {
        name: session.name,
        id: `session-${session.id}`,
        originalValue: session.estimate ?? undefined,
        itemType: "testRun",
        children:
          sessionNodeChildren.length > 0 ? sessionNodeChildren : undefined,
        // value is set below only if it's a leaf node for sum(), otherwise D3 calculates it
      };

      if (valueForSessionNodeItself !== undefined) {
        sessionNode.value = valueForSessionNodeItself;
      }

      rootNode.children?.push(sessionNode);
    });

    return rootNode;
  }, [incompleteSessions, t]);

  const handleSunburstLegend = useCallback(
    (legendItems: SunburstLegendItem[]) => {
      setSunburstLegendData(legendItems);
    },
    []
  );

  const handleSunburstTotal = useCallback((total: number) => {
    setTotalSunburstEstimate(total);
  }, []);

  const handleSessionSunburstClick = useCallback(
    (sessionId: string) => {
      if (projectId && sessionId) {
        router.push(`/projects/sessions/${projectId}/${sessionId}`);
      }
    },
    [router, projectId]
  );

  // --- Data for Recent Session Results Donut Chart ---
  // Chart data, success rate, and date range are derived via useMemo below.

  // Query 1: Get the most recent session result to determine the date range
  const { data: latestSessionResult } = useClientQueries(
    schema
  ).sessionResults.useFindFirst(
    {
      where: {
        session: { projectId: numericProjectId ?? undefined, isDeleted: false },
        isDeleted: false,
        status: {
          systemName: { not: "untested" },
        },
      },
      orderBy: { createdAt: "desc" },
      select: {
        createdAt: true,
      },
    },
    {
      enabled: !!numericProjectId,
      staleTime: 30000, // Cache for 30 seconds
    }
  );

  // Calculate 90 days before the latest result
  const ninetyDaysBeforeLatest = useMemo(() => {
    if (!latestSessionResult?.createdAt) return undefined;
    const latestDate = new Date(latestSessionResult.createdAt);
    const ninetyDaysInMillis = 90 * 24 * 60 * 60 * 1000;
    return new Date(latestDate.getTime() - ninetyDaysInMillis);
  }, [latestSessionResult?.createdAt]);

  // Query 2: Get all results within 90 days of the latest result
  const {
    data: recentRawSessionResults,
    isLoading: isLoadingRecentSessionResults,
  } = useClientQueries(schema).sessionResults.useFindMany(
    {
      where: {
        session: { projectId: numericProjectId ?? undefined, isDeleted: false },
        isDeleted: false,
        status: {
          systemName: { not: "untested" },
        },
        createdAt: { gte: ninetyDaysBeforeLatest },
      },
      include: {
        status: {
          select: {
            id: true,
            name: true,
            isSuccess: true,
            color: { select: { value: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    },
    {
      enabled: !!ninetyDaysBeforeLatest, // Only run when we have the date
      staleTime: 30000, // Cache for 30 seconds
    }
  );

  // Process session results for the chart
  const {
    recentSessionResultsChartData,
    recentSessionResultsSuccessRate,
    recentSessionResultsDateRange,
  } = useMemo<{
    recentSessionResultsChartData: RecentResultStatusItem[];
    recentSessionResultsSuccessRate: number;
    recentSessionResultsDateRange: { first?: Date; last?: Date };
  }>(() => {
    if (!recentRawSessionResults || recentRawSessionResults.length === 0) {
      return {
        recentSessionResultsChartData: [],
        recentSessionResultsSuccessRate: 0,
        recentSessionResultsDateRange: {},
      };
    }

    const summary: { [statusId: string]: RecentResultStatusItem } = {};
    let successfulCount = 0;
    let firstResultDate: Date | undefined = undefined;
    let lastResultDate: Date | undefined = undefined;
    let totalResults = 0;

    recentRawSessionResults.forEach((result) => {
      const status = result.status;
      if (status) {
        totalResults++;
        const statusId = status.id.toString();

        // Track date range
        const createdAtDate = new Date(result.createdAt);
        if (!firstResultDate || createdAtDate < firstResultDate) {
          firstResultDate = createdAtDate;
        }
        if (!lastResultDate || createdAtDate > lastResultDate) {
          lastResultDate = createdAtDate;
        }

        // Aggregate status for chart
        if (!summary[statusId]) {
          summary[statusId] = {
            id: status.id,
            name: status.name,
            value: 0,
            color: status.color?.value || "#888888",
          };
        }
        summary[statusId].value++;

        // Count successes
        if (status.isSuccess) {
          successfulCount++;
        }
      }
    });

    const chartData = Object.values(summary).filter((item) => item.value > 0);
    const successRate =
      totalResults > 0 ? (successfulCount / totalResults) * 100 : 0;

    return {
      recentSessionResultsChartData: chartData,
      recentSessionResultsSuccessRate: successRate,
      recentSessionResultsDateRange: {
        first: firstResultDate,
        last: lastResultDate,
      },
    };
  }, [recentRawSessionResults]);

  // --- Data for Completed Sessions Line Chart (Last 6 Months) ---
  // Uses dedicated chart query (not affected by filtering/pagination)
  const completedSessionsMonthlyData = useMemo(() => {
    if (!completedSessionsForChart) return [];
    const monthlySummary: { [month: string]: MonthlyCount } = {};

    completedSessionsForChart.forEach((session) => {
      if (session.completedAt) {
        const completedDate = new Date(session.completedAt);
        const monthKey = `${completedDate.getFullYear()}-${String(
          completedDate.getMonth() + 1
        ).padStart(2, "0")}`;
        if (!monthlySummary[monthKey]) {
          monthlySummary[monthKey] = {
            month: monthKey,
            count: 0,
          };
        }
        monthlySummary[monthKey].count++;
      }
    });
    return Object.values(monthlySummary).sort((a, b) =>
      a.month.localeCompare(b.month)
    );
  }, [completedSessionsForChart]);

  // Remove blocking summary loading - allow progressive rendering
  // Each card will show its own loading state

  // Wait for essential auth/project data before rendering
  if (isAuthLoading || isLoading) {
    return <LoadingSpinner />;
  }

  // NOW check if project exists - only after loading is complete
  if (!project) {
    return (
      <Card className="flex h-full w-full min-w-[400px] flex-col">
        <CardContent className="flex h-full flex-col items-center justify-center">
          <PageTitle className="mb-2">
            {t("common.errors.projectNotFound")}
          </PageTitle>
          <p className="text-muted-foreground">
            {t("common.errors.projectNotFoundDescription")}
          </p>
        </CardContent>
      </Card>
    );
  }

  if (sessionData && sessionData.user.access !== "NONE") {
    return (
      <>
        <Card className="flex w-full min-w-[400px]">
          <div className="w-full flex-1">
            <CardHeader id="sessions-page-header">
              <div className="flex items-center justify-between gap-2">
                <SectionHeader className="flex items-center gap-2">
                  <CardTitle>{t("sessions.title", { count: 2 })}</CardTitle>
                  <HelpPopover helpKey="projectSessions" />
                </SectionHeader>
                {canAddEditSession && (
                  <>
                    <Button
                      variant="default"
                      data-testid="new-session-button"
                      onClick={() => setIsAddSessionOpen(true)}
                      aria-label={t("sessions.actions.add")}
                      className="group gap-0 transition-all duration-200 hover:gap-2"
                    >
                      <CirclePlus className="h-4 w-4" />
                      <span className="max-w-0 overflow-hidden whitespace-nowrap transition-all duration-200 group-hover:max-w-xs">
                        {t("sessions.actions.add")}
                      </span>
                    </Button>
                    {isAddSessionOpen && (
                      <AddSessionModal
                        open={isAddSessionOpen}
                        onClose={() => setIsAddSessionOpen(false)}
                      />
                    )}
                  </>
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
              {/* --- Summary Metrics Display --- */}
              <CollapsibleSummarySection
                storageKey={`tpi.sessions.${numericProjectId}.summaryCollapsed`}
              >
                <SummaryCardGrid>
                  {/* Card 1: Work Distribution - (Modified above) */}
                  {(isLoadingIncomplete ||
                    (workDistributionChartData.children &&
                      workDistributionChartData.children.length > 0)) && (
                    <Card>
                      <CardHeader className="flex flex-row items-start justify-between pb-2">
                        <div>
                          <CardTitle className="font-medium">
                            {t("runs.summary.workDistributionTitle")}
                          </CardTitle>
                          <CardDescription>
                            <div className="flex flex-row gap-1">
                              <p>
                                {t(
                                  "sessions.summary.workDistributionDescription"
                                )}
                              </p>
                              <p>
                                {toHumanReadable(totalSunburstEstimate, {
                                  isSeconds: true,
                                })}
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
                              title: t("runs.summary.workDistributionTitle"),
                              data: workDistributionChartData,
                              projectId: projectId,
                              onLegendDataGenerated: handleSunburstLegend,
                              onTotalCalculated: handleSunburstTotal,
                              onSessionClick: handleSessionSunburstClick,
                              isZoomed: true,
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
                        {isLoadingIncomplete ? (
                          <LoadingSpinner />
                        ) : workDistributionChartData.children &&
                          workDistributionChartData.children.length > 0 ? (
                          <SummarySunburstChart
                            data={workDistributionChartData}
                            projectId={projectId}
                            onLegendDataGenerated={handleSunburstLegend}
                            onTotalCalculated={handleSunburstTotal}
                            onSessionClick={handleSessionSunburstClick}
                          />
                        ) : (
                          <p className="flex h-[210px] items-center justify-center px-4 text-center text-sm text-muted-foreground">
                            {t("runs.summary.noWorkDistributionData")}
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  )}

                  {/* Card 2: Recent Session Results - Conditional Render */}
                  {(isLoadingRecentSessionResults ||
                    recentSessionResultsChartData.length > 0) && (
                    <Card>
                      <CardHeader className="flex flex-row items-start justify-between pb-2">
                        <div>
                          <CardTitle className="font-medium">
                            {t("sessions.summary.recentResultsTitle")}
                          </CardTitle>
                          <CardDescription className="flex flex-col">
                            {!isLoadingRecentSessionResults &&
                              recentSessionResultsDateRange.first &&
                              recentSessionResultsDateRange.last && (
                                <span>
                                  <DateFormatter
                                    date={recentSessionResultsDateRange.first}
                                    formatString={
                                      sessionData?.user.preferences
                                        ?.dateFormat +
                                      " " +
                                      sessionData?.user.preferences?.timeFormat
                                    }
                                    timezone={
                                      sessionData?.user.preferences?.timezone
                                    }
                                  />
                                  {" – "}
                                  <DateFormatter
                                    date={recentSessionResultsDateRange.last}
                                    formatString={
                                      sessionData?.user.preferences
                                        ?.dateFormat +
                                      " " +
                                      sessionData?.user.preferences?.timeFormat
                                    }
                                    timezone={
                                      sessionData?.user.preferences?.timezone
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
                              title: t("sessions.summary.recentResultsTitle"),
                              data: recentSessionResultsChartData,
                              isZoomed: true,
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
                        {isLoadingRecentSessionResults ? (
                          <LoadingSpinner />
                        ) : recentSessionResultsChartData.length > 0 ? (
                          <RecentResultsDonut
                            data={recentSessionResultsChartData}
                          />
                        ) : (
                          <p className="flex h-[210px] items-center justify-center px-4 text-center text-sm text-muted-foreground">
                            {t("sessions.summary.noRecentResults")}
                          </p>
                        )}
                      </CardContent>
                      <CardFooter className="flex items-center justify-center">
                        {!isLoadingRecentSessionResults &&
                          recentSessionResultsChartData.length > 0 && (
                            <span className="font-semibold">{`${recentSessionResultsSuccessRate.toFixed(1)}% ${tCommon("labels.successRate")}`}</span>
                          )}
                      </CardFooter>
                    </Card>
                  )}

                  {/* Card 3: Session Completion Trend - Conditional Render */}
                  {(isLoadingChartData ||
                    completedSessionsMonthlyData.length > 0) && (
                    <Card>
                      <CardHeader className="flex flex-row items-start justify-between pb-2">
                        <div>
                          <CardTitle className="font-medium">
                            {t("sessions.summary.completionTrendTitle6Mo")}
                          </CardTitle>
                          <CardDescription>
                            {t("sessions.summary.completionTrendDescription")}
                          </CardDescription>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() =>
                            handleOpenChartOverlay({
                              type: "line",
                              title: t(
                                "sessions.summary.completionTrendTitle6Mo"
                              ),
                              data: completedSessionsMonthlyData,
                              isZoomed: true,
                            })
                          }
                        >
                          <Maximize2 className="h-4 w-4" />
                          <span className="sr-only">
                            {tCommon("actions.expand")}
                          </span>
                        </Button>
                      </CardHeader>
                      <CardContent className="p-2">
                        {isLoadingChartData ? (
                          <LoadingSpinner />
                        ) : completedSessionsMonthlyData.length > 0 ? (
                          <CompletedRunsLineChart
                            data={completedSessionsMonthlyData}
                          />
                        ) : (
                          <p className="flex h-[210px] items-center justify-center px-4 text-center text-sm text-muted-foreground">
                            {t("sessions.summary.noCompletedSessions6Mo")}
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  )}
                </SummaryCardGrid>
              </CollapsibleSummarySection>
              {/* --- End Summary Metrics Display --- */}

              <SessionFilterChips
                filters={sessionFilters}
                onChange={setSessionFilters}
              />

              {/* --- Start Restored Tabs Component --- */}
              <Tabs value={activeTab} onValueChange={handleTabChange}>
                <TabsList className="w-full">
                  <TabsTrigger value="active" className="w-1/2">
                    <CircleDot className="me-2 h-4 w-4" />
                    {t("common.fields.isActive")}
                  </TabsTrigger>
                  <TabsTrigger value="completed" className="w-1/2">
                    <CircleCheck className="me-2 h-4 w-4" />
                    {t("common.fields.completed")}
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="active">
                  <div className="flex flex-col">
                    {visibleIncompleteSessions.length === 0 ? (
                      <div className="mt-4 flex flex-col items-center justify-center gap-4">
                        <p className="text-center text-muted-foreground">
                          {sessionFiltersActive
                            ? t("sessions.empty.noMatchingActive")
                            : t("common.empty.activeSessions")}
                        </p>
                        {/* No Create CTA while a chip is on: the project may
                            well have active sessions, just none of the user's,
                            so offering to create one answers the wrong
                            question. */}
                        {canAddEditSession && !sessionFiltersActive && (
                          <>
                            <Button
                              variant="default"
                              onClick={() => setIsEmptyAddSessionOpen(true)}
                            >
                              <CirclePlus className="h-4 w-4" />
                              <span className="hidden md:inline">
                                {t("sessions.actions.create")}
                              </span>
                            </Button>
                            {isEmptyAddSessionOpen && (
                              <AddSessionModal
                                open={isEmptyAddSessionOpen}
                                onClose={() => setIsEmptyAddSessionOpen(false)}
                              />
                            )}
                          </>
                        )}
                      </div>
                    ) : (
                      <SessionDisplay
                        testSessions={visibleIncompleteSessions}
                        milestones={transformedMilestones}
                        canAddEdit={showAddButtonPerm}
                        canCloseSession={showCompleteOptionPerm}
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
                          key="completed-sessions-filter"
                          placeholder={t("sessions.filter.placeholder")}
                          initialSearchString={completedSessionsSearchString}
                          onSearchChange={setCompletedSessionsSearchString}
                        />
                      </div>
                      <div className="flex w-full flex-col items-end sm:w-2/3">
                        {totalCompletedSessionsCount > 0 && (
                          <>
                            <div className="justify-end">
                              <PaginationInfo
                                key="completed-sessions-pagination-info"
                                startIndex={completedSessionsStartIndex}
                                endIndex={completedSessionsEndIndex}
                                totalRows={totalCompletedSessionsCount}
                                searchString={completedSessionsSearchString}
                                pageSize={
                                  typeof completedSessionsPageSize === "number"
                                    ? completedSessionsPageSize
                                    : "All"
                                }
                                pageSizeOptions={
                                  completedSessionsPageSizeOptions
                                }
                                handlePageSizeChange={(size) =>
                                  setCompletedSessionsPageSize(size)
                                }
                              />
                            </div>
                            <div className="-mx-4 justify-end">
                              <PaginationComponent
                                currentPage={completedSessionsPage}
                                totalPages={totalCompletedSessionsPages}
                                onPageChange={setCompletedSessionsPage}
                              />
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                    {/* Sessions Display */}
                    {completedSessions?.length === 0 ? (
                      <div className="mt-4 text-center text-muted-foreground">
                        {completedSessionsSearchString || sessionFiltersActive
                          ? t("sessions.empty.noMatchingCompleted")
                          : t("common.empty.completedSessions")}
                      </div>
                    ) : (
                      <SessionDisplay
                        testSessions={completedSessions || []}
                        milestones={transformedMilestones}
                        canAddEdit={showAddButtonPerm}
                        canCloseSession={showCompleteOptionPerm}
                      />
                    )}
                  </div>
                </TabsContent>
              </Tabs>
              {/* --- End Restored Tabs Component --- */}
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
                  : t("runs.summary.workDistributionTitle")}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {zoomedChartDetails
                  ? zoomedChartDetails.title
                  : t("runs.summary.workDistributionTitle")}
              </DialogDescription>
            </DialogHeader>
            {zoomedChartDetails && (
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
                      onSessionClick={zoomedChartDetails.onSessionClick}
                      isZoomed={true}
                    />
                  )}
                  {zoomedChartDetails.type === "donut" && (
                    <RecentResultsDonut
                      data={zoomedChartDetails.data}
                      // Pass isZoomed if RecentResultsDonut implements it
                      // isZoomed={zoomedChartDetails.isZoomed}
                    />
                  )}
                  {zoomedChartDetails.type === "line" && (
                    <CompletedRunsLineChart
                      data={zoomedChartDetails.data}
                      // Pass isZoomed if CompletedRunsLineChart implements it
                      // isZoomed={zoomedChartDetails.isZoomed}
                    />
                  )}
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>
      </>
    );
  }

  return null;
};

// Wrapper component to provide pagination context
export default function ProjectSessionsPage(props: ProjectSessionsProps) {
  return (
    <PaginationProvider defaultPageSize={25}>
      <ProjectSessions
        params={props.params}
        searchParams={props.searchParams}
      />
    </PaginationProvider>
  );
}
