"use client";

import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ExternalLink, RefreshCw, Unlink } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "~/lib/navigation";
import {
  siGithub,
  siGitlab,
  siJira,
  siOpenproject,
  siRedmine,
} from "simple-icons";
import { toast } from "sonner";
import { GiteaPlatformIcon } from "@/components/shared/gitea-family-icon";
import { MantisBTIcon } from "@/components/shared/mantisbt-icon";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { providerDisplayName } from "~/lib/integrations/providerDisplayName";
import { safeExternalUrl } from "~/utils/externalUrl";
import { apiFetch } from "~/lib/basePath";

export interface MilestoneSourceBadgeMilestone {
  id: number;
  integrationId: number | null;
  externalKind: string | null;
  externalState: string | null;
  externalUrl: string | null;
  detachedAt?: Date | string | null;
  mergedToExternalId?: string | null;
}

/**
 * A project's active `IntegrationProject` mapping — the external Jira project
 * ("space") this integration is linked to, carrying both its full name and
 * short key. Fetched ONCE per list/detail by the parent (keyed by the
 * milestones' integration ids) rather than per badge, since the milestones
 * list would otherwise fire one lookup per row.
 */
export interface MilestoneIntegrationProject {
  externalProjectKey: string;
  externalProjectName: string;
  projectIntegration?: {
    integrationId: number | null;
    integration?: { provider?: string | null } | null;
  } | null;
}

/**
 * The tracker a synced milestone came from, read off the mapping for its
 * integration. Callers that fetch mappings without the provider, and
 * milestones whose integration has no mapping, read as Jira — the only
 * provider before GitHub milestones were added.
 */
export function resolveMilestoneProvider(
  milestone:
    Pick<MilestoneSourceBadgeMilestone, "integrationId"> | null | undefined,
  integrationProjects?: MilestoneIntegrationProject[] | null
): string {
  if (milestone?.integrationId == null) return "JIRA";
  const mapping = integrationProjects?.find(
    (ip) => ip.projectIntegration?.integrationId === milestone.integrationId
  );
  return mapping?.projectIntegration?.integration?.provider ?? "JIRA";
}

interface MilestoneSourceBadgeProps {
  milestone: MilestoneSourceBadgeMilestone;
  projectId?: number;
  /**
   * Active IntegrationProject mappings for the surrounding milestones'
   * integration(s). Used to render the Jira project ("space") segment. When
   * absent (or when the project can't be resolved unambiguously) the badge
   * renders exactly as before, with no project segment.
   */
  integrationProjects?: MilestoneIntegrationProject[] | null;
  className?: string;
  /**
   * Whether project admins get the dropdown carrying "Unlink from
   * {provider}". Surfaces that only group BY milestone rather than manage
   * milestones (the test-runs list) pass false: there the badge is a plain
   * open-in-tracker link for every role, and unlinking stays on the
   * milestones pages that own that lifecycle.
   */
  showUnlinkAction?: boolean;
  /**
   * Whether the badge carries its own click behaviour (open in tracker, the
   * unlink menu, merged-target navigation). Pass false where the badge is
   * decoration inside something else that owns the click — a combobox option
   * or the picker trigger, where a click must select the milestone, and
   * nesting a menu inside the trigger button would be invalid markup. The
   * segment collapse, tooltip, and accessible label are unaffected.
   */
  interactive?: boolean;
}

/**
 * Jira embeds the project key in a version's URL
 * (`.../projects/{KEY}/versions/{id}`) but NOT in a sprint's
 * (`.../RapidBoard.jspa?rapidView=...&sprint=...`), so this resolves a key
 * only for RELEASE-kind milestones; sprints fall through to the
 * single-mapping case in {@link resolveMilestoneProjectSpace}.
 */
