import { describe, expect, it, vi } from "vitest";
import { linkStepReferencesOnWrite } from "./stepReferenceWrites";

const reader = () => ({
  steps: { findMany: vi.fn(async () => [{ testCaseId: 7 }]) },
  testCaseParameter: {
    findMany: vi.fn(async () => [{ testCaseId: 7, name: "user" }]),
  },
});
const references = (value: unknown) =>
  JSON.stringify(value).match(/"parameterMention"/g)?.length ?? 0;

describe("linkStepReferencesOnWrite", () => {
  it.each([
    ["a create", { data: { testCaseId: 7, step: "Log in as @user" } }],
    [
      "a create through the relation",
      { data: { testCase: { connect: { id: 7 } }, step: "Log in as @user" } },
    ],
    ["a list", { data: [{ testCaseId: 7, step: "Log in as @user" }] }],
    ["an update", { where: { id: 3 }, data: { step: "Log in as @user" } }],
  ])("links the case's parameters in %s", async (_name, args) => {
    await linkStepReferencesOnWrite(args, reader());
    expect(references(args)).toBe(1);
  });

  it("leaves documents, other text and cases without parameters alone", async () => {
    const document = JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "@user" }] },
      ],
    });
    const args = {
      data: { testCaseId: 7, step: document, expectedResult: "plain" },
    };
    const client = reader();
    await linkStepReferencesOnWrite(args, client);
    expect(args.data.step).toBe(document);
    expect(client.testCaseParameter.findMany).not.toHaveBeenCalled();

    const other = { data: { testCaseId: 8, step: "Hi @user" } };
    await linkStepReferencesOnWrite(other, reader());
    expect(other.data.step).toBe("Hi @user");
  });
});
