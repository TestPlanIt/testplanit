import { useGenerateRunIterations } from "~/hooks/useGenerateRunIterations";
import { addCasesToRun } from "~/lib/runs/addCasesToRun";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import {
  StepLayoutToggle,
  stepLayoutClasses,
} from "@/components/steps/StepLayoutToggle";
import { useStepLayout } from "~/hooks/useStepLayout";
import { cn } from "~/utils";
import { AttachmentsCarousel } from "@/components/AttachmentsCarousel";
import { DateFormatter } from "@/components/DateFormatter";
import { formatSeconds } from "@/components/DurationDisplay";
import LoadingSpinner from "@/components/LoadingSpinner";
import { RelativeTimeTooltip } from "@/components/RelativeTimeTooltip";
import StatusDisplay from "@/components/StatusDisplay";
import { AttachmentsListDisplay } from "@/components/tables/AttachmentsListDisplay";
import { IssuesListDisplay } from "@/components/tables/IssuesListDisplay";
import { UserNameCell } from "@/components/tables/UserNameCell";
import { TestRunNameDisplay } from "@/components/TestRunNameDisplay";
import TextFromJson from "@/components/TextFromJson";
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
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { PanelCollapseToggle } from "@/components/PanelCollapseToggle";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { Attachments, Issue } from "~/zenstack/models";
import type { JsonValue } from "@zenstackhq/orm";
import { useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  ChartLine,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Combine,
  History,
  Layers,
  LinkHorizontal,
  LinkIcon,
  ListOrdered,
  Lock,
  Pencil,
  PlayCircle,
  PlusSquare,
  SearchCheck,
  Trash,
  SquareStack,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { emptyEditorContent } from "~/app/constants";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { ensureTipTapJSON } from "~/utils/tiptapConversion";
import { EditResultModal } from "~/app/[locale]/projects/repository/[projectId]/EditResultModal";
import FieldValueRenderer from "~/app/[locale]/projects/repository/[projectId]/[caseId]/FieldValueRenderer";
import { usePanelCollapsed } from "~/hooks/usePanelCollapsed";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { useVirtualizedInfiniteList } from "~/hooks/useVirtualizedInfiniteList";
import { BASE_PATH } from "~/lib/basePath";
import { resolveEffectiveWindowSeconds } from "~/lib/services/editWindow";
import { Link, useRouter } from "~/lib/navigation";
import { getDateFnsLocale } from "~/utils/locales";
import { resultLinkPath } from "~/utils/runCaseSelection";
import { sortStepResults } from "~/utils/sortStepResults";
import { isAutomatedCaseSource } from "~/utils/testResultTypes";
import ReadOnlyRichText from "./tiptap/ReadOnlyRichText";

// Define unified result types
interface UnifiedTestResultBase {
  displayId: string; // For UI keys, e.g., "manual-123", "junit-456", "pending-789"
  sourceType: "manual" | "junit" | "pending";
  executedAt: Date; // Key for sorting
  status: { name: string; color?: { value: string } };
  elapsed?: number | null; // Total duration for display
  attachments?: Attachments[];
  issues?: Issue[];
  isPending: boolean;
  associatedTestRun?: {
    id: number;
    name: string;
    milestone?: { name: string } | null;
    isCompleted: boolean;
    isDeleted: boolean;
    configurationGroupId?: number | null;
    configuration?: { id: number; name: string } | null;
  };
  associatedTestRunCaseId?: number; // TestRunCases.id, for manual/pending
}

interface ManualTestResult extends UnifiedTestResultBase {
  sourceType: "manual";
  originalDbId: number; // TestRunResults.id
  testRunCaseVersion: number;
  executedBy: { id: string; name: string };
  editedBy?: { id: string; name: string } | null;
  editedAt?: Date | null;
  attempt: number;
  resultFieldValues?: { id: number }[];
  /**
   * Row-level presence flag only: `{ id }` when the result was recorded
   * against an iteration (drives the SquareStack icon column), `null` for
   * non-parameterized cases. The iteration's label/values/schema render in
   * the expanded panel, which lazy-fetches them on expand.
   */
  iteration?: { id: number } | null;
  /**
   * Elapsed-only step rows: the duration column sums these into the row
   * total. Full step content/evidence is lazy-fetched on expand
   * (ManualResultExpandedDetails), keeping the eager history query slim.
   */
  stepResults?: Array<{ elapsed: number | null }>;
}

/** Full per-step detail, lazy-fetched when a manual result row expands. */
interface StepResultDetail {
  id: number;
  status: { name: string; color: { value: string } };
  notes: JsonValue;
  evidence: JsonValue;
  elapsed: number | null;
  sharedStepItemId?: number | null;
  step: {
    id: number;
    step: JsonValue;
    expectedResult: JsonValue;
    sharedStepGroupId?: number | null;
    sharedStepGroup?: { name: string | null } | null;
  };
  issues?: Issue[];
}

interface JUnitTestResultInfo extends UnifiedTestResultBase {
  sourceType: "junit";
  originalDbId: number; // JUnitTestResult.id
  executedBy: { id: string; name: string }; // from JUnitTestResult.createdBy
  file?: string;
  line?: number;
  assertions?: number;
  message?: string;
  type?: string;
  testSuiteName?: string; // from JUnitTestResult.testSuite.name
}

interface PendingTestResult extends UnifiedTestResultBase {
  sourceType: "pending";
  executedBy: { id: string; name: string }; // Placeholder
}

type UnifiedTestResult =
  ManualTestResult | JUnitTestResultInfo | PendingTestResult;

/**
 * Above this many rows the history table virtualizes: an automated case can
 * accumulate thousands of attempt rows, and mounting them all eats browser
 * memory. Smaller histories keep rendering in full, unchanged.
 */
const VIRTUALIZE_THRESHOLD = 50;

interface TestResultHistoryProps {
  caseId: number;
  projectId?: number;
  session?: any; // We'll use any for now since we don't have the full session type
  /**
   * Set when rendered from a test run page: rows belonging to this run get
   * the current-run highlight (accent bar + tint + "Current" badge) so the
   * user can spot the run they are viewing in the history. Unset on the
   * repository case page, where no run is "current".
   */
  currentTestRunId?: number;
  /**
   * A counter of requests to show a result: the current run's latest one,
   * unless `focusResultId` names another. Each new value above zero opens
   * this card if it is collapsed, expands that result and brings it into
   * view.
   */
  focusCurrentRunResult?: number;
  /**
   * The one saved result a request is for, as its row is keyed (`manual-12`,
   * `junit-7`). A result that is not in the history is not replaced by
   * another one.
   */
  focusResultId?: string | null;
}

/**
 * How long a result brought into view is kept there. The panels above the
 * history load on their own and push it down as they arrive, and its own
 * details open below it.
 */
const FOCUS_HOLD_MS = 2000;
const READER_INPUT_EVENTS = [
  "wheel",
  "touchstart",
  "pointerdown",
  "keydown",
] as const;

/**
 * Brings the row to the top of each scroll area it sits in, below that area's
 * scroll padding. Inside a fixed panel (the run page's sheet) only the panel's
 * own scroll areas move: `scrollIntoView` would scroll the page behind it as
 * well.
 */
function scrollRowToTop(row: HTMLElement): void {
  for (let area = row.parentElement; area; area = area.parentElement) {
    const style = window.getComputedStyle(area);
    if (
      /(auto|scroll)/.test(style.overflowY) &&
      area.scrollHeight > area.clientHeight
    ) {
      const padding = parseFloat(style.scrollPaddingTop) || 0;
      area.scrollTop +=
        row.getBoundingClientRect().top -
        area.getBoundingClientRect().top -
        padding;
    }
    if (style.position === "fixed") return;
  }
  row.scrollIntoView?.({ block: "start" });
}

/**
 * Scrolls the row to the top of its scroll area and keeps it there until the
 * hold runs out or the reader scrolls, clicks or types. Returns a function
 * that ends the hold early.
 */
function holdRowInView(findRow: () => HTMLElement | null): () => void {
  let stopped = false;
  let frame = 0;
  const deadline = Date.now() + FOCUS_HOLD_MS;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    READER_INPUT_EVENTS.forEach((name) =>
      window.removeEventListener(name, stop, true)
    );
  };
  const tick = () => {
    if (stopped) return;
    const row = findRow();
    if (row) scrollRowToTop(row);
    if (Date.now() < deadline) {
      frame = requestAnimationFrame(tick);
    } else {
      stop();
    }
  };
  READER_INPUT_EVENTS.forEach((name) =>
    window.addEventListener(name, stop, { capture: true, passive: true })
  );
  tick();
  return stop;
}

