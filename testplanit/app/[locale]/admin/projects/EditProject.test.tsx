import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Stored = ReturnType<typeof storedProject>;

const mockUpdate = vi.fn();
const mockLinks = {
  templates: { create: vi.fn(), remove: vi.fn() },
  workflows: { create: vi.fn(), remove: vi.fn() },
  statuses: { create: vi.fn(), remove: vi.fn() },
  milestoneTypes: { create: vi.fn(), remove: vi.fn() },
  configurations: { create: vi.fn(), remove: vi.fn() },
  exportTemplates: { create: vi.fn(), remove: vi.fn() },
};
const mockModel = { create: vi.fn(), update: vi.fn(), remove: vi.fn() };
let mockStored: Stored | undefined;
let mockAssignments: { userId: string }[] | undefined;
let mockInboundWebhooks: { id: string }[] = [];

vi.mock("@zenstackhq/tanstack-query/react", () => {
  const links = (model: { create: unknown; remove: unknown }) => ({
    useCreateMany: () => ({ mutateAsync: model.create }),
    useDeleteMany: () => ({ mutateAsync: model.remove }),
  });
  return {
    useClientQueries: () => ({
      projects: {
        useUpdate: () => ({ mutateAsync: mockUpdate }),
        useFindFirst: () => ({ data: mockStored }),
      },
      templateProjectAssignment: links(mockLinks.templates),
      projectWorkflowAssignment: links(mockLinks.workflows),
      projectStatusAssignment: links(mockLinks.statuses),
      milestoneTypesAssignment: links(mockLinks.milestoneTypes),
      projectConfigurationAssignment: links(mockLinks.configurations),
      caseExportTemplateProjectAssignment: links(mockLinks.exportTemplates),
      projectLlmIntegration: {
        useCreate: () => ({ mutateAsync: mockModel.create }),
        useUpdate: () => ({ mutateAsync: mockModel.update }),
        useDelete: () => ({ mutateAsync: mockModel.remove }),
      },
      webhookConfig: { useFindMany: () => ({ data: mockInboundWebhooks }) },
      userProjectPermission: {
        useFindMany: () => ({
          data: [{ userId: "u1", accessType: "SPECIFIC_ROLE", roleId: 4 }],
          isLoading: false,
        }),
      },
      groupProjectPermission: { useFindMany: () => ({ data: [] }) },
      projectAssignment: {
        useFindMany: () => ({ data: mockAssignments, isLoading: false }),
      },
    }),
  };
});

const mockInvalidate = vi.fn();
vi.mock("@tanstack/react-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-query")>()),
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));

const mockSwitchTracker = vi.fn();
const mockRemoveTracker = vi.fn();
vi.mock("~/app/actions/project-integration", () => ({
  switchProjectIntegration: (...args: unknown[]) => mockSwitchTracker(...args),
  removeProjectIntegration: (...args: unknown[]) => mockRemoveTracker(...args),
}));

// What both project dialogs offer. Template 99, which the project is linked
// to, is not in it: it stands for one switched off since.
const mockWizardData = {
  templates: [
    { id: 1, templateName: "Default", isDefault: true, caseFields: [] },
    { id: 2, templateName: "API", isDefault: false, caseFields: [] },
    { id: 3, templateName: "Mobile", isDefault: false, caseFields: [] },
  ],
  workflows: [
    { id: 11, scope: "CASES", workflowType: "NOT_STARTED" },
    { id: 12, scope: "RUNS", workflowType: "DONE" },
  ],
  switchedOffAiDraftStates: [],
  statuses: [{ id: 21 }, { id: 22 }],
  milestoneTypes: [{ id: 31 }],
  configurations: [{ id: 41, name: "Chrome" }],
  integrations: [
    { id: 61, name: "Jira", provider: "JIRA" },
    { id: 62, name: "GitHub", provider: "GITHUB" },
  ],
  llmIntegrations: [
    { id: 71, name: "Claude", provider: "ANTHROPIC", llmProviderConfig: null },
  ],
  promptConfigs: [],
  exportTemplates: [{ id: 51, name: "Playwright" }],
  roles: [{ id: 4, name: "Tester", isDefault: false }],
  allUsers: [],
  allGroups: [{ id: 9, assignedUsers: [] }],
  rolesLoading: false,
  allUsersLoading: false,
  groupsLoading: false,
  isLoading: false,
  linkedListsLoading: false,
  policy: {
    recordKeysEnabled: true,
    editWindowLocked: false,
    editWindowMaxMinutes: null,
    revertWindowLocked: false,
    revertWindowMaxMinutes: null,
  },
  recordKeysEnabled: true,
  formatKey: (_type: string, key: string, id: number) => `${key}-TC-${id}`,
  reviewSystemDisabled: false,
  defaultRevertMinutes: 5,
  systemAbandonedMinutes: null,
};
vi.mock("./wizard/useProjectWizardData", () => ({
  useProjectWizardData: () => mockWizardData,
}));

