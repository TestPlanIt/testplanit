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

async function handlePOST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const { llmIntegrationId, message, projectId, feature, model } = body;

    if (!llmIntegrationId || !message) {
      return NextResponse.json(
        { error: "LLM integration ID and message are required" },
        { status: 400 }
      );
    }

    const numericProjectId = Number(projectId);
    const project = Number.isInteger(numericProjectId)
      ? await baseDb.projects.findFirst({
          where: { id: numericProjectId, isDeleted: false },
          select: { id: true },
        })
      : null;

    if (!project) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }

    if (!(await userHasProjectAccess(session.user, project.id))) {
      return NextResponse.json(
        { error: "Access denied to this project" },
        { status: 403 }
      );
    }

    const manager = LlmManager.getInstance(baseDb);
    const aiGate = await manager.getProjectAiGate(parseInt(projectId));
    if (!aiGate.enabled) {
      return NextResponse.json(
        { error: "AI features are turned off for this project" },
        { status: 403 }
      );
    }

    // Then verify the LLM integration exists for this project and get config
    const projectLlmIntegration = await baseDb.projectLlmIntegration.findFirst({
      where: {
        llmIntegrationId: parseInt(llmIntegrationId),
        projectId: parseInt(projectId),
        isActive: true,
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
      !projectLlmIntegration &&
      aiGate.systemDefaultModelId === parseInt(llmIntegrationId);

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
      parseInt(projectId)
    );

    // Get the configured token limits from the LLM integration
    const llmProviderConfig = projectLlmIntegration
      ? projectLlmIntegration.llmIntegration.llmProviderConfig
      : await baseDb.llmProviderConfig.findFirst({
          where: { llmIntegrationId: parseInt(llmIntegrationId) },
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
      model,
      temperature: resolvedPrompt.temperature,
      maxTokens,
      stream: false,
      userId: session.user.id,
      projectId: parseInt(projectId),
      feature: feature || "editor-assistant",
      metadata: {
        source: "tiptap-editor",
        timestamp: new Date().toISOString(),
      },
    };

    const response = await manager.chat(parseInt(llmIntegrationId), llmRequest);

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
