// lib/services/connectionGrants.ts
//
// Which projects may use a connection a system administrator has limited to
// selected projects, and what happens to a project's links when the
// administrator narrows that list.
//
// An issue integration or a code repository connection is open to every
// project until `limitToProjects` is set. From then on a project needs a grant
// row, and an integration's grant can also name the external projects the
// project may link there.
import type { TxClient } from "~/lib/zenstack";

export const INTEGRATION_NOT_GRANTED_MESSAGE =
  "This issue integration is not available to this project. A system administrator chooses which projects can use it.";
export const EXTERNAL_PROJECT_NOT_GRANTED_MESSAGE =
  "This external project is not available to this project. A system administrator chooses which external projects it can link.";
export const CODE_REPOSITORY_NOT_GRANTED_MESSAGE =
  "This code repository connection is not available to this project. A system administrator chooses which projects can use it.";

type GrantReader = Pick<
  TxClient,
  "integration" | "integrationGrant" | "codeRepository" | "codeRepositoryGrant"
>;

/** An external project as a tracker lists it. */
export interface ExternalProjectRef {
  id?: string | null;
  key?: string | null;
  name?: string | null;
}

/** Trimmed, without blanks or repeats (compared without case). */
export function normalizeExternalProjectPatterns(input: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    const pattern = raw.trim();
    const key = pattern.toLowerCase();
    if (!pattern || seen.has(key)) continue;
    seen.add(key);
    out.push(pattern);
  }
  return out;
}

function patternToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`, "i");
}

/**
 * Whether a grant's list covers an external project. An empty list covers
 * every external project. An entry is a name, key or id, compared without
 * case, in which `*` stands for any run of characters (`mobile/*`).
 */
export function externalProjectAllowed(
  patterns: string[],
  project: ExternalProjectRef
): boolean {
  if (patterns.length === 0) return true;
  const candidates = [project.id, project.key, project.name].filter(
    (value): value is string => typeof value === "string" && value.length > 0
  );
  return patterns.some((pattern) => {
    const regexp = patternToRegExp(pattern.trim());
    return candidates.some((candidate) => regexp.test(candidate));
  });
}

export type IntegrationGrantScope =
  | { granted: false }
  /** `externalProjects` empty: every external project. */
  | { granted: true; externalProjects: string[] };

/** What a project may do with an integration. */
export async function integrationGrantScope(
  db: GrantReader,
  integrationId: number,
  projectId: number
): Promise<IntegrationGrantScope> {
  const integration = await db.integration.findUnique({
    where: { id: integrationId },
    select: {
      limitToProjects: true,
      grants: { where: { projectId }, select: { externalProjects: true } },
    },
  });
  if (!integration) return { granted: false };
  if (!integration.limitToProjects) {
    return { granted: true, externalProjects: [] };
  }
  const grant = integration.grants[0];
  return grant
    ? { granted: true, externalProjects: grant.externalProjects }
    : { granted: false };
}

/**
 * Whether a project may use a code repository connection. No project may use
 * a deleted one.
 */
export async function codeRepositoryGranted(
  db: GrantReader,
  repositoryId: number,
  projectId: number
): Promise<boolean> {
  const repository = await db.codeRepository.findUnique({
    where: { id: repositoryId },
    select: {
      isDeleted: true,
      limitToProjects: true,
      grants: { where: { projectId }, select: { projectId: true } },
    },
  });
  if (!repository || repository.isDeleted) return false;
  return !repository.limitToProjects || repository.grants.length > 0;
}

/**
 * A system administrator linking a limited integration to a project is the
 * grant: the project joins the integration's list. Nothing changes for an
 * integration that is open to every project, or a project already on the list.
 */
export async function ensureIntegrationGrant(
  tx: TxClient,
  integrationId: number,
  projectId: number
): Promise<void> {
  const integration = await tx.integration.findUnique({
    where: { id: integrationId },
    select: { limitToProjects: true },
  });
  if (!integration?.limitToProjects) return;
  await tx.integrationGrant.upsert({
    where: { integrationId_projectId: { integrationId, projectId } },
    create: { integrationId, projectId },
    update: {},
  });
}

