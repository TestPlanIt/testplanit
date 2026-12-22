// Live-DB proof that the checks the model API makes on a write hold for
// every shape the write can take, because they run on the rows the statement
// changed (lib/zenstack-plugins/writeGatePlugin.ts) and not on the request.
//
// Each case goes through the policy client as a real user, inside the frame
// the model API route opens, and the outcome is read back with the raw
// client: a refused write must leave the row as it was and spend no approval.
//
// Run via (scratch DB only — never the .env DATABASE_URL):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/model-api-write-gate.test.ts

import { definePlugin } from "@zenstackhq/orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  runWithModelApiWriteGate,
  type ModelApiWriteGate,
} from "~/lib/modelApiWriteGate";
import { createRawDbClient } from "~/lib/rawDbClient";
import { resolveIssueProjects } from "~/lib/services/issueAccess";
import { resolveRestrictedFieldProjects } from "~/lib/services/restrictedFieldAccess";
import { decideReviewRequest } from "~/lib/services/reviewDecisions";
import { getAuthDb } from "~/lib/zenstack";
import { ApplicationArea, WorkflowScope } from "~/zenstack/models";
import { schema } from "~/zenstack/schema";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const raw = createRawDbClient();
const TAG = `mawg-${Date.now().toString(36)}`;
const REVIEW_FLAG = "review_feature_enabled";
const EDIT_WINDOW = "edit_results_duration";
const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

type AuthUser = Awaited<ReturnType<typeof fetchAuthUser>>;
type PolicyDb = Awaited<ReturnType<typeof getAuthDb>>;

async function fetchAuthUser(userId: string) {
  return raw.user.findUniqueOrThrow({
    where: { id: userId },
    include: { role: { include: { rolePermissions: true } } },
  });
}

interface Fixture {
  editor: AuthUser;
  closer: AuthUser;
  viewer: AuthUser;
  admin: AuthUser;
  projectId: number;
  /** A project with reviews on that does not use the gated state. */
  ungatedProject: { id: number; repositoryId: number; folderId: number };
  repositoryId: number;
  folderId: number;
  templateId: number;
  openStateId: number;
  gatedStateId: number;
  foreignStateId: number;
  caseId: number;
  approvedCaseId: number;
  viewerCaseId: number;
  approvalId: string;
  viewerApprovalId: string;
  runId: number;
  raceRunId: number;
  runCaseId: number;
  oldResultId: number;
  freshResultId: number;
  sessionId: number;
  milestoneId: number;
}

let fx: Fixture;
const created = {
  users: [] as string[],
  roles: [] as number[],
  projects: [] as number[],
  workflows: [] as number[],
};
const savedConfig = new Map<string, unknown>();

async function setConfig(key: string, value: unknown) {
  const existing = await raw.appConfig.findUnique({ where: { key } });
  if (!savedConfig.has(key)) {
    savedConfig.set(key, existing ? existing.value : undefined);
  }
  await raw.appConfig.upsert({
    where: { key },
    create: { key, value: value as never },
    update: { value: value as never },
  });
}

async function restoreConfig() {
  for (const [key, value] of savedConfig) {
    if (value === undefined) {
      await raw.appConfig.deleteMany({ where: { key } });
    } else {
      await raw.appConfig.update({
        where: { key },
        data: { value: value as never },
      });
    }
  }
}

async function makeRole(label: string, canClose: boolean, write: boolean) {
  const areas = Object.values(ApplicationArea).filter(
    (area) => area !== ApplicationArea.Settings
  );
  const role = await raw.roles.create({
    data: {
      name: `${TAG}-${label}`,
      rolePermissions: {
        create: write
          ? areas.map((area) => ({
              area,
              canAddEdit: true,
              canDelete: true,
              canClose,
            }))
          : [],
      },
    },
  });
  created.roles.push(role.id);
  return role;
}

async function makeUser(
  label: string,
  roleId: number,
  access: "USER" | "ADMIN" = "USER"
) {
  const user = await raw.user.create({
    data: {
      email: `${TAG}-${label}@example.test`,
      name: `${TAG} ${label}`,
      access,
      roleId,
    },
  });
  created.users.push(user.id);
  return fetchAuthUser(user.id);
}

/**
 * Runs `write` as `user` through the policy client, inside the frame the
 * model API route opens around its handler. `mayCloseIn` stands for what the
 * route resolves before the handler: the projects the user may close in.
 */
async function throughModelApi(
  user: AuthUser,
  write: (db: PolicyDb) => Promise<unknown>,
  mayCloseIn: Array<`${"TestRuns" | "Sessions" | "Milestones"}:${number}`> = []
) {
  const gate: ModelApiWriteGate = {
    actorUserId: user.id,
    actorAccess: user.access,
    canCloseByProject: new Map(mayCloseIn.map((key) => [key, true])),
    resolvedCreateStates: new Set(),
    // As the route does: the projects where the user may fill in restricted
    // fields, asked before the write.
    restrictedFieldProjects: await resolveRestrictedFieldProjects(user.id),
    // And the projects where they may add and edit issues.
    issueProjects: await resolveIssueProjects(user.id),
  };
  const db = await getAuthDb(user);
  let error: unknown = null;
  try {
    await runWithModelApiWriteGate(gate, async () => {
      await write(db);
    });
  } catch (err) {
    error = err;
  }
  return { error, rejection: gate.rejection };
}

const caseState = async (id: number) =>
  (await raw.repositoryCases.findUniqueOrThrow({ where: { id } })).stateId;
const consumedAt = async (id: string) =>
  (await raw.reviewRequest.findUniqueOrThrow({ where: { id } })).consumedAt;