const AddToTestRunDropdown = React.memo(function AddToTestRunDropdown({
  caseId,
  projectId,
}: {
  caseId: number;
  projectId: number;
}) {
  const tCommon = useTranslations("common");
  const tRunComposition = useTranslations("runs.composition");
  const tCases = useTranslations("repository.cases");
  const queryClient = useQueryClient();
  const { data: testRuns } = useClientQueries(schema).testRuns.useFindMany({
    where: {
      AND: [
        { projectId: Number(projectId) },
        { isCompleted: false },
        { isDeleted: false },
        {
          NOT: {
            testCases: {
              some: {
                repositoryCaseId: caseId,
                isDeleted: false,
              },
            },
          },
        },
      ],
    },
    include: {
      configuration: {
        select: {
          id: true,
          name: true,
        },
      },
    },
    orderBy: { name: "asc" },
  });

  const generateRunIterations = useGenerateRunIterations();

  const handleAddToTestRun = async (testRunId: number, isLocked: boolean) => {
    // A composition-locked run's case set is frozen — the create would be
    // rejected by the policy/DB guard (422). Stop early with a clear message.
    if (isLocked) {
      toast.error(tRunComposition("addBlocked"));
      return;
    }
    try {
      const { skipped } = await addCasesToRun(testRunId, [caseId]);
      if (skipped > 0) {
        toast.error(tCases("addToRunDraftBlocked"));
        return;
      }
      await generateRunIterations({
        id: testRunId,
        name: testRuns?.find((run) => run.id === testRunId)?.name ?? "",
      });

      // Invalidate the queries to refresh the data
      await queryClient.invalidateQueries({ queryKey: ["testRuns"] });
      toast.success(tCommon("actions.addedToTestRun"), {
        description: tCommon("actions.addedToTestRunDescription"),
      });
    } catch (error) {
      console.error("Error adding test case to test run:", error);
      toast.error(tCommon("errors.error"), {
        description: tCommon("errors.somethingWentWrong"),
      });
    }
  };

  if (!testRuns?.length) {
    return (
      <DropdownMenuLabel>
        {tCommon("actions.noAvailableTestRuns")}
      </DropdownMenuLabel>
    );
  }

  return (
    <>
      {testRuns.map((testRun) => (
        <DropdownMenuItem
          key={testRun.id}
          onClick={() =>
            handleAddToTestRun(
              testRun.id,
              !!(testRun as any).compositionLockedAt
            )
          }
          className="flex items-center"
        >
          <PlayCircle className="me-1 h-4 w-4 shrink-0" />
          <span className="truncate">{testRun.name}</span>
          {(testRun as any).configurationGroupId && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="ms-1 shrink-0">
                  <Combine className="h-3 w-3 text-muted-foreground" />
                </span>
              </TooltipTrigger>
              <TooltipContent>
                <p className="text-background/50">
                  {tCommon("labels.multiConfiguration")}
                </p>
                {testRun.configuration && (
                  <p className="flex text-xs text-background">
                    <Combine className="me-1 h-3 w-3 shrink-0" />
                    {testRun.configuration.name}
                  </p>
                )}
              </TooltipContent>
            </Tooltip>
          )}
          {(testRun as any).compositionLockedAt && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="ms-1 shrink-0">
                  <Lock className="h-3 w-3 text-muted-foreground" />
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {tCommon("labels.compositionLocked")}
              </TooltipContent>
            </Tooltip>
          )}
        </DropdownMenuItem>
      ))}
    </>
  );
});

// Component to display result field values
const ResultFieldValuesDisplay = ({
  // Renamed to avoid conflict if original is kept
  resultId,
  hasStepResults,
  session,
}: {
  resultId: number;
  hasStepResults: boolean;
  session: any;
}) => {
  const tCommon = useTranslations("common");

  const { data: fieldValues, isLoading } = useClientQueries(
    schema
  ).resultFieldValues.useFindMany(
    {
      where: {
        testRunResultsId: resultId,
      },
      include: {
        field: {
          include: {
            type: true,
            fieldOptions: {
              include: {
                fieldOption: {
                  include: {
                    icon: true,
                    iconColor: true,
                  },
                },
              },
            },
          },
        },
      },
    },
    {
      enabled: !!resultId,
    }
  );

  if (isLoading) {
    return (
      <div className="px-4 py-6">
        <LoadingSpinner className="h-6" />
      </div>
    );
  }

  if (!fieldValues || fieldValues.length === 0) {
    if (!hasStepResults) {
      return (
        <div className="px-4 py-2 text-sm text-muted-foreground">
          {tCommon("status.noCustomFieldData")}
        </div>
      );
    }
    return null;
  }

  return (
    <div className="space-y-4 px-4 py-2">
      {fieldValues.map((fieldValue) => (
        <div key={fieldValue.id} className="flex flex-col">
          <span className="text-xs font-medium text-muted-foreground">
            {fieldValue.field.displayName}
          </span>
          <div className="mt-1 text-sm">
            <FieldValueRenderer
              fieldValue={fieldValue.value}
              fieldType={fieldValue.field.type.type}
              caseId={resultId.toString()} // resultId is numeric, convert to string for caseId prop
              template={{
                caseFields: [
                  {
                    caseField: {
                      ...fieldValue.field,
                      fieldOptions: fieldValue.field.fieldOptions.map((fo) => ({
                        fieldOption: fo.fieldOption,
                      })),
                    },
                  },
                ],
              }}
              fieldId={fieldValue.field.id}
              session={session} // Pass session along
              isEditMode={false}
              isSubmitting={false}
              control={null}
              errors={null}
            />
          </div>
        </div>
      ))}
    </div>
  );
};

