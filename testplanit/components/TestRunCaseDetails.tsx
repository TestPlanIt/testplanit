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
  dependencyState,
  stepParameters,
  activeIterationId,
  activeIterationLabel,
  onEditCase,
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
  // submitTestRunResult uses a raw fetch call, so nothing invalidates for it.
  const invalidateAfterSubmit = () => invalidateAfterResultSubmit(queryClient);

  // Fetch permissions
  const {
    permissions: testRunResultPermissions,
    isLoading: isLoadingPermissions,
  } = useProjectPermissions(projectId, "TestRunResults");
  const canAddEditResults = testRunResultPermissions?.canAddEdit ?? false;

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
  const { data: requiredResultFieldAssignments } = useClientQueries(
    schema
  ).templateResultAssignment.useFindMany(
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
  const { data: statuses } = useClientQueries(schema).status.useFindMany({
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

  const defaultStatus = statuses?.[0];
  const successStatus = statuses?.find(
    (status: Status) => status.isSuccess === true
  );

  const displayStatus = currentStatus || automatedStatus || defaultStatus;
  if (!displayStatus) return null;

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

  const hasColor = (
    s: typeof displayStatus
  ): s is { id: number; name: string; color: { value: string } } => {
    return "color" in s && s.color !== undefined;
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
        attempt: 1,
        testRunCaseVersion: testcase.currentVersion,
        inProgressStateId: inProgressWorkflow?.id ?? null,
        iterationId: activeIterationId,
      });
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
  const isDisabled =
    isSubmitting ||
    isLoading ||
    isLoadingPermissions ||
    isTransitioning ||
    isCompleted ||
    isBlockedByDependency ||
    !canAddEditResults;
  const isNavigationDisabled =
    isSubmitting || isLoading || isLoadingPermissions || isTransitioning;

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
    <div className="h-full overflow-y-auto space-y-2 relative -ms-1">
      {isTransitioning && (
        <div className="absolute inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center">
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
            className="ms-4 me-12 mt-2 rounded-md border border-warning/50 bg-warning/15 px-3 py-2 text-sm text-foreground space-y-2"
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
      <div className="sticky top-0 z-20 flex justify-between items-center gap-2 bg-primary p-4">
        <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
          {testRunId && canAddEditResults && (
            <>
              {/* Case-level result buttons hide in iteration mode — those
                  controls live in IterationResultPanel above. */}
              {!activeIterationId && (
                <div className="flex items-center gap-2 shrink-0">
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
                                  attempt: 1,
                                  testRunCaseVersion: testcase.currentVersion,
                                  inProgressStateId:
                                    inProgressWorkflow?.id ?? null,
                                  iterationId: activeIterationId,
                                });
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
                                      ?.filter(
                                        (trc) => trc.order > currentCase.order
                                      )
                                      .sort((a, b) => a.order - b.order);

                                    const nextCase = nextCases?.[0];

                                    if (nextCase) {
                                      onNextCase(nextCase.repositoryCaseId);
                                    }
                                  }
                                }
                              } catch (error) {
                                console.error(
                                  "Error submitting result:",
                                  error
                                );
                                if (
                                  isPermissionDeniedSubmitResultError(error)
                                ) {
                                  toast.error(tCommon("errors.accessDenied"), {
                                    description: tCommon(
                                      "errors.resultSubmitPermissionDenied"
                                    ),
                                  });
                                } else if (
                                  isJustificationRequiredSubmitResultError(
                                    error
                                  )
                                ) {
                                  // Open the full modal pre-set to this status
                                  // with the justification error shown inline.
                                  setSelectedStatusId(status.id.toString());
                                  setFlipErrorOnOpen(true);
                                  setShowAddResultModal(true);
                                } else if (
                                  isIssueRequiredOnFailureSubmitResultError(
                                    error
                                  )
                                ) {
                                  // Failure status needs a linked issue: open
                                  // the modal pre-set so the tester links one.
                                  setSelectedStatusId(status.id.toString());
                                  setIssueErrorOnOpen(true);
                                  setShowAddResultModal(true);
                                } else if (
                                  isDependenciesNotPassedSubmitResultError(
                                    error
                                  )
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
                                    description: tCommon(
                                      "errors.somethingWentWrong"
                                    ),
                                  });
                                }
                              } finally {
                                setIsSubmitting(false);
                              }
                            }}
                            className="flex items-center cursor-pointer"
                          >
                            <div
                              className="w-3 h-3 rounded-full me-2"
                              style={{
                                backgroundColor:
                                  status.color?.value || "#B1B2B3",
                              }}
                            />
                            <span className="flex-1">{status.name}</span>
                            {status.isSuccess && (
                              <CheckCircle className="h-4 w-4 ms-2 text-muted-foreground" />
                            )}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              )}
              <div className="min-w-[200px] max-w-[300px]">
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
          <div className="flex items-center gap-2 shrink-0 me-8">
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
              <TooltipContent>{tCommon("actions.previousCase")}</TooltipContent>
            </Tooltip>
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
      <div className="flex justify-between items-center px-4">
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
            <Badge className="flex items-center gap-1 text-sm mt-1 w-fit">
              <Combine className="w-4 h-4 shrink-0" />
              <span>{testcase.testRunCases[0].testRun.configuration.name}</span>
            </Badge>
          )}
          {currentStatus && automatedStatus && (
            <div
              className="flex items-center gap-1.5 text-xs text-muted-foreground mt-1"
              data-testid="latest-automated-result"
            >
              <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{tCommon("ui.latestAutomatedResult")}:</span>
              <span
                className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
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
              className="inline-flex items-center gap-2 h-8 px-3 rounded-md border bg-muted/50 text-sm"
              data-testid="case-status-readonly"
              title="Case status is computed from iteration results"
            >
              <div
                className="w-3 h-3 rounded-full"
                style={{
                  backgroundColor: hasColor(displayStatus)
                    ? displayStatus.color.value
                    : "#B1B2B3",
                }}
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
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    disabled={isDisabled}
                    className="h-8 bg-transparent hover:bg-muted justify-start"
                  >
                    <div className="flex items-center space-x-1 whitespace-nowrap">
                      <div
                        className="w-3 h-3 rounded-full"
                        style={{
                          backgroundColor: hasColor(displayStatus)
                            ? displayStatus.color.value
                            : "#B1B2B3",
                        }}
                      />
                      <div>{displayStatus.name}</div>
                    </div>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-[140px]">
                  {statuses?.map((statusOption) => (
                    <DropdownMenuItem
                      key={statusOption.id}
                      disabled={isDisabled}
                      onClick={() =>
                        handleStatusChange(statusOption.id.toString())
                      }
                      className={`flex items-center cursor-pointer ${
                        statusOption.id === displayStatus.id ? "bg-muted" : ""
                      }`}
                    >
                      <div
                        className="w-3 h-3 rounded-full me-2"
                        style={{
                          backgroundColor:
                            statusOption.color?.value || "#B1B2B3",
                        }}
                      />
                      <span className="flex-1">{statusOption.name}</span>
                      {statusOption.id === displayStatus.id && (
                        <Check className="h-4 w-4 ms-2 text-muted-foreground" />
                      )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )
          )}
        </div>
      </div>
      <Card
        className="p-4 space-y-4 border-none rounded-none ms-1"
        shadow="none"
      >
        <div className="flex justify-between">
          <div className="space-y-4">
            {testcase.state && (
              <div className="flex items-center gap-2">
                <DynamicIcon
                  name={testcase.state.icon?.name as IconName}
                  className="w-6 h-6 shrink-0"
                  color={testcase.state.color?.value}
                />
                <span>{testcase.state.name}</span>
              </div>
            )}
          </div>

          <div className="space-y-4">
            {testcase.template && (
              <div className="flex items-center gap-2">
                <LayoutTemplate className="w-6 h-6 shrink-0" />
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
                  <span className="font-semibold text-sm">
                    {tCommon("fields.estimate")}:
                  </span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="text-muted-foreground text-sm flex items-center gap-1 cursor-default">
                        <Clock className="w-4 h-4" />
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
                  <span className="font-semibold text-sm">
                    {tCommon("fields.forecast")}:
                  </span>
                  <span className="text-muted-foreground text-sm flex items-center gap-1">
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
            <div className="flex gap-2 items-center">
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
                    <div className="flex items-end justify-between font-medium text-sm text-primary border-b mb-1 border-muted-foreground/50">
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
