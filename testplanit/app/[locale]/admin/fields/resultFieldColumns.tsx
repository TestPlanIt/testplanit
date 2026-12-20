import { TemplateListDisplay } from "@/components/tables/TemplateListDisplay";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type {
  Color,
  FieldIcon,
  FieldOptions,
  ResultFields,
} from "~/zenstack/models";
import { ColumnDef } from "@/components/tables/tableFeatures";
import { actionsColumnSize } from "@/components/tables/tableStyles";
import { SquarePen, Trash } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo } from "react";

interface ExtendedFieldOptions extends FieldOptions {
  icon?: FieldIcon;
  iconColor?: Color;
}

export interface ExtendedResultFields extends ResultFields {
  type: {
    id: number;
    type: string;
  };
  fieldOptions: {
    resultFieldId: number;
    fieldOptionId: number;
    fieldOption: ExtendedFieldOptions;
  }[];
  templates: {
    templateId: number;
    templateName: string;
  }[];
}

export const useColumns = (
  t: ReturnType<typeof useTranslations<"common">>,
  tCommon: ReturnType<typeof useTranslations<"common">>,
  handleToggle: (
    id: number,
    key: keyof ExtendedResultFields,
    value: boolean
  ) => void,
  onEditResultField?: (resultfield: ExtendedResultFields) => void,
  onDeleteResultField?: (resultfield: ExtendedResultFields) => void
): ColumnDef<ExtendedResultFields>[] => {
  return useMemo(
    () => [
      {
        id: "displayName",
        accessorKey: "displayName",
        header: tCommon("fields.displayName"),
        enableSorting: true,
        enableResizing: true,
        enableHiding: false,
        meta: { isPinned: "left" },
        size: 350,
        cell: ({ row }) => row.original.displayName,
      },
      {
        id: "systemName",
        accessorKey: "systemName",
        header: tCommon("fields.systemName"),
        enableSorting: true,
        enableResizing: true,
        size: 150,
        cell: ({ row }) => row.original.systemName,
      },
      {
        id: "typeId",
        accessorKey: "typeId",
        header: tCommon("fields.fieldType"),
        enableSorting: false,
        enableResizing: true,
        size: 100,
        cell: ({ row }) => (
          <div className="whitespace-nowrap">{row.original.type.type}</div>
        ),
      },
      {
        id: "templates",
        accessorKey: "templates",
        header: tCommon("fields.templates"),
        enableSorting: false,
        enableResizing: true,
        size: 100,
        cell: ({ row }) => (
          <div className="text-center">
            <TemplateListDisplay templates={row.original.templates} />
          </div>
        ),
      },
      {
        id: "isEnabled",
        accessorKey: "isEnabled",
        header: tCommon("fields.enabled"),
        enableSorting: true,
        enableResizing: true,
        size: 100,
        cell: ({ row }) => (
          <div className="text-center">
            <Switch
              aria-label={tCommon("fields.enabled")}
              checked={row.original.isEnabled}
              onCheckedChange={(checked) =>
                handleToggle(row.original.id, "isEnabled", checked)
              }
            />
          </div>
        ),
      },
      {
        id: "isRequired",
        accessorKey: "isRequired",
        header: tCommon("fields.required"),
        enableSorting: true,
        enableResizing: true,
        size: 100,
        cell: ({ row }) => (
          <div className="text-center">
            <Switch
              aria-label={tCommon("fields.required")}
              checked={row.original.isRequired}
              onCheckedChange={(checked) =>
                handleToggle(row.original.id, "isRequired", checked)
              }
            />
          </div>
        ),
      },
      {
        id: "isRestricted",
        accessorKey: "isRestricted",
        header: tCommon("fields.restricted"),
        enableSorting: true,
        enableResizing: true,
        size: 100,
        cell: ({ row }) => (
          <div className="text-center">
            <Switch
              aria-label={tCommon("fields.restricted")}
              checked={row.original.isRestricted}
              onCheckedChange={(checked) =>
                handleToggle(row.original.id, "isRestricted", checked)
              }
            />
          </div>
        ),
      },
      {
        id: "actions",
        header: tCommon("actions.actionsLabel"),
        enableResizing: true,
        enableSorting: false,
        enableHiding: false,
        meta: { isPinned: "right" },
        size: actionsColumnSize(2),
        cell: ({ row }) => (
          <div className="flex justify-end gap-1 bg-primary-foreground whitespace-nowrap">
            <Button
              variant="ghost"
              className="h-auto px-2 py-1"
              data-testid="edit-result-field-button"
              onClick={() => onEditResultField?.(row.original)}
              aria-label={tCommon("actions.edit")}
            >
              <SquarePen className="h-5 w-5" />
            </Button>
            <Button
              variant="destructive"
              className="h-auto px-2 py-1"
              data-testid="delete-result-field-button"
              onClick={() => onDeleteResultField?.(row.original)}
              aria-label={tCommon("actions.delete")}
            >
              <Trash className="h-5 w-5" />
            </Button>
          </div>
        ),
      },
    ],
    [tCommon, handleToggle, onEditResultField, onDeleteResultField]
  );
};
