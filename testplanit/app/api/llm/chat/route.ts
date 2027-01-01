import { LLM_FEATURES } from "@/lib/llm/constants";
import { LlmManager } from "@/lib/llm/services/llm-manager.service";
import { PromptResolver } from "@/lib/llm/services/prompt-resolver.service";
import type { LlmRequest } from "@/lib/llm/types";
import { baseDb } from "@/lib/db";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { userHasProjectAccess } from "~/lib/services/projectAccess";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

const idOf = (value: unknown): number | null => {
  const id =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

async function handlePOST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const { message } = body;
    const integrationId = idOf(body.llmIntegrationId);

    if (!integrationId || typeof message !== "string" || !message) {
      return NextResponse.json(
        { error: "LLM integration ID and message are required" },
        { status: 400 }
      );
    }

    // One answer for a project that does not exist and one the caller cannot
    // open.
    const requestedProjectId = idOf(body.projectId);
    const project =
      requestedProjectId &&
      (await userHasProjectAccess(session.user, requestedProjectId))
        ? await baseDb.projects.findFirst({
            where: { id: requestedProjectId, isDeleted: false },
            select: { id: true },
          })
        : null;

    if (!project) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }

    const manager = LlmManager.getInstance(baseDb);
    const aiGate = await manager.getProjectAiGate(project.id);
    if (!aiGate.enabled) {
      return NextResponse.json(
        { error: "AI features are turned off for this project" },
        { status: 403 }
      );
    }

    // Then verify the LLM integration exists for this project and get config
    const projectLlmIntegration = await baseDb.projectLlmIntegration.findFirst({
      where: {
        llmIntegrationId: integrationId,
        projectId: project.id,
        isActive: true,
        llmIntegration: { isDeleted: false, status: "ACTIVE" },
      },
      include: {
        llmIntegration: {
          include: {
            llmProviderConfig: true,
          },
        },
      },
    });

    const usesSystemDefault =
      !projectLlmIntegration && aiGate.systemDefaultModelId === integrationId;

    if (!projectLlmIntegration && !usesSystemDefault) {
      return NextResponse.json(
        { error: "LLM integration not found for this project" },
        { status: 404 }
      );
    }

    // Resolve prompt from database (falls back to hard-coded default)
    const resolver = new PromptResolver(baseDb);
    const resolvedPrompt = await resolver.resolve(
      LLM_FEATURES.EDITOR_ASSISTANT,
      project.id
    );

    // Get the configured token limits from the LLM integration
    const llmProviderConfig = projectLlmIntegration
      ? projectLlmIntegration.llmIntegration.llmProviderConfig
      : await baseDb.llmProviderConfig.findFirst({
          where: { llmIntegrationId: integrationId },
        });
    const maxTokens =
      llmProviderConfig?.defaultMaxTokens || resolvedPrompt.maxOutputTokens;

    const llmRequest: LlmRequest = {
      messages: [
        {
          role: "system",
          content: resolvedPrompt.systemPrompt,
        },
        {
          role: "user",
          content: message,
        },
      ],
      temperature: resolvedPrompt.temperature,
      maxTokens,
      stream: false,
      userId: session.user.id,
      projectId: project.id,
      feature: "editor-assistant",
      metadata: {
        source: "tiptap-editor",
        timestamp: new Date().toISOString(),
      },
    };

    const response = await manager.chat(integrationId, llmRequest);

    return NextResponse.json({
      success: true,
      response,
    });
  } catch (error) {
    console.error("Error in LLM chat:", error);

    // Handle specific LLM errors with user-friendly messages
    let errorMessage = "Failed to process message";
    let statusCode = 500;

    if (error instanceof Error) {
      errorMessage = error.message;

      // Handle specific error types
      if (
        (error as any).code === "CONTENT_BLOCKED" ||
        (error as any).code === "EMPTY_CONTENT" ||
        (error as any).code === "MAX_TOKENS"
      ) {
        statusCode = 400;
      }
    }

    return NextResponse.json(
      {
        success: false,
        error: errorMessage,
      },
      { status: statusCode }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
