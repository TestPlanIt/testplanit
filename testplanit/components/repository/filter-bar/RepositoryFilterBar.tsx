"use client";

import { Button } from "@/components/ui/button";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { Check, Plus } from "lucide-react";
import { useSession } from "next-auth/react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  dynamicFieldDimensionKey,
  getOperatorArity,
  STATUS_UNTESTED_SENTINEL,
  type FilterDimension,
  type FilterDimensionRegistry,
} from "~/lib/repository/filterDimensions";
import {
  isFilterPredicateLimitReached,
  MAX_FILTER_PREDICATES,
  MAX_VALUES_PER_PREDICATE,
  type FilterCapTruncation,
  type FilterPredicate,
} from "~/lib/schemas/repositoryFilterPredicates";
import type { SavedRepositoryViewCriteria } from "~/lib/schemas/savedRepositoryView";
import { AddFilterButton } from "./AddFilterButton";
import {
  buildFilterChipText,
  chipKey,
  defaultPredicateFor,
  isCommittable,
} from "./chipHelpers";
import { schema } from "~/zenstack/schema";
import { getDimensionIcon, getDimensionLabel } from "./dimensionPresentation";
import { FilterChip } from "./FilterChip";
import { SavedViewsMenu } from "./SavedViewsMenu";
import {
  getDimensionValueOptions,
  type FilterBarViewOptions,
  type FilterValueOption,
} from "./valueOptions";

/**
 * Everything the saved-views control needs that the FilterBar does not already
 * hold: the owning project, the grouping axis and search text a view captures
 * alongside the predicates, and the apply callback. Omit the prop entirely to
 * render the bar without saved views.
 */
export interface RepositorySavedViewsBinding {
  projectId: number;
  /** Current grouping axis (`?view=`); null means the surface's default. */
  axis: string | null;
  /**
   * Applies a saved view. The host routes this through the same predicate
   * setter the chips use, so the URL updates and the view stays shareable.
   */
  onApply: (criteria: SavedRepositoryViewCriteria) => void;
}

export interface RepositoryFilterBarProps {
  predicates: FilterPredicate[];
  /** Upsert keyed by (dimension, operator) — useRepositoryFilters.addPredicate. */
  onAdd: (next: FilterPredicate) => void;
  /** useRepositoryFilters.updatePredicate — may re-key the chip's operator. */
  onUpdate: (
    dimension: string,
    operator: string,
    next: FilterPredicate
  ) => void;
  onRemove: (dimension: string, operator: string) => void;
  onClearAll: () => void;
  /** The active mode's registry (buildFilterDimensions). */
  registry: FilterDimensionRegistry;
  viewOptions?: FilterBarViewOptions;
  isRunMode: boolean;
  /**
   * Run mode: the run holds automated cases, so a Manual quick filter has
   * something to narrow. Given by the host, not read from the option counts:
   * those follow the other active filters, and the toggle would come and go
   * with them.
   */
  runHasAutomatedCases?: boolean;
  /**
   * Reports the applied filters as the texts their chips show, for a host that
   * names them somewhere the chips are not visible (the run's execution
   * panel). Called when the texts change, with an empty list for no filters.
   */
  onFilterTextsChange?: (texts: string[]) => void;
  /**
   * The active search matched more cases than Elasticsearch's result window
   * could return, so filters and counts apply to the top `searchWindow`
   * matches only (spec §9). Rendered as a notice beside the chips.
   */
  searchTruncated?: boolean;
  /** Size of that window, for the notice's number. */
  searchWindow?: number;
  /**
   * True while the chip editors' option counts are stale for the active
   * predicates (the previous predicate set's view-options response is shown
   * while the filter-aware refetch is in flight) — counts render muted with
   * an explanatory tooltip.
   */
  countsMuted?: boolean;
  /**
   * What the hard caps trimmed, on read (an over-cap shared link) or on write
   * (the codec's clamp) — `useRepositoryFilters.truncation`. Surfaced so an
   * over-cap filter set never silently shows fewer filters, or fewer values,
   * than it carried. The two caps render as two distinct notices.
   */
  truncation?: FilterCapTruncation;
  /**
   * Wires the saved-views menu into the bar. Saved views are the curated,
   * named complement to the ad-hoc sharing the `f`/`fz` URL params already
   * provide — same state, different lifetime.
   */
  savedViews?: RepositorySavedViewsBinding;
}

