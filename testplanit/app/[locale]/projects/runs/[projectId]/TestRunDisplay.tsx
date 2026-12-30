import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { DateTextDisplay } from "@/components/DateTextDisplay";
import DynamicIcon from "@/components/DynamicIcon";
import { Loading } from "@/components/Loading";
import { MilestoneIconAndName } from "@/components/MilestoneIconAndName";
import { MilestoneSourceBadge } from "@/components/MilestoneSourceBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MilestoneGroupChevron } from "@/components/MilestoneGroupChevron";
import type {
  MilestonesGetPayload,
  TestRunsGetPayload,
} from "~/zenstack/input";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useProjectTestRunStream } from "~/hooks/useTestRunLiveStream";
import { useCoalescedWakeUp } from "~/hooks/useCoalescedWakeUp";
import { testRunCasesQueryMatchesRuns } from "./wakeUpInvalidation";
import { CheckCircle, CirclePlus, SquarePen, Trash } from "lucide-react";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { useParams } from "next/navigation";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { BatchTestRunSummaryResponse } from "~/app/api/test-runs/summaries/route";
import {
  fetchTestRunSummaries,
  TEST_RUN_SUMMARIES_UPFRONT_LIMIT,
} from "~/lib/runs/fetchTestRunSummaries";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import type { PendingReviewSummary } from "@/components/reviews/PendingReviewBadge";
import { useReviewFeatureEnabled } from "~/hooks/useReviewFeatureEnabled";
import { isAutomatedTestRunType } from "~/utils/testResultTypes";
import {
  ColorMap,
  createColorMap,
  getStatus,
  getStatusStyle,
  MilestonesWithTypes,
  sortMilestoneTree,
} from "~/utils/milestoneUtils";
import { BulkActionBar } from "@/components/bulk/BulkActionBar";
import { WindowVirtualizedList } from "@/components/WindowVirtualizedList";
import { transformMilestones } from "@/components/forms/MilestoneSelect";
import type { OverflowAction } from "@/components/ui/action-bar";
import AddTestRunModal from "./AddTestRunModal";
import BulkCompleteTestRunsDialog from "./BulkCompleteTestRunsDialog";
import BulkDeleteTestRunsDialog from "./BulkDeleteTestRunsDialog";
import BulkEditTestRunsDialog from "./BulkEditTestRunsDialog";
import {
  buildRunListRows,
  collapsedStorageKey,
  collectRenderedMilestoneKeys,
  parseStoredCollapsedGroups,
  type RunListRow,
  UNSCHEDULED_GROUP_KEY,
} from "./milestoneGroups";
import TestRunItem from "./TestRunItem";
import {
  contrastingTextColor,
  statusSurfaceVars,
} from "~/utils/contrastingTextColor";

const _testRunPropSelect = {
  id: true,
  name: true,
  isCompleted: true,
  testRunType: true,
  completedAt: true,
  compositionLockedAt: true,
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
  state: { include: { icon: true, color: true } },
  createdBy: true,
  project: { select: { name: true } },
  milestone: {
    include: {
      milestoneType: { include: { icon: true } },
      children: {
        include: {
          milestoneType: { include: { icon: true } },
        },
      },
    },
  },
  // testCases, tags, issues, and results are fetched separately to avoid N+1 queries
} as const;

export type TestRunsWithDetails = TestRunsGetPayload<{
  select: typeof _testRunPropSelect;
}>;

const _milestonesPropInclude = {
  milestoneType: { include: { icon: true } },
  children: {
    include: {
      milestoneType: { include: { icon: true } },
    },
  },
} as const;

export type MilestonePropItem = MilestonesGetPayload<{
  include: typeof _milestonesPropInclude;
}>;

interface TestRunDisplayProps {
  testRuns: TestRunsWithDetails[];
  milestones: MilestonePropItem[];
  onDuplicateTestRun?: (run: { id: number; name: string }) => void;
}

type GroupedTestRuns = {
  unscheduled: TestRunsWithDetails[];
  milestones: {
    [milestoneId: number]: {
      milestone: MilestonesWithTypes;
      testRuns: TestRunsWithDetails[];
    };
  };
};

