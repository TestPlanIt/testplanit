"use client";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTranslations } from "next-intl";
import { LdapSignInForm } from "./LdapSignInForm";

interface LdapSignInDialogProps {
  /** The directory whose button was clicked; null keeps the dialog closed. */
  provider: { id: string; name: string } | null;
  onClose: () => void;
  /** Called once the session exists, to move on to the app. */
  onSignedIn: () => Promise<void>;
  /** Clears any earlier session before a new sign-in. */
  beforeSignIn?: () => void;
}

/** The username and password form of one LDAP directory, in a dialog. */
export function LdapSignInDialog({
  provider,
  onClose,
  onSignedIn,
  beforeSignIn,
}: LdapSignInDialogProps) {
  const t = useTranslations();

  return (
    <Dialog open={!!provider} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="ldap-signin-dialog">
        <DialogHeader>
          <DialogTitle>
            {t("auth.signin.sso.samlProvider", { name: provider?.name ?? "" })}
          </DialogTitle>
          <DialogDescription>
            {t("auth.signin.ldap.description", { name: provider?.name ?? "" })}
          </DialogDescription>
        </DialogHeader>
        <LdapSignInForm
          layout="dialog"
          providerId={provider?.id}
          onSignedIn={onSignedIn}
          beforeSignIn={beforeSignIn}
          onCancel={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}
