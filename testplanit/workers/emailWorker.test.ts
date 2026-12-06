import { Job } from "bullmq";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Create mock db instance
const mockDb = {
  notification: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
  user: {
    findUnique: vi.fn(),
  },
  $disconnect: vi.fn(),
};

// Mock Valkey connection to null to prevent worker creation
vi.mock("../lib/valkey", () => ({
  default: null,
}));

// Mock the multiTenantDb module to return our mock db client
vi.mock("../lib/multiTenantDb", () => ({
  getDbClientForJob: vi.fn(() => mockDb),
  getTenantConfig: vi.fn(() => undefined),
  isMultiTenantMode: vi.fn(() => false),
  validateMultiTenantJobData: vi.fn(),
  disconnectAllTenantClients: vi.fn(),
}));

// Mock email template functions
const mockSendNotificationEmail = vi.fn();
const mockSendDigestEmail = vi.fn();
vi.mock("../lib/email/notificationTemplates", () => ({
  sendNotificationEmail: (...args: any[]) => mockSendNotificationEmail(...args),
  sendDigestEmail: (...args: any[]) => mockSendDigestEmail(...args),
}));

// Email is configured by default in tests; individual tests flip this off.
const mockIsEmailConfigured = vi.fn(() => true);
vi.mock("../lib/email/emailConfig", () => ({
  isEmailServerConfigured: () => mockIsEmailConfigured(),
}));

// Mock server translations
vi.mock("../lib/server-translations", () => ({
  getServerTranslation: vi.fn((locale: string, key: string) =>
    Promise.resolve(key)
  ),
  getServerTranslations: vi.fn((locale: string, keys: string[]) =>
    Promise.resolve(Object.fromEntries(keys.map((k) => [k, k])))
  ),
  formatLocaleForUrl: vi.fn(() => "en-US"),
}));

// Mock tiptapToHtml
vi.mock("../utils/tiptapToHtml", () => ({
  isTipTapContent: vi.fn(() => true),
  tiptapToHtml: vi.fn(() => "<p>rich content html</p>"),
}));

// Mock email queue name
vi.mock("../lib/queues", () => ({
  EMAIL_QUEUE_NAME: "test-email-queue",
}));

const baseNotification = {
  id: "notif-1",
  userId: "user-1",
  type: "WORK_ASSIGNED",
  title: "You have been assigned",
  message: "A test case has been assigned to you",
  data: {
    projectId: "proj-1",
    testRunId: "run-1",
    testCaseId: "case-1",
    testCaseName: "Test Case Alpha",
    projectName: "Test Project",
    assignedByName: "Admin User",
  },
  createdAt: new Date(),
  user: {
    id: "user-1",
    email: "user@example.com",
    name: "Test User",
    userPreferences: {
      locale: "en_US",
    },
  },
};

