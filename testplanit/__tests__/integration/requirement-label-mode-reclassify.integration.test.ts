// Live-DB proof for a project that classifies requirements by label on a
// tracker that also has issue types (GitLab), and for a switch between
// classifying by type and by label.
//
// Run via (scratch DB only):
//   DATABASE_URL=<scratch> RUN_DB_INTEGRATION=1 pnpm exec vitest run \
//     __tests__/integration/requirement-label-mode-reclassify.integration.test.ts

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRawDbClient } from "~/lib/rawDbClient";
import { matchesRequirementDesignation } from "~/lib/integrations/requirementTypeConfig";
import { reclassifyRequirementsForIntegration } from "~/lib/services/requirementHierarchy";

const RUN_INTEGRATION = process.env.RUN_DB_INTEGRATION === "1";
const HAS_DB_URL = Boolean(process.env.DATABASE_URL);
const describeIntegration =
  RUN_INTEGRATION && HAS_DB_URL ? describe : describe.skip;

const db = createRawDbClient();
const STAMP = `rlm-${Date.now()}`;

interface Fixture {
  key: string;
  issueTypeId: string | null;
  labels: string[] | null;
  isRequirement: boolean;
  /** Which integration and project the row belongs to. */
  place?: "other-integration" | "other-project" | "native";
  overrides?: Record<string, unknown>;
}

// Every row is a GitLab-style issue unless `place` says otherwise.
const FIXTURES: Fixture[] = [
  {
    key: "requirement",
    issueTypeId: "issue",
    labels: ["requirement"],
    isRequirement: false,
  },
  { key: "bug", issueTypeId: "issue", labels: ["bug"], isRequirement: false },
  {
    key: "bug-flagged",
    issueTypeId: "issue",
    labels: ["bug"],
    isRequirement: true,
  },
  {
    key: "both-labels",
    issueTypeId: "issue",
    labels: ["bug", "feature"],
    isRequirement: false,
  },
  {
    key: "incident",
    issueTypeId: "incident",
    labels: [],
    isRequirement: false,
  },
  {
    key: "incident-requirement",
    issueTypeId: "incident",
    labels: ["requirement"],
    isRequirement: false,
  },
  { key: "no-labels", issueTypeId: "issue", labels: null, isRequirement: true },
  // A label named like a type id must not match in label mode, and a type id
  // must not match through a label in type mode.
  {
    key: "label-named-incident",
    issueTypeId: "issue",
    labels: ["incident"],
    isRequirement: false,
  },
  {
    key: "pinned-off",
    issueTypeId: "issue",
    labels: ["requirement"],
    isRequirement: false,
    overrides: { requirementOverride: "FORCE_OFF" },
  },
  {
    key: "pinned-on",
    issueTypeId: "issue",
    labels: ["bug"],
    isRequirement: true,
    overrides: { requirementOverride: "FORCE_ON" },
  },
  {
    key: "deleted",
    issueTypeId: "issue",
    labels: ["requirement"],
    isRequirement: false,
    overrides: { isDeleted: true },
  },
  {
    key: "other-integration",
    issueTypeId: "issue",
    labels: ["requirement"],
    isRequirement: false,
    place: "other-integration",
  },
  {
    key: "other-project",
    issueTypeId: "issue",
    labels: ["requirement"],
    isRequirement: false,
    place: "other-project",
  },
  {
    key: "native",
    issueTypeId: null,
    labels: ["requirement"],
    isRequirement: false,
    place: "native",
  },
];

/** The rows the reclassification may touch, and what the sync would decide. */
const IN_SCOPE = FIXTURES.filter(
  (f) =>
    !f.place && !f.overrides?.requirementOverride && !f.overrides?.isDeleted
);

