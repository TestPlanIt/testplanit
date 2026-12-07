// Live-DB proof of four access rules that reached past a user's own projects
// (schema.zmodel: CaseFields, ProjectLlmIntegration,
// ProjectCodeRepositoryConfig, JUnitTestSuite, Projects).
//
// Case fields are instance-wide: only a system admin may change them, while
// anyone who can edit a case still sets that case's field values. A system
// Project Admin manages a project's AI model, code repository and JUnit suites
// only on projects they can open. Only a system admin creates projects; a
// project's creator still manages it. Every denied write is checked against the
// row itself, never only the thrown error, because a policy client can land a
// write and then fail to read it back.
//
// Run via (scratch DB only — never the .env DATABASE_URL):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/instance-and-cross-project-access.test.ts

import {
  ORMError,
  ORMErrorReason,
  RejectedByPolicyReason,
} from "@zenstackhq/orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { getAuthDb } from "~/lib/zenstack";
import { WorkflowScope } from "~/zenstack/models";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const TAG = `icpa-${Date.now().toString(36)}-${Math.random()
  .toString(36)
  .slice(2, 8)}`;

type AuthUser = Awaited<ReturnType<typeof fetchAuthUser>>;

async function fetchAuthUser(userId: string) {
  return db.user.findUniqueOrThrow({
    where: { id: userId },
    include: { role: { include: { rolePermissions: true } } },
  });
}

/**
 * True if the policy blocked the operation: it was rejected, the row was out
 * of reach, or nothing changed. Any other error is rethrown so a broken
 * payload can't pass as a denial, and a write that landed but couldn't be
 * read back doesn't count as one.
 */
async function isDenied(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    const result = await fn();
    if (Array.isArray(result) && result.length === 0) return true;
    if (
      result &&
      typeof result === "object" &&
      "count" in result &&
      (result as { count: number }).count === 0
    )
      return true;
    return false;
  } catch (error) {
    if (
      error instanceof ORMError &&
      ((error.reason === ORMErrorReason.REJECTED_BY_POLICY &&
        error.rejectedByPolicyReason !==
          RejectedByPolicyReason.CANNOT_READ_BACK) ||
        error.reason === ORMErrorReason.NOT_FOUND)
    )
      return true;
    throw error;
  }
}

interface Scope {
  projectId: number;
  caseId: number;
  suiteId: number;
  llmLinkId: string;
  repoConfigId: number;
}

interface Fixture {
  a: Scope; // GLOBAL_ROLE default; the Project Admin is assigned here
  b: Scope; // NO_ACCESS default; the Project Admin cannot open it
  c: Scope; // GLOBAL_ROLE default; the Project Admin opens it but is not assigned
  caseFieldId: number;
  caseFieldTypeId: number;
  llmIntegrationId: number;
  otherLlmIntegrationId: number;
  codeRepositoryId: number;
  otherCodeRepositoryId: number;
  roleIds: number[];
  owner: AuthUser; // creator of both projects
  caseEditor: AuthUser; // USER whose global role edits cases; reaches A by its GLOBAL_ROLE default
  projectAdmin: AuthUser; // system PROJECTADMIN assigned to A only; reaches C by its default
  sysAdmin: AuthUser;
}

let fixture: Fixture | null = null;
const createdProjectIds: number[] = [];

