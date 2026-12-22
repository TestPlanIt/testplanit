import { describe, expect, it } from "vitest";

import { ProjectAccessType } from "~/zenstack/models";

import {
  buildProjectCreatePlan,
  buildProjectEditPlan,
  buildProjectEditValues,
  buildProjectWizardDefaults,
  storedProjectSettings,
  summarizeProjectAccess,
  summarizeProjectDetails,
  summarizeProjectWizard,
  validateProjectAccess,
  validateProjectDetails,
  validateProjectEdit,
  validateProjectWizard,
  type ProjectWizardValues,
  type StoredProjectSettings,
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

describe("the Details and Access sections on their own", () => {
  const details = {
    name: "Web Shop",
    key: "web",
    iconUrl: null,
    note: "",
    isCompleted: false,
    completedAt: null,
  };

  it("checks a project's details without the rest of the dialog", () => {
    const policy = { recordKeysEnabled: true };
    expect(validateProjectDetails(details, policy)).toEqual([]);
    expect(
      sections(validateProjectDetails({ ...details, name: " " }, policy))
    ).toEqual(["details.name"]);
    expect(
      sections(validateProjectDetails(details, policy, { keyTaken: true }))
    ).toEqual(["details.key"]);
    expect(
      validateProjectDetails(details, policy, { nameError: "Taken" })[0].message
    ).toBe("Taken");
  });

  it("checks the default access without the rest of the dialog", () => {
    expect(
      validateProjectAccess({
        defaultAccessType: ProjectAccessType.NO_ACCESS,
        defaultRoleId: "NONE",
      })
    ).toEqual([]);
    expect(
      sections(
        validateProjectAccess({
          defaultAccessType: ProjectAccessType.SPECIFIC_ROLE,
          defaultRoleId: "NONE",
        })
      )
    ).toEqual(["access.defaultRoleId"]);
  });

  it("summarizes each section from its own fields", () => {
    expect(
      summarizeProjectDetails(details, { recordKeysEnabled: true })
    ).toEqual({ text: "Web Shop · WEB" });
    expect(
      summarizeProjectAccess(
        {
          defaultAccessType: ProjectAccessType.SPECIFIC_ROLE,
          defaultRoleId: "4",
          userPermissions: {
            u1: { accessType: "PROJECT_DEFAULT", roleId: "NONE" },
          },
        },
        { defaultRoleName: "Tester" }
      )
    ).toEqual({
      key: "accessSpecificRole",
      values: { role: "Tester", count: 1 },
    });
  });
});

describe("editing an existing project", () => {
  const STORED: StoredProjectSettings = {
    name: "Web Shop",
    note: null,
    iconUrl: null,
    key: "WEB",
    isCompleted: false,
    completedAt: null,
    defaultAccessType: ProjectAccessType.SPECIFIC_ROLE,
    defaultRoleId: 4,
    defaultTemplateId: 2,
    promptConfigId: "prompts-1",
    aiEnabled: true,
    aiUseSystemDefault: false,
    reviewWorkflowEnabled: true,
    revertDecisionDurationSeconds: 90,
    excludeNotStartedFromRuns: false,
    autoLockCompositionOnInProgress: false,
    enforceCaseDependencies: false,
    abandonedRunIdleMinutes: 45,
    abandonedRunStateId: 12,
    requireResultFlipJustification: false,
    requireIssueOnFailure: true,
    editResultsDurationSeconds: 0,
    requirementsEnabled: true,
    failureTriageEnabled: true,
    failureTriageAutoClassify: false,
    quarantineAutoRelease: true,
    quarantineAutoReleasePasses: 3,
    riskScoringEnabled: false,
    quickScriptEnabled: true,
    defaultCaseExportTemplateId: 50,
  };

  const OFFERED = {
    templateIds: [1, 2, 3],
    workflowIds: [10, 11, 12],
    statusIds: [20, 21],
    milestoneTypeIds: [30],
    configurationIds: [40, 41],
    exportTemplateIds: [50, 51],
  };

  function opened(
    overrides: Partial<Parameters<typeof buildProjectEditValues>[0]> = {}
  ) {
    return buildProjectEditValues({
      project: STORED,
      linked: {
        templateIds: [1, 2, 99],
        workflowIds: [10, 12, 98],
        statusIds: [20, 21],
        milestoneTypeIds: [30],
        configurationIds: [40],
        exportTemplateIds: [50],
      },
      offered: OFFERED,
      integrationId: 60,
      llmIntegrationId: 70,
      access: {
        userPermissions: {
          u1: { accessType: "PROJECT_DEFAULT", roleId: "NONE" },
        },
        groupPermissions: {},
      },
      ...overrides,
    });
  }

  const edit = (
    changes: Partial<ProjectWizardValues>,
    policy: WizardSystemPolicy = POLICY
  ) => {
    const initial = opened();
    return buildProjectEditPlan(initial, { ...initial, ...changes }, policy);
  };

  it("opens with what the project holds", () => {
    expect(opened()).toMatchObject({
      name: "Web Shop",
      key: "WEB",
      note: "",
      defaultTemplateId: 2,
      selectedIntegration: 60,
      selectedLlmIntegration: 70,
      promptConfigId: "prompts-1",
      reviewWorkflowEnabled: true,
      revertWindowMode: "custom",
      revertWindowMinutes: "2",
      abandonedRunMode: "custom",
      abandonedRunMinutes: "45",
      abandonedRunStateId: 12,
      editWindowMode: "disable",
      requireIssueOnFailure: true,
      quarantineAutoReleasePasses: "3",
      defaultExportTemplateId: 50,
      defaultAccessType: ProjectAccessType.SPECIFIC_ROLE,
      defaultRoleId: "4",
      assignedUsers: ["u1"],
    });
  });

  it("leaves out links to anything the sections do not offer", () => {
    const values = opened();
    expect(values.selectedTemplates).toEqual([1, 2]);
    expect(values.selectedWorkflows).toEqual([10, 12]);
    expect(values.selectedConfigurations).toEqual([40]);
  });

  it("tells a project's own model, the system default and no model apart", () => {
    expect(opened().selectedLlmIntegration).toBe(70);
    expect(
      opened({
        llmIntegrationId: null,
        project: { ...STORED, aiUseSystemDefault: true },
      }).selectedLlmIntegration
    ).toBeNull();
    expect(
      opened({ llmIntegrationId: null }).selectedLlmIntegration
    ).toBeUndefined();
  });

  it("writes nothing when nothing was changed, rounded windows included", () => {
    expect(edit({})).toEqual({
      project: {},
      templates: { add: [], remove: [] },
      workflows: { add: [], remove: [] },
      statuses: { add: [], remove: [] },
      milestoneTypes: { add: [], remove: [] },
      configurations: { add: [], remove: [] },
      exportTemplates: { add: [], remove: [] },
    });
  });

  it("writes only the columns that changed", () => {
    expect(
      edit({
        name: " Web Store ",
        note: "Storefront",
        riskScoringEnabled: true,
      }).project
    ).toEqual({
      name: "Web Store",
      note: "Storefront",
      riskScoringEnabled: true,
    });
  });

  it("clears the code, the icon and the completion date when they are emptied", () => {
    const initial = {
      ...opened(),
      iconUrl: "https://files.example/icon.png",
      isCompleted: true,
      completedAt: new Date("2026-12-01T00:00:00Z"),
    };
    expect(
      buildProjectEditPlan(
        initial,
        { ...initial, key: " ", iconUrl: null, isCompleted: false },
        POLICY
      ).project
    ).toEqual({
      key: null,
      iconUrl: null,
      isCompleted: false,
      completedAt: null,
    });
  });

  it("does not count the same completion date as a change", () => {
    const initial = {
      ...opened(),
      isCompleted: true,
      completedAt: new Date("2026-12-01T00:00:00Z"),
    };
    expect(
      buildProjectEditPlan(
        initial,
        { ...initial, completedAt: new Date("2026-12-01T00:00:00Z") },
        POLICY
      ).project
    ).toEqual({});
  });

  it("never touches the code while record keys are off", () => {
    expect(
      edit({ key: "SHOP" }, { ...POLICY, recordKeysEnabled: false }).project
    ).toEqual({});
  });

  it("stores a changed window in its own unit", () => {
    expect(
      edit({
        revertWindowMinutes: "10",
        editWindowMode: "inherit",
        abandonedRunMode: "disable",
      }).project
    ).toEqual({
      revertDecisionDurationSeconds: 600,
      editResultsDurationSeconds: null,
      abandonedRunIdleMinutes: 0,
      abandonedRunStateId: null,
    });
  });

  it("adds and removes links by the difference", () => {
    const plan = edit({
      selectedTemplates: [1, 3],
      selectedConfigurations: [40, 41],
      selectedStatuses: [20],
    });
    expect(plan.templates).toEqual({ add: [3], remove: [2] });
    expect(plan.configurations).toEqual({ add: [41], remove: [] });
    expect(plan.statuses).toEqual({ add: [], remove: [21] });
    expect(plan.workflows).toEqual({ add: [], remove: [] });
  });

  it("drops a default that points at something no longer selected", () => {
    expect(
      edit({
        selectedTemplates: [1],
        selectedWorkflows: [10],
        exportTemplateIds: [],
      }).project
    ).toEqual({
      defaultTemplateId: null,
      abandonedRunStateId: null,
      defaultCaseExportTemplateId: null,
    });
  });

  it("keeps the export templates when QuickScript is switched off", () => {
    const plan = edit({ quickScriptEnabled: false });
    expect(plan.project).toEqual({ quickScriptEnabled: false });
    expect(plan.exportTemplates).toEqual({ add: [], remove: [] });
  });

  it("names the issue tracker only when it changed", () => {
    expect(edit({})).not.toHaveProperty("integrationId");
    expect(edit({ selectedIntegration: 61 }).integrationId).toBe(61);
    const removed = edit({
      selectedIntegration: null,
      requireIssueOnFailure: false,
    });
    expect(removed.integrationId).toBeNull();
    expect(removed.project).toEqual({ requireIssueOnFailure: false });
  });

  it("switches off the issue rule with the tracker even if the switch was left on", () => {
    expect(edit({ selectedIntegration: null }).project).toEqual({
      requireIssueOnFailure: false,
    });
  });

  it("names the AI model only when it changed", () => {
    expect(edit({})).not.toHaveProperty("llmIntegrationId");
    expect(edit({ selectedLlmIntegration: 71 })).toMatchObject({
      llmIntegrationId: 71,
      project: {},
    });
    expect(edit({ selectedLlmIntegration: null })).toMatchObject({
      llmIntegrationId: null,
      project: { aiUseSystemDefault: true },
    });
  });

  it("does not hold a project back for what it lacked before the edit", () => {
    const bare = {
      ...opened(),
      selectedTemplates: [],
      selectedWorkflows: [],
      selectedStatuses: [],
      quarantineAutoReleasePasses: "0",
    };
    expect(sections(validateProjectWizard(bare, POLICY))).toEqual([
      "templates.selectedTemplates",
      "workflows.selectedWorkflows",
      "workflows.selectedStatuses",
      "features.quarantineAutoReleasePasses",
    ]);
    expect(
      validateProjectEdit(bare, { ...bare, name: "Renamed" }, POLICY)
    ).toEqual([]);
  });

  it("refuses an edit that takes away the last template, state or status", () => {
    const initial = opened();
    expect(
      sections(
        validateProjectEdit(
          initial,
          {
            ...initial,
            selectedTemplates: [],
            selectedWorkflows: [],
            selectedStatuses: [],
          },
          POLICY
        )
      )
    ).toEqual([
      "templates.selectedTemplates",
      "workflows.selectedWorkflows",
      "workflows.selectedStatuses",
    ]);
  });

  it("refuses a window switched to a custom length that was left empty", () => {
    const initial = { ...opened(), editWindowMode: "inherit" as const };
    expect(
      sections(
        validateProjectEdit(
          initial,
          { ...initial, editWindowMode: "custom" },
          POLICY
        )
      )
    ).toEqual(["rules.editWindowMinutes"]);
  });

  it("still refuses a blank name and a name or code another project has", () => {
    const initial = opened();
    expect(
      sections(validateProjectEdit(initial, { ...initial, name: " " }, POLICY))
    ).toEqual(["details.name"]);
    expect(
      sections(
        validateProjectEdit(
          initial,
          { ...initial, name: "Taken", key: "SHOP" },
          POLICY,
          { nameError: "Name in use", keyTaken: true }
        )
      )
    ).toEqual(["details.name", "details.key"]);
  });

  it("stores the same columns a new project gets for the same values", () => {
    const values = defaults({
      key: "web",
      note: "Storefront",
      reviewWorkflowEnabled: true,
      revertWindowMode: "custom",
      revertWindowMinutes: "10",
      abandonedRunMode: "custom",
      abandonedRunMinutes: "45",
      requirementsEnabled: true,
      quarantineAutoReleasePasses: "7",
    });
    const created = plan(values).project as Record<string, unknown>;
    const stored = storedProjectSettings(values, POLICY);
    for (const column of [
      "name",
      "note",
      "key",
      "isCompleted",
      "completedAt",
      "defaultAccessType",
      "aiEnabled",
      "aiUseSystemDefault",
      "reviewWorkflowEnabled",
      "revertDecisionDurationSeconds",
      "excludeNotStartedFromRuns",
      "autoLockCompositionOnInProgress",
      "enforceCaseDependencies",
      "abandonedRunIdleMinutes",
      "requireResultFlipJustification",
      "requireIssueOnFailure",
      "editResultsDurationSeconds",
      "requirementsEnabled",
      "failureTriageEnabled",
      "failureTriageAutoClassify",
      "quarantineAutoRelease",
      "quarantineAutoReleasePasses",
      "riskScoringEnabled",
      "quickScriptEnabled",
    ] as const) {
      expect(created[column], column).toEqual(stored[column]);
    }
  });
});
