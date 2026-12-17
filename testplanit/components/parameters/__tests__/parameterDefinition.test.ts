import { describe, expect, it } from "vitest";
import {
  parameterDefinitionPayload,
  type ParameterDefinitionValues,
} from "../parameterDefinition";

const form = (values: Partial<ParameterDefinitionValues>) =>
  parameterDefinitionPayload({
    type: "STRING",
    defaultValue: "",
    required: false,
    sensitive: false,
    selectSource: "inline",
    allowedValuesText: "",
    lookupDataSetId: null,
    ...values,
  });

describe("parameterDefinitionPayload", () => {
  it("stores a default in the parameter's own type", () => {
    const stored = (values: Partial<ParameterDefinitionValues>) => {
      const result = form(values);
      return result.ok ? result.payload.defaultValue : result.error;
    };
    expect(stored({ type: "INTEGER", defaultValue: "5" })).toBe(5);
    expect(stored({ type: "BOOLEAN", defaultValue: "false" })).toBe(false);
    expect(stored({ type: "STRING", defaultValue: "5" })).toBe("5");
    expect(stored({ defaultValue: "" })).toBeNull();
  });

  it("clears what does not apply to the type", () => {
    const result = form({
      type: "STRING",
      allowedValuesText: "a\nb",
      lookupDataSetId: 4,
    });
    expect(result.ok && result.payload).toMatchObject({
      allowedValuesJson: null,
      lookupDataSetId: null,
    });
  });

  it("says what a SELECT is missing", () => {
    expect(form({ type: "SELECT" })).toEqual({
      ok: false,
      error: "automation.settings.errors.paramValuesRequired",
    });
    expect(form({ type: "SELECT", selectSource: "lookup" })).toEqual({
      ok: false,
      error: "parameters.assignSharedSelectDatasetFirst",
    });
    expect(
      form({ type: "SELECT", allowedValuesText: "a\nb", defaultValue: "c" })
    ).toEqual({
      ok: false,
      error: "automation.settings.errors.paramDefaultNotInValues",
    });
  });

  it("sends a masked default back as it is", () => {
    const result = form({ type: "INTEGER", defaultValue: "[REDACTED]" });
    expect(result.ok && result.payload.defaultValue).toBe("[REDACTED]");
  });
});
