import { describe, expect, it } from "vitest";
import { parseForgeApiKeyInput, withoutForgeApiKey } from "./forgeApiKey";

describe("withoutForgeApiKey", () => {
  it("drops the key and keeps everything else", () => {
    expect(
      withoutForgeApiKey({ baseUrl: "https://x", forgeApiKey: "tpi_forge_x" })
    ).toEqual({ baseUrl: "https://x" });
  });

  it("returns settings without a key unchanged", () => {
    const settings = { baseUrl: "https://x" };
    expect(withoutForgeApiKey(settings)).toBe(settings);
    expect(withoutForgeApiKey(null)).toBeNull();
    expect(withoutForgeApiKey(undefined)).toBeUndefined();
  });
});

describe("parseForgeApiKeyInput", () => {
  it("treats a missing or empty key as no change", () => {
    expect(parseForgeApiKeyInput(undefined)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(parseForgeApiKeyInput(null)).toEqual({ ok: true, value: undefined });
    expect(parseForgeApiKeyInput("")).toEqual({ ok: true, value: undefined });
  });

  it("accepts a generated key", () => {
    const key = `tpi_forge_${"Ab9".repeat(16)}`;
    expect(parseForgeApiKeyInput(key)).toEqual({ ok: true, value: key });
  });

  it.each([["short"], ["tpi_forge_short"], [{ not: "" }], [123]])(
    "refuses %j",
    (value) => {
      expect(parseForgeApiKeyInput(value).ok).toBe(false);
    }
  );
});
