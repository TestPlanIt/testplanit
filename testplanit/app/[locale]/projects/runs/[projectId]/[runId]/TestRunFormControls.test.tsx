import { render, screen } from "@testing-library/react";
import { FormProvider, useForm } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";

// --- Mocks ---

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("~/hooks/useResultWindow", () => ({
  useTestRunResultWindow: () => ({ startDate: null, endDate: null }),
}));

vi.mock("./TestCasesSection", () => ({}));

vi.mock("@/components/AttachmentsDisplay", () => ({
  AttachmentsDisplay: ({ attachments }: any) => (
    <ul data-testid="attachments-display">
      {attachments.map((attachment: any) => (
        <li key={attachment.id}>{attachment.name}</li>
      ))}
    </ul>
  ),
}));

vi.mock("@/components/tables/TagDisplay", () => ({
  TagsDisplay: ({ name }: any) => <span data-testid="tag">{name}</span>,
}));

vi.mock("@/components/tables/IssuesDisplay", () => ({
  IssuesDisplay: ({ name }: any) => <span data-testid="issue">{name}</span>,
}));

vi.mock("@/components/UploadAttachments", () => ({
  default: () => <div data-testid="upload-attachments" />,
}));

vi.mock("@/components/ManageTags", () => ({
  ManageTags: () => <div data-testid="manage-tags" />,
}));

vi.mock("@/components/issues/UnifiedIssueManager", () => ({
  UnifiedIssueManager: () => <div data-testid="issue-manager" />,
}));

vi.mock("@/components/ConfigurationNameDisplay", () => ({
  ConfigurationNameDisplay: () => <span />,
}));
vi.mock("@/components/CreationInfo", () => ({
  CreationInfo: () => <span />,
}));
vi.mock("@/components/ResultDatesInfo", () => ({
  ResultDatesInfo: () => <span />,
}));
vi.mock("@/components/DynamicIcon", () => ({
  default: () => <span />,
}));
vi.mock("@/components/forms/ConfigurationSelect", () => ({
  ConfigurationSelect: () => <span />,
}));
vi.mock("@/components/forms/MilestoneSelect", () => ({
  MilestoneSelect: () => <span />,
}));
vi.mock("@/components/WorkflowStateDisplay", () => ({
  WorkflowStateDisplay: () => <span />,
}));

import TestRunFormControls from "./TestRunFormControls";

const attachment = (id: number, name: string, isDeleted: boolean) => ({
  id,
  name,
  isDeleted,
  url: `https://files.example/${id}`,
  createdAt: new Date("2026-01-01"),
});

const testRun: any = {
  id: 7,
  name: "Regression",
  isCompleted: false,
  createdAt: new Date("2026-01-01"),
  createdBy: { id: "u1", name: "Sam" },
  state: { id: 1, name: "In Progress", icon: null, color: null },
  configuration: null,
  milestone: null,
  testCases: [],
  tags: [
    { id: 1, name: "smoke", isDeleted: false },
    { id: 2, name: "retired-tag", isDeleted: true },
  ],
  issues: [
    { id: 10, name: "BUG-1", externalId: "1", isDeleted: false },
    { id: 11, name: "BUG-GONE", externalId: "2", isDeleted: true },
  ],
  attachments: [
    attachment(100, "kept.png", false),
    attachment(101, "removed.png", true),
  ],
};

function Harness({ run }: { run: any }) {
  const methods = useForm({
    defaultValues: { stateId: 1, attachments: [] },
  });

  return (
    <FormProvider {...methods}>
      <TestRunFormControls
        isEditMode={false}
        isSubmitting={false}
        testRun={run}
        control={methods.control}
        errors={{}}
        workflows={[]}
        milestones={[]}
        selectedTags={[]}
        setSelectedTags={vi.fn()}
        projectId="42"
        handleFileSelect={vi.fn()}
        handleSelect={vi.fn()}
        selectedIssues={[]}
        setSelectedIssues={vi.fn()}
        canAddEdit
      />
    </FormProvider>
  );
}

// #805: tags and attachments are soft-deleted and stay linked to the run, so
// the read-only view listed the deleted ones too — an attachment deleted in
// edit mode was back on the page after Save.
describe("TestRunFormControls (view mode)", () => {
  it("leaves out deleted attachments and tags", () => {
    render(<Harness run={testRun} />);

    expect(screen.getByText("kept.png")).toBeInTheDocument();
    expect(screen.queryByText("removed.png")).not.toBeInTheDocument();

    expect(screen.getByText("smoke")).toBeInTheDocument();
    expect(screen.queryByText("retired-tag")).not.toBeInTheDocument();
  });

  it("shows None once every attachment and tag is deleted", () => {
    render(
      <Harness
        run={{
          ...testRun,
          tags: [testRun.tags[1]],
          attachments: [testRun.attachments[1]],
        }}
      />
    );

    expect(screen.queryByTestId("tag")).not.toBeInTheDocument();
    expect(screen.queryByText("removed.png")).not.toBeInTheDocument();
    // Milestone, tags and attachments.
    expect(screen.getAllByText("common.access.none")).toHaveLength(3);
  });

  it("strikes through a deleted milestone and leaves a live one plain", () => {
    const milestone = { id: 3, name: "Sprint 5", milestoneType: null };
    const { rerender } = render(
      <Harness
        run={{ ...testRun, milestone: { ...milestone, isDeleted: true } }}
      />
    );
    expect(
      screen.getByText("Sprint 5").closest(".line-through")
    ).not.toBeNull();

    rerender(
      <Harness
        run={{ ...testRun, milestone: { ...milestone, isDeleted: false } }}
      />
    );
    expect(screen.getByText("Sprint 5").closest(".line-through")).toBeNull();
  });

  // Unlinking a tracker issue from its last artifact flags its row deleted,
  // and linking the same ticket again reuses that row without clearing the
  // flag. A linked issue therefore shows whatever the flag says.
  it("still shows a linked issue whose row is flagged deleted", () => {
    render(<Harness run={testRun} />);

    expect(screen.getByText("BUG-1")).toBeInTheDocument();
    expect(screen.getByText("BUG-GONE")).toBeInTheDocument();
  });
});
