import { Job, Worker } from "bullmq";
import {
  disconnectAllTenantClients,
  getDbClientForJob,
  isMultiTenantMode,
  MultiTenantJobData,
  validateMultiTenantJobData,
} from "../lib/multiTenantDb";
import { isEmailServerConfigured } from "../lib/email/emailConfig";
import {
  tenantBroadcastChannel,
  userChannel,
} from "../lib/notifications/channels";
import { decideNotificationDelivery } from "../lib/notifications/delivery";
import {
  JOB_CREATE_NOTIFICATION,
  JOB_PROCESS_USER_NOTIFICATIONS,
  JOB_SEND_DAILY_DIGEST,
} from "../lib/queueNames";
import { getEmailQueue, NOTIFICATION_QUEUE_NAME } from "../lib/queues";
import { NotificationService } from "../lib/services/notificationService";
import { resolveRunCompletionRecipients } from "../lib/services/runCompletionRecipients";
import {
  claimRunReadyTransition,
  JOB_CHECK_RUN_READY,
  type RunReadyCheckJobData,
} from "../lib/services/runReadyCheck";
import { withTenantContext } from "../lib/tenantContext";
import valkeyConnection from "../lib/valkey";
import { BULLMQ_PREFIX } from "../lib/bullPrefix";

// Define job data structures with multi-tenant support
interface CreateNotificationJobData extends MultiTenantJobData {
  userId: string;
  type: string;
  title: string;
  message: string;
  relatedEntityId?: string;
  relatedEntityType?: string;
  data?: any;
}

interface ProcessUserNotificationsJobData extends MultiTenantJobData {
  userId: string;
}

interface SendDailyDigestJobData extends MultiTenantJobData {
  // No additional fields required
}

