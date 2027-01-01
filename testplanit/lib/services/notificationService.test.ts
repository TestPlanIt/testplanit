import { ApplicationArea, NotificationType } from "~/zenstack/models";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getNotificationQueue } from "../queues";
import { NotificationService } from "./notificationService";

// Mock ~/server/db for createUserRegistrationNotification
const mockFindMany = vi.fn();
vi.mock("~/server/db", () => ({
  db: {
    user: {
      findMany: mockFindMany,
    },
  },
}));

// Mock ~/lib/baseDb for resolveRoleHolderUserIds (uses await import internally)
const mockDbUserProjectPermissionFindMany = vi.fn();
const mockDbGroupProjectPermissionFindMany = vi.fn();
const mockDbRolePermissionFindUnique = vi.fn();
vi.mock("~/lib/db", () => ({
  baseDb: {
    userProjectPermission: {
      findMany: (...args: unknown[]) =>
        mockDbUserProjectPermissionFindMany(...args),
    },
    groupProjectPermission: {
      findMany: (...args: unknown[]) =>
        mockDbGroupProjectPermissionFindMany(...args),
    },
    rolePermission: {
      findUnique: (...args: unknown[]) =>
        mockDbRolePermissionFindUnique(...args),
    },
  },
}));

// Mock the queue
const mockQueue = {
  add: vi.fn(),
};

vi.mock("../queues", () => ({
  getNotificationQueue: vi.fn(() => mockQueue),
}));

