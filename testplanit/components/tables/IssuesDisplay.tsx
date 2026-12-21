import { IssueStatusDisplay } from "@/components/IssueStatusDisplay";
import { IssueDescription } from "@/components/issues/IssueDescription";
import { IssueLabelColorsContext } from "@/components/issues/IssueLabelsDisplay";
import { Badge } from "@/components/ui/badge";
import { trackerLabelStyle } from "~/lib/integrations/trackerLabelStyle";
import { isDarkTheme } from "~/utils/theme";
import { useTheme } from "next-themes";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useIssueColors } from "@/hooks/useIssueColors";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { ExternalLink, Loader2, Milestone } from "lucide-react";
import { useTranslations } from "next-intl";
import React, {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useIssueUpdateStream } from "~/hooks/useIssueUpdateStream";
import type { ExternalIssueDetails } from "~/lib/integrations/issueDetails";
import { canonicalRepositoryIssueId } from "~/lib/integrations/repositoryIssueId";
import { resolveIssueExternalUrl } from "~/lib/integrations/simpleUrl";
import { PROVIDERS_WITH_ISSUE_DETAILS } from "~/lib/integrations/trackerIssueFields";
import { issueLabelColorsOf, issueLabelsOf } from "~/lib/issues/issueLabels";
import { Link } from "~/lib/navigation";
import { schema } from "~/zenstack/schema";
import { IssueTypeIcon } from "~/utils/issueTypeIcons";
import {
  formatIssueDisplayText,
  formatIssueStatus,
} from "~/utils/issueDisplayText";
import { safeExternalUrl } from "~/utils/externalUrl";
import { apiFetch } from "~/lib/basePath";

interface IssueDisplayProps {
  id: number;
  name: string;
  externalId?: string | null;
  externalUrl?: string | null;
  title?: string | null;
  description?: string | null;
  status?: string | null;
  priority?: string | null;
  lastSyncedAt?: string | Date | null;
  size?: "small" | "large";
  projectIds: number[];
  data?: any; // Additional data from external system
  integrationProvider?: string; // e.g., "JIRA"
  integrationId?: number; // ID of the integration
  issueTypeName?: string | null;
  issueTypeIconUrl?: string | null;
}

// Module-level stores that survive component remounts caused by parent query
// invalidations. When the SSE sync fires → queryClient.invalidateQueries →
// parent re-renders → IssuesDisplay unmounts+remounts, these maps let each
// instance restore its prior open/data state so the popover stays visible.
// Entries are cleared when the popover closes, so they only hold in-flight data.
const issuePopoverOpen = new Map<number, boolean>();
const issueDetailsCache = new Map<number, ExternalIssueDetails>();
// Last hover-sync attempt per issue id. Module-level (not a ref) because a
// parent refetch can remount this component while the cursor never left the
// badge — a per-mount ref forgets the attempt and the re-fired mouseover
// would POST /sync again on every remount. The server's freshness gate
// (300s) is authoritative; this only suppresses the redundant round-trips.
const issueSyncAttempts = new Map<number, number>();
const SYNC_ATTEMPT_THROTTLE_MS = 30_000;
// The popover never grows past the room on the side it opened on: details
// that arrive later scroll inside it instead of moving it to the other side.
const ISSUE_POPOVER_CLASS =
  "max-h-[calc(var(--radix-popover-content-available-height)_-_4px)] w-96 overflow-y-auto p-0";
// Client mirror of the server's ?trigger=hover freshness window (300s in
// SyncService.performIssueRefresh): when the row data already says the
// issue was synced inside the window, skip the POST entirely instead of
// paying a round-trip just to hear "cached: true".
const HOVER_SYNC_FRESHNESS_MS = 300_000;

// Entries older than the throttle window are dead weight — prune them
// whenever the map grows past a small bound so a long-lived tab that
// renders many issue tables doesn't accumulate ids forever (WR-05).
const SYNC_ATTEMPTS_PRUNE_THRESHOLD = 500;
function pruneStaleSyncAttempts(now: number): void {
  if (issueSyncAttempts.size < SYNC_ATTEMPTS_PRUNE_THRESHOLD) return;
  for (const [issueId, attemptedAt] of issueSyncAttempts) {
    if (now - attemptedAt >= SYNC_ATTEMPT_THROTTLE_MS) {
      issueSyncAttempts.delete(issueId);
    }
  }
}