const buildMilestoneTree = (
  milestones: MilestonePropItem[]
): MilestonesWithTypes[] => {
  const milestoneMap: { [key: number]: MilestonesWithTypes } = {};
  const rootMilestones: MilestonesWithTypes[] = [];

  milestones.forEach((milestone) => {
    milestoneMap[milestone.id] = { ...(milestone as any), children: [] }; // Use 'as any' for spread if direct assignability is an issue, or ensure MilestonePropItem is structurally compatible for the spread part of MilestonesWithTypes
  });

  milestones.forEach((milestone) => {
    if (milestone.parentId && milestoneMap[milestone.parentId]) {
      milestoneMap[milestone.parentId].children.push(
        milestoneMap[milestone.id]
      );
    } else {
      rootMilestones.push(milestoneMap[milestone.id]);
    }
  });

  return rootMilestones;
};

const groupTestRuns = (
  currentTestRuns: TestRunsWithDetails[],
  currentMilestoneTree: MilestonesWithTypes[]
): GroupedTestRuns => {
  const grouped: GroupedTestRuns = {
    unscheduled: [],
    milestones: {},
  };

  // One pass over the runs, not one per milestone: a project with thousands
  // of each would otherwise compare every run with every milestone.
  const runsByMilestone = new Map<number, TestRunsWithDetails[]>();
  currentTestRuns.forEach((testRun) => {
    if (!testRun.milestoneId) {
      grouped.unscheduled.push(testRun);
      return;
    }
    const runs = runsByMilestone.get(testRun.milestoneId);
    if (runs) runs.push(testRun);
    else runsByMilestone.set(testRun.milestoneId, [testRun]);
  });

  const addTestRunsToMilestone = (milestone: MilestonesWithTypes) => {
    if (!grouped.milestones[milestone.id]) {
      grouped.milestones[milestone.id] = {
        milestone,
        testRuns: [],
      };
    }

    for (const testRun of runsByMilestone.get(milestone.id) ?? []) {
      grouped.milestones[milestone.id].testRuns.push(testRun);
    }

    milestone.children.forEach((child) => {
      addTestRunsToMilestone(child);
    });
  };

  currentMilestoneTree.forEach((milestone) => {
    addTestRunsToMilestone(milestone);
  });

  // Runs whose milestone is not in the tree are listed with the unscheduled runs.
  runsByMilestone.forEach((runs, milestoneId) => {
    if (!grouped.milestones[milestoneId]) grouped.unscheduled.push(...runs);
  });

  // Remove milestone groups that have no testRuns
  Object.keys(grouped.milestones).forEach((milestoneId) => {
    const milestoneGroup = grouped.milestones[Number(milestoneId)];
    if (milestoneGroup.testRuns.length === 0) {
      delete grouped.milestones[Number(milestoneId)];
    }
  });

  // Sort unscheduled testRuns by createdAt date
  grouped.unscheduled.sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );

  return grouped;
};

const _findMilestonePath = (
  milestone: MilestonesWithTypes,
  targetMilestoneId: number,
  path: MilestonesWithTypes[] = []
): MilestonesWithTypes[] | null => {
  if (milestone.id === targetMilestoneId) {
    return [...path, milestone];
  }

  for (const child of milestone.children) {
    const result = _findMilestonePath(child, targetMilestoneId, [
      ...path,
      milestone,
    ]);
    if (result) {
      return result;
    }
  }

  return null;
};

