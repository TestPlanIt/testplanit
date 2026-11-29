import { describe, expect, it } from "vitest";

import { ProjectAccessType } from "~/zenstack/models";

import {
  buildProjectCreatePlan,
  buildProjectWizardDefaults,
  summarizeProjectWizard,
  validateProjectWizard,
  type ProjectWizardValues,
  type WizardSystemPolicy,
} from "./projectWizardModel";

const POLICY: WizardSystemPolicy = {
  recordKeysEnabled: true,
  editWindowLocked: false,
  editWindowMaxMinutes: null,
  revertWindowLocked: false,
  revertWindowMaxMinutes: null,
};

function defaults(overrides: Partial<ProjectWizardValues> = {}) {
  return {
    ...buildProjectWizardDefaults({
      systemDefaultTemplateId: 1,
      workflowIds: [10, 11, 12],
      statusIds: [20, 21],
      milestoneTypeIds: [30],
      groupIds: [7],
      creatorId: "admin",
    }),
    name: "Web Shop",
    ...overrides,
  };
}

function plan(
  overrides: Partial<ProjectWizardValues> = {},
  policy: WizardSystemPolicy = POLICY
) {
  return buildProjectCreatePlan(defaults(overrides), {
    creatorId: "admin",
    now: new Date("2026-11-28T12:00:00Z"),
    policy,
    switchedOffAiDraftStates: [{ id: 99 }],
  });
}

const sections = (issues: { section: string; field: string }[]) =>
  issues.map((issue) => `${issue.section}.${issue.field}`);

describe("buildProjectWizardDefaults", () => {
  it("starts every setting where a project created outside the wizard starts", () => {
    const values = defaults();
    expect(values).toMatchObject({
      reviewWorkflowEnabled: false,
      requirementsEnabled: false,
      excludeNotStartedFromRuns: false,
      autoLockCompositionOnInProgress: false,
      enforceCaseDependencies: false,
      requireResultFlipJustification: false,
      requireIssueOnFailure: false,
      failureTriageEnabled: true,
      failureTriageAutoClassify: true,
      quarantineAutoRelease: true,
      quarantineAutoReleasePasses: "5",
      riskScoringEnabled: true,
      editWindowMode: "inherit",
      revertWindowMode: "inherit",
      abandonedRunMode: "inherit",
      key: "",
      promptConfigId: null,
      exportTemplateIds: [],
    });
  });

  it("selects the system default template, every workflow, status and milestone type, and no configuration", () => {
    const values = defaults();
    expect(values.selectedTemplates).toEqual([1]);
    expect(values.selectedWorkflows).toEqual([10, 11, 12]);
    expect(values.selectedStatuses).toEqual([20, 21]);
    expect(values.selectedMilestoneTypes).toEqual([30]);
    expect(values.selectedConfigurations).toEqual([]);
  });

  it("assigns the creator and leaves every group on the project default", () => {
    const values = defaults();
    expect(values.assignedUsers).toEqual(["admin"]);
    expect(values.userPermissions).toEqual({
      admin: { accessType: "PROJECT_DEFAULT", roleId: "NONE" },
    });
    expect(values.groupPermissions).toEqual({
      "7": { accessType: "PROJECT_DEFAULT", roleId: "NONE" },
    });
  });
});

