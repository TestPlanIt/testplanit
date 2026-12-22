"use client";

import { useClientQueries } from "@zenstackhq/tanstack-query/react";
import { schema } from "~/zenstack/schema";
import { isUniqueConstraintError } from "~/lib/utils/errors";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Access } from "~/zenstack/models";
import {
  AlertCircle,
  ArrowLeft,
  Asterisk,
  CircleCheck,
  PlugZap,
  Save,
} from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { apiFetch } from "~/lib/basePath";
import type { LdapConnectionTest } from "~/lib/auth/ldapDirectory";
import type { LdapConfigSummary } from "~/lib/auth/ldapSignIn";
import { useRouter } from "~/lib/navigation";

const AccessLevels = [
  { value: Access.NONE, key: "common.access.none" as const },
  { value: Access.USER, key: "common.access.user" as const },
  { value: Access.PROJECTADMIN, key: "common.access.projectAdmin" as const },
  { value: Access.ADMIN, key: "common.access.admin" as const },
];

interface LdapFormData {
  url: string;
  startTls: boolean;
  caCertificate: string;
  bindDn: string;
  bindPassword: string;
  searchBase: string;
  loginAttribute: string;
  userFilter: string;
  emailAttribute: string;
  nameAttribute: string;
  autoProvisionUsers: boolean;
  defaultAccess: Access;
}

const EMPTY_FORM: LdapFormData = {
  url: "",
  startTls: false,
  caCertificate: "",
  bindDn: "",
  bindPassword: "",
  searchBase: "",
  loginAttribute: "uid",
  userFilter: "",
  emailAttribute: "mail",
  nameAttribute: "displayName",
  autoProvisionUsers: false,
  defaultAccess: Access.USER,
};

/** The form as the stored config holds it: every value a string. */
function toStoredConfig(form: LdapFormData): Record<string, string> {
  const config: Record<string, string> = {
    url: form.url.trim(),
    startTls: String(form.startTls && isPlainLdapUrl(form.url)),
    caCertificate: form.caCertificate.trim(),
    bindDn: form.bindDn.trim(),
    searchBase: form.searchBase.trim(),
    loginAttribute: form.loginAttribute.trim(),
    userFilter: form.userFilter.trim(),
    emailAttribute: form.emailAttribute.trim(),
    nameAttribute: form.nameAttribute.trim(),
    autoProvisionUsers: String(form.autoProvisionUsers),
    defaultAccess: form.defaultAccess,
  };
  // A blank password keeps the stored one.
  if (form.bindPassword) config.bindPassword = form.bindPassword;
  return config;
}

const isPlainLdapUrl = (url: string) =>
  url.trim().toLowerCase().startsWith("ldap://");

