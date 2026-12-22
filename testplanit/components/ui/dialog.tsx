import { Dialog as DialogPrimitive } from "radix-ui";
import { SquareArrowUpRight, X } from "lucide-react";
import { useTranslations } from "next-intl";
import React, { useState } from "react";
import { cn } from "~/utils";

import { preventDismissFromInsideContent } from "./layerDismissGuard";

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-black/80  data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
      className
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    // Optional controlled mode for the full-screen toggle, so callers (e.g.
    // the attachments carousel) can react to it or drive it themselves.
    // Uncontrolled callers keep the internal-state behavior unchanged.
    fullScreen?: boolean;
    onFullScreenChange?: (fullScreen: boolean) => void;
  }
>(({ className, children, fullScreen, onFullScreenChange, ...props }, ref) => {
  const [internalFullScreen, setInternalFullScreen] = useState(false);
  const isFullScreen = fullScreen ?? internalFullScreen;
  const t = useTranslations("common.ui.dialog");
  const tGlobal = useTranslations();

  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const setContentRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node;
      if (typeof ref === "function") {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref]
  );

  const toggleFullScreen = (e: any) => {
    e.stopPropagation();
    if (fullScreen === undefined) {
      setInternalFullScreen(!isFullScreen);
    }
    onFullScreenChange?.(!isFullScreen);
  };

  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        ref={setContentRef}
        className={cn(
          "fixed z-50 grid gap-4 overflow-y-auto border bg-background p-6 pt-8 shadow-lg duration-200 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 sm:rounded-lg",
          isFullScreen
            ? "top-[50%] left-[50%] h-screen min-w-full translate-x-[-50%] translate-y-[-50%]"
            : "top-[50%] left-[50%] max-h-[90vh] w-full max-w-lg translate-x-[-50%] translate-y-[-50%]",
          className
        )}
        {...props}
        onPointerDownOutside={(event) => {
          props.onPointerDownOutside?.(event);
          preventDismissFromInsideContent(contentRef.current, event);
        }}
      >
        {children}
        <div className="absolute inset-e-4 top-4 space-x-2">
          <button
            type="button"
            className="rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 disabled:pointer-events-none"
            onClick={toggleFullScreen}
          >
            <SquareArrowUpRight
              className={`h-4 w-4 ${isFullScreen ? "rotate-180" : ""}`}
            />
            <span className="sr-only">{t("toggleFullScreen")}</span>
          </button>
          <DialogPrimitive.Close className="rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none">
            <X className="h-4 w-4" />
            <span className="sr-only">{tGlobal("common.actions.close")}</span>
          </DialogPrimitive.Close>
        </div>
      </DialogPrimitive.Content>
    </DialogPortal>
  );
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col space-y-1.5 text-center sm:text-start",
      className
    )}
    {...props}
  />
);
DialogHeader.displayName = "DialogHeader";

const DialogFooter = ({
  className,
  sticky,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  /**
   * Keeps the footer at the bottom of a dialog whose content scrolls, so its
   * buttons are always in reach. DialogContent scrolls as one and a sticky
   * element stops at its padding (p-6), so the negative offset and margins
   * take the footer over that padding to the dialog's edges. In a dialog
   * taller than its content, the top margin takes it to the bottom of a
   * flex column.
   */
  sticky?: boolean;
}) => (
  <div
    className={cn(
      "flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2",
      sticky &&
        "sticky -bottom-6 z-10 -mx-6 mt-auto -mb-6 border-t bg-background px-6 py-4",
      className
    )}
    {...props}
  />
);
DialogFooter.displayName = "DialogFooter";

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(
      "text-lg leading-none font-semibold tracking-tight",
      className
    )}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground", className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
