import { describe, expect, it } from "vitest";

import { redactValues, type ParameterSchemaEntry } from "./parameterRedaction";

/**
 * Schema fixture: one sensitive parameter (apiKey) and one non-sensitive
 * (username). Reused by most tests.
 */
const schemaWithSensitiveApiKey: ParameterSchemaEntry[] = [
  { name: "apiKey", sensitive: true },
  { name: "username", sensitive: false },
];

describe("redactValues", () => {
  it("returns values unchanged when viewerCanReadSensitive=true (sensitive flag set)", () => {
    const out = redactValues(
      { apiKey: "secret123", username: "alice" },
      schemaWithSensitiveApiKey,
      true
    );

    expect(out).toEqual({ apiKey: "secret123", username: "alice" });
  });

  it("redacts sensitive entries when viewerCanReadSensitive=false", () => {
    const out = redactValues(
      { apiKey: "secret123", username: "alice" },
      schemaWithSensitiveApiKey,
      false
    );

    expect(out).toEqual({ apiKey: "[REDACTED]", username: "alice" });
  });

  it("preserves non-sensitive plaintext alongside redacted sensitive values", () => {
    // Same as the redact test but documenting the contract: only the entries
    // whose schema row has sensitive=true are touched. Everything else
    // passes through verbatim regardless of value type.
    const out = redactValues(
      { apiKey: "secret123", username: "alice" },
      schemaWithSensitiveApiKey,
      false
    );

    expect(out.username).toBe("alice");
    expect(out.apiKey).toBe("[REDACTED]");
  });

  it("passes unknown parameter names through unchanged when viewer lacks permission", () => {
    // Unknown name = not in paramSchema. Per RESEARCH.md Q5, the helper
    // falls through. Phase 3 schema-validation guards against unknowns
    // reaching audit metadata in the first place.
    const out = redactValues(
      { apiKey: "secret123", strangerKey: "whoknows" },
      schemaWithSensitiveApiKey,
      false
    );

    expect(out).toEqual({
      apiKey: "[REDACTED]",
      strangerKey: "whoknows",
    });
  });

  it("returns an empty object for empty values input", () => {
    const out = redactValues({}, schemaWithSensitiveApiKey, false);

    expect(out).toEqual({});
  });

  it("passes all values through unchanged when paramSchema is empty (nothing flagged)", () => {
    const out = redactValues(
      { apiKey: "secret123", username: "alice" },
      [],
      false
    );

    expect(out).toEqual({ apiKey: "secret123", username: "alice" });
  });

  it("redacts sensitive numeric values with the [REDACTED] string sentinel", () => {
    // Sentinel is a string regardless of original value type — matches the
    // existing audit-log convention in lib/services/auditLog.ts.
    const out = redactValues(
      { secretCount: 42, label: "ok" },
      [
        { name: "secretCount", sensitive: true },
        { name: "label", sensitive: false },
      ],
      false
    );

    expect(out).toEqual({ secretCount: "[REDACTED]", label: "ok" });
  });

  it("does not mutate the input values object (returns a new object)", () => {
    // Defensive contract: the helper must not mutate its input. The same
    // input may be reused by callers (e.g., webhook payload + audit row
    // generated from the same iteration values).
    const input = { apiKey: "secret123", username: "alice" };
    const inputCopy = { ...input };

    redactValues(input, schemaWithSensitiveApiKey, false);

    expect(input).toEqual(inputCopy);
  });
});

describe("who may read sensitive dataset values", () => {
  const withGrant = (area: string) => ({
    access: "USER",
    role: { rolePermissions: [{ area, canReadSensitive: true }] },
  });

  it("is a system administrator, or a role with the grant on that area", async () => {
    const { canReadSensitiveValues } = await import("./parameterRedaction");
    expect(
      canReadSensitiveValues({ access: "ADMIN" }, "TestCaseRestrictedFields")
    ).toBe(true);
    expect(
      canReadSensitiveValues(
        withGrant("TestCaseRestrictedFields"),
        "TestCaseRestrictedFields"
      )
    ).toBe(true);
  });

  it("is nobody else: no user, no role, the grant on another area", async () => {
    const { canReadSensitiveValues } = await import("./parameterRedaction");
    expect(canReadSensitiveValues(undefined, "TestCaseRestrictedFields")).toBe(
      false
    );
    expect(
      canReadSensitiveValues({ access: "USER" }, "TestCaseRestrictedFields")
    ).toBe(false);
    expect(
      canReadSensitiveValues(
        withGrant("TestRunResultRestrictedFields"),
        "TestCaseRestrictedFields"
      )
    ).toBe(false);
    expect(
      canReadSensitiveValues(
        {
          access: "PROJECTADMIN",
          role: {
            rolePermissions: [
              { area: "TestCaseRestrictedFields", canReadSensitive: false },
            ],
          },
        },
        "TestCaseRestrictedFields"
      )
    ).toBe(false);
  });
});

describe("a mask sent back by a viewer", () => {
  it("is found in a values map and nowhere else", async () => {
    const { hasMaskedValue, REDACTION_SENTINEL } =
      await import("./parameterRedaction");
    expect(hasMaskedValue({ user: "a", password: REDACTION_SENTINEL })).toBe(
      true
    );
    expect(hasMaskedValue({ user: "a", password: "real" })).toBe(false);
    expect(hasMaskedValue(null)).toBe(false);
    expect(hasMaskedValue([REDACTION_SENTINEL])).toBe(false);
    expect(hasMaskedValue(REDACTION_SENTINEL)).toBe(false);
  });

  it("is dropped so a merge keeps the stored value", async () => {
    const { withoutMaskedValues, REDACTION_SENTINEL } =
      await import("./parameterRedaction");
    const stored = { user: "alice", password: "s3cret" };
    const sent = { user: "alice-2", password: REDACTION_SENTINEL };
    expect({ ...stored, ...withoutMaskedValues(sent) }).toEqual({
      user: "alice-2",
      password: "s3cret",
    });
    expect(sent.password).toBe(REDACTION_SENTINEL);
  });
});
