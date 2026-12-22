"use client";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useTranslations } from "next-intl";

import { getProviderIcon } from "~/lib/llm/provider-styles";

const PROVIDER_NAME_KEYS = {
  OPENAI: "openai",
  ANTHROPIC: "anthropic",
  AZURE_OPENAI: "azureOpenai",
  GEMINI: "gemini",
  DEEPSEEK: "deepseek",
  OLLAMA: "ollama",
  CUSTOM_LLM: "customLlm",
} as const;

export interface AiModelNameProps {
  name: string;
  provider?: string | null;
}

/** An AI model's name behind its provider icon; the icon names the provider on hover. */
export function AiModelNameDisplay({ name, provider }: AiModelNameProps) {
  const t = useTranslations("admin.llm.add");
  const nameKey =
    PROVIDER_NAME_KEYS[provider as keyof typeof PROVIDER_NAME_KEYS];
  const providerName = nameKey
    ? t(nameKey)
    : (provider ?? "").replace(/_/g, " ");

  return (
    <span className="flex min-w-0 items-center gap-2">
      {provider && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              role="img"
              aria-label={providerName}
              className="flex shrink-0"
              data-testid="ai-model-provider-icon"
            >
              {getProviderIcon(provider, "h-5 w-5")}
            </span>
          </TooltipTrigger>
          <TooltipContent side="left">{providerName}</TooltipContent>
        </Tooltip>
      )}
      <span className="truncate">{name}</span>
    </span>
  );
}
