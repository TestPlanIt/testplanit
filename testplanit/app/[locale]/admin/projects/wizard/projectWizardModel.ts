import { ABANDONED_RUN_MIN_IDLE_MINUTES } from "~/lib/services/abandonedRuns";
import { isValidProjectKey, normalizeProjectKey } from "~/lib/recordKey";
import { workflowIdsForNewProject } from "~/utils/newProjectWorkflows";
import {
  storedValueToWindowPolicy,
  windowPolicyToStoredValue,
  type WindowPolicyMode,
} from "~/utils/windowPolicy";
import type { ProjectsCreateArgs } from "~/zenstack/input";
import { ProjectAccessType } from "~/zenstack/models";

export const WIZARD_SECTIONS = [
  "details",
  "templates",
  "workflows",
  "integrations",
  "rules",
  "features",
  "access",
] as const;

export type WizardSectionId = (typeof WIZARD_SECTIONS)[number];

export const QUARANTINE_PASSES_MIN = 1;
export const QUARANTINE_PASSES_MAX = 100;
const QUARANTINE_PASSES_DEFAULT = 5;

export interface PermissionFormState {
  accessType: string;
  roleId: string | null;
}

export interface ProjectWizardValues {
  name: string;
  key: string;
  iconUrl: string | null;
  note: string;
  isCompleted: boolean;
  completedAt: Date | null;

  selectedTemplates: number[];
  /** Null = the system default template. */
  defaultTemplateId: number | null;

  selectedWorkflows: number[];
  selectedStatuses: number[];
  selectedMilestoneTypes: number[];
  selectedConfigurations: number[];

  selectedIntegration: number | null;
  aiEnabled: boolean;
  /**
   * Null = the system default AI model. Undefined = an existing project that
   * has neither a model of its own nor the system default.
   */
  selectedLlmIntegration: number | null | undefined;
  /** Null = the system default prompt configuration. */
  promptConfigId: string | null;

  reviewWorkflowEnabled: boolean;
  revertWindowMode: WindowPolicyMode;
  revertWindowMinutes: string;
  excludeNotStartedFromRuns: boolean;
  autoLockCompositionOnInProgress: boolean;
  enforceCaseDependencies: boolean;
  abandonedRunMode: WindowPolicyMode;
  abandonedRunMinutes: string;
  /** Null = the first Done state among the project's run workflows. */
  abandonedRunStateId: number | null;
  requireResultFlipJustification: boolean;
  requireIssueOnFailure: boolean;
  editWindowMode: WindowPolicyMode;
  editWindowMinutes: string;

  requirementsEnabled: boolean;
  failureTriageEnabled: boolean;
  failureTriageAutoClassify: boolean;
  quarantineAutoRelease: boolean;
  quarantineAutoReleasePasses: string;
  riskScoringEnabled: boolean;
  quickScriptEnabled: boolean;
  exportTemplateIds: number[];
  defaultExportTemplateId: number | null;

  defaultAccessType: ProjectAccessType;
  /** "NONE" or a role id, the convention the permission tables use. */
  defaultRoleId: string | null;
  assignedUsers: string[];
  userPermissions: Record<string, PermissionFormState>;
  groupPermissions: Record<string, PermissionFormState>;
}

/** The fields the Details section reads and writes. */
export type ProjectDetailsValues = Pick<
  ProjectWizardValues,
  "name" | "key" | "iconUrl" | "note" | "isCompleted" | "completedAt"
>;

/** The fields the Access section reads and writes. */
export type ProjectAccessValues = Pick<
  ProjectWizardValues,
  "defaultAccessType" | "defaultRoleId" | "userPermissions" | "groupPermissions"
>;

