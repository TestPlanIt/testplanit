import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sharedClusterReplicaCount } from "./searchReplicaCount";

describe("sharedClusterReplicaCount", () => {
  beforeEach(() => {
    vi.stubEnv("MULTI_TENANT_MODE", "");
    vi.stubEnv("INSTANCE_TENANT_ID", "");
    vi.stubEnv("ELASTICSEARCH_REPLICAS", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("leaves the count to an instance with a cluster of its own, whatever the variable says", () => {
    vi.stubEnv("ELASTICSEARCH_REPLICAS", "2");

    expect(sharedClusterReplicaCount()).toBeNull();
  });

  it.each([
    ["INSTANCE_TENANT_ID", "tenant-a"],
    ["MULTI_TENANT_MODE", "true"],
  ])(
    "is 0 where tenants share the cluster and the operator set nothing (%s)",
    (variable, value) => {
      vi.stubEnv(variable, value);

      expect(sharedClusterReplicaCount()).toBe(0);
    }
  );

  it.each([
    ["0", 0],
    ["1", 1],
    [" 2 ", 2],
    ["10", 10],
  ])("is the operator's number %j there", (configured, expected) => {
    vi.stubEnv("INSTANCE_TENANT_ID", "tenant-a");
    vi.stubEnv("ELASTICSEARCH_REPLICAS", configured);

    expect(sharedClusterReplicaCount()).toBe(expected);
  });

  it.each(["11", "-1", "1.5", "two", "1e1"])(
    "falls back to 0 for the value %j and says so",
    (configured) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.stubEnv("MULTI_TENANT_MODE", "true");
      vi.stubEnv("ELASTICSEARCH_REPLICAS", configured);

      expect(sharedClusterReplicaCount()).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
    }
  );

  it("says so once for a value, and again when the value changes", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("MULTI_TENANT_MODE", "true");

    vi.stubEnv("ELASTICSEARCH_REPLICAS", "many");
    expect(sharedClusterReplicaCount()).toBe(0);
    expect(sharedClusterReplicaCount()).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);

    vi.stubEnv("ELASTICSEARCH_REPLICAS", "lots");
    expect(sharedClusterReplicaCount()).toBe(0);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
