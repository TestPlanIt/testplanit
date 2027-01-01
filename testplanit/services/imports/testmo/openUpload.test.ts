import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import { openTestmoUpload } from "./openUpload";

const storage = () => {
  const send = vi.fn(async (_command: unknown) => ({ Body: "export" }));
  return { send, client: { send } as unknown as S3Client };
};

describe("openTestmoUpload", () => {
  it("reads an export of the instance's own folder from the job's bucket", async () => {
    const { send, client } = storage();

    const opened = await openTestmoUpload(client, {
      bucket: "bucket",
      key: "uploads/imports/testmo/tenant-a/0b6f-export.json",
      tenantId: "tenant-a",
    });

    expect(opened).toEqual({ Body: "export" });
    expect(send).toHaveBeenCalledTimes(1);
    const [command] = send.mock.calls[0] as [GetObjectCommand];
    expect(command).toBeInstanceOf(GetObjectCommand);
    expect(command.input).toEqual({
      Bucket: "bucket",
      Key: "uploads/imports/testmo/tenant-a/0b6f-export.json",
    });
  });

  it.each([
    [
      "another tenant's export",
      "uploads/imports/testmo/tenant-b/0b6f-export.json",
    ],
    [
      "an export of the shared folder",
      "uploads/imports/testmo/0b6f-export.json",
    ],
    ["an attachment", "uploads/attachments/1700_ab12_shot.png"],
    ["a path out of the folder", "uploads/imports/testmo/tenant-a/../x.json"],
  ])("refuses %s without asking storage", async (_what, key) => {
    const { send, client } = storage();

    await expect(
      openTestmoUpload(client, { bucket: "bucket", key, tenantId: "tenant-a" })
    ).rejects.toThrow("Storage key is not a Testmo import upload");

    expect(send).not.toHaveBeenCalled();
  });

  it("reads an export of the shared folder on an instance that names no tenant", async () => {
    const { send, client } = storage();

    await openTestmoUpload(client, {
      bucket: "bucket",
      key: "uploads/imports/testmo/0b6f-export.json",
    });

    expect(send).toHaveBeenCalledTimes(1);
  });
});
