import { RoleNameDisplay } from "@/components/RoleNameDisplay";
import { Ban, Globe } from "lucide-react";
import { useTranslations } from "next-intl";

interface ProjectDefaultAccessDisplayProps {
  accessType: string;
  role?: { id?: number | string; name?: string } | null;
}

/** What every user gets on a project without being added to it. */
export function ProjectDefaultAccessDisplay({
  accessType,
  role,
}: ProjectDefaultAccessDisplayProps) {
  const t = useTranslations("common.labels.access");

  if (accessType === "SPECIFIC_ROLE" && role) {
    return (
      <span data-testid="project-default-access" data-access={accessType}>
        <RoleNameDisplay role={role} />
      </span>
    );
  }

  const noAccess = accessType === "NO_ACCESS";
  const Icon = noAccess ? Ban : Globe;

  return (
    <span
      className="flex items-center gap-1 whitespace-nowrap"
      data-testid="project-default-access"
      data-access={noAccess ? "NO_ACCESS" : "GLOBAL_ROLE"}
    >
      <Icon className="h-4 w-4 shrink-0" />
      {t(noAccess ? "noAccess" : "usersGlobalRole")}
    </span>
  );
}
