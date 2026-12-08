"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { formatSeconds } from "@/components/DurationDisplay";
import { CaseDisplay } from "~/components/tables/CaseDisplay";
import { WorkflowStateDisplay } from "~/components/WorkflowStateDisplay";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HelpPopover } from "@/components/ui/help-popover";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ApplicationArea } from "~/zenstack/models";
import type { CaseFields as DbCaseField, Tags, Issue } from "~/zenstack/models";
import { isRequirementRow } from "~/lib/services/issueRoleScope";
import type { RepositoryCasesGetPayload } from "~/zenstack/input";
import { isEqual } from "lodash";
import {
  AlertCircle,
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  CircleSlash2,
  Info,
  Loader2,
  LockIcon,
  MessageSquareWarning,
  Trash,
} from "lucide-react";
import { BulkRequestReviewSheet } from "~/components/reviews/BulkRequestReviewSheet";
import {
  useBulkTransitionGateStatus,
  type BlockingGate,
} from "~/hooks/useTransitionGateStatus";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import parseDuration from "parse-duration";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { z } from "zod/v4";
import { emptyEditorContent, MAX_DURATION } from "~/app/constants";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { useCanEditIssues } from "~/hooks/useIssuePermission";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { IconName } from "~/types/globals";
import { extractTextFromNode } from "~/utils/extractTextFromJson";
import { isAutomatedCaseSource } from "~/utils/testResultTypes";
import { FieldValueInput } from "./FieldValueInput";
import FieldValueRenderer from "./[caseId]/FieldValueRenderer";
import { apiFetch } from "~/lib/basePath";

// --- Type Definitions ---

// Type for field edit modes
type FieldEditMode = "replace" | "search-replace";

// How a bulk edit of a link field (tags, issues) treats the picked items
type LinkEditMode = "add" | "remove" | "replace";

const LINK_FIELD_KEYS = ["tags", "issues"];

// Type for search/replace options
interface SearchReplaceOptions {
  useRegex: boolean;
  caseSensitive: boolean;
}

// Type for preview data
interface PreviewMatch {
  caseId: number;
  caseName: string;
  originalValue: string;
  newValue: string;
  matchCount: number;
  // Additional fields for Steps
  stepsPreview?: {
    stepNumber: number;
    stepMatches: number;
    expectedResultMatches: number;
    stepText?: string;
    expectedResultText?: string;
  }[];
}

// Define a more specific type for the case data needed in this modal
type BulkEditCase = RepositoryCasesGetPayload<{
  include: {
    state: true;
    project: true;
    folder: true;
    creator: true;
    template: {
      include: {
        caseFields: {
          include: {
            caseField: {
              include: {
                type: true;
                fieldOptions: {
                  include: {
                    fieldOption: {
                      include: { icon: true; iconColor: true };
                    };
                  };
                };
              };
            };
          };
        };
      };
    };
    caseFieldValues: {
      include: {
        field: {
          include: { type: true };
        };
      };
    };
    steps: {
      where: { isDeleted: false };
      orderBy: { order: "asc" };
    };
    attachments: {
      where: { isDeleted: false };
      orderBy: { createdAt: "desc" };
    };
  };
}> & { tags: Tags[]; issues: Issue[] };

// Type for field definitions (standard or custom)
interface FieldDefinition {
  key: string; // e.g., 'state', 'automated', 'dynamic_123'
  label: string;
  isCustom: boolean;
  field?: DbCaseField & { type: { type: string }; fieldOptions?: any[] }; // Include relevant field data for custom fields
}

interface BulkEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaveSuccess: () => void;
  selectedCaseIds: number[];
  projectId: number;
  onCopyMove?: () => void;
}

const VARIOUS_PLACEHOLDER = "<various>";

/**
 * The subset of a case's issue links the bulk Issues field can actually act
 * on: the ones its picker could put back.
 *
 * That picker mounts SearchIssuesDialog without `includeRequirements`, so it
 * never shows a requirement row and offers no way to re-link one. The field's
 * value therefore has no opinion about requirement links, and reading their
 * absence from it as a removal deletes linkage authored on the requirements
 * surfaces — irreversibly from here, because nothing in this modal can
 * restore it. It is reachable without the user editing issues at all: the
 * field seeds empty whenever the selected cases disagree, so ticking Issues
 * to change one case's defect links would clear every requirement link across
 * the whole selection.
 */
function pickableIssueIds(issues: Issue[] | undefined | null): number[] {
  return (issues ?? [])
    .filter((issue) => !isRequirementRow(issue))
    .map((issue) => issue.id);
}

/**
 * The connect/disconnect lists for a bulk edit of a link field.
 *
 * `currentIdsPerCase` holds each selected case's own links. The lists are
 * applied to every case, so an id belongs in `connect` when any case lacks it,
 * not only when no case has it.
 */
function buildLinkUpdate(
  mode: LinkEditMode,
  pickedIds: number[],
  currentIdsPerCase: number[][]
): { connect?: { id: number }[]; disconnect?: { id: number }[] } | null {
  const picked = Array.from(new Set(pickedIds));
  const onAnyCase = new Set(currentIdsPerCase.flat());
  const missingSomewhere = (id: number) =>
    currentIdsPerCase.some((ids) => !ids.includes(id));

  const connect = mode === "remove" ? [] : picked.filter(missingSomewhere);
  const disconnect =
    mode === "add"
      ? []
      : mode === "remove"
        ? picked.filter((id) => onAnyCase.has(id))
        : Array.from(onAnyCase).filter((id) => !picked.includes(id));

  if (connect.length === 0 && disconnect.length === 0) return null;
  return {
    ...(connect.length > 0 && { connect: connect.map((id) => ({ id })) }),
    ...(disconnect.length > 0 && {
      disconnect: disconnect.map((id) => ({ id })),
    }),
  };
}

/**
 * True when a bulk-edit body would actually change something. Stripping the
 * gated `state` from a payload can leave an update that touches nothing, and
 * POSTing that would burn a version snapshot per case for no change.
 */
function bulkEditPayloadHasChanges(payload: any): boolean {
  return (
    Object.keys(payload.updates ?? {}).length > 0 ||
    (payload.customFieldUpdates?.length ?? 0) > 0 ||
    payload.stepsUpdates != null
  );
}

// --- Main Component ---