/** The same for a code repository connection. */
export async function ensureCodeRepositoryGrant(
  tx: TxClient,
  repositoryId: number,
  projectId: number
): Promise<void> {
  const repository = await tx.codeRepository.findUnique({
    where: { id: repositoryId },
    select: { limitToProjects: true },
  });
  if (!repository?.limitToProjects) return;
  await tx.codeRepositoryGrant.upsert({
    where: { repositoryId_projectId: { repositoryId, projectId } },
    create: { repositoryId, projectId },
    update: {},
  });
}

/**
 * Switch off one linked external project. The scope keeps a default while it
 * has active links (tpl_keep_default rejects the commit otherwise), so the
 * default moves to another active link first. When no active link is left, the
 * project's integration is switched off with it.
 */
export async function switchOffIntegrationProject(
  tx: TxClient,
  mapping: {
    id: string;
    projectIntegrationId: string;
    projectId: number;
    isDefault: boolean;
  }
): Promise<{ cascadedToParent: boolean; inboundWebhookDeletedCount: number }> {
  if (mapping.isDefault) {
    const successor = await tx.integrationProject.findFirst({
      where: {
        projectIntegrationId: mapping.projectIntegrationId,
        isActive: true,
        id: { not: mapping.id },
      },
      orderBy: { id: "asc" },
      select: { id: true },
    });
    if (successor) {
      await tx.integrationProject.update({
        where: { id: successor.id },
        data: { isDefault: true },
      });
    }
  }
  await tx.integrationProject.update({
    where: { id: mapping.id },
    data: { isActive: false, isDefault: false },
  });
  const remainingActive = await tx.integrationProject.count({
    where: {
      projectIntegrationId: mapping.projectIntegrationId,
      isActive: true,
    },
  });
  if (remainingActive > 0) {
    return { cascadedToParent: false, inboundWebhookDeletedCount: 0 };
  }
  const inboundWebhookDeletedCount = await switchOffProjectIntegration(tx, {
    id: mapping.projectIntegrationId,
    projectId: mapping.projectId,
  });
  return { cascadedToParent: true, inboundWebhookDeletedCount };
}

/**
 * Switch off a project's integration. Its settings and linked external
 * projects stay stored. The project's inbound issue webhook is removed: it is
 * bound to the provider of the integration that no longer serves the project.
 */
export async function switchOffProjectIntegration(
  tx: TxClient,
  projectIntegration: { id: string; projectId: number }
): Promise<number> {
  await tx.projectIntegration.update({
    where: { id: projectIntegration.id },
    data: { isActive: false },
  });
  const deleted = await tx.webhookConfig.deleteMany({
    where: {
      projectId: projectIntegration.projectId,
      direction: "INBOUND",
      codeRepositoryConfigId: null,
    },
  });
  return deleted.count;
}

export interface IntegrationGrantInput {
  projectId: number;
  externalProjects: string[];
}

export interface IntegrationGrantsInput {
  limitToProjects: boolean;
  grants: IntegrationGrantInput[];
}

/** The links a new list of grants no longer covers. */
export interface IntegrationGrantsImpact {
  /** Projects whose integration is switched off because they left the list. */
  projectLinks: { id: string; projectId: number; projectName: string }[];
  /**
   * Projects that stay on the list and lose the integration all the same,
   * because none of their linked external projects is covered any more.
   */
  emptiedProjectLinks: { projectId: number; projectName: string }[];
  /** Linked external projects switched off in projects that keep the integration. */
  externalProjectLinks: {
    id: string;
    projectIntegrationId: string;
    projectId: number;
    projectName: string;
    externalProjectName: string;
    isDefault: boolean;
  }[];
}

