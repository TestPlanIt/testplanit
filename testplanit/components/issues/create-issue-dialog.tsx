"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AsyncCombobox } from "@/components/ui/async-combobox";
import { MultiAsyncCombobox } from "@/components/ui/multi-async-combobox";
import { Button } from "@/components/ui/button";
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
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import TipTapEditor from "@/components/tiptap/TipTapEditor";
import UploadAttachments from "@/components/UploadAttachments";
import type { JSONContent } from "@tiptap/core";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import { tiptapToMarkdown } from "~/lib/tiptap/tiptapToMarkdown";
import {
  markdownToDescriptionDoc,
  richFieldDoc,
  withTemplateBlocks,
  writesRichDescription,
} from "~/lib/integrations/issueDescriptionDoc";
import {
  issueFormAttachmentPrefix,
  MAX_ISSUE_FORM_ATTACHMENTS,
  takesIssueAttachments,
} from "~/lib/integrations/issueAttachmentProviders";
import { providerDisplayName } from "~/lib/integrations/providerDisplayName";
import {
  NO_ISSUE_TYPE,
  type CreateIssueField,
} from "~/lib/integrations/adapters/IssueAdapter";
import { isIntegrationAuthCompleteMessage } from "~/lib/integrations/oauthPopup";
import { trackerLabelStyle } from "~/lib/integrations/trackerLabelStyle";
import { cn } from "~/utils";
import { isDarkTheme } from "~/utils/theme";
import { TrackerLabelBadge } from "@/components/issues/TrackerLabelBadge";
import { useTheme } from "next-themes";
import { Avatar } from "@/components/Avatar";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import { AlertCircle, Asterisk, ExternalLink, Loader2 } from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import * as z from "zod/v4";
import { apiFetch } from "~/lib/basePath";
import { fetchSignedUrl } from "~/utils/fetchSignedUrl";
import type { TrackerMilestoneRef } from "./tracker-milestone";
import {
  initialIssueFormValues,
  missingIssueFormFields,
  renderIssueFormBody,
  type IssueFormValues,
  type IssueTemplate,
} from "~/lib/integrations/issueTemplates";
import { IssueTemplateForm } from "./issue-template-form";
import {
  DESCRIPTION_EDITOR_HEIGHT,
  FIELD_EDITOR_HEIGHT,
} from "./richTextFieldHeights";
import {
  MultiChoiceField,
  pageOf,
  type ChoiceOption,
} from "./multi-choice-field";

// INT-05: description accepts either a plain string (manual issue create
// flow) or a TipTap doc (programmatic prefill from a failed iteration).
// A tracker that shows formatting gets the rich text editor, which holds the
// description as a doc outside the form. The others get a text box: the
// form's RHF schema uses a string, a doc is serialized to markdown to fill
// the box, and it is re-attached at submit time if the user did not edit.
const tiptapDocSchema = z.object({
  type: z.literal("doc"),
  content: z.array(z.unknown()),
});
type TiptapDocValue = z.infer<typeof tiptapDocSchema>;

/** What a tracker offers on create beyond title and body. */
interface TrackerCreateMetadata {
  labels: Array<{ id: string; name: string; color?: string }>;
  milestones: Array<{
    id: string;
    title: string;
    state: string;
    dueOn?: string | null;
    externalId?: string;
  }>;
  assignees: Array<{ id: string; name: string; avatarUrl?: string }>;
  issueTypes: Array<{
    id: string;
    name: string;
    description?: string | null;
    color?: string | null;
  }>;
  fields: CreateIssueField[];
  templates: IssueTemplate[];
  blankIssuesEnabled: boolean;
}

/** Trackers whose create form offers labels, assignees, milestone and type. */
const METADATA_PROVIDERS = new Set(["GITHUB", "GITLAB", "GITEA"]);

/**
 * Trackers that are not sent the form's own priority: those with no priority
 * field, and OpenProject, whose priorities are one of its tracker fields.
 */
const PRIORITY_LESS_PROVIDERS = new Set([
  "GITHUB",
  "GITEA",
  "GITLAB",
  "OPENPROJECT",
]);

/** Trackers whose issue types depend on the project. */
const PROJECT_SCOPED_TYPE_PROVIDERS = new Set(["OPENPROJECT", "AZURE_DEVOPS"]);

/** Trackers that refuse an issue without a description. */
const DESCRIPTION_REQUIRED_PROVIDERS = new Set(["MANTISBT"]);

/** The most assignees a tracker takes on one issue, where it sets a limit. */
const MAX_ASSIGNEES_BY_PROVIDER: Record<string, number> = { GITHUB: 10 };

/** Select item standing for "nothing chosen"; Radix refuses an empty value. */
const NONE_VALUE = "__none__";

/** Tracker metadata is kept per integration and project across dialog opens. */
const METADATA_TTL_MS = 5 * 60 * 1000;
const metadataCache = new Map<
  string,
  { at: number; data: TrackerCreateMetadata }
>();

const EMPTY_OPTIONS: ChoiceOption[] = [];
const EMPTY_SELECTION: string[] = [];
const EMPTY_FIELDS: CreateIssueField[] = [];
const EMPTY_TEMPLATES: IssueTemplate[] = [];

/** `text` without `prefix` at its start, when it starts with it. */
function withoutPrefix(text: string, prefix: string): string {
  return prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text;
}

function hasFieldValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== null && value !== "";
}

const createIssueSchema = z.object({
  title: z.string().min(1, "Title is required"),
  description: z.string().optional(),
  priority: z.string().optional().default("medium"),
  issueType: z.string().optional(),
  // Only used for Simple URL integrations, where the issue ID becomes the
  // externalId substituted into the Base URL template.
  externalId: z.string().optional(),
  customFields: z.record(z.string(), z.any()).optional(),
});

type CreateIssueFormValues = z.infer<typeof createIssueSchema>;

// Public defaults shape — broadened to accept a TipTap doc on description
// for the INT-05 prefill path. The dialog narrows internally.
type CreateIssueDialogDefaults = Omit<
  Partial<CreateIssueFormValues>,
  "description"
> & {
  description?: string | TiptapDocValue;
};

interface CreateIssueDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  onIssueCreated?: (issue: any) => void;
  defaultValues?: CreateIssueDialogDefaults;
  entityType?:
    | "testCase"
    | "session"
    | "sessionResult"
    | "testRun"
    | "testRunResult"
    | "testRunStepResult"
    | "failureSignature";
  entityId?: number;
  /** The synced tracker milestone the form starts with chosen. */
  trackerMilestone?: TrackerMilestoneRef;
}

/**
 * The rich text editor of the description, or of a tracker field that shows
 * formatting. It reads its content once, when it mounts, so a change made
 * from outside it (a template, a reset) remounts it by `key`.
 */
function RichTextField({
  initialDoc,
  onChange,
  projectId,
  allowMedia,
  label,
  placeholder,
  testId,
  className,
}: {
  initialDoc: () => JSONContent;
  onChange: (doc: JSONContent) => void;
  projectId: number;
  allowMedia: boolean;
  label: string;
  placeholder?: string;
  testId: string;
  /** The editor's height. */
  className: string;
}) {
  const [content, setContent] = useState<JSONContent>(initialDoc);
  return (
    <div data-testid={testId}>
      <TipTapEditor
        content={content}
        onUpdate={(next) => {
          setContent(next as JSONContent);
          onChange(next as JSONContent);
        }}
        readOnly={false}
        className={className}
        projectId={String(projectId)}
        ariaLabel={label}
        placeholder={placeholder}
        allowMedia={allowMedia}
      />
    </div>
  );
}

/** A tracker field shown with the title and description: one that must be
 *  filled in, or one that takes several lines of text. */
function isLeftField(field: { input?: unknown; required?: unknown }): boolean {
  return (
    field.required === true ||
    field.input === "textarea" ||
    field.input === "richtext"
  );
}