export function buildProjectWizardDefaults(input: {
  systemDefaultTemplateId: number | null;
  workflowIds: number[];
  statusIds: number[];
  milestoneTypeIds: number[];
  groupIds: number[];
  creatorId: string | undefined;
}): ProjectWizardValues {
  const userPermissions: Record<string, PermissionFormState> = {};
  if (input.creatorId) {
    userPermissions[input.creatorId] = {
      accessType: "PROJECT_DEFAULT",
      roleId: "NONE",
    };
  }
  const groupPermissions: Record<string, PermissionFormState> = {};
  for (const groupId of input.groupIds) {
    groupPermissions[String(groupId)] = {
      accessType: "PROJECT_DEFAULT",
      roleId: "NONE",
    };
  }

  return {
    name: "",
    key: "",
    iconUrl: null,
    note: "",
    isCompleted: false,
    completedAt: null,

    selectedTemplates:
      input.systemDefaultTemplateId !== null
        ? [input.systemDefaultTemplateId]
        : [],
    defaultTemplateId: null,

    selectedWorkflows: input.workflowIds,
    selectedStatuses: input.statusIds,
    selectedMilestoneTypes: input.milestoneTypeIds,
    selectedConfigurations: [],

    selectedIntegration: null,
    aiEnabled: true,
    selectedLlmIntegration: null,
    promptConfigId: null,

    reviewWorkflowEnabled: false,
    revertWindowMode: "inherit",
    revertWindowMinutes: "",
    excludeNotStartedFromRuns: false,
    autoLockCompositionOnInProgress: false,
    enforceCaseDependencies: false,
    abandonedRunMode: "inherit",
    abandonedRunMinutes: "",
    abandonedRunStateId: null,
    requireResultFlipJustification: false,
    requireIssueOnFailure: false,
    editWindowMode: "inherit",
    editWindowMinutes: "",

    requirementsEnabled: false,
    failureTriageEnabled: true,
    failureTriageAutoClassify: true,
    quarantineAutoRelease: true,
    quarantineAutoReleasePasses: String(QUARANTINE_PASSES_DEFAULT),
    riskScoringEnabled: true,
    quickScriptEnabled: true,
    exportTemplateIds: [],
    defaultExportTemplateId: null,

    defaultAccessType: ProjectAccessType.GLOBAL_ROLE,
    defaultRoleId: "NONE",
    assignedUsers: input.creatorId ? [input.creatorId] : [],
    userPermissions,
    groupPermissions,
  };
}

/** What the instance allows; decides which fields count and how they are capped. */
export interface WizardSystemPolicy {
  recordKeysEnabled: boolean;
  /** System ceiling for the result edit window, in minutes; null = none. */
  editWindowMaxMinutes: number | null;
  /** True when the system has switched result editing off everywhere. */
  editWindowLocked: boolean;
  revertWindowMaxMinutes: number | null;
  revertWindowLocked: boolean;
}

export interface WizardIssue {
  section: WizardSectionId;
  field: keyof ProjectWizardValues;
  /** Full message key; `message` wins when the text is already translated. */
  messageKey?: string;
  message?: string;
  values?: Record<string, string | number>;
}

function parsePasses(text: string): number | null {
  const parsed = Number(text);
  if (
    text.trim() === "" ||
    !Number.isInteger(parsed) ||
    parsed < QUARANTINE_PASSES_MIN ||
    parsed > QUARANTINE_PASSES_MAX
  ) {
    return null;
  }
  return parsed;
}

function isInvalid(value: unknown): value is { invalid: true } {
  return typeof value === "object" && value !== null && "invalid" in value;
}

function storedWindows(
  values: ProjectWizardValues,
  policy: WizardSystemPolicy
) {
  return {
    editWindow: policy.editWindowLocked
      ? null
      : windowPolicyToStoredValue({
          mode: values.editWindowMode,
          minutes: values.editWindowMinutes,
          unit: "seconds",
          maxMinutes: policy.editWindowMaxMinutes,
        }),
    revertWindow: policy.revertWindowLocked
      ? null
      : windowPolicyToStoredValue({
          mode: values.revertWindowMode,
          minutes: values.revertWindowMinutes,
          unit: "seconds",
          maxMinutes: policy.revertWindowMaxMinutes,
        }),
    abandonedRun: windowPolicyToStoredValue({
      mode: values.abandonedRunMode,
      minutes: values.abandonedRunMinutes,
      unit: "minutes",
      minMinutes: ABANDONED_RUN_MIN_IDLE_MINUTES,
    }),
  };
}

interface LiveProjectChecks {
  /** Translated message from the name check, when it refused the name. */
  nameError?: string | null;
  keyTaken?: boolean;
}

