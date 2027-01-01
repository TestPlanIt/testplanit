import { Readable } from "stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockS3Send = vi.fn();
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class MockS3Client {
    send = mockS3Send;
  },
  GetObjectCommand: vi.fn(),
  DeleteObjectCommand: vi.fn(),
}));

import { DeleteObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import {
  discardFormUploads,
  extractEditorMediaSrcs,
  filenameForEditorMediaSrc,
  resolveEditorMediaAttachments,
  resolveFormAttachments,
} from "./editorMediaAttachments";

describe("editorMediaAttachments", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("AWS_BUCKET_NAME", "test-bucket");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("extractEditorMediaSrcs", () => {
    it("collects image and video srcs anywhere in the doc, deduplicated, in order", () => {
      const doc = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "before " },
              { type: "image", attrs: { src: "/api/storage/uploads/a.png" } },
            ],
          },
          { type: "video", attrs: { src: "/api/storage/uploads/b.mp4" } },
          {
            type: "blockquote",
            content: [
              { type: "image", attrs: { src: "/api/storage/uploads/a.png" } },
            ],
          },
        ],
      };

      expect(extractEditorMediaSrcs(doc)).toEqual([
        "/api/storage/uploads/a.png",
        "/api/storage/uploads/b.mp4",
      ]);
    });

    it("returns an empty list for non-doc input and nodes without a src", () => {
      expect(extractEditorMediaSrcs(null)).toEqual([]);
      expect(extractEditorMediaSrcs("plain text")).toEqual([]);
      expect(
        extractEditorMediaSrcs({
          type: "doc",
          content: [{ type: "image", attrs: {} }],
        })
      ).toEqual([]);
    });
  });

  describe("filenameForEditorMediaSrc", () => {
    it("strips the presigned-upload timestamp suffix", () => {
      expect(
        filenameForEditorMediaSrc(
          "https://minio.example.com/test-bucket/uploads/documentation-images/5/screenshot.png_1753651200000",
          0
        )
      ).toBe("screenshot.png");
    });

    it("recovers the original name from proxy-upload keys", () => {
      expect(
        filenameForEditorMediaSrc(
          "/api/storage/uploads/document-images/5/screenshot.png_1753651200000_screenshot.png",
          0
        )
      ).toBe("screenshot.png");
    });

    it("strips the random part newer keys carry after the timestamp", () => {
      const random = "d6e00cf82a014b3fbdf9b02ef21aa45a";
      expect(
        filenameForEditorMediaSrc(
          `https://minio.example.com/test-bucket/uploads/document-images/5/screenshot.png_1753651200000_${random}`,
          0
        )
      ).toBe("screenshot.png");
      expect(
        filenameForEditorMediaSrc(
          `/api/storage/uploads/document-images/5/screenshot.png_1753651200000_${random}_screenshot.png`,
          0
        )
      ).toBe("screenshot.png");
      expect(
        filenameForEditorMediaSrc(
          `/api/storage/uploads/document-images/7_1753651200000_${random}_shot_1.png`,
          0
        )
      ).toBe("shot_1.png");
    });

    it("decodes URL-encoded names and passes plain names through", () => {
      expect(
        filenameForEditorMediaSrc(
          "https://minio.example.com/test-bucket/uploads/my%20shot.png_1753651200000",
          0
        )
      ).toBe("my shot.png");
      expect(filenameForEditorMediaSrc("/api/storage/uploads/img.png", 0)).toBe(
        "img.png"
      );
    });

    it("synthesizes a name for base64 data URIs from the mime subtype", () => {
      expect(
        filenameForEditorMediaSrc("data:image/png;base64,iVBORw0KGgo=", 2)
      ).toBe("embedded-media-3.png");
    });
  });

  describe("resolveEditorMediaAttachments", () => {
    const s3Response = (bytes: string, contentType?: string) => ({
      Body: Readable.from([Buffer.from(bytes)]),
      ContentType: contentType,
    });

    const docWith = (...srcs: string[]) => ({
      type: "doc",
      content: srcs.map((src) => ({ type: "image", attrs: { src } })),
    });

    it("reads proxy-served srcs from storage by object key", async () => {
      mockS3Send.mockResolvedValueOnce(s3Response("png-bytes", "image/png"));

      const result = await resolveEditorMediaAttachments(
        docWith(
          "/api/storage/uploads/document-images/5/shot.png_1753651200000_shot.png"
        )
      );

      expect(GetObjectCommand).toHaveBeenCalledWith({
        Bucket: "test-bucket",
        Key: "uploads/document-images/5/shot.png_1753651200000_shot.png",
      });
      expect(result).toEqual([
        {
          filename: "shot.png",
          buffer: Buffer.from("png-bytes"),
          mimeType: "image/png",
          src: "/api/storage/uploads/document-images/5/shot.png_1753651200000_shot.png",
        },
      ]);
    });

    it("maps path-style presigned URLs on the configured endpoint to keys", async () => {
      vi.stubEnv("AWS_PUBLIC_ENDPOINT_URL", "https://minio.example.com");
      mockS3Send.mockResolvedValueOnce(s3Response("bytes"));

      await resolveEditorMediaAttachments(
        docWith(
          "https://minio.example.com/test-bucket/uploads/documentation-images/5/shot.png_1753651200000"
        )
      );

      expect(GetObjectCommand).toHaveBeenCalledWith({
        Bucket: "test-bucket",
        Key: "uploads/documentation-images/5/shot.png_1753651200000",
      });
    });

    it("maps virtual-hosted AWS URLs to keys", async () => {
      mockS3Send.mockResolvedValueOnce(s3Response("bytes"));

      await resolveEditorMediaAttachments(
        docWith(
          "https://test-bucket.s3.us-east-1.amazonaws.com/uploads/documentation-images/5/shot.png_1753651200000"
        )
      );

      expect(GetObjectCommand).toHaveBeenCalledWith({
        Bucket: "test-bucket",
        Key: "uploads/documentation-images/5/shot.png_1753651200000",
      });
    });

    it("never fetches srcs that point outside this instance's storage", async () => {
      const result = await resolveEditorMediaAttachments(
        docWith("https://evil.example.com/uploads/anything.png")
      );

      expect(mockS3Send).not.toHaveBeenCalled();
      expect(result).toEqual([]);
    });

    it("decodes base64 data URIs without touching storage", async () => {
      const result = await resolveEditorMediaAttachments(
        docWith(
          `data:image/png;base64,${Buffer.from("inline").toString("base64")}`
        )
      );

      expect(mockS3Send).not.toHaveBeenCalled();
      expect(result).toEqual([
        {
          filename: "embedded-media-1.png",
          buffer: Buffer.from("inline"),
          mimeType: "image/png",
          src: `data:image/png;base64,${Buffer.from("inline").toString("base64")}`,
        },
      ]);
    });

    it("skips files that fail to load and keeps the rest", async () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      mockS3Send
        .mockRejectedValueOnce(new Error("NoSuchKey"))
        .mockResolvedValueOnce(s3Response("ok-bytes", "image/jpeg"));

      const result = await resolveEditorMediaAttachments(
        docWith(
          "/api/storage/uploads/missing.png",
          "/api/storage/uploads/ok.jpg"
        )
      );

      expect(result).toEqual([
        {
          filename: "ok.jpg",
          buffer: Buffer.from("ok-bytes"),
          mimeType: "image/jpeg",
          src: "/api/storage/uploads/ok.jpg",
        },
      ]);
      expect(consoleError).toHaveBeenCalled();
      consoleError.mockRestore();
    });

    it("returns an empty list for plain-string descriptions", async () => {
      expect(await resolveEditorMediaAttachments("just text")).toEqual([]);
      expect(await resolveEditorMediaAttachments(undefined)).toEqual([]);
    });

    it("reads only the keys canReadKey allows", async () => {
      mockS3Send.mockResolvedValueOnce(s3Response("mine", "image/png"));
      const canReadKey = vi.fn(async (key: string) =>
        key.startsWith("uploads/document-images/")
      );

      const result = await resolveEditorMediaAttachments(
        docWith(
          "/api/storage/uploads/attachments/other-project.pdf",
          "/api/storage/uploads/document-images/5shotpng_1753651200000",
          `data:image/png;base64,${Buffer.from("inline").toString("base64")}`
        ),
        { canReadKey }
      );

      expect(canReadKey).toHaveBeenCalledWith(
        "uploads/attachments/other-project.pdf"
      );
      expect(canReadKey).toHaveBeenCalledTimes(2);
      expect(GetObjectCommand).toHaveBeenCalledTimes(1);
      expect(GetObjectCommand).toHaveBeenCalledWith({
        Bucket: "test-bucket",
        Key: "uploads/document-images/5shotpng_1753651200000",
      });
      expect(result.map((a) => a.src)).toEqual([
        "/api/storage/uploads/document-images/5shotpng_1753651200000",
        `data:image/png;base64,${Buffer.from("inline").toString("base64")}`,
      ]);
    });
  });

  describe("resolveFormAttachments", () => {
    const ownPrefix = "uploads/attachments/issue-form7user-1_";
    const s3Response = (bytes: string, contentType?: string) => ({
      Body: Readable.from([Buffer.from(bytes)]),
      ContentType: contentType,
    });

    it("reads the caller's uploads and keeps the names the files had", async () => {
      mockS3Send.mockResolvedValueOnce(s3Response("log-bytes", "text/plain"));

      const result = await resolveFormAttachments(
        [
          {
            url: "/api/storage/uploads/attachments/issue-form7user-1_1753651200000_run.log",
            name: "run output.log",
          },
        ],
        ownPrefix
      );

      expect(GetObjectCommand).toHaveBeenCalledWith({
        Bucket: "test-bucket",
        Key: "uploads/attachments/issue-form7user-1_1753651200000_run.log",
      });
      expect(result).toEqual({
        attachments: [
          {
            filename: "run output.log",
            buffer: Buffer.from("log-bytes"),
            mimeType: "text/plain",
            src: "/api/storage/uploads/attachments/issue-form7user-1_1753651200000_run.log",
          },
        ],
        unreadable: [],
      });
    });

    it("reads uploads addressed on the storage endpoint or the bucket's AWS host", async () => {
      vi.stubEnv("AWS_PUBLIC_ENDPOINT_URL", "https://files.example.com");
      mockS3Send
        .mockResolvedValueOnce(s3Response("one"))
        .mockResolvedValueOnce(s3Response("two"));

      const result = await resolveFormAttachments(
        [
          {
            url: "https://files.example.com/test-bucket/uploads/attachments/issue-form7user-1_1753651200000_0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c",
            name: "one.png",
          },
          {
            url: "https://test-bucket.s3.us-east-1.amazonaws.com/uploads/attachments/issue-form7user-1_1753651200001_1f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c",
            name: "two.png",
          },
        ],
        ownPrefix
      );

      expect(result.unreadable).toEqual([]);
      expect(GetObjectCommand).toHaveBeenNthCalledWith(1, {
        Bucket: "test-bucket",
        Key: "uploads/attachments/issue-form7user-1_1753651200000_0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c",
      });
      expect(GetObjectCommand).toHaveBeenNthCalledWith(2, {
        Bucket: "test-bucket",
        Key: "uploads/attachments/issue-form7user-1_1753651200001_1f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c",
      });
    });

    it("refuses an encoded climb out of the folder on an absolute address", async () => {
      vi.stubEnv("AWS_PUBLIC_ENDPOINT_URL", "https://files.example.com");

      const result = await resolveFormAttachments(
        [
          {
            url: "https://files.example.com/test-bucket/uploads/attachments/issue-form7user-1_x%2F..%2F..%2Favatars%2Fsomeone.png",
            name: "climbs.png",
          },
        ],
        ownPrefix
      );

      expect(mockS3Send).not.toHaveBeenCalled();
      expect(result.unreadable).toEqual(["climbs.png"]);
    });

    it("refuses files outside the caller's own uploads without reading them", async () => {
      const result = await resolveFormAttachments(
        [
          {
            url: "/api/storage/uploads/attachments/issue-form7user-2_1753651200000_secret.pdf",
            name: "secret.pdf",
          },
          {
            url: "/api/storage/uploads/document-images/issue-form7user-1_1753651200000",
            name: "other-folder.png",
          },
          { url: "https://evil.example.com/file.txt", name: "remote.txt" },
          {
            url: "/api/storage/uploads/attachments/issue-form7user-1_x/../../avatars/someone.png",
            name: "climbs.png",
          },
          {
            url: "/api/storage/uploads/attachments/issue-form7user-1_x/%2e%2e/%2e%2e/avatars/someone.png",
            name: "climbs-encoded.png",
          },
        ],
        ownPrefix
      );

      expect(mockS3Send).not.toHaveBeenCalled();
      expect(result).toEqual({
        attachments: [],
        unreadable: [
          "secret.pdf",
          "other-folder.png",
          "remote.txt",
          "climbs.png",
          "climbs-encoded.png",
        ],
      });
    });

    it("reports a file that fails to load and keeps the rest", async () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      mockS3Send
        .mockRejectedValueOnce(new Error("NoSuchKey"))
        .mockResolvedValueOnce(s3Response("ok"));

      const result = await resolveFormAttachments(
        [
          {
            url: "/api/storage/uploads/attachments/issue-form7user-1_1_gone.txt",
            name: "gone.txt",
          },
          {
            url: "/api/storage/uploads/attachments/issue-form7user-1_2_ok.txt",
            name: "ok.txt",
          },
        ],
        ownPrefix
      );

      expect(result.unreadable).toEqual(["gone.txt"]);
      expect(result.attachments.map((file) => file.filename)).toEqual([
        "ok.txt",
      ]);
      consoleError.mockRestore();
    });

    it("reduces a name with a path to its last segment", async () => {
      mockS3Send.mockResolvedValueOnce(s3Response("x"));

      const result = await resolveFormAttachments(
        [
          {
            url: "/api/storage/uploads/attachments/issue-form7user-1_3_a.txt",
            name: "../../etc/passwd",
          },
        ],
        ownPrefix
      );

      expect(result.attachments[0].filename).toBe("passwd");
    });
  });

  describe("discardFormUploads", () => {
    const ownPrefix = "uploads/attachments/issue-form7user-1_";

    it("removes each of the caller's files and carries on past one that fails", async () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      mockS3Send
        .mockRejectedValueOnce(new Error("AccessDenied"))
        .mockResolvedValueOnce({});

      await discardFormUploads(
        [
          {
            url: "/api/storage/uploads/attachments/issue-form7user-1_1_a.txt",
            name: "a.txt",
          },
          {
            url: "/api/storage/uploads/attachments/issue-form7user-1_2_b.txt",
            name: "b.txt",
          },
        ],
        ownPrefix
      );

      expect(DeleteObjectCommand).toHaveBeenCalledTimes(2);
      expect(DeleteObjectCommand).toHaveBeenLastCalledWith({
        Bucket: "test-bucket",
        Key: "uploads/attachments/issue-form7user-1_2_b.txt",
      });
      consoleError.mockRestore();
    });

    it("removes uploads addressed on the storage endpoint, and no encoded climb", async () => {
      vi.stubEnv("AWS_PUBLIC_ENDPOINT_URL", "https://files.example.com");
      mockS3Send.mockResolvedValue({});

      await discardFormUploads(
        [
          {
            url: "https://files.example.com/test-bucket/uploads/attachments/issue-form7user-1_1753651200000_0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c",
            name: "one.png",
          },
          {
            url: "https://files.example.com/test-bucket/uploads/attachments/issue-form7user-1_x%2F..%2F..%2Favatars%2Fsomeone.png",
            name: "climbs.png",
          },
        ],
        ownPrefix
      );

      expect(DeleteObjectCommand).toHaveBeenCalledTimes(1);
      expect(DeleteObjectCommand).toHaveBeenCalledWith({
        Bucket: "test-bucket",
        Key: "uploads/attachments/issue-form7user-1_1753651200000_0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c",
      });
    });

    it("never removes a file outside the caller's own uploads", async () => {
      await discardFormUploads(
        [
          {
            url: "/api/storage/uploads/attachments/issue-form7user-2_1_theirs.txt",
            name: "theirs.txt",
          },
          {
            url: "/api/storage/uploads/attachments/7user-1_1_result.png",
            name: "result.png",
          },
          { url: "https://evil.example.com/file.txt", name: "remote.txt" },
          {
            url: "/api/storage/uploads/attachments/issue-form7user-1_x/../../avatars/someone.png",
            name: "climbs.png",
          },
          {
            url: "/api/storage/uploads/attachments/issue-form7user-1_x/%2e%2e/%2e%2e/avatars/someone.png",
            name: "climbs-encoded.png",
          },
        ],
        ownPrefix
      );

      expect(DeleteObjectCommand).not.toHaveBeenCalled();
      expect(mockS3Send).not.toHaveBeenCalled();
    });

    it("does nothing without files", async () => {
      await discardFormUploads([], ownPrefix);
      expect(mockS3Send).not.toHaveBeenCalled();
    });
  });
});