const TestRunDisplay: React.FC<TestRunDisplayProps> = ({
  testRuns = [],
  milestones: milestonesProp = [],
  onDuplicateTestRun,
}) => {
  const t = useTranslations("runs");
  const tCommon = useTranslations("common");
  const tMilestones = useTranslations("milestones");
  const tSessions = useTranslations("sessions");
  const { projectId } = useParams();
  const { resolvedTheme } = useTheme();
  const { data: colors, isLoading: isColorsLoading } = useClientQueries(
    schema
  ).color.useFindMany({
    include: { colorFamily: true },
    orderBy: { colorFamily: { order: "asc" } },
  });

  const numericProjectId = parseInt(projectId as string, 10);
  const { permissions: testRunPermissions, isLoading: isLoadingPermissions } =
    useProjectPermissions(numericProjectId, "TestRuns");
  const canAddEditRun = testRunPermissions?.canAddEdit ?? false;
  const canCloseRun = testRunPermissions?.canClose ?? false;
  const canDeleteRun = testRunPermissions?.canDelete ?? false;
  // A completed run is deleted with its own permission.
  const { permissions: closedTestRunPermissions } = useProjectPermissions(
    numericProjectId,
    "ClosedTestRuns"
  );
  const canDeleteClosedRun = closedTestRunPermissions?.canDelete ?? false;
  const bulkSelectable =
    canAddEditRun || canCloseRun || canDeleteRun || canDeleteClosedRun;

  const queryClient = useQueryClient();

  const [selectedMilestoneId, setSelectedMilestoneId] = useState<number | null>(
    null
  );
  const [isAddTestRunModalOpen, setIsAddTestRunModalOpen] = useState(false);
  const [colorMap, setColorMap] = useState<ColorMap | null>(null);
  const [, setNewTestRunId] = useState<number | null>(null);
  const [modalSelectedTestCases, setModalSelectedTestCases] = useState<
    number[]
  >([]);

  const testRunIds = useMemo(() => testRuns.map((run) => run.id), [testRuns]);

  // Bulk-fetch the project's PENDING run ReviewRequests (D-06; one round trip
  // per page render — never per-row, per RESEARCH §"Pitfall 6"). Scoped by
  // project, not by run id: this is a GET, and the ids of a long run list do
  // not fit in its URL.
  const { enabled: reviewFeatureEnabled } =
    useReviewFeatureEnabled(numericProjectId);
  const { data: pendingReviewsForVisibleRuns } = useClientQueries(
    schema
  ).reviewRequest.useFindMany(
    {
      where: {
        projectId: numericProjectId,
        entityType: "RUN",
        status: "PENDING",
        isDeleted: false,
      },
      select: {
        id: true,
        status: true,
        entityId: true,
        assigneeUserId: true,
        assigneeRoleId: true,
        assigneeUser: { select: { name: true } },
        assigneeRole: { select: { name: true } },
      },
    } as any,
    {
      enabled: reviewFeatureEnabled === true && testRunIds.length > 0,
    } as any
  );
  const pendingByTestRunId = useMemo(() => {
    const map = new Map<number, PendingReviewSummary>();
    const rows = pendingReviewsForVisibleRuns as
      Array<PendingReviewSummary & { entityId: number }> | undefined;
    rows?.forEach((row) => {
      map.set(row.entityId, row);
    });
    return map;
  }, [pendingReviewsForVisibleRuns]);

  // Batch-fetch test run summaries for all test runs
  // Every summary up front for a list of ordinary length; past the limit each
  // row asks for its own as it scrolls into view (the list is windowed), so a
  // project with thousands of runs does not wait on thousands of summaries.
  const summariesUpFront =
    testRunIds.length > 0 &&
    testRunIds.length <= TEST_RUN_SUMMARIES_UPFRONT_LIMIT;
  const { data: batchSummaries, isLoading: isBatchSummariesLoading } =
    useQuery<BatchTestRunSummaryResponse>({
      queryKey: ["batchTestRunSummaries", testRunIds],
      queryFn: () => fetchTestRunSummaries(testRunIds),
      enabled: summariesUpFront,
      staleTime: 30000, // Cache for 30 seconds
    });

  const incompleteTestRuns = useMemo(() => {
    return [...testRuns]
      .sort((a, b) => {
        if (a.isCompleted && b.isCompleted) {
          return (
            new Date(b.completedAt!).getTime() -
            new Date(a.completedAt!).getTime()
          );
        }
        if (!a.isCompleted && !b.isCompleted) {
          return (
            new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
          );
        }
        return a.isCompleted ? 1 : -1;
      })
      .filter((run) => !run.isCompleted);
  }, [testRuns]);

  // SSE wake-up for every in-progress run on this list page via a single
  // project-level stream. One EventSource covers every run in the project;
  // publishers fan each wake-up out to both the per-run and per-project
  // channels server-side, so the detail page (per-run consumer) and this
  // page (per-project consumer) each see exactly one connection. The
  // earlier per-run plural hook saturated browsers' HTTP/1.1 6-connection-
  // per-origin cap on projects with many in-progress runs and made the
  // page itself unloadable.
  //
  // Each wake-up invalidates four query trees so every visible piece of
  // the tile reflects the new state:
  //   - batchTestRunSummaries: per-tile aggregated counts and completion bar
  //   - zenstack/TestRuns:     run name, workflow state, isCompleted, etc.
  //                            (read via useFindManyTestRuns at page level)
  //   - zenstack/TestRunCases: each tile's per-case status (read inside
  //                            TestRunItem via useClientQueries(schema).testRunCases.useFindMany)
  //   - zenstack/ReviewRequest: the pendingRequest sidebars on each tile
  // The "zenstack" prefix is required because @zenstackhq/tanstack-query
  // stamps every generated hook's query key with it (see runtime-v5/react.js
  // getQueryKey -> [QUERY_KEY_PREFIX, model, operation, args, options]).
  // Invalidating ["TestRuns"] alone would silently no-op against those
  // hooks.
  //
  // Three of those trees hold one query per page; TestRunCases holds one per
  // mounted tile, so it is the only one where a bare prefix turns a
  // single-run change into a refetch per tile. It is narrowed below.
  //
  // The stream stays dormant when no run on this page is in progress —
  // nothing live to update — matching the detail page's gating on
  // !testRunData?.isCompleted.
  const onWakeUpFlush = useCallback(
    (runIds: ReadonlySet<number | null>) => {
      // Bare prefix on purpose: the page's AutomationRunsCard keys its
      // summaries query on its own id subset, so invalidating only this
      // list's exact key would leave the card stale.
      void queryClient.invalidateQueries({
        queryKey: ["batchTestRunSummaries"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["zenstack", "TestRuns"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["zenstack", "ReviewRequest"],
      });

      // A wake-up with no run id can't be attributed, so fall back to the
      // whole tree rather than silently leaving a tile stale.
      if (runIds.has(null)) {
        void queryClient.invalidateQueries({
          queryKey: ["zenstack", "TestRunCases"],
        });
        return;
      }
      // The run id can't be pushed into the query key — it lives inside the
      // key's `args` slot, past where prefix matching reaches. A predicate
      // ANDs with the prefix and can read it; see wakeUpInvalidation.ts.
      void queryClient.invalidateQueries({
        queryKey: ["zenstack", "TestRunCases"],
        predicate: (query) =>
          testRunCasesQueryMatchesRuns(query.queryKey, runIds),
      });
    },
    [queryClient]
  );
  const onLiveWakeUp = useCoalescedWakeUp(onWakeUpFlush);
  useProjectTestRunStream({
    projectId: !isNaN(numericProjectId) ? numericProjectId : null,
    enabled: incompleteTestRuns.length > 0,
    onWakeUp: onLiveWakeUp,
  });

  const milestoneTree = useMemo(
    () => buildMilestoneTree(milestonesProp),
    [milestonesProp]
  );
  const sortedMilestoneTree = useMemo(
    () => sortMilestoneTree(milestoneTree),
    [milestoneTree]
  );

  const groupedTestRunData = useMemo(
    () => groupTestRuns(incompleteTestRuns, sortedMilestoneTree),
    [incompleteTestRuns, sortedMilestoneTree]
  );

  // Integrations backing the milestones on this page, so the source badges
  // below can resolve their Jira project ("space") segment. Fetched ONCE for
  // the whole list rather than per group header — same shape the milestones
  // list uses (MilestoneDisplay).
  const integrationIds = useMemo(() => {
    const ids = new Set<number>();
    for (const milestone of milestonesProp) {
      if (milestone.integrationId != null) ids.add(milestone.integrationId);
    }
    return Array.from(ids);
  }, [milestonesProp]);

  const { data: integrationProjects } = useClientQueries(
    schema
  ).integrationProject.useFindMany(
    {
      where: {
        isActive: true,
        projectIntegration: {
          projectId: numericProjectId,
          integrationId: { in: integrationIds },
        },
      },
      select: {
        externalProjectKey: true,
        externalProjectName: true,
        projectIntegration: {
          select: {
            integrationId: true,
            integration: { select: { provider: true } },
          },
        },
      },
    },
    { enabled: !isNaN(numericProjectId) && integrationIds.length > 0 }
  );

  // Collapsed milestone groups, remembered per project. Keys are milestone
  // ids as strings plus UNSCHEDULED_GROUP_KEY; absence means expanded, so a
  // brand-new group shows up open rather than inheriting a stale collapse.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(
    () => new Set()
  );

  // Hydrated in an effect, not in the initializer: localStorage isn't
  // available during SSR and reading it inline would hydrate-mismatch.
  useEffect(() => {
    if (isNaN(numericProjectId)) return;
    try {
      setCollapsedGroups(
        parseStoredCollapsedGroups(
          window.localStorage.getItem(collapsedStorageKey(numericProjectId))
        )
      );
    } catch {
      // localStorage unavailable (private mode) — start fully expanded.
    }
  }, [numericProjectId]);

  const persistCollapsedGroups = useCallback(
    (next: Set<string>) => {
      if (isNaN(numericProjectId)) return;
      try {
        window.localStorage.setItem(
          collapsedStorageKey(numericProjectId),
          JSON.stringify(Array.from(next))
        );
      } catch {
        // Persistence is best-effort.
      }
    },
    [numericProjectId]
  );

  const setGroupOpen = useCallback(
    (groupKey: string, open: boolean) => {
      setCollapsedGroups((prev) => {
        const next = new Set(prev);
        if (open) next.delete(groupKey);
        else next.add(groupKey);
        persistCollapsedGroups(next);
        return next;
      });
    },
    [persistCollapsedGroups]
  );

  // Every group key currently on screen — the alt-click expand/collapse-all
  // gesture reaches exactly these.
  const renderedGroupKeys = useMemo(() => {
    const keys: string[] = [];
    if (groupedTestRunData.unscheduled.length > 0) {
      keys.push(UNSCHEDULED_GROUP_KEY);
    }
    for (const milestone of sortedMilestoneTree) {
      keys.push(...collectRenderedMilestoneKeys(milestone, groupedTestRunData));
    }
    return keys;
  }, [groupedTestRunData, sortedMilestoneTree]);

  const setAllGroupsCollapsed = useCallback(
    (collapsed: boolean) => {
      const next = collapsed ? new Set(renderedGroupKeys) : new Set<string>();
      setCollapsedGroups(next);
      persistCollapsedGroups(next);
    },
    [renderedGroupKeys, persistCollapsedGroups]
  );

  const allRunsCompleted = useMemo(
    () => testRuns.every((run) => run.isCompleted),
    [testRuns]
  );

  // --- Bulk selection state ---
  const [selectedRunIds, setSelectedRunIds] = useState<Set<number>>(
    () => new Set()
  );
  const [bulkDialog, setBulkDialog] = useState<
    "edit" | "complete" | "delete" | null
  >(null);

  // Prune selections that no longer exist in the list (deleted, completed
  // away from this tab, filtered out) so bulk actions can't touch invisible
  // rows.
  useEffect(() => {
    setSelectedRunIds((prev) => {
      const valid = new Set(testRuns.map((run) => run.id));
      const next = new Set([...prev].filter((id) => valid.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [testRuns]);

  const toggleRunSelected = useCallback((id: number, checked: boolean) => {
    setSelectedRunIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const clearRunSelection = useCallback(() => setSelectedRunIds(new Set()), []);

  const selectedRuns = useMemo(
    () => testRuns.filter((run) => selectedRunIds.has(run.id)),
    [testRuns, selectedRunIds]
  );
  // Mirrors the single-item gating: field edits exclude completed and
  // automated runs, complete excludes completed, delete applies to any.
  const editEligibleIds = useMemo(
    () =>
      selectedRuns
        .filter(
          (run) => !run.isCompleted && !isAutomatedTestRunType(run.testRunType)
        )
        .map((run) => run.id),
    [selectedRuns]
  );
  const completeEligibleIds = useMemo(
    () => selectedRuns.filter((run) => !run.isCompleted).map((run) => run.id),
    [selectedRuns]
  );
  const deleteEligibleIds = useMemo(
    () =>
      selectedRuns
        .filter((run) => (run.isCompleted ? canDeleteClosedRun : canDeleteRun))
        .map((run) => run.id),
    [selectedRuns, canDeleteRun, canDeleteClosedRun]
  );

  const milestoneOptions = useMemo(
    () => transformMilestones(milestonesProp),
    [milestonesProp]
  );

  useEffect(() => {
    if (colors) {
      const map = createColorMap(colors);
      setColorMap(map);
    }
  }, [colors]);

  useEffect(() => {
    const handleTestRunCreated = (event: CustomEvent) => {
      setNewTestRunId(event.detail);
      setTimeout(() => {
        const element = document.getElementById(`testrun-${event.detail}`);
        if (element)
          element.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 100);
      setTimeout(() => setNewTestRunId(null), 5000);
    };
    window.addEventListener(
      "testRunCreated",
      handleTestRunCreated as EventListener
    );
    return () => {
      window.removeEventListener(
        "testRunCreated",
        handleTestRunCreated as EventListener
      );
    };
  }, []);

  const handleAddTestRun = (milestoneId: number | null) => {
    setSelectedMilestoneId(milestoneId);
    setIsAddTestRunModalOpen(true);
  };

  // No header means no chevron to reopen with, so that group has to stay
  // expanded in the runs-all-completed case regardless of stored state.
  const showUnscheduledHeader = groupedTestRunData.unscheduled.some(
    (testRun) => !testRun.isCompleted
  );

  const runListRows = useMemo(
    () =>
      buildRunListRows<TestRunsWithDetails, MilestonesWithTypes>({
        unscheduled: groupedTestRunData.unscheduled,
        grouped: groupedTestRunData,
        tree: sortedMilestoneTree,
        collapsedGroups,
        showUnscheduledHeader,
        getRunId: (testRun) => testRun.id,
      }),
    [
      groupedTestRunData,
      sortedMilestoneTree,
      collapsedGroups,
      showUnscheduledHeader,
    ]
  );

  if (isColorsLoading || isLoadingPermissions || !colorMap) return <Loading />;
  if (!testRuns || testRuns.length === 0) return null;

  const bulkActions: OverflowAction[] = [
    {
      key: "edit",
      icon: SquarePen,
      label: tCommon("bulk.editAction", { count: editEligibleIds.length }),
      onClick: () => setBulkDialog("edit"),
      disabled: editEligibleIds.length === 0,
      hidden: !canAddEditRun,
      testId: "testrun-bulk-edit",
    },
    {
      key: "complete",
      icon: CheckCircle,
      label: tCommon("bulk.completeAction", {
        count: completeEligibleIds.length,
      }),
      onClick: () => setBulkDialog("complete"),
      disabled: completeEligibleIds.length === 0,
      hidden: !canCloseRun,
      testId: "testrun-bulk-complete",
    },
    {
      key: "delete",
      icon: Trash,
      label: tCommon("bulk.deleteAction", { count: deleteEligibleIds.length }),
      onClick: () => setBulkDialog("delete"),
      disabled: deleteEligibleIds.length === 0,
      hidden: !canDeleteRun && !canDeleteClosedRun,
      destructive: true,
      testId: "testrun-bulk-delete",
    },
  ];

  const bulkBar = bulkSelectable ? (
    <BulkActionBar
      selectedCount={selectedRunIds.size}
      onClearSelection={clearRunSelection}
      actions={bulkActions}
      testIdPrefix="testrun"
    />
  ) : null;

  const bulkDialogs = (
    <>
      {bulkDialog === "edit" && (
        <BulkEditTestRunsDialog
          open
          onOpenChange={(open) => !open && setBulkDialog(null)}
          testRunIds={editEligibleIds}
          projectId={numericProjectId}
          milestoneOptions={milestoneOptions}
          onDone={clearRunSelection}
        />
      )}
      {bulkDialog === "complete" && (
        <BulkCompleteTestRunsDialog
          open
          onOpenChange={(open) => !open && setBulkDialog(null)}
          testRunIds={completeEligibleIds}
          projectId={numericProjectId}
          onDone={clearRunSelection}
        />
      )}
      {bulkDialog === "delete" && (
        <BulkDeleteTestRunsDialog
          open
          onOpenChange={(open) => !open && setBulkDialog(null)}
          testRunIds={deleteEligibleIds}
          onDone={clearRunSelection}
        />
      )}
    </>
  );

  if (allRunsCompleted) {
    const sortedCompletedTestRuns = [...testRuns].sort((a, b) => {
      return (
        new Date(b.completedAt!).getTime() - new Date(a.completedAt!).getTime()
      );
    });
    return (
      <div className="flex w-full flex-col items-center">
        <div className="w-full">
          {bulkBar}
          <WindowVirtualizedList
            items={sortedCompletedTestRuns}
            getKey={(testRun) => testRun.id}
            data-testid="completed-test-runs-list"
            renderItem={(testRun) => (
              <TestRunItem
                selectable={bulkSelectable}
                selected={selectedRunIds.has(testRun.id)}
                onSelectedChange={(checked) =>
                  toggleRunSelected(testRun.id, checked)
                }
                testRun={testRun}
                onDuplicate={onDuplicateTestRun}
                summaryData={batchSummaries?.summaries[testRun.id]}
                summaryLoading={isBatchSummariesLoading}
                pendingRequest={pendingByTestRunId.get(testRun.id)}
                // Completed runs render as a flat list (not grouped by
                // milestone), so the milestone is shown here — unlike the
                // active tab's grouped view, where it would be redundant.
                showMilestone={true}
              />
            )}
          />
        </div>
        {bulkDialogs}
      </div>
    );
  }

  const renderRunListRow = (
    row: RunListRow<TestRunsWithDetails, MilestonesWithTypes>
  ) => {
    // Nesting is carried by indentation rather than by nested containers —
    // the rows are siblings in one virtualizer, so there is nothing to nest in.
    const indent = { paddingInlineStart: `${row.depth}rem` };

    if (row.kind === "item") {
      return (
        <div className="ps-4 pe-4" style={indent}>
          <TestRunItem
            selectable={bulkSelectable}
            selected={selectedRunIds.has(row.item.id)}
            onSelectedChange={(checked) =>
              toggleRunSelected(row.item.id, checked)
            }
            testRun={row.item}
            isNew={false}
            onDuplicate={onDuplicateTestRun}
            summaryData={batchSummaries?.summaries[row.item.id]}
            summaryLoading={isBatchSummariesLoading}
            pendingRequest={pendingByTestRunId.get(row.item.id)}
            // The group header already names the milestone, or says there is none.
            showMilestone={false}
          />
        </div>
      );
    }

    if (row.kind === "unscheduled-header") {
      const isOpen = !collapsedGroups.has(UNSCHEDULED_GROUP_KEY);
      return (
        <div className="milestone-grid @container bg-primary/10 p-4">
          <div className="milestone-name flex items-center gap-1">
            <MilestoneGroupChevron
              isOpen={isOpen}
              testId="milestone-group-toggle-unscheduled"
              onClick={(e) => {
                if (e.altKey) setAllGroupsCollapsed(isOpen);
                else setGroupOpen(UNSCHEDULED_GROUP_KEY, !isOpen);
              }}
            />
            <DynamicIcon name="calendar-off" className="h-6 w-6 shrink-0" />
            <div className="truncate">{tSessions("noMilestone")}</div>
            <Badge
              variant="outline"
              className="hidden shrink-0 text-xs font-normal text-foreground @lg:inline-flex"
              data-testid="milestone-group-count-unscheduled"
            >
              {tCommon("configurationGroup.candidateInGroupRun", {
                count: groupedTestRunData.unscheduled.length,
              })}
            </Badge>
          </div>
          <div className="milestone-status"></div>
          <div className="milestone-dates flex justify-end">
            {canAddEditRun && (
              <Button
                onClick={() => handleAddTestRun(null)}
                aria-label={t("add.title")}
                className="group gap-0 transition-all duration-200 hover:gap-2"
              >
                <CirclePlus className="h-4 w-4" />
                <span className="max-w-0 overflow-hidden whitespace-nowrap transition-all duration-200 group-hover:max-w-xs">
                  {t("add.title")}
                </span>
              </Button>
            )}
          </div>
        </div>
      );
    }

    const { milestone, subtreeItemCount } = row;
    const groupKey = String(milestone.id);
    const isOpen = !collapsedGroups.has(groupKey);
    const status = getStatus(milestone);
    const { badge } = getStatusStyle(
      status,
      resolvedTheme || "light",
      colorMap
    );

    return (
      <div
        className="milestone-grid @container bg-primary/10 p-2 pe-4"
        style={indent}
      >
        <div className="flex min-w-0 items-center justify-start gap-1">
          {row.depth > 0 && (
            <DynamicIcon
              name="corner-down-right"
              className="h-6 w-6 shrink-0 bg-transparent text-primary"
            />
          )}
          {/* Only the chevron toggles: the header also holds the milestone
              link and the Add Run button, so a whole-row trigger would
              swallow both. */}
          <MilestoneGroupChevron
            isOpen={isOpen}
            testId={`milestone-group-toggle-${milestone.id}`}
            onClick={(e) => {
              if (e.altKey) setAllGroupsCollapsed(isOpen);
              else setGroupOpen(groupKey, !isOpen);
            }}
          />
          <div className="min-w-0 truncate">
            <MilestoneIconAndName
              collapsibleIcon
              milestone={milestone}
              // The full source badge renders right beside this — no
              // duplicate glyph inside the name.
              showSourceIcon={false}
            />
          </div>
          <MilestoneSourceBadge
            milestone={milestone}
            projectId={numericProjectId}
            integrationProjects={integrationProjects}
            // This page groups BY milestone but doesn't manage them;
            // unlinking stays on the milestones pages.
            showUnlinkAction={false}
          />
          <Badge
            variant="outline"
            className="hidden shrink-0 text-xs font-normal text-foreground @lg:inline-flex"
            data-testid={`milestone-group-count-${milestone.id}`}
          >
            {tCommon("configurationGroup.candidateInGroupRun", {
              count: subtreeItemCount,
            })}
          </Badge>
        </div>

        <div className="milestone-status flex justify-center gap-2">
          <Badge
            data-status-surface
            style={{
              ...statusSurfaceVars(badge),
              backgroundColor: badge,
              color: contrastingTextColor(badge),
            }}
            className="border-2 border-secondary-foreground text-sm"
          >
            {tMilestones(`statusLabels.${status}` as any)}
          </Badge>
        </div>

        <div className="milestone-dates flex justify-end">
          <div className="grow text-sm text-muted-foreground">
            {canAddEditRun && (
              <Button
                variant="link"
                className="p-0"
                onClick={() => handleAddTestRun(milestone.id)}
              >
                <CirclePlus className="h-4 w-4" />
                <span className="hidden md:inline">{t("add.title")}</span>
              </Button>
            )}
            <DateTextDisplay
              responsive
              startDate={
                milestone.startedAt ? new Date(milestone.startedAt) : null
              }
              endDate={
                milestone.completedAt ? new Date(milestone.completedAt) : null
              }
              isCompleted={milestone.isCompleted}
            />
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex w-full flex-col items-center">
      <div className="w-full">
        <div className="flex w-full flex-col">
          {bulkBar}
          <div className="w-full rounded-lg bg-muted pb-2">
            <WindowVirtualizedList
              items={runListRows}
              getKey={(row) => row.key}
              data-testid="run-list"
              renderItem={renderRunListRow}
            />
          </div>
        </div>
      </div>

      {/* Hoisted out of the group headers: those are virtualized rows now, so
          a header scrolling out of the window would take an open dialog with
          it. The milestone it targets is held in state instead. */}
      {isAddTestRunModalOpen && canAddEditRun && (
        <AddTestRunModal
          key={selectedMilestoneId ?? "unscheduled"}
          defaultMilestoneId={selectedMilestoneId ?? undefined}
          open
          onClose={() => {
            setIsAddTestRunModalOpen(false);
            setModalSelectedTestCases([]);
            setSelectedMilestoneId(null);
          }}
          initialSelectedCaseIds={modalSelectedTestCases}
          onSelectedCasesChange={setModalSelectedTestCases}
        />
      )}

      {bulkDialogs}
    </div>
  );
};

export default TestRunDisplay;