export function validateProjectDetails(
  values: ProjectDetailsValues,
  policy: Pick<WizardSystemPolicy, "recordKeysEnabled">,
  live: LiveProjectChecks = {}
): WizardIssue[] {
  const issues: WizardIssue[] = [];

  if (values.name.trim() === "") {
    issues.push({
      section: "details",
      field: "name",
      messageKey: "admin.projects.wizard.errors.nameRequired",
    });
  } else if (live.nameError) {
    issues.push({ section: "details", field: "name", message: live.nameError });
  }

  if (policy.recordKeysEnabled) {
    const key = normalizeProjectKey(values.key);
    if (key !== null && !isValidProjectKey(key)) {
      issues.push({
        section: "details",
        field: "key",
        messageKey: "projects.settings.advanced.recordKey.invalid",
      });
    } else if (key !== null && live.keyTaken) {
      issues.push({
        section: "details",
        field: "key",
        messageKey: "projects.settings.advanced.recordKey.taken",
      });
    }
  }

  return issues;
}

export function validateProjectAccess(
  values: Pick<ProjectAccessValues, "defaultAccessType" | "defaultRoleId">
): WizardIssue[] {
  if (
    values.defaultAccessType === ProjectAccessType.SPECIFIC_ROLE &&
    (!values.defaultRoleId || values.defaultRoleId === "NONE")
  ) {
    return [
      {
        section: "access",
        field: "defaultRoleId",
        messageKey: "admin.projects.wizard.errors.roleRequired",
      },
    ];
  }
  return [];
}

export function validateProjectWizard(
  values: ProjectWizardValues,
  policy: WizardSystemPolicy,
  live: LiveProjectChecks = {}
): WizardIssue[] {
  const issues = validateProjectDetails(values, policy, live);

  if (values.selectedTemplates.length === 0) {
    issues.push({
      section: "templates",
      field: "selectedTemplates",
      messageKey: "admin.projects.wizard.errors.templateRequired",
    });
  }

  if (values.selectedWorkflows.length === 0) {
    issues.push({
      section: "workflows",
      field: "selectedWorkflows",
      messageKey: "admin.projects.wizard.errors.workflowRequired",
    });
  }
  if (values.selectedStatuses.length === 0) {
    issues.push({
      section: "workflows",
      field: "selectedStatuses",
      messageKey: "admin.projects.wizard.errors.statusRequired",
    });
  }

  const windows = storedWindows(values, policy);
  if (isInvalid(windows.revertWindow)) {
    issues.push({
      section: "rules",
      field: "revertWindowMinutes",
      messageKey: "projects.settings.advanced.revertWindow.invalidMinutes",
    });
  }
  if (isInvalid(windows.abandonedRun)) {
    issues.push({
      section: "rules",
      field: "abandonedRunMinutes",
      messageKey: "projects.settings.advanced.abandonedRuns.invalidMinutes",
      values: { min: ABANDONED_RUN_MIN_IDLE_MINUTES },
    });
  }
  if (isInvalid(windows.editWindow)) {
    issues.push({
      section: "rules",
      field: "editWindowMinutes",
      messageKey: "projects.settings.advanced.editWindow.invalidMinutes",
    });
  }

  if (
    values.failureTriageEnabled &&
    values.quarantineAutoRelease &&
    parsePasses(values.quarantineAutoReleasePasses) === null
  ) {
    issues.push({
      section: "features",
      field: "quarantineAutoReleasePasses",
      messageKey: "triage.settings.autoReleasePassesInvalid",
    });
  }

  issues.push(...validateProjectAccess(values));

  return issues;
}

/** The fields that decide whether a problem on the keyed field exists. */
const ISSUE_INPUTS: Partial<
  Record<keyof ProjectWizardValues, (keyof ProjectWizardValues)[]>
> = {
  revertWindowMinutes: ["revertWindowMode", "revertWindowMinutes"],
  abandonedRunMinutes: ["abandonedRunMode", "abandonedRunMinutes"],
  editWindowMinutes: ["editWindowMode", "editWindowMinutes"],
  quarantineAutoReleasePasses: [
    "failureTriageEnabled",
    "quarantineAutoRelease",
    "quarantineAutoReleasePasses",
  ],
  defaultRoleId: ["defaultAccessType", "defaultRoleId"],
};

/**
 * What stops an existing project from being saved: the same rules as for a
 * new one, but only where this edit changed what the rule looks at. A project
 * that already had, say, no status is not held back from an unrelated change.
 */
