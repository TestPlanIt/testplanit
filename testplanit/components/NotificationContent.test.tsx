import { cleanup, render, screen } from "@testing-library/react";
import { useTranslations } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationContent } from "./NotificationContent";

// Mock next-intl
vi.mock("next-intl", () => ({
  useLocale: () => "en",
  useTranslations: vi.fn(),
}));

// Mock navigation
vi.mock("~/lib/navigation", () => ({
  Link: ({ children, href }: any) => <a href={href}>{children}</a>,
}));

// Mock components
vi.mock("@/components/tables/UserNameCell", () => ({
  UserNameCell: ({ userId, hideLink: _hideLink }: any) => (
    <span>{`User ${userId}`}</span>
  ),
}));

vi.mock("@/components/tables/ProjectNameCell", () => ({
  ProjectNameCell: ({ value }: any) => <span>{value}</span>,
}));

vi.mock("@/components/tables/CaseDisplay", () => ({
  CaseDisplay: ({ testCase }: any) => <span>{testCase.name}</span>,
}));

vi.mock("@/components/SessionNameDisplay", () => ({
  SessionNameDisplay: ({ session }: any) => <span>{session.name}</span>,
}));

vi.mock("@/components/TextFromJson", () => ({
  default: ({ jsonString, format }: any) => {
    if (format === "html") {
      const content = JSON.parse(jsonString);
      return <div data-testid="rich-content">{JSON.stringify(content)}</div>;
    }
    return <span>{jsonString}</span>;
  },
}));

vi.mock("@/components/MilestoneNameDisplay", () => ({
  MilestoneNameDisplay: ({ milestone }: any) => <span>{milestone.name}</span>,
}));

