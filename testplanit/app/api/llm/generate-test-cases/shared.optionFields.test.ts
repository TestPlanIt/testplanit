import type { DbClient } from "~/lib/zenstack";
import { describe, expect, it, vi } from "vitest";

import {
  EXPAND_BATCH_MAX_CASES,
  EXPAND_BATCH_SUMMARY_MAX_LENGTH,
  EXPAND_BATCH_TITLE_MAX_LENGTH,
  buildExpandUserPrompt,
  buildOutlineUserPrompt,
  buildSystemPrompt,
  buildUserPrompt,
  extractStreamedTestCases,
  fetchExistingCasesContext,
  optionFieldsOf,
  parseAndValidateTestCases,
  sanitizeExpandBatch,
  type IssueData,
  type TemplateData,
} from "./shared";

const issue: IssueData = {
  key: "PROJ-1",
  title: "Password reset",
  description: "A user can reset a forgotten password.",
  status: "Open",
};

// Sanity sorts first, Medium is the default: the pair that made every
// generated case look urgent.
const priority = {
  id: 2,
  name: "Priority",
  type: "Dropdown",
  required: false,
  options: ["Sanity", "Critical", "High", "Medium", "Low"],
};
const platforms = {
  id: 5,
  name: "Platforms",
  type: "Multi-Select",
  required: false,
  options: ["Web", "iOS", "Android"],
};
const template: TemplateData = {
  id: 1,
  name: "Functional",
  fields: [
    { id: 10, name: "Description", type: "Text Long", required: true },
    priority,
    platforms,
    { id: 11, name: "Steps", type: "Steps", required: false },
  ],
};
const withDefaults: TemplateData = {
  ...template,
  fields: template.fields.map((field) =>
    field.name === "Priority"
      ? { ...field, defaultOption: "Medium" }
      : field.name === "Platforms"
        ? { ...field, defaultOption: "Web" }
        : field
  ),
};

describe("buildExpandUserPrompt — the whole batch", () => {
  const outlines = [
    { title: "Reset with a valid link", summary: "The main path." },
    { title: "Expired link is refused", summary: "Link older than 30 min." },
    { title: "Link works once", summary: "A used link is refused." },
  ];

  it("lists every case and names the one being written", () => {
    const prompt = buildExpandUserPrompt(
      issue,
      outlines[2],
      { folderContext: 0 },
      undefined,
      { outlines, index: 2 }
    );

    expect(prompt).toContain(
      "ALL TEST CASES BEING GENERATED FOR THIS ISSUE (you are writing #3):"
    );
    expect(prompt).toContain("1. Reset with a valid link — The main path.");
    expect(prompt).toContain("3. Link works once — A used link is refused.");
    expect(prompt).toContain("Write only case #3.");
    expect(prompt.indexOf("ALL TEST CASES BEING GENERATED")).toBeLessThan(
      prompt.indexOf("TEST CASE TO GENERATE:")
    );
  });

  it("reaches a saved prompt through the existing-cases placeholder", () => {
    const prompt = buildExpandUserPrompt(
      issue,
      outlines[0],
      { folderContext: 0 },
      "ISSUE {{ISSUE_KEY}}{{EXISTING_CASES_SECTION}}",
      { outlines, index: 0 }
    );

    expect(prompt).toContain("(you are writing #1)");
    expect(prompt).toContain("2. Expired link is refused");
  });

  it("is the same prompt as before when no batch is given", () => {
    const prompt = buildExpandUserPrompt(issue, outlines[0], {
      folderContext: 0,
    });

    expect(prompt).not.toContain("ALL TEST CASES BEING GENERATED");
    expect(prompt).toContain('Title: "Reset with a valid link"');
  });
});

