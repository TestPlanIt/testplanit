// lib/zenstackClientFactory.ts
//
// The one place an ORM client is constructed. The app's rawClient (and the
// base / policy views derived from it), the standalone clients that scripts
// and tests create, and the per-tenant worker clients all come through here,
// so every one of them carries the plugins that must never be missing — a
// worker path escaped them before because its client was built elsewhere.
// `new ZenStackClient(...)` anywhere else is an ESLint error.
//
// Every client also writes long `in` lists as one array parameter (see
// lib/db/longListCompiler.ts), so a filter on more ids than PostgreSQL takes
// as separate parameters works on all of them.
//
// And every client refuses a filter as the key of findUnique, update, delete
// and upsert, and in the `where` of any operation an object that is neither a
// filter nor a value (see lib/zenstack-plugins/singleRowKeyPlugin.ts). What
// else a caller sends is checked by the code that takes it.
import { ZenStackClient, type ClientOptions } from "@zenstackhq/orm";
import { schema } from "~/zenstack/schema";

import { withLongListParameters } from "./db/longListCompiler";
import { jsonNullPlugin } from "./zenstack-plugins/jsonNullPlugin";
import { singleRowKeyPlugin } from "./zenstack-plugins/singleRowKeyPlugin";

export function createAppZenStackClient(options: ClientOptions<typeof schema>) {
  return new ZenStackClient(schema, {
    ...options,
    dialect: withLongListParameters(options.dialect),
  })
    .$use(jsonNullPlugin)
    .$use(singleRowKeyPlugin);
}