export const IssuesDisplay: React.FC<IssueDisplayProps> = ({
  id,
  name,
  externalId,
  externalUrl: storedExternalUrl,
  title,
  description,
  status,
  priority,
  lastSyncedAt,
  size = "small",
  projectIds,
  data,
  integrationProvider: givenProvider,
  integrationId,
  issueTypeName,
  issueTypeIconUrl,
}) => {
  const t = useTranslations();
  const { resolvedTheme } = useTheme();
  const darkTheme = isDarkTheme(resolvedTheme);
  const { getPriorityStyle } = useIssueColors();
  const listLabelColors = useContext(IssueLabelColorsContext);
  const [isOpen, setIsOpen] = useState(() => issuePopoverOpen.get(id) ?? false);
  const [details, setDetails] = useState<ExternalIssueDetails | null>(
    () => issueDetailsCache.get(id) ?? null
  );
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const syncTriggeredRef = useRef(false);

  // A Simple URL issue's link is the integration's URL pattern with the
  // issue's id filled in. New issues store no URL at all, and a URL an older
  // one stored predates any change to the pattern. Most callers load neither
  // the pattern nor, some of them, the provider, so the chip reads them
  // itself. Every chip of one integration shares the one cached query.
  const readsLinkIntegration =
    !!externalId &&
    !!integrationId &&
    (!storedExternalUrl || givenProvider === "SIMPLE_URL");
  const { data: linkIntegration } = useClientQueries(
    schema
  ).integration.useFindUnique(
    {
      where: { id: integrationId ?? 0 },
      select: { provider: true, settings: true },
    },
    { enabled: readsLinkIntegration, staleTime: 5 * 60_000 }
  );
  const isSimpleUrlIssue =
    readsLinkIntegration && linkIntegration?.provider === "SIMPLE_URL";
  const externalUrl = isSimpleUrlIssue
    ? resolveIssueExternalUrl({ externalId, integration: linkIntegration })
    : storedExternalUrl;
  const integrationProvider = isSimpleUrlIssue ? "SIMPLE_URL" : givenProvider;

  // Subscribe to live updates for this issue's project(s) — webhook → sync
  // events fan out via the singleton SSE manager so any number of
  // IssuesDisplay instances on the same project share a single connection.
  useIssueUpdateStream(projectIds);

  // Update module-level open state and clear cached data when closing so the
  // next open always re-fetches fresh tracker details.
  const updateIsOpen = useCallback(
    (open: boolean) => {
      if (open) {
        issuePopoverOpen.set(id, true);
      } else {
        issuePopoverOpen.delete(id);
        issueDetailsCache.delete(id);
        setDetails(null);
      }
      setIsOpen(open);
    },
    [id]
  );

  // Callers on hot paths (the run page's suite query reloads on every live
  // wake-up) leave `description` and `data` unselected to keep their payload
  // small. `undefined` means "not loaded" — fetch it once the popover opens. A
  // loaded-but-empty value arrives as null and skips the fetch, and the
  // Jira branch skips it too: its popover fetches full details on open.
  const { data: lazyIssueDetails } = useClientQueries(
    schema
  ).issue.useFindUnique(
    { where: { id }, select: { description: true, data: true } },
    {
      enabled:
        isOpen &&
        (description === undefined || data === undefined) &&
        !!id &&
        !(integrationProvider?.toUpperCase() === "JIRA" && integrationId),
    }
  );
  const effectiveDescription = description ?? lazyIssueDetails?.description;

  // Trigger a background sync for this issue. The freshness gate lives
  // server-side now (?trigger=hover → 5-min skip window in SyncService);
  // a per-issue Valkey lock additionally serializes concurrent fetches.
  const triggerSyncIfNeeded = () => {
    if (syncTriggeredRef.current) return;
    if (!integrationId || !integrationProvider) return;
    const now = Date.now();
    // Already fresh per the data we're rendering — no request needed.
    if (lastSyncedAt) {
      const syncedAgoMs = now - new Date(lastSyncedAt).getTime();
      if (syncedAgoMs >= 0 && syncedAgoMs < HOVER_SYNC_FRESHNESS_MS) {
        return;
      }
    }
    const lastAttempt = issueSyncAttempts.get(id);
    if (lastAttempt && now - lastAttempt < SYNC_ATTEMPT_THROTTLE_MS) {
      return;
    }
    pruneStaleSyncAttempts(now);
    issueSyncAttempts.set(id, now);
    syncTriggeredRef.current = true;

    // Fire and forget — the server returns `cached: true` cheaply when the
    // issue is already fresh, so calling unconditionally is correct.
    apiFetch(`/api/issues/${id}/sync?trigger=hover`, {
      method: "POST",
    }).catch((_err) => {
      // Silently fail — this is a background optimization.
    });
  };

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (hoverTimeoutRef.current) {
        clearTimeout(hoverTimeoutRef.current);
      }
    };
  }, []);

  // Fetch the tracker's issue details when the popover opens. Only the
  // trackers whose keys the details route resolves are asked.
  const hasTrackerDetails =
    PROVIDERS_WITH_ISSUE_DETAILS.has(
      integrationProvider?.toUpperCase() ?? ""
    ) && !!integrationId;

  // Where the tracker is asked, the labels the last sync stored show as soon
  // as the popover opens; its answer replaces them.
  const storedData = hasTrackerDetails
    ? (data ?? lazyIssueDetails?.data)
    : undefined;
  const labels = details?.labels ?? issueLabelsOf(storedData);
  const labelColors = {
    ...listLabelColors,
    ...issueLabelColorsOf(storedData),
    ...details?.labelColors,
  };

  useEffect(() => {
    if (isOpen && externalUrl && hasTrackerDetails && !details) {
      setIsLoading(true);
      setError(null);

      // A GitHub name ("#12") repeats across repositories; its id does not.
      const issueKey =
        externalId && canonicalRepositoryIssueId(externalId)
          ? externalId
          : name;
      apiFetch(
        `/api/integrations/issue-details?issueKey=${encodeURIComponent(issueKey)}&integrationId=${integrationId}`
      )
        .then(async (res) => {
          if (!res.ok) {
            try {
              const error = await res.json();
              if (res.status === 401 && error.requiresAuth) {
                throw new Error(
                  error.error ||
                    "Please authenticate with the issue tracker to view issue details"
                );
              }
              throw new Error(error.error || "Failed to fetch issue details");
            } catch (e) {
              if (e instanceof Error) throw e;
              throw new Error(
                `Failed to fetch issue details: ${res.status} ${res.statusText}`
              );
            }
          }
          return res.json();
        })
        .then((data) => {
          issueDetailsCache.set(id, data);
          setDetails(data);
          setIsLoading(false);
        })
        .catch((err) => {
          setError(err.message);
          setIsLoading(false);
        });
    }
  }, [
    isOpen,
    externalUrl,
    hasTrackerDetails,
    integrationId,
    name,
    externalId,
    details,
    id,
  ]);

  // Issue config is no longer needed as we use integrations directly
  const _issueConfig = null;
  const _isLoadingConfig = false;

  if (!id || !name) {
    return null;
  }

  const iconClassName =
    size === "large" ? "w-5 h-5 shrink-0" : "w-4 h-4 shrink-0";

  // For external issues, show "KEY: Title" format. The rule itself lives in
  // ~/utils/issueDisplayText so the requirements surface shares it verbatim.
  const displayText = formatIssueDisplayText({ name, title, externalUrl });

  // The tracker owns `externalUrl` and some sync paths write it through the
  // raw db client, so it reaches here unvalidated. Only an http(s) value is
  // ever used as an href; anything else renders as text. An issue with an
  // externalId but no URL has nothing to link to.
  const safeHref = safeExternalUrl(externalUrl);

  // Use Popover for external issues, Tooltip for internal
  // Show Jira popover if we have integration info, even if externalUrl is missing (we can still fetch details)
  const isExternalIssue =
    integrationProvider?.toUpperCase() === "JIRA" && integrationId;

  const badgeContent = (
    <Badge
      key={id}
      className={`inline-flex max-w-full transition-colors hover:border-primary hover:bg-accent hover:text-accent-foreground ${size === "large" ? "text-base" : ""}`}
    >
      <div className="flex w-full min-w-0 items-center gap-1">
        <IssueTypeIcon
          issueTypeName={issueTypeName}
          iconUrl={issueTypeIconUrl}
          provider={integrationProvider}
          className={iconClassName}
        />
        <div className="min-w-0 flex-1 overflow-hidden">
          {/* Text only — every branch that has a destination wraps this badge
              in its own anchor, and nesting one here would be invalid HTML. */}
          <span className="block truncate" title={displayText}>
            {displayText}
          </span>
        </div>
      </div>
    </Badge>
  );

  if (isExternalIssue) {
    return (
      <div
        className="group flex max-w-full items-center"
        onMouseEnter={() => {
          triggerSyncIfNeeded();

          if (hoverTimeoutRef.current) {
            clearTimeout(hoverTimeoutRef.current);
          }
          hoverTimeoutRef.current = setTimeout(() => {
            updateIsOpen(true);
          }, 200);
        }}
        onMouseLeave={() => {
          if (hoverTimeoutRef.current) {
            clearTimeout(hoverTimeoutRef.current);
          }
          hoverTimeoutRef.current = setTimeout(() => {
            updateIsOpen(false);
          }, 100);
        }}
      >
        <Popover open={isOpen} onOpenChange={updateIsOpen} modal={false}>
          {safeHref ? (
            <PopoverAnchor asChild>
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex max-w-full items-center no-underline"
              >
                {badgeContent}
              </a>
            </PopoverAnchor>
          ) : (
            <PopoverTrigger asChild>{badgeContent}</PopoverTrigger>
          )}
          <PopoverContent
            className={ISSUE_POPOVER_CLASS}
            align="start"
            onOpenAutoFocus={(e) => e.preventDefault()}
            onMouseEnter={() => {
              if (hoverTimeoutRef.current) {
                clearTimeout(hoverTimeoutRef.current);
              }
            }}
            onMouseLeave={() => {
              if (hoverTimeoutRef.current) {
                clearTimeout(hoverTimeoutRef.current);
              }
              hoverTimeoutRef.current = setTimeout(() => {
                updateIsOpen(false);
              }, 100);
            }}
          >
            {isLoading && (
              <div className="flex items-center justify-center p-6">
                <Loader2 className="h-6 w-6 animate-spin" />
              </div>
            )}
            {error && (
              <div className="p-4 text-sm text-destructive">
                {t("common.ui.issues.errorLoadingDetails")}
                {error}
              </div>
            )}
            {details && !isLoading && !error && (
              <div className="space-y-3 p-4">
                {/* Header */}
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-1">
                    <IssueTypeIcon
                      issueTypeName={details.issueType?.name}
                      iconUrl={details.issueType?.iconUrl}
                      provider={integrationProvider}
                      className="h-4 w-4"
                    />
                    {safeHref ? (
                      <Link
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold hover:text-primary hover:underline"
                      >
                        {details.key}
                      </Link>
                    ) : (
                      <span className="font-semibold">{details.key}</span>
                    )}
                  </div>
                  <IssueStatusDisplay
                    status={details.status.name}
                    className="text-xs"
                  />
                </div>

                {/* Summary */}
                <h4 className="font-medium">{details.summary}</h4>

                {/* Description */}
                <IssueDescription
                  preview
                  description={details.description}
                  provider={integrationProvider}
                  className="line-clamp-3 text-sm text-muted-foreground"
                />

                {/* Priority and Assignee */}
                <div className="flex items-center justify-between gap-4 text-sm">
                  {details.priority && (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground">
                        {t("common.fields.priority")}:
                      </span>
                      <Badge
                        data-status-surface
                        variant="outline"
                        className="gap-1 text-xs"
                        style={getPriorityStyle(details.priority.name)}
                      >
                        {details.priority.iconUrl && (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={details.priority.iconUrl}
                            alt={details.priority.name}
                            className="h-3 w-3"
                          />
                        )}
                        {details.priority.name}
                      </Badge>
                    </div>
                  )}
                  {details.assignee && (
                    <div className="flex items-center gap-1">
                      {details.assignee.avatarUrl && (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={details.assignee.avatarUrl}
                          alt={details.assignee.displayName}
                          className="h-5 w-5 rounded-full"
                        />
                      )}
                      <span className="text-muted-foreground">
                        {t("common.ui.issues.assignee")}:
                      </span>
                      <span>{details.assignee.displayName}</span>
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between border-t pt-2 text-xs text-muted-foreground">
                  <span>
                    {t("common.ui.issues.updated")}
                    {details.updated
                      ? new Date(details.updated).toLocaleDateString()
                      : ""}
                  </span>
                  {safeHref && (
                    <Link
                      href={safeHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1 hover:text-primary"
                    >
                      {t("common.ui.issues.openInJira")}
                      <ExternalLink className="h-3 w-3" />
                    </Link>
                  )}
                </div>
              </div>
            )}
          </PopoverContent>
        </Popover>
        {safeHref && (
          <ExternalLink className="-ms-1 me-1 h-4 w-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
        )}
      </div>
    );
  }

  // For external non-Jira issues, use a hover popover matching Jira's layout.
  // Gated on the sanitized href: an issue whose externalUrl is not http(s)
  // has no destination to offer, so it falls through to the plain badge below.
  if (safeHref && integrationProvider) {
    const providerLabel =
      integrationProvider === "GITHUB"
        ? "GitHub"
        : integrationProvider === "GITLAB"
          ? "GitLab"
          : integrationProvider === "GITEA"
            ? "Gitea"
            : integrationProvider === "AZURE_DEVOPS"
              ? "Azure DevOps"
              : integrationProvider === "REDMINE"
                ? "Redmine"
                : integrationProvider === "MANTISBT"
                  ? "MantisBT"
                  : integrationProvider === "CLICKUP"
                    ? "ClickUp"
                    : integrationProvider === "OPENPROJECT"
                      ? "OpenProject"
                      : integrationProvider === "SIMPLE_URL"
                        ? "External"
                        : integrationProvider;

    return (
      <div
        className="group flex max-w-full items-center"
        onMouseEnter={() => {
          triggerSyncIfNeeded();
          if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
          hoverTimeoutRef.current = setTimeout(() => updateIsOpen(true), 200);
        }}
        onMouseLeave={() => {
          if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
          hoverTimeoutRef.current = setTimeout(() => updateIsOpen(false), 100);
        }}
      >
        <Popover open={isOpen} onOpenChange={updateIsOpen} modal={false}>
          <PopoverAnchor asChild>
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-full items-center no-underline"
            >
              {badgeContent}
            </a>
          </PopoverAnchor>
          <PopoverContent
            className={ISSUE_POPOVER_CLASS}
            align="start"
            onOpenAutoFocus={(e) => e.preventDefault()}
            onMouseEnter={() => {
              if (hoverTimeoutRef.current)
                clearTimeout(hoverTimeoutRef.current);
            }}
            onMouseLeave={() => {
              if (hoverTimeoutRef.current)
                clearTimeout(hoverTimeoutRef.current);
              hoverTimeoutRef.current = setTimeout(
                () => updateIsOpen(false),
                100
              );
            }}
          >
            <div className="space-y-3 p-4">
              {/* Header */}
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-1">
                  <IssueTypeIcon
                    issueTypeName={issueTypeName}
                    iconUrl={issueTypeIconUrl}
                    provider={integrationProvider}
                    className="h-4 w-4 shrink-0"
                  />
                  <Link
                    href={safeHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold hover:text-primary hover:underline"
                  >
                    {name}
                  </Link>
                </div>
                {status && (
                  <IssueStatusDisplay status={status} className="text-xs" />
                )}
              </div>

              {/* Title */}
              {title && title !== name && (
                <h4 className="font-medium">{title}</h4>
              )}

              {/* Description */}
              <IssueDescription
                preview
                description={effectiveDescription}
                provider={integrationProvider}
                className="line-clamp-3 text-sm text-muted-foreground"
              />

              {/* Priority — only for providers that actually support it */}
              {priority &&
                ["JIRA", "AZURE_DEVOPS"].includes(integrationProvider!) && (
                  <div className="flex items-center gap-2 text-sm">
                    <span className="text-xs text-muted-foreground">
                      {t("common.fields.priority")}:
                    </span>
                    <Badge
                      data-status-surface
                      variant="outline"
                      className="text-xs"
                      style={getPriorityStyle(priority)}
                    >
                      {priority}
                    </Badge>
                  </div>
                )}

              {/* What only the tracker knows, once it has answered */}
              {details && details.assignees.length > 0 && (
                <div className="flex items-center gap-1 text-sm">
                  {details.assignees[0].avatarUrl && (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={details.assignees[0].avatarUrl}
                      alt={details.assignees[0].displayName}
                      className="h-5 w-5 rounded-full"
                    />
                  )}
                  <span className="text-muted-foreground">
                    {t("common.ui.issues.assignee")}:
                  </span>
                  <span>
                    {details.assignees
                      .map((assignee) => assignee.displayName)
                      .join(", ")}
                  </span>
                </div>
              )}
              {labels.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 text-sm">
                  <span className="text-xs text-muted-foreground">
                    {t(
                      "projects.settings.integrations.integration.requirementsConfig.labelsLabel"
                    )}
                    :
                  </span>
                  {labels.map((label) => (
                    <Badge
                      key={label}
                      variant="outline"
                      className="text-xs"
                      style={trackerLabelStyle(labelColors[label], darkTheme)}
                    >
                      {label}
                    </Badge>
                  ))}
                </div>
              )}
              {details?.milestone && (
                <div className="flex items-center gap-1 text-sm">
                  <Milestone className="h-4 w-4 text-muted-foreground" />
                  <span className="text-xs text-muted-foreground">
                    {t("common.fields.milestone")}:
                  </span>
                  <span>{details.milestone.name}</span>
                </div>
              )}

              {/* Footer */}
              <div className="flex items-center justify-between border-t pt-2 text-xs text-muted-foreground">
                {lastSyncedAt ? (
                  <span>
                    {t("common.ui.issues.updated")}
                    {new Date(lastSyncedAt).toLocaleDateString()}
                  </span>
                ) : (
                  <span />
                )}
                <Link
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1 hover:text-primary"
                >
                  {t("common.ui.issues.openInExternalSystem", {
                    provider: providerLabel,
                  })}
                  <ExternalLink className="h-3 w-3" />
                </Link>
              </div>
            </div>
          </PopoverContent>
        </Popover>
        <ExternalLink className="-ms-1 me-1 h-4 w-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
      </div>
    );
  }

  // For internal issues, use a simple tooltip. An issue that carries a URL but
  // no integration still gets an anchor here — nothing above wrapped it.
  return (
    <TooltipProvider delayDuration={0}>
      <Tooltip>
        <div className="group flex max-w-full items-center">
          <TooltipTrigger asChild className="cursor-default">
            {safeHref ? (
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex max-w-full items-center no-underline"
              >
                {badgeContent}
              </a>
            ) : (
              badgeContent
            )}
          </TooltipTrigger>
        </div>
        <TooltipContent className="max-w-sm border bg-popover text-popover-foreground">
          <div className="space-y-1">
            <div className="font-semibold">{name}</div>
            {title && title !== name && (
              <div className="text-sm opacity-90">{title}</div>
            )}
            {status && (
              <div className="text-xs opacity-75">
                {t("common.ui.issues.status")}
                {formatIssueStatus(status)}
              </div>
            )}
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
};
