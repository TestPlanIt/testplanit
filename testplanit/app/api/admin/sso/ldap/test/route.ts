import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { testLdapConnection } from "~/lib/auth/ldapDirectory";
import {
  LDAP_CONFIG_KEYS,
  LDAP_PROVIDER_TYPE,
  parseLdapConfig,
} from "~/lib/auth/ldapSignIn";
import { resolveSsoConfig } from "~/lib/auth/ssoConfig";
import { baseDb } from "~/lib/db";
import { withRequestRouting } from "~/lib/db/requestRouting";
import { getServerAuthSession } from "~/server/auth";

const bodySchema = z.object({
  providerId: z.string().min(1),
  /** The settings as the form holds them, saved or not. */
  config: z.record(z.string(), z.string().max(20_000)),
  /** A username to look up, to check the search settings. */
  username: z.string().max(256).optional(),
});

/**
 * Try a directory's settings before they are saved: connect, bind the
 * searching account, read the search base, and optionally look one username
 * up. Nobody is signed in and no user's password is involved. A blank bind
 * password means the stored one.
 */
async function handlePOST(request: NextRequest) {
  const session = await getServerAuthSession();
  if (!session?.user || session.user.access !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const { providerId, config: submitted, username } = parsed.data;

  const provider = await baseDb.ssoProvider.findFirst({
    where: { id: providerId, type: LDAP_PROVIDER_TYPE },
    select: { id: true, config: true },
  });
  if (!provider) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  let stored: Record<string, string> = {};
  try {
    stored = await resolveSsoConfig(provider.config, LDAP_PROVIDER_TYPE);
  } catch (error) {
    console.error("Stored LDAP settings cannot be read:", error);
  }

  const merged: Record<string, string> = {};
  for (const key of LDAP_CONFIG_KEYS) {
    if (key in submitted) merged[key] = submitted[key];
  }
  if (!merged.bindPassword && stored.bindPassword) {
    merged.bindPassword = stored.bindPassword;
  }

  const result = await testLdapConnection(parseLdapConfig(merged), username);
  return NextResponse.json(result);
}

export const POST = withRequestRouting(handlePOST);
