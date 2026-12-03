import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

vi.mock("~/server/auth", () => ({
  authOptions: {},
  getServerAuthSession: vi.fn(),
}));

vi.mock("~/lib/api-token-auth", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("~/lib/services/areaPermission", () => ({
  userHasAreaPermission: vi.fn(),
}));

vi.mock("~/lib/db", () => ({
  baseDb: {
    testRuns: {
      findFirst: vi.fn(),
    },
    attachments: {
      create: vi.fn(),
    },
  },
}));

const mockS3Send = vi.fn().mockResolvedValue({});
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class MockS3Client {
    send = mockS3Send;
  },
  PutObjectCommand: vi.fn(),
}));

import { authenticateRequest } from "~/lib/api-token-auth";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { getServerAuthSession } from "~/server/auth";
import { baseDb } from "~/lib/db";

describe("Test Run Attachments API Route", () => {
  const mockSession = {
    user: {
      id: "user-123",
      name: "Test User",
      email: "test@example.com",
    },
  };

  const mockTestRun = {
    id: 1,
    projectId: 10,
  };

  const mockAttachment = {
    id: 1,
    url: "/api/storage/uploads/attachments/testrun_1_12345_file.txt",
    name: "file.txt",
    mimeType: "text/plain",
    size: BigInt(100),
  };

  const createMockFile = (
    name: string,
    content: string = "test content"
  ): File => {
    const blob = new Blob([content], { type: "text/plain" });
    return new File([blob], name, { type: "text/plain" });
  };

  const createFormDataRequest = (formData: FormData): NextRequest => {
    return {
      formData: async () => formData,
      headers: new Headers(),
    } as unknown as NextRequest;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (getServerAuthSession as any).mockResolvedValue(mockSession);
    (authenticateRequest as any).mockResolvedValue({
      authenticated: true,
      user: { userId: "user-123", access: "USER" },
    });
    (userHasAreaPermission as any).mockResolvedValue(true);
    (baseDb.testRuns.findFirst as any).mockResolvedValue(mockTestRun);
    (baseDb.attachments.create as any).mockResolvedValue(mockAttachment);
    process.env.AWS_BUCKET_NAME = "test-bucket";
    process.env.AWS_REGION = "us-east-1";
    process.env.AWS_ACCESS_KEY_ID = "test-key";
    process.env.AWS_SECRET_ACCESS_KEY = "test-secret";
  });

  describe("Authentication", () => {
    it("passes the session to the shared session-or-token check", async () => {
      const request = createFormDataRequest(new FormData());
      await POST(request);
      expect(authenticateRequest).toHaveBeenCalledWith(request, mockSession);
    });

    it("returns 401 when neither a session nor a valid token is present", async () => {
      (authenticateRequest as any).mockResolvedValue({
        authenticated: false,
        error: "Unauthorized",
        status: 401,
      });

      const response = await POST(createFormDataRequest(new FormData()));
      const data = await response.json();

      expect(response.status).toBe(401);
      expect(data.error).toBe("Authentication required");
    });

    it("returns 403 for a read-only API token", async () => {
      (authenticateRequest as any).mockResolvedValue({
        authenticated: false,
        error: "Token is read-only; write operations are not permitted.",
        errorCode: "READ_ONLY_TOKEN",
        status: 403,
      });

      const formData = new FormData();
      formData.append("files", createMockFile("test.txt"));
      formData.append("testRunId", "1");
      const response = await POST(createFormDataRequest(formData));
      const data = await response.json();

      expect(response.status).toBe(403);
      expect(data.code).toBe("READ_ONLY_TOKEN");
      expect(baseDb.attachments.create).not.toHaveBeenCalled();
    });
  });

  describe("Permission", () => {
    const upload = () => {
      const formData = new FormData();
      formData.append("files", createMockFile("test.txt"));
      formData.append("testRunId", "1");
      return POST(createFormDataRequest(formData));
    };

    it("looks the run up outside the trash and in a live project", async () => {
      await upload();
      expect(baseDb.testRuns.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 1, isDeleted: false, project: { isDeleted: false } },
        })
      );
    });

    it("requires Add/Edit on Test Runs in the run's project", async () => {
      (userHasAreaPermission as any).mockResolvedValue(false);

      const response = await upload();

      expect(response.status).toBe(403);
      expect(userHasAreaPermission).toHaveBeenCalledWith(
        "user-123",
        10,
        "TestRuns",
        "canAddEdit"
      );
      expect(mockS3Send).not.toHaveBeenCalled();
      expect(baseDb.attachments.create).not.toHaveBeenCalled();
    });

    it("uploads for a user with Add/Edit on Test Runs", async () => {
      const response = await upload();
      expect(response.status).toBe(200);
      expect(baseDb.attachments.create).toHaveBeenCalledTimes(1);
    });
  });

  describe("Validation", () => {
    it("returns 400 when no files provided", async () => {
      const formData = new FormData();
      formData.append("testRunId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("No files provided");
    });

    it("returns 400 when testRunId is missing", async () => {
      const formData = new FormData();
      formData.append("files", createMockFile("test.txt"));

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("testRunId is required");
    });

    it("returns 400 when testRunId is invalid", async () => {
      const formData = new FormData();
      formData.append("files", createMockFile("test.txt"));
      formData.append("testRunId", "not-a-number");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid testRunId");
    });

    it("returns 400 when testRunId is zero or negative", async () => {
      const formData = new FormData();
      formData.append("files", createMockFile("test.txt"));
      formData.append("testRunId", "0");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(400);
      expect(data.error).toBe("Invalid testRunId");
    });
  });

  describe("Not Found", () => {
    it("returns 404 when test run does not exist", async () => {
      (baseDb.testRuns.findFirst as any).mockResolvedValue(null);

      const formData = new FormData();
      formData.append("files", createMockFile("test.txt"));
      formData.append("testRunId", "999");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(404);
      expect(data.error).toBe("Test run not found");
    });
  });

  describe("Successful Upload", () => {
    it("returns summary with success/failure counts", async () => {
      const formData = new FormData();
      formData.append("files", createMockFile("test.txt"));
      formData.append("testRunId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data).toHaveProperty("summary");
      expect(data).toHaveProperty("results");
      expect(data.summary).toHaveProperty("total");
      expect(data.summary).toHaveProperty("success");
      expect(data.summary).toHaveProperty("failed");
    });

    it("creates attachment record linked to test run", async () => {
      const formData = new FormData();
      formData.append("files", createMockFile("test.txt"));
      formData.append("testRunId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const _data = await response.json();

      expect(response.status).toBe(200);
      expect(baseDb.attachments.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            testRuns: { connect: { id: 1 } },
            createdBy: { connect: { id: "user-123" } },
          }),
        })
      );
    });

    it("returns success result with attachmentId and url", async () => {
      const formData = new FormData();
      formData.append("files", createMockFile("test.txt"));
      formData.append("testRunId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.results[0].success).toBe(true);
      expect(data.results[0].fileName).toBe("test.txt");
    });
  });

  describe("Storage Configuration", () => {
    it("returns 500 when AWS_BUCKET_NAME is not configured", async () => {
      delete process.env.AWS_BUCKET_NAME;

      const formData = new FormData();
      formData.append("files", createMockFile("test.txt"));
      formData.append("testRunId", "1");

      const request = createFormDataRequest(formData);
      const response = await POST(request);
      const data = await response.json();

      expect(response.status).toBe(500);
      expect(data.error).toBe("Storage bucket not configured");
    });
  });
});
