import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const indices = vi.hoisted(() => ({ exists: vi.fn(), create: vi.fn() }));

vi.mock("@elastic/elasticsearch", () => ({
  Client: class {
    indices = indices;
  },
}));
vi.mock("../env.js", () => ({
  env: { ELASTICSEARCH_NODE: "http://search.example:9200" },
}));
vi.mock("../lib/rawDb", () => ({ rawDb: {} }));

import { createRepositoryCaseIndex } from "./elasticsearchService";

describe("createRepositoryCaseIndex replica count", () => {
  const appConfig = { findUnique: vi.fn() };
  const db = { appConfig } as any;
  const createdWith = () =>
    indices.create.mock.calls[0][0].settings.number_of_replicas;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MULTI_TENANT_MODE", "");
    vi.stubEnv("INSTANCE_TENANT_ID", "");
    vi.stubEnv("ELASTICSEARCH_REPLICAS", "");
    indices.exists.mockResolvedValue(false);
    indices.create.mockResolvedValue({});
    appConfig.findUnique.mockResolvedValue({
      key: "elasticsearch_replicas",
      value: 2,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is the instance's saved setting on a cluster of its own", async () => {
    vi.stubEnv("ELASTICSEARCH_REPLICAS", "5");

    expect(await createRepositoryCaseIndex(db)).toBe(true);

    expect(createdWith()).toBe(2);
  });

  it.each([
    ["INSTANCE_TENANT_ID", "tenant-a"],
    ["MULTI_TENANT_MODE", "true"],
  ])(
    "is the operator's number where tenants share the cluster, not the tenant's saved one (%s)",
    async (variable, value) => {
      vi.stubEnv(variable, value);
      vi.stubEnv("ELASTICSEARCH_REPLICAS", "1");

      expect(await createRepositoryCaseIndex(db, "tenant-a")).toBe(true);

      expect(createdWith()).toBe(1);
      expect(appConfig.findUnique).not.toHaveBeenCalled();
    }
  );
});