describe("sanitizeExpandBatch", () => {
  const entry = (n: number) => ({ title: `Case ${n}`, summary: `Sum ${n}` });

  it("keeps the list and the position", () => {
    expect(sanitizeExpandBatch([entry(1), entry(2)], 1)).toEqual({
      outlines: [entry(1), entry(2)],
      index: 1,
    });
  });

  it("puts each entry on one line and cuts long text", () => {
    const batch = sanitizeExpandBatch(
      [
        {
          title: `Line one\nline two ${"x".repeat(400)}`,
          summary: "y".repeat(900),
        },
      ],
      0
    )!;

    expect(batch.outlines[0].title).not.toContain("\n");
    expect(batch.outlines[0].title).toHaveLength(EXPAND_BATCH_TITLE_MAX_LENGTH);
    expect(batch.outlines[0].summary).toHaveLength(
      EXPAND_BATCH_SUMMARY_MAX_LENGTH
    );
  });

  it("keeps at most the first entries, and gives up on a position past them", () => {
    const many = Array.from({ length: EXPAND_BATCH_MAX_CASES + 5 }, (_, i) =>
      entry(i)
    );

    expect(sanitizeExpandBatch(many, 0)!.outlines).toHaveLength(
      EXPAND_BATCH_MAX_CASES
    );
    expect(sanitizeExpandBatch(many, EXPAND_BATCH_MAX_CASES)).toBeUndefined();
  });

  it.each([
    ["no list", undefined, 0],
    ["an empty list", [], 0],
    ["something that is not a list", "Case 1", 0],
    ["no position", [entry(1)], undefined],
    ["a position that is not a whole number", [entry(1)], 0.5],
    ["a negative position", [entry(1)], -1],
    ["a position past the end", [entry(1)], 1],
    ["an entry without a title", [entry(1), { summary: "s" }], 0],
    ["an entry that is not an object", [entry(1), null], 0],
  ])("is undefined for %s", (_name, batch, index) => {
    expect(sanitizeExpandBatch(batch, index)).toBeUndefined();
  });
});