async function setupFixture(): Promise<Fixture> {
  const caseWorkflow = await db.workflows.findFirst({
    where: { scope: WorkflowScope.CASES, isDeleted: false, isEnabled: true },
  });
  const runWorkflow = await db.workflows.findFirst({
    where: { scope: WorkflowScope.RUNS, isDeleted: false, isEnabled: true },
  });
  if (!caseWorkflow || !runWorkflow)
    throw new Error("Test prerequisite: CASES and RUNS workflows");
  const template = await db.templates.findFirst({
    where: { isDeleted: false },
    select: { id: true },
  });
  if (!template) throw new Error("Test prerequisite: no Templates row");
  const fieldType = await db.caseFieldTypes.findFirst({
    where: { type: "Text String" },
    select: { id: true },
  });
  if (!fieldType) throw new Error("Test prerequisite: no CaseFieldTypes row");

  const mkRole = (label: string, canEditCases: boolean) =>
    db.roles.create({
      data: {
        name: `${TAG}-${label}`,
        rolePermissions: {
          create: [
            {
              area: "TestCaseRepository",
              canAddEdit: canEditCases,
              canDelete: canEditCases,
            },
          ],
        },
      },
      select: { id: true },
    });
  const viewer = await mkRole("viewer", false);
  const editor = await mkRole("editor", true);

  const mkUser = async (
    label: string,
    roleId: number,
    access: "USER" | "ADMIN" | "PROJECTADMIN" = "USER"
  ) =>
    db.user.create({
      data: {
        email: `${TAG}-${label}@example.test`,
        name: `${TAG} ${label}`,
        authMethod: "INTERNAL",
        access,
        roleId,
      },
      select: { id: true },
    });

  const owner = await mkUser("owner", viewer.id);
  const caseEditor = await mkUser("caseEditor", editor.id);
  const projectAdmin = await mkUser("projectAdmin", viewer.id, "PROJECTADMIN");
  const sysAdmin = await mkUser("sysAdmin", viewer.id, "ADMIN");

  const llm = await db.llmIntegration.create({
    data: { name: `${TAG}-llm`, provider: "OPENAI", credentials: {} },
    select: { id: true },
  });
  const otherLlm = await db.llmIntegration.create({
    data: { name: `${TAG}-llm-other`, provider: "OPENAI", credentials: {} },
    select: { id: true },
  });
  const repo = await db.codeRepository.create({
    data: { name: `${TAG}-repo`, provider: "GITHUB", credentials: {} },
    select: { id: true },
  });
  const otherRepo = await db.codeRepository.create({
    data: { name: `${TAG}-repo-other`, provider: "GITHUB", credentials: {} },
    select: { id: true },
  });

  const mkScope = async (
    label: string,
    defaultAccessType: "NO_ACCESS" | "GLOBAL_ROLE"
  ): Promise<Scope> => {
    const project = await db.projects.create({
      data: {
        name: `${TAG}-${label}`,
        createdBy: owner.id,
        defaultAccessType,
        defaultRoleId: null,
      },
      select: { id: true },
    });
    createdProjectIds.push(project.id);
    const repository = await db.repositories.create({
      data: { projectId: project.id },
      select: { id: true },
    });
    const folder = await db.repositoryFolders.create({
      data: {
        name: `${TAG}-${label}-folder`,
        projectId: project.id,
        repositoryId: repository.id,
        creatorId: owner.id,
      },
      select: { id: true },
    });
    const testCase = await db.repositoryCases.create({
      data: {
        projectId: project.id,
        repositoryId: repository.id,
        folderId: folder.id,
        templateId: template.id,
        name: `${TAG}-${label}-case`,
        stateId: caseWorkflow.id,
        creatorId: owner.id,
      },
      select: { id: true },
    });
    const run = await db.testRuns.create({
      data: {
        projectId: project.id,
        name: `${TAG}-${label}-run`,
        stateId: runWorkflow.id,
        createdById: owner.id,
        testRunType: "JUNIT",
      },
      select: { id: true },
    });
    const suite = await db.jUnitTestSuite.create({
      data: {
        name: `${TAG}-${label}-suite`,
        testRunId: run.id,
        createdById: owner.id,
      },
      select: { id: true },
    });
    const llmLink = await db.projectLlmIntegration.create({
      data: { projectId: project.id, llmIntegrationId: llm.id },
      select: { id: true },
    });
    const repoConfig = await db.projectCodeRepositoryConfig.create({
      data: {
        projectId: project.id,
        repositoryId: repo.id,
        pathPatterns: [],
      },
      select: { id: true },
    });
    return {
      projectId: project.id,
      caseId: testCase.id,
      suiteId: suite.id,
      llmLinkId: llmLink.id,
      repoConfigId: repoConfig.id,
    };
  };

  const a = await mkScope("a", "GLOBAL_ROLE");
  const b = await mkScope("b", "NO_ACCESS");
  const c = await mkScope("c", "GLOBAL_ROLE");

  await db.projectAssignment.create({
    data: { userId: projectAdmin.id, projectId: a.projectId },
  });

  const caseField = await db.caseFields.create({
    data: {
      displayName: `${TAG} field`,
      systemName: `${TAG.replace(/-/g, "_")}_field`,
      typeId: fieldType.id,
    },
    select: { id: true },
  });

  return {
    a,
    b,
    c,
    caseFieldId: caseField.id,
    caseFieldTypeId: fieldType.id,
    llmIntegrationId: llm.id,
    otherLlmIntegrationId: otherLlm.id,
    codeRepositoryId: repo.id,
    otherCodeRepositoryId: otherRepo.id,
    roleIds: [viewer.id, editor.id],
    owner: await fetchAuthUser(owner.id),
    caseEditor: await fetchAuthUser(caseEditor.id),
    projectAdmin: await fetchAuthUser(projectAdmin.id),
    sysAdmin: await fetchAuthUser(sysAdmin.id),
  };
}