export function validateProjectEdit(
  initial: ProjectWizardValues,
  values: ProjectWizardValues,
  policy: WizardSystemPolicy,
  live: LiveProjectChecks = {}
): WizardIssue[] {
  return validateProjectWizard(values, policy, live).filter((issue) =>
    (ISSUE_INPUTS[issue.field] ?? [issue.field]).some(
      (field) =>
        JSON.stringify(values[field]) !== JSON.stringify(initial[field])
    )
  );
}

export interface ProjectCreatePlan {
  project: ProjectsCreateArgs["data"];
  templateIds: number[];
  workflowIds: number[];
  statusIds: number[];
  configurationIds: number[];
  milestoneTypeIds: number[];
  integrationId: number | null;
  llmIntegrationId: number | null;
  exportTemplateIds: number[];
  assignedUserIds: string[];
  userPermissions: {
    userId: string;
    accessType: ProjectAccessType;
    roleId: number | null;
  }[];
  groupPermissions: {
    groupId: number;
    accessType: ProjectAccessType;
    roleId: number | null;
  }[];
}

function roleIdOf(roleId: string | null): number | null {
  return roleId === null || roleId === "NONE" ? null : parseInt(roleId, 10);
}

function explicitPermissions(
  permissions: Record<string, PermissionFormState>
): { id: string; accessType: ProjectAccessType; roleId: number | null }[] {
  const rows: {
    id: string;
    accessType: ProjectAccessType;
    roleId: number | null;
  }[] = [];
  for (const [id, permission] of Object.entries(permissions)) {
    if (!permission || permission.accessType === "PROJECT_DEFAULT") continue;
    const roleId = roleIdOf(permission.roleId);
    if (
      permission.accessType === ProjectAccessType.SPECIFIC_ROLE &&
      roleId === null
    ) {
      continue;
    }
    rows.push({
      id,
      accessType: permission.accessType as ProjectAccessType,
      roleId,
    });
  }
  return rows;
}