describe("example cases — option field values", () => {
  function makeDb(rows: any[], options: { id: number; name: string }[]) {
    const fieldOptionsFindMany = vi.fn(async () => options);
    return {
      fieldOptionsFindMany,
      db: {
        repositoryCases: { findMany: vi.fn(async () => rows) },
        repositoryFolders: { findMany: vi.fn(async () => []) },
        fieldOptions: { findMany: fieldOptionsFindMany },
      } as unknown as DbClient,
    };
  }

  const row = (id: number, name: string, values: any[]) => ({
    id,
    name,
    folderId: 3,
    template: { templateName: "Functional" },
    caseFieldValues: values,
    steps: [],
  });

  it("names the template's option fields from the option ids the case stores", async () => {
    const { db, fieldOptionsFindMany } = makeDb(
      [
        row(1, "Reset with a valid link", [
          { fieldId: 2, value: 104 },
          { fieldId: 5, value: [201, 202] },
          // A dropdown of another template: not this template's field.
          { fieldId: 99, value: 900 },
        ]),
        row(2, "Expired link", [{ fieldId: 2, value: 105 }]),
      ],
      [
        { id: 104, name: "Medium" },
        { id: 105, name: "Low" },
        { id: 201, name: "Web" },
        { id: 202, name: "iOS" },
      ]
    );

    const cases = await fetchExistingCasesContext(
      db,
      7,
      { folderId: 3 },
      5000,
      "full",
      { optionFields: optionFieldsOf(template) }
    );

    expect(cases[0].fieldValues).toEqual({
      Priority: "Medium",
      Platforms: ["Web", "iOS"],
    });
    expect(cases[1].fieldValues).toEqual({ Priority: "Low" });
    // One query for the whole batch of rows, and only for this template's fields.
    expect(fieldOptionsFindMany).toHaveBeenCalledTimes(1);
    expect(fieldOptionsFindMany).toHaveBeenCalledWith({
      where: { id: { in: [104, 201, 202, 105] } },
      select: { id: true, name: true },
    });
  });

  it("leaves out a value that is no longer one of the field's options", async () => {
    const { db } = makeDb(
      [
        row(1, "Old case", [
          { fieldId: 2, value: 150 },
          { fieldId: 5, value: [201, 250] },
        ]),
      ],
      [
        { id: 150, name: "Blocker" },
        { id: 201, name: "Web" },
        { id: 250, name: "Windows Phone" },
      ]
    );

    const cases = await fetchExistingCasesContext(
      db,
      7,
      { folderId: 3 },
      5000,
      "full",
      { optionFields: optionFieldsOf(template) }
    );

    expect(cases[0].fieldValues).toEqual({ Platforms: ["Web"] });
  });

  it("asks for no option names without option fields, or for titles only", async () => {
    const rows = [row(1, "Case", [{ fieldId: 2, value: 104 }])];
    const plain = makeDb(rows, []);
    const names = makeDb(rows, []);

    const cases = await fetchExistingCasesContext(
      plain.db,
      7,
      { folderId: 3 },
      5000
    );
    await fetchExistingCasesContext(
      names.db,
      7,
      { folderId: 3 },
      5000,
      "names",
      {
        optionFields: optionFieldsOf(template),
      }
    );

    expect(cases[0]).not.toHaveProperty("fieldValues");
    expect(plain.fieldOptionsFindMany).not.toHaveBeenCalled();
    expect(names.fieldOptionsFindMany).not.toHaveBeenCalled();
  });

  it("counts the values against the example budget", async () => {
    const values = [{ fieldId: 5, value: [201, 202, 203] }];
    const options = [
      { id: 201, name: "Web" },
      { id: 202, name: "iOS" },
      { id: 203, name: "Android" },
    ];
    // "Case" + "Functional" is 4 tokens; the Fields line takes it past 5.
    const withValues = await fetchExistingCasesContext(
      makeDb([row(1, "Case", values)], options).db,
      7,
      { folderId: 3 },
      5,
      "full",
      { optionFields: optionFieldsOf(template) }
    );
    const without = await fetchExistingCasesContext(
      makeDb([row(1, "Case", values)], options).db,
      7,
      { folderId: 3 },
      5
    );

    expect(without).toHaveLength(1);
    expect(withValues).toHaveLength(0);
  });

  it("prints a Fields line for a case that has values, and none otherwise", () => {
    const prompt = buildUserPrompt(issue, {
      folderContext: 3,
      existingTestCases: [
        {
          name: "Reset with a valid link",
          template: "Functional",
          description: "Main path.",
          fieldValues: { Priority: "Medium", Platforms: ["Web", "iOS"] },
          steps: [{ step: "Open the link", expectedResult: "Form shown" }],
        },
        { name: "Expired link", template: "Functional" },
      ],
    });

    expect(prompt).toContain(
      "1. Reset with a valid link\n   Description: Main path.\n   Fields: Priority: Medium; Platforms: Web, iOS\n   Steps:"
    );
    expect(prompt.match(/Fields:/g)).toHaveLength(1);
  });

  it("lists only Dropdown and Multi-Select fields that carry options", () => {
    expect(
      optionFieldsOf({
        ...template,
        fields: [
          ...template.fields,
          { id: 20, name: "Empty", type: "Dropdown", required: false },
          {
            id: 21,
            name: "Flag",
            type: "Checkbox",
            required: false,
            options: ["Yes"],
          },
        ],
      }).map((field) => field.name)
    ).toEqual(["Priority", "Platforms"]);
  });
});

