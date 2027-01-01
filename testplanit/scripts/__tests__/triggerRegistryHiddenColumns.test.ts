import { describe, expect, it } from "vitest";

import { schema } from "~/zenstack/schema";

import { DEFAULT_DENYLIST, TRIGGER_REGISTRY } from "../trigger-registry";

type Argument = { value?: { kind?: string; value?: unknown } };
type Field = {
  omit?: boolean;
  relation?: unknown;
  attributes?: readonly { name: string; args?: readonly Argument[] }[];
};

const MODELS = schema.models as unknown as Record<
  string,
  { fields: Record<string, Field> }
>;

const literal = (argument: Argument | undefined) =>
  argument?.value?.kind === "literal" ? argument.value.value : undefined;

/** `@deny('read', true)`, alone or together with other operations. */
const neverReadable = (field: Field) =>
  (field.attributes ?? []).some(
    (attribute) =>
      attribute.name === "@deny" &&
      String(literal(attribute.args?.[0]) ?? "")
        .split(",")
        .some((operation) => ["read", "all"].includes(operation.trim())) &&
      literal(attribute.args?.[1]) === true
  );

const hidden = (field: Field) => field.omit === true || neverReadable(field);

const SECRET_NAME = /password|secret|token|credential|apikey|hash/i;

/** Audited columns with such a name that hold no secret. */
const NOT_A_SECRET = new Set([
  // The id of a token's row.
  "Groups.scimTokenId",
  "User.scimTokenId",
  // Fingerprints of content.
  "ImpactAnalysis.settingsHash",
  "RepositoryCaseCodePin.anchorHash",
  // Limits and prices counted in model tokens.
  "LlmFeatureConfig.maxTokens",
  "LlmProviderConfig.maxTokensPerRequest",
  "LlmProviderConfig.costPerInputToken",
  "LlmProviderConfig.costPerOutputToken",
  "LlmProviderConfig.defaultMaxTokens",
  "PromptConfigPrompt.maxOutputTokens",
  // Dates and flags.
  "User.emailTokenExpires",
  "User.passwordChangedAt",
  "User.mustChangePassword",
]);

/** The columns of each audited table that the trigger does not skip. */
function capturedColumns(): string[] {
  const captured: string[] = [];
  for (const entry of TRIGGER_REGISTRY) {
    const denylist = entry.denylist ?? DEFAULT_DENYLIST;
    const fields = MODELS[entry.table]?.fields ?? {};
    for (const [name, field] of Object.entries(fields)) {
      if (!field.relation && !denylist.includes(name)) {
        captured.push(`${entry.table}.${name}`);
      }
    }
  }
  return captured;
}

describe("trigger registry: columns the API never returns", () => {
  it("knows the model of every audited table but the relation tables", () => {
    const unknown = TRIGGER_REGISTRY.map((entry) => entry.table).filter(
      (table) => !table.startsWith("_") && !MODELS[table]
    );
    expect(unknown).toEqual([]);
  });

  it("reads which columns are hidden from the schema", () => {
    const user = MODELS.User.fields;
    expect(hidden(user.password)).toBe(true);
    expect(neverReadable(user.pendingEmailToken)).toBe(true);
    expect(hidden(user.pendingEmail)).toBe(false);
    expect(hidden(user.name)).toBe(false);
    expect(MODELS.WebhookConfig.fields.url.omit).toBe(true);
  });

  // The trigger reads the raw row, so a hidden column it is not told to skip
  // lands in the change log and from there in an audit entry.
  it("are on the denylist of every audited table that has one", () => {
    const field = (column: string) => {
      const [table, name] = column.split(".");
      return MODELS[table].fields[name];
    };
    expect(capturedColumns().filter((column) => hidden(field(column)))).toEqual(
      []
    );
  });

  // Some credentials are readable by the people who manage them, so the
  // schema does not hide them: their name is what marks them.
  it("are on the denylist when only their name says they hold a secret", () => {
    const named = capturedColumns().filter((column) =>
      SECRET_NAME.test(column.split(".")[1])
    );
    expect(named.filter((column) => !NOT_A_SECRET.has(column))).toEqual([]);
    expect(
      [...NOT_A_SECRET].filter((column) => !named.includes(column))
    ).toEqual([]);
  });
});
