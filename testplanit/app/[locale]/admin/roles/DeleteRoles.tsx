"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import type { Roles } from "~/zenstack/models";
import { useState } from "react";

import { useTranslations } from "next-intl";

import { TriangleAlert } from "lucide-react";

import { RoleNameDisplay } from "@/components/RoleNameDisplay";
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
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiFetch } from "~/lib/basePath";

interface DeleteRoleProps {
  role: Roles;
  open: boolean;
  onClose: () => void;
}

// Every model whose rows the delete can rewrite.
const MODELS_TO_REFRESH = new Set([
  "Roles",
  "User",
  "UserProjectPermission",
  "GroupProjectPermission",
  "Projects",
  "ReviewRequest",
]);

/**
 * Deletes a role. A role that is still assigned anywhere needs a replacement:
 * the server moves every assignment to it and deletes the role in one step.
 */
export function DeleteRole({ role, open, onClose }: DeleteRoleProps) {
  const t = useTranslations("admin.roles.delete");
  const tCommon = useTranslations("common");
  const queryClient = useQueryClient();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [replacementId, setReplacementId] = useState<string>("");
  const [failed, setFailed] = useState(false);

  const queries = useClientQueries(schema);
  const { data: assigned, isLoading: isAssignedLoading } =
    queries.roles.useFindUnique(
      {
        where: { id: role.id },
        select: {
          _count: {
            select: {
              users: true,
              userProjectPermissions: true,
              groupProjectPermissions: true,
              defaultForProjects: true,
              reviewRequestAssignments: { where: { status: "PENDING" } },
            },
          },
        },
      },
      { enabled: open }
    );
  const inUse = Object.values(assigned?._count ?? {}).some(
    (count) => count > 0
  );

  const { data: others } = queries.roles.useFindMany(
    {
      where: { isDeleted: false, id: { not: role.id } },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, name: true },
    },
    { enabled: open && inUse }
  );

  const canConfirm =
    !isSubmitting && !isAssignedLoading && (!inUse || replacementId !== "");

  const handleDelete = async () => {
    setIsSubmitting(true);
    setFailed(false);
    try {
      const response = await apiFetch(`/api/admin/roles/${role.id}/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          replacementRoleId: inUse ? Number(replacementId) : null,
        }),
      });
      if (!response.ok) {
        throw new Error(`Role delete failed with status ${response.status}`);
      }
      await queryClient.invalidateQueries({
        predicate: (query) =>
          Array.isArray(query.queryKey) &&
          ((query.queryKey[0] === "zenstack" &&
            MODELS_TO_REFRESH.has(query.queryKey[1] as string)) ||
            // The Users count on each role's row.
            query.queryKey[0] === "user-list-display-count"),
      });
      onClose();
    } catch (error) {
      console.error("Failed to delete role:", error);
      setFailed(true);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AlertDialogContent className="border-destructive sm:max-w-[425px] lg:max-w-[400px]">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center">
            <TriangleAlert className="me-2 h-6 w-6" />
            {t("title")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("confirmMessage", {
              name: role.name,
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {inUse && (
          <>
            <div
              className="bg-destructive p-2 text-destructive-foreground"
              data-testid="role-delete-in-use-warning"
            >
              {t("inUseWarning")}
            </div>
            <div className="space-y-2">
              <Label htmlFor="role-delete-replacement">
                {tCommon("fields.role")}
              </Label>
              <Select value={replacementId} onValueChange={setReplacementId}>
                <SelectTrigger
                  id="role-delete-replacement"
                  className="w-full"
                  data-testid="role-delete-replacement"
                >
                  <SelectValue
                    placeholder={tCommon("fields.role_placeholder")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {(others ?? []).map((other) => (
                    <SelectItem key={other.id} value={String(other.id)}>
                      <RoleNameDisplay role={other} />
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </>
        )}
        <AlertDialogFooter>
          {failed && (
            <div
              className="bg-destructive p-2 text-sm text-destructive-foreground"
              role="alert"
            >
              {tCommon("errors.unknown")}
            </div>
          )}
          <AlertDialogCancel disabled={isSubmitting}>
            {tCommon("cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={!canConfirm}
            onClick={(event) => {
              event.preventDefault();
              void handleDelete();
            }}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            data-testid="role-delete-confirm"
          >
            {isSubmitting
              ? tCommon("actions.deleting")
              : tCommon("actions.confirmDelete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