/** Turns valid wizard values into the rows to write. Call after validation. */
export function buildProjectCreatePlan(
  values: ProjectWizardValues,
  context: {
    creatorId: string;
    now: Date;
    policy: WizardSystemPolicy;
    switchedOffAiDraftStates: readonly { id: number }[] | null | undefined;
  }
): ProjectCreatePlan {
  const { policy } = context;
  const windows = storedWindows(values, policy);
  const stored = (value: number | null | { invalid: true }) =>
    isInvalid(value) ? null : value;

  const defaultRoleId = roleIdOf(values.defaultRoleId);
  const key = policy.recordKeysEnabled ? normalizeProjectKey(values.key) : null;
  const exportTemplateIds = values.quickScriptEnabled
    ? values.exportTemplateIds
    : [];
  const abandonedRunIdleMinutes = stored(windows.abandonedRun);
  const abandonedRunStateId =
    values.abandonedRunMode !== "disable" &&
    values.abandonedRunStateId !== null &&
    values.selectedWorkflows.includes(values.abandonedRunStateId)
      ? values.abandonedRunStateId
      : null;

  const project: ProjectsCreateArgs["data"] = {
    name: values.name.trim(),
    note: values.note || undefined,
    isCompleted: values.isCompleted,
    completedAt: values.isCompleted ? values.completedAt : null,
    createdAt: context.now,
    creator: { connect: { id: context.creatorId } },
    ...(values.iconUrl && { iconUrl: values.iconUrl }),
    ...(key !== null && isValidProjectKey(key) && { key }),
    defaultAccessType: values.defaultAccessType,
    ...(defaultRoleId !== null && {
      defaultRole: { connect: { id: defaultRoleId } },
    }),
    ...(values.defaultTemplateId !== null &&
      values.selectedTemplates.includes(values.defaultTemplateId) && {
        defaultTemplate: { connect: { id: values.defaultTemplateId } },
      }),
    ...(values.promptConfigId !== null && {
      promptConfig: { connect: { id: values.promptConfigId } },
    }),

    aiEnabled: values.aiEnabled,
    aiUseSystemDefault: values.selectedLlmIntegration === null,

    reviewWorkflowEnabled: values.reviewWorkflowEnabled,
    revertDecisionDurationSeconds: stored(windows.revertWindow),
    excludeNotStartedFromRuns: values.excludeNotStartedFromRuns,
    autoLockCompositionOnInProgress: values.autoLockCompositionOnInProgress,
    enforceCaseDependencies: values.enforceCaseDependencies,
    abandonedRunIdleMinutes,
    ...(abandonedRunStateId !== null && {
      abandonedRunState: { connect: { id: abandonedRunStateId } },
    }),
    requireResultFlipJustification: values.requireResultFlipJustification,
    requireIssueOnFailure:
      values.requireIssueOnFailure && values.selectedIntegration !== null,
    editResultsDurationSeconds: stored(windows.editWindow),

    requirementsEnabled: values.requirementsEnabled,
    failureTriageEnabled: values.failureTriageEnabled,
    failureTriageAutoClassify: values.failureTriageAutoClassify,
    quarantineAutoRelease: values.quarantineAutoRelease,
    quarantineAutoReleasePasses:
      parsePasses(values.quarantineAutoReleasePasses) ??
      QUARANTINE_PASSES_DEFAULT,
    riskScoringEnabled: values.riskScoringEnabled,
    quickScriptEnabled: values.quickScriptEnabled,
    ...(values.defaultExportTemplateId !== null &&
      exportTemplateIds.includes(values.defaultExportTemplateId) && {
        defaultCaseExportTemplate: {
          connect: { id: values.defaultExportTemplateId },
        },
      }),
  };

  return {
    project,
    templateIds: values.selectedTemplates,
    workflowIds: workflowIdsForNewProject(
      values.selectedWorkflows,
      context.switchedOffAiDraftStates
    ),
    statusIds: values.selectedStatuses,
    configurationIds: values.selectedConfigurations,
    milestoneTypeIds: values.selectedMilestoneTypes,
    integrationId: values.selectedIntegration,
    llmIntegrationId: values.selectedLlmIntegration ?? null,
    exportTemplateIds,
    assignedUserIds: Object.keys(values.userPermissions).filter(
      (userId) => values.userPermissions[userId] !== undefined
    ),
    userPermissions: explicitPermissions(values.userPermissions).map(
      ({ id, accessType, roleId }) => ({ userId: id, accessType, roleId })
    ),
    groupPermissions: explicitPermissions(values.groupPermissions).map(
      ({ id, accessType, roleId }) => ({
        groupId: parseInt(id, 10),
        accessType,
        roleId,
      })
    ),
  };
}

/** The project columns the dialog reads and writes, as the database holds them. */
export interface StoredProjectSettings {
  name: string;
  note: string | null;
  iconUrl: string | null;
  key: string | null;
  isCompleted: boolean;
  completedAt: Date | null;
  defaultAccessType: ProjectAccessType;
  defaultRoleId: number | null;
  defaultTemplateId: number | null;
  promptConfigId: string | null;
  aiEnabled: boolean;
  aiUseSystemDefault: boolean;
  reviewWorkflowEnabled: boolean;
  revertDecisionDurationSeconds: number | null;
  excludeNotStartedFromRuns: boolean;
  autoLockCompositionOnInProgress: boolean;
  enforceCaseDependencies: boolean;
  abandonedRunIdleMinutes: number | null;
  abandonedRunStateId: number | null;
  requireResultFlipJustification: boolean;
  requireIssueOnFailure: boolean;
  editResultsDurationSeconds: number | null;
  requirementsEnabled: boolean;
  failureTriageEnabled: boolean;
  failureTriageAutoClassify: boolean;
  quarantineAutoRelease: boolean;
  quarantineAutoReleasePasses: number;
  riskScoringEnabled: boolean;
  quickScriptEnabled: boolean;
  defaultCaseExportTemplateId: number | null;
}

/** What a project is linked to, by id. */
export interface ProjectLinkedIds {
  templateIds: number[];
  workflowIds: number[];
  statusIds: number[];
  milestoneTypeIds: number[];
  configurationIds: number[];
  exportTemplateIds: number[];
}

/**
 * The dialog's values for an existing project. `offered` holds what the
 * sections list; a link to anything else (switched off or deleted since) is
 * left out, so saving never touches it.
 */