const mockSaveAccess = vi.fn();
vi.mock("~/hooks/useProjectAccessForm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useProjectAccessForm")>()),
  useSaveProjectAccess: () => mockSaveAccess,
}));

const mockKeyAvailability = vi.fn();
vi.mock("~/hooks/useProjectKeyAvailability", () => ({
  useProjectKeyAvailability: (args: unknown) => mockKeyAvailability(args),
}));

const mockApiFetch = vi.fn();
vi.mock("~/lib/basePath", () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
}));

const mockToast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: mockToast }));

vi.mock("@/components/UploadProjectIcon", () => ({ default: () => null }));
vi.mock("@/components/ui/help-popover", () => ({ HelpPopover: () => null }));
vi.mock("@/components/forms/DatePickerField", () => ({
  DatePickerField: () => <div data-testid="completed-on" />,
}));

// The two access tables have their own coverage; here each shows the state it
// was handed and the user table offers one edit.
vi.mock("./ProjectUserPermissions", () => ({
  ProjectUserPermissions: ({ watch, setValue, projectId, isLoading }: any) => (
    <div
      data-testid="user-editor"
      data-project-id={projectId}
      data-loading={String(isLoading)}
    >
      {JSON.stringify(watch("userPermissions"))}
      <button
        type="button"
        data-testid="add-user"
        onClick={() =>
          setValue(
            "userPermissions.u2",
            { accessType: "GLOBAL_ROLE", roleId: "NONE" },
            { shouldDirty: true }
          )
        }
      />
    </div>
  ),
}));
vi.mock("./ProjectGroupPermissions", () => ({
  ProjectGroupPermissions: ({ watch, isLoading }: any) => (
    <div data-testid="group-editor" data-loading={String(isLoading)}>
      {JSON.stringify(watch("groupPermissions"))}
    </div>
  ),
}));

// The Details and Access sections are the real ones. The other five have
// their own coverage; here each offers the edits these tests make.
vi.mock("./wizard/sections/TemplatesSection", () => ({
  TemplatesSection: ({ form }: any) => (
    <div data-testid="templates-section">
      {JSON.stringify(form.watch("selectedTemplates"))}
      <button
        type="button"
        data-testid="swap-templates"
        onClick={() => {
          form.setValue("selectedTemplates", [1, 3]);
          form.setValue("defaultTemplateId", 3);
        }}
      />
    </div>
  ),
}));
vi.mock("./wizard/sections/WorkflowsSection", () => ({
  WorkflowsSection: ({ form }: any) => (
    <>
      <button
        type="button"
        data-testid="drop-status"
        onClick={() => form.setValue("selectedStatuses", [21])}
      />
      <button
        type="button"
        data-testid="drop-every-status"
        onClick={() => form.setValue("selectedStatuses", [])}
      />
    </>
  ),
}));
vi.mock("./wizard/sections/IntegrationsSection", () => ({
  IntegrationsSection: ({ form, integrations, issueTrackerNotice }: any) => (
    <div data-testid="integrations-section">
      {integrations.map((entry: { id: number; name: string }) => (
        <span key={entry.id}>{entry.name}</span>
      ))}
      <button
        type="button"
        data-testid="tracker-github"
        onClick={() => form.setValue("selectedIntegration", 62)}
      />
      <button
        type="button"
        data-testid="tracker-none"
        onClick={() => form.setValue("selectedIntegration", null)}
      />
      <button
        type="button"
        data-testid="model-claude"
        onClick={() => form.setValue("selectedLlmIntegration", 71)}
      />
      <button
        type="button"
        data-testid="model-system-default"
        onClick={() => form.setValue("selectedLlmIntegration", null)}
      />
      {issueTrackerNotice}
    </div>
  ),
}));
vi.mock("./wizard/sections/RulesSection", () => ({
  RulesSection: ({ form }: any) => (
    <button
      type="button"
      data-testid="review-on"
      onClick={() => form.setValue("reviewWorkflowEnabled", true)}
    />
  ),
}));
vi.mock("./wizard/sections/FeaturesSection", () => ({
  FeaturesSection: ({ form }: any) => (
    <button
      type="button"
      data-testid="requirements-on"
      onClick={() => form.setValue("requirementsEnabled", true)}
    />
  ),
}));