function isTiptapDocValue(value: unknown): value is TiptapDocValue {
  return tiptapDocSchema.safeParse(value).success;
}

export function CreateIssueDialog({
  open,
  onOpenChange,
  projectId,
  onIssueCreated,
  defaultValues,
  entityType,
  entityId,
  trackerMilestone,
}: CreateIssueDialogProps) {
  const t = useTranslations();
  const { data: session } = useSession();
  const [isCreating, setIsCreating] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [_isCheckingAuth, setIsCheckingAuth] = useState(false);
  const [selectedIssueType, setSelectedIssueType] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [isDefaultSet, setIsDefaultSet] = useState(false);
  const [issueTypeFields, setIssueTypeFields] = useState<any[]>([]);
  const [loadingFields, setLoadingFields] = useState(false);
  const [customFieldValues, setCustomFieldValues] = useState<
    Record<string, any>
  >({});
  const [trackerMetadata, setTrackerMetadata] =
    useState<TrackerCreateMetadata | null>(null);
  const [loadingMetadata, setLoadingMetadata] = useState(false);
  const [selectedLabels, setSelectedLabels] = useState<
    TrackerCreateMetadata["labels"]
  >([]);
  const [selectedAssignees, setSelectedAssignees] = useState<
    TrackerCreateMetadata["assignees"]
  >([]);
  const [milestoneChoice, setMilestoneChoice] = useState<
    string | null | undefined
  >(undefined);
  // undefined until the user chooses, so the project's default type applies.
  const [trackerTypeChoice, setTrackerTypeChoice] = useState<
    string | null | undefined
  >(undefined);
  const [showAllTrackerFields, setShowAllTrackerFields] = useState(false);
  const [templateChoice, setTemplateChoice] = useState<string | null>(null);
  const [templateValues, setTemplateValues] = useState<IssueFormValues>({});
  const [templateMissing, setTemplateMissing] = useState<string[]>([]);
  // What the chosen template put at the start of the title and description,
  // so another choice replaces it and keeps what the user wrote after it.
  const appliedTemplateRef = useRef<{
    title: string;
    body: string;
    blocks: JSONContent[];
  }>({ title: "", body: "", blocks: [] });
  // The project a required template was already applied for.
  const autoTemplateKeyRef = useRef<string | null>(null);
  const [attachmentFiles, setAttachmentFiles] = useState<File[]>([]);
  // Remounts the upload control, which keeps its own list of chosen files.
  const [attachmentsResetKey, setAttachmentsResetKey] = useState(0);

  // INT-05: when defaultValues.description is a TipTap doc we hold the
  // doc in a ref + compute its markdown preview to seed the textarea.
  // If the user does not edit the textarea before submit, we send the
  // ORIGINAL doc to the API so Jira/ADO can render their native rich
  // formats (D-15). If the user edits, we send the edited string.
  const initialDescription = defaultValues?.description;
  const isInitialDescriptionDoc = isTiptapDocValue(initialDescription);
  const initialMarkdownPreview = useMemo(() => {
    if (isInitialDescriptionDoc) {
      try {
        return tiptapToMarkdown(initialDescription);
      } catch (err) {
        console.error("Failed to render TipTap doc to markdown preview", err);
        return "";
      }
    }
    return typeof initialDescription === "string" ? initialDescription : "";
  }, [initialDescription, isInitialDescriptionDoc]);

  // Stable ref to the original doc — used at submit to decide whether to
  // restore the doc shape.
  const originalDocRef = useRef<TiptapDocValue | null>(
    isInitialDescriptionDoc ? (initialDescription as TiptapDocValue) : null
  );

  // What the rich text editor starts from and, once the user types, holds.
  const initialDescriptionDoc = useMemo<JSONContent>(
    () =>
      isInitialDescriptionDoc
        ? (initialDescription as JSONContent)
        : markdownToDescriptionDoc(
            typeof initialDescription === "string" ? initialDescription : ""
          ),
    [initialDescription, isInitialDescriptionDoc]
  );
  const descriptionDocRef = useRef<JSONContent>(initialDescriptionDoc);
  const [descriptionEditorKey, setDescriptionEditorKey] = useState(0);
  const readDescriptionDoc = useCallback(() => descriptionDocRef.current, []);
  const replaceDescriptionDoc = useCallback((doc: JSONContent) => {
    descriptionDocRef.current = doc;
    setDescriptionEditorKey((key) => key + 1);
  }, []);

  const form = useForm<CreateIssueFormValues>({
    resolver: standardSchemaResolver(createIssueSchema) as any,
    defaultValues: {
      title: defaultValues?.title || "",
      description: initialMarkdownPreview,
      priority: defaultValues?.priority || "medium",
      issueType: defaultValues?.issueType || undefined,
      externalId: defaultValues?.externalId || "",
      customFields: {},
    },
  });

  // ZenStack hook for creating issues
  const createIssue = useClientQueries(schema).issue.useCreate();

  // Fetch project integrations
  const { data: projectIntegrations } = useClientQueries(
    schema
  ).projectIntegration.useFindMany({
    where: {
      projectId,
      isActive: true,
    },
    include: {
      integration: true,
    },
  });

  const activeIntegration = projectIntegrations?.[0];
  const integrationId = activeIntegration?.integrationId;

  const trackerMilestoneIntegrationId = trackerMilestone?.integrationId;
  const trackerMilestoneExternalId = trackerMilestone?.externalId;
  const suggestedMilestone = useMemo(() => {
    if (
      !trackerMilestoneExternalId ||
      trackerMilestoneIntegrationId !== integrationId
    ) {
      return null;
    }
    return (
      trackerMetadata?.milestones.find(
        (milestone) => milestone.externalId === trackerMilestoneExternalId
      )?.id ?? null
    );
  }, [
    trackerMetadata,
    trackerMilestoneExternalId,
    trackerMilestoneIntegrationId,
    integrationId,
  ]);
  const selectedMilestone =
    milestoneChoice === undefined ? suggestedMilestone : milestoneChoice;

  // Fetch active IntegrationProject records for multi-project support (D-09, D-10)
  const { data: integrationProjects } = useClientQueries(
    schema
  ).integrationProject.useFindMany(
    {
      where: {
        projectIntegrationId: activeIntegration?.id || "",
        isActive: true,
      },
      orderBy: [{ isDefault: "desc" }, { externalProjectName: "asc" }],
    },
    {
      enabled: !!activeIntegration?.id,
    }
  );

  // Track which IntegrationProject the user has selected for issue creation
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    null
  );

  // Auto-select default project when dialog opens or integrationProjects loads.
  // Also resets selection when dialog closes.
  useEffect(() => {
    if (!open) {
      setSelectedProjectId(null);
      return;
    }
    if (
      integrationProjects &&
      integrationProjects.length > 0 &&
      !selectedProjectId
    ) {
      const defaultProject =
        integrationProjects.find((ip) => ip.isDefault) ||
        integrationProjects[0];
      setSelectedProjectId(defaultProject.id);
    }
  }, [open, integrationProjects, selectedProjectId]);

  // Derive the selected project record
  const selectedProject = useMemo(() => {
    if (!integrationProjects || integrationProjects.length === 0) return null;
    return (
      integrationProjects.find((ip) => ip.id === selectedProjectId) || null
    );
  }, [integrationProjects, selectedProjectId]);

  // The effective project key for API calls — from IntegrationProject when available,
  // falling back to legacy config fields for backward compatibility
  const effectiveProjectKey = useMemo(() => {
    if (selectedProject) {
      return (
        selectedProject.externalProjectKey ||
        selectedProject.externalProjectId ||
        ""
      );
    }
    // Backward compat: fall back to config when no IntegrationProject records exist
    const config = (activeIntegration?.config as Record<string, any>) || {};
    return config.externalProjectKey || config.externalProjectId || "";
  }, [selectedProject, activeIntegration]);

  // Check if this is a Simple URL integration
  const isSimpleUrlIntegration =
    activeIntegration?.integration?.provider === "SIMPLE_URL";

  // Determine if we should use integration based on project configuration
  // For Simple URL integrations, we always create internal issues
  const useIntegration = !!activeIntegration && !isSimpleUrlIntegration;

  const provider = activeIntegration?.integration?.provider ?? "";
  const { resolvedTheme } = useTheme();
  const darkTheme = isDarkTheme(resolvedTheme);
  const offersMetadata = useIntegration && METADATA_PROVIDERS.has(provider);
  const offersAttachments = useIntegration && takesIssueAttachments(provider);
  const richDescription = useIntegration && writesRichDescription(provider);

  // The project's tracker is known a moment after the form opens. Text typed
  // into the plain box before then moves into the editor.
  const richDescriptionSeededRef = useRef(false);
  useEffect(() => {
    if (!richDescription || richDescriptionSeededRef.current) return;
    richDescriptionSeededRef.current = true;
    const typed = form.getValues("description") ?? "";
    if (typed !== initialMarkdownPreview) {
      replaceDescriptionDoc(markdownToDescriptionDoc(typed));
    }
  }, [richDescription, form, initialMarkdownPreview, replaceDescriptionDoc]);
  const requiresDescription =
    useIntegration && DESCRIPTION_REQUIRED_PROVIDERS.has(provider);
  const sendsPriority = !PRIORITY_LESS_PROVIDERS.has(provider);
  const maxAssignees = MAX_ASSIGNEES_BY_PROVIDER[provider];

  const fetchLabelOptions = useCallback(
    async (query: string, page: number, pageSize: number) =>
      pageOf(
        trackerMetadata?.labels ?? [],
        (label) => label.name,
        query,
        page,
        pageSize
      ),
    [trackerMetadata]
  );

  const fetchAssigneeOptions = useCallback(
    async (query: string, page: number, pageSize: number) =>
      pageOf(
        trackerMetadata?.assignees ?? [],
        (user) => user.name,
        query,
        page,
        pageSize
      ),
    [trackerMetadata]
  );

  // Check if external integration is properly configured
  // Prefer IntegrationProject records; fall back to legacy config check
  const isIntegrationConfigured = useMemo(() => {
    if (!useIntegration || !activeIntegration) return true; // Not using integration or no integration
    if (integrationProjects && integrationProjects.length > 0) return true;
    // Backward compat: check config fields when no IntegrationProject records exist
    const config = activeIntegration.config as Record<string, any>;
    return !!(config?.externalProjectKey || config?.externalProjectId);
  }, [useIntegration, activeIntegration, integrationProjects]);

  // Get default issue type — from selected IntegrationProject when available (per Plan 65-02),
  // falling back to legacy config field for backward compatibility
  const defaultIssueType = useMemo(() => {
    if (selectedProject?.defaultIssueType) {
      return {
        id: selectedProject.defaultIssueType,
        name:
          selectedProject.defaultIssueTypeName ||
          selectedProject.defaultIssueType,
      };
    }
    // Backward compat: read from config when no IntegrationProject records exist
    if (!activeIntegration?.config) return null;
    const config = activeIntegration.config as Record<string, any>;
    if (!config.defaultIssueType) return null;
    return {
      id: config.defaultIssueType,
      name: config.defaultIssueTypeName || config.defaultIssueType,
    };
  }, [selectedProject, activeIntegration?.config]);

  // Trackers whose issue types come with the create metadata have their own
  // type picker; the project's default type starts it off.
  const hasTrackerTypePicker = provider === "GITHUB" || provider === "GITEA";
  const defaultTrackerType = useMemo(() => {
    const id = defaultIssueType?.id;
    if (!id) return null;
    return trackerMetadata?.issueTypes.some((type) => type.id === id)
      ? id
      : null;
  }, [defaultIssueType, trackerMetadata]);
  const selectedTrackerType =
    trackerTypeChoice === undefined ? defaultTrackerType : trackerTypeChoice;

  // The tracker shows a field by default on the issue types it is pinned
  // to. One with a value stays in view so nothing is sent unseen.
  const trackerFields = trackerMetadata?.fields ?? EMPTY_FIELDS;
  const shownTrackerFields = useMemo(() => {
    const type = selectedTrackerType ?? NO_ISSUE_TYPE;
    return trackerFields.filter(
      (field) =>
        showAllTrackerFields ||
        (field.pinnedTo ?? []).includes(type) ||
        hasFieldValue(customFieldValues[field.key])
    );
  }, [
    trackerFields,
    selectedTrackerType,
    showAllTrackerFields,
    customFieldValues,
  ]);
  const hiddenTrackerFieldCount =
    trackerFields.length - shownTrackerFields.length;

  const templates = trackerMetadata?.templates ?? EMPTY_TEMPLATES;
  const selectedTemplate =
    templates.find((template) => template.id === templateChoice) ?? null;

  // Choosing a template presets what the tracker presets: the start of the
  // title and body, and the labels, assignees and type the template names.
  const applyTemplate = useCallback(
    (template: IssueTemplate | null) => {
      const applied = appliedTemplateRef.current;

      const ownTitle = withoutPrefix(
        form.getValues("title") ?? "",
        applied.title
      );
      const title = template?.title ?? "";
      form.setValue(
        "title",
        ownTitle.startsWith(title) ? ownTitle : title + ownTitle
      );

      const body = (template?.body ?? "").replace(/\n+$/, "");
      if (richDescription) {
        const blocks = body
          ? (markdownToDescriptionDoc(body).content ?? [])
          : [];
        replaceDescriptionDoc(
          withTemplateBlocks(descriptionDocRef.current, applied.blocks, blocks)
        );
        appliedTemplateRef.current = { title, body: "", blocks };
      } else {
        const ownText = withoutPrefix(
          form.getValues("description") ?? "",
          applied.body
        );
        const bodyPrefix = body && ownText ? `${body}\n\n` : body;
        form.setValue(
          "description",
          body && ownText.startsWith(body) ? ownText : bodyPrefix + ownText
        );
        appliedTemplateRef.current = { title, body: bodyPrefix, blocks: [] };
      }

      if (template) {
        const lower = (names: string[]) =>
          new Set(names.map((name) => name.toLowerCase()));
        const labelNames = lower(template.labels);
        setSelectedLabels(
          (trackerMetadata?.labels ?? []).filter((label) =>
            labelNames.has(label.name.toLowerCase())
          )
        );
        const logins = lower(template.assignees);
        setSelectedAssignees(
          (trackerMetadata?.assignees ?? [])
            .filter((user) => logins.has(user.name.toLowerCase()))
            .slice(0, maxAssignees)
        );
        const wanted = template.issueType?.toLowerCase();
        const type = trackerMetadata?.issueTypes.find(
          (candidate) => candidate.name.toLowerCase() === wanted
        );
        if (type) setTrackerTypeChoice(type.id);
      }

      setTemplateChoice(template?.id ?? null);
      setTemplateValues(
        template?.form ? initialIssueFormValues(template.form) : {}
      );
      setTemplateMissing([]);
    },
    [
      form,
      trackerMetadata,
      maxAssignees,
      richDescription,
      replaceDescriptionDoc,
    ]
  );

  // A project that turns blank issues off starts on its first template.
  useEffect(() => {
    if (!open || !trackerMetadata || !integrationId) return;
    if (trackerMetadata.blankIssuesEnabled) return;
    if (trackerMetadata.templates.length === 0) return;
    const key = `${integrationId}:${effectiveProjectKey}`;
    if (autoTemplateKeyRef.current === key) return;
    autoTemplateKeyRef.current = key;
    applyTemplate(trackerMetadata.templates[0]);
  }, [
    open,
    trackerMetadata,
    integrationId,
    effectiveProjectKey,
    applyTemplate,
  ]);

  // Check authentication status
  const checkAuth = useCallback(async () => {
    if (!integrationId) return { authenticated: false };

    try {
      const response = await apiFetch(
        `/api/integrations/${integrationId}/auth/check`
      );
      const data = await response.json();
      return data;
    } catch (error) {
      console.error("Auth check failed:", error);
      return { authenticated: false };
    }
  }, [integrationId]);

  const fetchIssueTypes = useCallback(
    async (query: string, page: number, pageSize: number) => {
      if (!activeIntegration) return [];

      try {
        const projectScope =
          PROJECT_SCOPED_TYPE_PROVIDERS.has(provider) && effectiveProjectKey
            ? `?projectKey=${encodeURIComponent(effectiveProjectKey)}`
            : "";
        const response = await apiFetch(
          `/api/integrations/${activeIntegration.integrationId}/issue-types${projectScope}`
        );
        if (response.ok) {
          const data = await response.json();
          const issueTypes = data.issueTypes || [];

          // Filter by query if provided
          const filtered = query
            ? issueTypes.filter((type: any) =>
                type.name.toLowerCase().includes(query.toLowerCase())
              )
            : issueTypes;

          // Paginate results
          const start = page * pageSize;
          const end = start + pageSize;
          return {
            results: filtered.slice(start, end),
            total: filtered.length,
          };
        } else if (response.status === 401) {
          const errorData = await response.json();
          setAuthError(errorData.authUrl || "Authentication required");
        }
      } catch (error) {
        console.error("Failed to fetch issue types:", error);
      }
      return { results: [], total: 0 };
    },
    [activeIntegration, provider, effectiveProjectKey]
  );

  // Check authentication on mount for external integrations
  useEffect(() => {
    const checkAuthStatus = async () => {
      if (!useIntegration || !activeIntegration) return;

      setIsCheckingAuth(true);
      try {
        const authStatus = await checkAuth();
        if (!authStatus.authenticated) {
          setAuthError(authStatus.authUrl || "Authentication required");
        }
      } catch (error) {
        console.error("Auth check failed:", error);
      } finally {
        setIsCheckingAuth(false);
      }
    };

    void checkAuthStatus();
  }, [useIntegration, activeIntegration, checkAuth]);

  // The Authenticate button opens the OAuth flow in a popup that lands on
  // /integrations/auth-complete, which posts back here — clear the
  // auth-required state so the user can continue without reopening the dialog.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (isIntegrationAuthCompleteMessage(event) && event.data.success) {
        setAuthError(null);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Fetch issue type fields when issue type changes
  const fetchIssueTypeFields = useCallback(async () => {
    if (!selectedIssueType || !activeIntegration) return;

    setLoadingFields(true);
    try {
      const response = await apiFetch(
        `/api/integrations/${activeIntegration.integrationId}/issue-type-fields?issueTypeId=${selectedIssueType.id}&projectKey=${encodeURIComponent(effectiveProjectKey)}`
      );
      if (response.ok) {
        const data = await response.json();
        const fields: any[] = data.fields || [];
        setIssueTypeFields(fields);
        const defaults = Object.fromEntries(
          fields
            .filter((field) => field.defaultValue !== undefined)
            .map((field) => [field.key, field.defaultValue])
        );
        if (Object.keys(defaults).length > 0) {
          setCustomFieldValues((prev) => ({ ...defaults, ...prev }));
        }
      }
    } catch (error) {
      console.error("Failed to fetch issue type fields:", error);
    } finally {
      setLoadingFields(false);
    }
  }, [selectedIssueType, activeIntegration, effectiveProjectKey]);

  // Fetch fields when issue type changes
  useEffect(() => {
    if (selectedIssueType) {
      void fetchIssueTypeFields();
    }
  }, [selectedIssueType, fetchIssueTypeFields]);

  // Set default issue type when dialog opens
  useEffect(() => {
    if (defaultIssueType && !isDefaultSet && open && !hasTrackerTypePicker) {
      setSelectedIssueType(defaultIssueType);
      setIsDefaultSet(true);
    }
  }, [defaultIssueType, isDefaultSet, open, hasTrackerTypePicker]);

  // Reset default flag when dialog closes
  useEffect(() => {
    if (!open) {
      setIsDefaultSet(false);
      setSelectedIssueType(null);
      setIssueTypeFields([]);
      setCustomFieldValues({});
      setTrackerMetadata(null);
      setSelectedLabels([]);
      setSelectedAssignees([]);
      setMilestoneChoice(undefined);
      setTrackerTypeChoice(undefined);
      setShowAllTrackerFields(false);
      setTemplateChoice(null);
      setTemplateValues({});
      setTemplateMissing([]);
      autoTemplateKeyRef.current = null;
      setAttachmentFiles([]);
      setAttachmentsResetKey((key) => key + 1);
    }
  }, [open]);

  // Labels, assignees, milestones and types belong to one repository, so a
  // change of target project drops what was picked for the previous one.
  useEffect(() => {
    setSelectedLabels([]);
    setSelectedAssignees([]);
    setMilestoneChoice(undefined);
    setTrackerTypeChoice(undefined);
    setTemplateChoice(null);
    setTemplateValues({});
    setTemplateMissing([]);
  }, [effectiveProjectKey]);

  // Load what the tracker offers on create for the selected project.
  useEffect(() => {
    if (
      !open ||
      !offersMetadata ||
      !integrationId ||
      !effectiveProjectKey ||
      authError ||
      !isIntegrationConfigured
    ) {
      return;
    }

    const cacheKey = `${integrationId}:${effectiveProjectKey}`;
    const cached = metadataCache.get(cacheKey);
    if (cached && Date.now() - cached.at < METADATA_TTL_MS) {
      setTrackerMetadata(cached.data);
      return;
    }

    let cancelled = false;
    setLoadingMetadata(true);
    apiFetch(
      `/api/integrations/${integrationId}/create-metadata?projectKey=${encodeURIComponent(effectiveProjectKey)}`
    )
      .then(async (response) => {
        if (response.status === 401) {
          const errorData = await response.json();
          if (!cancelled) {
            setAuthError(
              errorData.authUrl || errorData.error || "Authentication required"
            );
          }
          return null;
        }
        if (!response.ok) {
          return null;
        }
        const body = await response.json();
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return null;
        }
        const data: TrackerCreateMetadata = {
          labels: Array.isArray(body.labels) ? body.labels : [],
          milestones: Array.isArray(body.milestones) ? body.milestones : [],
          assignees: Array.isArray(body.assignees) ? body.assignees : [],
          issueTypes: Array.isArray(body.issueTypes) ? body.issueTypes : [],
          fields: Array.isArray(body.fields) ? body.fields : [],
          templates: Array.isArray(body.templates) ? body.templates : [],
          blankIssuesEnabled: body.blankIssuesEnabled !== false,
        };
        return data;
      })
      .then((data) => {
        if (cancelled || !data) return;
        metadataCache.set(cacheKey, { at: Date.now(), data });
        setTrackerMetadata(data);
      })
      .catch((error) => {
        console.error("Failed to fetch create-issue metadata:", error);
      })
      .finally(() => {
        if (!cancelled) setLoadingMetadata(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    open,
    offersMetadata,
    integrationId,
    effectiveProjectKey,
    authError,
    isIntegrationConfigured,
  ]);

  const onSubmit = async (values: CreateIssueFormValues) => {
    setIsCreating(true);
    setAuthError(null);

    try {
      let issue;
      let filesNotAttached: string[] = [];

      if (isSimpleUrlIntegration && activeIntegration) {
        // Ensure we have a valid session
        if (!session?.user?.id) {
          throw new Error("Authentication required");
        }

        // Simple URL link-outs require the issue ID as externalId
        const externalId = values.externalId?.trim();
        if (!externalId) {
          form.setError("externalId", {
            message: t("common.errors.fieldRequired"),
          });
          setIsCreating(false);
          return;
        }

        const createData: any = {
          name: externalId,
          title: values.title,
          externalId,
          description: values.description || "",
          status: "open",
          priority: values.priority || "medium",
          project: {
            connect: { id: projectId },
          },
          integration: {
            connect: { id: activeIntegration.integrationId },
          },
          createdBy: {
            connect: { id: session?.user?.id },
          },
        };

        // Add entity linking information - these are many-to-many relationships
        if (entityType && entityId) {
          switch (entityType) {
            case "testCase":
              // `Issue.repositoryCases` does not exist in the v3 schema; the
              // case link is the explicit `caseIssues` join
              // (RepositoryCaseIssue -> case).
              createData.caseIssues = {
                create: [{ caseId: entityId }],
              };
              break;
            case "session":
              createData.sessions = {
                connect: [{ id: entityId }],
              };
              break;
            case "sessionResult":
              createData.sessionResults = {
                connect: [{ id: entityId }],
              };
              break;
            case "testRun":
              createData.testRuns = {
                connect: [{ id: entityId }],
              };
              break;
            case "testRunResult":
              createData.testRunResults = {
                connect: [{ id: entityId }],
              };
              break;
            case "testRunStepResult":
              createData.testRunStepResults = {
                connect: [{ id: entityId }],
              };
              break;
            case "failureSignature":
              // Explicit FailureSignatureIssue join (failure triage).
              createData.failureSignatures = {
                create: [{ signatureId: entityId }],
              };
              break;
          }
        }

        issue = await createIssue.mutateAsync({
          data: createData,
          include: {
            integration: {
              select: {
                id: true,
                name: true,
                provider: true,
              },
            },
            project: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        });
      } else if (!useIntegration || !activeIntegration) {
        // Create internal issue without integration using ZenStack hook
        if (!session?.user?.id) {
          throw new Error("Authentication required");
        }

        const createData: any = {
          name: values.title,
          title: values.title,
          description: values.description || "",
          status: "open",
          priority: values.priority || "medium",
          project: {
            connect: { id: projectId },
          },
          createdBy: {
            connect: { id: session.user.id },
          },
        };

        // Add entity linking information - these are many-to-many relationships
        if (entityType && entityId) {
          switch (entityType) {
            case "testCase":
              // `Issue.repositoryCases` does not exist in the v3 schema; the
              // case link is the explicit `caseIssues` join
              // (RepositoryCaseIssue -> case).
              createData.caseIssues = {
                create: [{ caseId: entityId }],
              };
              break;
            case "session":
              createData.sessions = {
                connect: [{ id: entityId }],
              };
              break;
            case "sessionResult":
              createData.sessionResults = {
                connect: [{ id: entityId }],
              };
              break;
            case "testRun":
              createData.testRuns = {
                connect: [{ id: entityId }],
              };
              break;
            case "testRunResult":
              createData.testRunResults = {
                connect: [{ id: entityId }],
              };
              break;
            case "testRunStepResult":
              createData.testRunStepResults = {
                connect: [{ id: entityId }],
              };
              break;
            case "failureSignature":
              // Explicit FailureSignatureIssue join (failure triage).
              createData.failureSignatures = {
                create: [{ signatureId: entityId }],
              };
              break;
          }
        }

        issue = await createIssue.mutateAsync({
          data: createData,
        });
      } else {
        // Use existing external integration logic for other providers (JIRA, GitHub, etc.)
        const endpoint = `/api/integrations/${activeIntegration.integrationId}/create-issue`;

        // The rich text editor's doc goes to the tracker as it is and the
        // adapter converts it to the tracker's format.
        const richDoc = richDescription ? descriptionDocRef.current : null;
        const hasRichText = !!richDoc && !isTiptapEmpty(richDoc);
        const descriptionText = richDoc
          ? hasRichText
            ? tiptapToMarkdown(richDoc)
            : ""
          : (values.description ?? "");

        if (
          requiresDescription &&
          (richDoc ? !hasRichText : !descriptionText.trim())
        ) {
          form.setError("description", {
            message: t("common.errors.fieldRequired"),
          });
          return;
        }

        // INT-05: if the dialog was opened with a TipTap doc and the user
        // did NOT edit the textarea (its current value still equals the
        // markdown preview produced from that doc), send the ORIGINAL doc
        // so the adapter converts what the result built. If the user
        // edited, send the edited string (their changes win).
        // An issue form's answers are the body; what the description box
        // holds follows them.
        let formBody: string | null = null;
        if (selectedTemplate?.form) {
          const missing = missingIssueFormFields(
            selectedTemplate.form,
            templateValues
          );
          if (missing.length > 0) {
            setTemplateMissing(missing);
            document
              .querySelector(`[data-testid="template-field-${missing[0]}"]`)
              ?.scrollIntoView?.({ block: "center" });
            return;
          }
          formBody = renderIssueFormBody(selectedTemplate.form, templateValues);
        }

        const submittedDescription: any =
          formBody !== null
            ? [formBody, descriptionText.trim()].filter(Boolean).join("\n\n")
            : richDoc
              ? hasRichText
                ? richDoc
                : ""
              : originalDocRef.current &&
                  values.description === initialMarkdownPreview
                ? originalDocRef.current
                : values.description;

        const payload: any = {
          projectId: projectId.toString(),
          title: values.title,
          description: submittedDescription,
          priority: sendsPriority ? values.priority : undefined,
          // A repository's fields belong to its owner, so values entered
          // for another repository are left behind.
          customFields: offersMetadata
            ? Object.fromEntries(
                trackerFields
                  .filter((field) =>
                    hasFieldValue(customFieldValues[field.key])
                  )
                  .map((field) => [field.key, customFieldValues[field.key]])
              )
            : customFieldValues,
          // Include internal TestPlanIt project ID for database storage
          testplanitProjectId: projectId,
        };

        // Use the effective project key — from selected IntegrationProject when available,
        // falling back to config fields for backward compatibility
        payload.projectId = effectiveProjectKey;
        // The full external ID (e.g. GitHub's owner/repo) when it differs
        // from the key, so adapters can address the exact project.
        const externalProjectId =
          selectedProject?.externalProjectId ||
          (activeIntegration?.config as Record<string, any> | null)
            ?.externalProjectId;
        if (externalProjectId && externalProjectId !== effectiveProjectKey) {
          payload.externalProjectId = externalProjectId;
        }
        // Use the selected issue type (only for providers that support it)
        if (selectedIssueType) {
          payload.issueType = selectedIssueType.id;
        } else if (activeIntegration.integration?.provider === "JIRA") {
          // Jira requires an issue type; fall back to the id its default
          // scheme gives the first standard type. Other trackers pick their
          // own default when none is sent.
          payload.issueType = "10001";
        }

        if (offersMetadata) {
          if (selectedLabels.length > 0) {
            payload.labels = selectedLabels.map((label) => label.name);
          }
          if (selectedAssignees.length > 0) {
            payload.assigneeIds = selectedAssignees.map((user) => user.id);
          }
          if (selectedMilestone) {
            payload.milestone = selectedMilestone;
          }
          if (selectedTrackerType) {
            payload.issueType = selectedTrackerType;
          }
        }

        // Add entity linking information
        if (entityType && entityId) {
          switch (entityType) {
            case "testCase":
              payload.testCaseId = entityId.toString();
              break;
            case "session":
              payload.sessionId = entityId.toString();
              break;
            case "testRun":
              payload.testRunId = entityId.toString();
              break;
            case "testRunResult":
              payload.testRunResultId = entityId.toString();
              break;
            case "testRunStepResult":
              payload.testRunStepResultId = entityId.toString();
              break;
            case "failureSignature":
              payload.failureSignatureId = entityId.toString();
              break;
          }
        }

        if (offersAttachments && attachmentFiles.length > 0) {
          if (attachmentFiles.length > MAX_ISSUE_FORM_ATTACHMENTS) {
            throw new Error(
              t("issues.tooManyAttachments", {
                max: MAX_ISSUE_FORM_ATTACHMENTS,
              })
            );
          }
          if (!session?.user?.id) {
            throw new Error("Authentication required");
          }
          const uploadPrefix = issueFormAttachmentPrefix(
            projectId,
            session.user.id
          );
          try {
            payload.attachments = await Promise.all(
              attachmentFiles.map(async (file) => ({
                url: await fetchSignedUrl(
                  file,
                  "/api/get-attachment-url/",
                  uploadPrefix
                ),
                name: file.name,
              }))
            );
          } catch (error) {
            console.error("Failed to upload issue attachments:", error);
            throw new Error(t("requirements.attachments.uploadFailed"));
          }
        }

        const response = await apiFetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        });

        if (response.status === 401) {
          const errorData = await response.json();
          setAuthError(
            errorData.authUrl || errorData.error || errorData.message
          );
          return;
        }

        if (!response.ok) {
          const error = await response.json();
          // Check if it's an authentication issue
          if (
            error.message &&
            error.message.includes("authentication required")
          ) {
            setAuthError(error.message);
            return;
          }
          const summary =
            error.error || error.message || "Failed to create issue";
          throw new Error(
            error.details ? `${summary}: ${error.details}` : summary
          );
        }

        issue = await response.json();
        if (Array.isArray(issue?.attachmentFailures)) {
          filesNotAttached = issue.attachmentFailures;
        }
      }

      if (filesNotAttached.length > 0) {
        toast.warning(t("issues.created"), {
          description: t("issues.createdAttachmentsFailed", {
            count: filesNotAttached.length,
            names: filesNotAttached.join(", "),
          }),
          duration: 15000,
        });
      } else {
        toast.success(t("issues.created"), {
          description:
            useIntegration && activeIntegration
              ? t("issues.createdInExternal", {
                  provider: providerDisplayName(
                    activeIntegration.integration.provider
                  ),
                })
              : isSimpleUrlIntegration
                ? t("issues.createdInternalSimpleUrl")
                : t("issues.createdInternal"),
        });
      }

      onIssueCreated?.(issue);
      onOpenChange(false);
      form.reset();
      replaceDescriptionDoc(initialDescriptionDoc);
      appliedTemplateRef.current = { title: "", body: "", blocks: [] };
      setCustomFieldValues({});
    } catch (error: any) {
      toast.error(t("common.errors.error"), {
        description: error.message || t("issues.createError"),
      });
    } finally {
      setIsCreating(false);
    }
  };

  const handleAuthenticate = (authUrl: string) => {
    // Open OAuth window
    const width = 600;
    const height = 700;
    const left = window.screen.width / 2 - width / 2;
    const top = window.screen.height / 2 - height / 2;

    window.open(
      authUrl,
      "_blank",
      `width=${width},height=${height},left=${left},top=${top}`
    );
  };

  // Extra fields the tracker defines: long text goes with the description,
  // everything else with the pickers.
  const shortTrackerFields = shownTrackerFields.filter(
    (field) => !isLeftField(field)
  );
  const shortIssueTypeFields = issueTypeFields.filter(
    (field) => !isLeftField(field)
  );
  const leftFields = [
    ...shownTrackerFields.filter(isLeftField),
    ...(loadingFields ? [] : issueTypeFields.filter(isLeftField)),
  ];

  const renderField = (field: any) => {
    // Handle different field types
    if (field.input === "multiselect") {
      return (
        <MultiChoiceField
          name={field.name}
          options={field.allowedValues ?? EMPTY_OPTIONS}
          value={customFieldValues[field.key] ?? EMPTY_SELECTION}
          onChange={(next) =>
            setCustomFieldValues((prev) => ({ ...prev, [field.key]: next }))
          }
        />
      );
    } else if (field.input === "date") {
      return (
        <Input
          id={field.key}
          type="date"
          value={customFieldValues[field.key] || ""}
          onChange={(e) =>
            setCustomFieldValues((prev) => ({
              ...prev,
              [field.key]: e.target.value,
            }))
          }
        />
      );
    } else if (field.input === "richtext") {
      // The value is the editor's doc, which the adapter converts to the
      // tracker's format. Nothing typed counts as no value.
      return (
        <RichTextField
          testId={`tracker-field-editor-${field.key}`}
          className={FIELD_EDITOR_HEIGHT}
          initialDoc={() => richFieldDoc(customFieldValues[field.key])}
          onChange={(doc) =>
            setCustomFieldValues((prev) => {
              const current = prev[field.key];
              // The editor reports its content once it has loaded it. A
              // default nobody changed stays the text the tracker gave.
              if (
                typeof current === "string" &&
                tiptapToMarkdown(richFieldDoc(current)) ===
                  tiptapToMarkdown(doc)
              ) {
                return prev;
              }
              const empty = isTiptapEmpty(doc);
              if (empty && !hasFieldValue(current)) return prev;
              return { ...prev, [field.key]: empty ? "" : doc };
            })
          }
          projectId={projectId}
          allowMedia={false}
          label={field.name}
        />
      );
    } else if (field.input === "textarea") {
      return (
        <Textarea
          id={field.key}
          value={customFieldValues[field.key] || ""}
          onChange={(e) =>
            setCustomFieldValues((prev) => ({
              ...prev,
              [field.key]: e.target.value,
            }))
          }
        />
      );
    } else if (field.allowedValues && field.allowedValues.length > 0) {
      // Dropdown field
      return (
        <Select
          value={customFieldValues[field.key] || ""}
          onValueChange={(value) =>
            setCustomFieldValues((prev) => {
              if (value !== NONE_VALUE) {
                return { ...prev, [field.key]: value };
              }
              const { [field.key]: _cleared, ...rest } = prev;
              return rest;
            })
          }
        >
          <SelectTrigger>
            <SelectValue placeholder={`Select ${field.name}`} />
          </SelectTrigger>
          <SelectContent>
            {!field.required && (
              <SelectItem value={NONE_VALUE}>
                {t("common.access.none")}
              </SelectItem>
            )}
            {field.allowedValues.map((option: any) => (
              <SelectItem
                key={option.id || option.value}
                value={option.id || option.value}
              >
                {option.name || option.value}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    } else if (field.schema?.type === "array") {
      // Multi-select or tags field
      return (
        <Input
          id={field.key}
          placeholder={`Enter ${field.name} (comma-separated)`}
          value={customFieldValues[field.key]?.join(", ") || ""}
          onChange={(e) => {
            const values = e.target.value
              .split(",")
              .map((v) => v.trim())
              .filter((v) => v);
            setCustomFieldValues((prev) => ({ ...prev, [field.key]: values }));
          }}
        />
      );
    } else if (field.schema?.type === "number") {
      // Number field
      return (
        <Input
          id={field.key}
          type="number"
          value={customFieldValues[field.key] ?? ""}
          onChange={(e) =>
            setCustomFieldValues((prev) => ({
              ...prev,
              [field.key]: e.target.value ? Number(e.target.value) : null,
            }))
          }
        />
      );
    } else {
      // Default to text input
      return (
        <Input
          id={field.key}
          value={customFieldValues[field.key] || ""}
          onChange={(e) =>
            setCustomFieldValues((prev) => ({
              ...prev,
              [field.key]: e.target.value,
            }))
          }
        />
      );
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* With a tracker the form fills most of the window once the tracker's
          fields have loaded, so the dialog keeps one height and does not
          open small and then grow; the second row takes what the header
          leaves. An issue kept in TestPlanIt has a short form. */}
      <DialogContent
        className={cn(
          "sm:max-w-[600px] lg:max-w-6xl",
          useIntegration && "min-h-[90vh] grid-rows-[auto_1fr]"
        )}
      >
        <DialogHeader>
          <DialogTitle>{t("issues.createIssue")}</DialogTitle>
          <DialogDescription>
            {activeIntegration && !isSimpleUrlIntegration
              ? t("issues.createIssueDescriptionWithIntegration", {
                  provider: activeIntegration.integration.name,
                })
              : isSimpleUrlIntegration
                ? t("issues.createIssueDescriptionSimpleUrl")
                : t("issues.createIssueDescription")}
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form
            onSubmit={(e) => {
              // This dialog is portaled but remains a React descendant of the
              // page's edit form (e.g. repository case details). React events
              // bubble through the portal up the React tree, so without this the
              // inner submit also triggers the outer form's onSubmit. Stop it
              // here so "Create" only creates the issue.
              e.stopPropagation();
              void form.handleSubmit(onSubmit as any)(e);
            }}
            className="flex flex-col space-y-4"
          >
            {/* Removed integration status display - was causing rendering issues */}

            {authError && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>{t("issues.authenticationRequired")}</AlertTitle>
                <AlertDescription className="flex items-center justify-between">
                  <span>{t("issues.authRequiredDescription")}</span>
                  {(authError.startsWith("http") ||
                    authError.startsWith("/")) && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleAuthenticate(authError)}
                    >
                      {t("issues.authenticate")}
                      <ExternalLink className="ms-2 h-4 w-4" />
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            )}

            {/* Check if external integration is configured */}
            {useIntegration &&
              activeIntegration &&
              !authError &&
              !isIntegrationConfigured && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertTitle>
                    {t("issues.integrationNotConfigured")}
                  </AlertTitle>
                  <AlertDescription>
                    {t("issues.integrationNotConfiguredDescription")}
                  </AlertDescription>
                </Alert>
              )}

            {/* What the issue says takes the wider column, on the left; where
                and how it is filed, and its attachments, take the rest. One
                column on a narrow window. */}
            <div
              className="grid gap-6 lg:grid-cols-[3fr_2fr] lg:has-[>div:last-child:empty]:grid-cols-1"
              data-testid="create-issue-columns"
            >
              <div className="min-w-0 space-y-4">
                <FormField
                  control={form.control as any}
                  name="title"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {t("common.fields.title")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                      </FormLabel>
                      <FormControl>
                        <Input {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {selectedTemplate?.form && (
                  <IssueTemplateForm
                    form={selectedTemplate.form}
                    values={templateValues}
                    missing={templateMissing}
                    disabled={isCreating}
                    onChange={(id, value) => {
                      setTemplateValues((prev) => ({ ...prev, [id]: value }));
                      setTemplateMissing((prev) =>
                        prev.filter((missingId) => missingId !== id)
                      );
                    }}
                  />
                )}

                <FormField
                  control={form.control as any}
                  name="description"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {t("common.fields.description")}
                        {requiresDescription && (
                          <sup>
                            <Asterisk className="h-3 w-3 text-destructive" />
                          </sup>
                        )}
                      </FormLabel>
                      {isInitialDescriptionDoc && (
                        <p
                          data-testid="iteration-context-hint"
                          className="text-xs text-muted-foreground"
                        >
                          {t("issues.iterationContextHint")}
                        </p>
                      )}
                      <FormControl>
                        {richDescription ? (
                          <RichTextField
                            key={descriptionEditorKey}
                            testId="issue-description-editor"
                            className={DESCRIPTION_EDITOR_HEIGHT}
                            initialDoc={readDescriptionDoc}
                            onChange={(doc) => {
                              descriptionDocRef.current = doc;
                              form.clearErrors("description");
                            }}
                            projectId={projectId}
                            // A file in the editor reaches the tracker as an
                            // attachment, which needs the doc itself to be
                            // sent: an issue form sends its answers as text.
                            allowMedia={
                              offersAttachments && !selectedTemplate?.form
                            }
                            label={t("common.fields.description")}
                            placeholder={t("issues.enterDescription")}
                          />
                        ) : (
                          <Textarea {...field} rows={12} />
                        )}
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/* A long-text field is part of what the issue says, so it
                    sits here with the description, not among the pickers. */}
                {leftFields.map((field) => (
                  <div
                    key={field.key}
                    className="space-y-2"
                    data-testid={`tracker-field-${field.key}`}
                  >
                    <Label htmlFor={field.key} className="flex items-center">
                      {field.name}
                      {field.required && (
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                      )}
                    </Label>
                    {renderField(field)}
                  </div>
                ))}
              </div>
              <div className="min-w-0 space-y-4 empty:hidden lg:border-s lg:ps-6">
                {/* Project selector — only shown when 2+ active IntegrationProject records exist (D-09) */}
                {useIntegration &&
                  activeIntegration &&
                  !authError &&
                  integrationProjects &&
                  integrationProjects.length >= 2 && (
                    <div className="space-y-2">
                      <Label>{t("common.fields.project")}</Label>
                      <Select
                        value={selectedProjectId || ""}
                        onValueChange={(value) => setSelectedProjectId(value)}
                      >
                        <SelectTrigger>
                          <SelectValue
                            placeholder={t("common.aria.selectProject")}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {integrationProjects.map((ip) => (
                            <SelectItem key={ip.id} value={ip.id}>
                              {ip.externalProjectName} {"("}
                              {ip.externalProjectKey}
                              {")"}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                {/* Only show issue type selector for providers that support it (not GitHub) */}
                {useIntegration &&
                  activeIntegration &&
                  !authError &&
                  !hasTrackerTypePicker &&
                  isIntegrationConfigured && (
                    <div className="space-y-2">
                      <label className="text-sm font-medium">
                        {t("issues.issueType")}
                      </label>
                      <AsyncCombobox
                        value={selectedIssueType}
                        onValueChange={setSelectedIssueType}
                        fetchOptions={fetchIssueTypes}
                        renderOption={(type) => type.name}
                        getOptionValue={(type) => type.id}
                        placeholder={t("issues.selectIssueType")}
                        className="w-full"
                        showTotal
                      />
                    </div>
                  )}

                {isSimpleUrlIntegration && (
                  <FormField
                    control={form.control as any}
                    name="externalId"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="inline-flex items-center gap-0.5">
                          {t("common.fields.id")}
                          <sup>
                            <Asterisk className="h-3 w-3 text-destructive" />
                          </sup>
                        </FormLabel>
                        <FormControl>
                          <Input
                            {...field}
                            placeholder={t(
                              "common.placeholders.issueIdExample"
                            )}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                {offersMetadata &&
                  !authError &&
                  isIntegrationConfigured &&
                  templates.length > 0 && (
                    <div className="space-y-2">
                      <Label htmlFor="tracker-template">
                        {t("common.fields.template")}
                      </Label>
                      <Select
                        value={templateChoice ?? NONE_VALUE}
                        onValueChange={(value) =>
                          applyTemplate(
                            templates.find(
                              (template) => template.id === value
                            ) ?? null
                          )
                        }
                      >
                        <SelectTrigger
                          id="tracker-template"
                          data-testid="tracker-template-select"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {trackerMetadata?.blankIssuesEnabled !== false && (
                            <SelectItem value={NONE_VALUE}>
                              {t("common.access.none")}
                            </SelectItem>
                          )}
                          {templates.map((template) => (
                            <SelectItem key={template.id} value={template.id}>
                              {template.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {selectedTemplate?.description && (
                        <p className="text-xs text-muted-foreground">
                          {selectedTemplate.description}
                        </p>
                      )}
                    </div>
                  )}

                {offersMetadata && !authError && isIntegrationConfigured && (
                  <div
                    className="space-y-4"
                    data-testid="tracker-create-fields"
                  >
                    {trackerMetadata &&
                      trackerMetadata.issueTypes.length > 0 && (
                        <div className="space-y-2">
                          <Label htmlFor="tracker-issue-type">
                            {t("issues.issueType")}
                          </Label>
                          <Select
                            value={selectedTrackerType ?? NONE_VALUE}
                            onValueChange={(value) =>
                              setTrackerTypeChoice(
                                value === NONE_VALUE ? null : value
                              )
                            }
                          >
                            <SelectTrigger
                              id="tracker-issue-type"
                              data-testid="tracker-issue-type-select"
                            >
                              <SelectValue
                                placeholder={t("issues.selectIssueType")}
                              />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={NONE_VALUE}>
                                {t("common.access.none")}
                              </SelectItem>
                              {trackerMetadata.issueTypes.map((type) => (
                                <SelectItem key={type.id} value={type.id}>
                                  {type.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      )}

                    <div className="space-y-2" data-testid="tracker-labels">
                      <Label>
                        {t(
                          "projects.settings.integrations.integration.requirementsConfig.labelsLabel"
                        )}
                      </Label>
                      <MultiAsyncCombobox<
                        TrackerCreateMetadata["labels"][number]
                      >
                        disabled={loadingMetadata}
                        value={selectedLabels}
                        onValueChange={setSelectedLabels}
                        fetchOptions={fetchLabelOptions}
                        renderOption={(label) => (
                          <TrackerLabelBadge
                            name={label.name}
                            color={label.color}
                          />
                        )}
                        getSelectedOptionStyle={(label) =>
                          trackerLabelStyle(label.color, darkTheme)
                        }
                        getOptionValue={(label) => label.id}
                        getOptionLabel={(label) => label.name}
                        placeholder={t(
                          "projects.settings.integrations.integration.requirementsConfig.labelsPlaceholder"
                        )}
                        ariaLabel={t(
                          "projects.settings.integrations.integration.requirementsConfig.labelsLabel"
                        )}
                        className="w-full"
                        hideSelectAll
                      />
                    </div>

                    <div className="space-y-2" data-testid="tracker-assignees">
                      <Label>{t("issues.assignees")}</Label>
                      <MultiAsyncCombobox<
                        TrackerCreateMetadata["assignees"][number]
                      >
                        disabled={loadingMetadata}
                        value={selectedAssignees}
                        onValueChange={(users) =>
                          setSelectedAssignees(users.slice(0, maxAssignees))
                        }
                        fetchOptions={fetchAssigneeOptions}
                        renderOption={(user) => (
                          <span className="flex items-center gap-2">
                            <Avatar
                              image={user.avatarUrl ?? null}
                              alt={user.name}
                              width={20}
                              height={20}
                              showTooltip={false}
                            />
                            <span className="truncate">{user.name}</span>
                          </span>
                        )}
                        renderSelectedOption={(user) => (
                          <span className="flex items-center gap-1">
                            <Avatar
                              image={user.avatarUrl ?? null}
                              alt={user.name}
                              width={16}
                              height={16}
                              showTooltip={false}
                            />
                            <span className="truncate">{user.name}</span>
                          </span>
                        )}
                        getOptionValue={(user) => user.id}
                        getOptionLabel={(user) => user.name}
                        placeholder={t("issues.selectAssignees")}
                        ariaLabel={t("issues.assignees")}
                        className="w-full"
                        hideSelectAll
                      />
                      {maxAssignees !== undefined && (
                        <p className="text-xs text-muted-foreground">
                          {t("issues.assigneesLimit", { max: maxAssignees })}
                        </p>
                      )}
                    </div>

                    <div className="space-y-2">
                      <Label htmlFor="tracker-milestone">
                        {t("common.fields.milestone")}
                      </Label>
                      <Select
                        disabled={loadingMetadata}
                        value={selectedMilestone ?? NONE_VALUE}
                        onValueChange={(value) =>
                          setMilestoneChoice(
                            value === NONE_VALUE ? null : value
                          )
                        }
                      >
                        <SelectTrigger
                          id="tracker-milestone"
                          data-testid="tracker-milestone-select"
                        >
                          <SelectValue
                            placeholder={t("alerts.form.scopePickMilestone")}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE_VALUE}>
                            {t("common.access.none")}
                          </SelectItem>
                          {(trackerMetadata?.milestones ?? []).map(
                            (milestone) => (
                              <SelectItem
                                key={milestone.id}
                                value={milestone.id}
                              >
                                {milestone.title}
                              </SelectItem>
                            )
                          )}
                        </SelectContent>
                      </Select>
                    </div>

                    {shortTrackerFields.map((field) => (
                      <div
                        key={field.key}
                        className="space-y-2"
                        data-testid={`tracker-field-${field.key}`}
                      >
                        <Label htmlFor={field.key}>{field.name}</Label>
                        {renderField(field)}
                      </div>
                    ))}

                    {hiddenTrackerFieldCount > 0 && (
                      <Button
                        type="button"
                        variant="link"
                        className="h-auto p-0"
                        data-testid="tracker-fields-show-all"
                        onClick={() => setShowAllTrackerFields(true)}
                      >
                        {t("issues.showMoreFields", {
                          count: hiddenTrackerFieldCount,
                        })}
                      </Button>
                    )}
                  </div>
                )}

                {["JIRA", "AZURE_DEVOPS"].includes(
                  activeIntegration?.integration?.provider ?? ""
                ) && (
                  <FormField
                    control={form.control as any}
                    name="priority"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t("common.fields.priority")}</FormLabel>
                        <Select
                          onValueChange={field.onChange}
                          value={field.value}
                        >
                          <FormControl>
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="low">
                              {t("common.priority.low")}
                            </SelectItem>
                            <SelectItem value="medium">
                              {t("common.priority.medium")}
                            </SelectItem>
                            <SelectItem value="high">
                              {t("common.priority.high")}
                            </SelectItem>
                            <SelectItem value="urgent">
                              {t("issues.priorityUrgent")}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                {/* Dynamic fields based on issue type */}
                {loadingFields && (
                  <div className="flex items-center justify-center py-4">
                    <Loader2 className="me-2 h-4 w-4 animate-spin" />
                    <span className="text-sm text-muted-foreground">
                      {t("common.loading")}
                    </span>
                  </div>
                )}

                {!loadingFields && shortIssueTypeFields.length > 0 && (
                  <div className="space-y-4">
                    <h4 className="text-sm font-medium">
                      {t("issues.additionalFields")}
                    </h4>
                    {shortIssueTypeFields.map((field) => (
                      <div key={field.key} className="space-y-2">
                        <Label
                          htmlFor={field.key}
                          className="flex items-center"
                        >
                          {field.name}
                          {field.required && (
                            <sup>
                              <Asterisk className="h-3 w-3 text-destructive" />
                            </sup>
                          )}
                        </Label>
                        {renderField(field)}
                      </div>
                    ))}
                  </div>
                )}

                {offersAttachments && !authError && isIntegrationConfigured && (
                  <div
                    className="space-y-2"
                    data-testid="issue-attachments-field"
                  >
                    <Label>{t("common.fields.attachments")}</Label>
                    <UploadAttachments
                      key={attachmentsResetKey}
                      onFileSelect={setAttachmentFiles}
                      disabled={isCreating}
                    />
                  </div>
                )}
              </div>
            </div>

            <DialogFooter sticky data-testid="create-issue-footer">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={isCreating}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                disabled={
                  isCreating || !isIntegrationConfigured || loadingMetadata
                }
              >
                {isCreating && <Loader2 className=" h-4 w-4 animate-spin" />}
                {t("common.actions.create")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
