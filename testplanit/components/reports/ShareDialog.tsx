"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import {
  auditShareLinkCreation,
  prepareShareLinkData,
} from "@/actions/share-links";
import {
  FrozenTruncationWarning,
  ReportDataModeField,
  type ReportDataMode,
} from "@/components/reports/ReportDataModeField";
import {
  ReportDateRangeModeField,
  applyDateRangeMode,
  type ReportDateRangeMode,
} from "@/components/reports/ReportDateRangeModeField";
import { ShareLinkCreated } from "@/components/share/ShareLinkCreated";
import { ShareLinkList } from "@/components/share/ShareLinkList";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ShareLinkMode } from "~/zenstack/models";
import { format } from "date-fns";
import { Asterisk, Calendar as CalendarIcon, Loader2 } from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import {
  buildShareUrl,
  useCreateFrozenReportLink,
  type FrozenTruncation,
} from "~/hooks/useCreateFrozenReportLink";
import { cn } from "~/utils";
import {
  PasswordStrengthIndicator,
  type PasswordPolicy,
} from "@/components/PasswordStrengthIndicator";

interface ShareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId?: number; // Optional for cross-project reports
  reportConfig: any;
  reportTitle?: string;
}

export function ShareDialog({
  open,
  onOpenChange,
  projectId,
  reportConfig,
  reportTitle,
}: ShareDialogProps) {
  const t = useTranslations("reports.shareDialog");
  const tCommon = useTranslations("common");
  const tAuth = useTranslations("auth.signup.errors");
  const { data: session } = useSession();
  const { data: registrationSettings } =
    useClientQueries(schema).registrationSettings.useFindFirst();
  const policy: PasswordPolicy | null = registrationSettings
    ? {
        minPasswordLength: registrationSettings.minPasswordLength ?? 8,
        requireUppercase: registrationSettings.requireUppercase ?? false,
        requireLowercase: registrationSettings.requireLowercase ?? false,
        requireNumbers: registrationSettings.requireNumbers ?? false,
        requiredSpecialChars: registrationSettings.requiredSpecialChars ?? null,
      }
    : null;
  const [activeTab, setActiveTab] = useState<"create" | "list">("create");

  // Form state
  const [mode, setMode] = useState<ShareLinkMode>("AUTHENTICATED");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [expiresAt, setExpiresAt] = useState<Date | undefined>(undefined);
  const [notifyOnView, setNotifyOnView] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [dataMode, setDataMode] = useState<ReportDataMode>("live");
  const [dateRangeMode, setDateRangeMode] =
    useState<ReportDateRangeMode>("relative");

  // UI state
  const [error, setError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [createdShare, setCreatedShare] = useState<any>(null);
  const [truncation, setTruncation] = useState<FrozenTruncation | null>(null);

  // Use ZenStack hook for creating share links
  const { mutateAsync: createShareLink, isPending: isCreatingLive } =
    useClientQueries(schema).shareLink.useCreate();
  const { createFrozenLink, isCreatingFrozen } = useCreateFrozenReportLink();
  const isCreating = isCreatingLive || isCreatingFrozen;

  // Generate default title with timestamp
  const defaultTitle = useMemo(() => {
    return `${reportTitle || "Report"} - ${format(new Date(), "MMM d, yyyy h:mm a")}`;
  }, [reportTitle]);

  const handleCreateShare = async (allowTruncate = false) => {
    setError(null);
    setPasswordError(null);

    try {
      // Validate session
      if (!session?.user?.id) {
        setError(t("errors.loginRequired"));
        return;
      }

      // Validate password for PASSWORD_PROTECTED mode against admin policy
      if (mode === "PASSWORD_PROTECTED") {
        if (!password) {
          setPasswordError(tAuth("passwordRequired"));
          return;
        }
        const minLen = policy?.minPasswordLength ?? 8;
        const meetsPolicy =
          password.length >= minLen &&
          (!policy?.requireUppercase || /[A-Z]/.test(password)) &&
          (!policy?.requireLowercase || /[a-z]/.test(password)) &&
          (!policy?.requireNumbers || /\d/.test(password)) &&
          (!policy?.requiredSpecialChars ||
            [...policy.requiredSpecialChars].some((c) => password.includes(c)));
        if (!meetsPolicy) {
          setPasswordError(tCommon("errors.passwordDoesNotMeetPolicy"));
          return;
        }
      }

      if (mode === "PASSWORD_PROTECTED" && password !== confirmPassword) {
        setPasswordError(tAuth("passwordsDoNotMatch"));
        return;
      }

      // Use provided title or default title with timestamp
      const finalTitle = title || defaultTitle;
      // Frozen data fixes the dates at capture on its own.
      const configToStore =
        dataMode === "frozen"
          ? reportConfig
          : applyDateRangeMode(reportConfig, dateRangeMode);

      if (dataMode === "frozen") {
        const result = await createFrozenLink({
          entityType: "REPORT",
          reportConfig: configToStore,
          projectId: projectId ?? null,
          mode,
          password: mode === "PASSWORD_PROTECTED" ? password : null,
          expiresAt: expiresAt ? expiresAt.toISOString() : null,
          notifyOnView,
          title: finalTitle,
          description: description || null,
          allowTruncate,
        });
        if (result.status === "truncation-required") {
          setTruncation(result.truncation);
          return;
        }
        setTruncation(null);
        showCreatedShare(result.link);
        return;
      }

      // Prepare share key and password hash via server action
      const { shareKey, passwordHash } = await prepareShareLinkData({
        password: mode === "PASSWORD_PROTECTED" ? password : null,
      });

      // Create share link using ZenStack hook
      const shareLink = await createShareLink({
        data: {
          shareKey,
          entityType: "REPORT",
          entityConfig: configToStore,
          ...(projectId !== undefined && { projectId }),
          createdById: session.user.id,
          mode,
          passwordHash,
          expiresAt: expiresAt || null,
          notifyOnView,
          title: finalTitle,
          description: description || null,
        },
      });

      if (!shareLink) {
        throw new Error("Failed to create share link");
      }

      // Create audit log via server action
      await auditShareLinkCreation({
        id: shareLink.id,
        shareKey: shareLink.shareKey,
        entityType: shareLink.entityType,
        mode: shareLink.mode,
        title: shareLink.title,
        projectId:
          shareLink.projectId !== null ? shareLink.projectId : undefined,
        expiresAt: shareLink.expiresAt,
        notifyOnView: shareLink.notifyOnView,
        hasPassword: !!passwordHash,
      });

      showCreatedShare(shareLink);
    } catch (error) {
      setTruncation(null);
      console.error("Error creating share:", error);
      setError(error instanceof Error ? error.message : "An error occurred");
    }
  };

  const showCreatedShare = (shareLink: { shareKey: string }) => {
    // Share URL without locale - middleware will redirect based on user preference/browser language
    setCreatedShare({
      ...shareLink,
      shareUrl: buildShareUrl(shareLink.shareKey),
    });

    // Reset form
    setPassword("");
    setConfirmPassword("");
    setExpiresAt(undefined);
    setNotifyOnView(false);
    setDescription("");
    setDataMode("live");
  };

  const handleCloseCreated = () => {
    setCreatedShare(null);
    setActiveTab("list"); // Switch to list tab to see the new share
  };

  const handleCreateAnother = () => {
    setCreatedShare(null);
    // Stay on create tab
  };

  if (createdShare) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-4xl">
          <ShareLinkCreated
            shareData={createdShare}
            onClose={handleCloseCreated}
            onCreateAnother={handleCreateAnother}
          />
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[90vh] max-w-4xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("dialogTitle")}</DialogTitle>
          <DialogDescription>{t("dialogDescription")}</DialogDescription>
        </DialogHeader>

        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as "create" | "list")}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList className="grid w-full shrink-0 grid-cols-2">
            <TabsTrigger data-testid="share-tab-create" value="create">
              {t("tabs.create")}
            </TabsTrigger>
            <TabsTrigger data-testid="share-tab-list" value="list">
              {t("tabs.list")}
            </TabsTrigger>
          </TabsList>

          <TabsContent
            value="create"
            className="mt-4 min-h-0 flex-1 space-y-4 overflow-y-auto px-0.5"
          >
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {/* Title */}
            <div className="space-y-2">
              <Label htmlFor="title">{tCommon("fields.title")}</Label>
              <Input
                data-testid="share-title-input"
                id="title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={defaultTitle}
              />
              <p className="text-xs text-muted-foreground">
                {t("title.leaveEmptyToUse")} {defaultTitle}
              </p>
            </div>

            {/* Description */}
            <div className="space-y-2">
              <Label htmlFor="description">
                {tCommon("fields.description")}
              </Label>
              <Textarea
                data-testid="share-description-input"
                id="description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t("description.placeholder")}
                rows={3}
              />
            </div>

            {/* Live or frozen data */}
            <ReportDataModeField
              value={dataMode}
              onChange={(value) => {
                setDataMode(value);
                setTruncation(null);
              }}
            />
            <ReportDateRangeModeField
              config={reportConfig}
              dataMode={dataMode}
              value={dateRangeMode}
              onChange={setDateRangeMode}
            />

            {/* Share Mode */}
            <div className="space-y-3">
              <Label>{t("shareMode.label")}</Label>
              <RadioGroup
                className="sm:grid-cols-3"
                value={mode}
                onValueChange={(v) => {
                  setMode(v as ShareLinkMode);
                  setPasswordError(null);
                }}
              >
                <div
                  className={cn(
                    "flex cursor-pointer items-start space-x-2 rounded-lg border p-3",
                    mode === "AUTHENTICATED" &&
                      "border-primary/40 bg-primary/10"
                  )}
                  onClick={() => {
                    setMode("AUTHENTICATED");
                    setPasswordError(null);
                  }}
                >
                  <RadioGroupItem
                    data-testid="share-mode-authenticated"
                    value="AUTHENTICATED"
                    id="authenticated"
                    className="mt-1"
                  />
                  <div className="flex-1">
                    <Label
                      htmlFor="authenticated"
                      className="cursor-pointer font-medium"
                    >
                      {t("shareMode.authenticated.title")}
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      {projectId
                        ? t("shareMode.authenticated.description")
                        : t("shareMode.authenticated.descriptionCrossProject")}
                    </p>
                  </div>
                </div>

                <div
                  className={cn(
                    "flex cursor-pointer items-start space-x-2 rounded-lg border p-3",
                    mode === "PASSWORD_PROTECTED" &&
                      "border-primary/40 bg-primary/10"
                  )}
                  onClick={() => {
                    setMode("PASSWORD_PROTECTED");
                    setPasswordError(null);
                  }}
                >
                  <RadioGroupItem
                    data-testid="share-mode-password"
                    value="PASSWORD_PROTECTED"
                    id="password"
                    className="mt-1"
                  />
                  <div className="flex-1">
                    <Label
                      htmlFor="password"
                      className="cursor-pointer font-medium"
                    >
                      {t("shareMode.passwordProtected.title")}
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      {projectId
                        ? t("shareMode.passwordProtected.description")
                        : t(
                            "shareMode.passwordProtected.descriptionCrossProject"
                          )}
                    </p>
                  </div>
                </div>

                <div
                  className={cn(
                    "flex cursor-pointer items-start space-x-2 rounded-lg border p-3",
                    mode === "PUBLIC" && "border-primary/40 bg-primary/10"
                  )}
                  onClick={() => {
                    setMode("PUBLIC");
                    setPasswordError(null);
                  }}
                >
                  <RadioGroupItem
                    data-testid="share-mode-public"
                    value="PUBLIC"
                    id="public"
                    className="mt-1"
                  />
                  <div className="flex-1">
                    <Label
                      htmlFor="public"
                      className="cursor-pointer font-medium"
                    >
                      {t("shareMode.public.title")}
                    </Label>
                    <p className="text-sm text-muted-foreground">
                      {t("shareMode.public.description")}
                    </p>
                  </div>
                </div>
              </RadioGroup>
            </div>

            {/* Password field (conditional) */}
            {mode === "PASSWORD_PROTECTED" && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="password-input" className="flex items-center">
                    {tCommon("fields.password")}
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                  </Label>
                  <Input
                    data-testid="share-password-input"
                    id="password-input"
                    type="password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setPasswordError(null);
                    }}
                    placeholder="••••••••"
                    required
                    className={passwordError ? "border-destructive" : ""}
                  />
                  <PasswordStrengthIndicator
                    password={password}
                    policy={policy}
                  />
                  {passwordError && (
                    <p className="text-sm text-destructive">{passwordError}</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label
                    htmlFor="confirm-password-input"
                    className="flex items-center"
                  >
                    {tCommon("fields.confirmPassword")}
                    <sup>
                      <Asterisk className="h-3 w-3 text-destructive" />
                    </sup>
                  </Label>
                  <Input
                    data-testid="share-confirm-password-input"
                    id="confirm-password-input"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      setPasswordError(null);
                    }}
                    placeholder="••••••••"
                    required
                    className={passwordError ? "border-destructive" : ""}
                  />
                </div>
              </div>
            )}

            {/* Expiration date */}
            <div className="space-y-2">
              <Label>{t("expiration.label")}</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className={cn(
                      "w-full justify-start text-start font-normal",
                      !expiresAt && "text-muted-foreground"
                    )}
                  >
                    <CalendarIcon className="h-4 w-4" />
                    {expiresAt
                      ? format(expiresAt, "PPP")
                      : t("expiration.noExpiration")}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={expiresAt}
                    onSelect={setExpiresAt}
                    disabled={(date) => date < new Date()}
                    autoFocus
                  />
                  {expiresAt && (
                    <div className="border-t p-3">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setExpiresAt(undefined)}
                        className="w-full"
                      >
                        {tCommon("actions.clear")}
                      </Button>
                    </div>
                  )}
                </PopoverContent>
              </Popover>
              <p className="text-xs text-muted-foreground">
                {t("expiration.expiresAtMidnight")}
              </p>
            </div>

            {/* Notify on view */}
            <div className="flex items-start space-x-2">
              <Checkbox
                data-testid="share-notify-checkbox"
                id="notify"
                checked={notifyOnView}
                onCheckedChange={(checked) => setNotifyOnView(checked === true)}
              />
              <div className="-mt-1">
                <Label htmlFor="notify" className="cursor-pointer font-medium">
                  {t("notifyOnView.label")}
                </Label>
                <p className="text-sm text-muted-foreground">
                  {t("notifyOnView.description")}
                </p>
              </div>
            </div>

            <FrozenTruncationWarning
              truncation={truncation}

              disabled={isCreating}

              onCancel={() => setTruncation(null)}

              onConfirm={() => void handleCreateShare(true)}
            />

            {/* Actions */}
            <div className="flex justify-end gap-2 pt-4">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                {tCommon("cancel")}
              </Button>
              <Button
                data-testid="share-create-button"
                onClick={() => void handleCreateShare()}
                disabled={isCreating}
              >
                {isCreating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t("actions.creating")}
                  </>
                ) : (
                  t("actions.createShareLink")
                )}
              </Button>
            </div>
          </TabsContent>

          <TabsContent
            value="list"
            className="mt-4 min-h-0 flex-1 overflow-y-auto"
          >
            <ShareLinkList
              projectId={projectId}
              entityType="REPORT"
              showCreatorColumn={false}
              showProjectColumn={projectId === undefined}
              onlyMine
            />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
