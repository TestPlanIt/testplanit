"use client";
/* eslint-disable react-hooks/incompatible-library -- This file consumes a library API (TanStack Table / TanStack Virtual / react-hook-form watch) that returns unstable function references by design; React Compiler auto-skips memoization here and the lint rule reports it. */

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { AttachmentsCarousel } from "@/components/AttachmentsCarousel";
import { AttachmentChanges } from "@/components/AttachmentsDisplay";
import {
  ConfigurationGroupLinkField,
  type ConfigurationGroupLinkChange,
} from "@/components/ConfigurationGroupLinkField";
import TestRunResultsDonut from "@/components/dataVisualizations/TestRunResultsDonut";
import { DateFormatter } from "@/components/DateFormatter";
import { ForecastDisplay } from "@/components/ForecastDisplay";
import { transformMilestones } from "@/components/forms/MilestoneSelect";
import { Loading } from "@/components/Loading";
import LoadingSpinnerAlert from "@/components/LoadingSpinnerAlert";
import { RequestReviewButton } from "@/components/reviews/RequestReviewButton";
import { RunAuditLogSheet } from "@/components/runs/RunAuditLogSheet";
import { AutomationExecutionChip } from "@/components/runs/AutomationExecutionChip";
import { AutomationExecutionsSheet } from "@/components/runs/AutomationExecutionsSheet";
import { ExecuteAutomationButton } from "@/components/runs/ExecuteAutomationButton";
import {
  EMPTY_RUN_CASE_SELECTION,
  selectedAutomatedCaseIds,
  type RunCaseSelection,
} from "~/lib/execution/selection";
import {
  testRunExecutionsQueryKey,
  useTestRunExecutions,
  type TestRunExecutionRow,
} from "~/hooks/useTestRunExecutions";
import { useUrlParamWriter } from "~/hooks/useUrlParamWriter";
import { useRunDependencyState } from "~/hooks/useRunDependencyState";
import { RecordId } from "@/components/RecordId";
import { ReviewStatusBanner } from "@/components/reviews/ReviewStatusBanner";
import { TestRunCaseDetails } from "@/components/TestRunCaseDetails";
import { TestCaseDetailsView } from "@/projects/repository/[projectId]/[caseId]/TestCaseDetailsView";
import { useTestRunLiveStream } from "~/hooks/useTestRunLiveStream";
import { useCoalescedWakeUp } from "~/hooks/useCoalescedWakeUp";
import { useTransitionGateStatus } from "~/hooks/useTransitionGateStatus";
import { IterationAwareTestRunCaseDetails } from "~/components/iterations/IterationAwareTestRunCaseDetails";
import { OUTDATED_ITERATIONS_QUERY_ROOT } from "~/hooks/useOutdatedRunIterations";
import TipTapEditor from "@/components/tiptap/TipTapEditor";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  ActionBar,
  ActionButtonContent,
  ActionOverflow,
  collapsibleActionClass,
  useContainerCompact,
} from "@/components/ui/action-bar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { SimpleDndProvider } from "@/components/ui/SimpleDndProvider";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { ApplicationArea } from "~/zenstack/models";
import type { Attachments, Tags } from "~/zenstack/models";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { JSONContent } from "@tiptap/react";
import {
  ArrowLeft,
  Bot,
  ChevronLeft,
  CircleCheckBig,
  CircleSlash2,
  CopyPlus,
  FileDown,
  History,
  Loader2,
  Lock,
  LockOpen,
  Maximize2,
  PlayCircle,
  Save,
  SquarePen,
  Trash,
  TriangleAlert,
  UsersRound,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  hasModelApiErrorCode,
  isModelApiPolicyRejection,
} from "~/utils/modelApiErrorCode";
import {
  clearSelectedRunCase,
  ITERATION_PARAM,
  parseShowResultParam,
  parseShowResultRef,
  resolveSheetRunId,
  SHOW_RESULT_PARAM,
} from "~/utils/runCaseSelection";
import { useParams, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Resolver } from "react-hook-form";
import { FormProvider, useForm } from "react-hook-form";
import { PanelImperativeHandle } from "react-resizable-panels";
import { z } from "zod/v4";
import { emptyEditorContent } from "~/app/constants";
import {
  applyConfigurationGroupPeerStamp,
  canEditConfigurationGroup,
  configurationGroupUpdateData,
} from "~/lib/configurationGroupLink";
import { isRecordId } from "~/lib/recordKey";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { CommentsSection } from "~/components/comments/CommentsSection";
import TestRunCasesSummary from "~/components/TestRunCasesSummary";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { useTestRunCaseDetail } from "~/hooks/useTestRunCaseDetail";
import { PaginationProvider } from "~/lib/contexts/PaginationContext";
import { RunFailureClusters } from "@/components/triage/RunFailureClusters";
import { Link, useRouter } from "~/lib/navigation";
import { updateTestRunForecast } from "~/services/testRunService";
import { IconName } from "~/types/globals";
import { computeRetryMetrics } from "~/utils/automatedRunMetrics";
import { isBlockedByDependencies } from "~/utils/caseDependencies";
import { fetchSignedUrl } from "~/utils/fetchSignedUrl";
import {
  pickStartCase,
  scopeRunCasesToFilter,
} from "~/utils/runExecutionScope";
import { liveOnly, setKeepingDeleted } from "~/utils/softDeleted";
import { isUntestedStatus } from "~/utils/untestedStatus";
import { useExportTestRunPdf } from "~/hooks/pdf/useExportTestRunPdf";
import {
  isAutomatedTestRunType,
  isHybridTestRunType,
} from "~/utils/testResultTypes";
import AddTestRunModal from "../AddTestRunModal";
import DuplicateTestRunDialog, {
  AddTestRunModalInitProps,
} from "../DuplicateTestRunDialog";
import CompleteTestRunDialog from "./CompleteTestRunDialog";
import {
  TEST_RUN_ALL_CASES_COMPLETED_EVENT,
  type TestRunAllCasesCompletedDetail,
} from "~/lib/test-run-result-submit";
import { DistributeAssignmentsModal } from "./DistributeAssignmentsModal";
import { DeleteTestRunModal } from "./DeleteTestRun";
import JunitChartsPanel from "./JunitChartsPanel";
import { EMPTY_JUNIT_FACETS, type JunitFacetFilters } from "./JunitFilterBar";
import JunitResultsPanel from "./JunitResultsPanel";
import {
  SelectedConfigurationInfo,
  TestCasesSection,
} from "./TestCasesSection";
import { type LinkAttachmentInput } from "@/components/UploadAttachments";
import TestRunFormControls from "./TestRunFormControls";
import { apiFetch } from "~/lib/basePath";
import { useGenerateRunIterations } from "~/hooks/useGenerateRunIterations";
import { addCasesToRun } from "~/lib/runs/addCasesToRun";
import { notifyRepositoryCasesChanged } from "~/hooks/useRepositoryCasesQuery";
import { useCanEditIssues } from "~/hooks/useIssuePermission";

// Form Values interface
interface FormValues {
  name: string;
  configId: number | null;
  milestoneId: number | null;
  stateId: number;
  note: any;
  docs: any;
  attachments: Attachments[];
  selectedIssues: number[];
  /** Configuration-group membership; null when this run is not linked. */
  configurationGroupId: string | null;
}

// Base schema
const BaseFormSchema = z.object({
  name: z.string().min(2),
  configId: z.number().nullable(),
  milestoneId: z.number().nullable(),
  stateId: z.number(),
  note: z.any().nullable(),
  docs: z.any().nullable(),
  attachments: z.array(z.any()).optional(),
  selectedIssues: z.array(z.number()),
  configurationGroupId: z.string().nullable(),
});

type MilestoneWithType = {
  id: number;
  name: string;
  projectId: number;
  milestoneType: {
    id: number;
    name: string;
    isDeleted: boolean;
    iconId: number | null;
    isDefault: boolean;
    icon: {
      id: number;
      name: string;
    } | null;
  } | null;
};

type IssueType = {
  id: number;
  name: string;
  externalId: string | null;
  externalUrl?: string | null;
  externalKey?: string | null;
  title?: string | null;
  externalStatus?: string | null;
  data?: any;
  integrationId?: number | null;
  integration?: {
    id: number;
    provider: string;
    name: string;
  } | null;
};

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
  requiresReview?: boolean | null;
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
  compositionLockedAt: Date | null;
  compositionLockedById: string | null;
  compositionLockedBy: { id: string; name: string } | null;
  forecastManual: number | null;
  forecastAutomated: number | null;
  // `include: { project: true }` hydrates every scalar; the ones read here.
  project: { id: number; name: string; enforceCaseDependencies: boolean };
  configuration: { id: number; name: string } | null;
  configurationGroupId: string | null;
  milestone: MilestoneWithType | null;
  state: WorkflowStateWithRelations;
  createdBy: { id: string; name: string };
  attachments: Attachments[];
  testCases: Array<{
    id: number;
    order: number;
    repositoryCaseId: number;
    totalIterations: number;
    status: {
      id: number;
      name: string;
      systemName: string;
      color: {
        value: string;
      };
    } | null;
  }>;
  tags: Tags[];
  issues: IssueType[];
};

type _MilestoneOption = {
  value: string;
  label: string;
  milestoneType?: {
    icon?: { name?: IconName } | null;
  };
  parentId: number | null;
};

// Wake-up coalescing window while automated results stream in. A reporter
// delivers results seconds apart and each flush reloads the run's whole
// suite tree, so the default (sub-second) window buys nothing here — it
// would start a round per result. The coalescer additionally holds rounds
// while one is in flight; this window just spaces them out between rounds.
const AUTOMATED_WAKE_UP_COALESCE_MS = 3000;