async function integrationGrantsImpact(
  db: Pick<TxClient, "projectIntegration">,
  integrationId: number,
  input: IntegrationGrantsInput
): Promise<IntegrationGrantsImpact> {
  if (!input.limitToProjects) {
    return {
      projectLinks: [],
      emptiedProjectLinks: [],
      externalProjectLinks: [],
    };
  }
  const allowed = new Map(
    input.grants.map((grant) => [
      grant.projectId,
      normalizeExternalProjectPatterns(grant.externalProjects),
    ])
  );
  const links = await db.projectIntegration.findMany({
    where: { integrationId, isActive: true },
    orderBy: { project: { name: "asc" } },
    select: {
      id: true,
      projectId: true,
      project: { select: { name: true } },
      integrationProjects: {
        where: { isActive: true },
        orderBy: { id: "asc" },
        select: {
          id: true,
          isDefault: true,
          externalProjectId: true,
          externalProjectKey: true,
          externalProjectName: true,
        },
      },
    },
  });
  const impact: IntegrationGrantsImpact = {
    projectLinks: [],
    emptiedProjectLinks: [],
    externalProjectLinks: [],
  };
  for (const link of links) {
    const patterns = allowed.get(link.projectId);
    if (!patterns) {
      impact.projectLinks.push({
        id: link.id,
        projectId: link.projectId,
        projectName: link.project.name,
      });
      continue;
    }
    let stillLinked = 0;
    for (const mapping of link.integrationProjects) {
      const covered = externalProjectAllowed(patterns, {
        id: mapping.externalProjectId,
        key: mapping.externalProjectKey,
        name: mapping.externalProjectName,
      });
      if (covered) stillLinked += 1;
      if (!covered) {
        impact.externalProjectLinks.push({
          id: mapping.id,
          projectIntegrationId: link.id,
          projectId: link.projectId,
          projectName: link.project.name,
          externalProjectName: mapping.externalProjectName,
          isDefault: mapping.isDefault,
        });
      }
    }
    if (link.integrationProjects.length > 0 && stillLinked === 0) {
      impact.emptiedProjectLinks.push({
        projectId: link.projectId,
        projectName: link.project.name,
      });
    }
  }
  return impact;
}

export interface GrantsImpactCounts {
  projectLinks: number;
  externalProjectLinks: number;
}

/** What saving a list would switch off, by name, for the dialog to show. */
export interface IntegrationGrantsPreview {
  /** Projects that lose the integration. */
  projectLinks: { projectId: number; projectName: string }[];
  /** External projects that stop being linked, and in which project. */
  externalProjectLinks: {
    projectId: number;
    projectName: string;
    externalProjectName: string;
  }[];
}

/** The links saving this list would switch off. Writes nothing. */
export async function previewIntegrationGrants(
  db: Pick<TxClient, "projectIntegration">,
  integrationId: number,
  input: IntegrationGrantsInput
): Promise<IntegrationGrantsPreview> {
  const impact = await integrationGrantsImpact(db, integrationId, input);
  return {
    // A project left without a linked external project loses the integration
    // too, so it is named with the ones that left the list.
    projectLinks: [...impact.projectLinks, ...impact.emptiedProjectLinks]
      .map(({ projectId, projectName }) => ({ projectId, projectName }))
      .sort((a, b) => a.projectName.localeCompare(b.projectName)),
    externalProjectLinks: impact.externalProjectLinks.map(
      ({ projectId, projectName, externalProjectName }) => ({
        projectId,
        projectName,
        externalProjectName,
      })
    ),
  };
}

/**
 * Store an integration's list of grants and switch off every link it no
 * longer covers. Run inside a transaction.
 */
export async function saveIntegrationGrants(
  tx: TxClient,
  integrationId: number,
  input: IntegrationGrantsInput
): Promise<GrantsImpactCounts> {
  const grants = input.limitToProjects
    ? input.grants.map((grant) => ({
        projectId: grant.projectId,
        externalProjects: normalizeExternalProjectPatterns(
          grant.externalProjects
        ),
      }))
    : [];
  const impact = await integrationGrantsImpact(tx, integrationId, {
    limitToProjects: input.limitToProjects,
    grants,
  });

  await tx.integration.update({
    where: { id: integrationId },
    data: { limitToProjects: input.limitToProjects },
  });
  await tx.integrationGrant.deleteMany({
    where: {
      integrationId,
      projectId: { notIn: grants.map((grant) => grant.projectId) },
    },
  });
  for (const grant of grants) {
    await tx.integrationGrant.upsert({
      where: {
        integrationId_projectId: { integrationId, projectId: grant.projectId },
      },
      create: { integrationId, ...grant },
      update: { externalProjects: grant.externalProjects },
    });
  }

  for (const link of impact.projectLinks) {
    await switchOffProjectIntegration(tx, link);
  }
  for (const mapping of impact.externalProjectLinks) {
    await switchOffIntegrationProject(tx, mapping);
  }
  return {
    projectLinks: impact.projectLinks.length,
    externalProjectLinks: impact.externalProjectLinks.length,
  };
}

