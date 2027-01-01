import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: vi.fn(() => (key: string) => key),
  useLocale: vi.fn(() => "en-US"),
}));

vi.mock("next-auth/react", () => ({
  useSession: vi.fn(() => ({
    data: { user: { id: "user-1", preferences: {} } },
    status: "authenticated",
    update: vi.fn(),
  })),
}));

// Read-only children that are irrelevant to the Risk Score gating.
vi.mock("~/components/comments/CommentsSection", () => ({
  CommentsSection: () => null,
}));
vi.mock("@/components/AttachmentsDisplay", () => ({
  AttachmentsDisplay: () => null,
}));
vi.mock("@/components/tables/AttachmentsListDisplay", () => ({
  AttachmentsListDisplay: () => null,
}));
vi.mock("@/components/AttachmentsCarousel", () => ({
  AttachmentsCarousel: () => null,
}));
vi.mock("@/components/tables/IssuesDisplay", () => ({
  IssuesDisplay: () => null,
}));
vi.mock("@/components/tables/TagDisplay", () => ({ TagsDisplay: () => null }));
vi.mock("@/components/issues/UnifiedIssueManager", () => ({
  UnifiedIssueManager: () => null,
}));
vi.mock("@/components/ManageTags", () => ({ ManageTags: () => null }));
vi.mock("@/components/UploadAttachments", () => ({ default: () => null }));
vi.mock("@/components/CreationInfo", () => ({
  CreationInfo: (props: {
    userId?: string | null;
    createdAt?: string | null;
    variant?: "created" | "updated";
  }) => (
    <div
      data-testid={
        props.variant === "updated" ? "update-info" : "creation-info"
      }
    >
      {`${props.userId} ${props.createdAt}`}
    </div>
  ),
}));

import TestCaseFormControls from "./TestCaseFormControl";

function renderPanel({
  riskScore,
  riskScoringEnabled,
}: {
  riskScore: number | null;
  riskScoringEnabled: boolean;
}) {
  return render(
    <TestCaseFormControls
      isEditMode={false}
      isSubmitting={false}
      testcase={{
        id: 1,
        automated: false,
        riskScore,
        riskReasons: null,
        caseTags: [],
        caseIssues: [],
        attachments: [],
      }}
      setSelectedFiles={vi.fn()}
      selectedFiles={[]}
      handleSelect={vi.fn()}
      selectedAttachmentIndex={null}
      selectedAttachments={[]}
      handleClose={vi.fn()}
      errors={{}}
      canAddEdit={false}
      riskScoringEnabled={riskScoringEnabled}
    />
  );
}

describe("TestCaseFormControls risk score", () => {
  it("shows the score when risk scoring is on and the case is scored", () => {
    renderPanel({ riskScore: 72, riskScoringEnabled: true });
    expect(screen.getByTestId("risk-score-badge")).toHaveTextContent("72");
  });

  it("omits the item entirely when the case has no score yet", () => {
    renderPanel({ riskScore: null, riskScoringEnabled: true });
    expect(screen.queryByTestId("risk-score-badge")).toBeNull();
    // Hidden, not rendered as a dash: the empty cell must not appear either.
    expect(screen.queryByTestId("risk-score-empty")).toBeNull();
  });

  it("omits the item when risk scoring is off for the project", () => {
    renderPanel({ riskScore: 72, riskScoringEnabled: false });
    expect(screen.queryByTestId("risk-score-badge")).toBeNull();
  });
});

describe("TestCaseFormControls created and updated info", () => {
  const renderWithVersions = (
    versions: {
      version: number;
      creatorId: string;
      createdAt: string;
    }[],
    currentVersion: number
  ) =>
    render(
      <TestCaseFormControls
        isEditMode={false}
        isSubmitting={false}
        testcase={{
          id: 1,
          automated: false,
          caseTags: [],
          caseIssues: [],
          attachments: [],
          creator: { id: "case-creator" },
          creatorId: "case-creator",
          createdAt: "2026-01-01T00:00:00.000Z",
          currentVersion,
        }}
        setSelectedFiles={vi.fn()}
        selectedFiles={[]}
        handleSelect={vi.fn()}
        selectedAttachmentIndex={null}
        selectedAttachments={[]}
        handleClose={vi.fn()}
        errors={{}}
        canAddEdit={false}
        versions={versions}
      />
    );

  it("shows the first version's author as the creator and the current version's as the last updater", () => {
    renderWithVersions(
      [
        { version: 2, creatorId: "editor", createdAt: "2026-02-01" },
        { version: 1, creatorId: "author", createdAt: "2026-01-01" },
      ],
      2
    );

    expect(screen.getByTestId("creation-info")).toHaveTextContent(
      "author 2026-01-01"
    );
    expect(screen.getByTestId("update-info")).toHaveTextContent(
      "editor 2026-02-01"
    );
  });

  it("shows only the creation while the case has just its first version", () => {
    renderWithVersions(
      [{ version: 1, creatorId: "author", createdAt: "2026-01-01" }],
      1
    );

    expect(screen.getByTestId("creation-info")).toHaveTextContent("author");
    expect(screen.queryByTestId("update-info")).toBeNull();
  });

  it("shows the case's own creator when it has no versions", () => {
    renderWithVersions([], 1);

    expect(screen.getByTestId("creation-info")).toHaveTextContent(
      "case-creator 2026-01-01T00:00:00.000Z"
    );
    expect(screen.queryByTestId("update-info")).toBeNull();
  });
});
