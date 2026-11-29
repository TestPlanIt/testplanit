import { ABANDONED_RUN_MIN_IDLE_MINUTES } from "~/lib/services/abandonedRuns";
import { isValidProjectKey, normalizeProjectKey } from "~/lib/recordKey";
import { workflowIdsForNewProject } from "~/utils/newProjectWorkflows";
import {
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
  /** Null = the system default AI model. */
  selectedLlmIntegration: number | null;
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

export function validateProjectWizard(
  values: ProjectWizardValues,
  policy: WizardSystemPolicy,
  live: {
    /** Translated message from the name check, when it refused the name. */
    nameError?: string | null;
    keyTaken?: boolean;
  } = {}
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

  if (
    values.defaultAccessType === ProjectAccessType.SPECIFIC_ROLE &&
    (!values.defaultRoleId || values.defaultRoleId === "NONE")
  ) {
    issues.push({
      section: "access",
      field: "defaultRoleId",
      messageKey: "admin.projects.wizard.errors.roleRequired",
    });
  }

  return issues;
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
    llmIntegrationId: values.selectedLlmIntegration,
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
  const name = values.name.trim();
  const key = context.recordKeysEnabled
    ? normalizeProjectKey(values.key)
    : null;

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

  const users = Object.keys(values.userPermissions).length;
  const access: WizardSummary =
    values.defaultAccessType === ProjectAccessType.NO_ACCESS
      ? { key: "accessNoAccess", values: { count: users } }
      : values.defaultAccessType === ProjectAccessType.SPECIFIC_ROLE &&
          context.defaultRoleName
        ? {
            key: "accessSpecificRole",
            values: { role: context.defaultRoleName, count: users },
          }
        : { key: "accessGlobalRole", values: { count: users } };

  return {
    details:
      name === ""
        ? { key: "detailsEmpty" }
        : { text: key ? `${name} · ${key}` : name },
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
    access,
  };
}