describe("the default option stands in, not the first option", () => {
  const exampleOf = (t: TemplateData) =>
    buildSystemPrompt(t, { folderContext: 0 }, "few", false);

  it("shows the default option in the example JSON", () => {
    const prompt = exampleOf(withDefaults);

    expect(prompt).toContain('"Priority": "Medium"');
    expect(prompt).not.toContain('"Priority": "Sanity"');
    expect(prompt).toMatch(/"Platforms": \[\s*"Web"\s*\]/);
  });

  it("shows the first option for a field without a default", () => {
    const prompt = exampleOf(template);

    expect(prompt).toContain('"Priority": "Sanity"');
    expect(prompt).toMatch(
      /"Platforms": \[\s*"Web",\s*"iOS",\s*"Android"\s*\]/
    );
  });

  it("ignores a default that is not one of the field's options", () => {
    const prompt = exampleOf({
      ...template,
      fields: template.fields.map((field) =>
        field.name === "Priority"
          ? { ...field, defaultOption: "Urgent" }
          : field
      ),
    });

    expect(prompt).toContain('"Priority": "Sanity"');
  });

  const response = (priorityValue: string) =>
    JSON.stringify({
      testCases: [
        {
          id: "tc_1",
          name: "Reset with a valid link",
          fieldValues: { Description: "Main path.", Priority: priorityValue },
        },
      ],
    });

  it("replaces a value that matches no option with the default", () => {
    const { testCases } = parseAndValidateTestCases(
      response("Urgent"),
      withDefaults,
      issue
    );

    expect(testCases[0].fieldValues.Priority).toBe("Medium");
  });

  it("leaves the field empty when it has no default", () => {
    const { testCases } = parseAndValidateTestCases(
      response("Urgent"),
      template,
      issue
    );

    expect(testCases[0].fieldValues).not.toHaveProperty("Priority");
    expect(testCases[0].fieldValues.Description).toBe("Main path.");
  });

  it("still maps a value that only differs in case", () => {
    const { testCases } = parseAndValidateTestCases(
      response("low"),
      withDefaults,
      issue
    );

    expect(testCases[0].fieldValues.Priority).toBe("Low");
  });

  it("applies the same rule to cases read from a stream", () => {
    const streamed = extractStreamedTestCases(
      response("Urgent"),
      withDefaults,
      0
    );
    const withoutDefault = extractStreamedTestCases(
      response("Urgent"),
      template,
      0
    );

    expect(streamed[0].fieldValues.Priority).toBe("Medium");
    expect(withoutDefault[0].fieldValues).not.toHaveProperty("Priority");
  });

  it("builds the placeholder case from defaults, leaving other option fields empty", () => {
    const { testCases } = parseAndValidateTestCases(
      "Sorry, I cannot produce test cases for this issue.",
      {
        ...template,
        fields: template.fields.map((field) =>
          field.name === "Priority"
            ? { ...field, defaultOption: "Medium" }
            : field
        ),
      },
      issue
    );

    expect(testCases).toHaveLength(1);
    expect(testCases[0].id).toBe("fallback_tc_1");
    expect(testCases[0].fieldValues.Priority).toBe("Medium");
    expect(testCases[0].fieldValues).not.toHaveProperty("Platforms");
    expect(testCases[0].fieldValues.Description).toBe("To be determined");
  });
});

describe("an issue without a priority says so", () => {
  const context = { folderContext: 0 };
  const outline = { title: "Reset with a valid link", summary: "Main path." };
  const base = "STATUS {{ISSUE_STATUS}}{{ISSUE_PRIORITY}}";

  it.each([
    ["single-shot prompt", buildUserPrompt(issue, context)],
    [
      "single-shot prompt from a saved template",
      buildUserPrompt(issue, context, base),
    ],
    ["outline prompt", buildOutlineUserPrompt(issue, context)],
    ["expand prompt", buildExpandUserPrompt(issue, outline, context)],
    [
      "expand prompt from a saved template",
      buildExpandUserPrompt(issue, outline, context, base),
    ],
  ])("in the %s", (_name, prompt) => {
    expect(prompt).toContain("Open | PRIORITY: not set");
  });

  it("prints the priority the issue has", () => {
    const high = { ...issue, priority: "High" };

    expect(buildUserPrompt(high, context)).toContain("Open | PRIORITY: High");
    expect(buildExpandUserPrompt(high, outline, context, base)).toBe(
      "STATUS Open | PRIORITY: High"
    );
  });
});