describe("validateProjectWizard", () => {
  it("accepts the defaults once the project has a name", () => {
    expect(validateProjectWizard(defaults(), POLICY)).toEqual([]);
  });

  it("asks for a name", () => {
    expect(
      sections(validateProjectWizard(defaults({ name: "  " }), POLICY))
    ).toEqual(["details.name"]);
  });

  it("carries the name check's own message", () => {
    const issues = validateProjectWizard(defaults(), POLICY, {
      nameError: "Already used",
    });
    expect(issues).toEqual([
      { section: "details", field: "name", message: "Already used" },
    ]);
  });

  it("refuses a malformed or taken project code only while record keys are on", () => {
    expect(
      sections(validateProjectWizard(defaults({ key: "A" }), POLICY))
    ).toEqual(["details.key"]);
    expect(
      sections(
        validateProjectWizard(defaults({ key: "WS" }), POLICY, {
          keyTaken: true,
        })
      )
    ).toEqual(["details.key"]);
    expect(
      validateProjectWizard(
        defaults({ key: "A" }),
        { ...POLICY, recordKeysEnabled: false },
        { keyTaken: true }
      )
    ).toEqual([]);
  });

  it("needs a template, a workflow state and a status", () => {
    expect(
      sections(
        validateProjectWizard(
          defaults({
            selectedTemplates: [],
            selectedWorkflows: [],
            selectedStatuses: [],
          }),
          POLICY
        )
      )
    ).toEqual([
      "templates.selectedTemplates",
      "workflows.selectedWorkflows",
      "workflows.selectedStatuses",
    ]);
  });

  it("refuses custom time limits without usable minutes", () => {
    expect(
      sections(
        validateProjectWizard(
          defaults({
            revertWindowMode: "custom",
            revertWindowMinutes: "",
            abandonedRunMode: "custom",
            abandonedRunMinutes: "5",
            editWindowMode: "custom",
            editWindowMinutes: "0",
          }),
          POLICY
        )
      )
    ).toEqual([
      "rules.revertWindowMinutes",
      "rules.abandonedRunMinutes",
      "rules.editWindowMinutes",
    ]);
  });

  it("ignores a time limit the system has locked", () => {
    expect(
      validateProjectWizard(
        defaults({ editWindowMode: "custom", editWindowMinutes: "" }),
        { ...POLICY, editWindowLocked: true }
      )
    ).toEqual([]);
  });

  it("checks the pass count only while automatic release is in use", () => {
    const bad = { quarantineAutoReleasePasses: "0" };
    expect(sections(validateProjectWizard(defaults(bad), POLICY))).toEqual([
      "features.quarantineAutoReleasePasses",
    ]);
    expect(
      validateProjectWizard(
        defaults({ ...bad, quarantineAutoRelease: false }),
        POLICY
      )
    ).toEqual([]);
    expect(
      validateProjectWizard(
        defaults({ ...bad, failureTriageEnabled: false }),
        POLICY
      )
    ).toEqual([]);
  });

  it("needs a role when the default access is a specific role", () => {
    expect(
      sections(
        validateProjectWizard(
          defaults({ defaultAccessType: ProjectAccessType.SPECIFIC_ROLE }),
          POLICY
        )
      )
    ).toEqual(["access.defaultRoleId"]);
  });
});

