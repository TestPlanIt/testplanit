// Unit-lane proof for the ONE reviewed raw-write shell (PROV-06). Proves the
// shell strips exactly the locked field set from the update payload, and
// only when the existing row is a synced, non-detached requirement — every
// other case (detached, non-requirement, no existing row) and every other
// key (relation connects, name, data, externalKey) must survive untouched.
// The create payload is never stripped, in any case.
//
// Run via:
//   cd testplanit && pnpm exec vitest run lib/services/linkedIssueUpsert.test.ts

import type { TxClient } from "~/lib/zenstack";
import { describe, expect, it, vi } from "vitest";

import {
  issueUpsertReconnectArgs,
  LOCKED_ISSUE_FIELDS,
  reconnectUnlinkedIssue,
  upsertLinkedIssueShell,
} from "./linkedIssueUpsert";

function makeDb(existingRow: unknown, upsertResult: unknown = { id: 1 }) {
  const mock = {
    issue: {
      findUnique: vi.fn().mockResolvedValue(existingRow),
      upsert: vi.fn().mockResolvedValue(upsertResult),
    },
  };
  return mock as unknown as TxClient & typeof mock;
}

describe("upsertLinkedIssueShell (PROV-06 reviewed raw-write shell)", () => {
  it("strips locked fields from the update payload when the existing row is a synced, non-detached requirement", async () => {
    const db = makeDb({
      id: 1,
      isRequirement: true,
      integrationId: 5,
      requirementDetachedAt: null,
    });

    await upsertLinkedIssueShell(db, {
      externalId: "PROJ-1",
      integrationId: 5,
      create: { title: "irrelevant on the update path", name: "PROJ-1" },
      update: {
        title: "hijacked title",
        description: "hijacked description",
        status: "Done",
        priority: "high",
        parentId: 99,
        name: "PROJ-1",
        externalKey: "PROJ-1",
        data: { jiraKey: "PROJ-1" },
      },
    });

    expect(db.issue.upsert).toHaveBeenCalledTimes(1);
    const upsertArgs = db.issue.upsert.mock.calls[0][0];
    for (const field of LOCKED_ISSUE_FIELDS) {
      expect(upsertArgs.update).not.toHaveProperty(field);
    }
    // Everything else survives unchanged.
    expect(upsertArgs.update.name).toBe("PROJ-1");
    expect(upsertArgs.update.externalKey).toBe("PROJ-1");
    expect(upsertArgs.update.data).toEqual({ jiraKey: "PROJ-1" });
  });

  it("passes relation-connect keys through untouched on a locked row", async () => {
    const db = makeDb({
      id: 1,
      isRequirement: true,
      integrationId: 5,
      requirementDetachedAt: null,
    });

    await upsertLinkedIssueShell(db, {
      externalId: "PROJ-2",
      integrationId: 5,
      create: {},
      update: {
        title: "hijacked title",
        testRuns: { connect: { id: 42 } },
      },
    });

    const upsertArgs = db.issue.upsert.mock.calls[0][0];
    expect(upsertArgs.update).not.toHaveProperty("title");
    expect(upsertArgs.update.testRuns).toEqual({ connect: { id: 42 } });
  });

  // Flipped from the original "still writable after detach" pin: once
  // detached the USER owns the locked-field content, so a tracker-sourced
  // shell refresh must not clobber local edits — only the mirror columns
  // pass through.
  it("strips locked fields from the update payload when the existing row is DETACHED — mirrors still pass through", async () => {
    const db = makeDb({
      id: 1,
      isRequirement: true,
      integrationId: 5,
      requirementDetachedAt: new Date("2026-01-01T00:00:00Z"),
    });

    await upsertLinkedIssueShell(db, {
      externalId: "PROJ-3",
      integrationId: 5,
      create: {},
      update: {
        title: "tracker copy of the title",
        priority: "High",
        externalStatus: "In Review",
        externalPriority: "High",
      },
    });

    const upsertArgs = db.issue.upsert.mock.calls[0][0];
    expect(upsertArgs.update).not.toHaveProperty("title");
    expect(upsertArgs.update).not.toHaveProperty("priority");
    expect(upsertArgs.update.externalStatus).toBe("In Review");
    expect(upsertArgs.update.externalPriority).toBe("High");
  });

  it("passes the update payload through with title intact when the existing row is not a requirement", async () => {
    const db = makeDb({
      id: 1,
      isRequirement: false,
      integrationId: 5,
      requirementDetachedAt: null,
    });

    await upsertLinkedIssueShell(db, {
      externalId: "PROJ-4",
      integrationId: 5,
      create: {},
      update: { title: "ordinary defect title" },
    });

    const upsertArgs = db.issue.upsert.mock.calls[0][0];
    expect(upsertArgs.update.title).toBe("ordinary defect title");
  });

  it("passes both create and update through untouched when no existing row is found", async () => {
    const db = makeDb(null);

    await upsertLinkedIssueShell(db, {
      externalId: "PROJ-5",
      integrationId: 5,
      create: { title: "brand new", name: "PROJ-5" },
      update: { title: "brand new update" },
    });

    const upsertArgs = db.issue.upsert.mock.calls[0][0];
    expect(upsertArgs.create).toEqual({ title: "brand new", name: "PROJ-5" });
    expect(upsertArgs.update).toEqual({ title: "brand new update" });
  });

  it("never strips the create payload, even for a locked row", async () => {
    const db = makeDb({
      id: 1,
      isRequirement: true,
      integrationId: 5,
      requirementDetachedAt: null,
    });
    const create = {
      title: "create-branch title",
      description: "create-branch description",
      status: "Open",
      priority: "high",
      parentId: 7,
    };

    await upsertLinkedIssueShell(db, {
      externalId: "PROJ-6",
      integrationId: 5,
      create,
      update: {},
    });

    const upsertArgs = db.issue.upsert.mock.calls[0][0];
    expect(upsertArgs.create).toEqual(create);
  });
});