import type { ExtendedProjects } from "./columns";
import { EditProjectModal, editProjectSectionForTab } from "./EditProject";

// The table row the dialog is opened from; what it edits is read afresh.
const project = { id: 42, name: "Web Shop", key: "WEB" } as ExtendedProjects;

function storedProject() {
  return {
    id: 42,
    name: "Web Shop",
    key: "WEB" as string | null,
    iconUrl: null,
    note: "Storefront",
    isCompleted: false,
    completedAt: null,
    defaultAccessType: "NO_ACCESS",
    defaultRoleId: null,
    defaultTemplateId: 2,
    promptConfigId: null,
    aiEnabled: true,
    aiUseSystemDefault: false,
    reviewWorkflowEnabled: false,
    // A minute and a half: the dialog shows it rounded, as 2 minutes.
    revertDecisionDurationSeconds: 90,
    excludeNotStartedFromRuns: false,
    autoLockCompositionOnInProgress: false,
    enforceCaseDependencies: false,
    abandonedRunIdleMinutes: null,
    abandonedRunStateId: null,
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
    defaultCaseExportTemplateId: null,
    assignedTemplates: [
      { templateId: 1 },
      { templateId: 2 },
      { templateId: 99 },
    ],
    assignedWorkflows: [{ workflowId: 11 }, { workflowId: 12 }],
    assignedStatuses: [{ statusId: 21 }, { statusId: 22 }],
    milestoneTypes: [{ milestoneTypeId: 31 }],
    assignedConfigurations: [] as { configurationId: number }[],
    assignedExportTemplates: [] as { templateId: number }[],
    projectIntegrations: [
      {
        id: "link-jira",
        integration: { id: 61, name: "Jira", provider: "JIRA", settings: null },
      },
    ],
    projectLlmIntegrations: [] as { id: string; llmIntegrationId: number }[],
  };
}

const DEFAULT = { accessType: "PROJECT_DEFAULT", roleId: "NONE" };
const initialAccess = {
  userPermissions: { u1: { accessType: "SPECIFIC_ROLE", roleId: "4" } },
  groupPermissions: { "9": DEFAULT },
};

function nameCheckAnswers(answer: { isUnique: boolean; message?: string }) {
  mockApiFetch.mockResolvedValue({ ok: true, json: async () => answer });
}