describeIntegration("model API write checks hold for every write shape", () => {
  beforeAll(async () => {
    await setConfig(REVIEW_FLAG, true);
    await setConfig(EDIT_WINDOW, 60);

    const template = await raw.templates.findFirstOrThrow({
      where: { isDeleted: false },
    });
    const status = await raw.status.findFirstOrThrow({
      where: { isDeleted: false },
    });
    const anyCaseState = await raw.workflows.findFirstOrThrow({
      where: { scope: WorkflowScope.CASES, isDeleted: false },
    });
    const defaultCaseState = await raw.workflows.findFirstOrThrow({
      where: { scope: WorkflowScope.CASES, isDeleted: false, isDefault: true },
    });
    const runState = await raw.workflows.findFirstOrThrow({
      where: { scope: WorkflowScope.RUNS, isDeleted: false, isEnabled: true },
    });
    const sessionState = await raw.workflows.findFirstOrThrow({
      where: {
        scope: WorkflowScope.SESSIONS,
        isDeleted: false,
        isEnabled: true,
      },
    });

    // Two case states of this test's own, ordered after every seeded one: an
    // open state and one that needs a review.
    const makeState = async (label: string, offset: number, gated: boolean) => {
      const state = await raw.workflows.create({
        data: {
          name: `${TAG}-${label}`,
          order: 90000 + offset,
          iconId: anyCaseState.iconId,
          colorId: anyCaseState.colorId,
          workflowType: anyCaseState.workflowType,
          scope: WorkflowScope.CASES,
          requiresReview: gated,
        },
      });
      created.workflows.push(state.id);
      return state;
    };
    const openState = await makeState("open", 1, false);
    const gatedState = await makeState("gated", 2, true);
    // A state past the gate that the project does not use.
    const foreignState = await makeState("foreign", 3, false);

    const editorRole = await makeRole("editor", false, true);
    const closerRole = await makeRole("closer", true, true);
    const viewerRole = await makeRole("viewer", false, false);

    const owner = await makeUser("owner", viewerRole.id);
    const editor = await makeUser("editor", editorRole.id);
    const closer = await makeUser("closer", closerRole.id);
    const viewer = await makeUser("viewer", viewerRole.id);
    const admin = await makeUser("admin", viewerRole.id, "ADMIN");

    const project = await raw.projects.create({
      data: {
        name: `${TAG}-project`,
        createdBy: owner.id,
        defaultAccessType: "GLOBAL_ROLE",
        reviewWorkflowEnabled: true,
      },
    });
    created.projects.push(project.id);
    await raw.projectWorkflowAssignment.createMany({
      data: [defaultCaseState.id, openState.id, gatedState.id].map(
        (workflowId) => ({ workflowId, projectId: project.id })
      ),
    });

    const ungatedProject = await raw.projects.create({
      data: {
        name: `${TAG}-ungated-project`,
        createdBy: owner.id,
        defaultAccessType: "GLOBAL_ROLE",
        reviewWorkflowEnabled: true,
      },
    });
    created.projects.push(ungatedProject.id);
    await raw.projectWorkflowAssignment.createMany({
      data: [defaultCaseState.id, openState.id, foreignState.id].map(
        (workflowId) => ({ workflowId, projectId: ungatedProject.id })
      ),
    });
    const ungatedRepository = await raw.repositories.create({
      data: { projectId: ungatedProject.id },
    });
    const ungatedFolder = await raw.repositoryFolders.create({
      data: {
        projectId: ungatedProject.id,
        repositoryId: ungatedRepository.id,
        name: `${TAG}-ungated-folder`,
        creatorId: owner.id,
      },
    });

    const repository = await raw.repositories.create({
      data: { projectId: project.id },
    });
    const folder = await raw.repositoryFolders.create({
      data: {
        projectId: project.id,
        repositoryId: repository.id,
        name: `${TAG}-folder`,
        creatorId: owner.id,
      },
    });
    const makeCase = async (label: string) =>
      raw.repositoryCases.create({
        data: {
          projectId: project.id,
          repositoryId: repository.id,
          folderId: folder.id,
          templateId: template.id,
          stateId: openState.id,
          name: `${TAG}-${label}`,
          creatorId: owner.id,
        },
      });
    const testCase = await makeCase("case");
    const approvedCase = await makeCase("approved-case");
    const viewerCase = await makeCase("viewer-case");

    const makeApproval = async (entityId: number) =>
      raw.reviewRequest.create({
        data: {
          projectId: project.id,
          entityType: "CASE",
          entityId,
          requestedByUserId: editor.id,
          assigneeUserId: owner.id,
          fromStateId: openState.id,
          toStateId: gatedState.id,
          status: "APPROVED",
          decidedByUserId: owner.id,
          decidedAt: new Date(),
        },
      });
    const approval = await makeApproval(approvedCase.id);
    const viewerApproval = await makeApproval(viewerCase.id);

    const run = await raw.testRuns.create({
      data: {
        projectId: project.id,
        name: `${TAG}-run`,
        stateId: runState.id,
        createdById: owner.id,
      },
    });
    const raceRun = await raw.testRuns.create({
      data: {
        projectId: project.id,
        name: `${TAG}-race-run`,
        stateId: runState.id,
        createdById: owner.id,
      },
    });
    const runCase = await raw.testRunCases.create({
      data: { testRunId: run.id, repositoryCaseId: testCase.id, order: 0 },
    });
    const makeResult = async (executedAt: Date) =>
      raw.testRunResults.create({
        data: {
          testRunId: run.id,
          testRunCaseId: runCase.id,
          statusId: status.id,
          executedById: owner.id,
          executedAt,
        },
      });
    const oldResult = await makeResult(new Date(Date.now() - TWO_DAYS_MS));
    const freshResult = await makeResult(new Date());

    const session = await raw.sessions.create({
      data: {
        projectId: project.id,
        name: `${TAG}-session`,
        templateId: template.id,
        stateId: sessionState.id,
        createdById: owner.id,
      },
    });

    const milestoneType = await raw.milestoneTypes.findFirstOrThrow({
      where: { isDeleted: false },
    });
    const milestone = await raw.milestones.create({
      data: {
        projectId: project.id,
        name: `${TAG}-milestone`,
        milestoneTypesId: milestoneType.id,
        createdBy: owner.id,
      },
    });

    fx = {
      editor,
      closer,
      viewer,
      admin,
      projectId: project.id,
      ungatedProject: {
        id: ungatedProject.id,
        repositoryId: ungatedRepository.id,
        folderId: ungatedFolder.id,
      },
      repositoryId: repository.id,
      folderId: folder.id,
      templateId: template.id,
      openStateId: openState.id,
      gatedStateId: gatedState.id,
      foreignStateId: foreignState.id,
      caseId: testCase.id,
      approvedCaseId: approvedCase.id,
      viewerCaseId: viewerCase.id,
      approvalId: approval.id,
      viewerApprovalId: viewerApproval.id,
      runId: run.id,
      raceRunId: raceRun.id,
      runCaseId: runCase.id,
      oldResultId: oldResult.id,
      freshResultId: freshResult.id,
      sessionId: session.id,
      milestoneId: milestone.id,
    };
  }, 120_000);

  afterAll(async () => {
    await restoreConfig();
    if (created.projects.length > 0) {
      await raw.reviewRequest.deleteMany({
        where: { projectId: { in: created.projects } },
      });
      await raw.projects.deleteMany({
        where: { id: { in: created.projects } },
      });
    }
    if (created.workflows.length > 0) {
      await raw.workflows.deleteMany({
        where: { id: { in: created.workflows } },
      });
    }
    if (created.users.length > 0) {
      await raw.user.deleteMany({ where: { id: { in: created.users } } });
    }
    if (created.roles.length > 0) {
      await raw.roles.deleteMany({ where: { id: { in: created.roles } } });
    }
  }, 120_000);

  describe("a state that needs a review", () => {
    const shapes: Array<[string, (db: PolicyDb) => Promise<unknown>]> = [
      [
        "update",
        (db) =>
          db.repositoryCases.update({
            where: { id: fx.caseId },
            data: { stateId: fx.gatedStateId },
          }),
      ],
      [
        "update that connects the state relation",
        (db) =>
          db.repositoryCases.update({
            where: { id: fx.caseId },
            data: { state: { connect: { id: fx.gatedStateId } } },
          }),
      ],
      [
        "updateMany with an id list",
        (db) =>
          db.repositoryCases.updateMany({
            where: { id: { in: [fx.caseId] } },
            data: { stateId: fx.gatedStateId },
          }),
      ],
      [
        "updateManyAndReturn",
        (db) =>
          db.repositoryCases.updateManyAndReturn({
            where: { name: `${TAG}-case` },
            data: { stateId: fx.gatedStateId },
          }),
      ],
      [
        "upsert",
        (db) =>
          db.repositoryCases.upsert({
            where: { id: fx.caseId },
            update: { stateId: fx.gatedStateId },
            create: {
              projectId: fx.projectId,
              repositoryId: fx.repositoryId,
              folderId: fx.folderId,
              templateId: fx.templateId,
              stateId: fx.openStateId,
              name: `${TAG}-never-created`,
              creatorId: fx.editor.id,
            },
          }),
      ],
      [
        "a nested update under the folder",
        (db) =>
          db.repositoryFolders.update({
            where: { id: fx.folderId },
            data: {
              cases: {
                update: {
                  where: { id: fx.caseId },
                  data: { stateId: fx.gatedStateId },
                },
              },
            },
          }),
      ],
      [
        "an operation inside a transaction",
        (db) =>
          db.$transaction([
            db.repositoryCases.update({
              where: { id: fx.caseId },
              data: { name: `${TAG}-case` },
            }),
            db.repositoryCases.update({
              where: { id: fx.caseId },
              data: { stateId: fx.gatedStateId },
            }),
          ]),
      ],
    ];

    it.each(shapes)(
      "is refused without an approval through %s",
      async (_label, write) => {
        const { error, rejection } = await throughModelApi(fx.editor, write);

        expect(error).not.toBeNull();
        expect(rejection).toEqual({
          code: "REVIEW_REQUIRED",
          entityType: "CASE",
          entityId: fx.caseId,
          toStateId: fx.gatedStateId,
        });
        expect(await caseState(fx.caseId)).toBe(fx.openStateId);
      }
    );

    it("is refused for new records created in it by createMany", async () => {
      const name = `${TAG}-created-gated`;
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.repositoryCases.createMany({
          data: [
            {
              projectId: fx.projectId,
              repositoryId: fx.repositoryId,
              folderId: fx.folderId,
              templateId: fx.templateId,
              stateId: fx.gatedStateId,
              name,
              creatorId: fx.editor.id,
            },
          ],
        })
      );

      expect(error).not.toBeNull();
      expect(rejection?.code).toBe("REVIEW_REQUIRED");
      expect(await raw.repositoryCases.count({ where: { name } })).toBe(0);
    });

    it("is refused for a record created in a state the project does not use, placed past it", async () => {
      const name = `${TAG}-created-foreign`;
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.repositoryCases.createMany({
          data: [
            {
              projectId: fx.projectId,
              repositoryId: fx.repositoryId,
              folderId: fx.folderId,
              templateId: fx.templateId,
              stateId: fx.foreignStateId,
              name,
              creatorId: fx.editor.id,
            },
          ],
        })
      );

      expect(error).not.toBeNull();
      expect(rejection?.code).toBe("REVIEW_REQUIRED");
      expect(await raw.repositoryCases.count({ where: { name } })).toBe(0);
    });

    it("is refused through an update that also moves the record's id", async () => {
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.repositoryCases.updateMany({
          where: { id: { in: [fx.caseId] } },
          data: { id: { increment: 1000000 }, stateId: fx.gatedStateId },
        })
      );

      expect(error).not.toBeNull();
      expect(rejection).toEqual({ code: "ID_CHANGE_NOT_PERMITTED" });
      expect(await caseState(fx.caseId)).toBe(fx.openStateId);
    });

    it("is refused through an update that names another id for the record", async () => {
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.repositoryCases.updateMany({
          where: { id: { in: [fx.caseId] } },
          data: { id: fx.caseId + 1000000, stateId: fx.gatedStateId },
        })
      );

      expect(error).not.toBeNull();
      expect(rejection).toEqual({ code: "ID_CHANGE_NOT_PERMITTED" });
      expect(await caseState(fx.caseId)).toBe(fx.openStateId);
    });

    it("is refused all the same when the update names the id the record already has", async () => {
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.repositoryCases.update({
          where: { id: fx.caseId },
          data: { id: fx.caseId, stateId: fx.gatedStateId },
        })
      );

      expect(error).not.toBeNull();
      expect(rejection?.code).toBe("REVIEW_REQUIRED");
      expect(await caseState(fx.caseId)).toBe(fx.openStateId);
    });

    it("leaves alone an update that names the record's own id and no state", async () => {
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.repositoryCases.update({
          where: { id: fx.caseId },
          data: { id: fx.caseId, name: `${TAG}-case` },
        })
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
    });

    it("is refused for a record created in or past it in a project that does not use it", async () => {
      const createIn = (stateId: number, label: string) =>
        throughModelApi(fx.editor, (db) =>
          db.repositoryCases.create({
            data: {
              projectId: fx.ungatedProject.id,
              repositoryId: fx.ungatedProject.repositoryId,
              folderId: fx.ungatedProject.folderId,
              templateId: fx.templateId,
              stateId,
              name: `${TAG}-ungated-${label}`,
              creatorId: fx.editor.id,
            },
          })
        );

      for (const [stateId, label] of [
        [fx.gatedStateId, "in"],
        [fx.foreignStateId, "past"],
      ] as Array<[number, string]>) {
        const { error, rejection } = await createIn(stateId, label);
        expect(error).not.toBeNull();
        expect(rejection?.code).toBe("REVIEW_REQUIRED");
      }
      const before = await createIn(fx.openStateId, "before");
      expect(before.error).toBeNull();
      expect(before.rejection).toBeUndefined();
      expect(
        await raw.repositoryCases.count({
          where: { name: { startsWith: `${TAG}-ungated-` } },
        })
      ).toBe(1);
    });

    it("does not deadlock a case save with a step added to the same case meanwhile", async () => {
      const saved = await raw.repositoryCases.create({
        data: {
          projectId: fx.projectId,
          repositoryId: fx.repositoryId,
          folderId: fx.folderId,
          templateId: fx.templateId,
          stateId: fx.openStateId,
          name: `${TAG}-saved-case`,
          creatorId: fx.editor.id,
        },
      });
      // Registered after the checks, so it runs between their row lock and
      // the UPDATE: another writer adds a step, which references the case
      // and then updates its step count.
      let adding: Promise<unknown> = Promise.resolve(null);
      const meanwhile = definePlugin(schema, {
        id: `${TAG}-meanwhile`,
        onEntityMutation: {
          RepositoryCases: {
            beforeEntityMutation: async ({ action }) => {
              if (action !== "update") return;
              adding = raw.steps
                .create({
                  data: { testCaseId: saved.id, order: 0, step: {} },
                })
                .then(
                  () => null,
                  (err) => err
                );
              await new Promise((resolve) => setTimeout(resolve, 400));
            },
          },
        },
      });

      // The case form sends the name with every save, and the name is part
      // of a unique index.
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        (db.$use(meanwhile) as unknown as PolicyDb).repositoryCases.update({
          where: { id: saved.id },
          data: { name: saved.name, stateId: fx.openStateId },
        })
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
      expect(await adding).toBeNull();
      expect(await raw.steps.count({ where: { testCaseId: saved.id } })).toBe(
        1
      );
    });

    it("lets a record be created in a state before it", async () => {
      const name = `${TAG}-created-open`;
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.repositoryCases.createMany({
          data: [
            {
              projectId: fx.projectId,
              repositoryId: fx.repositoryId,
              folderId: fx.folderId,
              templateId: fx.templateId,
              stateId: fx.openStateId,
              name,
              creatorId: fx.editor.id,
            },
          ],
        })
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
      expect(await raw.repositoryCases.count({ where: { name } })).toBe(1);
    });

    it("spends the approval in the same transaction as the change", async () => {
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.repositoryCases.update({
          where: { id: fx.approvedCaseId },
          data: { stateId: fx.gatedStateId },
        })
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
      expect(await caseState(fx.approvedCaseId)).toBe(fx.gatedStateId);
      expect(await consumedAt(fx.approvalId)).not.toBeNull();
    });

    it("spends nothing for a user the access rules refuse", async () => {
      const { error, rejection } = await throughModelApi(fx.viewer, (db) =>
        db.repositoryCases.update({
          where: { id: fx.viewerCaseId },
          data: { stateId: fx.gatedStateId },
        })
      );

      expect(error).not.toBeNull();
      expect(rejection).toBeUndefined();
      expect(await caseState(fx.viewerCaseId)).toBe(fx.openStateId);
      expect(await consumedAt(fx.viewerApprovalId)).toBeNull();
    });

    it("cannot be asked for one record and then pointed at another", async () => {
      const pending = await raw.reviewRequest.create({
        data: {
          projectId: fx.projectId,
          entityType: "CASE",
          entityId: fx.caseId,
          requestedByUserId: fx.editor.id,
          assigneeUserId: fx.viewer.id,
          fromStateId: fx.openStateId,
          toStateId: fx.gatedStateId,
          status: "PENDING",
        },
      });
      try {
        for (const data of [
          { entityId: fx.viewerCaseId },
          { entityType: "RUN" as const },
          { projectId: fx.ungatedProject.id },
        ]) {
          const { error } = await throughModelApi(fx.editor, (db) =>
            db.reviewRequest.update({ where: { id: pending.id }, data })
          );
          expect(error).not.toBeNull();
        }
        const row = await raw.reviewRequest.findUniqueOrThrow({
          where: { id: pending.id },
        });
        expect(row).toMatchObject({
          entityId: fx.caseId,
          entityType: "CASE",
          projectId: fx.projectId,
        });
      } finally {
        await raw.reviewRequest.delete({ where: { id: pending.id } });
      }
    });

    it("cannot be approved through a request filed in another project", async () => {
      const misfiled = await raw.reviewRequest.create({
        data: {
          projectId: fx.ungatedProject.id,
          entityType: "CASE",
          entityId: fx.caseId,
          requestedByUserId: fx.editor.id,
          assigneeUserId: fx.viewer.id,
          fromStateId: fx.openStateId,
          toStateId: fx.gatedStateId,
          status: "PENDING",
        },
      });
      try {
        await expect(
          decideReviewRequest(
            {
              user: { id: fx.admin.id, access: "ADMIN" },
              expires: new Date(Date.now() + 3_600_000).toISOString(),
            } as never,
            misfiled.id,
            "APPROVED"
          )
        ).rejects.toThrow(/No record found/);
        const row = await raw.reviewRequest.findUniqueOrThrow({
          where: { id: misfiled.id },
        });
        expect(row.status).toBe("PENDING");
        expect(await caseState(fx.caseId)).toBe(fx.openStateId);
      } finally {
        await raw.reviewRequest.delete({ where: { id: misfiled.id } });
      }
    });

    it("is open to a system administrator", async () => {
      const { error } = await throughModelApi(fx.admin, (db) =>
        db.repositoryCases.update({
          where: { id: fx.caseId },
          data: { stateId: fx.gatedStateId },
        })
      );

      expect(error).toBeNull();
      expect(await caseState(fx.caseId)).toBe(fx.gatedStateId);
      await raw.repositoryCases.update({
        where: { id: fx.caseId },
        data: { stateId: fx.openStateId },
      });
    });

    it("is not checked for writers outside the model API", async () => {
      const db = await getAuthDb(fx.editor);
      await db.repositoryCases.update({
        where: { id: fx.caseId },
        data: { stateId: fx.gatedStateId },
      });

      expect(await caseState(fx.caseId)).toBe(fx.gatedStateId);
      await raw.repositoryCases.update({
        where: { id: fx.caseId },
        data: { stateId: fx.openStateId },
      });
    });
  });

  describe("editing a result after its edit window", () => {
    const elapsedOf = async (id: number) =>
      (await raw.testRunResults.findUniqueOrThrow({ where: { id } })).elapsed;

    const shapes: Array<[string, (db: PolicyDb) => Promise<unknown>]> = [
      [
        "updateMany",
        (db) =>
          db.testRunResults.updateMany({
            where: { id: fx.oldResultId },
            data: { elapsed: 5 },
          }),
      ],
      [
        "a nested update under the run case",
        (db) =>
          db.testRunCases.update({
            where: { id: fx.runCaseId },
            data: {
              results: {
                update: { where: { id: fx.oldResultId }, data: { elapsed: 5 } },
              },
            },
          }),
      ],
      [
        "an operation inside a transaction",
        (db) =>
          db.$transaction([
            db.testRunResults.update({
              where: { id: fx.oldResultId },
              data: { elapsed: 5 },
            }),
          ]),
      ],
    ];

    it.each(shapes)("is refused through %s", async (_label, write) => {
      const { error, rejection } = await throughModelApi(fx.editor, write);

      expect(error).not.toBeNull();
      expect(rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
      expect(await elapsedOf(fx.oldResultId)).toBeNull();
    });

    it.each([
      [
        "in bulk",
        (db: PolicyDb) =>
          db.testRunResults.updateMany({
            where: { id: fx.oldResultId },
            data: { isDeleted: true },
          }),
      ],
      [
        "as removing its case from the run does it",
        (db: PolicyDb) =>
          db.testRunResults.updateMany({
            where: {
              isDeleted: false,
              testRunCase: { testRunId: fx.runId },
            },
            data: { isDeleted: true },
          }),
      ],
      [
        "through the run case",
        (db: PolicyDb) =>
          db.testRunCases.update({
            where: { id: fx.runCaseId },
            data: {
              results: {
                updateMany: {
                  where: { id: fx.oldResultId },
                  data: { isDeleted: true },
                },
              },
            },
          }),
      ],
    ])(
      "does not let a result be deleted after the window: %s",
      async (_label, write) => {
        const { error, rejection } = await throughModelApi(fx.editor, write);

        expect(error).not.toBeNull();
        expect(rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
        for (const id of [fx.oldResultId, fx.freshResultId]) {
          const row = await raw.testRunResults.findUniqueOrThrow({
            where: { id },
          });
          expect(row.isDeleted).toBe(false);
        }
      }
    );

    it("lets a result be deleted while its window is open", async () => {
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.testRunResults.updateMany({
          where: { id: fx.freshResultId },
          data: { isDeleted: true },
        })
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
      const row = await raw.testRunResults.findUniqueOrThrow({
        where: { id: fx.freshResultId },
      });
      expect(row.isDeleted).toBe(true);
      await raw.testRunResults.update({
        where: { id: fx.freshResultId },
        data: { isDeleted: false },
      });
    });

    it("does not let a deleted result be restored after the window", async () => {
      await raw.testRunResults.update({
        where: { id: fx.oldResultId },
        data: { isDeleted: true },
      });
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.testRunResults.updateMany({
          where: { id: fx.oldResultId },
          data: { isDeleted: false },
        })
      );

      expect(error).not.toBeNull();
      expect(rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
      const row = await raw.testRunResults.findUniqueOrThrow({
        where: { id: fx.oldResultId },
      });
      expect(row.isDeleted).toBe(true);
      await raw.testRunResults.update({
        where: { id: fx.oldResultId },
        data: { isDeleted: false },
      });
    });

    it.each([
      ["a result still in its window", () => fx.freshResultId],
      ["an old result, to bring it back into the window", () => fx.oldResultId],
    ])(
      "does not let the time a result was recorded at be changed: %s",
      async (_label, resultId) => {
        const before = await raw.testRunResults.findUniqueOrThrow({
          where: { id: resultId() },
        });
        const { error } = await throughModelApi(fx.editor, (db) =>
          db.testRunResults.update({
            where: { id: resultId() },
            data: { elapsed: 5, executedAt: new Date() },
          })
        );

        expect(error).not.toBeNull();
        const after = await raw.testRunResults.findUniqueOrThrow({
          where: { id: resultId() },
        });
        expect(after.executedAt).toEqual(before.executedAt);
        expect(after.elapsed).toBe(before.elapsed);
      }
    );

    it("gives a result recorded as in the future the current time", async () => {
      const template = await raw.testRunResults.findUniqueOrThrow({
        where: { id: fx.freshResultId },
      });
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.testRunResults.create({
          data: {
            testRunId: fx.runId,
            testRunCaseId: fx.runCaseId,
            statusId: template.statusId,
            executedById: fx.editor.id,
            executedAt: new Date(Date.now() + 365 * 86_400_000),
            elapsed: 4242,
          },
        })
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
      const created = await raw.testRunResults.findFirstOrThrow({
        where: { testRunId: fx.runId, elapsed: 4242 },
      });
      expect(Math.abs(created.executedAt.getTime() - Date.now())).toBeLessThan(
        60_000
      );
    });

    it("allows the edit while the window is open", async () => {
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.testRunResults.updateMany({
          where: { id: fx.freshResultId },
          data: { elapsed: 7 },
        })
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
      expect(await elapsedOf(fx.freshResultId)).toBe(7);
    });

    it("allows a system administrator after the window", async () => {
      const { error } = await throughModelApi(fx.admin, (db) =>
        db.testRunResults.updateMany({
          where: { id: fx.oldResultId },
          data: { elapsed: 9 },
        })
      );

      expect(error).toBeNull();
      expect(await elapsedOf(fx.oldResultId)).toBe(9);
      await raw.testRunResults.update({
        where: { id: fx.oldResultId },
        data: { elapsed: null },
      });
    });
  });

  describe("a step result, after its result's edit window", () => {
    let stepId: number;
    let otherStepId: number;
    let statusId: number;
    let otherStatusId: number;
    let oldStepResultId: number;
    let issueId: number;

    const stepResult = (id: number) =>
      raw.testRunStepResults.findUniqueOrThrow({ where: { id } });

    beforeAll(async () => {
      const result = await raw.testRunResults.findUniqueOrThrow({
        where: { id: fx.oldResultId },
      });
      statusId = result.statusId;
      otherStatusId = (
        await raw.status.findFirstOrThrow({
          where: { isDeleted: false, id: { not: statusId } },
        })
      ).id;
      stepId = (
        await raw.steps.create({ data: { testCaseId: fx.caseId, order: 100 } })
      ).id;
      otherStepId = (
        await raw.steps.create({ data: { testCaseId: fx.caseId, order: 101 } })
      ).id;
      oldStepResultId = (
        await raw.testRunStepResults.create({
          data: { testRunResultId: fx.oldResultId, stepId, statusId },
        })
      ).id;
      issueId = (
        await raw.issue.create({
          data: {
            name: `${TAG}-step-issue`,
            title: `${TAG} step issue`,
            projectId: fx.projectId,
            createdById: fx.editor.id,
          },
        })
      ).id;
    });

    it.each([
      [
        "update",
        (db: PolicyDb) =>
          db.testRunStepResults.update({
            where: { id: oldStepResultId },
            data: { statusId: otherStatusId },
          }),
      ],
      [
        "updateMany",
        (db: PolicyDb) =>
          db.testRunStepResults.updateMany({
            where: { id: oldStepResultId },
            data: { statusId: otherStatusId },
          }),
      ],
      [
        "a nested updateMany under the result that sets nothing on the result",
        (db: PolicyDb) =>
          db.testRunResults.update({
            where: { id: fx.oldResultId },
            data: {
              stepResults: {
                updateMany: {
                  where: { id: oldStepResultId },
                  data: { statusId: otherStatusId },
                },
              },
            },
          }),
      ],
      [
        "a soft delete while its result stands",
        (db: PolicyDb) =>
          db.testRunStepResults.updateMany({
            where: { id: oldStepResultId },
            data: { isDeleted: true },
          }),
      ],
    ])("is not changed through %s", async (_label, write) => {
      const { error, rejection } = await throughModelApi(fx.editor, write);

      expect(error).not.toBeNull();
      expect(rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
      const row = await stepResult(oldStepResultId);
      expect(row.statusId).toBe(statusId);
      expect(row.isDeleted).toBe(false);
    });

    it("is not added under the old result", async () => {
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.testRunStepResults.create({
          data: {
            testRunResultId: fx.oldResultId,
            stepId: otherStepId,
            statusId,
          },
        })
      );

      expect(error).not.toBeNull();
      expect(rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
      expect(
        await raw.testRunStepResults.count({
          where: { testRunResultId: fx.oldResultId, stepId: otherStepId },
        })
      ).toBe(0);
    });

    it("can still have an issue linked to it", async () => {
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.testRunStepResults.update({
          where: { id: oldStepResultId },
          data: { issues: { connect: [{ id: issueId }] } },
        })
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
      const linked = await raw.testRunStepResults.findUniqueOrThrow({
        where: { id: oldStepResultId },
        select: { issues: { select: { id: true } } },
      });
      expect(linked.issues).toEqual([{ id: issueId }]);
    });

    it("is deleted with its case from the run once the result was deleted before", async () => {
      await raw.testRunResults.update({
        where: { id: fx.oldResultId },
        data: { isDeleted: true },
      });
      try {
        const { error, rejection } = await throughModelApi(fx.editor, (db) =>
          db.testRunStepResults.updateMany({
            where: {
              isDeleted: false,
              testRunResult: { testRunCase: { testRunId: fx.runId } },
              testRunResultId: fx.oldResultId,
            },
            data: { isDeleted: true },
          })
        );

        expect(error).toBeNull();
        expect(rejection).toBeUndefined();
        expect((await stepResult(oldStepResultId)).isDeleted).toBe(true);
      } finally {
        await raw.testRunStepResults.update({
          where: { id: oldStepResultId },
          data: { isDeleted: false },
        });
        await raw.testRunResults.update({
          where: { id: fx.oldResultId },
          data: { isDeleted: false },
        });
      }
    });

    it("is recorded with a new result even when editing is off", async () => {
      await setConfig(EDIT_WINDOW, 0);
      try {
        const { error, rejection } = await throughModelApi(fx.editor, (db) =>
          db.testRunResults.create({
            data: {
              testRunId: fx.runId,
              testRunCaseId: fx.runCaseId,
              statusId,
              executedById: fx.editor.id,
              elapsed: 5151,
              stepResults: {
                create: [
                  { stepId, statusId },
                  { stepId: otherStepId, statusId: otherStatusId },
                ],
              },
            },
          })
        );

        expect(error).toBeNull();
        expect(rejection).toBeUndefined();
        const recorded = await raw.testRunResults.findFirstOrThrow({
          where: { testRunId: fx.runId, elapsed: 5151 },
          select: { id: true, stepResults: { select: { stepId: true } } },
        });
        expect(recorded.stepResults).toHaveLength(2);

        const later = await throughModelApi(fx.editor, (db) =>
          db.testRunStepResults.updateMany({
            where: { testRunResultId: recorded.id },
            data: { statusId },
          })
        );
        expect(later.rejection).toEqual({ code: "EDIT_WINDOW_EXPIRED" });
      } finally {
        await setConfig(EDIT_WINDOW, 60);
      }
    });

    it("can be changed while its result's window is open, and by a system administrator after it", async () => {
      const fresh = await raw.testRunStepResults.create({
        data: { testRunResultId: fx.freshResultId, stepId, statusId },
      });
      const editorWrite = await throughModelApi(fx.editor, (db) =>
        db.testRunStepResults.update({
          where: { id: fresh.id },
          data: { statusId: otherStatusId },
        })
      );
      expect(editorWrite.error).toBeNull();
      expect((await stepResult(fresh.id)).statusId).toBe(otherStatusId);

      const adminWrite = await throughModelApi(fx.admin, (db) =>
        db.testRunStepResults.update({
          where: { id: oldStepResultId },
          data: { statusId: otherStatusId },
        })
      );
      expect(adminWrite.error).toBeNull();
      expect((await stepResult(oldStepResultId)).statusId).toBe(otherStatusId);
      await raw.testRunStepResults.update({
        where: { id: oldStepResultId },
        data: { statusId },
      });
    });
  });

  describe("completing a run or a session", () => {
    const runCompleted = async () =>
      (await raw.testRuns.findUniqueOrThrow({ where: { id: fx.runId } }))
        .isCompleted;

    const shapes: Array<[string, (db: PolicyDb) => Promise<unknown>]> = [
      [
        "update",
        (db) =>
          db.testRuns.update({
            where: { id: fx.runId },
            data: { isCompleted: true },
          }),
      ],
      [
        "updateManyAndReturn",
        (db) =>
          db.testRuns.updateManyAndReturn({
            where: { id: fx.runId },
            data: { isCompleted: true },
          }),
      ],
      [
        "an operation inside a transaction",
        (db) =>
          db.$transaction([
            db.testRuns.updateMany({
              where: { id: { in: [fx.runId] } },
              data: { isCompleted: true },
            }),
          ]),
      ],
    ];

    it.each(shapes)(
      "is refused without the right to close, through %s",
      async (_label, write) => {
        const { error, rejection } = await throughModelApi(fx.editor, write);

        expect(error).not.toBeNull();
        expect(rejection).toEqual({
          code: "COMPLETE_NOT_PERMITTED",
          entityType: "RUN",
          entityIds: [fx.runId],
        });
        expect(await runCompleted()).toBe(false);
      }
    );

    it("is refused for a session too", async () => {
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.sessions.updateMany({
          where: { id: fx.sessionId },
          data: { isCompleted: true },
        })
      );

      expect(error).not.toBeNull();
      expect(rejection).toEqual({
        code: "COMPLETE_NOT_PERMITTED",
        entityType: "SESSION",
        entityIds: [fx.sessionId],
      });
    });

    describe("and a milestone", () => {
      const milestoneCompleted = async () =>
        (
          await raw.milestones.findUniqueOrThrow({
            where: { id: fx.milestoneId },
          })
        ).isCompleted;

      it("is refused without the right to close", async () => {
        const { error, rejection } = await throughModelApi(fx.editor, (db) =>
          db.milestones.update({
            where: { id: fx.milestoneId },
            data: { isCompleted: true },
          })
        );

        expect(error).not.toBeNull();
        expect(rejection).toEqual({
          code: "COMPLETE_NOT_PERMITTED",
          entityType: "MILESTONE",
          entityIds: [fx.milestoneId],
        });
        expect(await milestoneCompleted()).toBe(false);
      });

      it("lets a user who cannot close save an open milestone with the flag it already has", async () => {
        const name = `${TAG}-milestone renamed`;
        const { error, rejection } = await throughModelApi(fx.editor, (db) =>
          db.milestones.update({
            where: { id: fx.milestoneId },
            data: { name, isCompleted: false },
          })
        );

        expect(error).toBeNull();
        expect(rejection).toBeUndefined();
        expect(
          (
            await raw.milestones.findUniqueOrThrow({
              where: { id: fx.milestoneId },
            })
          ).name
        ).toBe(name);
      });

      it("is completed and reopened with the right to close, and not reopened without it", async () => {
        const mayClose = [`Milestones:${fx.projectId}`] as const;
        const completed = await throughModelApi(
          fx.closer,
          (db) =>
            db.milestones.update({
              where: { id: fx.milestoneId },
              data: { isCompleted: true },
            }),
          [...mayClose]
        );
        expect(completed.error).toBeNull();
        expect(await milestoneCompleted()).toBe(true);

        const refused = await throughModelApi(fx.editor, (db) =>
          db.milestones.update({
            where: { id: fx.milestoneId },
            data: { isCompleted: false },
          })
        );
        expect(refused.rejection).toMatchObject({
          code: "COMPLETE_NOT_PERMITTED",
          entityType: "MILESTONE",
        });
        expect(await milestoneCompleted()).toBe(true);

        const reopened = await throughModelApi(
          fx.closer,
          (db) =>
            db.milestones.update({
              where: { id: fx.milestoneId },
              data: { isCompleted: false },
            }),
          [...mayClose]
        );
        expect(reopened.error).toBeNull();
        expect(await milestoneCompleted()).toBe(false);
      });
    });

    it("lets a user who cannot close save an open run with the flag it already has", async () => {
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.testRuns.update({
          where: { id: fx.runId },
          data: { isCompleted: false },
        })
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
      expect(await runCompleted()).toBe(false);
    });

    it("is refused through an update that also moves the run's id", async () => {
      const { error, rejection } = await throughModelApi(
        fx.closer,
        (db) =>
          db.testRuns.updateMany({
            where: { id: { in: [fx.runId] } },
            data: { id: { decrement: 1 }, isCompleted: true },
          }),
        [`TestRuns:${fx.projectId}`]
      );

      expect(error).not.toBeNull();
      expect(rejection).toEqual({ code: "ID_CHANGE_NOT_PERMITTED" });
      expect(await runCompleted()).toBe(false);
    });

    it("is refused, even with the right to close, when the route resolved nothing for the project", async () => {
      const { error, rejection } = await throughModelApi(fx.closer, (db) =>
        db.testRuns.update({
          where: { id: fx.runId },
          data: { isCompleted: true },
        })
      );

      expect(error).not.toBeNull();
      expect(rejection?.code).toBe("COMPLETE_NOT_PERMITTED");
      expect(await runCompleted()).toBe(false);
    });

    it("is allowed with the right to close", async () => {
      const { error, rejection } = await throughModelApi(
        fx.closer,
        (db) =>
          db.testRuns.update({
            where: { id: fx.runId },
            data: { isCompleted: true },
          }),
        [`TestRuns:${fx.projectId}`]
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
      expect(await runCompleted()).toBe(true);
    });

    it("does not let a write that changes nothing undo a completion it raced with", async () => {
      // Another writer completes the run and keeps its transaction open.
      let finish!: () => void;
      const mayFinish = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let lockIsHeld!: () => void;
      const holdingLock = new Promise<void>((resolve) => {
        lockIsHeld = resolve;
      });
      const completing = raw.$transaction(async (other) => {
        await other.testRuns.update({
          where: { id: fx.raceRunId },
          data: { isCompleted: true },
        });
        lockIsHeld();
        await mayFinish;
      });
      await holdingLock;

      // Meanwhile a request writes "open" over the run it still reads as open.
      const racing = throughModelApi(
        fx.closer,
        (db) =>
          db.testRuns.updateManyAndReturn({
            where: { id: fx.raceRunId },
            data: { isCompleted: false },
          }),
        [`TestRuns:${fx.projectId}`]
      );
      await new Promise((resolve) => setTimeout(resolve, 400));
      finish();
      await completing;
      const { error, rejection } = await racing;

      expect(error).not.toBeNull();
      expect(rejection?.code).toBe("COMPLETE_NOT_PERMITTED");
      const row = await raw.testRuns.findUniqueOrThrow({
        where: { id: fx.raceRunId },
      });
      expect(row.isCompleted).toBe(true);
    });

    it("does not let a completed run be reopened, in a form the request guard does not see", async () => {
      const { error, rejection } = await throughModelApi(
        fx.closer,
        (db) =>
          db.testRuns.updateManyAndReturn({
            where: { id: fx.runId },
            data: { isCompleted: false },
          }),
        [`TestRuns:${fx.projectId}`]
      );

      expect(error).not.toBeNull();
      expect(rejection).toEqual({
        code: "COMPLETE_NOT_PERMITTED",
        entityType: "RUN",
        entityIds: [fx.runId],
      });
      expect(await runCompleted()).toBe(true);
    });
  });

  describe("a restricted field's value on a session result or a session", () => {
    const RESTRICTED = {
      code: "RESTRICTED_FIELD",
      message: expect.stringContaining("is restricted"),
    };
    let plain: AuthUser;
    let restrictedFieldId: number;
    let restrictedSystemName: string;
    let openFieldId: number;
    let restrictedCaseFieldId: number;
    let resultId: number;
    let statusId: number;
    const fieldIds = { result: [] as number[], case: [] as number[] };

    const valuesOf = (where: Record<string, unknown>) =>
      raw.resultFieldValues.findMany({ where, orderBy: { id: "asc" } });

    beforeAll(async () => {
      const textType = await raw.caseFieldTypes.findFirstOrThrow({
        where: { type: "Text String" },
      });
      const makeResultField = async (label: string, isRestricted: boolean) => {
        const field = await raw.resultFields.create({
          data: {
            displayName: `${TAG} ${label}`,
            systemName: `${TAG}_${label}`.replace(/[^a-z0-9_]/gi, "_"),
            typeId: textType.id,
            isRestricted,
            defaultValue: isRestricted ? "low" : null,
          },
        });
        fieldIds.result.push(field.id);
        return field;
      };
      const restricted = await makeResultField("severity", true);
      restrictedFieldId = restricted.id;
      restrictedSystemName = restricted.systemName;
      openFieldId = (await makeResultField("notes", false)).id;
      const caseField = await raw.caseFields.create({
        data: {
          displayName: `${TAG} charter owner`,
          systemName: `${TAG}_charter_owner`.replace(/[^a-z0-9_]/gi, "_"),
          typeId: textType.id,
          isRestricted: true,
        },
      });
      fieldIds.case.push(caseField.id);
      restrictedCaseFieldId = caseField.id;

      // Everything a tester has, without the restricted-fields areas.
      const role = await raw.roles.create({
        data: {
          name: `${TAG}-plain`,
          rolePermissions: {
            create: Object.values(ApplicationArea)
              .filter(
                (area) =>
                  area !== ApplicationArea.Settings &&
                  !area.endsWith("RestrictedFields")
              )
              .map((area) => ({ area, canAddEdit: true, canDelete: true })),
          },
        },
      });
      created.roles.push(role.id);
      plain = await makeUser("plain", role.id);

      statusId = (
        await raw.status.findFirstOrThrow({ where: { isDeleted: false } })
      ).id;
      resultId = (
        await raw.sessionResults.create({
          data: {
            sessionId: fx.sessionId,
            statusId,
            createdById: plain.id,
          },
        })
      ).id;
    }, 120_000);

    afterAll(async () => {
      await raw.resultFields.deleteMany({
        where: { id: { in: fieldIds.result } },
      });
      await raw.caseFields.deleteMany({ where: { id: { in: fieldIds.case } } });
    });

    const refused: Array<[string, (db: PolicyDb) => Promise<unknown>]> = [
      [
        "a create that names the field by its system name",
        (db) =>
          db.resultFieldValues.create({
            data: {
              value: "high",
              field: { connect: { systemName: restrictedSystemName } },
              sessionResults: { connect: { id: resultId } },
            },
          }),
      ],
      [
        "a new result nested under its session",
        (db) =>
          db.sessions.update({
            where: { id: fx.sessionId },
            data: {
              sessionResults: {
                create: {
                  status: { connect: { id: statusId } },
                  createdBy: { connect: { id: plain.id } },
                  resultFieldValues: {
                    create: [{ fieldId: restrictedFieldId, value: "high" }],
                  },
                },
              },
            },
          }),
      ],
      [
        "connectOrCreate under the result",
        (db) =>
          db.sessionResults.update({
            where: { id: resultId },
            data: {
              resultFieldValues: {
                connectOrCreate: {
                  where: { id: 2147483000 },
                  create: { fieldId: restrictedFieldId, value: "high" },
                },
              },
            },
          }),
      ],
      [
        "a blank row and then its value, in one transaction",
        (db) =>
          db.$transaction(async (tx) => {
            const row = await tx.resultFieldValues.create({
              data: {
                fieldId: restrictedFieldId,
                sessionResultsId: resultId,
                value: "",
              },
            });
            await tx.resultFieldValues.update({
              where: { id: row.id },
              data: { value: "high" },
            });
          }),
      ],
      [
        "a value written to another field and then moved onto this one",
        (db) =>
          db.$transaction(async (tx) => {
            const row = await tx.resultFieldValues.create({
              data: {
                fieldId: openFieldId,
                sessionResultsId: resultId,
                value: "high",
              },
            });
            await tx.resultFieldValues.update({
              where: { id: row.id },
              data: { fieldId: restrictedFieldId },
            });
          }),
      ],
    ];

    it.each(refused)(
      "is not set without Sessions Restricted Fields, through %s",
      async (_label, write) => {
        const { error, rejection } = await throughModelApi(plain, write);

        expect(error).not.toBeNull();
        expect(rejection).toEqual(RESTRICTED);
        expect(await valuesOf({ fieldId: restrictedFieldId })).toEqual([]);
      }
    );

    it("lets the same user send the field blank or at its default, and fill in other fields", async () => {
      const { error, rejection } = await throughModelApi(plain, (db) =>
        db.resultFieldValues.createMany({
          data: [
            {
              fieldId: restrictedFieldId,
              sessionResultsId: resultId,
              value: "low",
            },
            { fieldId: openFieldId, sessionResultsId: resultId, value: "seen" },
          ],
        })
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
      expect(
        (await valuesOf({ sessionResultsId: resultId })).map((row) => row.value)
      ).toEqual(["low", "seen"]);
    });

    it("lets that user keep the stored value on an edit, and not change it", async () => {
      const [stored] = await valuesOf({ fieldId: restrictedFieldId });
      const same = await throughModelApi(plain, (db) =>
        db.resultFieldValues.update({
          where: { id: stored.id },
          data: { value: "low" },
        })
      );
      expect(same.error).toBeNull();

      const changed = await throughModelApi(plain, (db) =>
        db.resultFieldValues.updateManyAndReturn({
          where: { id: stored.id },
          data: { value: "critical" },
        })
      );
      expect(changed.rejection).toEqual(RESTRICTED);
      expect((await valuesOf({ id: stored.id }))[0].value).toBe("low");
    });

    it("is set by a user whose role has Sessions Restricted Fields", async () => {
      const [stored] = await valuesOf({ fieldId: restrictedFieldId });
      const { error, rejection } = await throughModelApi(fx.editor, (db) =>
        db.resultFieldValues.update({
          where: { id: stored.id },
          data: { value: "critical" },
        })
      );

      expect(error).toBeNull();
      expect(rejection).toBeUndefined();
      expect((await valuesOf({ id: stored.id }))[0].value).toBe("critical");
    });

    describe("on a test case", () => {
      let caseFieldSystemName: string;
      let openCaseFieldId: number;

      // A top-level write of a value is refused by the request-level guard
      // before the row-level one sees it; both say the field is restricted.
      const expectRestricted = (outcome: {
        error: unknown;
        rejection?: unknown;
      }) => {
        expect(outcome.error).not.toBeNull();
        expect(
          `${String((outcome.error as Error)?.message)} ${JSON.stringify(outcome.rejection ?? null)}`
        ).toContain("is restricted");
      };

      const caseValues = () =>
        raw.caseFieldValues.findMany({
          where: { testCaseId: fx.caseId, fieldId: restrictedCaseFieldId },
          orderBy: { id: "asc" },
        });

      beforeAll(async () => {
        caseFieldSystemName = (
          await raw.caseFields.findUniqueOrThrow({
            where: { id: restrictedCaseFieldId },
          })
        ).systemName;
        const textType = await raw.caseFieldTypes.findFirstOrThrow({
          where: { type: "Text String" },
        });
        const open = await raw.caseFields.create({
          data: {
            displayName: `${TAG} case notes`,
            systemName: `${TAG}_case_notes`.replace(/[^a-z0-9_]/gi, "_"),
            typeId: textType.id,
          },
        });
        fieldIds.case.push(open.id);
        openCaseFieldId = open.id;
      });

      afterAll(async () => {
        await raw.caseFieldValues.deleteMany({
          where: {
            testCaseId: fx.caseId,
            fieldId: { in: [restrictedCaseFieldId, openCaseFieldId] },
          },
        });
      });

      const refusedOnCase: Array<[string, (db: PolicyDb) => Promise<unknown>]> =
        [
          [
            "a value nested under an update of the case",
            (db) =>
              db.repositoryCases.update({
                where: { id: fx.caseId },
                data: {
                  caseFieldValues: {
                    create: [{ fieldId: restrictedCaseFieldId, value: "Ada" }],
                  },
                },
              }),
          ],
          [
            "a create that names the field by its system name",
            (db) =>
              db.caseFieldValues.create({
                data: {
                  value: "Ada",
                  field: { connect: { systemName: caseFieldSystemName } },
                  testCase: { connect: { id: fx.caseId } },
                },
              }),
          ],
          [
            "a blank row and then its value, in one transaction",
            (db) =>
              db.$transaction(async (tx) => {
                const row = await tx.caseFieldValues.create({
                  data: {
                    fieldId: restrictedCaseFieldId,
                    testCaseId: fx.caseId,
                    value: "",
                  },
                });
                await tx.caseFieldValues.update({
                  where: { id: row.id },
                  data: { value: "Ada" },
                });
              }),
          ],
          [
            "a value written to another field and then moved onto this one",
            (db) =>
              db.$transaction(async (tx) => {
                const row = await tx.caseFieldValues.create({
                  data: {
                    fieldId: openCaseFieldId,
                    testCaseId: fx.caseId,
                    value: "Ada",
                  },
                });
                await tx.caseFieldValues.update({
                  where: { id: row.id },
                  data: { fieldId: restrictedCaseFieldId },
                });
              }),
          ],
        ];

      it.each(refusedOnCase)(
        "is not set without Test Case Restricted Fields, through %s",
        async (_label, write) => {
          expectRestricted(await throughModelApi(plain, write));
          expect(await caseValues()).toEqual([]);
        }
      );

      it("is set by a user whose role has Test Case Restricted Fields, and then held against the rest", async () => {
        const allowed = await throughModelApi(fx.editor, (db) =>
          db.caseFieldValues.create({
            data: {
              fieldId: restrictedCaseFieldId,
              testCaseId: fx.caseId,
              value: "Ada",
            },
          })
        );
        expect(allowed.error).toBeNull();
        const [row] = await caseValues();
        expect(row.value).toBe("Ada");

        // The case form sends every field again: an unchanged value passes.
        const same = await throughModelApi(plain, (db) =>
          db.caseFieldValues.update({
            where: { id: row.id },
            data: { value: "Ada" },
          })
        );
        expect(same.error).toBeNull();

        const changedMany = await throughModelApi(plain, (db) =>
          db.caseFieldValues.updateMany({
            where: { testCaseId: fx.caseId },
            data: { value: "Grace" },
          })
        );
        expectRestricted(changedMany);

        const changedReturning = await throughModelApi(plain, (db) =>
          db.caseFieldValues.updateManyAndReturn({
            where: { id: row.id },
            data: { value: "Grace" },
          })
        );
        expectRestricted(changedReturning);

        const cleared = await throughModelApi(plain, (db) =>
          db.caseFieldValues.delete({ where: { id: row.id } })
        );
        expectRestricted(cleared);

        const clearedMany = await throughModelApi(plain, (db) =>
          db.caseFieldValues.deleteMany({
            where: { testCaseId: fx.caseId },
          })
        );
        expectRestricted(clearedMany);

        expect((await caseValues()).map((value) => value.value)).toEqual([
          "Ada",
        ]);
      });

      it("leaves a field that is not restricted to Test Case Repository Add/Edit", async () => {
        const { error, rejection } = await throughModelApi(plain, (db) =>
          db.caseFieldValues.create({
            data: {
              fieldId: openCaseFieldId,
              testCaseId: fx.caseId,
              value: "seen",
            },
          })
        );

        expect(error).toBeNull();
        expect(rejection).toBeUndefined();
      });
    });

    it("holds a session's own field values to it too, deleting a set value included", async () => {
      const create = (db: PolicyDb) =>
        db.sessionFieldValues.create({
          data: {
            sessionId: fx.sessionId,
            fieldId: restrictedCaseFieldId,
            value: "Ada",
          },
        });
      const refusedCreate = await throughModelApi(plain, create);
      expect(refusedCreate.rejection).toEqual(RESTRICTED);

      const allowed = await throughModelApi(fx.editor, create);
      expect(allowed.error).toBeNull();
      const [row] = await raw.sessionFieldValues.findMany({
        where: { fieldId: restrictedCaseFieldId },
      });
      expect(row.value).toBe("Ada");

      const refusedDelete = await throughModelApi(plain, (db) =>
        db.sessionFieldValues.delete({ where: { id: row.id } })
      );
      expect(refusedDelete.rejection).toEqual(RESTRICTED);
      expect(
        await raw.sessionFieldValues.count({ where: { id: row.id } })
      ).toBe(1);
    });
  });
});