interface ChipEntry {
  predicate: FilterPredicate;
  dimension: FilterDimension;
}

/**
 * A one-click filter offered beside Add-filter. Off, it carries the same plus
 * as Add-filter so it reads as something to add, not as a filter in effect;
 * on, it is filled and checked.
 */
function QuickFilterToggle({
  active,
  label,
  onClick,
  testId,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
  testId: string;
}) {
  const Icon = active ? Check : Plus;
  return (
    <Button
      variant={active ? "secondary" : "ghost"}
      size="sm"
      className="h-6 text-xs"
      aria-pressed={active}
      onClick={onClick}
      data-testid={testId}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
    </Button>
  );
}

/**
 * The FilterBar above the case table: live editable chips, an Add-filter
 * picker, the run-mode quick toggles (assigned to me, untested, manual),
 * Clear-all, and the results count. Fully controlled — predicate state lives in
 * useRepositoryFilters, wired in by ProjectRepository.
 */
export function RepositoryFilterBar({
  predicates,
  onAdd,
  onUpdate,
  onRemove,
  onClearAll,
  registry,
  viewOptions,
  isRunMode,
  runHasAutomatedCases = false,
  onFilterTextsChange,
  searchTruncated = false,
  searchWindow = 0,
  countsMuted = false,
  truncation,
  savedViews,
}: RepositoryFilterBarProps) {
  const t = useTranslations();
  const locale = useLocale();
  const { data: session } = useSession();
  const meId = session?.user?.id;

  const [openChipKey, setOpenChipKey] = useState<string | null>(null);
  // Add-filter picks whose seed predicate is not yet committable (e.g.
  // `templates:in` before a template is chosen) live here, off-URL, until the
  // editor produces a valid state.
  const [draft, setDraft] = useState<ChipEntry | null>(null);

  const removeButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  /**
   * The open editor's in-progress value for a typed dimension (number, text,
   * link, steps). Those are never applied per keystroke — closing the editor
   * is what applies them, so one editing session is exactly one URL write.
   * A ref, not state: nothing renders from it, and re-rendering the bar
   * under an open editor is what used to drop the entry being typed.
   */
  const pendingEditRef = useRef<FilterPredicate | null>(null);

  const takePendingEdit = useCallback(() => {
    const pending = pendingEditRef.current;
    pendingEditRef.current = null;
    return pending;
  }, []);

  const chips = useMemo<ChipEntry[]>(
    () =>
      predicates.flatMap((predicate) => {
        const dimension = registry.get(predicate.dimension);
        return dimension ? [{ predicate, dimension }] : [];
      }),
    [predicates, registry]
  );

  // The counts payload gets a fresh identity on every refetch (each chip edit
  // re-keys that query), so derive the labels from a stable signature instead
  // of the object — otherwise the dimension list rebuilds under an open picker
  // and drops the click that is in flight.
  const dynamicFieldSignature = useMemo(
    () =>
      JSON.stringify(
        Object.entries(viewOptions?.dynamicFields ?? {})
          .map(([displayName, field]) => [field.fieldId, displayName] as const)
          .sort((a, b) => a[0] - b[0])
      ),
    [viewOptions?.dynamicFields]
  );
  const dynamicFieldLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const [fieldId, displayName] of JSON.parse(
      dynamicFieldSignature
    ) as Array<[number, string]>) {
      labels[dynamicFieldDimensionKey(fieldId)] = displayName;
    }
    return labels;
  }, [dynamicFieldSignature]);

  // The dynamic-field ids that still exist, so a saved view grouped by a
  // deleted field degrades to the default axis instead of grouping by nothing.
  const knownDynamicAxisFieldIds = useMemo(
    () =>
      new Set(
        (JSON.parse(dynamicFieldSignature) as Array<[number, string]>).map(
          ([fieldId]) => fieldId
        )
      ),
    [dynamicFieldSignature]
  );

  const handlePick = useCallback(
    (dimension: FilterDimension) => {
      const seed = defaultPredicateFor(dimension);
      const existing = predicates.find(
        (predicate) =>
          predicate.dimension === seed.dimension &&
          predicate.operator === seed.operator
      );
      pendingEditRef.current = null;
      if (existing) {
        setDraft(null);
        setOpenChipKey(chipKey(existing));
        return;
      }
      if (isCommittable(seed, dimension)) {
        onAdd(seed);
        setDraft(null);
        setOpenChipKey(chipKey(seed));
      } else {
        setDraft({ predicate: seed, dimension });
        setOpenChipKey(null);
      }
    },
    [predicates, onAdd]
  );

  /**
   * Live commit path for a draft on a list, boolean or date dimension, where
   * a pick is already a complete choice. Typed dimensions do not come through
   * here at all — they are applied by `handleDraftClose`.
   */
  const handleDraftChange = useCallback(
    (next: FilterPredicate) => {
      if (!draft) return;
      if (isCommittable(next, draft.dimension)) {
        onAdd(next);
        setDraft(null);
        setOpenChipKey(chipKey(next));
      } else {
        setDraft({ ...draft, predicate: next });
      }
    },
    [draft, onAdd]
  );

  /**
   * Closing a draft's editor applies whatever typed value it was holding, as
   * a single write. An entry too incomplete to apply is simply dropped, so
   * abandoning a half-typed filter leaves nothing behind.
   */
  const handleDraftClose = useCallback(
    (dimension: FilterDimension) => {
      const pending = takePendingEdit();
      if (pending && isCommittable(pending, dimension)) {
        onAdd(pending);
      }
      setDraft(null);
    },
    [onAdd, takePendingEdit]
  );

  /**
   * Same, for an existing chip: one `onUpdate` that also carries an operator
   * re-key. Routed around `handleChipChange` so closing cannot re-open the
   * editor it just closed.
   */
  const handleChipClose = useCallback(
    (entry: ChipEntry) => {
      const pending = takePendingEdit();
      if (pending && isCommittable(pending, entry.dimension)) {
        onUpdate(entry.predicate.dimension, entry.predicate.operator, pending);
      }
    },
    [onUpdate, takePendingEdit]
  );

  const handleChipChange = useCallback(
    (original: FilterPredicate, next: FilterPredicate) => {
      onUpdate(original.dimension, original.operator, next);
      const arity = getOperatorArity(next.operator);
      if (next.values.length === 0 && (arity?.min ?? 0) > 0) {
        // The hook removes the chip when the last value of a min-1 operator
        // is edited away — drop the stale open-editor key with it.
        setOpenChipKey(null);
      } else if (next.operator !== original.operator) {
        // Operator re-keys remount the chip; keep its editor open.
        setOpenChipKey(chipKey(next));
      }
    },
    [onUpdate]
  );

  const handleChipRemove = useCallback(
    (index: number) => {
      const removed = chips[index];
      if (!removed) return;
      const remaining = chips.filter((_, i) => i !== index);
      const focusTarget = remaining[index] ?? remaining[index - 1];
      onRemove(removed.predicate.dimension, removed.predicate.operator);
      // Focus would die with the removed chip's DOM; move it to the next
      // chip (or the Add-filter button) once React commits the removal.
      requestAnimationFrame(() => {
        if (focusTarget) {
          removeButtonRefs.current.get(chipKey(focusTarget.predicate))?.focus();
        } else {
          addButtonRef.current?.focus();
        }
      });
    },
    [chips, onRemove]
  );

  const handleClearAll = useCallback(() => {
    pendingEditRef.current = null;
    setDraft(null);
    setOpenChipKey(null);
    onClearAll();
  }, [onClearAll]);

  const assignedToDimension = registry.get("assignedTo");
  const assignedToMePredicate = useMemo(
    () =>
      predicates.find(
        (predicate) =>
          predicate.dimension === "assignedTo" && predicate.operator === "in"
      ),
    [predicates]
  );
  const assignedToMeActive =
    !!meId && !!assignedToMePredicate?.values.includes(meId);

  const handleQuickAssignedMe = useCallback(() => {
    if (!meId) return;
    if (!assignedToMePredicate) {
      onAdd({ dimension: "assignedTo", operator: "in", values: [meId] });
      return;
    }
    const values = assignedToMePredicate.values.includes(meId)
      ? assignedToMePredicate.values.filter((value) => value !== meId)
      : [...assignedToMePredicate.values, meId];
    onUpdate("assignedTo", "in", { ...assignedToMePredicate, values });
  }, [meId, assignedToMePredicate, onAdd, onUpdate]);

  const statusDimension = registry.get("status");
  const statusInPredicate = useMemo(
    () =>
      predicates.find(
        (predicate) =>
          predicate.dimension === "status" && predicate.operator === "in"
      ),
    [predicates]
  );
  // The quick filter means "still to be tested": the cases with no result
  // (Pending) and those recorded with the Untested status, which an open run
  // lists as a status of its own. One string keeps the value list stable
  // across counts refetches.
  const untestedStatusIdsKey = (viewOptions?.testRunOptions?.statuses ?? [])
    .filter((status) => status.isUntested)
    .map((status) => status.id)
    .join(",");
  const quickUntestedValues = useMemo<Array<string | number>>(
    () => [
      STATUS_UNTESTED_SENTINEL,
      ...(untestedStatusIdsKey
        ? untestedStatusIdsKey.split(",").map(Number)
        : []),
    ],
    [untestedStatusIdsKey]
  );
  const untestedActive =
    !!statusInPredicate &&
    quickUntestedValues.every((value) =>
      statusInPredicate.values.includes(value)
    );

  const handleQuickUntested = useCallback(() => {
    if (!statusInPredicate) {
      onAdd({
        dimension: "status",
        operator: "in",
        values: quickUntestedValues,
      });
      return;
    }
    const values = untestedActive
      ? statusInPredicate.values.filter(
          (value) => !quickUntestedValues.includes(value)
        )
      : [
          ...statusInPredicate.values,
          ...quickUntestedValues.filter(
            (value) => !statusInPredicate.values.includes(value)
          ),
        ];
    onUpdate("status", "in", { ...statusInPredicate, values });
  }, [statusInPredicate, untestedActive, quickUntestedValues, onAdd, onUpdate]);

  const automatedDimension = registry.get("automated");
  const automatedPredicate = useMemo(
    () =>
      predicates.find(
        (predicate) =>
          predicate.dimension === "automated" && predicate.operator === "is"
      ),
    [predicates]
  );
  const manualActive = automatedPredicate?.values[0] === 0;

  const handleQuickManual = useCallback(() => {
    const manual: FilterPredicate = {
      dimension: "automated",
      operator: "is",
      values: [0],
    };
    if (!automatedPredicate) {
      onAdd(manual);
    } else if (automatedPredicate.values[0] === 0) {
      onRemove("automated", "is");
    } else {
      onUpdate("automated", "is", manual);
    }
  }, [automatedPredicate, onAdd, onUpdate, onRemove]);

  // A user-valued chip names its users from the counts payload, which lists
  // only users who have rows in view. A picked user outside it (the viewer,
  // with nothing assigned to them in this run) would show as a raw id, so those
  // names are looked up; the viewer's comes from the session at once.
  const unnamedUserIds = useMemo(() => {
    const ids = new Set<string>();
    for (const predicate of predicates) {
      const dimension = registry.get(predicate.dimension);
      if (dimension?.valueType !== "userList") continue;
      const named = new Set(
        getDimensionValueOptions(dimension, viewOptions, t).map((option) =>
          String(option.id)
        )
      );
      for (const value of predicate.values) {
        if (!named.has(String(value))) ids.add(String(value));
      }
    }
    return [...ids].sort();
  }, [predicates, registry, viewOptions, t]);
  const { data: lookedUpUsers } = useClientQueries(schema).user.useFindMany(
    { where: { id: { in: unnamedUserIds } }, select: { id: true, name: true } },
    { enabled: unnamedUserIds.length > 0 }
  );
  const viewerName = session?.user?.name;
  const extraUserOptions = useMemo<FilterValueOption[]>(() => {
    const byId = new Map<string, string>();
    if (meId && viewerName) byId.set(meId, viewerName);
    for (const user of lookedUpUsers ?? []) byId.set(user.id, user.name);
    return unnamedUserIds.flatMap((id) => {
      const name = byId.get(id);
      return name ? [{ id, name }] : [];
    });
  }, [unnamedUserIds, lookedUpUsers, meId, viewerName]);

  const chipOptions = (dimension: FilterDimension): FilterValueOption[] => {
    const options = getDimensionValueOptions(dimension, viewOptions, t);
    return dimension.valueType === "userList" && extraUserOptions.length > 0
      ? [...options, ...extraUserOptions]
      : options;
  };

  // One string, so the report below fires when a text changes and not on every
  // render that rebuilds the option lists.
  const chipTextsKey = chips
    .map(({ predicate, dimension }) =>
      buildFilterChipText({
        dimension,
        predicate,
        label: getDimensionLabel(dimension, t, dynamicFieldLabels),
        options: chipOptions(dimension),
        t,
        locale,
      })
    )
    .join("\n");
  const onFilterTextsChangeRef = useRef(onFilterTextsChange);
  useEffect(() => {
    onFilterTextsChangeRef.current = onFilterTextsChange;
  }, [onFilterTextsChange]);
  useEffect(() => {
    onFilterTextsChangeRef.current?.(
      chipTextsKey ? chipTextsKey.split("\n") : []
    );
  }, [chipTextsKey]);
  useEffect(
    () => () => {
      onFilterTextsChangeRef.current?.([]);
    },
    []
  );

  const renderChip = (entry: ChipEntry, index: number | null) => {
    const key = chipKey(entry.predicate);
    const isDraft = index === null;
    return (
      <FilterChip
        // The draft's key omits the operator: there is only ever one draft,
        // and re-keying it on an operator switch would remount the editor
        // (and drop focus) mid-edit, e.g. switching a number chip to
        // `between` before filling in the second value.
        key={isDraft ? `draft-${entry.dimension.key}` : key}
        dimension={entry.dimension}
        predicate={entry.predicate}
        label={getDimensionLabel(entry.dimension, t, dynamicFieldLabels)}
        icon={getDimensionIcon(entry.dimension)}
        options={chipOptions(entry.dimension)}
        open={isDraft ? true : openChipKey === key}
        /* The close handlers read the pending-edit ref, but only when the
           popover actually closes — never during render. Same exemption the
           removal handlers below rely on. */
        /* eslint-disable react-hooks/refs */
        onOpenChange={(open) => {
          if (isDraft) {
            if (!open) handleDraftClose(entry.dimension);
            return;
          }
          if (open) {
            pendingEditRef.current = null;
            setOpenChipKey(key);
          } else {
            handleChipClose(entry);
            if (openChipKey === key) setOpenChipKey(null);
          }
        }}
        /* eslint-enable react-hooks/refs */
        onChange={(next) =>
          isDraft
            ? handleDraftChange(next)
            : handleChipChange(entry.predicate, next)
        }
        onPendingChange={(next) => {
          pendingEditRef.current = next;
        }}
        /* eslint-disable react-hooks/refs */
        onRemove={() => {
          pendingEditRef.current = null;
          if (isDraft) {
            setDraft(null);
          } else {
            handleChipRemove(index);
          }
        }}
        /* eslint-enable react-hooks/refs */
        countsMuted={countsMuted}
        /* eslint-disable react-hooks/refs */
        removeButtonRef={(element) => {
          if (isDraft) return;
          if (element) {
            removeButtonRefs.current.set(key, element);
          } else {
            removeButtonRefs.current.delete(key);
          }
        }}
        /* eslint-enable react-hooks/refs */
      />
    );
  };

  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-1.5"
      data-testid="filter-bar"
    >
      <div
        role="group"
        aria-label={
          predicates.length > 0
            ? t("repository.filterBar.activeCount", {
                count: predicates.length,
              })
            : t("repository.filterBar.noFilters")
        }
        className="flex min-w-0 flex-wrap items-center gap-1.5"
      >
        {chips.map((entry, index) => renderChip(entry, index))}
        {draft && renderChip(draft, null)}
        {isRunMode && assignedToDimension && meId && (
          <QuickFilterToggle
            active={assignedToMeActive}
            label={t("repository.filterBar.assignedToMe")}
            onClick={handleQuickAssignedMe}
            testId="filter-quick-assigned-me"
          />
        )}
        {isRunMode && statusDimension && (
          <QuickFilterToggle
            active={untestedActive}
            label={t("common.labels.untested")}
            onClick={handleQuickUntested}
            testId="filter-quick-untested"
          />
        )}
        {isRunMode &&
          automatedDimension &&
          (runHasAutomatedCases || manualActive) && (
            <QuickFilterToggle
              active={manualActive}
              label={t("common.fields.manual")}
              onClick={handleQuickManual}
              testId="filter-quick-manual"
            />
          )}
        <AddFilterButton
          registry={registry}
          dynamicFieldLabels={dynamicFieldLabels}
          onPick={handlePick}
          triggerRef={addButtonRef}
          limitReached={isFilterPredicateLimitReached(predicates.length)}
        />
        {predicates.length >= 2 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 text-xs"
            onClick={handleClearAll}
            data-testid="filter-bar-clear"
          >
            {t("common.actions.clearAll")}
          </Button>
        )}
      </div>
      {savedViews && (
        <SavedViewsMenu
          projectId={savedViews.projectId}
          registry={registry}
          predicates={predicates}
          axis={savedViews.axis}
          onApply={savedViews.onApply}
          knownDynamicAxisFieldIds={knownDynamicAxisFieldIds}
        />
      )}
      {searchTruncated && (
        <span
          className="text-xs text-muted-foreground italic"
          data-testid="filter-bar-search-truncated"
        >
          {t("repository.filterBar.searchTruncated", { count: searchWindow })}
        </span>
      )}
      {/* The two caps are reported separately: a trimmed chip list and a
          trimmed value list are different losses with different limits, and
          both can happen to the same link. */}
      {truncation && truncation.predicatesDropped > 0 && (
        <span
          className="text-xs text-muted-foreground italic"
          data-testid="filter-bar-truncated"
        >
          {t("repository.filterBar.filtersTruncated", {
            count: MAX_FILTER_PREDICATES,
          })}
        </span>
      )}
      {truncation && truncation.valuesTruncated.length > 0 && (
        <span
          className="text-xs text-muted-foreground italic"
          data-testid="filter-bar-values-truncated"
        >
          {t("repository.filterBar.valuesTruncated", {
            count: MAX_VALUES_PER_PREDICATE,
          })}
        </span>
      )}
    </div>
  );
}