export interface CodeRepositoryGrantsInput {
  limitToProjects: boolean;
  projectIds: number[];
}

export interface CodeRepositoryGrantsImpactCounts {
  /** Project configurations (QuickScript, Impact Analysis) that stop working. */
  projectConfigs: number;
  /** Execution targets that are switched off. */
  executionTargets: number;
}

/** What saving a list would stop, by name, for the dialog to show. */
export interface CodeRepositoryGrantsPreview {
  /** Project configurations that stop working. */
  projectConfigs: {
    projectId: number;
    projectName: string;
    purpose: "QUICKSCRIPT" | "IMPACT";
  }[];
  /** Execution targets that are switched off. */
  executionTargets: {
    id: number;
    projectId: number;
    projectName: string;
    name: string;
  }[];
}

async function codeRepositoryGrantsImpact(
  db: Pick<TxClient, "projectCodeRepositoryConfig" | "executionTarget">,
  repositoryId: number,
  input: CodeRepositoryGrantsInput
): Promise<CodeRepositoryGrantsPreview> {
  if (!input.limitToProjects) {
    return { projectConfigs: [], executionTargets: [] };
  }
  const outside = { projectId: { notIn: input.projectIds } };
  const [configs, targets] = await Promise.all([
    db.projectCodeRepositoryConfig.findMany({
      where: { repositoryId, ...outside },
      orderBy: [{ project: { name: "asc" } }, { purpose: "asc" }],
      select: {
        projectId: true,
        purpose: true,
        project: { select: { name: true } },
      },
    }),
    db.executionTarget.findMany({
      where: {
        codeRepositoryId: repositoryId,
        isEnabled: true,
        isDeleted: false,
        ...outside,
      },
      orderBy: [{ project: { name: "asc" } }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        projectId: true,
        project: { select: { name: true } },
      },
    }),
  ]);
  return {
    projectConfigs: configs.map((config) => ({
      projectId: config.projectId,
      projectName: config.project.name,
      purpose: config.purpose,
    })),
    executionTargets: targets.map((target) => ({
      id: target.id,
      projectId: target.projectId,
      projectName: target.project.name,
      name: target.name,
    })),
  };
}

/** What saving this list would stop. Writes nothing. */
export async function previewCodeRepositoryGrants(
  db: Pick<TxClient, "projectCodeRepositoryConfig" | "executionTarget">,
  repositoryId: number,
  input: CodeRepositoryGrantsInput
): Promise<CodeRepositoryGrantsPreview> {
  return codeRepositoryGrantsImpact(db, repositoryId, input);
}

/**
 * Store a code repository connection's list of projects. A project's
 * QuickScript and Impact Analysis configuration has no switch of its own: it
 * stays stored and every use of the repository checks the list. Execution
 * targets of projects that left the list are switched off. Run inside a
 * transaction.
 */
export async function saveCodeRepositoryGrants(
  tx: TxClient,
  repositoryId: number,
  input: CodeRepositoryGrantsInput
): Promise<CodeRepositoryGrantsImpactCounts> {
  const projectIds = input.limitToProjects
    ? Array.from(new Set(input.projectIds))
    : [];
  const impact = await codeRepositoryGrantsImpact(tx, repositoryId, {
    limitToProjects: input.limitToProjects,
    projectIds,
  });

  await tx.codeRepository.update({
    where: { id: repositoryId },
    data: { limitToProjects: input.limitToProjects },
  });
  await tx.codeRepositoryGrant.deleteMany({
    where: { repositoryId, projectId: { notIn: projectIds } },
  });
  for (const projectId of projectIds) {
    await tx.codeRepositoryGrant.upsert({
      where: { repositoryId_projectId: { repositoryId, projectId } },
      create: { repositoryId, projectId },
      update: {},
    });
  }
  if (impact.executionTargets.length > 0) {
    await tx.executionTarget.updateMany({
      where: { id: { in: impact.executionTargets.map((target) => target.id) } },
      data: { isEnabled: false },
    });
  }
  return {
    projectConfigs: impact.projectConfigs.length,
    executionTargets: impact.executionTargets.length,
  };
}
