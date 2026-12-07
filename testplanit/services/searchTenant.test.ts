import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  defaultDb: { name: "process-wide client" },
  getTenantDbClient: vi.fn(),
}));

vi.mock("../lib/rawDb", () => ({ rawDb: mocks.defaultDb }));
vi.mock("../lib/multiTenantDb", () => ({
  getTenantDbClient: mocks.getTenantDbClient,
}));
vi.mock("../lib/tenantSecrets", () => ({
  getTenantEncryptionKey: vi.fn(async () => "key"),
}));

import { runWithTenantContext } from "../lib/tenantContext";
import { SearchableEntityType } from "../types/search";
import { getRepositoryCaseIndexName } from "./elasticsearchService";
import { resolveSearchDb, resolveSearchTenantId } from "./searchTenant";
import {
  BASE_INDEX_NAMES,
  getEntityIndexName,
  getIndicesForEntityTypes,
} from "./unifiedElasticsearchService";

const ENTITY_TYPES = Object.values(SearchableEntityType);

beforeEach(() => {
  delete process.env.INSTANCE_TENANT_ID;
  delete process.env.MULTI_TENANT_MODE;
  mocks.getTenantDbClient.mockReset();
});

afterEach(() => {
  delete process.env.INSTANCE_TENANT_ID;
  delete process.env.MULTI_TENANT_MODE;
});

describe("index names", () => {
  it("uses an explicit tenant id", () => {
    process.env.INSTANCE_TENANT_ID = "other";

    expect(getRepositoryCaseIndexName("acme")).toBe(
      "testplanit-acme-repository-cases"
    );
    for (const type of ENTITY_TYPES) {
      expect(getEntityIndexName(type, "acme")).toBe(
        `testplanit-acme-${BASE_INDEX_NAMES[type]}`
      );
    }
  });

  it("falls back to the tenant the instance is pinned to", () => {
    process.env.INSTANCE_TENANT_ID = "acme";

    expect(getRepositoryCaseIndexName()).toBe(
      "testplanit-acme-repository-cases"
    );
    for (const type of ENTITY_TYPES) {
      expect(getEntityIndexName(type)).toBe(
        `testplanit-acme-${BASE_INDEX_NAMES[type]}`
      );
    }
    expect(getIndicesForEntityTypes()).toEqual(
      ENTITY_TYPES.map((type) => `testplanit-acme-${BASE_INDEX_NAMES[type]}`)
    );
  });

  it("uses the tenant of the job a shared worker is running", async () => {
    process.env.MULTI_TENANT_MODE = "true";

    const names = await runWithTenantContext("acme", async () => [
      getRepositoryCaseIndexName(),
      getEntityIndexName(SearchableEntityType.TEST_RUN),
    ]);

    expect(names).toEqual([
      "testplanit-acme-repository-cases",
      "testplanit-acme-test-runs",
    ]);
  });

  it("keeps the job's tenant after the processor has returned", async () => {
    process.env.MULTI_TENANT_MODE = "true";

    let later: Promise<string> | undefined;
    await runWithTenantContext("acme", async () => {
      later = new Promise((resolve) => setTimeout(resolve, 5)).then(() =>
        getEntityIndexName(SearchableEntityType.ISSUE)
      );
    });

    await expect(later).resolves.toBe("testplanit-acme-issues");
  });

  it("refuses in multi-tenant mode when no tenant can be resolved", () => {
    process.env.MULTI_TENANT_MODE = "true";

    expect(() => getRepositoryCaseIndexName()).toThrow(/without a tenant id/);
    for (const type of ENTITY_TYPES) {
      expect(() => getEntityIndexName(type)).toThrow(/without a tenant id/);
    }
    expect(() => getIndicesForEntityTypes()).toThrow(/without a tenant id/);
  });

  it("returns the unprefixed names in single-tenant mode", () => {
    expect(getRepositoryCaseIndexName()).toBe("testplanit-repository-cases");
    for (const type of ENTITY_TYPES) {
      expect(getEntityIndexName(type)).toBe(
        `testplanit-${BASE_INDEX_NAMES[type]}`
      );
    }
  });
});

describe("resolveSearchTenantId", () => {
  it("prefers the explicit id, then the job, then the instance", async () => {
    process.env.INSTANCE_TENANT_ID = "instance";

    expect(resolveSearchTenantId()).toBe("instance");
    await runWithTenantContext("job", async () => {
      expect(resolveSearchTenantId()).toBe("job");
      expect(resolveSearchTenantId("explicit")).toBe("explicit");
    });
  });
});

describe("resolveSearchDb", () => {
  it("returns the client the caller passed", async () => {
    process.env.MULTI_TENANT_MODE = "true";
    const passed = { name: "passed" } as any;

    await runWithTenantContext("acme", async () => {
      expect(resolveSearchDb(passed)).toBe(passed);
    });
    expect(mocks.getTenantDbClient).not.toHaveBeenCalled();
  });

  it("uses the job's tenant client in a shared worker", async () => {
    process.env.MULTI_TENANT_MODE = "true";
    const tenantDb = { name: "acme client" };
    mocks.getTenantDbClient.mockReturnValue(tenantDb);

    await runWithTenantContext("acme", async () => {
      expect(resolveSearchDb()).toBe(tenantDb);
    });
    expect(mocks.getTenantDbClient).toHaveBeenCalledWith("acme");
  });

  it("uses the process-wide client outside a shared worker's job", async () => {
    expect(resolveSearchDb()).toBe(mocks.defaultDb);

    process.env.MULTI_TENANT_MODE = "true";
    process.env.INSTANCE_TENANT_ID = "acme";
    expect(resolveSearchDb()).toBe(mocks.defaultDb);

    delete process.env.MULTI_TENANT_MODE;
    await runWithTenantContext("acme", async () => {
      expect(resolveSearchDb()).toBe(mocks.defaultDb);
    });
    expect(mocks.getTenantDbClient).not.toHaveBeenCalled();
  });
});
