import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockSend,
  mockGetSignedUrl,
  mockGetServerAuthSession,
  mockAuthenticateRequest,
} = vi.hoisted(() => ({
  mockSend: vi.fn(),
  mockGetSignedUrl: vi.fn(),
  mockGetServerAuthSession: vi.fn(),
  mockAuthenticateRequest: vi.fn(),
}));

vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: vi.fn(function () {
    return { send: mockSend };
  }),
  PutObjectCommand: vi.fn(function (input: unknown) {
    return { input };
  }),
}));

vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: mockGetSignedUrl,
}));

vi.mock("~/server/auth", () => ({
  getServerAuthSession: mockGetServerAuthSession,
}));

vi.mock("~/lib/api-token-auth", () => ({
  authenticateRequest: mockAuthenticateRequest,
}));

import { handlePresignRequest, handleUploadRequest } from "./storageRoutes";

function presignRequest(query: string) {
  return new NextRequest(`http://localhost/api/get-url?${query}`);
}

function uploadRequest(fields: Record<string, string | File>) {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.append(name, value);
  }
  return {
    headers: new Headers(),
    formData: async () => formData,
  } as unknown as NextRequest;
}

function signedKey(): string {
  return mockGetSignedUrl.mock.calls[0][1].input.Key;
}

const png = () => new File(["x"], "me.png", { type: "image/png" });

describe("storage upload routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AWS_BUCKET_NAME = "test-bucket";
    process.env.AWS_REGION = "us-east-1";
    mockSend.mockResolvedValue({});
    mockGetSignedUrl.mockResolvedValue("https://storage.example/signed");
  });

  describe("handlePresignRequest", () => {
    it("answers 401 without a session", async () => {
      mockGetServerAuthSession.mockResolvedValue(null);

      const response = await handlePresignRequest(
        presignRequest("contentType=image/png"),
        "attachment"
      );

      expect(response.status).toBe(401);
      expect(mockGetSignedUrl).not.toHaveBeenCalled();
    });

    it("signs a key under the requested prefix for a user", async () => {
      mockGetServerAuthSession.mockResolvedValue({
        user: { id: "u1", access: "USER" },
      });

      const response = await handlePresignRequest(
        presignRequest("contentType=image/png&prependString=case7"),
        "attachment"
      );

      expect(response.status).toBe(200);
      expect(signedKey()).toMatch(
        /^uploads\/attachments\/case7_\d+_[0-9a-f]{32}$/
      );
    });

    it.each(["attachment", "docimage", "project-icon", "avatar"] as const)(
      "signs no %s for an account without an access level",
      async (uploadType) => {
        mockGetServerAuthSession.mockResolvedValue({
          user: { id: "none1", access: "NONE" },
        });

        const response = await handlePresignRequest(
          presignRequest("contentType=image/png"),
          uploadType
        );

        expect(response.status).toBe(403);
        expect(mockGetSignedUrl).not.toHaveBeenCalled();
      }
    );
  });

  describe("handleUploadRequest", () => {
    it("passes the refusal of the request check through", async () => {
      mockAuthenticateRequest.mockResolvedValue({
        authenticated: false,
        error: "Unauthorized",
        status: 401,
      });

      const response = await handleUploadRequest(
        uploadRequest({ file: png() }),
        "attachment"
      );

      expect(response.status).toBe(401);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it("stores a file under the requested prefix for a user", async () => {
      mockAuthenticateRequest.mockResolvedValue({
        authenticated: true,
        user: { userId: "u1", access: "USER" },
      });

      const response = await handleUploadRequest(
        uploadRequest({ file: png(), prependString: "case7" }),
        "attachment"
      );

      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.success.key).toMatch(
        /^uploads\/attachments\/case7_\d+_[0-9a-f]{32}_me\.png$/
      );
    });

    it.each(["attachment", "docimage", "project-icon", "avatar"] as const)(
      "stores no %s for an account without an access level",
      async (uploadType) => {
        mockAuthenticateRequest.mockResolvedValue({
          authenticated: true,
          user: { userId: "none1", access: "NONE" },
        });

        const response = await handleUploadRequest(
          uploadRequest({ file: png() }),
          uploadType
        );

        expect(response.status).toBe(403);
        expect(mockSend).not.toHaveBeenCalled();
      }
    );
  });
});
