import { MessagesSquare, Webhook } from "lucide-react";
import {
  siBitbucket,
  siClickup,
  siGithub,
  siGitlab,
  siJira,
  siOpenproject,
  siRedmine,
} from "simple-icons";
import { GiteaPlatformIcon } from "@/components/shared/gitea-family-icon";
import { MantisBTIcon } from "@/components/shared/mantisbt-icon";

import { cn } from "~/utils";

interface WebhookAdapterIconProps {
  adapterType: string;
  platform?: string | null;
  className?: string;
}

export function WebhookAdapterIcon({
  adapterType,
  platform,
  className,
}: WebhookAdapterIconProps) {
  const baseClass = cn(
    "flex h-8 w-8 shrink-0 items-center justify-center rounded",
    className
  );

  switch (adapterType) {
    case "JIRA":
      return (
        <div className={cn(baseClass, "bg-blue-500 text-white")}>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
            <path d={siJira.path} />
          </svg>
        </div>
      );
    case "GITHUB":
      return (
        <div
          className={cn(baseClass, "bg-gray-900 text-white dark:bg-gray-700")}
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
            <path d={siGithub.path} />
          </svg>
        </div>
      );
    case "AZURE_DEVOPS":
      return (
        <div className={cn(baseClass, "bg-blue-600 text-white")}>
          <svg viewBox="0 0 18 18" className="h-5 w-5" fill="currentColor">
            <path d="M17,4v9.74l-4,3.28-6.2-2.26V17L3.29,12.41l10.23.8V4.44Zm-3.41.49L7.85,1V3.29L2.58,4.84,1,6.87v4.61l2.26,1V6.57Z" />
          </svg>
        </div>
      );
    case "GITLAB":
      return (
        <div className={cn(baseClass, "bg-[#FC6D26] text-white")}>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
            <path d={siGitlab.path} />
          </svg>
        </div>
      );
    case "GITEA":
      return (
        <div className={cn(baseClass, "bg-white p-0.5 dark:bg-gray-800")}>
          <GiteaPlatformIcon platform={platform} className="h-full w-full" />
        </div>
      );
    case "REDMINE":
      return (
        <div className={cn(baseClass, "bg-[#B32024] text-white")}>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
            <path d={siRedmine.path} />
          </svg>
        </div>
      );
    case "BITBUCKET":
      return (
        <div className={cn(baseClass, "bg-[#0052CC] text-white")}>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
            <path d={siBitbucket.path} />
          </svg>
        </div>
      );
    case "MANTISBT":
      return (
        <div className={cn(baseClass, "bg-[#59A635] text-white")}>
          <MantisBTIcon className="h-5 w-5" />
        </div>
      );
    case "CLICKUP":
      return (
        <div className={cn(baseClass, "bg-[#7B68EE] text-white")}>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
            <path d={siClickup.path} />
          </svg>
        </div>
      );
    case "OPENPROJECT":
      return (
        <div className={cn(baseClass, "bg-[#0770B8] text-white")}>
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
            <path d={siOpenproject.path} />
          </svg>
        </div>
      );
    case "SLACK":
      return (
        <div className={cn(baseClass, "bg-[#4A154B] text-white")}>
          <MessagesSquare className="h-5 w-5" />
        </div>
      );
    case "GENERIC_HMAC":
      return (
        <div className={cn(baseClass, "bg-slate-700 text-white")}>
          <Webhook className="h-5 w-5" />
        </div>
      );
    default:
      return (
        <div className={cn(baseClass, "bg-gray-500 text-white")}>
          <Webhook className="h-5 w-5" />
        </div>
      );
  }
}
