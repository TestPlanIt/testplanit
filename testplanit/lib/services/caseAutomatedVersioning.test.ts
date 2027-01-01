import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/services/testCaseVersionService", () => ({
  createTestCaseVersionInTransaction: vi.fn(() => Promise.resolve({ id: 900 })),
  unattendedVersionAuthorId: vi.fn(() =>
    Promise.resolve("system-automation-user")
  ),
}));

import { SYSTEM_ACTOR_ID } from "~/lib/auditContextConstants";
import {
  createTestCaseVersionInTransaction,
  unattendedVersionAuthorId,
} from "~/lib/services/testCaseVersionService";
import {
  type AutomatedVersioningClient,
  setCaseAutomated,
  snapshotAutomatedFlip,
} from "./caseAutomatedVersioning";

function fakeTx(current: { automated: boolean } | null) {
  return {
    repositoryCases: {
      findUnique: vi.fn(() => Promise.resolve(current)),
      update: vi.fn(() => Promise.resolve({})),
    },
  };
}

describe("caseAutomatedVersioning", () => {
  beforeEach(() => vi.clearAllMocks());

  describe("snapshotAutomatedFlip", () => {
    it("bumps currentVersion before snapshotting with copied field values", async () => {
      const tx = fakeTx({ automated: true });
      await snapshotAutomatedFlip(
        tx as unknown as AutomatedVersioningClient,
        42,
        "user-2"
      );

      expect(tx.repositoryCases.update).toHaveBeenCalledWith({
        where: { id: 42 },
        data: { currentVersion: { increment: 1 } },
      });
      expect(createTestCaseVersionInTransaction).toHaveBeenCalledWith(tx, 42, {
        creatorId: "user-2",
        copyFieldValues: true,
      });
      expect(unattendedVersionAuthorId).not.toHaveBeenCalled();
      const bumpOrder = tx.repositoryCases.update.mock.invocationCallOrder[0];
      const snapshotOrder = (createTestCaseVersionInTransaction as any).mock
        .invocationCallOrder[0];
      expect(bumpOrder).toBeLessThan(snapshotOrder);
    });

    it.each([undefined, null, SYSTEM_ACTOR_ID])(
      "credits a flip nobody is signed in for (actor %s) to the System user",
      async (actorId) => {
        const tx = fakeTx({ automated: true });
        await snapshotAutomatedFlip(
          tx as unknown as AutomatedVersioningClient,
          42,
          actorId
        );

        expect(unattendedVersionAuthorId).toHaveBeenCalledWith(tx, 42);
        expect(createTestCaseVersionInTransaction).toHaveBeenCalledWith(
          tx,
          42,
          { creatorId: "system-automation-user", copyFieldValues: true }
        );
      }
    );
  });

  describe("setCaseAutomated", () => {
    it("writes the flag, bumps the version and snapshots on a manual→automated flip", async () => {
      const tx = fakeTx({ automated: false });
      const flipped = await setCaseAutomated(
        tx as unknown as AutomatedVersioningClient,
        7,
        true,
        "user-2",
        { isDeleted: false }
      );

      expect(flipped).toBe(true);
      expect(tx.repositoryCases.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: {
          isDeleted: false,
          automated: true,
          currentVersion: { increment: 1 },
        },
      });
      expect(createTestCaseVersionInTransaction).toHaveBeenCalledWith(tx, 7, {
        creatorId: "user-2",
        copyFieldValues: true,
      });
    });

    it("snapshots a revert (automated→manual) too", async () => {
      const tx = fakeTx({ automated: true });
      expect(
        await setCaseAutomated(
          tx as unknown as AutomatedVersioningClient,
          7,
          false,
          "user-2"
        )
      ).toBe(true);
      expect(createTestCaseVersionInTransaction).toHaveBeenCalledTimes(1);
    });

    it("writes the flag without a version when the value is unchanged", async () => {
      const tx = fakeTx({ automated: true });
      const flipped = await setCaseAutomated(
        tx as unknown as AutomatedVersioningClient,
        7,
        true,
        "user-2",
        {
          isArchived: false,
        }
      );

      expect(flipped).toBe(false);
      expect(tx.repositoryCases.update).toHaveBeenCalledWith({
        where: { id: 7 },
        data: { isArchived: false, automated: true },
      });
      expect(createTestCaseVersionInTransaction).not.toHaveBeenCalled();
    });

    it("throws when the case does not exist", async () => {
      const tx = fakeTx(null);
      await expect(
        setCaseAutomated(
          tx as unknown as AutomatedVersioningClient,
          99,
          true,
          "user-2"
        )
      ).rejects.toThrow("Test case 99 not found");
      expect(tx.repositoryCases.update).not.toHaveBeenCalled();
    });
  });
});