export function buildProjectEditValues(input: {
  project: StoredProjectSettings;
  linked: ProjectLinkedIds;
  offered: ProjectLinkedIds;
  /** The active issue tracker, if any. */
  integrationId: number | null;
  /** The project's own AI model, if it has one. */
  llmIntegrationId: number | null;
  access: Pick<ProjectWizardValues, "userPermissions" | "groupPermissions">;
}): ProjectWizardValues {
  const { project, linked, offered } = input;
  const offeredOnly = (ids: number[], list: number[]) => {
    const allowed = new Set(list);
    return ids.filter((id) => allowed.has(id));
  };
  const revertWindow = storedValueToWindowPolicy(
    project.revertDecisionDurationSeconds,
    "seconds"
  );
  const editWindow = storedValueToWindowPolicy(
    project.editResultsDurationSeconds,
    "seconds"
  );
  const abandonedRun = storedValueToWindowPolicy(
    project.abandonedRunIdleMinutes,
    "minutes"
  );

  return {
    name: project.name,
    key: project.key ?? "",
    iconUrl: project.iconUrl,
    note: project.note ?? "",
    isCompleted: project.isCompleted,
    completedAt: project.completedAt,

    selectedTemplates: offeredOnly(linked.templateIds, offered.templateIds),
    defaultTemplateId: project.defaultTemplateId,

    selectedWorkflows: offeredOnly(linked.workflowIds, offered.workflowIds),
    selectedStatuses: offeredOnly(linked.statusIds, offered.statusIds),
    selectedMilestoneTypes: offeredOnly(
      linked.milestoneTypeIds,
      offered.milestoneTypeIds
    ),
    selectedConfigurations: offeredOnly(
      linked.configurationIds,
      offered.configurationIds
    ),

    selectedIntegration: input.integrationId,
    aiEnabled: project.aiEnabled,
    selectedLlmIntegration:
      input.llmIntegrationId ?? (project.aiUseSystemDefault ? null : undefined),
    promptConfigId: project.promptConfigId,

    reviewWorkflowEnabled: project.reviewWorkflowEnabled,
    revertWindowMode: revertWindow.mode,
    revertWindowMinutes: revertWindow.minutes,
    excludeNotStartedFromRuns: project.excludeNotStartedFromRuns,
    autoLockCompositionOnInProgress: project.autoLockCompositionOnInProgress,
    enforceCaseDependencies: project.enforceCaseDependencies,
    abandonedRunMode: abandonedRun.mode,
    abandonedRunMinutes: abandonedRun.minutes,
    abandonedRunStateId: project.abandonedRunStateId,
    requireResultFlipJustification: project.requireResultFlipJustification,
    requireIssueOnFailure: project.requireIssueOnFailure,
    editWindowMode: editWindow.mode,
    editWindowMinutes: editWindow.minutes,

    requirementsEnabled: project.requirementsEnabled,
    failureTriageEnabled: project.failureTriageEnabled,
    failureTriageAutoClassify: project.failureTriageAutoClassify,
    quarantineAutoRelease: project.quarantineAutoRelease,
    quarantineAutoReleasePasses: String(project.quarantineAutoReleasePasses),
    riskScoringEnabled: project.riskScoringEnabled,
    quickScriptEnabled: project.quickScriptEnabled,
    exportTemplateIds: offeredOnly(
      linked.exportTemplateIds,
      offered.exportTemplateIds
    ),
    defaultExportTemplateId: project.defaultCaseExportTemplateId,

    defaultAccessType: project.defaultAccessType,
    defaultRoleId: project.defaultRoleId?.toString() ?? "NONE",
    assignedUsers: Object.keys(input.access.userPermissions),
    userPermissions: input.access.userPermissions,
    groupPermissions: input.access.groupPermissions,
  };
}

