import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  process.env.AWS_BUCKET_NAME = "bucket";
  return {
    getServerSession: vi.fn(),
    getCurrentTenantId: vi.fn(),
    getSignedUrl: vi.fn(),
  };
});

vi.mock("next-auth/next", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("~/server/auth", () => ({ authOptions: {} }));
vi.mock("~/lib/s3Client", () => ({ getPresignClient: () => ({}) }));
vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: mocks.getSignedUrl,
}));
vi.mock("~/lib/multiTenantDb", () => ({
  getCurrentTenantId: mocks.getCurrentTenantId,
}));
vi.mock("~/lib/db/requestRouting", () => ({
  withRequestRouting: (handler: unknown) => handler,
}));

import { isTestmoUploadKey } from "~/services/imports/testmo/uploadFolder";
import { POST } from "./route";

const post = () =>
  new NextRequest("http://localhost/api/imports/testmo/upload-url", {
    method: "POST",
    body: JSON.stringify({ fileName: "my export.json" }),
  });

describe("POST /api/imports/testmo/upload-url", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerSession.mockResolvedValue({
      user: { id: "admin", access: "ADMIN" },
    });
    mocks.getSignedUrl.mockResolvedValue("https://storage.example/put");
    mocks.getCurrentTenantId.mockReturnValue(undefined);
  });

  it("stores the export in the shared folder on an instance that names no tenant", async () => {
    const { key } = await (await POST(post())).json();

    expect(key).toMatch(
      /^uploads\/imports\/testmo\/[0-9a-f-]{36}-my_export\.json$/
    );
  });

  it("stores the export in the tenant's own folder", async () => {
    mocks.getCurrentTenantId.mockReturnValue("tenant-a");

    const { key } = await (await POST(post())).json();

    expect(key).toMatch(
      /^uploads\/imports\/testmo\/tenant-a\/[0-9a-f-]{36}-my_export\.json$/
    );
  });

  it("hands out a key the job route accepts for a tenant id that is rewritten in the folder name", async () => {
    mocks.getCurrentTenantId.mockReturnValue("acme.io");

    const { key } = await (await POST(post())).json();

    expect(key).toMatch(/^uploads\/imports\/testmo\/acme_io\//);
    expect(isTestmoUploadKey(key, "acme.io")).toBe(true);
  });
});
