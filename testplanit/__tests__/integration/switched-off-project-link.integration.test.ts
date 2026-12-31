// Live-DB check of a project whose link to a tracker was switched off while
// its linked external projects stayed stored: nothing is imported through the
// link any more, and a milestone synced through it can still be unlinked.
// Only the session is replaced; the handlers, the helpers and Postgres are
// real.
//
// Run against a scratch database only:
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/switched-off-project-link.integration.test.ts

import type { Session } from "next-auth";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";

import {
  type AccessActors,
  type Actor,
  cleanupAccessActors,
  createAccessActors,
  sessionOf,
} from "./accessActorsFixture";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const sessionRef: { current: ReturnType<typeof sessionOf> | null } = {
  current: null,
};

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => sessionRef.current),
}));
vi.mock("~/server/auth", () => ({
  authOptions: {},
  getServerAuthSession: vi.fn(async () => sessionRef.current),
}));

import { POST as unlinkMilestone } from "~/app/api/milestones/[milestoneId]/unlink/route";
import { authorizeProjectImport } from "~/lib/integrations/importAuthorization";

const db = createRawDbClient();
const TAG = `sopl-${Date.now().toString(36)}`;

describeIntegration("a project link to a tracker that was switched off", () => {
  let actors: AccessActors;
  let integrationId: number;
  let linkId: string;
  let mappingId: string;
  let milestoneId: number;

  const mayImport = (actor: Actor) =>
    authorizeProjectImport(
      sessionOf(actor) as unknown as Session,
      integrationId,
      mappingId
    );

  const unlink = async (actor: Actor) => {
    sessionRef.current = sessionOf(actor);
    try {
      const response = await unlinkMilestone(
        new NextRequest(
          `http://localhost/api/milestones/${milestoneId}/unlink`,
          { method: "POST" }
        ),
        { params: Promise.resolve({ milestoneId: String(milestoneId) }) }
      );
      return response.status;
    } finally {
      sessionRef.current = null;
    }
  };

  beforeAll(async () => {
    actors = await createAccessActors(db, TAG);
    const projectId = actors.closed.projectId;

    const integration = await db.integration.create({
      data: {
        name: `${TAG}-tracker`,
        provider: "GITLAB",
        authType: "API_KEY",
        status: "ACTIVE",
        credentials: {},
      },
      select: { id: true },
    });
    integrationId = integration.id;
    const link = await db.projectIntegration.create({
      data: { projectId, integrationId, isActive: true, config: {} },
      select: { id: true },
    });
    linkId = link.id;
    const mapping = await db.integrationProject.create({
      data: {
        projectIntegrationId: link.id,
        externalProjectId: "mobile/app",
        externalProjectKey: "mobile/app",
        externalProjectName: "mobile/app",
        isActive: true,
        isDefault: true,
      },
      select: { id: true },
    });
    mappingId = mapping.id;

    const type = await db.milestoneTypes.findFirst({
      where: { isDeleted: false },
      select: { id: true },
    });
    if (!type) throw new Error("no milestone type is seeded");
    const milestone = await db.milestones.create({
      data: {
        projectId,
        milestoneTypesId: type.id,
        name: `${TAG} release`,
        createdBy: actors.admin.id,
        externalId: `${TAG}-17`,
        externalKind: "RELEASE",
        integrationId,
      },
      select: { id: true },
    });
    milestoneId = milestone.id;
  }, 120_000);

  afterAll(async () => {
    const safe = async (op: () => Promise<unknown>) => {
      try {
        await op();
      } catch {
        // Best effort: the scratch database is thrown away anyway.
      }
    };
    if (milestoneId) {
      await safe(() =>
        db.milestones.deleteMany({ where: { id: milestoneId } })
      );
    }
    if (integrationId) {
      await safe(() =>
        db.integrationProject.deleteMany({
          where: { projectIntegration: { integrationId } },
        })
      );
      await safe(() =>
        db.projectIntegration.deleteMany({ where: { integrationId } })
      );
      await safe(() =>
        db.integration.deleteMany({ where: { id: integrationId } })
      );
    }
    await cleanupAccessActors(db, actors ?? null);
    await db.$disconnect();
  }, 120_000);

  it("imports through the link while it is on", async () => {
    expect(await mayImport(actors.admin)).toMatchObject({
      ok: true,
      projectId: actors.closed.projectId,
    });
    expect(await mayImport(actors.projectAdmin)).toMatchObject({ ok: true });
    expect(await mayImport(actors.member)).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  describe("once the link is off and its external projects are still stored", () => {
    beforeAll(async () => {
      await db.projectIntegration.update({
        where: { id: linkId },
        data: { isActive: false },
      });
      const mapping = await db.integrationProject.findUnique({
        where: { id: mappingId },
        select: { isActive: true },
      });
      expect(mapping?.isActive).toBe(true);
    });

    it("imports nothing through it, for administrators too", async () => {
      for (const actor of [actors.admin, actors.projectAdmin]) {
        expect(await mayImport(actor)).toMatchObject({
          ok: false,
          status: 404,
        });
      }
    });

    it("does not unlink a synced milestone for a member who is not a project admin", async () => {
      expect(await unlink(actors.member)).toBe(403);

      const row = await db.milestones.findUnique({
        where: { id: milestoneId },
        select: { detachedAt: true },
      });
      expect(row?.detachedAt).toBeNull();
    });

    it("still unlinks a synced milestone for a project admin", async () => {
      expect(await unlink(actors.projectAdmin)).toBe(200);

      const row = await db.milestones.findUnique({
        where: { id: milestoneId },
        select: { detachedAt: true },
      });
      expect(row?.detachedAt).not.toBeNull();
    });
  });
});
