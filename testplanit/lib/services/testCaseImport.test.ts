import { describe, expect, it, vi } from "vitest";

const auditedTransactionMock = vi.hoisted(() => vi.fn());

vi.mock("~/lib/audit/auditedTransaction", () => ({
  auditedTransaction: auditedTransactionMock,
}));

vi.mock("~/lib/services/reviewGate", () => ({
  resolveCreateStateRemap: vi.fn(async () => null),
}));

import { createQuerySchemaFactory } from "@zenstackhq/orm";
import {
  ImportInputSchema,
  persistGeneratedTestCases,
} from "~/lib/services/testCaseImport";
import { schema as zenstackSchema } from "~/zenstack/schema";

/**
 * Server actions and JSON bodies do NOT deliver `undefined` values: React's
 * flight deserializer and JSON.stringify both DELETE undefined-valued keys,
 * so an unset form field arrives as a MISSING key. zod 4.4+ rejects missing
 * keys on bare `z.any()` properties ("expected nonoptional"), which is why
 * every `z.any()`/`z.unknown()` property in this schema must be `.optional()`.
 * A JSON round-trip reproduces the wire shape exactly.
 */
function wire<T>(payload: T): T {
  return JSON.parse(JSON.stringify(payload));
}

function buildInput() {
  return {
    projectId: 1,
    projectName: "Project",
    repositoryId: 1,
    folderId: 1,
    folderName: "Folder",
    templateId: 1,
    templateName: "Template",
    stateId: 1,
    stateName: "Draft",
    maxOrder: 0,
    autoGenerateTags: false,
    source: "MANUAL" as const,
    testCases: [
      {
        id: "case-1",
        name: "Case with unset optional fields",
        fieldValues: {},
        // An unset dropdown (no default option) reaches the client payload as
        // undefined — both here and in versionFieldValues.
        fieldValuesById: { "2": undefined, "4": "filled" },
        versionFieldValues: [
          { field: "Priority", value: undefined },
          { field: "Description", value: "filled" },
        ],
        estimate: undefined,
        automated: false,
        tagIds: [],
        issueIds: [],
        versionTags: [],
        versionIssues: [],
        attachments: [],
        steps: [{ step: undefined, expectedResult: undefined }],
        parameters: undefined,
        datasetRows: undefined,
      },
    ],
    fieldMappings: [],
  };
}

describe("ImportInputSchema", () => {
  it("accepts a payload whose unset fields were dropped by wire serialization", () => {
    const sent = wire(buildInput());

    // Sanity: the round-trip must actually delete the undefined-valued keys,
    // otherwise this test no longer covers the wire shape.
    expect("value" in sent.testCases[0].versionFieldValues[0]).toBe(false);
    expect("2" in sent.testCases[0].fieldValuesById).toBe(false);
    expect("step" in sent.testCases[0].steps[0]).toBe(false);
    expect("estimate" in sent.testCases[0]).toBe(false);

    const result = ImportInputSchema.safeParse(sent);
    expect(result.error?.issues ?? []).toEqual([]);
    expect(result.success).toBe(true);
  });

  it("accepts the same payload with undefined values still present (in-memory callers)", () => {
    const result = ImportInputSchema.safeParse(buildInput());
    expect(result.success).toBe(true);
  });
});

describe("persistGeneratedTestCases input validation", () => {
  it("reports pathed field errors instead of only the generic message", async () => {
    const bad = wire(buildInput()) as any;
    bad.folderId = "not-a-number";

    const result = await persistGeneratedTestCases(bad, {
      userId: "u1",
      userName: "User",
    });

    expect(result.status).toBe("error");
    expect(result.message).toBe("Invalid input data");
    expect(result.errors[0]).toMatch(/^folderId: /);
  });
});

/**
 * Version 1 of an imported case has to equal the case as imported — the
 * version page and every "as executed" view read the snapshot, not the case.
 * Three ways it used to disagree (#600):
 *   - steps passed as a serialized Tiptap document were wrapped as literal
 *     text in the snapshot while the Steps rows got the parsed document;
 *   - tags resolved to ids by the caller (what bulk-create does) never
 *     reached the snapshot, which recorded `[]`;
 *   - the same for issues linked by id.
 */
