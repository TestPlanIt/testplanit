// The sentinel `__system__` project (id -1) holds the instance-level webhooks
// and the tenant-wide SCIM events. Nobody but a system ADMIN reaches it.
//
// It used to be created with the column default, GLOBAL_ROLE, so every user
// had access to it through their global role. Two things followed: a global
// role with Project Administration read the instance's webhook configuration,
// and because every user "shared" this project, the user directory was open
// to all of them, however their real projects were locked down.
//
// Seeded projects with permissive defaults are temporarily flipped to
// NO_ACCESS (and restored in afterAll) so that only the sentinel could
// explain what a user sees; run this file on the scratch DB, never a live one:
//   cd testplanit && RUN_DB_INTEGRATION=1 pnpm test system-project-scope --run

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRawDbClient } from "~/lib/rawDbClient";
import { SYSTEM_PROJECT_ID } from "~/lib/scim/constants";
import { getAuthDb } from "~/lib/zenstack";
import type { ProjectAccessType } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const TAG = `sysproj-${Date.now()}`;

let neutralized: { id: number; defaultAccessType: ProjectAccessType }[] = [];
let seededDefault: ProjectAccessType = "NO_ACCESS";
let leadId = "";
let plainId = "";
let strangerId = "";
let adminId = "";
let configId = "";

const authUser = (id: string) =>
  raw.user.findUniqueOrThrow({
    where: { id },
    include: { role: { include: { rolePermissions: true } } },
  });

beforeAll(async () => {
  if (!RUN_INTEGRATION || !HAS_DB_URL) return;
  seededDefault = (
    await raw.projects.findUniqueOrThrow({ where: { id: SYSTEM_PROJECT_ID } })
  ).defaultAccessType;

  neutralized = await raw.projects.findMany({
    where: {
      defaultAccessType: { not: "NO_ACCESS" },
      id: { not: SYSTEM_PROJECT_ID },
    },
    select: { id: true, defaultAccessType: true },
  });
  await raw.projects.updateMany({
    where: { id: { in: neutralized.map((p) => p.id) } },
    data: { defaultAccessType: "NO_ACCESS" },
  });

  const leadRole = await raw.roles.create({
    data: {
      name: `${TAG}-lead`,
      rolePermissions: {
        create: [
          {
            area: "Settings",
            canAddEdit: true,
            canDelete: false,
            canClose: false,
          },
        ],
      },
    },
  });
  const plainRole = await raw.roles.create({ data: { name: `${TAG}-plain` } });
  const mkUser = async (
    label: string,
    roleId: number,
    access: "USER" | "ADMIN" = "USER"
  ) =>
    (
      await raw.user.create({
        data: {
          email: `${TAG}-${label}@example.test`,
          name: `${TAG} ${label}`,
          access,
          roleId,
        },
      })
    ).id;
  leadId = await mkUser("lead", leadRole.id);
  plainId = await mkUser("plain", plainRole.id);
  strangerId = await mkUser("stranger", plainRole.id);
  adminId = await mkUser("admin", plainRole.id, "ADMIN");

  configId = (
    await raw.webhookConfig.create({
      data: {
        projectId: SYSTEM_PROJECT_ID,
        adapterType: "GENERIC_HMAC",
        direction: "OUTBOUND",
        token: `${TAG}-token`,
        secret: `${TAG}-secret`,
        url: "https://example.test/hook",
        name: `${TAG} instance webhook`,
      },
    })
  ).id;
}, 60_000);

afterAll(async () => {
  if (!RUN_INTEGRATION || !HAS_DB_URL) return;
  const safe = async (op: () => Promise<unknown>) => {
    try {
      await op();
    } catch {
      /* best-effort */
    }
  };
  await safe(() => raw.webhookConfig.deleteMany({ where: { id: configId } }));
  await safe(() =>
    raw.projects.update({
      where: { id: SYSTEM_PROJECT_ID },
      data: { defaultAccessType: seededDefault },
    })
  );
  const byType = new Map<ProjectAccessType, number[]>();
  for (const p of neutralized) {
    byType.set(p.defaultAccessType, [
      ...(byType.get(p.defaultAccessType) ?? []),
      p.id,
    ]);
  }
  for (const [defaultAccessType, ids] of byType) {
    await safe(() =>
      raw.projects.updateMany({
        where: { id: { in: ids } },
        data: { defaultAccessType },
      })
    );
  }
  await safe(() =>
    raw.user.updateMany({
      where: { email: { startsWith: TAG } },
      data: { isDeleted: true, isActive: false },
    })
  );
  await safe(() =>
    raw.roles.updateMany({
      where: { name: { startsWith: TAG } },
      data: { isDeleted: true },
    })
  );
  await raw.$disconnect();
}, 60_000);

/** What each non-admin can read that only the sentinel could explain. */
async function observe() {
  const lead = await getAuthDb(await authUser(leadId));
  const plain = await getAuthDb(await authUser(plainId));
  const count = async (rows: Promise<unknown[]>) => (await rows).length;
  return {
    leadReadsInstanceWebhook: await count(
      lead.webhookConfig.findMany({ where: { id: configId } })
    ),
    leadReadsSystemProject: await count(
      lead.projects.findMany({ where: { id: SYSTEM_PROJECT_ID } })
    ),
    leadReadsStranger: await count(
      lead.user.findMany({ where: { id: strangerId } })
    ),
    plainReadsInstanceWebhook: await count(
      plain.webhookConfig.findMany({ where: { id: configId } })
    ),
    plainReadsStranger: await count(
      plain.user.findMany({ where: { id: strangerId } })
    ),
  };
}

const NOTHING = {
  leadReadsInstanceWebhook: 0,
  leadReadsSystemProject: 0,
  leadReadsStranger: 0,
  plainReadsInstanceWebhook: 0,
  plainReadsStranger: 0,
};

describeIntegration("the sentinel system project (live DB)", () => {
  it("is stored with no default access", () => {
    expect(seededDefault).toBe("NO_ACCESS");
  });

  it("gives a non-admin nothing: no instance webhooks, no open user directory", async () => {
    expect(await observe()).toEqual(NOTHING);
  });

  it("still gives them nothing if its default is opened again", async () => {
    // The state every install was in before the fix. The resolver keeps the
    // project off every non-admin's lists whatever the row says.
    await raw.projects.update({
      where: { id: SYSTEM_PROJECT_ID },
      data: { defaultAccessType: "GLOBAL_ROLE" },
    });
    try {
      expect(await observe()).toEqual(NOTHING);
    } finally {
      await raw.projects.update({
        where: { id: SYSTEM_PROJECT_ID },
        data: { defaultAccessType: seededDefault },
      });
    }
  });

  it("stays fully readable to a system ADMIN", async () => {
    const admin = await getAuthDb(await authUser(adminId));
    expect(
      await admin.webhookConfig.findMany({
        where: { id: configId },
        select: { id: true },
      })
    ).toEqual([{ id: configId }]);
  });
});
