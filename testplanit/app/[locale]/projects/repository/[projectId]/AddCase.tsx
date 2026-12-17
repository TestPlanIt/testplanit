import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { WorkflowStateDisplay } from "@/components/WorkflowStateDisplay";
import { UnifiedIssueManager } from "@/components/issues/UnifiedIssueManager";
import { ManageTags } from "@/components/ManageTags";
import { ConfigureParametersButton } from "@/components/parameters/ConfigureParametersButton";
import {
  InlineDatasetEditor,
  type InlineDatasetRow,
  type InlineParameter,
} from "@/components/parameters/InlineDatasetEditor";
import {
  inlineParameterChips,
  lacksAllowedValues,
  pickInlinePayload,
  templateHasStepsField,
} from "~/lib/services/inlineParamsGate";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { HelpPopover } from "@/components/ui/help-popover";
import { Input } from "@/components/ui/input";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import UploadAttachments, {
  type LinkAttachmentInput,
} from "@/components/UploadAttachments";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { ApplicationArea } from "~/zenstack/models";
import { useQueryClient } from "@tanstack/react-query";
import { Asterisk, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import { toast } from "sonner";
import parseDuration from "parse-duration";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod/v4";
import { emptyEditorContent, MAX_DURATION } from "~/app/constants";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { resolveDefaultTemplate } from "~/lib/defaultTemplate";
import { DefaultTemplateBadge } from "@/components/DefaultTemplateBadge";
import { CaseDraftStatus } from "@/components/caseDrafts/CaseDraftStatus";
import { RestoreCaseDraftDialog } from "@/components/caseDrafts/RestoreCaseDraftDialog";
import { SaveDraftDialog } from "@/components/caseDrafts/SaveDraftDialog";
import {
  ConfirmTemplateSwitchDialog,
  type PendingTemplateSwitch,
} from "@/components/cases/ConfirmTemplateSwitchDialog";
import {
  useSavedCaseDrafts,
  type SavedCaseDraft,
} from "~/hooks/useSavedCaseDrafts";
import { useCaseDraft } from "~/hooks/useCaseDraft";
import {
  buildCaseDraftPayload,
  caseDraftDigest,
  isCaseDraftPayload,
  reviveCaseDraftValues,
  type CaseDraftExtras,
} from "~/lib/services/caseDraft";
import {
  carriedFieldSources,
  caseFieldValueChanged,
  fieldsDroppedBySwitch,
  templateFieldDefaults,
} from "~/lib/services/caseTemplateSwitch";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { importGeneratedTestCases } from "~/app/actions/importGeneratedTestCases";
import { IconName } from "~/types/globals";
import { fetchSignedUrl } from "~/utils/fetchSignedUrl";
import { randomUuid } from "~/utils/randomUuid";
import type { ParameterChipMeta } from "~/lib/tiptap/parameterMentionExtension";
import RenderField from "./RenderField";
import { apiFetch } from "~/lib/basePath";

const mapFieldToZodType = (field: any, t: (key: any) => string) => {
  const isRequired = field.caseField.isRequired;

  const _addMinMax = (schema: z.ZodNumber) => {
    if (field.caseField.minValue !== undefined) {
      schema = schema.min(field.caseField.minValue);
    }
    if (field.caseField.maxValue !== undefined) {
      schema = schema.max(field.caseField.maxValue);
    }
    return schema;
  };

  switch (field.caseField.type.type) {
    case "Checkbox":
      return isRequired
        ? z.boolean().prefault(field.caseField.isChecked)
        : z.boolean().prefault(field.caseField.isChecked).optional();
    case "Date":
      // Validated by hand in onSubmit (required dates). `.optional()` is
      // load-bearing: zod 4.4+ rejects a missing key on a bare z.any().
      return z.any().optional();
    case "Multi-Select":
      return isRequired ? z.number().array() : z.number().array().optional();
    case "Dropdown":
      return isRequired ? z.number() : z.number().optional();
    case "Integer":
      let integerBaseSchema = z.union([
        z.number().int(),
        z
          .string()
          .transform((val) => (val === "" ? undefined : parseInt(val, 10))),
      ]);

      // Apply min/max constraints using refine
      if (
        field.caseField.minValue !== undefined &&
        field.caseField.minValue !== null
      ) {
        const minValue = field.caseField.minValue;
        integerBaseSchema = integerBaseSchema.refine(
          (val) =>
            val === undefined || (typeof val === "number" && val >= minValue),
          { message: `Value must be at least ${minValue}` }
        ) as any;
      }
      if (
        field.caseField.maxValue !== undefined &&
        field.caseField.maxValue !== null
      ) {
        const maxValue = field.caseField.maxValue;
        integerBaseSchema = integerBaseSchema.refine(
          (val) =>
            val === undefined || (typeof val === "number" && val <= maxValue),
          { message: `Value must be at most ${maxValue}` }
        ) as any;
      }

      return isRequired ? integerBaseSchema : integerBaseSchema.optional();

    case "Number":
      let numberBaseSchema = z.union([
        z.number(),
        z
          .string()
          .transform((val) => (val === "" ? undefined : parseFloat(val))),
      ]);

      // Apply min/max constraints using refine
      if (
        field.caseField.minValue !== undefined &&
        field.caseField.minValue !== null
      ) {
        const minValue = field.caseField.minValue;
        numberBaseSchema = numberBaseSchema.refine(
          (val) =>
            val === undefined || (typeof val === "number" && val >= minValue),
          { message: `Value must be at least ${minValue}` }
        ) as any;
      }
      if (
        field.caseField.maxValue !== undefined &&
        field.caseField.maxValue !== null
      ) {
        const maxValue = field.caseField.maxValue;
        numberBaseSchema = numberBaseSchema.refine(
          (val) =>
            val === undefined || (typeof val === "number" && val <= maxValue),
          { message: `Value must be at most ${maxValue}` }
        ) as any;
      }

      return isRequired ? numberBaseSchema : numberBaseSchema.optional();
    case "Link":
      return isRequired
        ? z.url()
        : z.union([z.url(), z.literal("")]).optional();
    case "Text String":
      return isRequired ? z.string() : z.string().optional();
    case "Text Long":
      return isRequired
        ? z.string().refine(
            (val) => {
              try {
                const parsed = JSON.parse(val);
                return !isTiptapEmpty(parsed);
              } catch {
                return false;
              }
            },
            {
              error: t("common.errors.fieldRequired"),
            }
          )
        : z.string().optional();
    case "Steps":
      const stepObjectSchema = z.object({
        id: z.string().optional(),
        step: z.looseObject({}).optional(),
        expectedResult: z.looseObject({}).optional(),
        isShared: z.boolean().optional(),
        sharedStepGroupId: z.number().optional(),
        sharedStepGroupName: z.string().optional(),
      });
      return isRequired
        ? z.array(stepObjectSchema).min(1)
        : z.array(stepObjectSchema).optional();
    default:
      return z.string().optional();
  }
};

export const createFormSchema = (fields: any[], t: (key: any) => string) => {
  const baseSchema = {
    name: z.string().min(2, {
      error: t("common.errors.caseNameRequired"),
    }),
    templateId: z.number({
      error: (issue) =>
        issue.input === undefined
          ? t("common.errors.caseTemplateRequired")
          : undefined,
    }),
    workflowId: z.number({
      error: (issue) =>
        issue.input === undefined
          ? t("common.errors.caseStateRequired")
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
  };

  // Every field needs a schema entry: the resolver strips keys the schema
  // doesn't list, which is how Date values used to vanish before saving.
  const dynamicSchema = fields.reduce(
    (schema, field) => {
      schema[field.caseField.id.toString()] = mapFieldToZodType(field, t);
      return schema;
    },
    {} as Record<string, z.ZodType>
  );

  return z.object({
    ...baseSchema,
    ...dynamicSchema,
  });
};

interface AddCaseProps {
  folderId: number;
  open: boolean;
  onClose: () => void;
  /** A saved single-case draft to reopen; the form starts from its values. */
  savedDraft?: SavedCaseDraft | null;
}

interface FormValues {
  name: string;
  templateId: number;
  workflowId: number;
  estimate?: string;
  automated: boolean;
  [key: string]: any;
}

export function AddCase({
  folderId,
  open,
  onClose,
  savedDraft = null,
}: AddCaseProps) {
  const t = useTranslations();
  const locale = useLocale();
  const { data: session } = useSession();
  const { projectId } = useParams();
  const numericProjectId = Number(projectId);
  const queryClient = useQueryClient();

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState<boolean>(false);
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const [isTemplateReady, setIsTemplateReady] = useState(false);
  const panelRef = useRef<React.ComponentRef<typeof ResizablePanel>>(null);

  const [formSchema, setFormSchema] = useState(() => createFormSchema([], t));
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | null>(
    null
  );
  const [selectedTags, setSelectedTags] = useState<number[]>([]);
  const [linkedIssueIds, setLinkedIssueIds] = useState<number[]>([]);
  // Inline parameters + dataset rows authored in AddCase (PARAM-AddCase).
  // The collapsible section that houses these only renders when the selected
  // template has a Steps field — without steps, parameter `@chip` references
  // have no home, so the section would be empty UX friction.
  const [inlineParameters, setInlineParameters] = useState<InlineParameter[]>(
    []
  );
  const [inlineDatasetRows, setInlineDatasetRows] = useState<
    InlineDatasetRow[]
  >([]);
  const [inlineParamsSheetOpen, setInlineParamsSheetOpen] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [selectedLinks, setSelectedLinks] = useState<LinkAttachmentInput[]>([]);

  // Draft auto-save. `draftBaseline` is the digest of whatever the form was
  // last reset to; anything that differs from it is unsaved work. Every reset
  // below updates it in lockstep, which is why the baseline is state rather
  // than something derived from react-hook-form's own `isDirty` — the resets
  // here fire from effects that re-run on template switches and refetches.
  const [draftBaseline, setDraftBaseline] = useState<string | null>(null);
  // Restored values wait here when the restore also switches template: the
  // template effect resets the form to that template's defaults, so the
  // restore has to be applied on the far side of that reset.
  const pendingRestoreValuesRef = useRef<FormValues | null>(null);
  // What a template switch carries over, applied by the template effect over
  // the new template's defaults for the same reason as the restore above.
  const carriedValuesRef = useRef<Partial<FormValues> | null>(null);
  const [pendingTemplateSwitch, setPendingTemplateSwitch] =
    useState<PendingTemplateSwitch | null>(null);
  /** Bumped on a draft restore to remount the field renderers — see its use
   * on the case-field key below. */
  const [draftRestoreNonce, setDraftRestoreNonce] = useState(0);

  const { data: sharedStepGroupsData, isLoading: isLoadingSharedStepGroups } =
    useClientQueries(schema).sharedStepGroup.useFindMany(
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
      { enabled: !!projectId && open }
    );

  const { data: folder } = useClientQueries(
    schema
  ).repositoryFolders.useFindFirst(
    {
      where: {
        id: folderId,
        isDeleted: false,
      },
      include: {
        repository: true,
        project: true,
      },
    },
    {
      enabled: !!folderId,
    }
  );

  const { data: maxOrder } = useClientQueries(
    schema
  ).repositoryCases.useFindFirst(
    {
      where: {
        folderId: folderId,
      },
      orderBy: {
        order: "desc",
      },
      select: {
        order: true,
      },
    },
    {
      enabled: !!folderId,
    }
  );

  const { data: templates } = useClientQueries(schema).templates.useFindMany(
    {
      where: {
        isDeleted: false,
        isEnabled: true,
        projects: {
          some: {
            projectId: Number(projectId),
          },
        },
      },
      include: {
        caseFields: {
          where: { caseField: { isEnabled: true, isDeleted: false } },
          include: {
            caseField: {
              include: {
                fieldOptions: {
                  where: { fieldOption: { isEnabled: true, isDeleted: false } },
                  include: {
                    fieldOption: { include: { icon: true, iconColor: true } },
                  },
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
    },
    {
      enabled: !!folderId,
    }
  );

  const { data: workflows } = useClientQueries(schema).workflows.useFindMany({
    where: {
      isDeleted: false,
      isEnabled: true,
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
    orderBy: { order: "asc" },
  });

  const defaultWorkflowId = workflows?.find(
    (workflow) => workflow.isDefault
  )?.id;

  const { template: defaultTemplate, source: defaultTemplateSource } =
    resolveDefaultTemplate(templates, folder?.project?.defaultTemplateId);
  const defaultTemplateId = defaultTemplate?.id;

  const templateOptions =
    templates?.map((template) => ({
      value: template.id.toString(),
      label: template.templateName,
    })) || [];

  // `null` for system admins: they bypass the review gate and may create a
  // case directly at any state, so nothing is disabled and the
  // gated-states hint stays hidden. Mirrors the server-side
  // `resolveCreateStateRemap` admin short-circuit.
  const firstGatedOrder =
    session?.user?.access === "ADMIN"
      ? null
      : (workflows ?? [])
          .filter((w) => w.requiresReview === true)
          .reduce<number | null>(
            (acc, w) => (acc === null || w.order < acc ? w.order : acc),
            null
          );
  const workflowOptions =
    workflows?.map((workflow) => ({
      value: workflow.id.toString(),
      disabledForCreate:
        firstGatedOrder !== null && workflow.order >= firstGatedOrder,
      label: (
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
  const hasGatedWorkflow = firstGatedOrder !== null;
  const form = useForm<FormValues>({
    resolver: standardSchemaResolver(formSchema) as any,
    mode: "onSubmit",
    defaultValues: {
      name: "",
      templateId: defaultTemplateId ?? 0,
      workflowId: defaultWorkflowId ?? 0,
      estimate: "",
      automated: false,
    },
  });

  const {
    handleSubmit,
    reset,
    control,
    formState: { errors },
    getValues,
    setValue,
  } = form;

  // Editor state the form does not own. Pending file uploads are excluded on
  // purpose — a `File` handle cannot be serialized, and no draft can bring one
  // back after a reload.
  const draftExtras = useMemo<CaseDraftExtras>(
    () => ({
      tags: selectedTags,
      issues: linkedIssueIds,
      inlineParameters,
      inlineDatasetRows,
    }),
    [selectedTags, linkedIssueIds, inlineParameters, inlineDatasetRows]
  );
  // Read by the reset sites below, which must not re-run when tags or issues
  // change. Synced from an effect (writing a ref during render is what
  // `react-hooks/refs` forbids) declared ahead of every effect that reads it,
  // since effects run in declaration order.
  const draftExtrasRef = useRef(draftExtras);
  useEffect(() => {
    draftExtrasRef.current = draftExtras;
  }, [draftExtras]);

  const draft = useCaseDraft({
    form,
    scope: folderId ? { kind: "folder", folderId } : null,
    projectId: numericProjectId,
    userId: session?.user?.id,
    enabled: open,
    extras: draftExtras,
    baselineDigest: draftBaseline,
  });

  // Saved (named) drafts: the one this form was opened from, if any, and the
  // Save draft action that writes the form into a new or that same draft.
  const savedDrafts = useSavedCaseDrafts(numericProjectId, session?.user?.id);
  const [savedDraftId, setSavedDraftId] = useState<string | null>(
    savedDraft?.id ?? null
  );
  const [saveDraftOpen, setSaveDraftOpen] = useState(false);

  const { data: tags } = useClientQueries(schema).tags.useFindMany({
    where: {
      isDeleted: false,
    },
    orderBy: {
      name: "asc",
    },
  });

  // allIssues removed - fetched on demand during save to avoid loading all issues

  // Fetch Tags permission
  const { permissions: tagsPermissions } = useProjectPermissions(
    numericProjectId,
    ApplicationArea.Tags
  );
  const canAddEditTags = tagsPermissions?.canAddEdit ?? false;

  // Fetch Restricted Fields permission (NEW)
  const { permissions: restrictedFieldsPermissions } = useProjectPermissions(
    numericProjectId,
    ApplicationArea.TestCaseRestrictedFields
  );
  const canEditRestricted = restrictedFieldsPermissions?.canAddEdit ?? false;

  // A new case's data rows are a dataset, which takes the Datasets permission.
  const { permissions: datasetPermissions } = useProjectPermissions(
    numericProjectId,
    ApplicationArea.Datasets
  );
  const canEditDatasets = datasetPermissions?.canAddEdit ?? false;

  const isSuperAdmin = session?.user?.access === "ADMIN";
  const showAddEditTagsPerm = canAddEditTags || isSuperAdmin;
  const canEditRestrictedPerm = canEditRestricted || isSuperAdmin; // NEW

  const handleFileSelect = (files: File[]) => {
    setSelectedFiles(files);
  };

  // Cancel is an explicit "don't create this case", so it discards the draft.
  // Dismissing the dialog with Escape or a backdrop click is not — that path
  // leaves the draft in place and offers to restore it on the next open.
  const handleCancel = () => {
    setSelectedFiles([]);
    setSelectedLinks([]);
    draft.clear();
    onClose();
  };

  const uploadFiles = async () => {
    const prependString = session!.user.id;
    const sanitizedFolder = folder?.repositoryId.toString() || "";

    const uploads = selectedFiles.map(async (file) => {
      const fileUrl = await fetchSignedUrl(
        file,
        `/api/get-attachment-url/`,
        `${sanitizedFolder}/${prependString}`
      );

      return {
        url: fileUrl,
        name: file.name,
        mimeType: file.type,
        size: file.size,
        note: "",
      };
    });

    return Promise.all(uploads);
  };

  useEffect(() => {
    if (defaultWorkflowId) {
      setValue("workflowId", defaultWorkflowId);
    }
    if (defaultTemplateId) {
      setValue("templateId", defaultTemplateId);
      setSelectedTemplateId(defaultTemplateId);
    }
  }, [defaultWorkflowId, defaultTemplateId, setValue]);

  // Per `feedback_addcase_params_steps_field_gated`: the inline section is
  // visible only when the selected template has a Steps field — without
  // steps, parameter `@chip` references have no home. Switching to a
  // template that lacks Steps clears any entered draft so a hidden section
  // can't ship orphaned params on submit. Detection lives in
  // `lib/services/inlineParamsGate.ts` so it has unit-test coverage.
  const templateHasSteps = React.useMemo(
    () =>
      templateHasStepsField(
        templates?.find((tt) => tt.id === selectedTemplateId)
      ),
    [templates, selectedTemplateId]
  );

  // What the step editors offer for `@`. It follows the sheet only once that is
  // closed: each change creates every step editor again, and the sheet changes
  // its parameters on every keystroke in a name.
  const [stepParameters, setStepParameters] = useState<ParameterChipMeta[]>([]);
  useEffect(() => {
    if (inlineParamsSheetOpen) return;
    const next = inlineParameterChips(inlineParameters);
    setStepParameters((previous) =>
      JSON.stringify(previous) === JSON.stringify(next) ? previous : next
    );
  }, [inlineParameters, inlineParamsSheetOpen]);

  useEffect(() => {
    if (!templateHasSteps) {
      setInlineParameters([]);
      setInlineDatasetRows([]);
      setInlineParamsSheetOpen(false);
    }
  }, [templateHasSteps]);

  useEffect(() => {
    const selectedTemplate = templates?.find(
      (template) => template.id === selectedTemplateId
    );
    if (selectedTemplate) {
      setFormSchema(createFormSchema(selectedTemplate.caseFields, t));
      const defaultValues: Partial<FormValues> = {
        name: "",
        templateId: selectedTemplateId ?? 0,
        workflowId: defaultWorkflowId ?? 0,
        estimate: "",
        automated: false,
        ...templateFieldDefaults(selectedTemplate.caseFields),
      };
      // The baseline stays the defaults, so carried values read as unsaved
      // work and keep auto-saving.
      const carried = carriedValuesRef.current;
      carriedValuesRef.current = null;
      reset({ ...defaultValues, ...carried } as FormValues);
      setDraftBaseline(
        caseDraftDigest(defaultValues as Record<string, unknown>, {
          ...draftExtrasRef.current,
        })
      );
      // A restore that also switched template lands here, after the defaults
      // above. The baseline stays the defaults, so the restored content reads
      // as unsaved work and keeps auto-saving.
      const pendingRestore = pendingRestoreValuesRef.current;
      if (pendingRestore) {
        pendingRestoreValuesRef.current = null;
        reset(pendingRestore);
      }
      // Enable the name field after template and fields are ready
      setIsTemplateReady(true);
    }
  }, [selectedTemplateId, templates, defaultWorkflowId, reset, setValue, t]);

  useEffect(() => {
    if (open) {
      // Reset template ready state when dialog opens
      setIsTemplateReady(false);
      // A saved draft being reopened supplies the starting values and the
      // template. It is applied here, on every run of this effect, because
      // the effect re-runs as its data settles and each run resets the form;
      // a one-shot restore would be wiped by the next run.
      const draftPayload =
        savedDraft && isCaseDraftPayload(savedDraft.payload)
          ? savedDraft.payload
          : null;
      const draftValues = draftPayload
        ? (reviveCaseDraftValues(draftPayload) as Partial<FormValues>)
        : null;
      const draftedTemplateId =
        typeof draftValues?.templateId === "number" &&
        templates?.some((template) => template.id === draftValues.templateId)
          ? draftValues.templateId
          : null;
      const initialTemplateId =
        draftedTemplateId ||
        defaultTemplateId ||
        (templates && templates[0]?.id) ||
        null;
      setSelectedTemplateId(initialTemplateId);
      const defaultValues: Partial<FormValues> = {
        name: "",
        templateId: initialTemplateId ?? 0,
        workflowId: defaultWorkflowId ?? 0,
        estimate: "",
        automated: false,
      };

      const selectedTemplate = templates?.find(
        (template) => template.id === initialTemplateId
      );

      if (selectedTemplate) {
        Object.assign(
          defaultValues,
          templateFieldDefaults(selectedTemplate.caseFields)
        );
        // Enable the name field since we have a template selected and loaded
        // Use setTimeout to ensure this happens after the form is rendered
        setTimeout(() => {
          setIsTemplateReady(true);
        }, 0);
      } else if (initialTemplateId) {
        // We have a template ID but templates might still be loading
        // The other useEffect will handle enabling when template loads
      }
      const startValues = draftValues
        ? ({
            ...defaultValues,
            ...draftValues,
            templateId: initialTemplateId ?? 0,
          } as FormValues)
        : (defaultValues as FormValues);
      reset(startValues);
      // The template effect resets to the template's defaults when the
      // selected template settles; the drafted values are parked for it to
      // lay back over those defaults.
      pendingRestoreValuesRef.current = draftValues ? startValues : null;
      if (draftValues) setDraftRestoreNonce((n) => n + 1);
      setSelectedFiles([]);
      setSelectedLinks([]);
      setSelectedTags(draftPayload?.extras.tags ?? []);
      setLinkedIssueIds(draftPayload?.extras.issues ?? []);
      setInlineParameters(
        (draftPayload?.extras.inlineParameters ?? []) as InlineParameter[]
      );
      setInlineDatasetRows(
        (draftPayload?.extras.inlineDatasetRows ?? []) as InlineDatasetRow[]
      );
      setPendingTemplateSwitch(null);
      carriedValuesRef.current = null;
      // The baseline is the template defaults with empty extras, so a
      // reopened draft reads as unsaved work and keeps auto-saving.
      setDraftBaseline(
        caseDraftDigest(defaultValues as Record<string, unknown>, {
          tags: [],
          issues: [],
          inlineParameters: [],
          inlineDatasetRows: [],
        })
      );
    }
  }, [
    open,
    reset,
    defaultTemplateId,
    defaultWorkflowId,
    templates,
    setValue,
    savedDraft,
  ]);

  /**
   * Carries everything the next template has a place for — the base fields,
   * shared fields and the steps — and lets the template effect apply it.
   */
  const applyTemplateSwitch = (val: number) => {
    const currentTemplate = templates?.find(
      (template) => template.id === selectedTemplateId
    );
    const nextTemplate = templates?.find((template) => template.id === val);
    if (!nextTemplate) return;
    const values = getValues();
    const carried: Partial<FormValues> = {
      name: values.name,
      workflowId: values.workflowId,
      estimate: values.estimate,
      automated: values.automated,
    };
    for (const [toId, fromId] of carriedFieldSources(
      currentTemplate?.caseFields ?? [],
      nextTemplate.caseFields
    )) {
      carried[toId.toString()] = values[fromId.toString()];
    }
    carriedValuesRef.current = carried;
    // Temporarily disable the name field while switching templates
    setIsTemplateReady(false);
    setSelectedTemplateId(val);
  };

  const handleTemplateChange = (val: number) => {
    if (val === selectedTemplateId) return;
    const currentTemplate = templates?.find(
      (template) => template.id === selectedTemplateId
    );
    const nextTemplate = templates?.find((template) => template.id === val);
    if (!nextTemplate) return;

    const values = getValues();
    const defaults = templateFieldDefaults(currentTemplate?.caseFields ?? []);
    const lostFields = fieldsDroppedBySwitch(
      currentTemplate?.caseFields ?? [],
      nextTemplate.caseFields
    )
      .filter((field) => {
        const fieldIdStr = field.caseField.id.toString();
        return caseFieldValueChanged(values[fieldIdStr], defaults[fieldIdStr]);
      })
      .map((field) => field.caseField.displayName);
    // Parameters are only offered on a template with Steps; the effect above
    // clears them when the next template has none.
    if (inlineParameters.length > 0 && !templateHasStepsField(nextTemplate)) {
      lostFields.push(t("parameters.tabParameters"));
    }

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

  /**
   * Applies a restored draft. When it names a different template than the one
   * on screen, the values are parked in a ref and the template effect applies
   * them after its own reset — otherwise that reset would immediately wipe
   * them back to the template defaults.
   */
  const handleRestoreDraft = () => {
    const payload = draft.acceptRestore();
    if (!payload) return;
    const values = reviveCaseDraftValues(payload) as FormValues;
    setSelectedTags(payload.extras.tags ?? []);
    setLinkedIssueIds(payload.extras.issues ?? []);
    setInlineParameters(
      (payload.extras.inlineParameters ?? []) as InlineParameter[]
    );
    setInlineDatasetRows(
      (payload.extras.inlineDatasetRows ?? []) as InlineDatasetRow[]
    );

    const draftedTemplateId =
      typeof values.templateId === "number" ? values.templateId : null;
    if (draftedTemplateId && draftedTemplateId !== selectedTemplateId) {
      pendingRestoreValuesRef.current = values;
      setIsTemplateReady(false);
      setSelectedTemplateId(draftedTemplateId);
      setDraftRestoreNonce((n) => n + 1);
      return;
    }
    reset(values);
    setDraftRestoreNonce((n) => n + 1);
    setIsTemplateReady(true);
  };

  useEffect(() => {
    if (open) return;
    setSavedDraftId(null);
    setSaveDraftOpen(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setSavedDraftId(savedDraft?.id ?? null);
  }, [open, savedDraft]);

  /**
   * Stages the form as it stands: a new staged case, or the one this form
   * was opened from. The staged case is named after the test case; when the
   * test case has no name yet, the user is asked for one and it becomes the
   * test case's name. Validation problems do not block staging; only Create
   * is blocked by them. The auto-saved recovery copy is spent once the work
   * lives in a staged case.
   */
  const handleSaveDraft = async (name: string) => {
    const currentName = (form.getValues("name") as string | undefined)?.trim();
    if (!currentName) {
      form.setValue("name", name, { shouldDirty: true });
    }
    const values = form.getValues() as Record<string, unknown>;
    const payload = buildCaseDraftPayload(values, draftExtras);
    const problems = formSchema.safeParse(values);
    const input = {
      name,
      folderId,
      payload,
      rowCount: 1,
      problemCount: problems.success ? 0 : problems.error.issues.length,
    };
    try {
      if (savedDraftId) {
        await savedDrafts.update(savedDraftId, input);
      } else {
        const id = await savedDrafts.save(input);
        setSavedDraftId(id);
      }
      toast.success(t("repository.savedDrafts.saved"), {
        position: "bottom-right",
      });
      draft.clear();
      onClose();
    } catch {
      toast.error(t("repository.savedDrafts.saveFailed"), {
        position: "bottom-right",
      });
      throw new Error("save failed");
    }
  };

  if (!session || !session.user.access) {
    return null;
  }

  const checkForDuplicates = async (
    caseName: string,
    caseId: number,
    tagNames: string[]
  ) => {
    try {
      const res = await apiFetch("/api/duplicate-scan/check-new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: Number(projectId),
          caseId,
          name: caseName,
          tags: tagNames,
        }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.cases && data.cases.length > 0) {
        const caseLinks = data.cases.map((c: { id: number; name: string }) =>
          React.createElement(
            "a",
            {
              key: c.id,
              href: `/${locale}/projects/repository/${projectId}/${c.id}`,
              target: "_blank",
              rel: "noopener noreferrer",
              style: {
                textDecoration: "underline",
                display: "block",
                marginTop: 4,
              },
            },
            c.name
          )
        );
        toast.warning(t("repository.duplicates.duplicateWarning"), {
          description: React.createElement(
            "div",
            null,
            t("repository.duplicates.duplicateWarningDescription", {
              count: data.cases.length,
            }),
            ...caseLinks,
            React.createElement(
              "a",
              {
                href: `/${locale}/projects/repository/${projectId}/duplicates`,
                target: "_blank",
                rel: "noopener noreferrer",
                style: {
                  textDecoration: "underline",
                  fontWeight: 500,
                  display: "block",
                  marginTop: 8,
                },
              },
              t("repository.duplicates.duplicateWarningReview")
            )
          ),
          duration: 15000,
        });
      }
    } catch {
      // Silently ignore — duplicate check is advisory only
    }
  };

  async function onSubmit(data: FormValues) {
    if (inlineParameters.some(lacksAllowedValues)) {
      form.setError("root", {
        type: "custom",
        message: t("automation.settings.errors.paramValuesRequired"),
      });
      setInlineParamsSheetOpen(true);
      return;
    }
    setIsSubmitting(true);

    // Manual validation for required date fields (since we excluded them from Zod schema)
    const selectedTemplate = templates?.find(
      (t) => t.id === selectedTemplateId
    );
    if (selectedTemplate) {
      for (const fieldMeta of selectedTemplate.caseFields) {
        if (
          fieldMeta.caseField.type.type === "Date" &&
          fieldMeta.caseField.isRequired
        ) {
          const fieldIdStr = fieldMeta.caseField.id.toString();
          const value = data[fieldIdStr];
          if (!value || !(value instanceof Date) || isNaN(value.getTime())) {
            form.setError(fieldIdStr, {
              type: "manual",
              message: `${fieldMeta.caseField.displayName} is required`,
            });
            setIsSubmitting(false);
            return;
          }
        }
      }
    }

    const numericFieldIds = new Set(
      (selectedTemplate?.caseFields ?? [])
        .filter((f) => ["Integer", "Number"].includes(f.caseField.type.type))
        .map((f) => f.caseField.id.toString())
    );

    try {
      if (session) {
        const convertedData: FormValues = {
          ...data,
          workflowId: Number(data.workflowId),
          templateId: Number(data.templateId),
          ...Object.entries(data).reduce(
            (acc, [key, value]) => {
              // Only Integer and Number fields hold numbers. Converting every
              // numeric-looking string stored an empty Text String or Link as
              // 0 and "007" as 7.
              if (numericFieldIds.has(key) && typeof value === "string") {
                acc[key] = value.trim() === "" ? undefined : Number(value);
              } else {
                acc[key] = value;
              }
              return acc;
            },
            {} as Record<string, any>
          ),
        };

        const dynamicFields = Object.entries(convertedData)
          .filter(
            ([key]) =>
              ![
                "name",
                "templateId",
                "workflowId",
                "estimate",
                "automated",
              ].includes(key)
          )
          .map(([fieldId, value]) => {
            const caseField = templates
              ?.find((template) => template.id === convertedData.templateId)
              ?.caseFields.find(
                (field) => field.caseField.id.toString() === fieldId
              );
            return {
              fieldId,
              value,
              displayName: caseField?.caseField.displayName || fieldId,
            };
          });

        const formSteps = dynamicFields.find(
          (field) => Array.isArray(field.value) && field.displayName === "Steps"
        );

        if (isLoadingSharedStepGroups) {
          setIsSubmitting(false);
          return;
        }

        if (
          !sharedStepGroupsData &&
          formSteps?.value?.some((s: any) => s.isShared)
        ) {
          console.error(
            "Shared step group data is not available, but form contains shared steps. Cannot expand."
          );
          setIsSubmitting(false);
          return;
        }

        const estimateDuration = convertedData.estimate
          ? parseDuration(convertedData.estimate)
          : undefined;
        const estimateInSeconds = estimateDuration
          ? Math.round(estimateDuration / 1000)
          : undefined;

        // Steps row stored on the test case (one entry per row in the form,
        // shared-step rows pointing at a group via sharedStepGroupId)
        const stepRowsForCase: Array<{
          step: any;
          expectedResult: any;
          sharedStepGroupId?: number;
        }> = [];
        // Steps array embedded in the version snapshot (shared-step rows
        // are EXPANDED into their constituent items)
        const expandedStepsForVersion: Array<{
          step: any;
          expectedResult: any;
        }> = [];

        if (formSteps?.value && Array.isArray(formSteps.value)) {
          for (const stepItem of formSteps.value) {
            stepRowsForCase.push({
              step: stepItem.step || emptyEditorContent,
              expectedResult: stepItem.expectedResult || emptyEditorContent,
              sharedStepGroupId: stepItem.sharedStepGroupId,
            });

            if (stepItem.isShared && stepItem.sharedStepGroupId) {
              const group = sharedStepGroupsData?.find(
                (g) => g.id === stepItem.sharedStepGroupId
              );
              if (group?.items?.length) {
                for (const sharedItem of group.items) {
                  let parsedStepContent: any = emptyEditorContent;
                  try {
                    parsedStepContent =
                      typeof sharedItem.step === "string"
                        ? JSON.parse(sharedItem.step)
                        : sharedItem.step || emptyEditorContent;
                  } catch (e) {
                    console.error(
                      "Error parsing sharedItem.step:",
                      sharedItem.step,
                      e
                    );
                  }

                  let parsedExpectedResultContent: any = emptyEditorContent;
                  try {
                    if (sharedItem.expectedResult) {
                      parsedExpectedResultContent =
                        typeof sharedItem.expectedResult === "string"
                          ? JSON.parse(sharedItem.expectedResult)
                          : sharedItem.expectedResult || emptyEditorContent;
                    }
                  } catch (e) {
                    console.error(
                      "Error parsing sharedItem.expectedResult:",
                      sharedItem.expectedResult,
                      e
                    );
                  }
                  expandedStepsForVersion.push({
                    step: parsedStepContent,
                    expectedResult: parsedExpectedResultContent,
                  });
                }
              } else {
                console.warn(
                  `Shared step group ID ${stepItem.sharedStepGroupId} (Name: "${stepItem.sharedStepGroupName || "N/A"}") not found or has no items. This shared step will be SKIPPED in the version.`
                );
              }
            } else {
              expandedStepsForVersion.push({
                step: stepItem.step || emptyEditorContent,
                expectedResult: stepItem.expectedResult || emptyEditorContent,
              });
            }
          }
        }

        // Files upload to S3 first; external links (text/uri-list) need no
        // upload — they're already in the IssueData-shaped form the
        // backend persists.
        const uploadedAttachments = [
          ...(selectedFiles.length > 0 ? await uploadFiles() : []),
          ...selectedLinks.map((link) => ({
            url: link.url,
            name: link.name,
            mimeType: link.mimeType,
            size: link.size,
            note: link.note ?? "",
          })),
        ];

        const tagNamesForVersion = selectedTags.map(
          (tagId) => tags?.find((tag) => tag.id === tagId)?.name || ""
        );

        let versionIssues: {
          id: number;
          name: string;
          externalId: string | null;
        }[] = [];
        if (linkedIssueIds.length > 0) {
          try {
            const res = await apiFetch(
              `/api/model/issue/findMany?q=${encodeURIComponent(
                JSON.stringify({
                  where: { id: { in: linkedIssueIds } },
                  select: { id: true, name: true, externalId: true },
                })
              )}`
            );
            if (res.ok) {
              const json = await res.json();
              versionIssues = (json.data ?? json) || [];
            }
          } catch (e) {
            console.error("Failed to fetch linked issues for version:", e);
          }
        }

        const fieldValuesById: Record<string, any> = {};
        const versionFieldValues: { field: string; value: any }[] = [];
        for (const { fieldId, value, displayName } of dynamicFields) {
          if (displayName === "Steps") continue;
          fieldValuesById[fieldId] = value;
          versionFieldValues.push({ field: displayName, value });
        }

        const selectedTemplate = templates?.find(
          (tt) => tt.id === convertedData.templateId
        );

        const result = await importGeneratedTestCases({
          projectId: Number(projectId),
          projectName: folder?.project?.name || "",
          repositoryId: folder?.repositoryId || 0,
          folderId,
          folderName: folder?.name || "",
          templateId: convertedData.templateId,
          templateName: selectedTemplate?.templateName || "",
          stateId: convertedData.workflowId,
          stateName:
            workflows?.find((w) => w.id === convertedData.workflowId)?.name ||
            "",
          maxOrder: maxOrder?.order ?? 0,
          autoGenerateTags: false,
          source: "MANUAL",
          testCases: [
            {
              id: randomUuid(),
              name: convertedData.name,
              fieldValues: {},
              fieldValuesById,
              versionFieldValues,
              estimate: estimateInSeconds,
              automated: convertedData.automated,
              tagIds: selectedTags,
              issueIds: linkedIssueIds,
              versionTags: tagNamesForVersion,
              versionIssues,
              attachments: uploadedAttachments,
              steps: stepRowsForCase,
              // Opened from a staged case: the case records when it was
              // staged and the server retires the staged case with it.
              ...(savedDraftId ? { stagedDraftId: savedDraftId } : {}),
              // PARAM-AddCase: forward inline state when the user has
              // actually authored columns. The Sheet is the only path that
              // populates `inlineParameters`, and the `templateHasSteps`
              // effect zeroes the array on template switch, so a non-empty
              // array signals authored draft columns. Trimming +
              // undefined-when-empty live in `pickInlinePayload` so the
              // edge cases get unit-test coverage.
              ...pickInlinePayload(
                inlineParameters,
                canEditDatasets ? inlineDatasetRows : []
              ),
            },
          ],
          fieldMappings: [],
        });

        if (result.status === "error" || result.importedIds.length === 0) {
          throw new Error(
            result.errors[0] || result.message || "Import failed"
          );
        }

        const newCaseId = result.importedIds[0];

        // Close the modal before kicking off cache invalidations so the user
        // perceives Save → close as ~immediate. The invalidations resolve in
        // the background and the repo view re-renders as soon as they land.
        // Scoping by projectId + dropping `refetchType: "all"` (refetching
        // even inactive queries app-wide) takes typical post-save latency
        // from "freeze 1-2s" to a single render of the visible folder view.
        // The case now exists, so the draft that described it is spent —
        // the auto-saved recovery copy here, and, when the form was opened
        // from a staged case, that staged case server-side; re-read the list.
        draft.clear();
        if (savedDraftId) savedDrafts.refresh();
        onClose();
        setIsSubmitting(false);

        const projectIdForCache = numericProjectId;
        void queryClient.invalidateQueries({
          predicate: (query) => {
            if (!Array.isArray(query.queryKey)) return false;
            const [root, model, , args] = query.queryKey as [
              string,
              string,
              string,
              { where?: { projectId?: number } } | undefined,
            ];
            if (root !== "zenstack" || model !== "RepositoryCases")
              return false;
            const projectIdArg = args?.where?.projectId;
            return (
              projectIdArg === undefined || projectIdArg === projectIdForCache
            );
          },
        });
        void queryClient.invalidateQueries({ queryKey: ["folderStats"] });

        checkForDuplicates(
          convertedData.name,
          newCaseId,
          tagNamesForVersion
        ).catch(() => {});
      }
    } catch (err: any) {
      form.setError("root", {
        type: "custom",
        message: `An unknown error occurred. ${err.message}`,
      });
      setIsSubmitting(false);
      return;
    }
  }

  const toggleCollapse = () => {
    setIsTransitioning(true);
    if (panelRef.current) {
      if (isCollapsed) {
        panelRef.current.expand();
      } else {
        panelRef.current.collapse();
      }
      setIsCollapsed(!isCollapsed);
    }
    setTimeout(() => setIsTransitioning(false), 300);
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      {/* Header and footer are pinned and only the fields between them scroll,
          so Create/Cancel stay reachable on a long template. Mirrors
          BulkEditModal; `overflow-y-hidden` and `flex` override DialogContent's
          own `overflow-y-auto grid` through tailwind-merge. */}
      <DialogContent
        className="flex max-h-[90vh] flex-col overflow-y-hidden sm:max-w-[600px] lg:max-w-[1400px]"
        data-testid="add-case-dialog"
      >
        <Form {...form}>
          <form
            onSubmit={handleSubmit(onSubmit)}
            className="flex min-h-0 flex-1 flex-col space-y-4"
          >
            <DialogHeader className="shrink-0">
              <DialogTitle className="flex items-center justify-between">
                <div>{t("repository.addCase.title")}</div>
                <div>
                  <FormField
                    control={control}
                    name="templateId"
                    render={({ field: _field }) => (
                      <FormItem className="flex items-baseline space-x-2">
                        <FormLabel className="flex items-center">
                          {t("common.fields.template")}
                          <sup>
                            <Asterisk className="h-3 w-3 text-destructive" />
                          </sup>
                          <HelpPopover helpKey="case.template" />
                        </FormLabel>
                        <FormControl>
                          <Controller
                            control={control}
                            name="templateId"
                            // The template effect writes `templateId` once the
                            // switch applies, so a declined switch leaves the
                            // picker on the template still in use.
                            render={({ field: { value } }) => (
                              <Select
                                onValueChange={(val) =>
                                  handleTemplateChange(Number(val))
                                }
                                value={value ? value.toString() : ""}
                              >
                                <SelectTrigger>
                                  <SelectValue
                                    placeholder={t(
                                      "repository.addCase.selectTemplate"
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
                                        {template.label}
                                        {defaultTemplateSource &&
                                          template.value ===
                                            String(defaultTemplateId) && (
                                            <DefaultTemplateBadge
                                              source={defaultTemplateSource}
                                            />
                                          )}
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
                </div>
              </DialogTitle>
              <DialogDescription>
                {folder?.name ? (
                  <span>
                    {t("repository.parentFolder")}: {folder.name}
                  </span>
                ) : (
                  <span>{t("repository.rootFolder")}</span>
                )}
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="flex h-fit min-w-[300px]">
                <ResizablePanelGroup
                  direction="horizontal"
                  autoSaveId="add-case-panels"
                >
                  <ResizablePanel
                    id="add-case-left"
                    order={1}
                    ref={panelRef}
                    defaultSize={80}
                    collapsedSize={0}
                    minSize={0}
                    collapsible
                    className={`m-0 me-4 p-0 ${
                      isTransitioning
                        ? "transition-all duration-300 ease-in-out"
                        : ""
                    }`}
                  >
                    <div className="mx-1 mb-4 min-w-[300px]">
                      <FormField
                        control={control}
                        name="name"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel className="flex items-center">
                              {t("repository.addCase.name")}
                              <sup>
                                <Asterisk className="h-3 w-3 text-destructive" />
                              </sup>
                              <HelpPopover helpKey="case.name" />
                            </FormLabel>
                            <FormControl>
                              <Textarea
                                placeholder={t(
                                  "repository.addCase.namePlaceholder"
                                )}
                                data-testid="case-name-input"
                                {...field}
                                disabled={!isTemplateReady}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                    <div className="mx-1 my-4 w-fit min-w-[100px]">
                      <FormField
                        control={control}
                        name="workflowId"
                        render={({ field: _field }) => (
                          <FormItem>
                            <FormLabel className="flex items-center">
                              {t("common.fields.state")}
                              <sup>
                                <Asterisk className="h-3 w-3 text-destructive" />
                              </sup>
                              <HelpPopover helpKey="case.state" />
                            </FormLabel>
                            <FormControl>
                              <Controller
                                control={control}
                                name="workflowId"
                                render={({ field: { onChange, value } }) => (
                                  <Select
                                    onValueChange={(val) =>
                                      onChange(Number(val))
                                    }
                                    value={value ? value.toString() : ""}
                                  >
                                    <SelectTrigger className="w-fit">
                                      <SelectValue
                                        placeholder={t(
                                          "repository.addCase.selectState"
                                        )}
                                      />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectGroup>
                                        {workflowOptions.map((workflow) => (
                                          <SelectItem
                                            key={workflow.value}
                                            value={workflow.value}
                                            disabled={
                                              workflow.disabledForCreate
                                            }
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
                            {hasGatedWorkflow && (
                              <FormDescription>
                                {t(
                                  "reviews.transitionGate.gatedStatesNotSelectable"
                                )}
                              </FormDescription>
                            )}
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                    {selectedTemplateId && (
                      <div className="space-y-4">
                        {templates
                          ?.find(
                            (template) => template.id === selectedTemplateId
                          )
                          ?.caseFields.map((caseField: any) => {
                            const isStepsField =
                              caseField.caseField?.type?.type === "Steps";
                            return (
                              // The nonce remounts the field on a draft
                              // restore: TipTapEditor seeds its document from
                              // `content` once, at mount, so a form.reset()
                              // alone leaves every rich-text field showing its
                              // pre-restore text.
                              <React.Fragment
                                key={`${caseField.caseFieldId}-${draftRestoreNonce}`}
                              >
                                {/* Mirror the case details page: the Configure
                              Parameters button sits right above the Steps
                              field renderer. Same component, same placement,
                              same affordance. In AddCase it opens a Sheet
                              that hosts the InlineDatasetEditor instead of
                              the live (caseId-bound) ConfigureParametersSheet
                              — the case doesn't exist yet at this point. */}
                                {isStepsField && (
                                  <div className="flex justify-end">
                                    <ConfigureParametersButton
                                      parameterCount={inlineParameters.length}
                                      canEdit
                                      onOpen={() =>
                                        setInlineParamsSheetOpen(true)
                                      }
                                    />
                                  </div>
                                )}
                                <RenderField
                                  field={caseField}
                                  control={control}
                                  canEditRestricted={canEditRestrictedPerm}
                                  projectId={Number(projectId)}
                                  parameters={stepParameters}
                                  onOpenParametersSheet={() =>
                                    setInlineParamsSheetOpen(true)
                                  }
                                />
                              </React.Fragment>
                            );
                          })}
                      </div>
                    )}
                  </ResizablePanel>
                  <ResizableHandle withHandle className="w-1" />
                  <div>
                    <Button
                      onClick={toggleCollapse}
                      variant="secondary"
                      className="-ms-1 rounded-s-none p-0"
                      type="button"
                    >
                      {isCollapsed ? <ChevronRight /> : <ChevronLeft />}
                    </Button>
                  </div>
                  <ResizablePanel
                    id="add-case-right"
                    order={2}
                    collapsedSize={0}
                    minSize={0}
                    collapsible
                    className="m-0 ms-4 min-w-0 p-0"
                  >
                    <FormField
                      control={control}
                      name="estimate"
                      render={({ field }) => (
                        <div className="mx-1 min-w-[50px]">
                          <FormItem>
                            <FormLabel className="flex items-center">
                              {t("common.fields.estimate")}
                              <HelpPopover helpKey="case.estimate" />
                            </FormLabel>
                            <FormControl>
                              <Input
                                type="text"
                                placeholder={t(
                                  "repository.addCase.estimatePlaceholder"
                                )}
                                {...field}
                              />
                            </FormControl>
                            <FormMessage />
                          </FormItem>
                        </div>
                      )}
                    />
                    <div className="mb-1.5">
                      <FormField
                        control={control}
                        name="automated"
                        render={({ field }) => (
                          <FormItem>
                            <div className="mt-4 flex items-center space-x-2 ">
                              <FormLabel className="flex items-center">
                                {t("common.fields.automated")}
                                <HelpPopover helpKey="case.automated" />
                              </FormLabel>
                              <FormControl>
                                <Switch
                                  checked={field.value}
                                  onCheckedChange={field.onChange}
                                />
                              </FormControl>
                            </div>
                            <FormMessage />
                          </FormItem>
                        )}
                      />
                    </div>
                    <div className="mb-1.5">
                      <FormLabel className="flex items-center">
                        {t("common.fields.tags")}
                        <HelpPopover helpKey="case.tags" />
                      </FormLabel>
                    </div>
                    <ManageTags
                      selectedTags={selectedTags}
                      setSelectedTags={setSelectedTags}
                      canCreateTags={showAddEditTagsPerm}
                    />
                    <div className="mt-4 mb-1.5">
                      <FormLabel className="flex items-center">
                        {t("common.fields.issues")}
                        <HelpPopover helpKey="case.issues" />
                      </FormLabel>
                    </div>
                    {folder?.project ? (
                      <UnifiedIssueManager
                        projectId={folder.project.id}
                        linkedIssueIds={linkedIssueIds}
                        setLinkedIssueIds={setLinkedIssueIds}
                        entityType="testCase"
                      />
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {t("common.ui.loadingIssueTracker")}
                      </p>
                    )}
                    <div className="my-8">
                      <UploadAttachments
                        onFileSelect={handleFileSelect}
                        allowLinks
                        onLinksChange={setSelectedLinks}
                      />
                    </div>
                  </ResizablePanel>
                </ResizablePanelGroup>
              </div>
            </div>
            {templateHasSteps && (
              <Sheet
                open={inlineParamsSheetOpen}
                onOpenChange={setInlineParamsSheetOpen}
              >
                <SheetContent
                  side="right"
                  className="overflow-y-auto sm:max-w-2xl"
                  data-testid="addcase-inline-params-sheet"
                >
                  <SheetHeader>
                    <SheetTitle>{t("parameters.sheetTitle")}</SheetTitle>
                    <SheetDescription>
                      {t("parameters.sheetDescription")}
                    </SheetDescription>
                  </SheetHeader>
                  <div className="mt-4">
                    <InlineDatasetEditor
                      parameters={inlineParameters}
                      rows={inlineDatasetRows}
                      onChange={({ parameters, rows }) => {
                        setInlineParameters(parameters);
                        setInlineDatasetRows(rows);
                      }}
                      testIdPrefix="addcase-inline-dataset"
                      canEditRows={canEditDatasets}
                    />
                  </div>
                </SheetContent>
              </Sheet>
            )}
            <DialogFooter className="shrink-0 border-t border-primary/20 pt-4">
              {errors.root && (
                <div
                  className="bg-destructive p-2 text-sm text-destructive-foreground"
                  role="alert"
                >
                  {errors.root.message}
                </div>
              )}
              <CaseDraftStatus
                status={draft.status}
                lastSavedAt={draft.lastSavedAt}
                className="me-auto self-center"
              />
              <Button
                variant="outline"
                type="button"
                onClick={handleCancel}
                data-testid="case-cancel-button"
              >
                {t("common.cancel")}
              </Button>
              <Button
                variant="secondary"
                type="button"
                onClick={() => {
                  const caseName = (
                    form.getValues("name") as string | undefined
                  )?.trim();
                  if (caseName) void handleSaveDraft(caseName).catch(() => {});
                  else setSaveDraftOpen(true);
                }}
                disabled={isSubmitting || !isTemplateReady}
                data-testid="case-save-draft-button"
              >
                {t("repository.savedDrafts.saveDraft")}
              </Button>
              <Button
                type="submit"
                disabled={
                  isSubmitting || isLoadingSharedStepGroups || !isTemplateReady
                }
                data-testid="case-submit-button"
              >
                {isSubmitting && <Loader2 className="animate-spin" />}
                {isSubmitting
                  ? t("common.actions.submitting")
                  : isLoadingSharedStepGroups
                    ? t("common.loading")
                    : t("repository.addCase.create")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
        <RestoreCaseDraftDialog
          draft={savedDraft ? null : draft.pendingRestore}
          scopeKind="folder"
          onRestore={handleRestoreDraft}
          onDiscard={draft.discardRestore}
        />
        <SaveDraftDialog
          open={saveDraftOpen}
          onOpenChange={setSaveDraftOpen}
          defaultName=""
          mode="save"
          onSubmit={handleSaveDraft}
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
      </DialogContent>
    </Dialog>
  );
}