describe("persistGeneratedTestCases version 1 snapshot", () => {
  const RICH_STEP = JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Click" }] },
    ],
  });
  const RICH_RESULT = JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Opens" }] },
    ],
  });

  function stubTx(captured: {
    version?: any;
    steps?: any;
    fieldVersionValues?: any;
  }) {
    return {
      issue: {
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async (): Promise<any[]> => []),
      },
      tags: { upsert: vi.fn() },
      repositoryFolders: {
        findUnique: vi.fn(),
        update: vi.fn(),
        create: vi.fn(),
      },
      workflows: { findUnique: vi.fn(async () => null) },
      repositoryCases: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async () => ({ id: 500 })),
        update: vi.fn(async () => ({ id: 500 })),
      },
      repositoryCaseIssue: {
        createMany: vi.fn(async () => ({ count: 1 })),
        findMany: vi.fn(async () => [
          { issue: { id: 77, name: "BUG-1", externalId: "EXT-77" } },
        ]),
      },
      repositoryCaseTag: {
        createMany: vi.fn(async () => ({ count: 2 })),
        findMany: vi.fn(async () => [
          { tag: { name: "smoke" } },
          { tag: { name: "auth" } },
        ]),
      },
      attachments: { create: vi.fn() },
      repositoryCaseVersions: {
        create: vi.fn(async ({ data }: any) => {
          captured.version = data;
          return { id: 900 };
        }),
      },
      caseFieldValues: { createMany: vi.fn() },
      // The restricted fields, as the database has them.
      caseFields: { findMany: vi.fn(async (): Promise<any[]> => []) },
      caseFieldVersionValues: {
        createMany: vi.fn(async ({ data }: any) => {
          captured.fieldVersionValues = data;
        }),
      },
      steps: {
        createMany: vi.fn(async ({ data }: any) => {
          captured.steps = data;
        }),
      },
      testCaseParameter: { createMany: vi.fn() },
      dataSet: { create: vi.fn() },
      dataSetVersion: { create: vi.fn() },
      dataSetRow: { createMany: vi.fn() },
      $executeRawUnsafe: vi.fn(async () => 0),
    };
  }

  async function importOneCase() {
    const captured: {
      version?: any;
      steps?: any;
      fieldVersionValues?: any;
    } = {};
    auditedTransactionMock.mockImplementationOnce(async (fn: any) =>
      fn(stubTx(captured))
    );

    const result = await persistGeneratedTestCases(
      {
        projectId: 1,
        projectName: "Project",
        repositoryId: 1,
        folderId: 1,
        folderName: "Folder",
        templateId: 1,
        templateName: "Template",
        stateId: 1,
        stateName: "Draft",
        maxOrder: 0,
        // bulk-create's exact shape: tags/issues already resolved to ids, so
        // nothing hands the importer a name list to snapshot.
        autoGenerateTags: false,
        source: "MANUAL",
        testCases: [
          {
            id: "case-1",
            name: "Imported case",
            fieldValues: {},
            tagIds: [10, 11],
            issueIds: [77],
            steps: [{ step: RICH_STEP, expectedResult: RICH_RESULT }],
          },
        ],
        fieldMappings: [],
      } as any,
      { userId: "u1", userName: "User" }
    );

    expect(result.status).toBe("success");
    expect(result.errors).toEqual([]);
    return captured;
  }

  describe("for an author without Add/Edit on Issues", () => {
    const importInput = (extra: Record<string, unknown>, issueIds?: number[]) =>
      ({
        projectId: 1,
        projectName: "Project",
        repositoryId: 1,
        folderId: 1,
        folderName: "Folder",
        templateId: 1,
        templateName: "Template",
        stateId: 1,
        stateName: "Draft",
        maxOrder: 0,
        autoGenerateTags: false,
        source: "MANUAL",
        testCases: [
          { id: "case-1", name: "Imported case", fieldValues: {}, issueIds },
        ],
        fieldMappings: [],
        ...extra,
      }) as any;
    const author = { userId: "u1", userName: "User", mayEditIssues: false };

    function issueTx() {
      const tx = stubTx({}) as ReturnType<typeof stubTx> & {
        issue: {
          findFirst: ReturnType<typeof vi.fn>;
          findMany: ReturnType<typeof vi.fn>;
          upsert: ReturnType<typeof vi.fn>;
          findUnique: ReturnType<typeof vi.fn>;
        };
      };
      tx.issue = {
        findFirst: vi.fn(async () => null),
        findMany: vi.fn(async () => []),
        upsert: vi.fn(),
        findUnique: vi.fn(async () => null),
      };
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));
      return tx;
    }

    it("leaves off the issues a case names, keeping the requirements among them", async () => {
      const tx = issueTx();
      // 78 is a requirement; no named issue belongs to another project.
      tx.issue.findMany.mockImplementation(async ({ where }: any) =>
        where.isRequirement ? [{ id: 78 }] : []
      );

      const result = await persistGeneratedTestCases(
        importInput({}, [77, 78]),
        author
      );

      expect(result.status).toBe("success");
      expect(tx.issue.findMany).toHaveBeenCalledWith({
        where: { id: { in: [77, 78] }, isRequirement: true },
        select: { id: true },
      });
      expect(tx.repositoryCaseIssue.createMany).toHaveBeenCalledWith({
        data: [{ caseId: 500, issueId: 78 }],
        skipDuplicates: true,
      });
    });

    it("creates no issue for the source the cases were generated from", async () => {
      const tx = issueTx();

      const result = await persistGeneratedTestCases(
        importInput({
          issue: {
            externalId: "10001",
            integrationId: 4,
            issueKey: "PROJ-1",
            title: "Login",
          },
        }),
        author
      );

      expect(result.status).toBe("success");
      expect(tx.issue.upsert).not.toHaveBeenCalled();
      expect(tx.issue.findFirst).toHaveBeenCalledWith({
        where: {
          externalId: "10001",
          integrationId: 4,
          isRequirement: true,
          isDeleted: false,
        },
        select: { id: true, name: true, externalId: true },
      });
      expect(tx.repositoryCaseIssue.createMany).not.toHaveBeenCalled();
    });

    it("still links a source that is kept as a requirement", async () => {
      const tx = issueTx();
      tx.issue.findFirst.mockResolvedValue({
        id: 55,
        name: "PROJ-1",
        externalId: "10001",
      });

      await persistGeneratedTestCases(
        importInput({
          issue: {
            externalId: "10001",
            integrationId: 4,
            issueKey: "PROJ-1",
            title: "Login",
          },
        }),
        author
      );

      expect(tx.issue.upsert).not.toHaveBeenCalled();
      expect(tx.repositoryCaseIssue.createMany).toHaveBeenCalledWith({
        data: [{ caseId: 500, issueId: 55 }],
        skipDuplicates: true,
      });
    });
  });

  describe("a case created from a staged case", () => {
    const STAGED_AT = new Date("2026-10-30T09:15:00Z");

    function stagedTx(captured: { version?: any; created?: any }) {
      const tx = stubTx(captured) as ReturnType<typeof stubTx> & {
        caseDraft: {
          findFirst: ReturnType<typeof vi.fn>;
          update: ReturnType<typeof vi.fn>;
        };
      };
      tx.repositoryCases.create = vi.fn(async (args?: any) => {
        captured.created = args?.data;
        return { id: 500 };
      });
      tx.caseDraft = {
        findFirst: vi.fn(async () => ({ id: "draft-1", createdAt: STAGED_AT })),
        update: vi.fn(async () => ({ id: "draft-1" })),
      };
      return tx;
    }

    function stagedInput(stagedDraftId: string) {
      return {
        projectId: 1,
        projectName: "Project",
        repositoryId: 1,
        folderId: 1,
        folderName: "Folder",
        templateId: 1,
        templateName: "Template",
        stateId: 1,
        stateName: "Draft",
        maxOrder: 0,
        autoGenerateTags: false,
        source: "MANUAL",
        testCases: [
          { id: "case-1", name: "Staged case", fieldValues: {}, stagedDraftId },
        ],
        fieldMappings: [],
      } as any;
    }

    it("records when it was staged and retires the author's staged case in the same transaction", async () => {
      const captured: { version?: any; created?: any } = {};
      const tx = stagedTx(captured);
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));

      const result = await persistGeneratedTestCases(stagedInput("draft-1"), {
        userId: "u1",
        userName: "User",
      });

      expect(result.status).toBe("success");
      expect(result.results[0]).toMatchObject({
        status: "success",
        caseId: 500,
      });
      expect(tx.caseDraft.findFirst).toHaveBeenCalledWith({
        where: { id: "draft-1", userId: "u1", isSaved: true, isDeleted: false },
        select: { id: true, createdAt: true },
      });
      expect(captured.created.stagedAt).toEqual(STAGED_AT);
      expect(tx.caseDraft.update).toHaveBeenCalledTimes(1);
      const update = tx.caseDraft.update.mock.calls[0][0];
      expect(update.where).toEqual({ id: "draft-1" });
      expect(update.data).toMatchObject({
        isDeleted: true,
        deletedById: "u1",
        caseId: 500,
      });
      expect(update.data.deletedAt).toBeInstanceOf(Date);
    });

    it("fails the case, without creating it, when the staged case is not the author's live one", async () => {
      const captured: { version?: any; created?: any } = {};
      const tx = stagedTx(captured);
      tx.caseDraft.findFirst = vi.fn(async () => null);
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));

      const result = await persistGeneratedTestCases(stagedInput("gone"), {
        userId: "u1",
        userName: "User",
      });

      expect(result.importedCount).toBe(0);
      expect(result.results[0]).toMatchObject({ status: "error" });
      expect(result.results[0].error).toMatch(/no longer exists/);
      expect(tx.repositoryCases.create).not.toHaveBeenCalled();
      expect(tx.caseDraft.update).not.toHaveBeenCalled();
    });

    it("leaves stagedAt unset and touches no staged case for an ordinary create", async () => {
      const captured: { version?: any; created?: any } = {};
      const tx = stagedTx(captured);
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));
      const input = stagedInput("unused");
      delete input.testCases[0].stagedDraftId;

      const result = await persistGeneratedTestCases(input, {
        userId: "u1",
        userName: "User",
      });

      expect(result.status).toBe("success");
      expect(captured.created).not.toHaveProperty("stagedAt");
      expect(tx.caseDraft.findFirst).not.toHaveBeenCalled();
      expect(tx.caseDraft.update).not.toHaveBeenCalled();
    });
  });

  describe("field values keyed by field id", () => {
    const inputWithFieldValues = (fieldValuesById: Record<string, unknown>) =>
      ({
        projectId: 1,
        projectName: "Project",
        repositoryId: 1,
        folderId: 1,
        folderName: "Folder",
        templateId: 1,
        templateName: "Template",
        stateId: 1,
        stateName: "Draft",
        maxOrder: 0,
        autoGenerateTags: false,
        source: "MANUAL",
        testCases: [
          {
            id: "case-1",
            name: "Imported case",
            fieldValues: {},
            fieldValuesById,
          },
        ],
        fieldMappings: [],
      }) as any;

    it("reads a key the same way for the restricted-field check and for the write", async () => {
      const tx = stubTx({});
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));

      await persistGeneratedTestCases(
        inputWithFieldValues({
          "12": "kept",
          "12x": "dropped",
          " 13": "dropped",
        }),
        { userId: "u1", userName: "User", canEditRestrictedFields: false }
      );

      // The lock list is asked about field 12 only, and only field 12 is written.
      expect(tx.caseFields.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: { in: [12] } }),
        })
      );
      const written = (tx.caseFieldValues.createMany as any).mock.calls.flatMap(
        ([args]: any) => args.data
      );
      expect(written.map((row: any) => row.fieldId)).toEqual([12]);
    });
  });

  describe("a case that names an issue", () => {
    const inputWithIssues = (issueIds: number[]) =>
      ({
        projectId: 1,
        projectName: "Project",
        repositoryId: 1,
        folderId: 1,
        folderName: "Folder",
        templateId: 1,
        templateName: "Template",
        stateId: 1,
        stateName: "Draft",
        maxOrder: 0,
        autoGenerateTags: false,
        source: "MANUAL",
        testCases: [
          { id: "case-1", name: "Imported case", fieldValues: {}, issueIds },
        ],
        fieldMappings: [],
      }) as any;

    it("asks which of the named issues were written for another project", async () => {
      const tx = stubTx({});
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));

      await persistGeneratedTestCases(inputWithIssues([77, 78, 77]), {
        userId: "u1",
        userName: "User",
      });

      expect(tx.issue.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: [77, 78] },
          integrationId: null,
          AND: [{ projectId: { not: null } }, { projectId: { not: 1 } }],
        },
        select: { id: true },
      });
    });

    it("creates nothing for a case that names one of them", async () => {
      const tx = stubTx({});
      tx.issue.findMany = vi.fn(async () => [{ id: 78 }]);
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));

      const result = await persistGeneratedTestCases(
        inputWithIssues([77, 78]),
        { userId: "u1", userName: "User" }
      );

      expect(result.importedCount).toBe(0);
      expect(result.results[0]).toMatchObject({
        status: "error",
        error: "The case names an issue of another project.",
      });
      expect(tx.repositoryCases.create).not.toHaveBeenCalled();
      expect(tx.repositoryCaseIssue.createMany).not.toHaveBeenCalled();
    });
  });

  describe("a step that names a shared step group", () => {
    const inputWithGroups = (groupIds: number[]) =>
      ({
        projectId: 1,
        projectName: "Project",
        repositoryId: 1,
        folderId: 1,
        folderName: "Folder",
        templateId: 1,
        templateName: "Template",
        stateId: 1,
        stateName: "Draft",
        maxOrder: 0,
        autoGenerateTags: false,
        source: "MANUAL",
        testCases: [
          {
            id: "case-1",
            name: "Imported case",
            fieldValues: {},
            steps: groupIds.map((sharedStepGroupId) => ({
              step: RICH_STEP,
              expectedResult: RICH_RESULT,
              sharedStepGroupId,
            })),
          },
        ],
        fieldMappings: [],
      }) as any;

    function groupTx(captured: { steps?: any }, projectGroupIds: number[]) {
      const tx = stubTx(captured) as ReturnType<typeof stubTx> & {
        sharedStepGroup: { findMany: ReturnType<typeof vi.fn> };
      };
      tx.sharedStepGroup = {
        findMany: vi.fn(async () => projectGroupIds.map((id) => ({ id }))),
      };
      return tx;
    }

    it("asks only for groups of the project that are not deleted", async () => {
      const tx = groupTx({}, [5]);
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));

      await persistGeneratedTestCases(inputWithGroups([5, 5]), {
        userId: "u1",
        userName: "User",
      });

      expect(tx.sharedStepGroup.findMany).toHaveBeenCalledWith({
        where: { id: { in: [5] }, projectId: 1, isDeleted: false },
        select: { id: true },
      });
    });

    it("keeps the link to a group of the project", async () => {
      const captured: { steps?: any } = {};
      auditedTransactionMock.mockImplementationOnce(async (fn: any) =>
        fn(groupTx(captured, [5]))
      );

      const result = await persistGeneratedTestCases(inputWithGroups([5]), {
        userId: "u1",
        userName: "User",
      });

      expect(result.errors).toEqual([]);
      expect(captured.steps[0].sharedStepGroupId).toBe(5);
    });

    it("creates nothing for a case that names a group of another project", async () => {
      const captured: { steps?: any } = {};
      const tx = groupTx(captured, [5]);
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));

      const result = await persistGeneratedTestCases(inputWithGroups([5, 6]), {
        userId: "u1",
        userName: "User",
      });

      expect(result.importedCount).toBe(0);
      expect(result.results[0]).toMatchObject({
        status: "error",
        error: "A step names a shared step group that is not in this project.",
      });
      expect(tx.repositoryCases.create).not.toHaveBeenCalled();
      expect(captured.steps).toBeUndefined();
    });

    it("reads no group when no step names one", async () => {
      const tx = groupTx({}, []);
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));

      await persistGeneratedTestCases(inputWithGroups([]), {
        userId: "u1",
        userName: "User",
      });

      expect(tx.sharedStepGroup.findMany).not.toHaveBeenCalled();
    });
  });

  it("snapshots the target folder's real name, not the caller's placeholder", async () => {
    const captured: { version?: any } = {};
    auditedTransactionMock.mockImplementationOnce(async (fn: any) => {
      const tx = stubTx(captured);
      tx.repositoryFolders.findUnique = vi.fn(async () => ({
        name: "Manage my groups",
      }));
      return fn(tx);
    });

    const result = await persistGeneratedTestCases(
      {
        projectId: 1,
        projectName: "Project",
        repositoryId: 1,
        folderId: 788,
        // The generate wizard passes a translated "Generated" label here.
        folderName: "Generated",
        templateId: 1,
        templateName: "Template",
        stateId: 1,
        stateName: "Draft",
        maxOrder: 0,
        autoGenerateTags: false,
        testCases: [{ id: "case-1", name: "Imported case", fieldValues: {} }],
        fieldMappings: [],
      } as any,
      { userId: "u1", userName: "User" }
    );

    expect(result.status).toBe("success");
    expect(captured.version.folderId).toBe(788);
    expect(captured.version.folderName).toBe("Manage my groups");
  });

  describe("custom field values on the name-keyed path", () => {
    const MAPPINGS = [
      {
        fieldName: "Priority",
        caseFieldId: 1,
        fieldType: "Dropdown",
        fieldOptions: [
          { id: 11, name: "Low" },
          { id: 12, name: "High", isDefault: true },
        ],
        isRequired: true,
      },
      {
        fieldName: "Regression",
        caseFieldId: 2,
        fieldType: "Checkbox",
        isChecked: true,
      },
      { fieldName: "Points", caseFieldId: 3, fieldType: "Integer" },
      {
        fieldName: "Secret",
        caseFieldId: 4,
        fieldType: "Text String",
        isRestricted: true,
      },
    ];

    // What the database says about field 4, whatever the request claims.
    const SECRET_FIELD = {
      id: 4,
      displayName: "Secret",
      defaultValue: null as string | null,
      isChecked: null,
      type: { type: "Text String" },
      fieldOptions: [],
    };

    async function importWith(
      fieldValues: Record<string, unknown>,
      opts: {
        strict?: boolean;
        canEditRestrictedFields?: boolean;
        mappings?: Array<Record<string, unknown>>;
        secretDefault?: string;
      } = {}
    ) {
      const tx = stubTx({});
      tx.caseFields.findMany = vi.fn(async () => [
        { ...SECRET_FIELD, defaultValue: opts.secretDefault ?? null },
      ]);
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));
      const result = await persistGeneratedTestCases(
        {
          ...buildInput(),
          fieldMappings: opts.mappings ?? MAPPINGS,
          strictFieldValues: opts.strict ?? true,
          testCases: [{ id: "a", name: "A", fieldValues, steps: [] }],
        } as any,
        {
          userId: "u1",
          userName: "User",
          canEditRestrictedFields: opts.canEditRestrictedFields,
        }
      );
      const written = (tx.caseFieldValues.createMany as any).mock.calls[0]?.[0]
        .data as Array<{ fieldId: number; value: unknown }> | undefined;
      return {
        result: result.results[0],
        values: Object.fromEntries(
          (written ?? []).map((w) => [w.fieldId, w.value])
        ),
      };
    }

    it("stores values in the UI's shape and fills template defaults", async () => {
      const { result, values } = await importWith({ Points: "5" });
      expect(result.status).toBe("success");
      // Priority: its default option. Regression: isChecked. Points: a number.
      expect(values).toEqual({ 1: 12, 2: true, 3: 5 });
    });

    it("stores a Checkbox sent as 'false' unchecked", async () => {
      const { values } = await importWith({
        Priority: "Low",
        Regression: "false",
      });
      expect(values[2]).toBe(false);
      expect(values[1]).toBe(11);
    });

    it("fails the case on a value the field cannot hold", async () => {
      const { result } = await importWith({ Points: "lots" });
      expect(result).toMatchObject({
        status: "error",
        error: "Custom field 'Points' expects a whole number.",
      });
    });

    it("fails the case when a required field has no value", async () => {
      const noDefault = MAPPINGS.map((m) =>
        m.fieldName === "Priority"
          ? { ...m, fieldOptions: [{ id: 11, name: "Low" }] }
          : m
      );
      const tx = stubTx({});
      auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));
      const result = await persistGeneratedTestCases(
        {
          ...buildInput(),
          fieldMappings: noDefault,
          strictFieldValues: true,
          testCases: [{ id: "a", name: "A", fieldValues: {}, steps: [] }],
        } as any,
        { userId: "u1", userName: "User" }
      );
      expect(result.results[0]).toMatchObject({
        status: "error",
        error: "Required custom field 'Priority' has no value.",
      });
    });

    it("refuses a restricted field from an author without permission", async () => {
      const { result } = await importWith(
        { Secret: "x" },
        { canEditRestrictedFields: false }
      );
      expect(result.status).toBe("error");
      expect(result.error).toMatch(/restricted/);
      const allowed = await importWith(
        { Secret: "x" },
        { canEditRestrictedFields: true }
      );
      expect(allowed.values[4]).toBe("x");
    });

    it("goes by the database, not by the request, for which fields are restricted", async () => {
      const { result } = await importWith(
        { Secret: "x" },
        {
          canEditRestrictedFields: false,
          mappings: MAPPINGS.map((mapping) => ({
            ...mapping,
            isRestricted: false,
          })),
        }
      );
      expect(result.status).toBe("error");
      expect(result.error).toMatch(/restricted/);
    });

    it("leaves a restricted field at its start for that author outside strict mode", async () => {
      const dropped = await importWith(
        { Secret: "x", Points: "5" },
        { strict: false, canEditRestrictedFields: false }
      );
      expect(dropped.result.status).toBe("success");
      expect(dropped.values[4]).toBeUndefined();
      expect(dropped.values[3]).toBe(5);

      const defaulted = await importWith(
        { Secret: "x" },
        { strict: false, canEditRestrictedFields: false, secretDefault: "low" }
      );
      expect(defaulted.values[4]).toBe("low");
    });

    it("lets that author send a restricted field at its default", async () => {
      const { result, values } = await importWith(
        { Secret: "low" },
        { canEditRestrictedFields: false, secretDefault: "low" }
      );
      expect(result.status).toBe("success");
      expect(values[4]).toBe("low");
    });

    it("drops an unusable value instead of failing outside strict mode", async () => {
      const { result, values } = await importWith(
        { Points: "lots" },
        { strict: false }
      );
      expect(result.status).toBe("success");
      expect(values[3]).toBeUndefined();
    });
  });

  it("undoes only the failing case and keeps the cases already created", async () => {
    // One interactive transaction holds the whole group. A failed statement
    // used to abort it, so later cases failed and COMMIT quietly rolled back
    // the ones reported as created; each case now runs in its own savepoint.
    const tx = stubTx({});
    tx.repositoryCases.create = vi
      .fn()
      .mockResolvedValueOnce({ id: 501 })
      .mockRejectedValueOnce(new Error("insert or update violates foreign key"))
      .mockResolvedValueOnce({ id: 503 });
    auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));

    const result = await persistGeneratedTestCases(
      {
        ...buildInput(),
        testCases: ["A", "B", "C"].map((name) => ({
          id: name,
          name,
          fieldValues: {},
          steps: [],
        })),
      } as any,
      { userId: "u1", userName: "User" }
    );

    expect(result.results.map((r: any) => [r.name, r.status])).toEqual([
      ["A", "success"],
      ["B", "error"],
      ["C", "success"],
    ]);
    expect(tx.$executeRawUnsafe.mock.calls.map((c: any[]) => c[0])).toEqual([
      "SAVEPOINT import_case",
      "RELEASE SAVEPOINT import_case",
      "SAVEPOINT import_case",
      "ROLLBACK TO SAVEPOINT import_case",
      "RELEASE SAVEPOINT import_case",
      "SAVEPOINT import_case",
      "RELEASE SAVEPOINT import_case",
    ]);
  });

  it("creates a new case even when a deleted case has the same name", async () => {
    // Restoring the deleted row brought back its old steps and versions, and
    // its version 1 collided with the new snapshot.
    const tx = stubTx({});
    (tx.repositoryCases as any).findFirst = vi.fn(async () => ({ id: 42 }));
    auditedTransactionMock.mockImplementationOnce(async (fn: any) => fn(tx));

    await persistGeneratedTestCases(
      {
        ...buildInput(),
        testCases: [{ id: "a", name: "Login", fieldValues: {}, steps: [] }],
      } as any,
      { userId: "u1", userName: "User" }
    );

    expect(tx.repositoryCases.update).not.toHaveBeenCalled();
    expect(tx.repositoryCases.create).toHaveBeenCalledTimes(1);
  });

  it("snapshots steps exactly as the Steps rows store them", async () => {
    const captured = await importOneCase();

    const parsedDoc = JSON.parse(RICH_STEP);
    const parsedResult = JSON.parse(RICH_RESULT);

    expect(captured.steps[0].step).toEqual(parsedDoc);
    expect(captured.version.steps).toEqual([
      { step: parsedDoc, expectedResult: parsedResult },
    ]);
  });

  it("snapshots the tags and issues actually linked to the case", async () => {
    const captured = await importOneCase();

    expect(captured.version.tags).toEqual(["smoke", "auth"]);
    expect(captured.version.issues).toEqual([
      { id: 77, name: "BUG-1", externalId: "EXT-77" },
    ]);
  });

  /**
   * A JSON body cannot carry NaN or Infinity, but React server actions do
   * (Flight tags them and the server restores them). TipTap leaves both in a
   * document when pasted HTML has a non-numeric `<ol start>` or table
   * `colwidth`, and ZenStack's JsonValue validator then rejects the whole
   * RepositoryCaseVersions.steps column ("expected string, received array at
   * data.steps"). The importer has to hand the columns what a JSON body would
   * have delivered.
   */
  it("stores NaN and Infinity from the server-action wire as null so the JSON columns validate", async () => {
    const pastedList = {
      type: "doc",
      content: [
        {
          type: "orderedList",
          attrs: { start: NaN },
          content: [
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "one" }] },
              ],
            },
          ],
        },
      ],
    };
    const pastedTable = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: {
                    colspan: 1,
                    rowspan: Infinity,
                    colwidth: [NaN],
                    style: null,
                  },
                  content: [
                    {
                      type: "paragraph",
                      content: [{ type: "text", text: "key" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const captured: { version?: any; steps?: any } = {};
    auditedTransactionMock.mockImplementationOnce(async (fn: any) =>
      fn(stubTx(captured))
    );
    const result = await persistGeneratedTestCases(
      {
        projectId: 1,
        projectName: "Project",
        repositoryId: 1,
        folderId: 1,
        folderName: "Folder",
        templateId: 1,
        templateName: "Template",
        stateId: 1,
        stateName: "Draft",
        maxOrder: 0,
        autoGenerateTags: false,
        source: "MANUAL",
        testCases: [
          {
            id: "case-1",
            name: "Pasted case",
            fieldValues: {},
            tagIds: [],
            issueIds: [],
            steps: [{ step: pastedList, expectedResult: pastedTable }],
          },
        ],
        fieldMappings: [],
      } as any,
      { userId: "u1", userName: "User" }
    );

    expect(result.status).toBe("success");
    expect(result.errors).toEqual([]);

    const versionStep = captured.version.steps[0];
    expect(versionStep.step.content[0].attrs.start).toBeNull();
    const header = versionStep.expectedResult.content[0].content[0].content[0];
    expect(header.attrs).toEqual({
      colspan: 1,
      rowspan: null,
      colwidth: [null],
      style: null,
    });
    expect(captured.steps[0].step.content[0].attrs.start).toBeNull();

    const createSchema = createQuerySchemaFactory(
      zenstackSchema as any
    ).makeCreateSchema("RepositoryCaseVersions");
    expect(createSchema.safeParse({ data: captured.version }).success).toBe(
      true
    );
    // Negative control: the raw wire payload is what the validator rejects.
    expect(
      createSchema.safeParse({
        data: {
          ...captured.version,
          steps: [{ step: pastedList, expectedResult: pastedTable }],
        },
      }).success
    ).toBe(false);
  });
});
