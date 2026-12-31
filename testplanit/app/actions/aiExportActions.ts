"use server";

import { baseDb } from "~/lib/db";
import { CodeContextService } from "~/lib/llm/services/code-context.service";
import { LlmManager } from "~/lib/llm/services/llm-manager.service";
import {
  generateQuickScript,
  type QuickScriptCaseData,
  type QuickScriptResult,
} from "~/lib/services/quickscript-generation";
import { userHasAreaPermission } from "~/lib/services/areaPermission";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { getServerAuthSession } from "~/server/auth";
import { ApplicationArea } from "~/zenstack/models";

/**
 * These read the project's LLM settings and code repository on the raw client,
 * so each one checks the caller can open the project first.
 */
async function callerCanOpenProject(
  user: { id: string },
  projectId: unknown
): Promise<boolean> {
  return (
    typeof projectId === "number" &&
    Number.isInteger(projectId) &&
    (await userHasProjectAccess(user, projectId))
  );
}

/**
 * Generating takes what the QuickScript button in the repository takes: the
 * project's QuickScript switch and Add/Edit on its test cases.
 */
async function callerCanGenerate(
  userId: string,
  projectId: number
): Promise<boolean> {
  const project = await baseDb.projects.findFirst({
    where: { id: projectId, isDeleted: false },
    select: { quickScriptEnabled: true },
  });
  return (
    project?.quickScriptEnabled === true &&
    (await userHasAreaPermission(
      userId,
      projectId,
      ApplicationArea.TestCaseRepository,
      "canAddEdit"
    ))
  );
}

/** @deprecated Prefer `QuickScriptResult` from `~/lib/services/quickscript-generation`. */
export type AiExportResult = QuickScriptResult;

/**
 * Check whether AI export is available for a given project.
 * Requires: active LLM integration. Code repository is optional — when
 * absent the LLM still generates code using standard framework patterns.
 */
export async function checkAiExportAvailable(args: {
  projectId: number;
}): Promise<{ available: boolean; reason?: string; hasCodeContext?: boolean }> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    return { available: false, reason: "not_authenticated" };
  }
  if (!(await callerCanOpenProject(session.user, args.projectId))) {
    return { available: false, reason: "no_access" };
  }

  // A model the project may use is the only hard requirement
  const aiGate = await LlmManager.getInstance(baseDb).getProjectAiGate(
    args.projectId
  );
  const llmIntegration = aiGate.enabled
    ? await baseDb.projectLlmIntegration.findFirst({
        where: { projectId: args.projectId, isActive: true },
      })
    : null;

  if (!llmIntegration && aiGate.systemDefaultModelId === null) {
    return { available: false, reason: "no_llm" };
  }

  // Code context is informational — not a gate
  const hasCodeContext = await CodeContextService.checkProjectHasCodeContext(
    args.projectId
  );

  return { available: true, hasCodeContext };
}

/**
 * Generate AI-powered export code for multiple test cases as a single cohesive
 * file. Thin session-authed wrapper over the shared QuickScript service.
 */
export async function generateAiExportBatch(args: {
  caseIds: number[];
  projectId: number;
  templateId: number;
  cases: QuickScriptCaseData[];
}): Promise<AiExportResult> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    throw new Error("Not authenticated");
  }
  if (!(await callerCanOpenProject(session.user, args.projectId))) {
    throw new Error("Project not found");
  }
  if (!(await callerCanGenerate(session.user.id, args.projectId))) {
    throw new Error("Forbidden");
  }

  return generateQuickScript({
    projectId: args.projectId,
    templateId: args.templateId,
    cases: args.cases,
    userId: session.user.id,
    mode: "batch",
  });
}

/**
 * Generate AI-powered export code for a single test case. Thin session-authed
 * wrapper over the shared QuickScript service.
 */
export async function generateAiExport(args: {
  caseId: number;
  projectId: number;
  templateId: number;
  caseData: QuickScriptCaseData;
}): Promise<AiExportResult> {
  const session = await getServerAuthSession();
  if (!session?.user) {
    throw new Error("Not authenticated");
  }
  if (!(await callerCanOpenProject(session.user, args.projectId))) {
    throw new Error("Project not found");
  }
  if (!(await callerCanGenerate(session.user.id, args.projectId))) {
    throw new Error("Forbidden");
  }

  return generateQuickScript({
    projectId: args.projectId,
    templateId: args.templateId,
    cases: [args.caseData],
    userId: session.user.id,
    mode: "single",
  });
}
