// lib/zenstack.ts
// ZenStack v3 ORM client layer. Replaces the v2 lib/db.ts DbClient +
// enhance() setup. Three layered views over one Kysely dialect (a single pg
// pool by default, or the read/write-splitting dialect when replicas are
// configured — see lib/db/readWriteDialect.ts):
//
//   rawClient    – no plugins beyond the factory's two (jsonNullPlugin, singleRowKeyPlugin). @omit fields are readable here (with an explicit
//                  select/omit override) and no access policy is applied. Used
//                  for system/raw reads, ES-sync feeders, and workers.
//   baseClient   – rawClient + side-effects (audit logging, Elasticsearch sync,
//                  outbound webhooks, write-time business logic). The
//                  general-purpose server client; was lib/db#db.
//   policyClient – baseClient + @@allow/@@deny access-policy enforcement. Bind a
//                  user per request with getAuthDb(user) / $setAuth(user). Was
//                  enhance(db, { user }).
//
// $use() returns a NEW client that shares the same underlying connection, so all
// three views run over one pool.
import { type AuthType } from "@zenstackhq/orm";
import { PolicyPlugin } from "@zenstackhq/plugin-policy";

import { buildAuthContext, type UserForAuth } from "./authContext";

import { schema } from "~/zenstack/schema";

import { getPoolConfig } from "./db/poolConfig";
import { createDialect } from "./db/readWriteDialect";
import { getReplicaUrls } from "./db/replicaConfig";
import { createAppZenStackClient } from "./zenstackClientFactory";
import { aclCachePlugin } from "./zenstack-plugins/aclCachePlugin";
import { esSyncPlugin } from "./zenstack-plugins/esSyncPlugin";
import { repoJobStatusPlugin } from "./zenstack-plugins/repoJobStatusPlugin";
import { completedRunLinksPlugin } from "./zenstack-plugins/completedRunLinksPlugin";
import { sensitiveValuesPlugin } from "./zenstack-plugins/sensitiveValuesPlugin";
import { sideEffectsPlugin } from "./zenstack-plugins/sideEffectsPlugin";
import { writeGatePlugin } from "./zenstack-plugins/writeGatePlugin";
import { writeResultOmitPlugin } from "./zenstack-plugins/writeResultOmitPlugin";

function createClients() {
  // Opt-in read/write splitting: when DATABASE_REPLICA_URLS is set, SELECTs are
  // spread across replicas and writes/transactions stay on the primary; when it
  // is unset this is a plain single-pool Postgres dialect (unchanged behaviour).
  const rawClient = createAppZenStackClient({
    // getPoolConfig(): explicit pool sizing + a bounded wait for a free slot.
    // Without it pg defaults to max:10 and an UNBOUNDED connect wait, so a
    // burst of slow queries queues every other request forever (2026-07-23).
    dialect: createDialect(
      process.env.DATABASE_URL ?? "",
      getReplicaUrls(),
      getPoolConfig()
    ),
  });
  // Two plugins, because the two side effects need opposite transaction
  // semantics: `sideEffectsPlugin` runs inside the mutation's transaction so
  // its webhook emits and in-tx writes commit-or-roll-back with the write,
  // while `esSyncPlugin` runs after commit — its `sync*ToElasticsearch`
  // functions read the row back through `rawClient` on a separate connection,
  // which cannot see uncommitted data. Indexing from inside the transaction
  // silently skipped rows whenever the transaction outlived the read.
  // `aclCachePlugin` also runs after commit: it drops the cached project
  // scopes when a write changes what they are computed from.
  // `repoJobStatusPlugin` is read-side: it reports a connection's jobs from
  // the repo-cache queue instead of the saved flags, so the settings pages
  // see Queued / Running / Interrupted through the RPC reads they already
  // make. It sits on the base client so workers reading through rawClient
  // never pay the queue lookups.
  // `sensitiveValuesPlugin` masks sensitive dataset values in what a
  // signed-in user reads, and refuses a write that would store the mask. It
  // does nothing on a client without a user, so server code on the base and
  // raw clients keeps reading real values.
  // `completedRunLinksPlugin` keeps the issue links of a completed run
  // add-only for signed-in users; like the plugin above it does nothing on a
  // client without a user.
  // `writeGatePlugin` comes first so a write it refuses is rolled back before
  // the side effects of that write are worked out. It only acts on requests
  // that come in through the model API.
  const baseClient = rawClient
    .$use(writeGatePlugin)
    .$use(sideEffectsPlugin)
    .$use(esSyncPlugin)
    .$use(aclCachePlugin)
    .$use(repoJobStatusPlugin)
    .$use(sensitiveValuesPlugin)
    .$use(completedRunLinksPlugin)
    .$use(writeResultOmitPlugin);
  // dangerouslyAllowRawSql: the sideEffectsPlugin's beforeEntityMutation hook
  // injects the audit-context GUC via a raw `SELECT set_config(...)` inside the
  // mutation's transaction. When a mutation originates from this policy client
  // (every /api/model RPC call), that raw statement flows through the policy
  // layer, which otherwise rejects all non-CRUD nodes ("non-CRUD queries are not
  // allowed"). The only raw SQL reaching this layer is that internal,
  // parameterized GUC write — the RPC endpoint and all getAuthDb callers issue
  // pure CRUD — so allowing raw SQL here does not open a user-facing policy bypass.
  const policyClient = baseClient.$use(
    new PolicyPlugin({ dangerouslyAllowRawSql: true })
  );
  return { rawClient, baseClient, policyClient };
}

// One set of clients per process, kept on globalThis. Next.js loads this
// module once per server layer, and each copy would otherwise open its own
// connection pools, multiplying DATABASE_POOL_MAX by the number of layers. The
// same global also survives dev hot-reloads.
//
// The plugins on the shared client come from whichever layer loaded first, so
// any per-request state they read (audit context, audit transaction, routing
// frame) must live on globalThis too.
const globalForZenstack = globalThis as unknown as {
  __zenstackClients?: ReturnType<typeof createClients>;
};

const clients = (globalForZenstack.__zenstackClients ??= createClients());

export const rawClient = clients.rawClient;
export const baseClient = clients.baseClient;
export const policyClient = clients.policyClient;
export { schema };

export type AppAuthUser = AuthType<typeof schema>;

/**
 * Per-request access-policy-enforced client bound to the given user.
 * Pass `undefined` for an anonymous (unauthenticated) client.
 *
 * Async because the policies are evaluated against `AuthCtx`, whose
 * `accessibleProjectIds` has to be resolved before any query runs. Building the
 * context here rather than at the call sites makes it impossible to obtain a
 * policy client with an unresolved (and therefore empty) project list, which
 * would silently deny every project-scoped read.
 */
export async function getAuthDb(user: UserForAuth | undefined) {
  if (!user) return policyClient.$setAuth(undefined);
  return policyClient.$setAuth(
    (await buildAuthContext(user)) as unknown as AppAuthUser
  );
}

/** Raw ORM client type — the v3 equivalent of Prisma's `DbClient` type. */
export type DbClient = typeof rawClient;

/**
 * Transaction-scoped client passed to `$transaction(async (tx) => …)` callbacks.
 * The v3 equivalent of `Prisma.TransactionClient`. Derived from the concrete
 * client type (minus the transaction-unsupported methods) so model accessors
 * stay precisely typed — `TransactionClientContract<typeof schema>` with default
 * generics widens query results to `any`.
 */
export type TxClient = Omit<
  typeof rawClient,
  "$transaction" | "$connect" | "$disconnect" | "$use"
>;
