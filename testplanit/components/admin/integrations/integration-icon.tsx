import { IntegrationProvider } from "~/zenstack/models";
import { Bug } from "lucide-react";
import {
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

/**
 * The mark inside the coloured box: two thirds of the box, so a mark that
 * fills its own square stays clear of the box's rounded corners, and never
 * larger than 20px in a big box.
 */
const GLYPH = "h-2/3 max-h-5 w-2/3 max-w-5";

interface IntegrationIconProps {
  provider: IntegrationProvider;
  platform?: string | null;
  className?: string;
}

export function IntegrationIcon({
  provider,
  platform,
  className,
}: IntegrationIconProps) {
  const baseClass = cn("flex items-center justify-center rounded", className);

  switch (provider) {
    case "JIRA":
      return (
        <div className={cn(baseClass, "bg-blue-500 text-white")}>
          <svg viewBox="0 0 24 24" className={GLYPH} fill="currentColor">
            <path d={siJira.path} />
          </svg>
        </div>
      );
    case "GITHUB":
      return (
        <div
          className={cn(baseClass, "bg-gray-900 text-white dark:bg-gray-700")}
        >
          <svg viewBox="0 0 24 24" className={GLYPH} fill="currentColor">
            <path d={siGithub.path} />
          </svg>
        </div>
      );
    case "AZURE_DEVOPS":
      return (
        <div className={cn(baseClass, "bg-blue-600 text-white")}>
          <svg viewBox="0 0 18 18" className={GLYPH} fill="currentColor">
            <path d="M17,4v9.74l-4,3.28-6.2-2.26V17L3.29,12.41l10.23.8V4.44Zm-3.41.49L7.85,1V3.29L2.58,4.84,1,6.87v4.61l2.26,1V6.57Z" />
          </svg>
        </div>
      );
    case "GITLAB":
      return (
        <div className={cn(baseClass, "bg-[#FC6D26] text-white")}>
          <svg viewBox="0 0 24 24" className={GLYPH} fill="currentColor">
            <path d={siGitlab.path} />
          </svg>
        </div>
      );
    case "GITEA":
      return (
        <div className={cn(baseClass, "bg-white dark:bg-gray-800")}>
          <GiteaPlatformIcon platform={platform} className={GLYPH} />
        </div>
      );
    case "REDMINE":
      return (
        <div className={cn(baseClass, "bg-[#B32024] text-white")}>
          <svg viewBox="0 0 24 24" className={GLYPH} fill="currentColor">
            <path d={siRedmine.path} />
          </svg>
        </div>
      );
    case "MANTISBT":
      return (
        <div className={cn(baseClass, "bg-[#59A635] text-white")}>
          <MantisBTIcon className={GLYPH} />
        </div>
      );
    case "CLICKUP":
      return (
        <div className={cn(baseClass, "bg-[#7B68EE] text-white")}>
          <svg viewBox="0 0 24 24" className={GLYPH} fill="currentColor">
            <path d={siClickup.path} />
          </svg>
        </div>
      );
    case "OPENPROJECT":
      return (
        <div className={cn(baseClass, "bg-[#0770B8] text-white")}>
          <svg viewBox="0 0 24 24" className={GLYPH} fill="currentColor">
            <path d={siOpenproject.path} />
          </svg>
        </div>
      );
    default:
      return (
        <div className={cn(baseClass, "bg-gray-500 text-white")}>
          <Bug className={GLYPH} />
        </div>
      );
  }
}