function makeReconnectDb(candidate: unknown, updateCount = 1) {
  const mock = {
    issue: {
      findFirst: vi.fn().mockResolvedValue(candidate),
      updateMany: vi.fn().mockResolvedValue({ count: updateCount }),
    },
  };
  return mock as unknown as TxClient & typeof mock;
}

const URL_12 = "https://gitlab.example.com/group/app/-/issues/12";
const WORK_ITEM_URL_12 = "https://gitlab.example.com/group/app/-/work_items/12";

describe("reconnectUnlinkedIssue", () => {
  it("attaches the record with no integration that holds the same URL and id", async () => {
    const db = makeReconnectDb({ id: 40 });

    const id = await reconnectUnlinkedIssue(db, {
      integrationId: 9,
      externalId: "12",
      externalKey: "group/app#12",
      externalUrl: URL_12,
    });

    expect(id).toBe(40);
    expect(db.issue.findFirst).toHaveBeenCalledWith({
      where: {
        integrationId: null,
        externalUrl: { in: [URL_12, WORK_ITEM_URL_12] },
        OR: [
          { externalId: { in: ["12", "group/app#12"] } },
          { externalKey: { in: ["12", "group/app#12"] } },
        ],
      },
      orderBy: [{ isDeleted: "asc" }, { id: "asc" }],
      select: { id: true },
    });
    // Only while it still has no integration, and under the id the caller's
    // upsert is keyed on.
    expect(db.issue.updateMany).toHaveBeenCalledWith({
      where: { id: 40, integrationId: null },
      data: { integrationId: 9, externalId: "12" },
    });
  });

  it("also looks for a record stored under the bare number of a repository-qualified id", async () => {
    const db = makeReconnectDb({ id: 41 });

    const id = await reconnectUnlinkedIssue(db, {
      integrationId: 9,
      externalId: "group/app#12",
      externalKey: "Group/App#12",
      externalUrl: URL_12,
    });

    expect(id).toBe(41);
    const refs = ["group/app#12", "Group/App#12", "12", "#12"];
    expect(db.issue.findFirst.mock.calls[0][0].where.OR).toEqual([
      { externalId: { in: refs } },
      { externalKey: { in: refs } },
    ]);
    expect(db.issue.updateMany).toHaveBeenCalledWith({
      where: { id: 41, integrationId: null },
      data: { integrationId: 9, externalId: "group/app#12" },
    });
  });

  it("finds a record stored under GitLab's issue address from its work item address", async () => {
    const db = makeReconnectDb({ id: 42 });

    const id = await reconnectUnlinkedIssue(db, {
      integrationId: 9,
      externalId: "group/app#12",
      externalUrl: WORK_ITEM_URL_12,
    });

    expect(id).toBe(42);
    expect(db.issue.findFirst.mock.calls[0][0].where.externalUrl).toEqual({
      in: [WORK_ITEM_URL_12, URL_12],
    });
  });

  it("looks for the one address of a tracker that has a single form", async () => {
    const db = makeReconnectDb(null);
    const url = "https://github.com/owner/repo/issues/12";

    await reconnectUnlinkedIssue(db, {
      integrationId: 9,
      externalId: "owner/repo#12",
      externalUrl: url,
    });

    expect(db.issue.findFirst.mock.calls[0][0].where.externalUrl).toEqual({
      in: [url],
    });
  });

  it("keeps the search inside a project when one is given", async () => {
    const db = makeReconnectDb(null);

    await reconnectUnlinkedIssue(db, {
      integrationId: 9,
      externalId: "12",
      externalUrl: URL_12,
      projectId: 3,
    });

    const where = db.issue.findFirst.mock.calls[0][0].where;
    expect(where.projectVisibility).toEqual({ some: { projectId: 3 } });
  });

  it("does nothing without a URL to recognize the issue by", async () => {
    const db = makeReconnectDb({ id: 40 });

    for (const externalUrl of [undefined, null, "", 12]) {
      expect(
        await reconnectUnlinkedIssue(db, {
          integrationId: 9,
          externalId: "12",
          externalUrl,
        })
      ).toBeNull();
    }
    expect(db.issue.findFirst).not.toHaveBeenCalled();
    expect(db.issue.updateMany).not.toHaveBeenCalled();
  });

  it("returns null when no record matches", async () => {
    const db = makeReconnectDb(null);

    expect(
      await reconnectUnlinkedIssue(db, {
        integrationId: 9,
        externalId: "12",
        externalUrl: URL_12,
      })
    ).toBeNull();
    expect(db.issue.updateMany).not.toHaveBeenCalled();
  });

  it("returns null when another writer reconnected the record first", async () => {
    const db = makeReconnectDb({ id: 40 }, 0);

    expect(
      await reconnectUnlinkedIssue(db, {
        integrationId: 9,
        externalId: "12",
        externalUrl: URL_12,
      })
    ).toBeNull();
  });

  it("returns null when the integration already has its own record of the issue", async () => {
    const db = makeReconnectDb({ id: 40 });
    db.issue.updateMany.mockRejectedValue(
      new Error(
        'duplicate key value violates unique constraint "Issue_externalId_integrationId_key"'
      )
    );

    expect(
      await reconnectUnlinkedIssue(db, {
        integrationId: 9,
        externalId: "12",
        externalUrl: URL_12,
      })
    ).toBeNull();
  });

  it("lets any other write error through", async () => {
    const db = makeReconnectDb({ id: 40 });
    db.issue.updateMany.mockRejectedValue(new Error("connection lost"));

    await expect(
      reconnectUnlinkedIssue(db, {
        integrationId: 9,
        externalId: "12",
        externalUrl: URL_12,
      })
    ).rejects.toThrow("connection lost");
  });
});