describeIntegration("requirement reclassification by label (live DB)", () => {
  let adminUserId: string;
  let projectId: number;
  let otherProjectId: number;
  let integrationId: number;
  let otherIntegrationId: number;
  const ids: Record<string, number> = {};

  async function flags(): Promise<Record<string, boolean>> {
    const rows = await db.issue.findMany({
      where: { id: { in: Object.values(ids) } },
      select: { id: true, isRequirement: true },
    });
    const byId = new Map(rows.map((row) => [row.id, row.isRequirement]));
    return Object.fromEntries(
      Object.entries(ids).map(([key, id]) => [key, byId.get(id) as boolean])
    );
  }

  /** Every in-scope row carries the flag the sync rule gives it; the rest
   *  keep the flag they were created with. */
  function expectFlags(
    actual: Record<string, boolean>,
    entries: string[],
    mode: "type" | "label"
  ) {
    for (const fixture of FIXTURES) {
      const inScope = IN_SCOPE.includes(fixture);
      const expected = inScope
        ? matchesRequirementDesignation(
            entries,
            { issueTypeId: fixture.issueTypeId, labels: fixture.labels },
            mode
          )
        : fixture.isRequirement;
      expect(actual[fixture.key], fixture.key).toBe(expected);
    }
  }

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
    });
    if (!role) throw new Error("Test prerequisite: no default role row");

    const admin = await db.user.create({
      data: {
        email: `${STAMP}-admin@example.com`,
        name: `Label Mode Admin ${STAMP}`,
        authMethod: "INTERNAL",
        access: "ADMIN",
        accessSource: "MANUAL",
        roleId: role.id,
        password: "$2a$10$placeholderplaceholderplaceholderplaceholder",
      },
      select: { id: true },
    });
    adminUserId = admin.id;

    projectId = (
      await db.projects.create({
        data: { name: `${STAMP}-project`, createdBy: adminUserId },
        select: { id: true },
      })
    ).id;
    otherProjectId = (
      await db.projects.create({
        data: { name: `${STAMP}-other-project`, createdBy: adminUserId },
        select: { id: true },
      })
    ).id;

    const createIntegration = async (name: string) =>
      (
        await db.integration.create({
          data: {
            name: `${STAMP}-${name}`,
            provider: "GITLAB",
            authType: "API_KEY",
            status: "ACTIVE",
            credentials: {},
            settings: {},
          },
          select: { id: true },
        })
      ).id;
    integrationId = await createIntegration("gitlab");
    otherIntegrationId = await createIntegration("gitlab-other");

    for (const fixture of FIXTURES) {
      const issue = await db.issue.create({
        data: {
          name: `${STAMP}-${fixture.key}`,
          title: `${STAMP}-${fixture.key}`,
          createdById: adminUserId,
          projectId:
            fixture.place === "other-project" ? otherProjectId : projectId,
          ...(fixture.place === "native"
            ? {}
            : {
                integrationId:
                  fixture.place === "other-integration"
                    ? otherIntegrationId
                    : integrationId,
                externalId: `${STAMP}-${fixture.key}`,
              }),
          issueTypeId: fixture.issueTypeId,
          data: fixture.labels === null ? {} : { labels: fixture.labels },
          isRequirement: fixture.isRequirement,
          ...(fixture.overrides ?? {}),
        } as any,
        select: { id: true },
      });
      ids[fixture.key] = issue.id;
    }
  });

  afterAll(async () => {
    await db.issue.deleteMany({ where: { id: { in: Object.values(ids) } } });
    await db.projects.deleteMany({
      where: { id: { in: [projectId, otherProjectId] } },
    });
    await db.integration.deleteMany({
      where: { id: { in: [integrationId, otherIntegrationId] } },
    });
    await db.user.delete({ where: { id: adminUserId } });
    await db.$disconnect();
  });

  it("by label: flags exactly the issues carrying a selected label", async () => {
    const result = await reclassifyRequirementsForIntegration(
      projectId,
      integrationId,
      ["requirement", "feature"],
      "label"
    );
    const actual = await flags();

    expectFlags(actual, ["requirement", "feature"], "label");
    // requirement, both-labels, incident-requirement
    expect(result.classified).toBe(3);
    // bug-flagged, no-labels
    expect(result.declassified).toBe(2);
    expect(actual["label-named-incident"]).toBe(false);
  });

  it("by label: a selection change adds and removes in one pass", async () => {
    await reclassifyRequirementsForIntegration(
      projectId,
      integrationId,
      ["bug"],
      "label"
    );

    expectFlags(await flags(), ["bug"], "label");
  });

  it("switching to type: flags by issue type, not through a label of the same name", async () => {
    await reclassifyRequirementsForIntegration(
      projectId,
      integrationId,
      ["incident"],
      "type"
    );
    const actual = await flags();

    expectFlags(actual, ["incident"], "type");
    expect(actual.incident).toBe(true);
    expect(actual["incident-requirement"]).toBe(true);
    expect(actual["label-named-incident"]).toBe(false);
    expect(actual["bug-flagged"]).toBe(false);
  });

  it("switching back to label with nothing selected leaves no requirement", async () => {
    const result = await reclassifyRequirementsForIntegration(
      projectId,
      integrationId,
      [],
      "label"
    );
    const actual = await flags();

    expectFlags(actual, [], "label");
    expect(result.classified).toBe(0);
  });

  it("never touches overridden or deleted rows, another integration, another project or native issues", async () => {
    const actual = await flags();

    expect(actual["pinned-off"]).toBe(false);
    expect(actual["pinned-on"]).toBe(true);
    expect(actual.deleted).toBe(false);
    expect(actual["other-integration"]).toBe(false);
    expect(actual["other-project"]).toBe(false);
    expect(actual.native).toBe(false);
  });
});