const processor = async (job: Job) => {
  console.log(
    `Processing notification job ${job.id} of type ${job.name}${job.data.tenantId ? ` for tenant ${job.data.tenantId}` : ""}`
  );

  // Validate multi-tenant job data if in multi-tenant mode
  validateMultiTenantJobData(job.data);

  // Get the appropriate Prisma client (tenant-specific or default)
  const db = getDbClientForJob(job.data);

  switch (job.name) {
    case JOB_CREATE_NOTIFICATION:
      const createData = job.data as CreateNotificationJobData;

      try {
        // An account with no access level is told announcements only.
        const recipient = await db.user.findUnique({
          where: { id: createData.userId },
          select: { access: true },
        });
        if (
          recipient?.access === "NONE" &&
          createData.type !== "SYSTEM_ANNOUNCEMENT"
        ) {
          console.log(
            `Skipping notification for user ${createData.userId} - no access level`
          );
          return;
        }

        // Check user preferences first
        const userPreferences = await db.userPreferences.findUnique({
          where: { userId: createData.userId },
        });

        // Get global notification settings from AppConfig
        const globalSettings = await db.appConfig.findUnique({
          where: { key: "notificationSettings" },
        });

        // One delivery decision covers the mode (how the user is reached)
        // and the per-type opt-out (what they want to hear about). Skipping
        // the row here also skips the immediate email and the daily digest.
        const decision = decideNotificationDelivery({
          preferences: userPreferences,
          globalSettingsValue: globalSettings?.value,
          type: createData.type,
        });
        if (!decision.deliver) {
          console.log(
            decision.reason === "muted"
              ? `Skipping notification for user ${createData.userId} - ${createData.type} muted in preferences`
              : `Skipping notification for user ${createData.userId} - notifications disabled`
          );
          return;
        }
        const notificationMode = decision.mode;

        // Create the in-app notification (for all modes except NONE)
        const notification = await db.notification.create({
          data: {
            userId: createData.userId,
            type: createData.type as any,
            title: createData.title,
            message: createData.message,
            relatedEntityId: createData.relatedEntityId,
            relatedEntityType: createData.relatedEntityType,
            data: createData.data,
          },
        });

        // Best-effort SSE wake-up publish (Wave 1, REQ PUB-01/PUB-02/PUB-03/SSE-03).
        // Failures are swallowed: SSE is a wake-up signal, the row is the source of truth.
        // Per CR-01 / Architectural Directive 1: tenantId comes from server-resolved job
        // payload (populated upstream via getCurrentTenantId), never client input.
        // Single-tenant deployments leave tenantId unset; fall back to "default" so the
        // channel key matches what the SSE route subscribes to.
        const publishTenantId = createData.tenantId ?? "default";
        try {
          const channel =
            createData.type === "SYSTEM_ANNOUNCEMENT"
              ? tenantBroadcastChannel(publishTenantId)
              : userChannel(publishTenantId, createData.userId);
          const payload = JSON.stringify({
            id: notification.id,
            event: "notification",
          });
          await valkeyConnection?.publish(channel, payload);
        } catch (publishErr) {
          console.warn(
            `[notificationWorker] SSE publish failed for notification ${notification.id}`,
            {
              notificationId: notification.id,
              tenantId: publishTenantId,
              userId: createData.userId,
              error:
                publishErr instanceof Error
                  ? publishErr.message
                  : String(publishErr),
            }
          );
        }
        if (!createData.tenantId) {
          console.debug(
            `[notificationWorker] Used fallback tenantId 'default' for notification ${notification.id} (single-tenant deployment)`
          );
        }

        // Queue email if needed based on notification mode
        // Note: In multi-tenant mode, the email job should also include tenantId
        if (notificationMode === "IN_APP_EMAIL_IMMEDIATE") {
          await getEmailQueue()?.add("send-notification-email", {
            notificationId: notification.id,
            userId: createData.userId,
            immediate: true,
            tenantId: createData.tenantId, // Pass tenantId for multi-tenant support
          });
        }

        console.log(
          `Created notification ${notification.id} for user ${createData.userId} with mode ${notificationMode}`
        );
      } catch (error) {
        console.error(`Failed to create notification:`, error);
        throw error;
      }
      break;

    case JOB_PROCESS_USER_NOTIFICATIONS:
      const processData = job.data as ProcessUserNotificationsJobData;

      try {
        // Get unread notifications for the user
        const notifications = await db.notification.findMany({
          where: {
            userId: processData.userId,
            isRead: false,
            isDeleted: false,
          },
          orderBy: { createdAt: "desc" },
        });

        console.log(
          `Processing ${notifications.length} notifications for user ${processData.userId}`
        );
      } catch (error) {
        console.error(`Failed to process user notifications:`, error);
        throw error;
      }
      break;

    case JOB_SEND_DAILY_DIGEST:
      const digestData = job.data as SendDailyDigestJobData;

      if (!isEmailServerConfigured()) {
        console.log(
          "Skipping daily digest: no email server configured (EMAIL_SERVER_* env not fully set)"
        );
        break;
      }

      try {
        // Get global settings from AppConfig
        const globalSettings = await db.appConfig.findUnique({
          where: { key: "notificationSettings" },
        });
        const settingsValue = globalSettings?.value as {
          defaultMode?: string;
        } | null;
        const globalDefaultMode = settingsValue?.defaultMode || "IN_APP";

        // Get all users with IN_APP_EMAIL_DAILY preference or USE_GLOBAL where global is daily
        const users = await db.userPreferences.findMany({
          where: {
            OR: [
              { notificationMode: "IN_APP_EMAIL_DAILY" },
              {
                notificationMode: "USE_GLOBAL",
                ...(globalDefaultMode === "IN_APP_EMAIL_DAILY"
                  ? {}
                  : { id: "none" }), // Only include if global is daily
              },
            ],
          },
          include: {
            user: true,
          },
        });

        for (const userPref of users) {
          // Get unread notifications from the last 24 hours
          const yesterday = new Date();
          yesterday.setDate(yesterday.getDate() - 1);

          const notifications = await db.notification.findMany({
            where: {
              userId: userPref.userId,
              isRead: false,
              isDeleted: false,
              createdAt: { gte: yesterday },
              ...(userPref.user?.access === "NONE"
                ? { type: "SYSTEM_ANNOUNCEMENT" as const }
                : {}),
            },
            orderBy: { createdAt: "desc" },
          });

          if (notifications.length > 0) {
            await getEmailQueue()?.add("send-digest-email", {
              userId: userPref.userId,
              notifications: notifications.map((n: any) => ({
                id: n.id,
                title: n.title,
                message: n.message,
                createdAt: n.createdAt,
              })),
              tenantId: digestData.tenantId, // Pass tenantId for multi-tenant support
            });
          }
        }

        console.log(`Processed daily digest for ${users.length} users`);
      } catch (error) {
        console.error(`Failed to send daily digest:`, error);
        throw error;
      }
      break;

    case JOB_CHECK_RUN_READY: {
      const readyData = job.data as RunReadyCheckJobData;

      try {
        // The raw per-tenant client on purpose: the marker write is
        // bookkeeping and must not re-run the run's search sync or webhook
        // emitters, which a plugin-carrying client would.
        const outcome = await claimRunReadyTransition(
          db as never,
          readyData.runId
        );

        if (!outcome.notify) {
          console.log(
            `Run ${readyData.runId} readiness check: ${outcome.reason}`
          );
          break;
        }

        const targetUserIds = await resolveRunCompletionRecipients(
          outcome.notify.projectId
        );

        await NotificationService.createRunReadyToCompleteNotification({
          targetUserIds,
          testRunId: outcome.notify.runId,
          testRunName: outcome.notify.runName,
          projectId: outcome.notify.projectId,
          projectName: outcome.notify.projectName,
          caseCount: outcome.notify.caseCount,
          tenantId: readyData.tenantId,
        });

        console.log(
          `Run ${readyData.runId} is ready to complete; notified ${targetUserIds.length} user(s)`
        );
      } catch (error) {
        console.error(
          `Failed readiness check for run ${readyData.runId}:`,
          error
        );
        throw error;
      }
      break;
    }

    default:
      throw new Error(`Unknown job type: ${job.name}`);
  }
};

