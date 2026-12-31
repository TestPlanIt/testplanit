"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { Avatar } from "@/components/Avatar";
import { DateFormatter } from "@/components/DateFormatter";
import { EmailCell } from "@/components/EmailDisplay";
import { AccessLevelDisplay } from "@/components/tables/AccessLevelDisplay";
import { GroupListDisplay } from "@/components/tables/GroupListDisplay";
import { UserListDisplay } from "@/components/tables/UserListDisplay";
import { ProjectListDisplay } from "@/components/tables/ProjectListDisplay";
import { getUsersAccessibleProjects } from "~/app/actions/getUserAccessibleProjects";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { AsyncCombobox } from "@/components/ui/async-combobox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { HelpPopover } from "@/components/ui/help-popover";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { UserComments } from "@/components/UserComments";
import { standardSchemaResolver } from "@hookform/resolvers/standard-schema";
import {
  DateFormat,
  DetailsDisplayMode,
  ItemsPerPage,
  Locale,
  Theme,
  TimeFormat,
} from "~/zenstack/models";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Accessibility,
  Asterisk,
  Check,
  Circle,
  Moon,
  PenSquare,
  Sun,
  SunMoon,
  UserLock,
  X,
  BellRing,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import * as React from "react";
import { use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod/v4";
import { UserAssignments } from "~/components/users/UserAssignments";
import { UserAuditLog } from "~/components/users/UserAuditLog";
import { UserTrash } from "~/components/users/UserTrash";
import { SCIM_SCHEMAS } from "~/lib/scim/constants";
import { languageNames } from "~/i18n/navigation";
import { Link, useRouter } from "~/lib/navigation";
import { ApiTokenSettings } from "./ApiTokenSettings";
import { ChangePasswordModal } from "./ChangePasswordModal";
import { EditAvatar } from "./EditAvatar";
import { RemoveAvatar } from "./RemoveAvatar";
import { PasskeySettings } from "./PasskeySettings";
import { TwoFactorSettings } from "./TwoFactorSettings";
import { apiFetch } from "~/lib/basePath";
import { clientCookie } from "~/lib/auth/cookieScope";

interface UserProfileProps {
  params: Promise<{ userId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

interface TimezoneOption {
  id: string;
  name: string;
}

const sampleDate = new Date("2024-05-19T16:20:00");

/** The address a person asked to change to, while its link can be used. */
function pendingEmailOf(
  user:
    | {
        pendingEmail?: string | null;
        pendingEmailExpires?: Date | string | null;
      }
    | null
    | undefined
): string | null {
  if (!user?.pendingEmail || !user.pendingEmailExpires) return null;
  return new Date(user.pendingEmailExpires).getTime() > Date.now()
    ? user.pendingEmail
    : null;
}

const UserProfile: React.FC<UserProfileProps> = ({
  params,
  searchParams: _searchParams,
}) => {
  // Resolve the params and searchParams promises using React's `use`
  const { userId } = use(params);

  const router = useRouter();
  const queryClient = useQueryClient();

  // Resolve this user's effective accessible projects (via roles + group
  // memberships), mirroring the batched table columns. Rendered inline below.
  const { data: accessibleProjects, isLoading: accessibleProjectsLoading } =
    useQuery({
      queryKey: ["user-accessible-projects", userId],
      queryFn: async () => {
        const map = await getUsersAccessibleProjects([userId]);
        return map[userId] ?? [];
      },
    });

  const [isLoading, setIsLoading] = useState(true);
  // The name and email in the header and the Preferences section are edited
  // and saved separately, each with its own form.
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [isSubmittingProfile, setIsSubmittingProfile] = useState(false);
  const [isEditingPreferences, setIsEditingPreferences] = useState(false);
  const [isSubmittingPreferences, setIsSubmittingPreferences] = useState(false);
  const [editAvatarOpen, setEditAvatarOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);

  const ACCORDION_STORAGE_KEY = `user-profile-accordion-${userId}`;
  const DEFAULT_OPEN = [
    "account",
    "assignments",
    "access",
    "preferences",
    "api-tokens",
    "activity",
    "history",
    "mentions",
  ];
  const [openSections, setOpenSections] = useState<string[]>(DEFAULT_OPEN);
  // The saved sections can only be read after mount: the server always renders
  // DEFAULT_OPEN, and the accordion's open items decide which children exist,
  // so reading storage during the first render makes the client tree structurally
  // disagree with the server markup and React discards the hydrated tree.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(ACCORDION_STORAGE_KEY);
      if (saved) setOpenSections(JSON.parse(saved) as string[]);
    } catch {
      // storage unavailable or malformed; keep the defaults
    }
  }, [ACCORDION_STORAGE_KEY]);
  const handleAccordionChange = useCallback(
    (values: string[]) => {
      setOpenSections(values);
      try {
        localStorage.setItem(ACCORDION_STORAGE_KEY, JSON.stringify(values));
      } catch {
        // storage unavailable
      }
    },
    [ACCORDION_STORAGE_KEY]
  );
  const { data: session, update: updateSession } = useSession();
  const t = useTranslations("users.profile");
  const tGlobal = useTranslations();
  const tCommon = useTranslations("common");
  const tEdit = useTranslations("users.profile.edit");
  const tDirectory = useTranslations("users.profile.directory");
  const tUserMenu = useTranslations("userMenu");

  const { data: user, refetch: refetchUser } = useClientQueries(
    schema
  ).user.useFindFirst({
    where: {
      AND: [{ isDeleted: false }, { id: userId }],
    },
    include: {
      role: true,
      groups: true,
      projects: true,
      createdBy: true,
      createdUsers: true,
      userPreferences: true,
      // Use _count instead of loading all records for statistics
      _count: {
        select: {
          createdProjects: { where: { isDeleted: false } },
          createdMilestones: { where: { isDeleted: false } },
          repositoryCases: { where: { isDeleted: false } },
          createdSessions: { where: { isDeleted: false } },
          testRunCreatedBy: { where: { isDeleted: false } },
        },
      },
    },
  });

  // v3 does not apply @map enum translation to nested relation includes, so the
  // nested user.userPreferences.itemsPerPage arrives as the raw DB value ("10")
  // instead of the enum member ("P10"), which then fails the update endpoint's
  // ItemsPerPage validation on save. Fetch userPreferences directly so @map is
  // applied and the form/save use the canonical enum value.
  const { data: mappedPreferences } = useClientQueries(
    schema
  ).userPreferences.useFindUnique({ where: { userId } });

  const isOwnProfile = user?.id === session?.user?.id;
  const pendingEmail = pendingEmailOf(user);
  const isAdmin = session?.user?.access === "ADMIN";
  const isProjectAdmin = session?.user?.access === "PROJECTADMIN";
  // Everything in the private accordion is own-profile/ADMIN only, except the
  // Assignments section, which project admins may also see.
  const canViewPrivateInfo = isOwnProfile || isAdmin;
  const canViewAssignments = canViewPrivateInfo || isProjectAdmin;

  // SCIM-provisioned users have their name + email + active state managed by
  // the IdP. ZenStack denies writes to those columns when scimGivenName is
  // set; the UI mirrors that by disabling the inputs and surfacing a
  // "managed by your IdP" hint instead of letting the user submit something
  // the server will reject.
  const isScimManaged = user?.scimGivenName != null;

  // scimExtensions is partitioned by URN bucket; the IdP-side identity
  // info we want to render lives under the SCIM core (non-writable
  // attrs like title / userType) and enterprise extension URNs.
  const scimExtensions = (user?.scimExtensions ?? null) as Record<
    string,
    unknown
  > | null;
  const scimCore = (scimExtensions?.[SCIM_SCHEMAS.CORE_USER] ?? null) as Record<
    string,
    unknown
  > | null;
  const scimEnterprise = (scimExtensions?.[SCIM_SCHEMAS.ENTERPRISE_USER] ??
    null) as Record<string, unknown> | null;
  const scimManager = (scimEnterprise?.manager ?? null) as Record<
    string,
    unknown
  > | null;
  const scimManagerDisplay =
    (typeof scimManager?.displayName === "string"
      ? scimManager.displayName
      : null) ??
    (typeof scimManager?.value === "string" ? scimManager.value : null);

  // Form schemas for editing
  const ProfileFormSchema = z.object({
    name: z.string().min(1, {
      message: tCommon("errors.nameRequired"),
    }),
    email: z.email().min(1, { message: tCommon("errors.emailRequired") }),
  });

  const PreferencesFormSchema = z.object({
    theme: z.enum(Theme),
    locale: z.enum(Locale),
    itemsPerPage: z.enum(ItemsPerPage),
    dateFormat: z.enum(DateFormat),
    timeFormat: z.enum(TimeFormat),
    timezone: z.string().min(1, { message: tEdit("timezoneRequired") }),
    detailsDisplayMode: z.enum(DetailsDisplayMode),
  });

  const defaultProfileValues = useMemo(
    () => ({
      name: user?.name || "",
      email: user?.email || "",
    }),
    [user?.name, user?.email]
  );

  const defaultPreferencesValues = useMemo(
    () => ({
      theme:
        user?.userPreferences?.theme ??
        session?.user?.preferences?.theme ??
        Theme.Purple,
      locale:
        user?.userPreferences?.locale ??
        session?.user?.preferences?.locale ??
        Locale.en_US,
      itemsPerPage:
        mappedPreferences?.itemsPerPage ??
        session?.user?.preferences?.itemsPerPage ??
        ItemsPerPage.P10,
      dateFormat:
        user?.userPreferences?.dateFormat ??
        session?.user?.preferences?.dateFormat ??
        DateFormat.MM_DD_YYYY_DASH,
      timeFormat:
        user?.userPreferences?.timeFormat ??
        session?.user?.preferences?.timeFormat ??
        TimeFormat.HH_MM_A,
      timezone:
        user?.userPreferences?.timezone ??
        session?.user?.preferences?.timezone ??
        "Etc/UTC",
      detailsDisplayMode:
        user?.userPreferences?.detailsDisplayMode ?? DetailsDisplayMode.DOCKED,
    }),
    [
      user?.userPreferences,
      mappedPreferences?.itemsPerPage,
      session?.user?.preferences,
    ]
  );

  const profileForm = useForm<z.infer<typeof ProfileFormSchema>>({
    resolver: standardSchemaResolver(ProfileFormSchema),
    defaultValues: defaultProfileValues,
  });

  const preferencesForm = useForm<z.infer<typeof PreferencesFormSchema>>({
    resolver: standardSchemaResolver(PreferencesFormSchema),
    defaultValues: defaultPreferencesValues,
  });

  const allTimezoneOptions = useMemo<TimezoneOption[]>(() => {
    let supportedTimezones: string[] = [];
    if (
      typeof Intl !== "undefined" &&
      typeof Intl.supportedValuesOf === "function"
    ) {
      supportedTimezones = Intl.supportedValuesOf("timeZone");
    }
    return supportedTimezones.map((tz) => ({
      id: tz,
      name: tz.replace(/_/g, " "),
    }));
  }, []);

  const fetchTimezoneOptions = async (
    query: string,
    page: number,
    pageSize: number
  ): Promise<{ results: TimezoneOption[]; total: number }> => {
    const lowerQuery = query.toLowerCase();
    const filtered = allTimezoneOptions.filter((opt) =>
      opt.name.toLowerCase().includes(lowerQuery)
    );
    return {
      results: filtered.slice(page * pageSize, (page + 1) * pageSize),
      total: filtered.length,
    };
  };

  const renderTimezoneOption = (option: TimezoneOption) => option.name;
  const getTimezoneOptionValue = (option: TimezoneOption) => option.id;

  // Both forms save through the dedicated update endpoint, which takes any
  // subset of the fields (ZenStack 2.21+ has issues with nested update
  // operations).
  async function patchUser(updateData: Record<string, unknown>) {
    const response = await apiFetch(`/api/users/${userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updateData),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || "Failed to update user");
    }
    const body = (await response.json()) as {
      data?: { pendingEmail?: string | null } | null;
    };
    return body.data ?? null;
  }

  async function onSubmitProfile(data: z.infer<typeof ProfileFormSchema>) {
    setIsSubmittingProfile(true);
    try {
      const updateData: { name?: string; email?: string } = {};

      // Only update name if it has changed AND the user is not SCIM-managed
      // (the SCIM IdP owns name on those rows; the server-side policy
      // denies the write, so omitting it here keeps the rest of the
      // submission from failing on the rejected column).
      if (!isScimManaged && data.name !== user?.name) {
        updateData.name = data.name;
      }

      // Only update email if not SCIM-managed, not SSO-only, AND it has
      // changed. INTERNAL and BOTH users can update their email; SCIM and
      // SSO are owned by the IdP.
      if (
        !isScimManaged &&
        user?.authMethod !== "SSO" &&
        data.email !== user?.email
      ) {
        updateData.email = data.email;
      }

      const hasChanges = Object.keys(updateData).length > 0;
      const saved = hasChanges ? await patchUser(updateData) : null;

      setIsEditingProfile(false);

      if (updateData.email !== undefined && saved?.pendingEmail) {
        toast.success(tGlobal("auth.verifyEmail.toast.resendSuccess.title"), {
          description: tGlobal(
            "auth.verifyEmail.toast.resendSuccess.description"
          ),
          position: "bottom-right",
        });
      }

      if (hasChanges) {
        // Update the session so the new name shows everywhere, then refresh
        // the page's data once edit mode has closed.
        await updateSession();
        void queryClient.refetchQueries();
      }
    } catch (err: any) {
      if (err.message?.includes("Email already exists")) {
        profileForm.setError("email", {
          type: "custom",
          message: tCommon("errors.emailExists"),
        });
      } else if (
        err.message?.includes("Failed to send the confirmation email")
      ) {
        profileForm.setError("email", {
          type: "custom",
          message: tGlobal("auth.verifyEmail.toast.resendError.title"),
        });
        // The other fields of this save are stored.
        await updateSession();
        void queryClient.refetchQueries();
      } else {
        profileForm.setError("root", {
          type: "custom",
          message: tCommon("errors.unknown"),
        });
      }
    } finally {
      // Always reset submitting state, whether success or error
      setIsSubmittingProfile(false);
    }
  }

  async function onSubmitPreferences(
    data: z.infer<typeof PreferencesFormSchema>
  ) {
    setIsSubmittingPreferences(true);
    try {
      // Track if locale changed to know if we need to reload
      const localeChanged = data.locale !== user?.userPreferences?.locale;

      await patchUser({
        userPreferences: {
          theme: data.theme,
          locale: data.locale,
          itemsPerPage: data.itemsPerPage,
          dateFormat: data.dateFormat,
          timeFormat: data.timeFormat,
          timezone: data.timezone,
          detailsDisplayMode: data.detailsDisplayMode,
        },
      });

      setIsEditingPreferences(false);

      // If locale changed, update cookie and reload the page
      if (localeChanged) {
        const urlLocale = data.locale.replace("_", "-");
        document.cookie = clientCookie("NEXT_LOCALE", urlLocale, [
          "max-age=31536000",
        ]);
        window.location.reload();
        return; // Exit early since page will reload
      }

      // Update the session to reflect new preferences (theme, etc.)
      // This ensures the app immediately applies the new settings
      await updateSession();

      // Refetch all queries to refresh UI with updated profile data
      // Run this after closing the edit mode so the UI doesn't stay in submitting state
      void queryClient.refetchQueries();
    } catch {
      preferencesForm.setError("root", {
        type: "custom",
        message: tCommon("errors.unknown"),
      });
    } finally {
      // Always reset submitting state, whether success or error
      setIsSubmittingPreferences(false);
    }
  }

  const handleCancelProfileEdit = () => {
    setIsEditingProfile(false);
    profileForm.reset(defaultProfileValues);
  };

  const handleCancelPreferencesEdit = () => {
    setIsEditingPreferences(false);
    preferencesForm.reset(defaultPreferencesValues);
  };

  const getDetailsDisplayModeLabel = (mode: DetailsDisplayMode) =>
    mode === "NEW_WINDOW"
      ? t("preferences.detailsDisplayMode.newWindow")
      : t("preferences.detailsDisplayMode.docked");

  const getLocaleLabel = (locale: Locale) =>
    languageNames[locale.replace("_", "-")] ?? locale;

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
      default:
        return "";
    }
  };

  const getThemeLabel = (themeName: Theme) => {
    return tUserMenu(`themes.${themeName.toLowerCase()}` as any);
  };

  // Each form is filled once per edit: the user and the session refresh while
  // a form is open, and a refill would replace what has been typed.
  const profileFilledForEditRef = useRef(false);
  useEffect(() => {
    if (!isEditingProfile) {
      profileFilledForEditRef.current = false;
      return;
    }
    if (!user || profileFilledForEditRef.current) return;
    profileFilledForEditRef.current = true;
    profileForm.reset(defaultProfileValues);
  }, [isEditingProfile, defaultProfileValues, profileForm, user]);

  const preferencesFilledForEditRef = useRef(false);
  useEffect(() => {
    if (!isEditingPreferences) {
      preferencesFilledForEditRef.current = false;
      return;
    }
    if (!user || preferencesFilledForEditRef.current) return;
    preferencesFilledForEditRef.current = true;
    preferencesForm.reset(defaultPreferencesValues);
  }, [isEditingPreferences, defaultPreferencesValues, preferencesForm, user]);

  useEffect(() => {
    if (user) {
      if (typeof user !== "string") {
        setIsLoading(false);
      } else {
        router.replace("/404");
      }
    } else if (user === null) {
      router.push("/404");
    }
  }, [user, router, session]);

  if (isLoading || !session) {
    return null;
  }

  if (user)
    user.createdUsers = user.createdUsers.map((user) => ({
      ...user,
      userId: user.id,
    }));

  if (!user?.name && !user?.email && !user?.image) {
    return null;
  }

  // Allow users with NONE access to view their own profile, but not other users' profiles
  const canViewProfile =
    session.user.access !== "NONE" || user?.id === session?.user?.id;

  // Redirect to 404 if user doesn't have permission to view this profile
  if (!canViewProfile) {
    router.push("/404");
    return null;
  }

  // An account without an access level stores no files, a picture included.
  const canChangePicture =
    user?.id === session?.user?.id &&
    Boolean(session.user.access) &&
    session.user.access !== "NONE";

  if (canViewProfile) {
    return (
      <>
        <div className="container mx-auto max-w-6xl space-y-6">
          <Card className="overflow-hidden">
            {/* Header Section with Avatar and Basic Info */}
            <CardHeader className="bg-linear-to-r from-muted/50 to-background">
              <div className="flex flex-col gap-6 sm:flex-row">
                {/* Avatar Section */}
                <div className="relative flex flex-col items-center space-y-4">
                  <div className="relative">
                    <Avatar
                      alt={user.name}
                      image={user.image ?? ""}
                      objectFit="contain"
                      width={160}
                      height={160}
                    />
                    {user.image && user?.id === session?.user?.id && (
                      <div className="absolute -inset-e-2 -top-2">
                        <RemoveAvatar user={user} />
                      </div>
                    )}
                  </div>
                  {canChangePicture && (
                    <>
                      <Button
                        variant="link"
                        data-testid="profile-change-picture-button"
                        onClick={() => setEditAvatarOpen(true)}
                      >
                        {tGlobal("users.avatar.changeProfilePicture")}
                      </Button>
                      {editAvatarOpen && (
                        <EditAvatar
                          user={user}
                          open={editAvatarOpen}
                          onClose={() => setEditAvatarOpen(false)}
                        />
                      )}
                    </>
                  )}
                </div>

                {/* User Info and Actions */}
                <div className="flex-1 space-y-3">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex-1 space-y-2">
                      {!isEditingProfile ? (
                        <>
                          <CardTitle className="text-2xl text-primary">
                            {user.name}
                          </CardTitle>
                          <CardDescription className="text-base">
                            <EmailCell email={user.email} fullWidth />
                          </CardDescription>
                          {pendingEmail && (
                            <div
                              className="flex items-center gap-2 text-sm text-muted-foreground"
                              data-testid="profile-pending-email"
                            >
                              <EmailCell email={pendingEmail} fullWidth />
                              <Badge variant="secondary">
                                {tGlobal("common.status.pending")}
                              </Badge>
                            </div>
                          )}
                        </>
                      ) : (
                        <Form {...profileForm}>
                          <div className="space-y-4">
                            <FormField
                              control={profileForm.control}
                              name="name"
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel className="flex items-center">
                                    {tGlobal("common.name")}
                                    <sup>
                                      <Asterisk className="h-3 w-3 text-destructive" />
                                    </sup>
                                    <HelpPopover helpKey="user.name" />
                                  </FormLabel>
                                  <FormControl>
                                    <Input
                                      {...field}
                                      data-testid="profile-name-input"
                                      disabled={isScimManaged}
                                      className={`text-2xl font-bold ${
                                        isScimManaged ? "opacity-60" : ""
                                      }`}
                                    />
                                  </FormControl>
                                  {isScimManaged && (
                                    <p className="text-sm text-muted-foreground">
                                      {tEdit("nameDisabledForScim")}
                                    </p>
                                  )}
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                            <FormField
                              control={profileForm.control}
                              name="email"
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel className="flex items-center">
                                    {tGlobal("common.fields.email")}
                                    <sup>
                                      <Asterisk className="h-3 w-3 text-destructive" />
                                    </sup>
                                    <HelpPopover helpKey="user.email" />
                                  </FormLabel>
                                  <FormControl>
                                    <Input
                                      {...field}
                                      type="email"
                                      data-testid="profile-email-input"
                                      disabled={
                                        isScimManaged ||
                                        user?.authMethod === "SSO"
                                      }
                                      className={
                                        isScimManaged ||
                                        user?.authMethod === "SSO"
                                          ? "opacity-60"
                                          : ""
                                      }
                                    />
                                  </FormControl>
                                  {isScimManaged ? (
                                    <p className="text-sm text-muted-foreground">
                                      {tEdit("emailDisabledForScim")}
                                    </p>
                                  ) : user?.authMethod === "SSO" ? (
                                    <p className="text-sm text-muted-foreground">
                                      {tEdit("emailDisabledForSso")}
                                    </p>
                                  ) : user?.authMethod === "BOTH" ? (
                                    <p className="text-sm text-muted-foreground">
                                      {tEdit("emailEditableForBoth")}
                                    </p>
                                  ) : null}
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                            {profileForm.formState.errors.root && (
                              <p className="text-sm text-destructive">
                                {profileForm.formState.errors.root.message}
                              </p>
                            )}
                          </div>
                        </Form>
                      )}
                    </div>

                    {user?.id === session?.user?.id && (
                      <div className="flex gap-2">
                        {!isEditingProfile ? (
                          <div className="flex flex-col items-end gap-2">
                            <Button
                              onClick={() => setIsEditingProfile(true)}
                              data-testid="profile-edit-button"
                            >
                              <PenSquare className="h-4 w-4" />
                              {tCommon("actions.edit")}
                            </Button>
                            {(user?.authMethod === "INTERNAL" ||
                              user?.authMethod === "BOTH") && (
                              <>
                                <Button
                                  variant="destructive"
                                  onClick={() => setChangePasswordOpen(true)}
                                >
                                  <UserLock className="h-4 w-4" />
                                  {tCommon("pageTitles.changePassword")}
                                </Button>
                                {changePasswordOpen && (
                                  <ChangePasswordModal
                                    open={changePasswordOpen}
                                    onClose={() => setChangePasswordOpen(false)}
                                  />
                                )}
                              </>
                            )}
                            {user?.authMethod === "INTERNAL" && (
                              <Button
                                variant="outline"
                                onClick={() => router.push("/account/link-sso")}
                              >
                                {tEdit("linkSsoProvider")}
                              </Button>
                            )}
                          </div>
                        ) : (
                          <div className="flex gap-2">
                            <Button
                              variant="outline"
                              onClick={handleCancelProfileEdit}
                              disabled={isSubmittingProfile}
                              data-testid="profile-cancel-button"
                            >
                              <X className="h-4 w-4" />
                              {tCommon("cancel")}
                            </Button>
                            <Button
                              data-testid="profile-submit-button"
                              onClick={profileForm.handleSubmit(
                                onSubmitProfile
                              )}
                              disabled={isSubmittingProfile}
                            >
                              <Check className="h-4 w-4" />
                              {isSubmittingProfile
                                ? tCommon("actions.submitting")
                                : tCommon("actions.submit")}
                            </Button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </CardHeader>

            {/* Private Information Section - own profile or ADMIN; project
                admins get in solely for the Assignments section */}
            {canViewAssignments && (
              <CardContent>
                <div>
                  <Separator className="mb-6" />
                  <Accordion
                    type="multiple"
                    value={openSections}
                    onValueChange={handleAccordionChange}
                    className="w-full"
                  >
                    {/* Account Information */}
                    {canViewPrivateInfo && (
                      <AccordionItem
                        value="account"
                        data-testid="profile-section-account"
                      >
                        <AccordionTrigger className="text-sm font-medium tracking-wide text-muted-foreground uppercase hover:no-underline">
                          {tCommon("fields.account")}
                        </AccordionTrigger>
                        <AccordionContent>
                          <div className="px-4">
                            <div className="space-y-3">
                              <div className="flex items-center justify-between">
                                <span className="text-sm">
                                  {tCommon("fields.systemAccess")}
                                </span>
                                <AccessLevelDisplay accessLevel={user.access} />
                              </div>

                              <Separator className="opacity-50" />

                              <div className="flex items-center justify-between">
                                <span className="text-sm">
                                  {tCommon("fields.authMethod")}
                                </span>
                                <Badge
                                  variant={
                                    user.authMethod === "SSO"
                                      ? "default"
                                      : user.authMethod === "BOTH"
                                        ? "outline"
                                        : "secondary"
                                  }
                                >
                                  {user.authMethod === "INTERNAL" &&
                                    tCommon("auth.internal")}
                                  {user.authMethod === "SSO" &&
                                    tCommon("auth.sso")}
                                  {user.authMethod === "BOTH" &&
                                    tCommon("auth.both")}
                                  {user.authMethod === "SCIM" &&
                                    tCommon("auth.scim")}
                                </Badge>
                              </div>

                              <Separator className="opacity-50" />

                              <div className="flex items-center justify-between">
                                <span className="text-sm">
                                  {tCommon("fields.defaultRole")}
                                </span>
                                <Badge variant="secondary">
                                  {user.role.name}
                                </Badge>
                              </div>

                              <Separator className="opacity-50" />

                              <div className="flex items-center justify-between">
                                <span className="text-sm">
                                  {tCommon("fields.apiUser")}
                                </span>
                                <Switch
                                  disabled
                                  checked={user.isApi}
                                  aria-label={tCommon("fields.apiUser")}
                                />
                              </div>

                              <Separator className="opacity-50" />

                              {/* Two-Factor Authentication Settings */}
                              <TwoFactorSettings
                                userId={user.id}
                                twoFactorEnabled={
                                  user.twoFactorEnabled || false
                                }
                                isOwnProfile={user?.id === session?.user?.id}
                                onUpdate={() => refetchUser()}
                              />

                              {/* Passkeys - for accounts that sign in with their own password */}
                              {(user.authMethod === "INTERNAL" ||
                                user.authMethod === "BOTH") && (
                                <>
                                  <Separator className="opacity-50" />
                                  <PasskeySettings
                                    userId={user.id}
                                    isOwnProfile={
                                      user?.id === session?.user?.id
                                    }
                                    isAdmin={session?.user?.access === "ADMIN"}
                                    twoFactorEnabled={
                                      user.twoFactorEnabled || false
                                    }
                                  />
                                </>
                              )}
                            </div>
                          </div>
                        </AccordionContent>
                      </AccordionItem>
                    )}

                    {/* Assignments — same data as the home page's "Your
                        Assignments" card, compact; visible to the user,
                        project admins, and admins */}
                    <AccordionItem
                      value="assignments"
                      data-testid="profile-section-assignments"
                    >
                      <AccordionTrigger className="text-sm font-medium tracking-wide text-muted-foreground uppercase hover:no-underline">
                        {t("assignments.title")}
                      </AccordionTrigger>
                      <AccordionContent>
                        <div className="px-4">
                          <UserAssignments userId={userId} />
                        </div>
                      </AccordionContent>
                    </AccordionItem>

                    {canViewPrivateInfo && (
                      <>
                        {/* Directory Profile — read-only SCIM identity attrs */}
                        {isScimManaged && (
                          <AccordionItem
                            value="directory"
                            data-testid="profile-section-directory"
                          >
                            <AccordionTrigger className="text-sm font-medium tracking-wide text-muted-foreground uppercase hover:no-underline">
                              {tDirectory("title")}
                            </AccordionTrigger>
                            <AccordionContent>
                              <div className="space-y-3 px-4">
                                <p className="text-sm text-muted-foreground">
                                  {tDirectory("subtitle")}
                                </p>

                                {(() => {
                                  // Render rows only when the IdP actually sent
                                  // a value — empty buckets stay quiet rather
                                  // than show "—" everywhere.
                                  const rows: Array<{
                                    label: string;
                                    value: string;
                                  }> = [];
                                  const pushString = (
                                    label: string,
                                    v: unknown
                                  ): void => {
                                    if (typeof v === "string" && v.length > 0) {
                                      rows.push({ label, value: v });
                                    }
                                  };
                                  pushString(
                                    tDirectory("givenName"),
                                    user.scimGivenName
                                  );
                                  pushString(
                                    tDirectory("familyName"),
                                    user.scimFamilyName
                                  );
                                  pushString(
                                    tDirectory("userName"),
                                    user.scimUserName
                                  );
                                  pushString(
                                    tDirectory("externalId"),
                                    user.scimExternalId
                                  );
                                  pushString(
                                    tCommon("fields.title"),
                                    scimCore?.title
                                  );
                                  pushString(
                                    tDirectory("userType"),
                                    scimCore?.userType
                                  );
                                  pushString(
                                    tDirectory("employeeNumber"),
                                    scimEnterprise?.employeeNumber
                                  );
                                  pushString(
                                    tDirectory("department"),
                                    scimEnterprise?.department
                                  );
                                  pushString(
                                    tDirectory("division"),
                                    scimEnterprise?.division
                                  );
                                  pushString(
                                    tDirectory("organization"),
                                    scimEnterprise?.organization
                                  );
                                  pushString(
                                    tDirectory("costCenter"),
                                    scimEnterprise?.costCenter
                                  );
                                  if (scimManagerDisplay) {
                                    rows.push({
                                      label: tDirectory("manager"),
                                      value: scimManagerDisplay,
                                    });
                                  }

                                  if (rows.length === 0) {
                                    return (
                                      <p className="text-sm text-muted-foreground italic">
                                        {tDirectory("noEnterpriseFields")}
                                      </p>
                                    );
                                  }

                                  return rows.map((row, idx) => (
                                    <React.Fragment key={row.label}>
                                      {idx > 0 && (
                                        <Separator className="opacity-50" />
                                      )}
                                      <div className="flex items-start justify-between gap-4">
                                        <span className="text-sm">
                                          {row.label}
                                        </span>
                                        <span className="text-end text-sm break-all">
                                          {row.value}
                                        </span>
                                      </div>
                                    </React.Fragment>
                                  ));
                                })()}
                              </div>
                            </AccordionContent>
                          </AccordionItem>
                        )}

                        {/* Access — Projects + Groups */}
                        <AccordionItem value="access">
                          <AccordionTrigger className="text-sm font-medium tracking-wide text-muted-foreground uppercase hover:no-underline">
                            {tCommon("fields.access")}
                          </AccordionTrigger>
                          <AccordionContent>
                            <div className="space-y-6 px-4">
                              <div>
                                <h4 className="mb-2 text-sm font-medium tracking-wide text-muted-foreground uppercase">
                                  {tCommon("fields.projects")}
                                </h4>
                                <ProjectListDisplay
                                  usePopover={false}
                                  projects={accessibleProjects ?? []}
                                  isLoading={accessibleProjectsLoading}
                                />
                              </div>
                              <div>
                                <h4 className="mb-2 text-sm font-medium tracking-wide text-muted-foreground uppercase">
                                  {tCommon("fields.groups")}
                                </h4>
                                <GroupListDisplay
                                  groups={user.groups}
                                  usePopover={false}
                                />
                              </div>
                            </div>
                          </AccordionContent>
                        </AccordionItem>

                        {/* User Preferences - if viewing own profile */}
                        {user.userPreferences && (
                          <AccordionItem value="preferences">
                            <AccordionTrigger className="text-sm font-medium tracking-wide text-muted-foreground uppercase hover:no-underline">
                              {t("preferences.title")}
                            </AccordionTrigger>
                            <AccordionContent>
                              {!isEditingPreferences ? (
                                <div className="px-4">
                                  {user?.id === session?.user?.id && (
                                    <div className="flex justify-end pb-3">
                                      <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() =>
                                          setIsEditingPreferences(true)
                                        }
                                        data-testid="preferences-edit-button"
                                      >
                                        <PenSquare className="h-4 w-4" />
                                        {tCommon("actions.edit")}
                                      </Button>
                                    </div>
                                  )}
                                  <div className="grid gap-4 sm:grid-cols-2">
                                    <div className="space-y-3">
                                      <div className="flex items-center justify-between">
                                        <span className="text-sm">
                                          {tCommon("fields.theme")}
                                        </span>
                                        <div className="flex items-center gap-2">
                                          <span
                                            className={getThemeColor(
                                              user.userPreferences.theme
                                            )}
                                          >
                                            {getThemeIcon(
                                              user.userPreferences.theme
                                            )}
                                          </span>
                                          <Badge variant="secondary">
                                            {getThemeLabel(
                                              user.userPreferences.theme
                                            )}
                                          </Badge>
                                        </div>
                                      </div>

                                      <Separator className="opacity-50" />

                                      <div
                                        className="flex items-center justify-between"
                                        data-testid="user-locale-display"
                                      >
                                        <span className="text-sm">
                                          {tCommon("fields.locale")}
                                        </span>
                                        <Badge variant="secondary">
                                          {getLocaleLabel(
                                            user.userPreferences.locale
                                          )}
                                        </Badge>
                                      </div>

                                      <Separator className="opacity-50" />

                                      <div className="flex items-center justify-between">
                                        <span className="text-sm">
                                          {tCommon("fields.itemsPerPage")}
                                        </span>
                                        <Badge variant="outline">
                                          {user.userPreferences.itemsPerPage.replace(
                                            "P",
                                            ""
                                          )}
                                        </Badge>
                                      </div>

                                      <Separator className="opacity-50" />

                                      <div
                                        className="flex items-center justify-between"
                                        data-testid="user-details-display-mode-display"
                                      >
                                        <span className="text-sm">
                                          {tCommon("fields.detailsDisplayMode")}
                                        </span>
                                        <Badge variant="secondary">
                                          {getDetailsDisplayModeLabel(
                                            user.userPreferences
                                              .detailsDisplayMode
                                          )}
                                        </Badge>
                                      </div>
                                    </div>

                                    <div className="space-y-3">
                                      <div className="flex items-center justify-between">
                                        <span className="text-sm">
                                          {tGlobal(
                                            "home.initialPreferences.dateFormat"
                                          )}
                                        </span>
                                        <Badge variant="secondary">
                                          <DateFormatter
                                            date={sampleDate}
                                            formatString={
                                              user.userPreferences.dateFormat
                                            }
                                            timezone={
                                              user.userPreferences.timezone
                                            }
                                            tooltip={false}
                                          />
                                        </Badge>
                                      </div>

                                      <Separator className="opacity-50" />

                                      <div className="flex items-center justify-between">
                                        <span className="text-sm">
                                          {tGlobal(
                                            "home.initialPreferences.timeFormat"
                                          )}
                                        </span>
                                        <Badge variant="secondary">
                                          <DateFormatter
                                            date={sampleDate}
                                            formatString={
                                              user.userPreferences.timeFormat
                                            }
                                            timezone={
                                              user.userPreferences.timezone
                                            }
                                            tooltip={false}
                                          />
                                        </Badge>
                                      </div>

                                      <Separator className="opacity-50" />

                                      <div className="flex items-center justify-between">
                                        <span className="text-sm">
                                          {tCommon("fields.timezone")}
                                        </span>
                                        <span className="text-sm text-muted-foreground">
                                          {user.userPreferences.timezone}
                                        </span>
                                      </div>

                                      <Separator className="opacity-50" />

                                      <div className="flex items-center justify-between">
                                        <span className="text-sm">
                                          {t("preferences.notificationsLabel")}
                                        </span>
                                        <Link
                                          href={`/users/profile/${user.id}/alerts`}
                                          className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
                                          data-testid="profile-preferences-alerts-link"
                                        >
                                          <BellRing className="h-3.5 w-3.5" />
                                          {t("preferences.notificationsMoved")}
                                        </Link>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <Form {...preferencesForm}>
                                  <div className="flex items-center justify-end gap-2 px-4 pb-3">
                                    {preferencesForm.formState.errors.root && (
                                      <p className="me-auto text-sm text-destructive">
                                        {
                                          preferencesForm.formState.errors.root
                                            .message
                                        }
                                      </p>
                                    )}
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={handleCancelPreferencesEdit}
                                      disabled={isSubmittingPreferences}
                                      data-testid="preferences-cancel-button"
                                    >
                                      <X className="h-4 w-4" />
                                      {tCommon("cancel")}
                                    </Button>
                                    <Button
                                      size="sm"
                                      onClick={preferencesForm.handleSubmit(
                                        onSubmitPreferences
                                      )}
                                      disabled={isSubmittingPreferences}
                                      data-testid="preferences-submit-button"
                                    >
                                      <Check className="h-4 w-4" />
                                      {isSubmittingPreferences
                                        ? tCommon("actions.submitting")
                                        : tCommon("actions.submit")}
                                    </Button>
                                  </div>
                                  <div className="grid gap-4 px-4 sm:grid-cols-2">
                                    <FormField
                                      control={preferencesForm.control}
                                      name="theme"
                                      render={({ field }) => (
                                        <FormItem>
                                          <FormLabel className="flex items-center">
                                            {tCommon("fields.theme")}
                                            <sup>
                                              <Asterisk className="h-3 w-3 text-destructive" />
                                            </sup>
                                            <HelpPopover helpKey="user.theme" />
                                          </FormLabel>
                                          <FormControl>
                                            <Select
                                              onValueChange={(value) => {
                                                preferencesForm.setValue(
                                                  "theme",
                                                  value as Theme
                                                );
                                                field.onChange(value);
                                              }}
                                              value={field.value}
                                            >
                                              <SelectTrigger data-testid="profile-theme-select">
                                                <SelectValue
                                                  placeholder={tCommon(
                                                    "fields.theme"
                                                  )}
                                                />
                                              </SelectTrigger>
                                              <SelectContent>
                                                {Object.values(Theme).map(
                                                  (theme) => (
                                                    <SelectItem
                                                      key={theme}
                                                      value={theme}
                                                    >
                                                      <div className="flex items-center gap-2">
                                                        <span
                                                          className={getThemeColor(
                                                            theme
                                                          )}
                                                        >
                                                          {getThemeIcon(theme)}
                                                        </span>
                                                        {getThemeLabel(theme)}
                                                      </div>
                                                    </SelectItem>
                                                  )
                                                )}
                                              </SelectContent>
                                            </Select>
                                          </FormControl>
                                          <FormMessage />
                                        </FormItem>
                                      )}
                                    />

                                    <FormField
                                      control={preferencesForm.control}
                                      name="locale"
                                      render={({ field }) => (
                                        <FormItem data-testid="user-locale-edit">
                                          <FormLabel className="flex items-center">
                                            {tCommon("fields.locale")}
                                            <sup>
                                              <Asterisk className="h-3 w-3 text-destructive" />
                                            </sup>
                                            <HelpPopover helpKey="user.locale" />
                                          </FormLabel>
                                          <FormControl>
                                            <Select
                                              onValueChange={(value) => {
                                                preferencesForm.setValue(
                                                  "locale",
                                                  value as Locale
                                                );
                                                field.onChange(value);
                                              }}
                                              value={field.value}
                                            >
                                              <SelectTrigger data-testid="user-locale-select">
                                                <SelectValue
                                                  placeholder={tCommon(
                                                    "fields.locale"
                                                  )}
                                                />
                                              </SelectTrigger>
                                              <SelectContent>
                                                {Object.values(Locale).map(
                                                  (locale) => (
                                                    <SelectItem
                                                      key={locale}
                                                      value={locale}
                                                    >
                                                      {getLocaleLabel(locale)}
                                                    </SelectItem>
                                                  )
                                                )}
                                              </SelectContent>
                                            </Select>
                                          </FormControl>
                                          <FormMessage />
                                        </FormItem>
                                      )}
                                    />

                                    <FormField
                                      control={preferencesForm.control}
                                      name="itemsPerPage"
                                      render={({ field }) => (
                                        <FormItem>
                                          <FormLabel className="flex items-center">
                                            {tGlobal(
                                              "common.fields.itemsPerPage"
                                            )}
                                            <sup>
                                              <Asterisk className="h-3 w-3 text-destructive" />
                                            </sup>
                                            <HelpPopover helpKey="user.itemsPerPage" />
                                          </FormLabel>
                                          <FormControl>
                                            <Select
                                              onValueChange={(value) => {
                                                preferencesForm.setValue(
                                                  "itemsPerPage",
                                                  value as ItemsPerPage
                                                );
                                                field.onChange(value);
                                              }}
                                              value={field.value}
                                            >
                                              <SelectTrigger>
                                                <SelectValue
                                                  placeholder={tGlobal(
                                                    "common.fields.itemsPerPage"
                                                  )}
                                                />
                                              </SelectTrigger>
                                              <SelectContent>
                                                {Object.values(
                                                  ItemsPerPage
                                                ).map((value) => (
                                                  <SelectItem
                                                    key={value}
                                                    value={value}
                                                  >
                                                    {value.replace("P", "")}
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
                                      control={preferencesForm.control}
                                      name="dateFormat"
                                      render={({ field }) => (
                                        <FormItem>
                                          <FormLabel className="flex items-center">
                                            {tGlobal(
                                              "home.initialPreferences.dateFormat"
                                            )}
                                            <sup>
                                              <Asterisk className="h-3 w-3 text-destructive" />
                                            </sup>
                                            <HelpPopover helpKey="user.dateFormat" />
                                          </FormLabel>
                                          <FormControl>
                                            <Select
                                              onValueChange={(value) => {
                                                preferencesForm.setValue(
                                                  "dateFormat",
                                                  value as DateFormat
                                                );
                                                field.onChange(value);
                                              }}
                                              value={field.value}
                                            >
                                              <SelectTrigger>
                                                <SelectValue
                                                  placeholder={tGlobal(
                                                    "home.initialPreferences.dateFormat"
                                                  )}
                                                />
                                              </SelectTrigger>
                                              <SelectContent>
                                                {Object.values(DateFormat).map(
                                                  (value) => (
                                                    <SelectItem
                                                      key={value}
                                                      value={value}
                                                    >
                                                      <DateFormatter
                                                        date={sampleDate}
                                                        formatString={value}
                                                        timezone={
                                                          session?.user
                                                            ?.preferences
                                                            ?.timezone
                                                        }
                                                        tooltip={false}
                                                      />
                                                    </SelectItem>
                                                  )
                                                )}
                                              </SelectContent>
                                            </Select>
                                          </FormControl>
                                          <FormMessage />
                                        </FormItem>
                                      )}
                                    />

                                    <FormField
                                      control={preferencesForm.control}
                                      name="timeFormat"
                                      render={({ field }) => (
                                        <FormItem>
                                          <FormLabel className="flex items-center">
                                            {tGlobal(
                                              "home.initialPreferences.timeFormat"
                                            )}
                                            <sup>
                                              <Asterisk className="h-3 w-3 text-destructive" />
                                            </sup>
                                            <HelpPopover helpKey="user.timeFormat" />
                                          </FormLabel>
                                          <FormControl>
                                            <Select
                                              onValueChange={(value) => {
                                                preferencesForm.setValue(
                                                  "timeFormat",
                                                  value as TimeFormat
                                                );
                                                field.onChange(value);
                                              }}
                                              value={field.value}
                                            >
                                              <SelectTrigger>
                                                <SelectValue
                                                  placeholder={tGlobal(
                                                    "home.initialPreferences.timeFormat"
                                                  )}
                                                />
                                              </SelectTrigger>
                                              <SelectContent>
                                                {Object.values(TimeFormat).map(
                                                  (format) => (
                                                    <SelectItem
                                                      key={format}
                                                      value={format}
                                                    >
                                                      <DateFormatter
                                                        date={sampleDate}
                                                        formatString={format}
                                                        timezone={
                                                          session?.user
                                                            ?.preferences
                                                            ?.timezone
                                                        }
                                                        tooltip={false}
                                                      />
                                                    </SelectItem>
                                                  )
                                                )}
                                              </SelectContent>
                                            </Select>
                                          </FormControl>
                                          <FormMessage />
                                        </FormItem>
                                      )}
                                    />

                                    <FormField
                                      control={preferencesForm.control}
                                      name="timezone"
                                      render={({ field }) => (
                                        <FormItem>
                                          <FormLabel className="flex items-center">
                                            {tGlobal("common.fields.timezone")}
                                            <sup>
                                              <Asterisk className="h-3 w-3 text-destructive" />
                                            </sup>
                                            <HelpPopover helpKey="user.timezone" />
                                          </FormLabel>
                                          <FormControl>
                                            <AsyncCombobox<TimezoneOption>
                                              value={
                                                allTimezoneOptions.find(
                                                  (opt) =>
                                                    opt.id === field.value
                                                ) || null
                                              }
                                              onValueChange={(
                                                selectedOption: TimezoneOption | null
                                              ) => {
                                                const newValue = selectedOption
                                                  ? selectedOption.id
                                                  : "Etc/UTC";
                                                preferencesForm.setValue(
                                                  "timezone",
                                                  newValue
                                                );
                                                field.onChange(newValue);
                                              }}
                                              fetchOptions={
                                                fetchTimezoneOptions
                                              }
                                              renderOption={
                                                renderTimezoneOption
                                              }
                                              getOptionValue={
                                                getTimezoneOptionValue
                                              }
                                              placeholder={tEdit(
                                                "timezonePlaceholder"
                                              )}
                                              showTotal={true}
                                            />
                                          </FormControl>
                                          <FormMessage />
                                        </FormItem>
                                      )}
                                    />

                                    <FormField
                                      control={preferencesForm.control}
                                      name="detailsDisplayMode"
                                      render={({ field }) => (
                                        <FormItem>
                                          <FormLabel className="flex items-center">
                                            {tCommon(
                                              "fields.detailsDisplayMode"
                                            )}
                                            <sup>
                                              <Asterisk className="h-3 w-3 text-destructive" />
                                            </sup>
                                            <HelpPopover helpKey="user.detailsDisplayMode" />
                                          </FormLabel>
                                          <FormControl>
                                            <Select
                                              onValueChange={(value) => {
                                                preferencesForm.setValue(
                                                  "detailsDisplayMode",
                                                  value as DetailsDisplayMode
                                                );
                                                field.onChange(value);
                                              }}
                                              value={field.value}
                                            >
                                              <SelectTrigger data-testid="profile-details-display-mode-select">
                                                <SelectValue />
                                              </SelectTrigger>
                                              <SelectContent>
                                                {Object.values(
                                                  DetailsDisplayMode
                                                ).map((value) => (
                                                  <SelectItem
                                                    key={value}
                                                    value={value}
                                                  >
                                                    {getDetailsDisplayModeLabel(
                                                      value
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
                                  <p className="px-4 pt-4 text-sm text-muted-foreground">
                                    {t("preferences.notificationsLabel")}
                                    {": "}
                                    <Link
                                      href={`/users/profile/${user.id}/alerts`}
                                      className="font-medium text-primary hover:underline"
                                    >
                                      {t("preferences.notificationsMoved")}
                                    </Link>
                                  </p>
                                </Form>
                              )}
                            </AccordionContent>
                          </AccordionItem>
                        )}

                        {/* API Tokens - Only for own profile and if user has API access */}
                        {user?.id === session?.user?.id && user.isApi && (
                          <AccordionItem value="api-tokens">
                            <AccordionTrigger className="text-sm font-medium tracking-wide text-muted-foreground uppercase hover:no-underline">
                              {tGlobal("admin.menu.apiTokens")}
                            </AccordionTrigger>
                            <AccordionContent>
                              <div className="px-4">
                                <ApiTokenSettings
                                  userId={user.id}
                                  isOwnProfile={user?.id === session?.user?.id}
                                  isAdmin={session.user.access === "ADMIN"}
                                />
                              </div>
                            </AccordionContent>
                          </AccordionItem>
                        )}

                        {/* User Activity Statistics */}
                        <AccordionItem value="activity">
                          <AccordionTrigger className="text-sm font-medium tracking-wide text-muted-foreground uppercase hover:no-underline">
                            {tCommon("fields.activity")}
                          </AccordionTrigger>
                          <AccordionContent>
                            <div className="px-4">
                              <div className="grid gap-3 sm:grid-cols-3">
                                <div className="flex items-center justify-between">
                                  <span className="text-sm">
                                    {tCommon("fields.projects")}{" "}
                                    {tCommon("fields.created")}
                                  </span>
                                  <Badge variant="outline">
                                    {user._count?.createdProjects || 0}
                                  </Badge>
                                </div>

                                <div className="flex items-center justify-between">
                                  <span className="text-sm">
                                    {tCommon("fields.testCases")}{" "}
                                    {tCommon("fields.created")}
                                  </span>
                                  <Badge variant="outline">
                                    {user._count?.repositoryCases || 0}
                                  </Badge>
                                </div>

                                <div className="flex items-center justify-between">
                                  <span className="text-sm">
                                    {tCommon("fields.sessions")}{" "}
                                    {tCommon("fields.created")}
                                  </span>
                                  <Badge variant="outline">
                                    {user._count?.createdSessions || 0}
                                  </Badge>
                                </div>

                                <div className="flex items-center justify-between">
                                  <span className="text-sm">
                                    {tCommon("fields.testRuns")}{" "}
                                    {tCommon("fields.created")}
                                  </span>
                                  <Badge variant="outline">
                                    {user._count?.testRunCreatedBy || 0}
                                  </Badge>
                                </div>

                                <div className="flex items-center justify-between">
                                  <span className="text-sm">
                                    {tCommon("fields.milestones")}{" "}
                                    {tCommon("fields.created")}
                                  </span>
                                  <Badge variant="outline">
                                    {user._count?.createdMilestones || 0}
                                  </Badge>
                                </div>

                                {user.lastActiveAt && (
                                  <div className="flex items-center justify-between">
                                    <span className="text-sm">
                                      {tCommon("fields.lastActive")}
                                    </span>
                                    <span className="text-sm text-muted-foreground">
                                      <DateFormatter
                                        date={user.lastActiveAt}
                                        formatString={
                                          session?.user.preferences
                                            ?.dateFormat &&
                                          session?.user.preferences?.timeFormat
                                            ? `${session.user.preferences.dateFormat} ${session.user.preferences.timeFormat}`
                                            : session?.user.preferences
                                                ?.dateFormat
                                        }
                                        timezone={
                                          session?.user.preferences?.timezone
                                        }
                                      />
                                    </span>
                                  </div>
                                )}
                              </div>
                            </div>
                          </AccordionContent>
                        </AccordionItem>

                        {/* Trash — own profile or admin only: what this user
                            deleted and can still restore themselves */}
                        {canViewPrivateInfo && (
                          <AccordionItem
                            value="trash"
                            data-testid="profile-section-trash"
                          >
                            <AccordionTrigger
                              className="text-sm font-medium tracking-wide text-muted-foreground uppercase hover:no-underline"
                              data-testid="profile-trash-trigger"
                            >
                              {tGlobal("admin.menu.trash")}
                            </AccordionTrigger>
                            <AccordionContent>
                              <div className="px-4">
                                <UserTrash userId={userId} />
                              </div>
                            </AccordionContent>
                          </AccordionItem>
                        )}

                        {/* Audit Log — own profile or admin only */}
                        {(isOwnProfile || isAdmin) && (
                          <AccordionItem value="auditLog">
                            <AccordionTrigger className="text-sm font-medium tracking-wide text-muted-foreground uppercase hover:no-underline">
                              {t("auditLog.title")}
                            </AccordionTrigger>
                            <AccordionContent>
                              <div className="px-4">
                                <UserAuditLog userId={userId} />
                              </div>
                            </AccordionContent>
                          </AccordionItem>
                        )}

                        {/* Account History */}
                        <AccordionItem value="history">
                          <AccordionTrigger className="text-sm font-medium tracking-wide text-muted-foreground uppercase hover:no-underline">
                            {tCommon("fields.accountHistory")}
                          </AccordionTrigger>
                          <AccordionContent>
                            <div className="px-4">
                              <div className="grid gap-4 sm:grid-cols-2">
                                <div className="space-y-3">
                                  <div className="flex items-center justify-between">
                                    <span className="text-sm">
                                      {tCommon("fields.dateCreated")}
                                    </span>
                                    <span className="text-sm text-muted-foreground">
                                      <DateFormatter
                                        date={user.createdAt}
                                        formatString={
                                          session?.user.preferences
                                            ?.dateFormat &&
                                          session?.user.preferences?.timeFormat
                                            ? `${session.user.preferences.dateFormat} ${session.user.preferences.timeFormat}`
                                            : session?.user.preferences
                                                ?.dateFormat
                                        }
                                        timezone={
                                          session?.user.preferences?.timezone
                                        }
                                      />
                                    </span>
                                  </div>

                                  <Separator className="opacity-50" />

                                  <div className="flex items-center justify-between">
                                    <span className="text-sm">
                                      {tCommon("fields.createdBy")}
                                    </span>
                                    <span className="text-sm text-muted-foreground">
                                      {user.createdBy
                                        ? user.createdBy.name
                                        : tCommon("fields.selfRegistered")}
                                    </span>
                                  </div>
                                </div>

                                <div className="space-y-3">
                                  <div className="flex items-center justify-between">
                                    <span className="text-sm">
                                      {tCommon("fields.emailVerified")}
                                    </span>
                                    <span className="text-sm text-muted-foreground">
                                      {user.emailVerified ? (
                                        <DateFormatter
                                          date={user.emailVerified}
                                          formatString={
                                            session?.user.preferences
                                              ?.dateFormat &&
                                            session?.user.preferences
                                              ?.timeFormat
                                              ? `${session.user.preferences.dateFormat} ${session.user.preferences.timeFormat}`
                                              : session?.user.preferences
                                                  ?.dateFormat
                                          }
                                          timezone={
                                            session?.user.preferences?.timezone
                                          }
                                        />
                                      ) : (
                                        tCommon("fields.unverified")
                                      )}
                                    </span>
                                  </div>

                                  <Separator className="opacity-50" />

                                  <div className="flex items-center justify-between">
                                    <span className="text-sm">
                                      {tCommon("fields.usersCreated")}
                                    </span>
                                    <UserListDisplay
                                      filter={{ createdById: userId }}
                                    />
                                  </div>
                                </div>
                              </div>
                            </div>
                          </AccordionContent>
                        </AccordionItem>

                        {/* My Comments - Only for own profile */}
                        {user?.id === session?.user?.id && (
                          <AccordionItem value="mentions">
                            <AccordionTrigger className="text-sm font-medium tracking-wide text-muted-foreground uppercase hover:no-underline">
                              {t("myComments.title")}
                            </AccordionTrigger>
                            <AccordionContent>
                              <div className="px-4">
                                <UserComments userId={userId} />
                              </div>
                            </AccordionContent>
                          </AccordionItem>
                        )}
                      </>
                    )}
                  </Accordion>
                </div>
              </CardContent>
            )}
          </Card>
        </div>
      </>
    );
  }

  return null;
};

export default UserProfile;