export function BulkEditModal({
  isOpen,
  onClose,
  onSaveSuccess,
  selectedCaseIds,
  projectId,
  onCopyMove,
}: BulkEditModalProps) {
  const t = useTranslations();
  const queryClient = useQueryClient();
  const tCommon = useTranslations("common");
  const tBulkEdit = useTranslations("repository.bulkEdit");
  const tReviews = useTranslations("reviews.transitionGate");
  const tBulkRequester = useTranslations("reviews.bulkRequester");
  const { data: session } = useSession();

  const [editedFields, setEditedFields] = useState<Record<string, boolean>>({});
  const [newValues, setNewValues] = useState<Record<string, any>>({});
  const [showTemplateWarning, setShowTemplateWarning] = useState(false);
  const [inlineErrors, setInlineErrors] = useState<Record<string, string[]>>(
    {}
  );
  const [, setHasSteps] = useState(false);
  const [deletePopoverOpen, setDeletePopoverOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [requestReviewSheetOpen, setRequestReviewSheetOpen] = useState(false);

  // Search/Replace state
  const [fieldModes, setFieldModes] = useState<Record<string, FieldEditMode>>(
    {}
  );
  const [linkModes, setLinkModes] = useState<Record<string, LinkEditMode>>({});
  const [searchPatterns, setSearchPatterns] = useState<Record<string, string>>(
    {}
  );
  const [replacePatterns, setReplacePatterns] = useState<
    Record<string, string>
  >({});
  const [searchOptions, setSearchOptions] = useState<
    Record<string, SearchReplaceOptions>
  >({});
  const [previewData, setPreviewData] = useState<
    Record<string, PreviewMatch[]>
  >({});
  const [previewIndex, setPreviewIndex] = useState<Record<string, number>>({});

  // --- Fetch Permissions ---
  const { permissions: tagsPermissions, isLoading: isLoadingTagsPermissions } =
    useProjectPermissions(projectId, ApplicationArea.Tags);
  const canAddEditTags = tagsPermissions?.canAddEdit ?? false;
  const isSuperAdmin = session?.user?.access === "ADMIN";
  const canCreateTagsPerm = canAddEditTags || isSuperAdmin;

  // Fetch Restricted Fields permission (NEW)
  const {
    permissions: restrictedFieldsPermissions,
    isLoading: isLoadingRestrictedPermissions,
  } = useProjectPermissions(
    projectId,
    ApplicationArea.TestCaseRestrictedFields
  );
  const canEditRestricted = restrictedFieldsPermissions?.canAddEdit ?? false;
  const canEditRestrictedPerm = canEditRestricted || isSuperAdmin; // NEW

  // Deleting the selected cases takes Delete for the Test Case Repository.
  const { permissions: repositoryPermissions } = useProjectPermissions(
    projectId,
    ApplicationArea.TestCaseRepository
  );
  const canDeleteCases = repositoryPermissions?.canDelete ?? false;

  // Adding or removing issue links takes Add/Edit on Issues.
  const { canEditIssues } = useCanEditIssues(projectId);

  // --- Data Fetching via POST to avoid URL length limits ---
  const [casesData, setCasesData] = useState<BulkEditCase[] | undefined>(
    undefined
  );
  const [isLoadingCases, setIsLoadingCases] = useState(false);
  const [casesError, setCasesError] = useState<Error | null>(null);

  const fetchCases = useCallback(async () => {
    if (!isOpen || selectedCaseIds.length === 0) {
      return;
    }

    setIsLoadingCases(true);
    setCasesError(null);

    try {
      const response = await apiFetch(
        `/api/projects/${projectId}/cases/fetch-many`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            caseIds: selectedCaseIds,
          }),
        }
      );

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || "Failed to fetch cases");
      }

      const data = await response.json();
      setCasesData(data.cases as BulkEditCase[]);
    } catch (error: any) {
      console.error("Error fetching cases:", error);
      setCasesError(error);
    } finally {
      setIsLoadingCases(false);
    }
  }, [isOpen, selectedCaseIds, projectId]);

  useEffect(() => {
    void fetchCases();
  }, [fetchCases]);

  const refetchCases = useCallback(() => {
    void fetchCases();
  }, [fetchCases]);

  const { data: workflowsData, isLoading: isLoadingWorkflows } =
    useClientQueries(schema).workflows.useFindMany(
      {
        where: {
          scope: "CASES",
          isDeleted: false,
          isEnabled: true,
          projects: { some: { projectId } },
        },
        orderBy: { order: "asc" },
        select: {
          id: true,
          name: true,
          icon: { select: { name: true } },
          color: { select: { value: true } },
          // Needed by the bulk review-gate preflight + future Select-option
          // badge rendering (the case page's Select dropdown already shows
          // a warning glyph next to gated states via WorkflowStateDisplay).
          requiresReview: true,
        },
      },
      { enabled: isOpen }
    );

  // Bulk-aware mirror of the strict-transitive review gate. The bulk-edit
  // modal picks ONE target state and applies it to N selected cases that
  // may sit at different current states — the hook runs the gate
  // per-entity using shared workflow + approval data so we can surface a
  // per-case blocked list inline and disable Save when any case is
  // blocked. Entities list is memoized so the hook's useMemo dep doesn't
  // re-fire every render.
  const bulkGateEntities = useMemo(
    () =>
      (casesData ?? []).map((c) => ({
        id: c.id,
        currentStateId: c.stateId,
      })),
    [casesData]
  );
  const bulkTransitionGate = useBulkTransitionGateStatus(
    "CASE",
    bulkGateEntities,
    projectId
  );
  const targetStateId =
    typeof newValues["state"] === "number" ? newValues["state"] : null;
  const bulkGateCheck = useMemo(
    () => bulkTransitionGate.canBulkTransitionTo(targetStateId),
    [bulkTransitionGate, targetStateId]
  );
  // Surface a per-case message under the State field when blocked. The list
  // can run to dozens of cases, so instead of one run-on sentence we render a
  // heading, a few truncated bullet rows, and a "+N more" tail — naming each
  // blocked case (and the first blocking gate) by name, never numeric id, so
  // the message is meaningful at a glance. `#<id>` is the fallback only when a
  // row hasn't loaded yet.
  const BULK_BLOCKED_SAMPLE_LIMIT = 5;
  const bulkGateBlockedInfo = useMemo(() => {
    if (bulkGateCheck.allowed || bulkGateCheck.blocked.length === 0) {
      return null;
    }
    const caseById = new Map((casesData ?? []).map((c) => [c.id, c] as const));
    // Carry the case rows (not just names) so each bullet can render the
    // shared CaseDisplay — same manual/automated/parameterized/
    // deleted glyph the repository grid uses.
    const toSample = (entityId: number) => {
      const c = caseById.get(entityId);
      return {
        id: entityId,
        name: c?.name ?? `#${entityId}`,
        automated: c?.automated ?? false,
        source: c?.source,
        hasParameters: (c as { hasParameters?: boolean } | undefined)
          ?.hasParameters,
      };
    };

    const count = bulkGateCheck.blocked.length;

    // Group the blocked cases by the gate that blocks them, ordered by each
    // gate's position in the workflow. A selection sitting at different
    // current states can be blocked on DIFFERENT gates in one action (e.g.
    // one case still needs "Under Review", another is past it and needs
    // "Active"), so a single heading naming one gate would misrepresent the
    // rest. When the set spans >1 gate the render switches to per-gate groups.
    const groupMap = new Map<
      number,
      { gate: BlockingGate; entityIds: number[] }
    >();
    for (const b of bulkGateCheck.blocked) {
      const existing = groupMap.get(b.blockingGate.id);
      if (existing) {
        existing.entityIds.push(b.entityId);
      } else {
        groupMap.set(b.blockingGate.id, {
          gate: b.blockingGate,
          entityIds: [b.entityId],
        });
      }
    }
    const orderedGroups = Array.from(groupMap.values()).sort(
      (a, b) => a.gate.order - b.gate.order
    );

    // Cap the names shown across ALL groups at the sample limit; a single
    // "+N more" tail covers the remainder. The budget fills groups in gate
    // order so the earliest gate is represented first.
    let budget = BULK_BLOCKED_SAMPLE_LIMIT;
    const displayGroups = orderedGroups.map((g) => {
      const take = Math.min(budget, g.entityIds.length);
      budget -= take;
      return {
        gateId: g.gate.id,
        gateName: g.gate.name,
        cases: g.entityIds.slice(0, take).map(toSample),
      };
    });
    const shown = displayGroups.reduce((sum, g) => sum + g.cases.length, 0);

    return {
      count,
      isMixed: orderedGroups.length > 1,
      singleGateName: orderedGroups[0]!.gate.name,
      displayGroups,
      moreCount: Math.max(0, count - shown),
    };
  }, [bulkGateCheck, casesData]);

  // The Save button's tooltip. Just the headline — the full per-case list
  // already renders inline under the State field, so repeating names + gates +
  // footer here made the tooltip a wall of text. Trailing colon is dropped: it
  // introduces the inline bullet list, but the tooltip is the headline alone.
  const bulkGateTooltipMessage = useMemo(() => {
    if (!bulkGateBlockedInfo) return null;
    const { count, isMixed, singleGateName } = bulkGateBlockedInfo;
    const heading = isMixed
      ? tReviews("bulkBlockedHeadingMixed", { count })
      : tReviews("bulkBlockedHeading", { count, gateName: singleGateName });
    return heading.replace(/:\s*$/, "");
  }, [bulkGateBlockedInfo, tReviews]);

  // Cases in the blocked set that already carry a PENDING request. The server
  // skips these (a second request would duplicate the first), so they're
  // excluded from the breakdown and called out in the sheet rather than
  // silently inflating the count the user is about to act on.
  const blockedEntityIds = useMemo(
    () => bulkGateCheck.blocked.map((b) => b.entityId),
    [bulkGateCheck]
  );
  const { data: pendingReviewRows } = useClientQueries(
    schema
  ).reviewRequest.useFindMany(
    {
      where: {
        entityType: "CASE",
        entityId: { in: blockedEntityIds },
        status: "PENDING",
        isDeleted: false,
      },
      select: { entityId: true },
    },
    {
      enabled:
        isOpen && bulkTransitionGate.enabled && blockedEntityIds.length > 0,
    } as any
  );
  const alreadyPendingIds = useMemo(
    () =>
      new Set(
        ((pendingReviewRows ?? []) as Array<{ entityId: number }>).map(
          (r) => r.entityId
        )
      ),
    [pendingReviewRows]
  );

  // What a bulk request would actually raise, grouped by gate. Cases sitting
  // at different current states resolve to different FIRST gates, so one
  // action can span several — the sheet lists each with its own count.
  const bulkGateBreakdown = useMemo(() => {
    const byGate = new Map<
      number,
      { gateId: number; gateName: string; count: number }
    >();
    for (const blocked of bulkGateCheck.blocked) {
      if (alreadyPendingIds.has(blocked.entityId)) continue;
      const existing = byGate.get(blocked.blockingGate.id);
      if (existing) {
        existing.count += 1;
      } else {
        byGate.set(blocked.blockingGate.id, {
          gateId: blocked.blockingGate.id,
          gateName: blocked.blockingGate.name,
          count: 1,
        });
      }
    }
    return Array.from(byGate.values()).map((row) => {
      const wf = workflowsData?.find((w) => w.id === row.gateId);
      return {
        ...row,
        gateIcon: wf?.icon?.name ?? "circle",
        gateColor: wf?.color?.value ?? "",
      };
    });
  }, [bulkGateCheck, alreadyPendingIds, workflowsData]);

  const { data: availableTagsData, isLoading: isLoadingTags } =
    useClientQueries(schema).tags.useFindMany(
      {
        where: { isDeleted: false },
        orderBy: { name: "asc" },
        select: { id: true, name: true },
      },
      { enabled: isOpen }
    );

  // Issue names are resolved from casesData (which includes caseIssues with the issue) instead of fetching all issues

  const { isPending: isUpdating } =
    useClientQueries(schema).repositoryCases.useUpdate();
  const { mutateAsync: updateManyRepositoryCases, isPending: isDeleting } =
    useClientQueries(schema).repositoryCases.useUpdateMany();

  // --- Memos and State Calculations ---

  // Determine if any selected case has steps
  useEffect(() => {
    if (casesData && casesData.length > 0) {
      const anyCaseHasSteps = casesData.some(
        (c) => c.steps && c.steps.length > 0
      );
      setHasSteps(anyCaseHasSteps);
    } else {
      setHasSteps(false);
    }
  }, [casesData]);

  // Determine template consistency and get template fields
  const { templateFields, hasMultipleTemplates } = useMemo(() => {
    if (!casesData || casesData.length === 0) {
      return {
        templateId: null,
        templateFields: [],
        hasMultipleTemplates: false,
      };
    }
    const firstTemplateId = casesData[0].templateId;
    const allSame = casesData.every((c) => c.templateId === firstTemplateId);
    if (!allSame) {
      return {
        templateId: null,
        templateFields: [],
        hasMultipleTemplates: true,
      };
    }
    // Ensure template and caseFields exist before accessing. Disabled fields
    // are dropped here rather than in the shared fetch-many route, which also
    // feeds surfaces that need the full template (run creation, the selection
    // drawer) — bulk edit is a write surface and must not offer them.
    const fields =
      casesData[0].template?.caseFields
        ?.map((tf) => tf.caseField)
        .filter(
          (cf): cf is NonNullable<typeof cf> => !!cf && cf.isEnabled !== false
        )
        .sort((a, b) => {
          // Sort based on the order defined in TemplateCaseAssignment
          const orderA =
            casesData[0].template?.caseFields.find(
              (tf) => tf.caseFieldId === a.id
            )?.order ?? 0;
          const orderB =
            casesData[0].template?.caseFields.find(
              (tf) => tf.caseFieldId === b.id
            )?.order ?? 0;
          return orderA - orderB;
        }) ?? [];
    return {
      templateId: firstTemplateId,
      templateFields: fields,
      hasMultipleTemplates: false,
    };
  }, [casesData]);

  // Determine if the common template includes a Steps field
  const _templateHasStepsField = useMemo(() => {
    return (
      !hasMultipleTemplates &&
      templateFields.some((field) => field.type.type === "Steps")
    );
  }, [hasMultipleTemplates, templateFields]);

  // Update template warning state
  useEffect(() => {
    setShowTemplateWarning(hasMultipleTemplates);
  }, [hasMultipleTemplates]);

  const isAnyCaseJUnit = useMemo(() => {
    if (!casesData) return false;
    return casesData.some((testcase) => isAutomatedCaseSource(testcase.source));
  }, [casesData]);

  // Define all possible fields (standard + custom if applicable)
  const allFieldDefinitions = useMemo((): FieldDefinition[] => {
    const standardFields: FieldDefinition[] = [
      { key: "name", label: tCommon("name"), isCustom: false },
      { key: "state", label: tCommon("fields.state"), isCustom: false },
      {
        key: "automated",
        label: tCommon("fields.automated"),
        isCustom: false,
      },
      {
        key: "estimate",
        label: tCommon("fields.estimate"),
        isCustom: false,
      },
      { key: "tags", label: tCommon("fields.tags"), isCustom: false },
      { key: "issues", label: tCommon("fields.issues"), isCustom: false },
    ];

    if (hasMultipleTemplates || !templateFields) {
      return standardFields;
    }

    const customFields: FieldDefinition[] = templateFields.map((field) => ({
      key: `dynamic_${field.id}`,
      label: field.displayName,
      isCustom: true,
      field: field as FieldDefinition["field"],
    }));

    return [...standardFields, ...customFields];
  }, [hasMultipleTemplates, templateFields, tCommon]);

  // --- Effects ---

  // Reset state when modal opens or selection changes
  useEffect(() => {
    if (isOpen) {
      setEditedFields({});
      setNewValues({});
      setFieldModes({});
      setSearchPatterns({});
      setReplacePatterns({});
      setSearchOptions({});
      setPreviewData({});
      setPreviewIndex({});
      // Resetting template warning is handled by the useMemo dependency
      // Refetch cases if selection changes while open
      if (selectedCaseIds.length > 0) {
        refetchCases();
      }
    } else {
      // Optional: Clear data when closed if needed
    }
  }, [isOpen, selectedCaseIds, refetchCases]);

  // --- Helper Functions ---

  // Check if a field supports search/replace
  const fieldSupportsSearchReplace = useCallback(
    (fieldKey: string): boolean => {
      if (fieldKey === "name") return true;

      const fieldDef = allFieldDefinitions.find((f) => f.key === fieldKey);
      if (!fieldDef?.isCustom || !fieldDef.field) return false;

      const fieldType = fieldDef.field.type.type;
      return [
        "String",
        "Text",
        "Text String",
        "Text Long",
        "Link",
        "Steps",
      ].includes(fieldType);
    },
    [allFieldDefinitions]
  );

  // Extract text from field value based on field type
  const extractTextFromFieldValue = useCallback(
    (value: any, fieldKey: string): string => {
      if (value === null || value === undefined) return "";

      const fieldDef = allFieldDefinitions.find((f) => f.key === fieldKey);
      if (!fieldDef?.isCustom || !fieldDef.field) {
        // Standard fields
        return String(value);
      }

      const fieldType = fieldDef.field.type.type;
      if (fieldType === "Text Long") {
        // Extract text from TipTap JSON
        try {
          const jsonContent =
            typeof value === "string" ? JSON.parse(value) : value;
          return extractTextFromNode(jsonContent);
        } catch {
          return String(value);
        }
      }

      if (fieldType === "Steps") {
        // For Steps, we don't extract text here as it's handled specially
        return "";
      }

      return String(value);
    },
    [allFieldDefinitions]
  );

  // Perform search/replace on text
  const performSearchReplace = useCallback(
    (
      text: string,
      searchPattern: string,
      replacePattern: string,
      options: SearchReplaceOptions
    ): { result: string; matchCount: number } => {
      if (!searchPattern) return { result: text, matchCount: 0 };

      let regex: RegExp;
      let matchCount = 0;

      try {
        if (options.useRegex) {
          const flags = options.caseSensitive ? "g" : "gi";
          regex = new RegExp(searchPattern, flags);
        } else {
          const escapedPattern = searchPattern.replace(
            /[.*+?^${}()|[\]\\]/g,
            "\\$&"
          );
          const flags = options.caseSensitive ? "g" : "gi";
          regex = new RegExp(escapedPattern, flags);
        }

        // Count matches
        const matches = text.match(regex);
        matchCount = matches ? matches.length : 0;

        // Perform replacement
        const result = text.replace(regex, replacePattern);
        return { result, matchCount };
      } catch {
        // Invalid regex
        return { result: text, matchCount: 0 };
      }
    },
    []
  );

  // Apply search/replace to TipTap JSON structure
  const applySearchReplaceToTipTapJson = useCallback(
    (
      node: any,
      searchPattern: string,
      replacePattern: string,
      options: SearchReplaceOptions
    ): any => {
      if (!node) return node;

      // If node has text property, apply replacement
      if (node.text && typeof node.text === "string") {
        const { result } = performSearchReplace(
          node.text,
          searchPattern,
          replacePattern,
          options
        );
        return { ...node, text: result };
      }

      // If node has content array, recursively process
      if (node.content && Array.isArray(node.content)) {
        return {
          ...node,
          content: node.content.map((child: any) =>
            applySearchReplaceToTipTapJson(
              child,
              searchPattern,
              replacePattern,
              options
            )
          ),
        };
      }

      return node;
    },
    [performSearchReplace]
  );

  // Apply search/replace to field value
  const _applySearchReplaceToFieldValue = useCallback(
    (
      value: any,
      fieldKey: string,
      searchPattern: string,
      replacePattern: string,
      options: SearchReplaceOptions
    ): any => {
      const fieldDef = allFieldDefinitions.find((f) => f.key === fieldKey);

      if (!fieldDef?.isCustom || !fieldDef.field) {
        // Standard fields - simple string replacement
        const text = extractTextFromFieldValue(value, fieldKey);
        const { result } = performSearchReplace(
          text,
          searchPattern,
          replacePattern,
          options
        );
        return result;
      }

      const fieldType = fieldDef.field.type.type;

      if (fieldType === "Text Long") {
        // For rich text, we need to preserve formatting
        try {
          const jsonContent =
            typeof value === "string" ? JSON.parse(value) : value;
          const modifiedContent = applySearchReplaceToTipTapJson(
            jsonContent,
            searchPattern,
            replacePattern,
            options
          );
          return JSON.stringify(modifiedContent);
        } catch {
          // Fallback to simple text replacement
          const text = String(value);
          const { result } = performSearchReplace(
            text,
            searchPattern,
            replacePattern,
            options
          );
          return result;
        }
      }

      if (fieldType === "Steps") {
        // For Steps, return the value as-is since we handle it differently in save
        return value;
      }

      // For other text fields
      const text = extractTextFromFieldValue(value, fieldKey);
      const { result } = performSearchReplace(
        text,
        searchPattern,
        replacePattern,
        options
      );
      return result;
    },
    [
      allFieldDefinitions,
      extractTextFromFieldValue,
      performSearchReplace,
      applySearchReplaceToTipTapJson,
    ]
  );

  // Get the default value for a field
  const getFieldDefaultValue = useCallback(
    (fieldKey: string): any => {
      if (!workflowsData || !allFieldDefinitions) return null;

      if (fieldKey === "state") {
        // Find the default workflow marked in the DB if available
        const defaultWorkflow = workflowsData.find((w: any) => w.isDefault);
        return defaultWorkflow?.id ?? null;
      }
      if (fieldKey === "automated") return false;
      if (fieldKey === "estimate") return null;
      if (fieldKey === "tags") return [];
      if (fieldKey === "issues") return [];

      if (fieldKey.startsWith("dynamic_")) {
        const fieldDef = allFieldDefinitions.find((f) => f.key === fieldKey);
        const defaultValueString = fieldDef?.field?.defaultValue;
        const fieldType = fieldDef?.field?.type?.type;

        if (defaultValueString === null || defaultValueString === undefined)
          return null;

        try {
          switch (fieldType) {
            case "Checkbox":
              return defaultValueString === "true";
            case "Date":
              return new Date(defaultValueString);
            case "Integer":
              return parseInt(defaultValueString, 10);
            case "Number":
              return parseFloat(defaultValueString);
            case "Multi-Select":
              try {
                return JSON.parse(defaultValueString);
              } catch {
                return defaultValueString
                  .split(",")
                  .map(Number)
                  .filter((n) => !isNaN(n));
              }
            case "Dropdown":
              return Number(defaultValueString);
            case "Text":
              return defaultValueString;
            case "String":
            case "Link":
            default:
              return defaultValueString;
          }
        } catch (error) {
          console.error(`Error parsing default value for ${fieldKey}:`, error);
          return null;
        }
      }
      return null;
    },
    [allFieldDefinitions, workflowsData]
  );

  // Get the value for a specific case and field key
  const getSingleCaseValue = useCallback(
    (caseItem: BulkEditCase, fieldKey: string): any => {
      if (fieldKey === "name") return caseItem.name;
      if (fieldKey === "state") return caseItem.stateId;
      if (fieldKey === "automated") return caseItem.automated;
      if (fieldKey === "estimate") return caseItem.estimate;
      if (fieldKey === "tags")
        return (caseItem.tags ?? []).map((t) => t.id).sort((a, b) => a - b);
      if (fieldKey === "issues")
        return pickableIssueIds(caseItem.issues).sort((a, b) => a - b);
      if (fieldKey.startsWith("dynamic_")) {
        const fieldId = parseInt(fieldKey.split("_")[1], 10);
        const caseValue = caseItem.caseFieldValues.find(
          (cfv) => cfv.fieldId === fieldId
        )?.value;
        // Handle multi-select for comparison (return sorted array)
        if (Array.isArray(caseValue)) {
          return [...caseValue].sort();
        }
        return caseValue ?? null;
      }
      return undefined;
    },
    []
  );

  // Calculate the display value or placeholder for a field across all selected cases
  const getConsolidatedDisplayValue = useCallback(
    (fieldKey: string): any => {
      if (!casesData || casesData.length === 0) return "-";

      const fieldDef = allFieldDefinitions.find((f) => f.key === fieldKey);
      if (!fieldDef) return "Unknown Field";

      const firstValue = getSingleCaseValue(casesData[0], fieldKey);
      const allSame = casesData
        .slice(1)
        .every((c) => isEqual(getSingleCaseValue(c, fieldKey), firstValue));

      if (!allSame) return VARIOUS_PLACEHOLDER;

      // Values are the same, format for display mimicking FieldValueRenderer
      if (fieldDef?.isCustom) {
        if (!fieldDef.field) return "-"; // Should have field definition for custom

        const fieldType = fieldDef.field.type.type;
        const fieldId = fieldDef.field.id;
        const template = casesData[0].template; // Template is consistent if allSame is true

        // Use FieldValueRenderer for display if value is not null/undefined AND NOT Steps
        if (
          fieldType !== "Steps" &&
          firstValue !== null &&
          firstValue !== undefined
        ) {
          return (
            <FieldValueRenderer
              fieldValue={firstValue}
              fieldType={fieldType}
              caseId="bulk-display" // Dummy caseId
              template={template}
              fieldId={fieldId}
              session={session}
              isEditMode={false}
              // Pass null/undefined for form props not needed in display mode
              isSubmitting={false}
              control={null}
              errors={null}
            />
          );
        } else {
          return "-"; // Display '-' for null/undefined consistent values
        }
      }

      // Handle Steps Display (if field type is Steps)
      else if (fieldDef.field?.type.type === "Steps") {
        // Assuming steps are never equal, always show <various> in view mode
        return VARIOUS_PLACEHOLDER;
      }

      // Keep direct rendering for standard fields for simplicity
      if (fieldKey === "name") {
        return String(firstValue) ?? "-";
      }
      if (fieldKey === "state") {
        const wf = workflowsData?.find((w) => w.id === firstValue);
        if (!wf) return firstValue ?? "-"; // Fallback if workflow not found
        // Use the shared WorkflowStateDisplay so the gated-state warning
        // glyph appears alongside the icon + name everywhere a workflow
        // state renders, including the bulk-edit preview cell.
        return (
          <WorkflowStateDisplay
            state={{
              name: wf.name,
              icon: { name: (wf.icon?.name ?? "circle") as IconName },
              color: { value: wf.color?.value ?? "" },
              requiresReview: wf.requiresReview ?? false,
            }}
            size="sm"
          />
        );
      } else if (fieldKey === "automated") {
        return <Switch checked={!!firstValue} disabled />;
      } else if (fieldKey === "estimate") {
        // Format numeric seconds value for display
        return typeof firstValue === "number" ? formatSeconds(firstValue) : "-";
      } else if (fieldKey === "tags") {
        if (!Array.isArray(firstValue) || firstValue.length === 0) return "-";
        return (
          firstValue
            .map(
              (tagId) => availableTagsData?.find((t) => t.id === tagId)?.name
            )
            .filter(Boolean)
            .join(", ") || "-"
        );
      } else if (fieldKey === "issues") {
        if (!Array.isArray(firstValue) || firstValue.length === 0) return "-";
        // Look up issue names from the already-loaded case data
        const allCaseIssues = casesData?.flatMap((c) => c.issues ?? []) || [];
        return (
          firstValue
            .map((issueId) => allCaseIssues.find((i) => i.id === issueId)?.name)
            .filter(Boolean)
            .join(", ") || "-"
        );
      }

      return String(firstValue) ?? "-"; // Default display for unknown or null/undefined
    },
    [
      casesData,
      getSingleCaseValue,
      workflowsData,
      availableTagsData,
      allFieldDefinitions,
      session,
    ]
  ); // Added session to dependencies

  // Update preview data when search/replace patterns change
  const updatePreviewData = useCallback(
    (fieldKey: string) => {
      if (!casesData || fieldModes[fieldKey] !== "search-replace") return;

      const searchPattern = searchPatterns[fieldKey] || "";
      const replacePattern = replacePatterns[fieldKey] || "";
      const options = searchOptions[fieldKey] || {
        useRegex: false,
        caseSensitive: false,
      };

      const fieldDef = allFieldDefinitions.find((f) => f.key === fieldKey);
      const isStepsField = fieldDef?.field?.type?.type === "Steps";

      const previews: PreviewMatch[] = [];

      for (const caseItem of casesData) {
        if (isStepsField) {
          // Handle Steps field specially
          const steps = caseItem.steps || [];
          let totalMatchCount = 0;
          const stepsPreview: PreviewMatch["stepsPreview"] = [];

          steps.forEach((step, index) => {
            let stepMatches = 0;
            let expectedResultMatches = 0;

            // Check step content
            if (step.step) {
              try {
                const stepJson =
                  typeof step.step === "string"
                    ? JSON.parse(step.step)
                    : step.step;
                const stepText = extractTextFromNode(stepJson);
                const { matchCount } = performSearchReplace(
                  stepText,
                  searchPattern,
                  replacePattern,
                  options
                );
                stepMatches = matchCount;
                totalMatchCount += matchCount;
              } catch {}
            }

            // Check expected result content
            if (step.expectedResult) {
              try {
                const expectedJson =
                  typeof step.expectedResult === "string"
                    ? JSON.parse(step.expectedResult)
                    : step.expectedResult;
                const expectedText = extractTextFromNode(expectedJson);
                const { matchCount } = performSearchReplace(
                  expectedText,
                  searchPattern,
                  replacePattern,
                  options
                );
                expectedResultMatches = matchCount;
                totalMatchCount += matchCount;
              } catch {}
            }

            if (stepMatches > 0 || expectedResultMatches > 0) {
              stepsPreview.push({
                stepNumber: index + 1,
                stepMatches,
                expectedResultMatches,
              });
            }
          });

          if (totalMatchCount > 0) {
            previews.push({
              caseId: caseItem.id,
              caseName: caseItem.name,
              originalValue: "",
              newValue: "",
              matchCount: totalMatchCount,
              stepsPreview,
            });
          }
        } else {
          // Handle other fields normally
          const originalValue = getSingleCaseValue(caseItem, fieldKey);
          const text = extractTextFromFieldValue(originalValue, fieldKey);
          const { result, matchCount } = performSearchReplace(
            text,
            searchPattern,
            replacePattern,
            options
          );

          if (matchCount > 0) {
            previews.push({
              caseId: caseItem.id,
              caseName: caseItem.name,
              originalValue: text,
              newValue: result,
              matchCount,
            });
          }
        }
      }

      setPreviewData((prev) => ({ ...prev, [fieldKey]: previews }));
      setPreviewIndex((prev) => ({ ...prev, [fieldKey]: 0 }));
    },
    [
      casesData,
      fieldModes,
      searchPatterns,
      replacePatterns,
      searchOptions,
      getSingleCaseValue,
      extractTextFromFieldValue,
      performSearchReplace,
      allFieldDefinitions,
    ]
  );

  // Update preview when search patterns change
  useEffect(() => {
    Object.keys(fieldModes).forEach((fieldKey) => {
      if (fieldModes[fieldKey] === "search-replace") {
        updatePreviewData(fieldKey);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    // Only include the state values, not the callback function
    fieldModes,
    searchPatterns,
    replacePatterns,
    searchOptions,
    // Note: updatePreviewData is intentionally excluded to prevent infinite loops
  ]);

  // --- Validation Logic ---

  const validateEditedFields = (
    editedFields: Record<string, boolean>,
    newValues: Record<string, any>,
    allFieldDefinitions: FieldDefinition[]
  ): Record<string, string[]> => {
    const errors: Record<string, string[]> = {};

    for (const fieldKey in editedFields) {
      if (!editedFields[fieldKey]) continue; // Skip fields not being edited

      // Add and Remove act on the picked items, so an empty pick is a no-op
      const linkMode = linkModes[fieldKey] ?? "add";
      if (
        LINK_FIELD_KEYS.includes(fieldKey) &&
        linkMode !== "replace" &&
        !(Array.isArray(newValues[fieldKey]) && newValues[fieldKey].length > 0)
      ) {
        errors[fieldKey] = [
          fieldKey === "tags"
            ? t("common.errors.atLeastOneTagRequired")
            : t("common.errors.atLeastOneIssueRequired"),
        ];
        continue;
      }

      // Special validation for search/replace mode
      if (fieldModes[fieldKey] === "search-replace") {
        const searchPattern = searchPatterns[fieldKey] || "";
        const options = searchOptions[fieldKey] || {
          useRegex: false,
          caseSensitive: false,
        };

        // Validate regex pattern if using regex
        if (options.useRegex && searchPattern) {
          try {
            new RegExp(searchPattern);
          } catch {
            errors[fieldKey] = [tBulkEdit("invalidRegexPattern")];
            continue;
          }
        }

        // Check if search pattern is empty
        if (!searchPattern) {
          errors[fieldKey] = [tBulkEdit("searchPatternRequired")];
          continue;
        }

        // Skip normal validation for search/replace mode
        continue;
      }

      const value = newValues[fieldKey];
      const fieldDef = allFieldDefinitions.find((f) => f.key === fieldKey);
      if (!fieldDef) continue; // Should not happen if data is consistent

      // Skip Zod validation for Date fields entirely due to Zod v4 bug with null dates
      // Perform manual validation for required Date fields instead
      if (fieldDef.isCustom && fieldDef.field?.type?.type === "Date") {
        const isRequired = fieldDef.field?.isRequired ?? false;
        if (isRequired) {
          if (!value || !(value instanceof Date) || isNaN(value.getTime())) {
            errors[fieldKey] = [`${fieldDef.label} is required`];
          }
        }
        continue; // Skip normal Zod validation for Date fields
      }

      let schema: z.ZodType;
      const isRequired = fieldDef.isCustom
        ? (fieldDef.field?.isRequired ?? false)
        : false; // Standard fields aren't typically marked required here

      // --- Create Zod Schema Snippet based on Field Type --- //

      if (fieldKey === "name") {
        schema = z
          .string()
          .nullable()
          .refine(
            (val) => val !== null && val !== undefined && val.trim().length > 0,
            {
              message: t("common.fields.validation.nameRequired"),
            }
          );
      } else if (fieldKey === "state") {
        schema = z
          .number()
          .nullable()
          .refine((val) => val !== null && val !== undefined && val > 0, {
            message: t("common.fields.validation.stateRequired"),
          });
      } else if (fieldKey === "automated") {
        schema = z.boolean();
      } else if (fieldKey === "estimate") {
        schema = z
          .string()
          .nullable()
          .refine(
            (val) => {
              if (val === null || val === "" || val === undefined)
                return !isRequired; // Valid if not required and empty
              const durationMs = parseDuration(val);
              if (durationMs === null) return false; // Invalid format
              const durationSec = Math.round(durationMs / 1000);
              return durationSec <= MAX_DURATION; // Check max duration
            },
            {
              message: isRequired
                ? t("common.errors.estimateRequiredValid")
                : t("common.errors.invalidDurationOrExceedsMax"),
            }
          );
      } else if (fieldKey === "tags") {
        let tagsSchema = z.array(z.number());
        if (isRequired)
          tagsSchema = tagsSchema.min(1, {
            message: t("common.errors.atLeastOneTagRequired"),
          });
        schema = isRequired ? tagsSchema : tagsSchema.nullable(); // Apply nullability correctly
      } else if (fieldKey === "issues") {
        let issuesSchema = z.array(z.number());
        if (isRequired)
          issuesSchema = issuesSchema.min(1, {
            message: t("common.errors.atLeastOneIssueRequired"),
          });
        schema = isRequired ? issuesSchema : issuesSchema.nullable();
      } else if (fieldDef.isCustom && fieldDef.field) {
        const fieldType = fieldDef.field.type.type;
        const minValue = fieldDef.field.minValue;
        const maxValue = fieldDef.field.maxValue;

        switch (fieldType) {
          case "Checkbox":
            schema = z.boolean();
            // Required for checkbox doesn't make much sense unless it must be true
            break;
          case "Date":
            // Use z.any() to skip Zod validation - we'll handle nulls via resolver transformation
            schema = z.any();
            break;
          case "Multi-Select":
            let multiSchema = z.array(z.number());
            if (isRequired)
              multiSchema = multiSchema.min(1, {
                message: t("common.errors.atLeastOneOptionRequired"),
              });
            schema = isRequired ? multiSchema : multiSchema.nullable();
            break;
          case "Dropdown":
            const dropSchema = z.number();
            schema = isRequired ? dropSchema : dropSchema.nullable();
            break;
          case "Integer":
            let intSchema = z.int();
            if (minValue !== null) intSchema = intSchema.min(minValue);
            if (maxValue !== null) intSchema = intSchema.max(maxValue);
            schema = isRequired ? intSchema : intSchema.nullable();
            break;
          case "Number":
            let numSchema = z.number();
            if (minValue !== null) numSchema = numSchema.min(minValue);
            if (maxValue !== null) numSchema = numSchema.max(maxValue);
            schema = isRequired ? numSchema : numSchema.nullable();
            break;
          case "Link":
            if (isRequired) {
              // If required, it must be a non-empty valid URL
              schema = z
                .url()
                .min(1, { message: t("common.fields.validation.urlRequired") });
            } else {
              // If not required, allow null, undefined, empty string, or a valid URL
              schema = z.union([z.url(), z.literal("")]).nullable();
            }
            break;
          case "String": // String field type
          case "Text String": // Text String field type
            let strSchema = z.string();
            if (isRequired)
              strSchema = strSchema.min(1, {
                message: t("common.errors.valueRequired"),
              });
            schema = strSchema.nullable(); // Allow null/empty string if not required
            break;
          case "Text Long":
            if (isRequired) {
              // If required, it must be a non-empty, valid JSON string.
              schema = z.string().refine(
                (val) => {
                  if (!val) return false;
                  try {
                    return !isTiptapEmpty(JSON.parse(val as string));
                  } catch {
                    return false;
                  } // Invalid JSON doesn't satisfy required
                },
                { message: t("common.errors.contentRequired") }
              );
            } else {
              // If not required, allow null/undefined, OR valid JSON string (can be empty)
              schema = z
                .string()
                .refine(
                  (val) => {
                    if (val === null || val === undefined) return true; // Null/undefined is ok
                    try {
                      JSON.parse(val as string);
                      return true;
                    } catch {
                      return false; // Invalid JSON is not ok
                    }
                  },
                  {
                    message: t("common.errors.invalidContentFormat"),
                  }
                )
                .nullable();
            }
            break;
          // case "Steps": // Validation might be too complex here
          //   schema = z.any();
          //   break;
          default:
            schema = z.any(); // Default for unknown types
        }
      } else {
        schema = z.any(); // Fallback if not custom or fieldDef missing
      }

      // --- Perform Validation --- //
      const result = schema.safeParse(value);
      if (!result.success) {
        errors[fieldKey] = result.error.issues.map((issue) => issue.message);
      }
    }

    return errors;
  };

  // --- Event Handlers ---

  const handleFieldEditToggle = (fieldKey: string, isChecked: boolean) => {
    setEditedFields((prev) => ({ ...prev, [fieldKey]: isChecked }));

    if (isChecked) {
      // Set default mode based on field type
      const fieldDef = allFieldDefinitions.find((f) => f.key === fieldKey);
      const isStepsField = fieldDef?.field?.type?.type === "Steps";
      const supportsSearchReplace = fieldSupportsSearchReplace(fieldKey);
      if (supportsSearchReplace) {
        setFieldModes((prev) => ({
          ...prev,
          [fieldKey]: isStepsField ? "search-replace" : "replace",
        }));
      }

      // Initialize search options
      setSearchOptions((prev) => ({
        ...prev,
        [fieldKey]: { useRegex: false, caseSensitive: false },
      }));

      // Entering edit mode: set initial value
      const consolidatedValue = getConsolidatedDisplayValue(fieldKey);
      if (LINK_FIELD_KEYS.includes(fieldKey)) {
        // Link fields open in Add mode with nothing picked
        setLinkModes((prev) => ({ ...prev, [fieldKey]: "add" }));
        handleValueChange(fieldKey, []);
      } else if (consolidatedValue === VARIOUS_PLACEHOLDER) {
        // Values are different, set the default value (or null/empty for estimate)
        const defaultValue =
          fieldKey === "estimate" ? "" : getFieldDefaultValue(fieldKey);
        handleValueChange(fieldKey, defaultValue);
      } else {
        // Values are the same, set the common value
        const commonValue = casesData
          ? getSingleCaseValue(casesData[0], fieldKey)
          : null;
        // Format estimate value if it's a number (seconds)
        const initialEditValue =
          fieldKey === "estimate" && typeof commonValue === "number"
            ? formatSeconds(commonValue)
            : commonValue;
        handleValueChange(fieldKey, initialEditValue);
      }
    } else {
      // Remove values and states if unchecking
      setNewValues((prev) => {
        const { [fieldKey]: _, ...rest } = prev;
        return rest;
      });
      setFieldModes((prev) => {
        const { [fieldKey]: _, ...rest } = prev;
        return rest;
      });
      setLinkModes((prev) => {
        const { [fieldKey]: _, ...rest } = prev;
        return rest;
      });
      setSearchPatterns((prev) => {
        const { [fieldKey]: _, ...rest } = prev;
        return rest;
      });
      setReplacePatterns((prev) => {
        const { [fieldKey]: _, ...rest } = prev;
        return rest;
      });
      setSearchOptions((prev) => {
        const { [fieldKey]: _, ...rest } = prev;
        return rest;
      });
      setPreviewData((prev) => {
        const { [fieldKey]: _, ...rest } = prev;
        return rest;
      });
      setPreviewIndex((prev) => {
        const { [fieldKey]: _, ...rest } = prev;
        return rest;
      });
    }
  };

  const handleValueChange = (fieldKey: string, value: any) => {
    setNewValues((prev) => ({ ...prev, [fieldKey]: value }));
  };

  const handleLinkModeChange = (fieldKey: string, mode: LinkEditMode) => {
    setLinkModes((prev) => ({ ...prev, [fieldKey]: mode }));
    setInlineErrors((prev) => {
      const { [fieldKey]: _, ...rest } = prev;
      return rest;
    });
    // The pick means something different in each mode, so it never carries
    // over. Replace starts from the links the selected cases all share.
    const sharedValue =
      mode === "replace" &&
      casesData?.length &&
      getConsolidatedDisplayValue(fieldKey) !== VARIOUS_PLACEHOLDER
        ? getSingleCaseValue(casesData[0], fieldKey)
        : [];
    handleValueChange(fieldKey, sharedValue);
  };

  /**
   * Validation + data-loaded guard, shared by the plain Save path and the
   * review-gated "Save & request review" path.
   */
  const validateBeforeSave = (): boolean => {
    // Reset inline errors
    setInlineErrors({});

    // Validate edited fields first
    const validationErrors = validateEditedFields(
      editedFields,
      newValues,
      allFieldDefinitions
    );

    if (Object.keys(validationErrors).length > 0) {
      setInlineErrors(validationErrors);
      toast.error(tBulkEdit("validationError"));
      return false;
    }

    // Ensure casesData is loaded before proceeding
    if (!casesData) {
      toast.error(tCommon("errors.failedToLoadCaseData"));
      return false;
    }

    return true;
  };

  /**
   * Build the bulk-edit request body for a subset of the selection.
   *
   * `includeState` is false for the cases whose state change is waiting on a
   * review approval. Only the state is gated, so every other edit the user
   * made still applies to those cases immediately — the alternative is
   * silently discarding edits the gate has no opinion about.
   */
  const buildBulkEditPayload = (
    caseIdsToUpdate: number[],
    includeState: boolean
  ): any | null => {
    if (!casesData) return null;
    // Build the request payload for the bulk edit API
    const payload: any = {
      caseIds: caseIdsToUpdate,
      updates: {},
      createVersions: true,
    };

    // Process standard fields
    for (const [fieldKey, isEditing] of Object.entries(editedFields)) {
      if (!isEditing) continue;

      const fieldDef = allFieldDefinitions.find((f) => f.key === fieldKey);
      if (!fieldDef) continue;

      // Skip custom fields and steps - handle them separately
      if (
        fieldKey.startsWith("dynamic_") ||
        fieldDef.field?.type.type === "Steps"
      ) {
        continue;
      }

      let newValue = newValues[fieldKey];

      // Handle search/replace mode for standard fields
      if (fieldModes[fieldKey] === "search-replace") {
        // Search/replace for standard fields is complex - skip for now
        // The API doesn't support search/replace for standard fields yet
        continue;
      }

      // Build updates based on field type
      if (fieldKey === "state" && newValue) {
        if (includeState) {
          payload.updates.state = Number(newValue);
        }
      } else if (fieldKey === "name") {
        payload.updates.name = newValue as string;
      } else if (fieldKey === "automated") {
        payload.updates.automated = !!newValue;
      } else if (fieldKey === "estimate") {
        const durationMs = parseDuration((newValue as string) ?? "");
        const estimateInSeconds =
          durationMs !== null ? Math.round(durationMs / 1000) : null;
        payload.updates.estimate = estimateInSeconds;
      } else if (fieldKey === "tags" || fieldKey === "issues") {
        // Issues only ever sees the links its picker can express — see
        // pickableIssueIds. Everything else on the selected cases is outside
        // this edit's reach and must not appear in the disconnect list.
        const linkUpdate = buildLinkUpdate(
          linkModes[fieldKey] ?? "add",
          Array.isArray(newValue) ? newValue.map(Number) : [],
          casesData.map((c) =>
            fieldKey === "tags"
              ? (c.tags ?? []).map((tag) => tag.id)
              : pickableIssueIds(c.issues)
          )
        );
        if (linkUpdate) {
          payload.updates[fieldKey] = linkUpdate;
        }
      }
    }

    // Handle custom fields
    const customFieldUpdates: any[] = [];
    for (const [fieldKey, isEditing] of Object.entries(editedFields)) {
      if (!isEditing || !fieldKey.startsWith("dynamic_")) continue;

      const fieldId = parseInt(fieldKey.split("_")[1], 10);
      const fieldDef = allFieldDefinitions.find((f) => f.key === fieldKey);
      const fieldType = fieldDef?.field?.type.type;
      let newValue = newValues[fieldKey];

      // Skip search/replace for custom fields - handle differently per case
      if (fieldModes[fieldKey] === "search-replace") {
        continue;
      }

      // Determine the value to set
      let valueToSet: any;
      if (newValue === null || newValue === undefined) {
        valueToSet = null;
      } else if (fieldType === "Link") {
        valueToSet = newValue === "" ? "" : newValue;
      } else if (fieldType === "Multi-Select") {
        valueToSet = Array.isArray(newValue) ? newValue : [];
      } else if (newValue === "") {
        valueToSet = null;
      } else {
        valueToSet = newValue;
      }

      // For bulk operations, we update or create for each case; the API
      // checks existence. A cleared value removes the row, as Add Case stores
      // no row for an empty field.
      customFieldUpdates.push({
        fieldId,
        value: valueToSet,
        operation: valueToSet === null ? "delete" : "update",
      });
    }

    if (customFieldUpdates.length > 0) {
      payload.customFieldUpdates = customFieldUpdates;
    }

    // Handle steps
    const stepsFieldKey = allFieldDefinitions.find(
      (def) => def.field?.type.type === "Steps"
    )?.key;

    if (stepsFieldKey && editedFields[stepsFieldKey]) {
      const isStepsSearchReplace =
        fieldModes[stepsFieldKey] === "search-replace";

      if (isStepsSearchReplace) {
        payload.stepsUpdates = {
          operation: "search-replace",
          searchPattern: searchPatterns[stepsFieldKey] || "",
          replacePattern: replacePatterns[stepsFieldKey] || "",
          searchOptions: searchOptions[stepsFieldKey] || {
            useRegex: false,
            caseSensitive: false,
          },
        };
      } else {
        // Replace mode
        const newStepsData = newValues[stepsFieldKey];
        if (Array.isArray(newStepsData)) {
          payload.stepsUpdates = {
            operation: "replace",
            newSteps: newStepsData.map((stepData: any, index: number) => ({
              step: stepData.step || emptyEditorContent,
              expectedResult: stepData.expectedResult || emptyEditorContent,
              order: index,
            })),
          };
        }
      }
    }

    return payload;
  };

  /**
   * POST one bulk-edit body. Review-gate error codes are re-thrown as tagged
   * errors so callers can distinguish them from ordinary failures.
   */
  const postBulkEdit = async (payload: any): Promise<void> => {
    // Call the bulk edit API
    const response = await apiFetch(
      `/api/projects/${projectId}/cases/bulk-edit`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      }
    );

    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      const errCode =
        typeof errBody?.error === "object" && errBody.error !== null
          ? (errBody.error as { code?: unknown }).code
          : undefined;
      // Match the global ReviewGateMutationListener for ZenStack mutations:
      // raw fetch endpoints surface REVIEW_REQUIRED / PENDING_REVIEW_EXISTS
      // bodies that bypass mutationCache, so detect them inline.
      if (errCode === "REVIEW_REQUIRED") {
        throw Object.assign(new Error("REVIEW_REQUIRED"), {
          reviewGateCode: "REVIEW_REQUIRED" as const,
        });
      }
      if (errCode === "PENDING_REVIEW_EXISTS") {
        throw Object.assign(new Error("PENDING_REVIEW_EXISTS"), {
          reviewGateCode: "PENDING_REVIEW_EXISTS" as const,
        });
      }
      throw new Error(
        typeof errBody?.error === "string"
          ? errBody.error
          : "Failed to perform bulk edit"
      );
    }

    await response.json(); // Parse response to ensure no errors
  };

  const reportBulkEditError = (error: any) => {
    console.error("Failed to save bulk edits:", error);
    if (error?.reviewGateCode === "REVIEW_REQUIRED") {
      toast.error(tReviews("toastReviewRequired"));
    } else if (error?.reviewGateCode === "PENDING_REVIEW_EXISTS") {
      toast.error(tReviews("toastPendingReviewExists"));
    } else {
      toast.error(error.message || tCommon("errors.unknown"));
    }
  };

  const handleSave = async () => {
    if (!validateBeforeSave() || !casesData) return;

    const caseIdsToUpdate = casesData.map((c) => c.id);
    const payload = buildBulkEditPayload(caseIdsToUpdate, true);
    if (!payload) return;

    setIsSaving(true);
    try {
      await postBulkEdit(payload);

      toast.success(
        tBulkEdit("success.casesUpdated", { count: caseIdsToUpdate.length })
      );
      onSaveSuccess(); // Trigger refetch in parent
      onClose();
    } catch (error: any) {
      reportBulkEditError(error);
    } finally {
      setIsSaving(false);
    }
  };

  /**
   * Apply the field edits when part of the selection is review-blocked.
   *
   * The selection splits in two: cases the gate clears get the full edit
   * including the state change, and blocked cases get everything except the
   * state. Two calls rather than one because the bulk-edit endpoint applies a
   * single `updates` object to every id it's given — there's no per-case
   * state in its contract, and inventing one to serve this path would widen a
   * shared API for a UI concern.
   *
   * Returns false when a call fails, which aborts the review requests: raising
   * approvals for edits that never landed is worse than raising none.
   */
  const applyEditsAroundGate = async (): Promise<boolean> => {
    if (!casesData) return false;

    const blockedIds = new Set(bulkGateCheck.blocked.map((b) => b.entityId));
    const allIds = casesData.map((c) => c.id);
    const unblockedIds = allIds.filter((id) => !blockedIds.has(id));
    const gatedIds = allIds.filter((id) => blockedIds.has(id));

    try {
      if (unblockedIds.length > 0) {
        const payload = buildBulkEditPayload(unblockedIds, true);
        if (payload) await postBulkEdit(payload);
      }
      if (gatedIds.length > 0) {
        const payload = buildBulkEditPayload(gatedIds, false);
        // `state` is the only edit in play when the user changed nothing
        // else; skip the round-trip rather than POST an empty update.
        if (payload && bulkEditPayloadHasChanges(payload)) {
          await postBulkEdit(payload);
        }
      }
      return true;
    } catch (error: any) {
      reportBulkEditError(error);
      return false;
    }
  };

  // --- Delete Handler ---
  const handleBulkDelete = async () => {
    if (!selectedCaseIds.length) return;
    try {
      await updateManyRepositoryCases({
        data: { isDeleted: true },
        where: { id: { in: selectedCaseIds } },
      });
      void queryClient.invalidateQueries({ queryKey: ["folderStats"] });
      // Use bracket notation to avoid linter error
      const deletedMsgFn = (tBulkEdit as any)["success.casesDeleted"];
      const deletedMsg =
        typeof deletedMsgFn === "function"
          ? deletedMsgFn({ count: selectedCaseIds.length })
          : undefined;
      toast.success(
        deletedMsg && typeof deletedMsg === "string"
          ? deletedMsg
          : `Deleted ${selectedCaseIds.length} cases.`
      );
      setDeletePopoverOpen(false);
      onSaveSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || tCommon("errors.unknown"));
    }
  };

  // --- Render Logic ---

  // Determine if any field is checked for editing
  const isAnyFieldEditing = Object.values(editedFields).some(
    (isEditing) => isEditing
  );

  const renderFieldInput = (field: FieldDefinition, fieldKey: string) => {
    // Check if the field is restricted (only applies to custom fields)
    const isRestricted = field.isCustom
      ? (field.field?.isRestricted ?? false)
      : false;

    const isStepsField = field.field?.type?.type === "Steps";
    const mode = isStepsField
      ? "search-replace"
      : fieldModes[fieldKey] || "replace";
    const supportsSearchReplace = fieldSupportsSearchReplace(fieldKey);

    if (mode === "search-replace" && supportsSearchReplace) {
      const options = searchOptions[fieldKey] || {
        useRegex: false,
        caseSensitive: false,
      };
      const previews = previewData[fieldKey] || [];
      const currentPreviewIndex = previewIndex[fieldKey] || 0;
      const currentPreview = previews[currentPreviewIndex];

      return (
        <div className="space-y-4">
          {/* Mode selector - hide for Steps field as it only supports search/replace */}
          {!isStepsField && (
            <RadioGroup
              value={mode}
              onValueChange={(value) =>
                setFieldModes((prev) => ({
                  ...prev,
                  [fieldKey]: value as FieldEditMode,
                }))
              }
              className="flex gap-4"
            >
              <div className="flex items-center space-x-2">
                <RadioGroupItem value="replace" id={`${fieldKey}-replace`} />
                <Label htmlFor={`${fieldKey}-replace`}>
                  {tBulkEdit("replaceAll")}
                </Label>
              </div>
              <div className="flex items-center space-x-2">
                <RadioGroupItem
                  value="search-replace"
                  id={`${fieldKey}-search-replace`}
                />
                <Label htmlFor={`${fieldKey}-search-replace`}>
                  {tBulkEdit("searchReplace")}
                </Label>
              </div>
            </RadioGroup>
          )}

          {/* Steps field info */}
          {isStepsField && (
            <Alert variant="default" className="mb-4">
              <Info className="h-4 w-4" />
              <AlertDescription>
                {tBulkEdit("stepsSearchReplaceInfo")}
              </AlertDescription>
            </Alert>
          )}

          {/* Search/Replace inputs */}
          <div className="space-y-2">
            <div>
              <Label className="text-xs">{tBulkEdit("searchFor")}</Label>
              <Input
                value={searchPatterns[fieldKey] || ""}
                onChange={(e) =>
                  setSearchPatterns((prev) => ({
                    ...prev,
                    [fieldKey]: e.target.value,
                  }))
                }
                placeholder={
                  options.useRegex ? "e.g., test\\d+" : tBulkEdit("searchText")
                }
                className="h-9"
              />
            </div>
            <div>
              <Label className="text-xs">{tBulkEdit("replaceWith")}</Label>
              <Input
                value={replacePatterns[fieldKey] || ""}
                onChange={(e) =>
                  setReplacePatterns((prev) => ({
                    ...prev,
                    [fieldKey]: e.target.value,
                  }))
                }
                placeholder={
                  options.useRegex
                    ? "e.g., test$1"
                    : tBulkEdit("replacementText")
                }
                className="h-9"
              />
            </div>
          </div>

          {/* Options */}
          <div className="flex gap-4">
            <div className="flex items-center space-x-2">
              <Checkbox
                id={`${fieldKey}-regex`}
                checked={options.useRegex}
                onCheckedChange={(checked) =>
                  setSearchOptions((prev) => ({
                    ...prev,
                    [fieldKey]: { ...options, useRegex: !!checked },
                  }))
                }
              />
              <Label htmlFor={`${fieldKey}-regex`} className="text-sm">
                {tBulkEdit("useRegex")}
              </Label>
            </div>
            <div className="flex items-center space-x-2">
              <Checkbox
                id={`${fieldKey}-case`}
                checked={options.caseSensitive}
                onCheckedChange={(checked) =>
                  setSearchOptions((prev) => ({
                    ...prev,
                    [fieldKey]: { ...options, caseSensitive: !!checked },
                  }))
                }
              />
              <Label htmlFor={`${fieldKey}-case`} className="text-sm">
                {tBulkEdit("caseSensitive")}
              </Label>
            </div>
          </div>

          {/* Regex hint */}
          {options.useRegex && (
            <p className="text-xs text-muted-foreground">
              {tBulkEdit("regexHint")}
            </p>
          )}

          {/* Preview */}
          {previews.length > 0 && (
            <div className="rounded-md border bg-muted/30 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium">
                  {tBulkEdit("preview")} {"("}
                  {previews.length} {tBulkEdit("matches")}
                  {")"}
                </span>
                {previews.length > 1 && (
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setPreviewIndex((prev) => ({
                          ...prev,
                          [fieldKey]: Math.max(0, currentPreviewIndex - 1),
                        }))
                      }
                      disabled={currentPreviewIndex === 0}
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </Button>
                    <span className="px-2 text-sm">
                      {currentPreviewIndex + 1} / {previews.length}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setPreviewIndex((prev) => ({
                          ...prev,
                          [fieldKey]: Math.min(
                            previews.length - 1,
                            currentPreviewIndex + 1
                          ),
                        }))
                      }
                      disabled={currentPreviewIndex >= previews.length - 1}
                    >
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
              {currentPreview && (
                <div className="space-y-1 text-sm">
                  <div className="font-medium">{currentPreview.caseName}</div>
                  {isStepsField && currentPreview.stepsPreview ? (
                    <div className="space-y-2">
                      {currentPreview.stepsPreview.map((stepPreview) => (
                        <div
                          key={stepPreview.stepNumber}
                          className="border-s-2 border-muted ps-2"
                        >
                          <div className="text-xs font-medium text-muted-foreground">
                            {t("common.fields.step") + " "}
                            {stepPreview.stepNumber}
                          </div>
                          {stepPreview.stepMatches > 0 && (
                            <div className="text-xs">
                              {stepPreview.stepMatches}{" "}
                              {stepPreview.stepMatches === 1
                                ? "match"
                                : "matches"}
                              {" in step description"}
                            </div>
                          )}
                          {stepPreview.expectedResultMatches > 0 && (
                            <div className="text-xs">
                              {stepPreview.expectedResultMatches}{" "}
                              {stepPreview.expectedResultMatches === 1
                                ? "match"
                                : "matches"}
                              {" in expected result"}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <>
                      <div className="text-muted-foreground">
                        <span className="line-through">
                          {currentPreview.originalValue}
                        </span>
                      </div>
                      <div className="text-foreground">
                        {currentPreview.newValue}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {searchPatterns[fieldKey] && previews.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {tBulkEdit("noMatches")}
            </p>
          )}
        </div>
      );
    }

    const linkMode = LINK_FIELD_KEYS.includes(fieldKey)
      ? (linkModes[fieldKey] ?? "add")
      : null;

    // Regular replace mode
    return (
      <div className="space-y-2">
        {linkMode && (
          <RadioGroup
            value={linkMode}
            onValueChange={(value) =>
              handleLinkModeChange(fieldKey, value as LinkEditMode)
            }
            className="mb-2 flex gap-4"
            data-testid={`${fieldKey}-link-mode`}
          >
            <div className="flex items-center space-x-2">
              <RadioGroupItem value="add" id={`${fieldKey}-mode-add`} />
              <Label htmlFor={`${fieldKey}-mode-add`}>{tCommon("add")}</Label>
            </div>
            <div className="flex items-center space-x-2">
              <RadioGroupItem value="remove" id={`${fieldKey}-mode-remove`} />
              <Label htmlFor={`${fieldKey}-mode-remove`}>
                {tCommon("actions.remove")}
              </Label>
            </div>
            <div className="flex items-center space-x-2">
              <RadioGroupItem value="replace" id={`${fieldKey}-mode-replace`} />
              <Label htmlFor={`${fieldKey}-mode-replace`}>
                {tBulkEdit("replaceAll")}
              </Label>
            </div>
          </RadioGroup>
        )}
        {supportsSearchReplace && !isStepsField && (
          <RadioGroup
            value={mode}
            onValueChange={(value) =>
              setFieldModes((prev) => ({
                ...prev,
                [fieldKey]: value as FieldEditMode,
              }))
            }
            className="mb-2 flex gap-4"
          >
            <div className="flex items-center space-x-2">
              <RadioGroupItem value="replace" id={`${fieldKey}-replace`} />
              <Label htmlFor={`${fieldKey}-replace`}>
                {tBulkEdit("replaceAll")}
              </Label>
            </div>
            <div className="flex items-center space-x-2">
              <RadioGroupItem
                value="search-replace"
                id={`${fieldKey}-search-replace`}
              />
              <Label htmlFor={`${fieldKey}-search-replace`}>
                {tBulkEdit("searchReplace")}
              </Label>
            </div>
          </RadioGroup>
        )}

        <FieldValueInput
          fieldDefinition={field.field} // Pass the detailed field info if custom
          fieldKey={fieldKey} // Pass standard key ('state', 'automated', etc.) or custom key ('dynamic_123')
          value={newValues[fieldKey] ?? null} // Pass current value from state
          onChange={(value: any) => handleValueChange(fieldKey, value)}
          projectId={projectId}
          workflowsData={workflowsData}
          availableTagsData={availableTagsData}
          canCreateTags={canCreateTagsPerm && linkMode !== "remove"}
          // Remove can only act on links the selected cases have, so those
          // are the only ones offered.
          selectableTagIds={
            linkMode === "remove" && fieldKey === "tags"
              ? Array.from(
                  new Set(
                    casesData?.flatMap((c) => (c.tags ?? []).map((t) => t.id))
                  )
                )
              : undefined
          }
          selectableIssues={
            linkMode === "remove" && fieldKey === "issues"
              ? Array.from(
                  new Map(
                    (casesData ?? [])
                      .flatMap((c) => c.issues ?? [])
                      .filter((issue) => !isRequirementRow(issue))
                      .map((issue) => [
                        issue.id,
                        { id: issue.id, name: issue.name },
                      ])
                  ).values()
                )
              : undefined
          }
          canEditRestricted={canEditRestrictedPerm} // Pass general permission
          fieldIsRestricted={isRestricted} // Pass specific field restriction
          // Pass any other necessary props like options for dropdowns
        />
      </div>
    );
  };

  const isLoading =
    isLoadingCases ||
    isLoadingWorkflows ||
    isLoadingTags ||
    isLoadingTagsPermissions ||
    isLoadingRestrictedPermissions ||
    isDeleting;
  const hasFetchError = !!casesError;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-[700px]">
        <DialogHeader>
          <DialogTitle>
            {tBulkEdit("title", { count: selectedCaseIds.length })}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {tBulkEdit("title", { count: selectedCaseIds.length })}
          </DialogDescription>
        </DialogHeader>

        <div className="grow space-y-4 overflow-y-auto py-4 ps-2 pe-6">
          {isLoading && (
            <div className="flex h-40 items-center justify-center">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          )}
          {hasFetchError && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>{tCommon("errors.error")}</AlertTitle>
              <AlertDescription>
                {casesError?.message || tCommon("errors.unknown")}
              </AlertDescription>
            </Alert>
          )}

          {!isLoading && !hasFetchError && casesData && (
            <>
              {showTemplateWarning && (
                <Alert variant="default">
                  <Info className="h-4 w-4" />
                  <AlertTitle className="font-bold">
                    {tBulkEdit("warnings.templateMismatch.title")}
                  </AlertTitle>
                  <AlertDescription>
                    {tBulkEdit("warnings.templateMismatch.description")}
                  </AlertDescription>
                </Alert>
              )}

              {isAnyCaseJUnit && (
                <Alert variant="default" className="mt-4">
                  <Info className="h-4 w-4" />
                  <AlertTitle className="font-bold">
                    {tBulkEdit("warnings.junitLimitations.title")}
                  </AlertTitle>
                  <AlertDescription>
                    {tBulkEdit("warnings.junitLimitations.description")}
                  </AlertDescription>
                </Alert>
              )}

              {allFieldDefinitions.map((field) => {
                const fieldKey = field.key;
                const isEditing = editedFields[fieldKey] || false;
                const displayValue = getConsolidatedDisplayValue(fieldKey);

                return (
                  <div
                    key={fieldKey}
                    className="grid grid-cols-[auto_1fr] items-start gap-x-3 gap-y-1"
                  >
                    {/* Checkbox + Label */}
                    <div className="flex items-center space-x-2 justify-self-start pt-1">
                      <Checkbox
                        id={`edit-${fieldKey}`}
                        checked={isEditing}
                        onCheckedChange={(checked) =>
                          handleFieldEditToggle(fieldKey, !!checked)
                        }
                        disabled={
                          (isAnyCaseJUnit &&
                            (fieldKey === "estimate" ||
                              fieldKey === "automated")) ||
                          (fieldKey === "issues" && !canEditIssues)
                        }
                      />
                      <Label
                        htmlFor={`edit-${fieldKey}`}
                        className="flex items-center text-sm font-semibold"
                      >
                        {field.label}
                        {!field.isCustom && (
                          <HelpPopover helpKey={`bulkEdit.${fieldKey}`} />
                        )}
                        {field.isCustom && field.field?.hint && (
                          <HelpPopover
                            helpKey={`## ${field.field.displayName}\n\n${field.field.hint}`}
                          />
                        )}
                        {field.isCustom && field.field?.isRestricted && (
                          <span
                            title={tCommon("aria.restrictedField")}
                            className="ms-1 text-muted-foreground"
                          >
                            <LockIcon className="h-4 w-4 shrink-0 text-muted-foreground/50" />
                          </span>
                        )}
                      </Label>
                    </div>

                    {/* Value Display or Input.
                       min-w-0 caps this cell to its 1fr grid track: without
                       it the track's default min-width:auto lets a long,
                       nowrap test-case name in the blocked-cases list push the
                       column wider than the dialog and scroll it sideways.
                       Capped, the name truncates instead. */}
                    <div className="min-h-10 min-w-0">
                      {isEditing ? (
                        <>
                          {renderFieldInput(field, fieldKey)}
                          {/* Display inline error if exists */}
                          {inlineErrors[fieldKey] && (
                            <p className="mt-1 text-sm font-medium text-destructive">
                              {inlineErrors[fieldKey][0]}{" "}
                              {/* Show first error */}
                            </p>
                          )}
                          {/* Per-entity bulk gate summary on the state row —
                             how many selected cases the chosen target would
                             block and which gate each is waiting on, as a
                             truncated bullet list of case names. When the
                             selection is blocked on a single gate the gate is
                             named in the heading; when it spans several, the
                             bullets are grouped under a sub-heading per gate so
                             no case is misattributed. */}
                          {fieldKey === "state" && bulkGateBlockedInfo && (
                            <div
                              className="mt-1 text-sm text-destructive"
                              data-testid="bulk-gate-blocked-summary"
                            >
                              {bulkGateBlockedInfo.isMixed ? (
                                <>
                                  <p className="font-medium">
                                    {tReviews("bulkBlockedHeadingMixed", {
                                      count: bulkGateBlockedInfo.count,
                                    })}
                                  </p>
                                  <div className="mt-1 space-y-1.5">
                                    {bulkGateBlockedInfo.displayGroups.map(
                                      (group) => (
                                        <div key={group.gateId}>
                                          <p className="font-medium text-foreground">
                                            {group.gateName}
                                          </p>
                                          <ul className="mt-0.5 list-disc space-y-0.5 ps-5">
                                            {group.cases.map((c) => (
                                              <li
                                                key={c.id}
                                                className="min-w-0 text-foreground"
                                              >
                                                <CaseDisplay
                                                  testCase={c}
                                                  showIcon
                                                  size="small"
                                                  className="truncate"
                                                />
                                              </li>
                                            ))}
                                          </ul>
                                        </div>
                                      )
                                    )}
                                    {bulkGateBlockedInfo.moreCount > 0 && (
                                      <p className="text-muted-foreground">
                                        {tReviews("bulkBlockedMore", {
                                          count: bulkGateBlockedInfo.moreCount,
                                        })}
                                      </p>
                                    )}
                                  </div>
                                </>
                              ) : (
                                <>
                                  <p className="font-medium">
                                    {tReviews("bulkBlockedHeading", {
                                      count: bulkGateBlockedInfo.count,
                                      gateName:
                                        bulkGateBlockedInfo.singleGateName,
                                    })}
                                  </p>
                                  {/* Disc marker lives on the <li>; truncation
                                     stays on the name span INSIDE
                                     CaseDisplay — overflow-hidden on the
                                     <li> itself would clip the outside marker.
                                     No marker: override, so each disc inherits
                                     its <li>'s text-foreground, matching the
                                     case name beside it. */}
                                  <ul className="mt-1 list-disc space-y-0.5 ps-5">
                                    {bulkGateBlockedInfo.displayGroups[0]!.cases.map(
                                      (c) => (
                                        <li
                                          key={c.id}
                                          className="min-w-0 text-foreground"
                                        >
                                          <CaseDisplay
                                            testCase={c}
                                            showIcon
                                            size="small"
                                            className="truncate"
                                          />
                                        </li>
                                      )
                                    )}
                                    {bulkGateBlockedInfo.moreCount > 0 && (
                                      <li className="-ms-5 list-none text-muted-foreground">
                                        {tReviews("bulkBlockedMore", {
                                          count: bulkGateBlockedInfo.moreCount,
                                        })}
                                      </li>
                                    )}
                                  </ul>
                                  <p className="mt-1">
                                    {tReviews("bulkBlockedFooter")}
                                  </p>
                                </>
                              )}
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="flex h-10 w-full items-center overflow-hidden rounded-md border border-input bg-background px-3 py-2 text-sm text-ellipsis whitespace-nowrap text-muted-foreground">
                          {displayValue === VARIOUS_PLACEHOLDER ? (
                            <span className="text-muted-foreground/80 italic">
                              {VARIOUS_PLACEHOLDER}
                            </span>
                          ) : (
                            // displayValue can now be a JSX element
                            displayValue
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>

        <DialogFooter className="flex w-full items-center justify-between">
          {/* Left: Delete button, for roles that may delete cases */}
          <div>
            {canDeleteCases && (
              <Popover
                open={deletePopoverOpen}
                onOpenChange={setDeletePopoverOpen}
              >
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={
                      isLoading ||
                      isUpdating ||
                      isDeleting ||
                      hasFetchError ||
                      isSaving
                    }
                  >
                    <Trash className="h-5 w-5" />
                    {tCommon("actions.delete")}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-fit max-w-sm" side="top">
                  {tBulkEdit("confirmDeleteCases", {
                    count: selectedCaseIds.length,
                  })}
                  <div className="mt-2 flex items-start justify-end gap-4">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setDeletePopoverOpen(false)}
                      disabled={isDeleting}
                    >
                      <CircleSlash2 className="h-4 w-4" />
                      {tCommon("cancel")}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      onClick={handleBulkDelete}
                      disabled={isDeleting}
                    >
                      {isDeleting && (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      )}
                      <Trash className="h-4 w-4" />
                      {tCommon("actions.delete")}
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </div>
          {/* Center: Copy/Move */}
          {onCopyMove && (
            <Button
              type="button"
              variant="outline"
              onClick={onCopyMove}
              disabled={isLoading || isUpdating || isDeleting || isSaving}
              data-testid="bulk-edit-copy-move-button"
            >
              <ArrowRightLeft className="h-4 w-4" />
              {t("repository.cases.copyMoveToProject")}
            </Button>
          )}
          {/* Right: Cancel and Save */}
          <div className="flex gap-2">
            <DialogClose asChild>
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
                disabled={isSaving}
              >
                {tCommon("cancel")}
              </Button>
            </DialogClose>
            {(() => {
              const gateBlocks =
                !bulkGateCheck.allowed && bulkGateCheck.blocked.length > 0;
              const baseDisabled =
                isUpdating ||
                isLoading ||
                hasFetchError ||
                !isAnyFieldEditing ||
                isSaving;

              // When the gate blocks part of the selection, Save turns into
              // the way OUT of the block rather than a dead end: it opens the
              // assignee picker, and confirming there applies the non-gated
              // edits and raises one review request per blocked case.
              if (gateBlocks) {
                const canRequest = bulkGateBreakdown.length > 0;
                const button = (
                  <Button
                    type="button"
                    onClick={() => {
                      if (validateBeforeSave()) {
                        setRequestReviewSheetOpen(true);
                      }
                    }}
                    disabled={baseDisabled || !canRequest}
                    data-testid="bulk-edit-save-and-request-review"
                  >
                    {(isUpdating || isSaving) && (
                      <Loader2 className="me-2 h-4 w-4 animate-spin" />
                    )}
                    <MessageSquareWarning className="h-4 w-4" />
                    {tBulkRequester("saveAndRequestButton")}
                  </Button>
                );
                return (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span tabIndex={0}>{button}</span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {bulkGateTooltipMessage ?? ""}
                    </TooltipContent>
                  </Tooltip>
                );
              }

              return (
                <Button
                  type="button"
                  onClick={handleSave}
                  disabled={baseDisabled}
                >
                  {(isUpdating || isSaving) && (
                    <Loader2 className="me-2 h-4 w-4 animate-spin" />
                  )}
                  {tCommon("actions.save")}
                </Button>
              );
            })()}
          </div>
        </DialogFooter>
      </DialogContent>

      {/* Mounted only while open — the sheet pulls a QueryClient and the
          assignee picker's project-role lookup, none of which a bulk edit
          that never hits the gate should pay for. */}
      {requestReviewSheetOpen && (
        <BulkRequestReviewSheet
          open={requestReviewSheetOpen}
          onOpenChange={setRequestReviewSheetOpen}
          entityType="CASE"
          projectId={projectId}
          entityIds={bulkGateCheck.blocked.map((b) => b.entityId)}
          toStateId={targetStateId ?? 0}
          targetStateName={
            workflowsData?.find((w) => w.id === targetStateId)?.name ?? ""
          }
          breakdown={bulkGateBreakdown}
          alreadyPendingCount={alreadyPendingIds.size}
          onBeforeSubmit={applyEditsAroundGate}
          onSuccess={() => {
            onSaveSuccess();
            onClose();
          }}
        />
      )}
    </Dialog>
  );
}
