"use client";

import { IntegrationIcon } from "@/components/admin/integrations/integration-icon";
import { typeKeyFor } from "@/components/admin/integrations/IntegrationTypeSelector";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useTranslations } from "next-intl";
import type { ComponentProps } from "react";

import { providerDisplayName } from "~/lib/integrations/providerDisplayName";
import type { IntegrationProvider } from "~/zenstack/models";

export interface IssueTrackerNameProps {
  name: string;
  provider: IntegrationProvider;
  /** The tracker's settings; only `platform` is read, for the Gitea family. */
  settings?: unknown;
  tooltipSide?: ComponentProps<typeof TooltipContent>["side"];
}

function platformOf(settings: unknown): string | undefined {
  if (typeof settings !== "object" || settings === null) return undefined;
  const platform = (settings as Record<string, unknown>).platform;
  return typeof platform === "string" && platform ? platform : undefined;
}

/** An issue tracker's name behind its type icon; the icon names the type on hover. */
export function IssueTrackerNameDisplay({
  name,
  provider,
  settings,
  tooltipSide,
}: IssueTrackerNameProps) {
  const t = useTranslations("admin.integrations.add");
  const platform = platformOf(settings);
  const typeName =
    provider === "GITEA" && platform
      ? providerDisplayName(platform)
      : t(`${typeKeyFor(provider)}.name` as "jira.name");

  return (
    <span className="flex min-w-0 items-center gap-2">
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            role="img"
            aria-label={typeName}
            className="flex shrink-0"
            data-testid="issue-tracker-type-icon"
          >
            <IntegrationIcon
              provider={provider}
              platform={platform}
              className="h-6 w-6"
            />
          </span>
        </TooltipTrigger>
        <TooltipContent side={tooltipSide}>{typeName}</TooltipContent>
      </Tooltip>
      <span className="truncate">{name}</span>
    </span>
  );
}
