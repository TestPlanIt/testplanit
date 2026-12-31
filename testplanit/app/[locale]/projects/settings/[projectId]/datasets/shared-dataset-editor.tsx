"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { Loading } from "@/components/Loading";
import {
  DatasetTab,
  type DatasetTabRow,
} from "@/components/parameters/DatasetTab";
import { CsvProblemList } from "@/components/parameters/CsvProblemList";
import {
  csvProblems,
  csvProblemsFromResponse,
  type CsvProblem,
} from "@/components/parameters/csvRows";
import { SharedDatasetVersionPicker } from "@/components/parameters/SharedDatasetVersionPicker";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PageTitle } from "@/components/ui/typography";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  Loader2,
  Pencil,
  Save as SaveIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Link } from "~/lib/navigation";
import { apiFetch } from "~/lib/basePath";
import { REDACTION_SENTINEL } from "~/lib/services/parameterRedaction";
import { useProjectPermissions } from "~/hooks/useProjectPermissions";
import { ApplicationArea } from "~/zenstack/models";

interface SharedDatasetEditorProps {
  projectId: number;
  dataSetId: number;
}

interface ParameterRecord {
  id: number;
  name: string;
  type: "STRING" | "INTEGER" | "BOOLEAN" | "SELECT";
  sensitive: boolean;
  required: boolean;
  allowedValuesJson?: unknown;
  lookupAllowedValues?: string[];
  /** The column's name in the version loaded; a new column has none. */
  savedName?: string;
}

type SelectedVersion = "current" | { id: number; version: number };

interface SerializableRow {
  id: number;
  label: string | null;
  rowIndex: number;
  valuesJson: Record<string, unknown> | null;
}

/**
 * Stable, order-independent serialization used to detect dirty state.
 * Comparing JSON.stringify of the row arrays would be order-sensitive
 * but mis-detect formatting-only object-key reorderings; this builds a
 * deterministic shape for the diff.
 */
function serializeRows(rows: SerializableRow[]): string {
  return JSON.stringify(
    rows.map((r) => ({
      label: r.label ?? null,
      rowIndex: r.rowIndex,
      valuesJson: r.valuesJson ?? {},
    }))
  );
}

function serializeParameters(params: ParameterRecord[]): string {
  return JSON.stringify(
    params.map((p) => ({
      name: p.name,
      type: p.type,
      sensitive: p.sensitive,
      required: p.required,
    }))
  );
}