export default function TestRunPage() {
  const searchParams = useSearchParams();
  // The cases table writes `page`, `pageSize`, `columns` and `node` to the
  // URL through this same writer. A write composed here from `searchParams`
  // and sent with `router.replace` could be dropped by one of those landing
  // in the same moment, or drop it.
  const replaceUrlParams = useUrlParamWriter();
  const { projectId, runId } = useParams();
  const safeProjectId = projectId?.toString() || "";
  const numericProjectId = parseInt(safeProjectId, 10);
  const isValidProjectId = !isNaN(numericProjectId);
  const isValidRunId = isRecordId(Number(runId));
  const { data: session } = useSession();
  const [isEditMode, setIsEditMode] = useState(
    searchParams.get("edit") === "true"
  );
  const [isMultiConfigSelected, setIsMultiConfigSelected] = useState(false);
  const [selectedConfigurations, setSelectedConfigurations] = useState<
    SelectedConfigurationInfo[]
  >([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCompleteDialogOpen, setIsCompleteDialogOpen] = useState(false);
  // True when the complete dialog was opened by the all-cases-completed
  // prompt below rather than by the Complete action.
  const [completePromptedByResults, setCompletePromptedByResults] =
    useState(false);
  const [selectedTags, setSelectedTags] = useState<number[]>([]);
  const [selectedTestCaseIds, setSelectedTestCaseIds] = useState<number[]>([]);
  const [selectedIssues, setSelectedIssues] = useState<number[]>([]);
  const [noteContent, setNoteContent] =
    useState<JSONContent>(emptyEditorContent);
  const [docsContent, setDocsContent] =
    useState<JSONContent>(emptyEditorContent);
  const [isCollapsedLeft, setIsCollapsedLeft] = useState(false);
  const [isCollapsedRight, setIsCollapsedRight] = useState(false);
  const [isTransitioningLeft, setIsTransitioningLeft] = useState(false);
  const [isTransitioningRight, setIsTransitioningRight] = useState(false);
  const panelRightRef = useRef<PanelImperativeHandle>(null);
  const [contentLoaded, setContentLoaded] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isFormLoading] = useState(false);
  const [, setInitialValues] = useState<FormValues | null>(null);
  const [isFormInitialized, setIsFormInitialized] = useState(false);
  const seededFromRef = useRef<unknown>(null);
  const panelLeftRef = useRef<PanelImperativeHandle>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [selectedLinks, setSelectedLinks] = useState<LinkAttachmentInput[]>([]);
  const [selectedAttachments, setSelectedAttachments] = useState<Attachments[]>(
    []
  );
  const [selectedAttachmentIndex, setSelectedAttachmentIndex] = useState<
    number | null
  >(null);
  const [pendingAttachmentChanges, setPendingAttachmentChanges] =
    useState<AttachmentChanges>({ edits: [], deletes: [] });
  const { mutateAsync: createAttachments } =
    useClientQueries(schema).attachments.useCreate();
  const { mutateAsync: updateAttachments } =
    useClientQueries(schema).attachments.useUpdate();
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isDeletingTestRun, setIsDeletingTestRun] = useState(false);
  // Action bar collapses into a kebab when the header is narrow (mirrors the
  // repository case details bar).
  const { ref: headerRef, compact: headerCompact } = useContainerCompact();
  const [auditOpen, setAuditOpen] = useState(false);
  // Execution history for COMPLETED runs, whose header has no chip.
  const [executionsSheetOpen, setExecutionsSheetOpen] = useState(false);
  const t = useTranslations();
  const tCommon = useTranslations("common");
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [isRemoveCasesDialogOpen, setIsRemoveCasesDialogOpen] = useState(false);
  const [pendingFormData, setPendingFormData] = useState<FormValues | null>(
    null
  );
  const { mutateAsync: softDeleteTestRunResults } =
    useClientQueries(schema).testRunResults.useUpdateMany();
  const { mutateAsync: softDeleteTestRunStepResults } =
    useClientQueries(schema).testRunStepResults.useUpdateMany();
  const { mutateAsync: softDeleteTestRunCaseIterations } =
    useClientQueries(schema).testRunCaseIteration.useUpdateMany();
  // Peer awaiting a `configurationGroupId` stamp — set when the user links
  // this run to a peer that had no group of its own, cleared once saved.
  const [configGroupStampTargetId, setConfigGroupStampTargetId] = useState<
    number | null
  >(null);
  const [zoomedChart, setZoomedChart] = useState<null | "donut">(null);
  const [isDuplicateDialogOpen, setIsDuplicateDialogOpen] = useState(false);
  const [isDistributeDialogOpen, setIsDistributeDialogOpen] = useState(false);

  // State for AddTestRunModal when opened for duplication
  const [isAddRunModalOpenForDuplicate, setIsAddRunModalOpenForDuplicate] =
    useState(false);
  const [
    addRunModalInitPropsForDuplicate,
    setAddRunModalInitPropsForDuplicate,
  ] = useState<AddTestRunModalInitProps | null>(null);

  // Fetch TestRuns permissions
  const {
    permissions: testRunPermissions,
    isProjectAdmin,
    isLoading: isLoadingPermissions,
  } = useProjectPermissions(numericProjectId, ApplicationArea.TestRuns);

  // Fetch ClosedTestRuns permissions
  const {
    permissions: closedTestRunPermissions,
    isLoading: isLoadingClosedPermissions,
  } = useProjectPermissions(numericProjectId, ApplicationArea.ClosedTestRuns);

  // Fetch Tags permission
  const { permissions: tagsPermissions, isLoading: isLoadingTagsPermissions } =
    useProjectPermissions(numericProjectId, ApplicationArea.Tags);

  // Fetch TestCaseRepository permission — gates in-place case editing from the
  // execution details Sheet.
  const { permissions: caseRepoPermissions } = useProjectPermissions(
    numericProjectId,
    ApplicationArea.TestCaseRepository
  );
  const canAddEditCases = caseRepoPermissions?.canAddEdit ?? false;
  const { canEditIssues } = useCanEditIssues(numericProjectId);

  // Automation controls (start, retry, cancel) need results rights plus the
  // Automated Execution permission; run add/edit alone is not enough.
  const { permissions: resultsPermissions } = useProjectPermissions(
    numericProjectId,
    ApplicationArea.TestRunResults
  );
  const { permissions: automationPermissions } = useProjectPermissions(
    numericProjectId,
    ApplicationArea.AutomatedExecution
  );
  const canExecuteAutomation =
    (resultsPermissions?.canAddEdit ?? false) &&
    (automationPermissions?.canAddEdit ?? false);
  // Removing a case from the run deletes its results, which takes Delete for
  // Test Run Results.
  const canDeleteResults = resultsPermissions?.canDelete ?? false;

  // Extract permissions
  const canAddEditRun = testRunPermissions?.canAddEdit ?? false;
  const generateRunIterations = useGenerateRunIterations();
  const canDeleteRun = testRunPermissions?.canDelete ?? false;
  const canCloseRun = testRunPermissions?.canClose ?? false;
  const canAddEditTags = tagsPermissions?.canAddEdit ?? false;
  const isSuperAdmin = session?.user?.access === "ADMIN";
  const showAddEditTagsPerm = canAddEditTags || isSuperAdmin;

  const [isTogglingCompositionLock, setIsTogglingCompositionLock] =
    useState(false);

  // Get the selected test case ID from URL parameters
  const selectedTestCaseId = searchParams.get("selectedCase")
    ? parseInt(searchParams.get("selectedCase")!)
    : null;

  // The run whose copy of that case the details Sheet shows. With several
  // configurations listed, the same case has one row per member run, and the
  // clicked row names its run in `selectedRun`; otherwise it is this page's.
  const sheetRunId = resolveSheetRunId(
    Number(runId),
    searchParams.get("selectedRun")
  );
  const sheetShowsSiblingRun = sheetRunId !== Number(runId);

  // In-place case editing inside the details Sheet. Held in component state
  // rather than a URL param: the case table's own load-time URL syncs (column
  // visibility, page, pageSize) each rebuild the query string from their own
  // snapshot, so a param written while those are still settling is dropped and
  // edit mode silently never opens.
  const [isEditingCase, setIsEditingCase] = useState(false);
  const editingSelectedCase =
    !!selectedTestCaseId && isEditingCase && canAddEditCases;

  // Opening a different case — or closing the sheet, which clears the param —
  // leaves edit mode behind with it.
  useEffect(() => {
    setIsEditingCase(false);
  }, [selectedTestCaseId, sheetRunId]);

  const { data: statusScope } = useClientQueries(
    schema
  ).statusScope.useFindFirst({
    where: {
      name: "Automation",
    },
  });

  // Define the form schema with translations inside the component
  const FormSchema = BaseFormSchema.superRefine((_data, _ctx) => {
    // Add any additional validation if needed
  });

  // Fetch test run data
  const {
    data: testRunData,
    refetch: refetchTestRun,
    isSuccess: isTestRunLoaded,
    isError: isTestRunError,
    isFetching: isTestRunFetching,
    isFetchedAfterMount: isTestRunFetchedAfterMount,
  } = useClientQueries(schema).testRuns.useFindUnique(
    {
      where: {
        id: Number(runId),
      },
      include: {
        project: true,
        configuration: true,
        milestone: {
          include: {
            milestoneType: {
              include: {
                icon: true,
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
        compositionLockedBy: { select: { id: true, name: true } },
        attachments: true,
        // Keep this select thin: a run can hold thousands of cases and this
        // relation is unpaginated, so don't hydrate repositoryCase (or other
        // relations) here. The case table (ProjectRepository) fetches its own
        // data; this list only feeds id/order/status lookups.
        testCases: {
          where: { isDeleted: false },
          select: {
            id: true,
            order: true,
            repositoryCaseId: true,
            totalIterations: true,
            status: {
              select: {
                id: true,
                name: true,
                systemName: true,
                color: {
                  select: {
                    value: true,
                  },
                },
              },
            },
          },
        },
        tags: true,
        issues: {
          select: {
            id: true,
            name: true,
            externalId: true,
            externalUrl: true,
            externalKey: true,
            title: true,
            externalStatus: true,
            data: true,
            integrationId: true,
            lastSyncedAt: true,
            issueTypeName: true,
            issueTypeIconUrl: true,
            integration: {
              select: {
                id: true,
                provider: true,
                name: true,
              },
            },
          },
        },
      },
    },
    {
      enabled: isValidRunId,
    }
  ) as {
    data: (TestRunWithRelations & { testRunType?: string }) | null;
    refetch: () => void;
    isSuccess: boolean;
    isError: boolean;
    isFetching: boolean;
    isFetchedAfterMount: boolean;
  };

  // What a viewer may do on this page is decided for the project in the
  // address, so a run is shown under its own project's address only.
  const router = useRouter();
  const runProjectId = testRunData?.project?.id;
  const isUnderAnotherProject =
    runProjectId != null && runProjectId !== numericProjectId;
  useEffect(() => {
    if (!isUnderAnotherProject) return;
    router.replace(
      `/projects/runs/${runProjectId}/${runId}${window.location.search}${window.location.hash}`
    );
  }, [isUnderAnotherProject, runProjectId, runId, router]);

  // Dependency gating (opt-in per project): the side sheet shows a blocked
  // notice and disables result entry for a case whose prerequisites in this
  // run have not passed. Same resolver as the server gate and the list.
  const runDependencyState = useRunDependencyState(
    isValidRunId ? Number(runId) : null,
    testRunData?.project?.enforceCaseDependencies === true
  );

  // The details Sheet's run when it is another member of this run's
  // configuration group. Scoped to the group and the project, so a
  // `selectedRun` naming an unrelated run resolves to nothing and the Sheet
  // stays on this page's run.
  const siblingSheetRunEnabled =
    sheetShowsSiblingRun &&
    selectedTestCaseId != null &&
    !!testRunData?.configurationGroupId;
  const { data: siblingSheetRun, isLoading: isSiblingSheetRunLoading } =
    useClientQueries(schema).testRuns.useFindFirst(
      {
        where: {
          id: sheetRunId,
          projectId: testRunData?.project?.id,
          configurationGroupId: testRunData?.configurationGroupId ?? undefined,
          isDeleted: false,
        },
        select: {
          id: true,
          isCompleted: true,
          testCases: {
            where: { isDeleted: false },
            select: {
              id: true,
              order: true,
              repositoryCaseId: true,
              totalIterations: true,
              status: {
                select: {
                  id: true,
                  name: true,
                  systemName: true,
                  color: { select: { value: true } },
                },
              },
            },
          },
        },
      },
      { enabled: siblingSheetRunEnabled }
    );
  const siblingRunDependencyState = useRunDependencyState(
    siblingSheetRunEnabled ? sheetRunId : null,
    testRunData?.project?.enforceCaseDependencies === true
  );
  // Null while the sibling is still loading, so the Sheet never shows this
  // page's copy of the case first and then swaps to the one that was clicked.
  const sheetRun: Pick<
    TestRunWithRelations,
    "id" | "isCompleted" | "testCases"
  > | null = !testRunData
    ? null
    : !siblingSheetRunEnabled
      ? testRunData
      : isSiblingSheetRunLoading
        ? null
        : (siblingSheetRun ?? testRunData);
  const sheetRunDependencyState =
    sheetRun && sheetRun.id !== Number(runId)
      ? siblingRunDependencyState
      : runDependencyState;

  // Execution-start composition lock (BOR-1): freezes which cases are in the
  // run (add/remove/reorder) while execution & assignment continue. Locking is
  // open to any run editor; unlocking is gated to the run creator / a Project
  // Admin / system ADMIN.
  const compositionLocked = !!testRunData?.compositionLockedAt;
  const canUnlockComposition =
    isSuperAdmin ||
    isProjectAdmin ||
    (!!session?.user?.id && testRunData?.createdBy?.id === session.user.id);

  const setCompositionLock = async (locked: boolean) => {
    if (isTogglingCompositionLock) return;
    setIsTogglingCompositionLock(true);
    try {
      const res = await apiFetch(
        `/api/test-runs/${Number(runId)}/composition-lock`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ locked }),
        }
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || `Request failed (${res.status})`);
      }
      await refetchTestRun();
    } catch (error) {
      console.error("Failed to update composition lock:", error);
      toast.error(
        locked
          ? t("runs.composition.lockError")
          : t("runs.composition.unlockError")
      );
    } finally {
      setIsTogglingCompositionLock(false);
    }
  };

  // SSE wake-up: refetch the run (which carries the per-case statuses)
  // AND invalidate the testRunSummary query that TestRunCasesSummary
  // reads (a separate endpoint, a separate cache key, but the same
  // underlying mutation that fires the wake-up). Two consumers per
  // wake-up, one open EventSource at the page level — TestRunCasesSummary
  // no longer opens its own. Auth lives on the refetch path; the pub/sub
  // layer is untrusted plumbing (Architectural Directive 2). Stream is
  // disabled once the run is completed so we don't hold an EventSource
  // open indefinitely on a historical run page.
  // Wake-ups are coalesced: a reporter streaming results publishes one per
  // result row, and this page pays a full round of refetches — the run
  // itself, the summary, the JUnit suites — for every flush. The flush
  // returns the round's promise so the coalescer holds the next round until
  // this one lands, and `cancelRefetch: false` keeps an invalidation from
  // aborting a fetch already in flight (the abort reaches the browser, not
  // the server — Postgres still does the full work for a response nobody
  // reads). Automated runs get a wider window on top: their suite tree is
  // the expensive query, and reporter results arrive seconds apart anyway.
  const queryClient = useQueryClient();
  const onWakeUpFlush = useCallback(() => {
    const refetchOptions = { cancelRefetch: false };
    return Promise.all([
      refetchTestRun(),
      queryClient.invalidateQueries(
        { queryKey: ["testRunSummary", Number(runId)] },
        refetchOptions
      ),
      // Automation runs render their results from JUnit suites; refresh those
      // so reporter-streamed results appear live (the run refetch alone
      // doesn't cover the separate suite/result query).
      queryClient.invalidateQueries(
        { queryKey: ["zenstack", "JUnitTestSuite"] },
        refetchOptions
      ),
      // The charts panel reads its own lean result query (JunitChartsPanel).
      queryClient.invalidateQueries(
        { queryKey: ["zenstack", "JUnitTestResult"] },
        refetchOptions
      ),
      // Dispatch status (chip) and the automated-case count for the button.
      queryClient.invalidateQueries(
        { queryKey: testRunExecutionsQueryKey(Number(runId)) },
        refetchOptions
      ),
      queryClient.invalidateQueries(
        { queryKey: ["zenstack", "TestRunCases"] },
        refetchOptions
      ),
    ]);
  }, [refetchTestRun, queryClient, runId]);

  // Pure automated runs render the results view instead of the manual
  // layout. Hybrid runs (a manual run that has also received automated
  // results) keep the manual layout and add the automated results beneath it,
  // so `isJUnitRun` stays false for them on purpose.
  const isJUnitRun = isAutomatedTestRunType(testRunData?.testRunType);
  const isHybridRun = isHybridTestRunType(testRunData?.testRunType);
  const showAutomatedResults = isJUnitRun || isHybridRun;

  const onLiveWakeUp = useCoalescedWakeUp(
    onWakeUpFlush,
    showAutomatedResults ? AUTOMATED_WAKE_UP_COALESCE_MS : undefined
  );
  useTestRunLiveStream({
    runId: isValidRunId ? Number(runId) : null,
    enabled: !testRunData?.isCompleted,
    onWakeUp: onLiveWakeUp,
  });

  // PDF export hook — fetches its own (heavier) data on demand when exporting.
  const { isExporting: isExportingPdf, handleExport: handleExportPdf } =
    useExportTestRunPdf({
      testRunId: Number(runId),
      projectId: Number(projectId),
    });

  // Automated execution: dispatch history for the chip/button, and how many
  // of the run's cases a dispatch would cover.
  const {
    executions: runExecutions,
    active: activeExecution,
    refetch: refetchExecutions,
  } = useTestRunExecutions(isValidRunId ? Number(runId) : null, {
    enabled: !!testRunData && !isJUnitRun,
  });
  const { data: automatedRunCases } = useClientQueries(
    schema
  ).testRunCases.useFindMany(
    {
      where: {
        testRunId: Number(runId),
        isDeleted: false,
        repositoryCase: { automated: true, isDeleted: false },
      },
      select: { id: true, repositoryCaseId: true },
      orderBy: [{ order: "asc" }, { id: "asc" }],
    },
    { enabled: !!testRunData && !isJUnitRun }
  );
  const automatedCaseIds = useMemo(
    () => (automatedRunCases ?? []).map((c) => c.repositoryCaseId),
    [automatedRunCases]
  );
  // The case table's bulk selection; the execute button offers only the
  // automated cases of this run among the selected rows.
  const [runSelection, setRunSelection] = useState<RunCaseSelection>(
    EMPTY_RUN_CASE_SELECTION
  );
  const selectedAutomatedIds = useMemo(
    () => selectedAutomatedCaseIds(runSelection, automatedRunCases ?? []),
    [runSelection, automatedRunCases]
  );
  const [executeDialogOpen, setExecuteDialogOpen] = useState(false);

  // The cases behind the case table's active filters, for the run named with
  // them: this page's run, or the sibling run whose row is open in the details
  // Sheet. Starting and stepping through execution stay inside that list.
  const [filteredRunCases, setFilteredRunCases] = useState<{
    runId: number;
    caseIds: number[];
  } | null>(null);
  const handleRunFilteredCaseIdsChange = useCallback(
    (caseIds: number[] | null, filteredRunId?: number) => {
      setFilteredRunCases(
        caseIds === null
          ? null
          : { runId: filteredRunId ?? Number(runId), caseIds }
      );
    },
    [runId]
  );
  // "Start manual testing" works on this page's run only.
  const filteredRunCaseIds =
    filteredRunCases?.runId === Number(runId) ? filteredRunCases.caseIds : null;
  const [runFilterTexts, setRunFilterTexts] = useState<string[]>([]);
  const runTestCases = testRunData?.testCases;
  const startCaseId = useMemo(() => {
    const automated = new Set(automatedCaseIds);
    return pickStartCase(
      scopeRunCasesToFilter(runTestCases ?? [], filteredRunCaseIds, null).map(
        (testCase) => ({
          repositoryCaseId: testCase.repositoryCaseId,
          order: testCase.order,
          isUntested: isUntestedStatus(testCase.status),
          isAutomated: automated.has(testCase.repositoryCaseId),
          isBlocked: isBlockedByDependencies(
            runDependencyState.get(testCase.repositoryCaseId)
          ),
        })
      )
    );
  }, [runTestCases, filteredRunCaseIds, automatedCaseIds, runDependencyState]);

  // A manually recorded result just gave every case in this run a result:
  // offer to complete the run, but only to someone allowed to close runs.
  // The submit helper raises the event once per <100% → 100% transition, so
  // no local dedupe is needed beyond ignoring other runs' events.
  const isRunCompleted = !!testRunData?.isCompleted;
  useEffect(() => {
    if (!canCloseRun || isRunCompleted) return;
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<TestRunAllCasesCompletedDetail>)
        .detail;
      if (detail?.testRunId !== Number(runId)) return;
      setCompletePromptedByResults(true);
      setIsCompleteDialogOpen(true);
    };
    window.addEventListener(TEST_RUN_ALL_CASES_COMPLETED_EVENT, handler);
    return () =>
      window.removeEventListener(TEST_RUN_ALL_CASES_COMPLETED_EVENT, handler);
  }, [canCloseRun, isRunCompleted, runId]);
  const [retryOf, setRetryOf] = useState<TestRunExecutionRow | null>(null);
  // Explicit selects everywhere below: this tree reloads on every live
  // wake-up and is O(results), so no unbounded text column may ride along.
  // `systemOut`/`systemErr`/`content`/`message` (stdout dumps, stack traces)
  // dominated the payload under `include` — the table only ever shows them
  // inside popovers, which now fetch the text per result on open. The
  // id-only queries after this one tell the table which rows get a trigger.
  const { data: jUnitSuites, isLoading: isJUnitLoading } = useClientQueries(
    schema
  ).jUnitTestSuite.useFindMany(
    showAutomatedResults
      ? {
          where: { testRunId: Number(runId) },
          select: {
            id: true,
            name: true,
            tests: true,
            failures: true,
            errors: true,
            skipped: true,
            properties: true,
            results: {
              select: {
                id: true,
                repositoryCaseId: true,
                type: true,
                executedAt: true,
                time: true,
                assertions: true,
                worker: true,
                createdAt: true,
                failureSignatureId: true,
                status: {
                  select: { name: true, color: { select: { value: true } } },
                },
                attachments: {
                  where: { isDeleted: false },
                },
                failureSignature: {
                  select: {
                    id: true,
                    title: true,
                    classification: {
                      select: {
                        id: true,
                        name: true,
                        isDeleted: true,
                        color: { select: { value: true } },
                      },
                    },
                    classificationSource: true,
                    aiConfidence: true,
                    status: true,
                    issues: {
                      select: {
                        issue: {
                          // No `description`/`data` here: they are large
                          // synced-tracker blobs repeated for every result
                          // sharing a signature, and this query reloads on
                          // every live wake-up. IssuesDisplay fetches the
                          // description on demand when its popover opens.
                          select: {
                            id: true,
                            name: true,
                            externalId: true,
                            externalUrl: true,
                            externalKey: true,
                            title: true,
                            externalStatus: true,
                            priority: true,
                            lastSyncedAt: true,
                            issueTypeName: true,
                            issueTypeIconUrl: true,
                            integration: {
                              select: { id: true, provider: true, name: true },
                            },
                          },
                        },
                      },
                    },
                  },
                },
                repositoryCase: {
                  select: {
                    name: true,
                    className: true,
                    source: true,
                    automated: true,
                    isDeleted: true,
                    hasParameters: true,
                    quarantine: { select: { id: true } },
                    linksFrom: {
                      select: {
                        caseBId: true,
                        type: true,
                        isDeleted: true,
                      },
                    },
                    linksTo: {
                      select: {
                        caseAId: true,
                        type: true,
                        isDeleted: true,
                      },
                    },
                  },
                },
              },
            },
          },
          orderBy: { createdAt: "asc" },
        }
      : undefined,
    { enabled: showAutomatedResults }
  );

  // Which results actually have stdout/stderr, as id-only lookups: the table
  // renders a popover trigger for exactly these rows without ever shipping
  // the text itself. Both are JUnitTestResult queries, so the wake-up flush's
  // existing invalidation refreshes them alongside the suite tree.
  const { data: resultIdsWithSystemOut } = useClientQueries(
    schema
  ).jUnitTestResult.useFindMany(
    {
      where: {
        testSuite: { testRunId: Number(runId) },
        AND: [{ systemOut: { not: null } }, { systemOut: { not: "" } }],
      },
      select: { id: true },
    },
    { enabled: showAutomatedResults }
  );
  const { data: resultIdsWithSystemErr } = useClientQueries(
    schema
  ).jUnitTestResult.useFindMany(
    {
      where: {
        testSuite: { testRunId: Number(runId) },
        AND: [{ systemErr: { not: null } }, { systemErr: { not: "" } }],
      },
      select: { id: true },
    },
    { enabled: showAutomatedResults }
  );
  const systemOutResultIds = useMemo(
    () => new Set((resultIdsWithSystemOut ?? []).map((r) => r.id)),
    [resultIdsWithSystemOut]
  );
  const systemErrResultIds = useMemo(
    () => new Set((resultIdsWithSystemErr ?? []).map((r) => r.id)),
    [resultIdsWithSystemErr]
  );

  const _canEdit =
    (session?.user.access === "ADMIN" ||
      session?.user.access === "PROJECTADMIN") &&
    !testRunData?.isCompleted;

  // Set up form with proper typing
  const form = useForm<FormValues>({
    resolver: standardSchemaResolver(FormSchema) as Resolver<FormValues>,
    defaultValues: {
      name: "",
      configId: null,
      milestoneId: null,
      stateId: 0,
      note: null,
      docs: null,
      attachments: [],
      selectedIssues: [],
      configurationGroupId: null,
    },
    mode: "onSubmit",
  });

  // Add data fetching queries
  const { data: workflows } = useClientQueries(schema).workflows.useFindMany({
    where: {
      isDeleted: false,
      isEnabled: true,
      scope: "RUNS",
      projects: {
        some: {
          projectId: Number(projectId),
        },
      },
    },
    include: {
      icon: true,
      color: true,
    },
    orderBy: {
      order: "asc",
    },
  });

  const { data: milestones } = useClientQueries(schema).milestones.useFindMany({
    where: {
      projectId: Number(projectId),
      isDeleted: false,
      isCompleted: false,
    },
    include: {
      milestoneType: {
        include: {
          icon: true,
        },
      },
    },
    orderBy: [{ startedAt: "asc" }, { isStarted: "asc" }],
  });

  // Transform milestones for the select component
  const milestoneOptions = transformMilestones(milestones || []);

  const reachableGatedStates = useMemo(() => {
    if (!workflows || !testRunData) return [];
    const currentStateId = testRunData.stateId;
    // Only gates STRICTLY AFTER the current state — see the matching
    // comment on the test-case detail page.
    const currentStateOrder =
      workflows.find((w) => w.id === currentStateId)?.order ?? -Infinity;
    return workflows
      .filter(
        (w) =>
          w.requiresReview === true &&
          w.id !== currentStateId &&
          w.order > currentStateOrder
      )
      .map((w) => ({
        id: w.id,
        name: w.name,
        icon: { name: (w.icon?.name ?? "circle") as string },
        color: { value: w.color?.value ?? "" },
      }));
  }, [workflows, testRunData]);

  const transitionGate = useTransitionGateStatus(
    "RUN",
    testRunData?.id ?? 0,
    testRunData?.stateId ?? null,
    Number(projectId)
  );
  const watchedStateId = form.watch("stateId");
  const transitionCheck = transitionGate.canTransitionTo(watchedStateId);

  // Memoized so a refetch that leaves the attachments alone hands the form
  // the same array: AttachmentsDisplay drops its pending deletes when the
  // array changes.
  const liveAttachments = useMemo(
    () => liveOnly(testRunData?.attachments),
    [testRunData?.attachments]
  );

  // Update form initialization
  useEffect(() => {
    // A live refresh of the run while it is being edited must not replace
    // what has been typed or picked.
    if (isEditMode && seededFromRef.current) return;
    if (seededFromRef.current === testRunData) return;
    if (testRunData && !isSubmitting) {
      seededFromRef.current = testRunData;
      const initialData = {
        name: testRunData.name,
        configId: testRunData.configId,
        milestoneId: testRunData.milestoneId,
        stateId: testRunData.stateId,
        note: testRunData.note || JSON.stringify(emptyEditorContent),
        docs: testRunData.docs || JSON.stringify(emptyEditorContent),
        attachments: liveAttachments,
        selectedIssues: testRunData.issues.map((issue) => issue.id),
        configurationGroupId: testRunData.configurationGroupId ?? null,
      };
      form.reset(initialData, {
        keepDefaultValues: true,
      });
      setInitialValues(initialData);
      setSelectedTags(testRunData.tags.map((tag) => tag.id));
      setSelectedIssues(testRunData.issues.map((issue) => issue.id));
      setSelectedTestCaseIds(
        testRunData.testCases.map((tc) => tc.repositoryCaseId)
      );
      setIsFormInitialized(true);
    }
  }, [testRunData, liveAttachments, form, isSubmitting, isEditMode]);

  // Handle edit mode changes
  useEffect(() => {
    // Update isEditMode based on URL parameter
    const isEditing = searchParams.get("edit") === "true";
    if (isEditing !== isEditMode) {
      setIsEditMode(isEditing);
    }
  }, [searchParams, isEditMode]);

  // Update loading state when data changes
  // Note: configurations and workflows are not required for initial render (only needed in edit mode)
  useEffect(() => {
    setIsLoading(
      isLoadingPermissions ||
        isLoadingClosedPermissions ||
        isLoadingTagsPermissions ||
        !testRunData ||
        !isFormInitialized
    );
  }, [
    isLoadingPermissions,
    isLoadingClosedPermissions,
    isLoadingTagsPermissions,
    testRunData,
    isFormInitialized,
  ]);

  // Scroll to hash anchor after page loads
  const scrolledHashRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isLoading && typeof window !== "undefined") {
      const hash = window.location.hash;
      // Scroll once per hash so loading-state flips don't yank the viewport back
      if (hash && scrolledHashRef.current !== hash) {
        // Wait a bit for the DOM to be fully rendered
        setTimeout(() => {
          const element = document.querySelector(hash);
          if (element) {
            scrolledHashRef.current = hash;
            element.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        }, 100);
      }
    }
  }, [isLoading]);

  // Add mutation hooks
  const { mutateAsync: updateTestRuns } =
    useClientQueries(schema).testRuns.useUpdate();

  // Add form controls
  const {
    handleSubmit,
    control,
    setValue,
    formState: { errors },
  } = form;

  // Panel controls
  const _toggleCollapseLeft = () => {
    setIsTransitioningLeft(true);
    if (panelLeftRef.current) {
      if (isCollapsedLeft) {
        panelLeftRef.current.expand();
      } else {
        panelLeftRef.current.collapse();
      }
      setIsCollapsedLeft(!isCollapsedLeft);
    }
    setTimeout(() => setIsTransitioningLeft(false), 300);
  };

  const toggleCollapseRight = () => {
    setIsTransitioningRight(true);
    if (panelRightRef.current) {
      if (isCollapsedRight) {
        panelRightRef.current.expand();
      } else {
        panelRightRef.current.collapse();
      }
      setIsCollapsedRight(!isCollapsedRight);
    }
    setTimeout(() => setIsTransitioningRight(false), 300);
  };

  // Sheet controls
  const handleSheetOpenChange = (open: boolean) => {
    if (!open) {
      // If sheet is closing, remove the selection from URL
      replaceUrlParams(clearSelectedRunCase);
    }
    // Opening is handled by URL change triggered from TestCasesSection clicking a row
  };

  // Fix the useEffect for content initialization to handle double-JSON-stringification
  useEffect(() => {
    if (testRunData) {
      // Initialize note content
      const noteData = testRunData.note || JSON.stringify(emptyEditorContent);
      try {
        // First parse - handle potentially double-stringified JSON
        const firstParse =
          typeof noteData === "string" ? JSON.parse(noteData) : noteData;

        // Check if the result is itself a string (double-encoded JSON)
        const parsedData =
          typeof firstParse === "string" ? JSON.parse(firstParse) : firstParse;

        if (parsedData && parsedData.type === "doc") {
          setNoteContent(parsedData);
        } else {
          setNoteContent(emptyEditorContent);
        }
      } catch (e) {
        console.error("Failed to parse note content:", e);
        setNoteContent(emptyEditorContent);
      }

      // Initialize docs content
      const docsData = testRunData.docs || JSON.stringify(emptyEditorContent);
      try {
        // First parse - handle potentially double-stringified JSON
        const firstParse =
          typeof docsData === "string" ? JSON.parse(docsData) : docsData;

        // Check if the result is itself a string (double-encoded JSON)
        const parsedData =
          typeof firstParse === "string" ? JSON.parse(firstParse) : firstParse;

        if (parsedData && parsedData.type === "doc") {
          setDocsContent(parsedData);
        } else {
          setDocsContent(emptyEditorContent);
        }
      } catch (e) {
        console.error("Failed to parse docs content:", e);
        setDocsContent(emptyEditorContent);
      }

      // Mark content as loaded after initialization
      setContentLoaded(true);
    } else {
      // If no testRunData, set default content and mark as loaded
      setNoteContent(emptyEditorContent);
      setDocsContent(emptyEditorContent);
      setContentLoaded(true);
    }
  }, [testRunData]);

  // Update initial tags loading
  useEffect(() => {
    if (testRunData?.tags) {
      setSelectedTags(testRunData.tags.map((tag) => tag.id));
    }
  }, [testRunData?.tags]);

  // Add new function to handle saving test run
  const saveTestRun = async (data: FormValues) => {
    try {
      // Get current test case IDs
      const currentTestCaseIds =
        testRunData?.testCases.map((tc) => tc.repositoryCaseId) || [];

      // Prepare note and docs content to avoid double-stringification
      let noteContent = data.note;
      if (typeof noteContent !== "string") {
        noteContent = JSON.stringify(noteContent);
      }

      let docsContent = data.docs;
      if (typeof docsContent !== "string") {
        docsContent = JSON.stringify(docsContent);
      }

      // Assigning `configurationGroupId` makes the RPC guard re-validate the
      // group and sweep it for auto-dissolve, so only send it when the user
      // actually changed it — an unchanged value can neither break an
      // invariant nor orphan a group.
      const groupChanged =
        (data.configurationGroupId ?? null) !==
        (testRunData?.configurationGroupId ?? null);

      // Everything below is written identically by BOTH update paths (the
      // cases-changed branch and the metadata-only branch). Building it once
      // is what keeps a newly added field — `configurationGroupId` being the
      // reason this exists — from silently no-opping on whichever branch a
      // future edit forgets.
      const sharedUpdateData = {
        name: data.name,
        configId: data.configId || null,
        milestoneId: data.milestoneId || null,
        stateId: data.stateId,
        note: noteContent,
        docs: docsContent,
        ...(groupChanged
          ? configurationGroupUpdateData(data.configurationGroupId)
          : {}),
        // A lone `set`: ZenStack applies `connect` before `set`, so
        // `set: []` beside a `connect` clears the relation.
        attachments: {
          set: setKeepingDeleted(data.attachments, testRunData?.attachments),
        },
        tags: {
          set: selectedTags.map((tagId) => ({ id: tagId })),
        },
        // Left out without Add/Edit on Issues: the list is read-only then,
        // and replacing it would be refused.
        ...(canEditIssues
          ? {
              issues: {
                set: selectedIssues.map((issueId) => ({ id: issueId })),
              },
            }
          : {}),
      };

      // Check if test cases have changed. A composition-locked run's case set is
      // frozen — never treat cases as changed (the UI disables selection; this
      // also keeps a stray diff from hitting the DB guard trigger).
      const selectedCaseIdSet = new Set<number>(selectedTestCaseIds);
      const currentCaseIdSet = new Set<number>(currentTestCaseIds);
      const removedCaseIds = currentTestCaseIds.filter(
        (id: number) => !selectedCaseIdSet.has(id)
      );
      const addedCaseIds = selectedTestCaseIds.filter(
        (id: number) => !currentCaseIdSet.has(id)
      );
      const hasTestCasesChanged =
        !compositionLocked &&
        (removedCaseIds.length > 0 || addedCaseIds.length > 0);

      // Handle test case changes
      if (hasTestCasesChanged) {
        if (removedCaseIds.length > 0) {
          // Results first: a result past its edit window cannot be deleted,
          // nor can any result by a role without Delete for Test Run Results,
          // and when one is among them nothing else may have changed yet.
          await softDeleteTestRunResults({
            where: {
              isDeleted: false,
              testRunCase: {
                testRunId: Number(runId),
                repositoryCaseId: { in: removedCaseIds },
              },
            },
            data: { isDeleted: true },
          });

          await softDeleteTestRunStepResults({
            where: {
              isDeleted: false,
              testRunResult: {
                testRunCase: {
                  testRunId: Number(runId),
                  repositoryCaseId: { in: removedCaseIds },
                },
              },
            },
            data: { isDeleted: true },
          });

          await softDeleteTestRunCaseIterations({
            where: {
              testRunCase: {
                testRunId: Number(runId),
                repositoryCaseId: { in: removedCaseIds },
              },
            },
            data: { isDeleted: true },
          });
        }

        await updateTestRuns({
          where: {
            id: Number(runId),
          },
          data: {
            ...sharedUpdateData,
            ...(removedCaseIds.length > 0
              ? {
                  testCases: {
                    updateMany: {
                      where: {
                        testRunId: Number(runId),
                        repositoryCaseId: { in: removedCaseIds },
                      },
                      data: { isDeleted: true },
                    },
                  },
                }
              : {}),
          },
        });

        // Added cases go in through the bulk route: a nested write per case
        // inside the run update took minutes for a few thousand cases.
        if (addedCaseIds.length > 0) {
          await addCasesToRun(Number(runId), addedCaseIds);
          // The route is a plain request, so nothing invalidates on its own.
          notifyRepositoryCasesChanged();
          void queryClient.invalidateQueries({
            queryKey: ["zenstack", "TestRunCases"],
          });
          void queryClient.invalidateQueries({
            queryKey: ["testRunSummary", Number(runId)],
          });
        }

        await updateTestRunForecast(Number(runId));

        // Data-driven cases added here need their iterations, as on a new
        // run. The route skips cases that already have them.
        await generateRunIterations({
          id: Number(runId),
          name: testRunData?.name ?? "",
        });
      } else {
        // No test case changes, just update the basic info
        await updateTestRuns({
          where: {
            id: Number(runId),
          },
          data: sharedUpdateData,
        });
      }

      // A join against a peer that had no group of its own mints one uuid for
      // both records; this run was just stamped above, the peer is stamped
      // here. Rolls this run back if the peer write fails, and no-ops when
      // this save didn't move the run — see the helper.
      await applyConfigurationGroupPeerStamp({
        update: (args) => updateTestRuns(args),
        recordId: Number(runId),
        groupId: data.configurationGroupId,
        stampTargetId: configGroupStampTargetId,
        previousGroupId: testRunData?.configurationGroupId ?? null,
      });
      setConfigGroupStampTargetId(null);

      // Apply pending attachment edits
      const editPromises = pendingAttachmentChanges.edits.map(async (edit) => {
        await updateAttachments({
          where: { id: edit.id },
          data: {
            name: edit.name,
            note: edit.note,
          },
        });
      });

      // Apply pending attachment deletes (soft delete)
      const deletePromises = pendingAttachmentChanges.deletes.map(
        async (attachmentId) => {
          await updateAttachments({
            where: { id: attachmentId },
            data: { isDeleted: true },
          });
        }
      );

      // Wait for all pending changes to be applied
      await Promise.all([...editPromises, ...deletePromises]);

      // Handle new attachments (files OR external links)
      if (selectedFiles.length > 0 || selectedLinks.length > 0) {
        const _attachmentUrls = await uploadFiles(Number(runId));
      }

      // Reset pending changes
      setPendingAttachmentChanges({ edits: [], deletes: [] });
      setSelectedFiles([]);
      setSelectedLinks([]);

      await refetchTestRun();
      replaceUrlParams((params) => params.delete("edit"));
    } catch (err: any) {
      console.error("Save error:", err);
      form.setError("root", {
        type: "custom",
        message: `An error occurred: ${err.message}`,
      });
      throw err; // Re-throw to be caught by onSubmit
    }
  };

  // Configuration-group link/unlink. The control is offered in edit mode only,
  // so the change is staged here and written by `saveTestRun`, which sets the
  // field on both of its update paths.
  const handleConfigurationGroupChange = (
    change: ConfigurationGroupLinkChange
  ) => {
    setValue("configurationGroupId", change.groupId, { shouldDirty: true });
    setConfigGroupStampTargetId(change.stampTargetId);
  };

  // Update onSubmit function
  const onSubmit = async (data: FormValues) => {
    setIsSubmitting(true);
    try {
      // Get current test case IDs
      const currentTestCaseIds =
        testRunData?.testCases.map((tc) => tc.repositoryCaseId) || [];

      // Check if test cases have changed. A composition-locked run's case set is
      // frozen — never treat cases as changed (the UI disables selection; this
      // also keeps a stray diff from hitting the DB guard trigger).
      const selectedCaseIdSet = new Set<number>(selectedTestCaseIds);
      const currentCaseIdSet = new Set<number>(currentTestCaseIds);
      const removedTestCaseIds = currentTestCaseIds.filter(
        (id: number) => !selectedCaseIdSet.has(id)
      );
      const hasTestCasesChanged =
        !compositionLocked &&
        (removedTestCaseIds.length > 0 ||
          selectedTestCaseIds.some((id: number) => !currentCaseIdSet.has(id)));

      if (!hasTestCasesChanged) {
        // No changes to test cases, just save the test run
        await saveTestRun(data);
        setIsSubmitting(false); // Reset isSubmitting state after successful save
        return;
      }

      if (removedTestCaseIds.length > 0) {
        // We're removing test cases, show confirmation dialog
        setPendingFormData(data);
        setIsRemoveCasesDialogOpen(true);
        return;
      }

      // We're only adding test cases, proceed with save
      await saveTestRun(data);
      setIsSubmitting(false); // Reset isSubmitting state after successful save
    } catch (err: any) {
      console.error("Submit error:", err);
      form.setError("root", {
        type: "custom",
        message: `An error occurred: ${err.message}`,
      });
      setIsSubmitting(false); // Reset isSubmitting state on error
    }
  };

  // Add handler for remove cases confirmation
  const handleRemoveCasesConfirm = async () => {
    if (pendingFormData) {
      try {
        await saveTestRun(pendingFormData);
        setPendingFormData(null);
        setIsRemoveCasesDialogOpen(false);
      } catch (err) {
        const editWindowExpired = hasModelApiErrorCode(
          err,
          "EDIT_WINDOW_EXPIRED"
        );
        const resultDeleteDenied =
          !canDeleteResults && isModelApiPolicyRejection(err);
        if (!editWindowExpired && !resultDeleteDenied) throw err;
        toast.error(tCommon("errors.error"), {
          description: t(
            editWindowExpired
              ? "runs.removeCasesDialog.editWindowExpired"
              : "runs.removeCasesDialog.resultDeleteDenied"
          ),
        });
        setPendingFormData(null);
        setIsRemoveCasesDialogOpen(false);
      } finally {
        setIsSubmitting(false); // Reset isSubmitting state after operation completes
      }
    }
  };

  // Add handler for remove cases cancel
  const handleRemoveCasesCancel = () => {
    setPendingFormData(null);
    setIsRemoveCasesDialogOpen(false);
    setIsSubmitting(false); // Reset isSubmitting state when canceling
  };

  // Handle cancel
  const handleCancel = () => {
    // Reset pending attachment changes
    setPendingAttachmentChanges({ edits: [], deletes: [] });
    setSelectedFiles([]);
    setSelectedLinks([]);
    // Drop a staged group link. Unlike the other fields, this one is read back
    // out of the form to render the membership list, so leaving it staged
    // would show an abandoned link as though it were saved.
    setValue("configurationGroupId", testRunData?.configurationGroupId ?? null);
    setConfigGroupStampTargetId(null);
    // Exit edit mode
    replaceUrlParams((params) => {
      clearSelectedRunCase(params); // Also close sheet on cancel
      params.delete("edit");
    });
  };

  // Handle edit mode toggle
  const handleEditClick = () => {
    // Enter edit mode and remove selectedCase parameter
    replaceUrlParams((params) => {
      params.set("edit", "true");
      clearSelectedRunCase(params);
    });
  };

  const handleSelect = (attachments: Attachments[], index: number) => {
    setSelectedAttachments(attachments);
    setSelectedAttachmentIndex(index);
  };

  const handleClose = () => {
    setSelectedAttachmentIndex(null);
    setSelectedAttachments([]);
  };

  const handleFileSelect = (files: File[]) => {
    setSelectedFiles(files);
  };

  // A completed run has no edit mode to save from, so evidence added to it
  // is saved straight away: files and links attached, issues linked. Nothing
  // already on the run is changed or removed.
  const handleAttachEvidence = async (): Promise<boolean> => {
    if (selectedFiles.length === 0 && selectedLinks.length === 0) return false;
    try {
      await uploadFiles(Number(runId));
      setSelectedFiles([]);
      setSelectedLinks([]);
      await refetchTestRun();
      toast.success(t("runs.completedEvidence.attached"));
      return true;
    } catch (error: any) {
      toast.error(tCommon("errors.error"), {
        description: error?.message || tCommon("errors.error"),
      });
      return false;
    }
  };

  const handleLinkIssues = async (issueIds: number[]) => {
    if (issueIds.length === 0) return;
    try {
      await updateTestRuns({
        where: { id: Number(runId) },
        data: { issues: { connect: issueIds.map((id) => ({ id })) } },
      });
      await refetchTestRun();
    } catch (error: any) {
      toast.error(tCommon("errors.error"), {
        description: error?.message || tCommon("errors.error"),
      });
    }
  };

  const uploadFiles = async (testRunId: number) => {
    const prependString = session!.user.id;
    const sanitizedFolder = projectId?.toString() || "";

    const attachmentsPromises = selectedFiles.map(async (file) => {
      const fileUrl = await fetchSignedUrl(
        file,
        `/api/get-attachment-url/`,
        `${sanitizedFolder}/${prependString}`
      );

      const attachment = await createAttachments({
        data: {
          testRuns: {
            connect: { id: testRunId },
          },
          url: fileUrl,
          name: file.name,
          note: "",
          mimeType: file.type,
          size: BigInt(file.size),
          createdBy: {
            connect: { id: session!.user.id },
          },
        },
      });

      return {
        id: attachment?.id,
        url: fileUrl,
        name: file.name,
        note: "",
        mimeType: file.type,
        size: attachment?.size.toString(),
        createdBy: session!.user.name,
        createdAt: new Date().toISOString(),
        isDeleted: false,
        createdById: session!.user.id,
      };
    });

    const linkPromises = selectedLinks.map(async (link) => {
      const attachment = await createAttachments({
        data: {
          testRuns: {
            connect: { id: testRunId },
          },
          url: link.url,
          name: link.name,
          note: link.note ?? "",
          mimeType: link.mimeType,
          size: BigInt(link.size),
          createdBy: {
            connect: { id: session!.user.id },
          },
        },
      });

      return {
        id: attachment?.id,
        url: link.url,
        name: link.name,
        note: link.note ?? "",
        mimeType: link.mimeType,
        size: attachment?.size.toString(),
        createdBy: session!.user.name,
        createdAt: new Date().toISOString(),
        isDeleted: false,
        createdById: session!.user.id,
      };
    });

    const attachments = await Promise.all([
      ...attachmentsPromises,
      ...linkPromises,
    ]);
    return attachments;
  };

  // Add this function to handle test case changes
  const handleTestCasesChange = (testCaseIds: number[]) => {
    setSelectedTestCaseIds(testCaseIds);
  };

  // Only used below to clear `isTransitioning` once the case a "Next" click
  // navigated to has actually loaded. Shares its (caseId, testRunId) query
  // key with TestRunCaseDetails' own fetch of the same case, so React Query
  // dedupes them into one request instead of two independent ACL-heavy
  // queries. See lib/services/testRunCaseDetail.ts.
  const { data: testcase, isLoading: isTestcaseLoading } = useTestRunCaseDetail(
    isJUnitRun ? null : selectedTestCaseId,
    sheetRun?.id ?? sheetRunId
  );

  useEffect(() => {
    if (!isTestcaseLoading && testcase) {
      setIsTransitioning(false);
    }
  }, [isTestcaseLoading, testcase]);

  // An automated run has no per-case result panel to open: its rows are JUnit
  // attempts, not test run cases. A `selectedCase` deep link into one only
  // highlights and scrolls to the row in the results table.
  const sheetOpen = !!selectedTestCaseId && !isJUnitRun;

  // Calculate effectiveCanDelete *after* loading checks and testRunData is available
  const effectiveCanDelete = testRunData?.isCompleted
    ? (closedTestRunPermissions?.canDelete ?? false)
    : canDeleteRun;

  // All JUnit-related hooks must be at the top level, before any early return
  const [junitSortConfig, setJunitSortConfig] = useState<
    { column: string; direction: "asc" | "desc" } | undefined
  >({ column: "executedAt", direction: "desc" });
  // Facet filters for the JUnit results table; the metrics card's Flaky and
  // Retries tiles (right panel) preset them, so the state lives here.
  const [junitFacets, setJunitFacets] =
    useState<JunitFacetFilters>(EMPTY_JUNIT_FACETS);
  const toggleSignatureFacet = useCallback((signatureId: number) => {
    setJunitFacets((prev) => ({
      ...prev,
      signatureIds: prev.signatureIds.includes(signatureId)
        ? prev.signatureIds.filter((id) => id !== signatureId)
        : [...prev.signatureIds, signatureId],
    }));
  }, []);
  const handleFlakyTileClick = useCallback(
    () => setJunitFacets((prev) => ({ ...prev, flakyOnly: true })),
    []
  );
  const handleRetriesTileClick = useCallback(
    () => setJunitFacets((prev) => ({ ...prev, retriedOnly: true })),
    []
  );
  const handleQuarantinedTileClick = useCallback(
    () => setJunitFacets((prev) => ({ ...prev, quarantinedOnly: true })),
    []
  );
  const junitTestCases = useMemo(() => {
    if (!jUnitSuites) return [];
    const mapped = jUnitSuites.flatMap((suite) =>
      (suite.results || []).map((result) => ({
        id: result.repositoryCaseId,
        resultId: result.id,
        name: result.repositoryCase?.name || String(result.repositoryCaseId),
        className:
          result.repositoryCase?.className || String(result.repositoryCaseId),
        source: result.repositoryCase?.source,
        automated: result.repositoryCase?.automated || false,
        hasParameters: result.repositoryCase?.hasParameters || false,
        suiteName: suite.name,
        suiteTests: suite.tests,
        suiteFailures: suite.failures,
        suiteErrors: suite.errors,
        suiteSkipped: suite.skipped,
        executedAt: result.executedAt || undefined,
        resultType: result.type || "PASSED",
        resultStatus: result.status?.name || result.type || "PASSED",
        resultColor:
          result.status?.color?.value ||
          (result.type === "FAILURE" || result.type === "ERROR"
            ? "rgb(239, 68, 68)"
            : result.type === "SKIPPED"
              ? "rgb(161, 161, 170)"
              : "rgb(34, 197, 94)"),
        time: result.time,
        assertions: result.assertions,
        worker: result.worker,
        // Presence flags only — the popover cells fetch the text on open.
        hasSystemOut: systemOutResultIds.has(result.id),
        hasSystemErr: systemErrResultIds.has(result.id),
        createdAt: result.createdAt || testRunData?.createdAt,
        createdById: testRunData?.createdBy?.id,
        linksFrom: result.repositoryCase?.linksFrom || [],
        linksTo: result.repositoryCase?.linksTo || [],
        isDeleted: result.repositoryCase?.isDeleted || false,
        attachments: result.attachments || [],
        failureSignatureId: result.failureSignatureId ?? null,
        failureSignature: result.failureSignature ?? null,
        quarantined: !!result.repositoryCase?.quarantine,
      }))
    );
    // Mark every attempt row of a fail-then-pass case so the table can badge
    // it (within-run flakiness), and every retried case's rows so the facet
    // filter can find them.
    const { flakyCaseIds, retriedCaseIds } = computeRetryMetrics(mapped);
    if (retriedCaseIds.size === 0) return mapped;
    return mapped.map((testCase) =>
      retriedCaseIds.has(testCase.id)
        ? {
            ...testCase,
            isFlaky: flakyCaseIds.has(testCase.id),
            isRetried: true,
          }
        : testCase
    );
  }, [
    jUnitSuites,
    systemOutResultIds,
    systemErrResultIds,
    testRunData?.createdBy?.id,
    testRunData?.createdAt,
  ]);
  const [junitTestCasesState, setJunitTestCasesState] = useState<any[]>([]);
  useEffect(() => {
    setJunitTestCasesState(junitTestCases);
  }, [junitTestCases]);
  const sortedJunitTestCases = useMemo(() => {
    if (!junitSortConfig) return junitTestCasesState;
    const { column, direction } = junitSortConfig;
    return [...junitTestCasesState].sort((a, b) => {
      const aValue = a[column];
      const bValue = b[column];
      if (aValue == null && bValue == null) return 0;
      if (aValue == null) return 1;
      if (bValue == null) return -1;
      if (typeof aValue === "number" && typeof bValue === "number") {
        return direction === "asc" ? aValue - bValue : bValue - aValue;
      }
      return direction === "asc"
        ? String(aValue).localeCompare(String(bValue))
        : String(bValue).localeCompare(String(aValue));
    });
  }, [junitTestCasesState, junitSortConfig]);
  const handleJunitSortChange = (column: string) => {
    setJunitSortConfig((prev) => {
      if (prev?.column === column) {
        if (prev.direction === "asc") {
          return { column, direction: "desc" };
        } else {
          return undefined; // Remove sort
        }
      } else {
        return { column, direction: "asc" };
      }
    });
  };

  // Explicit-direction sort from the header column menu; `null` (Remove sort)
  // restores the default order.
  const handleJunitSortColumn = (
    column: string,
    direction: "asc" | "desc" | null
  ) => {
    if (direction === null) {
      // The JUnit sorter returns the raw API order for a falsy config, so
      // "Remove sort" must restore the table's actual default instead.
      setJunitSortConfig({ column: "executedAt", direction: "desc" });
    } else {
      setJunitSortConfig({ column, direction });
    }
  };

  // --- REGULAR TEST RUN TABLE STATE ---
  // Fetch status distribution from view-options API for accurate counts across selected configurations
  const effectiveRunIdsForResults = useMemo(() => {
    if (selectedConfigurations.length > 1) {
      return selectedConfigurations.map((c) => c.id);
    }
    if (selectedConfigurations.length === 1) {
      return [selectedConfigurations[0].id];
    }
    return [Number(runId)];
  }, [selectedConfigurations, runId]);

  // Fetch view options to get accurate status counts for the donut chart
  const { data: viewOptionsData } = useQuery({
    queryKey: [
      "viewOptions",
      "donutChart",
      numericProjectId,
      ...effectiveRunIdsForResults,
    ],
    queryFn: async () => {
      const response = await apiFetch("/api/repository-cases/view-options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: numericProjectId,
          isRunMode: true,
          runIds: effectiveRunIdsForResults,
        }),
      });
      if (!response.ok) {
        throw new Error("Failed to fetch view options");
      }
      return response.json();
    },
    enabled: selectedConfigurations.length > 0 && isValidProjectId,
    staleTime: 30000,
  });

  // Build donut chart data from view options testRunOptions.statuses
  const donutChartData = useMemo(() => {
    const statuses = viewOptionsData?.testRunOptions?.statuses;
    if (!statuses || !Array.isArray(statuses)) return [];

    // Filter out statuses with 0 count
    return statuses
      .filter((status: any) => status.count > 0)
      .map((status: any) => ({
        id: status.id,
        name: status.name,
        color: status.color?.value || "#888888",
        value: status.count,
      }));
  }, [viewOptionsData]);

  // Callback for DuplicateTestRunDialog to pass data and proceed to AddTestRunModal
  const handlePrepareCloneDataAndProceed = useCallback(
    (props: AddTestRunModalInitProps) => {
      setAddRunModalInitPropsForDuplicate(props);
      setIsAddRunModalOpenForDuplicate(true);
      setIsDuplicateDialogOpen(false); // Close the duplicate options dialog
    },
    [] // Empty dependency array as it only uses setters
  );

  // Now, after all hooks, you can have your early returns:
  if (isUnderAnotherProject) return <Loading />;
  // The delete flow navigates by itself.
  if (!isDeletingTestRun) {
    // An answer cached by an earlier visit counts only once this visit has
    // nothing newer on the way.
    const isAnswerCurrent = isTestRunFetchedAfterMount || !isTestRunFetching;
    if (testRunData?.isDeleted && !isAnswerCurrent) return <Loading />;
    if (
      !isValidProjectId ||
      !isValidRunId ||
      (isTestRunLoaded && !testRunData && isAnswerCurrent) ||
      testRunData?.isDeleted
    ) {
      return (
        <div className="p-4 text-center text-muted-foreground">
          {t("runs.notFound")}
        </div>
      );
    }
    if (isTestRunError && !testRunData && isAnswerCurrent) {
      return (
        <div className="p-4 text-center text-muted-foreground">
          {tCommon("errors.fetchFailed")}
        </div>
      );
    }
  }

  if (
    isLoading ||
    isLoadingPermissions ||
    isLoadingClosedPermissions ||
    isLoadingTagsPermissions ||
    !isFormInitialized
  )
    return <Loading />;

  // While the run is being deleted its data can be gone before the delete flow navigates.
  if (!testRunData) {
    return <Loading />;
  }

  // Description (note) + Documentation (docs) editors — rendered for BOTH
  // manual and automated runs (automated runs receive docs content from the
  // reporters' run-level metadata, so they must display and stay editable).
  const narrativeFields = (
    <>
      {isEditMode || (contentLoaded && !isTiptapEmpty(noteContent)) ? (
        <FormField
          control={form.control}
          name="note"
          render={({ field: _field }) => (
            <FormItem>
              <FormLabel>{t("common.fields.description")}</FormLabel>
              <FormControl>
                {contentLoaded ? (
                  <div className="min-h-[50px]">
                    <TipTapEditor
                      key={`editing-note-${isEditMode}`}
                      content={noteContent}
                      onUpdate={(newContent) => {
                        if (isEditMode) {
                          setNoteContent(newContent);
                          setValue("note", newContent, {
                            shouldValidate: true,
                          });
                        }
                      }}
                      readOnly={!isEditMode || !canAddEditRun}
                      className="h-auto"
                      placeholder={t("common.fields.description_placeholder")}
                      projectId={safeProjectId}
                    />
                  </div>
                ) : (
                  <div className="flex h-[150px] items-center justify-center rounded-md bg-muted">
                    <Loading />
                  </div>
                )}
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      ) : null}
      {/* Documentation */}
      {isEditMode || (contentLoaded && !isTiptapEmpty(docsContent)) ? (
        <FormField
          control={form.control}
          name="docs"
          render={({ field: _field }) => (
            <FormItem>
              <FormLabel>{t("common.fields.documentation")}</FormLabel>
              <FormControl>
                {contentLoaded ? (
                  <div className="min-h-[50px]">
                    <TipTapEditor
                      key={`editing-docs-${isEditMode}`}
                      content={docsContent}
                      onUpdate={(newContent) => {
                        if (isEditMode) {
                          setDocsContent(newContent);
                          setValue("docs", newContent, {
                            shouldValidate: true,
                          });
                        }
                      }}
                      readOnly={!isEditMode || !canAddEditRun}
                      className="h-auto"
                      placeholder={t("common.placeholders.docs")}
                      projectId={safeProjectId}
                    />
                  </div>
                ) : (
                  <div className="flex h-[250px] items-center justify-center rounded-md bg-muted">
                    <Loading />
                  </div>
                )}
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      ) : null}
      {/* Add separator after notes/docs if they exist */}
      {!isEditMode &&
        contentLoaded &&
        (!isTiptapEmpty(noteContent) || !isTiptapEmpty(docsContent)) && (
          <Separator className="my-4" />
        )}
    </>
  );

  return (
    <Card
      className={`transition-colors group-hover:bg-accent/50 ${testRunData?.isCompleted ? "border-muted-foreground bg-muted-foreground/20" : ""}`}
    >
      {isSubmitting && <LoadingSpinnerAlert />}
      {isFormLoading && <LoadingSpinnerAlert />}
      <FormProvider {...form}>
        <form
          key={`test-run-form-${isEditMode ? "edit" : "view"}-${testRunData?.id}`}
          onSubmit={(e) => {
            e.preventDefault();
            if (!isEditMode) return;
            void handleSubmit(onSubmit)(e);
          }}
        >
          {!isJUnitRun && (
            <div className="px-6 pt-6">
              <ReviewStatusBanner
                entityType="RUN"
                entityId={testRunData.id}
                projectId={Number(projectId)}
                entityName={testRunData.name || ""}
                reachableGatedStates={reachableGatedStates}
                currentStateId={testRunData.stateId}
              />
            </div>
          )}
          <CardHeader>
            <div
              ref={headerRef}
              className="flex items-center justify-between gap-2"
            >
              {!isEditMode && (
                <div className="me-2">
                  <Button
                    asChild
                    variant="outline"
                    size="icon"
                    aria-label={t("common.actions.back")}
                  >
                    <Link href={`/projects/runs/${projectId}`}>
                      <ArrowLeft className="h-4 w-4" />
                    </Link>
                  </Button>
                </div>
              )}
              <CardTitle className="me-4 flex-1 pe-4 text-xl md:text-2xl">
                {isEditMode ? (
                  <FormField
                    control={form.control}
                    name="name"
                    render={({ field }) => (
                      <FormItem>
                        <FormControl>
                          <Textarea
                            {...field}
                            className="me-4 text-xl md:text-2xl"
                            readOnly={!canAddEditRun}
                          />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                ) : (
                  <span className="flex items-center gap-2">
                    <PlayCircle className="h-6 w-6 shrink-0" />
                    {testRunData?.name}
                    {compositionLocked && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="shrink-0">
                            <Lock className="h-5 w-5 text-muted-foreground" />
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>
                          {t("runs.composition.locked")}
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </span>
                )}
              </CardTitle>
              <div className="flex flex-col items-end gap-1">
                {!isEditMode && testRunData && (
                  <RecordId
                    type="TEST_RUN"
                    id={testRunData.id}
                    projectId={numericProjectId}
                    className="shrink-0 whitespace-nowrap"
                  />
                )}
                <ActionBar
                  compact={headerCompact}
                  className="flex-wrap items-end gap-2"
                >
                  {testRunData?.isCompleted ? (
                    <div className="flex flex-col items-end gap-1">
                      {/* Row 1: completed badge — the "on <date>" part
                          collapses to just the check + "Completed" when the
                          header is narrow. */}
                      <Badge
                        variant="secondary"
                        className="flex items-center gap-1 p-2 px-4 text-xs whitespace-nowrap"
                      >
                        <CircleCheckBig className="h-4 w-4 shrink-0" />
                        <span>{t("common.fields.completed")}</span>
                        {!headerCompact && (
                          <span>
                            {t("common.on")}{" "}
                            <DateFormatter
                              date={testRunData?.completedAt}
                              formatString={
                                session?.user.preferences?.dateFormat
                              }
                              timezone={session?.user.preferences?.timezone}
                            />
                          </span>
                        )}
                      </Badge>
                      {/* Row 2: activity log + action buttons for COMPLETED runs */}
                      <div className="flex items-center gap-1">
                        {testRunData && (
                          <RunAuditLogSheet
                            runId={testRunData.id}
                            hideTrigger
                            open={auditOpen}
                            onOpenChange={setAuditOpen}
                          />
                        )}
                        {runExecutions.length > 0 && (
                          <AutomationExecutionsSheet
                            open={executionsSheetOpen}
                            onOpenChange={setExecutionsSheetOpen}
                            executions={runExecutions}
                          />
                        )}
                        <ActionOverflow
                          compact={headerCompact}
                          menuLabel={t("common.actions.actionsLabel")}
                          actions={[
                            {
                              key: "activity",
                              icon: History,
                              label: t("common.fields.activityLog"),
                              onClick: () => setAuditOpen(true),
                            },
                            {
                              key: "executions",
                              icon: Bot,
                              label: t("automation.execute.historyTitle"),
                              onClick: () => setExecutionsSheetOpen(true),
                              hidden: runExecutions.length === 0,
                              testId: "run-execution-history",
                            },
                            {
                              key: "duplicate",
                              icon: CopyPlus,
                              label: t("common.actions.duplicate"),
                              onClick: () => setIsDuplicateDialogOpen(true),
                              hidden: !(
                                canAddEditRun &&
                                !isAutomatedTestRunType(
                                  testRunData?.testRunType
                                )
                              ),
                            },
                            {
                              key: "export",
                              icon: FileDown,
                              label: isExportingPdf
                                ? t("common.actions.exportingPdf")
                                : t("common.actions.exportPdf"),
                              onClick: handleExportPdf,
                              disabled: isExportingPdf,
                              busy: isExportingPdf,
                            },
                            {
                              key: "delete",
                              icon: Trash,
                              label: t("common.actions.delete"),
                              onClick: () => setIsDeleteDialogOpen(true),
                              destructive: true,
                              hidden: !effectiveCanDelete,
                            },
                          ]}
                        />
                      </div>
                    </div>
                  ) : (
                    // Buttons for NON-COMPLETED runs
                    <>
                      {!isEditMode ? (
                        // View Mode Buttons for NON-COMPLETED runs
                        <div className="flex flex-col items-end gap-1">
                          {/* Row 1: activity log + primary run actions */}
                          <div className="flex items-center gap-1">
                            {testRunData && (
                              <RunAuditLogSheet
                                runId={testRunData.id}
                                hideTrigger
                                open={auditOpen}
                                onOpenChange={setAuditOpen}
                              />
                            )}
                            {!isJUnitRun && (
                              <RequestReviewButton
                                entityType="RUN"
                                entityId={testRunData.id}
                                projectId={Number(projectId)}
                                currentStateId={testRunData.stateId}
                                reachableGatedStates={reachableGatedStates}
                              />
                            )}
                            <ActionOverflow
                              compact={headerCompact}
                              menuLabel={t("common.actions.actionsLabel")}
                              actions={[
                                {
                                  key: "activity",
                                  icon: History,
                                  label: t("common.fields.activityLog"),
                                  onClick: () => setAuditOpen(true),
                                },
                                {
                                  key: "edit",
                                  icon: SquarePen,
                                  label: t("common.actions.edit"),
                                  onClick: handleEditClick,
                                  hidden: !(
                                    canAddEditRun && !isMultiConfigSelected
                                  ),
                                },
                                {
                                  key: "duplicate",
                                  icon: CopyPlus,
                                  label: t("common.actions.duplicate"),
                                  onClick: () => setIsDuplicateDialogOpen(true),
                                  hidden: !(
                                    canAddEditRun &&
                                    !isAutomatedTestRunType(
                                      testRunData?.testRunType
                                    )
                                  ),
                                },
                                {
                                  key: "export",
                                  icon: FileDown,
                                  label: isExportingPdf
                                    ? t("common.actions.exportingPdf")
                                    : t("common.actions.exportPdf"),
                                  onClick: handleExportPdf,
                                  disabled: isExportingPdf,
                                  busy: isExportingPdf,
                                },
                                {
                                  key: "complete",
                                  icon: CircleCheckBig,
                                  label: t("common.actions.complete"),
                                  onClick: () => setIsCompleteDialogOpen(true),
                                  hidden: !canCloseRun,
                                },
                                {
                                  key: "assign",
                                  icon: UsersRound,
                                  label: t("common.actions.assign"),
                                  onClick: () =>
                                    setIsDistributeDialogOpen(true),
                                  testId: "run-distribute-assignments",
                                  hidden: !(
                                    canAddEditRun &&
                                    !isAutomatedTestRunType(
                                      testRunData?.testRunType
                                    )
                                  ),
                                },
                              ]}
                            />
                          </div>
                          {/* Row 2: composition lock/unlock */}
                          <div className="flex items-center gap-1">
                            {!isJUnitRun && runExecutions.length > 0 && (
                              <AutomationExecutionChip
                                runId={Number(runId)}
                                executions={runExecutions}
                                canAddEdit={canExecuteAutomation}
                                isCompleted={Boolean(testRunData.isCompleted)}
                                onChanged={() => {
                                  refetchExecutions();
                                  refetchTestRun();
                                }}
                                onRetry={(execution) => {
                                  setRetryOf(execution);
                                  setExecuteDialogOpen(true);
                                }}
                              />
                            )}
                            {/* Execution-start composition lock (BOR-1) —
                                single toggle. Locking needs run-edit rights;
                                unlocking is gated to creator/admin, so the
                                switch is disabled (but still shown, for
                                context) when a locked run can't be unlocked. */}
                            {!isJUnitRun &&
                              (compositionLocked ||
                                (canAddEditRun && !isMultiConfigSelected)) && (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <div className="flex h-9 items-center gap-2 rounded-md border bg-secondary px-3 text-secondary-foreground">
                                      <Switch
                                        id="composition-lock-switch"
                                        checked={compositionLocked}
                                        onCheckedChange={(v) =>
                                          setCompositionLock(v)
                                        }
                                        disabled={
                                          isTogglingCompositionLock ||
                                          (compositionLocked
                                            ? !canUnlockComposition
                                            : !canAddEditRun ||
                                              isMultiConfigSelected)
                                        }
                                        aria-label={
                                          compositionLocked
                                            ? t("runs.composition.lock")
                                            : t("runs.composition.unlocked")
                                        }
                                        // The chip is bg-secondary; the switch's
                                        // default track colors (bg-input off,
                                        // bg-primary on) don't reliably contrast
                                        // with it across themes. Deriving both the
                                        // border and the unchecked track from
                                        // secondary-foreground — which contrasts
                                        // the chip by definition — keeps the
                                        // switch legible on/off in every theme.
                                        className="border-secondary-foreground data-[state=unchecked]:bg-secondary-foreground/50"
                                      />
                                      <label
                                        htmlFor="composition-lock-switch"
                                        className="flex cursor-pointer items-center gap-2 peer-disabled:cursor-not-allowed peer-disabled:opacity-50"
                                      >
                                        {isTogglingCompositionLock ? (
                                          <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                                        ) : compositionLocked ? (
                                          <Lock className="h-4 w-4 shrink-0" />
                                        ) : (
                                          <LockOpen className="h-4 w-4 shrink-0" />
                                        )}
                                        {!headerCompact && (
                                          <span className="text-sm whitespace-nowrap">
                                            {compositionLocked
                                              ? t("runs.composition.lock")
                                              : t("runs.composition.unlocked")}
                                          </span>
                                        )}
                                      </label>
                                    </div>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    {compositionLocked
                                      ? testRunData.compositionLockedBy?.name?.trim()
                                        ? t("runs.composition.lockedBy", {
                                            name: testRunData.compositionLockedBy.name.trim(),
                                          })
                                        : t(
                                            "runs.composition.lockedAutomatically"
                                          )
                                      : t("runs.composition.lockHint")}
                                  </TooltipContent>
                                </Tooltip>
                              )}
                          </div>
                        </div>
                      ) : (
                        // Edit Mode Buttons for NON-COMPLETED runs
                        <div className="flex flex-col gap-2">
                          <div className="flex gap-2">
                            {(() => {
                              const gateBlocked =
                                !isJUnitRun &&
                                !transitionCheck.allowed &&
                                transitionCheck.blockingGate;
                              const formHasErrors =
                                Object.keys(errors).length > 0;
                              const saveBlocked = gateBlocked || formHasErrors;
                              const tooltipMessage = gateBlocked
                                ? t("reviews.transitionGate.blockedByGate", {
                                    gateName:
                                      transitionCheck.blockingGate!.name,
                                  })
                                : t(
                                    "reviews.transitionGate.saveBlockedByFormErrors"
                                  );

                              if (!saveBlocked) {
                                return (
                                  <Button
                                    type="submit"
                                    variant="outline"
                                    disabled={isSubmitting || !canAddEditRun}
                                    className={collapsibleActionClass(
                                      headerCompact
                                    )}
                                  >
                                    <ActionButtonContent
                                      icon={Save}
                                      label={t("common.actions.save")}
                                    />
                                  </Button>
                                );
                              }

                              return (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <span tabIndex={0}>
                                      <Button
                                        type="submit"
                                        variant="outline"
                                        disabled
                                        className={collapsibleActionClass(
                                          headerCompact,
                                          "ring-2 ring-destructive ring-offset-2 ring-offset-background"
                                        )}
                                      >
                                        <ActionButtonContent
                                          icon={Save}
                                          label={t("common.actions.save")}
                                        />
                                      </Button>
                                    </span>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    {tooltipMessage}
                                  </TooltipContent>
                                </Tooltip>
                              );
                            })()}
                            <Button
                              type="button"
                              variant="outline"
                              onClick={handleCancel}
                              disabled={isSubmitting}
                              className={collapsibleActionClass(headerCompact)}
                            >
                              <ActionButtonContent
                                icon={CircleSlash2}
                                label={t("common.cancel")}
                              />
                            </Button>
                          </div>
                          {/* Delete button in edit mode for non-completed runs */}
                          {effectiveCanDelete && (
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => setIsDeleteDialogOpen(true)}
                              disabled={isSubmitting}
                              className={collapsibleActionClass(
                                headerCompact,
                                "text-destructive"
                              )}
                            >
                              <ActionButtonContent
                                icon={Trash}
                                label={t("common.actions.delete")}
                              />
                            </Button>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </ActionBar>
              </div>
            </div>
            <CardDescription>
              <TestRunCasesSummary
                testRunId={Number(runId)}
                testRunIds={
                  selectedConfigurations.length > 1
                    ? selectedConfigurations.map((c) => c.id)
                    : undefined
                }
                className="text-2xl"
                testRunType={testRunData?.testRunType}
              />
            </CardDescription>
          </CardHeader>

          <CardContent>
            <ResizablePanelGroup
              direction="horizontal"
              className="min-h-[600px] rounded-lg border"
              autoSaveId="test-run-panels"
            >
              <ResizablePanel
                id="test-run-left"
                order={1}
                ref={panelLeftRef}
                defaultSize={80}
                collapsible
                minSize={30}
                collapsedSize={0}
                onCollapse={() => setIsCollapsedLeft(true)}
                onExpand={() => setIsCollapsedLeft(false)}
                className={
                  isTransitioningLeft
                    ? "transition-all duration-300 ease-in-out"
                    : ""
                }
              >
                <div className="flex h-full flex-col p-4">
                  <div className="space-y-4">
                    {isJUnitRun ? (
                      <>
                        {narrativeFields}
                        <RunFailureClusters
                          projectId={Number(projectId)}
                          rows={junitTestCases}
                          selectedSignatureIds={junitFacets.signatureIds}
                          onToggleSignature={toggleSignatureFacet}
                        />
                        <PaginationProvider>
                          <JunitResultsPanel
                            t={t}
                            projectId={projectId ? String(projectId) : ""}
                            runId={runId ? String(runId) : ""}
                            jUnitSuites={jUnitSuites}
                            sortedJunitTestCases={sortedJunitTestCases}
                            junitSortConfig={junitSortConfig}
                            handleJunitSortChange={handleJunitSortChange}
                            onSortColumn={handleJunitSortColumn}
                            isJUnitLoading={isJUnitLoading}
                            selectedTestCaseId={selectedTestCaseId}
                            facets={junitFacets}
                            onFacetsChange={setJunitFacets}
                          />
                        </PaginationProvider>
                      </>
                    ) : (
                      <>
                        {narrativeFields}

                        {/* Test Cases Section */}
                        <TestCasesSection
                          testRunData={testRunData}
                          isEditMode={isEditMode}
                          onTestCasesChange={handleTestCasesChange}
                          canAddEdit={canAddEditRun}
                          compositionLocked={compositionLocked}
                          refetchTestRun={refetchTestRun}
                          onMultiConfigSelected={setIsMultiConfigSelected}
                          onSelectedConfigurationsChange={
                            setSelectedConfigurations
                          }
                          onRunSelectionChange={setRunSelection}
                          onRunFilteredCaseIdsChange={
                            handleRunFilteredCaseIdsChange
                          }
                          startCaseId={startCaseId}
                          runHasAutomatedCases={automatedCaseIds.length > 0}
                          onRunFilterTextsChange={setRunFilterTexts}
                          headerActions={
                            !isJUnitRun ? (
                              <ExecuteAutomationButton
                                runId={Number(runId)}
                                projectId={Number(projectId)}
                                canAddEdit={canExecuteAutomation}
                                isCompleted={Boolean(testRunData.isCompleted)}
                                automatedCaseIds={automatedCaseIds}
                                selectedCaseCount={runSelection.ids.length}
                                selectedAutomatedCaseIds={selectedAutomatedIds}
                                activeExecution={activeExecution}
                                onDispatched={() => {
                                  setRetryOf(null);
                                  refetchExecutions();
                                  refetchTestRun();
                                }}
                                open={executeDialogOpen}
                                onOpenChange={(open) => {
                                  setExecuteDialogOpen(open);
                                  if (!open) setRetryOf(null);
                                }}
                                retryOf={retryOf}
                                variant="labelled"
                              />
                            ) : undefined
                          }
                        />

                        {isHybridRun && (
                          <div
                            className="space-y-2"
                            data-testid="hybrid-automated-results"
                          >
                            <div className="flex flex-col gap-1">
                              <div className="flex items-center gap-2 text-base font-bold">
                                <Bot className="h-4 w-4" aria-hidden />
                                <span>{t("common.ui.automatedResults")}</span>
                              </div>
                              <p className="text-sm text-muted-foreground">
                                {t("common.ui.hybridRunHint")}
                              </p>
                            </div>
                            {/* The manual case table above owns `page` and
                                `pageSize`; this table pages independently. */}
                            <RunFailureClusters
                              projectId={Number(projectId)}
                              rows={junitTestCases}
                              selectedSignatureIds={junitFacets.signatureIds}
                              onToggleSignature={toggleSignatureFacet}
                            />
                            <PaginationProvider
                              pageParam="resultsPage"
                              pageSizeParam="resultsPageSize"
                            >
                              <JunitResultsPanel
                                t={t}
                                projectId={projectId ? String(projectId) : ""}
                                runId={runId ? String(runId) : ""}
                                jUnitSuites={jUnitSuites}
                                sortedJunitTestCases={sortedJunitTestCases}
                                junitSortConfig={junitSortConfig}
                                handleJunitSortChange={handleJunitSortChange}
                                onSortColumn={handleJunitSortColumn}
                                isJUnitLoading={isJUnitLoading}
                                selectedTestCaseId={null}
                                facets={junitFacets}
                                onFacetsChange={setJunitFacets}
                              />
                            </PaginationProvider>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </ResizablePanel>
              <ResizableHandle withHandle className="w-1" />
              <div>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div>
                      <Button
                        type="button"
                        onClick={toggleCollapseRight}
                        aria-label={
                          isCollapsedRight
                            ? t("common.actions.expandRightPanel")
                            : t("common.actions.collapseRightPanel")
                        }
                        variant="secondary"
                        size="sm"
                        className={`transform p-0 ${isCollapsedRight ? "rounded-s-none" : "rotate-180 rounded-e-none"}`}
                      >
                        <ChevronLeft />
                      </Button>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    <div>
                      {isCollapsedRight
                        ? t("common.actions.expandRightPanel")
                        : t("common.actions.collapseRightPanel")}
                    </div>
                  </TooltipContent>
                </Tooltip>
              </div>
              <ResizablePanel
                id="test-run-right"
                order={2}
                ref={panelRightRef}
                defaultSize={20}
                collapsedSize={0}
                minSize={20}
                collapsible
                onCollapse={() => setIsCollapsedRight(true)}
                onExpand={() => setIsCollapsedRight(false)}
                className={
                  isTransitioningRight
                    ? "transition-all duration-300 ease-in-out"
                    : ""
                }
              >
                <div className="space-y-4 p-4">
                  {isJUnitRun ? (
                    <JunitChartsPanel
                      t={t}
                      runId={Number(runId)}
                      statusScope={statusScope}
                      forecastSeconds={testRunData?.forecastManual}
                      onFlakyTileClick={handleFlakyTileClick}
                      onRetriesTileClick={handleRetriesTileClick}
                      onQuarantinedTileClick={handleQuarantinedTileClick}
                    />
                  ) : (
                    <>
                      {(testRunData?.forecastManual ?? 0) > 0 && (
                        <div className="flex flex-col gap-2">
                          <FormLabel className="text-base font-bold">
                            {t("common.fields.forecast")}
                          </FormLabel>
                          <ForecastDisplay
                            seconds={testRunData.forecastManual!}
                          />
                        </div>
                      )}
                      {/* Donut Chart for all results in this test run */}
                      {donutChartData.length > 0 && (
                        <Card shadow="none">
                          <CardHeader className="flex flex-row items-center justify-between p-2">
                            <CardTitle className="text-base font-medium">
                              {tCommon("ui.charts.resultsDistribution")}
                            </CardTitle>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6"
                              onClick={() => setZoomedChart("donut")}
                            >
                              <Maximize2 className="h-4 w-4" />
                              <span className="sr-only">
                                {tCommon("ui.charts.zoomDonutChart")}
                              </span>
                            </Button>
                          </CardHeader>
                          <CardContent>
                            <TestRunResultsDonut
                              data={donutChartData}
                              height={220}
                            />
                          </CardContent>
                        </Card>
                      )}
                      {/* Zoom Dialog for Donut Chart */}
                      <Dialog
                        open={zoomedChart === "donut"}
                        onOpenChange={(open) => {
                          if (!open) setZoomedChart(null);
                        }}
                      >
                        <DialogContent className="flex h-[80vh] max-w-[80vw] flex-col p-0 sm:p-6">
                          <DialogHeader className="px-4 pt-4 sm:px-0 sm:pt-0">
                            <DialogTitle>
                              {tCommon("ui.charts.resultsDistribution")}
                            </DialogTitle>
                          </DialogHeader>
                          <div className="flex-1 overflow-auto p-4 sm:p-0">
                            <div
                              className="h-full w-full flex-1"
                              style={{ minHeight: 600 }}
                            >
                              <div className="flex h-full w-full items-center justify-center">
                                <TestRunResultsDonut
                                  data={donutChartData}
                                  isZoomed
                                  height={600}
                                />
                              </div>
                            </div>
                          </div>
                        </DialogContent>
                      </Dialog>
                      {isHybridRun && (
                        <JunitChartsPanel
                          t={t}
                          runId={Number(runId)}
                          statusScope={statusScope}
                          forecastSeconds={undefined}
                          onFlakyTileClick={handleFlakyTileClick}
                          onRetriesTileClick={handleRetriesTileClick}
                          onQuarantinedTileClick={handleQuarantinedTileClick}
                        />
                      )}
                    </>
                  )}
                  <TestRunFormControls
                    isEditMode={isEditMode}
                    isSubmitting={isSubmitting}
                    testRun={testRunData}
                    control={control}
                    errors={errors}
                    workflows={workflows}
                    milestones={milestoneOptions}
                    selectedTags={selectedTags}
                    setSelectedTags={setSelectedTags}
                    projectId={safeProjectId}
                    handleFileSelect={handleFileSelect}
                    handleLinksChange={setSelectedLinks}
                    handleSelect={handleSelect}
                    selectedIssues={selectedIssues}
                    setSelectedIssues={setSelectedIssues}
                    canAddEdit={canAddEditRun}
                    canCreateTags={showAddEditTagsPerm}
                    selectedConfigurationsForDisplay={selectedConfigurations}
                    onAttachmentPendingChanges={setPendingAttachmentChanges}
                    onAttachEvidence={handleAttachEvidence}
                    onLinkIssues={handleLinkIssues}
                    transitionCheck={isJUnitRun ? undefined : transitionCheck}
                    configurationGroupSlot={
                      /* Sits under Configuration, which it qualifies. The
                         membership list stays visible outside edit mode; the
                         link/unlink actions are gated behind Edit like every
                         other field here. */
                      <ConfigurationGroupLinkField
                        model="testRuns"
                        recordId={testRunData.id}
                        projectId={numericProjectId}
                        value={form.watch("configurationGroupId") ?? null}
                        savedValue={testRunData.configurationGroupId ?? null}
                        onChange={handleConfigurationGroupChange}
                        editable={
                          isEditMode &&
                          canEditConfigurationGroup({
                            canAddEdit: canAddEditRun,
                            isMultiConfigurationView: isMultiConfigSelected,
                            isCompleted: !!testRunData.isCompleted,
                          })
                        }
                        disabled={isSubmitting}
                      />
                    }
                  />
                  {selectedAttachmentIndex !== null && (
                    <AttachmentsCarousel
                      attachments={selectedAttachments}
                      initialIndex={selectedAttachmentIndex}
                      onClose={handleClose}
                      canEdit={canAddEditRun}
                    />
                  )}
                </div>
              </ResizablePanel>
            </ResizablePanelGroup>
            {!isEditMode && testRunData && session?.user && (
              <div id="comments" className="mt-6 px-6 pb-6">
                <CommentsSection
                  projectId={Number(projectId)}
                  entityType="testRun"
                  entityId={testRunData.id}
                  currentUserId={session.user.id}
                  isAdmin={session.user.access === "ADMIN"}
                />
              </div>
            )}
          </CardContent>
        </form>
      </FormProvider>
      <DeleteTestRunModal
        open={isDeleteDialogOpen}
        onOpenChange={setIsDeleteDialogOpen}
        testRunId={Number(runId)}
        projectId={Number(projectId)}
        onBeforeDelete={() => setIsDeletingTestRun(true)}
      />
      <AlertDialog
        open={isRemoveCasesDialogOpen}
        onOpenChange={setIsRemoveCasesDialogOpen}
      >
        <AlertDialogContent className="border-destructive sm:max-w-[425px] lg:max-w-[400px]">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center">
              <TriangleAlert className="me-2 h-6 w-6" />
              {t("runs.removeCasesDialog.title")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("runs.removeCasesDialog.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="bg-destructive p-2 text-destructive-foreground">
            {t("runs.removeCasesDialog.warning")}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={handleRemoveCasesCancel}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRemoveCasesConfirm}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("common.actions.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* Sheet for Test Case Details */}
      <Sheet open={sheetOpen} onOpenChange={handleSheetOpenChange}>
        {/* The sheet's built-in close (X) — the only direct button child —
            sits over the sticky bg-primary header. It must layer above that
            header (z-30 > the header's z-20) or the header hides it, and use
            primary-foreground so it stays legible where primary is light
            (e.g. dark mode). While editing the case in place, the content is
            the repository details view (plain background), so the
            primary-header styling is dropped to keep the X visible. */}
        <SheetContent
          // Focus goes to the panel itself. Left to the default it lands on
          // whichever control is enabled first while the rest still load.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement | null)?.focus();
          }}
          className={`w-full p-0 sm:max-w-4xl [&>button]:z-30 [&>button]:opacity-100 ${
            editingSelectedCase
              ? ""
              : "test-run-details-sheet [&>button]:text-primary-foreground"
          }`}
        >
          <SheetHeader>
            <SheetTitle className="sr-only">
              {t("repository.version.detailsRegion")}
            </SheetTitle>
            <SheetDescription className="sr-only">
              {t("repository.version.detailsRegion")}
            </SheetDescription>
          </SheetHeader>
          {/* Using key to force remount on case change */}
          {selectedTestCaseId &&
            sheetRun &&
            (() => {
              const trc = sheetRun.testCases.find(
                (tc) => tc.repositoryCaseId === selectedTestCaseId
              );
              if (!trc) return null;
              // The filter's cases in the Sheet's own run: stepping stays in
              // the configuration whose row was opened.
              const sheetFilteredCaseIds =
                filteredRunCases?.runId === sheetRun.id
                  ? filteredRunCases.caseIds
                  : null;
              const pagedCases = scopeRunCasesToFilter(
                sheetRun.testCases,
                sheetFilteredCaseIds,
                selectedTestCaseId
              );
              // The list's search box and folder selection narrow it without a
              // chip, so a shorter list counts as filtered too.
              const pagingIsFiltered =
                sheetFilteredCaseIds !== null &&
                (runFilterTexts.length > 0 ||
                  pagedCases.length < sheetRun.testCases.length);
              const innerProps = {
                caseId: selectedTestCaseId,
                projectId: Number(projectId),
                testRunId: sheetRun.id,
                testRunCaseId: trc.id,
                currentStatus: trc.status,
                onClose: () => handleSheetOpenChange(false),
                onNextCase: (nextCaseId: number) => {
                  setIsTransitioning(true);
                  replaceUrlParams((params) => {
                    params.set("selectedCase", nextCaseId.toString());
                    params.delete(ITERATION_PARAM);
                    // Stepping opens the next case from the top, not at its
                    // result.
                    params.delete(SHOW_RESULT_PARAM);
                  });
                },
                isTransitioning,
                showResult: parseShowResultParam(
                  searchParams.get(SHOW_RESULT_PARAM)
                ),
                showResultRef: parseShowResultRef(
                  searchParams.get(SHOW_RESULT_PARAM)
                ),
                onShowResult: () =>
                  replaceUrlParams((params) =>
                    params.set(SHOW_RESULT_PARAM, "1")
                  ),
                testRunCasesData: pagedCases.map((tc) => ({
                  id: tc.id,
                  order: tc.order,
                  repositoryCaseId: tc.repositoryCaseId,
                })),
                pagingFilter: pagingIsFiltered
                  ? {
                      totalInRun: sheetRun.testCases.length,
                      filters: runFilterTexts,
                    }
                  : undefined,
                isCompleted: sheetRun.isCompleted,
                dependencyState:
                  sheetRunDependencyState.get(selectedTestCaseId),
                onEditCase: canAddEditCases
                  ? () => setIsEditingCase(true)
                  : undefined,
              };

              if (editingSelectedCase) {
                return (
                  <div
                    className="h-full overflow-y-auto"
                    data-testid="run-case-edit-panel"
                  >
                    <TestCaseDetailsView
                      key={`edit-${selectedTestCaseId}`}
                      caseIdOverride={String(selectedTestCaseId)}
                      projectIdOverride={safeProjectId}
                      inSheet
                      startInEditMode
                      onClose={() => handleSheetOpenChange(false)}
                      onEditExit={(saved) => {
                        setIsEditingCase(false);
                        if (saved) {
                          void queryClient.invalidateQueries({
                            queryKey: [
                              "test-run-case-detail",
                              selectedTestCaseId,
                              sheetRun.id,
                            ],
                          });
                        }
                        // Parameters and dataset rows are saved from their own
                        // sheet, whether or not the case itself was saved.
                        void queryClient.invalidateQueries({
                          queryKey: [OUTDATED_ITERATIONS_QUERY_ROOT],
                        });
                      }}
                    />
                  </div>
                );
              }

              const totalIterations = trc.totalIterations;

              if (totalIterations === 0) {
                return (
                  <TestRunCaseDetails
                    key={`${sheetRun.id}-${selectedTestCaseId}`}
                    {...innerProps}
                    onGenerateIterations={
                      canAddEditRun &&
                      !sheetRun.isCompleted &&
                      !(compositionLocked && sheetRun.id === Number(runId)) &&
                      !trc.status
                        ? () =>
                            generateRunIterations({
                              id: sheetRun.id,
                              name: testRunData?.name ?? "",
                            })
                        : undefined
                    }
                  />
                );
              }

              return (
                <IterationAwareTestRunCaseDetails
                  key={`${sheetRun.id}-${selectedTestCaseId}`}
                  testRunCaseId={trc.id}
                  testRunId={sheetRun.id}
                  totalIterations={totalIterations}
                  isRunCompleted={!!sheetRun.isCompleted}
                  innerProps={innerProps}
                />
              );
            })()}
        </SheetContent>
      </Sheet>
      {/* Dialog: Show if canAddEditRun and not JUNIT (regardless of completion status) */}
      {canAddEditRun && !isAutomatedTestRunType(testRunData?.testRunType) && (
        <DuplicateTestRunDialog
          open={isDuplicateDialogOpen}
          onOpenChange={setIsDuplicateDialogOpen}
          testRunId={Number(runId)}
          testRunName={testRunData.name || ""}
          onPrepareCloneDataAndProceed={handlePrepareCloneDataAndProceed}
        />
      )}
      {/* Rendered outside the view/edit-mode header branches so the
          all-cases-completed prompt can open it from either mode. */}
      {isCompleteDialogOpen && canCloseRun && !testRunData?.isCompleted && (
        <CompleteTestRunDialog
          open={isCompleteDialogOpen}
          onClose={() => {
            setIsCompleteDialogOpen(false);
            setCompletePromptedByResults(false);
          }}
          testRunId={Number(runId)}
          projectId={Number(projectId)}
          stateId={testRunData?.stateId || 0}
          stateName={testRunData?.state?.name || ""}
          promptedByAllCasesCompleted={completePromptedByResults}
        />
      )}
      {canAddEditRun &&
        !testRunData?.isCompleted &&
        !isAutomatedTestRunType(testRunData?.testRunType) && (
          <DistributeAssignmentsModal
            isOpen={isDistributeDialogOpen}
            onClose={() => setIsDistributeDialogOpen(false)}
            projectId={Number(projectId)}
            runId={Number(runId)}
            configurationGroupId={testRunData?.configurationGroupId ?? null}
            onDone={() => {
              void refetchTestRun();
            }}
          />
        )}
      {/* Render AddTestRunModal for Duplication - wrapped in SimpleDndProvider for DnD context */}
      {isAddRunModalOpenForDuplicate && addRunModalInitPropsForDuplicate && (
        <SimpleDndProvider>
          <AddTestRunModal
            open={isAddRunModalOpenForDuplicate}
            onClose={() => {
              setIsAddRunModalOpenForDuplicate(false);
              setAddRunModalInitPropsForDuplicate(null);
            }}
            initialSelectedCaseIds={
              addRunModalInitPropsForDuplicate.initialSelectedCaseIds
            }
            duplicationPreset={
              addRunModalInitPropsForDuplicate.duplicationPreset
            }
            defaultMilestoneId={
              addRunModalInitPropsForDuplicate.defaultMilestoneId
            }
            onSelectedCasesChange={(ids) => {
              // Add basic onSelectedCasesChange handler
              if (addRunModalInitPropsForDuplicate) {
                const currentIds =
                  addRunModalInitPropsForDuplicate.initialSelectedCaseIds || [];
                const newIdsSorted = [...(ids || [])].sort().join(",");
                const currentIdsSorted = [...currentIds].sort().join(",");
                if (newIdsSorted !== currentIdsSorted) {
                  setAddRunModalInitPropsForDuplicate({
                    ...addRunModalInitPropsForDuplicate,
                    initialSelectedCaseIds: ids,
                  });
                }
              }
            }}
          />
        </SimpleDndProvider>
      )}
    </Card>
  );
}