describe("upsertLinkedIssueShell reconnecting an unlinked record", () => {
  it("reconnects before the upsert and treats the record as existing", async () => {
    const reconnected = {
      id: 40,
      isRequirement: true,
      integrationId: 9,
      requirementDetachedAt: null,
    };
    const mock = {
      issue: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(reconnected),
        findFirst: vi.fn().mockResolvedValue({ id: 40 }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        upsert: vi.fn().mockResolvedValue({ id: 40 }),
      },
    };
    const db = mock as unknown as TxClient & typeof mock;

    await upsertLinkedIssueShell(db, {
      externalId: "12",
      integrationId: 9,
      create: { externalKey: "group/app#12", externalUrl: URL_12 },
      update: { title: "stale local copy", externalUrl: URL_12 },
    });

    expect(db.issue.updateMany).toHaveBeenCalledWith({
      where: { id: 40, integrationId: null },
      data: { integrationId: 9, externalId: "12" },
    });
    // The reconnected record is a synced requirement again, so the lock
    // applies to this very write.
    const upsertArgs = db.issue.upsert.mock.calls[0][0];
    expect(upsertArgs.update).toEqual({ externalUrl: URL_12 });
  });

  it("does not look for a record to reconnect when the key already finds one", async () => {
    const mock = {
      issue: {
        findUnique: vi.fn().mockResolvedValue({
          id: 1,
          isRequirement: false,
          integrationId: 9,
          requirementDetachedAt: null,
        }),
        findFirst: vi.fn(),
        updateMany: vi.fn(),
        upsert: vi.fn().mockResolvedValue({ id: 1 }),
      },
    };
    const db = mock as unknown as TxClient & typeof mock;

    await upsertLinkedIssueShell(db, {
      externalId: "12",
      integrationId: 9,
      create: { externalUrl: URL_12 },
      update: {},
    });

    expect(db.issue.findFirst).not.toHaveBeenCalled();
    expect(db.issue.updateMany).not.toHaveBeenCalled();
  });
});