// Add a component to display step results
const StepResultsDisplay = ({
  stepResults,
  projectId,
  resultId,
}: {
  stepResults: StepResultDetail[];
  projectId: number;
  resultId: number;
}) => {
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const tRepository = useTranslations("repository"); // For repository level translations

  const { layout: stepLayout, isSideBySide } = useStepLayout();

  if (!stepResults || stepResults.length === 0) {
    return null;
  }

  const renderedSharedGroupIds = new Set<number>();
  let stepCounter = 0; // Initialize step counter

  return (
    <div
      className={cn("px-4 py-2", stepLayoutClasses.container)}
      data-step-layout={stepLayout}
    >
      <div className="mb-2 flex items-center justify-between text-xs font-medium text-muted-foreground">
        {tCommon("fields.steps")}
        <StepLayoutToggle />
      </div>
      <div className="space-y-4">
        {stepResults.map((stepResult, index) => {
          // Handle shared step group
          if (stepResult.step.sharedStepGroupId) {
            if (
              !renderedSharedGroupIds.has(stepResult.step.sharedStepGroupId)
            ) {
              // This specific shared group's header hasn't been rendered yet.
              // Render the header and the list of its items.
              renderedSharedGroupIds.add(stepResult.step.sharedStepGroupId);
              stepCounter++; // Increment for shared group header
              return (
                <div
                  key={`result-${resultId}-shared-group-${stepResult.step.sharedStepGroupId}`}
                >
                  <div className="mb-1 flex items-center truncate font-bold">
                    <div className="flex items-center">
                      <Layers
                        size={16}
                        className="me-2 shrink-0 text-primary"
                      />
                      {tCommon("fields.step")} {stepCounter} -{" "}
                      {stepResult.step.sharedStepGroup?.name ||
                        tCommon("fields.steps")}
                      <span className="ms-1 text-xs text-muted-foreground">
                        {tRepository("steps.sharedGroupSuffix")}
                      </span>
                    </div>
                  </div>
                  <RenderSharedGroupInHistoryList
                    sharedStepGroupId={stepResult.step.sharedStepGroupId}
                    placeholderStepId={stepResult.step.id} // ID of the Step that is the placeholder
                    testRunResultId={resultId}
                    allStepResultsForRun={stepResults}
                    projectId={projectId}
                  />
                </div>
              );
            } else {
              // This shared group's header was already rendered.
              // Individual item results are handled by RenderSharedGroupInHistoryList.
              // Don't render anything additional for this stepResult in the main loop.
              return null;
            }
          } else {
            // This is a regular step (not part of any shared group). Render it.
            stepCounter++; // Increment for regular step
            let stepContent;
            try {
              stepContent =
                typeof stepResult.step.step === "string"
                  ? JSON.parse(stepResult.step.step)
                  : stepResult.step.step;
            } catch {
              // console.warn("Error parsing step content:", error);
              stepContent = emptyEditorContent;
            }

            let expectedResultContent;
            try {
              expectedResultContent = stepResult.step.expectedResult
                ? typeof stepResult.step.expectedResult === "string"
                  ? JSON.parse(stepResult.step.expectedResult)
                  : stepResult.step.expectedResult
                : emptyEditorContent;
            } catch {
              expectedResultContent = emptyEditorContent;
            }

            return (
              <div
                key={`result-${resultId}-step-${stepResult.id}-${index}`}
                className="space-y-2 rounded-lg border p-4"
              >
                <div
                  className={cn(
                    "flex items-center justify-between",
                    // Side by side, the header mirrors the two columns below
                    // so the expected result label sits over its own box.
                    isSideBySide && "@2xl:grid @2xl:grid-cols-2 @2xl:gap-2"
                  )}
                >
                  <div className="flex items-center gap-2 text-sm font-bold">
                    <ListOrdered className="h-4 w-4 shrink-0" />
                    {tCommon("fields.step")} {stepCounter}
                  </div>
                  <div className="flex min-w-0 items-center justify-between">
                    {isSideBySide && (
                      <div className="hidden ps-2 text-xs text-muted-foreground @2xl:block">
                        {tCommon("fields.expectedResult")}
                      </div>
                    )}
                    <StatusDisplay
                      variant="filled"
                      name={stepResult.status.name}
                      color={stepResult.status.color.value}
                      className="ms-auto shrink-0"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <div
                    className={cn(
                      "gap-2",
                      stepLayoutClasses.pair(isSideBySide)
                    )}
                  >
                    <div className="min-w-0 rounded-lg bg-muted/30 p-2">
                      <ReadOnlyRichText
                        content={stepContent as object}
                        className="prose-sm"
                      />
                    </div>
                    <div className="min-w-0 rounded-lg bg-muted/30 p-2">
                      <div
                        className={cn(
                          "mb-1 text-xs text-muted-foreground",
                          stepLayoutClasses.stackedOnly(isSideBySide)
                        )}
                      >
                        {tCommon("fields.expectedResult")}
                      </div>
                      <ReadOnlyRichText
                        content={expectedResultContent as object}
                        className="prose-sm"
                      />
                    </div>
                  </div>
                  {stepResult.notes && !isTiptapEmpty(stepResult.notes) && (
                    <div className="rounded-lg bg-muted/30 p-2">
                      <div className="mb-1 text-xs text-muted-foreground">
                        {tCommon("actions.resultDetails")}
                      </div>
                      <ReadOnlyRichText
                        content={ensureTipTapJSON(stepResult.notes)}
                        className="prose-sm"
                      />
                    </div>
                  )}
                  {stepResult.elapsed && stepResult.elapsed > 0 && (
                    <div className="mt-2 text-xs text-muted-foreground">
                      {tCommon("fields.elapsed")}:{" "}
                      {formatSeconds(stepResult.elapsed, locale)}
                    </div>
                  )}
                  {/* Display issues for the step */}
                  {stepResult.issues && stepResult.issues.length > 0 && (
                    <div className="mt-2">
                      <IssuesListDisplay
                        issues={stepResult.issues.map((issue) => ({
                          ...issue,
                          projectIds: [projectId],
                        }))}
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          }
        })}
      </div>
    </div>
  );
};

// New component to render items of a shared step group in history
const RenderSharedGroupInHistoryList: React.FC<{
  sharedStepGroupId: number;
  placeholderStepId: number;
  testRunResultId: number;
  allStepResultsForRun: StepResultDetail[];
  projectId: number;
}> = ({
  sharedStepGroupId,
  placeholderStepId,
  testRunResultId,
  allStepResultsForRun,
  projectId,
}) => {
  const tRepository = useTranslations("repository");
  const tCommon = useTranslations("common");
  const locale = useLocale();

  const { data: items, isLoading } = useClientQueries(
    schema
  ).sharedStepItem.useFindMany(
    {
      where: {
        sharedStepGroupId,
        sharedStepGroup: { isDeleted: false },
      },
      orderBy: { order: "asc" },
    },
    { enabled: !!sharedStepGroupId }
  );

  if (isLoading) {
    return (
      <div className="ms-4 border-s border-dashed py-4 ps-4">
        <LoadingSpinner className="h-6" />
      </div>
    );
  }

  if (!items || items.length === 0) {
    return (
      <div className="ms-4 border-s border-dashed py-1 ps-4 text-sm text-muted-foreground">
        {tRepository("steps.noStepsInSharedGroup")}
      </div>
    );
  }

  return (
    <ol className="ms-4 w-full list-decimal overflow-hidden border-s border-dashed ps-8 pe-4">
      {items.map((item, itemIndex) => {
        const stepContentString = item.step
          ? typeof item.step === "string"
            ? item.step
            : JSON.stringify(item.step)
          : JSON.stringify(emptyEditorContent);

        const expectedResultString = item.expectedResult
          ? typeof item.expectedResult === "string"
            ? item.expectedResult
            : JSON.stringify(item.expectedResult)
          : JSON.stringify(emptyEditorContent);

        // Find the result for this specific shared item within this specific test run result
        const itemResult = allStepResultsForRun.find(
          (sr) =>
            sr.sharedStepItemId === item.id &&
            sr.step.id === placeholderStepId &&
            sr.id !== 0 // sr.id !==0 is a temporary fix for a potential data issue
        );

        return (
          <li
            key={`result-${testRunResultId}-shared-${sharedStepGroupId}-item-${item.id || itemIndex}`}
            className="mb-4 rounded-md border bg-muted/20 p-4"
          >
            <div className="flex items-start justify-between">
              <div>
                <div className="truncate font-semibold">
                  <TextFromJson
                    jsonString={stepContentString}
                    room={`shared-history-list-${sharedStepGroupId}-item-${item.id || itemIndex}-step`}
                  />
                </div>
                <div className="mt-1 flex items-center gap-1 truncate text-sm text-muted-foreground">
                  <SearchCheck className="h-4 w-4 shrink-0" />
                  <TextFromJson
                    jsonString={expectedResultString}
                    room={`shared-history-list-${sharedStepGroupId}-item-${item.id || itemIndex}-expected`}
                  />
                </div>
              </div>
              {itemResult && (
                <StatusDisplay
                  variant="filled"
                  name={itemResult.status.name}
                  color={itemResult.status.color.value}
                  className="ms-2 shrink-0"
                />
              )}
            </div>
            {itemResult?.notes && !isTiptapEmpty(itemResult.notes) && (
              <div className="mt-2 rounded-md bg-background p-2">
                <div className="mb-1 text-xs text-muted-foreground">
                  {tCommon("actions.resultDetails")}
                </div>
                <ReadOnlyRichText
                  content={ensureTipTapJSON(itemResult.notes)}
                  className="prose-sm"
                />
              </div>
            )}
            {itemResult?.elapsed && itemResult.elapsed > 0 && (
              <div className="mt-1 text-xs text-muted-foreground">
                {tCommon("fields.elapsed")}:{" "}
                {formatSeconds(itemResult.elapsed, locale)}
              </div>
            )}
            {/* Display issues for the shared step item */}
            {itemResult?.issues && itemResult.issues.length > 0 && (
              <div className="mt-2">
                <IssuesListDisplay
                  issues={itemResult.issues.map((issue) => ({
                    ...issue,
                    projectIds: [projectId],
                  }))}
                />
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
};

// Heavy expanded-panel payload for a manual result — Tiptap notes, the full
// iteration snapshot, and step results with content/evidence. Mounted inside
// CollapsibleContent, which unmounts closed panels, so this fetches only when
// the row is actually expanded and the eager history query stays row-slim.
const ManualResultExpandedDetails = ({
  result,
  activeProjectId,
  session,
}: {
  result: ManualTestResult;
  activeProjectId: number;
  session: any;
}) => {
  const tCommon = useTranslations("common");
  const tParams = useTranslations("parameters");
  // Read Sensitive on Test Run Result Restricted Fields, in this project.
  const { permissions: restrictedResultPermissions } = useProjectPermissions(
    activeProjectId,
    "TestRunResultRestrictedFields"
  );
  const viewerCanReadSensitive =
    restrictedResultPermissions?.canReadSensitive ??
    session?.user?.access === "ADMIN";

  const { data: details, isLoading } = useClientQueries(
    schema
  ).testRunResults.useFindUnique({
    where: { id: result.originalDbId },
    select: {
      notes: true,
      iteration: {
        select: {
          id: true,
          label: true,
          rowIndex: true,
          valuesJson: true,
          testRunCase: {
            select: {
              dataSetSnapshot: { select: { parametersJson: true } },
            },
          },
        },
      },
      stepResults: {
        select: {
          id: true,
          sharedStepItemId: true,
          stepStatus: {
            select: { name: true, color: { select: { value: true } } },
          },
          notes: true,
          evidence: true,
          elapsed: true,
          step: {
            select: {
              id: true,
              order: true,
              step: true,
              expectedResult: true,
              sharedStepGroupId: true,
              sharedStepGroup: { select: { name: true } },
            },
          },
          sharedStepItem: { select: { order: true } },
          issues: {
            include: {
              integration: {
                select: { id: true, provider: true, name: true },
              },
            },
          },
        },
        where: { isDeleted: false },
      },
    },
  }) as any;

  if (isLoading) {
    return (
      <div className="px-4 py-6">
        <LoadingSpinner className="h-6" />
      </div>
    );
  }

  const stepResults: StepResultDetail[] = sortStepResults(
    (details?.stepResults ?? []) as any[]
  ).map((stepResItem) => ({ ...stepResItem, status: stepResItem.stepStatus }));

  // Flatten the snapshot's parametersJson onto the iteration so the
  // parameter-values table doesn't traverse testRunCase.dataSetSnapshot.
  const iteration = details?.iteration
    ? {
        id: details.iteration.id as number,
        label: details.iteration.label as string | null,
        rowIndex: details.iteration.rowIndex as number,
        valuesJson: details.iteration.valuesJson as JsonValue,
        parameterSchema: Array.isArray(
          details.iteration.testRunCase?.dataSetSnapshot?.parametersJson
        )
          ? (
              details.iteration.testRunCase.dataSetSnapshot
                .parametersJson as Array<Record<string, unknown>>
            )
              .filter(
                (p) => p && typeof p === "object" && typeof p.name === "string"
              )
              .map((p) => ({
                name: String(p.name),
                type: typeof p.type === "string" ? p.type : "STRING",
                sensitive: p.sensitive === true,
              }))
          : [],
      }
    : null;

  return (
    <>
      {/* Parameter values block — per-result iteration parameter values
          from TestRunCaseIteration.valuesJson against the snapshot's
          parameter schema. Sensitive values redact for non-admin viewers
          (defense-in-depth client gate; server audit boundary is the
          source of truth). */}
      {iteration && (
        <div className="mb-2 space-y-1 rounded-md border bg-muted/50 px-4 py-2 text-xs">
          <div className="flex items-center gap-1 font-semibold text-primary">
            <SquareStack className="h-3 w-3" aria-hidden />
            {tParams("iterationResultLabelHeading") +
              ` ${iteration.rowIndex + 1}`}
            {iteration.label && (
              <span className="font-normal text-muted-foreground">
                {": "}
                {iteration.label}
              </span>
            )}
          </div>
          {iteration.parameterSchema.length > 0 && (
            <table className="mt-1 w-full text-start">
              <thead>
                <tr className="border-b">
                  <th className="py-1 pe-4 font-medium">
                    {tParams("iterationIssueTableHeaderParameter")}
                  </th>
                  <th className="py-1 font-medium">
                    {tCommon("fields.value")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {iteration.parameterSchema.map((p) => {
                  const raw = ((iteration.valuesJson as Record<
                    string,
                    unknown
                  > | null) ?? {})[p.name];
                  const canSee = !p.sensitive || viewerCanReadSensitive;
                  let display: string;
                  if (!canSee) {
                    display = "••••••";
                  } else if (raw === null || raw === undefined || raw === "") {
                    display = tParams("iterationResultNoValue");
                  } else if (typeof raw === "string") {
                    display = raw;
                  } else {
                    try {
                      display = JSON.stringify(raw);
                    } catch {
                      display = String(raw);
                    }
                  }
                  return (
                    <tr key={p.name}>
                      <td className="py-1 pe-4 font-mono">
                        {"@"}
                        {p.name}
                      </td>
                      <td className="py-1 break-all">{display}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
      {details?.notes && !isTiptapEmpty(details.notes) && (
        <div>
          <div className="px-4 text-xs text-muted-foreground">
            {tCommon("actions.resultDetails")}
          </div>
          <div className="px-4">
            <ReadOnlyRichText
              content={ensureTipTapJSON(details.notes)}
              className="h-auto"
            />
          </div>
        </div>
      )}
      <ResultFieldValuesDisplay
        resultId={result.originalDbId}
        hasStepResults={stepResults.length > 0}
        session={session}
      />
      {stepResults.length > 0 && (
        <div>
          <StepResultsDisplay
            stepResults={stepResults}
            projectId={activeProjectId}
            resultId={result.originalDbId}
          />
        </div>
      )}
    </>
  );
};

// Raw-log payload for an automated result (JUnit content / system output) —
// these strings dominate the eager query's payload on automated cases with
// long histories, so they load per result on expand.
const JUnitResultExpandedDetails = ({
  result,
}: {
  result: JUnitTestResultInfo;
}) => {
  const tCommon = useTranslations("common");

  const { data: details, isLoading } = useClientQueries(
    schema
  ).jUnitTestResult.useFindUnique({
    where: { id: result.originalDbId },
    select: { content: true, systemOut: true, systemErr: true },
  });

  if (isLoading) {
    return (
      <div className="px-4 py-6">
        <LoadingSpinner className="h-6" />
      </div>
    );
  }

  return (
    <>
      {details?.content && (
        <div className="px-4 py-2">
          <div className="text-xs text-muted-foreground">
            {tCommon("fields.notes")}
          </div>
          <pre className="mt-1 rounded border bg-background p-2 text-sm wrap-break-word whitespace-pre-wrap">
            {details.content}
          </pre>
        </div>
      )}
      <div className="mt-2 space-y-1 rounded-md border bg-muted/50 px-4 py-2 text-xs">
        <div className="font-semibold text-primary">
          {tCommon("actions.automated.details")}
        </div>
        {result.testSuiteName && (
          <div>
            <span className="font-medium">
              {tCommon("actions.automated.testSuite")}
            </span>{" "}
            {result.testSuiteName}
          </div>
        )}
        {result.type && (
          <div>
            <span className="font-medium">{tCommon("fields.type") + ":"}</span>{" "}
            {result.type}
          </div>
        )}
        {result.message && (
          <div>
            <span className="font-medium">
              {tCommon("actions.automated.message") + ":"}
            </span>{" "}
            {result.message}
          </div>
        )}
        {result.file && (
          <div>
            <span className="font-medium">{tCommon("file") + ":"}</span>{" "}
            {result.file}
          </div>
        )}
        {typeof result.line === "number" && (
          <div>
            <span className="font-medium">
              {tCommon("actions.automated.line") + ":"}
            </span>{" "}
            {result.line}
          </div>
        )}
        {typeof result.assertions === "number" && (
          <div>
            <span className="font-medium">
              {tCommon("fields.assertions") + ":"}
            </span>{" "}
            {result.assertions}
          </div>
        )}
        {details?.systemOut && (
          <div>
            <span className="font-medium">
              {tCommon("fields.systemOutput") + ":"}
            </span>
            <pre className="mt-1 max-h-40 overflow-auto rounded border bg-background p-2 wrap-break-word whitespace-pre-wrap">
              {details.systemOut}
            </pre>
          </div>
        )}
        {details?.systemErr && (
          <div>
            <span className="font-medium">
              {tCommon("fields.systemError") + ":"}
            </span>
            <pre className="mt-1 max-h-40 overflow-auto rounded border bg-background p-2 wrap-break-word whitespace-pre-wrap">
              {details.systemErr}
            </pre>
          </div>
        )}
      </div>
    </>
  );
};

/**
 * The history's queries are the heaviest on the case page, so while the panel
 * is collapsed only its header renders and none of them run.
 */
export default function TestResultHistory(props: TestResultHistoryProps) {
  const tCases = useTranslations("repository.cases");
  const { collapsed, toggle, hydrated } = usePanelCollapsed(
    "test-result-history"
  );
  const collapseToggle = (
    <PanelCollapseToggle
      collapsed={collapsed}
      onToggle={toggle}
      testId="result-history-collapse-toggle"
    />
  );

  // A request for the current run's result opens a collapsed card, once per
  // request: the reader can collapse it again afterwards.
  const focusRequest = props.focusCurrentRunResult ?? 0;
  const openedForFocusRef = useRef(0);
  useEffect(() => {
    if (!hydrated || !focusRequest) return;
    if (openedForFocusRef.current === focusRequest) return;
    openedForFocusRef.current = focusRequest;
    if (collapsed) toggle();
  }, [hydrated, focusRequest, collapsed, toggle]);

  if (hydrated && !collapsed) {
    return (
      <TestResultHistoryContent {...props} collapseToggle={collapseToggle} />
    );
  }

  return (
    <Card shadow="none">
      <CardHeader className="flex flex-row items-center justify-between p-4">
        <div>
          <CardTitle className="flex items-center gap-1">
            {collapseToggle}
            <History className="h-5 w-5" />
            {tCases("testResultHistory")}
          </CardTitle>
          <CardDescription>
            {tCases("testResultHistoryDescription")}
          </CardDescription>
        </div>
      </CardHeader>
    </Card>
  );
}

function TestResultHistoryContent({
  caseId,
  projectId,
  session,
  currentTestRunId,
  focusCurrentRunResult = 0,
  focusResultId = null,
  collapseToggle,
}: TestResultHistoryProps & { collapseToggle: React.ReactNode }) {
  const tCommon = useTranslations("common");
  const tCases = useTranslations("repository.cases");
  const tParams = useTranslations("parameters");
  const tVersion = useTranslations("repository.version");
  const locale = useLocale();
  const router = useRouter();
  const dateFnsLocale = getDateFnsLocale(locale);
  const { ref: headerRef, compact: headerCompact } = useContainerCompact();
  const [expandedResults, setExpandedResults] = useState<
    Set<string>
  > // Changed to Set<string>
  (new Set());
  const [selectedAttachmentIndex, setSelectedAttachmentIndex] = useState<
    number | null
  >(null);
  const [selectedAttachments, setSelectedAttachments] = useState<Attachments[]>(
    []
  );
  const [editingResult, setEditingResult] = useState<{
    id: number; // This is originalDbId of a ManualTestResult
    testRunId: number;
    testRunCaseId: number;
  } | null>(null);

  // Fetch app config for edit duration
  const { data: appConfigData } = useClientQueries(
    schema
  ).appConfig.useFindMany({
    where: { key: "edit_results_duration" },
  });

  const editResultsDurationSeconds = appConfigData?.find(
    (config) => config.key === "edit_results_duration"
  )?.value as number | undefined;

  // Per-project edit-window override, resolved against the system ceiling so
  // the Edit button matches the server guard in submit-result's sibling path.
  const { data: editWindowProject } = useClientQueries(
    schema
  ).projects.useFindUnique(
    {
      where: { id: Number(projectId) },
      select: { editResultsDurationSeconds: true },
    },
    { enabled: Boolean(projectId) }
  );
  const projectEditWindowSeconds =
    editWindowProject?.editResultsDurationSeconds ?? null;

  // Version numbers this case actually has a snapshot for. A result records
  // the case version it ran against, but nothing guarantees a matching
  // RepositoryCaseVersions row — cases written by the API before #598, and
  // anything created before snapshots were recorded, have none. Without this
  // the version column links to a page that cannot show the case as executed,
  // and the reader has no warning before clicking (#599).
  const { data: recordedVersionRows } = useClientQueries(
    schema
  ).repositoryCaseVersions.useFindMany(
    {
      where: { repositoryCaseId: Number(caseId), isDeleted: false },
      select: { version: true },
    },
    { enabled: Boolean(caseId) }
  );

  const recordedVersions = useMemo(
    () =>
      recordedVersionRows
        ? new Set(recordedVersionRows.map((row) => row.version))
        : null,
    [recordedVersionRows]
  );

  // Fetch test case data
  const {
    data: fetchedTestCase,
    isLoading: isLoadingTestCase,
    isFetching: isFetchingTestCase,
  } = useClientQueries(schema).repositoryCases.useFindFirst(
    {
      where: { id: Number(caseId), isDeleted: false },
      select: {
        id: true,
        name: true, // Added name for EditResultModal
        project: { select: { id: true, name: true } },
        steps: {
          // Drives EditResultModal's form fields, so it must list only the
          // case's live steps — a soft-deleted step is no longer editable.
          // Historical rendering does NOT use this list; it reads each
          // result's own `stepResult.step` to-one relation, which resolves
          // regardless of isDeleted.
          where: { isDeleted: false },
          orderBy: { order: "asc" },
        },
        testRunCases: {
          // A case removed from a run keeps its soft-deleted row.
          where: { isDeleted: false },
          select: {
            id: true, // TestRunCases.id
            testRun: {
              // The actual TestRun
              select: {
                id: true,
                name: true,
                milestone: { select: { name: true } },
                isCompleted: true,
                completedAt: true,
                isDeleted: true,
                configurationGroupId: true,
                configuration: { select: { id: true, name: true } },
              },
            },
            results: {
              // TestRunResult records for this TestRunCases
              where: { isDeleted: false },
              select: {
                id: true,
                testRunCaseId: true, // This is TestRunCases.id
                testRunCaseVersion: true,
                // Row-level presence flag only ({ id }): drives the
                // SquareStack-icon row indicator. The expanded panel's
                // parameter-values block lazy-fetches the full iteration
                // (label/values/schema) on expand.
                iteration: { select: { id: true } },
                status: {
                  select: { name: true, color: { select: { value: true } } },
                },
                executedBy: { select: { id: true, name: true } },
                executedAt: true,
                editedBy: { select: { id: true, name: true } },
                editedAt: true,
                elapsed: true,
                attempt: true,
                resultFieldValues: { select: { id: true }, take: 1 }, // For hasCustomFields check
                attachments: {
                  where: { isDeleted: false },
                  select: {
                    id: true,
                    name: true,
                    url: true,
                    note: true,
                    mimeType: true,
                    size: true,
                    createdAt: true,
                    createdById: true,
                    isDeleted: true,
                    testCaseId: true,
                    sessionId: true,
                    sessionResultsId: true,
                    testRunsId: true,
                    testRunResultsId: true,
                    testRunStepResultId: true,
                  },
                },
                // Elapsed-only step rows: the duration column sums these
                // into the row total and the expanded panel needs a
                // has-steps flag. Full step content/evidence lazy-loads on
                // expand (ManualResultExpandedDetails).
                stepResults: {
                  select: { elapsed: true },
                  where: { isDeleted: false },
                },
                issues: {
                  include: {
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
          },
        },
        junitResults: {
          // content/systemOut/systemErr (raw log text) intentionally NOT
          // selected — they dominate the payload on automated cases and
          // lazy-load per result on expand (JUnitResultExpandedDetails).
          select: {
            id: true,
            type: true,
            message: true,
            executedAt: true,
            time: true,
            assertions: true,
            file: true,
            line: true,
            status: {
              select: { name: true, color: { select: { value: true } } },
            },
            createdBy: { select: { id: true, name: true } },
            testSuite: {
              // For linking to a TestRun if applicable
              select: {
                name: true,
                testRunId: true,
                testRun: {
                  select: {
                    id: true,
                    name: true,
                    milestone: { select: { name: true } },
                    isCompleted: true,
                    isDeleted: true,
                    configurationGroupId: true,
                    configuration: { select: { id: true, name: true } },
                  },
                },
              },
            },
            attachments: {
              where: { isDeleted: false },
              select: {
                id: true,
                name: true,
                url: true,
                note: true,
                mimeType: true,
                size: true,
                createdAt: true,
                createdById: true,
                isDeleted: true,
                testCaseId: true,
                sessionId: true,
                sessionResultsId: true,
                testRunsId: true,
                testRunResultsId: true,
                testRunStepResultId: true,
                junitTestResultId: true,
              },
            },
          },
          orderBy: { executedAt: "desc" },
        },
        source: true,
      },
    },
    { enabled: !!caseId }
  ) as any; // Cast to any to handle complex select/include types for now

  const activeProjectId = projectId || fetchedTestCase?.project?.id;

  const {
    permissions: testRunPermissions,
    isLoading: isLoadingTestRunPermissions,
  } = useProjectPermissions(activeProjectId ?? -1, "TestRuns");
  const canAddEditRun = testRunPermissions?.canAddEdit ?? false;

  const {
    permissions: testRunResultPermissions,
    isLoading: isLoadingResultPermissions,
  } = useProjectPermissions(activeProjectId ?? -1, "TestRunResults");
  const canAddEditResults = testRunResultPermissions?.canAddEdit ?? false;

  // Same gate as the Reports entry in ProjectMenu
  const { permissions: reportingPermissions } = useProjectPermissions(
    activeProjectId ?? -1,
    "Reporting"
  );
  const canSeeReports =
    (reportingPermissions?.canAddEdit ?? false) ||
    (reportingPermissions?.canDelete ?? false);

  const handleSelect = useCallback(
    (attachments: Attachments[], index: number) => {
      setSelectedAttachments(attachments);
      setSelectedAttachmentIndex(index);
    },
    []
  );

  const handleClose = useCallback(() => {
    setSelectedAttachmentIndex(null);
    setSelectedAttachments([]);
  }, []);

  // Build the unified manual + JUnit + pending list once per data change —
  // an automated case can hold thousands of attempt rows, and rebuilding
  // (and re-sorting) them every render is what the virtualizer below is
  // trying NOT to pay for.
  const sortedResults = useMemo<UnifiedTestResult[]>(() => {
    if (!fetchedTestCase) return [];

    const allUnifiedResults: UnifiedTestResult[] = [];

    // 1. Process Manual Results from TestRunCases
    fetchedTestCase.testRunCases?.forEach((trc: any) => {
      trc.results?.forEach((res: any) => {
        allUnifiedResults.push({
          displayId: `manual-${res.id}`,
          sourceType: "manual",
          originalDbId: res.id,
          executedAt: new Date(res.executedAt),
          status: res.status,
          elapsed: res.elapsed,
          attachments: res.attachments,
          issues: res.issues,
          isPending: false,
          associatedTestRun: trc.testRun
            ? {
                id: trc.testRun.id,
                name: trc.testRun.name,
                milestone: trc.testRun.milestone,
                isCompleted: trc.testRun.isCompleted,
                isDeleted: trc.testRun.isDeleted,
                configurationGroupId: trc.testRun.configurationGroupId,
                configuration: trc.testRun.configuration,
              }
            : undefined,
          associatedTestRunCaseId: trc.id,
          testRunCaseVersion: res.testRunCaseVersion,
          executedBy: res.executedBy,
          editedBy: res.editedBy,
          editedAt: res.editedAt ? new Date(res.editedAt) : null,
          attempt: res.attempt,
          resultFieldValues: res.resultFieldValues,
          iteration: res.iteration ? { id: res.iteration.id } : null,
          stepResults: res.stepResults,
        });
      });
    });

    // 2. Process JUnit Results
    fetchedTestCase.junitResults?.forEach((jr: any) => {
      const associatedTestRun =
        jr.testSuite?.testRunId && jr.testSuite.testRun
          ? {
              id: jr.testSuite.testRun.id,
              name: jr.testSuite.testRun.name,
              milestone: jr.testSuite.testRun.milestone,
              isCompleted: jr.testSuite.testRun.isCompleted,
              isDeleted: jr.testSuite.testRun.isDeleted,
              configurationGroupId: jr.testSuite.testRun.configurationGroupId,
              configuration: jr.testSuite.testRun.configuration,
            }
          : undefined;

      allUnifiedResults.push({
        displayId: `junit-${jr.id}`,
        sourceType: "junit",
        originalDbId: jr.id,
        executedAt: new Date(jr.executedAt),
        status: jr.status,
        elapsed: jr.time,
        attachments: jr.attachments || [], // Fallback to empty array
        issues: [], // JUnitTestResult doesn't have issues relation
        isPending: false,
        associatedTestRun,
        executedBy: jr.createdBy,
        file: jr.file,
        line: jr.line,
        assertions: jr.assertions,
        message: jr.message,
        type: jr.type,
        testSuiteName: jr.testSuite?.name,
      });
    });

    // 3. Identify Pending Results
    const executedOrCoveredTrcIds = new Set<number>();
    allUnifiedResults.forEach((r) => {
      // If a manual result exists for a TRC, it's covered.
      if (r.sourceType === "manual" && r.associatedTestRunCaseId) {
        executedOrCoveredTrcIds.add(r.associatedTestRunCaseId);
      }
      // If a JUnit result is explicitly linked to the same TestRun as a TRC, consider that TRC covered.
      if (r.sourceType === "junit" && r.associatedTestRun) {
        const correspondingTrc = fetchedTestCase.testRunCases?.find(
          (trcItem: any) => trcItem.testRun?.id === r.associatedTestRun?.id
        );
        if (correspondingTrc) {
          executedOrCoveredTrcIds.add(correspondingTrc.id);
        }
      }
    });

    fetchedTestCase.testRunCases?.forEach((trc: any) => {
      if (!executedOrCoveredTrcIds.has(trc.id)) {
        // A completed run is locked, so a case with no result there can
        // never be executed: it is Untested, not Pending. Anchor it to the
        // run's completion time so it sorts into the history chronologically.
        const isRunCompleted = Boolean(trc.testRun?.isCompleted);
        allUnifiedResults.push({
          displayId: `pending-${trc.id}`, // Use TestRunCases.id for pending displayId
          sourceType: "pending",
          executedAt:
            isRunCompleted && trc.testRun?.completedAt
              ? new Date(trc.testRun.completedAt)
              : new Date(),
          status: {
            name: isRunCompleted
              ? tCommon("labels.untested")
              : tCommon("status.pending"),
            color: { value: "#B1B2B3" },
          },
          isPending: true,
          associatedTestRun: trc.testRun
            ? {
                id: trc.testRun.id,
                name: trc.testRun.name,
                milestone: trc.testRun.milestone,
                isCompleted: trc.testRun.isCompleted,
                isDeleted: trc.testRun.isDeleted,
                configurationGroupId: trc.testRun.configurationGroupId,
                configuration: trc.testRun.configuration,
              }
            : undefined,
          associatedTestRunCaseId: trc.id,
          executedBy: { id: "", name: "-" },
        });
      }
    });

    // Sort results: pending (open runs) first, then by executedAt descending.
    // Untested rows from completed runs stay in chronological order.
    const isOpenPending = (r: UnifiedTestResult) =>
      r.isPending && !r.associatedTestRun?.isCompleted;
    return allUnifiedResults.sort((a, b) => {
      const aPending = isOpenPending(a);
      const bPending = isOpenPending(b);
      if (aPending && !bPending) return -1;
      if (!aPending && bPending) return 1;
      return (
        new Date(b.executedAt).getTime() - new Date(a.executedAt).getTime()
      );
    });
  }, [fetchedTestCase, tCommon]);

  // Massive histories render through the shared virtualizer; below the
  // threshold the plain table is untouched (count: 0 idles the virtualizer).
  // CSS-bound, not viewport-bound: this card sits at the bottom of a long
  // scrolling page, so at mount its top edge is below the fold and the
  // viewport-bound computation clamps to its 200px floor (~5 rows).
  const shouldVirtualize = sortedResults.length > VIRTUALIZE_THRESHOLD;
  const noopLoadMore = useCallback(() => {}, []);
  const { scrollRef, virtualizer, virtualItems, totalSize, measureElement } =
    useVirtualizedInfiniteList({
      count: shouldVirtualize ? sortedResults.length : 0,
      estimateSize: 53,
      overscan: 10,
      hasMore: false,
      isLoading: false,
      onLoadMore: noopLoadMore,
      boundToViewport: false,
    });

  // The current run's latest result: the list is newest first.
  const currentRunResultIndex = useMemo(
    () =>
      currentTestRunId == null
        ? -1
        : sortedResults.findIndex(
            (result) =>
              !result.isPending &&
              result.associatedTestRun?.id === currentTestRunId
          ),
    [sortedResults, currentTestRunId]
  );
  const focusIndex = useMemo(
    () =>
      focusResultId
        ? sortedResults.findIndex(
            (result) => result.displayId === focusResultId
          )
        : currentRunResultIndex,
    [sortedResults, focusResultId, currentRunResultIndex]
  );
  const cardRef = useRef<HTMLDivElement>(null);
  const handledFocusRef = useRef("");
  const stopFocusHoldRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopFocusHoldRef.current?.(), []);
  useEffect(() => {
    if (!focusCurrentRunResult || isLoadingTestCase) return;
    // A request is handled once, and again when it comes to name another
    // result.
    const focusKey = `${focusCurrentRunResult}:${focusResultId ?? ""}`;
    if (handledFocusRef.current === focusKey) return;
    const target = sortedResults[focusIndex];
    // A cached history may predate the result: wait for the refetch.
    if (!target && isFetchingTestCase) return;
    handledFocusRef.current = focusKey;
    if (!target) {
      if (focusResultId && fetchedTestCase) {
        toast.error(tCases("resultLinkNotFound"));
      }
      return;
    }
    setExpandedResults((prev) =>
      prev.has(target.displayId) ? prev : new Set(prev).add(target.displayId)
    );
    // A virtualized history may not have the row in the DOM yet.
    if (shouldVirtualize) {
      virtualizer?.scrollToIndex(focusIndex, { align: "start" });
    }
    stopFocusHoldRef.current?.();
    stopFocusHoldRef.current = holdRowInView(
      () =>
        cardRef.current?.querySelector<HTMLElement>(
          `[data-result-id="${target.displayId}"]`
        ) ?? null
    );
  }, [
    focusCurrentRunResult,
    focusResultId,
    isLoadingTestCase,
    isFetchingTestCase,
    fetchedTestCase,
    sortedResults,
    focusIndex,
    shouldVirtualize,
    virtualizer,
  ]);

  if (isLoadingTestCase) {
    return (
      <Card shadow="none">
        <CardHeader>
          <CardTitle className="flex items-center gap-1">
            {collapseToggle}
            <History className="h-5 w-5" />
            {tCases("testResultHistory")}
          </CardTitle>
          <CardDescription>
            {tCases("testResultHistoryDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <LoadingSpinner className="py-8" />
        </CardContent>
      </Card>
    );
  }

  const toggleExpanded = (resultDisplayId: string) => {
    setExpandedResults((prev) => {
      const newSet = new Set(prev);
      if (resultDisplayId === "all") {
        const nonPendingIds = sortedResults
          .filter((r) => !r.isPending)
          .map((r) => r.displayId);
        const areAllExpanded =
          nonPendingIds.length > 0 && nonPendingIds.every((id) => prev.has(id));
        if (areAllExpanded) {
          return new Set<string>();
        } else {
          nonPendingIds.forEach((id) => newSet.add(id));
          return newSet;
        }
      } else {
        if (newSet.has(resultDisplayId)) {
          newSet.delete(resultDisplayId);
        } else {
          newSet.add(resultDisplayId);
        }
        return newSet;
      }
    });
  };

  const showAddToTestRun = !isAutomatedCaseSource(fetchedTestCase?.source);

  if (!fetchedTestCase) {
    return (
      <Card shadow="none">
        <CardHeader>
          <CardTitle className="flex items-center gap-1">
            {collapseToggle}
            <History className="h-5 w-5" />
            {tCases("testResultHistory")}
          </CardTitle>
          <CardDescription>
            {tCases("testResultHistoryDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="text-sm text-muted-foreground">
            {tCases("noTestResults")}
          </div>
        </CardContent>
      </Card>
    );
  }

  if (typeof activeProjectId !== "number") {
    return null;
  }

  const canShowAddToRun =
    !isLoadingTestRunPermissions && canAddEditRun && showAddToTestRun;

  const elapsedTimeReportHref = `/projects/reports/${activeProjectId}?reportType=test-execution&tab=builder&page=1&pageSize=10&dimensions=${encodeURIComponent("date,testCase")}&metrics=avgElapsedTime&dimensionFilters=${encodeURIComponent(JSON.stringify({ testCase: [caseId] }))}`;

  // Header actions get the shared action-bar treatment: labeled hover-expand
  // buttons when the header is wide, one kebab menu when it's narrow. Add to
  // Test Run is a picker, so in compact mode it folds into the kebab as a
  // submenu instead of an ActionOverflow onClick action.
  const renderHeaderActions = (showReport: boolean) => {
    const canShowReport = showReport && canSeeReports;
    if (!canShowReport && !canShowAddToRun) {
      return null;
    }
    return (
      <ActionBar compact={headerCompact} className="gap-2">
        <ActionOverflow
          compact={headerCompact}
          menuLabel={tCommon("actions.actionsLabel")}
          menuTestId="result-history-actions-menu"
          actions={[
            {
              key: "report",
              icon: ChartLine,
              label: tCases("viewElapsedTimeReport"),
              onClick: () => router.push(elapsedTimeReportHref),
              hidden: !canShowReport,
              testId: "result-history-report-link",
            },
          ]}
          menuExtras={
            headerCompact && canShowAddToRun ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger
                  className="flex cursor-pointer items-center"
                  data-testid="result-history-add-to-run"
                >
                  <PlusSquare className="me-2 h-4 w-4" />
                  <span>{tCommon("actions.addToTestRun")}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <ScrollArea className="max-h-96">
                    <AddToTestRunDropdown
                      caseId={caseId}
                      projectId={activeProjectId}
                    />
                  </ScrollArea>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : undefined
          }
        />
        {!headerCompact && canShowAddToRun && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                className={collapsibleActionClass()}
                data-testid="result-history-add-to-run"
              >
                <ActionButtonContent
                  icon={PlusSquare}
                  label={tCommon("actions.addToTestRun")}
                />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <ScrollArea className="max-h-96">
                <AddToTestRunDropdown
                  caseId={caseId}
                  projectId={activeProjectId}
                />
              </ScrollArea>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ActionBar>
    );
  };

  if (!sortedResults.length) {
    return (
      <Card shadow="none">
        <CardHeader
          ref={headerRef}
          className="flex flex-row items-center justify-between"
        >
          <div>
            <CardTitle className="flex items-center gap-1">
              {collapseToggle}
              <History className="h-5 w-5" />
              {tCases("testResultHistory")}
            </CardTitle>
            <CardDescription>{tCases("noTestResults")}</CardDescription>
          </div>
          {renderHeaderActions(false)}
        </CardHeader>
      </Card>
    );
  }

  const nonPendingResults = sortedResults.filter((r) => !r.isPending);
  const allExpanded =
    nonPendingResults.length > 0 &&
    nonPendingResults.every((r) => expandedResults.has(r.displayId));

  const copyResultLink = (path: string) => {
    if (!navigator.clipboard) {
      toast.error(tCommon("messages.copyFailed"));
      return;
    }
    navigator.clipboard
      .writeText(`${window.location.origin}${BASE_PATH}/${locale}${path}`)
      .then(() => toast.success(tCommon("messages.linkCopied")))
      .catch(() => toast.error(tCommon("messages.copyFailed")));
  };

  const renderResultRow = (result: UnifiedTestResult) => {
    const isExpanded = expandedResults.has(result.displayId);
    // A hand-recorded result opens in its run, which must still exist; an
    // automated one opens on the case's page.
    const resultLink =
      result.sourceType === "manual"
        ? result.associatedTestRun && !result.associatedTestRun.isDeleted
          ? resultLinkPath({
              kind: "manual",
              projectId: activeProjectId,
              runId: result.associatedTestRun.id,
              caseId,
              resultId: result.originalDbId,
            })
          : null
        : result.sourceType === "junit"
          ? resultLinkPath({
              kind: "junit",
              projectId: activeProjectId,
              caseId,
              resultId: result.originalDbId,
            })
          : null;
    const isCurrentRun =
      currentTestRunId != null &&
      result.associatedTestRun?.id === currentTestRunId;

    let displayDuration = result.elapsed || 0;
    if (result.sourceType === "manual" && result.stepResults) {
      displayDuration = result.elapsed || 0;
      result.stepResults.forEach((step) => {
        displayDuration += step.elapsed || 0;
      });
    } else if (result.sourceType === "junit") {
      displayDuration = result.elapsed || 0; // elapsed is mapped from jr.time
    } else {
      // pending
      displayDuration = 0;
    }

    const isAssociatedTestRunCompleted =
      result.associatedTestRun?.isCompleted ?? false;

    // System admins always edit (matches the server guard); for
    // everyone else resolve the effective window from the system
    // ceiling + the project override.
    const isSystemAdmin = session?.user.access === "ADMIN";
    let isEditingAllowedByTime = true;
    if (
      !isSystemAdmin &&
      result.sourceType === "manual" && // Editing only for manual
      !result.isPending
    ) {
      const effectiveWindowSeconds = resolveEffectiveWindowSeconds(
        editResultsDurationSeconds ?? null,
        projectEditWindowSeconds
      );
      if (effectiveWindowSeconds === 0) {
        isEditingAllowedByTime = false;
      } else if (effectiveWindowSeconds !== null) {
        const timeDifferenceSeconds =
          (Date.now() - new Date(result.executedAt).getTime()) / 1000;
        isEditingAllowedByTime =
          timeDifferenceSeconds <= effectiveWindowSeconds;
      }
    }

    const canUserEditThisResult =
      result.sourceType === "manual" &&
      (session?.user.access === "ADMIN" ||
        session?.user.id === result.executedBy.id);

    const showEditButton =
      result.sourceType === "manual" &&
      !result.isPending &&
      !isAssociatedTestRunCompleted && // Check completion of the specific run this result is part of
      isEditingAllowedByTime &&
      !isLoadingResultPermissions &&
      canAddEditResults &&
      canUserEditThisResult;

    return (
      <React.Fragment key={result.displayId}>
        <TableRow
          className={`group ${isExpanded ? "border-b-0" : ""} ${
            isCurrentRun
              ? "border-s-2 border-s-primary bg-primary/5 hover:bg-primary/10"
              : isAssociatedTestRunCompleted
                ? "bg-muted-foreground/20"
                : ""
          }`}
          data-current-run={isCurrentRun || undefined}
          data-result-id={result.displayId}
        >
          <TableCell className="w-8 px-2">
            {!result.isPending && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                data-testid={`expand-result-${result.displayId}`}
                onClick={() => toggleExpanded(result.displayId)}
                aria-label={tCommon("aria.toggleDetails")}
                aria-expanded={isExpanded}
              >
                {isExpanded ? (
                  <ChevronDown className="h-4 w-4" />
                ) : (
                  <ChevronRight className="h-4 w-4" />
                )}
              </Button>
            )}
          </TableCell>
          <TableCell className="max-w-[200px]">
            <div className="group flex items-center">
              {result.sourceType === "junit" ? (
                result.associatedTestRun ? (
                  <div className="flex items-center truncate font-medium">
                    {result.associatedTestRun.isDeleted ? (
                      <>
                        <Trash className="me-1 inline h-4 w-4 shrink-0 text-muted-foreground/50" />
                        <span className="truncate text-muted-foreground/50 line-through">
                          {result.associatedTestRun.name}
                        </span>
                      </>
                    ) : (
                      <>
                        <Bot className="me-1 inline h-4 w-4 shrink-0 rounded-full border border-primary p-0.5 text-primary" />
                        <Link
                          href={`/projects/runs/${activeProjectId}/${result.associatedTestRun.id}?selectedCase=${fetchedTestCase.id}&view=status`}
                          className="truncate hover:underline"
                        >
                          {result.associatedTestRun.name}
                        </Link>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center truncate font-medium">
                    <Bot className="me-1 inline h-4 w-4 shrink-0 rounded-full border border-primary p-0.5 text-primary" />
                    <span className="truncate">
                      {result.testSuiteName || "JUnit Import"}
                    </span>
                  </div>
                )
              ) : result.associatedTestRun ? (
                <TestRunNameDisplay
                  testRun={result.associatedTestRun}
                  projectId={activeProjectId}
                  className="truncate"
                  linkSuffix={`?selectedCase=${fetchedTestCase.id}&view=status`}
                />
              ) : (
                <div className="flex items-center truncate font-medium">
                  <PlayCircle className="me-1 inline h-4 w-4 shrink-0" />
                  <span className="truncate">{tCases("unknownRun")}</span>
                </div>
              )}
              {isCurrentRun && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Badge
                      variant="outline"
                      className="ms-2 shrink-0 border-primary text-primary"
                      data-testid="current-run-badge"
                    >
                      {tCases("currentRunBadge")}
                    </Badge>
                  </TooltipTrigger>
                  <TooltipContent>{tCases("currentRunTooltip")}</TooltipContent>
                </Tooltip>
              )}
              {result.associatedTestRun &&
                !result.associatedTestRun.isDeleted &&
                result.sourceType !== "junit" && (
                  <LinkIcon className="ms-1 inline h-4 w-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
                )}
            </div>
          </TableCell>
          <TableCell className="max-w-[120px]">
            <StatusDisplay
              variant="filled"
              name={result.status.name}
              color={result.status?.color?.value}
              unfilled={
                result.isPending && !result.associatedTestRun?.isCompleted
              }
            />
          </TableCell>
          <TableCell className="max-w-[150px]">
            {result.executedBy && result.executedBy.id ? (
              <div className="truncate">
                <UserNameCell userId={result.executedBy.id} />
              </div>
            ) : (
              <div className="truncate">{result.executedBy?.name || "-"}</div>
            )}
          </TableCell>
          <TableCell className="max-w-[100px]">
            <RelativeTimeTooltip
              date={result.executedAt}
              isPending={result.isPending}
              dateFnsLocale={dateFnsLocale}
              dateFormat={session?.user.preferences?.dateFormat}
              timeFormat={session?.user.preferences?.timeFormat}
              timezone={session?.user.preferences?.timezone}
              className="truncate"
            />
          </TableCell>
          <TableCell className="max-w-[80px]">
            {result.sourceType === "manual" && result.editedAt && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <div className="flex justify-center">
                    <History className="h-4 w-4 text-muted-foreground" />
                  </div>
                </TooltipTrigger>
                <TooltipContent>
                  <div className="flex gap-1">
                    <div>{tCommon("lastEditedBy")}</div>
                    {result.editedBy?.name}
                    <div>{tCommon("on")}</div>
                    <div>
                      <DateFormatter
                        date={result.editedAt}
                        formatString={
                          session?.user.preferences?.dateFormat +
                          " " +
                          session?.user.preferences?.timeFormat
                        }
                        timezone={session?.user.preferences?.timezone}
                      />
                    </div>
                  </div>
                </TooltipContent>
              </Tooltip>
            )}
          </TableCell>
          <TableCell className="max-w-[100px]">
            {result.sourceType === "manual" && result.iteration && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <div className="flex justify-center">
                    <SquareStack
                      className="h-4 w-4 text-muted-foreground"
                      aria-label={tParams("iterationResultRowIcon")}
                    />
                  </div>
                </TooltipTrigger>
                <TooltipContent>
                  {tParams("iterationResultRowIcon")}
                </TooltipContent>
              </Tooltip>
            )}
          </TableCell>
          <TableCell className="max-w-[100px]">
            <div className="truncate">
              {!result.isPending && displayDuration > 0
                ? formatSeconds(displayDuration, locale)
                : "-"}
            </div>
          </TableCell>
          <TableCell className="max-w-[50px]">
            <div className="flex justify-center">
              {!result.isPending &&
                result.attachments &&
                result.attachments.length > 0 && (
                  <AttachmentsListDisplay
                    attachments={result.attachments}
                    onSelect={handleSelect}
                  />
                )}
            </div>
          </TableCell>
          <TableCell className="max-w-[75px]">
            {!result.isPending && result.issues && result.issues.length > 0 && (
              <div className="flex justify-center">
                {activeProjectId && (
                  <IssuesListDisplay
                    issues={result.issues.map((issue) => ({
                      ...issue,
                      projectIds: [activeProjectId],
                    }))}
                  />
                )}
              </div>
            )}
          </TableCell>
          <TableCell className="max-w-[50px] text-center">
            {result.sourceType === "manual" &&
              !result.isPending &&
              (recordedVersions &&
              !recordedVersions.has(result.testRunCaseVersion) ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      tabIndex={0}
                      className="inline-flex items-center gap-1 text-muted-foreground"
                      data-testid="snapshot-unavailable"
                      aria-label={tVersion("snapshotUnavailable", {
                        version: result.testRunCaseVersion,
                      })}
                    >
                      <CircleAlert className="h-3.5 w-3.5 shrink-0" />
                      {result.testRunCaseVersion}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    {tVersion("snapshotUnavailable", {
                      version: result.testRunCaseVersion,
                    })}
                  </TooltipContent>
                </Tooltip>
              ) : (
                <Link
                  href={`/projects/repository/${activeProjectId}/${caseId}/${result.testRunCaseVersion}`}
                  className="hover:underline"
                >
                  {result.testRunCaseVersion}
                </Link>
              ))}
            {result.sourceType !== "manual" && "-"}
          </TableCell>
          {/* Pinned to the trailing edge: the table is wider than a side
              panel, and editing must not need a sideways scroll. The
              background is the opaque equivalent of the row's tint, resting
              and hovered, so the cells scrolling under it do not show
              through. */}
          <TableCell
            className={`sticky end-0 z-10 max-w-[76px] shadow-[-4px_0_8px_-4px_rgba(0,0,0,0.3)] transition-colors ${
              isCurrentRun
                ? "bg-[color-mix(in_srgb,var(--color-primary)_5%,var(--color-card))] group-hover:bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-card))]"
                : isAssociatedTestRunCompleted
                  ? "bg-[color-mix(in_srgb,var(--color-muted-foreground)_20%,var(--color-card))] group-hover:bg-[color-mix(in_srgb,var(--color-muted)_50%,var(--color-card))]"
                  : "bg-card group-hover:bg-[color-mix(in_srgb,var(--color-muted)_50%,var(--color-card))]"
            }`}
            data-testid={`result-actions-${result.displayId}`}
          >
            <div className="flex items-center justify-end gap-1">
              {resultLink && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      aria-label={tCommon("actions.copyLink")}
                      data-testid={`copy-result-link-${result.displayId}`}
                      onClick={() => copyResultLink(resultLink)}
                    >
                      <LinkHorizontal className="h-4 w-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="left">
                    {tCommon("actions.copyLink")}
                  </TooltipContent>
                </Tooltip>
              )}
              {showEditButton &&
                result.sourceType === "manual" &&
                result.associatedTestRun &&
                result.associatedTestRunCaseId && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        aria-label={tCommon("actions.edit")}
                        onClick={() => {
                          setEditingResult({
                            id: result.originalDbId,
                            testRunId: result.associatedTestRun!.id,
                            testRunCaseId: result.associatedTestRunCaseId!,
                          });
                        }}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="left">
                      {tCommon("actions.editResult")}
                    </TooltipContent>
                  </Tooltip>
                )}
            </div>
          </TableCell>
        </TableRow>
        {!result.isPending && (
          <TableRow
            className={`bg-muted/30 hover:bg-muted/30 ${
              isCurrentRun ? "border-s-2 border-s-primary" : ""
            }`}
          >
            <TableCell colSpan={12} className="px-2 py-0">
              {" "}
              {/* ColSpan must match TableHeader column count (12 with iteration icon column) */}
              <Collapsible open={isExpanded}>
                <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-slide-up data-[state=open]:animate-slide-down">
                  <div className="pb-2">
                    <Separator className="my-2" />
                    {/* Run details block — Configuration name (+
                                  group context if present). Shown for any
                                  result that has an associated TestRun
                                  configuration. Placement: top of the
                                  expanded panel so it reads like context
                                  metadata before the result content. */}
                    {result.associatedTestRun?.configuration && (
                      <div className="mb-2 space-y-1 rounded-md border bg-muted/50 px-4 py-2 text-xs">
                        <div className="font-semibold text-primary">
                          {tParams("iterationResultRunDetails")}
                        </div>
                        <div>
                          <span className="font-medium">
                            {tCommon("fields.configuration") + ":"}
                          </span>{" "}
                          {result.associatedTestRun.configuration.name}
                        </div>
                      </div>
                    )}
                    {/* Everything heavy in the expanded panel (notes, the
                        iteration parameter values, full step results, JUnit
                        logs) lazy-loads per result on expand — the eager
                        history query above is row-slim on purpose. */}
                    {result.sourceType === "manual" && (
                      <ManualResultExpandedDetails
                        result={result}
                        activeProjectId={activeProjectId}
                        session={session}
                      />
                    )}
                    {result.sourceType === "junit" && (
                      <JUnitResultExpandedDetails result={result} />
                    )}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </TableCell>
          </TableRow>
        )}
      </React.Fragment>
    );
  };

  const topPad = shouldVirtualize ? (virtualItems[0]?.start ?? 0) : 0;
  const lastVirtualItem = virtualItems[virtualItems.length - 1];
  const bottomPad = shouldVirtualize
    ? Math.max(0, totalSize - (lastVirtualItem?.end ?? 0))
    : 0;

  return (
    <Card shadow="none" data-testid="test-result-history" ref={cardRef}>
      <CardHeader
        ref={headerRef}
        className="flex flex-row items-center justify-between p-4"
      >
        <div>
          <CardTitle className="flex items-center gap-1">
            {collapseToggle}
            <History className="h-5 w-5" />
            {tCases("testResultHistory")}
          </CardTitle>
          <CardDescription>
            {tCases("testResultHistoryDescription")}
          </CardDescription>
        </div>
        {renderHeaderActions(true)}
      </CardHeader>
      <CardContent className="p-0">
        <div
          ref={shouldVirtualize ? scrollRef : undefined}
          className={
            shouldVirtualize
              ? "max-h-[70vh] scroll-pt-12 overflow-auto"
              : undefined
          }
        >
          <Table>
            <TableHeader
              className={
                shouldVirtualize ? "sticky top-0 z-10 bg-card" : undefined
              }
            >
              <TableRow className="text-nowrap">
                <TableHead className="w-8">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        aria-label={
                          allExpanded
                            ? tCommon("actions.collapse")
                            : tCommon("actions.expand")
                        }
                        onClick={() => {
                          toggleExpanded("all");
                        }}
                      >
                        {allExpanded ? (
                          <ChevronDown className="h-4 w-4" />
                        ) : (
                          <ChevronRight className="h-4 w-4" />
                        )}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {allExpanded
                        ? tCommon("actions.collapse")
                        : tCommon("actions.expand")}
                    </TooltipContent>
                  </Tooltip>
                </TableHead>
                <TableHead className="w-[300px]">
                  {tCommon("actions.junit.import.testRun.label")}
                </TableHead>
                <TableHead className="w-[120px]">
                  {tCommon("actions.status")}
                </TableHead>
                <TableHead className="w-[150px]">
                  {tCommon("fields.executedBy")}
                </TableHead>
                <TableHead className="w-[150px]">
                  {tCommon("fields.executedAt")}
                </TableHead>
                <TableHead className="w-[80px] text-center">
                  {tCommon("fields.editedHeader")}
                </TableHead>
                <TableHead className="w-[100px]">
                  {tCommon("fields.iterations")}
                </TableHead>
                <TableHead className="w-[100px]">
                  {tCommon("fields.duration")}
                </TableHead>
                <TableHead className="w-[100px]">
                  {tCommon("fields.attachments")}
                </TableHead>
                <TableHead className="w-[75px]">
                  {tCommon("fields.issues")}
                </TableHead>
                <TableHead className="w-[50px] text-center">
                  {tCommon("fields.version")}
                </TableHead>
                <TableHead className="sticky end-0 z-10 w-[76px] bg-card shadow-[-4px_0_8px_-4px_rgba(0,0,0,0.3)]"></TableHead>
              </TableRow>
            </TableHeader>
            {shouldVirtualize ? (
              <>
                {topPad > 0 && <tbody aria-hidden style={{ height: topPad }} />}
                {virtualItems.map((virtualRow) => {
                  const result = sortedResults[virtualRow.index];
                  if (!result) return null;
                  return (
                    <tbody
                      key={result.displayId}
                      data-index={virtualRow.index}
                      ref={
                        measureElement as unknown as React.Ref<HTMLTableSectionElement>
                      }
                    >
                      {renderResultRow(result)}
                    </tbody>
                  );
                })}
                {bottomPad > 0 && (
                  <tbody aria-hidden style={{ height: bottomPad }} />
                )}
              </>
            ) : (
              <TableBody>{sortedResults.map(renderResultRow)}</TableBody>
            )}
          </Table>
        </div>
        {selectedAttachmentIndex !== null && (
          <AttachmentsCarousel
            attachments={selectedAttachments}
            initialIndex={selectedAttachmentIndex}
            onClose={handleClose}
            canEdit={false}
          />
        )}
      </CardContent>
      {editingResult &&
        typeof activeProjectId === "number" &&
        fetchedTestCase && (
          <EditResultModal
            isOpen={!!editingResult}
            onClose={() => setEditingResult(null)}
            testRunId={editingResult.testRunId}
            testRunCaseId={editingResult.testRunCaseId}
            resultId={editingResult.id} // This is originalDbId for manual result
            caseName={fetchedTestCase.name}
            projectId={activeProjectId}
            steps={fetchedTestCase.steps}
          />
        )}
    </Card>
  );
}
