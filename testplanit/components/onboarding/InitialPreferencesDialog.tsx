"use client";
/* eslint-disable react-hooks/incompatible-library -- This file consumes a library API (TanStack Table / TanStack Virtual / react-hook-form watch) that returns unstable function references by design; React Compiler auto-skips memoization here and the lint rule reports it. */

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { DateFormatter } from "@/components/DateFormatter";
import { AsyncCombobox } from "@/components/ui/async-combobox";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import {
  DateFormat,
  DetailsDisplayMode,
  ItemsPerPage,
  Locale,
  NotificationMode,
  Theme,
  TimeFormat,
} from "~/zenstack/models";
import {
  Accessibility,
  Asterisk,
  Circle,
  Moon,
  Sun,
  SunMoon,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod/v4";
import { languageNames } from "~/i18n/navigation";
import { colorSchemeForTheme } from "~/utils/theme";
import { clientCookie } from "~/lib/auth/cookieScope";
import { apiFetch } from "~/lib/basePath";

type TimezoneOption = {
  id: string;
  name: string;
};

const FormSchema = z.object({
  name: z.string().trim().optional(),
  theme: z.enum(Theme),
  locale: z.enum(Locale),
  itemsPerPage: z.enum(ItemsPerPage),
  dateFormat: z.enum(DateFormat),
  timeFormat: z.enum(TimeFormat),
  timezone: z.string().min(1),
  notificationMode: z.enum(NotificationMode),
  detailsDisplayMode: z.enum(DetailsDisplayMode),
});

export function InitialPreferencesDialog() {
  const { data: session, update } = useSession();
  const t = useTranslations("home.initialPreferences");
  const tGlobal = useTranslations();
  const tCommon = useTranslations("common");
  const tNotificationsMode = useTranslations(
    "users.profile.notifications.mode"
  );
  const tNotificationDefaultMode = useTranslations(
    "admin.notifications.defaultMode"
  );
  const tUserMenu = useTranslations("userMenu");
  const [isOpen, setIsOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { setTheme } = useTheme();
  const originalThemeRef = useRef<string | undefined>(undefined);

  const sessionUserId = session?.user?.id ?? "";

  const {
    data: userPreferences,
    refetch: refetchPreferences,
    isLoading: isPreferencesLoading,
  } = useClientQueries(schema).userPreferences.useFindFirst(
    {
      where: { userId: sessionUserId },
    },
    { enabled: !!sessionUserId }
  );

  const { mutateAsync: updateUserPreferences } =
    useClientQueries(schema).userPreferences.useUpdate();

  // The IdP owns the name of a SCIM-provisioned user, so the field is offered
  // only to everyone else.
  const { data: currentUser } = useClientQueries(schema).user.useFindUnique(
    {
      where: { id: sessionUserId },
      select: { name: true, scimGivenName: true },
    },
    { enabled: !!sessionUserId }
  );
  const canEditName = !!currentUser && currentUser.scimGivenName == null;
  const currentName = currentUser?.name ?? session?.user?.name ?? "";

  // Guess the user's timezone from the browser so first-time setup is pre-filled
  // with a sensible value instead of UTC. Falls back to UTC when the browser
  // reports a zone we don't offer (or Intl is unavailable).
  const detectedTimezone = useMemo(() => {
    try {
      const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (
        resolved &&
        (typeof (Intl as any).supportedValuesOf !== "function" ||
          (Intl.supportedValuesOf("timeZone") as string[]).includes(resolved))
      ) {
        return resolved;
      }
    } catch {
      // Intl unavailable or timezone resolution failed; fall back to UTC.
    }
    return "Etc/UTC";
  }, []);

  const defaultValues = useMemo(
    () => ({
      name: currentName,
      theme: userPreferences?.theme ?? Theme.Purple,
      locale: userPreferences?.locale ?? Locale.en_US,
      itemsPerPage: userPreferences?.itemsPerPage ?? ItemsPerPage.P10,
      dateFormat: userPreferences?.dateFormat ?? DateFormat.MM_DD_YYYY_DASH,
      timeFormat: userPreferences?.timeFormat ?? TimeFormat.HH_MM_A,
      // Pre-fill the browser-detected zone unless the user already chose one
      // (a stored value other than the untouched "Etc/UTC" default).
      timezone:
        userPreferences?.timezone && userPreferences.timezone !== "Etc/UTC"
          ? userPreferences.timezone
          : detectedTimezone,
      notificationMode:
        userPreferences?.notificationMode ?? NotificationMode.USE_GLOBAL,
      detailsDisplayMode:
        userPreferences?.detailsDisplayMode ?? DetailsDisplayMode.DOCKED,
    }),
    [userPreferences, detectedTimezone, currentName]
  );

  const form = useForm<z.infer<typeof FormSchema>>({
    resolver: standardSchemaResolver(FormSchema),
    defaultValues,
  });

  useEffect(() => {
    form.reset(defaultValues);
  }, [defaultValues, form]);

  // The name field arrives after the dialog has taken focus, so it claims
  // focus itself, once, with the suggested name selected and ready to replace.
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const nameFocusedRef = useRef(false);
  const nameValue = form.watch("name");
  useEffect(() => {
    const input = nameInputRef.current;
    if (!input || nameFocusedRef.current || nameValue !== currentName) return;
    nameFocusedRef.current = true;
    input.focus();
    input.select();
  }, [canEditName, isOpen, nameValue, currentName]);

  // Save the original theme when dialog opens, restore it when closed (unless saved)
  useEffect(() => {
    if (isOpen && originalThemeRef.current === undefined) {
      // Store the current theme preference from user preferences, not the active theme
      originalThemeRef.current =
        userPreferences?.theme?.toLowerCase() ?? "system";
    }
  }, [isOpen, userPreferences?.theme]);

  const shouldShowDialog = useMemo(() => {
    // Only show if we have a fully authenticated session with user data
    if (!session?.user?.id || isPreferencesLoading) {
      return false;
    }
    // Only show if user preferences exist
    if (!userPreferences?.id) {
      return false;
    }
    // Only show if the setup hasn't been completed
    return !userPreferences.hasCompletedInitialPreferencesSetup;
  }, [session?.user?.id, userPreferences, isPreferencesLoading]);

  useEffect(() => {
    if (shouldShowDialog) {
      setIsOpen(true);
    }
  }, [shouldShowDialog]);

  const timezoneOptions = useMemo<TimezoneOption[]>(() => {
    if (
      typeof Intl !== "undefined" &&
      typeof (Intl as any).supportedValuesOf === "function"
    ) {
      return (Intl.supportedValuesOf("timeZone") as string[]).map((tz) => ({
        id: tz,
        name: tz.replace(/_/g, " "),
      }));
    }
    return [
      { id: "Etc/UTC", name: "UTC" },
      { id: "America/New_York", name: "America/New York" },
      { id: "Europe/London", name: "Europe/London" },
    ];
  }, []);

  const fetchTimezoneOptions = async (
    query: string,
    page: number,
    pageSize: number
  ) => {
    const normalizedQuery = query.trim().toLowerCase();
    const filtered = timezoneOptions.filter((option) =>
      option.name.toLowerCase().includes(normalizedQuery)
    );
    const start = page * pageSize;
    const paged = filtered.slice(start, start + pageSize);
    return {
      results: paged,
      total: filtered.length,
    };
  };

  const renderTimezoneOption = (option: TimezoneOption) => option.name;
  const getTimezoneOptionValue = (option: TimezoneOption) => option.id;

  const sampleDate = useMemo(() => new Date(), []);

  const getThemeLabel = (themeName: Theme) =>
    tUserMenu(`themes.${themeName.toLowerCase()}` as any);

  const getThemeIcon = (themeName: Theme) => {
    switch (themeName) {
      case "Light":
        return <Sun className="h-4 w-4 fill-yellow-500" />;
      case "Dark":
        return <Moon className="h-4 w-4 fill-slate-500" />;
      case "System":
        return <SunMoon className="h-4 w-4 fill-blue-500" />;
      case "Green":
        return <Circle className="h-4 w-4 fill-green-500" />;
      case "Orange":
        return <Circle className="h-4 w-4 fill-orange-500" />;
      case "Purple":
        return <Circle className="h-4 w-4 fill-[#8559E9]" />;
      case "Accessible":
        return <Accessibility className="h-4 w-4 text-blue-700" />;
      case "AccessibleDark":
        return <Accessibility className="h-4 w-4 text-blue-400" />;
      default:
        return <Circle className="h-4 w-4" />;
    }
  };

  const getThemeColor = (themeName: Theme) => {
    switch (themeName) {
      case "Light":
        return "text-yellow-500";
      case "Dark":
        return "text-slate-500";
      case "System":
        return "text-blue-500";
      case "Green":
        return "text-green-500";
      case "Orange":
        return "text-orange-500";
      case "Purple":
        return "text-[#8559E9]";
      case "Accessible":
        return "text-blue-700";
      case "AccessibleDark":
        return "text-blue-400";
      default:
        return "";
    }
  };

  const handleThemeChange = useCallback(
    (themeValue: Theme) => {
      const themeLower = themeValue.toLowerCase();

      // Apply theme immediately for preview
      setTheme(themeLower);

      // Manually set the theme class as a fallback to ensure immediate visual feedback
      // next-themes uses class attribute for theming
      if (typeof document !== "undefined") {
        requestAnimationFrame(() => {
          const html = document.documentElement;
          // Remove all theme classes
          html.classList.remove(
            "light",
            "dark",
            "system",
            "green",
            "orange",
            "purple",
            "accessible",
            "accessibledark"
          );
          // Add the new theme class
          html.classList.add(themeLower);
          // Update color scheme for browser native elements
          html.style.colorScheme = colorSchemeForTheme(themeLower);
        });
      }
    },
    [setTheme]
  );

  const getLocaleLabel = (locale: Locale) =>
    languageNames[locale.replace("_", "-")] ?? locale;

  const getNotificationModeLabel = (mode: NotificationMode) => {
    switch (mode) {
      case "USE_GLOBAL":
        return tNotificationsMode("useGlobal");
      case "NONE":
        return tCommon("access.none");
      case "IN_APP":
        return tNotificationDefaultMode("inApp");
      case "IN_APP_EMAIL_IMMEDIATE":
        return tNotificationDefaultMode("inAppEmailImmediate");
      case "IN_APP_EMAIL_DAILY":
        return tNotificationDefaultMode("inAppEmailDaily");
      default:
        return mode;
    }
  };

  const onSubmit = form.handleSubmit(async (data) => {
    if (!userPreferences?.id) {
      return;
    }

    setIsSubmitting(true);
    try {
      // Saved first, so a refused name leaves the dialog open.
      const name = data.name?.trim();
      if (canEditName && name && name !== currentName) {
        const response = await apiFetch(`/api/users/${sessionUserId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        if (!response.ok) {
          throw new Error(`Name update failed with status ${response.status}`);
        }
      }

      const updateData = {
        theme: data.theme,
        locale: data.locale,
        itemsPerPage: data.itemsPerPage,
        dateFormat: data.dateFormat,
        timeFormat: data.timeFormat,
        timezone: data.timezone,
        notificationMode: data.notificationMode,
        detailsDisplayMode: data.detailsDisplayMode,
        hasCompletedInitialPreferencesSetup: true,
      };

      await updateUserPreferences({
        where: { id: userPreferences.id },
        data: updateData,
      });

      // Mark theme as saved so we don't revert it
      originalThemeRef.current = undefined;

      const localeChanged = data.locale !== userPreferences?.locale;

      if (localeChanged) {
        const urlLocale = data.locale.replace("_", "-");
        document.cookie = clientCookie("NEXT_LOCALE", urlLocale, [
          "max-age=31536000",
        ]);
        window.location.reload();
        return;
      }

      // Close BEFORE refetching. The refetch flips
      // hasCompletedInitialPreferencesSetup, which drops this component to
      // null — and a modal that stops rendering never transitions from open
      // to closed, so Radix's close sequence (focus restore, scroll unlock,
      // body pointer-events) is skipped entirely. Closing first lets that run
      // normally; the unmount then lands on an already-closed dialog.
      setIsOpen(false);
      toast.success(t("success"));

      await refetchPreferences();
      await update?.();
    } catch (error) {
      console.error("Failed to update initial preferences:", error);
      toast.error(t("error"));
    } finally {
      setIsSubmitting(false);
    }
  });

  const handleOpenChange = (open: boolean) => {
    if (open) {
      setIsOpen(true);
      return;
    }
    // Accidental dismissal is refused on DialogContent (outside-click), so a
    // close request here is a deliberate one: the X that DialogContent always
    // renders in its corner, or Escape. Route both through the same path as
    // "Keep defaults" rather than dropping them.
    //
    // Dropping them is what made this dialog feel broken: the X rendered,
    // absorbed clicks, and did nothing, while Escape and outside-click were
    // dead too. With the footer below the fold on a short viewport, the only
    // visible way out did nothing and a reload was the only escape — and
    // since nothing was persisted, the dialog came straight back.
    if (isSubmitting) {
      return;
    }
    void handleSkip();
  };

  const handleSkip = async () => {
    if (!userPreferences?.id) {
      return;
    }

    // Restore original theme if user skips
    if (originalThemeRef.current !== undefined) {
      const originalTheme = originalThemeRef.current;
      setTheme(originalTheme);

      // Also manually restore the theme class
      if (typeof document !== "undefined") {
        const html = document.documentElement;
        html.classList.remove(
          "light",
          "dark",
          "system",
          "green",
          "orange",
          "purple",
          "accessible",
          "accessibledark"
        );
        html.classList.add(originalTheme);
        html.style.colorScheme = colorSchemeForTheme(originalTheme);
      }
    }

    setIsSubmitting(true);
    try {
      await updateUserPreferences({
        where: { id: userPreferences.id },
        data: {
          hasCompletedInitialPreferencesSetup: true,
        },
      });
      originalThemeRef.current = undefined;

      // Close before the refetch — same reasoning as the save path above.
      setIsOpen(false);

      await refetchPreferences();
      await update?.();
    } catch (error) {
      console.error("Failed to skip initial preferences:", error);
      toast.error(t("error"));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!shouldShowDialog) {
    return null;
  }

  const itemsPerPageOptions = Object.values(ItemsPerPage);
  const dateFormatOptions = Object.values(DateFormat);
  const timeFormatOptions = Object.values(TimeFormat);
  const themeOptions = Object.values(Theme);
  const localeOptions = Object.values(Locale);
  const notificationModeOptions = Object.values(NotificationMode);
  const detailsDisplayModeOptions = Object.values(DetailsDisplayMode);

  return (
    <Dialog open={isOpen} onOpenChange={handleOpenChange}>
      {/*
        Outside-click stays refused so a stray click on the page behind can't
        drop someone out of first-run setup. The corner X and Escape are
        deliberate gestures and do close (see handleOpenChange) — Escape
        matters most, since it is the one exit that still works if the page
        ever ends up with a pointer-events lock.
      */}
      <DialogContent
        className="max-w-3xl"
        onPointerDownOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form
            onSubmit={onSubmit}
            className="mt-4 space-y-6"
            data-testid="initial-preferences-form"
          >
            {canEditName && (
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{tCommon("name")}</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        ref={(element) => {
                          field.ref(element);
                          nameInputRef.current = element;
                        }}
                        value={field.value ?? ""}
                        autoComplete="name"
                        data-testid="initial-preferences-name-input"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="theme"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center">
                      {tCommon("fields.theme")}
                      <sup>
                        <Asterisk className="h-3 w-3 text-destructive" />
                      </sup>
                    </FormLabel>
                    <FormControl>
                      <Select
                        onValueChange={(value) => {
                          const themeValue = value as Theme;
                          handleThemeChange(themeValue);
                          field.onChange(themeValue);
                        }}
                        value={field.value}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder={tCommon("fields.theme")} />
                        </SelectTrigger>
                        <SelectContent>
                          {themeOptions.map((option) => (
                            <SelectItem
                              key={option}
                              value={option}
                              textValue={getThemeLabel(option)}
                            >
                              <div className="flex items-center gap-2">
                                <span className={getThemeColor(option)}>
                                  {getThemeIcon(option)}
                                </span>
                                {getThemeLabel(option)}
                              </div>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="locale"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center">
                      {tCommon("fields.locale")}
                      <sup>
                        <Asterisk className="h-3 w-3 text-destructive" />
                      </sup>
                    </FormLabel>
                    <FormControl>
                      <Select
                        onValueChange={field.onChange}
                        value={field.value}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder={tCommon("fields.locale")} />
                        </SelectTrigger>
                        <SelectContent>
                          {localeOptions.map((option) => (
                            <SelectItem key={option} value={option}>
                              {getLocaleLabel(option)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="grid gap-4 sm:col-span-2 sm:grid-cols-3">
                <FormField
                  control={form.control}
                  name="dateFormat"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {t("dateFormat")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                      </FormLabel>
                      <FormControl>
                        <Select
                          onValueChange={field.onChange}
                          value={field.value}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder={t("dateFormat")} />
                          </SelectTrigger>
                          <SelectContent>
                            {dateFormatOptions.map((option) => (
                              <SelectItem key={option} value={option}>
                                <DateFormatter
                                  date={sampleDate}
                                  formatString={option}
                                  timezone={form.watch("timezone")}
                                />
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="timeFormat"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {t("timeFormat")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                      </FormLabel>
                      <FormControl>
                        <Select
                          onValueChange={field.onChange}
                          value={field.value}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder={t("timeFormat")} />
                          </SelectTrigger>
                          <SelectContent>
                            {timeFormatOptions.map((option) => (
                              <SelectItem key={option} value={option}>
                                <span className="font-mono">
                                  <DateFormatter
                                    date={sampleDate}
                                    formatString={option}
                                    timezone={form.watch("timezone")}
                                  />
                                </span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="timezone"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center">
                        {tGlobal("common.fields.timezone")}
                        <sup>
                          <Asterisk className="h-3 w-3 text-destructive" />
                        </sup>
                      </FormLabel>
                      <FormControl>
                        <AsyncCombobox<TimezoneOption>
                          value={
                            timezoneOptions.find(
                              (opt) => opt.id === field.value
                            ) ?? null
                          }
                          onValueChange={(option) => {
                            const newValue = option ? option.id : "Etc/UTC";
                            form.setValue("timezone", newValue);
                            field.onChange(newValue);
                          }}
                          fetchOptions={fetchTimezoneOptions}
                          renderOption={renderTimezoneOption}
                          getOptionValue={getTimezoneOptionValue}
                          placeholder={t("timezonePlaceholder")}
                          className="flex w-full"
                          showTotal
                          showUnassigned={false}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="itemsPerPage"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center">
                      {tGlobal("common.fields.itemsPerPage")}
                      <sup>
                        <Asterisk className="h-3 w-3 text-destructive" />
                      </sup>
                    </FormLabel>
                    <FormControl>
                      <Select
                        onValueChange={field.onChange}
                        value={field.value}
                      >
                        <SelectTrigger>
                          <SelectValue
                            placeholder={tGlobal("common.fields.itemsPerPage")}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {itemsPerPageOptions.map((option) => (
                            <SelectItem key={option} value={option}>
                              {option.replace("P", "")}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="notificationMode"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center">
                      {tNotificationsMode("label")}
                      <sup>
                        <Asterisk className="h-3 w-3 text-destructive" />
                      </sup>
                    </FormLabel>
                    <FormControl>
                      <Select
                        onValueChange={field.onChange}
                        value={field.value}
                      >
                        <SelectTrigger>
                          <SelectValue
                            placeholder={tNotificationsMode("label")}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {notificationModeOptions.map((option) => (
                            <SelectItem key={option} value={option}>
                              {getNotificationModeLabel(option)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="detailsDisplayMode"
                render={({ field }) => (
                  <FormItem className="sm:col-span-2">
                    <FormLabel className="flex items-center">
                      {tGlobal("common.fields.detailsDisplayMode")}
                      <sup>
                        <Asterisk className="h-3 w-3 text-destructive" />
                      </sup>
                    </FormLabel>
                    <FormControl>
                      <Select
                        onValueChange={field.onChange}
                        value={field.value}
                      >
                        <SelectTrigger
                          className="sm:w-[calc(50%-0.5rem)]"
                          data-testid="initial-preferences-details-display-mode-select"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {detailsDisplayModeOptions.map((option) => (
                            <SelectItem key={option} value={option}>
                              {option === "NEW_WINDOW"
                                ? tGlobal(
                                    "users.profile.preferences.detailsDisplayMode.newWindow"
                                  )
                                : tGlobal(
                                    "users.profile.preferences.detailsDisplayMode.docked"
                                  )}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <DialogFooter className="flex flex-wrap justify-end gap-2 sm:gap-3">
              <Button
                type="button"
                variant="ghost"
                onClick={handleSkip}
                disabled={isSubmitting}
              >
                {t("skip")}
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting}
                data-testid="initial-preferences-save-button"
              >
                {isSubmitting ? tGlobal("common.actions.saving") : t("save")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
