"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SectionTitle } from "@/components/ui/typography";
import { IntegrationProvider } from "~/zenstack/models";
import { Link } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, type ReactNode } from "react";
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

interface IntegrationTypeSelectorProps {
  selectedType: IntegrationProvider | null;
  onSelectType: (type: IntegrationProvider) => void;
}

function BrandIcon({ path, className }: { path: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn("h-4 w-4 shrink-0", className)}
      fill="currentColor"
    >
      <path d={path} />
    </svg>
  );
}

// Compact (h-4) icons for the dropdown rows — one per provider.
const integrationTypes: { type: IntegrationProvider; icon: ReactNode }[] = [
  {
    type: IntegrationProvider.SIMPLE_URL,
    icon: <Link className="h-4 w-4 shrink-0 text-purple-600" />,
  },
  {
    type: IntegrationProvider.JIRA,
    icon: <BrandIcon path={siJira.path} className="text-blue-600" />,
  },
  {
    type: IntegrationProvider.GITHUB,
    icon: <BrandIcon path={siGithub.path} />,
  },
  {
    type: IntegrationProvider.GITLAB,
    icon: <BrandIcon path={siGitlab.path} className="text-[#FC6D26]" />,
  },
  {
    type: IntegrationProvider.GITEA,
    icon: <GiteaPlatformIcon className="h-4 w-4 shrink-0" />,
  },
  {
    type: IntegrationProvider.AZURE_DEVOPS,
    icon: (
      <svg
        viewBox="0 0 18 18"
        className="h-4 w-4 shrink-0 text-blue-700"
        fill="currentColor"
      >
        <path d="M17,4v9.74l-4,3.28-6.2-2.26V17L3.29,12.41l10.23.8V4.44Zm-3.41.49L7.85,1V3.29L2.58,4.84,1,6.87v4.61l2.26,1V6.57Z" />
      </svg>
    ),
  },
  {
    type: IntegrationProvider.REDMINE,
    icon: <BrandIcon path={siRedmine.path} className="text-[#B32024]" />,
  },
  {
    type: IntegrationProvider.MANTISBT,
    icon: <MantisBTIcon className="h-4 w-4 shrink-0 text-[#59A635]" />,
  },
  {
    type: IntegrationProvider.CLICKUP,
    icon: <BrandIcon path={siClickup.path} className="text-[#7B68EE]" />,
  },
  {
    type: IntegrationProvider.OPENPROJECT,
    icon: <BrandIcon path={siOpenproject.path} className="text-[#0770B8]" />,
  },
];

/** The items in the order their names sort in the viewer's language. */
export function sortByName<T extends { name: string }>(
  items: T[],
  locale: string
): T[] {
  return [...items].sort((a, b) =>
    a.name.localeCompare(b.name, locale, { sensitivity: "base" })
  );
}

export function typeKeyFor(type: IntegrationProvider): string {
  return type === IntegrationProvider.AZURE_DEVOPS
    ? "azureDevops"
    : type.toLowerCase();
}

export function IntegrationTypeSelector({
  selectedType,
  onSelectType,
}: IntegrationTypeSelectorProps) {
  const t = useTranslations("admin.integrations.add");
  const locale = useLocale();
  const selected = integrationTypes.find((i) => i.type === selectedType);
  const sortedTypes = useMemo(
    () =>
      sortByName(
        integrationTypes.map((item) => ({
          ...item,
          name: t(`${typeKeyFor(item.type)}.name` as any),
        })),
        locale
      ),
    [t, locale]
  );

  return (
    <div className="space-y-2">
      <SectionTitle>{t("selectType")}</SectionTitle>

      <Select
        value={selectedType ?? ""}
        onValueChange={(value) => onSelectType(value as IntegrationProvider)}
      >
        <SelectTrigger className="w-full" data-testid="integration-type-select">
          <SelectValue placeholder={t("typeDescription")} />
        </SelectTrigger>
        <SelectContent>
          {sortedTypes.map(({ type, icon, name }) => (
            <SelectItem key={type} value={type}>
              <span className="flex items-center gap-2">
                {icon}
                <span>{name}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {selected && (
        <p className="text-sm text-muted-foreground">
          {t(`${typeKeyFor(selected.type)}.description` as any)}
        </p>
      )}
    </div>
  );
}