describe("EditProjectModal", () => {
  const onClose = vi.fn();
  const open = (
    props: Partial<React.ComponentProps<typeof EditProjectModal>> = {}
  ) =>
    render(
      <EditProjectModal project={project} isOpen onClose={onClose} {...props} />
    );

  const nameInput = () =>
    screen.getByTestId("wizard-project-name-input") as HTMLInputElement;
  const save = () => screen.getByTestId("edit-project-save");
  const goTo = (section: string) =>
    fireEvent.click(screen.getByTestId(`project-wizard-section-${section}`));
  const saved = () => waitFor(() => expect(onClose).toHaveBeenCalled());
  const linkWrites = () =>
    Object.values(mockLinks).flatMap((model) => [
      ...model.create.mock.calls,
      ...model.remove.mock.calls,
    ]);

  beforeEach(() => {
    vi.clearAllMocks();
    mockStored = storedProject();
    mockAssignments = [{ userId: "u1" }];
    mockInboundWebhooks = [];
    mockWizardData.recordKeysEnabled = true;
    mockWizardData.policy.recordKeysEnabled = true;
    mockKeyAvailability.mockReturnValue({ taken: false, pending: false });
    mockUpdate.mockResolvedValue({ id: 42 });
    mockSaveAccess.mockResolvedValue(true);
    mockSwitchTracker.mockResolvedValue({ success: true });
    mockRemoveTracker.mockResolvedValue({ success: true });
    nameCheckAnswers({ isUnique: true });
  });

  it("lists the same seven sections as the new project dialog, filled from the project", () => {
    open();
    const rail = screen.getByTestId("project-wizard-rail");
    expect(
      [...rail.querySelectorAll("button")].map((button) =>
        button.getAttribute("data-testid")
      )
    ).toEqual(
      [
        "details",
        "templates",
        "workflows",
        "integrations",
        "rules",
        "features",
        "access",
      ].map((id) => `project-wizard-section-${id}`)
    );
    expect(
      screen.getByTestId("project-wizard-section-details")
    ).toHaveAttribute("aria-current", "step");
    expect(
      screen.getByTestId("project-wizard-summary-details")
    ).toHaveTextContent("Web Shop · WEB");
    expect(
      screen.getByTestId("project-wizard-summary-integrations")
    ).toHaveTextContent("Jira");

    expect(nameInput()).toHaveValue("Web Shop");
    expect(screen.getByTestId("wizard-project-key-input")).toHaveValue("WEB");
    expect(screen.getByDisplayValue("Storefront")).toBeVisible();
    expect(screen.getByTestId("project-wizard-next")).toBeEnabled();
    expect(screen.getByTestId("project-wizard-previous")).toBeDisabled();
  });

  it("leaves out the text about a new project's starting values", () => {
    open();
    expect(
      screen.queryByText("admin.projects.wizard.intro.details")
    ).toBeNull();
  });

  it("shows only what the sections offer of the project's links", () => {
    open({ initialSection: "templates" });
    expect(screen.getByTestId("templates-section")).toHaveTextContent("[1,2]");
  });

  it("waits for the project's stored values before showing a section or offering Save", () => {
    mockStored = undefined;
    const { unmount } = open();
    expect(screen.getByTestId("project-wizard-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("wizard-project-name-input")).toBeNull();
    expect(save()).toBeDisabled();
    unmount();

    mockStored = storedProject();
    mockAssignments = undefined;
    open({ initialSection: "access" });
    expect(screen.getByTestId("project-wizard-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("user-editor")).toBeNull();
    expect(save()).toBeDisabled();
  });

  it("opens on the section asked for, filled from what is stored", () => {
    open({ initialSection: "access" });
    expect(screen.getByTestId("project-wizard-panel-access")).toBeVisible();
    expect(screen.getByTestId("user-editor")).toHaveTextContent(
      JSON.stringify(initialAccess.userPermissions)
    );
    expect(screen.getByTestId("user-editor")).toHaveAttribute(
      "data-project-id",
      "42"
    );
    expect(screen.getByTestId("group-editor")).toHaveTextContent(
      JSON.stringify(initialAccess.groupPermissions)
    );
  });

  it("maps a link's tab to its section", () => {
    expect(editProjectSectionForTab("rules")).toBe("rules");
    expect(editProjectSectionForTab("users")).toBe("access");
    expect(editProjectSectionForTab("groups")).toBe("access");
    expect(editProjectSectionForTab("nonsense")).toBe("details");
    expect(editProjectSectionForTab(null)).toBe("details");
  });

  it("does not offer Save without a name or while the project code is being checked", () => {
    mockKeyAvailability.mockReturnValue({ taken: false, pending: true });
    const { unmount } = open();
    expect(save()).toBeDisabled();
    unmount();

    mockKeyAvailability.mockReturnValue({ taken: false, pending: false });
    open();
    expect(save()).toBeEnabled();
    fireEvent.change(nameInput(), { target: { value: "  " } });
    expect(save()).toBeDisabled();
  });

  it("writes nothing to the project when nothing was changed", async () => {
    open();
    fireEvent.click(save());

    await saved();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(linkWrites()).toEqual([]);
    expect(mockSwitchTracker).not.toHaveBeenCalled();
    expect(mockRemoveTracker).not.toHaveBeenCalled();
    expect(mockModel.create).not.toHaveBeenCalled();
    expect(mockToast.success).toHaveBeenCalledWith(
      "common.messages.projectUpdated"
    );
  });

  it("saves only the details that changed, and the access edit against the stored access", async () => {
    open();
    fireEvent.change(nameInput(), { target: { value: " Web Store " } });
    goTo("access");
    fireEvent.click(screen.getByTestId("add-user"));
    fireEvent.click(save());

    await saved();
    expect(mockApiFetch).toHaveBeenCalledWith(
      "/api/admin/validate-project-name",
      expect.objectContaining({
        body: JSON.stringify({ name: " Web Store ", excludeId: 42 }),
      })
    );
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: 42 },
      data: { name: "Web Store" },
    });
    expect(mockSaveAccess).toHaveBeenCalledWith({
      initial: initialAccess,
      submitted: expect.objectContaining({
        userPermissions: {
          ...initialAccess.userPermissions,
          u2: { accessType: "GLOBAL_ROLE", roleId: "NONE" },
        },
        groupPermissions: initialAccess.groupPermissions,
      }),
      assignedUserIds: ["u1"],
    });
  });

  it("writes a changed project code, checked against other projects only", async () => {
    open();
    fireEvent.change(screen.getByTestId("wizard-project-key-input"), {
      target: { value: "shop" },
    });
    fireEvent.click(save());

    await saved();
    expect(mockUpdate.mock.calls[0][0].data).toEqual({ key: "SHOP" });
    expect(mockKeyAvailability).toHaveBeenLastCalledWith(
      expect.objectContaining({
        key: "SHOP",
        excludeProjectId: 42,
        currentKey: "WEB",
      })
    );
  });

  it("leaves the project code alone while record keys are off", async () => {
    mockWizardData.recordKeysEnabled = false;
    mockWizardData.policy.recordKeysEnabled = false;
    open();
    expect(screen.queryByTestId("wizard-project-key-input")).toBeNull();
    fireEvent.change(nameInput(), { target: { value: "Web Store" } });
    fireEvent.click(save());

    await saved();
    expect(mockUpdate.mock.calls[0][0].data).toEqual({ name: "Web Store" });
  });

  it("adds and removes template links, and never the one that is not offered", async () => {
    open({ initialSection: "templates" });
    fireEvent.click(screen.getByTestId("swap-templates"));
    fireEvent.click(save());

    await saved();
    expect(mockLinks.templates.create).toHaveBeenCalledWith({
      data: [{ templateId: 3, projectId: 42 }],
      skipDuplicates: true,
    });
    expect(mockLinks.templates.remove).toHaveBeenCalledWith({
      where: { projectId: 42, templateId: { in: [2] } },
    });
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: 42 },
      data: { defaultTemplateId: 3 },
    });
    expect(mockLinks.templates.create.mock.invocationCallOrder[0]).toBeLessThan(
      mockUpdate.mock.invocationCallOrder[0]
    );
    expect(mockUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      mockLinks.templates.remove.mock.invocationCallOrder[0]
    );
  });

  it("removes a status the project no longer uses", async () => {
    open({ initialSection: "workflows" });
    fireEvent.click(screen.getByTestId("drop-status"));
    fireEvent.click(save());

    await saved();
    expect(mockLinks.statuses.remove).toHaveBeenCalledWith({
      where: { projectId: 42, statusId: { in: [22] } },
    });
    expect(mockLinks.statuses.create).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("writes a changed rule and a changed feature, and no stored window it only rounded", async () => {
    open({ initialSection: "rules" });
    fireEvent.click(screen.getByTestId("review-on"));
    goTo("features");
    fireEvent.click(screen.getByTestId("requirements-on"));
    fireEvent.click(save());

    await saved();
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: 42 },
      data: { reviewWorkflowEnabled: true, requirementsEnabled: true },
    });
  });

  it("says what switching the issue tracker does, then switches it on Save", async () => {
    mockInboundWebhooks = [{ id: "hook" }];
    open({ initialSection: "integrations" });
    expect(
      screen.queryByTestId("edit-project-tracker-change-warning")
    ).toBeNull();

    fireEvent.click(screen.getByTestId("tracker-github"));
    const warning = screen.getByTestId("edit-project-tracker-change-warning");
    expect(warning).toHaveTextContent(
      "projects.settings.integrations.integration.switchTrackerWarningTitle"
    );
    expect(warning).toHaveTextContent(
      "projects.settings.integrations.integration.switchWarning4"
    );
    expect(mockSwitchTracker).not.toHaveBeenCalled();

    fireEvent.click(save());
    await saved();
    expect(mockSwitchTracker).toHaveBeenCalledWith({
      projectId: 42,
      integrationId: 62,
    });
    expect(mockRemoveTracker).not.toHaveBeenCalled();
    expect(mockInvalidate).toHaveBeenCalled();
  });

  it("says what removing the issue tracker does, then removes it on Save", async () => {
    open({ initialSection: "integrations" });
    fireEvent.click(screen.getByTestId("tracker-none"));
    const warning = screen.getByTestId("edit-project-tracker-change-warning");
    expect(warning).toHaveTextContent(
      "projects.settings.integrations.integration.removeWarningTitle"
    );
    expect(warning).not.toHaveTextContent("removeWarning4");

    fireEvent.click(save());
    await saved();
    expect(mockRemoveTracker).toHaveBeenCalledWith("link-jira");
    expect(mockSwitchTracker).not.toHaveBeenCalled();
  });

  it("stays on Integrations when the tracker could not be switched", async () => {
    mockSwitchTracker.mockResolvedValue({ success: false, error: "Forbidden" });
    open({ initialSection: "integrations" });
    fireEvent.click(screen.getByTestId("tracker-github"));
    fireEvent.click(save());

    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith("Forbidden")
    );
    expect(screen.getByTestId("integrations-section")).toBeVisible();
    expect(mockSaveAccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps offering a tracker the project uses that new projects are not offered", () => {
    mockStored = {
      ...storedProject(),
      projectIntegrations: [
        {
          id: "link-old",
          integration: {
            id: 60,
            name: "Old Redmine",
            provider: "REDMINE",
            settings: null,
          },
        },
      ],
    };
    open({ initialSection: "integrations" });
    expect(screen.getByTestId("integrations-section")).toHaveTextContent(
      "Old Redmine"
    );
  });

  it("gives a project without a model one of its own", async () => {
    open({ initialSection: "integrations" });
    fireEvent.click(screen.getByTestId("model-claude"));
    fireEvent.click(save());

    await saved();
    expect(mockModel.create).toHaveBeenCalledWith({
      data: { projectId: 42, llmIntegrationId: 71, isActive: true },
    });
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("moves a project from its own model to the system default", async () => {
    mockStored = {
      ...storedProject(),
      projectLlmIntegrations: [{ id: "model-link", llmIntegrationId: 71 }],
    };
    open({ initialSection: "integrations" });
    fireEvent.click(screen.getByTestId("model-system-default"));
    fireEvent.click(save());

    await saved();
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: 42 },
      data: { aiUseSystemDefault: true },
    });
    expect(mockModel.remove).toHaveBeenCalledWith({
      where: { id: "model-link" },
    });
    expect(mockModel.create).not.toHaveBeenCalled();
  });

  it("saves a project that already lacked statuses, and refuses to take the last one away", async () => {
    mockStored = { ...storedProject(), assignedStatuses: [] };
    const { unmount } = open();
    fireEvent.change(nameInput(), { target: { value: "Web Store" } });
    fireEvent.click(save());
    await saved();
    unmount();

    onClose.mockClear();
    mockStored = storedProject();
    open({ initialSection: "details" });
    goTo("workflows");
    fireEvent.click(screen.getByTestId("drop-every-status"));
    goTo("details");
    fireEvent.click(save());
    await waitFor(() =>
      expect(screen.getByTestId("project-wizard-panel-workflows")).toBeVisible()
    );
    expect(mockLinks.statuses.remove).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("opens the section that still needs an answer and saves nothing", async () => {
    nameCheckAnswers({ isUnique: false, message: "Name in use" });
    open();
    fireEvent.change(nameInput(), { target: { value: "Other Shop" } });
    goTo("access");
    fireEvent.click(save());

    await waitFor(() =>
      expect(screen.getByTestId("project-wizard-panel-details")).toBeVisible()
    );
    expect(screen.getByTestId("wizard-project-name-error")).toHaveTextContent(
      "Name in use"
    );
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockSaveAccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("refuses a project code another project uses", async () => {
    mockKeyAvailability.mockReturnValue({ taken: true, pending: false });
    open();
    fireEvent.change(screen.getByTestId("wizard-project-key-input"), {
      target: { value: "shop" },
    });
    goTo("access");
    fireEvent.click(save());

    await waitFor(() =>
      expect(screen.getByTestId("wizard-project-key-taken")).toBeVisible()
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("shows a name the database refused under the name field", async () => {
    mockUpdate.mockRejectedValue({
      info: { message: "duplicate key value violates unique constraint" },
    });
    open();
    fireEvent.change(nameInput(), { target: { value: "Web Store" } });
    goTo("access");
    fireEvent.click(save());

    await waitFor(() =>
      expect(
        screen.getByTestId("wizard-project-name-error")
      ).toBeInTheDocument()
    );
    expect(mockSaveAccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("stays open on Access and says so when the access could not be saved", async () => {
    mockSaveAccess.mockResolvedValue(false);
    open();
    fireEvent.click(save());

    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        "common.messages.projectUpdateError"
      )
    );
    expect(screen.getByTestId("project-wizard-panel-access")).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });
});