describe("buildProjectCreatePlan", () => {
  it("writes an untouched wizard as a project with today's defaults", () => {
    const created = plan();
    expect(created.project).toEqual({
      name: "Web Shop",
      note: undefined,
      isCompleted: false,
      completedAt: null,
      createdAt: new Date("2026-11-28T12:00:00Z"),
      creator: { connect: { id: "admin" } },
      defaultAccessType: ProjectAccessType.GLOBAL_ROLE,
      aiEnabled: true,
      aiUseSystemDefault: true,
      reviewWorkflowEnabled: false,
      revertDecisionDurationSeconds: null,
      excludeNotStartedFromRuns: false,
      autoLockCompositionOnInProgress: false,
      enforceCaseDependencies: false,
      abandonedRunIdleMinutes: null,
      requireResultFlipJustification: false,
      requireIssueOnFailure: false,
      editResultsDurationSeconds: null,
      requirementsEnabled: false,
      failureTriageEnabled: true,
      failureTriageAutoClassify: true,
      quarantineAutoRelease: true,
      quarantineAutoReleasePasses: 5,
      riskScoringEnabled: true,
      quickScriptEnabled: true,
    });
    expect(created.templateIds).toEqual([1]);
    expect(created.statusIds).toEqual([20, 21]);
    expect(created.milestoneTypeIds).toEqual([30]);
    expect(created.configurationIds).toEqual([]);
    expect(created.exportTemplateIds).toEqual([]);
    expect(created.integrationId).toBeNull();
    expect(created.llmIntegrationId).toBeNull();
  });

  it("stores the AI switch and whether the project uses the system default model", () => {
    const ownModel = plan({ selectedLlmIntegration: 7 });
    expect(ownModel.project).toMatchObject({
      aiEnabled: true,
      aiUseSystemDefault: false,
    });
    expect(ownModel.llmIntegrationId).toBe(7);

    const switchedOff = plan({ aiEnabled: false, selectedLlmIntegration: 7 });
    expect(switchedOff.project).toMatchObject({
      aiEnabled: false,
      aiUseSystemDefault: false,
    });
    expect(switchedOff.llmIntegrationId).toBe(7);
  });

  it("adds the switched-off AI-draft states to the picked workflow states", () => {
    expect(plan().workflowIds).toEqual([10, 11, 12, 99]);
    expect(plan({ selectedWorkflows: [10] }).workflowIds).toEqual([10, 99]);
  });

  it("stores the project code in upper case, and only while record keys are on", () => {
    expect(plan({ key: "ws" }).project).toMatchObject({ key: "WS" });
    expect(
      plan({ key: "ws" }, { ...POLICY, recordKeysEnabled: false }).project
    ).not.toHaveProperty("key");
    expect(plan({ key: "" }).project).not.toHaveProperty("key");
  });

  it("stores time limits in the unit each column uses and caps them at the system ceiling", () => {
    const created = plan(
      {
        editWindowMode: "custom",
        editWindowMinutes: "90",
        revertWindowMode: "disable",
        abandonedRunMode: "custom",
        abandonedRunMinutes: "120",
      },
      { ...POLICY, editWindowMaxMinutes: 60 }
    );
    expect(created.project).toMatchObject({
      editResultsDurationSeconds: 3600,
      revertDecisionDurationSeconds: 0,
      abandonedRunIdleMinutes: 120,
    });
  });

  it("names the abandoned-run state only when it is one of the project's states and cleanup is not off", () => {
    expect(plan({ abandonedRunStateId: 11 }).project).toMatchObject({
      abandonedRunState: { connect: { id: 11 } },
    });
    expect(plan({ abandonedRunStateId: 55 }).project).not.toHaveProperty(
      "abandonedRunState"
    );
    expect(
      plan({ abandonedRunStateId: 11, abandonedRunMode: "disable" }).project
    ).not.toHaveProperty("abandonedRunState");
  });

  it("requires a linked issue on failure only with an issue tracker", () => {
    expect(plan({ requireIssueOnFailure: true }).project).toMatchObject({
      requireIssueOnFailure: false,
    });
    const tracked = plan({
      requireIssueOnFailure: true,
      selectedIntegration: 4,
    });
    expect(tracked.project).toMatchObject({ requireIssueOnFailure: true });
    expect(tracked.integrationId).toBe(4);
  });

  it("keeps a default template or export template only while it is among the assigned ones", () => {
    expect(
      plan({ selectedTemplates: [1, 2], defaultTemplateId: 2 }).project
    ).toMatchObject({ defaultTemplate: { connect: { id: 2 } } });
    expect(plan({ defaultTemplateId: 2 }).project).not.toHaveProperty(
      "defaultTemplate"
    );

    const exporting = plan({
      exportTemplateIds: [5, 6],
      defaultExportTemplateId: 6,
    });
    expect(exporting.exportTemplateIds).toEqual([5, 6]);
    expect(exporting.project).toMatchObject({
      defaultCaseExportTemplate: { connect: { id: 6 } },
    });
  });

  it("assigns no export templates while QuickScript is off", () => {
    const created = plan({
      quickScriptEnabled: false,
      exportTemplateIds: [5],
      defaultExportTemplateId: 5,
    });
    expect(created.exportTemplateIds).toEqual([]);
    expect(created.project).not.toHaveProperty("defaultCaseExportTemplate");
  });

  it("connects the prompt configuration and the default role when chosen", () => {
    const created = plan({
      promptConfigId: "cfg",
      defaultAccessType: ProjectAccessType.SPECIFIC_ROLE,
      defaultRoleId: "3",
    });
    expect(created.project).toMatchObject({
      promptConfig: { connect: { id: "cfg" } },
      defaultRole: { connect: { id: 3 } },
      defaultAccessType: ProjectAccessType.SPECIFIC_ROLE,
    });
  });

  it("writes only the permissions that differ from the project default", () => {
    const created = plan({
      userPermissions: {
        admin: { accessType: "PROJECT_DEFAULT", roleId: "NONE" },
        ana: { accessType: ProjectAccessType.SPECIFIC_ROLE, roleId: "3" },
        ben: { accessType: ProjectAccessType.SPECIFIC_ROLE, roleId: "NONE" },
        cy: { accessType: ProjectAccessType.NO_ACCESS, roleId: "NONE" },
      },
      groupPermissions: {
        "7": { accessType: ProjectAccessType.GLOBAL_ROLE, roleId: "NONE" },
        "8": { accessType: "PROJECT_DEFAULT", roleId: "NONE" },
      },
    });
    expect(created.assignedUserIds).toEqual(["admin", "ana", "ben", "cy"]);
    expect(created.userPermissions).toEqual([
      { userId: "ana", accessType: ProjectAccessType.SPECIFIC_ROLE, roleId: 3 },
      { userId: "cy", accessType: ProjectAccessType.NO_ACCESS, roleId: null },
    ]);
    expect(created.groupPermissions).toEqual([
      { groupId: 7, accessType: ProjectAccessType.GLOBAL_ROLE, roleId: null },
    ]);
  });
});

