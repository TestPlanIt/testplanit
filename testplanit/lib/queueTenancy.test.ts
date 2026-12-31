import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({
  isMultiTenantMode: vi.fn(),
  getCurrentTenantId: vi.fn(),
}));
vi.mock("@/lib/multiTenantDb", () => env);

import { jobBelongsToCurrentTenant, queuesAreShared } from "./queueTenancy";

const instance = (multiTenant: boolean, tenantId?: string) => {
  env.isMultiTenantMode.mockReturnValue(multiTenant);
  env.getCurrentTenantId.mockReturnValue(tenantId);
};

describe("queue tenancy", () => {
  beforeEach(() => vi.clearAllMocks());

  it("an instance with queues of its own sees and acts on every job", () => {
    instance(false);

    expect(queuesAreShared()).toBe(false);
    expect(jobBelongsToCurrentTenant({ data: { tenantId: "tenant-b" } })).toBe(
      true
    );
    expect(jobBelongsToCurrentTenant({ data: {} })).toBe(true);
  });

  it.each([
    ["a web instance that names its tenant", false],
    ["an instance in multi-tenant mode", true],
  ])("%s keeps to that tenant's jobs", (_name, multiTenant) => {
    instance(multiTenant, "tenant-a");

    expect(queuesAreShared()).toBe(true);
    expect(jobBelongsToCurrentTenant({ data: { tenantId: "tenant-a" } })).toBe(
      true
    );
    for (const job of [
      { data: { tenantId: "tenant-b" } },
      { data: { tenantId: "TENANT-A" } },
      { data: {} },
      { data: null },
      {},
      null,
      undefined,
    ]) {
      expect(jobBelongsToCurrentTenant(job)).toBe(false);
    }
  });

  it("refuses to guess in multi-tenant mode without a tenant id", () => {
    instance(true);

    expect(queuesAreShared()).toBe(true);
    expect(() =>
      jobBelongsToCurrentTenant({ data: { tenantId: "tenant-a" } })
    ).toThrow("INSTANCE_TENANT_ID not configured");
  });
});
