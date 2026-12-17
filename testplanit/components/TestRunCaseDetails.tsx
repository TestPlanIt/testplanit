import { useParameterDefaults } from "~/hooks/useParameterDefaults";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import {
  StepLayoutToggle,
  stepLayoutClasses,
} from "@/components/steps/StepLayoutToggle";
import { cn } from "~/utils";
import { AttachmentsCarousel } from "@/components/AttachmentsCarousel";
import { DurationDisplay } from "@/components/DurationDisplay";
import DynamicIcon from "@/components/DynamicIcon";
import LoadingSpinner from "@/components/LoadingSpinner";
import StatusDisplay, { StatusDot } from "@/components/StatusDisplay";
import { CodePinsPanel } from "@/components/impact/CodePinsPanel";
import LinkedRequirementsPanel from "@/components/requirements/LinkedRequirementsPanel";
import { AttachmentsListDisplay } from "@/components/tables/AttachmentsListDisplay";
import { CaseDisplay } from "@/components/tables/CaseDisplay";
import { IssuesListDisplay } from "@/components/tables/IssuesListDisplay";
import { TagsListDisplay } from "@/components/tables/TagListDisplay";
import { UserNameCell } from "@/components/tables/UserNameCell";
import TestResultHistory from "@/components/TestResultHistory";
import { AsyncCombobox } from "@/components/ui/async-combobox";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AddResultModal } from "@/projects/repository/[projectId]/AddResultModal";
import { ExecutionTimeTracker } from "@/components/ExecutionTimeTracker";
import {
  consumeExecutionTimer,
  executionTimerElapsed,
  executionTimerKey,
} from "~/hooks/useExecutionTimer";
import FieldValueRenderer from "@/projects/repository/[projectId]/[caseId]/FieldValueRenderer";
import type { ParameterChipMeta } from "~/lib/tiptap/parameterMentionExtension";
import type { Attachments, Status } from "~/zenstack/models";
import { useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CheckCircle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Bot,
  Combine,
  ExternalLink,
  Eye,
  Filter,
  LayoutTemplate,
  Loader2,
  Lock,
  Plus,
  SquarePen,
  SquareStack,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { toHumanReadable } from "~/utils/duration";
import { isUntestedStatus, unexecutedLabelKey } from "~/utils/untestedStatus";
import React, { useCallback, useState, useTransition } from "react";
import { toast } from "sonner";
import { searchProjectMembers } from "~/app/actions/searchProjectMembers";
import { emptyEditorContent } from "~/app/constants";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { useTestRunCaseDetail } from "~/hooks/useTestRunCaseDetail";
import {
  isBlockedByDependencies,
  type CaseDependencyState,
} from "~/utils/caseDependencies";
import {
  isIssueRequiredOnFailureSubmitResultError,
  isDependenciesNotPassedSubmitResultError,
  isJustificationRequiredSubmitResultError,
  isPermissionDeniedSubmitResultError,
  submitTestRunResult,
} from "~/lib/test-run-result-submit";
import { IconName } from "~/types/globals";
import { ForecastDisplay } from "./ForecastDisplay";
import LinkedCasesPanel from "./LinkedCasesPanel";
import { Link } from "~/lib/navigation";
import { Badge } from "./ui/badge";
import { invalidateAfterResultSubmit } from "~/lib/test-run-result-invalidation";

interface TestRunCaseDetailsProps {
  caseId: number;
  projectId: number;
  onClose: () => void;
  testRunId?: number;
  testRunCaseId?: number;
  currentStatus?: {
    id: number;
    name: string;
    color: {
      value: string;
    };
  } | null;
  onNextCase: (nextCaseId: number) => void;
  testRunCasesData?: Array<{
    id: number;
    order: number;
    repositoryCaseId: number;
  }>;
  isTransitioning?: boolean;
  isCompleted?: boolean;
  /**
   * Set when `testRunCasesData` is narrower than the run because the run's
   * case list is filtered: the paging counter then carries a filter icon that
   * says so. `filters` are the list's applied filters as its chips word them;
   * empty when only its search box or folder selection narrows it.
   */
  pagingFilter?: { totalInRun: number; filters: string[] };
  /**
   * Dependency gate state for this run case (only when the project enforces
   * dependencies). A blocked case shows why and takes no result.
   */
  dependencyState?: CaseDependencyState;
  /**
   * Phase 3 — iteration-aware step text substitution. When set, the inner
   * step renderer receives the iteration's effective parameter values so
   * `@name` chips render as their substituted values. When omitted,
   * behavior is unchanged (PARAM-07 invariant).
   */
  stepParameters?: ParameterChipMeta[];
  /** Results go on the iterations, not on the case as a whole. */
  hasIterations?: boolean;
  /** Offered for a data-driven case that has none yet. */
  onGenerateIterations?: () => Promise<unknown>;
  /**
   * Phase 3 — when set, every result submitted from this surface is recorded
   * against the given iteration (server runs worst-of rollup + counter
   * updates). Omit on non-parameterized cases (PARAM-07).
   */
  activeIterationId?: number;
  /**
   * Phase 3 — pre-formatted iteration label (e.g. "Submit result for
   * Iteration 3 of 10") shown in the AddResultModal title when in iteration
   * mode so testers can see which iteration the result is being recorded
   * against. Wrapper formats this from the active iteration + totalIterations.
   */
  activeIterationLabel?: string;
  /**
   * Switches the host Sheet to in-place test-case editing. Only provided when
   * the viewer holds the TestCaseRepository add/edit permission (the host
   * gates it), so presence doubles as the permission check.
   */
  onEditCase?: () => void;
  /**
   * The URL asks for a result of this case: the panel opens at the result
   * history with that result expanded. It is the case's latest result in the
   * run, unless `showResultRef` names another.
   */
  showResult?: boolean;
  /** The one saved result the URL names (`manual-12`), if it names one. */
  showResultRef?: string | null;
  /** Records in the URL that the reader went to the run's latest result. */
  onShowResult?: () => void;
}

export function TestRunCaseDetails({
  caseId,
  projectId,
  onClose: _onClose,
  testRunId,
  testRunCaseId,
  currentStatus,
  onNextCase,
  testRunCasesData,
  isTransitioning = false,
  isCompleted = false,
  pagingFilter,
  dependencyState,
  stepParameters: iterationParameters,
  hasIterations = false,
  onGenerateIterations,
  activeIterationId,
  activeIterationLabel,
  onEditCase,
  showResult = false,
  showResultRef = null,
  onShowResult,
}: TestRunCaseDetailsProps) {
  const tGlobal = useTranslations();
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const { data: session } = useSession();
  const queryClient = useQueryClient();

  // AsyncCombobox refetches whenever `fetchOptions` changes identity, so an
  // inline arrow would refetch on every render of this component.
  const fetchMemberOptions = useCallback(
    (query: string, page: number, pageSize: number) =>
      searchProjectMembers(projectId, query, page, pageSize),
    [projectId]
  );
  const [selectedAttachmentIndex, setSelectedAttachmentIndex] = useState<
    number | null
  >(null);
  const [selectedAttachments, setSelectedAttachments] = useState<Attachments[]>(
    []
  );
  const [showAddResultModal, setShowAddResultModal] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const parameterDefaults = useParameterDefaults(
    caseId,
    iterationParameters === undefined
  );
  const stepParameters = iterationParameters ?? parameterDefaults;
  const [selectedStatusId, setSelectedStatusId] = useState<string>();
  // True when the modal was opened by a required-field escalation, so it can
  // validate on open and surface the required field.
  const [escalatedForRequiredField, setEscalatedForRequiredField] =
    useState(false);
  // True when the modal was opened because a quick flip was rejected for
  // missing justification, so it shows the justification error on open.
  const [flipErrorOnOpen, setFlipErrorOnOpen] = useState(false);
  // True when the modal was opened because a quick failure was rejected for a
  // missing linked issue, so it shows the issue-required error on open.
  const [issueErrorOnOpen, setIssueErrorOnOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Switching the sheet to the editor renders every field editor of the case
  // at once, which blocks the main thread for seconds on a long case. As a
  // transition that render happens in the background while this sheet stays
  // painted, and the button shows it is pending.
  const [isOpeningEditor, startOpeningEditor] = useTransition();
  const [_showAssignModal, _setShowAssignModal] = useState(false);
  const [isAssigning, setIsAssigning] = useState(false);
  // Counts the requests to go to this run's result; the result history acts
  // on each new value. A request comes from the URL (the run table's icon, or
  // stepping to this case while results are shown) or from the button here.
  const [resultFocusRequest, setResultFocusRequest] = useState(
    showResult ? 1 : 0
  );
  const [seenShowResult, setSeenShowResult] = useState(showResult);
  if (showResult !== seenShowResult) {
    setSeenShowResult(showResult);
    if (showResult) setResultFocusRequest((request) => request + 1);
  }
  // submitTestRunResult uses a raw fetch call, so nothing invalidates for it.
  const invalidateAfterSubmit = () => invalidateAfterResultSubmit(queryClient);

  // Fetch permissions
  const {
    permissions: testRunResultPermissions,
    isLoading: isLoadingPermissions,
  } = useProjectPermissions(projectId, "TestRunResults");
  const canAddEditResults = testRunResultPermissions?.canAddEdit ?? false;

  // The case is timed while it is open and a result can be recorded on it.
  // An iteration is timed by its own result panel.
  const timerKey =
    testRunId &&
    testRunCaseId &&
    !hasIterations &&
    canAddEditResults &&
    !isCompleted &&
    !isBlockedByDependencies(dependencyState)
      ? executionTimerKey(testRunId, testRunCaseId)
      : null;

  // Sort the incoming test cases by order memoized
  const sortedTestRunCasesData = React.useMemo(() => {
    return testRunCasesData
      ? [...testRunCasesData].sort((a, b) => a.order - b.order)
      : [];
  }, [testRunCasesData]);

  const handleSelect = (attachments: Attachments[], index: number) => {
    setSelectedAttachments(attachments);
    setSelectedAttachmentIndex(index);
  };

  const handleClose = () => {
    setSelectedAttachmentIndex(null);
    setSelectedAttachments([]);
  };

  const { mutateAsync: updateTestRunCase } =
    useClientQueries(schema).testRunCases.useUpdate();

  // Find the first IN_PROGRESS workflow state for this project
  const { data: inProgressWorkflow } = useClientQueries(
    schema
  ).workflows.useFindFirst({
    where: {
      projects: {
        some: {
          projectId: projectId,
        },
      },
      scope: "RUNS",
      workflowType: "IN_PROGRESS",
      isEnabled: true,
      isDeleted: false,
    },
    orderBy: {
      order: "asc",
    },
  });

  // Full case detail (steps, tags, issues, template fields, per-run results,
  // ...) now comes from a server route off baseDb instead of the
  // policy-enforced ZenStack client hook -- that hook's ~10 nested relations
  // (plus `project`/`folder`/`creator` full-object includes nobody read) hit
  // the same ACL correlated-subquery pathology documented in
  // testplanit-acl-overhead-investigation: mean 10.6s / max 65s per call in
  // prod. See lib/services/testRunCaseDetail.ts. The run page's own
  // transition-clearing check calls this same hook with the same
  // (caseId, testRunId), so React Query dedupes the two into one request.
  const { data: testcase, isLoading } = useTestRunCaseDetail(caseId, testRunId);

  // Does this case's template require a result field? Quick-pass / quick-status
  // can't capture one, so when it does we escalate to the full Add Result modal
  // (which captures the field) rather than letting submit-result reject it.
  const {
    data: requiredResultFieldAssignments,
    isLoading: isLoadingRequiredResultFields,
  } = useClientQueries(schema).templateResultAssignment.useFindMany(
    {
      where: {
        templateId: testcase?.template?.id,
        resultField: { isRequired: true, isEnabled: true, isDeleted: false },
      },
      take: 1,
    },
    { enabled: !!testcase?.template?.id }
  );
  const hasRequiredResultField =
    (requiredResultFieldAssignments?.length ?? 0) > 0;

  // Pure automated runs (JUnit, TestNG, Mocha, etc.) record their outcome in
  // JUnitTestResult and never denormalise it onto TestRunCases.statusId, so
  // `currentStatus` arrives null for a case that has in fact executed — the
  // newest attempt then stands in for it. On a hybrid run the status IS
  // projected, and the newest automated attempt is shown alongside it so a
  // tester can see what CI last reported even after overriding it. Scoped to
  // this case and run rather than added to the run's own testCases select,
  // which is deliberately thin (a run can hold thousands of unpaginated
  // cases).
  const { data: automatedResults } = useClientQueries(
    schema
  ).jUnitTestResult.useFindMany(
    {
      where: {
        repositoryCaseId: caseId,
        testSuite: { testRunId },
      },
      select: {
        createdAt: true,
        status: {
          select: {
            id: true,
            name: true,
            color: { select: { value: true } },
          },
        },
      },
      orderBy: [{ executedAt: "desc" }, { id: "desc" }],
      take: 1,
    },
    { enabled: testRunId != null }
  );
  const automatedStatus = automatedResults?.[0]?.status ?? null;

  const hasResultInRun =
    testRunId != null &&
    ((testcase?.testRunCases?.[0]?.results?.length ?? 0) > 0 ||
      (automatedResults?.length ?? 0) > 0);
  const handleViewResult = () => {
    // From a link to one result, the button goes to the run's latest: the
    // URL drops the reference and the history follows it.
    if (showResultRef && onShowResult) {
      onShowResult();
      return;
    }
    setResultFocusRequest((request) => request + 1);
    if (!showResult) onShowResult?.();
  };

  const { data: _templates } = useClientQueries(schema).templates.useFindMany({
    where: {
      isDeleted: false,
      isEnabled: true,
    },
    include: {
      caseFields: {
        select: {
          caseField: {
            select: {
              id: true,
              displayName: true,
              type: {
                select: {
                  type: true,
                },
              },
            },
          },
        },
      },
    },
  });

  // Fetch available statuses
  const { data: statuses, isLoading: isLoadingStatuses } = useClientQueries(
    schema
  ).status.useFindMany({
    where: {
      AND: [
        { isEnabled: true },
        { isDeleted: false },
        {
          projects: {
            some: {
              projectId: Number(projectId),
            },
          },
        },
        {
          scope: {
            some: {
              scope: {
                name: "Test Run",
              },
            },
          },
        },
      ],
    },
    orderBy: {
      order: "asc",
    },
    include: {
      color: {
        select: {
          value: true,
        },
      },
    },
  });

  const successStatus = statuses?.find(
    (status: Status) => status.isSuccess === true
  );

  // With no status of its own and no automated one, the case has its own
  // name: Pending, or Untested once the run is completed, when a case holding
  // the Untested status reads the same. Only the colour is borrowed from it.
  const untestedStatus =
    statuses?.find((option: Status) => isUntestedStatus(option)) ??
    statuses?.[0];
  const shownStatus = currentStatus || automatedStatus;
  const unexecuted =
    !shownStatus || (isCompleted && shownStatus.id === untestedStatus?.id);
  const displayStatus = unexecuted
    ? {
        id: null,
        name: tGlobal(unexecutedLabelKey(isCompleted)),
        color: untestedStatus?.color?.value,
        pending: !shownStatus && !isCompleted,
      }
    : {
        id: shownStatus.id,
        name: shownStatus.name,
        color: shownStatus.color?.value,
        pending: false,
      };

  // Whether the status shown is the one of the newest result recorded in this
  // run: a tester's, or an automated one imported after it. It is not for a
  // parameterized case, whose status is the worst of its iterations, nor for
  // a status written without a result (imports and older data).
  const latestRunResultStatusId = (() => {
    const manual = [...(testcase?.testRunCases?.[0]?.results ?? [])].sort(
      (a, b) =>
        new Date(b.executedAt).getTime() - new Date(a.executedAt).getTime() ||
        b.id - a.id
    )[0];
    const automated = automatedResults?.[0];
    if (
      automated?.status &&
      (!manual ||
        new Date(automated.createdAt).getTime() >
          new Date(manual.executedAt).getTime())
    ) {
      return automated.status.id;
    }
    if (!manual || manual.iterationId != null) return null;
    return manual.statusId;
  })();
  const statusIsLatestResult =
    !unexecuted &&
    !hasIterations &&
    latestRunResultStatusId != null &&
    displayStatus.id === latestRunResultStatusId;

  const handleStatusChange = (statusId: string) => {
    setSelectedStatusId(statusId);
    setShowAddResultModal(true);
  };

  const handleAddResultModalClose = () => {
    setShowAddResultModal(false);
    setSelectedStatusId(undefined);
    setEscalatedForRequiredField(false);
    setFlipErrorOnOpen(false);
    setIssueErrorOnOpen(false);
  };

  if (isLoading || !testcase) return null;

  const hasAttachments = testcase.attachments.length > 0;
  const tags = testcase.caseTags.map((ct) => ct.tag);
  const issues = testcase.caseIssues.map((ci) => ci.issue);
  const hasTags = tags.length > 0;

  // Determine if the user can manage links (reuse canAddEditResults or add a new permission if needed)
  const canManageLinks = canAddEditResults; // Adjust if you want a different permission check

  const nonEmptyFields = testcase.template.caseFields.filter((field) => {
    // For Steps type, check testcase.steps
    if (field.caseField.type.type === "Steps") {
      return testcase.steps && testcase.steps.length > 0;
    }

    const fieldValue = testcase.caseFieldValues.find(
      (value) => value.fieldId === field.caseFieldId
    )?.value;

    const fieldType = field.caseField.type.type;

    // Handle Text Long fields with emptyEditorContent
    if (fieldType === "Text Long" && typeof fieldValue === "string") {
      try {
        const parsedContent = JSON.parse(fieldValue);
        if (isTiptapEmpty(parsedContent)) {
          return false;
        }
      } catch {
        // Silently handle parsing errors
      }
    }

    if (fieldValue === null || fieldValue === undefined || fieldValue === "") {
      return false;
    }
    if (Array.isArray(fieldValue) && fieldValue.length === 0) {
      return false;
    }
    if (
      typeof fieldValue === "object" &&
      Object.keys(fieldValue).length === 0
    ) {
      return false;
    }

    return true;
  });

  const handleQuickPass = async () => {
    if (
      !session?.user?.id ||
      !testRunId ||
      !testRunCaseId ||
      !testcase?.currentVersion
    )
      return;

    if (!successStatus) {
      toast.error(tCommon("errors.noSuccessStatus"));
      return;
    }

    // Quick-pass can't capture a required result field, so escalate to the
    // full Add Result modal (pre-set to the success status) when one exists.
    if (hasRequiredResultField) {
      setEscalatedForRequiredField(true);
      handleStatusChange(successStatus.id.toString());
      return;
    }

    setIsSubmitting(true);

    try {
      await submitTestRunResult({
        testRunId,
        testRunCaseId,
        statusId: successStatus.id,
        notes: emptyEditorContent,
        evidence: {},
        elapsed: executionTimerElapsed(timerKey),
        attempt: 1,
        testRunCaseVersion: testcase.currentVersion,
        inProgressStateId: inProgressWorkflow?.id ?? null,
        iterationId: activeIterationId,
      });
      consumeExecutionTimer(timerKey);
      await invalidateAfterSubmit();

      toast.success(tCommon("actions.resultAdded"), {
        description: tCommon("actions.resultAddedDescription"),
      });

      // Move to next case if available
      if (onNextCase) {
        const currentCase = testRunCasesData?.find(
          (trc) => trc.repositoryCaseId === caseId
        );

        if (currentCase) {
          const nextCases = testRunCasesData
            ?.filter((trc) => trc.order > currentCase.order)
            .sort((a, b) => a.order - b.order);

          const nextCase = nextCases?.[0];

          if (nextCase) {
            onNextCase(nextCase.repositoryCaseId);
          }
        }
      }
    } catch (error) {
      console.error("Error submitting result:", error);
      if (isPermissionDeniedSubmitResultError(error)) {
        toast.error(tCommon("errors.accessDenied"), {
          description: tCommon("errors.resultSubmitPermissionDenied"),
        });
      } else if (isJustificationRequiredSubmitResultError(error)) {
        // Open the full modal pre-set to this status with the justification
        // error shown inline, so the tester can add Result Details and resubmit.
        setSelectedStatusId(successStatus.id.toString());
        setFlipErrorOnOpen(true);
        setShowAddResultModal(true);
      } else if (isDependenciesNotPassedSubmitResultError(error)) {
        toast.error(tCommon("errors.dependenciesNotPassed"), {
          description: tCommon("errors.dependenciesNotPassedDescription", {
            count: error.blockedBy?.length ?? 0,
          }),
        });
      } else {
        toast.error(tCommon("errors.error"), {
          description: tCommon("errors.somethingWentWrong"),
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const isBlockedByDependency = isBlockedByDependencies(dependencyState);
  // Recording a result needs the statuses and the answer on required result
  // fields: a click before they load would find no passing status, or record
  // a quick pass where the full form is called for.
  const isDisabled =
    isSubmitting ||
    isLoading ||
    isLoadingPermissions ||
    isLoadingStatuses ||
    isLoadingRequiredResultFields ||
    isTransitioning ||
    isCompleted ||
    isBlockedByDependency ||
    !canAddEditResults;
  const isNavigationDisabled =
    isSubmitting || isLoading || isLoadingPermissions || isTransitioning;

  // A filter that leaves every case in still gets said, as "all".
  const pagingFilterText =
    pagingFilter && testRunCasesData
      ? tGlobal(
          testRunCasesData.length >= pagingFilter.totalInRun
            ? "runs.pagingFiltered.all"
            : "runs.pagingFiltered.some",
          {
            count: testRunCasesData.length,
            total: pagingFilter.totalInRun,
          }
        )
      : null;

  // --- Previous/Next Case Logic ---
  const currentCaseIndex =
    sortedTestRunCasesData?.findIndex(
      (trc) => trc.repositoryCaseId === caseId
    ) ?? -1; // Ensure we get -1 if data is missing or not found

  const previousCase =
    currentCaseIndex > 0
      ? sortedTestRunCasesData?.[currentCaseIndex - 1]
      : null;

  const nextCase =
    currentCaseIndex !== -1 &&
    currentCaseIndex < sortedTestRunCasesData.length - 1
      ? sortedTestRunCasesData?.[currentCaseIndex + 1]
      : null;

  // --------------------------------

  // Add this function to handle assignment changes
  const handleAssignmentChange = async (
    user: {
      id: string;
      name: string;
      email: string | null;
      image: string | null;
    } | null
  ) => {
    if (!testRunCaseId || isAssigning) return;
    setIsAssigning(true);

    try {
      const userId = user?.id || null;

      // The server notifies the new assignee.
      await updateTestRunCase({
        where: {
          id: testRunCaseId,
        },
        data: {
          assignedToId: userId,
        },
      });

      toast.success(
        userId ? tCommon("success.assigned") : tCommon("success.unassigned")
      );
    } catch (error) {
      console.error("Error assigning user:", error);
      toast.error(tCommon("errors.somethingWentWrong"));
    } finally {
      setIsAssigning(false);
    }
  };

  return (
    <div className="relative -ms-1 h-full scroll-pt-32 space-y-2 overflow-y-auto">
      {isTransitioning && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-2">
            <LoadingSpinner />
            <span className="text-sm text-muted-foreground">
              {tCommon("loading")}
            </span>
          </div>
        </div>
      )}
      {dependencyState &&
        (isBlockedByDependency || dependencyState.notInRun.length > 0) && (
          <div
            className="ms-4 me-12 mt-2 space-y-2 rounded-md border border-warning/50 bg-warning/15 px-3 py-2 text-sm text-foreground"
            data-testid="run-case-dependency-notice"
          >
            {isBlockedByDependency && (
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-medium">
                  <Lock className="h-4 w-4 shrink-0 text-warning-text" />
                  <span>
                    {tGlobal("runs.dependencies.blockedNotice", {
                      count: dependencyState.blockedBy.length,
                    })}
                  </span>
                </div>
                <p className="text-muted-foreground">
                  {tGlobal("runs.dependencies.blockedBy", {
                    count: dependencyState.blockedBy.length,
                  })}
                </p>
                <ul className="list-disc ps-5">
                  {dependencyState.blockedBy.map((prerequisite) => (
                    <li key={prerequisite.testRunCaseId}>
                      <CaseDisplay
                        id={prerequisite.repositoryCaseId}
                        name={
                          prerequisite.name ??
                          `#${prerequisite.repositoryCaseId}`
                        }
                        projectId={projectId}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {dependencyState.notInRun.length > 0 && (
              <div className="space-y-1 text-muted-foreground">
                <p>
                  {tGlobal("runs.dependencies.notInRun", {
                    count: dependencyState.notInRun.length,
                  })}
                </p>
                <ul className="list-disc ps-5">
                  {dependencyState.notInRun.map((prerequisite) => (
                    <li key={prerequisite.repositoryCaseId}>
                      <CaseDisplay
                        id={prerequisite.repositoryCaseId}
                        name={
                          prerequisite.name ??
                          `#${prerequisite.repositoryCaseId}`
                        }
                        projectId={projectId}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      <div className="sticky top-0 z-20">
        <div className="flex items-center justify-between gap-2 bg-primary p-4">
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            {testRunId && canAddEditResults && (
              <>
                <div className="max-w-[300px] min-w-[200px]">
                  <AsyncCombobox
                    value={
                      testcase?.testRunCases?.[0]?.assignedTo
                        ? {
                            id: testcase.testRunCases[0].assignedTo.id,
                            name: testcase.testRunCases[0].assignedTo.name,
                            email: null,
                            image: null,
                          }
                        : null
                    }
                    onValueChange={handleAssignmentChange}
                    fetchOptions={fetchMemberOptions}
                    renderOption={(user) => (
                      <UserNameCell userId={user.id} hideLink />
                    )}
                    getOptionValue={(user) => user.id}
                    placeholder={tGlobal("sessions.placeholders.selectUser")}
                    disabled={isDisabled}
                    className="h-8 w-[200px] bg-background"
                    pageSize={20}
                    showTotal={true}
                    showUnassigned={true}
                  />
                </div>
              </>
            )}
          </div>
          {/* --- Previous/Next Buttons --- */}
          <TooltipProvider>
            <div className="me-8 flex shrink-0 items-center gap-2">
              {/* The repository case in a new tab, so the run keeps its place. */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    asChild
                    data-testid="run-case-view-in-repository"
                  >
                    <Link
                      href={`/projects/repository/${projectId}/${testcase.id}`}
                      target="_blank"
                      aria-label={tCommon("actions.viewInRepository")}
                    >
                      <ExternalLink className="h-4 w-4" />
                    </Link>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {tCommon("actions.viewInRepository")}
                </TooltipContent>
              </Tooltip>
              {onEditCase && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => startOpeningEditor(() => onEditCase())}
                      disabled={isOpeningEditor}
                      aria-busy={isOpeningEditor}
                      aria-label={tCommon("actions.editTestCase")}
                      data-testid="run-case-edit-case"
                    >
                      {isOpeningEditor ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <SquarePen className="h-4 w-4" />
                      )}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {tCommon("actions.editTestCase")}
                  </TooltipContent>
                </Tooltip>
              )}
              {/* Prev Button */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!previousCase || isNavigationDisabled}
                    onClick={() =>
                      previousCase && onNextCase(previousCase.repositoryCaseId)
                    }
                    aria-label={tCommon("actions.previousCase")}
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {tCommon("actions.previousCase")}
                </TooltipContent>
              </Tooltip>
              {pagingFilter && pagingFilterText && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      tabIndex={0}
                      role="img"
                      aria-label={pagingFilterText}
                      className="flex items-center text-primary-foreground"
                      data-testid="run-paging-filtered"
                    >
                      <Filter className="h-4 w-4" />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs">
                    <p>{pagingFilterText}</p>
                    {pagingFilter.filters.length > 0 && (
                      <ul className="mt-1 list-disc ps-4">
                        {pagingFilter.filters.map((filter) => (
                          <li key={filter}>{filter}</li>
                        ))}
                      </ul>
                    )}
                  </TooltipContent>
                </Tooltip>
              )}
              {/* Index Indicator */}
              {testRunCasesData &&
                currentCaseIndex !== undefined &&
                currentCaseIndex !== -1 && (
                  <span
                    className="text-sm text-primary-foreground"
                    title={`Index: ${currentCaseIndex}`}
                  >
                    {currentCaseIndex + 1} {tCommon("of")}{" "}
                    {testRunCasesData.length}
                  </span>
                )}
              {/* Next Button */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!nextCase || isNavigationDisabled}
                    onClick={() =>
                      nextCase && onNextCase(nextCase.repositoryCaseId)
                    }
                    aria-label={tCommon("actions.nextCase")}
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{tCommon("actions.nextCase")}</TooltipContent>
              </Tooltip>
            </div>
          </TooltipProvider>
        </div>
        {/* Recording a result gets its own row, as it does for an iteration
            (IterationResultPanel), so the bar above stays short. */}
        {testRunId && canAddEditResults && !hasIterations && (
          <div
            className="flex items-center gap-2 border-b bg-muted px-4 py-2"
            data-testid="case-result-bar"
          >
            {testcase?.hasParameters && onGenerateIterations && (
              <Button
                type="button"
                size="sm"
                disabled={isGenerating}
                onClick={async () => {
                  setIsGenerating(true);
                  await onGenerateIterations();
                  setIsGenerating(false);
                }}
                data-testid="generate-iterations-button"
              >
                <SquareStack className="h-4 w-4" />
                {tGlobal("parameters.softConfirmGo")}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setEscalatedForRequiredField(false);
                setFlipErrorOnOpen(false);
                setIssueErrorOnOpen(false);
                setShowAddResultModal(true);
              }}
              disabled={isDisabled}
              className="flex items-center"
            >
              <Plus className="h-4 w-4" />
              {tCommon("actions.addResult")}
            </Button>
            <div className="flex">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleQuickPass}
                disabled={isDisabled}
                className="flex items-center rounded-e-none border-e-0"
              >
                <CheckCircle className="h-4 w-4" />
                {tCommon("actions.passAndNext")}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isDisabled}
                    className="flex items-center rounded-s-none border-s-0"
                  >
                    <ChevronDown className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-[200px]">
                  {statuses?.map((status) => (
                    <DropdownMenuItem
                      key={status.id}
                      disabled={isDisabled}
                      onClick={async () => {
                        if (
                          !session?.user?.id ||
                          !testRunId ||
                          !testRunCaseId ||
                          !testcase?.currentVersion
                        )
                          return;

                        // Quick-status can't capture a required result
                        // field; escalate to the full Add Result modal
                        // (pre-set to this status) when one exists.
                        if (hasRequiredResultField) {
                          setEscalatedForRequiredField(true);
                          handleStatusChange(status.id.toString());
                          return;
                        }

                        setIsSubmitting(true);

                        try {
                          await submitTestRunResult({
                            testRunId,
                            testRunCaseId,
                            statusId: status.id,
                            notes: emptyEditorContent,
                            evidence: {},
                            elapsed: executionTimerElapsed(timerKey),
                            attempt: 1,
                            testRunCaseVersion: testcase.currentVersion,
                            inProgressStateId: inProgressWorkflow?.id ?? null,
                            iterationId: activeIterationId,
                          });
                          consumeExecutionTimer(timerKey);
                          await invalidateAfterSubmit();

                          toast.success(tCommon("actions.resultAdded"), {
                            description: tCommon(
                              "actions.resultAddedDescription"
                            ),
                          });

                          // Move to next case if available
                          if (onNextCase) {
                            const currentCase = testRunCasesData?.find(
                              (trc) => trc.repositoryCaseId === caseId
                            );

                            if (currentCase) {
                              const nextCases = testRunCasesData
                                ?.filter((trc) => trc.order > currentCase.order)
                                .sort((a, b) => a.order - b.order);

                              const nextCase = nextCases?.[0];

                              if (nextCase) {
                                onNextCase(nextCase.repositoryCaseId);
                              }
                            }
                          }
                        } catch (error) {
                          console.error("Error submitting result:", error);
                          if (isPermissionDeniedSubmitResultError(error)) {
                            toast.error(tCommon("errors.accessDenied"), {
                              description: tCommon(
                                "errors.resultSubmitPermissionDenied"
                              ),
                            });
                          } else if (
                            isJustificationRequiredSubmitResultError(error)
                          ) {
                            // Open the full modal pre-set to this status
                            // with the justification error shown inline.
                            setSelectedStatusId(status.id.toString());
                            setFlipErrorOnOpen(true);
                            setShowAddResultModal(true);
                          } else if (
                            isIssueRequiredOnFailureSubmitResultError(error)
                          ) {
                            // Failure status needs a linked issue: open
                            // the modal pre-set so the tester links one.
                            setSelectedStatusId(status.id.toString());
                            setIssueErrorOnOpen(true);
                            setShowAddResultModal(true);
                          } else if (
                            isDependenciesNotPassedSubmitResultError(error)
                          ) {
                            toast.error(
                              tCommon("errors.dependenciesNotPassed"),
                              {
                                description: tCommon(
                                  "errors.dependenciesNotPassedDescription",
                                  { count: error.blockedBy?.length ?? 0 }
                                ),
                              }
                            );
                          } else {
                            toast.error(tCommon("errors.error"), {
                              description: tCommon("errors.somethingWentWrong"),
                            });
                          }
                        } finally {
                          setIsSubmitting(false);
                        }
                      }}
                      className="flex cursor-pointer items-center"
                    >
                      <div
                        className="me-2 h-3 w-3 rounded-full"
                        style={{
                          backgroundColor: status.color?.value || "#B1B2B3",
                        }}
                      />
                      <span className="flex-1">{status.name}</span>
                      {status.isSuccess && (
                        <CheckCircle className="ms-2 h-4 w-4 text-muted-foreground" />
                      )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            {timerKey && (
              <div className="ms-auto">
                <ExecutionTimeTracker timerKey={timerKey} />
              </div>
            )}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between px-4">
        <div className="flex-1">
          <CaseDisplay
            id={testcase.id}
            name={testcase.name}
            projectId={projectId}
            linkTarget="_blank"
            size="large"
            source={testcase.source}
            automated={testcase.automated}
            hasParameters={testcase.hasParameters}
          />
          {testcase.testRunCases?.[0]?.testRun?.configuration && (
            <Badge className="mt-1 flex w-fit items-center gap-1 text-sm">
              <Combine className="h-4 w-4 shrink-0" />
              <span>{testcase.testRunCases[0].testRun.configuration.name}</span>
            </Badge>
          )}
          {currentStatus && automatedStatus && (
            <div
              className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"
              data-testid="latest-automated-result"
            >
              <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{tCommon("ui.latestAutomatedResult")}:</span>
              <span
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                style={{
                  backgroundColor: automatedStatus.color?.value ?? "#B1B2B3",
                }}
              />
              <span>{automatedStatus.name}</span>
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          {testRunId && activeIterationId ? (
            // Iteration mode: case-level status is computed by the worst-of
            // rollup of iterations — render as a read-only badge so users
            // don't accidentally write a case-level result that the rollup
            // would overwrite on the next iteration submit.
            <div
              className="inline-flex h-8 items-center gap-2 rounded-md border bg-muted/50 px-3 text-sm"
              data-testid="case-status-readonly"
              title="Case status is computed from iteration results"
            >
              <StatusDot
                color={displayStatus.color}
                unfilled={displayStatus.pending}
              />
              <div className="whitespace-nowrap">{displayStatus.name}</div>
              <SquareStack
                className="h-3.5 w-3.5 text-muted-foreground"
                aria-hidden
              />
            </div>
          ) : (
            testRunId && (
              <DropdownMenu>
                <TooltipProvider>
                  <Tooltip>
                    {/* The span takes the hover: the button is disabled on a
                        completed run, and a disabled button swallows it. */}
                    <TooltipTrigger asChild>
                      <span
                        className="inline-flex"
                        data-testid="run-case-status"
                        data-latest-result={statusIsLatestResult || undefined}
                      >
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="outline"
                            disabled={isDisabled}
                            className="h-8 justify-start bg-transparent hover:bg-muted"
                          >
                            <StatusDisplay
                              name={displayStatus.name}
                              color={displayStatus.color}
                              unfilled={displayStatus.pending}
                            />
                          </Button>
                        </DropdownMenuTrigger>
                      </span>
                    </TooltipTrigger>
                    {statusIsLatestResult && (
                      <TooltipContent>
                        {tCommon("ui.latestResultInRun")}
                      </TooltipContent>
                    )}
                  </Tooltip>
                </TooltipProvider>
                <DropdownMenuContent align="start" className="w-[140px]">
                  {statuses?.map((statusOption) => (
                    <DropdownMenuItem
                      key={statusOption.id}
                      disabled={isDisabled}
                      onClick={() =>
                        handleStatusChange(statusOption.id.toString())
                      }
                      className={`flex cursor-pointer items-center ${
                        statusOption.id === displayStatus.id ? "bg-muted" : ""
                      }`}
                    >
                      <div
                        className="me-2 h-3 w-3 rounded-full"
                        style={{
                          backgroundColor:
                            statusOption.color?.value || "#B1B2B3",
                        }}
                      />
                      <span className="flex-1">{statusOption.name}</span>
                      {statusOption.id === displayStatus.id && (
                        <Check className="ms-2 h-4 w-4 text-muted-foreground" />
                      )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )
          )}
          {hasResultInRun && (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0"
                    onClick={handleViewResult}
                    aria-label={tCommon("actions.viewResultDetails")}
                    data-testid="run-case-view-result"
                  >
                    <Eye className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {tCommon("actions.viewResultDetails")}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
        </div>
      </div>
      <Card
        className="ms-1 space-y-4 rounded-none border-none p-4"
        shadow="none"
      >
        <div className="flex justify-between">
          <div className="space-y-4">
            {testcase.state && (
              <div className="flex items-center gap-2">
                <DynamicIcon
                  name={testcase.state.icon?.name as IconName}
                  className="h-6 w-6 shrink-0"
                  color={testcase.state.color?.value}
                />
                <span>{testcase.state.name}</span>
              </div>
            )}
          </div>

          <div className="space-y-4">
            {testcase.template && (
              <div className="flex items-center gap-2">
                <LayoutTemplate className="h-6 w-6 shrink-0" />
                <span>{testcase.template.templateName}</span>
              </div>
            )}
          </div>
        </div>
        <div className="space-x-2">
          <div className="flex items-center justify-between">
            <div className="">
              {testcase.estimate && (
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">
                    {tCommon("fields.estimate")}:
                  </span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="flex cursor-default items-center gap-1 text-sm text-muted-foreground">
                        <Clock className="h-4 w-4" />
                        <DurationDisplay seconds={testcase.estimate} />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {tCommon("labels.estimateEntered", {
                        value: toHumanReadable(testcase.estimate, {
                          isSeconds: true,
                          locale,
                        }),
                      })}
                    </TooltipContent>
                  </Tooltip>
                </div>
              )}
              {/* One Forecast line carrying whichever of the manual and
                  automated figures exist; each display renders nothing for a
                  missing value, and its tooltip names the source. */}
              {((testcase.forecastManual ?? 0) > 0 ||
                (testcase.forecastAutomated ?? 0) > 0) && (
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">
                    {tCommon("fields.forecast")}:
                  </span>
                  <span className="flex items-center gap-1 text-sm text-muted-foreground">
                    <ForecastDisplay
                      seconds={testcase.forecastManual}
                      type="manual"
                    />
                    <ForecastDisplay
                      seconds={testcase.forecastAutomated}
                      type="automated"
                      round={false}
                    />
                  </span>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              {hasAttachments && (
                <AttachmentsListDisplay
                  attachments={testcase.attachments}
                  onSelect={handleSelect}
                />
              )}
              {hasTags && <TagsListDisplay tags={tags} projectId={projectId} />}
              {issues && issues.length > 0 && (
                <IssuesListDisplay
                  issues={issues.map((issue) => ({
                    ...issue,
                    projectIds: [projectId],
                  }))}
                />
              )}
            </div>
          </div>
        </div>

        {nonEmptyFields.length > 0 && <Separator />}

        {nonEmptyFields.length > 0 && (
          <div>
            <div className="grid grid-cols-1 gap-4">
              {nonEmptyFields.map((field) => {
                const fieldValue =
                  field.caseField.type.type === "Steps"
                    ? testcase.steps
                    : testcase.caseFieldValues.find(
                        (value) => value.fieldId === field.caseField.id
                      )?.value;

                const isEmptyValue = (value: any): boolean => {
                  if (field.caseField.type.type === "Steps") {
                    return !value || value.length === 0;
                  }

                  // Handle Text Long fields with emptyEditorContent
                  if (
                    field.caseField.type.type === "Text Long" &&
                    typeof value === "string"
                  ) {
                    try {
                      const parsedContent = JSON.parse(value);
                      if (isTiptapEmpty(parsedContent)) {
                        return true;
                      }
                    } catch {
                      // Silently handle parsing errors
                    }
                  }

                  if (value === null || value === undefined || value === "") {
                    return true;
                  }
                  if (Array.isArray(value) && value.length === 0) {
                    return true;
                  }
                  if (
                    typeof value === "object" &&
                    Object.keys(value).length === 0
                  ) {
                    return true;
                  }
                  return false;
                };

                if (isEmptyValue(fieldValue)) {
                  return null;
                }

                const isStepsField = field.caseField.type.type === "Steps";

                return (
                  <div
                    key={field.caseField.id}
                    className={cn(isStepsField && stepLayoutClasses.container)}
                  >
                    <div className="mb-1 flex items-end justify-between border-b border-muted-foreground/50 text-sm font-medium text-primary">
                      {field.caseField.displayName}
                      {isStepsField && <StepLayoutToggle className="mb-0.5" />}
                    </div>
                    <FieldValueRenderer
                      fieldValue={fieldValue}
                      fieldType={field.caseField.type.type}
                      caseId={caseId.toString()}
                      template={{
                        caseFields: testcase.template.caseFields,
                      }}
                      fieldId={field.caseField.id}
                      session={session}
                      isEditMode={false}
                      isSubmitting={false}
                      control={undefined}
                      errors={undefined}
                      isRunMode={true}
                      stepsForDisplay={testcase.steps}
                      parameters={stepParameters}
                      hideStepLayoutToggle={isStepsField}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Linked Cases Panel */}
        <LinkedCasesPanel
          caseId={caseId}
          projectId={projectId}
          session={session}
          canManageLinks={canManageLinks}
        />

        {/* What this case covers, as context for the person executing it.
            Read-only on purpose: the execution surface answers "why am I
            running this," while linking and unlinking stay on the
            repository case detail where the case itself is edited. */}
        <LinkedRequirementsPanel
          caseId={caseId}
          projectId={projectId}
          readOnly
        />

        <CodePinsPanel caseId={caseId} projectId={projectId} readOnly />

        <TestResultHistory
          caseId={caseId}
          projectId={projectId}
          session={session}
          currentTestRunId={testRunId}
          focusCurrentRunResult={
            hasResultInRun || showResultRef ? resultFocusRequest : 0
          }
          focusResultId={showResultRef}
        />
      </Card>

      {selectedAttachmentIndex !== null && (
        <AttachmentsCarousel
          attachments={selectedAttachments}
          initialIndex={selectedAttachmentIndex}
          onClose={handleClose}
          canEdit={false} // TODO: Add canEdit
        />
      )}
      {showAddResultModal && testRunId && testRunCaseId && (
        <AddResultModal
          isOpen={showAddResultModal}
          onClose={handleAddResultModalClose}
          testRunId={testRunId}
          testRunCaseId={testRunCaseId}
          caseName={testcase.name}
          projectId={projectId}
          defaultStatusId={selectedStatusId || successStatus?.id?.toString()}
          validateOnOpen={escalatedForRequiredField}
          flipJustificationError={flipErrorOnOpen}
          issueOnFailureError={issueErrorOnOpen}
          steps={testcase.steps}
          configuration={testcase.testRunCases?.[0]?.testRun?.configuration}
          iterationId={activeIterationId}
          iterationLabel={activeIterationLabel}
          parameters={stepParameters}
        />
      )}
    </div>
  );
}