let worker: Worker | null = null;

// Function to start the worker
const startWorker = async () => {
  // Log multi-tenant mode status
  if (isMultiTenantMode()) {
    console.log("Notification worker starting in MULTI-TENANT mode");
  } else {
    console.log("Notification worker starting in SINGLE-TENANT mode");
  }

  if (valkeyConnection) {
    worker = new Worker(NOTIFICATION_QUEUE_NAME, withTenantContext(processor), {
      connection: valkeyConnection as any,
      prefix: BULLMQ_PREFIX,
      concurrency: parseInt(process.env.NOTIFICATION_CONCURRENCY || "5", 10),
    });

    worker.on("completed", (job) => {
      console.log(`Job ${job.id} completed successfully.`);
    });

    worker.on("failed", (job, err) => {
      console.error(`Job ${job?.id} failed:`, err);
    });

    worker.on("error", (err) => {
      console.error("Worker error:", err);
    });

    console.log(
      `Notification worker started for queue "${NOTIFICATION_QUEUE_NAME}".`
    );
  } else {
    console.warn(
      "Valkey connection not available. Notification worker not started."
    );
  }

  // Allow graceful shutdown
  const shutdown = async () => {
    console.log("Shutting down notification worker...");
    if (worker) {
      await worker.close();
    }
    // Disconnect all tenant Prisma clients in multi-tenant mode
    if (isMultiTenantMode()) {
      await disconnectAllTenantClients();
    }
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
};

// Run the worker only when this file is executed directly (not on require)
if (require.main === module) {
  console.log("Notification worker running...");
  startWorker().catch((err) => {
    console.error("Failed to start notification worker:", err);
    process.exit(1);
  });
}

export default worker;
export { processor };
