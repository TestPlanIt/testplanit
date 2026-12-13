import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRepositoryGranted } = vi.hoisted(() => ({
  mockRepositoryGranted: vi.fn().mockResolvedValue(true),
}));
// The project is on the repository's list unless a test says otherwise.
vi.mock("~/lib/services/connectionGrants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/lib/services/connectionGrants")>()),
  codeRepositoryGranted: mockRepositoryGranted,
}));

vi.mock("@/lib/db", () => ({
  baseDb: {
    codeRepository: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("~/lib/auth/utils", () => ({
  getEnhancedDb: vi.fn(),
}));

vi.mock("~/lib/integrations/adapters/GitRepoAdapter", () => ({
  createGitRepoAdapter: vi.fn(),
}));

vi.mock("~/lib/integrations/credentials", () => ({
  resolveStoredCredentials: vi.fn(),
}));

import { baseDb } from "@/lib/db";
import type { Session } from "next-auth";
import { getEnhancedDb } from "~/lib/auth/utils";
import { createGitRepoAdapter } from "~/lib/integrations/adapters/GitRepoAdapter";
import { resolveStoredCredentials } from "~/lib/integrations/credentials";
import {
  listImpactConfigIds,
  loadRepoConfigForUser,
  loadRepoConfigForWorker,
  resolveImpactConfigId,
} from "./repoAccess";

const session = { user: { id: "user-1" } } as unknown as Session;

const configRow = {
  id: 11,
  projectId: 4,
  purpose: "IMPACT" as const,
  branch: "main",
  cacheEnabled: true,
  issueResultLinks: false,
  repositoryId: 22,
  repository: {
    id: 22,
    name: "acme/app",
    provider: "github",
    settings: { owner: "acme", repo: "app" },
    isDeleted: false,
  },
};

const fakeAdapter = { kind: "fake-adapter" };

function makeEnhancedDb(row: unknown, rows: unknown[] = []) {
  return {
    projectCodeRepositoryConfig: {
      findFirst: vi.fn().mockResolvedValue(row),
      findMany: vi.fn().mockResolvedValue(rows),
    },
  };
}

describe("loadRepoConfigForUser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (baseDb.codeRepository.findUnique as any).mockResolvedValue({
      credentials: "encrypted-blob",
    });
    (resolveStoredCredentials as any).mockResolvedValue({ token: "t0k" });
    (createGitRepoAdapter as any).mockReturnValue(fakeAdapter);
  });

  it("returns null when the enhanced client finds no config", async () => {
    const db = makeEnhancedDb(null);
    (getEnhancedDb as any).mockResolvedValue(db);

    await expect(loadRepoConfigForUser(session, 11)).resolves.toBeNull();
    expect(getEnhancedDb).toHaveBeenCalledWith(session);
    expect(baseDb.codeRepository.findUnique).not.toHaveBeenCalled();
    expect(createGitRepoAdapter).not.toHaveBeenCalled();
  });

  it("returns null when the repository is soft-deleted", async () => {
    const db = makeEnhancedDb({
      ...configRow,
      repository: { ...configRow.repository, isDeleted: true },
    });
    (getEnhancedDb as any).mockResolvedValue(db);

    await expect(loadRepoConfigForUser(session, 11)).resolves.toBeNull();
    expect(baseDb.codeRepository.findUnique).not.toHaveBeenCalled();
    expect(createGitRepoAdapter).not.toHaveBeenCalled();
  });

  it("returns null when the repository is limited to other projects, before any credential is read", async () => {
    (getEnhancedDb as any).mockResolvedValue(makeEnhancedDb(configRow));
    mockRepositoryGranted.mockResolvedValueOnce(false);

    await expect(loadRepoConfigForUser(session, 11)).resolves.toBeNull();
    expect(mockRepositoryGranted).toHaveBeenCalledWith(baseDb, 22, 4);
    expect(baseDb.codeRepository.findUnique).not.toHaveBeenCalled();
    expect(createGitRepoAdapter).not.toHaveBeenCalled();
  });

  it("builds the adapter from credentials read via baseDb and resolveStoredCredentials", async () => {
    const db = makeEnhancedDb(configRow);
    (getEnhancedDb as any).mockResolvedValue(db);

    const loaded = await loadRepoConfigForUser(session, 11);

    expect(loaded).not.toBeNull();
    expect(loaded!.adapter).toBe(fakeAdapter);
    expect(loaded!.config).toEqual({
      id: 11,
      projectId: 4,
      purpose: "IMPACT",
      branch: "main",
      cacheEnabled: true,
      issueResultLinks: false,
      repositoryId: 22,
      repository: {
        id: 22,
        name: "acme/app",
        provider: "github",
        settings: { owner: "acme", repo: "app" },
      },
    });
    // isDeleted never leaks onto the loaded config.
    expect(loaded!.config.repository).not.toHaveProperty("isDeleted");

    // Credentials are read through the un-policed client, by repository id.
    expect(baseDb.codeRepository.findUnique).toHaveBeenCalledWith({
      where: { id: 22 },
      select: { credentials: true },
    });
    expect(resolveStoredCredentials).toHaveBeenCalledWith(
      "encrypted-blob",
      "github"
    );
    expect(createGitRepoAdapter).toHaveBeenCalledWith(
      "github",
      { token: "t0k" },
      { owner: "acme", repo: "app" }
    );
  });

  it("passes null settings to the adapter factory when the repository has none", async () => {
    const db = makeEnhancedDb({
      ...configRow,
      repository: { ...configRow.repository, settings: null },
    });
    (getEnhancedDb as any).mockResolvedValue(db);

    await loadRepoConfigForUser(session, 11);

    expect(createGitRepoAdapter).toHaveBeenCalledWith(
      "github",
      { token: "t0k" },
      null
    );
  });

  it("resolves credentials as undefined when the repository row is missing", async () => {
    const db = makeEnhancedDb(configRow);
    (getEnhancedDb as any).mockResolvedValue(db);
    (baseDb.codeRepository.findUnique as any).mockResolvedValue(null);

    await loadRepoConfigForUser(session, 11);

    expect(resolveStoredCredentials).toHaveBeenCalledWith(undefined, "github");
  });

  it("queries only by id when no options are given", async () => {
    const db = makeEnhancedDb(configRow);
    (getEnhancedDb as any).mockResolvedValue(db);

    await loadRepoConfigForUser(session, 11);

    const args = db.projectCodeRepositoryConfig.findFirst.mock.calls[0][0];
    expect(args.where).toEqual({ id: 11 });
    expect(args.select.repository.select.isDeleted).toBe(true);
  });

  it("passes purpose and repositoryId into the where clause", async () => {
    const db = makeEnhancedDb(configRow);
    (getEnhancedDb as any).mockResolvedValue(db);

    await loadRepoConfigForUser(session, 11, {
      purpose: "IMPACT",
      repositoryId: 22,
    });

    const args = db.projectCodeRepositoryConfig.findFirst.mock.calls[0][0];
    expect(args.where).toEqual({
      id: 11,
      purpose: "IMPACT",
      repositoryId: 22,
    });
  });

  it("passes only repositoryId when purpose is omitted", async () => {
    const db = makeEnhancedDb(configRow);
    (getEnhancedDb as any).mockResolvedValue(db);

    await loadRepoConfigForUser(session, 11, { repositoryId: 22 });

    const args = db.projectCodeRepositoryConfig.findFirst.mock.calls[0][0];
    expect(args.where).toEqual({ id: 11, repositoryId: 22 });
  });

  it("propagates a credential resolution failure instead of building a blind adapter", async () => {
    const db = makeEnhancedDb(configRow);
    (getEnhancedDb as any).mockResolvedValue(db);
    (resolveStoredCredentials as any).mockRejectedValue(
      new Error("credentials corrupt")
    );

    await expect(loadRepoConfigForUser(session, 11)).rejects.toThrow(
      "credentials corrupt"
    );
    expect(createGitRepoAdapter).not.toHaveBeenCalled();
  });
});

