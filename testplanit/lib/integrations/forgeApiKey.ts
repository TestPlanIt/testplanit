/**
 * The key the Atlassian Forge app sends in `X-Forge-Api-Key` lives in its own
 * administrator-only column. `settings` is readable by every signed-in user,
 * so the key must never be written there.
 */
export function withoutForgeApiKey<T>(settings: T): T {
  if (
    !settings ||
    typeof settings !== "object" ||
    Array.isArray(settings) ||
    !("forgeApiKey" in settings)
  ) {
    return settings;
  }
  const { forgeApiKey: _removed, ...rest } = settings as Record<
    string,
    unknown
  >;
  return rest as T;
}

export type ForgeApiKeyInput =
  { ok: true; value: string | undefined } | { ok: false; error: string };

/**
 * Reads the Forge app key from a request body. Leaving it out keeps the stored
 * key. A new key is the generated `tpi_forge_` value shown in the admin form.
 */
export function parseForgeApiKeyInput(value: unknown): ForgeApiKeyInput {
  if (value === undefined || value === null || value === "") {
    return { ok: true, value: undefined };
  }
  if (typeof value === "string" && /^tpi_forge_[A-Za-z0-9]{32,}$/.test(value)) {
    return { ok: true, value };
  }
  return { ok: false, error: "Invalid Forge API key" };
}