describe("NotificationContent", () => {
  beforeEach(() => {
    const mockT = vi.fn((key: string, params?: any) => {
      const translations: Record<string, string> = {
        testCaseAssignmentTitle: "New Test Case Assignment",
        runCaseUnblockedTitle: "Test Case Ready to Execute",
        runCaseUnblockedPrerequisitePassed:
          "{prerequisiteName} passed, so this case assigned to you is no longer blocked:",
        inTestRun: "in test run",
        multipleTestCaseAssignmentTitle: "Multiple Test Cases Assigned",
        sessionAssignmentTitle: "New Session Assignment",
        systemAnnouncementTitle: "System Announcement",
        assignedTestCase: "assigned you to test case",
        assignedMultipleTestCases: "assigned you {count} test cases",
        assignedSession: "assigned you to session",
        inProject: "in project",
        testRun: "Test Run:",
        casesInProject: "{count} cases in <project></project>",
        sentBy: "Sent by {name}",
        // New i18n keys for the four notification types we just
        // refactored to render via t() instead of falling back to the
        // persisted English `notification.title` / `.message` columns.
        shareLinkAccessedTitle: "Shared Report Viewed",
        shareLinkAccessedAnonymousViewer: "Someone",
        shareLinkAccessedMessage:
          '{viewer} viewed your shared report: "{shareTitle}"',
        viewedAt: "Viewed at",
        copyCompleteTitle: "Copy Complete",
        moveCompleteTitle: "Move Complete",
        copyCompleteMessage: "{count} cases copied successfully",
        moveCompleteMessage: "{count} cases moved successfully",
        copyMoveErrorsAppend: ", {errorCount} failed",
        viewTargetRepository: "View target repository",
        userRegisteredTitle: "New User Registration",
        userRegisteredMessageSso:
          "{userName} ({userEmail}) has registered via SSO",
        userRegisteredMessageForm:
          "{userName} ({userEmail}) has registered via the registration form",
        userRegisteredMessageMagicLink:
          "{userName} ({userEmail}) has registered via Magic Link",
        magicLinkSendCeilingTitle: "Magic Link registration emails paused",
        magicLinkSendCeilingMessage: "Reached the limit of {ceiling} an hour.",
        viewUserList: "View user list",
        newReleaseTitle: "TestPlanIt {version} is available",
        newReleaseMessage:
          "You are running {version}. See the release notes before upgrading.",
        newReleaseOnLine:
          "{version} is the newest release on your current line.",
        newReleaseNotesLink: "Release notes",
        casesDraftedTitle: "AI-Drafted Test Cases Ready",
        casesDraftedMessage:
          "{count} test cases were drafted for {issueKey} — review for accuracy.",
        casesDraftedReviewLink: "Review in {folderName}",
        casesUpdatedTitle: "Test Cases Updated After an Issue Change",
        casesUpdatedIssueChanged: "The text of {issueKey} changed.",
        casesUpdatedRewritten: "{count} rewritten",
        casesUpdatedAdded: "{count} added",
        casesUpdatedDeleted: "{count} deleted",
        casesUpdatedSuggested: "{count} suggested",
        casesUpdatedFailedTitle: "Test Cases Could Not Be Updated",
        casesUpdatedFailedMessage: "Could not check {issueKey}",
        casesUpdatedFailedReason: "Reason: {detail}",
        casesUpdatedFailedLink: "View the project's webhooks",
        casesUpdatedReminderTitle: "Suggested Changes Are Waiting",
        casesUpdatedReminderMessage: "{count} still waiting for {issueKey}",
        casesUpdatedLink: "View the test cases",
        webhookEndpointDisabledTitle: "Webhook Endpoint Disabled",
        webhookEndpointDisabledMessage: "{name} in {projectName} was disabled",
        webhookEndpointDisabledSystemMessage:
          "System webhook {name} was disabled",
        webhookEndpointDisabledSystemLink: "View the system webhooks",
        aiStepsDerivedTitle: "AI-Derived Test Steps Ready",
        aiStepsDerivedMessage:
          "{count} test cases were given AI-derived steps — review for accuracy.",
        aiStepsDerivedReviewLink: "Review test run",
        runReadyToCompleteTitle: "Test Run Ready to Complete",
        runReadyToCompleteExecuted: "All {count} cases have been executed.",
      };

      let result = translations[key] || key;
      if (params) {
        Object.entries(params).forEach(([paramKey, value]) => {
          result = result.replace(`{${paramKey}}`, String(value));
        });
      }
      return result;
    });

    // t.rich: substitute params, then put each <tag></tag> where its
    // render function says.
    (mockT as any).rich = (key: string, params: Record<string, any> = {}) => {
      const text = mockT(key, params) as string;
      return text
        .split(/<(\w+)><\/\1>/)
        .map((part, index) =>
          index % 2 === 1 && typeof params[part] === "function"
            ? params[part]()
            : part
        );
    };

    (vi.mocked(useTranslations) as any).mockReturnValue(mockT);
  });

  describe("System Announcements", () => {
    it("should render system announcement with plain text", () => {
      const notification = {
        id: "1",
        type: "SYSTEM_ANNOUNCEMENT",
        title: "Maintenance Notice",
        message: "System will be down for maintenance",
        data: {
          sentByName: "Admin User",
        },
      };

      render(<NotificationContent notification={notification} />);

      // Check title is displayed instead of generic "System Announcement"
      expect(screen.getByText("Maintenance Notice")).toBeInTheDocument();

      // Check message
      expect(
        screen.getByText("System will be down for maintenance")
      ).toBeInTheDocument();

      // Check sent by
      expect(screen.getByText("Sent by Admin User")).toBeInTheDocument();

      // Check for megaphone icon (by class)
      const icon = screen
        .getByText("Maintenance Notice")
        .parentElement?.querySelector("svg");
      expect(icon).toBeInTheDocument();
    });

    it("renders the Magic Link send ceiling alert in the reader's language", () => {
      const notification = {
        id: "1b",
        type: "SYSTEM_ANNOUNCEMENT",
        title: "Stored English title",
        message: "Stored English message",
        data: { alert: "magicLinkSendCeiling", ceiling: 200 },
      };

      render(<NotificationContent notification={notification} />);

      expect(
        screen.getByText("Magic Link registration emails paused")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Reached the limit of 200 an hour.")
      ).toBeInTheDocument();
      expect(
        screen.queryByText("Stored English message")
      ).not.toBeInTheDocument();
    });

    it("should render system announcement with rich content", () => {
      const richContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Important: " },
              {
                type: "text",
                marks: [{ type: "bold" }],
                text: "System Update",
              },
            ],
          },
        ],
      };

      const notification = {
        id: "2",
        type: "SYSTEM_ANNOUNCEMENT",
        title: "System Update",
        message: "Important: System Update", // Plain text version
        data: {
          sentByName: "Admin User",
          richContent: richContent,
        },
      };

      render(<NotificationContent notification={notification} />);

      // Check title
      expect(screen.getByText("System Update")).toBeInTheDocument();

      // Should render rich content component
      expect(screen.getByTestId("rich-content")).toBeInTheDocument();

      // Should not show plain text message when rich content exists
      expect(
        screen.queryByText("Important: System Update")
      ).not.toBeInTheDocument();

      // Check sent by
      expect(screen.getByText("Sent by Admin User")).toBeInTheDocument();
    });

    it("should handle system announcement without sender info", () => {
      const notification = {
        id: "3",
        type: "SYSTEM_ANNOUNCEMENT",
        title: "Anonymous Notice",
        message: "This is an anonymous notification",
        data: {},
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("Anonymous Notice")).toBeInTheDocument();
      expect(
        screen.getByText("This is an anonymous notification")
      ).toBeInTheDocument();

      // Should not show "Sent by" when no sender name
      expect(screen.queryByText(/Sent by/)).not.toBeInTheDocument();
    });
  });

  describe("Work Assignments", () => {
    it("should render test case assignment", () => {
      const notification = {
        id: "4",
        type: "WORK_ASSIGNED",
        title: "Test Case Assignment",
        message: "You have been assigned a test case",
        data: {
          assignedById: "user1",
          testRunId: 123,
          projectId: 456,
          testCaseId: 789,
          testCaseName: "Login Test",
          projectName: "Test Project",
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("New Test Case Assignment")).toBeInTheDocument();
      expect(screen.getByText("assigned you to test case")).toBeInTheDocument();
      expect(screen.getByText("Login Test")).toBeInTheDocument();
      expect(screen.getByText("Test Project")).toBeInTheDocument();

      // Check link
      const link = screen.getByRole("link");
      expect(link).toHaveAttribute(
        "href",
        "/projects/runs/456/123?selectedCase=789"
      );
    });

    it("should render bulk assignment", () => {
      const notification = {
        id: "5",
        type: "WORK_ASSIGNED",
        title: "Multiple Assignments",
        message: "Multiple test cases assigned",
        data: {
          isBulkAssignment: true,
          assignedById: "user1",
          count: 5,
          testRunGroups: [
            {
              testRunId: 123,
              testRunName: "Sprint 1 Tests",
              projectId: 456,
              projectName: "Test Project",
              testCases: [
                { testRunCaseId: 1, testCaseId: 101, testCaseName: "Test 1" },
                { testRunCaseId: 2, testCaseId: 102, testCaseName: "Test 2" },
              ],
            },
          ],
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(
        screen.getByText("Multiple Test Cases Assigned")
      ).toBeInTheDocument();
      expect(screen.getByText("assigned you 5 test cases")).toBeInTheDocument();
      expect(screen.getByText("Sprint 1 Tests")).toBeInTheDocument();
      expect(screen.getByText("2 cases in")).toBeInTheDocument();
      expect(screen.getByText("Test Project")).toBeInTheDocument();
    });
  });

  describe("New Release Available", () => {
    const notification = (data: Record<string, unknown>) => ({
      id: "nr-1",
      type: "NEW_RELEASE_AVAILABLE",
      title: "stored title",
      message: "stored message",
      data,
    });

    it("renders both versions and an external link to the release notes", () => {
      render(
        <NotificationContent
          notification={notification({
            currentVersion: "1.2.0",
            latestVersion: "1.2.1",
            releaseUrl:
              "https://github.com/TestPlanIt/testplanit/releases/tag/v1.2.1",
          })}
        />
      );

      expect(
        screen.getByText("TestPlanIt 1.2.1 is available")
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          "You are running 1.2.0. See the release notes before upgrading."
        )
      ).toBeInTheDocument();
      const link = screen.getByRole("link", { name: /Release notes/ });
      expect(link).toHaveAttribute(
        "href",
        "https://github.com/TestPlanIt/testplanit/releases/tag/v1.2.1"
      );
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    });

    it("adds the newest release on the running line", () => {
      render(
        <NotificationContent
          notification={notification({
            currentVersion: "1.1.20",
            latestVersion: "1.2.0",
            latestOnLineVersion: "1.1.22",
            releaseUrl: "https://example.com/v1.2.0",
          })}
        />
      );

      expect(
        screen.getByText("1.1.22 is the newest release on your current line.")
      ).toBeInTheDocument();
    });

    it("renders no link for an address that is not https", () => {
      render(
        <NotificationContent
          notification={notification({
            currentVersion: "1.2.0",
            latestVersion: "1.2.1",
            releaseUrl: "javascript:alert(1)",
          })}
        />
      );

      expect(screen.queryByRole("link")).not.toBeInTheDocument();
    });

    it("falls back to the stored text when the versions are missing", () => {
      render(<NotificationContent notification={notification({})} />);

      expect(screen.getByText("stored title")).toBeInTheDocument();
      expect(screen.getByText("stored message")).toBeInTheDocument();
    });
  });

  describe("AI-Drafted Cases", () => {
    it("renders the folder review link, the count and the issue", () => {
      const notification = {
        id: "dc-1",
        type: "CASES_DRAFTED",
        title: "stored title",
        message: "stored message",
        data: {
          projectId: 456,
          folderId: 55,
          folderName: "Drafted from issues",
          issueKey: "DEMO-42",
          issueTitle: "Checkout totals",
          caseCount: 2,
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(
        screen.getByText("AI-Drafted Test Cases Ready")
      ).toBeInTheDocument();
      expect(
        screen.getByText(/2 test cases were drafted for DEMO-42/)
      ).toBeInTheDocument();
      expect(screen.getByRole("link")).toHaveAttribute(
        "href",
        "/projects/repository/456/?node=55"
      );
      expect(
        screen.getByText("Review in Drafted from issues")
      ).toBeInTheDocument();
      expect(screen.getByText("Checkout totals")).toBeInTheDocument();
    });
  });

  describe("Updated Cases", () => {
    const updated = (data: Record<string, unknown>) => ({
      id: "cu-1",
      type: "CASES_UPDATED",
      title: "stored title",
      message: "stored message",
      data: {
        projectId: 456,
        issueId: 100,
        issueKey: "DEMO-42",
        issueTitle: "Checkout totals",
        ...data,
      },
    });

    it("summarizes what changed, leaving out what did not, and links to all of the issue's cases", () => {
      render(
        <NotificationContent
          notification={updated({
            kind: "summary",
            rewritten: 2,
            added: 0,
            deleted: 1,
            suggested: 3,
            deletedNames: ["Remember me keeps the session"],
          })}
        />
      );

      expect(
        screen.getByText("Test Cases Updated After an Issue Change")
      ).toBeInTheDocument();
      expect(
        screen.getByText("The text of DEMO-42 changed.")
      ).toBeInTheDocument();
      expect(screen.getByText("2 rewritten")).toBeInTheDocument();
      expect(screen.getByText("1 deleted")).toBeInTheDocument();
      expect(screen.getByText("3 suggested")).toBeInTheDocument();
      expect(screen.queryByText(/added/)).toBeNull();
      expect(
        screen.getByText("Remember me keeps the session")
      ).toBeInTheDocument();
      expect(screen.getByRole("link")).toHaveAttribute(
        "href",
        "/projects/repository/456?view=issues&f=issues:any:100"
      );
      expect(screen.getByText("Checkout totals")).toBeInTheDocument();
    });

    it("reads an old notification without a kind as a summary", () => {
      render(
        <NotificationContent
          notification={updated({ rewritten: 1, added: 2 })}
        />
      );
      expect(screen.getByText("1 rewritten")).toBeInTheDocument();
      expect(screen.getByText("2 added")).toBeInTheDocument();
      expect(screen.queryByText(/suggested/)).toBeNull();
      expect(screen.getByRole("link")).toHaveAttribute(
        "href",
        "/projects/repository/456?view=issues&f=issues:any:100"
      );
    });

    it("says the check failed, with the reason and a link to the project's webhooks", () => {
      render(
        <NotificationContent
          notification={updated({ kind: "failed", detail: "rate limited" })}
        />
      );
      expect(
        screen.getByText("Test Cases Could Not Be Updated")
      ).toBeInTheDocument();
      expect(screen.getByText("Could not check DEMO-42")).toBeInTheDocument();
      expect(screen.getByText("Reason: rate limited")).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "View the project's webhooks" })
      ).toHaveAttribute("href", "/projects/settings/456/webhooks");
    });

    it("leaves out the reason and the link when a failure carries neither", () => {
      render(
        <NotificationContent
          notification={{
            id: "cu-3",
            type: "CASES_UPDATED",
            title: "stored title",
            message: "stored message",
            data: { kind: "failed", issueKey: "DEMO-42" },
          }}
        />
      );
      expect(screen.getByText("Could not check DEMO-42")).toBeInTheDocument();
      expect(screen.queryByText(/Reason/)).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
    });

    it("reminds about suggestions still waiting, with the link", () => {
      render(
        <NotificationContent
          notification={updated({ kind: "reminder", suggested: 2 })}
        />
      );
      expect(
        screen.getByText("Suggested Changes Are Waiting")
      ).toBeInTheDocument();
      expect(
        screen.getByText("2 still waiting for DEMO-42")
      ).toBeInTheDocument();
      expect(screen.getByRole("link")).toHaveAttribute(
        "href",
        "/projects/repository/456?view=issues&f=issues:any:100&f=suggestions:is:1"
      );
    });

    it("shows no link and no issue line when the notification lacks them", () => {
      render(
        <NotificationContent
          notification={{
            id: "cu-2",
            type: "CASES_UPDATED",
            title: "stored title",
            message: "stored message",
            data: { kind: "summary", suggested: 1 },
          }}
        />
      );
      expect(screen.getByText("1 suggested")).toBeInTheDocument();
      expect(screen.queryByRole("link")).toBeNull();
    });
  });

  describe("AI-Derived Steps", () => {
    it("should render the run review link and the count message", () => {
      const notification = {
        id: "ai-1",
        type: "AI_STEPS_DERIVED",
        title: "AI-Derived Test Steps Ready",
        message: "stored fallback message",
        data: {
          projectId: 456,
          testRunId: 123,
          derivedCount: 3,
          testRunName: "Nightly CI",
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(
        screen.getByText("AI-Derived Test Steps Ready")
      ).toBeInTheDocument();
      expect(
        screen.getByText(/3 test cases were given AI-derived steps/)
      ).toBeInTheDocument();
      const link = screen.getByRole("link");
      expect(link).toHaveAttribute("href", "/projects/runs/456/123");
      expect(screen.getByText("Review test run")).toBeInTheDocument();
    });

    it("should fall back to the stored title/message when data is incomplete", () => {
      const notification = {
        id: "ai-2",
        type: "AI_STEPS_DERIVED",
        title: "AI-Derived Test Steps Ready",
        message: "stored fallback message",
        data: {},
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("stored fallback message")).toBeInTheDocument();
      // No run link when projectId/testRunId are missing
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
    });
  });

  describe("Run Case Unblocked", () => {
    it("names the prerequisite and links to the case in its run", () => {
      const notification = {
        id: "unblocked-1",
        type: "RUN_CASE_UNBLOCKED",
        title: "Test case ready to execute",
        message: "stored fallback message",
        data: {
          projectId: 3,
          projectName: "Telco",
          testRunId: 50,
          testRunName: "Order to billing",
          testRunCaseId: 20,
          testCaseId: 2,
          testCaseName: "Verify provisioning",
          prerequisiteCaseName: "Create order",
          unblockedById: "crm",
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(
        screen.getByTestId("notification-run-case-unblocked")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Test Case Ready to Execute")
      ).toBeInTheDocument();
      expect(screen.getByText(/Create order passed/)).toBeInTheDocument();
      expect(screen.getByText("Verify provisioning")).toBeInTheDocument();
      expect(screen.getByText("Order to billing")).toBeInTheDocument();
      expect(screen.getByText("Telco")).toBeInTheDocument();
      expect(screen.getByRole("link")).toHaveAttribute(
        "href",
        "/projects/runs/3/50?selectedCase=2"
      );
    });

    it("falls back to the stored title and message when data is incomplete", () => {
      render(
        <NotificationContent
          notification={{
            id: "unblocked-2",
            type: "RUN_CASE_UNBLOCKED",
            title: "Test case ready to execute",
            message: "stored fallback message",
            data: {},
          }}
        />
      );

      expect(screen.getByText("stored fallback message")).toBeInTheDocument();
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
    });
  });

  describe("Run Ready To Complete", () => {
    it("should render the run link and the localized message", () => {
      const notification = {
        id: "ready-1",
        type: "RUN_READY_TO_COMPLETE",
        title: "Test run ready to complete",
        message: "stored fallback message",
        data: {
          projectId: 456,
          testRunId: 123,
          testRunName: "Nightly CI",
          projectName: "Checkout",
          caseCount: 12,
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(
        screen.getByTestId("notification-run-ready-to-complete")
      ).toBeInTheDocument();
      expect(
        screen.getByText(/All 12 cases have been executed/)
      ).toBeInTheDocument();
      // The run is named the same way every other notification names one.
      expect(screen.getByText("Nightly CI")).toBeInTheDocument();
      // The Link mock in this file drops extra props, so assert by role the
      // way the sibling AI_STEPS_DERIVED case does.
      const link = screen.getByRole("link");
      expect(link).toHaveAttribute("href", "/projects/runs/456/123");
      expect(screen.getByText("Nightly CI")).toBeInTheDocument();
    });

    it("should fall back to the stored title/message when data is incomplete", () => {
      const notification = {
        id: "ready-2",
        type: "RUN_READY_TO_COMPLETE",
        title: "Test run ready to complete",
        message: "stored fallback message",
        data: {},
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("stored fallback message")).toBeInTheDocument();
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
    });
  });

  describe("Session Assignments", () => {
    it("should render session assignment", () => {
      const notification = {
        id: "6",
        type: "SESSION_ASSIGNED",
        title: "Session Assignment",
        message: "You have been assigned a session",
        data: {
          assignedById: "user1",
          projectId: 456,
          sessionId: 789,
          sessionName: "Exploratory Testing Session",
          projectName: "Test Project",
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("New Session Assignment")).toBeInTheDocument();
      expect(screen.getByText("assigned you to session")).toBeInTheDocument();
      expect(
        screen.getByText("Exploratory Testing Session")
      ).toBeInTheDocument();

      // Check link
      const link = screen.getByRole("link");
      expect(link).toHaveAttribute("href", "/projects/sessions/456/789");
    });
  });

  describe("Milestone Due Reminders", () => {
    it("should render milestone due soon notification", () => {
      const notification = {
        id: "9",
        type: "MILESTONE_DUE_REMINDER",
        title: "Milestone Due Soon",
        message: "Milestone is due soon",
        data: {
          projectId: 100,
          milestoneId: 42,
          milestoneName: "Release 2.0",
          projectName: "Test Project",
          dueDate: new Date("2025-12-15").toISOString(),
          isOverdue: false,
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("milestoneDueSoonTitle")).toBeInTheDocument();
      expect(screen.getByText("Release 2.0")).toBeInTheDocument();
      // Check link to milestone
      const link = screen.getByRole("link");
      expect(link).toHaveAttribute("href", "/projects/milestones/100/42");
    });

    it("should render overdue milestone notification", () => {
      const notification = {
        id: "10",
        type: "MILESTONE_DUE_REMINDER",
        title: "Milestone Overdue",
        message: "Milestone is overdue",
        data: {
          projectId: 200,
          milestoneId: 99,
          milestoneName: "Sprint 5",
          projectName: "Mobile App",
          dueDate: new Date("2025-01-01").toISOString(),
          isOverdue: true,
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("milestoneOverdueTitle")).toBeInTheDocument();
      expect(screen.getByText("Sprint 5")).toBeInTheDocument();
      // Check link to milestone
      const link = screen.getByRole("link");
      expect(link).toHaveAttribute("href", "/projects/milestones/200/99");
    });

    it("should fall back to basic rendering for milestone without full data", () => {
      const notification = {
        id: "11",
        type: "MILESTONE_DUE_REMINDER",
        title: "Milestone Due",
        message: "A milestone is due",
        data: {}, // Missing required projectId and milestoneId
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("Milestone Due")).toBeInTheDocument();
      expect(screen.getByText("A milestone is due")).toBeInTheDocument();
    });
  });

  describe("Share Link Accessed", () => {
    it("should render share link accessed notification with project info", () => {
      const viewedAt = new Date("2025-06-15T10:30:00Z").toISOString();
      const notification = {
        id: "12",
        type: "SHARE_LINK_ACCESSED",
        title: "Shared Report Viewed",
        message: 'John viewed your shared report: "Q3 Regression"',
        data: {
          shareLinkId: "link-abc",
          shareTitle: "Q3 Regression",
          projectId: 100,
          viewerName: "John",
          viewedAt,
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("Shared Report Viewed")).toBeInTheDocument();
      expect(
        screen.getByText('John viewed your shared report: "Q3 Regression"')
      ).toBeInTheDocument();
    });

    it("should fall back to anonymous viewer when name + email are absent", () => {
      const notification = {
        id: "13",
        type: "SHARE_LINK_ACCESSED",
        title: "Shared Report Viewed",
        message: "Someone viewed your report",
        data: {
          shareLinkId: "link-xyz",
          shareTitle: "Sprint 5",
          projectId: 200,
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("Shared Report Viewed")).toBeInTheDocument();
      expect(
        screen.getByText('Someone viewed your shared report: "Sprint 5"')
      ).toBeInTheDocument();
      // viewedAt label should not appear when viewedAt is absent
      expect(screen.queryByText(/Viewed at/i)).not.toBeInTheDocument();
    });

    it("should fall back to basic rendering for share link without complete data", () => {
      const notification = {
        id: "14",
        type: "SHARE_LINK_ACCESSED",
        title: "Report Viewed",
        message: "Your report was viewed",
        data: {}, // Missing shareLinkId
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("Report Viewed")).toBeInTheDocument();
      expect(screen.getByText("Your report was viewed")).toBeInTheDocument();
    });
  });

  describe("Comment Mentions", () => {
    it("should render comment mention on a repository case", () => {
      const notification = {
        id: "15",
        type: "COMMENT_MENTION",
        title: "Comment Mention",
        message: "You were mentioned",
        data: {
          projectId: 100,
          hasProjectAccess: true,
          creatorId: "user2",
          entityType: "RepositoryCase",
          repositoryCaseId: "case-55",
          testCaseName: "Login Flow Test",
          projectName: "Test Project",
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("commentMentionTitle")).toBeInTheDocument();
      expect(screen.getByText("mentionedYouInComment")).toBeInTheDocument();
      expect(screen.getByText("Login Flow Test")).toBeInTheDocument();
      const link = screen.getByRole("link");
      expect(link).toHaveAttribute("href", "/projects/repository/100/case-55");
    });

    it("should render comment mention on a session", () => {
      const notification = {
        id: "16",
        type: "COMMENT_MENTION",
        title: "Comment Mention",
        message: "You were mentioned in a session",
        data: {
          projectId: 100,
          hasProjectAccess: true,
          creatorId: "user3",
          entityType: "Session",
          sessionId: "session-77",
          sessionName: "Exploratory Session",
          projectName: "Test Project",
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("commentMentionTitle")).toBeInTheDocument();
      expect(screen.getByText("Exploratory Session")).toBeInTheDocument();
      const link = screen.getByRole("link");
      expect(link).toHaveAttribute("href", "/projects/sessions/100/session-77");
    });

    it("should fall back for comment mention without project access", () => {
      const notification = {
        id: "17",
        type: "COMMENT_MENTION",
        title: "Comment Mention",
        message: "You were mentioned",
        data: {
          projectId: 100,
          hasProjectAccess: false,
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("Comment Mention")).toBeInTheDocument();
      expect(screen.getByText("You were mentioned")).toBeInTheDocument();
    });
  });

  describe("User Registration (USER_REGISTERED)", () => {
    it("should render localized form-registration message", () => {
      const notification = {
        id: "18",
        type: "USER_REGISTERED",
        title: "New User Registration",
        message:
          "John Doe (john@example.com) has registered via registration form",
        data: {
          newUserName: "John Doe",
          newUserEmail: "john@example.com",
          registrationMethod: "form",
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("New User Registration")).toBeInTheDocument();
      expect(
        screen.getByText(
          "John Doe (john@example.com) has registered via the registration form"
        )
      ).toBeInTheDocument();
      const link = screen.getByRole("link");
      expect(link).toHaveAttribute("href", "/admin/users");
    });

    it("should render localized SSO-registration message", () => {
      const notification = {
        id: "18b",
        type: "USER_REGISTERED",
        title: "New User Registration",
        message: "Jane Doe (jane@example.com) has registered via SSO",
        data: {
          newUserName: "Jane Doe",
          newUserEmail: "jane@example.com",
          registrationMethod: "sso",
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(
        screen.getByText("Jane Doe (jane@example.com) has registered via SSO")
      ).toBeInTheDocument();
    });

    it("should render localized Magic Link registration message", () => {
      const notification = {
        id: "18d",
        type: "USER_REGISTERED",
        title: "New User Registration",
        message: "Ann (ann@example.com) has registered via Magic Link",
        data: {
          newUserName: "Ann",
          newUserEmail: "ann@example.com",
          registrationMethod: "magicLink",
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(
        screen.getByText("Ann (ann@example.com) has registered via Magic Link")
      ).toBeInTheDocument();
    });

    it("should fall back when newUserName / newUserEmail are absent", () => {
      const notification = {
        id: "18c",
        type: "USER_REGISTERED",
        title: "New User Registration (legacy)",
        message: "User registered",
        data: {},
      };

      render(<NotificationContent notification={notification} />);

      expect(
        screen.getByText("New User Registration (legacy)")
      ).toBeInTheDocument();
      expect(screen.getByText("User registered")).toBeInTheDocument();
    });
  });

  describe("REVIEW_REMINDER", () => {
    it("renders the localized reminder title and hoursPending line", () => {
      const notification = {
        id: "rr-1",
        type: "REVIEW_REMINDER",
        title: "Review still pending",
        message: "fallback",
        data: {
          reviewRequestId: "rr-1",
          requesterUserId: "user-r",
          requesterName: "Alice",
          projectId: 100,
          projectName: "Project Alpha",
          entityType: "CASE",
          entityId: 7,
          entityName: "Login flow",
          fromStateName: "Draft",
          toStateName: "Approved",
          hoursPending: 36,
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("reviewReminderTitle")).toBeInTheDocument();
      expect(
        screen.getByText("reviewReminderHoursPending")
      ).toBeInTheDocument();
      expect(screen.getByText("reviewReminderAction")).toBeInTheDocument();
      // Actor is the requester whose review is still pending.
      expect(screen.getByText("User user-r")).toBeInTheDocument();
      // Entity link composed from data.projectId / entityId for CASE type.
      const link = screen.getByRole("link");
      expect(link).toHaveAttribute("href", "/projects/repository/100/7");
    });

    it("does not render the hoursPending line when data.hoursPending is absent", () => {
      const notification = {
        id: "rr-2",
        type: "REVIEW_REMINDER",
        title: "Review still pending",
        message: "fallback",
        data: {
          reviewRequestId: "rr-2",
          requesterUserId: "user-r",
          requesterName: "Alice",
          projectId: 100,
          projectName: "Project Alpha",
          entityType: "CASE",
          entityId: 7,
          entityName: "Login flow",
          fromStateName: "Draft",
          toStateName: "Approved",
          // hoursPending intentionally omitted
        },
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("reviewReminderTitle")).toBeInTheDocument();
      expect(
        screen.queryByText("reviewReminderHoursPending")
      ).not.toBeInTheDocument();
    });

    it("renders a 0-hour reminder exactly like one with no hoursPending at all", () => {
      // A manually sent reminder has no minimum age — nudge a request seconds
      // after creating it and hoursPending is 0. The scheduled scan can never
      // produce that (its threshold floor is a full day), so this path was
      // unreachable until reminders became sendable on demand.
      //
      // Asserting the two renders are textually IDENTICAL is what catches the
      // bug: under `data.hoursPending && (...)`, 0 short-circuits to the
      // number 0, which React renders as a bare text node with no surrounding
      // whitespace ("...reviewTransition0"). Matching on a "0" substring is
      // too weak to notice that; equality with the absent-value render is not.
      const base = {
        reviewRequestId: "rr-3",
        requesterUserId: "user-r",
        requesterName: "Alice",
        projectId: 100,
        projectName: "Project Alpha",
        entityType: "CASE",
        entityId: 7,
        entityName: "Login flow",
        fromStateName: "Draft",
        toStateName: "Approved",
      };
      const notification = (data: Record<string, unknown>) => ({
        id: "rr-3",
        type: "REVIEW_REMINDER",
        title: "Review still pending",
        message: "fallback",
        data,
      });

      const absent = render(
        <NotificationContent notification={notification({ ...base })} />
      );
      const absentText = absent.container.textContent;
      cleanup();

      const zero = render(
        <NotificationContent
          notification={notification({ ...base, hoursPending: 0 })}
        />
      );

      expect(zero.container.textContent).toBe(absentText);
      expect(zero.container.textContent).not.toMatch(/0$/);
      expect(
        screen.queryByText("reviewReminderHoursPending")
      ).not.toBeInTheDocument();
      expect(screen.getByText("reviewReminderTitle")).toBeInTheDocument();
      expect(screen.getByText("reviewReminderAction")).toBeInTheDocument();
    });
  });

  describe("Fallback rendering", () => {
    it("should render generic notification for unknown types", () => {
      const notification = {
        id: "7",
        type: "UNKNOWN_TYPE",
        title: "Generic Title",
        message: "Generic message",
      };

      render(<NotificationContent notification={notification} />);

      expect(screen.getByText("Generic Title")).toBeInTheDocument();
      expect(screen.getByText("Generic message")).toBeInTheDocument();
    });

    it("should handle missing data gracefully", () => {
      const notification = {
        id: "8",
        type: "WORK_ASSIGNED",
        title: "Fallback Title",
        message: "Fallback message",
        data: {}, // Missing expected data
      };

      render(<NotificationContent notification={notification} />);

      // Should fall back to basic rendering
      expect(screen.getByText("Fallback Title")).toBeInTheDocument();
      expect(screen.getByText("Fallback message")).toBeInTheDocument();
    });
  });

  describe("WEBHOOK_ENDPOINT_DISABLED notifications", () => {
    const disabled = (data: Record<string, unknown>) => ({
      id: "wd-1",
      type: "WEBHOOK_ENDPOINT_DISABLED",
      title: "stored title",
      message: "stored message",
      data,
    });

    it("names the endpoint and its project, and links to the project's webhooks", () => {
      render(
        <NotificationContent
          notification={disabled({
            webhookConfigId: "cfg-1",
            endpointName: "Release channel",
            projectId: 456,
            projectName: "Telco",
          })}
        />
      );
      expect(screen.getByText("Webhook Endpoint Disabled")).toBeInTheDocument();
      expect(
        screen.getByText("Release channel in Telco was disabled")
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "View the project's webhooks" })
      ).toHaveAttribute("href", "/projects/settings/456/webhooks");
      expect(screen.queryByText("stored message")).toBeNull();
    });

    it("links a system-level endpoint to the system webhooks", () => {
      render(
        <NotificationContent
          notification={disabled({
            webhookConfigId: "cfg-2",
            endpointName: "SCIM audit",
            projectId: null,
            projectName: "",
          })}
        />
      );
      expect(
        screen.getByText("System webhook SCIM audit was disabled")
      ).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "View the system webhooks" })
      ).toHaveAttribute("href", "/admin/webhooks");
    });

    it("still renders when the names are missing", () => {
      render(<NotificationContent notification={disabled({ projectId: 9 })} />);
      expect(screen.getByText("in was disabled")).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: "View the project's webhooks" })
      ).toHaveAttribute("href", "/projects/settings/9/webhooks");
    });
  });
});
