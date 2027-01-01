import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Store original env values
const originalEnv = { ...process.env };

// How scheduled job ids and job data carry the tenant, on copies of the logic.

describe("Queue API Tenant Filtering", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.MULTI_TENANT_MODE;
    delete process.env.INSTANCE_TENANT_ID;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("Scheduled Job ID Generation", () => {
    // This simulates the job ID generation used in scheduler

    const generateScheduledJobId = (
      baseJobName: string,
      tenantId: string | undefined
    ): string => {
      return tenantId ? `${baseJobName}-${tenantId}` : baseJobName;
    };

    it("should return base job name without tenant ID", () => {
      expect(
        generateScheduledJobId("update-all-cases-forecast", undefined)
      ).toBe("update-all-cases-forecast");
    });

    it("should append tenant ID to job name", () => {
      expect(
        generateScheduledJobId("update-all-cases-forecast", "tenant-a")
      ).toBe("update-all-cases-forecast-tenant-a");
    });

    it("should generate unique IDs per tenant", () => {
      const jobName = "send-daily-digest";

      const idA = generateScheduledJobId(jobName, "alpha");
      const idB = generateScheduledJobId(jobName, "beta");

      expect(idA).toBe("send-daily-digest-alpha");
      expect(idB).toBe("send-daily-digest-beta");
      expect(idA).not.toBe(idB);
    });
  });

  describe("Job Data with Tenant ID", () => {
    // This simulates how job data should be constructed with tenant ID

    interface JobData {
      userId: string;
      action: string;
      tenantId?: string;
    }

    const createJobData = (
      baseData: { userId: string; action: string },
      getCurrentTenantId: () => string | undefined
    ): JobData => {
      return {
        ...baseData,
        tenantId: getCurrentTenantId(),
      };
    };

    it("should include undefined tenantId in single-tenant mode", () => {
      const getCurrentTenantId = () => undefined;

      const jobData = createJobData(
        { userId: "user-1", action: "sync" },
        getCurrentTenantId
      );

      expect(jobData).toEqual({
        userId: "user-1",
        action: "sync",
        tenantId: undefined,
      });
    });

    it("should include tenant ID in multi-tenant mode", () => {
      const getCurrentTenantId = () => "tenant-x";

      const jobData = createJobData(
        { userId: "user-1", action: "sync" },
        getCurrentTenantId
      );

      expect(jobData).toEqual({
        userId: "user-1",
        action: "sync",
        tenantId: "tenant-x",
      });
    });
  });
});
