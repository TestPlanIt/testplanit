"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { AttachmentsDisplay } from "@/components/AttachmentsDisplay";
import { CreationInfo } from "@/components/CreationInfo";
import { DateFormatter } from "@/components/DateFormatter";
import { formatSeconds } from "@/components/DurationDisplay";
import { Loading } from "@/components/Loading";
import { CaseDisplay } from "@/components/tables/CaseDisplay";
import { IssuesDisplay } from "@/components/tables/IssuesDisplay";
import { TagsDisplay } from "@/components/tables/TagDisplay";
import { TemplateNameDisplay } from "@/components/TemplateNameDisplay";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { PageCardHeader } from "@/components/ui/page-card-header";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { VersionNavigation } from "@/components/VersionNavigation";
import { WorkflowStateDisplay } from "@/components/WorkflowStateDisplay";
import type {
  Attachments,
  RepositoryCaseVersions,
  Steps,
} from "~/zenstack/models";
import type { JsonValue } from "@zenstackhq/orm";
import { ChevronLeft, CircleAlert, LinkIcon, Minus, Plus } from "lucide-react";
import { useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { isTiptapEmpty } from "~/lib/tiptap/isTiptapEmpty";
import type { ParameterChipMeta } from "~/lib/tiptap/parameterMentionExtension";
import { Link, useRouter } from "~/lib/navigation";
import { IconName } from "~/types/globals";
import { determineIssueDifferences } from "~/utils/determineIssueDifferences";
import { determineTagDifferences } from "~/utils/determineTagDifferences";
import FieldValueRenderer from "../FieldValueRenderer";
import { StepsDisplay } from "../StepsDisplay";

interface VersionPageIssue {
  id: number;
  name: string;
  externalId?: string | null;
}

interface CaseVersionExtended extends RepositoryCaseVersions {
  caseFieldVersionValues: {
    id: number;
    versionId: number;
    field: string;
    value: string;
  }[];
  tags: string[];
  issues: any;
  // steps here is likely JsonValue based on RepositoryCaseVersions
}

const recordsParameters = (version: object | undefined) =>
  Array.isArray((version as { parameters?: unknown } | undefined)?.parameters);

/** A version's parameters as `@name (TYPE)`, in their order. */
function describeParameters(version: object | undefined): string[] {
  if (!recordsParameters(version)) return [];
  return [
    ...(
      version as {
        parameters: { name: string; type: string; order?: number }[];
      }
    ).parameters,
  ]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map(({ name, type }) => `@${name} (${type})`);
}

export default function TestCaseVersions() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const { projectId, caseId, version } = useParams();
  const t = useTranslations();
  const panelRightRef = useRef<React.ComponentRef<typeof ResizablePanel>>(null);
  const panelLeftRef = useRef<React.ComponentRef<typeof ResizablePanel>>(null);
  const [isCollapsedRight, setIsCollapsedRight] = useState<boolean>(false);
  const [isCollapsedLeft, setIsCollapsedLeft] = useState<boolean>(false);
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);
  const [, setSelectedAttachmentIndex] = useState<number | null>(null);
  const [, setSelectedAttachments] = useState<Attachments[]>([]);
  const locale = useLocale();

  // Issue IDs from current and previous version snapshots, used to fetch only relevant issues
  const [versionIssueIds, setVersionIssueIds] = useState<number[]>([]);

  const handleSelect = (attachments: Attachments[], index: number) => {
    setSelectedAttachments(attachments);
    setSelectedAttachmentIndex(index);
  };

  const _handleClose = () => {
    setSelectedAttachmentIndex(null);
    setSelectedAttachments([]);
  };

  // Both route params are user-supplied. A junk `caseId` or `version` must not
  // reach the queries as NaN, and — more importantly — the three ways this page
  // can fail are DIFFERENT failures and get different answers below: the case
  // doesn't exist, the version isn't a version number, or the version simply
  // was never recorded.
  const parsedCaseId = Number(caseId);
  const isValidCaseId = Number.isInteger(parsedCaseId) && parsedCaseId > 0;
  const parsedVersion = Number(version);
  const isValidVersion = Number.isInteger(parsedVersion) && parsedVersion > 0;

  const { data: liveCase, isLoading: isLoadingCase } = useClientQueries(
    schema
  ).repositoryCases.useFindFirst(
    {
      where: {
        id: parsedCaseId,
        projectId: Number(projectId),
        isDeleted: false,
      },
      select: { id: true },
    },
    { enabled: isValidCaseId }
  );

  const { data, isLoading } = useClientQueries(
    schema
  ).repositoryCaseVersions.useFindFirst(
    {
      where: {
        repositoryCaseId: parsedCaseId,
        version: parsedVersion,
        isDeleted: false,
      },
      include: {
        caseFieldVersionValues: true,
        repositoryCase: {
          select: {
            source: true,
            hasParameters: true,
          },
        },
      },
    },
    { enabled: isValidCaseId && isValidVersion }
  );

  const { data: versions } = useClientQueries(
    schema
  ).repositoryCaseVersions.useFindMany({
    where: { repositoryCaseId: Number(caseId) },
    orderBy: { version: "desc" },
  });

  const currentVersionIndex = versions?.findIndex(
    (v) => v.version === Number(version)
  );

  const previousVersionNumber =
    currentVersionIndex !== undefined &&
    currentVersionIndex < (versions?.length ?? 0) - 1
      ? (versions?.[currentVersionIndex + 1]?.version ?? null)
      : null;

  const { data: previousData } = useClientQueries(
    schema
  ).repositoryCaseVersions.useFindFirst({
    where: {
      repositoryCaseId: Number(caseId),
      version: previousVersionNumber || -1,
      isDeleted: false,
    },
    include: {
      caseFieldVersionValues: true,
      repositoryCase: {
        select: {
          source: true,
          hasParameters: true,
        },
      },
    },
  });

  // Parameter chip metadata for the version's snapshotted Tiptap step content.
  // Without this, `createParameterMentionExtension` is omitted from the TipTap
  // editor's extensions list (`TipTapEditor.tsx:320-322`), so any `{{paramName}}`
  // mention nodes in the snapshot's `step.step` JSON render incorrectly. We
  // fetch the case's live parameters because `RepositoryCaseVersions.parameters`
  // is `null` for every existing version row — the create-version route doesn't
  // yet snapshot params alongside steps. This is slightly lossy if parameters
  // were renamed/deleted after the version, but it matches the case-detail
  // page's rendering and keeps mentions from showing as raw text.
  const numericCaseId = Number(caseId);
  const { data: liveCaseParameters } = useClientQueries(
    schema
  ).testCaseParameter.useFindMany(
    {
      where: { testCaseId: numericCaseId, isDeleted: false },
      orderBy: { order: "asc" },
    },
    { enabled: !Number.isNaN(numericCaseId) && numericCaseId > 0 }
  );

  const parameterChipMeta = useMemo<ParameterChipMeta[]>(
    () =>
      (liveCaseParameters ?? []).map((p: any) => ({
        id: p.id,
        name: p.name,
        type: p.type as "STRING" | "INTEGER" | "BOOLEAN" | "SELECT",
        defaultValue:
          p.defaultValue === null || p.defaultValue === undefined
            ? null
            : typeof p.defaultValue === "string"
              ? p.defaultValue
              : JSON.stringify(p.defaultValue),
        sensitive: Boolean(p.sensitive),
      })),
    [liveCaseParameters]
  );

  const testcase = data
    ? {
        ...(data as CaseVersionExtended),
        source: (data as any).repositoryCase?.source,
        hasParameters: (data as any).repositoryCase?.hasParameters,
      }
    : undefined;
  const previousTestcase = previousData
    ? {
        ...(previousData as CaseVersionExtended),
        source: (previousData as any).repositoryCase?.source,
        hasParameters: (previousData as any).repositoryCase?.hasParameters,
      }
    : undefined;

  // Extract issue IDs from version snapshots so we only fetch relevant issues
  useEffect(() => {
    const parseIds = (issuesData: any): number[] => {
      if (!issuesData) return [];
      try {
        const parsed =
          typeof issuesData === "string" ? JSON.parse(issuesData) : issuesData;
        return Array.isArray(parsed)
          ? parsed.map((i: any) => i.id).filter(Boolean)
          : [];
      } catch {
        return [];
      }
    };
    const ids = [
      ...parseIds(testcase?.issues),
      ...parseIds(previousTestcase?.issues),
    ];
    const unique = [...new Set(ids)];
    if (unique.length > 0) setVersionIssueIds(unique);
  }, [testcase?.issues, previousTestcase?.issues]);

  // Fetch only the issues referenced in this version (not all issues)
  const { data: allIssues } = useClientQueries(schema).issue.useFindMany(
    {
      where: { id: { in: versionIssueIds } },
      select: {
        id: true,
        name: true,
        title: true,
        externalId: true,
        externalUrl: true,
        externalStatus: true,
        externalKey: true,
        data: true,
        integrationId: true,
        lastSyncedAt: true,
        issueTypeName: true,
        issueTypeIconUrl: true,
        integration: {
          select: {
            id: true,
            provider: true,
            name: true,
          },
        },
      },
    },
    { enabled: versionIssueIds.length > 0 }
  );

  const { data: templates } = useClientQueries(schema).templates.useFindMany({
    where: {
      isDeleted: false,
      projects: {
        some: {
          projectId: Number(projectId),
        },
      },
    },
    include: {
      caseFields: {
        include: {
          caseField: {
            include: {
              fieldOptions: {
                include: {
                  fieldOption: { include: { icon: true, iconColor: true } },
                },
                orderBy: { fieldOption: { order: "asc" } },
              },
              type: true,
            },
          },
        },
        orderBy: {
          order: "asc",
        },
      },
    },
    orderBy: {
      templateName: "asc",
    },
  });

  const { data: workflowState } = useClientQueries(
    schema
  ).workflows.useFindFirst({
    where: { id: testcase?.stateId },
    include: { icon: true, color: true },
  });

  const { data: previousWorkflowState } = useClientQueries(
    schema
  ).workflows.useFindFirst({
    where: { id: previousTestcase?.stateId ?? 0 },
    include: { icon: true, color: true },
  });

  useEffect(() => {
    if (status !== "loading" && !session) {
      router.push("/");
    }
  }, [status, session, router]);

  const toggleCollapseRight = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setIsTransitioning(true);
    if (panelRightRef.current) {
      if (isCollapsedRight) {
        panelRightRef.current.expand();
      } else {
        panelRightRef.current.collapse();
      }
      setIsCollapsedRight(!isCollapsedRight);
    }
    setTimeout(() => setIsTransitioning(false), 300);
  };

  const toggleCollapseLeft = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setIsTransitioning(true);
    if (panelLeftRef.current) {
      if (isCollapsedLeft) {
        panelLeftRef.current.expand();
      } else {
        panelLeftRef.current.collapse();
      }
      setIsCollapsedLeft(!isCollapsedLeft);
    }
    setTimeout(() => setIsTransitioning(false), 300);
  };

  const viewVersion = (versionNum: string) => {
    router.push(`/projects/repository/${projectId}/${caseId}/${versionNum}`);
  };

  const goToPreviousVersion = () => {
    if (currentVersionIndex !== undefined && currentVersionIndex > 0) {
      const prevIndex = currentVersionIndex - 1;
      viewVersion(versions![prevIndex].version.toString());
    }
  };

  const goToNextVersion = () => {
    if (
      currentVersionIndex !== undefined &&
      versions !== undefined &&
      currentVersionIndex < versions.length - 1
    ) {
      const nextIndex = currentVersionIndex + 1;
      viewVersion(versions[nextIndex].version.toString());
    }
  };

  if (status !== "authenticated" || isLoadingCase || isLoading)
    return <Loading />;

  const emptyState = (
    testId: string,
    title: string,
    description: string,
    action: { href: string; label: string }
  ) => (
    <Card>
      <CardContent className="py-10">
        <div
          className="mx-auto flex max-w-xl flex-col items-center gap-3 text-center"
          data-testid={testId}
        >
          <CircleAlert className="h-8 w-8 text-muted-foreground" />
          <div className="text-lg font-bold">{title}</div>
          <div className="text-sm text-muted-foreground">{description}</div>
          <Button asChild variant="secondary" className="mt-2">
            <Link href={action.href}>{action.label}</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );

  // The case itself is gone (or was never a case id, or lives in another
  // project). Offering "view the current test case" here just walks the reader
  // into an error page, so this state sends them back to the repository.
  if (!isValidCaseId || !liveCase) {
    return emptyState(
      "version-case-not-found",
      t("repository.version.caseNotFoundTitle"),
      t("repository.version.caseNotFoundDescription"),
      {
        href: `/projects/repository/${projectId}`,
        label: t("repository.version.backToRepository"),
      }
    );
  }

  // The case is fine, the version segment is not a version number.
  if (!isValidVersion) {
    return emptyState(
      "version-invalid",
      t("repository.version.invalidVersionTitle", {
        version: version?.toString() || "",
      }),
      t("repository.version.invalidVersionDescription"),
      {
        href: `/projects/repository/${projectId}/${caseId}`,
        label: t("repository.version.viewCurrentCase"),
      }
    );
  }

  // A real case, a real version number, but no snapshot. This used to redirect
  // to the current case, which meant the result history — it links here with
  // the version recorded at execution time — presented today's case as the one
  // that was executed, with nothing to say otherwise (#599).
  if (!testcase) {
    return emptyState(
      "version-not-recorded",
      t("repository.version.notRecordedTitle", {
        version: version?.toString() || "",
      }),
      t("repository.version.notRecordedDescription"),
      {
        href: `/projects/repository/${projectId}/${caseId}`,
        label: t("repository.version.viewCurrentCase"),
      }
    );
  }

  const transformSteps = (stepsData: JsonValue | null | undefined): Steps[] => {
    if (!stepsData) return [];
    try {
      const parsedSteps =
        typeof stepsData === "string" ? JSON.parse(stepsData) : stepsData;
      if (Array.isArray(parsedSteps)) {
        return parsedSteps.map((step: any, index: number) => ({
          id: step.id || index,
          step: step.step as JsonValue,
          expectedResult: step.expectedResult as JsonValue,
          order: step.order !== undefined ? step.order : index,
          testCaseId: testcase.id,
          isDeleted: step.isDeleted !== undefined ? step.isDeleted : false,
          deletedAt: step.deletedAt ?? null,
          deletedById: step.deletedById ?? null,
          sharedStepGroupId:
            step.sharedStepGroupId !== undefined
              ? step.sharedStepGroupId
              : null,
          repositoryCaseStepBlockId:
            step.repositoryCaseStepBlockId !== undefined
              ? step.repositoryCaseStepBlockId
              : null,
        }));
      }
      console.warn(
        "Steps data is not in the expected array format:",
        parsedSteps
      );
      return [];
    } catch (error) {
      console.error("Error parsing steps data:", error);
      return [];
    }
  };

  const transformedSteps: Steps[] = transformSteps(testcase.steps);
  const transformedPreviousSteps: Steps[] = transformSteps(
    previousTestcase?.steps
  );

  const deepEqual = (a: any, b: any) => {
    if (a === b) return true;

    if (typeof a !== typeof b) return false;

    if (a && b && typeof a === "object") {
      if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
          if (!deepEqual(a[i], b[i])) return false;
        }
        return true;
      } else if (!Array.isArray(a) && !Array.isArray(b)) {
        const keysA = Object.keys(a);
        const keysB = Object.keys(b);
        if (keysA.length !== keysB.length) return false;
        for (const key of keysA) {
          if (!deepEqual(a[key], b[key])) return false;
        }
        return true;
      }
    }

    return false;
  };

  const diffResults: { [key: string]: boolean } = {};

  const hasDifference = (key: string, fieldValue: any, previousValue: any) => {
    const isDifferent = !deepEqual(fieldValue, previousValue);
    diffResults[key] = isDifferent;
    return isDifferent;
  };

  const renderFieldValue = (
    key: string,
    fieldValue: React.ReactNode,
    previousFieldValue: React.ReactNode
  ) => {
    if (diffResults[key]) {
      return (
        <div>
          {previousFieldValue !== undefined && previousFieldValue !== null && (
            <div className="relative rounded p-1" data-testid="diff-removed">
              <div className="pointer-events-none absolute inset-0 rounded bg-red-500/20" />
              <span className="relative flex items-center space-x-1 text-red-600 dark:text-red-400">
                <div>
                  <Minus className="h-4 w-4" />
                </div>
                {previousFieldValue}
              </span>
            </div>
          )}
          <div className="relative rounded p-1" data-testid="diff-added">
            <div className="pointer-events-none absolute inset-0 rounded bg-green-500/20" />
            <span className="relative flex items-center space-x-1 text-green-700 dark:text-green-400">
              <div>
                <Plus className="h-4 w-4" />
              </div>
              {fieldValue}
            </span>
          </div>
        </div>
      );
    } else {
      return <div>{fieldValue}</div>;
    }
  };

  const parseIssues = (issuesData: any): VersionPageIssue[] => {
    if (!issuesData) return [];
    try {
      const parsed =
        typeof issuesData === "string" ? JSON.parse(issuesData) : issuesData;
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      console.error("Error parsing issues data:", error);
      return [];
    }
  };

  const currentIssues = parseIssues(testcase?.issues);
  const previousIssues = parseIssues(previousTestcase?.issues);

  const { addedIssues, removedIssues, commonIssues } =
    determineIssueDifferences(currentIssues, previousIssues);

  const versionParameters = describeParameters(testcase);
  const previousParameters = describeParameters(previousTestcase);
  if (testcase && previousTestcase) {
    // A version from before parameters were recorded says nothing about them.
    if (recordsParameters(testcase) && recordsParameters(previousTestcase)) {
      hasDifference("parameters", versionParameters, previousParameters);
    }
    hasDifference("name", testcase.name, previousTestcase.name);
    hasDifference("workflowState", testcase.stateId, previousTestcase.stateId);
    hasDifference(
      "templateName",
      testcase.templateName,
      previousTestcase.templateName
    );
    hasDifference("estimate", testcase.estimate, previousTestcase.estimate);
    hasDifference("automated", testcase.automated, previousTestcase.automated);

    testcase.caseFieldVersionValues.forEach((field) => {
      const previousFieldValue = previousTestcase.caseFieldVersionValues.find(
        (prevField) => prevField.field === field.field
      )?.value;
      hasDifference(`field-${field.field}`, field.value, previousFieldValue);
    });
  }

  const { addedTags, removedTags, tCommonTags } = determineTagDifferences(
    testcase?.tags || [],
    previousTestcase?.tags || []
  );

  const renderTag = (tag: string, type: "added" | "removed" | "common") => {
    let prefix: React.ReactNode = "";
    let bgColor = "";
    let paddingClass = "";

    if (testcase.version === 1 && type === "added") {
      type = "common";
    }

    switch (type) {
      case "added":
        prefix = <Plus className="h-4 w-4" />;
        bgColor = "relative text-green-700 dark:text-green-400";
        paddingClass = "px-2 py-2";
        break;
      case "removed":
        prefix = <Minus className="h-4 w-4" />;
        bgColor = "relative text-red-600 dark:text-red-400";
        paddingClass = "px-2 py-2";
        break;
      case "common":
        bgColor = "";
        paddingClass = "";
        break;
    }

    return (
      <div
        className={`m-1 flex items-center rounded font-extrabold ${bgColor} ${paddingClass}`}
        key={tag}
      >
        {type !== "common" && (
          <div
            className={`absolute inset-0 ${type === "added" ? "bg-green-500/20" : "bg-red-500/20"} pointer-events-none rounded`}
          />
        )}
        {prefix && <span className="relative me-1">{prefix}</span>}
        <div className="relative">
          <TagsDisplay id={tag} name={tag} size="large" />
        </div>
      </div>
    );
  };

  const renderIssue = (
    issue: VersionPageIssue,
    type: "added" | "removed" | "common"
  ) => {
    let prefix: React.ReactNode = "";
    let bgColor = "";
    let paddingClass = "";

    if (testcase.version === 1 && (type === "added" || type === "removed")) {
      type = "common";
    }

    switch (type) {
      case "added":
        prefix = <Plus className="h-4 w-4" />;
        bgColor = "relative text-green-700 dark:text-green-400";
        paddingClass = "px-2 py-2";
        break;
      case "removed":
        prefix = <Minus className="h-4 w-4" />;
        bgColor = "relative text-red-600 dark:text-red-400";
        paddingClass = "px-2 py-2";
        break;
      case "common":
        bgColor = "";
        paddingClass = "";
        break;
    }

    // Find current issue data to get all metadata
    const currentIssueData = allIssues?.find(
      (currentIssue) => currentIssue.id === issue.id
    );

    return (
      <div
        className={`m-1 flex items-center rounded font-extrabold ${bgColor} ${paddingClass}`}
        key={issue.id}
      >
        {type !== "common" && (
          <div
            className={`absolute inset-0 ${type === "added" ? "bg-green-500/20" : "bg-red-500/20"} pointer-events-none rounded`}
          />
        )}
        {prefix && <span className="relative me-1">{prefix}</span>}
        <div className="relative">
          <IssuesDisplay
            id={issue.id}
            name={issue.name}
            externalId={issue.externalId || currentIssueData?.externalId}
            externalUrl={currentIssueData?.externalUrl}
            title={currentIssueData?.title}
            status={currentIssueData?.externalStatus}
            size="large"
            projectIds={[testcase.projectId]}
            data={currentIssueData?.data}
            integrationProvider={currentIssueData?.integration?.provider}
            integrationId={currentIssueData?.integrationId || undefined}
            issueTypeName={currentIssueData?.issueTypeName}
            issueTypeIconUrl={currentIssueData?.issueTypeIconUrl}
          />
        </div>
      </div>
    );
  };

  return (
    <Card>
      <div className="rounded-xl bg-linear-to-b from-primary/0  to-primary/10">
        <PageCardHeader
          title={
            <div className="flex w-fit items-center space-x-2">
              {renderFieldValue(
                "name",
                <CaseDisplay
                  id={testcase.id}
                  name={testcase.name}
                  size="xl"
                  source={testcase.source}
                  automated={testcase.automated}
                  hasParameters={testcase.hasParameters}
                />,
                previousTestcase ? (
                  <CaseDisplay
                    id={previousTestcase.id}
                    name={previousTestcase.name}
                    size="xl"
                    source={previousTestcase.source}
                    automated={previousTestcase.automated}
                    hasParameters={previousTestcase.hasParameters}
                  />
                ) : null
              )}
            </div>
          }
          actions={
            versions &&
            versions.length > 1 && (
              <>
                <Select
                  value={
                    currentVersionIndex !== undefined &&
                    currentVersionIndex >= 0
                      ? currentVersionIndex.toString()
                      : "0"
                  }
                  onValueChange={(indexStr) => {
                    const idx = parseInt(indexStr, 10);
                    if (versions && idx >= 0 && idx < versions.length) {
                      viewVersion(versions[idx].version.toString());
                    }
                  }}
                >
                  <SelectTrigger className="w-fit">
                    <SelectValue
                      placeholder={t("common.placeholders.selectVersion")}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {versions?.map((v, index) => (
                      <SelectItem
                        key={`version-select-${index}`}
                        value={index.toString()}
                      >
                        <div className="flex items-center space-x-1 whitespace-nowrap">
                          <Badge className="text-xs text-primary-foreground">
                            {t("common.version.prefix")}
                            {v.version.toString()}{" "}
                          </Badge>
                          <div className="flex text-xs">
                            <DateFormatter
                              date={v.createdAt}
                              formatString={
                                session?.user.preferences?.dateFormat +
                                " " +
                                session?.user.preferences?.timeFormat
                              }
                              timezone={session?.user.preferences?.timezone}
                            />
                          </div>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <VersionNavigation
                  versions={versions}
                  currentVersion={version?.toString() || ""}
                  currentVersionIndex={currentVersionIndex}
                  onPrevVersion={goToPreviousVersion}
                  onNextVersion={goToNextVersion}
                  backHref={`/projects/repository/${projectId}/${caseId}`}
                  backTitle={t("common.aria.backToTestCase")}
                />
              </>
            )
          }
          description={
            <div className="flex items-center justify-between">
              {workflowState &&
              previousWorkflowState &&
              testcase &&
              previousTestcase
                ? renderFieldValue(
                    "workflowState",
                    <WorkflowStateDisplay
                      state={{
                        name: workflowState.name,
                        icon: {
                          name: workflowState.icon.name as IconName,
                        },
                        color: workflowState.color,
                      }}
                    />,
                    <WorkflowStateDisplay
                      state={{
                        name: previousTestcase?.stateName ?? "",
                        icon: {
                          name: previousWorkflowState?.icon?.name as IconName,
                        },
                        color: previousWorkflowState?.color,
                      }}
                    />
                  )
                : workflowState &&
                  testcase && (
                    <WorkflowStateDisplay
                      state={{
                        name: workflowState.name,
                        icon: {
                          name: workflowState.icon.name as IconName,
                        },
                        color: workflowState.color,
                      }}
                    />
                  )}
              {testcase && previousTestcase
                ? renderFieldValue(
                    "templateName",
                    <TemplateNameDisplay name={testcase.templateName} />,
                    <TemplateNameDisplay name={previousTestcase.templateName} />
                  )
                : testcase && (
                    <TemplateNameDisplay name={testcase.templateName} />
                  )}
            </div>
          }
        />
        <CardContent>
          <ResizablePanelGroup
            direction="horizontal"
            autoSaveId="case-version-panels"
          >
            <ResizablePanel
              id="case-version-left"
              order={1}
              ref={panelLeftRef}
              className={`m-0 min-w-6 p-0 ${
                isTransitioning ? "transition-all duration-300 ease-in-out" : ""
              }`}
              collapsedSize={0}
              minSize={0}
              collapsible
              onCollapse={() => setIsCollapsedLeft(true)}
              onExpand={() => setIsCollapsedLeft(false)}
            >
              <div
                className="mb-4"
                role="region"
                aria-label={t("repository.version.detailsRegion")}
              >
                <ul className="list-none" role="list">
                  {(versionParameters.length > 0 ||
                    previousParameters.length > 0) && (
                    <li
                      className="me-6 mb-2"
                      data-testid="case-version-parameters"
                    >
                      <div className="font-bold">
                        {t("parameters.tabParameters")}
                      </div>
                      {renderFieldValue(
                        "parameters",
                        versionParameters.join(", "),
                        previousParameters.join(", ") || null
                      )}
                    </li>
                  )}
                  {(
                    templates?.find(
                      (template) => template.id === testcase.templateId
                    )?.caseFields || []
                  ).map((field) => {
                    const fieldValue = testcase.caseFieldVersionValues.find(
                      (value) => value.field === field.caseField.displayName
                    )?.value;
                    const previousFieldValue =
                      previousTestcase?.caseFieldVersionValues.find(
                        (value) => value.field === field.caseField.displayName
                      )?.value;
                    if (
                      isTiptapEmpty(fieldValue) &&
                      isTiptapEmpty(previousFieldValue)
                    ) {
                      return null;
                    }

                    return (
                      <li key={field.caseField.id} className="me-6 mb-2">
                        {field.caseField.type.type !== "Steps" && (
                          <div className="font-bold">
                            {field.caseField.displayName}
                          </div>
                        )}
                        {previousTestcase && previousFieldValue ? (
                          <FieldValueRenderer
                            fieldValue={fieldValue}
                            fieldType={field.caseField.type.type}
                            previousFieldValue={previousFieldValue}
                            caseId={caseId?.toString() || ""}
                            template={{
                              caseFields:
                                templates?.find(
                                  (template) =>
                                    template.id === testcase.templateId
                                )?.caseFields || [],
                            }}
                            fieldId={field.caseField.id}
                            session={session}
                            isEditMode={false}
                            isSubmitting={false}
                            control={null}
                            errors={null}
                          />
                        ) : (
                          <FieldValueRenderer
                            fieldValue={fieldValue}
                            fieldType={field.caseField.type.type}
                            caseId={caseId?.toString() || ""}
                            template={{
                              caseFields:
                                templates?.find(
                                  (template) =>
                                    template.id === testcase.templateId
                                )?.caseFields || [],
                            }}
                            fieldId={field.caseField.id}
                            session={session}
                            isEditMode={false}
                            isSubmitting={false}
                            control={null}
                            errors={null}
                          />
                        )}
                        {field.caseField.type.type !== "Steps" && (
                          <Separator
                            orientation="horizontal"
                            className="mt-2 bg-primary/30"
                          />
                        )}
                      </li>
                    );
                  })}
                  {testcase?.steps &&
                    (transformedSteps.length > 0 ||
                      transformedPreviousSteps.length > 0) && (
                      <li className="me-6 mb-2">
                        {previousTestcase ? (
                          <StepsDisplay
                            steps={transformedSteps}
                            previousSteps={transformedPreviousSteps}
                            parameters={parameterChipMeta}
                          />
                        ) : (
                          <StepsDisplay
                            steps={transformedSteps}
                            parameters={parameterChipMeta}
                          />
                        )}
                        <Separator
                          orientation="horizontal"
                          className="mt-2 bg-primary/30"
                        />
                      </li>
                    )}
                </ul>
              </div>
            </ResizablePanel>
            <div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={toggleCollapseLeft}
                    aria-label={
                      isCollapsedLeft
                        ? t("common.actions.expandLeftPanel")
                        : t("common.actions.collapseLeftPanel")
                    }
                    variant="secondary"
                    size="sm"
                    className={`transform p-0 ${
                      isCollapsedLeft
                        ? "rotate-180 rounded-s-none"
                        : "rounded-e-none"
                    }`}
                  >
                    <ChevronLeft />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <div>
                    {isCollapsedLeft
                      ? t("common.actions.expandLeftPanel")
                      : t("common.actions.collapseLeftPanel")}
                  </div>
                </TooltipContent>
              </Tooltip>
            </div>
            <ResizableHandle withHandle className="w-1" />
            <div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={toggleCollapseRight}
                    aria-label={
                      isCollapsedRight
                        ? t("common.actions.expandRightPanel")
                        : t("common.actions.collapseRightPanel")
                    }
                    variant="secondary"
                    size="sm"
                    className={`transform p-0 ${
                      isCollapsedRight
                        ? "rounded-s-none"
                        : "rotate-180 rounded-e-none"
                    }`}
                  >
                    <ChevronLeft />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <div>
                    {isCollapsedRight
                      ? t("common.actions.expandRightPanel")
                      : t("common.actions.collapseRightPanel")}
                  </div>
                </TooltipContent>
              </Tooltip>
            </div>
            <ResizablePanel
              id="case-version-right"
              order={2}
              ref={panelRightRef}
              defaultSize={30}
              collapsedSize={0}
              minSize={0}
              collapsible
              onCollapse={() => setIsCollapsedRight(true)}
              onExpand={() => setIsCollapsedRight(false)}
              className={
                isTransitioning ? "transition-all duration-300 ease-in-out" : ""
              }
            >
              <div
                className={
                  isTransitioning
                    ? "transition-all duration-300 ease-in-out"
                    : ""
                }
                role="region"
                aria-label={t("repository.version.metadataRegion")}
              >
                <ul className="ms-1 list-none" role="list">
                  {testcase.estimate !== null && (
                    <li className="me-6 mb-2">
                      <div className="font-bold">
                        {t("common.fields.estimate")}
                      </div>
                      {testcase && previousTestcase
                        ? renderFieldValue(
                            "estimate",
                            formatSeconds(testcase.estimate, locale),
                            previousTestcase.estimate !== null
                              ? formatSeconds(previousTestcase.estimate, locale)
                              : null
                          )
                        : testcase.estimate !== null &&
                          formatSeconds(testcase.estimate, locale)}
                      <Separator
                        orientation="horizontal"
                        className="mt-2 bg-primary/30"
                      />
                    </li>
                  )}

                  <li className="me-6 mb-2">
                    <div className="font-bold">
                      {t("common.fields.automated")}
                    </div>
                    {testcase && previousTestcase
                      ? renderFieldValue(
                          "automated",
                          <Badge
                            variant={
                              testcase.automated ? "default" : "secondary"
                            }
                          >
                            {testcase.automated
                              ? t("common.fields.automated")
                              : t("common.fields.manual")}
                          </Badge>,
                          <Badge
                            variant={
                              previousTestcase.automated
                                ? "default"
                                : "secondary"
                            }
                          >
                            {previousTestcase.automated
                              ? t("common.fields.automated")
                              : t("common.fields.manual")}
                          </Badge>
                        )
                      : testcase && (
                          <Badge
                            variant={
                              testcase.automated ? "default" : "secondary"
                            }
                          >
                            {testcase.automated
                              ? t("common.fields.automated")
                              : t("common.fields.manual")}
                          </Badge>
                        )}
                    <Separator
                      orientation="horizontal"
                      className="mt-2 bg-primary/30"
                    />
                  </li>
                  <li className="mt-2">
                    <div className="mb-1 font-bold">
                      {t("common.fields.tags")}
                    </div>
                    <div className="mb-4 flex w-fit flex-wrap">
                      {addedTags.map((tag) => renderTag(tag, "added"))}
                      {removedTags.map((tag) => renderTag(tag, "removed"))}
                      {tCommonTags.map((tag) => renderTag(tag, "common"))}
                    </div>
                    <Separator
                      orientation="horizontal"
                      className="mt-2 bg-primary/30"
                    />
                  </li>
                  <li className="mt-2">
                    <div className="mb-1 font-bold">
                      {t("common.fields.issues")}
                    </div>
                    <div className="mb-4 flex w-fit flex-wrap">
                      {addedIssues.map((issue) => renderIssue(issue, "added"))}
                      {removedIssues.map((issue) =>
                        renderIssue(issue, "removed")
                      )}
                      {commonIssues.map((issue) =>
                        renderIssue(issue, "common")
                      )}
                    </div>
                    <Separator
                      orientation="horizontal"
                      className="mt-2 bg-primary/30"
                    />
                  </li>
                  <li>
                    {testcase.attachments && (
                      <AttachmentsDisplay
                        attachments={
                          testcase.attachments as unknown as Attachments[]
                        }
                        preventEditing={true}
                        previousAttachments={
                          previousTestcase?.attachments as unknown as
                            Attachments[] | undefined
                        }
                        onSelect={handleSelect}
                      />
                    )}
                  </li>

                  <div className="mt-2 font-bold">
                    {t("repository.version.versionCreated", {
                      version: version?.toString() || "",
                    })}
                  </div>
                  <li className="me-6 mb-2">
                    <CreationInfo
                      userId={testcase.creatorId}
                      createdAt={testcase.createdAt}
                    />
                  </li>
                  <Separator
                    orientation="horizontal"
                    className="mt-2 bg-primary/30"
                  />
                  {versions?.length && versions.length > 1 && (
                    <>
                      <div className="mt-2 font-bold">
                        <Link
                          href={`/projects/repository/${projectId}/${caseId}`}
                          className="group"
                          title={t("sessions.version.backToLatest")}
                        >
                          {t("repository.version.latestVersionUpdated", {
                            version: versions[0].version,
                          })}
                          <LinkIcon className="ms-1 inline h-4 w-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
                        </Link>
                      </div>
                      <li className="me-6 mb-2">
                        <CreationInfo
                          userId={versions[0].creatorId}
                          createdAt={versions[0].createdAt}
                        />
                      </li>
                      <Separator
                        orientation="horizontal"
                        className="mt-2 bg-primary/30"
                      />
                    </>
                  )}
                </ul>
              </div>
            </ResizablePanel>
          </ResizablePanelGroup>
        </CardContent>
        <CardFooter className="text-xs">
          {t("repository.version.historyView")}
        </CardFooter>
      </div>
    </Card>
  );
}