/** The project columns that valid dialog values stand for. */
export function storedProjectSettings(
  values: ProjectWizardValues,
  policy: WizardSystemPolicy
): StoredProjectSettings {
  const windows = storedWindows(values, policy);
  const stored = (value: number | null | { invalid: true }) =>
    isInvalid(value) ? null : value;
  const key = policy.recordKeysEnabled ? normalizeProjectKey(values.key) : null;

  return {
    name: values.name.trim(),
    note: values.note || null,
    iconUrl: values.iconUrl || null,
    key: key !== null && isValidProjectKey(key) ? key : null,
    isCompleted: values.isCompleted,
    completedAt: values.isCompleted ? values.completedAt : null,
    defaultAccessType: values.defaultAccessType,
    defaultRoleId: roleIdOf(values.defaultRoleId),
    defaultTemplateId:
      values.defaultTemplateId !== null &&
      values.selectedTemplates.includes(values.defaultTemplateId)
        ? values.defaultTemplateId
        : null,
    promptConfigId: values.promptConfigId,
    aiEnabled: values.aiEnabled,
    aiUseSystemDefault: values.selectedLlmIntegration === null,
    reviewWorkflowEnabled: values.reviewWorkflowEnabled,
    revertDecisionDurationSeconds: stored(windows.revertWindow),
    excludeNotStartedFromRuns: values.excludeNotStartedFromRuns,
    autoLockCompositionOnInProgress: values.autoLockCompositionOnInProgress,
    enforceCaseDependencies: values.enforceCaseDependencies,
    abandonedRunIdleMinutes: stored(windows.abandonedRun),
    abandonedRunStateId:
      values.abandonedRunMode !== "disable" &&
      values.abandonedRunStateId !== null &&
      values.selectedWorkflows.includes(values.abandonedRunStateId)
        ? values.abandonedRunStateId
        : null,
    requireResultFlipJustification: values.requireResultFlipJustification,
    requireIssueOnFailure:
      values.requireIssueOnFailure && values.selectedIntegration !== null,
    editResultsDurationSeconds: stored(windows.editWindow),
    requirementsEnabled: values.requirementsEnabled,
    failureTriageEnabled: values.failureTriageEnabled,
    failureTriageAutoClassify: values.failureTriageAutoClassify,
    quarantineAutoRelease: values.quarantineAutoRelease,
    quarantineAutoReleasePasses:
      parsePasses(values.quarantineAutoReleasePasses) ??
      QUARANTINE_PASSES_DEFAULT,
    riskScoringEnabled: values.riskScoringEnabled,
    quickScriptEnabled: values.quickScriptEnabled,
    defaultCaseExportTemplateId:
      values.defaultExportTemplateId !== null &&
      values.exportTemplateIds.includes(values.defaultExportTemplateId)
        ? values.defaultExportTemplateId
        : null,
  };
}

export interface IdChanges {
  add: number[];
  remove: number[];
}

function idChanges(before: number[], after: number[]): IdChanges {
  const had = new Set(before);
  const has = new Set(after);
  return {
    add: [...has].filter((id) => !had.has(id)),
    remove: [...had].filter((id) => !has.has(id)),
  };
}

