import {
  AnthropicAdapter,
  AzureOpenAIAdapter,
  CustomLlmAdapter,
  DeepSeekAdapter,
  GeminiAdapter,
  OllamaAdapter,
  OpenAIAdapter,
} from "@/lib/llm/adapters";
import type { LlmAdapterConfig } from "@/lib/llm/types";
import { Decimal } from "decimal.js";
import type { JsonValue } from "@zenstackhq/orm";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";
import { baseDb } from "@/lib/db";
import { validateLlmBaseUrl } from "@/lib/llm/baseUrlValidation";
import { loadLlmCredentials } from "@/lib/llm/credentials";
import { authOptions } from "~/server/auth";
import { withRequestRouting } from "~/lib/db/requestRouting";

async function handlePOST(request: NextRequest) {
  // Test credentials endpoint called

  try {
    const session = await getServerSession(authOptions);
    // Checking session

    if (!session?.user) {
      // No session found
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Check if user is admin
    if (session.user.access !== "ADMIN") {
      // User is not admin
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await request.json();
    const { provider, deploymentName, defaultModel } = body;
    // Editing an integration: a key left blank means the stored one, which
    // the dialog never receives. Its header settings are not in the dialog
    // either, so the test sends the stored ones, as a real request does.
    const editedIntegration = Number.isInteger(body.llmIntegrationId)
      ? await baseDb.llmIntegration.findUnique({
          where: { id: body.llmIntegrationId },
          select: { provider: true, settings: true },
        })
      : null;
    const storedCredentials = editedIntegration
      ? await loadLlmCredentials(baseDb as never, body.llmIntegrationId)
      : null;
    // The stored key stands in only for the provider it was saved for: it is
    // never sent to a provider the dialog was switched to.
    const sameProvider = editedIntegration?.provider === provider;
    const stored = body.apiKey || !sameProvider ? null : storedCredentials;
    const apiKey: string | undefined = body.apiKey || stored?.apiKey;
    const endpoint: string | undefined =
      body.endpoint || stored?.endpoint || stored?.baseUrl;
    const editedSettings = sameProvider ? editedIntegration?.settings : null;
    const storedSettings: Record<string, JsonValue> =
      editedSettings &&
      typeof editedSettings === "object" &&
      !Array.isArray(editedSettings)
        ? (editedSettings as Record<string, JsonValue>)
        : {};

    // Testing credentials for provider

    // Create a temporary config for testing
    const testConfig: LlmAdapterConfig = {
      integration: {
        id: 0,
        name: "Test",
        provider,
        status: "ACTIVE",
        settings: {
          ...storedSettings,
          deploymentName,
          apiVersion:
            storedSettings.apiVersion ??
            (provider === "AZURE_OPENAI" ? "2024-02-01" : undefined),
        } as unknown as JsonValue,
        isDeleted: false,
        deletedAt: null,
        deletedById: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      config: {
        id: 0,
        llmIntegrationId: null,
        defaultModel: defaultModel || "test",
        availableModels: {},
        maxTokensPerRequest: 4096,
        costPerInputToken: new Decimal(0),
        costPerOutputToken: new Decimal(0),
        defaultTemperature: 0.7,
        defaultMaxTokens: 1000,
        timeout: 10000,
        retryAttempts: 1,
        streamingEnabled: true,
        isDefault: false,
        monthlyBudget: new Decimal(0),
        billingPeriodStartDay: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
        settings: {},
        budgetAlertResetAt: null,
        spendResetAt: null,
      },
      apiKey,
      additionalHeaders: sameProvider ? storedCredentials?.headers : undefined,
      baseUrl: endpoint,
    };

    let adapter;
    try {
      // The same check a real request makes: a test must not pass against an
      // endpoint that requests would be refused for.
      testConfig.baseUrl = validateLlmBaseUrl(provider, endpoint);

      switch (provider) {
        case "OPENAI":
          adapter = new OpenAIAdapter(testConfig);
          break;
        case "ANTHROPIC":
          adapter = new AnthropicAdapter(testConfig);
          break;
        case "AZURE_OPENAI":
          adapter = new AzureOpenAIAdapter(testConfig);
          break;
        case "GEMINI":
          adapter = new GeminiAdapter(testConfig);
          break;
        case "DEEPSEEK":
          adapter = new DeepSeekAdapter(testConfig);
          break;
        case "OLLAMA":
          adapter = new OllamaAdapter(testConfig);
          break;
        case "CUSTOM_LLM":
          adapter = new CustomLlmAdapter(testConfig);
          break;
        default:
          throw new Error(`Unsupported provider: ${provider}`);
      }

      // Testing connection with adapter
      const isConnected = await adapter.testConnection();
      // Connection test result obtained

      if (!isConnected) {
        // The adapter records the real failure reason (HTTP status + provider
        // message) when it can; prefer it over the generic fallback so admins
        // see what actually went wrong (bad key, model not permitted, etc.).
        const detail = adapter.getLastTestConnectionError();
        if (detail) {
          console.warn("Test connection failed for %s: %s", provider, detail);
        }

        // Try to provide more specific error messages
        let errorMessage: string;

        if (provider === "OPENAI" && !apiKey) {
          errorMessage = "API key is required for OpenAI";
        } else if (provider === "ANTHROPIC" && !apiKey) {
          errorMessage = "API key is required for Anthropic";
        } else if (
          provider === "AZURE_OPENAI" &&
          (!apiKey || !deploymentName)
        ) {
          errorMessage =
            "API key and deployment name are required for Azure OpenAI";
        } else if (provider === "GEMINI" && !apiKey) {
          errorMessage = "API key is required for Google Gemini";
        } else if (provider === "DEEPSEEK" && !apiKey) {
          errorMessage = "API key is required for DeepSeek";
        } else if (provider === "OLLAMA") {
          errorMessage = `Failed to connect to Ollama at ${endpoint || "http://localhost:11434"}. Make sure Ollama is running.`;
        } else if (!endpoint) {
          errorMessage = "Endpoint URL is required";
        } else if (detail) {
          errorMessage = `Failed to connect to ${provider}: ${detail}`;
        } else {
          errorMessage = `Failed to connect to ${provider}. Please check your credentials and endpoint.`;
        }

        return NextResponse.json({
          success: false,
          error: errorMessage,
        });
      }

      // Probe the model for parameter support so future chat requests
      // skip params the model rejects (e.g. temperature on Anthropic
      // adaptive-thinking models). Failure to probe is non-fatal — connection
      // already succeeded, and the runtime fallback in each adapter will
      // catch any rejections on the first real request.
      let modelCapabilities: Record<
        string,
        { unsupportedParams: string[]; probedAt: string }
      > | null = null;
      if (defaultModel) {
        try {
          const capabilities =
            await adapter.probeModelCapabilities(defaultModel);
          modelCapabilities = { [defaultModel]: capabilities };
        } catch (probeError) {
          console.warn(
            "Capability probe failed for %s/%s; continuing without persisted capabilities:",
            provider,
            defaultModel,
            probeError
          );
        }
      }

      // Returning success response
      return NextResponse.json({
        success: true,
        message: "Connection successful!",
        modelCapabilities,
      });
    } catch (error) {
      console.error("Error testing credentials:", error);
      const errorMessage =
        error instanceof Error ? error.message : "Failed to test credentials";
      return NextResponse.json({
        success: false,
        error: errorMessage,
      });
    }
  } catch (error) {
    console.error("Error in test-credentials:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}

export const POST = withRequestRouting(handlePOST);