describe("summarizeProjectWizard", () => {
  const context = {
    recordKeysEnabled: true,
    totals: { workflows: 3, statuses: 2, milestoneTypes: 1 },
    integrationName: null,
    llmIntegrationName: null,
    defaultRoleName: null,
  };

  it("describes an untouched wizard", () => {
    expect(summarizeProjectWizard(defaults({ name: "" }), context)).toEqual({
      details: { key: "detailsEmpty" },
      templates: { key: "templates", values: { count: 1 } },
      workflows: { key: "workflowsAll" },
      integrations: { key: "integrationsNone" },
      rules: { key: "rulesDefault" },
      features: { key: "featuresOn", values: { on: 3, total: 4 } },
      access: { key: "accessGlobalRole", values: { count: 1 } },
    });
  });

  it("follows what the admin changes", () => {
    const summary = summarizeProjectWizard(
      defaults({
        key: "ws",
        selectedWorkflows: [10],
        reviewWorkflowEnabled: true,
        editWindowMode: "disable",
        requirementsEnabled: true,
        defaultAccessType: ProjectAccessType.SPECIFIC_ROLE,
        defaultRoleId: "3",
      }),
      {
        ...context,
        integrationName: "Jira",
        llmIntegrationName: "Claude",
        defaultRoleName: "Tester",
      }
    );
    expect(summary.details).toEqual({ text: "Web Shop · WS" });
    expect(summary.workflows).toEqual({
      key: "workflowsSome",
      values: { workflows: 1, statuses: 2 },
    });
    expect(summary.integrations).toEqual({ text: "Jira, Claude" });
    expect(summary.rules).toEqual({
      key: "rulesChanged",
      values: { count: 2 },
    });
    expect(summary.features).toEqual({
      key: "featuresOn",
      values: { on: 4, total: 4 },
    });
    expect(summary.access).toEqual({
      key: "accessSpecificRole",
      values: { role: "Tester", count: 1 },
    });
  });

  it("leaves the project code out while record keys are off", () => {
    expect(
      summarizeProjectWizard(defaults({ key: "ws" }), {
        ...context,
        recordKeysEnabled: false,
      }).details
    ).toEqual({ text: "Web Shop" });
  });
});