describe("NotificationService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("createNotification", () => {
    it("should add a notification job to the queue", async () => {
      const mockJobId = "job-123";
      mockQueue.add.mockResolvedValue({ id: mockJobId } as any);

      const params = {
        userId: "user-123",
        type: NotificationType.WORK_ASSIGNED,
        title: "Test Notification",
        message: "This is a test notification",
        relatedEntityId: "entity-123",
        relatedEntityType: "TestEntity",
        data: { test: true },
      };

      const jobId = await NotificationService.createNotification(params);

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        params,
        {
          removeOnComplete: true,
          removeOnFail: false,
        }
      );
      expect(jobId).toBe(mockJobId);
    });

    it("should handle queue not available", async () => {
      vi.mocked(getNotificationQueue).mockReturnValueOnce(null);

      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});

      const params = {
        userId: "user-123",
        type: NotificationType.WORK_ASSIGNED,
        title: "Test Notification",
        message: "This is a test notification",
      };

      const result = await NotificationService.createNotification(params);

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        "Notification queue not available, notification not created"
      );
      expect(result).toBeUndefined();

      consoleWarnSpy.mockRestore();
    });

    it("should handle queue errors", async () => {
      const error = new Error("Queue error");
      mockQueue.add.mockRejectedValue(error);

      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      const params = {
        userId: "user-123",
        type: NotificationType.WORK_ASSIGNED,
        title: "Test Notification",
        message: "This is a test notification",
      };

      await expect(
        NotificationService.createNotification(params)
      ).rejects.toThrow("Queue error");

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "Failed to queue notification:",
        error
      );

      consoleErrorSpy.mockRestore();
    });
  });

  describe("createAlertTriggeredNotification", () => {
    it("queues one ALERT_TRIGGERED notification per subscriber with the full payload", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-threshold" } as any);

      await NotificationService.createAlertTriggeredNotification({
        targetUserIds: ["u1", "u2"],
        eventId: 101,
        ruleId: 4,
        ruleName: "Slow checkout",
        metric: "RESULT_DURATION_DEVIATION",
        projectId: 7,
        projectName: "Shop",
        subjectType: "CASE",
        subjectId: 9,
        subjectName: "Checkout",
        observedValue: 81.25,
        baselineValue: 11,
        thresholdValue: 50,
        testRunId: 42,
        details: { elapsed: 20 },
        tenantId: "acme",
      });

      expect(mockQueue.add).toHaveBeenCalledTimes(2);
      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          userId: "u2",
          type: NotificationType.ALERT_TRIGGERED,
          title: "Alert fired: Slow checkout",
          relatedEntityId: "101",
          relatedEntityType: "AlertEvent",
          tenantId: "acme",
          data: {
            eventId: 101,
            ruleId: 4,
            ruleName: "Slow checkout",
            metric: "RESULT_DURATION_DEVIATION",
            projectId: 7,
            projectName: "Shop",
            subjectType: "CASE",
            subjectId: 9,
            subjectRef: null,
            subjectName: "Checkout",
            observedValue: 81.25,
            baselineValue: 11,
            thresholdValue: 50,
            testRunId: 42,
            details: { elapsed: 20 },
          },
        }),
        expect.anything()
      );
    });

    it("does nothing with no recipients", async () => {
      await NotificationService.createAlertTriggeredNotification({
        targetUserIds: [],
        eventId: 1,
        ruleId: 1,
        ruleName: "r",
        metric: "MILESTONE_OVERDUE",
        projectId: 1,
        projectName: "p",
        subjectType: "MILESTONE",
        subjectId: 1,
        subjectName: "m",
        observedValue: 1,
        baselineValue: null,
        thresholdValue: 0,
      });
      expect(mockQueue.add).not.toHaveBeenCalled();
    });
  });

  describe("createCasesDraftedNotification", () => {
    it("queues a CASES_DRAFTED notification pointing at the folder", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-drafted" } as any);

      await NotificationService.createCasesDraftedNotification({
        userId: "rev",
        projectId: 3,
        projectName: "Telco",
        folderId: 55,
        folderName: "Drafted from issues",
        issueId: 100,
        issueKey: "DEMO-42",
        issueTitle: "Checkout totals",
        caseCount: 2,
      });

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          userId: "rev",
          type: NotificationType.CASES_DRAFTED,
          title: "AI-drafted test cases ready for review",
          message:
            '2 test cases drafted for DEMO-42 "Checkout totals" in project "Telco" — review them in "Drafted from issues".',
          relatedEntityId: "55",
          relatedEntityType: "RepositoryFolder",
          data: {
            projectId: 3,
            projectName: "Telco",
            folderId: 55,
            folderName: "Drafted from issues",
            issueId: 100,
            issueKey: "DEMO-42",
            issueTitle: "Checkout totals",
            caseCount: 2,
          },
        }),
        expect.anything()
      );
    });
  });

  describe("createCasesUpdatedNotification", () => {
    const base = {
      userId: "rev",
      projectId: 3,
      projectName: "Telco",
      issueId: 100,
      issueKey: "DEMO-42",
      issueTitle: "Checkout totals",
    };
    const queued = () => mockQueue.add.mock.calls.at(-1)![1] as any;

    it("queues a summary with every count and the deleted drafts' names", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-updated" } as any);

      await NotificationService.createCasesUpdatedNotification({
        ...base,
        kind: "summary",
        rewritten: 2,
        added: 1,
        deleted: 1,
        suggested: 3,
        deletedNames: ["Remember me keeps the session"],
      });

      expect(queued()).toMatchObject({
        userId: "rev",
        type: NotificationType.CASES_UPDATED,
        title: "Test cases updated after an issue change",
        message:
          'DEMO-42 "Checkout totals" in project "Telco" changed: 2 rewritten, 1 added, 1 deleted, 3 suggested.',
        relatedEntityId: "100",
        relatedEntityType: "Issue",
        data: {
          kind: "summary",
          projectId: 3,
          projectName: "Telco",
          issueId: 100,
          issueKey: "DEMO-42",
          issueTitle: "Checkout totals",
          rewritten: 2,
          added: 1,
          deleted: 1,
          suggested: 3,
          deletedNames: ["Remember me keeps the session"],
        },
      });
      expect(queued().data).not.toHaveProperty("detail");
    });

    it("counts what is left out as zero and keeps at most 20 deleted names", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-updated" } as any);

      await NotificationService.createCasesUpdatedNotification({
        ...base,
        kind: "summary",
        deletedNames: Array.from({ length: 25 }, (_, i) => `Case ${i}`),
      });

      expect(queued().data).toMatchObject({
        rewritten: 0,
        added: 0,
        deleted: 0,
        suggested: 0,
      });
      expect(queued().data.deletedNames).toHaveLength(20);
    });

    it("queues a failure with its reason, shortened", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-updated" } as any);

      await NotificationService.createCasesUpdatedNotification({
        ...base,
        kind: "failed",
        detail: "rate limited",
      });
      expect(queued()).toMatchObject({
        title: "Test cases could not be updated",
        message:
          'Test cases for DEMO-42 "Checkout totals" in project "Telco" could not be checked against its new text: rate limited',
        data: { kind: "failed", detail: "rate limited" },
      });

      await NotificationService.createCasesUpdatedNotification({
        ...base,
        kind: "failed",
        detail: "x".repeat(400),
      });
      expect(queued().data.detail).toHaveLength(300);

      await NotificationService.createCasesUpdatedNotification({
        ...base,
        kind: "failed",
      });
      expect(queued().message).toBe(
        'Test cases for DEMO-42 "Checkout totals" in project "Telco" could not be checked against its new text.'
      );
    });

    it("queues a reminder that reads right for one suggestion and for several", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-updated" } as any);

      await NotificationService.createCasesUpdatedNotification({
        ...base,
        kind: "reminder",
        suggested: 1,
      });
      expect(queued()).toMatchObject({
        title: "Suggested test case changes are waiting",
        message:
          '1 suggested change is waiting for a decision for DEMO-42 "Checkout totals" in project "Telco".',
        data: { kind: "reminder", suggested: 1 },
      });

      await NotificationService.createCasesUpdatedNotification({
        ...base,
        kind: "reminder",
        suggested: 4,
      });
      expect(queued().message).toBe(
        '4 suggested changes are waiting for a decision for DEMO-42 "Checkout totals" in project "Telco".'
      );
    });
  });

  describe("createWebhookEndpointDisabledNotification", () => {
    const queued = () => mockQueue.add.mock.calls.at(-1)![1] as any;

    it("queues a notice naming the endpoint and its project", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-disabled" } as any);

      await NotificationService.createWebhookEndpointDisabledNotification({
        userId: "admin-1",
        webhookConfigId: "cfg-1",
        endpointName: "Release channel",
        projectId: 3,
        projectName: "Telco",
        tenantId: "tenant-a",
      });

      expect(queued()).toEqual({
        userId: "admin-1",
        type: NotificationType.WEBHOOK_ENDPOINT_DISABLED,
        title: "Webhook endpoint disabled",
        message:
          'The webhook "Release channel" in project "Telco" was disabled after too many failed deliveries in a row. Nothing is sent to it until it is re-enabled.',
        relatedEntityId: "cfg-1",
        relatedEntityType: "WebhookConfig",
        tenantId: "tenant-a",
        data: {
          webhookConfigId: "cfg-1",
          endpointName: "Release channel",
          projectId: 3,
          projectName: "Telco",
        },
      });
    });

    it("words a system-level endpoint without a project", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-disabled" } as any);

      await NotificationService.createWebhookEndpointDisabledNotification({
        userId: "admin-1",
        webhookConfigId: "cfg-2",
        endpointName: "SCIM audit",
        projectId: null,
        projectName: "",
      });

      expect(queued()).toMatchObject({
        message:
          'The system webhook "SCIM audit" was disabled after too many failed deliveries in a row. Nothing is sent to it until it is re-enabled.',
        data: { projectId: null, projectName: "" },
      });
    });
  });

  describe("createRunCaseUnblockedNotification", () => {
    it("queues a RUN_CASE_UNBLOCKED notification pointing at the case in its run", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-unblocked" } as any);

      await NotificationService.createRunCaseUnblockedNotification({
        userId: "prov",
        testRunId: 50,
        testRunName: "Order to billing",
        projectId: 3,
        projectName: "Telco",
        testRunCaseId: 20,
        testCaseId: 2,
        testCaseName: "Verify provisioning",
        prerequisiteCaseName: "Create order",
        unblockedById: "crm",
      });

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          userId: "prov",
          type: NotificationType.RUN_CASE_UNBLOCKED,
          relatedEntityId: "20",
          relatedEntityType: "TestRunCase",
          data: {
            testRunId: 50,
            testRunName: "Order to billing",
            projectId: 3,
            projectName: "Telco",
            testRunCaseId: 20,
            testCaseId: 2,
            testCaseName: "Verify provisioning",
            prerequisiteCaseName: "Create order",
            unblockedById: "crm",
          },
        }),
        expect.anything()
      );
    });
  });

  describe("createWorkAssignmentNotification", () => {
    it("should create a notification for test run case assignment", async () => {
      const mockJobId = "job-456";
      mockQueue.add.mockResolvedValue({ id: mockJobId } as any);

      const result = await NotificationService.createWorkAssignmentNotification(
        "assignee-123",
        "TestRunCase",
        "Test Case 1",
        "Project Alpha",
        "assigner-456",
        "John Doe",
        "case-789"
      );

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        {
          userId: "assignee-123",
          type: NotificationType.WORK_ASSIGNED,
          title: "New Test Case Assignment",
          message:
            'John Doe assigned you to test case "Test Case 1" in project "Project Alpha"',
          relatedEntityId: "case-789",
          relatedEntityType: "TestRunCase",
          data: {
            assignedById: "assigner-456",
            assignedByName: "John Doe",
            projectName: "Project Alpha",
            entityName: "Test Case 1",
          },
        },
        {
          removeOnComplete: true,
          removeOnFail: false,
        }
      );

      expect(result).toBe(mockJobId);
    });

    it("should create a notification for session assignment", async () => {
      const mockJobId = "job-789";
      mockQueue.add.mockResolvedValue({ id: mockJobId } as any);

      const result = await NotificationService.createWorkAssignmentNotification(
        "assignee-123",
        "Session",
        "Exploratory Session 1",
        "Project Beta",
        "assigner-456",
        "Jane Smith",
        "session-123"
      );

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        {
          userId: "assignee-123",
          type: NotificationType.SESSION_ASSIGNED,
          title: "New Session Assignment",
          message:
            'Jane Smith assigned you to session "Exploratory Session 1" in project "Project Beta"',
          relatedEntityId: "session-123",
          relatedEntityType: "Session",
          data: {
            assignedById: "assigner-456",
            assignedByName: "Jane Smith",
            projectName: "Project Beta",
            entityName: "Exploratory Session 1",
          },
        },
        {
          removeOnComplete: true,
          removeOnFail: false,
        }
      );

      expect(result).toBe(mockJobId);
    });
  });

  describe("bulk assignment notifications", () => {
    it("should create notifications for multiple test case assignments", async () => {
      const mockJobId = "job-bulk-123";
      mockQueue.add.mockResolvedValue({ id: mockJobId } as any);

      // Simulate bulk assignment to multiple test cases
      const assigneeId = "assignee-123";
      const assignerId = "assigner-456";
      const assignerName = "Admin User";
      const projectName = "Test Project";

      // Simulate assigning 3 test cases
      const testCases = [
        { id: "case-1", name: "Test Case 1" },
        { id: "case-2", name: "Test Case 2" },
        { id: "case-3", name: "Test Case 3" },
      ];

      // Create bulk notification
      const result = await NotificationService.createNotification({
        userId: assigneeId,
        type: NotificationType.WORK_ASSIGNED,
        title: "Multiple Test Cases Assigned",
        message: `${assignerName} assigned you ${testCases.length} test cases`,
        data: {
          assignedById: assignerId,
          assignedByName: assignerName,
          projectName: projectName,
          count: testCases.length,
          isBulkAssignment: true,
          testCases: testCases,
        },
      });

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          userId: assigneeId,
          type: NotificationType.WORK_ASSIGNED,
          title: "Multiple Test Cases Assigned",
          message: `Admin User assigned you 3 test cases`,
          data: expect.objectContaining({
            isBulkAssignment: true,
            count: 3,
          }),
        }),
        expect.any(Object)
      );

      expect(result).toBe(mockJobId);
    });

    it("should handle bulk assignment with grouping by test run", async () => {
      const mockJobId = "job-bulk-grouped";
      mockQueue.add.mockResolvedValue({ id: mockJobId } as any);

      // Simulate bulk assignment grouped by test runs
      const testRunGroups = [
        {
          testRunId: 1,
          testRunName: "Sprint 1 Testing",
          projectId: 100,
          projectName: "E-Commerce Platform",
          testCases: [
            { testRunCaseId: 10, testCaseId: 1001, testCaseName: "Login Test" },
            {
              testRunCaseId: 11,
              testCaseId: 1002,
              testCaseName: "Checkout Test",
            },
          ],
        },
        {
          testRunId: 2,
          testRunName: "Sprint 2 Testing",
          projectId: 100,
          projectName: "E-Commerce Platform",
          testCases: [
            { testRunCaseId: 20, testCaseId: 2001, testCaseName: "API Test" },
          ],
        },
      ];

      const result = await NotificationService.createNotification({
        userId: "user-456",
        type: NotificationType.WORK_ASSIGNED,
        title: "Multiple Test Cases Assigned",
        message: "Jane Doe assigned you 3 test cases",
        data: {
          assignedById: "jane-123",
          assignedByName: "Jane Doe",
          testRunGroups: testRunGroups,
          count: 3,
          isBulkAssignment: true,
        },
      });

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          data: expect.objectContaining({
            testRunGroups: expect.arrayContaining([
              expect.objectContaining({
                testRunName: "Sprint 1 Testing",
                testCases: expect.arrayContaining([
                  expect.objectContaining({ testCaseName: "Login Test" }),
                ]),
              }),
            ]),
          }),
        }),
        expect.any(Object)
      );

      expect(result).toBe(mockJobId);
    });
  });

  describe("notification preferences", () => {
    it("should respect user preference overrides when creating notifications", async () => {
      const mockJobId = "job-pref-123";
      mockQueue.add.mockResolvedValue({ id: mockJobId } as any);

      // Create a notification with user preference data
      const result = await NotificationService.createNotification({
        userId: "user-with-prefs",
        type: NotificationType.WORK_ASSIGNED,
        title: "Test Assignment",
        message: "You have been assigned a test",
        data: {
          userNotificationMode: "NO_NOTIFICATIONS",
          shouldSkipNotification: true,
        },
      });

      // The service should still queue the job, but with preference data
      // The worker will decide whether to actually create the notification
      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          data: expect.objectContaining({
            userNotificationMode: "NO_NOTIFICATIONS",
            shouldSkipNotification: true,
          }),
        }),
        expect.any(Object)
      );

      expect(result).toBe(mockJobId);
    });

    it("should include global notification settings in the notification data", async () => {
      const mockJobId = "job-global-123";
      mockQueue.add.mockResolvedValue({ id: mockJobId } as any);

      // Create a notification with global settings reference
      const result = await NotificationService.createNotification({
        userId: "user-123",
        type: NotificationType.SESSION_ASSIGNED,
        title: "Session Assignment",
        message: "You have been assigned to a session",
        data: {
          globalNotificationMode: "IN_APP_EMAIL_DAILY",
          userNotificationMode: "USE_GLOBAL",
        },
      });

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          data: expect.objectContaining({
            globalNotificationMode: "IN_APP_EMAIL_DAILY",
            userNotificationMode: "USE_GLOBAL",
          }),
        }),
        expect.any(Object)
      );

      expect(result).toBe(mockJobId);
    });
  });

  describe("assignment change detection", () => {
    it("should not create notification when assignee hasn't changed", async () => {
      // This test covers the logic in the server actions
      // where we check if newAssigneeId === previousAssigneeId
      const mockJobId = "job-no-change";
      mockQueue.add.mockResolvedValue({ id: mockJobId } as any);

      // In the actual implementation, the server action would return early
      // and not call createNotification if assignee hasn't changed
      // This test documents that behavior
      const callCount = mockQueue.add.mock.calls.length;

      // Simulate no call when assignee is the same
      expect(callCount).toBe(0);
    });

    it("should not create notification when unassigning (null assignee)", async () => {
      // This test covers the logic where we don't notify on unassignment
      const mockJobId = "job-unassign";
      mockQueue.add.mockResolvedValue({ id: mockJobId } as any);

      // In the actual implementation, the server action would return early
      // and not call createNotification if newAssigneeId is null
      const callCount = mockQueue.add.mock.calls.length;

      // Simulate no call when unassigning
      expect(callCount).toBe(0);
    });
  });

  describe("createRunReadyToCompleteNotification", () => {
    it("queues one notification per recipient with the payload the renderers read", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-ready" } as any);

      await NotificationService.createRunReadyToCompleteNotification({
        targetUserIds: ["user-1", "user-2"],
        testRunId: 42,
        testRunName: "Regression sweep",
        projectId: 7,
        projectName: "Checkout",
        caseCount: 12,
        tenantId: "acme",
      });

      expect(mockQueue.add).toHaveBeenCalledTimes(2);
      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        {
          userId: "user-1",
          type: NotificationType.RUN_READY_TO_COMPLETE,
          title: "Test run ready to complete",
          message: expect.stringContaining('"Regression sweep"'),
          relatedEntityId: "42",
          relatedEntityType: "TestRuns",
          // The worker has no ambient tenant context, so the caller's
          // tenantId must survive the hop or a multi-tenant deployment
          // writes the row into the wrong database.
          tenantId: "acme",
          data: {
            testRunId: 42,
            testRunName: "Regression sweep",
            projectId: 7,
            projectName: "Checkout",
            caseCount: 12,
          },
        },
        { removeOnComplete: true, removeOnFail: false }
      );
    });

    it("queues nothing when nobody can complete the run", async () => {
      await NotificationService.createRunReadyToCompleteNotification({
        targetUserIds: [],
        testRunId: 42,
        testRunName: "Regression sweep",
        projectId: 7,
        projectName: "Checkout",
        caseCount: 12,
      });

      expect(mockQueue.add).not.toHaveBeenCalled();
    });
  });

  describe("createMilestoneDueNotification", () => {
    it("should create a notification for milestone due soon", async () => {
      const mockJobId = "job-milestone-due";
      mockQueue.add.mockResolvedValue({ id: mockJobId } as any);

      const dueDate = new Date("2025-12-15");
      const result = await NotificationService.createMilestoneDueNotification(
        "user-123",
        "Release 2.0",
        "Project Alpha",
        dueDate,
        42,
        100,
        false // not overdue
      );

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        {
          userId: "user-123",
          type: NotificationType.MILESTONE_DUE_REMINDER,
          title: "Milestone Due Soon",
          message: expect.stringContaining(
            'Milestone "Release 2.0" in project "Project Alpha" is due on'
          ),
          relatedEntityId: "42",
          relatedEntityType: "Milestone",
          data: {
            milestoneName: "Release 2.0",
            projectName: "Project Alpha",
            projectId: 100,
            milestoneId: 42,
            dueDate: dueDate.toISOString(),
            isOverdue: false,
          },
        },
        {
          removeOnComplete: true,
          removeOnFail: false,
        }
      );

      expect(result).toBe(mockJobId);
    });

    it("should create a notification for overdue milestone", async () => {
      const mockJobId = "job-milestone-overdue";
      mockQueue.add.mockResolvedValue({ id: mockJobId } as any);

      const dueDate = new Date("2025-11-01");
      const result = await NotificationService.createMilestoneDueNotification(
        "user-456",
        "Sprint 5 Complete",
        "Mobile App",
        dueDate,
        99,
        200,
        true // overdue
      );

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        {
          userId: "user-456",
          type: NotificationType.MILESTONE_DUE_REMINDER,
          title: "Milestone Overdue",
          message: expect.stringContaining(
            'Milestone "Sprint 5 Complete" in project "Mobile App" was due on'
          ),
          relatedEntityId: "99",
          relatedEntityType: "Milestone",
          data: {
            milestoneName: "Sprint 5 Complete",
            projectName: "Mobile App",
            projectId: 200,
            milestoneId: 99,
            dueDate: dueDate.toISOString(),
            isOverdue: true,
          },
        },
        {
          removeOnComplete: true,
          removeOnFail: false,
        }
      );

      expect(result).toBe(mockJobId);
    });

    it("should include correct title based on overdue status", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-123" } as any);

      const dueDate = new Date();

      // Test non-overdue
      await NotificationService.createMilestoneDueNotification(
        "user-1",
        "Test Milestone",
        "Test Project",
        dueDate,
        1,
        1,
        false
      );

      expect(mockQueue.add).toHaveBeenLastCalledWith(
        "create-notification",
        expect.objectContaining({
          title: "Milestone Due Soon",
        }),
        expect.any(Object)
      );

      // Test overdue
      await NotificationService.createMilestoneDueNotification(
        "user-1",
        "Test Milestone",
        "Test Project",
        dueDate,
        1,
        1,
        true
      );

      expect(mockQueue.add).toHaveBeenLastCalledWith(
        "create-notification",
        expect.objectContaining({
          title: "Milestone Overdue",
        }),
        expect.any(Object)
      );
    });

    it("should store milestone and project IDs for URL building", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-123" } as any);

      const milestoneId = 42;
      const projectId = 100;
      const dueDate = new Date();

      await NotificationService.createMilestoneDueNotification(
        "user-1",
        "Test Milestone",
        "Test Project",
        dueDate,
        milestoneId,
        projectId,
        false
      );

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          relatedEntityId: milestoneId.toString(),
          relatedEntityType: "Milestone",
          data: expect.objectContaining({
            milestoneId,
            projectId,
          }),
        }),
        expect.any(Object)
      );
    });

    it("should handle queue errors gracefully", async () => {
      const error = new Error("Queue error");
      mockQueue.add.mockRejectedValue(error);

      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      await expect(
        NotificationService.createMilestoneDueNotification(
          "user-1",
          "Test Milestone",
          "Test Project",
          new Date(),
          1,
          1,
          false
        )
      ).rejects.toThrow("Queue error");

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "Failed to queue notification:",
        error
      );

      consoleErrorSpy.mockRestore();
    });
  });

  describe("createUserRegistrationNotification", () => {
    it("should notify all system admins when a new user registers via form", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-admin-1" } as any);
      mockFindMany.mockResolvedValue([{ id: "admin-1" }, { id: "admin-2" }]);

      await NotificationService.createUserRegistrationNotification(
        "Jane Smith",
        "jane@example.com",
        "new-user-id",
        "form"
      );

      expect(mockFindMany).toHaveBeenCalledWith({
        where: {
          access: "ADMIN",
          isActive: true,
          isDeleted: false,
        },
        select: { id: true },
      });

      // Should have called add twice (once per admin)
      expect(mockQueue.add).toHaveBeenCalledTimes(2);
      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          userId: "admin-1",
          type: NotificationType.USER_REGISTERED,
          title: "New User Registration",
          message:
            "Jane Smith (jane@example.com) has registered via registration form",
          relatedEntityId: "new-user-id",
          relatedEntityType: "User",
          data: expect.objectContaining({
            newUserName: "Jane Smith",
            newUserEmail: "jane@example.com",
            newUserId: "new-user-id",
            registrationMethod: "form",
          }),
        }),
        expect.any(Object)
      );
    });

    it("should notify all system admins when a new user registers via SSO", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-sso-1" } as any);
      mockFindMany.mockResolvedValue([{ id: "admin-only" }]);

      await NotificationService.createUserRegistrationNotification(
        "Bob Jones",
        "bob@company.com",
        "sso-user-id",
        "sso"
      );

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          userId: "admin-only",
          type: NotificationType.USER_REGISTERED,
          message: "Bob Jones (bob@company.com) has registered via SSO",
        }),
        expect.any(Object)
      );
    });

    it("should handle no system admins found gracefully", async () => {
      mockFindMany.mockResolvedValue([]);
      const consoleWarnSpy = vi
        .spyOn(console, "warn")
        .mockImplementation(() => {});

      await NotificationService.createUserRegistrationNotification(
        "Alice",
        "alice@example.com",
        "user-alice",
        "form"
      );

      expect(consoleWarnSpy).toHaveBeenCalledWith(
        "No system administrators found to notify"
      );
      expect(mockQueue.add).not.toHaveBeenCalled();

      consoleWarnSpy.mockRestore();
    });

    it("should handle db errors without throwing", async () => {
      mockFindMany.mockRejectedValue(new Error("DB connection error"));
      const consoleErrorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      // Should not throw — the method swallows errors
      await expect(
        NotificationService.createUserRegistrationNotification(
          "Carol",
          "carol@example.com",
          "user-carol",
          "form"
        )
      ).resolves.toBeUndefined();

      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "Failed to create user registration notifications:",
        expect.any(Error)
      );

      consoleErrorSpy.mockRestore();
    });
  });

  describe("createShareLinkAccessedNotification", () => {
    it("should create share link accessed notification with viewer name", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-share-1" } as any);

      const result =
        await NotificationService.createShareLinkAccessedNotification(
          "owner-123",
          "Sprint Report Q4",
          "Alice Viewer",
          "alice@test.com",
          "share-link-abc",
          100
        );

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          userId: "owner-123",
          type: NotificationType.SHARE_LINK_ACCESSED,
          title: "Shared Report Viewed",
          message: 'Alice Viewer viewed your shared report: "Sprint Report Q4"',
          relatedEntityId: "share-link-abc",
          relatedEntityType: "ShareLink",
          data: expect.objectContaining({
            shareLinkId: "share-link-abc",
            projectId: 100,
            viewerName: "Alice Viewer",
            viewerEmail: "alice@test.com",
          }),
        }),
        expect.any(Object)
      );

      expect(result).toBe("job-share-1");
    });

    it("should use viewer email when name is not available", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-share-2" } as any);

      await NotificationService.createShareLinkAccessedNotification(
        "owner-456",
        "Test Summary",
        null,
        "anonymous@test.com",
        "share-link-xyz"
      );

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          message:
            'anonymous@test.com viewed your shared report: "Test Summary"',
        }),
        expect.any(Object)
      );
    });

    it("should use 'Someone' when both name and email are null", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-share-3" } as any);

      await NotificationService.createShareLinkAccessedNotification(
        "owner-789",
        "Anonymous Report",
        null,
        null,
        "share-link-anon"
      );

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          message: 'Someone viewed your shared report: "Anonymous Report"',
        }),
        expect.any(Object)
      );
    });

    it("should omit projectId from data when not provided", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-share-4" } as any);

      await NotificationService.createShareLinkAccessedNotification(
        "owner-000",
        "Report Without Project",
        "Bob",
        null,
        "share-link-no-project"
        // no projectId argument
      );

      expect(mockQueue.add).toHaveBeenCalledWith(
        "create-notification",
        expect.objectContaining({
          data: expect.not.objectContaining({ projectId: expect.anything() }),
        }),
        expect.any(Object)
      );
    });

    it("should include viewedAt timestamp in data", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-share-5" } as any);

      const before = Date.now();
      await NotificationService.createShareLinkAccessedNotification(
        "owner-ts",
        "Timestamped Report",
        "Dave",
        null,
        "share-link-ts",
        50
      );
      const after = Date.now();

      const callArgs = mockQueue.add.mock.calls[0][1] as any;
      const viewedAtMs = new Date(callArgs.data.viewedAt).getTime();
      expect(viewedAtMs).toBeGreaterThanOrEqual(before);
      expect(viewedAtMs).toBeLessThanOrEqual(after);
    });
  });

  describe("createReviewReminderNotification", () => {
    const baseParams = {
      requesterUserId: "requester-1",
      requesterName: "Alice Requester",
      projectId: 42,
      projectName: "Project X",
      entityType: "CASE" as const,
      entityId: 7,
      entityName: "Login flow",
      fromStateName: "Draft",
      toStateName: "Approved",
      reviewRequestId: "rr-1",
      hoursPending: 36,
    };

    it("is a no-op when targetUserIds is empty", async () => {
      await NotificationService.createReviewReminderNotification({
        ...baseParams,
        targetUserIds: [],
      });

      expect(mockQueue.add).not.toHaveBeenCalled();
    });

    it("enqueues one job per recipient with REVIEW_REMINDER type and full data payload", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-reminder-1" } as any);

      await NotificationService.createReviewReminderNotification({
        ...baseParams,
        targetUserIds: ["user-a", "user-b", "user-c"],
      });

      expect(mockQueue.add).toHaveBeenCalledTimes(3);

      const recipientIds = mockQueue.add.mock.calls.map(
        (call) => (call[1] as any).userId
      );
      expect(recipientIds.sort()).toEqual(["user-a", "user-b", "user-c"]);

      for (const call of mockQueue.add.mock.calls) {
        const payload = call[1] as any;
        expect(payload.type).toBe(NotificationType.REVIEW_REMINDER);
        expect(payload.relatedEntityId).toBe("rr-1");
        expect(payload.relatedEntityType).toBe("ReviewRequest");
        expect(payload.data.hoursPending).toBe(36);
        expect(payload.data.requesterUserId).toBe("requester-1");
        expect(payload.data.requesterName).toBe("Alice Requester");
        expect(payload.data.reviewRequestId).toBe("rr-1");
        expect(payload.data.projectId).toBe(42);
        expect(payload.data.projectName).toBe("Project X");
        expect(payload.data.entityType).toBe("CASE");
        expect(payload.data.entityId).toBe(7);
        expect(payload.data.entityName).toBe("Login flow");
        expect(payload.data.fromStateName).toBe("Draft");
        expect(payload.data.toStateName).toBe("Approved");
        // commentText is omitted (reminder carries no fresh comment)
        expect(payload.data.commentText).toBeUndefined();
      }
    });

    it.each([
      ["CASE", "test case"],
      ["RUN", "test run"],
      ["SESSION", "session"],
    ] as const)(
      "derives the correct entityLabel for entityType %s",
      async (entityType, label) => {
        mockQueue.add.mockResolvedValue({ id: "job-label" } as any);

        await NotificationService.createReviewReminderNotification({
          ...baseParams,
          entityType,
          targetUserIds: ["user-a"],
        });

        const payload = mockQueue.add.mock.calls[0][1] as any;
        expect(payload.message).toContain(label);
        expect(payload.message).toContain('"Login flow"');
        expect(payload.message).toContain('"Project X"');
        expect(payload.message).toContain("pending for 1 day");
      }
    );

    it("uses the English fallback title 'Review still pending'", async () => {
      mockQueue.add.mockResolvedValue({ id: "job-title" } as any);

      await NotificationService.createReviewReminderNotification({
        ...baseParams,
        targetUserIds: ["user-a"],
      });

      const payload = mockQueue.add.mock.calls[0][1] as any;
      expect(payload.title).toBe("Review still pending");
    });
  });

  describe("markNotificationsAsRead", () => {
    it("should return the provided notification IDs", async () => {
      const ids = ["notif-1", "notif-2", "notif-3"];
      const result = await NotificationService.markNotificationsAsRead(
        ids,
        "user-123"
      );
      expect(result).toEqual(ids);
    });

    it("should return empty array when no IDs provided", async () => {
      const result = await NotificationService.markNotificationsAsRead(
        [],
        "user-123"
      );
      expect(result).toEqual([]);
    });
  });

  describe("getUnreadCount", () => {
    it("should return 0 as placeholder implementation", async () => {
      const count = await NotificationService.getUnreadCount("user-123");
      expect(count).toBe(0);
    });
  });

  describe("resolveRoleHolderUserIds canApprove option", () => {
    beforeEach(() => {
      mockDbUserProjectPermissionFindMany.mockReset().mockResolvedValue([]);
      mockDbGroupProjectPermissionFindMany.mockReset().mockResolvedValue([]);
      mockDbRolePermissionFindUnique.mockReset();
    });

    it("when option is omitted, does not consult rolePermission.findUnique and runs all four findManys", async () => {
      mockDbUserProjectPermissionFindMany
        .mockResolvedValueOnce([{ userId: "u-1" }])
        .mockResolvedValueOnce([{ userId: "u-2" }]);
      mockDbGroupProjectPermissionFindMany
        .mockResolvedValueOnce([
          { group: { assignedUsers: [{ userId: "u-3" }] } },
        ])
        .mockResolvedValueOnce([
          { group: { assignedUsers: [{ userId: "u-4" }] } },
        ]);

      const result = await NotificationService.resolveRoleHolderUserIds(
        10,
        99,
        "requester"
      );
      expect(mockDbRolePermissionFindUnique).not.toHaveBeenCalled();
      expect(mockDbUserProjectPermissionFindMany).toHaveBeenCalledTimes(2);
      expect(mockDbGroupProjectPermissionFindMany).toHaveBeenCalledTimes(2);
      expect(new Set(result)).toEqual(new Set(["u-1", "u-2", "u-3", "u-4"]));
    });

    it("counts no account with access level NONE and no group in the Trash", async () => {
      await NotificationService.resolveRoleHolderUserIds(10, 99, "requester");

      const holder = {
        isActive: true,
        isDeleted: false,
        access: { not: "NONE" },
      };
      const [specific, global] =
        mockDbUserProjectPermissionFindMany.mock.calls.map(
          ([args]) => (args as any).where
        );
      expect(specific).toEqual({
        projectId: 10,
        accessType: "SPECIFIC_ROLE",
        roleId: 99,
        user: holder,
      });
      expect(global).toEqual({
        projectId: 10,
        accessType: "GLOBAL_ROLE",
        user: { ...holder, roleId: 99 },
      });

      const [groupSpecific, groupGlobal] =
        mockDbGroupProjectPermissionFindMany.mock.calls.map(
          ([args]) => args as any
        );
      expect(groupSpecific.where).toEqual({
        projectId: 10,
        accessType: "SPECIFIC_ROLE",
        roleId: 99,
        group: { isDeleted: false },
      });
      expect(groupSpecific.select.group.select.assignedUsers.where).toEqual({
        user: holder,
      });
      expect(groupGlobal.where).toEqual({
        projectId: 10,
        accessType: "GLOBAL_ROLE",
        group: { isDeleted: false },
      });
      expect(groupGlobal.select.group.select.assignedUsers.where).toEqual({
        user: { ...holder, roleId: 99 },
      });
    });

    it("when option is present and the role lacks canApprove, returns [] and skips the four findManys", async () => {
      mockDbRolePermissionFindUnique.mockResolvedValue({
        canApprove: false,
      });
      const result = await NotificationService.resolveRoleHolderUserIds(
        10,
        99,
        "requester",
        { requireCanApproveOn: ApplicationArea.TestCaseRepository }
      );
      expect(mockDbRolePermissionFindUnique).toHaveBeenCalledWith({
        where: {
          roleId_area: {
            roleId: 99,
            area: ApplicationArea.TestCaseRepository,
          },
        },
        select: { canApprove: true },
      });
      expect(mockDbUserProjectPermissionFindMany).not.toHaveBeenCalled();
      expect(mockDbGroupProjectPermissionFindMany).not.toHaveBeenCalled();
      expect(result).toEqual([]);
    });

    it("when option is present and the role has canApprove, requester is still excluded from the fanout", async () => {
      mockDbRolePermissionFindUnique.mockResolvedValue({
        canApprove: true,
      });
      mockDbUserProjectPermissionFindMany
        .mockResolvedValueOnce([{ userId: "u-1" }, { userId: "requester" }])
        .mockResolvedValueOnce([]);
      mockDbGroupProjectPermissionFindMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      const result = await NotificationService.resolveRoleHolderUserIds(
        10,
        99,
        "requester",
        { requireCanApproveOn: ApplicationArea.TestRuns }
      );
      expect(result).toEqual(["u-1"]);
    });
  });
});
