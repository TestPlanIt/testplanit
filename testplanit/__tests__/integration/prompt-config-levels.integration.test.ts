// Which prompt configuration AI work uses, on a real database: the one a
// webhook action names, then the template's, then the project's. The unit
// tests mock the client; this suite checks the levels through the real
// relations, including the template's new column.
//
// Run via (scratch DB only):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/prompt-config-levels.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LLM_FEATURES } from "~/lib/llm/constants";
import { PromptResolver } from "~/lib/llm/services/prompt-resolver.service";
import { createRawDbClient } from "~/lib/rawDbClient";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const STAMP = `pcl-${Date.now().toString(36)}`;
const FEATURE = LLM_FEATURES.TEST_CASE_GENERATION;

describeIntegration("prompt configuration levels (live DB)", () => {
  let adminUserId: string;
  let projectId: number;
  let plainProjectId: number;
  let templateId: number;
  let plainTemplateId: number;
  const configIds: Record<string, string> = {};

  beforeAll(async () => {
    const [{ current_database: dbName }] = await db.$queryRaw<
      Array<{ current_database: string }>
    >`SELECT current_database()`;
    if (dbName !== "tpi_test" && !dbName.startsWith("tpi_")) {
      throw new Error(
        `refusing to run against database "${dbName}" — this suite hard-deletes fixtures and only runs against a tpi_* scratch DB (or tpi_test in CI)`
      );
    }

    const role = await db.roles.findFirst({
      where: { isDefault: true, isDeleted: false },
      select: { id: true },
    });
    if (!role) throw new Error("Test prerequisite: no default role row");
    const admin = await db.user.create({
      data: {
        email: `${STAMP}-admin@example.com`,
        name: `Prompt Levels Admin ${STAMP}`,
        authMethod: "INTERNAL",
        access: "ADMIN",
        accessSource: "MANUAL",
        roleId: role.id,
        password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
      },
      select: { id: true },
    });
    adminUserId = admin.id;

    const config = async (name: string, withPrompt = true) => {
      const row = await db.promptConfig.create({
        data: {
          name: `${STAMP}-${name}`,
          ...(withPrompt
            ? {
                prompts: {
                  create: {
                    feature: FEATURE,
                    systemPrompt: `system of ${name}`,
                    userPrompt: `user of ${name}`,
                    temperature: 0.2,
                    maxOutputTokens: 1000,
                  },
                },
              }
            : {}),
        },
        select: { id: true },
      });
      configIds[name] = row.id;
      return row.id;
    };
    await config("action");
    await config("template");
    await config("project");
    await config("empty", false);

    const project = await db.projects.create({
      data: {
        name: `${STAMP}-project`,
        createdBy: adminUserId,
        promptConfigId: configIds.project,
      },
      select: { id: true },
    });
    projectId = project.id;
    const plainProject = await db.projects.create({
      data: { name: `${STAMP}-plain-project`, createdBy: adminUserId },
      select: { id: true },
    });
    plainProjectId = plainProject.id;

    const template = await db.templates.create({
      data: {
        templateName: `${STAMP}-template`,
        isEnabled: true,
        isDefault: false,
        promptConfigId: configIds.template,
      },
      select: { id: true },
    });
    templateId = template.id;
    const plainTemplate = await db.templates.create({
      data: {
        templateName: `${STAMP}-plain-template`,
        isEnabled: true,
        isDefault: false,
      },
      select: { id: true },
    });
    plainTemplateId = plainTemplate.id;
  });

  afterAll(async () => {
    await db.templates.deleteMany({
      where: { id: { in: [templateId, plainTemplateId] } },
    });
    await db.projects.deleteMany({
      where: { id: { in: [projectId, plainProjectId] } },
    });
    await db.promptConfig.deleteMany({
      where: { id: { in: Object.values(configIds) } },
    });
    await db.user.delete({ where: { id: adminUserId } });
    await db.$disconnect();
  });

  const resolve = (
    project: number | undefined,
    options?: { templateId?: number; promptConfigId?: string }
  ) => new PromptResolver(db as never).resolve(FEATURE, project, options);

  it("uses the project's configuration when the template has none", async () => {
    const prompt = await resolve(projectId, { templateId: plainTemplateId });

    expect(prompt.source).toBe("project");
    expect(prompt.systemPrompt).toBe("system of project");
  });

  it("uses the template's configuration ahead of the project's", async () => {
    const prompt = await resolve(projectId, { templateId });

    expect(prompt.source).toBe("template");
    expect(prompt.systemPrompt).toBe("system of template");
    expect(prompt.promptConfigName).toBe(`${STAMP}-template`);
  });

  it("uses the template's configuration in a project that has none", async () => {
    const prompt = await resolve(plainProjectId, { templateId });

    expect(prompt.source).toBe("template");
  });

  it("uses the configuration a webhook action names ahead of both", async () => {
    const prompt = await resolve(projectId, {
      templateId,
      promptConfigId: configIds.action,
    });

    expect(prompt.source).toBe("webhook_action");
    expect(prompt.systemPrompt).toBe("system of action");
  });

  it("skips a configuration with no prompt for the feature", async () => {
    const prompt = await resolve(projectId, {
      templateId,
      promptConfigId: configIds.empty,
    });

    expect(prompt.source).toBe("template");
  });

  it("skips an inactive configuration and a deleted one, level by level", async () => {
    await db.promptConfig.update({
      where: { id: configIds.action },
      data: { isActive: false },
    });
    await db.promptConfig.update({
      where: { id: configIds.template },
      data: { isDeleted: true },
    });

    const prompt = await resolve(projectId, {
      templateId,
      promptConfigId: configIds.action,
    });

    expect(prompt.source).toBe("project");
  });

  it("clears the template's configuration when the configuration row is removed", async () => {
    await db.promptConfig.delete({ where: { id: configIds.template } });

    const template = await db.templates.findUnique({
      where: { id: templateId },
      select: { promptConfigId: true },
    });
    expect(template?.promptConfigId).toBeNull();
  });
});
