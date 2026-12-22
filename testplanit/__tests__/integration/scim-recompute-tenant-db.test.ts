/**
 * Live-DB proof that the SCIM access recompute worker, running as a shared
 * multi-tenant worker, works in the database of the tenant its job names and
 * attributes the change to that tenant.
 *
 * The worker used to validate that a job named a tenant and then read and
 * write through the process-wide client, which is the worker's own
 * DATABASE_URL. Here the tenant is configured through TENANT_CONFIGS, the
 * processor runs for it, and the row the audit trigger writes is read back:
 * the hook-free tenant client only attributes a change when the worker sets
 * the audit context itself, under the job's tenant.
 *
 * Run (scratch DB only, with the audit triggers applied):
 *   cd testplanit && DATABASE_URL=<scratch URL> RUN_DB_INTEGRATION=1 \
 *     pnpm exec vitest run __tests__/integration/scim-recompute-tenant-db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The worker module wires a BullMQ worker only when it is the entry point;
// the connection it would use is not needed here.
vi.mock("~/lib/valkey", () => ({ default: null }));

import { disconnectAllTenantClients } from "~/lib/multiTenantDb";
import { createRawDbClient } from "~/lib/rawDbClient";
import { processor } from "~/workers/scimAccessRecomputeWorker";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const STAMP = `scimrc-${Date.now().toString(36)}`;
const TENANT = "scimlive";

describeIntegration(
  "SCIM access recompute in a shared worker (live DB)",
  () => {
    const saved = {
      mode: process.env.MULTI_TENANT_MODE,
      configs: process.env.TENANT_CONFIGS,
      instance: process.env.INSTANCE_TENANT_ID,
    };
    let adminId: string;
    let memberId: string;
    let groupId: number;

    beforeAll(async () => {
      process.env.MULTI_TENANT_MODE = "true";
      process.env.TENANT_CONFIGS = JSON.stringify({
        [TENANT]: { databaseUrl: process.env.DATABASE_URL },
      });
      // A shared worker is pinned to no tenant.
      delete process.env.INSTANCE_TENANT_ID;

      const role = await raw.roles.findFirst({
        where: { isDeleted: false },
        select: { id: true },
      });
      if (!role) throw new Error("Test prerequisite: no role");

      const mkUser = (label: string, access: "ADMIN" | "NONE") =>
        raw.user.create({
          data: {
            email: `${STAMP}-${label}@example.test`,
            name: `${STAMP} ${label}`,
            access,
            roleId: role.id,
          },
          select: { id: true },
        });
      adminId = (await mkUser("admin", "ADMIN")).id;
      memberId = (await mkUser("member", "NONE")).id;

      // A group the directory maps to USER, with the member in it.
      groupId = (
        await raw.groups.create({
          data: { name: `${STAMP}-group`, mappedAccess: "USER" },
          select: { id: true },
        })
      ).id;
      await raw.groupAssignment.create({ data: { userId: memberId, groupId } });
    });

    afterAll(async () => {
      await raw.groupAssignment.deleteMany({ where: { groupId } });
      await raw.groups.deleteMany({ where: { id: groupId } });
      await raw.user.deleteMany({ where: { id: { in: [memberId, adminId] } } });
      await disconnectAllTenantClients();
      await raw.$disconnect();

      const restore = (key: string, value: string | undefined) => {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      };
      restore("MULTI_TENANT_MODE", saved.mode);
      restore("TENANT_CONFIGS", saved.configs);
      restore("INSTANCE_TENANT_ID", saved.instance);
    });

    it("refuses a job that names no tenant", async () => {
      await expect(
        processor({
          id: "no-tenant",
          data: { groupId, adminUserId: adminId },
        } as never)
      ).rejects.toThrow(/tenantId is required/);

      const member = await raw.user.findUnique({
        where: { id: memberId },
        select: { access: true, accessSource: true },
      });
      expect(member).toEqual({ access: "NONE", accessSource: "MANUAL" });
    });

    it("recomputes the tenant's users and attributes the change to the admin and the tenant", async () => {
      await processor({
        id: "live",
        data: { groupId, adminUserId: adminId, tenantId: TENANT },
      } as never);

      const member = await raw.user.findUnique({
        where: { id: memberId },
        select: { access: true, accessSource: true },
      });
      expect(member).toEqual({ access: "USER", accessSource: "GROUP_MAPPING" });

      const changes = await raw.$queryRaw<
        Array<{
          actor: string | null;
          tenant: string | null;
          changed_cols: any;
        }>
      >`
      SELECT "actor", "tenant", "changed_cols" FROM "DataChangeLog"
      WHERE "table" = 'User' AND "pk" = ${memberId} AND "op" = 'U'
      ORDER BY "id" DESC LIMIT 1
    `;
      expect(changes).toHaveLength(1);
      expect(changes[0].actor).toBe(adminId);
      expect(changes[0].tenant).toBe(TENANT);
      expect(changes[0].changed_cols).toHaveProperty("access");
    });
  }
);
