"use client";

import { Download, Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type * as React from "react";
import {
  ActionButtonContent,
  collapsibleActionClass,
} from "@/components/ui/action-bar";
import { Button } from "@/components/ui/button";
import { cn } from "~/utils";

type ButtonProps = React.ComponentProps<typeof Button>;

export interface ExportButtonProps extends Omit<ButtonProps, "children"> {
  /** While true the button is disabled, spins, and reads "Exporting...". */
  isExporting: boolean;
  label: React.ReactNode;
  /** The resting icon; `null` for a text-only button. */
  icon?: React.ComponentType<{ className?: string }> | null;
  /** Icon-only, with the label revealed on hover (action-bar style). */
  labelOnHover?: boolean;
}

/**
 * The button that starts an export. Every export uses it, so each one shows
 * the same busy state while its file is built.
 */
export function ExportButton({
  isExporting,
  label,
  icon = Download,
  labelOnHover = false,
  disabled,
  className,
  ...props
}: ExportButtonProps) {
  const t = useTranslations("common.actions");
  const Icon = isExporting ? Loader2 : icon;
  const iconClassName = cn("h-4 w-4 shrink-0", isExporting && "animate-spin");
  const text = isExporting ? t("exportingPdf") : label;

  return (
    <Button
      {...props}
      disabled={disabled || isExporting}
      aria-busy={isExporting}
      className={
        labelOnHover ? collapsibleActionClass(false, className) : className
      }
    >
      {labelOnHover ? (
        <ActionButtonContent
          icon={Icon ?? Download}
          label={text}
          iconClassName={iconClassName}
        />
      ) : (
        <>
          {Icon && <Icon className={iconClassName} />}
          {text}
        </>
      )}
    </Button>
  );
}