async function cleanupFixture(f: Fixture | null): Promise<void> {
  // Includes any project a denied create left behind.
  const tagged = await db.projects.findMany({
    where: { name: { startsWith: TAG } },
    select: { id: true },
  });
  const projectIds = [
    ...new Set([...createdProjectIds, ...tagged.map((p) => p.id)]),
  ];
  const userIds = f
    ? [f.owner.id, f.caseEditor.id, f.projectAdmin.id, f.sysAdmin.id]
    : [];
  const steps: Array<() => Promise<unknown>> = [
    () =>
      db.caseFieldValues.deleteMany({
        where: { testCase: { projectId: { in: projectIds } } },
      }),
    () =>
      db.jUnitTestSuite.deleteMany({
        where: { testRun: { projectId: { in: projectIds } } },
      }),
    () => db.testRuns.deleteMany({ where: { projectId: { in: projectIds } } }),
    () =>
      db.repositoryCases.deleteMany({
        where: { projectId: { in: projectIds } },
      }),
    () =>
      db.repositoryFolders.deleteMany({
        where: { projectId: { in: projectIds } },
      }),
    () =>
      db.repositories.deleteMany({ where: { projectId: { in: projectIds } } }),
    () =>
      db.projectLlmIntegration.deleteMany({
        where: { projectId: { in: projectIds } },
      }),
    () =>
      db.projectCodeRepositoryConfig.deleteMany({
        where: { projectId: { in: projectIds } },
      }),
    () =>
      db.projectAssignment.deleteMany({
        where: { projectId: { in: projectIds } },
      }),
    () => db.projects.deleteMany({ where: { id: { in: projectIds } } }),
    () =>
      db.caseFields.deleteMany({
        where: { systemName: { startsWith: TAG.replace(/-/g, "_") } },
      }),
    () =>
      db.llmIntegration.deleteMany({ where: { name: { startsWith: TAG } } }),
    () =>
      db.codeRepository.deleteMany({ where: { name: { startsWith: TAG } } }),
    () => db.user.deleteMany({ where: { id: { in: userIds } } }),
    () =>
      db.rolePermission.deleteMany({
        where: { role: { name: { startsWith: TAG } } },
      }),
    () => db.roles.deleteMany({ where: { name: { startsWith: TAG } } }),
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      console.error("cleanup step failed", error);
    }
  }
}