describe("EmailWorker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.env.NEXTAUTH_URL = "http://localhost:3000";
    mockSendNotificationEmail.mockResolvedValue(undefined);
    mockSendDigestEmail.mockResolvedValue(undefined);
    mockDb.notification.updateMany.mockResolvedValue({ count: 1 });
  });

  describe("unconfigured email server", () => {
    it("completes email jobs as no-ops without touching the db or sending", async () => {
      mockIsEmailConfigured.mockReturnValueOnce(false);

      const { processor } = await import("./emailWorker");

      await processor({
        id: "job-1",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job);

      expect(mockDb.notification.findUnique).not.toHaveBeenCalled();
      expect(mockSendNotificationEmail).not.toHaveBeenCalled();
      expect(mockSendDigestEmail).not.toHaveBeenCalled();
    });
  });

  describe("send-notification-email", () => {
    it("should process WORK_ASSIGNED single assignment and build correct URL", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "WORK_ASSIGNED",
        data: {
          projectId: "proj-1",
          testRunId: "run-1",
          testCaseId: "case-1",
          testCaseName: "My Test Case",
          projectName: "My Project",
          assignedByName: "Jane",
          isBulkAssignment: false,
        },
      });

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-1",
        name: "send-notification-email",
        data: {
          notificationId: "notif-1",
          userId: "user-1",
          immediate: true,
        },
      } as Job;

      await processor(mockJob);

      expect(mockSendNotificationEmail).toHaveBeenCalledOnce();
      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.to).toBe("user@example.com");
      expect(callArgs.notificationUrl).toContain(
        "/en-US/projects/runs/proj-1/run-1?selectedCase=case-1"
      );
    });

    it("should process WORK_ASSIGNED bulk assignment with correct translation key", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "WORK_ASSIGNED",
        data: {
          isBulkAssignment: true,
          count: 5,
          assignedByName: "Admin",
          projectName: "My Project",
        },
      });

      const { processor } = await import("./emailWorker");
      const { getServerTranslation } =
        await import("../lib/server-translations");

      const mockJob = {
        id: "job-2",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job;

      await processor(mockJob);

      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.multipleTestCaseAssignmentTitle"
      );
      expect(mockSendNotificationEmail).toHaveBeenCalledOnce();
    });

    it("should process SESSION_ASSIGNED and build correct URL", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "SESSION_ASSIGNED",
        data: {
          projectId: "proj-1",
          sessionId: "session-1",
          sessionName: "Session Alpha",
          projectName: "My Project",
          assignedByName: "Manager",
        },
      });

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-3",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job;

      await processor(mockJob);

      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationUrl).toContain(
        "/en-US/projects/sessions/proj-1/session-1"
      );
    });

    it("should process COMMENT_MENTION for RepositoryCase entity type", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "COMMENT_MENTION",
        data: {
          projectId: "proj-1",
          hasProjectAccess: true,
          entityType: "RepositoryCase",
          repositoryCaseId: "repo-case-1",
          entityName: "Test Case 1",
          projectName: "My Project",
          creatorName: "Bob",
        },
      });

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-4",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job;

      await processor(mockJob);

      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationUrl).toContain(
        "/en-US/projects/repository/proj-1/repo-case-1"
      );
    });

    it("should process COMMENT_MENTION for TestRun entity type", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "COMMENT_MENTION",
        data: {
          projectId: "proj-1",
          hasProjectAccess: true,
          entityType: "TestRun",
          testRunId: "run-99",
          entityName: "Run 1",
          projectName: "My Project",
          creatorName: "Alice",
        },
      });

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-5",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job;

      await processor(mockJob);

      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationUrl).toContain(
        "/en-US/projects/runs/proj-1/run-99"
      );
    });

    it("should process COMMENT_MENTION for Session entity type", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "COMMENT_MENTION",
        data: {
          projectId: "proj-1",
          hasProjectAccess: true,
          entityType: "Session",
          sessionId: "ses-99",
          entityName: "Session 1",
          projectName: "My Project",
          creatorName: "Alice",
        },
      });

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-6",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job;

      await processor(mockJob);

      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationUrl).toContain(
        "/en-US/projects/sessions/proj-1/ses-99"
      );
    });

    it("should process COMMENT_MENTION for Milestone entity type", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "COMMENT_MENTION",
        data: {
          projectId: "proj-1",
          hasProjectAccess: true,
          entityType: "Milestone",
          milestoneId: "ms-99",
          entityName: "Milestone 1",
          projectName: "My Project",
          creatorName: "Alice",
        },
      });

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-7",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job;

      await processor(mockJob);

      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationUrl).toContain(
        "/en-US/projects/milestones/proj-1/ms-99"
      );
    });

    it("should process SYSTEM_ANNOUNCEMENT with htmlContent", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "SYSTEM_ANNOUNCEMENT",
        data: {
          htmlContent: "<h1>Important Update</h1>",
          sentByName: "System",
        },
      });

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-8",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job;

      await processor(mockJob);

      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.htmlMessage).toBe("<h1>Important Update</h1>");
    });

    it("localizes the Magic Link send ceiling alert", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "SYSTEM_ANNOUNCEMENT",
        data: { alert: "magicLinkSendCeiling", ceiling: 200 },
      });

      const { processor } = await import("./emailWorker");
      const { getServerTranslation } =
        await import("../lib/server-translations");

      await processor({
        id: "job-8b",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job);

      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.any(String),
        "components.notifications.content.magicLinkSendCeilingMessage",
        { ceiling: 200 }
      );
      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationTitle).toBe(
        "components.notifications.content.magicLinkSendCeilingTitle"
      );
      expect(callArgs.notificationMessage).toBe(
        "components.notifications.content.magicLinkSendCeilingMessage"
      );
    });

    it("should process SYSTEM_ANNOUNCEMENT with richContent via tiptapToHtml", async () => {
      const richContent = { type: "doc", content: [] };
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "SYSTEM_ANNOUNCEMENT",
        data: { richContent },
      });

      const { processor } = await import("./emailWorker");
      const { tiptapToHtml } = await import("../utils/tiptapToHtml");

      const mockJob = {
        id: "job-9",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job;

      await processor(mockJob);

      expect(tiptapToHtml).toHaveBeenCalledWith(richContent);
      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.htmlMessage).toBe("<p>rich content html</p>");
    });

    it("should process MILESTONE_DUE_REMINDER when not overdue", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "MILESTONE_DUE_REMINDER",
        data: {
          projectId: "proj-1",
          milestoneId: "ms-1",
          milestoneName: "Q1 Milestone",
          projectName: "My Project",
          isOverdue: false,
          dueDate: "2026-04-01",
        },
      });

      const { processor } = await import("./emailWorker");
      const { getServerTranslation } =
        await import("../lib/server-translations");

      const mockJob = {
        id: "job-10",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job;

      await processor(mockJob);

      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.milestoneDueSoonTitle"
      );
      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationUrl).toContain(
        "/en-US/projects/milestones/proj-1/ms-1"
      );
    });

    it("should process MILESTONE_DUE_REMINDER when overdue", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        type: "MILESTONE_DUE_REMINDER",
        data: {
          projectId: "proj-1",
          milestoneId: "ms-1",
          milestoneName: "Q1 Milestone",
          projectName: "My Project",
          isOverdue: true,
          dueDate: "2026-01-01",
        },
      });

      const { processor } = await import("./emailWorker");
      const { getServerTranslation } =
        await import("../lib/server-translations");

      const mockJob = {
        id: "job-11",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job;

      await processor(mockJob);

      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.milestoneOverdueTitle"
      );
    });

    it("should return early when notification is not found", async () => {
      mockDb.notification.findUnique.mockResolvedValue(null);

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-12",
        name: "send-notification-email",
        data: {
          notificationId: "missing-notif",
          userId: "user-1",
          immediate: true,
        },
      } as Job;

      await processor(mockJob);

      expect(mockSendNotificationEmail).not.toHaveBeenCalled();
    });

    it("should return early when user email is missing", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...baseNotification,
        user: {
          ...baseNotification.user,
          email: null,
        },
      });

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-13",
        name: "send-notification-email",
        data: { notificationId: "notif-1", userId: "user-1", immediate: true },
      } as Job;

      await processor(mockJob);

      expect(mockSendNotificationEmail).not.toHaveBeenCalled();
    });
  });

  describe("send-digest-email", () => {
    const mockUser = {
      id: "user-1",
      email: "user@example.com",
      name: "Test User",
      userPreferences: { locale: "en_US" },
    };

    it("should process digest email and mark notifications as read", async () => {
      mockDb.user.findUnique.mockResolvedValue(mockUser);
      mockDb.notification.findMany.mockResolvedValue([
        {
          id: "notif-1",
          type: "WORK_ASSIGNED",
          title: "Assigned",
          message: "You were assigned",
          data: {
            projectId: "proj-1",
            testRunId: "run-1",
            testCaseId: "case-1",
            assignedByName: "Admin",
            testCaseName: "Test",
            projectName: "Project",
            isBulkAssignment: false,
          },
          createdAt: new Date(),
        },
        {
          id: "notif-2",
          type: "SESSION_ASSIGNED",
          title: "Session",
          message: "You were assigned a session",
          data: {
            projectId: "proj-1",
            sessionId: "session-1",
            sessionName: "My Session",
            projectName: "Project",
            assignedByName: "Admin",
          },
          createdAt: new Date(),
        },
      ]);

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-14",
        name: "send-digest-email",
        data: {
          userId: "user-1",
          notifications: [
            {
              id: "notif-1",
              title: "t1",
              message: "m1",
              createdAt: new Date(),
            },
            {
              id: "notif-2",
              title: "t2",
              message: "m2",
              createdAt: new Date(),
            },
          ],
        },
      } as Job;

      await processor(mockJob);

      expect(mockSendDigestEmail).toHaveBeenCalledOnce();
      const digestArgs = mockSendDigestEmail.mock.calls[0][0];
      expect(digestArgs.to).toBe("user@example.com");
      expect(digestArgs.notifications).toHaveLength(2);

      // Should mark notifications as read after sending
      expect(mockDb.notification.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["notif-1", "notif-2"] } },
        data: { isRead: true },
      });
    });

    it("should return early when user is not found", async () => {
      mockDb.user.findUnique.mockResolvedValue(null);

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-15",
        name: "send-digest-email",
        data: {
          userId: "missing-user",
          notifications: [
            { id: "notif-1", title: "t", message: "m", createdAt: new Date() },
          ],
        },
      } as Job;

      await processor(mockJob);

      expect(mockSendDigestEmail).not.toHaveBeenCalled();
      expect(mockDb.notification.updateMany).not.toHaveBeenCalled();
    });

    it("should return early when user has no email", async () => {
      mockDb.user.findUnique.mockResolvedValue({
        ...mockUser,
        email: null,
      });

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-16",
        name: "send-digest-email",
        data: {
          userId: "user-1",
          notifications: [],
        },
      } as Job;

      await processor(mockJob);

      expect(mockSendDigestEmail).not.toHaveBeenCalled();
    });

    it("should only include notifications that are still unread when the job runs", async () => {
      mockDb.user.findUnique.mockResolvedValue(mockUser);
      // notif-1 was read in the app after the digest was queued, so the
      // re-fetch only returns notif-2.
      mockDb.notification.findMany.mockResolvedValue([
        {
          id: "notif-2",
          type: "SESSION_ASSIGNED",
          title: "Session",
          message: "You were assigned a session",
          data: {
            projectId: "proj-1",
            sessionId: "session-1",
            sessionName: "My Session",
            projectName: "Project",
            assignedByName: "Admin",
          },
          createdAt: new Date(),
        },
      ]);

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-14b",
        name: "send-digest-email",
        data: {
          userId: "user-1",
          notifications: [
            {
              id: "notif-1",
              title: "t1",
              message: "m1",
              createdAt: new Date(),
            },
            {
              id: "notif-2",
              title: "t2",
              message: "m2",
              createdAt: new Date(),
            },
          ],
        },
      } as Job;

      await processor(mockJob);

      expect(mockDb.notification.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { in: ["notif-1", "notif-2"] },
            userId: "user-1",
            isRead: false,
            isDeleted: false,
          }),
        })
      );

      const digestArgs = mockSendDigestEmail.mock.calls[0][0];
      expect(digestArgs.notifications).toHaveLength(1);
      expect(digestArgs.notifications[0].id).toBe("notif-2");

      // The already-read notification must not be touched again
      expect(mockDb.notification.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["notif-2"] } },
        data: { isRead: true },
      });
    });

    it("should skip the email when every queued notification was already read", async () => {
      mockDb.user.findUnique.mockResolvedValue(mockUser);
      mockDb.notification.findMany.mockResolvedValue([]);

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-14c",
        name: "send-digest-email",
        data: {
          userId: "user-1",
          notifications: [
            {
              id: "notif-1",
              title: "t1",
              message: "m1",
              createdAt: new Date(),
            },
          ],
        },
      } as Job;

      await processor(mockJob);

      expect(mockSendDigestEmail).not.toHaveBeenCalled();
      expect(mockDb.notification.updateMany).not.toHaveBeenCalled();
    });

    it("should build correct URLs for each notification type in digest", async () => {
      mockDb.user.findUnique.mockResolvedValue(mockUser);
      mockDb.notification.findMany.mockResolvedValue([
        {
          id: "notif-1",
          type: "COMMENT_MENTION",
          title: "Mentioned",
          message: "You were mentioned",
          data: {
            projectId: "proj-1",
            hasProjectAccess: true,
            entityType: "RepositoryCase",
            repositoryCaseId: "rc-1",
            entityName: "Case",
            projectName: "Project",
            creatorName: "User",
          },
          createdAt: new Date(),
        },
        {
          id: "notif-2",
          type: "MILESTONE_DUE_REMINDER",
          title: "Milestone",
          message: "Milestone due soon",
          data: {
            projectId: "proj-1",
            milestoneId: "ms-1",
            milestoneName: "Q1",
            projectName: "Project",
            isOverdue: false,
            dueDate: "2026-04-01",
          },
          createdAt: new Date(),
        },
      ]);

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-17",
        name: "send-digest-email",
        data: {
          userId: "user-1",
          notifications: [
            {
              id: "notif-1",
              title: "t1",
              message: "m1",
              createdAt: new Date(),
            },
            {
              id: "notif-2",
              title: "t2",
              message: "m2",
              createdAt: new Date(),
            },
          ],
        },
      } as Job;

      await processor(mockJob);

      const digestArgs = mockSendDigestEmail.mock.calls[0][0];
      const urls = digestArgs.notifications.map((n: any) => n.url);
      expect(urls[0]).toContain("/en-US/projects/repository/proj-1/rc-1");
      expect(urls[1]).toContain("/en-US/projects/milestones/proj-1/ms-1");
    });
  });

  describe("send failures", () => {
    const smtpError = (message: string, permanent?: boolean) =>
      Object.assign(new Error(message), { permanent });

    const notificationJob = {
      id: "job-smtp",
      name: "send-notification-email",
      data: { notificationId: "notif-1", userId: "user-1", immediate: true },
    } as Job;

    const digestJob = {
      id: "job-smtp-digest",
      name: "send-digest-email",
      data: {
        userId: "user-1",
        notifications: [{ id: "notif-1", title: "t", message: "m" }],
      },
    } as Job;

    beforeEach(() => {
      mockDb.notification.findUnique.mockResolvedValue(baseNotification);
      mockDb.notification.findMany.mockResolvedValue([baseNotification]);
      mockDb.user.findUnique.mockResolvedValue(baseNotification.user);
    });

    it("fails a notification email without retrying when the SMTP rejection is permanent", async () => {
      mockSendNotificationEmail.mockRejectedValue(
        smtpError("550 5.1.1 No such user", true)
      );
      const { UnrecoverableError } = await import("bullmq");
      const { processor } = await import("./emailWorker");

      const failure = await processor(notificationJob).catch((error) => error);

      expect(failure).toBeInstanceOf(UnrecoverableError);
      expect(failure.message).toBe("550 5.1.1 No such user");
    });

    it("leaves a transient SMTP failure retryable", async () => {
      const transient = smtpError("421 4.7.0 Try again later", false);
      mockSendNotificationEmail.mockRejectedValue(transient);
      const { UnrecoverableError } = await import("bullmq");
      const { processor } = await import("./emailWorker");

      const failure = await processor(notificationJob).catch((error) => error);

      expect(failure).toBe(transient);
      expect(failure).not.toBeInstanceOf(UnrecoverableError);
    });

    it("leaves a non-SMTP failure retryable", async () => {
      const network = new Error("connect ECONNREFUSED");
      mockSendNotificationEmail.mockRejectedValue(network);
      const { processor } = await import("./emailWorker");

      await expect(processor(notificationJob)).rejects.toBe(network);
    });

    it("fails a digest email without retrying when the SMTP rejection is permanent", async () => {
      mockSendDigestEmail.mockRejectedValue(
        smtpError("550 5.1.1 No such user", true)
      );
      const { UnrecoverableError } = await import("bullmq");
      const { processor } = await import("./emailWorker");

      const failure = await processor(digestJob).catch((error) => error);

      expect(failure).toBeInstanceOf(UnrecoverableError);
      expect(mockDb.notification.updateMany).not.toHaveBeenCalled();
    });
  });

  describe("unknown job type", () => {
    it("should throw an error for unknown job types", async () => {
      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-99",
        name: "unknown-job-type",
        data: {},
      } as Job;

      await expect(processor(mockJob)).rejects.toThrow(
        "Unknown job type: unknown-job-type"
      );
    });
  });

  describe("REVIEW_REMINDER email", () => {
    const reminderNotification = {
      ...baseNotification,
      id: "notif-reminder",
      type: "REVIEW_REMINDER",
      title: "Review still pending",
      message: "fallback",
      data: {
        reviewRequestId: "rr-1",
        requesterUserId: "user-r",
        requesterName: "Alice Requester",
        projectId: "proj-1",
        projectName: "Project Alpha",
        entityType: "CASE",
        entityId: "case-1",
        entityName: "Login flow",
        fromStateName: "Draft",
        toStateName: "Approved",
        hoursPending: 36,
      },
    };

    it("immediate path: calls getServerTranslation with reviewReminderTitle + reviewReminderEmailMessage and routes actorName from requesterName", async () => {
      mockDb.notification.findUnique.mockResolvedValue(reminderNotification);

      const { processor } = await import("./emailWorker");
      const { getServerTranslation } =
        await import("../lib/server-translations");

      const mockJob = {
        id: "job-rr-imm",
        name: "send-notification-email",
        data: {
          notificationId: "notif-reminder",
          userId: "user-1",
          immediate: true,
        },
      } as Job;

      await processor(mockJob);

      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.reviewReminderTitle"
      );
      const messageCall = vi
        .mocked(getServerTranslation)
        .mock.calls.find(
          (c: any) =>
            c[1] ===
            "components.notifications.content.reviewReminderEmailMessage"
        );
      expect(messageCall).toBeDefined();
      const placeholders = messageCall?.[2] as any;
      expect(placeholders.actorName).toBe("Alice Requester");
      expect(placeholders.hoursPending).toBe(36);
      expect(placeholders.pendingFor).toBe("1 day");
      expect(placeholders.entityName).toBe("Login flow");
      expect(placeholders.projectName).toBe("Project Alpha");
    });

    it("immediate path: composes the URL using projects/repository/{projectId}/{entityId} for CASE", async () => {
      mockDb.notification.findUnique.mockResolvedValue(reminderNotification);

      const { processor } = await import("./emailWorker");

      const mockJob = {
        id: "job-rr-url",
        name: "send-notification-email",
        data: {
          notificationId: "notif-reminder",
          userId: "user-1",
          immediate: true,
        },
      } as Job;

      await processor(mockJob);

      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationUrl).toContain(
        "/en-US/projects/repository/proj-1/case-1"
      );
    });

    it("digest path: calls getServerTranslation with reviewReminderTitle + reviewReminderEmailMessage and routes actorName from requesterName", async () => {
      mockDb.user.findUnique.mockResolvedValue({
        id: "user-1",
        email: "user@example.com",
        name: "Test User",
        userPreferences: { locale: "en_US" },
      });
      mockDb.notification.findMany.mockResolvedValue([reminderNotification]);

      const { processor } = await import("./emailWorker");
      const { getServerTranslation } =
        await import("../lib/server-translations");

      const mockJob = {
        id: "job-rr-digest",
        name: "send-digest-email",
        data: {
          userId: "user-1",
          notifications: [
            {
              id: "notif-reminder",
              title: "t",
              message: "m",
              createdAt: new Date(),
            },
          ],
        },
      } as Job;

      await processor(mockJob);

      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.reviewReminderTitle"
      );
      const messageCall = vi
        .mocked(getServerTranslation)
        .mock.calls.find(
          (c: any) =>
            c[1] ===
            "components.notifications.content.reviewReminderEmailMessage"
        );
      expect(messageCall).toBeDefined();
      const placeholders = messageCall?.[2] as any;
      expect(placeholders.actorName).toBe("Alice Requester");
      expect(placeholders.hoursPending).toBe(36);
      expect(placeholders.pendingFor).toBe("1 day");

      // URL composed for the digest entry
      const digestArgs = mockSendDigestEmail.mock.calls[0][0];
      expect(digestArgs.notifications[0].url).toContain(
        "/en-US/projects/repository/proj-1/case-1"
      );
    });
  });
  describe("ALERT_TRIGGERED email", () => {
    const thresholdNotification = {
      ...baseNotification,
      id: "notif-threshold",
      type: "ALERT_TRIGGERED",
      title: "Alert fired: Slow checkout",
      message: "English fallback persisted on the row",
      data: {
        eventId: 101,
        ruleId: 4,
        ruleName: "Slow checkout",
        metric: "CONSECUTIVE_FAILURES",
        projectId: 7,
        projectName: "Shop",
        subjectType: "CASE",
        subjectId: 9,
        subjectName: "Checkout",
        observedValue: 3,
        baselineValue: null,
        thresholdValue: 3,
        testRunId: 42,
        details: { streak: 3 },
      },
    };

    it("immediate path: links to the case in its run and composes the message from the metric", async () => {
      mockDb.notification.findUnique.mockResolvedValue(thresholdNotification);

      const { processor } = await import("./emailWorker");
      const { getServerTranslation } =
        await import("../lib/server-translations");

      await processor({
        id: "job-threshold",
        name: "send-notification-email",
        data: {
          notificationId: "notif-threshold",
          userId: "user-1",
          immediate: true,
        },
      } as Job);

      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationUrl).toBe(
        "http://localhost:3000/en-US/projects/runs/7/42?selectedCase=9"
      );
      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.alertTriggeredTitle"
      );
      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.alertMetric.CONSECUTIVE_FAILURES",
        { streak: 3, threshold: 3 }
      );
      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.alertSubject.CASE"
      );
      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.alertTriggeredEmailMessage",
        expect.objectContaining({
          ruleName: "Slow checkout",
          subjectName: "Checkout",
          projectName: "Shop",
          detail:
            "components.notifications.content.alertMetric.CONSECUTIVE_FAILURES",
        })
      );
    });
  });

  describe("RUN_CASE_UNBLOCKED email", () => {
    const unblockedNotification = {
      ...baseNotification,
      id: "notif-unblocked",
      type: "RUN_CASE_UNBLOCKED",
      title: "Test case ready to execute",
      message: "English fallback persisted on the row",
      data: {
        testRunId: "run-1",
        testRunName: "Order to billing",
        projectId: "proj-1",
        projectName: "Telco",
        testRunCaseId: 20,
        testCaseId: "case-2",
        testCaseName: "Verify provisioning",
        prerequisiteCaseName: "Create order",
        unblockedById: "crm",
      },
    };

    it("immediate path: links straight to the case in its run", async () => {
      mockDb.notification.findUnique.mockResolvedValue(unblockedNotification);

      const { processor } = await import("./emailWorker");

      await processor({
        id: "job-unblocked-url",
        name: "send-notification-email",
        data: {
          notificationId: "notif-unblocked",
          userId: "user-1",
          immediate: true,
        },
      } as Job);

      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationUrl).toBe(
        "http://localhost:3000/en-US/projects/runs/proj-1/run-1?selectedCase=case-2"
      );
    });

    it("immediate path: resolves the title, message and reason keys with the case names", async () => {
      mockDb.notification.findUnique.mockResolvedValue(unblockedNotification);

      const { processor } = await import("./emailWorker");
      const { getServerTranslation } =
        await import("../lib/server-translations");

      await processor({
        id: "job-unblocked-i18n",
        name: "send-notification-email",
        data: {
          notificationId: "notif-unblocked",
          userId: "user-1",
          immediate: true,
        },
      } as Job);

      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.runCaseUnblockedTitle"
      );
      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.runCaseUnblockedEmailMessage",
        {
          testCaseName: "Verify provisioning",
          testRunName: "Order to billing",
          projectName: "Telco",
          prerequisiteName: "Create order",
        }
      );
      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.runCaseUnblockedReason"
      );
    });
  });

  describe("RUN_READY_TO_COMPLETE email", () => {
    const readyNotification = {
      ...baseNotification,
      id: "notif-ready",
      type: "RUN_READY_TO_COMPLETE",
      title: "Test run ready to complete",
      message: "English fallback persisted on the row",
      data: {
        testRunId: "run-1",
        testRunName: "Regression sweep",
        projectId: "proj-1",
        projectName: "Project Alpha",
        caseCount: 12,
      },
    };

    it("immediate path: links straight to the run", async () => {
      mockDb.notification.findUnique.mockResolvedValue(readyNotification);

      const { processor } = await import("./emailWorker");

      await processor({
        id: "job-ready-url",
        name: "send-notification-email",
        data: {
          notificationId: "notif-ready",
          userId: "user-1",
          immediate: true,
        },
      } as Job);

      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationUrl).toBe(
        "http://localhost:3000/en-US/projects/runs/proj-1/run-1"
      );
    });

    it("immediate path: resolves the title, message and reason keys", async () => {
      mockDb.notification.findUnique.mockResolvedValue(readyNotification);

      const { processor } = await import("./emailWorker");
      const { getServerTranslation } =
        await import("../lib/server-translations");

      await processor({
        id: "job-ready-i18n",
        name: "send-notification-email",
        data: {
          notificationId: "notif-ready",
          userId: "user-1",
          immediate: true,
        },
      } as Job);

      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.runReadyToCompleteTitle"
      );

      const messageCall = vi
        .mocked(getServerTranslation)
        .mock.calls.find(
          (c: any) =>
            c[1] ===
            "components.notifications.content.runReadyToCompleteEmailMessage"
        );
      expect(messageCall).toBeDefined();
      expect(messageCall?.[2]).toEqual({
        caseCount: 12,
        testRunName: "Regression sweep",
        projectName: "Project Alpha",
      });

      // The "why am I getting this" line is the reason key, not the message.
      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.additionalInfo).toBe(
        "components.notifications.content.runReadyToCompleteReason"
      );
      expect(callArgs.notificationTitle).toBe(
        "components.notifications.content.runReadyToCompleteTitle"
      );
      expect(callArgs.notificationMessage).toBe(
        "components.notifications.content.runReadyToCompleteEmailMessage"
      );
    });

    it("immediate path: coerces a stringified caseCount and defaults a missing one to 0", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...readyNotification,
        data: {
          ...readyNotification.data,
          caseCount: "7",
          projectName: undefined,
        },
      });

      const { processor } = await import("./emailWorker");
      const { getServerTranslation } =
        await import("../lib/server-translations");

      await processor({
        id: "job-ready-count",
        name: "send-notification-email",
        data: {
          notificationId: "notif-ready",
          userId: "user-1",
          immediate: true,
        },
      } as Job);

      const placeholders = vi
        .mocked(getServerTranslation)
        .mock.calls.find(
          (c: any) =>
            c[1] ===
            "components.notifications.content.runReadyToCompleteEmailMessage"
        )?.[2] as any;
      // ICU plural selection needs a number, not "7".
      expect(placeholders.caseCount).toBe(7);
      expect(placeholders.projectName).toBe("");
    });

    it("immediate path: sends without a link when the run cannot be located", async () => {
      mockDb.notification.findUnique.mockResolvedValue({
        ...readyNotification,
        data: { testRunName: "Regression sweep", caseCount: 12 },
      });

      const { processor } = await import("./emailWorker");

      await processor({
        id: "job-ready-nolink",
        name: "send-notification-email",
        data: {
          notificationId: "notif-ready",
          userId: "user-1",
          immediate: true,
        },
      } as Job);

      expect(mockSendNotificationEmail).toHaveBeenCalledOnce();
      const callArgs = mockSendNotificationEmail.mock.calls[0][0];
      expect(callArgs.notificationUrl).toBeUndefined();
    });

    it("digest path: builds the same run URL and resolves the same title/message keys", async () => {
      mockDb.user.findUnique.mockResolvedValue({
        id: "user-1",
        email: "user@example.com",
        name: "Test User",
        userPreferences: { locale: "en_US" },
      });
      mockDb.notification.findMany.mockResolvedValue([readyNotification]);

      const { processor } = await import("./emailWorker");
      const { getServerTranslation } =
        await import("../lib/server-translations");

      await processor({
        id: "job-ready-digest",
        name: "send-digest-email",
        data: {
          userId: "user-1",
          notifications: [
            {
              id: "notif-ready",
              title: "t",
              message: "m",
              createdAt: new Date(),
            },
          ],
        },
      } as Job);

      expect(getServerTranslation).toHaveBeenCalledWith(
        expect.anything(),
        "components.notifications.content.runReadyToCompleteTitle"
      );
      const messageCall = vi
        .mocked(getServerTranslation)
        .mock.calls.find(
          (c: any) =>
            c[1] ===
            "components.notifications.content.runReadyToCompleteEmailMessage"
        );
      expect(messageCall?.[2]).toEqual({
        caseCount: 12,
        testRunName: "Regression sweep",
        projectName: "Project Alpha",
      });

      const digestArgs = mockSendDigestEmail.mock.calls[0][0];
      expect(digestArgs.notifications[0].url).toBe(
        "http://localhost:3000/en-US/projects/runs/proj-1/run-1"
      );
      expect(digestArgs.notifications[0].title).toBe(
        "components.notifications.content.runReadyToCompleteTitle"
      );
      expect(digestArgs.notifications[0].message).toBe(
        "components.notifications.content.runReadyToCompleteEmailMessage"
      );
    });
  });
});
