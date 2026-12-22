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
import { AlertCircle, ArrowLeft, Asterisk, Save } from "lucide-react";
import { useSession } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useRouter } from "~/lib/navigation";
import { withBasePath } from "~/lib/basePath";

// Get all Access enum values dynamically with their translation keys
const AccessLevels = [
  { value: Access.NONE, key: "common.access.none" as const },
  { value: Access.USER, key: "common.access.user" as const },
  { value: Access.PROJECTADMIN, key: "common.access.projectAdmin" as const },
  { value: Access.ADMIN, key: "common.access.admin" as const },
];

interface SamlFormData {
  entryPoint: string;
  issuer: string;
  cert: string;
  callbackUrl: string;
  logoutUrl: string;
  wantAssertionsSigned: boolean;
  wantAuthnResponseSigned: boolean;
  autoProvisionUsers: boolean;
  defaultAccess: Access;
  attributeMapping: {
    email: string;
    name: string;
    id: string;
    firstName?: string;
    lastName?: string;
    groups?: string;
  };
}

export default function SAMLConfigurationPage() {
  const { data: session } = useSession();
  const router = useRouter();
  const params = useParams();
  const providerId = params.providerId as string;
  const t = useTranslations();
  const [isSaving, setIsSaving] = useState(false);

  const { data: provider } = useClientQueries(schema).ssoProvider.useFindUnique(
    {
      where: { id: providerId },
    }
  );

  const { data: samlConfig } = useClientQueries(
    schema
  ).samlConfiguration.useFindUnique({
    where: { providerId: providerId },
  });

  const { mutateAsync: updateProvider } =
    useClientQueries(schema).ssoProvider.useUpdate();
  const { mutateAsync: createSamlConfig } =
    useClientQueries(schema).samlConfiguration.useCreate();
  const { mutateAsync: updateSamlConfig } =
    useClientQueries(schema).samlConfiguration.useUpdate();

  // The provider name labels the button on the sign-in page, so with several
  // SAML providers it has to be editable here.
  const [providerName, setProviderName] = useState("");

  const [formData, setFormData] = useState<SamlFormData>({
    entryPoint: "",
    issuer: "",
    cert: "",
    callbackUrl: "",
    logoutUrl: "",
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    autoProvisionUsers: true,
    defaultAccess: Access.USER,
    attributeMapping: {
      email: "email",
      name: "name",
      id: "nameID",
      firstName: "givenName",
      lastName: "surname",
      groups: "groups",
    },
  });

  useEffect(() => {
    if (provider) {
      setProviderName(provider.name);
    }
  }, [provider]);

  useEffect(() => {
    if (samlConfig) {
      const mapping = samlConfig.attributeMapping as any;
      setFormData({
        entryPoint: samlConfig.entryPoint,
        issuer: samlConfig.issuer,
        cert: samlConfig.cert,
        callbackUrl: samlConfig.callbackUrl,
        logoutUrl: samlConfig.logoutUrl || "",
        wantAssertionsSigned: samlConfig.wantAssertionsSigned ?? true,
        wantAuthnResponseSigned: samlConfig.wantAuthnResponseSigned ?? false,
        autoProvisionUsers: samlConfig.autoProvisionUsers,
        defaultAccess: samlConfig.defaultAccess || Access.USER,
        attributeMapping: {
          email: mapping.email || "email",
          name: mapping.name || "name",
          id: mapping.id || "nameID",
          firstName: mapping.firstName || "givenName",
          lastName: mapping.lastName || "surname",
          groups: mapping.groups || "groups",
        },
      });
    } else if (typeof window !== "undefined") {
      // Set default callback URL
      setFormData((prev) => ({
        ...prev,
        callbackUrl: `${window.location.origin}${withBasePath("/api/auth/callback/saml")}`,
      }));
    }
  }, [samlConfig]);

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

  if (!provider || provider.type !== "SAML") {
    return (
      <div className="container mx-auto py-10">
        <Alert>
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t("admin.sso.errors.invalidProvider")}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const handleSave = async () => {
    if (
      !providerName.trim() ||
      !formData.entryPoint ||
      !formData.issuer ||
      !formData.cert ||
      !formData.callbackUrl
    ) {
      toast.error(t("admin.sso.dialogs.saml.validation.allRequired"));
      return;
    }

    try {
      setIsSaving(true);

      // Rename first: SsoProvider.name is unique, so a clash must stop the
      // save before the configuration is written.
      if (providerName.trim() !== provider.name) {
        try {
          await updateProvider({
            where: { id: providerId },
            data: { name: providerName.trim() },
          });
        } catch (error) {
          if (isUniqueConstraintError(error)) {
            toast.error(t("admin.sso.messages.providerNameExists"));
          } else {
            toast.error(t("admin.sso.messages.configSaveFailed"));
          }
          return;
        }
      }

      const data = {
        entryPoint: formData.entryPoint,
        issuer: formData.issuer,
        cert: formData.cert,
        callbackUrl: formData.callbackUrl,
        logoutUrl: formData.logoutUrl || null,
        wantAssertionsSigned: formData.wantAssertionsSigned,
        wantAuthnResponseSigned: formData.wantAuthnResponseSigned,
        autoProvisionUsers: formData.autoProvisionUsers,
        defaultAccess: formData.defaultAccess,
        attributeMapping: formData.attributeMapping,
      };

      if (samlConfig) {
        await updateSamlConfig({
          where: { id: samlConfig.id },
          data,
        });
        toast.success(t("admin.sso.messages.configUpdated"));
      } else {
        await createSamlConfig({
          data: {
            ...data,
            providerId: providerId,
          },
        });
        toast.success(t("admin.sso.messages.configCreated"));
      }

      router.push("/admin/sso");
    } catch {
      toast.error(t("admin.sso.messages.configSaveFailed"));
    } finally {
      setIsSaving(false);
    }
  };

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
        <h1 className="text-3xl font-bold">
          {t("admin.sso.samlConfiguration.title")}
        </h1>
        <p className="mt-2 text-muted-foreground">
          {t("admin.sso.samlConfiguration.description", {
            name: provider.name,
          })}
        </p>
      </div>

      <div className="grid gap-6">
        <div
          className="grid gap-6 lg:grid-cols-2 lg:items-start"
          data-testid="saml-config-columns"
        >
          <Card>
            <CardHeader>
              <CardTitle>
                {t("admin.sso.samlConfiguration.samlSettings.title")}
              </CardTitle>
              <CardDescription>
                {t("admin.sso.samlConfiguration.samlSettings.description")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label htmlFor="providerName" className="flex items-center">
                  {t("common.name")}
                  <sup>
                    <Asterisk className="h-3 w-3 text-destructive" />
                  </sup>
                </Label>
                <Input
                  id="providerName"
                  value={providerName}
                  onChange={(e) => setProviderName(e.target.value)}
                  placeholder="Okta"
                />
                <p className="mt-1 text-sm text-muted-foreground">
                  {t(
                    "admin.sso.samlConfiguration.samlSettings.providerNameDescription"
                  )}
                </p>
              </div>

              <div>
                <Label htmlFor="entryPoint" className="flex items-center">
                  {t("admin.sso.samlConfiguration.samlSettings.ssoUrl")}
                  <sup>
                    <Asterisk className="h-3 w-3 text-destructive" />
                  </sup>
                </Label>
                <Input
                  id="entryPoint"
                  value={formData.entryPoint}
                  onChange={(e) =>
                    setFormData({ ...formData, entryPoint: e.target.value })
                  }
                  placeholder="https://idp.example.com/sso/saml"
                />
              </div>

              <div>
                <Label htmlFor="issuer" className="flex items-center">
                  {t("admin.sso.samlConfiguration.samlSettings.entityId")}
                  <sup>
                    <Asterisk className="h-3 w-3 text-destructive" />
                  </sup>
                </Label>
                <Input
                  id="issuer"
                  value={formData.issuer}
                  onChange={(e) =>
                    setFormData({ ...formData, issuer: e.target.value })
                  }
                  placeholder="https://yourapp.com"
                />
              </div>

              <div>
                <Label htmlFor="cert" className="flex items-center">
                  {t("admin.sso.samlConfiguration.samlSettings.certificate")}
                  <sup>
                    <Asterisk className="h-3 w-3 text-destructive" />
                  </sup>
                </Label>
                <Textarea
                  id="cert"
                  value={formData.cert}
                  onChange={(e) =>
                    setFormData({ ...formData, cert: e.target.value })
                  }
                  placeholder={`-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----`}
                  rows={10}
                />
              </div>

              <div>
                <Label htmlFor="callbackUrl">
                  {t("admin.sso.samlConfiguration.samlSettings.callbackUrl")}
                </Label>
                <Input
                  id="callbackUrl"
                  value={formData.callbackUrl}
                  onChange={(e) =>
                    setFormData({ ...formData, callbackUrl: e.target.value })
                  }
                  placeholder="https://yourapp.com/api/auth/callback/saml"
                  readOnly
                />
              </div>

              <div>
                <Label htmlFor="logoutUrl">
                  {t("admin.sso.samlConfiguration.samlSettings.logoutUrl")}
                </Label>
                <Input
                  id="logoutUrl"
                  value={formData.logoutUrl}
                  onChange={(e) =>
                    setFormData({ ...formData, logoutUrl: e.target.value })
                  }
                  placeholder="https://idp.example.com/logout"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center space-x-2">
                  <Switch
                    id="wantAssertionsSigned"
                    checked={formData.wantAssertionsSigned}
                    onCheckedChange={(checked) =>
                      setFormData({
                        ...formData,
                        wantAssertionsSigned: checked,
                      })
                    }
                  />
                  <Label htmlFor="wantAssertionsSigned">
                    {t(
                      "admin.sso.samlConfiguration.samlSettings.wantAssertionsSigned"
                    )}
                  </Label>
                </div>
                <p className="text-sm text-muted-foreground">
                  {t(
                    "admin.sso.samlConfiguration.samlSettings.wantAssertionsSignedDescription"
                  )}
                </p>
              </div>

              <div className="space-y-2">
                <div className="flex items-center space-x-2">
                  <Switch
                    id="wantAuthnResponseSigned"
                    checked={formData.wantAuthnResponseSigned}
                    onCheckedChange={(checked) =>
                      setFormData({
                        ...formData,
                        wantAuthnResponseSigned: checked,
                      })
                    }
                  />
                  <Label htmlFor="wantAuthnResponseSigned">
                    {t(
                      "admin.sso.samlConfiguration.samlSettings.wantAuthnResponseSigned"
                    )}
                  </Label>
                </div>
                <p className="text-sm text-muted-foreground">
                  {t(
                    "admin.sso.samlConfiguration.samlSettings.wantAuthnResponseSignedDescription"
                  )}
                </p>
              </div>

              <div className="border-t pt-4 text-sm text-muted-foreground">
                <p>{t("admin.sso.dialogs.saml.instructions.title")}</p>
                <ol className="ms-4 list-decimal space-y-1">
                  <li>{t("admin.sso.dialogs.saml.instructions.step1")}</li>
                  <li>{t("admin.sso.dialogs.saml.instructions.step2")}</li>
                  <li>{t("admin.sso.dialogs.saml.instructions.step3")}</li>
                  <li>
                    {t("admin.sso.dialogs.saml.instructions.step4")}{" "}
                    <code className="rounded bg-muted px-1">
                      {formData.callbackUrl}
                    </code>
                  </li>
                </ol>
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-6">
            <Card>
              <CardHeader>
                <CardTitle>
                  {t("admin.sso.samlConfiguration.userProvisioning.title")}
                </CardTitle>
                <CardDescription>
                  {t(
                    "admin.sso.samlConfiguration.userProvisioning.description"
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center space-x-2">
                  <Switch
                    id="autoProvision"
                    checked={formData.autoProvisionUsers}
                    onCheckedChange={(checked) =>
                      setFormData({ ...formData, autoProvisionUsers: checked })
                    }
                  />
                  <Label htmlFor="autoProvision">
                    {t(
                      "admin.sso.samlConfiguration.userProvisioning.autoProvision"
                    )}
                  </Label>
                </div>

                <div className="w-full">
                  <Label htmlFor="defaultAccess">
                    {t(
                      "admin.sso.samlConfiguration.userProvisioning.defaultAccess"
                    )}
                    <select
                      title={t(
                        "admin.sso.samlConfiguration.userProvisioning.defaultAccess"
                      )}
                      id="defaultAccess"
                      value={formData.defaultAccess}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          defaultAccess: e.target.value as Access,
                        })
                      }
                      className="block w-full max-w-xs rounded-md border border-input bg-background px-3 py-2"
                    >
                      {AccessLevels.map(({ value, key }) => (
                        <option key={value} value={value}>
                          {t(key)}
                        </option>
                      ))}
                    </select>
                  </Label>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t(
                      "admin.sso.samlConfiguration.userProvisioning.accessDescription"
                    )}
                  </p>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>
                  {t("admin.sso.samlConfiguration.attributeMapping.title")}
                </CardTitle>
                <CardDescription>
                  {t(
                    "admin.sso.samlConfiguration.attributeMapping.description"
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <Label htmlFor="attrEmail">
                    {t("admin.sso.samlConfiguration.attributeMapping.email")}
                  </Label>
                  <Input
                    id="attrEmail"
                    value={formData.attributeMapping.email}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        attributeMapping: {
                          ...formData.attributeMapping,
                          email: e.target.value,
                        },
                      })
                    }
                    placeholder="email"
                  />
                </div>

                <div>
                  <Label htmlFor="attrName">
                    {t(
                      "admin.sso.samlConfiguration.attributeMapping.displayName"
                    )}
                  </Label>
                  <Input
                    id="attrName"
                    value={formData.attributeMapping.name}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        attributeMapping: {
                          ...formData.attributeMapping,
                          name: e.target.value,
                        },
                      })
                    }
                    placeholder="name"
                  />
                </div>

                <div>
                  <Label htmlFor="attrId">
                    {t("admin.sso.samlConfiguration.attributeMapping.userId")}
                  </Label>
                  <Input
                    id="attrId"
                    value={formData.attributeMapping.id}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        attributeMapping: {
                          ...formData.attributeMapping,
                          id: e.target.value,
                        },
                      })
                    }
                    placeholder="nameID"
                  />
                </div>

                <div>
                  <Label htmlFor="attrFirstName">
                    {t(
                      "admin.sso.samlConfiguration.attributeMapping.firstName"
                    )}
                  </Label>
                  <Input
                    id="attrFirstName"
                    value={formData.attributeMapping.firstName || ""}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        attributeMapping: {
                          ...formData.attributeMapping,
                          firstName: e.target.value,
                        },
                      })
                    }
                    placeholder="givenName"
                  />
                </div>

                <div>
                  <Label htmlFor="attrLastName">
                    {t("admin.sso.samlConfiguration.attributeMapping.lastName")}
                  </Label>
                  <Input
                    id="attrLastName"
                    value={formData.attributeMapping.lastName || ""}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        attributeMapping: {
                          ...formData.attributeMapping,
                          lastName: e.target.value,
                        },
                      })
                    }
                    placeholder="surname"
                  />
                </div>

                <div>
                  <Label htmlFor="attrGroups">
                    {t("admin.sso.samlConfiguration.attributeMapping.groups")}
                  </Label>
                  <Input
                    id="attrGroups"
                    value={formData.attributeMapping.groups || ""}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        attributeMapping: {
                          ...formData.attributeMapping,
                          groups: e.target.value,
                        },
                      })
                    }
                    placeholder="groups"
                  />
                </div>
              </CardContent>
            </Card>
          </div>
        </div>

        <div className="flex justify-end">
          <Button onClick={handleSave} disabled={isSaving}>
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