function sameStored(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

export interface ProjectEditPlan {
  /** Only the columns whose value changed. */
  project: Partial<StoredProjectSettings>;
  templates: IdChanges;
  workflows: IdChanges;
  statuses: IdChanges;
  milestoneTypes: IdChanges;
  configurations: IdChanges;
  exportTemplates: IdChanges;
  /** Present when the issue tracker changed; null removes it. */
  integrationId?: number | null;
  /** Present when the AI model changed; null is the system default. */
  llmIntegrationId?: number | null;
}

/**
 * What saving an existing project writes: the difference between the values
 * the dialog opened with and the valid values it holds now. A section that
 * was not changed writes nothing.
 */
export function buildProjectEditPlan(
  initial: ProjectWizardValues,
  values: ProjectWizardValues,
  policy: WizardSystemPolicy
): ProjectEditPlan {
  const before = storedProjectSettings(initial, policy);
  const after = storedProjectSettings(values, policy);
  const project: Partial<StoredProjectSettings> = {};
  for (const column of Object.keys(after) as (keyof StoredProjectSettings)[]) {
    if (!sameStored(before[column], after[column])) {
      Object.assign(project, { [column]: after[column] });
    }
  }

  const plan: ProjectEditPlan = {
    project,
    templates: idChanges(initial.selectedTemplates, values.selectedTemplates),
    workflows: idChanges(initial.selectedWorkflows, values.selectedWorkflows),
    statuses: idChanges(initial.selectedStatuses, values.selectedStatuses),
    milestoneTypes: idChanges(
      initial.selectedMilestoneTypes,
      values.selectedMilestoneTypes
    ),
    configurations: idChanges(
      initial.selectedConfigurations,
      values.selectedConfigurations
    ),
    exportTemplates: idChanges(
      initial.exportTemplateIds,
      values.exportTemplateIds
    ),
  };
  if (values.selectedIntegration !== initial.selectedIntegration) {
    plan.integrationId = values.selectedIntegration;
  }
  if (
    values.selectedLlmIntegration !== initial.selectedLlmIntegration &&
    values.selectedLlmIntegration !== undefined
  ) {
    plan.llmIntegrationId = values.selectedLlmIntegration;
  }
  return plan;
}

/** One line under a section's name; `text` is shown as is, `key` is translated. */
export interface WizardSummary {
  key?: string;
  values?: Record<string, string | number>;
  text?: string;
}

const RULE_SWITCHES = [
  "reviewWorkflowEnabled",
  "excludeNotStartedFromRuns",
  "autoLockCompositionOnInProgress",
  "enforceCaseDependencies",
  "requireResultFlipJustification",
  "requireIssueOnFailure",
] as const satisfies readonly (keyof ProjectWizardValues)[];

const RULE_WINDOWS = [
  "revertWindowMode",
  "abandonedRunMode",
  "editWindowMode",
] as const satisfies readonly (keyof ProjectWizardValues)[];

const FEATURE_SWITCHES = [
  "requirementsEnabled",
  "failureTriageEnabled",
  "riskScoringEnabled",
  "quickScriptEnabled",
] as const satisfies readonly (keyof ProjectWizardValues)[];

export function summarizeProjectDetails(
  values: Pick<ProjectDetailsValues, "name" | "key">,
  context: { recordKeysEnabled: boolean }
): WizardSummary {
  const name = values.name.trim();
  const key = context.recordKeysEnabled
    ? normalizeProjectKey(values.key)
    : null;
  return name === ""
    ? { key: "detailsEmpty" }
    : { text: key ? `${name} · ${key}` : name };
}

export function summarizeProjectAccess(
  values: Pick<
    ProjectAccessValues,
    "defaultAccessType" | "defaultRoleId" | "userPermissions"
  >,
  context: { defaultRoleName: string | null }
): WizardSummary {
  const users = Object.keys(values.userPermissions).length;
  if (values.defaultAccessType === ProjectAccessType.NO_ACCESS) {
    return { key: "accessNoAccess", values: { count: users } };
  }
  if (
    values.defaultAccessType === ProjectAccessType.SPECIFIC_ROLE &&
    context.defaultRoleName
  ) {
    return {
      key: "accessSpecificRole",
      values: { role: context.defaultRoleName, count: users },
    };
  }
  return { key: "accessGlobalRole", values: { count: users } };
}

export function summarizeProjectWizard(
  values: ProjectWizardValues,
  context: {
    recordKeysEnabled: boolean;
    totals: { workflows: number; statuses: number; milestoneTypes: number };
    integrationName: string | null;
    llmIntegrationName: string | null;
    defaultRoleName: string | null;
  }
): Record<WizardSectionId, WizardSummary> {
  const everythingSelected =
    values.selectedWorkflows.length === context.totals.workflows &&
    values.selectedStatuses.length === context.totals.statuses &&
    values.selectedMilestoneTypes.length === context.totals.milestoneTypes;

  const connected = [
    context.integrationName,
    context.llmIntegrationName,
  ].filter((entry): entry is string => !!entry);

  const rulesChanged =
    RULE_SWITCHES.filter((field) => values[field]).length +
    RULE_WINDOWS.filter((field) => values[field] !== "inherit").length;

  return {
    details: summarizeProjectDetails(values, context),
    templates: {
      key: "templates",
      values: { count: values.selectedTemplates.length },
    },
    workflows: everythingSelected
      ? { key: "workflowsAll" }
      : {
          key: "workflowsSome",
          values: {
            workflows: values.selectedWorkflows.length,
            statuses: values.selectedStatuses.length,
          },
        },
    integrations:
      connected.length === 0
        ? { key: "integrationsNone" }
        : { text: connected.join(", ") },
    rules:
      rulesChanged === 0
        ? { key: "rulesDefault" }
        : { key: "rulesChanged", values: { count: rulesChanged } },
    features: {
      key: "featuresOn",
      values: {
        on: FEATURE_SWITCHES.filter((field) => values[field]).length,
        total: FEATURE_SWITCHES.length,
      },
    },
    access: summarizeProjectAccess(values, context),
  };
}