describe("loadRepoConfigForWorker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (baseDb.codeRepository.findUnique as any).mockResolvedValue({
      credentials: { token: "raw" },
    });
    (resolveStoredCredentials as any).mockResolvedValue({ token: "raw" });
    (createGitRepoAdapter as any).mockReturnValue(fakeAdapter);
  });

  it("uses the supplied client (not getEnhancedDb) and honors purpose", async () => {
    const db = makeEnhancedDb(configRow);

    const loaded = await loadRepoConfigForWorker(db, 11, { purpose: "IMPACT" });

    expect(loaded?.config.id).toBe(11);
    expect(getEnhancedDb).not.toHaveBeenCalled();
    const args = db.projectCodeRepositoryConfig.findFirst.mock.calls[0][0];
    expect(args.where).toEqual({ id: 11, purpose: "IMPACT" });
  });

  it("returns null when the supplied client finds nothing", async () => {
    const db = makeEnhancedDb(null);

    await expect(loadRepoConfigForWorker(db, 11)).resolves.toBeNull();
  });
});

describe("listImpactConfigIds", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists the project's IMPACT configs oldest first", async () => {
    const db = makeEnhancedDb(null, [{ id: 99 }, { id: 120 }]);

    await expect(listImpactConfigIds(db, 4)).resolves.toEqual([99, 120]);
    expect(db.projectCodeRepositoryConfig.findMany).toHaveBeenCalledWith({
      where: { projectId: 4, purpose: "IMPACT" },
      select: { id: true },
      orderBy: { id: "asc" },
    });
  });

  it("returns an empty list when the project has no Impact config", async () => {
    const db = makeEnhancedDb(null, []);

    await expect(listImpactConfigIds(db, 4)).resolves.toEqual([]);
  });
});

describe("resolveImpactConfigId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports none when nothing is connected", async () => {
    const db = makeEnhancedDb(null, []);

    await expect(resolveImpactConfigId(db, 4)).resolves.toEqual({
      error: "none",
    });
  });

  it("uses the only config when none is requested", async () => {
    const db = makeEnhancedDb(null, [{ id: 99 }]);

    await expect(resolveImpactConfigId(db, 4)).resolves.toEqual({
      configId: 99,
    });
  });

  it("reports ambiguous when several are connected and none is requested", async () => {
    const db = makeEnhancedDb(null, [{ id: 99 }, { id: 120 }]);

    await expect(resolveImpactConfigId(db, 4, null)).resolves.toEqual({
      error: "ambiguous",
    });
  });

  it("accepts a requested config that belongs to the project", async () => {
    const db = makeEnhancedDb(null, [{ id: 99 }, { id: 120 }]);

    await expect(resolveImpactConfigId(db, 4, 120)).resolves.toEqual({
      configId: 120,
    });
  });

  it("rejects a requested config from another project or purpose", async () => {
    const db = makeEnhancedDb(null, [{ id: 99 }]);

    await expect(resolveImpactConfigId(db, 4, 7)).resolves.toEqual({
      error: "unknown",
    });
  });
});