export function SharedDatasetEditor({
  projectId,
  dataSetId,
}: SharedDatasetEditorProps) {
  const t = useTranslations("projects.settings.datasets");
  const tEditor = useTranslations("projects.settings.datasets.editor");
  const tCommon = useTranslations("common");
  const tGlobal = useTranslations();
  const queryClient = useQueryClient();

  const [selectedVersion, setSelectedVersion] =
    useState<SelectedVersion>("current");
  // What was edited since the version was loaded; null while nothing was. A
  // refetch changes what is shown only then, so it never drops an edit.
  const [pendingRows, setPendingRows] = useState<DatasetTabRow[] | null>(null);
  // Datasets take the Datasets permission. A viewer without Add/Edit there
  // gets a read-only grid and no Save, not a refused save.
  const { permissions: datasetPermissions, isLoading: datasetPermsLoading } =
    useProjectPermissions(projectId, ApplicationArea.Datasets);
  const canEditDataset =
    datasetPermsLoading || datasetPermissions?.canAddEdit === true;
  const [pendingParameters, setPendingParameters] = useState<
    ParameterRecord[] | null
  >(null);
  // The newest version when the editing began; undefined while nothing is.
  const [baseVersion, setBaseVersion] = useState<number | null | undefined>();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [problems, setProblems] = useState<CsvProblem[]>([]);
  const [conflictVersion, setConflictVersion] = useState<number | null>(null);
  const [versionToLoad, setVersionToLoad] = useState<SelectedVersion | null>(
    null
  );

  // ----- Dataset metadata -----
  const {
    data: dataset,
    isLoading: datasetLoading,
    error: datasetError,
  } = useClientQueries(schema).dataSet.useFindFirst({
    where: {
      id: dataSetId,
      projectId,
      isShared: true,
      isDeleted: false,
    },
    select: {
      id: true,
      name: true,
      description: true,
      version: true,
    },
  });

  // ----- Live rows for "current" view -----
  // The Save endpoint mirrors the latest version into DataSetRow rows,
  // so reading from DataSetRow is the right source of truth for the
  // editable surface; for historical views we resolve rowsJson from the
  // pinned DataSetVersion below.
  const isCurrentView = selectedVersion === "current";
  const { data: liveRowsRaw, isLoading: liveRowsLoading } = useClientQueries(
    schema
  ).dataSetRow.useFindMany(
    {
      where: { dataSetId, isDeleted: false },
      orderBy: { rowIndex: "asc" },
      select: { id: true, label: true, rowIndex: true, valuesJson: true },
    },
    { enabled: isCurrentView }
  );

  // ----- Historical version when not in "current" view -----
  const historicalVersionId =
    selectedVersion !== "current" ? selectedVersion.id : -1;
  const { data: historicalVersion, isLoading: historicalLoading } =
    useClientQueries(schema).dataSetVersion.useFindFirst(
      {
        where: { id: historicalVersionId },
        select: {
          id: true,
          version: true,
          parametersJson: true,
          rowsJson: true,
        },
      },
      { enabled: selectedVersion !== "current" }
    );

  // ----- Latest version (used to derive parameters when current view
  //       has no live row schema yet — e.g., first save not done). -----
  const { data: latestVersion, isLoading: latestLoading } = useClientQueries(
    schema
  ).dataSetVersion.useFindFirst({
    where: { dataSetId },
    orderBy: { version: "desc" },
    select: {
      id: true,
      version: true,
      parametersJson: true,
    },
  });

  // ----- Derive parameters for the editor surface -----
  const parameters: ParameterRecord[] = useMemo(() => {
    const source =
      selectedVersion === "current"
        ? (latestVersion?.parametersJson as unknown[] | null | undefined)
        : (historicalVersion?.parametersJson as unknown[] | null | undefined);
    if (!Array.isArray(source)) return [];
    return source.map((raw, idx): ParameterRecord => {
      const obj = raw as {
        name?: string;
        type?: ParameterRecord["type"];
        sensitive?: boolean;
        required?: boolean;
        allowedValues?: string[];
      };
      return {
        // Synthetic per-render id — DataSetVersion parameters are not
        // first-class entities with their own identifiers.
        id: idx + 1,
        name: obj.name ?? `column_${idx + 1}`,
        type: obj.type ?? "STRING",
        sensitive: Boolean(obj.sensitive),
        required: Boolean(obj.required),
        allowedValuesJson: obj.allowedValues ?? undefined,
        savedName: obj.name,
      };
    });
  }, [selectedVersion, historicalVersion, latestVersion]);

  // ----- Build editor rows from the active source -----
  const sourceRows: DatasetTabRow[] = useMemo(() => {
    if (selectedVersion === "current") {
      const list = (liveRowsRaw ?? []) as Array<{
        id: number;
        label: string | null;
        rowIndex: number;
        valuesJson: Record<string, unknown> | null;
      }>;
      return list.map((r) => ({
        id: r.id,
        label: r.label,
        rowIndex: r.rowIndex,
        valuesJson: r.valuesJson,
      }));
    }
    if (!historicalVersion) return [];
    const rowsJson = (historicalVersion.rowsJson ?? []) as Array<{
      label?: string | null;
      valuesJson?: Record<string, unknown>;
    }>;
    return rowsJson.map((r, idx) => ({
      // Negative synthetic ids prevent collisions with live row ids
      // (which are positive autoincrements).
      id: -(idx + 1),
      label: r.label ?? null,
      rowIndex: idx,
      valuesJson: r.valuesJson ?? {},
    }));
  }, [selectedVersion, liveRowsRaw, historicalVersion]);

  const editorRows = pendingRows ?? sourceRows;
  const editorParameters = pendingParameters ?? parameters;

  const isDirty = useMemo(
    () =>
      (pendingRows !== null &&
        serializeRows(pendingRows) !== serializeRows(sourceRows)) ||
      (pendingParameters !== null &&
        serializeParameters(pendingParameters) !==
          serializeParameters(parameters)),
    [pendingRows, sourceRows, pendingParameters, parameters]
  );

  const newestVersion = latestVersion?.version ?? null;
  const beginEdit = useCallback(() => {
    setBaseVersion((base) => (base === undefined ? newestVersion : base));
    setProblems([]);
    setSaveError(null);
  }, [newestVersion]);

  const discardEdits = useCallback(() => {
    setPendingRows(null);
    setPendingParameters(null);
    setBaseVersion(undefined);
    setProblems([]);
    setSaveError(null);
    setConflictVersion(null);
  }, []);

  const showVersion = (version: SelectedVersion) => {
    discardEdits();
    setSelectedVersion(version);
  };

  useEffect(() => {
    if (!isDirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isDirty]);

  // Allow first save when no DataSetVersion exists yet — a fresh dataset
  // opens with an empty editor that matches the empty source, so isDirty
  // never flips on its own.
  const hasNoCommittedVersion = !latestVersion;

  const [newName, setNewName] = useState<string | null>(null);
  const { mutateAsync: updateDataset } =
    useClientQueries(schema).dataSet.useUpdate();
  const renameDataset = async () => {
    const name = newName?.trim();
    if (!name) return;
    try {
      await updateDataset({ where: { id: dataSetId }, data: { name } });
      setNewName(null);
    } catch {
      toast.error(tEditor("saveError"));
    }
  };

  const handleRowsChange = useCallback(
    (rows: DatasetTabRow[]) => {
      beginEdit();
      setPendingRows(rows);
    },
    [beginEdit]
  );

  const handleParametersChange = useCallback(
    (params: ParameterRecord[]) => {
      beginEdit();
      setPendingParameters(params);
    },
    [beginEdit]
  );

  // A masked value cannot be checked here; the server says what to do with it.
  const findProblems = useCallback(() => {
    const rows = editorRows.map((row) => row.valuesJson ?? {});
    const ownNames = Object.fromEntries(
      editorParameters.map((p) => [p.name, p.name])
    );
    return csvProblems(rows, ownNames, editorParameters).filter(
      ({ row, field }) => rows[row - 1][field.slice(1)] !== REDACTION_SENTINEL
    );
  }, [editorRows, editorParameters]);

  const handleSave = useCallback(
    async (overwriteVersion?: number) => {
      setSaveError(null);
      setConflictVersion(null);
      const found = findProblems();
      setProblems(found);
      if (found.length > 0) {
        setSaveError(tEditor("validationError"));
        return;
      }
      setSaving(true);
      try {
        const editorParametersJson = editorParameters.map((p, idx) => ({
          name: p.name,
          type: p.type,
          sensitive: p.sensitive,
          required: p.required,
          order: idx,
          ...(p.savedName !== undefined && p.savedName !== p.name
            ? { renamedFrom: p.savedName }
            : {}),
          ...(Array.isArray(p.allowedValuesJson)
            ? { allowedValues: p.allowedValuesJson }
            : {}),
        }));

        const branchedFromVersionId =
          selectedVersion === "current" ? undefined : selectedVersion.id;

        const res = await apiFetch(
          `/api/projects/${projectId}/datasets/${dataSetId}/save`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              parametersJson: editorParametersJson,
              rowsJson: editorRows.map((r) => ({
                // Rows new in the editor, or of an older version, have a
                // negative id of their own.
                ...(r.id > 0 ? { id: r.id } : {}),
                label: r.label ?? null,
                valuesJson: r.valuesJson ?? {},
              })),
              branchedFromVersionId,
              baseVersion:
                overwriteVersion ??
                (baseVersion === undefined ? newestVersion : baseVersion),
            }),
          }
        );

        if (res.status === 409) {
          const json = (await res.json()) as { version: number };
          setConflictVersion(json.version);
          return;
        }
        if (res.status === 422) {
          const json = await res.json().catch(() => null);
          const refused = csvProblemsFromResponse(json);
          setProblems(refused);
          setSaveError(
            refused.length > 0 || !json?.error
              ? tEditor("validationError")
              : json.error
          );
          return;
        }
        if (res.status === 403) {
          const json = await res.json().catch(() => null);
          setSaveError(
            json?.code === "SENSITIVE_FLAG" ? json.error : tEditor("saveError")
          );
          return;
        }
        if (!res.ok) {
          setSaveError(tEditor("saveError"));
          return;
        }

        const json = (await res.json()) as {
          ok: boolean;
          version: number;
        };

        // The saved rows are read again before the edits are let go of, so the
        // grid does not go back to the old ones in between.
        setSelectedVersion("current");
        await Promise.all(
          ["DataSet", "DataSetVersion", "DataSetRow"].map((model) =>
            queryClient.invalidateQueries({ queryKey: ["zenstack", model] })
          )
        );
        discardEdits();

        if (selectedVersion !== "current") {
          toast.success(
            t("saveSuccessBranched", {
              newVersion: json.version,
              fromVersion: selectedVersion.version,
            })
          );
        } else {
          toast.success(t("saveSuccess", { version: json.version }));
        }
      } catch {
        setSaveError(tEditor("saveError"));
      } finally {
        setSaving(false);
      }
    },
    [
      editorRows,
      editorParameters,
      projectId,
      dataSetId,
      selectedVersion,
      baseVersion,
      newestVersion,
      findProblems,
      discardEdits,
      queryClient,
      t,
      tEditor,
    ]
  );

  if (datasetLoading) {
    return <Loading />;
  }

  if (datasetError || !dataset) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <PageTitle>{tEditor("notFound")}</PageTitle>
          <p className="text-muted-foreground">
            {tEditor("notFoundDescription")}
          </p>
          <Button asChild variant="outline" size="sm">
            <Link href={`/projects/settings/${projectId}/datasets`}>
              <ArrowLeft className="h-4 w-4" />
              {tEditor("back")}
            </Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  // An older version can be brought back as it is.
  const canRestore =
    selectedVersion !== "current" &&
    historicalVersion !== undefined &&
    selectedVersion.version !== newestVersion;
  const isLoadingRows =
    (isCurrentView && liveRowsLoading) || (!isCurrentView && historicalLoading);

  return (
    <main>
      <Card>
        <CardHeader className="w-full">
          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 grow items-center gap-2">
              <Link href={`/projects/settings/${projectId}/datasets`}>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={tEditor("back")}
                  data-testid="shared-dataset-editor-back"
                >
                  <ArrowLeft className="h-4 w-4" />
                </Button>
              </Link>
              <CardTitle className="min-w-0 truncate text-xl md:text-2xl">
                {dataset.name}
              </CardTitle>
              {canEditDataset && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={tGlobal("parameters.renameConfirm")}
                  onClick={() => setNewName(dataset.name)}
                  data-testid="shared-dataset-editor-rename"
                >
                  <Pencil className="h-4 w-4" />
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <SharedDatasetVersionPicker
                dataSetId={dataSetId}
                value={selectedVersion}
                onChange={(version) =>
                  isDirty ? setVersionToLoad(version) : showVersion(version)
                }
                mode="editor"
              />
              <Button
                onClick={() => void handleSave()}
                disabled={
                  (!isDirty && !hasNoCommittedVersion && !canRestore) ||
                  saving ||
                  latestLoading ||
                  isLoadingRows ||
                  !canEditDataset
                }
                data-testid="shared-dataset-editor-save"
              >
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <SaveIcon className="h-4 w-4" />
                )}
                {canRestore && !isDirty
                  ? tCommon("actions.restore")
                  : tCommon("actions.save")}
              </Button>
            </div>
          </div>
          <p className="pt-1 text-xs text-muted-foreground">
            {isDirty
              ? tEditor("unsavedHint")
              : tEditor("savedHint", { version: dataset.version })}
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          {selectedVersion !== "current" && (
            <Alert data-testid="shared-dataset-editor-historical-banner">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>
                {isDirty
                  ? tEditor("branchingBanner", {
                      version: selectedVersion.version,
                    })
                  : tEditor("historicalReadOnlyBanner", {
                      version: selectedVersion.version,
                    })}
              </AlertDescription>
            </Alert>
          )}

          {saveError && (
            <Alert
              variant="destructive"
              data-testid="shared-dataset-editor-save-error"
            >
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="space-y-2">
                <p>{saveError}</p>
                <CsvProblemList
                  problems={problems}
                  parameters={editorParameters}
                />
              </AlertDescription>
            </Alert>
          )}

          {conflictVersion !== null && (
            <Alert
              variant="destructive"
              data-testid="shared-dataset-editor-conflict"
            >
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="space-y-2">
                <p>{tEditor("conflict", { version: conflictVersion })}</p>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => showVersion("current")}
                    data-testid="shared-dataset-editor-conflict-reload"
                  >
                    {tGlobal("repository.caseChanged.reload")}
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => void handleSave(conflictVersion)}
                    data-testid="shared-dataset-editor-conflict-overwrite"
                  >
                    {tGlobal("repository.caseChanged.overwrite")}
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {isLoadingRows ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div
              className="overflow-hidden rounded-md border"
              data-testid="shared-dataset-editor-grid"
            >
              <DatasetTab
                // caseId is unused in shared mode but DatasetTab still
                // requires it as a positional prop — we pass the dataSetId
                // here so any debug logging surfaces a meaningful number.
                caseId={dataSetId}
                projectId={projectId}
                parameters={editorParameters}
                mode={canEditDataset ? "shared-editor" : "shared-readonly"}
                rows={editorRows}
                onRowsChange={handleRowsChange}
                onParametersChange={handleParametersChange}
              />
            </div>
          )}
        </CardContent>
      </Card>

      <AlertDialog
        open={versionToLoad !== null}
        onOpenChange={(open) => {
          if (!open) setVersionToLoad(null);
        }}
      >
        <AlertDialogContent data-testid="shared-dataset-editor-discard-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {tGlobal("parameters.overrideUnsavedTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {tGlobal("repository.version.loadConfirmDescription", {
                version:
                  versionToLoad === null || versionToLoad === "current"
                    ? (newestVersion ?? 1)
                    : versionToLoad.version,
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tCommon("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (versionToLoad !== null) showVersion(versionToLoad);
                setVersionToLoad(null);
              }}
              data-testid="shared-dataset-editor-discard-confirm"
            >
              {tGlobal("parameters.overrideUnsavedDiscard")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={newName !== null}
        onOpenChange={(open) => {
          if (!open) setNewName(null);
        }}
      >
        <DialogContent data-testid="shared-dataset-editor-rename-dialog">
          <DialogHeader>
            <DialogTitle>{tGlobal("parameters.renameConfirm")}</DialogTitle>
            <DialogDescription>{dataset.name}</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void renameDataset();
            }}
          >
            <Input
              autoFocus
              maxLength={120}
              aria-label={tCommon("name")}
              value={newName ?? ""}
              onChange={(e) => setNewName(e.target.value)}
              data-testid="shared-dataset-editor-rename-input"
            />
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setNewName(null)}
              >
                {tCommon("cancel")}
              </Button>
              <Button
                type="submit"
                disabled={!newName?.trim()}
                data-testid="shared-dataset-editor-rename-confirm"
              >
                {tGlobal("parameters.renameConfirm")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </main>
  );
}
