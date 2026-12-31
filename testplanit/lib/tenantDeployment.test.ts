import { afterEach, describe, expect, it, vi } from "vitest";

import { isTenantDeployment } from "./tenantDeployment";

describe("isTenantDeployment", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is false for an install that names no tenant and runs its own worker", () => {
    vi.stubEnv("MULTI_TENANT_MODE", "");
    vi.stubEnv("INSTANCE_TENANT_ID", "");

    expect(isTenantDeployment()).toBe(false);
  });

  it("is true for the shared worker", () => {
    vi.stubEnv("MULTI_TENANT_MODE", "true");
    vi.stubEnv("INSTANCE_TENANT_ID", "");

    expect(isTenantDeployment()).toBe(true);
  });

  it("is true for a web instance that only names its tenant", () => {
    vi.stubEnv("MULTI_TENANT_MODE", "");
    vi.stubEnv("INSTANCE_TENANT_ID", "tenant-a");

    expect(isTenantDeployment()).toBe(true);
  });

  it("does not read another value of the mode switch as on", () => {
    vi.stubEnv("MULTI_TENANT_MODE", "false");
    vi.stubEnv("INSTANCE_TENANT_ID", "");

    expect(isTenantDeployment()).toBe(false);
  });
});
