"use client";
/* eslint-disable react-hooks/incompatible-library -- This file consumes a library API (TanStack Table / TanStack Virtual / react-hook-form watch) that returns unstable function references by design; React Compiler auto-skips memoization here and the lint rule reports it. */

import { useQueryClient } from "@tanstack/react-query";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { AttachmentChanges } from "@/components/AttachmentsDisplay";
import BreadcrumbComponent from "@/components/BreadcrumbComponent";
import { DateFormatter } from "@/components/DateFormatter";
import { formatSeconds } from "@/components/DurationDisplay";
import {
  FolderSelect,
  transformFolders,
} from "@/components/forms/FolderSelect";
import LinkedCasesPanel from "@/components/LinkedCasesPanel";
import { CodePinsPanel } from "@/components/impact/CodePinsPanel";
import LinkedRequirementsPanel from "@/components/requirements/LinkedRequirementsPanel";
import { Loading } from "@/components/Loading";
import LoadingSpinnerAlert from "@/components/LoadingSpinnerAlert";
import { ConfigureParametersButton } from "@/components/parameters/ConfigureParametersButton";
import { ConfigureParametersSheet } from "@/components/parameters/ConfigureParametersSheet";
import { CaseDisplay } from "@/components/tables/CaseDisplay";
import { RecordId } from "@/components/RecordId";
import { TemplateNameDisplay } from "@/components/TemplateNameDisplay";
import TestResultHistory from "@/components/TestResultHistory";
import {
  parseShowResultRef,
  SHOW_RESULT_PARAM,
} from "~/utils/runCaseSelection";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { RequestReviewButton } from "@/components/reviews/RequestReviewButton";
import { ReviewStatusBanner } from "@/components/reviews/ReviewStatusBanner";
import { RepositoryCaseAuditLogSheet } from "@/components/repositories/RepositoryCaseAuditLogSheet";
import { useTransitionGateStatus } from "~/hooks/useTransitionGateStatus";
import { useOperationId } from "~/hooks/useOperationId";
import { VersionSelect } from "@/components/VersionSelect";
import { WorkflowStateDisplay } from "@/components/WorkflowStateDisplay";
import { ApplicationArea } from "~/zenstack/models";
import type { Attachments } from "~/zenstack/models";
import type { JsonValue } from "@zenstackhq/orm";
import type { StepsCreateArgs, StepsUpdateArgs } from "~/zenstack/input";
import {
  AlertCircle,
  ArrowLeft,
  Asterisk,
  ChevronLeft,
  CircleSlash2,
  GitBranch,
  History,
  LinkIcon,
  LockIcon,
  MoreVertical,
  Save,
  ScrollText,
  SquarePen,
  Trash,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useParams, useSearchParams } from "next/navigation";
import parseDuration from "parse-duration";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  startTransition,
} from "react";
import { Controller, FormProvider, useForm } from "react-hook-form";
import { PanelImperativeHandle } from "react-resizable-panels";
import { z } from "zod/v4";
import { emptyEditorContent, MAX_DURATION } from "~/app/constants";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { CaseDraftRecoveryBanner } from "@/components/caseDrafts/CaseDraftRecoveryBanner";
import { CaseDraftStatus } from "@/components/caseDrafts/CaseDraftStatus";
import { RestoreCaseDraftDialog } from "@/components/caseDrafts/RestoreCaseDraftDialog";
import {
  CaseChangedDialog,
  hasCaseChangedSinceLoad,
} from "@/components/cases/CaseChangedDialog";
import { CaseChangeSuggestions } from "@/components/cases/CaseChangeSuggestions";
import { LoadFromVersionMenu } from "@/components/cases/LoadFromVersionMenu";
import {
  ConfirmTemplateSwitchDialog,
  type PendingTemplateSwitch,
} from "@/components/cases/ConfirmTemplateSwitchDialog";
import {
  caseFieldValueChanged,
  fieldsDroppedBySwitch,
  isEmptyFieldValue,
  templateFieldDefaults,
} from "~/lib/services/caseTemplateSwitch";
import { useCaseDraft } from "~/hooks/useCaseDraft";
import { caseVersionToFormValues } from "~/utils/caseVersionRestore";
import {
  caseDraftDigest,
  reviveCaseDraftValues,
  type CaseDraftExtras,
} from "~/lib/services/caseDraft";
import { useCanEditIssues } from "~/hooks/useIssuePermission";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import {
  RunAutomatedCaseButton,
  RunAutomatedCaseDialog,
  RunAutomatedCaseMenuItem,
  useRunAutomatedCaseTargets,
} from "@/components/cases/RunAutomatedCaseButton";
import { useFindFirstRepositoryCasesFiltered } from "~/hooks/useRepositoryCasesWithFilteredFields";
import { useRequireAuth } from "~/hooks/useRequireAuth";
import { Link, useRouter } from "~/lib/navigation";
import { IconName } from "~/types/globals";
import {
  mergeRequirementLinksIntoVersionIssues,
  pickerOwnedIssueIds,
  planCaseIssueLinkWrite,
} from "~/utils/caseIssueLinkWrite";
import { cn } from "~/utils";
import { shouldResetCaseForm } from "~/utils/caseFormReset";
import { fetchSignedUrl } from "~/utils/fetchSignedUrl";
import { isAutomatedCaseSource } from "~/utils/testResultTypes";
import { ExtendedCases } from "../columns";
import { DeleteCaseModal } from "../DeleteCase";
import { QuickScriptModal } from "../QuickScriptModal";
import { FolderNode } from "../TreeView";
import FieldValueRenderer, { hasLabelableControl } from "./FieldValueRenderer";
import { isCaseFieldValueEmpty } from "./isCaseFieldValueEmpty";
import { StepsDisplay } from "./StepsDisplay";
import { type LinkAttachmentInput } from "@/components/UploadAttachments";
import TestCaseFormControls from "./TestCaseFormControl";
import { tipTapJSONEquals } from "~/utils/tiptapConversion";
import { apiFetch } from "~/lib/basePath";

// Type Definitions (ensure these are present and correct)
// Helper function to parse JsonValue to TipTap content (ensure this is present)
const parseJsonToTipTap = (jsonValue: JsonValue | undefined | null): object => {
  if (jsonValue === null || jsonValue === undefined) {
    return emptyEditorContent;
  }
  if (typeof jsonValue === "string") {
    try {
      const parsed = JSON.parse(jsonValue);
      return typeof parsed === "object" && parsed !== null
        ? parsed
        : emptyEditorContent;
    } catch {
      return emptyEditorContent;
    }
  }
  if (typeof jsonValue === "object") {
    return jsonValue;
  }
  return emptyEditorContent;
};

const mapFieldToZodType = (field: any, t: (key: any) => string) => {
  const isRequired = field.caseField.isRequired;

  const addMinMax = (schema: z.ZodNumber) => {
    if (field.caseField.minValue !== undefined) {
      schema = schema.min(field.caseField.minValue);
    }
    if (field.caseField.maxValue !== undefined) {
      schema = schema.max(field.caseField.maxValue);
    }
    return schema;
  };

  const makeOptional = (schema: any) => {
    // If not required, allow the type, undefined, or null
    return isRequired ? schema : schema.optional().nullable();
  };

  switch (field.caseField.type.type) {
    case "Checkbox":
      // Checkbox doesn't strictly need nullable(), as it usually defaults to false/true
      // But adding it for consistency with how null might be stored/retrieved
      return makeOptional(z.boolean().nullable());
    case "Date":
      // Use passthrough to skip all Zod validation for date fields
      // This avoids the Zod v4 bug where it calls .getTime() on null values
      return z.any();
    case "Multi-Select":
      return makeOptional(z.array(z.number()));
    case "Dropdown":
      return makeOptional(z.number());
    case "Integer":
      return makeOptional(addMinMax(z.int()));
    case "Number":
      return makeOptional(addMinMax(z.number()));
    case "Link":
      return makeOptional(z.url());
    case "Text String":
      return makeOptional(z.string());
    case "Text Long":
      return makeOptional(
        z.string().refine(
          (val) => {
            // If optional, null/undefined/empty string passes automatically before refine
            if (
              !isRequired &&
              (val === null || val === undefined || val === "")
            )
              return true;
            // If required, null/undefined/empty string fails
            if (isRequired && (val === null || val === undefined || val === ""))
              return false;
            try {
              const parsed = JSON.parse(val);
              if (isRequired) {
                return !isTiptapEmpty(parsed);
              }
              return true; // If optional and not empty/null/undefined, it's valid if parsable
            } catch {
              return false;
            }
          },
          {
            message: isRequired
              ? t("common.errors.fieldRequired")
              : t("common.errors.invalidContent"),
          }
        )
      );
    case "Steps":
      return makeOptional(
        z.array(
          z.object({
            step: z.looseObject({}),
            expectedResult: z.looseObject({}).optional(),
            isShared: z.boolean().optional(),
            sharedStepGroupId: z.number().optional().nullable(),
            originalId: z.number().optional().nullable(),
          })
        )
      );
    default:
      return makeOptional(z.string());
  }
};

/**
 * A disabled CaseField must not reach the edit form — not its schema, defaults,
 * required-field validation, or inputs. View mode needs no guard: the
 * `caseFieldValues` query already filters to enabled fields, so a disabled one
 * reads as empty and the empty-field skip drops it. Edit mode has no such skip,
 * which is how disabled fields were still drawing inputs.
 *
 * Any recorded value survives: the submit path only writes the fields the form
 * hands it, so one it never rendered is left alone.
 */
const isEnabledField = (field: any) => field?.caseField?.isEnabled !== false;

/** A field's saved value on the case, in the shape the edit form holds it. */
const savedCaseFieldValue = (
  caseFieldValues: ExtendedCases["caseFieldValues"] | undefined,
  fieldMeta: any
) => {
  const saved = caseFieldValues?.find(
    (cfv) => cfv.fieldId === fieldMeta.caseField.id
  );
  if (!saved) return undefined;
  if (fieldMeta.caseField.type.type === "Date") {
    // For date fields, use undefined instead of null for empty values
    return saved.value ? new Date(saved.value as string) : undefined;
  }
  return saved.value === null ? undefined : saved.value;
};

const createFormSchema = (fields: any[], t: (key: any) => string) => {
  const baseSchema = {
    name: z.string().min(2, {
      error: t("common.errors.caseNameRequired"),
    }),
    workflowId: z.number({
      error: (issue) =>
        issue.input === undefined
          ? t("common.errors.caseStateRequired")
          : undefined,
    }),
    folderId: z.number({
      error: (issue) =>
        issue.input === undefined
          ? t("common.errors.caseFolderRequired")
          : undefined,
    }),
    estimate: z
      .string()
      .optional()
      .refine(
        (value) => {
          if (!value) return true;
          const durationInMilliseconds = parseDuration(value);
          return durationInMilliseconds !== null;
        },
        {
          error: t("common.validation.invalidDurationFormat"),
        }
      )
      .refine(
        (value) => {
          if (!value) return true;
          const durationInMilliseconds = parseDuration(value);
          if (!durationInMilliseconds) return false;
          const durationInSeconds = Math.round(durationInMilliseconds / 1000);
          return durationInSeconds <= MAX_DURATION;
        },
        {
          error: t("common.errors.estimateTooLarge"),
        }
      ),
    automated: z.boolean().prefault(false),
    tags: z.array(z.number()).optional().nullable(),
    issues: z.array(z.number()).optional().nullable(),
    steps: z
      .array(
        z.object({
          step: z.looseObject({}),
          expectedResult: z.looseObject({}).optional(),
          isShared: z.boolean().optional(),
          sharedStepGroupId: z.number().optional().nullable(),
          originalId: z.number().optional().nullable(),
        })
      )
      .optional(),
    templateId: z.number().nullable(),
  };

  const dynamicSchema = fields.reduce(
    (schema, field) => {
      const fieldName = field.caseField.id.toString();
      // Skip Date fields entirely - we'll handle them manually without validation
      if (
        field.caseField.displayName !== "Steps" &&
        field.caseField.type.type !== "Date"
      ) {
        schema[fieldName] = mapFieldToZodType(field, t);
      }
      return schema;
    },
    {} as Record<string, z.ZodType>
  );

  const fullSchema = z.object({
    ...baseSchema,
    ...dynamicSchema,
  });

  return fullSchema;
};

/** Below this pane width a docked case shows one column instead of two. */
const STACK_COLUMNS_BELOW_PX = 640;

interface TestCaseDetailsViewProps {
  /** Case id when rendered in the repository list Sheet; overrides the route param. */
  caseIdOverride?: string;
  /** Project id when rendered in the repository list Sheet; overrides the route param. */
  projectIdOverride?: string;
  /** True when rendered in the slide-over Sheet rather than the full-page route. */
  inSheet?: boolean;
  /** Closes the Sheet (used by the not-found guard and delete success); Sheet mode only. */
  onClose?: () => void;
  /**
   * Enter edit mode once loaded, without requiring the `?edit=true` URL param
   * (hosts like the run page already use `edit` for their own mode).
   */
  startInEditMode?: boolean;
  /** Called when edit mode exits via Save (saved=true) or Cancel (saved=false). */
  onEditExit?: (saved: boolean) => void;
}