export default function LdapConfigurationPage() {
  const { data: session } = useSession();
  const router = useRouter();
  const params = useParams();
  const providerId = params.providerId as string;
  const t = useTranslations();
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testUsername, setTestUsername] = useState("");
  const [testResult, setTestResult] = useState<LdapConnectionTest | null>(null);
  const [hasStoredPassword, setHasStoredPassword] = useState(false);
  const [providerName, setProviderName] = useState("");
  const [formData, setFormData] = useState<LdapFormData>(EMPTY_FORM);

  const { data: provider } = useClientQueries(schema).ssoProvider.useFindUnique(
    { where: { id: providerId } }
  );
  const { mutateAsync: updateProvider } =
    useClientQueries(schema).ssoProvider.useUpdate();

  useEffect(() => {
    if (provider?.name) setProviderName(provider.name);
  }, [provider?.name]);

  // The settings come from the admin summary: the config itself is never
  // sent to the browser, and the bind password not at all.
  useEffect(() => {
    if (!provider || provider.type !== "LDAP") return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await apiFetch("/api/admin/sso/config-summary");
        if (!response.ok) return;
        const body = (await response.json()) as {
          providers: Record<string, { ldap?: LdapConfigSummary }>;
        };
        const stored = body.providers?.[providerId]?.ldap;
        if (cancelled || !stored) return;
        setHasStoredPassword(stored.hasBindPassword);
        setFormData((current) => ({
          ...current,
          url: stored.url,
          startTls: stored.startTls,
          caCertificate: stored.caCertificate,
          bindDn: stored.bindDn,
          searchBase: stored.searchBase,
          loginAttribute: stored.loginAttribute,
          userFilter: stored.userFilter,
          emailAttribute: stored.emailAttribute,
          nameAttribute: stored.nameAttribute,
          autoProvisionUsers: stored.autoProvisionUsers,
          defaultAccess: stored.defaultAccess as Access,
        }));
      } catch (error) {
        console.error("Failed to load the LDAP settings:", error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [provider, providerId]);

  if (session?.user?.access !== "ADMIN") {
    return (
      <div className="container mx-auto py-10">
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t("common.errors.permissionDenied")}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  if (!provider || provider.type !== "LDAP") {
    return (
      <div className="container mx-auto py-10">
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t("admin.sso.ldap.invalidProvider")}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const set = <K extends keyof LdapFormData>(key: K, value: LdapFormData[K]) =>
    setFormData((current) => ({ ...current, [key]: value }));

  const handleTest = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      const response = await apiFetch("/api/admin/sso/ldap/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerId,
          config: toStoredConfig(formData),
          username: testUsername.trim() || undefined,
        }),
      });
      if (!response.ok) {
        toast.error(t("admin.sso.messages.updateFailed"));
        return;
      }
      setTestResult((await response.json()) as LdapConnectionTest);
    } catch {
      toast.error(t("admin.sso.messages.updateFailed"));
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async () => {
    if (
      !providerName.trim() ||
      !formData.url.trim() ||
      !formData.searchBase.trim()
    ) {
      toast.error(t("admin.sso.ldap.required"));
      return;
    }
    try {
      setIsSaving(true);
      await updateProvider({
        where: { id: providerId },
        data: { name: providerName.trim(), config: toStoredConfig(formData) },
      });
      toast.success(t("admin.sso.ldap.saved"));
      router.push("/admin/sso");
    } catch (error) {
      toast.error(
        isUniqueConstraintError(error)
          ? t("admin.sso.messages.providerNameExists")
          : t("admin.sso.ldap.saveFailed")
      );
    } finally {
      setIsSaving(false);
    }
  };

  const required = (
    <sup>
      <Asterisk className="h-3 w-3 text-destructive" />
    </sup>
  );
  const hint = (text: string) => (
    <p className="mt-1 text-sm text-muted-foreground">{text}</p>
  );
  // Only what succeeded is listed; the failure below says where it stopped.
  const step = (passed: boolean, text: string) =>
    passed ? (
      <li className="flex items-center gap-2">
        <CircleCheck className="h-4 w-4 shrink-0 text-success" />
        <span>{text}</span>
      </li>
    ) : null;
  const failure =
    testResult?.failure ??
    (testResult?.lookup && !testResult.lookup.ok ? testResult.lookup : null);

  return (
    <div className="container mx-auto py-10">
      <div className="mb-8">
        <Button
          variant="ghost"
          onClick={() => router.push("/admin/sso")}
          className="mb-4"
        >
          <ArrowLeft className="h-4 w-4" />
          {t("admin.sso.samlConfiguration.backButton")}
        </Button>
        <h1 className="text-3xl font-bold" data-testid="ldap-config-title">
          {t("admin.sso.ldap.title")}
        </h1>
        <p className="mt-2 text-muted-foreground">
          {t("admin.sso.ldap.description", { name: provider.name })}
        </p>
      </div>

      <div className="grid gap-6">
        <div
          className="grid gap-6 lg:grid-cols-2 lg:items-start"
          data-testid="ldap-config-columns"
        >
          <div className="grid gap-6">
            <Card>
              <CardHeader>
                <CardTitle>{t("admin.sso.ldap.connection.title")}</CardTitle>
                <CardDescription>
                  {t("admin.sso.ldap.connection.description")}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <Label htmlFor="providerName" className="flex items-center">
                    {t("common.name")}
                    {required}
                  </Label>
                  <Input
                    id="providerName"
                    data-testid="ldap-name"
                    value={providerName}
                    onChange={(e) => setProviderName(e.target.value)}
                  />
                  {hint(t("admin.sso.ldap.nameDescription"))}
                </div>

                <div>
                  <Label htmlFor="ldapUrl" className="flex items-center">
                    {t("admin.sso.ldap.connection.url")}
                    {required}
                  </Label>
                  <Input
                    id="ldapUrl"
                    data-testid="ldap-url"
                    value={formData.url}
                    onChange={(e) => set("url", e.target.value)}
                    placeholder="ldaps://directory.example.com:636"
                  />
                  {hint(t("admin.sso.ldap.connection.urlDescription"))}
                </div>

                {isPlainLdapUrl(formData.url) && (
                  <div>
                    <div className="flex items-center space-x-2">
                      <Switch
                        id="ldapStartTls"
                        data-testid="ldap-starttls"
                        checked={formData.startTls}
                        onCheckedChange={(checked) => set("startTls", checked)}
                      />
                      <Label htmlFor="ldapStartTls">
                        {t("admin.sso.ldap.connection.startTls")}
                      </Label>
                    </div>
                    {hint(t("admin.sso.ldap.connection.startTlsDescription"))}
                  </div>
                )}

                <div>
                  <Label htmlFor="ldapCa">
                    {t("admin.sso.ldap.connection.caCertificate")}
                  </Label>
                  <Textarea
                    id="ldapCa"
                    data-testid="ldap-ca"
                    value={formData.caCertificate}
                    onChange={(e) => set("caCertificate", e.target.value)}
                    placeholder="-----BEGIN CERTIFICATE-----"
                    rows={4}
                    className="font-mono text-xs"
                  />
                  {hint(
                    t("admin.sso.ldap.connection.caCertificateDescription")
                  )}
                </div>

                <div>
                  <Label htmlFor="ldapBindDn">
                    {t("admin.sso.ldap.connection.bindDn")}
                  </Label>
                  <Input
                    id="ldapBindDn"
                    data-testid="ldap-bind-dn"
                    value={formData.bindDn}
                    onChange={(e) => set("bindDn", e.target.value)}
                    placeholder="cn=testplanit,ou=services,dc=example,dc=com"
                  />
                  {hint(t("admin.sso.ldap.connection.bindDnDescription"))}
                </div>

                <div>
                  <Label htmlFor="ldapBindPassword">
                    {t("admin.sso.ldap.connection.bindPassword")}
                  </Label>
                  <Input
                    id="ldapBindPassword"
                    data-testid="ldap-bind-password"
                    type="password"
                    autoComplete="new-password"
                    value={formData.bindPassword}
                    onChange={(e) => set("bindPassword", e.target.value)}
                    placeholder={
                      hasStoredPassword
                        ? t("admin.integrations.config.leaveBlankToKeep")
                        : undefined
                    }
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>
                  {t("admin.sso.samlConfiguration.userProvisioning.title")}
                </CardTitle>
                <CardDescription>
                  {t("admin.sso.ldap.provisioningDescription")}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center space-x-2">
                  <Switch
                    id="ldapAutoProvision"
                    data-testid="ldap-auto-provision"
                    checked={formData.autoProvisionUsers}
                    onCheckedChange={(checked) =>
                      set("autoProvisionUsers", checked)
                    }
                  />
                  <Label htmlFor="ldapAutoProvision">
                    {t(
                      "admin.sso.samlConfiguration.userProvisioning.autoProvision"
                    )}
                  </Label>
                </div>

                <div className="w-full">
                  <Label htmlFor="ldapDefaultAccess">
                    {t(
                      "admin.sso.samlConfiguration.userProvisioning.defaultAccess"
                    )}
                    <select
                      title={t(
                        "admin.sso.samlConfiguration.userProvisioning.defaultAccess"
                      )}
                      id="ldapDefaultAccess"
                      data-testid="ldap-default-access"
                      value={formData.defaultAccess}
                      disabled={!formData.autoProvisionUsers}
                      onChange={(e) =>
                        set("defaultAccess", e.target.value as Access)
                      }
                      className="block w-full max-w-xs rounded-md border border-input bg-background px-3 py-2 disabled:opacity-50"
                    >
                      {AccessLevels.map(({ value, key }) => (
                        <option key={value} value={value}>
                          {t(key)}
                        </option>
                      ))}
                    </select>
                  </Label>
                  {hint(
                    t(
                      "admin.sso.samlConfiguration.userProvisioning.accessDescription"
                    )
                  )}
                </div>
              </CardContent>
            </Card>
          </div>
          <div className="grid gap-6">
            <Card>
              <CardHeader>
                <CardTitle>{t("admin.sso.ldap.search.title")}</CardTitle>
                <CardDescription>
                  {t("admin.sso.ldap.search.description")}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <Label htmlFor="ldapSearchBase" className="flex items-center">
                    {t("admin.sso.ldap.search.searchBase")}
                    {required}
                  </Label>
                  <Input
                    id="ldapSearchBase"
                    data-testid="ldap-search-base"
                    value={formData.searchBase}
                    onChange={(e) => set("searchBase", e.target.value)}
                    placeholder="ou=people,dc=example,dc=com"
                  />
                  {hint(t("admin.sso.ldap.search.searchBaseDescription"))}
                </div>

                <div>
                  <Label htmlFor="ldapLoginAttribute">
                    {t("admin.sso.ldap.search.loginAttribute")}
                  </Label>
                  <Input
                    id="ldapLoginAttribute"
                    data-testid="ldap-login-attribute"
                    value={formData.loginAttribute}
                    onChange={(e) => set("loginAttribute", e.target.value)}
                    placeholder="uid"
                  />
                  {hint(t("admin.sso.ldap.search.loginAttributeDescription"))}
                </div>

                <div>
                  <Label htmlFor="ldapUserFilter">
                    {t("admin.sso.ldap.search.userFilter")}
                  </Label>
                  <Input
                    id="ldapUserFilter"
                    data-testid="ldap-user-filter"
                    value={formData.userFilter}
                    onChange={(e) => set("userFilter", e.target.value)}
                    placeholder="(objectClass=person)"
                  />
                  {hint(t("admin.sso.ldap.search.userFilterDescription"))}
                </div>

                <div>
                  <Label htmlFor="ldapEmailAttribute">
                    {t("admin.sso.samlConfiguration.attributeMapping.email")}
                  </Label>
                  <Input
                    id="ldapEmailAttribute"
                    data-testid="ldap-email-attribute"
                    value={formData.emailAttribute}
                    onChange={(e) => set("emailAttribute", e.target.value)}
                    placeholder="mail"
                  />
                  {hint(t("admin.sso.ldap.search.emailAttributeDescription"))}
                </div>

                <div>
                  <Label htmlFor="ldapNameAttribute">
                    {t(
                      "admin.sso.samlConfiguration.attributeMapping.displayName"
                    )}
                  </Label>
                  <Input
                    id="ldapNameAttribute"
                    data-testid="ldap-name-attribute"
                    value={formData.nameAttribute}
                    onChange={(e) => set("nameAttribute", e.target.value)}
                    placeholder="displayName"
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>{t("admin.sso.ldap.test.title")}</CardTitle>
                <CardDescription>
                  {t("admin.sso.ldap.test.description")}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-64 flex-1">
                    <Label htmlFor="ldapTestUsername">
                      {t("admin.sso.ldap.test.username")}
                    </Label>
                    <Input
                      id="ldapTestUsername"
                      data-testid="ldap-test-username"
                      value={testUsername}
                      onChange={(e) => setTestUsername(e.target.value)}
                      autoComplete="off"
                    />
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleTest}
                    disabled={isTesting}
                    data-testid="ldap-test-button"
                  >
                    <PlugZap className="h-4 w-4" />
                    {isTesting
                      ? t("admin.sso.ldap.test.testing")
                      : t("admin.integrations.testConnection")}
                  </Button>
                </div>

                {testResult && (
                  <div className="space-y-3" data-testid="ldap-test-result">
                    <ul className="space-y-1 text-sm">
                      {step(
                        testResult.connected,
                        t("admin.sso.ldap.test.connected")
                      )}
                      {step(
                        testResult.bound,
                        formData.bindDn.trim()
                          ? t("admin.sso.ldap.test.bound")
                          : t("admin.sso.ldap.test.boundAnonymous")
                      )}
                      {step(
                        testResult.searchBaseFound,
                        t("admin.sso.ldap.test.searchBaseFound")
                      )}
                      {testResult.lookup?.ok &&
                        step(
                          true,
                          t("admin.sso.ldap.test.lookupFound", {
                            dn: testResult.lookup.person.dn,
                          })
                        )}
                      {testResult.lookup?.ok &&
                        step(
                          !!testResult.lookup.person.email,
                          t("admin.sso.ldap.test.lookupEmail", {
                            email: testResult.lookup.person.email ?? "",
                          })
                        )}
                    </ul>
                    {testResult.lookup?.ok &&
                      !testResult.lookup.person.email && (
                        <Alert data-testid="ldap-test-no-email">
                          <AlertCircle className="h-4 w-4" />
                          <AlertDescription>
                            {t("admin.sso.ldap.test.lookupNoEmail")}
                          </AlertDescription>
                        </Alert>
                      )}
                    {failure && (
                      <Alert
                        variant="destructive"
                        data-testid="ldap-test-failure"
                      >
                        <AlertCircle className="h-4 w-4" />
                        <AlertDescription>
                          <p>
                            {t(`admin.sso.ldap.test.failed.${failure.reason}`)}
                          </p>
                          <p className="mt-1 font-mono text-xs break-all">
                            {t("admin.sso.ldap.test.detail", {
                              detail: failure.detail,
                            })}
                          </p>
                        </AlertDescription>
                      </Alert>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>

        <div className="flex justify-end">
          <Button
            onClick={handleSave}
            disabled={isSaving}
            data-testid="ldap-save-button"
          >
            <Save className="h-4 w-4" />
            {isSaving
              ? t("common.actions.saving")
              : t("admin.imports.testmo.mappingSaveConfiguration")}
          </Button>
        </div>
      </div>
    </div>
  );
}
