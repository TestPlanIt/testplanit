"use client";

import { ProjectListDisplay } from "@/components/tables/ProjectListDisplay";
import { useTranslations } from "next-intl";

interface ConnectionAvailabilityDisplayProps {
  /** False: every project may use the connection. */
  limitToProjects?: boolean;
  /** The projects on the connection's list. */
  grants?: { projectId: number }[];
}

/**
 * Who may use an issue integration or a code repository connection: every
 * project, or the projects a system administrator limited it to.
 */
export function ConnectionAvailabilityDisplay({
  limitToProjects,
  grants,
}: ConnectionAvailabilityDisplayProps) {
  const t = useTranslations();

  if (!limitToProjects) {
    return (
      <span
        className="text-muted-foreground"
        data-testid="connection-available-to-all"
      >
        {t("admin.configurations.allProjects")}
      </span>
    );
  }
  if (!grants || grants.length === 0) {
    return (
      <span
        className="text-muted-foreground"
        data-testid="connection-available-to-none"
      >
        {t("common.access.none")}
      </span>
    );
  }
  return <ProjectListDisplay projects={grants} usePopover={true} />;
}

/** The column's heading, for the two tables that show it. */
export function ConnectionAvailabilityHeader() {
  const t = useTranslations("admin.connectionAccess");
  return <>{t("availableTo")}</>;
}
