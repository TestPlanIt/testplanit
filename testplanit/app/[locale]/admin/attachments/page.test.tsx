import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./AttachmentsAdmin", () => ({ AttachmentsAdmin: () => null }));

import AdminAttachmentsPage from "./page";

describe("Admin > Attachments page", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("offers the Storage view on an instance with its own storage", () => {
    vi.stubEnv("MULTI_TENANT_MODE", "");
    vi.stubEnv("INSTANCE_TENANT_ID", "");

    expect(AdminAttachmentsPage().props.storageAvailable).toBe(true);
  });

  it.each([
    ["INSTANCE_TENANT_ID", "tenant-a"],
    ["MULTI_TENANT_MODE", "true"],
  ])(
    "leaves it out where tenants share the storage (%s)",
    (variable, value) => {
      vi.stubEnv("MULTI_TENANT_MODE", "");
      vi.stubEnv("INSTANCE_TENANT_ID", "");
      vi.stubEnv(variable, value);

      expect(AdminAttachmentsPage().props.storageAvailable).toBe(false);
    }
  );
});