function projectKeyFromUrl(url: string | null): string | null {
  if (!url) return null;
  const match = url.match(/\/projects\/([^/?#]+)\/versions\//i);
  return match ? decodeURIComponent(match[1]) : null;
}

/**
 * Picks the Jira project ("space") a synced milestone belongs to from the
 * project's active IntegrationProject mappings, returning its full `name` and
 * `short` key. A single TPI project can map to MULTIPLE external projects on
 * one integration (e.g. sprints on a shared board) and the milestone row does
 * not persist which one it came from, so we: (1) trust the key embedded in a
 * version URL when present; else (2) use the sole mapping when unambiguous;
 * else (3) return null rather than display a possibly-wrong project.
 */
export function resolveMilestoneProjectSpace(
  milestone: MilestoneSourceBadgeMilestone,
  integrationProjects?: MilestoneIntegrationProject[] | null
): { name: string; short: string } | null {
  if (!integrationProjects || milestone.integrationId == null) return null;
  const mappings = integrationProjects.filter(
    (ip) => ip.projectIntegration?.integrationId === milestone.integrationId
  );
  if (mappings.length === 0) return null;

  const urlKey = projectKeyFromUrl(milestone.externalUrl);
  const chosen =
    (urlKey &&
      mappings.find(
        (m) => m.externalProjectKey.toUpperCase() === urlKey.toUpperCase()
      )) ||
    (mappings.length === 1 ? mappings[0] : null);
  if (!chosen) return null;

  const name = chosen.externalProjectName?.trim() || chosen.externalProjectKey;
  const short = chosen.externalProjectKey?.trim() || name;
  return { name, short };
}

const AZURE_DEVOPS_PATH =
  "M17,4v9.74l-4,3.28-6.2-2.26V17L3.29,12.41l10.23.8V4.44Zm-3.41.49L7.85,1V3.29L2.58,4.84,1,6.87v4.61l2.26,1V6.57Z";

const SIMPLE_ICON_GLYPHS: Record<string, { path: string; color: string }> = {
  GITHUB: { path: siGithub.path, color: "text-foreground" },
  GITLAB: { path: siGitlab.path, color: "text-[#FC6D26]" },
  REDMINE: { path: siRedmine.path, color: "text-[#B32024]" },
  OPENPROJECT: { path: siOpenproject.path, color: "text-[#0770B8]" },
};

/** The tracker's mark; a provider without one of its own shows Jira's. */
export function TrackerGlyph({
  provider,
  className = "h-3 w-3",
}: {
  provider: string;
  className?: string;
}) {
  const glyph = SIMPLE_ICON_GLYPHS[provider];
  if (glyph) {
    return (
      <svg
        viewBox="0 0 24 24"
        className={`${className} ${glyph.color}`}
        fill="currentColor"
        aria-hidden="true"
      >
        <path d={glyph.path} />
      </svg>
    );
  }
  if (provider === "GITEA") {
    return <GiteaPlatformIcon className={className} />;
  }
  if (provider === "MANTISBT") {
    return <MantisBTIcon className={`${className} text-[#59A635]`} />;
  }
  if (provider === "AZURE_DEVOPS") {
    return (
      <svg
        viewBox="0 0 18 18"
        className={`${className} text-[#0078D7]`}
        fill="currentColor"
        aria-hidden="true"
      >
        <path d={AZURE_DEVOPS_PATH} />
      </svg>
    );
  }
  return <JiraGlyph className={className} />;
}

/** Jira's mark, also drawn for a provider that has none of its own. */
function JiraGlyph({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`${className} text-[#2684FF]`}
      fill="currentColor"
      aria-hidden="true"
    >
      <path d={siJira.path} />
    </svg>
  );
}

/**
 * "source removed in {provider}" / "merged into {target}" — the permanent,
 * non-dismissible badge shown once a synced milestone's upstream artifact
 * was deleted or merged away (D-06/D-08). Keyed on `externalState`, NOT on
 * `detachedAt` alone — a manual unlink also sets `detachedAt` but must
 * render NO badge at all (D-11), so this component is never reached for
 * that case (see the branch in `MilestoneSourceBadge` below).
 */
function RemovedOrMergedBadge({
  milestone,
  className,
  interactive = true,
  providerKey,
}: MilestoneSourceBadgeProps & { providerKey: string }) {
  const t = useTranslations("milestones");
  const router = useRouter();
  const provider = providerDisplayName(providerKey);
  const isMerged = milestone.externalState === "merged";

  // Only look up the merge target when we actually need it — this query is
  // scoped to the rare "merged" case so it never fires for the common
  // synced/deleted/manual_unlink paths across a list of milestone cards.
  // `projectId` is selected so the click below can navigate ABSOLUTELY —
  // a relative `../${id}` resolves against whichever page the badge happens
  // to render on (list vs detail) and lands on the wrong route for both.
  const { data: target } = useClientQueries(schema).milestones.useFindFirst(
    {
      where: {
        externalId: milestone.mergedToExternalId ?? undefined,
        integrationId: milestone.integrationId ?? undefined,
      },
      select: { id: true, name: true, projectId: true },
    },
    { enabled: Boolean(isMerged && milestone.mergedToExternalId) }
  );

  const label =
    isMerged && milestone.mergedToExternalId
      ? t("sync.mergedInto", {
          target: target?.name ?? milestone.mergedToExternalId,
        })
      : t("sync.sourceRemoved", { provider });

  const isLinkable = interactive && isMerged && target;

  return (
    <Badge
      data-testid="milestone-source-badge"
      variant="outline"
      role={isLinkable ? "link" : undefined}
      title={label}
      aria-label={label}
      className={`max-w-full cursor-default gap-1 text-xs whitespace-nowrap text-muted-foreground ${
        isLinkable ? "cursor-pointer hover:bg-secondary/40" : ""
      } ${className ?? ""}`}
      onClick={
        isLinkable
          ? (e) => {
              e.stopPropagation();
              // Absolute path via the i18n router (~/lib/navigation) — the
              // badge renders on both the milestones LIST and the milestone
              // DETAIL page, so any relative navigation is wrong on at
              // least one of them.
              router.push(
                `/projects/milestones/${target.projectId}/${target.id}`
              );
            }
          : undefined
      }
    >
      <span className="flex shrink-0 items-center">
        <TrackerGlyph provider={providerKey} />
      </span>
      <span>{label}</span>
    </Badge>
  );
}

/**
 * Gives a rendered badge its project-admin dropdown ("Open in {provider}" /
 * "Sync now" / "Unlink from {provider}") and the unlink confirmation. Split
 * out of
 * {@link MilestoneSourceBadge} so the permissions fetch and unlink machinery
 * only mount where the menu can actually appear — a picker rendering a badge
 * per option pays for none of it. Non-admins get the badge back untouched.
 */
function SourceBadgeWithUnlinkMenu({
  milestone,
  projectId,
  canOpenInTracker,
  onOpenInTracker,
  renderBadge,
  providerKey,
}: {
  milestone: MilestoneSourceBadgeMilestone;
  projectId?: number;
  canOpenInTracker: boolean;
  onOpenInTracker: () => void;
  /** Renders the badge itself; `asMenuTrigger` is true for the copy handed to
   *  the dropdown trigger, which must not carry its own click handler. */
  renderBadge: (asMenuTrigger: boolean) => ReactElement;
  providerKey: string;
}) {
  const t = useTranslations("milestones");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isUnlinking, setIsUnlinking] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const { isProjectAdmin } = useProjectPermissions(projectId ?? 0);

  const provider = providerDisplayName(providerKey);

  // The page's live stream also reports these changes, but only to a page
  // that was already connected when they happened.
  const refreshMilestoneData = () => {
    void queryClient.invalidateQueries({
      predicate: (query) => {
        const key = JSON.stringify(query.queryKey);
        return key.includes("Milestones") || key.includes("MilestoneIssue");
      },
    });
    router.refresh();
  };

  // "Sync now": the server reads the milestone's fields and its issues from
  // the tracker at once, whatever was read a moment ago. This route does so
  // for the one milestone it is given, working out the integration itself.
  const handleSync = async () => {
    setIsSyncing(true);
    try {
      const res = await apiFetch(
        `/api/milestones/${milestone.id}/members/overflow`,
        { method: "POST" }
      );
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(
          typeof body?.error === "string" && body.error
            ? body.error
            : `Sync failed with status ${res.status}`
        );
      }
      toast.success(t("sync.syncSuccess", { provider }));
      refreshMilestoneData();
    } catch (err) {
      console.error("Failed to sync milestone:", err);
      toast.error(t("sync.syncError"), {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleUnlink = async () => {
    setIsUnlinking(true);
    try {
      const res = await apiFetch(`/api/milestones/${milestone.id}/unlink`, {
        method: "POST",
      });
      if (!res.ok) {
        throw new Error(`Unlink failed with status ${res.status}`);
      }
      toast.success(t("sync.unlinkSuccess"));
      setConfirmOpen(false);
      refreshMilestoneData();
    } catch (err) {
      console.error("Failed to unlink milestone:", err);
      toast.error(t("sync.unlinkError"));
    } finally {
      setIsUnlinking(false);
    }
  };

  // Client-side mirror of the unlink route's authorization — a 403 is the
  // backstop. Non-admins get the plain open-in-tracker badge rather than a
  // single-item menu.
  if (!isProjectAdmin) return renderBadge(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{renderBadge(true)}</DropdownMenuTrigger>
        <DropdownMenuContent align="start" onClick={(e) => e.stopPropagation()}>
          <DropdownMenuItem
            disabled={!canOpenInTracker}
            className="gap-1"
            onClick={onOpenInTracker}
            data-testid="milestone-source-menu-open"
          >
            <ExternalLink className="h-4 w-4" />
            {tCommon("ui.issues.openInExternalSystem", { provider })}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={isSyncing}
            className="gap-1"
            onClick={() => void handleSync()}
            data-testid="milestone-source-menu-sync"
          >
            <RefreshCw className="h-4 w-4" />
            {t("sync.syncNow")}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="gap-1 text-destructive focus:text-destructive-text"
            onClick={() => setConfirmOpen(true)}
            data-testid="milestone-source-menu-unlink"
          >
            <Unlink className="h-4 w-4" />
            {t("sync.unlinkMenuItem", { provider })}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("sync.unlinkConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("sync.unlinkConfirmDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="milestone-source-unlink-cancel">
              {tCommon("cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={isUnlinking}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => void handleUnlink()}
              data-testid="milestone-source-unlink-confirm"
            >
              {tCommon("configurationGroup.unlink")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * The "Jira · Sprint · active" source badge shown on synced milestones
 * (LOCK-05). When a safe external URL is stored, the badge itself is the
 * open-in-tracker link and the external-link icon fades in on hover.
 *
 * Renders NOTHING for:
 * - local milestones (never synced)
 * - milestones manually unlinked (`externalState === "manual_unlink"`,
 *   D-11 — the user chose to detach, so no residual badge)
 *
 * Renders the permanent removed/merged badge (D-06/D-08) for milestones
 * whose upstream artifact was deleted or merged away
 * (`externalState === "deleted" | "merged"`).
 *
 * Otherwise (actively synced: `integrationId` set, `detachedAt` null)
 * renders the normal badge with a dropdown menu (D-09): "Open in
 * {provider}" and "Unlink from {provider}". The unlink item is
 * project-admin only client-side (mirrors the server authorization on the
 * unlink route — a 403 is the backstop). Non-admins see a plain
 * open-in-tracker badge instead of a single-item menu.
 *
 * When linked to an external project ("space"), a trailing project segment
 * is appended after state. It renders the project's FULL name when there's
 * room, swaps to the SHORT key as space tightens, then drops entirely —
 * i.e. it is the first segment to collapse.
 *
 * When the badge is squeezed by its flex row it collapses segment by
 * segment — project (full → short → gone) first, then state, then kind,
 * then the provider name — down to the bare Jira glyph as its minimum
 * width. An invisible full-width copy keeps the wrapper requesting the
 * expanded width, so the badge grows back as soon as space returns; the
 * full label stays available via aria-label.
 *
 * With `interactive={false}` all of the above holds except the click
 * behaviour: no menu, no tracker link, no hover link icon — for surfaces
 * that own the click themselves, such as combobox options.
 */
export function MilestoneSourceBadge({
  milestone,
  projectId,
  integrationProjects,
  className,
  showUnlinkAction = true,
  interactive = true,
}: MilestoneSourceBadgeProps) {
  const t = useTranslations("milestones");
  const tCommon = useTranslations("common");
  const wrapRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const projectSpace = resolveMilestoneProjectSpace(
    milestone,
    integrationProjects
  );
  const providerKey = resolveMilestoneProvider(milestone, integrationProjects);
  // Primitive copies for the layout effect's dependency array — the resolver
  // returns a fresh object each render, so depending on the object identity
  // would re-run (and re-measure) on every render.
  const projectName = projectSpace?.name ?? null;
  const projectShort = projectSpace?.short ?? null;
  // Highest visible segment index: 0 = icon only, 1 = +provider, 2 = +kind,
  // 3 = +state, 4 = +project (short key), 5 = project (full name). Levels
  // 4/5 only apply when a project space is resolved. Starts fully expanded
  // and the layout effect collapses to fit before paint.
  const [level, setLevel] = useState(projectSpace ? 5 : 3);
  const canUnlink = interactive && showUnlinkAction;

  // RESEARCH.md Pitfall 3: a converted (detached) milestone keeps
  // integrationId set, so the render guard must also admit detachedAt-set
  // rows instead of bailing out purely on integrationId == null.
  const isLocal =
    milestone.integrationId == null && milestone.detachedAt == null;

  const provider = providerDisplayName(providerKey);
  const kind =
    milestone.externalKind === "RELEASE"
      ? t("import.kindRelease")
      : t("import.kindSprint");
  const state = milestone.externalState ?? "";
  // Append the project's full name (locale-neutral `·` separator, matching
  // the sourceBadge template) so the accessible label stays complete
  // regardless of how far the visible badge has collapsed.
  const badgeLabel =
    t("sync.sourceBadge", { provider, kind, state }) +
    (projectSpace ? ` · ${projectSpace.name}` : "");

  // Non-interactive badges never open the tracker, so they also drop the
  // hover link icon — otherwise they'd advertise an affordance they don't
  // have. Resolved once and used by BOTH copies so the measured width keeps
  // matching what actually renders.
  const trackerUrl = interactive
    ? safeExternalUrl(milestone.externalUrl)
    : null;

  const openInTracker = () => {
    if (!trackerUrl) return;
    window.open(trackerUrl, "_blank", "noopener,noreferrer");
  };

  useLayoutEffect(() => {
    if (isLocal) return;
    const wrap = wrapRef.current;
    const measure = measureRef.current;
    if (!wrap || !measure || typeof ResizeObserver === "undefined") return;

    const compute = () => {
      const width = (name: string) =>
        measure
          .querySelector<HTMLElement>(`[data-seg="${name}"]`)
          ?.getBoundingClientRect().width ?? 0;
      const full = measure.getBoundingClientRect().width;
      if (full === 0) return; // hidden or non-visual env

      const iconW = width("icon");
      const providerW = width("provider");
      const kindW = width("kind");
      const stateW = width("state");
      const shortW = width("project-short");
      const fullW = width("project-full");

      // Everything the visible badge spends that isn't a measured segment:
      // padding, inter-segment gaps, and the hover link-icon slot. The hidden
      // copy carries BOTH project variants, so this over-counts by ~one gap —
      // which only makes the collapse marginally eager, never an overflow.
      const chrome =
        full - (iconW + providerW + kindW + stateW + shortW + fullW);
      const available = wrap.getBoundingClientRect().width;

      // Incremental width unlocked at each level; index i => level i+1.
      // 1:+provider 2:+kind 3:+state 4:+project(short key)
      // 5:project(full name) — the last step is the short→full delta.
      const steps = [providerW, kindW, stateW];
      if (projectName) {
        steps.push(shortW);
        steps.push(fullW - shortW);
      }
      let cum = chrome + iconW;
      let next = 0;
      for (let i = 0; i < steps.length; i++) {
        cum += steps[i];
        if (cum <= available + 0.5) next = i + 1;
        else break;
      }
      setLevel(next);
    };

    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [isLocal, provider, kind, state, trackerUrl, projectName, projectShort]);

  if (isLocal) return null;

  // D-11: a manually-unlinked milestone is plain local — no badge, even
  // though detachedAt is set (same marker upstream removal uses). The
  // THREE-WAY externalState from convertMilestoneToLocal (Plan 03) is what
  // makes this distinguishable from "deleted"/"merged" below.
  if (milestone.externalState === "manual_unlink") return null;

  // D-06/D-08: upstream-initiated removal keeps a permanent, non-dismissible
  // badge — never a dropdown menu. This branch is keyed on externalState,
  // not detachedAt alone, since manual_unlink also sets detachedAt.
  if (
    milestone.detachedAt &&
    (milestone.externalState === "deleted" ||
      milestone.externalState === "merged")
  ) {
    return (
      <RemovedOrMergedBadge
        milestone={milestone}
        className={className}
        interactive={interactive}
        providerKey={providerKey}
      />
    );
  }

  const badgeSegments = (
    <>
      <span className="flex shrink-0 items-center">
        <TrackerGlyph provider={providerKey} />
      </span>
      {level >= 1 && <span>{provider}</span>}
      {level >= 2 && <span>{`· ${kind}`}</span>}
      {level >= 3 && state && <span>{`· ${state}`}</span>}
      {projectSpace && level >= 4 && (
        <span data-testid="milestone-source-project">
          {`· ${level >= 5 ? projectSpace.name : projectSpace.short}`}
        </span>
      )}
      {trackerUrl && (
        <ExternalLink
          data-testid="milestone-open-in-tracker"
          className="h-3 w-3 opacity-0 transition-opacity group-hover:opacity-100"
        />
      )}
    </>
  );

  const renderBadge = (asMenuTrigger: boolean) => (
    <Badge
      data-testid="milestone-source-badge"
      variant="outline"
      role={trackerUrl ? "link" : undefined}
      title={
        trackerUrl
          ? tCommon("ui.issues.openInExternalSystem", { provider })
          : badgeLabel
      }
      aria-label={badgeLabel}
      className={`group max-w-full gap-1 text-xs whitespace-nowrap ${
        asMenuTrigger || trackerUrl
          ? "cursor-pointer hover:bg-secondary/80"
          : "cursor-default"
      }`}
      onClick={!asMenuTrigger && trackerUrl ? openInTracker : undefined}
    >
      {badgeSegments}
    </Badge>
  );

  return (
    <span
      ref={wrapRef}
      // shrink-[999]: the measuring copy below makes this wrapper request
      // the full expanded-badge width, so it competes with the milestone
      // name for row space. The overwhelming shrink weight makes the badge
      // absorb the entire deficit (collapsing segments down to its min-w-8
      // icon floor) before the name loses a single character to truncation.
      className={`flex min-w-8 shrink-[999] flex-col items-start overflow-hidden ${className ?? ""}`}
    >
      {/* Invisible full copy: keeps the wrapper requesting the expanded
          width and provides per-segment measurements for the collapse. */}
      <span
        ref={measureRef}
        aria-hidden="true"
        className="invisible h-0 overflow-hidden"
      >
        <Badge variant="outline" className="gap-1 text-xs whitespace-nowrap">
          <span data-seg="icon" className="flex items-center">
            <TrackerGlyph provider={providerKey} />
          </span>
          <span data-seg="provider">{provider}</span>
          <span data-seg="kind">{`· ${kind}`}</span>
          {state && <span data-seg="state">{`· ${state}`}</span>}
          {projectSpace && (
            <span data-seg="project-short">{`· ${projectSpace.short}`}</span>
          )}
          {projectSpace && (
            <span data-seg="project-full">{`· ${projectSpace.name}`}</span>
          )}
          {trackerUrl && <ExternalLink className="h-3 w-3" />}
        </Badge>
      </span>
      {canUnlink ? (
        <SourceBadgeWithUnlinkMenu
          milestone={milestone}
          projectId={projectId}
          canOpenInTracker={Boolean(trackerUrl)}
          onOpenInTracker={openInTracker}
          renderBadge={renderBadge}
          providerKey={providerKey}
        />
      ) : (
        renderBadge(false)
      )}
    </span>
  );
}