describe("issueUpsertReconnectArgs", () => {
  const body = {
    where: { externalId_integrationId: { externalId: "12", integrationId: 9 } },
    create: {
      externalId: "12",
      externalKey: "group/app#12",
      externalUrl: URL_12,
      project: { connect: { id: 3 } },
    },
    update: {},
  };

  it("reads the key, URL and project of an issue upsert", () => {
    expect(issueUpsertReconnectArgs("issue", "upsert", body)).toEqual({
      integrationId: 9,
      externalId: "12",
      externalKey: "group/app#12",
      externalUrl: URL_12,
      projectId: 3,
    });
  });

  it("reads a scalar projectId as well as a relation connect", () => {
    const scalar = {
      ...body,
      create: { externalUrl: URL_12, projectId: 4 },
    };
    expect(issueUpsertReconnectArgs("issue", "upsert", scalar)?.projectId).toBe(
      4
    );
  });

  it("is null for any other model, operation or key", () => {
    expect(issueUpsertReconnectArgs("milestones", "upsert", body)).toBeNull();
    expect(issueUpsertReconnectArgs("issue", "update", body)).toBeNull();
    expect(
      issueUpsertReconnectArgs("issue", "upsert", {
        ...body,
        where: { id: 5 },
      })
    ).toBeNull();
    expect(issueUpsertReconnectArgs("issue", "upsert", null)).toBeNull();
  });

  it("is null without a project or a URL", () => {
    expect(
      issueUpsertReconnectArgs("issue", "upsert", {
        ...body,
        create: { externalUrl: URL_12 },
      })
    ).toBeNull();
    expect(
      issueUpsertReconnectArgs("issue", "upsert", {
        ...body,
        create: { project: { connect: { id: 3 } } },
      })
    ).toBeNull();
  });
});
