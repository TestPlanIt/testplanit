import { NextResponse } from "next/server";
import { baseDb } from "~/lib/db";
import {
  resolveSsoConfig,
  summarizeSsoConfig,
  type SsoConfigSummary,
} from "~/lib/auth/ssoConfig";
import { LDAP_PROVIDER_TYPE, summarizeLdapConfig } from "~/lib/auth/ldapSignIn";
import { getServerAuthSession } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

/**
 * What the SSO settings page may show of each provider's config: its
 * identifiers and whether each secret is set. Secrets never leave the server.
 */
async function handleGET() {
  const session = await getServerAuthSession();
  if (!session?.user || session.user.access !== "ADMIN") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const providers = await baseDb.ssoProvider.findMany({
    select: { id: true, type: true, config: true },
  });
  const summaries: Record<string, SsoConfigSummary> = {};
  for (const provider of providers) {
    try {
      const config = await resolveSsoConfig(provider.config, provider.type);
      summaries[provider.id] = summarizeSsoConfig(config);
      if (provider.type === LDAP_PROVIDER_TYPE) {
        summaries[provider.id].ldap = summarizeLdapConfig(config);
      }
    } catch (error) {
      console.error(`Error reading SSO config for ${provider.type}:`, error);
      summaries[provider.id] = { hasClientSecret: false, hasPrivateKey: false };
    }
  }
  return NextResponse.json({ providers: summaries });
}

export const GET = withRequestRouting(handleGET);
