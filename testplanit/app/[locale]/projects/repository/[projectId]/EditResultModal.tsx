import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import {
  StepLayoutToggle,
  stepLayoutClasses,
} from "@/components/steps/StepLayoutToggle";
import { useStepLayout } from "~/hooks/useStepLayout";
import { cn } from "~/utils";
import { ensureTipTapJSON } from "~/utils/tiptapConversion";
import { AttachmentsCarousel } from "@/components/AttachmentsCarousel";
import {
  type AttachmentChanges,
  AttachmentsDisplay,
} from "@/components/AttachmentsDisplay";
import { UnifiedIssueManager } from "@/components/issues/UnifiedIssueManager";
import { TimeTracker, TimeTrackerRef } from "@/components/TimeTracker";
import ReadOnlyRichText from "@/components/tiptap/ReadOnlyRichText";
import TipTapEditor from "@/components/tiptap/TipTapEditor";
import { HelpPopover } from "@/components/ui/help-popover";
import UploadAttachments, {
  type LinkAttachmentInput,
} from "@/components/UploadAttachments";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import type { Issue } from "~/zenstack/models";
import { ApplicationArea } from "~/zenstack/models";
import type { Attachments } from "~/zenstack/models";
import type { JsonValue } from "@zenstackhq/orm";
import { useQueryClient } from "@tanstack/react-query";
import {
  Asterisk,
  Bug,
  ListChecks,
  LockIcon,
  SearchCheck,
  Trash,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import parseDuration from "parse-duration";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import * as z from "zod/v4";
import { emptyEditorContent } from "~/app/constants";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import {
  deleteTestRunResult,
  editTestRunResult,
  isEditWindowExpiredResultError,
  isIssueRequiredOnFailureSubmitResultError,
  isJustificationRequiredSubmitResultError,
  isPermissionDeniedSubmitResultError,
  isRequiredFieldsMissingSubmitResultError,
} from "~/lib/test-run-result-submit";
import { useOperationId } from "~/hooks/useOperationId";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import type { ParameterChipMeta } from "~/lib/tiptap/parameterMentionExtension";
import { toHumanReadable } from "~/utils/duration";
import {
  failureFlipStatusId,
  hasNewlyLinkedIssue,
} from "~/utils/failureStatusFlip";
import { fetchSignedUrl } from "~/utils/fetchSignedUrl";
import { editorMinHeightStyle } from "~/utils/editorHeight";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import type { useTranslations as useTranslationsType } from "next-intl";
import { MAX_DURATION } from "~/app/constants";

interface StepsWithExpectedResult {
  id: number;
  step: any;
  testCaseId: number;
  order: number;
  // `expectedResult` is the Json column directly on the Steps model (see
  // schema.zmodel) — it carries the TipTap doc (or a stringified one),
  // not a wrapper relation. The previous typing here was wrong and the
  // parsing below double-dereferenced into a nonexistent inner field,
  // which is why the expected-result editor in this modal always
  // rendered empty.
  expectedResult?: any;
}

interface TestRunResult {
  id: number;
  testRunId: number;
  testRunCaseId: number;
  statusId: number;
  executedById: string;
  executedAt: Date;
  elapsed: number | null;
  notes: JsonValue;
  evidence: JsonValue;
  attachments: Attachments[];
  resultFieldValues: {
    id: number;
    fieldId: number;
    value: JsonValue;
  }[];
  stepResults: {
    id: number;
    stepId: number;
    statusId: number;
    notes: JsonValue;
    evidence: JsonValue;
    elapsed: number | null;
    issues?: Issue[];
  }[];
  issues?: Issue[];
}

interface StepResult {
  id: number;
  stepId: number;
  statusId: number;
  notes: any;
  evidence: any;
  elapsed: number | null;
}

// Helper function to map field types to Zod schemas
const mapFieldToZodType = (
  field: any,
  tCommon: ReturnType<typeof useTranslationsType<"common">>,
  displayName: string
) => {
  const fieldType = field.resultField.type?.type;
  const isRequired = field.resultField.isRequired;
  const requiredMessage = tCommon("validation.required", {
    field: displayName,
  });

  // Rich text / long text are TipTap documents — emptiness is decided by the
  // shared isTiptapEmpty check (whitespace-only and empty docs count as empty).
  if (fieldType === "Text Long" || fieldType === "RichText") {
    if (isRequired) {
      return z.any().refine((value) => !isTiptapEmpty(value), {
        message: requiredMessage,
      });
    }
    return z.any();
  }

  if (fieldType === "Number") {
    let schema = z.number();
    if (field.resultField.minValue !== null) {
      schema = schema.min(field.resultField.minValue);
    }
    if (field.resultField.maxValue !== null) {
      schema = schema.max(field.resultField.maxValue);
    }
    return isRequired ? schema : schema.nullable().optional();
  }

  if (fieldType === "Checkbox") {
    const schema = z.string();
    return isRequired ? schema : schema.nullable().optional();
  }

  // String-like fields (Text String, Text, Dropdown, Radio, Link, Date, …).
  // A required one must be a non-empty value — coerce null/undefined to "" so
  // an unfilled field fails the min(1) check with the friendly required label.
  if (isRequired) {
    return z.preprocess(
      (value) => (value == null ? "" : value),
      z.string().min(1, { message: requiredMessage })
    );
  }
  return z.string().nullable().optional();
};

// @ts-expect-error - No type definitions for parse-duration locales
import es from "parse-duration/locale/es.js";
import { invalidateAfterResultSubmit } from "~/lib/test-run-result-invalidation";

// Update the form schema to include dynamic fields
const formSchema = (
  locale: string,
  tCommon: ReturnType<typeof useTranslationsType<"common">>,
  templateFields: any[] = [],
  steps: StepsWithExpectedResult[] = []
) => {
  if (locale.startsWith("es")) {
    parseDuration.unit = es;
  }

  const baseSchema = {
    statusId: z.number(),
    notes: z.any().optional(),
    elapsed: z
      .string()
      .nullable()
      .refine(
        (value) => {
          if (!value) return true;
          const durationInMilliseconds = parseDuration(value);
          return durationInMilliseconds !== null;
        },
        {
          message: tCommon("validation.invalidDuration"),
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
          message: tCommon("validation.maxDuration", {
            max: toHumanReadable(MAX_DURATION, {
              isSeconds: true,
              locale,
            }),
          }),
        }
      ),
    attachments: z.array(z.any()).optional(),
  };

  // Add dynamic fields from template
  const dynamicSchema = templateFields.reduce((acc: any, field: any) => {
    acc[field.resultField.id.toString()] = mapFieldToZodType(
      field,
      tCommon,
      field.resultField.displayName
    );
    return acc;
  }, {});

  // Add schema for step results
  const stepResultsSchema = steps.reduce((acc: any, step) => {
    const stepId = step.id.toString();
    acc[`step_${stepId}_statusId`] = z.number().optional();
    acc[`step_${stepId}_notes`] = z.any().optional();
    acc[`step_${stepId}_evidence`] = z.any().optional();
    acc[`step_${stepId}_elapsed`] = z.string().nullable().optional();
    return acc;
  }, {});

  return z.object({ ...baseSchema, ...dynamicSchema, ...stepResultsSchema });
};

type FormValues = z.infer<ReturnType<typeof formSchema>>;

interface EditResultModalProps {
  isOpen: boolean;
  onClose: () => void;
  testRunId: number;
  testRunCaseId: number;
  resultId: number;
  caseName: string;
  projectId: number;
  steps?: StepsWithExpectedResult[];
}

// Notes on older results are stored as HTML or plain text rather than TipTap
// JSON; the shared converter turns any of those string shapes into a document.
// Objects are already documents and pass through as before.
const parseTipTapContent = (content: any) => {
  if (!content) return emptyEditorContent;
  if (typeof content === "string") return ensureTipTapJSON(content);
  return content;
};

// Evidence predates the JSON shape on some rows; anything unparseable is empty.
const parseEvidence = (evidence: any) => {
  if (!evidence) return {};
  if (typeof evidence === "string") {
    try {
      return JSON.parse(evidence);
    } catch {
      return {};
    }
  }
  return evidence;
};

export function EditResultModal({
  isOpen,
  onClose,
  testRunId,
  testRunCaseId,
  resultId,
  caseName,
  projectId,
  steps = [],
}: EditResultModalProps) {
  const tCommon: ReturnType<typeof useTranslationsType<"common">> =
    useTranslations("common");
  const { layout: stepLayout, isSideBySide } = useStepLayout();
  const locale = useLocale();
  const { data: session } = useSession();
  const queryClient = useQueryClient();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [, setSelectedStatusColor] = useState<string>("#3b82f6");
  const [editorKey] = useState<number>(0);
  const [uploadAttachmentsKey] = useState<number>(0);
  const [, setTrackedSeconds] = useState(0);
  const timeTrackerRef = useRef<TimeTrackerRef>(null);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [selectedLinks, setSelectedLinks] = useState<LinkAttachmentInput[]>([]);
  const [selectedAttachmentIndex, setSelectedAttachmentIndex] = useState<
    number | null
  >(null);
  const [selectedAttachments, setSelectedAttachments] = useState<Attachments[]>(
    []
  );
  const [pendingAttachmentChanges, setPendingAttachmentChanges] =
    useState<AttachmentChanges>({ edits: [], deletes: [] });
  const [templateFields, setTemplateFields] = useState<any[]>([]);
  const [isDeleting, setIsDeleting] = useState(false);
  const [selectedMainIssues, setSelectedMainIssues] = useState<number[]>([]);
  // Inline "a linked issue is required on failure" error by the Issues section.
  const [showIssueRequiredError, setShowIssueRequiredError] = useState(false);
  const [selectedStepIssues, setSelectedStepIssues] = useState<
    Record<number, number[]>
  >({});

  // Fetch permissions
  const {
    permissions: testRunResultPermissions,
    isLoading: isLoadingPermissions,
  } = useProjectPermissions(projectId, ApplicationArea.TestRunResults);
  const canDeleteResults = testRunResultPermissions?.canDelete ?? false;
  const canAddEditResults = testRunResultPermissions?.canAddEdit ?? false;

  // Fetch Restricted Fields permission (NEW)
  const { permissions: restrictedFieldsPermissions } = useProjectPermissions(
    projectId,
    ApplicationArea.TestRunResultRestrictedFields
  );
  const canEditRestricted = restrictedFieldsPermissions?.canAddEdit ?? false;
  const isSuperAdmin = session?.user?.access === "ADMIN";
  const canEditRestrictedPerm = canEditRestricted || isSuperAdmin;

  // Fetch the existing result data
  const { data: existingResult } = useClientQueries(
    schema
  ).testRunResults.useFindMany<{
    where: {
      testRunId: number;
      testRunCaseId: number;
    };
    include: {
      status: true;
      executedBy: true;
      resultFieldValues: true;
      stepResults: {
        include: {
          stepStatus: true;
          step: true;
          issues: true;
        };
      };
      attachments: { where: { isDeleted: false } };
      issues: true;
    };
  }>({
    where: {
      testRunId,
      testRunCaseId,
    },
    include: {
      status: true,
      executedBy: true,
      resultFieldValues: true,
      stepResults: {
        include: {
          stepStatus: true,
          step: true,
          issues: true,
        },
      },
      attachments: { where: { isDeleted: false } },
      issues: true,
    },
  });

  const existingAttachments = useMemo(
    () =>
      existingResult?.find((r) => r.id === Number(resultId))?.attachments ?? [],
    [existingResult, resultId]
  );

  // Load the iteration this result was recorded against (if any) so step
  // renders can substitute @parameter chips with the iteration's effective
  // values. Non-parameterized results have `iteration` = null and the
  // memoized `parameters` below stays `undefined` — chips fall back to
  // `@name` (unsubstituted) which matches the pre-iterations behavior.
  const { data: resultRow } = useClientQueries(
    schema
  ).testRunResults.useFindFirst(
    {
      where: { id: resultId, isDeleted: false },
      select: {
        id: true,
        iteration: {
          select: {
            id: true,
            valuesJson: true,
            testRunCase: {
              select: {
                dataSetSnapshot: {
                  select: { parametersJson: true },
                },
              },
            },
          },
        },
      },
    },
    { enabled: !!resultId }
  );

  /**
   * Build the iteration-aware `ParameterChipMeta[]` consumed by the
   * read-only step + expected-result TipTapEditor mounts so `@username`
   * chips render as `@username: alice@example.com` (or the redacted
   * fallback for sensitive params the viewer can't see). Mirrors the
   * shape `IterationAwareTestRunCaseDetails` produces — the chip
   * extension is the consumer either way.
   *
   * Sensitive-param gate: the audit boundary is the source of truth;
   * the client gate here is defense in depth and matches the
   * IterationAwareTestRunCaseDetails convention (`access === "ADMIN"`
   * sees plaintext; everyone else falls back to `@name`).
   */
  const stepParameters: ParameterChipMeta[] | undefined = useMemo(() => {
    const iteration = resultRow?.iteration;
    if (!iteration) return undefined;
    const valuesJson =
      (iteration.valuesJson as Record<string, unknown> | null | undefined) ??
      {};
    const parametersJson = iteration.testRunCase?.dataSetSnapshot
      ?.parametersJson as
      | Array<{
          id?: number;
          name: string;
          type: string;
          sensitive?: boolean;
        }>
      | null
      | undefined;
    if (!parametersJson || !Array.isArray(parametersJson)) return undefined;
    const viewerCanReadSensitive = isSuperAdmin;
    const VALID_PARAM_TYPES: ParameterChipMeta["type"][] = [
      "STRING",
      "INTEGER",
      "BOOLEAN",
      "SELECT",
    ];
    return parametersJson.map((p): ParameterChipMeta => {
      const raw = valuesJson[p.name];
      let val: string | null;
      if (raw === null || raw === undefined) {
        val = null;
      } else if (typeof raw === "string") {
        val = raw;
      } else {
        try {
          val = JSON.stringify(raw);
        } catch {
          val = String(raw);
        }
      }
      if (p.sensitive && !viewerCanReadSensitive) {
        val = null;
      }
      // The snapshot's parametersJson is a Prisma `Json` column, so the
      // `type` field arrives as a raw string. Narrow to the four valid
      // chip types; anything unexpected falls back to STRING so the
      // chip still renders (matches the editor extension's permissive
      // string handling).
      const narrowedType = (VALID_PARAM_TYPES as readonly string[]).includes(
        p.type
      )
        ? (p.type as ParameterChipMeta["type"])
        : "STRING";
      return {
        id: p.id ?? 0,
        name: p.name,
        type: narrowedType,
        defaultValue: val,
        sensitive: !!p.sensitive,
      };
    });
  }, [resultRow, isSuperAdmin]);

  // Find the repository case to get its template ID
  const { data: repositoryCase, isLoading: isLoadingCase } = useClientQueries(
    schema
  ).repositoryCases.useFindFirst({
    where: {
      testRunCases: {
        some: {
          id: testRunCaseId,
        },
      },
    },
    select: {
      id: true,
      name: true,
      templateId: true,
      currentVersion: true,
    },
  });

  // Fetch template result fields if we have a case with a template
  const { data: templateResultFields, isLoading: isLoadingTemplateFields } =
    useClientQueries(schema).templateResultAssignment.useFindMany({
      where: {
        templateId: repositoryCase?.templateId || 0,
      },
      include: {
        resultField: {
          include: {
            type: {
              select: {
                type: true,
              },
            },
            fieldOptions: {
              select: {
                fieldOption: {
                  select: {
                    id: true,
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
      orderBy: {
        order: "asc",
      },
    });

  // Update templateFields state when template result fields are loaded
  useEffect(() => {
    if (templateResultFields) {
      setTemplateFields(templateResultFields);
    }
  }, [templateResultFields]);

  // Fetch project data to get issueConfigId
  const { data: projectData, isLoading: isLoadingProject } = useClientQueries(
    schema
  ).projects.useFindFirst({
    where: { id: projectId },
    select: {
      projectIntegrations: {
        where: { isActive: true },
        include: { integration: true },
      },
    },
  });

  const form = useForm<FormValues>({
    resolver: standardSchemaResolver(
      formSchema(locale, tCommon, templateFields, steps)
    ),
    defaultValues: {
      statusId: "",
      notes: emptyEditorContent,
      elapsed: null,
      attachments: [],
      stepResults: steps.reduce((acc: Record<string, any>, step) => {
        acc[`step_${step.id.toString()}_statusId`] = "";
        acc[`step_${step.id.toString()}_notes`] = emptyEditorContent;
        acc[`step_${step.id.toString()}_evidence`] = {};
        acc[`step_${step.id.toString()}_elapsed`] = "";
        return acc;
      }, {}),
      resultFieldValues: templateFields.reduce(
        (acc: Record<string, any>, field) => {
          acc[field.resultField.id.toString()] =
            field.resultField.defaultValue ?? null;
          return acc;
        },
        {}
      ),
    },
  });

  const watchedStatusId = useWatch({
    control: form.control,
    name: "statusId",
  });
  const [animateBackground, setAnimateBackground] = useState(false);

  useEffect(() => {
    if (isOpen) setAnimateBackground(false);
  }, [isOpen]);

  // Update the form reset effect
  // Filled once per result and field set: results recorded by others while
  // this one is open refresh the list, and a refill would replace the edits.
  const filledForRef = useRef<{ resultId: unknown; fields: unknown } | null>(
    null
  );
  useEffect(() => {
    if (resultId && testRunId && testRunCaseId && existingResult) {
      const result = (existingResult as TestRunResult[]).find(
        (r: TestRunResult) => r.id === Number(resultId)
      );

      if (
        result &&
        !(
          filledForRef.current?.resultId === resultId &&
          filledForRef.current?.fields === templateFields
        )
      ) {
        filledForRef.current = { resultId, fields: templateFields };
        // Map step results to individual fields
        const initialStepIssues: Record<number, number[]> = {};
        const stepFields = result.stepResults?.reduce(
          (acc: Record<string, any>, step) => {
            acc[`step_${step.stepId}_statusId`] = step.statusId;
            acc[`step_${step.stepId}_notes`] = parseTipTapContent(step.notes);
            acc[`step_${step.stepId}_evidence`] = parseEvidence(step.evidence);
            acc[`step_${step.stepId}_elapsed`] = step.elapsed
              ? toHumanReadable(step.elapsed, { isSeconds: true, locale })
              : "";
            // Populate initial step issues
            if (step.issues) {
              initialStepIssues[step.stepId] = step.issues.map(
                (issue: Issue) => issue.id
              );
            }
            return acc;
          },
          {}
        );

        const parsedData = {
          statusId: result.statusId,
          notes: parseTipTapContent(result.notes),
          evidence: parseEvidence(result.evidence),
          elapsed: result.elapsed
            ? toHumanReadable(result.elapsed, { isSeconds: true, locale })
            : "",
          // Add dynamic field values
          ...result.resultFieldValues?.reduce(
            (
              acc: Record<string, any>,
              field: { fieldId: number; value: any }
            ) => {
              const fieldType = templateFields.find(
                (f) => f.resultField.id === field.fieldId
              )?.resultField.type?.type;

              if (fieldType === "Text Long") {
                try {
                  acc[field.fieldId] =
                    typeof field.value === "string"
                      ? JSON.parse(field.value)
                      : field.value || emptyEditorContent;
                } catch {
                  acc[field.fieldId] = emptyEditorContent;
                }
              } else {
                acc[field.fieldId] = field.value;
              }
              return acc;
            },
            {} as Record<string, any>
          ),
          // Add step fields
          ...stepFields,
        };

        // Set initial issue state
        setSelectedMainIssues(
          result.issues?.map((issue: Issue) => issue.id) || []
        );
        setSelectedStepIssues(initialStepIssues);

        form.reset(parsedData);
      }
    }
  }, [
    resultId,
    testRunId,
    testRunCaseId,
    existingResult,
    form,
    locale,
    tCommon,
    templateFields,
  ]);

  // Fetch available statuses
  const { data: statuses } = useClientQueries(schema).status.useFindMany({
    where: {
      isDeleted: false,
      isEnabled: true,
      scope: {
        some: {
          scope: {
            name: "Test Run",
          },
        },
      },
      projects: {
        some: {
          projectId: Number(projectId),
        },
      },
    },
    include: {
      color: {
        select: {
          value: true,
        },
      },
    },
    orderBy: {
      order: "asc",
    },
  });

  // Second useEffect for status color
  useEffect(() => {
    if (statuses && form.getValues("statusId")) {
      const selectedStatus = statuses.find(
        (status) => status.id === form.getValues("statusId")
      );
      if (selectedStatus?.color?.value) {
        setSelectedStatusColor(selectedStatus.color.value);
      }
    }
  }, [statuses, form]);

  // The result row itself is mutated only through the guarded endpoints
  // (`editTestRunResult` / `deleteTestRunResult`), which own the run-case
  // status sync — hence no `testRunResults.useUpdate()` here.
  const { mutateAsync: createAttachments } =
    useClientQueries(schema).attachments.useCreate();
  const { mutateAsync: updateAttachments } =
    useClientQueries(schema).attachments.useUpdate();
  const { mutateAsync: updateTestRunStepResults } =
    useClientQueries(schema).testRunStepResults.useUpdate();
  const { mutateAsync: createTestRunStepResults } =
    useClientQueries(schema).testRunStepResults.useCreate();

  const _handleStatusChange = (statusId: number) => {
    form.setValue("statusId", statusId);
    const status = statuses?.find((s) => s.id === statusId);
    if (status?.color?.value) {
      setSelectedStatusColor(status.color.value);
    }
  };

  // Linking an issue means the tester found a defect, so whatever the issue was
  // attached to flips to the project's first failure status. A step-level link
  // also flips the overall result, the same escalation a failing step status
  // already performs.
  const flipToFailureOnIssueLink = (
    previousIssueIds: number[],
    nextIssueIds: number[],
    stepStatusField?: string
  ) => {
    if (!hasNewlyLinkedIssue(previousIssueIds, nextIssueIds)) return;

    if (stepStatusField) {
      const stepFlipId = failureFlipStatusId(
        Number(form.getValues(stepStatusField)) || null,
        statuses
      );
      if (stepFlipId !== null) {
        form.setValue(stepStatusField, stepFlipId, {
          shouldValidate: true,
          shouldDirty: true,
        });
      }
    }

    const overallFlipId = failureFlipStatusId(
      Number(form.getValues("statusId")) || null,
      statuses
    );
    if (overallFlipId !== null) {
      form.setValue("statusId", overallFlipId, {
        shouldValidate: true,
        shouldDirty: true,
      });
      const flippedStatus = statuses?.find((s) => s.id === overallFlipId);
      if (flippedStatus?.color?.value) {
        setSelectedStatusColor(flippedStatus.color.value);
      }
      setAnimateBackground(true);
    }
  };

  const handleTimeUpdate = (seconds: number) => {
    setTrackedSeconds(seconds);
    if (seconds > 0) {
      const minutes = Math.floor(seconds / 60);
      const remainingSeconds = seconds % 60;
      let timeString = "";

      if (minutes > 0) {
        timeString += `${minutes} ${tCommon("time.minutes", { count: minutes })} `;
      }
      if (remainingSeconds > 0 || minutes === 0) {
        timeString += `${remainingSeconds} ${tCommon("time.seconds", { count: remainingSeconds })}`;
      }

      form.setValue("elapsed", timeString, {
        shouldValidate: true,
        shouldDirty: true,
      });
    } else {
      form.setValue("elapsed", "", {
        shouldValidate: true,
        shouldDirty: true,
      });
    }
  };

  const _handleFileSelect = (files: File[]) => {
    setSelectedFiles(files);
  };

  const handleAttachmentSelect = (
    attachments: Attachments[],
    index: number
  ) => {
    setSelectedAttachments(attachments);
    setSelectedAttachmentIndex(index);
  };

  const handleAttachmentClose = () => {
    setSelectedAttachmentIndex(null);
    setSelectedAttachments([]);
  };

  const uploadFiles = async (testRunResultId: number) => {
    if (!session?.user?.id) return [];

    const prependString = session.user.id;
    const sanitizedFolder = projectId?.toString() || "";

    const attachmentsPromises = selectedFiles.map(async (file) => {
      const fileUrl = await fetchSignedUrl(
        file,
        `/api/get-attachment-url/`,
        `${sanitizedFolder}/${prependString}`
      );

      const attachment = await createAttachments({
        data: {
          testRunResults: {
            connect: { id: testRunResultId },
          },
          url: fileUrl,
          name: file.name,
          note: "",
          mimeType: file.type,
          size: BigInt(file.size),
          createdBy: {
            connect: { id: session.user.id },
          },
        },
      });

      return {
        id: attachment?.id,
        url: fileUrl,
        name: file.name,
        note: "",
        mimeType: file.type,
        size: file.size,
        createdBy: session.user.name,
      };
    });

    // External-link attachments — no S3 upload, just persist the row.
    const linkPromises = selectedLinks.map(async (link) => {
      const attachment = await createAttachments({
        data: {
          testRunResults: {
            connect: { id: testRunResultId },
          },
          url: link.url,
          name: link.name,
          note: link.note ?? "",
          mimeType: link.mimeType,
          size: BigInt(link.size),
          createdBy: {
            connect: { id: session.user.id },
          },
        },
      });

      return {
        id: attachment?.id,
        url: link.url,
        name: link.name,
        note: link.note ?? "",
        mimeType: link.mimeType,
        size: link.size,
        createdBy: session.user.name,
      };
    });

    const attachments = await Promise.all([
      ...attachmentsPromises,
      ...linkPromises,
    ]);
    return attachments;
  };

  // Add this function to check if a status is a failure status
  const isFailureStatus = (statusId: number) => {
    return (
      statuses?.find((status) => status.id === statusId)?.isFailure === true
    );
  };

  const { beginOperation, endOperation } = useOperationId();

  const onSubmit = async (values: FormValues) => {
    if (!session?.user?.id || !repositoryCase?.currentVersion) return;

    const isValid = await form.trigger();
    if (!isValid) {
      return;
    }

    setIsSubmitting(true);

    try {
      // One operationId for the whole edit so the edit-result write and the
      // step-result writes group together (run name/project inherited by the
      // steps).
      beginOperation();
      // Parse elapsed time back to seconds
      let elapsedInSeconds: number | null = null;
      if (values.elapsed) {
        const durationInMilliseconds = parseDuration(values.elapsed as string);
        if (durationInMilliseconds !== null) {
          elapsedInSeconds = Math.round(durationInMilliseconds / 1000);
        }
      }

      // Encode custom field values the same way AddResultModal does, so both
      // paths store them identically. The guarded edit-result endpoint writes
      // them atomically with the result and enforces required fields.
      const resultFieldValues = templateFields
        .map((field) => {
          const fieldData = (values as any)[field.resultField.id.toString()];
          if (fieldData === undefined || fieldData === null) return null;
          return {
            fieldId: Number(field.resultField.id),
            value:
              typeof fieldData === "object"
                ? JSON.stringify(fieldData)
                : String(fieldData as string | number | boolean),
          };
        })
        .filter((fv): fv is { fieldId: number; value: string } => fv !== null);

      // Update the result through the guarded endpoint (edit window, required
      // fields, and flip justification are enforced server-side, atomically
      // with the result + field-value writes).
      const result = await editTestRunResult({
        resultId: Number(resultId),
        statusId: parseInt(values.statusId as any as string),
        notes: values.notes,
        elapsed: elapsedInSeconds,
        testRunCaseVersion: repositoryCase.currentVersion,
        issueIds: selectedMainIssues,
        stepIssueCount: Object.values(selectedStepIssues).flat().length,
        fieldValues: resultFieldValues,
      });

      if (!result) {
        throw new Error("Failed to update test run result");
      }

      const deletedAttachmentIds = new Set(pendingAttachmentChanges.deletes);
      await Promise.all([
        ...pendingAttachmentChanges.edits
          .filter((edit) => !deletedAttachmentIds.has(edit.id))
          .map((edit) =>
            updateAttachments({
              where: { id: edit.id },
              data: {
                ...(edit.name !== undefined && { name: edit.name }),
                ...(edit.note !== undefined && { note: edit.note }),
              },
            })
          ),
        ...pendingAttachmentChanges.deletes.map((id) =>
          updateAttachments({ where: { id }, data: { isDeleted: true } })
        ),
      ]);

      // Update step results
      if (steps.length > 0) {
        for (const step of steps) {
          const stepId = step.id.toString();
          const stepStatusId = (values as any)[`step_${stepId}_statusId`];
          const stepNotes = (values as any)[`step_${stepId}_notes`];
          const stepEvidence = (values as any)[`step_${stepId}_evidence`];
          const stepElapsed = (values as any)[`step_${stepId}_elapsed`];

          // Calculate elapsed time for step
          let stepElapsedInSeconds: number | null = null;
          if (stepElapsed) {
            const duration = parseDuration(stepElapsed);
            if (duration !== null) {
              stepElapsedInSeconds = Math.round(duration / 1000);
            }
          }

          // Find existing step result from the existingResult
          const existingStepResult = existingResult
            ?.find((r) => r.id === Number(resultId))
            ?.stepResults?.find((sr) => sr.stepId === step.id);

          if (existingStepResult) {
            // Update existing step result
            const updateStepData: any = {
              notes: stepNotes,
              evidence: stepEvidence,
              elapsed: stepElapsedInSeconds,
              issues: {
                set: (selectedStepIssues[step.id] || []).map((id) => ({ id })),
              },
            };
            if (stepStatusId && !isNaN(parseInt(stepStatusId))) {
              updateStepData.statusId = parseInt(stepStatusId);
            }

            await updateTestRunStepResults({
              where: { id: existingStepResult.id },
              data: updateStepData,
            });
          } else if (stepStatusId && !isNaN(parseInt(stepStatusId))) {
            // Create new step result only if a valid status ID is provided
            await createTestRunStepResults({
              data: {
                testRunResultId: result.id,
                stepId: step.id,
                statusId: parseInt(stepStatusId),
                notes: stepNotes || emptyEditorContent,
                evidence: stepEvidence || {},
                elapsed: stepElapsedInSeconds,
                issues: {
                  connect: (selectedStepIssues[step.id] || []).map((id) => ({
                    id,
                  })),
                },
              },
            });
          }
        }
      }

      // Field values were written atomically by the edit-result endpoint above.

      // Upload attachments if there are any (files OR external links)
      if (selectedFiles.length > 0 || selectedLinks.length > 0) {
        await uploadFiles(result.id);
      }

      // Refresh caches in the background. The edit goes through a raw fetch
      // (not a ZenStack mutation hook), so nothing auto-invalidates the query
      // keys the run view and result history read from. Fire-and-forget so
      // the modal closes at once.
      void invalidateAfterResultSubmit(queryClient);

      toast.success(tCommon("actions.resultUpdated"));
      onClose();
    } catch (error) {
      console.error("Error updating result:", error);
      if (isJustificationRequiredSubmitResultError(error)) {
        // Surface inline on Result Details (matches AddResultModal); the tester
        // adds the justification and saves again.
        form.setError("notes", {
          type: "manual",
          message: tCommon("errors.justificationRequiredDescription"),
        });
      } else if (isRequiredFieldsMissingSubmitResultError(error)) {
        toast.error(tCommon("errors.error"), {
          description: tCommon("errors.requiredFieldMissing"),
        });
      } else if (isEditWindowExpiredResultError(error)) {
        toast.error(tCommon("errors.error"), {
          description: tCommon("errors.editWindowExpired"),
        });
      } else if (isIssueRequiredOnFailureSubmitResultError(error)) {
        // Surface inline by the Issues section so the tester links one.
        setShowIssueRequiredError(true);
      } else if (isPermissionDeniedSubmitResultError(error)) {
        toast.error(tCommon("errors.accessDenied"), {
          description: tCommon("errors.resultSubmitPermissionDenied"),
        });
      } else {
        toast.error(tCommon("errors.error"), {
          description: tCommon("errors.somethingWentWrong"),
        });
      }
    } finally {
      setIsSubmitting(false);
      endOperation();
    }
  };

  const handleDelete = async () => {
    if (!resultId) return;

    setIsDeleting(true);
    try {
      // Soft-delete through the guarded endpoint: it re-derives the run-case
      // status from the results that survive, so the run stops reporting the
      // outcome of a result that is no longer in the history. A direct
      // `isDeleted: true` model write skips that.
      await deleteTestRunResult(Number(resultId));

      // Refresh caches in the background. Like the edit path, this is a raw
      // fetch rather than a ZenStack mutation hook, so nothing auto-
      // invalidates the query keys the run view and result history read from.
      void invalidateAfterResultSubmit(queryClient);

      toast.success(tCommon("actions.resultDeleted"));
      onClose();
    } catch (error) {
      console.error("Error deleting result:", error);
      if (isPermissionDeniedSubmitResultError(error)) {
        toast.error(tCommon("errors.accessDenied"), {
          description: tCommon("errors.resultSubmitPermissionDenied"),
        });
      } else {
        toast.error(tCommon("errors.error"), {
          description: tCommon("errors.somethingWentWrong"),
        });
      }
    } finally {
      setIsDeleting(false);
    }
  };

  // Add effect to handle keyboard event propagation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isOpen) {
        e.stopPropagation();
      }
    };

    if (isOpen) {
      document.addEventListener("keydown", handleKeyDown, true);
    }

    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [isOpen]);

  if (
    !session ||
    !statuses ||
    isLoadingProject ||
    isLoadingCase ||
    isLoadingTemplateFields
  ) {
    return null;
  }

  // Ensure we have a valid statusId
  const _currentStatusId =
    form.getValues("statusId") || (statuses.length > 0 ? statuses[0].id : 0);
  if (!form.getValues("statusId") && statuses.length > 0) {
    form.setValue("statusId", statuses[0].id);
  }

  // Update the form field rendering
  const renderStepFields = (step: StepsWithExpectedResult) => {
    const stepId = step.id;

    return (
      <div key={stepId} className="space-y-4 rounded-md border p-4">
        <FormField
          control={form.control}
          name={`step_${stepId}_statusId`}
          render={({ field }) => (
            <FormItem>
              <FormLabel className="flex items-center">
                {tCommon("actions.status")}
                <HelpPopover helpKey="testResult.stepStatus" />
              </FormLabel>
              <FormControl>
                <Select
                  onValueChange={(val: string) => field.onChange(Number(val))}
                  value={field.value?.toString() || ""}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue
                      placeholder={tCommon("placeholders.selectStatus")}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {statuses?.map((status) => (
                      <SelectItem key={status.id} value={status.id.toString()}>
                        <div className="flex items-center">
                          <div
                            className="me-2 h-3 w-3 rounded-full"
                            style={{
                              backgroundColor: status.color?.value || "#B1B2B3",
                            }}
                          />
                          <span>{status.name}</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name={`step_${stepId}_elapsed`}
          render={({ field }) => (
            <FormItem>
              <FormLabel className="flex items-center">
                {tCommon("fields.elapsed")}
                <HelpPopover helpKey="testResult.stepElapsedTime" />
              </FormLabel>
              <FormControl>
                <Input
                  {...field}
                  value={(field.value as string) || ""}
                  placeholder={tCommon("placeholders.duration")}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name={`step_${stepId}_notes`}
          render={({ field }) => (
            <FormItem>
              <FormLabel className="flex items-center">
                {tCommon("fields.notes")}
                <HelpPopover helpKey="testResult.stepNotes" />
              </FormLabel>
              <FormControl>
                <div className="w-full rounded-lg border">
                  <TipTapEditor
                    key={editorKey}
                    content={parseTipTapContent(field.value)}
                    onUpdate={(content: any) => field.onChange(content)}
                    placeholder={tCommon("actions.resultDetailsPlaceholder")}
                    projectId={`step_${stepId}_notes`}
                  />
                </div>
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {/* --- Step Issues --- */}
        {projectData?.projectIntegrations?.[0] && (
          <FormItem>
            <FormLabel className="flex items-center gap-1">
              <Bug className="h-4 w-4" />
              {tCommon("fields.issues")}
              <HelpPopover helpKey="testResult.stepIssues" />
            </FormLabel>
            <FormControl>
              <UnifiedIssueManager
                projectId={Number(projectId)}
                linkedIssueIds={selectedStepIssues[stepId] || []}
                setLinkedIssueIds={(ids) => {
                  flipToFailureOnIssueLink(
                    selectedStepIssues[stepId] || [],
                    ids,
                    `step_${stepId}_statusId`
                  );
                  setSelectedStepIssues((prev) => ({ ...prev, [stepId]: ids }));
                }}
                entityType="testRunResult"
              />
            </FormControl>
          </FormItem>
        )}
      </div>
    );
  };

  // Render the dynamic fields based on their type
  const renderDynamicField = (field: any) => {
    const fieldId = field.resultField.id.toString();
    const fieldType = field.resultField.type?.type;
    const displayName = field.resultField.displayName;
    const hint = field.resultField.hint;
    const isRequired = field.resultField.isRequired;
    const isRestricted = field.resultField.isRestricted;
    const isDisabled = isRestricted && !canEditRestrictedPerm;

    const fieldOptions =
      field.resultField.fieldOptions?.map(
        (option: any) => option.fieldOption
      ) || [];

    // Add a default case to return something even if field type is unrecognized
    let fieldComponent;

    switch (fieldType) {
      case "Text String":
      case "Text":
        fieldComponent = (
          <FormField
            key={fieldId}
            control={form.control}
            name={fieldId}
            render={({ field: formField }) => (
              <FormItem>
                <FormLabel className="flex items-center gap-1">
                  {displayName}
                  {isRequired && (
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                  )}
                  {isRestricted && (
                    <span
                      title={tCommon("aria.restrictedField")}
                      className="ms-1"
                    >
                      <LockIcon className="h-4 w-4 shrink-0 text-muted-foreground/50" />
                    </span>
                  )}
                </FormLabel>
                {hint && (
                  <p className="text-sm text-muted-foreground">{hint}</p>
                )}
                <FormControl>
                  <Input
                    {...formField}
                    value={(formField.value as string) ?? ""}
                    disabled={isDisabled}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        );
        break;
      case "Number":
        fieldComponent = (
          <FormField
            key={fieldId}
            control={form.control}
            name={fieldId}
            render={({ field: formField }) => (
              <FormItem>
                <FormLabel className="flex items-center gap-1">
                  {displayName}
                  {isRequired && (
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                  )}
                  {isRestricted && (
                    <span
                      title={tCommon("aria.restrictedField")}
                      className="ms-1"
                    >
                      <LockIcon className="h-4 w-4 shrink-0 text-muted-foreground/50" />
                    </span>
                  )}
                </FormLabel>
                {hint && (
                  <p className="text-sm text-muted-foreground">{hint}</p>
                )}
                <FormControl>
                  <Input
                    {...formField}
                    type="number"
                    value={(formField.value as number | null) ?? ""}
                    onChange={(e) => {
                      const val = e.target.value
                        ? Number(e.target.value)
                        : null;
                      formField.onChange(val);
                    }}
                    disabled={isDisabled}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        );
        break;
      case "Dropdown":
        fieldComponent = (
          <FormField
            key={fieldId}
            control={form.control}
            name={fieldId}
            render={({ field: _formField }) => (
              <FormItem>
                <FormLabel className="flex items-center gap-1">
                  {displayName}
                  {isRequired && (
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                  )}
                  {isRestricted && (
                    <span
                      title={tCommon("aria.restrictedField")}
                      className="ms-1"
                    >
                      <LockIcon className="h-4 w-4 shrink-0 text-muted-foreground/50" />
                    </span>
                  )}
                </FormLabel>
                {hint && (
                  <p className="text-sm text-muted-foreground">{hint}</p>
                )}
                <FormControl>
                  <Select
                    onValueChange={(val: string) =>
                      field.onChange(val ? Number(val) : undefined)
                    }
                    value={(field.value as any)?.toString() || ""}
                    disabled={isDisabled}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder={`Select ${displayName}`} />
                    </SelectTrigger>
                    <SelectContent>
                      {fieldOptions.map((option: any) => (
                        <SelectItem key={option.id} value={option.name}>
                          {option.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        );
        break;
      case "Text Long":
        {
          // Get initialHeight
          const initialHeight = field.resultField.initialHeight;
          const editorClassName = "border rounded-md w-full";

          fieldComponent = (
            <FormField
              key={fieldId}
              control={form.control}
              name={fieldId}
              render={({ field: formField }) => {
                // Parse the content if it's a string, otherwise use it as is
                const content = parseTipTapContent(formField.value);

                return (
                  <FormItem>
                    <FormLabel className="flex items-center gap-1">
                      {displayName}
                      {isRequired && (
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                      )}
                      {isRestricted && (
                        <span
                          title={tCommon("aria.restrictedField")}
                          className="ms-1"
                        >
                          <LockIcon className="h-4 w-4 shrink-0 text-muted-foreground/50" />
                        </span>
                      )}
                    </FormLabel>
                    {hint && (
                      <p className="text-sm text-muted-foreground">{hint}</p>
                    )}
                    <FormControl>
                      <TipTapEditor
                        content={content}
                        onUpdate={(content) => formField.onChange(content)}
                        projectId={projectId.toString()}
                        className={editorClassName}
                        style={editorMinHeightStyle(initialHeight)}
                        placeholder={`Enter ${displayName.toLowerCase()} here...`}
                        readOnly={isDisabled}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                );
              }}
            />
          );
        }
        break;
      default:
        // Default to text input if type is unknown
        console.warn(`Unknown field type: ${fieldType}`);
        fieldComponent = (
          <FormField
            key={fieldId}
            control={form.control}
            name={fieldId}
            render={({ field: formField }) => (
              <FormItem>
                <FormLabel className="flex items-center gap-1">
                  {`${displayName} (${fieldType})`}
                  {isRequired && (
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                  )}
                  {isRestricted && (
                    <span
                      title={tCommon("aria.restrictedField")}
                      className="ms-1"
                    >
                      <LockIcon className="h-4 w-4 shrink-0 text-muted-foreground/50" />
                    </span>
                  )}
                </FormLabel>
                {hint && (
                  <p className="text-sm text-muted-foreground">{hint}</p>
                )}
                <FormControl>
                  <Input
                    {...formField}
                    value={(formField.value as string) ?? ""}
                    disabled={isDisabled}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        );
    }

    return fieldComponent;
  };

  // Add a function to get the current status color with opacity
  const getSelectedStatusColorWithOpacity = (statusId: number | undefined) => {
    if (!statusId) return undefined;
    const status = statuses?.find((s) => s.id === statusId);
    if (!status?.color?.value) return undefined;

    // Convert hex to rgba with 0.2 opacity
    const hex = status.color.value.replace("#", "");
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, 0.2)`;
  };

  // Update the step status change handler
  const _handleStepStatusChange = (stepId: number, statusId: number) => {
    const stepResults = form.getValues("stepResults") || [];
    const stepIndex = (stepResults as any[]).findIndex(
      (s: StepResult) => s.stepId === stepId
    );

    if (stepIndex !== -1) {
      const updatedStepResults = [...(stepResults as any[])];
      updatedStepResults[stepIndex] = {
        ...updatedStepResults[stepIndex],
        statusId: statusId,
      };
      form.setValue("stepResults", updatedStepResults);
    } else {
      form.setValue("stepResults", [
        ...(stepResults as any[]),
        {
          id: 0,
          stepId: stepId,
          statusId: statusId,
          notes: null,
          evidence: null,
          elapsed: null,
        },
      ]);
    }

    // If this step is marked with a failure status, update the main status
    if (isFailureStatus(statusId)) {
      form.setValue("statusId", statusId);
      setAnimateBackground(true);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent
        className={`max-w-4xl ${animateBackground ? "transition-[background-image] duration-2000" : ""}`}
        style={{
          backgroundImage: watchedStatusId
            ? `linear-gradient(${getSelectedStatusColorWithOpacity(watchedStatusId as number)}, ${getSelectedStatusColorWithOpacity(watchedStatusId as number)})`
            : undefined,
          backgroundColor: "hsl(var(--background))",
        }}
      >
        <DialogHeader>
          <DialogTitle>{tCommon("actions.editResult")}</DialogTitle>
          <DialogDescription>
            <div className="flex items-center text-sm text-muted-foreground">
              <div className="flex items-center">
                <ListChecks className="me-1 h-4 w-4 shrink-0" />
                {caseName}
              </div>
            </div>
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void form.handleSubmit(onSubmit)(e);
            }}
            className="space-y-2"
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <FormField
                control={form.control}
                name="statusId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center">
                      {tCommon("actions.status")}
                      <sup>
                        <Asterisk className="h-3 w-3 text-destructive" />
                      </sup>
                      <HelpPopover helpKey="testResult.status" />
                    </FormLabel>
                    <FormControl>
                      <Select
                        key={`select-${field.value}`}
                        onValueChange={(val: string) => {
                          field.onChange(Number(val));
                          setAnimateBackground(true);
                        }}
                        value={(field.value as number).toString()}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue
                            placeholder={tCommon("placeholders.selectStatus")}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {statuses?.map((status) => (
                            <SelectItem
                              key={status.id}
                              value={status.id.toString()}
                            >
                              <div className="flex items-center">
                                <div
                                  className="me-2 h-3 w-3 rounded-full"
                                  style={{
                                    backgroundColor:
                                      status.color?.value || "#B1B2B3",
                                  }}
                                />
                                <span>{status.name}</span>
                              </div>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="elapsed"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center">
                      {tCommon("fields.elapsed")}
                      <HelpPopover helpKey="testResult.elapsedTime" />
                    </FormLabel>
                    <div className="flex items-end space-x-2">
                      <div className="time-tracker">
                        <TimeTracker
                          ref={timeTrackerRef}
                          onTimeUpdate={handleTimeUpdate}
                        />
                      </div>
                      <FormControl>
                        <Input
                          {...field}
                          value={(field.value as string) || ""}
                          placeholder={tCommon("placeholders.duration")}
                        />
                      </FormControl>
                    </div>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="notes"
              render={({ field }) => (
                <FormItem>
                  <FormLabel className="flex items-center">
                    {tCommon("actions.resultDetails")}
                    <HelpPopover helpKey="testResult.resultData" />
                  </FormLabel>
                  <FormControl>
                    <div className="w-full rounded-lg border">
                      <TipTapEditor
                        key={editorKey}
                        content={field.value as any}
                        onUpdate={(content) => {
                          field.onChange(content);
                          // Clear the justification error as the tester types.
                          if (form.formState.errors.notes) {
                            form.clearErrors("notes");
                          }
                        }}
                        placeholder={tCommon(
                          "actions.resultDetailsPlaceholder"
                        )}
                        projectId={projectId.toString()}
                      />
                    </div>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Dynamic template fields */}
            {templateFields.length > 0 && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {templateFields.map((field) => renderDynamicField(field))}
                </div>
              </div>
            )}

            {/* Step results */}
            {steps.length > 0 && (
              <div
                className={cn("space-y-4", stepLayoutClasses.container)}
                data-step-layout={stepLayout}
              >
                <div className="flex items-center justify-between font-bold">
                  {tCommon("fields.steps")}
                  <StepLayoutToggle />
                </div>
                <ol className="space-y-4">
                  {steps.map((step, index) => {
                    const _stepId = step.id.toString();
                    let stepContent;
                    try {
                      stepContent =
                        typeof step.step === "string"
                          ? JSON.parse(step.step)
                          : step.step;
                    } catch {
                      // console.warn("Error parsing step content:", error);
                      stepContent = emptyEditorContent;
                    }

                    let expectedResultContent;
                    try {
                      if (typeof step.expectedResult === "string") {
                        expectedResultContent = JSON.parse(step.expectedResult);
                      } else if (
                        typeof step.expectedResult === "object" &&
                        step.expectedResult !== null
                      ) {
                        // Already a TipTap doc — pass through
                        expectedResultContent = step.expectedResult;
                      } else {
                        // null / undefined / scalar — render empty editor
                        expectedResultContent = emptyEditorContent;
                      }
                    } catch (error) {
                      console.warn(
                        "Error parsing expected result content:",
                        error
                      );
                      expectedResultContent = emptyEditorContent;
                    }

                    return (
                      <li key={step.id} className="space-y-2">
                        <div className={stepLayoutClasses.pair(isSideBySide)}>
                          <div
                            className={cn(
                              "flex w-full min-w-0 gap-2 rounded-lg bg-primary-foreground p-2 ring-2 ring-primary/50",
                              stepLayoutClasses.stepBlock(isSideBySide)
                            )}
                          >
                            <div className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-primary bg-primary p-2 font-bold text-primary-foreground">
                              {index + 1}
                            </div>
                            <div className="flex-1">
                              <ReadOnlyRichText
                                content={stepContent}
                                className="prose-sm"
                                parameters={stepParameters}
                              />
                            </div>
                          </div>
                          <div
                            className={cn(
                              "flex w-full min-w-0 gap-1 rounded-lg bg-primary-foreground p-2 ring-2 ring-primary/50",
                              stepLayoutClasses.expectedBlock(isSideBySide)
                            )}
                            data-testid={`expected-result-${index}`}
                          >
                            <SearchCheck className="mt-1 h-7 w-7 shrink-0 text-primary" />
                            <div className="flex-1">
                              <ReadOnlyRichText
                                content={expectedResultContent}
                                className="prose-sm"
                                parameters={stepParameters}
                              />
                            </div>
                          </div>
                        </div>
                        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                          {renderStepFields(step)}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}

            <div className="space-y-2">
              <FormLabel className="flex items-center">
                {tCommon("fields.attachments")}
                <HelpPopover helpKey="testResult.evidence" />
              </FormLabel>
              <UploadAttachments
                key={uploadAttachmentsKey}
                onFileSelect={setSelectedFiles}
                allowLinks
                onLinksChange={setSelectedLinks}
              />
              {existingAttachments.length > 0 && (
                <div data-testid="edit-result-attachments">
                  <AttachmentsDisplay
                    attachments={existingAttachments}
                    onSelect={handleAttachmentSelect}
                    preventEditing={!canAddEditResults}
                    deferredMode
                    onPendingChanges={setPendingAttachmentChanges}
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-between">
              {!isLoadingPermissions && canDeleteResults && (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      variant="destructive"
                      type="button"
                      disabled={isDeleting || isLoadingPermissions}
                      className="flex items-center gap-2"
                      data-testid="delete-result-button"
                    >
                      <Trash className="h-4 w-4" />
                      {tCommon("actions.delete")}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        {tCommon("actions.deleteResult")}
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        {tCommon("actions.deleteResultConfirmation")}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{tCommon("cancel")}</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={handleDelete}
                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                        data-testid="confirm-delete-result-button"
                      >
                        {isDeleting ? (
                          <>{tCommon("actions.deleting")}</>
                        ) : (
                          <>{tCommon("actions.delete")}</>
                        )}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
              {!(!isLoadingPermissions && canDeleteResults) && <div></div>}
              <div className="flex space-x-2">
                <Button variant="outline" type="button" onClick={onClose}>
                  {tCommon("cancel")}
                </Button>
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? (
                    <>{tCommon("actions.submitting")}</>
                  ) : (
                    <>{tCommon("actions.save")}</>
                  )}
                </Button>
              </div>
            </div>

            {/* --- Manage Issues --- */}
            {projectData?.projectIntegrations?.[0] && (
              <FormItem>
                <FormLabel className="flex items-center gap-1">
                  <Bug className="h-4 w-4" />
                  {tCommon("fields.issues")}
                  <HelpPopover helpKey="testResult.issues" />
                </FormLabel>
                <FormControl>
                  <UnifiedIssueManager
                    projectId={Number(projectId)}
                    linkedIssueIds={selectedMainIssues}
                    setLinkedIssueIds={(ids) => {
                      flipToFailureOnIssueLink(selectedMainIssues, ids);
                      setSelectedMainIssues(ids);
                      if (ids.length > 0) setShowIssueRequiredError(false);
                    }}
                    entityType="testRunResult"
                  />
                </FormControl>
                {showIssueRequiredError && (
                  <p className="text-sm font-medium text-destructive">
                    {tCommon("errors.issueRequiredOnFailureDescription")}
                  </p>
                )}
              </FormItem>
            )}
          </form>
        </Form>

        {selectedAttachmentIndex !== null && (
          <AttachmentsCarousel
            attachments={selectedAttachments}
            initialIndex={selectedAttachmentIndex}
            onClose={handleAttachmentClose}
            canEdit={false}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