describeIntegration("instance-wide and cross-project access rules", () => {
  beforeAll(async () => {
    fixture = await setupFixture();
  });

  afterAll(async () => {
    await cleanupFixture(fixture);
  });

  describe("case fields", () => {
    it("a user who can edit cases can read a case field but not create, change or delete one", async () => {
      const f = fixture!;
      const edb = await getAuthDb(f.caseEditor);

      expect(
        await edb.caseFields.findUnique({ where: { id: f.caseFieldId } })
      ).not.toBeNull();
      expect(
        await isDenied(() =>
          edb.caseFields.create({
            data: {
              displayName: `${TAG} planted`,
              systemName: `${TAG.replace(/-/g, "_")}_planted`,
              typeId: f.caseFieldTypeId,
            },
          })
        )
      ).toBe(true);
      expect(
        await isDenied(() =>
          edb.caseFields.update({
            where: { id: f.caseFieldId },
            data: { displayName: `${TAG} renamed` },
          })
        )
      ).toBe(true);
      expect(
        await isDenied(() =>
          edb.caseFields.delete({ where: { id: f.caseFieldId } })
        )
      ).toBe(true);

      const row = await db.caseFields.findUnique({
        where: { id: f.caseFieldId },
      });
      expect(row?.displayName).toBe(`${TAG} field`);
      expect(
        await db.caseFields.count({
          where: { systemName: `${TAG.replace(/-/g, "_")}_planted` },
        })
      ).toBe(0);
    });

    it("a system Project Admin cannot change a case field", async () => {
      const f = fixture!;
      const edb = await getAuthDb(f.projectAdmin);

      expect(
        await isDenied(() =>
          edb.caseFields.update({
            where: { id: f.caseFieldId },
            data: { displayName: `${TAG} renamed by project admin` },
          })
        )
      ).toBe(true);
      const row = await db.caseFields.findUnique({
        where: { id: f.caseFieldId },
      });
      expect(row?.displayName).toBe(`${TAG} field`);
    });

    it("a system admin can change a case field", async () => {
      const f = fixture!;
      const edb = await getAuthDb(f.sysAdmin);

      await edb.caseFields.update({
        where: { id: f.caseFieldId },
        data: { hint: `${TAG} hint` },
      });
      const row = await db.caseFields.findUnique({
        where: { id: f.caseFieldId },
      });
      expect(row?.hint).toBe(`${TAG} hint`);
    });

    it("a user who can edit cases still sets, changes and clears a case's field values", async () => {
      const f = fixture!;
      const edb = await getAuthDb(f.caseEditor);

      // The shape the case edit page sends (TestCaseDetailsView).
      const value = await edb.caseFieldValues.create({
        data: {
          testCase: { connect: { id: f.a.caseId } },
          field: { connect: { id: f.caseFieldId } },
          value: "first",
        },
      });
      await edb.caseFieldValues.update({
        where: { id: value.id },
        data: { value: "second" },
      });
      expect(
        (await db.caseFieldValues.findUnique({ where: { id: value.id } }))
          ?.value
      ).toBe("second");
      await edb.caseFieldValues.delete({ where: { id: value.id } });
      expect(await db.caseFieldValues.count({ where: { id: value.id } })).toBe(
        0
      );

      // A nested write through the case itself.
      await edb.repositoryCases.update({
        where: { id: f.a.caseId },
        data: {
          caseFieldValues: {
            create: { field: { connect: { id: f.caseFieldId } }, value: "x" },
          },
        },
      });
      expect(
        await db.caseFieldValues.count({
          where: { testCaseId: f.a.caseId, fieldId: f.caseFieldId },
        })
      ).toBe(1);
    });
  });

  describe("a system Project Admin manages project settings only on projects they can open", () => {
    it("AI model links", async () => {
      const f = fixture!;
      const edb = await getAuthDb(f.projectAdmin);

      await edb.projectLlmIntegration.update({
        where: { id: f.a.llmLinkId },
        data: { isActive: false },
      });
      expect(
        (
          await db.projectLlmIntegration.findUnique({
            where: { id: f.a.llmLinkId },
          })
        )?.isActive
      ).toBe(false);
      await edb.projectLlmIntegration.update({
        where: { id: f.c.llmLinkId },
        data: { isActive: false },
      });

      expect(
        await isDenied(() =>
          edb.projectLlmIntegration.update({
            where: { id: f.b.llmLinkId },
            data: { isActive: false },
          })
        )
      ).toBe(true);
      expect(
        await isDenied(() =>
          edb.projectLlmIntegration.delete({ where: { id: f.b.llmLinkId } })
        )
      ).toBe(true);
      expect(
        await isDenied(() =>
          edb.projectLlmIntegration.create({
            data: {
              projectId: f.b.projectId,
              llmIntegrationId: f.otherLlmIntegrationId,
            },
          })
        )
      ).toBe(true);

      const b = await db.projectLlmIntegration.findMany({
        where: { projectId: f.b.projectId },
      });
      expect(b).toHaveLength(1);
      expect(b[0].isActive).toBe(true);
    });

    it("code repository settings", async () => {
      const f = fixture!;
      const edb = await getAuthDb(f.projectAdmin);

      await edb.projectCodeRepositoryConfig.update({
        where: { id: f.a.repoConfigId },
        data: { branch: "release" },
      });
      expect(
        (
          await db.projectCodeRepositoryConfig.findUnique({
            where: { id: f.a.repoConfigId },
          })
        )?.branch
      ).toBe("release");
      await edb.projectCodeRepositoryConfig.update({
        where: { id: f.c.repoConfigId },
        data: { branch: "release" },
      });

      expect(
        await isDenied(() =>
          edb.projectCodeRepositoryConfig.update({
            where: { id: f.b.repoConfigId },
            data: { branch: "planted" },
          })
        )
      ).toBe(true);
      expect(
        await isDenied(() =>
          edb.projectCodeRepositoryConfig.delete({
            where: { id: f.b.repoConfigId },
          })
        )
      ).toBe(true);
      expect(
        await isDenied(() =>
          edb.projectCodeRepositoryConfig.create({
            data: {
              projectId: f.b.projectId,
              repositoryId: f.otherCodeRepositoryId,
              pathPatterns: [],
            },
          })
        )
      ).toBe(true);

      const b = await db.projectCodeRepositoryConfig.findMany({
        where: { projectId: f.b.projectId },
      });
      expect(b).toHaveLength(1);
      expect(b[0].branch).toBeNull();
    });

    it("JUnit suites", async () => {
      const f = fixture!;
      const edb = await getAuthDb(f.projectAdmin);

      await edb.jUnitTestSuite.update({
        where: { id: f.a.suiteId },
        data: { name: `${TAG}-a-suite-renamed` },
      });
      expect(
        (await db.jUnitTestSuite.findUnique({ where: { id: f.a.suiteId } }))
          ?.name
      ).toBe(`${TAG}-a-suite-renamed`);
      await edb.jUnitTestSuite.update({
        where: { id: f.c.suiteId },
        data: { name: `${TAG}-c-suite-renamed` },
      });

      expect(
        await isDenied(() =>
          edb.jUnitTestSuite.update({
            where: { id: f.b.suiteId },
            data: { name: `${TAG}-planted` },
          })
        )
      ).toBe(true);
      expect(
        await isDenied(() =>
          edb.jUnitTestSuite.delete({ where: { id: f.b.suiteId } })
        )
      ).toBe(true);

      const b = await db.jUnitTestSuite.findUnique({
        where: { id: f.b.suiteId },
      });
      expect(b?.name).toBe(`${TAG}-b-suite`);
    });
  });

  describe("projects", () => {
    it("only a system admin creates a project", async () => {
      const f = fixture!;

      for (const user of [f.caseEditor, f.projectAdmin]) {
        const edb = await getAuthDb(user);
        const name = `${TAG}-planted-${user.access}`;
        expect(
          await isDenied(() =>
            edb.projects.create({ data: { name, createdBy: user.id } })
          )
        ).toBe(true);
        expect(await db.projects.count({ where: { name } })).toBe(0);
      }

      const edb = await getAuthDb(f.sysAdmin);
      const created = await edb.projects.create({
        data: { name: `${TAG}-by-admin`, createdBy: f.sysAdmin.id },
        select: { id: true },
      });
      createdProjectIds.push(created.id);
      expect(await db.projects.count({ where: { id: created.id } })).toBe(1);
    });

    it("a project's creator still changes it", async () => {
      const f = fixture!;
      const edb = await getAuthDb(f.owner);

      await edb.projects.update({
        where: { id: f.b.projectId },
        data: { note: `${TAG} note` },
      });
      expect(
        (await db.projects.findUnique({ where: { id: f.b.projectId } }))?.note
      ).toBe(`${TAG} note`);
    });
  });
});