export function TestCaseDetailsView({
  caseIdOverride,
  projectIdOverride,
  inSheet = false,
  onClose,
  startInEditMode = false,
  onEditExit,
}: TestCaseDetailsViewProps = {}) {
  const {
    session,
    isLoading: isAuthLoading,
    isAuthenticated,
  } = useRequireAuth();
  const router = useRouter();
  const routeParams = useParams();
  const projectId = projectIdOverride ?? routeParams.projectId;
  const caseId = caseIdOverride ?? routeParams.caseId;
  const searchParams = useSearchParams();
  // A link to one saved result opens this page at that result in the history.
  const showResultRef = parseShowResultRef(searchParams.get(SHOW_RESULT_PARAM));
  const t = useTranslations();
  const queryClient = useQueryClient();

  // Parse and validate projectId
  const projectIdParam = projectId as string;
  const numericProjectId = parseInt(projectIdParam, 10);
  const isValidProjectId = !isNaN(numericProjectId);

  // Fetch permissions
  const { permissions: projectPermissions, isLoading: isLoadingPermissions } =
    useProjectPermissions(
      isValidProjectId ? numericProjectId : -1,
      "TestCaseRepository"
    );

  // Extract canAddEdit permission
  const canAddEdit = projectPermissions?.canAddEdit ?? false;
  const canDelete = projectPermissions?.canDelete ?? false;

  // Fetch Tags permissions (ADDED)
  // Ad-hoc automated execution creates or extends a run, records results on
  // it, and spends CI on it: all three grants are required, case rights are not.
  const { permissions: testRunsPermissions } = useProjectPermissions(
    Number(projectId),
    ApplicationArea.TestRuns
  );
  const { canEditIssues } = useCanEditIssues(Number(projectId));
  const { permissions: testRunResultsPermissions } = useProjectPermissions(
    Number(projectId),
    ApplicationArea.TestRunResults
  );
  const { permissions: automationPermissions } = useProjectPermissions(
    Number(projectId),
    ApplicationArea.AutomatedExecution
  );
  const canExecuteAutomation =
    (testRunsPermissions?.canAddEdit ?? false) &&
    (testRunResultsPermissions?.canAddEdit ?? false) &&
    (automationPermissions?.canAddEdit ?? false);

  const { permissions: tagsPermissions } = useProjectPermissions(
    isValidProjectId ? numericProjectId : -1,
    ApplicationArea.Tags
  );
  const canAddEditTags = tagsPermissions?.canAddEdit ?? false;
  const isSuperAdmin = session?.user?.access === "ADMIN";
  const canAddEditTagsPerm = canAddEditTags || isSuperAdmin; // Correct variable name

  // Fetch Restricted Fields permission (NEW)
  const { permissions: restrictedFieldsPermissions } = useProjectPermissions(
    isValidProjectId ? numericProjectId : -1,
    ApplicationArea.TestCaseRestrictedFields
  );
  const canEditRestricted = restrictedFieldsPermissions?.canAddEdit ?? false;
  const canEditRestrictedPerm = canEditRestricted || isSuperAdmin; // NEW

  const panelRightRef = useRef<PanelImperativeHandle>(null);
  const panelLeftRef = useRef<PanelImperativeHandle>(null);
  const [isCollapsedRight, setIsCollapsedRight] = useState<boolean>(false);
  const [isCollapsedLeft, setIsCollapsedLeft] = useState<boolean>(false);
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isEditMode, setIsEditMode] = useState(false);
  const [isDeleteCaseOpen, setIsDeleteCaseOpen] = useState(false);
  const [isParamSheetOpen, setIsParamSheetOpen] = useState(false);
  // Controlled activity-log sheet, opened from the compact kebab menu (the
  // sheet must live outside the menu, which unmounts its children on close).
  const [isCaseAuditOpen, setIsCaseAuditOpen] = useState(false);
  // Same for the ad-hoc automated-execution dialog opened from that menu.
  const [isRunAutomatedOpen, setIsRunAutomatedOpen] = useState(false);
  // Compact header: below a rendered width (e.g. the docked side panel) the
  // action buttons collapse into a kebab menu. Measured via ResizeObserver on
  // the form root so it reflects the actual pane width in any context.
  const [headerCompact, setHeaderCompact] = useState(false);
  // A docked panel too narrow for two readable columns shows the properties
  // below the steps instead of beside them.
  const [isNarrowPane, setIsNarrowPane] = useState(false);
  const stackColumns = inSheet && isNarrowPane;
  const headerResizeObserverRef = useRef<ResizeObserver | null>(null);
  const setRootRef = useCallback((node: HTMLFormElement | null) => {
    headerResizeObserverRef.current?.disconnect();
    if (node && typeof ResizeObserver !== "undefined") {
      const applyWidth = (width: number) => {
        setHeaderCompact(width > 0 && width < 768);
        setIsNarrowPane(width > 0 && width < STACK_COLUMNS_BELOW_PX);
      };
      // Measure synchronously as the node attaches (commit phase, before paint)
      // so a remount — e.g. navigating to the next case — paints the collapsed
      // layout directly instead of flashing the expanded buttons before the
      // async ResizeObserver collapses them.
      applyWidth(node.offsetWidth);
      const ro = new ResizeObserver((entries) => {
        applyWidth(entries[0]?.contentRect.width ?? 0);
      });
      ro.observe(node);
      headerResizeObserverRef.current = ro;
    }
  }, []);

  // When the pane is narrow, the edit-mode action buttons collapse to icon-only
  // and reveal their label on hover (mirrors the QuickScript/Edit buttons).
  const compactActionClass = headerCompact
    ? "group gap-0 hover:gap-2 transition-all duration-200"
    : "";
  const renderActionButtonContent = (
    Icon: React.ComponentType<{ className?: string }>,
    label: string
  ) =>
    headerCompact ? (
      <>
        <Icon className="h-5 w-5 shrink-0" />
        <span className="max-w-0 overflow-hidden whitespace-nowrap transition-all duration-200 group-hover:max-w-40">
          {label}
        </span>
      </>
    ) : (
      <div className="flex items-center">
        <Icon className="me-2 h-5 w-5" />
        <div>{label}</div>
      </div>
    );

  const numericCaseId = Number(caseId);
  const isValidCaseId = !isNaN(numericCaseId);
  const { data: caseParameters = [] } = useClientQueries(
    schema
  ).testCaseParameter.useFindMany(
    {
      where: { testCaseId: numericCaseId, isDeleted: false },
      orderBy: { order: "asc" },
    },
    { enabled: isValidCaseId }
  );
  const parameterCount = caseParameters.length;
  const parameterChipMeta = useMemo(
    () =>
      caseParameters.map((p: any) => ({
        id: p.id,
        name: p.name,
        type: p.type as "STRING" | "INTEGER" | "BOOLEAN" | "SELECT",
        defaultValue:
          p.defaultValue === null || p.defaultValue === undefined
            ? null
            : typeof p.defaultValue === "string"
              ? p.defaultValue
              : JSON.stringify(p.defaultValue),
      })),
    [caseParameters]
  );

  const [, setFolderHierarchy] = useState<FolderNode[]>([]);
  const [breadcrumbItems, setBreadcrumbItems] = useState<FolderNode[]>([]);

  const isFormInitialized = useRef(false);

  const { data: project, isLoading: isProjectLoading } = useClientQueries(
    schema
  ).projects.useFindFirst(
    {
      where: { id: Number(projectId) },
      select: {
        name: true,
        projectIntegrations: {
          where: { isActive: true },
          include: {
            integration: true,
          },
        },
      },
    },
    {
      enabled: isAuthenticated, // Only query when session is authenticated
      retry: 3, // Retry a few times in case of race conditions
      retryDelay: 1000, // Wait 1 second between retries
    }
  );
  // Use the active project integration instead of issueConfigId
  const activeIntegration = project?.projectIntegrations?.[0];

  // QuickScript feature flag
  const { data: projectSettings } = useClientQueries(
    schema
  ).projects.useFindUnique(
    {
      where: { id: Number(projectId) },
      select: { quickScriptEnabled: true, riskScoringEnabled: true },
    },
    { enabled: isValidProjectId }
  );
  const quickScriptEnabled = projectSettings?.quickScriptEnabled ?? false;
  const riskScoringEnabled = projectSettings?.riskScoringEnabled === true;
  const [isQuickScriptModalOpen, setIsQuickScriptModalOpen] = useState(false);

  const { data, isLoading, refetch, error } =
    useFindFirstRepositoryCasesFiltered(
      {
        where: { id: Number(caseId), isDeleted: false },
        include: {
          state: {
            select: {
              id: true,
              name: true,
              icon: { select: { name: true } },
              color: { select: { value: true } },
            },
          },
          project: true,
          folder: true,
          creator: true,
          template: {
            select: {
              id: true,
              templateName: true,
              projects: {
                select: {
                  projectId: true,
                },
              },
              caseFields: {
                select: {
                  caseFieldId: true,
                  caseField: {
                    select: {
                      id: true,
                      defaultValue: true,
                      displayName: true,
                      isEnabled: true,
                      isRequired: true,
                      isRestricted: true,
                      type: { select: { type: true } },
                      fieldOptions: {
                        select: {
                          fieldOption: {
                            select: {
                              id: true,
                              icon: true,
                              iconColor: true,
                              name: true,
                              order: true,
                            },
                          },
                        },
                        orderBy: { fieldOption: { order: "asc" } },
                      },
                    },
                  },
                },
                orderBy: { order: "asc" },
              },
            },
          },
          caseFieldValues: {
            select: {
              id: true,
              value: true,
              fieldId: true,
              field: {
                select: {
                  id: true,
                  displayName: true,
                  type: { select: { type: true } },
                },
              },
            },
            where: { field: { isEnabled: true, isDeleted: false } },
          },
          attachments: {
            orderBy: { createdAt: "desc" },
            where: { isDeleted: false },
          },
          steps: {
            where: {
              isDeleted: false,
              OR: [
                { sharedStepGroupId: null },
                {
                  AND: [
                    { sharedStepGroupId: { not: null } },
                    { sharedStepGroup: { isDeleted: false } },
                  ],
                },
              ],
            },
            orderBy: { order: "asc" },
            include: {
              sharedStepGroup: true,
            },
          },
          caseTags: {
            where: { tag: { isDeleted: false } },
            orderBy: { tag: { name: "asc" } },
            include: { tag: true },
          },
          caseIssues: {
            where: { issue: { isDeleted: false } },
            orderBy: { issue: { name: "asc" } },
            select: {
              issue: {
                select: {
                  id: true,
                  name: true,
                  title: true,
                  externalId: true,
                  externalUrl: true,
                  externalStatus: true,
                  externalKey: true,
                  data: true,
                  // Carried so a version snapshot can tell a requirement
                  // link apart from a defect link -- the form value holds
                  // only the tracker picker's own set, so requirement links
                  // have to be re-united with it from here.
                  isRequirement: true,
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
          testRunCases: {
            select: {
              id: true,
              isCompleted: true,
              testRun: {
                select: {
                  isDeleted: true,
                  id: true,
                  name: true,
                  isCompleted: true,
                  milestone: {
                    select: {
                      name: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
      {
        enabled: isAuthenticated, // Only query when session is authenticated
        retry: 3, // Retry a few times in case of race conditions
        retryDelay: 1000, // Wait 1 second between retries
      }
    );

  const { data: versions, refetch: refetchVersions } = useClientQueries(
    schema
  ).repositoryCaseVersions.useFindMany({
    where: { repositoryCaseId: Number(caseId) },
    orderBy: { version: "desc" },
  });

  // Saves made elsewhere on this page (suggested changes, parameters) write a
  // version on the server and refetch only the case: reload the versions
  // when the case's current version moves.
  const currentVersionNumber = data?.currentVersion;
  const seenCurrentVersionRef = useRef<number | null>(null);
  useEffect(() => {
    if (currentVersionNumber == null) return;
    const previous = seenCurrentVersionRef.current;
    seenCurrentVersionRef.current = currentVersionNumber;
    if (previous !== null && previous !== currentVersionNumber) {
      void refetchVersions();
    }
  }, [currentVersionNumber, refetchVersions]);

  const { data: templates } = useClientQueries(schema).templates.useFindMany({
    where: {
      isDeleted: false,
      projects: {
        some: {
          projectId: Number(projectId),
        },
      },
    },
    include: {
      caseFields: {
        include: {
          caseField: {
            include: {
              fieldOptions: {
                include: {
                  fieldOption: { include: { icon: true, iconColor: true } },
                },
                orderBy: { fieldOption: { order: "asc" } },
              },
              type: true,
            },
          },
        },
        orderBy: {
          order: "asc",
        },
      },
    },
    orderBy: {
      templateName: "asc",
    },
  });

  const { data: tags } = useClientQueries(schema).tags.useFindMany(
    {
      where: {
        isDeleted: false,
      },
      orderBy: {
        name: "asc",
      },
    },
    { enabled: isEditMode }
  );

  const testcase = data as any as ExtendedCases;

  const runAutomatedTargets = useRunAutomatedCaseTargets(
    Number(projectId),
    Boolean(testcase?.automated),
    canExecuteAutomation
  );

  const { data: folders, isLoading: isFoldersLoading } = useClientQueries(
    schema
  ).repositoryFolders.useFindMany(
    {
      where: { projectId: Number(projectId), isDeleted: false },
      orderBy: { order: "asc" },
    },
    {
      optimisticUpdate: true,
    }
  );

  // Correct placement for useClientQueries(schema).sharedStepGroup.useFindMany hook
  const {
    data: sharedStepGroupsDataFromHook,
    isLoading: isLoadingSharedStepGroups,
  } = useClientQueries(schema).sharedStepGroup.useFindMany(
    {
      where: {
        project: { id: Number(projectId) },
        isDeleted: false,
      },
      include: {
        items: {
          select: { step: true, expectedResult: true, order: true },
          orderBy: { order: "asc" },
        },
      },
    },
    { enabled: !!projectId && isEditMode }
  );

  // Before formSchema useState
  const transformedFolders = React.useMemo(() => {
    return transformFolders(folders || []);
  }, [folders]);

  const [, setFormSchema] = useState(() =>
    createFormSchema(
      (testcase?.template?.caseFields || []).filter(isEnabledField),
      t
    )
  );

  const { data: workflows } = useClientQueries(schema).workflows.useFindMany({
    where: {
      isDeleted: false,
      scope: "CASES",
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

  const reachableGatedStates = useMemo(() => {
    if (!workflows || !testcase) return [];
    const currentStateId = testcase.state.id;
    // Only target states that are STRICTLY AFTER the current state in the
    // workflow ordering — gates the entity hasn't already passed. Workflow
    // rows expose `order` so we can compare directly.
    const currentStateOrder =
      workflows.find((w) => w.id === currentStateId)?.order ?? -Infinity;
    return workflows
      .filter(
        (w) =>
          w.isEnabled &&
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
  }, [workflows, testcase]);

  // Disabled states are hidden from the picker, but the case's CURRENT state
  // stays listed so an existing selection still renders. The unfiltered list
  // keeps feeding the gate-order math above — dropping the current state there
  // would resolve its order to -Infinity and mark every gate reachable.
  const workflowOptions =
    workflows
      ?.filter((w) => w.isEnabled || w.id === testcase?.state.id)
      .map((workflow) => ({
        value: workflow.id.toString(),
        label: (
          // Use the shared WorkflowStateDisplay so the gated-state warning
          // glyph stays consistent everywhere a workflow state renders.
          <WorkflowStateDisplay
            state={{
              name: workflow.name,
              icon: { name: workflow.icon.name as IconName },
              color: { value: workflow.color.value },
              requiresReview: workflow.requiresReview,
            }}
            size="sm"
          />
        ),
      })) || [];

  // Same keep-current rule as workflowOptions: disabled templates are hidden
  // from the picker unless one is the case's current template.
  const templateOptions =
    templates
      ?.filter((t) => t.isEnabled || t.id === testcase?.template?.id)
      .map((template) => ({
        value: template.id.toString(),
        label: template.templateName,
      })) || [];

  const [selectedAttachmentIndex, setSelectedAttachmentIndex] = useState<
    number | null
  >(null);
  const [selectedAttachments, setSelectedAttachments] = useState<Attachments[]>(
    []
  );
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [selectedLinks, setSelectedLinks] = useState<LinkAttachmentInput[]>([]);
  const [pendingAttachmentChanges, setPendingAttachmentChanges] =
    useState<AttachmentChanges>({ edits: [], deletes: [] });

  const handleSelect = (attachments: Attachments[], index: number) => {
    setSelectedAttachments(attachments);
    setSelectedAttachmentIndex(index);
  };

  const handleClose = () => {
    setSelectedAttachmentIndex(null);
    setSelectedAttachments([]);
  };

  const [selectedTemplateId, setSelectedTemplateId] = useState<number | null>(
    testcase?.template.id
  );

  // In edit mode the fields follow the template picker, so a switch shows the
  // new template's fields straight away rather than after a save.
  const displayedTemplate =
    (isEditMode &&
      templates?.find((template) => template.id === selectedTemplateId)) ||
    testcase?.template;

  const methods = useForm<any>({
    mode: "onSubmit",
  });

  const {
    reset,
    control,
    handleSubmit,
    formState: { errors },
    getValues,
    watch,
  } = methods;

  // Draft auto-save. `draftBaseline` is the digest of the case as the editor
  // last reset to it; anything different is unsaved work. It is kept in step
  // with the reset in Effect 2 below rather than read from react-hook-form's
  // `isDirty`, which that effect invalidates every time it re-runs on a
  // background refetch.
  const [draftBaseline, setDraftBaseline] = useState<string | null>(null);
  // Steps restored from a draft. StepsForm owns its own field array and seeds
  // it from its `steps` prop, so restored steps have to arrive that way — a
  // form.reset() alone races with StepsForm's initialisation and loses.
  const [restoredDraftSteps, setRestoredDraftSteps] = useState<any[] | null>(
    null
  );
  /** Bumped on a draft restore to remount the field renderers — see its use
   * on the case-field key below. */
  const [draftRestoreNonce, setDraftRestoreNonce] = useState(0);
  // Values from a restored draft, held for the whole edit session rather than
  // applied once. Effect 2 below re-runs on every background refetch of the
  // case and resets the form to the saved values; without re-applying here, a
  // refetch seconds after the user clicks Restore silently throws their
  // recovered work away again. Cleared on Save, Cancel and Discard.
  const restoredDraftValuesRef = useRef<Record<string, any> | null>(null);

  // Tags and issues are form fields here, so the only state outside the form
  // worth capturing is which template is selected.
  const draftExtras = useMemo<CaseDraftExtras>(
    () => ({ templateId: selectedTemplateId }),
    [selectedTemplateId]
  );

  const draft = useCaseDraft({
    form: methods,
    scope: isValidCaseId ? { kind: "case", caseId: numericCaseId } : null,
    projectId: numericProjectId,
    userId: session?.user?.id,
    enabled: isEditMode,
    // A crash lands the user on the read-only view, so the draft has to be
    // discoverable there too — see the recovery banner below.
    detectWhenDisabled: canAddEdit,
    extras: draftExtras,
    baselineDigest: draftBaseline,
    baseVersion: testcase?.currentVersion ?? null,
  });

  // Client mirror of the strict-transitive gate. The inline error JSX
  // below the state Select renders directly off `transitionCheck`, and
  // `handleSave` re-runs the preflight before firing the mutation — no
  // `setError` effect required (and the previous version caused an
  // infinite render loop by depending on `errors.workflowId`).
  const transitionGate = useTransitionGateStatus(
    "CASE",
    testcase?.id ?? 0,
    testcase?.state.id ?? null,
    Number(projectId)
  );
  const watchedWorkflowId = watch("workflowId") as number | undefined;
  const transitionCheck = transitionGate.canTransitionTo(watchedWorkflowId);

  // What a template switch carries over, applied by Effect 2 over the new
  // template's saved values.
  const carriedValuesRef = useRef<Record<string, any> | null>(null);
  const [pendingTemplateSwitch, setPendingTemplateSwitch] =
    useState<PendingTemplateSwitch | null>(null);

  const applyTemplateSwitch = useCallback(
    (val: number) => {
      carriedValuesRef.current = getValues();
      setSelectedTemplateId(val);
    },
    [getValues]
  );

  /**
   * Asks first when the next template drops a field the user has edited. The
   * saved value of a dropped field stays on the case either way — it shows
   * with the orphaned values below — so only the unsaved edit is lost. Steps
   * are never dropped: the form keeps them whichever template is selected.
   */
  const handleTemplateChange = (val: number) => {
    if (val === selectedTemplateId) return;
    const enabledFieldsOf = (templateId: number | null) =>
      (
        templates?.find((template) => template.id === templateId)?.caseFields ||
        []
      ).filter(isEnabledField);
    const nextTemplate = templates?.find((template) => template.id === val);
    if (!nextTemplate) return;

    const values = getValues();
    const currentFields = enabledFieldsOf(selectedTemplateId);
    // A value still at the template default was not entered by the user, so
    // dropping it loses nothing either.
    const templateDefaults = templateFieldDefaults(currentFields);
    const lostFields = fieldsDroppedBySwitch(
      currentFields,
      enabledFieldsOf(val)
    )
      .filter((field) => {
        const fieldIdStr = field.caseField.id.toString();
        return (
          field.caseField.type.type !== "Steps" &&
          caseFieldValueChanged(
            values[fieldIdStr],
            savedCaseFieldValue(testcase.caseFieldValues, field)
          ) &&
          caseFieldValueChanged(
            values[fieldIdStr],
            templateDefaults[fieldIdStr]
          )
        );
      })
      .map((field) => field.caseField.displayName);

    if (lostFields.length > 0) {
      setPendingTemplateSwitch({
        templateId: val,
        templateName: nextTemplate.templateName,
        lostFields,
      });
      return;
    }
    applyTemplateSwitch(val);
  };

  // Effect 1: Initialize selectedTemplateId and form initialization state
  useEffect(() => {
    if (testcase && templates && !isFormInitialized.current) {
      setSelectedTemplateId(testcase.template.id ?? null);
      isFormInitialized.current = true;
    }
  }, [testcase, templates, setSelectedTemplateId]);

  // The template the form was last reset for; undefined until the first reset.
  const lastResetTemplateIdRef = useRef<number | null | undefined>(undefined);

  // Effect 2: React to selectedTemplateId changes to update schema and form defaults
  useEffect(() => {
    if (!isFormInitialized.current || !testcase || !templates) return;

    // A background refetch mid-edit must not reset the form — see
    // shouldResetCaseForm for why those runs happen so often.
    if (
      !shouldResetCaseForm({
        isEditMode,
        selectedTemplateId,
        lastResetTemplateId: lastResetTemplateIdRef.current,
        hasCarriedValues: carriedValuesRef.current !== null,
      })
    ) {
      return;
    }

    const selectedTemplate = templates.find(
      (template) => template.id === selectedTemplateId
    );
    const caseFieldsForSchema = (
      selectedTemplate?.caseFields || (selectedTemplateId === null ? [] : [])
    ).filter(isEnabledField);
    const newSchema = createFormSchema(caseFieldsForSchema, t);
    setFormSchema(newSchema);

    // Get current form values to preserve external issues
    const currentValues = getValues();

    // Restore defaultValues logic
    const defaultValues: Record<string, any> = {
      name: testcase.name,
      workflowId: testcase.state.id,
      folderId: testcase.folderId,
      estimate: testcase.estimate ? formatSeconds(testcase.estimate) : "",
      automated: testcase.automated,
      // Preserve the in-progress tag selection across re-runs of this effect (e.g. creating a tag
      // invalidates the Tags query and refetches the case, re-firing this reset). Without this the
      // user's edits to tags are silently reverted to the case's saved tags, like issues below.
      tags:
        currentValues.tags ||
        testcase.caseTags?.map((ct: any) => ct.tag.id) ||
        [],
      // Preserve existing issues value if it's already set (from external issues)
      //
      // Seeded from the links the Issues field owns rather than from every
      // link on the case: the field below is whichever picker the project's
      // integration selects, and two of the three never publish a full set
      // over this seed — the simple-url picker only writes its own additions
      // and removals, and a project with no active integration renders an
      // alert and writes nothing at all. An id no picker owns therefore rides
      // this value all the way to the save, which recreates the link from it.
      issues: currentValues.issues || pickerOwnedIssueIds(testcase.caseIssues),
      steps:
        testcase.steps?.map((stepP: any) => ({
          step: parseJsonToTipTap(stepP.step),
          expectedResult: parseJsonToTipTap(stepP.expectedResult),
          isShared: !!stepP.sharedStepGroupId,
          sharedStepGroupId: stepP.sharedStepGroupId,
          sharedStepGroupName: stepP.sharedStepGroup?.name,
          originalId: stepP.id,
        })) || [],
      templateId: selectedTemplateId,
    };

    caseFieldsForSchema.forEach((fieldMeta) => {
      defaultValues[fieldMeta.caseField.id.toString()] = savedCaseFieldValue(
        testcase.caseFieldValues,
        fieldMeta
      );
    });
    setDraftBaseline(
      caseDraftDigest(defaultValues, { templateId: selectedTemplateId })
    );

    // A switch from the template picker keeps what is being edited: the base
    // fields, the steps, and every field the two templates share. A field the
    // switch brings in starts from its template default when the case holds
    // no value for it, as it would on a new case. The baseline above stays
    // the case's own values, so all of this reads as unsaved work.
    const carried = carriedValuesRef.current;
    carriedValuesRef.current = null;
    if (carried) {
      const templateDefaults = templateFieldDefaults(caseFieldsForSchema);
      const nextValues = { ...defaultValues };
      for (const key of Object.keys(defaultValues)) {
        if (key === "templateId") continue;
        if (key in carried) {
          nextValues[key] = carried[key];
        } else if (
          defaultValues[key] === undefined &&
          !isEmptyFieldValue(templateDefaults[key])
        ) {
          nextValues[key] = templateDefaults[key];
        }
      }
      reset(nextValues);
      lastResetTemplateIdRef.current = selectedTemplateId;
      // The carried values already hold the restored draft, so they are what
      // a later run has to bring back.
      if (restoredDraftValuesRef.current) {
        restoredDraftValuesRef.current = nextValues;
      }
      return;
    }

    reset(defaultValues);
    lastResetTemplateIdRef.current = selectedTemplateId;
    // Re-apply a restored draft on the far side of the reset above, every time
    // this effect runs. The baseline stays the case's own values, so the
    // restored content reads as unsaved work and keeps auto-saving.
    if (restoredDraftValuesRef.current) {
      reset(restoredDraftValuesRef.current);
    }
    // isEditMode: leaving edit mode (Cancel, Save) resets to the saved case
    // even when the template did not change.
  }, [
    selectedTemplateId,
    isEditMode,
    testcase,
    templates,
    reset,
    setFormSchema,
    getValues,
    t,
    // parseJsonToTipTap, formatSeconds, emptyEditorContent are assumed stable
  ]);

  /**
   * Applies a restored draft over the case's saved values. Steps go through
   * `restoredDraftSteps` rather than the form: StepsForm seeds its field array
   * from its `steps` prop and a bare reset() races that initialisation.
   */
  const handleRestoreDraft = useCallback(() => {
    const payload = draft.acceptRestore();
    if (!payload) return;
    const values = reviveCaseDraftValues(payload) as Record<string, any>;
    if (Array.isArray(values.steps)) {
      setRestoredDraftSteps(values.steps);
    }
    restoredDraftValuesRef.current = values;
    // Only a real template id switches the template. A draft written while the
    // view was still initialising can carry 0, and switching to that empties
    // the field set and blanks the template picker — which looks exactly like
    // the restore having destroyed the case.
    const draftedTemplateId =
      typeof payload.extras?.templateId === "number" &&
      payload.extras.templateId > 0
        ? payload.extras.templateId
        : null;
    if (draftedTemplateId != null && draftedTemplateId !== selectedTemplateId) {
      // Effect 2 re-runs for the new template and applies the values above.
      setSelectedTemplateId(draftedTemplateId);
      setDraftRestoreNonce((n) => n + 1);
      return;
    }
    reset(values);
    setDraftRestoreNonce((n) => n + 1);
  }, [draft, reset, selectedTemplateId]);

  const handleDiscardDraft = useCallback(() => {
    restoredDraftValuesRef.current = null;
    setRestoredDraftSteps(null);
    draft.discardRestore();
  }, [draft]);

  /**
   * Read-mode banner action: enter edit mode with the draft already applied.
   * Restoring first consumes `pendingRestore`, so the edit-mode dialog does not
   * then ask the same question again.
   */
  const handleResumeFromDraft = useCallback(() => {
    handleRestoreDraft();
    setSelectedTemplateId(
      (current) => current ?? testcase?.template?.id ?? null
    );
    setIsEditMode(true);
  }, [handleRestoreDraft, testcase?.template?.id]);

  // "Load values from version" in the edit form: an earlier version's content
  // is laid over the form as unsaved work, the same way a recovered draft is,
  // and nothing is written until the user saves.
  const [versionLoadRequest, setVersionLoadRequest] = useState<number | null>(
    null
  );
  const [loadedFromVersion, setLoadedFromVersion] = useState<{
    version: number;
    skippedFields: string[];
    skippedTags: string[];
    skippedIssues: number;
    fieldValuesNotRecorded: boolean;
  } | null>(null);
  // Whether the user has changed anything since edit mode opened or a version
  // was last loaded. A form change alone is not proof: the rich text editors
  // report changes while they mount. So a change only counts once the user has
  // acted inside the form: a key or pointer press, typed or pasted input, or
  // a drop.
  const editedSinceLoadRef = useRef(false);
  const interactedSinceLoadRef = useRef(false);
  useEffect(() => {
    if (!isEditMode) return;
    editedSinceLoadRef.current = false;
    interactedSinceLoadRef.current = false;
    const markInteraction = (event: Event) => {
      const target = event.target as Element | null;
      if (
        target?.closest?.("form") &&
        !target.closest('[data-testid="load-from-version-button"]')
      ) {
        interactedSinceLoadRef.current = true;
      }
    };
    const interactionEvents = [
      "keydown",
      "pointerdown",
      "input",
      "paste",
      "drop",
    ];
    for (const type of interactionEvents) {
      document.addEventListener(type, markInteraction, true);
    }
    const subscription = watch(() => {
      if (interactedSinceLoadRef.current) editedSinceLoadRef.current = true;
    });
    return () => {
      for (const type of interactionEvents) {
        document.removeEventListener(type, markInteraction, true);
      }
      subscription.unsubscribe();
    };
  }, [isEditMode, watch]);

  const { data: versionToLoad } = useClientQueries(
    schema
  ).repositoryCaseVersions.useFindFirst(
    {
      where: {
        repositoryCaseId: numericCaseId,
        version: versionLoadRequest ?? -1,
        isDeleted: false,
      },
      include: { caseFieldVersionValues: true },
    },
    { enabled: versionLoadRequest !== null && isValidCaseId }
  );
  const versionTagNames = useMemo(
    () =>
      Array.isArray(versionToLoad?.tags)
        ? (versionToLoad.tags as unknown[]).filter(
            (name): name is string => typeof name === "string"
          )
        : [],
    [versionToLoad]
  );
  const versionIssueIds = useMemo(
    () =>
      Array.isArray(versionToLoad?.issues)
        ? (versionToLoad.issues as any[])
            .map((issue) => issue?.id)
            .filter((id): id is number => typeof id === "number")
        : [],
    [versionToLoad]
  );
  const { data: versionTags } = useClientQueries(schema).tags.useFindMany(
    {
      where: { name: { in: versionTagNames }, isDeleted: false },
      select: { id: true, name: true },
    },
    { enabled: !!versionToLoad }
  );
  // Only issues an integration owns: those are the links the Issues field
  // holds (see pickerOwnedIssueIds); the rest are left as the case has them.
  const { data: versionIssues } = useClientQueries(schema).issue.useFindMany(
    {
      where: {
        id: { in: versionIssueIds },
        isDeleted: false,
        integrationId: { not: null },
      },
      select: { id: true },
    },
    { enabled: !!versionToLoad }
  );

  // Every stored field value of the case. `testcase.caseFieldValues` leaves
  // out the values of fields outside the case's current template, and a
  // version can bring its own template back; without these the form would
  // show those fields empty and saving would clear them.
  const { data: storedFieldValues } = useClientQueries(
    schema
  ).caseFieldValues.useFindMany(
    {
      where: {
        testCaseId: numericCaseId,
        field: { isEnabled: true, isDeleted: false },
      },
      select: { id: true, fieldId: true, value: true },
    },
    { enabled: versionLoadRequest !== null && isValidCaseId }
  );

  useEffect(() => {
    if (
      versionLoadRequest === null ||
      versionToLoad?.version !== versionLoadRequest ||
      !versionTags ||
      !versionIssues ||
      !storedFieldValues ||
      !testcase?.template?.id ||
      !templates ||
      !isEditMode
    ) {
      return;
    }

    // The version's own template when the project still has it; a field is
    // matched by name either way.
    const template =
      templates.find((item) => item.id === versionToLoad.templateId) ??
      templates.find((item) => item.id === testcase.template.id);
    const templateId = template?.id ?? testcase.template.id;
    const templateFields = (template?.caseFields ?? []).filter(isEnabledField);
    const { values: loaded, skipped } = caseVersionToFormValues({
      version: versionToLoad,
      templateFields,
      tags: versionTags,
      linkableIssueIds: versionIssues.map((issue) => issue.id),
      formatEstimate: formatSeconds,
    });
    const current = getValues();
    const values: Record<string, any> = {
      workflowId: current.workflowId ?? testcase.state.id,
      folderId: current.folderId ?? testcase.folderId,
      automated: current.automated ?? testcase.automated,
      templateId,
    };
    // The case's own field values first, so a snapshot that recorded no field
    // values leaves them as they are.
    templateFields.forEach((fieldMeta) => {
      values[fieldMeta.caseField.id.toString()] = savedCaseFieldValue(
        storedFieldValues as ExtendedCases["caseFieldValues"],
        fieldMeta
      );
    });
    Object.assign(values, loaded);

    setRestoredDraftSteps(values.steps);
    restoredDraftValuesRef.current = values;
    editedSinceLoadRef.current = false;
    interactedSinceLoadRef.current = false;
    setLoadedFromVersion({
      version: versionToLoad.version,
      skippedFields: skipped.fields,
      skippedTags: skipped.tags,
      skippedIssues: skipped.issues,
      fieldValuesNotRecorded: skipped.fieldValuesNotRecorded,
    });
    setVersionLoadRequest(null);
    setDraftRestoreNonce((n) => n + 1);
    // Effect 2 only resets an edit-mode form when the template changes, and
    // then applies the values held above. With the template unchanged the
    // values have to be applied here.
    if (templateId === lastResetTemplateIdRef.current) {
      reset(values);
    } else {
      setSelectedTemplateId(templateId);
    }
  }, [
    versionLoadRequest,
    versionToLoad,
    versionTags,
    versionIssues,
    storedFieldValues,
    testcase,
    templates,
    isEditMode,
    getValues,
    reset,
  ]);

  /** Whether the form holds edits that loading a version would replace. */
  const hasEditsToReplace = useCallback(() => editedSinceLoadRef.current, []);

  const viewVersion = (version: string) => {
    router.push(`/projects/repository/${projectId}/${caseId}/${version}`);
  };

  const toggleCollapseRight = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setIsTransitioning(true);
    if (panelRightRef.current) {
      if (isCollapsedRight) {
        panelRightRef.current.expand();
      } else {
        panelRightRef.current.collapse();
      }
      setIsCollapsedRight(!isCollapsedRight);
    }
    setTimeout(() => setIsTransitioning(false), 300);
  };

  const toggleCollapseLeft = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setIsTransitioning(true);
    if (panelLeftRef.current) {
      if (isCollapsedLeft) {
        panelLeftRef.current.expand();
      } else {
        panelLeftRef.current.collapse();
      }
      setIsCollapsedLeft(!isCollapsedLeft);
    }
    setTimeout(() => setIsTransitioning(false), 300);
  };

  // Phase 14 CTX-03: one operationId per logical case save. beginOperation()
  // before the first write makes the global ZenStack fetcher stamp the same
  // X-Operation-Id header on every mutation below, so the RepositoryCases +
  // Steps + CaseFieldValues writes correlate into one DataChangeLog group.
  const { beginOperation, endOperation } = useOperationId();

  // mutateAsync (not mutate): the case UPDATE must complete INSIDE the
  // beginOperation()/endOperation() window so the global fetcher stamps its
  // X-Operation-Id and the model route attributes the audit actor. A
  // fire-and-forget `mutate` races the window — the name change then lands in
  // the audit log un-grouped and attributed to "System" instead of the editor
  // (and the refetch below could read the row before the write commits).
  const { mutateAsync: updateRepositoryCases } =
    useClientQueries(schema).repositoryCases.useUpdate();
  const { mutateAsync: updateCaseFieldValues } =
    useClientQueries(schema).caseFieldValues.useUpdate();
  const { mutateAsync: deleteCaseFieldValues } =
    useClientQueries(schema).caseFieldValues.useDelete();
  const { mutateAsync: createCaseFieldVersionValues } =
    useClientQueries(schema).caseFieldVersionValues.useCreate();
  const { mutateAsync: createAttachments } =
    useClientQueries(schema).attachments.useCreate();
  const { mutateAsync: updateAttachments } =
    useClientQueries(schema).attachments.useUpdate();
  const { mutateAsync: createSteps } =
    useClientQueries(schema).steps.useCreate();
  const { mutateAsync: updateManySteps } =
    useClientQueries(schema).steps.useUpdateMany();
  const { mutateAsync: createCaseFieldValues } =
    useClientQueries(schema).caseFieldValues.useCreate();
  // RepositoryCases.tags/issues are now EXPLICIT join models. ZenStack's
  // nested `set:` is unavailable on update, so the case's tag/issue links are
  // replaced by delete-all-then-create on the join models below.
  const { mutateAsync: deleteManyRepositoryCaseTag } =
    useClientQueries(schema).repositoryCaseTag.useDeleteMany();
  const { mutateAsync: createManyRepositoryCaseTag } =
    useClientQueries(schema).repositoryCaseTag.useCreateMany();
  const { mutateAsync: deleteManyRepositoryCaseIssue } =
    useClientQueries(schema).repositoryCaseIssue.useDeleteMany();
  const { mutateAsync: createManyRepositoryCaseIssue } =
    useClientQueries(schema).repositoryCaseIssue.useCreateMany();

  // Restore handleEditModeToggle
  const handleEditModeToggle = () => {
    if (!isEditMode) {
      setSelectedTemplateId(testcase.template.id ?? null);
    }
    setIsEditMode(!isEditMode);
  };

  const editParamProcessed = useRef(false);
  useEffect(() => {
    if (
      !editParamProcessed.current &&
      (startInEditMode || searchParams.get("edit") === "true") &&
      canAddEdit &&
      testcase?.template?.id &&
      !isEditMode
    ) {
      editParamProcessed.current = true;
      // The edit form mounts an editor per field and per step; rendering it
      // as a transition keeps the loaded view on screen until it is ready.
      startTransition(() => {
        setSelectedTemplateId(testcase.template.id);
        setIsEditMode(true);
      });
    }
  }, [searchParams, startInEditMode, canAddEdit, testcase, isEditMode]);

  // The case version the edit session started from. A background refetch
  // moves `testcase.currentVersion` without resetting the form, so the
  // comparison at save time needs the version the form was filled from.
  const editBaseVersionRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isEditMode) {
      editBaseVersionRef.current = null;
    } else if (
      editBaseVersionRef.current === null &&
      testcase?.currentVersion != null
    ) {
      editBaseVersionRef.current = testcase.currentVersion;
    }
  }, [isEditMode, testcase?.currentVersion]);
  const [caseChangedOpen, setCaseChangedOpen] = useState(false);
  const overwriteConfirmedRef = useRef(false);

  const handleCancel = () => {
    setIsEditMode(false);
    setSelectedTemplateId(testcase.template.id ?? null);
    setPendingAttachmentChanges({ edits: [], deletes: [] });
    setSelectedFiles([]);
    setSelectedLinks([]);
    // Cancel is an explicit "throw these edits away", so the draft goes too.
    draft.clear();
    setRestoredDraftSteps(null);
    restoredDraftValuesRef.current = null;
    setLoadedFromVersion(null);
    setVersionLoadRequest(null);
    // Form will be reset through the template change effect
    onEditExit?.(false);
  };

  const handleSave = async (data: any) => {
    setIsSubmitting(true);

    // Manual validation for all fields (no resolver, so we validate manually)
    let hasErrors = false;

    // Validate required base fields
    if (
      !data.name ||
      (typeof data.name === "string" && data.name.trim().length < 2)
    ) {
      methods.setError("name", {
        type: "manual",
        message: t("common.errors.caseNameRequired"),
      });
      hasErrors = true;
    }

    if (!data.workflowId) {
      methods.setError("workflowId", {
        type: "manual",
        message: t("common.errors.caseStateRequired"),
      });
      hasErrors = true;
    } else {
      // Strict-transitive review-gate preflight. The live inline error
      // rendered under the state Select reads off the same `transitionGate`,
      // so we DON'T also `setError` here — that would double-render the
      // message (once inline + once via `FormMessage`). Just flip
      // `hasErrors` to keep the submit guard from firing the mutation.
      const preflight = transitionGate.canTransitionTo(
        data.workflowId as number
      );
      if (!preflight.allowed && preflight.blockingGate) {
        hasErrors = true;
      }
    }

    if (!data.folderId) {
      methods.setError("folderId", {
        type: "manual",
        message: t("common.errors.caseFolderRequired"),
      });
      hasErrors = true;
    }

    // Validate estimate if provided
    if (data.estimate) {
      const durationInMilliseconds = parseDuration(data.estimate);
      if (durationInMilliseconds === null) {
        methods.setError("estimate", {
          type: "manual",
          message: t("common.validation.invalidDurationFormat"),
        });
        hasErrors = true;
      } else {
        const durationInSeconds = Math.round(durationInMilliseconds / 1000);
        if (durationInSeconds > MAX_DURATION) {
          methods.setError("estimate", {
            type: "manual",
            message: t("common.errors.estimateTooLarge"),
          });
          hasErrors = true;
        }
      }
    }

    // Validate custom fields
    const template = templates?.find((t) => t.id === selectedTemplateId);
    if (template) {
      for (const fieldMeta of template.caseFields.filter(isEnabledField)) {
        const fieldIdStr = fieldMeta.caseField.id.toString();
        const value = data[fieldIdStr];
        const fieldType = fieldMeta.caseField.type.type;
        const isRequired = fieldMeta.caseField.isRequired;

        if (isRequired) {
          // Validate required fields based on type
          if (fieldType === "Date") {
            if (!value || !(value instanceof Date) || isNaN(value.getTime())) {
              methods.setError(fieldIdStr, {
                type: "manual",
                message: `${fieldMeta.caseField.displayName} is required`,
              });
              hasErrors = true;
            }
          } else if (fieldType === "Text String" || fieldType === "Link") {
            if (
              !value ||
              (typeof value === "string" && value.trim().length === 0)
            ) {
              methods.setError(fieldIdStr, {
                type: "manual",
                message: `${fieldMeta.caseField.displayName} is required`,
              });
              hasErrors = true;
            }
          } else if (fieldType === "Multi-Select") {
            if (!Array.isArray(value) || value.length === 0) {
              methods.setError(fieldIdStr, {
                type: "manual",
                message: `${fieldMeta.caseField.displayName} is required`,
              });
              hasErrors = true;
            }
          } else if (
            fieldType === "Dropdown" ||
            fieldType === "Integer" ||
            fieldType === "Number"
          ) {
            if (value === null || value === undefined || value === "") {
              methods.setError(fieldIdStr, {
                type: "manual",
                message: `${fieldMeta.caseField.displayName} is required`,
              });
              hasErrors = true;
            }
          }
        }
      }
    }

    if (hasErrors) {
      setIsSubmitting(false);
      return;
    }

    // Transform null date values to undefined
    const cleanedData = { ...data };
    Object.keys(cleanedData).forEach((key) => {
      if (cleanedData[key] === null) {
        cleanedData[key] = undefined;
      }
    });

    // Ensure data.steps is an array
    const steps = Array.isArray(cleanedData.steps) ? cleanedData.steps : [];

    if (isLoadingSharedStepGroups && steps.some((s: any) => s.isShared)) {
      console.error(
        "Shared step definitions are still loading. Please wait and try again."
      );
      setIsSubmitting(false);
      return;
    }
    if (!sharedStepGroupsDataFromHook && steps.some((s: any) => s.isShared)) {
      console.error(
        "Could not load shared step definitions, but form uses shared steps. Cannot save version correctly."
      );
      setIsSubmitting(false);
      return;
    }

    // Save against the case as the server has it now, not as it was loaded:
    // someone else may have saved it while this form was open.
    const overwriteConfirmed = overwriteConfirmedRef.current;
    overwriteConfirmedRef.current = false;
    const latest = await refetch();
    const currentCase = (latest.data as any as ExtendedCases) ?? testcase;
    if (
      !overwriteConfirmed &&
      hasCaseChangedSinceLoad(
        editBaseVersionRef.current,
        currentCase.currentVersion
      )
    ) {
      setIsSubmitting(false);
      setCaseChangedOpen(true);
      return;
    }

    try {
      // Phase 14 CTX-03: open the logical save group. Every ZenStack write
      // below shares this operationId via the global fetcher's X-Operation-Id
      // header.
      beginOperation();
      const estimateDuration = data.estimate
        ? parseDuration(data.estimate as string)
        : null;
      const estimateInSeconds =
        estimateDuration != null ? Math.round(estimateDuration / 1000) : null;

      // Ensure arrays are properly typed
      const tagsArray = Array.isArray(data.tags) ? data.tags : [];
      const issuesArray = Array.isArray(data.issues) ? data.issues : [];

      // Update the test case, incrementing currentVersion
      await updateRepositoryCases({
        where: { id: Number(caseId) },
        data: {
          name: data.name as string,
          stateId: data.workflowId as number,
          folderId: data.folderId as number,
          estimate: estimateInSeconds,
          automated: data.automated as boolean,
          currentVersion: currentCase.currentVersion + 1,
          templateId: data.templateId || undefined,
        },
      });
      if (data.folderId !== currentCase.folderId) {
        void queryClient.invalidateQueries({ queryKey: ["folderStats"] });
      }

      // Replace the case's tag links on the explicit join model. ZenStack v3
      // has no nested `set:` on update, so delete-all-then-create the new set.
      await deleteManyRepositoryCaseTag({
        where: { caseId: Number(caseId) },
      });
      const tagLinks = tagsArray.map((tagId: number) => ({
        caseId: Number(caseId),
        tagId,
      }));
      if (tagLinks.length > 0) {
        await createManyRepositoryCaseTag({
          data: tagLinks,
          skipDuplicates: true,
        });
      }

      // Write the case's issue links on the explicit join model, covering
      // only the links the Issues picker owns — see planCaseIssueLinkWrite for
      // why the rest are held out rather than resubmitted. A link that stays
      // keeps its row.
      const { keptIssueIds, linkedIssueIds } = planCaseIssueLinkWrite(
        currentCase.caseIssues,
        issuesArray
      );

      // Without Add/Edit on Issues the picker is read-only, so there is no
      // link change to write.
      if (canEditIssues) {
        await deleteManyRepositoryCaseIssue({
          where: {
            caseId: Number(caseId),
            ...(keptIssueIds.length > 0
              ? { issueId: { notIn: keptIssueIds } }
              : {}),
          },
        });
        const issueLinks = linkedIssueIds.map((issueId: number) => ({
          caseId: Number(caseId),
          issueId,
        }));
        if (issueLinks.length > 0) {
          await createManyRepositoryCaseIssue({
            data: issueLinks,
            skipDuplicates: true,
          });
        }
      }

      // Refetch to ensure we have the updated currentVersion from the database
      const refetchResult = await refetch();
      const updatedTestCase = refetchResult.data as ExtendedCases;

      if (!updatedTestCase) {
        throw new Error("Failed to refetch updated test case");
      }

      if (data.steps) {
        const existingSteps = currentCase?.steps || [];
        interface FormStepData {
          step: any;
          expectedResult?: any;
          isShared?: boolean;
          sharedStepGroupId?: number | null;
          originalId?: number | null;
          placeholderId?: string;
        }
        const submittedSteps: FormStepData[] = data.steps as FormStepData[];

        const stepsToDelete = existingSteps.filter(
          (existingStep) =>
            !submittedSteps.some(
              (submittedStep: FormStepData) =>
                (submittedStep.originalId &&
                  submittedStep.originalId === existingStep.id) ||
                (submittedStep.placeholderId &&
                  submittedStep.placeholderId ===
                    (existingStep as any).placeholderId)
            )
        );
        if (stepsToDelete.length > 0) {
          await updateManySteps({
            where: { id: { in: stepsToDelete.map((s) => s.id) } },
            data: { isDeleted: true },
          });
        }

        const stepPromises = submittedSteps.map(
          async (step: FormStepData, index: number) => {
            if (step.originalId) {
              const existingDatabaseStep = existingSteps.find(
                (s) => s.id === step.originalId
              );
              const updateData: StepsUpdateArgs["data"] = {};
              let requiresUpdate = false;
              // Someone else removed this step while the form was open;
              // overwriting with these edits brings it back.
              if (!existingDatabaseStep) {
                updateData.isDeleted = false;
                requiresUpdate = true;
              }
              if (index !== existingDatabaseStep?.order) {
                updateData.order = index;
                requiresUpdate = true;
              }
              if (step.isShared && step.sharedStepGroupId) {
                if (
                  existingDatabaseStep?.sharedStepGroupId !==
                  step.sharedStepGroupId
                ) {
                  updateData.sharedStepGroup = {
                    connect: { id: step.sharedStepGroupId },
                  };
                  requiresUpdate = true;
                }
                const emptyContentStr = JSON.stringify(emptyEditorContent);
                // Compare documents, not their serializations: the stored
                // value is a jsonb object whose key order Postgres does not
                // preserve, so a string compare reports a change every time.
                if (
                  !tipTapJSONEquals(existingDatabaseStep?.step, emptyContentStr)
                ) {
                  updateData.step = emptyContentStr;
                  requiresUpdate = true;
                }
                if (
                  !tipTapJSONEquals(
                    existingDatabaseStep?.expectedResult,
                    emptyContentStr
                  )
                ) {
                  updateData.expectedResult = emptyContentStr;
                  requiresUpdate = true;
                }
              } else {
                if (existingDatabaseStep?.sharedStepGroupId) {
                  updateData.sharedStepGroup = { disconnect: true };
                  requiresUpdate = true;
                }
                const currentStepContent = JSON.stringify(
                  step.step || emptyEditorContent
                );
                if (
                  !tipTapJSONEquals(
                    existingDatabaseStep?.step,
                    currentStepContent
                  ) ||
                  updateData.sharedStepGroup?.disconnect
                ) {
                  updateData.step = currentStepContent;
                  requiresUpdate = true;
                }
                const currentExpectedResultContent = JSON.stringify(
                  step.expectedResult || emptyEditorContent
                );
                if (
                  !tipTapJSONEquals(
                    existingDatabaseStep?.expectedResult,
                    currentExpectedResultContent
                  ) ||
                  updateData.sharedStepGroup?.disconnect
                ) {
                  updateData.expectedResult = currentExpectedResultContent;
                  requiresUpdate = true;
                }
              }
              if (requiresUpdate) {
                return updateManySteps({
                  where: { id: step.originalId },
                  data: updateData,
                });
              }
            } else {
              const createData: StepsCreateArgs["data"] = {
                order: index,
                testCase: { connect: { id: Number(caseId) } },
              };
              if (step.isShared && step.sharedStepGroupId) {
                createData.step = JSON.stringify(emptyEditorContent);
                createData.expectedResult = JSON.stringify(emptyEditorContent);
                createData.sharedStepGroup = {
                  connect: { id: step.sharedStepGroupId },
                };
              } else {
                createData.step = JSON.stringify(
                  step.step || emptyEditorContent
                );
                createData.expectedResult = JSON.stringify(
                  step.expectedResult || emptyEditorContent
                );
              }
              return createSteps({ data: createData });
            }
            return Promise.resolve();
          }
        );
        await Promise.all(stepPromises);
      } else if (currentCase?.steps && currentCase.steps.length > 0) {
        await updateManySteps({
          where: { id: { in: currentCase.steps.map((s) => s.id) } },
          data: { isDeleted: true },
        });
      }

      const prependString = session?.user?.id;
      const sanitizedFolder = `${projectId}`;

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

      const createAttachmentsPromises = selectedFiles.map(async (file) => {
        const fileUrl = await fetchSignedUrl(
          file,
          `/api/get-attachment-url/`,
          `${sanitizedFolder}/${prependString}`
        );
        const newAttachment = await createAttachments({
          data: {
            testCase: { connect: { id: Number(caseId) } },
            url: fileUrl,
            name: file.name,
            note: "",
            mimeType: file.type,
            size: BigInt(file.size),
            createdBy: { connect: { id: session!.user.id } },
          },
        });
        return {
          id: newAttachment?.id || 0,
          testCaseId: newAttachment?.testCaseId || 0,
          url: fileUrl,
          name: file.name,
          note: "",
          isDeleted: false,
          mimeType: file.type,
          size: BigInt(file.size),
          createdAt: new Date(),
          createdById: session!.user.id,
        };
      });
      const createLinkPromises = selectedLinks.map(async (link) => {
        const newAttachment = await createAttachments({
          data: {
            testCase: { connect: { id: Number(caseId) } },
            url: link.url,
            name: link.name,
            note: link.note ?? "",
            mimeType: link.mimeType,
            size: BigInt(link.size),
            createdBy: { connect: { id: session!.user.id } },
          },
        });
        return {
          id: newAttachment?.id || 0,
          testCaseId: newAttachment?.testCaseId || 0,
          url: link.url,
          name: link.name,
          note: link.note ?? "",
          isDeleted: false,
          mimeType: link.mimeType,
          size: BigInt(link.size),
          createdAt: new Date(),
          createdById: session!.user.id,
        };
      });
      const newAttachments = await Promise.all([
        ...createAttachmentsPromises,
        ...createLinkPromises,
      ]);

      // Get existing attachments, applying pending edits and filtering out deleted ones
      // Explicitly pick only primitive fields to avoid relation objects
      const existingAttachmentsForVersion = (currentCase.attachments || [])
        .filter((att) => !pendingAttachmentChanges.deletes.includes(att.id))
        .map((att) => {
          const edit = pendingAttachmentChanges.edits.find(
            (e) => e.id === att.id
          );
          return {
            id: att.id,
            testCaseId: att.testCaseId,
            url: att.url,
            name: edit?.name ?? att.name,
            note: edit?.note ?? att.note,
            isDeleted: att.isDeleted,
            mimeType: att.mimeType,
            size: BigInt(att.size),
            createdAt: att.createdAt,
            createdById: att.createdById,
          };
        });

      const allAttachmentsForVersion = [
        ...existingAttachmentsForVersion,
        ...newAttachments,
      ];
      // Explicitly pick only the fields needed for version JSON storage
      // Avoid spreading to prevent relation objects from being included
      const attachmentsJson = allAttachmentsForVersion.map((attachment) => ({
        id: attachment.id,
        testCaseId: attachment.testCaseId,
        url: attachment.url,
        name: attachment.name,
        note: attachment.note,
        isDeleted: attachment.isDeleted,
        mimeType: attachment.mimeType,
        size: attachment.size.toString(),
        createdAt:
          attachment.createdAt instanceof Date
            ? attachment.createdAt.toISOString()
            : attachment.createdAt,
        createdById: attachment.createdById,
      }));

      const tagNames = tagsArray
        .map(
          (tagId: number) =>
            tags?.find((tag: { id: number; name: string }) => tag.id === tagId)
              ?.name
        )
        .filter((name: string | undefined): name is string => !!name);
      // Resolve issue details for version snapshot
      // First check existing case issues, then fetch any newly linked ones
      const knownIssues =
        currentCase.caseIssues?.map((ci: any) => ci.issue) || [];
      const newIssueIds = issuesArray
        .filter((id: any) => id != null)
        .filter((id: number) => !knownIssues.some((iss: any) => iss.id === id));

      let fetchedNewIssues: {
        id: number;
        name: string;
        externalId: string | null;
      }[] = [];
      if (newIssueIds.length > 0) {
        try {
          const res = await apiFetch(
            `/api/model/issue/findMany?q=${encodeURIComponent(
              JSON.stringify({
                where: { id: { in: newIssueIds } },
                select: { id: true, name: true, externalId: true },
              })
            )}`
          );
          if (res.ok) {
            const json = await res.json();
            fetchedNewIssues = json.data ?? json;
          }
        } catch (e) {
          console.error("Failed to fetch newly linked issues for version:", e);
        }
      }

      const allAvailableIssues = [...knownIssues, ...fetchedNewIssues];
      const pickerIssuesForVersion = issuesArray
        .filter((id: any) => id != null)
        .map((issueId: number) => {
          const issue = allAvailableIssues.find(
            (iss: any) => iss.id === issueId
          );
          return issue
            ? { id: issue.id, name: issue.name, externalId: issue.externalId }
            : null;
        })
        .filter(Boolean);

      // The form value carries the tracker picker's set only, so requirement
      // links have to be re-united with it before the snapshot is written --
      // see `mergeRequirementLinksIntoVersionIssues` for why leaving them out
      // made version history lossy.
      const issuesDataForVersion = mergeRequirementLinksIntoVersionIssues(
        pickerIssuesForVersion as {
          id: number;
          name: string;
          externalId: string | null;
        }[],
        currentCase.caseIssues
      );

      const resolvedStepsForVersion: any[] = [];
      if (data.steps && Array.isArray(data.steps)) {
        for (const stepItem of data.steps as any[]) {
          if (stepItem.isShared && stepItem.sharedStepGroupId) {
            const group = sharedStepGroupsDataFromHook?.find(
              (g) => g.id === stepItem.sharedStepGroupId
            );
            if (group && group.items && group.items.length > 0) {
              for (const sharedItem of group.items) {
                let parsedStepContent = emptyEditorContent;
                try {
                  parsedStepContent =
                    typeof sharedItem.step === "string"
                      ? JSON.parse(sharedItem.step)
                      : sharedItem.step || emptyEditorContent;
                } catch (e) {
                  console.error(
                    "Error parsing sharedItem.step (page.tsx):",
                    sharedItem.step,
                    e
                  );
                }
                let parsedExpectedResultContent = emptyEditorContent;
                try {
                  if (sharedItem.expectedResult) {
                    parsedExpectedResultContent =
                      typeof sharedItem.expectedResult === "string"
                        ? JSON.parse(sharedItem.expectedResult)
                        : sharedItem.expectedResult || emptyEditorContent;
                  }
                } catch (e) {
                  console.error(
                    "Error parsing sharedItem.expectedResult (page.tsx):",
                    sharedItem.expectedResult,
                    e
                  );
                }
                resolvedStepsForVersion.push({
                  step: parsedStepContent,
                  expectedResult: parsedExpectedResultContent,
                });
              }
            } else {
              console.warn(
                `Shared step group ID ${stepItem.sharedStepGroupId} (Name: "${stepItem.sharedStepGroupName || "N/A"}") not found or has no items. SKIPPED in version (page.tsx).`
              );
            }
          } else {
            resolvedStepsForVersion.push({
              step: stepItem.step || emptyEditorContent,
              expectedResult: stepItem.expectedResult || emptyEditorContent,
            });
          }
        }
      }

      // Create version snapshot using centralized API endpoint
      // Note: The test case was already updated with currentVersion + 1 above and refetched
      const versionResponse = await apiFetch(
        `/api/repository/cases/${updatedTestCase.id}/versions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            // No version specified - will use currentVersion (already incremented and refetched)
            // No creator or createdAt either: the version is credited to the
            // signed-in user and dated now.
            overrides: {
              name: data.name as string,
              stateId: data.workflowId as number,
              stateName:
                workflows?.find((w) => w.id === data.workflowId)?.name ||
                updatedTestCase.state?.name ||
                "Unknown",
              automated: data.automated as boolean,
              estimate: estimateInSeconds,
              steps: resolvedStepsForVersion,
              tags: tagNames,
              issues: issuesDataForVersion,
              attachments: attachmentsJson,
              order: updatedTestCase.order,
            },
          }),
        }
      );

      if (!versionResponse.ok) {
        const errorData = await versionResponse.json();
        throw new Error(
          `Failed to create case version: ${errorData.error || "Unknown error"}`
        );
      }

      const { version: newCaseVersion } = await versionResponse.json();
      void queryClient.invalidateQueries({
        queryKey: ["zenstack", "RepositoryCaseVersions"],
      });

      const formFields = Object.entries(data)
        .filter(
          ([key]) =>
            ![
              "name",
              "workflowId",
              "estimate",
              "automated",
              "tags",
              "steps",
              "templateId",
              "folderId",
              "issues",
            ].includes(key)
        )
        .map(([fieldId, value]) => {
          const selectedTemplateForFieldLookup = templates?.find(
            (template) => template.id === data.templateId
          );
          const caseField = selectedTemplateForFieldLookup?.caseFields.find(
            (field) => field.caseField.id.toString() === fieldId
          );
          return {
            fieldId: Number(fieldId),
            value,
            displayName: caseField?.caseField.displayName || fieldId.toString(),
          };
        })
        .filter(({ fieldId }) => !isNaN(fieldId));

      // A cleared field has no value row and no version row, as Add Case
      // stores it; "" and null both mean cleared.
      const isCleared = (value: unknown) =>
        value === undefined || value === null || value === "";

      const createCaseFieldVersionValuesPromises = formFields
        .filter(({ value }) => !isCleared(value))
        .map(
          async ({
            displayName,
            value,
          }: {
            displayName: string;
            value: any;
          }) => {
            await createCaseFieldVersionValues({
              data: {
                version: { connect: { id: newCaseVersion.id } },
                field: displayName,
                value: value,
              },
            });
          }
        );
      await Promise.all(createCaseFieldVersionValuesPromises);

      // Sync CaseFieldValues (the main table that's displayed on the details page)
      const existingFieldValues = currentCase.caseFieldValues || [];
      const caseFieldValuesSyncPromises = formFields.map(
        async ({ fieldId, value }: { fieldId: number; value: any }) => {
          const existingValue = existingFieldValues.find(
            (cfv) => cfv.fieldId === fieldId
          );

          if (existingValue && isCleared(value)) {
            // Cleared: remove the row rather than storing null or 0
            await deleteCaseFieldValues({
              where: { id: existingValue.id },
            });
          } else if (existingValue) {
            // Update existing field value
            await updateCaseFieldValues({
              where: { id: existingValue.id },
              data: { value },
            });
          } else if (!isCleared(value)) {
            // Create new field value only if there's an actual value
            await createCaseFieldValues({
              data: {
                testCase: { connect: { id: Number(caseId) } },
                field: { connect: { id: fieldId } },
                value: value,
              },
            });
          }
        }
      );
      await Promise.all(caseFieldValuesSyncPromises);

      setIsSubmitting(false);
      setIsEditMode(false);
      setPendingAttachmentChanges({ edits: [], deletes: [] });
      setSelectedFiles([]);
      setSelectedLinks([]);
      // The edits are now on the case itself, so the draft describing them is
      // spent. This also drops the restored-steps override below.
      draft.clear();
      setRestoredDraftSteps(null);
      restoredDraftValuesRef.current = null;
      setLoadedFromVersion(null);
      setVersionLoadRequest(null);
      void refetch();
      onEditExit?.(true);
    } catch (error) {
      console.error("Error in handleSave:", error);
      setIsSubmitting(false);
      return;
    } finally {
      // Close the logical save group so the operationId can't leak into a
      // later, unrelated request.
      endOperation();
    }
  };

  useEffect(() => {
    if (!isLoading && folders) {
      const formattedData = folders.map((folder) => ({
        id: folder.id,
        parent: folder.parentId ?? 0,
        text: folder.name,
        droppable: true,
        hasChildren: folders.some((f) => f.parentId === folder.id),
        data: folder,
        directCaseCount: 0,
        totalCaseCount: 0,
      }));

      const getHierarchy = (folderId: number | null): FolderNode[] => {
        if (!folderId) return [];
        const folder = formattedData.find((f) => f.id === folderId);
        if (!folder) return [];
        return [...getHierarchy(folder.parent as number), folder];
      };

      if (testcase?.folder) {
        const hierarchy = getHierarchy(testcase.folder.id);
        setFolderHierarchy(hierarchy);
        setBreadcrumbItems(hierarchy);
      }
    }
  }, [folders, isLoading, testcase?.folder]);

  // Handle hash-based scrolling (e.g., #comments)
  const scrolledHashRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isLoading && typeof window !== "undefined") {
      const hash = window.location.hash;
      // Scroll once per hash so loading-state flips don't yank the viewport back
      if (hash && scrolledHashRef.current !== hash) {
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

  // Fetch JUnit-specific data if this is an automated case
  const isJUnitCase = isAutomatedCaseSource(testcase?.source);
  const { data: junitSteps } = useClientQueries(
    schema
  ).jUnitTestStep.useFindMany(
    isJUnitCase ? { where: { repositoryCaseId: testcase.id } } : undefined,
    { enabled: isJUnitCase }
  );
  const { data: junitAttachments } = useClientQueries(
    schema
  ).jUnitAttachment.useFindMany(
    isJUnitCase ? { where: { repositoryCaseId: testcase.id } } : undefined,
    { enabled: isJUnitCase }
  );
  const { data: junitProperties } = useClientQueries(
    schema
  ).jUnitProperty.useFindMany(
    isJUnitCase ? { where: { repositoryCaseId: testcase.id } } : undefined,
    { enabled: isJUnitCase }
  );

  const _testcaseForModal: ExtendedCases | undefined = data
    ? (data as any as ExtendedCases)
    : undefined;

  // Wait for all data to load - this prevents the flash
  if (isAuthLoading || isLoading || isLoadingPermissions || isProjectLoading) {
    return <Loading />;
  }

  if (!isValidProjectId) {
    router.push(`/404`);
    return null;
  }

  // NOW check if case exists - only after loading is complete
  if (!data || error) {
    if (inSheet) {
      // Inside the Sheet we don't own the route — close the Sheet instead of
      // navigating the list underneath it.
      setTimeout(() => onClose?.(), 100);
    } else {
      // Use a small delay to prevent race conditions on refresh
      setTimeout(() => {
        router.push(`/projects/repository/${projectId}?page=1&pageSize=10`);
      }, 100);
    }
    return (
      <div className="p-4 text-center text-muted-foreground">
        {t("repository.cases.notFound")}
      </div>
    );
  }

  return (
    <FormProvider {...methods}>
      <form
        ref={setRootRef}
        onSubmit={handleSubmit(handleSave)}
        className="flex h-full flex-col"
      >
        <div>
          {isSubmitting && (
            <LoadingSpinnerAlert className="h-[120px] w-[120px] text-primary" />
          )}
          <div className="px-6">
            {!isEditMode && (
              <CaseDraftRecoveryBanner
                draft={draft.pendingRestore}
                onResume={handleResumeFromDraft}
                onDiscard={handleDiscardDraft}
              />
            )}
            <ReviewStatusBanner
              entityType="CASE"
              entityId={testcase.id}
              projectId={Number(projectId)}
              entityName={testcase.name}
              reachableGatedStates={reachableGatedStates}
              currentStateId={testcase.state.id}
            />
          </div>
          <CardHeader className="pt-2">
            <CardTitle>
              <div className="flex items-center justify-between gap-2">
                {isEditMode && !isSubmitting && folders ? (
                  <FormField
                    control={control}
                    name="folderId"
                    render={({ field }) => (
                      <FormItem className="mb-2">
                        <FormControl>
                          <FolderSelect
                            value={
                              field.value as string | number | null | undefined
                            }
                            onChange={(val) => {
                              let numericValue: number | undefined;
                              if (
                                val !== null &&
                                val !== undefined &&
                                val !== ""
                              ) {
                                const n = Number(val);
                                if (!isNaN(n)) {
                                  numericValue = n;
                                }
                              }
                              field.onChange(numericValue);
                            }}
                            folders={transformedFolders}
                            isLoading={isFoldersLoading}
                            disabled={isSubmitting}
                            className="w-full md:w-auto"
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                ) : (
                  <BreadcrumbComponent
                    breadcrumbItems={breadcrumbItems}
                    projectId={Number(projectId)}
                  />
                )}
                {!isEditMode && (
                  <RecordId
                    type="TEST_CASE"
                    id={testcase.id}
                    projectId={numericProjectId}
                    className="shrink-0 whitespace-nowrap"
                  />
                )}
                {/* Shares the folder-select row: in edit mode the right side
                    of this row is free (RecordId is read-mode only). */}
                {isEditMode && !isSubmitting && (
                  <CaseDraftStatus
                    status={draft.status}
                    lastSavedAt={draft.lastSavedAt}
                    className="shrink-0 whitespace-nowrap"
                  />
                )}
              </div>
              <div className="flex max-w-full items-start justify-between text-lg text-primary md:text-xl">
                {isEditMode && !isSubmitting ? (
                  <div className="me-6 -mt-2 w-full">
                    <FormField
                      control={control}
                      name="name"
                      render={({ field }: { field: any }) => (
                        <FormItem>
                          <FormLabel className="sr-only">
                            {t("common.name")}
                          </FormLabel>
                          <FormControl>
                            <Textarea
                              {...field}
                              className="text-lg md:text-xl"
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <span className="absolute inset-s-0 top-0 ms-[-18px] mt-2.5">
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </span>
                  </div>
                ) : (
                  <div className="flex w-fit items-center space-x-2">
                    {/* 2.5.8 Target Size: `asChild` renders one anchor with the
                        button's styles. Nesting the button inside the link put
                        a target inside a target, leaving the outer one all but
                        unclickable. */}
                    {!isEditMode && !inSheet && (
                      <Button
                        asChild
                        variant="outline"
                        size="icon"
                        className="me-2"
                        aria-label={t("common.aria.backToTestCase")}
                      >
                        <Link
                          href={`/projects/repository/${projectId}?${
                            testcase.folder?.id
                              ? `node=${testcase.folder.id}&`
                              : ""
                          }case=${testcase.id}`}
                        >
                          <ArrowLeft className="h-4 w-4" />
                        </Link>
                      </Button>
                    )}
                    <CaseDisplay
                      id={testcase.id}
                      name={testcase.name}
                      size="xl"
                      source={testcase.source}
                      automated={testcase.automated}
                      hasParameters={testcase.hasParameters}
                    />
                  </div>
                )}
                <div className="flex w-fit items-center space-x-2">
                  {!isEditMode && !headerCompact && (
                    <VersionSelect
                      versions={versions || []}
                      currentVersion={testcase.currentVersion.toString()}
                      onVersionChange={viewVersion}
                      userDateFormat={session?.user.preferences?.dateFormat}
                      userTimeFormat={session?.user.preferences?.timeFormat}
                    />
                  )}
                  {isEditMode && !isSubmitting ? (
                    <div className="w-full space-y-2">
                      <div className="flex items-center space-x-2">
                        {(() => {
                          // Save-blocked detection: either the strict-
                          // transitive gate is firing OR react-hook-form
                          // has at least one error from the previous
                          // validation pass. Either path puts the button
                          // in the red-ring + disabled + hover-tooltip
                          // state so the user doesn't keep clicking on a
                          // submit that won't fire.
                          const gateBlocked =
                            !transitionCheck.allowed &&
                            transitionCheck.blockingGate;
                          const formHasErrors = Object.keys(errors).length > 0;
                          const saveBlocked = gateBlocked || formHasErrors;
                          const tooltipMessage = gateBlocked
                            ? t("reviews.transitionGate.blockedByGate", {
                                gateName: transitionCheck.blockingGate!.name,
                              })
                            : t(
                                "reviews.transitionGate.saveBlockedByFormErrors"
                              );

                          if (!saveBlocked) {
                            return (
                              <Button
                                type="submit"
                                variant="default"
                                className={compactActionClass}
                              >
                                {renderActionButtonContent(
                                  Save,
                                  t("common.actions.save")
                                )}
                              </Button>
                            );
                          }

                          // Wrap in a `span` so the Tooltip still
                          // receives pointer events even when the inner
                          // Button is `disabled` (disabled buttons swallow
                          // pointer events in most browsers).
                          return (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span tabIndex={0}>
                                  <Button
                                    type="submit"
                                    variant="default"
                                    disabled
                                    className={`ring-2 ring-destructive ring-offset-2 ring-offset-background ${compactActionClass}`}
                                  >
                                    {renderActionButtonContent(
                                      Save,
                                      t("common.actions.save")
                                    )}
                                  </Button>
                                </span>
                              </TooltipTrigger>
                              <TooltipContent>{tooltipMessage}</TooltipContent>
                            </Tooltip>
                          );
                        })()}
                        <Button
                          type="button"
                          variant="outline"
                          onClick={handleCancel}
                          disabled={isLoadingSharedStepGroups}
                          className={compactActionClass}
                        >
                          {renderActionButtonContent(
                            CircleSlash2,
                            t("common.cancel")
                          )}
                        </Button>
                      </div>
                      {errors.root && (
                        <div
                          className="bg-destructive p-2 text-sm text-destructive-foreground"
                          role="alert"
                        >
                          {errors.root.message}
                        </div>
                      )}
                      <div className="flex w-full items-stretch justify-end gap-2">
                        <LoadFromVersionMenu
                          versions={versions || []}
                          currentVersion={testcase.currentVersion}
                          hasUnsavedEdits={hasEditsToReplace}
                          onLoad={setVersionLoadRequest}
                          dateFormat={session?.user.preferences?.dateFormat}
                          timeFormat={session?.user.preferences?.timeFormat}
                          timezone={session?.user.preferences?.timezone}
                        />
                        {/* Deleting takes the Delete permission, and automated
                            test cases are never deleted here. */}
                        {canDelete &&
                          !isAutomatedCaseSource(testcase.source) && (
                            <>
                              <Button
                                variant="destructive"
                                className={`h-auto px-2 py-1 ${compactActionClass || "flex-1"}`}
                                type="button"
                                onClick={() => setIsDeleteCaseOpen(true)}
                              >
                                {renderActionButtonContent(
                                  Trash,
                                  t("common.actions.delete")
                                )}
                              </Button>
                              {isDeleteCaseOpen && (
                                <DeleteCaseModal
                                  testcase={testcase}
                                  open={isDeleteCaseOpen}
                                  onClose={() => setIsDeleteCaseOpen(false)}
                                  onDeleteSuccess={
                                    inSheet ? onClose : undefined
                                  }
                                />
                              )}
                            </>
                          )}
                      </div>
                    </div>
                  ) : headerCompact ? (
                    <div className="flex items-center justify-end space-x-2">
                      <RequestReviewButton
                        entityType="CASE"
                        entityId={testcase.id}
                        projectId={Number(projectId)}
                        currentStateId={testcase.state.id}
                        reachableGatedStates={reachableGatedStates}
                      />
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            aria-label={t("common.actions.actionsLabel")}
                            data-testid="case-actions-menu"
                          >
                            <MoreVertical className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {canAddEdit && (
                            <DropdownMenuItem
                              className="flex cursor-pointer items-center"
                              onClick={handleEditModeToggle}
                              disabled={isLoadingSharedStepGroups}
                              data-testid="edit-test-case-button"
                            >
                              <SquarePen className="me-2 h-4 w-4" />
                              <span>{t("common.actions.edit")}</span>
                            </DropdownMenuItem>
                          )}
                          {quickScriptEnabled && canAddEdit && (
                            <DropdownMenuItem
                              className="flex cursor-pointer items-center"
                              onClick={() => setIsQuickScriptModalOpen(true)}
                              data-testid="quickscript-case-button"
                            >
                              <ScrollText className="me-2 h-4 w-4" />
                              <span>{t("common.pageTitles.quickscript")}</span>
                            </DropdownMenuItem>
                          )}
                          {runAutomatedTargets.length > 0 && (
                            <RunAutomatedCaseMenuItem
                              onSelect={() => setIsRunAutomatedOpen(true)}
                            />
                          )}
                          <DropdownMenuItem
                            className="flex cursor-pointer items-center"
                            onClick={() => setIsCaseAuditOpen(true)}
                            data-testid="case-actions-activity-log"
                          >
                            <History className="me-2 h-4 w-4" />
                            <span>{t("common.fields.activityLog")}</span>
                          </DropdownMenuItem>
                          {versions && versions.length > 1 && (
                            <DropdownMenuSub>
                              <DropdownMenuSubTrigger
                                className="flex cursor-pointer items-center"
                                data-testid="case-actions-version"
                              >
                                <GitBranch className="me-2 h-4 w-4" />
                                <span>{t("common.fields.version")}</span>
                                <Badge className="ms-2 text-xs text-primary-foreground">
                                  {t("common.version.prefix")}
                                  {testcase.currentVersion}
                                </Badge>
                              </DropdownMenuSubTrigger>
                              <DropdownMenuSubContent>
                                {versions.map((v, index) => (
                                  <DropdownMenuItem
                                    key={`kebab-version-${index}`}
                                    className="flex cursor-pointer items-center gap-2"
                                    onClick={() =>
                                      viewVersion(v.version.toString())
                                    }
                                  >
                                    <Badge className="text-xs text-primary-foreground">
                                      {t("common.version.prefix")}
                                      {v.version}
                                    </Badge>
                                    <span className="text-xs">
                                      <DateFormatter
                                        date={v.createdAt}
                                        formatString={
                                          session?.user.preferences
                                            ?.dateFormat &&
                                          session?.user.preferences?.timeFormat
                                            ? `${session.user.preferences.dateFormat} ${session.user.preferences.timeFormat}`
                                            : undefined
                                        }
                                      />
                                    </span>
                                    {/* Signals that selecting a version navigates
                                        away to the version page. */}
                                    <LinkIcon className="ms-auto h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                  </DropdownMenuItem>
                                ))}
                              </DropdownMenuSubContent>
                            </DropdownMenuSub>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                      {/* Sheet and dialog live outside the menu so they
                          survive the menu closing on item select. */}
                      <RepositoryCaseAuditLogSheet
                        caseId={testcase.id}
                        open={isCaseAuditOpen}
                        onOpenChange={setIsCaseAuditOpen}
                        hideTrigger
                      />
                      {runAutomatedTargets.length > 0 && (
                        <RunAutomatedCaseDialog
                          projectId={Number(projectId)}
                          caseId={testcase.id}
                          caseTitle={testcase.name}
                          targets={runAutomatedTargets}
                          open={isRunAutomatedOpen}
                          onOpenChange={setIsRunAutomatedOpen}
                        />
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center justify-end space-x-2">
                      <RepositoryCaseAuditLogSheet caseId={testcase.id} />
                      <RequestReviewButton
                        entityType="CASE"
                        entityId={testcase.id}
                        projectId={Number(projectId)}
                        currentStateId={testcase.state.id}
                        reachableGatedStates={reachableGatedStates}
                      />
                      <RunAutomatedCaseButton
                        projectId={Number(projectId)}
                        caseId={testcase.id}
                        caseTitle={testcase.name}
                        automated={Boolean(testcase.automated)}
                        canExecute={canExecuteAutomation}
                      />
                      {quickScriptEnabled && canAddEdit && (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => setIsQuickScriptModalOpen(true)}
                          data-testid="quickscript-case-button"
                          className="group gap-0 px-4 transition-all duration-200 hover:gap-2 hover:px-4"
                        >
                          <ScrollText className="h-4 w-4 shrink-0" />
                          <span className="max-w-0 overflow-hidden whitespace-nowrap transition-all duration-200 group-hover:max-w-40">
                            {t("common.pageTitles.quickscript")}
                          </span>
                        </Button>
                      )}
                      {canAddEdit && (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={handleEditModeToggle}
                          disabled={isLoadingSharedStepGroups}
                          data-testid="edit-test-case-button"
                          className="group gap-0 px-4 transition-all duration-200 hover:gap-2 hover:px-4"
                        >
                          <SquarePen className="h-4 w-4 shrink-0" />
                          <span className="max-w-0 overflow-hidden whitespace-nowrap transition-all duration-200 group-hover:max-w-40">
                            {t("common.actions.edit")}
                          </span>
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </CardTitle>
            <CardDescription>
              <div className="flex items-center justify-between">
                {isEditMode && !isSubmitting ? (
                  <div>
                    <FormField
                      control={control}
                      name="workflowId"
                      render={({ field: _field }) => (
                        <FormItem>
                          {/*
                            The State FormField lives inside `CardDescription`
                            which forces `text-sm text-muted-foreground` on
                            every child — that's why this label looked
                            smaller / faded compared to its peers. Override
                            the inherited size + color (and pin font-bold)
                            so the row matches the case-page's other
                            section labels (Steps / Attachments / Properties
                            / custom-field display labels).
                          */}
                          <div className="mb-1 flex items-center text-base font-bold text-foreground">
                            {t("common.fields.state")}
                            <sup>
                              <Asterisk className="h-3 w-3 text-destructive" />
                            </sup>{" "}
                          </div>
                          <FormControl>
                            <Controller
                              control={control}
                              name="workflowId"
                              render={({ field: { onChange, value } }) => (
                                <Select
                                  onValueChange={(val) => onChange(Number(val))}
                                  value={value ? value.toString() : ""}
                                >
                                  <SelectTrigger
                                    aria-label={t("common.fields.state")}
                                  >
                                    <SelectValue
                                      placeholder={t(
                                        "common.placeholders.selectState"
                                      )}
                                    />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectGroup>
                                      {workflowOptions.map((workflow) => (
                                        <SelectItem
                                          key={workflow.value}
                                          value={workflow.value}
                                        >
                                          {workflow.label}
                                        </SelectItem>
                                      ))}
                                    </SelectGroup>
                                  </SelectContent>
                                </Select>
                              )}
                            />
                          </FormControl>
                          <FormMessage />
                          {/* Strict-transitive gate preview: render the
                             blocking-gate message directly so the user sees
                             it whether or not the manually-set FormMessage
                             error has been picked up by the form context. */}
                          {!transitionCheck.allowed &&
                            transitionCheck.blockingGate && (
                              <p className="mt-1 text-[0.8rem] font-medium text-destructive">
                                {t("reviews.transitionGate.blockedByGate", {
                                  gateName: transitionCheck.blockingGate.name,
                                })}
                              </p>
                            )}
                        </FormItem>
                      )}
                    />
                  </div>
                ) : (
                  <WorkflowStateDisplay
                    state={{
                      ...testcase.state,
                      icon: {
                        ...testcase.state.icon,
                        name: testcase.state.icon.name as IconName,
                      },
                    }}
                  />
                )}
                {isEditMode ? (
                  <FormField
                    name="templateId"
                    render={({ field: _field }) => (
                      <FormItem>
                        <FormControl>
                          <Controller
                            control={control}
                            name="templateId"
                            // Effect 2 writes `templateId` once the switch
                            // applies, so a declined switch leaves the picker
                            // on the template still in use.
                            render={({ field: { value } }) => (
                              <Select
                                onValueChange={(val) => {
                                  if (!val) return;
                                  handleTemplateChange(Number(val));
                                }}
                                value={value ? value.toString() : ""}
                              >
                                <SelectTrigger
                                  aria-label={t("common.fields.template")}
                                >
                                  <SelectValue
                                    placeholder={t(
                                      "common.placeholders.selectTemplate"
                                    )}
                                  />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectGroup>
                                    {templateOptions.map((template) => (
                                      <SelectItem
                                        key={template.value}
                                        value={template.value}
                                      >
                                        <TemplateNameDisplay
                                          name={template.label}
                                        />
                                      </SelectItem>
                                    ))}
                                  </SelectGroup>
                                </SelectContent>
                              </Select>
                            )}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                ) : (
                  <TemplateNameDisplay name={testcase.template.templateName} />
                )}
              </div>
            </CardDescription>
          </CardHeader>
          {isEditMode && loadedFromVersion && (
            <div className="px-6 pb-4">
              <Alert data-testid="loaded-from-version-alert">
                <History className="h-4 w-4" />
                <AlertDescription className="text-sm">
                  <p>
                    {t("repository.version.loadedFromVersion", {
                      version: loadedFromVersion.version,
                    })}
                  </p>
                  {loadedFromVersion.fieldValuesNotRecorded && (
                    <p>{t("repository.version.fieldValuesNotRecorded")}</p>
                  )}
                  {loadedFromVersion.skippedFields.length > 0 && (
                    <p>
                      {t("repository.version.skippedFields", {
                        count: loadedFromVersion.skippedFields.length,
                        fields: loadedFromVersion.skippedFields.join(", "),
                      })}
                    </p>
                  )}
                  {loadedFromVersion.skippedTags.length > 0 && (
                    <p>
                      {t("repository.version.skippedTags", {
                        count: loadedFromVersion.skippedTags.length,
                        tags: loadedFromVersion.skippedTags.join(", "),
                      })}
                    </p>
                  )}
                  {loadedFromVersion.skippedIssues > 0 && (
                    <p>
                      {t("repository.version.skippedIssues", {
                        count: loadedFromVersion.skippedIssues,
                      })}
                    </p>
                  )}
                </AlertDescription>
              </Alert>
            </div>
          )}
          {!isEditMode && testcase && (
            <CaseChangeSuggestions
              caseId={testcase.id}
              testcase={testcase}
              currentVersion={testcase.currentVersion}
              canDecide={canAddEdit}
              canDelete={canDelete}
              onCaseChanged={() => void refetch()}
              onCaseDeleted={() =>
                router.push(`/projects/repository/${projectId}`)
              }
            />
          )}
          {/* Template not assigned to project warning */}
          {testcase?.template &&
          "projects" in testcase.template &&
          testcase.template.projects &&
          !(testcase.template.projects as Array<{ projectId: number }>).some(
            (p) => p.projectId === Number(projectId)
          ) ? (
            <div className="px-6 pb-4">
              <Alert className="border-warning/50 bg-warning/10">
                <AlertCircle className="h-4 w-4 text-warning" />
                <AlertDescription className="text-sm text-warning-text">
                  {t("repository.templateNotAssignedWarning", {
                    templateName: testcase.template?.templateName || "",
                    projectName: testcase.project?.name || "",
                  })}
                </AlertDescription>
              </Alert>
            </div>
          ) : null}
          <CardContent>
            <ResizablePanelGroup
              direction="horizontal"
              autoSaveId={
                inSheet ? "case-detail-panels-docked" : "case-detail-panels"
              }
              // `!`: the library sets `display: flex` inline on the group.
              className={cn(stackColumns && "block!")}
            >
              <ResizablePanel
                id="case-detail-left"
                order={1}
                ref={panelLeftRef}
                className={`m-0 min-w-6 p-0 ${
                  isTransitioning
                    ? "transition-all duration-300 ease-in-out"
                    : ""
                }`}
                collapsedSize={0}
                minSize={0}
                collapsible
                onCollapse={() => setIsCollapsedLeft(true)}
                onExpand={() => setIsCollapsedLeft(false)}
              >
                <div className="mb-4">
                  <ul>
                    {(displayedTemplate?.caseFields || []).map(
                      (field, fieldIndex) => {
                        let fieldValue = testcase.caseFieldValues.find(
                          (value) => value.fieldId === field.caseField.id
                        )?.value;
                        const isStepsField =
                          field.caseField.type.type === "Steps";
                        if (isStepsField) {
                          // A restored draft's steps win over the saved ones:
                          // this is the `steps` prop StepsForm seeds from, and
                          // it is the only way restored steps reach its field
                          // array intact.
                          fieldValue =
                            (isEditMode && restoredDraftSteps) ||
                            testcase.steps ||
                            [];
                        }
                        // Skip empty fields in view mode — except Steps when
                        // the viewer can edit. The Configure Parameters
                        // button lives inside the Steps field row, so
                        // collapsing an empty Steps row in view mode would
                        // leave a fresh case with no path to author
                        // parameters without first clicking Edit.
                        //
                        // Steps carry a row array, not a Tiptap doc, so
                        // emptiness is a row count. isTiptapEmpty reports every
                        // array as empty, which collapses the row for every
                        // viewer who lacks canAddEdit no matter how many steps
                        // the case actually has.
                        //
                        // A Multi-Select value is an array of option ids and
                        // is judged the same way.
                        const isFieldEmpty = isCaseFieldValueEmpty(
                          field.caseField.type.type,
                          fieldValue
                        );
                        const isEditableStepsField = isStepsField && canAddEdit;
                        if (isEditMode && !isEnabledField(field)) return null;
                        const fieldControlId =
                          isEditMode &&
                          hasLabelableControl(field.caseField.type.type)
                            ? `case-field-${field.caseField.id}`
                            : undefined;
                        if (
                          !isEditMode &&
                          isFieldEmpty &&
                          !isEditableStepsField
                        )
                          return null;
                        return (
                          <li
                            // The nonce remounts the field on a draft restore.
                            // TipTapEditor seeds its document from `content`
                            // once, at mount, so a form.reset() updates the
                            // value behind it while the editor keeps showing
                            // the old text — the restore looks like it dropped
                            // every rich-text field.
                            key={`case-field-${field.caseField.id}-${fieldIndex}-${draftRestoreNonce}`}
                            className={cn("mb-2", !stackColumns && "me-6")}
                          >
                            {field.caseField.type.type !== "Steps" && (
                              <div className="flex items-center font-bold">
                                {fieldControlId ? (
                                  <label htmlFor={fieldControlId}>
                                    {field.caseField.displayName}
                                  </label>
                                ) : (
                                  <span>{field.caseField.displayName}</span>
                                )}
                                {isEditMode && field.caseField.isRequired && (
                                  <sup>
                                    <Asterisk className="h-3 w-3 text-destructive" />
                                  </sup>
                                )}
                                {field.caseField.isRestricted && (
                                  <span
                                    title={t("common.aria.restrictedField")}
                                    className="ms-1 text-muted-foreground"
                                  >
                                    <LockIcon className="h-4 w-4 shrink-0 text-muted-foreground/50" />
                                  </span>
                                )}
                              </div>
                            )}
                            {/* Configure Parameters entry point lives with
                                the Steps caseField — parameters bind to
                                step rows so they have no meaning when the
                                template omits Steps. Right-aligned above
                                the steps list mirrors how the previous
                                top-of-panel placement read visually, just
                                scoped to the right caseField. The button
                                itself returns null if the viewer lacks
                                `canAddEdit`. */}
                            {field.caseField.type.type === "Steps" && (
                              <div className="flex justify-end">
                                <ConfigureParametersButton
                                  parameterCount={parameterCount}
                                  canEdit={canAddEdit}
                                  onOpen={() => setIsParamSheetOpen(true)}
                                  compact={headerCompact}
                                />
                              </div>
                            )}
                            <FieldValueRenderer
                              fieldValue={fieldValue}
                              fieldType={field.caseField.type.type}
                              controlId={fieldControlId}
                              caseId={caseId?.toString() || ""}
                              projectId={Number(projectIdParam)}
                              stepsForDisplay={
                                field.caseField.type.type === "Steps"
                                  ? testcase.steps?.map((s: any) => ({
                                      ...s,
                                      sharedStepGroupName:
                                        s.sharedStepGroup?.name,
                                    })) || []
                                  : undefined
                              }
                              template={{
                                caseFields: displayedTemplate?.caseFields || [],
                              }}
                              fieldId={field.caseField.id}
                              fieldIsRestricted={field.caseField.isRestricted}
                              session={session}
                              isEditMode={isEditMode}
                              isSubmitting={isSubmitting}
                              control={control}
                              errors={errors}
                              canEditRestricted={canEditRestrictedPerm}
                              explicitFieldNameForSteps={
                                field.caseField.type.type === "Steps"
                                  ? "steps"
                                  : undefined
                              }
                              parameters={parameterChipMeta}
                              onOpenParametersSheet={() =>
                                setIsParamSheetOpen(true)
                              }
                              {...(field.caseField.type.type === "Steps" && {
                                onSharedStepCreated: refetch,
                              })}
                            />
                            <Separator
                              orientation="horizontal"
                              className="mt-2 bg-primary/30"
                            />
                          </li>
                        );
                      }
                    )}
                  </ul>
                  {/* Orphaned Steps - steps exist but field not in current template */}
                  {testcase?.steps &&
                    testcase.steps.length > 0 &&
                    !displayedTemplate?.caseFields?.some(
                      (f) => f.caseField.type.type === "Steps"
                    ) && (
                      <div className={cn("mb-4", !stackColumns && "me-6")}>
                        <Alert className="mb-2 border-warning/50 bg-warning/10">
                          <AlertCircle className="h-4 w-4 text-warning" />
                          <AlertDescription className="text-sm text-warning-text">
                            {t("repository.orphanedStepsWarning", {
                              templateName:
                                displayedTemplate?.templateName || "",
                            })}
                          </AlertDescription>
                        </Alert>
                        <StepsDisplay
                          steps={testcase.steps.map((s: any) => ({
                            ...s,
                            sharedStepGroupName: s.sharedStepGroup?.name,
                          }))}
                          parameters={parameterChipMeta}
                        />
                        <Separator
                          orientation="horizontal"
                          className="mt-2 bg-primary/30"
                        />
                      </div>
                    )}
                  {/* Orphaned Custom Field Values - field values exist but not in current template */}
                  {(() => {
                    const templateFieldIds = new Set(
                      displayedTemplate?.caseFields?.map(
                        (f) => f.caseField.id
                      ) || []
                    );
                    const orphanedFieldValues =
                      testcase?.caseFieldValues?.filter(
                        (cfv: any) =>
                          !templateFieldIds.has(cfv.fieldId) &&
                          !isEmptyFieldValue(cfv.value)
                      ) || [];

                    if (orphanedFieldValues.length === 0) return null;

                    return (
                      <div className={cn("mb-4", !stackColumns && "me-6")}>
                        <Alert className="mb-2 border-warning/50 bg-warning/10">
                          <AlertCircle className="h-4 w-4 text-warning" />
                          <AlertDescription className="text-sm text-warning-text">
                            {t("repository.orphanedFieldsWarning", {
                              count: orphanedFieldValues.length,
                              templateName:
                                displayedTemplate?.templateName || "",
                            })}
                          </AlertDescription>
                        </Alert>
                        <ul>
                          {orphanedFieldValues.map(
                            (cfv: any, index: number) => (
                              <li
                                key={`orphaned-field-${cfv.id}-${index}`}
                                className="mb-2"
                              >
                                <div className="flex items-center font-bold">
                                  {cfv.field?.displayName || "Unknown Field"}
                                </div>
                                <FieldValueRenderer
                                  fieldValue={cfv.value}
                                  fieldType={
                                    cfv.field?.type?.type || "Text String"
                                  }
                                  caseId={caseId?.toString() || ""}
                                  projectId={Number(projectIdParam)}
                                  template={{
                                    caseFields:
                                      displayedTemplate?.caseFields || [],
                                  }}
                                  fieldId={cfv.fieldId}
                                  fieldIsRestricted={false}
                                  session={session}
                                  isEditMode={false}
                                  isSubmitting={false}
                                  control={control}
                                  errors={errors}
                                  canEditRestricted={false}
                                  parameters={parameterChipMeta}
                                  onOpenParametersSheet={() =>
                                    setIsParamSheetOpen(true)
                                  }
                                />
                                <Separator
                                  orientation="horizontal"
                                  className="mt-2 bg-primary/30"
                                />
                              </li>
                            )
                          )}
                        </ul>
                      </div>
                    );
                  })()}
                  {/* JUnit-specific info in left panel */}
                  {isJUnitCase && (
                    <div className="space-y-4">
                      {junitSteps && junitSteps.length > 0 && (
                        <div>
                          <div className="mb-1 font-bold">
                            {t("common.fields.steps")}
                          </div>
                          <ul className="ms-6 list-disc">
                            {junitSteps.map((step, index) => (
                              <li key={`junit-step-${step.id}-${index}`}>
                                {step.name}
                                {step.content ? `: ${step.content}` : ""}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {junitAttachments && junitAttachments.length > 0 && (
                        <div>
                          <div className="mb-1 font-bold">
                            {t("common.fields.attachments")}
                          </div>
                          <ul className="ms-6 list-disc">
                            {junitAttachments.map((att, index) => (
                              <li key={`junit-att-${att.id}-${index}`}>
                                {att.name} {"("}
                                {att.type}
                                {")"}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {junitProperties && junitProperties.length > 0 && (
                        <div>
                          <div className="mb-1 font-bold">
                            {t("common.fields.properties")}
                          </div>
                          <ul className="ms-6 list-disc">
                            {junitProperties.map((prop, index) => (
                              <li key={`junit-prop-${prop.id}-${index}`}>
                                {prop.name}
                                {prop.value ? `: ${prop.value}` : ""}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </ResizablePanel>
              <div className={cn(stackColumns && "hidden")}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div>
                      <Button
                        type="button"
                        onClick={toggleCollapseLeft}
                        variant="secondary"
                        size="sm"
                        data-testid="toggle-left-panel-button"
                        aria-label={t("common.aria.togglePanel")}
                        className={`transform p-0 ${
                          isCollapsedLeft
                            ? "rotate-180 rounded-s-none"
                            : "rounded-e-none"
                        }`}
                      >
                        <ChevronLeft />
                      </Button>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    <div>
                      {isCollapsedLeft
                        ? t("common.actions.expandLeftPanel")
                        : t("common.actions.collapseLeftPanel")}
                    </div>
                  </TooltipContent>
                </Tooltip>
              </div>
              <ResizableHandle
                withHandle
                className={cn("w-1", stackColumns && "hidden")}
              />
              <div className={cn(stackColumns && "hidden")}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <div>
                      <Button
                        type="button"
                        onClick={toggleCollapseRight}
                        variant="secondary"
                        size="sm"
                        data-testid="toggle-right-panel-button"
                        aria-label={t("common.aria.togglePanel")}
                        className={`transform p-0 ${
                          isCollapsedRight
                            ? "rounded-s-none"
                            : "rotate-180 rounded-e-none"
                        }`}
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
                id="case-detail-right"
                order={2}
                ref={panelRightRef}
                defaultSize={40}
                collapsedSize={0}
                minSize={0}
                collapsible
                onCollapse={() => setIsCollapsedRight(true)}
                onExpand={() => setIsCollapsedRight(false)}
                className={
                  isTransitioning
                    ? "transition-all duration-300 ease-in-out"
                    : ""
                }
              >
                <div
                  className={
                    isTransitioning
                      ? "transition-all duration-300 ease-in-out"
                      : ""
                  }
                >
                  <TestCaseFormControls
                    isEditMode={isEditMode}
                    isSubmitting={isSubmitting}
                    testcase={testcase}
                    setSelectedFiles={setSelectedFiles}
                    selectedFiles={selectedFiles}
                    setSelectedLinks={setSelectedLinks}
                    selectedLinks={selectedLinks}
                    handleSelect={handleSelect}
                    selectedAttachmentIndex={selectedAttachmentIndex}
                    selectedAttachments={selectedAttachments}
                    handleClose={handleClose}
                    errors={errors}
                    projectIntegration={activeIntegration}
                    canAddEdit={canAddEdit}
                    canCreateTags={canAddEditTagsPerm}
                    session={session}
                    onAttachmentPendingChanges={setPendingAttachmentChanges}
                    compact={headerCompact}
                    riskScoringEnabled={riskScoringEnabled}
                    versions={versions}
                  />
                </div>
              </ResizablePanel>
            </ResizablePanelGroup>
            {!isEditMode && !isSubmitting && (
              <div className="mt-6">
                <LinkedCasesPanel
                  caseId={testcase.id}
                  canManageLinks={canAddEdit}
                  projectId={Number(projectId)}
                  session={session}
                />
              </div>
            )}
            {!isEditMode && !isSubmitting && (
              <div className="mt-6">
                <LinkedRequirementsPanel
                  caseId={testcase.id}
                  projectId={Number(projectId)}
                />
              </div>
            )}
            {!isEditMode && !isSubmitting && (
              <div className="mt-6">
                <CodePinsPanel
                  caseId={testcase.id}
                  projectId={Number(projectId)}
                  readOnly={!canAddEdit}
                />
              </div>
            )}
            {!isEditMode && !isSubmitting && (
              <div id="result-history" className="mt-6 scroll-mt-4">
                <TestResultHistory
                  caseId={testcase.id}
                  session={session}
                  focusCurrentRunResult={showResultRef ? 1 : 0}
                  focusResultId={showResultRef}
                />
              </div>
            )}
          </CardContent>
        </div>
      </form>
      {isValidProjectId && isQuickScriptModalOpen && (
        <QuickScriptModal
          isOpen={isQuickScriptModalOpen}
          onClose={() => setIsQuickScriptModalOpen(false)}
          selectedCaseIds={[Number(caseId)]}
          projectId={Number(projectId)}
        />
      )}
      {isValidProjectId && isValidCaseId && (
        <ConfigureParametersSheet
          isOpen={isParamSheetOpen}
          onClose={() => setIsParamSheetOpen(false)}
          caseId={numericCaseId}
          projectId={numericProjectId}
        />
      )}
      {/* Read mode gets the banner above instead — a modal over content the
          user has only just opened would be an ambush. */}
      <RestoreCaseDraftDialog
        draft={isEditMode ? draft.pendingRestore : null}
        scopeKind="case"
        isStale={draft.isRestoreStale}
        onRestore={handleRestoreDraft}
        onDiscard={handleDiscardDraft}
      />
      <CaseChangedDialog
        open={caseChangedOpen}
        onCancel={() => setCaseChangedOpen(false)}
        onReload={() => {
          setCaseChangedOpen(false);
          handleCancel();
        }}
        onOverwrite={() => {
          setCaseChangedOpen(false);
          overwriteConfirmedRef.current = true;
          void handleSubmit(handleSave)();
        }}
      />
      <ConfirmTemplateSwitchDialog
        pending={pendingTemplateSwitch}
        onConfirm={() => {
          if (pendingTemplateSwitch) {
            applyTemplateSwitch(pendingTemplateSwitch.templateId);
          }
          setPendingTemplateSwitch(null);
        }}
        onCancel={() => setPendingTemplateSwitch(null)}
      />
    </FormProvider>
  );
}
