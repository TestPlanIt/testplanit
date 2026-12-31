---
sidebar_label: 'Authentication'
title: Single Sign-On (SSO)
description: Configure and manage SSO authentication for your TestPlanIt instance
---

# Single Sign-On (SSO)

TestPlanIt supports multiple Single Sign-On (SSO) authentication methods to provide secure and convenient access for your users. This guide covers the configuration and management of SSO providers and their effects on the authentication flow.

SSO provider configuration lives at **Admin → Authentication → Authentication** (`/admin/sso`). Sign-in enforcement (Force SSO, Require 2FA) lives at **Admin → Authentication → Security** (`/admin/security`) — see [Security Settings](./security-settings.md). SCIM 2.0 provisioning and group role mapping live at **Admin → Authentication → SCIM Provisioning** (`/admin/scim`) — see [SCIM Provisioning](./scim.md).

## Supported SSO Providers

TestPlanIt currently supports the following SSO providers:

### Google OAuth

- Uses OAuth 2.0 for authentication with Google accounts
- Requires configuration of Google Cloud Console credentials
- Automatically provisions users on first login

### Apple Sign In

- Uses Sign In with Apple for authentication with Apple IDs
- Provides enhanced privacy with Hide My Email feature
- Requires Apple Developer account and configuration
- Automatically provisions users on first login

### Magic Link Authentication

- Passwordless email-based authentication
- No password required - users receive a secure link via email
- Simple and secure authentication method
- Requires email server configuration (SMTP)
- Enabled by default
- Automatically provisions users on first login

### Microsoft (Azure AD)

- Uses OAuth 2.0 for authentication with Microsoft / Azure Active Directory accounts
- Supports single-tenant or multi-tenant configurations
- Requires an Azure AD app registration
- Automatically provisions users on first login

### SAML 2.0

- Supports any SAML 2.0 compliant identity provider
- Compatible with popular providers like Okta, Azure AD, OneLogin, etc.
- Flexible configuration for enterprise requirements
- Several SAML providers can run side by side, each with its own configuration and its own button on the sign-in page

### LDAP Directory

- Signs users in with their directory username and password, against Microsoft Active Directory, OpenLDAP or another LDAP v3 directory
- The connection is always encrypted (LDAPS or StartTLS), and the server's certificate is always verified
- Several directories can run side by side, each with its own configuration and its own button on the sign-in page
- Optionally creates the TestPlanIt account at a person's first sign-in

## SSO Configuration

### Accessing SSO Settings

SSO configuration is available to administrators at `/admin/sso`.

### Sign-in enforcement

The Force SSO toggle and the two Require 2FA toggles are in the **Sign-in Enforcement** section on the Security page (`/admin/security`). See [Security Settings → Sign-in Enforcement](./security-settings.md#sign-in-enforcement) for the full details on Force SSO behavior.

### Provider toggles

#### SAML Provider

Each SAML provider gets its own row, with its own toggle. A provider must be configured before it can be enabled, and only enabled, configured providers appear on the sign-in page.

#### LDAP Directory

Each LDAP directory gets its own row, marked **LDAP**, with its own toggle. Fill in its settings before enabling it; only enabled directories appear on the sign-in page. See [LDAP Configuration](#ldap-configuration).

#### Apple Sign In

Toggle to enable/disable Apple Sign In authentication. When enabled, users can sign in using their Apple ID.

**Prerequisites:**

- Apple Developer account with Sign In with Apple capability
- Service ID configured for your web application
- Sign In with Apple private key
- Configuration through the Admin UI or environment variables

**Setup Steps:**

1. Go to the [Apple Developer Portal](https://developer.apple.com/)
2. Create a Service ID for your web application:
   - Navigate to "Certificates, Identifiers & Profiles"
   - Select "Identifiers" and create a new Service ID
   - Enable "Sign In with Apple" capability
   - Configure your domain and return URL
3. Create a Sign In with Apple Key:
   - Go to "Keys" section
   - Create a new key with "Sign In with Apple" enabled
   - Download the .p8 private key file (save this securely)
   - Note the Key ID
4. Configure in TestPlanIt:
   - Go to `/admin/sso` and click "Configure" next to Apple Sign In
   - Enter your Service ID (e.g., `com.example.testplanit`)
   - Enter your Team ID (10-character identifier)
   - Enter your Key ID (10-character identifier)
   - Paste the contents of your .p8 private key file
   - Save the configuration
5. Set the redirect URL in Apple Developer Portal:
   - Return URL: `https://your-domain.com/api/auth/callback/apple`
6. Enable Apple Sign In by toggling the switch

**Alternative: Environment Variable Configuration**

For deployment automation, you can also configure Apple Sign In via environment variables:

```bash
APPLE_CLIENT_ID=com.example.testplanit
APPLE_TEAM_ID=XXXXXXXXXX
APPLE_KEY_ID=YYYYYYYYYY
APPLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----
...your private key content...
-----END PRIVATE KEY-----"
```

#### Magic Link Authentication

Toggle to enable/disable Magic Link authentication. When enabled, users can sign in by receiving a secure link via email, eliminating the need for passwords.

**Prerequisites:**

- Email server (SMTP) must be configured
- Email server credentials and settings are required
- Magic Link is **enabled by default** when email server is configured

**Setup Steps:**

1. Configure email server settings via environment variables:

   ```bash
   EMAIL_SERVER_HOST=smtp.example.com
   EMAIL_SERVER_PORT=587
   EMAIL_SERVER_USER=your-smtp-username
   EMAIL_SERVER_PASSWORD=your-smtp-password
   EMAIL_FROM=noreply@example.com
   ```

2. In TestPlanIt, go to `/admin/sso`
3. The Magic Link option will show as "Configured" if email settings are present
4. Toggle the switch to enable/disable Magic Link authentication

**How It Works:**

1. User clicks "Sign in with Magic Link" on the sign-in page
2. User enters their email address
3. System sends a secure link to the provided email
4. User clicks the link in their email
5. User is automatically signed in
6. Links expire after use or after a set time period for security

By default the link is device-bound: it signs you in only in the browser that requested it, and opening it anywhere else shows a code to enter in that browser. See [Device-Bound Magic Link Sign-In](./passwordless-sign-in.md).

**Benefits:**

- **Passwordless**: No passwords to remember or manage
- **Secure**: Links are single-use and time-limited
- **Simple**: Easy for users to understand and use
- **Accessible**: Works for all users with email access

**Security Considerations:**

- Magic links are single-use only
- Links expire after a set time period
- Email server must be properly secured (use TLS/SSL)
- Consider enabling email domain restrictions for additional security

:::tip
Magic Link authentication is ideal for users who prefer a password-free experience or for organizations that want to simplify the sign-in process while maintaining security.
:::

#### Passkeys

Toggle to enable/disable [passkey](./passkeys.md) sign-in. It is on by default. When enabled, users with a password can add passkeys to their profile and sign in with their device's fingerprint, face or PIN.

- The row shows **Configured** when the application is served over HTTPS or on `localhost`, which passkeys require. There is nothing else to set up.
- When disabled, the **Sign in with a passkey** button is hidden, passkey sign-ins are refused, and users cannot add passkeys. Existing passkeys are kept and work again when the toggle is turned back on.
- The toggle is locked off while **Force SSO Login** is on.

#### Enable Google OAuth

Toggle to enable/disable Google OAuth authentication. When enabled, users can sign in using their Google accounts.

**Prerequisites:**

- Google OAuth credentials must be configured through the Admin UI
- Click the "Configure" button next to Google OAuth to set up Client ID and Client Secret
- Create a Google Cloud Project and obtain OAuth 2.0 credentials from the Google Cloud Console

**Setup Steps:**

1. Go to the [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project or select an existing one
3. Enable the Google+ API (if required)
4. Go to "Credentials" and create an "OAuth 2.0 Client ID"
5. Set authorized redirect URIs to: `https://your-domain.com/api/auth/callback/google`
6. Copy the Client ID and Client Secret
7. In TestPlanIt, go to `/admin/sso` and click "Configure" next to Google OAuth
8. Enter your Client ID and Client Secret
9. Enable Google OAuth by toggling the switch

#### Microsoft (Azure AD)

Toggle to enable/disable Microsoft / Azure AD authentication. When enabled, users can sign in using their Microsoft accounts.

**Prerequisites:**

- An Azure Active Directory tenant
- An app registration in the Azure Portal
- Client ID and Client Secret from the app registration

**Setup Steps:**

1. Go to the [Azure Portal](https://portal.azure.com/)
2. Navigate to **Azure Active Directory > App registrations > New registration**
3. Set the redirect URI to: `https://your-domain.com/api/auth/callback/azure-ad`
4. Under **Certificates & secrets**, create a new client secret
5. Copy the **Application (client) ID** and **Client secret**
6. Note your **Directory (tenant) ID**
7. In TestPlanIt, go to `/admin/sso` and click "Configure" next to Microsoft
8. Enter your Client ID and Client Secret
9. Enter your Tenant ID to restrict sign-in to accounts from your directory. Leave it blank only when accounts from other Microsoft tenants need to sign in (multi-tenant / "common" access)
10. Save the configuration
11. Enable Microsoft by toggling the switch

**Alternative: Environment Variable Configuration**

For deployment automation, you can also configure Microsoft SSO via environment variables:

```bash
AZURE_AD_CLIENT_ID=your-application-client-id
AZURE_AD_CLIENT_SECRET=your-client-secret
AZURE_AD_TENANT_ID=your-tenant-id  # Recommended. Defaults to "common" (multi-tenant)
```

When environment variables are set and no database-configured Microsoft provider exists, a fallback provider is created automatically.

### Credential storage

Client secrets and the Apple private key are encrypted at rest with the instance's `ENCRYPTION_KEY`, and only administrators can read them. They never reach the browser: when you edit a configured provider, the secret field is blank, and leaving it blank keeps the stored value. Secrets saved before encryption are encrypted on the next start.

### Registration Settings

TestPlanIt provides controls for managing user registration and access. These settings are in the **Registration Settings** card at the bottom of `/admin/sso`.

#### Allow Self-Registration

The **Allow Self-Registration** toggle controls whether new users can create accounts on their own.

- **Enabled (default)**: New users can sign up via the signup form or create accounts through SSO providers on first login
- **Disabled**: New registrations are blocked for all methods — the signup form, Google OAuth, Apple Sign In, Microsoft, Magic Link, and SAML. Existing users can still sign in normally.

When disabled:

- The "Create account" link is hidden on the sign-in page
- The signup page shows a message directing users to contact an administrator
- The signup API returns an error for any registration attempt
- SSO sign-in for first-time (unprovisioned) users is rejected

:::tip
Use this setting when you want to manage user onboarding manually — for example, when you provision users through the Admin → People & Access → Users page and do not want self-service sign-ups.
:::

#### Register through Magic Link

The **Register through Magic Link** switch sits under Allow Self-Registration. It is off by default. When it is on, an email address with no account can register by signing in with Magic Link. The account is created when the person opens the emailed link or enters the emailed code.

The switch can be turned on only when all of these are true; otherwise it is disabled and shows the reason:

- **Allow Self-Registration** is on
- the **Magic Link** provider is enabled
- the email server is configured
- device-bound sign-in is on (`PASSWORDLESS_DEVICE_BOUND` is not `false`)

Accounts created this way:

- must pass the [email domain restrictions](#email-domain-restrictions)
- get the [default access level](#default-access-level) and the default role. With **None**, a new user sees no projects until an administrator grants access.
- have no password, cannot add a passkey, and sign in with Magic Link, or with Google, Apple or Microsoft when the same address is used there
- start with the part of the address before the `@` as their name. The first-visit preferences dialog on the home page lets them enter their name.

Administrators receive the usual new-user notification, which names Magic Link as the source.

With the switch on, sign-in emails to addresses with no account are limited. See [Self-registration](./passwordless-sign-in.md#self-registration).

#### Default Access Level

The **Default Access Level** setting is the system access level given to users when they register. It defaults to **None**: new users cannot access the system until an administrator grants access. The options are None, User, Project Admin, and Admin.

#### Require Email Verification

When **Require Email Verification** is enabled, users must verify their email address before accessing the system. Email verification is automatically disabled until an email server is configured.

#### Email Domain Restrictions

The Email Domain Restrictions feature allows administrators to control which email domains are allowed to register for new accounts. This provides an additional layer of security and access control for your TestPlanIt instance.

**Key Features:**

- **Restrict Registration by Domain**: When enabled, only users with email addresses from approved domains can create accounts
- **Applies to All Registration Methods**: Domain restrictions apply to:
  - Email/password registration
  - Google OAuth sign-in (for new users)
  - Apple Sign In (for new users)
  - Microsoft sign-in (for new users)
  - Magic Link (for new users)
  - SAML SSO sign-in (for new users)
- **Flexible Domain Management**: Add, remove, enable, or disable specific domains
- **Existing Users Unaffected**: Domain restrictions only apply to new registrations; existing users can continue to sign in regardless of their email domain

**Configuration:**

1. Navigate to `/admin/sso`
2. Find the "Registration Settings" section
3. Toggle "Restrict Email Domains" to enable the feature
4. Add allowed domains using the input field (e.g., `example.com`, `company.org`)
5. Manage existing domains:
   - Toggle individual domains on/off without removing them
   - Remove domains permanently with the X button

**Important Considerations:**

- When domain restriction is enabled with no allowed domains configured, **all new registrations will be blocked**
- Domain validation is case-insensitive (`Example.com` and `example.com` are treated the same)
- Subdomains must be explicitly added (e.g., `mail.example.com` is different from `example.com`)
- Users attempting to register with unauthorized domains will receive a clear error message

**Use Cases:**

- **Corporate Environments**: Restrict registration to company email domains only
- **Educational Institutions**: Allow only students and staff with institution email addresses
- **Partner Access**: Grant access to specific partner organization domains
- **Beta Testing**: Limit access to approved tester domains during beta phases

## Effects on Authentication Pages

### Sign In Page (`/signin`)

The sign-in page behavior changes based on SSO configuration:

#### Standard Mode (Force SSO Disabled)

- **Email/password form** is displayed as the primary authentication method
- **SSO options** appear below the form after an "Or" divider
- Users can choose between:
  - Traditional email/password login
  - A passkey, when passkeys are enabled
  - Available SSO providers (Google OAuth, Apple Sign In, Microsoft, Magic Link, SAML)
- Link to signup page remains visible

#### Force SSO Mode (Force SSO Enabled)

- **Email/password form is completely hidden**
- **Only SSO provider buttons are displayed**
- Users must authenticate through one of the configured SSO providers
- No link to signup page (as signup is disabled)

#### With Register through Magic Link on

- In standard mode the Magic Link button reads **Continue with email**.
- In Force SSO mode the email form is shown on the page itself, below the other provider buttons, in place of the Magic Link button.

#### Visual Flow

```mermaid
graph TD
    A[User visits /signin] --> B{Force SSO Enabled?}
    B -->|No| C[Show email/password form]
    C --> D[Show SSO options below]
    D --> E{Self-Registration Enabled?}
    E -->|Yes| F[Show signup link]
    E -->|No| G[No signup link]
    B -->|Yes| H[Hide email/password form]
    H --> I[Show only SSO buttons]
    I --> J[No signup link]
```

### Sign Up Page (`/signup`)

The signup page behavior is affected by both Force SSO and the self-registration toggle:

#### Standard Mode (Force SSO Disabled, Self-Registration Enabled)

- Signup page is **accessible**
- Users can create accounts with:
  - Name
  - Email
  - Password
  - Password confirmation
- Email verification is required when an email server is configured. Until the address is confirmed, the account can't sign in with its password; signing in opens the verification page instead.
- Default user preferences are created

#### Self-Registration Disabled

- Signup page displays a **"contact an administrator" message** instead of the form
- The signup form and all SSO sign-up flows are blocked for new users
- Existing users are unaffected and can still sign in

#### Force SSO Mode (Force SSO Enabled)

- Signup page returns **404 Not Found**
- All user provisioning happens through SSO providers
- No local account creation is allowed

## SAML Configuration

Every SAML setting lives on the provider's own page (`/admin/sso/saml/<providerId>`) — identity provider details, signature validation, user provisioning, and attribute mapping. Click **Configure** on a provider's row at `/admin/sso` to open it.

To connect an identity provider, click **Add Provider** at `/admin/sso` and choose **SAML Provider**. TestPlanIt creates the provider **disabled** and opens its page, so you fill in the configuration before turning it on. Give it a **Name** your users will recognize — the name labels the button on the sign-in page ("Sign in with Okta"), which matters when more than one provider is connected.

There is no limit on the number of SAML providers. Each is configured, enabled and disabled independently, and **Delete** on a provider's row removes it along with its configuration. Deleting a provider does not delete the user accounts it provisioned; those users simply lose that route to sign in.

### Required SAML Settings

#### Identity Provider Settings

- **SSO Entry Point URL**: The SSO login URL provided by your identity provider. Okta calls it the **SSO URL**; Entra calls it the **Login URL**.
- **Issuer / Entity ID**: The Service Provider entity id you register with the IdP. Use your TestPlanIt base URL (e.g., `https://testplanit.example.com`).
- **ACS (Callback) URL**: `https://<your-instance>/api/auth/callback/saml`. Paste this into the IdP as the Assertion Consumer Service URL.
- **SLO Logout URL**: Optional. Only set this if your IdP supports SAML Single Logout.
- **X.509 Certificate**: The IdP's signing certificate as PEM. TestPlanIt normalizes the certificate on save, so pasting a certificate whose newlines were collapsed to spaces (common when copying from some IdP admin consoles) still works.

#### Signature Validation

The SAML specification allows the IdP to sign the assertion, the outer response, or both. TestPlanIt's defaults match what most IdPs send out of the box:

| Toggle                        | Default | What it means                                                                                                          |
| ----------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Require signed assertions** | **On**  | The SAML assertion (the inner element carrying the authenticated identity) must be signed. Turning this off is unsafe. |
| **Require signed response**   | **Off** | The outer SAML response must also be signed. Optional — TestPlanIt still validates the signature when present.         |

If your IdP signs only the assertion (Okta's default), leave **Require signed response** off. If your IdP signs the full response and you want to require it, turn it on.

#### User Provisioning

- **Auto Provision Users**: Automatically create user accounts on first SSO login
- **Default Access Level**: The default system access tier assigned to auto-provisioned users
  - None
  - User (default)
  - Project Admin
  - Admin

Authentication via the IdP satisfies email verification — auto-provisioned users and existing users alike skip the email-verification gate when they sign in via SAML, because the IdP has already proved control of the email address.

#### Attribute Mapping

Configure how SAML attributes map to TestPlanIt user fields:

- **Email Attribute**: SAML attribute containing the user's email. Defaults to `email`. When the IdP sends no email attribute, TestPlanIt also accepts the email carried in the NameID (Name ID format `EmailAddress`) — this is Okta's default and works out of the box.
- **Name Attribute**: SAML attribute containing the user's display name. It names a user when they are provisioned, or fills in a name a user does not have yet; a name the user already has is never overwritten by a later login, so profile edits stick.
- **Groups Attribute**: Optional. The value is stored with the configuration; TestPlanIt does not use it to assign groups or access. To drive groups and access from your identity provider, use [SCIM group and role mapping](./scim.md#role-mapping).

### SAML Authentication Flow

1. User clicks "Sign in with [SAML Provider Name]"
2. Redirect to Identity Provider login page
3. User authenticates with Identity Provider
4. Identity Provider sends SAML assertion back to TestPlanIt
5. TestPlanIt validates the assertion
6. User account is created/updated based on configuration
7. User is logged into TestPlanIt

TestPlanIt does not ask the identity provider for a particular authentication method. The identity provider's own policies, such as Entra Conditional Access, decide how the user signs in: password, multi-factor, FIDO2 security key, certificate, or another passwordless method.

### SAML Troubleshooting

#### "Invalid signature" rejecting Okta SAML responses

By default `node-saml` v5 requires both the assertion and the outer response to be signed; Okta's default signs only the assertion. TestPlanIt ships with **Require signed response** off so this combination works out of the box. If you're upgrading from a pre-v0.36.4 instance and SAML sign-in starts failing with "Invalid signature", check that **Require signed response** is off on the per-provider edit page.

#### "Email not found in SAML response"

The IdP didn't include an email attribute and the NameID isn't an email address. TestPlanIt looks for the email in (1) the mapped `email` attribute, then (2) the NameID — but only when the NameID looks like an email address. Either set the IdP's Name ID format to `EmailAddress`, or add an `email` attribute statement to the SAML mapping.

#### Trapped in the verify-email gate after SAML sign-in

Pre-existing users whose `emailVerified` was never set used to get stuck at the verify-email page after SAML sign-in. TestPlanIt now stamps `emailVerified` on existing users on a successful SAML assertion — the IdP has already proved control of the address. The fix is in v0.36.4 and later.

#### Sign-in works locally but not behind a reverse proxy

If you front TestPlanIt with a reverse proxy (Cloudflare Tunnel, nginx, Caddy, etc.) and SAML completes at the IdP but redirects you back to the sign-in page, the session cookie may not be reaching the browser. Make sure your proxy is not stripping `Set-Cookie` headers and that the standalone server is running with `NODE_ENV=production` so cookies are issued with the `Secure` flag against the HTTPS edge. This class of issue was fixed in v0.36.4 — earlier versions used a cookie-set pattern that did not reliably propagate through reverse proxies.

#### PEM newlines lost when pasting the IdP certificate

Some IdP admin consoles flatten newlines to spaces when you copy the X.509 certificate, producing a PEM blob that fails to parse. TestPlanIt normalizes the certificate on save, so the flattened form works without manual re-line-breaking.

## LDAP Configuration

An LDAP directory lets people sign in on the TestPlanIt sign-in page with the username and password they already have in Microsoft Active Directory, OpenLDAP or another LDAP v3 directory. TestPlanIt sends the password to the directory to be checked. It does not store it or write it to any log.

To add a directory, click **Add Provider** at `/admin/sso` and choose **LDAP Directory**. TestPlanIt creates the directory **disabled** and opens its page (`/admin/sso/ldap/<providerId>`), so you fill in the settings before turning it on. Click **Configure** on the directory's row to open the page again later, and **Delete** to remove the directory. Deleting a directory does not delete user accounts.

There is no limit on the number of directories. Each is configured, enabled and disabled independently.

### Connection

- **Name**: Shown on the sign-in button as "Sign in with [Name]", or above the sign-in form when the directory is the only way to sign in.
- **Server URL**: `ldaps://host:636`, or `ldap://host:389` together with **Use StartTLS**. An `ldap://` server without StartTLS is refused: a password is never sent over an unencrypted connection.
- **Use StartTLS**: Shown for an `ldap://` URL. The connection is encrypted before anything is sent.
- **CA Certificate**: The PEM certificate of the authority that signed the server's certificate. Leave it empty when a public authority signed it. The server's certificate must be valid for the host name in the Server URL; certificate checks cannot be turned off.
- **Bind DN** and **Bind Password**: The account TestPlanIt uses to search for the person who is signing in, for example `cn=testplanit,ou=services,dc=example,dc=com`. It only needs to read the entries of the people who sign in. For Active Directory, the account can also be given as `user@domain` or `DOMAIN\user`. Leave both empty to search anonymously, if your directory allows that; Active Directory does not. The password is stored encrypted and is never shown again; leave the field blank to keep the stored one.

On a multi-tenant installation, a directory on a private or internal address must have its host listed in the `ALLOWED_PRIVATE_HOSTS` environment variable. A cloud metadata address is always refused.

### User Search

- **Search Base**: Where people are searched for, including every level beneath it. For example `ou=people,dc=example,dc=com`.
- **Login Attribute**: The attribute that holds what people type as their username. Defaults to `uid`.
- **User Filter**: Optional. An entry must also match this filter, for example `(objectClass=person)`.
- **Email Attribute**: The attribute that holds the person's email. Defaults to `mail`. The email decides which TestPlanIt user is signed in. It is matched without regard to letter case.
- **Display Name Attribute**: Defaults to `displayName`, falling back to `cn`. It names a user when their account is created, or fills in a name a user does not have yet; a name the user already has is never overwritten.

Typical values:

| Directory        | Login Attribute                         | User Filter                                    |
| ---------------- | --------------------------------------- | ---------------------------------------------- |
| OpenLDAP         | `uid`                                   | `(objectClass=inetOrgPerson)`                  |
| Active Directory | `sAMAccountName` or `userPrincipalName` | `(&(objectCategory=person)(objectClass=user))` |

With `sAMAccountName` people type their short logon name (`jsmith`); with `userPrincipalName` they type the full name (`jsmith@example.com`).

### User Provisioning

- **Auto-provision new users**: Off by default. When off, only people who already have a TestPlanIt account with the same email can sign in. When on, a person the directory accepts and who has no account gets one at their first sign-in.
- **Default System Access for New Users**: The system access given to accounts created this way:
  - None
  - User (default)
  - Project Admin
  - Admin

A new account gets the default role, and system administrators are notified. When [Email Domain Restrictions](#email-domain-restrictions) are on, an account is only created for an email in an allowed domain.

### Test Connection

**Test Connection** tries the settings on the page without saving them, and reports each step: the encrypted connection, the bind account, and the search base. Enter a **Username to look up** to also check the search settings; the result shows the entry that was found and its email. Nobody is signed in by a test, and no user's password is involved.

### LDAP Authentication Flow

1. The user clicks "Sign in with [Directory Name]" and enters their directory username and password. When [Force SSO](./security-settings.md#sign-in-enforcement) is on and the directory is the only enabled provider, the username and password fields are on the sign-in page itself
2. TestPlanIt searches the directory for the one entry with that username
3. TestPlanIt asks the directory to check the password, by binding as that entry
4. The entry's email is matched to a TestPlanIt user; if there is none and auto-provisioning is on, the account is created
5. The user is logged into TestPlanIt

A sign-in is refused when the password is wrong, when no entry or more than one entry has the username, when the directory refuses the bind (for example a disabled or locked directory account), when the entry has no email, or when the TestPlanIt account is deactivated.

Signing in through a directory is treated like signing in through any other SSO provider:

- Signing in through the directory stays available when [Force SSO](./security-settings.md#sign-in-enforcement) is on.
- **Require 2FA for All Logins** applies; **Require 2FA for Password Logins** does not.
- A user who signed in with a TestPlanIt password before can use either method afterwards.
- The email counts as verified.

Sign-in attempts are limited per network address and per username, so repeated guesses here do not lock a person's directory account.

### LDAP Troubleshooting

#### "The directory could not be reached, or its certificate could not be verified"

Check the host and port, and that the TestPlanIt server can reach them. For a private certificate authority, paste its certificate into **CA Certificate**. The host name in the Server URL must be one the server's certificate is issued for; connecting by IP address works only when the certificate lists that address.

#### "The directory refused the bind account"

The Bind DN or Bind Password is wrong, or the account is disabled. In Active Directory an entry is named after the account's full name (`CN=Jane Smith,CN=Users,...`), not its logon name, so copy the distinguished name from the directory or give the account as `user@domain`.

#### A user is told "Invalid username or password" with the right password

Use **Test Connection** with their username. If no entry is found, check the Search Base, Login Attribute and User Filter. If more than one entry has the username, narrow the Search Base or the User Filter.

#### "No TestPlanIt account matches your directory account"

No user has the email in the person's directory entry. Create the user, correct their email, or turn on **Auto-provision new users**.

## User Experience

### First-Time SSO Users

When a user signs in via SSO for the first time:

1. **Google OAuth**:
   - User is prompted to authorize TestPlanIt
   - Account is automatically created with Google profile information
   - Default user preferences are applied

2. **Apple Sign In**:
   - User is prompted to authorize TestPlanIt with their Apple ID
   - Option to share or hide email address (Hide My Email feature)
   - Account is automatically created with Apple ID information
   - Default user preferences are applied
   - Name is only provided on first authorization

3. **Microsoft (Azure AD)**:
   - User is prompted to sign in with their Microsoft account
   - Account is automatically created with Microsoft profile information
   - Default user preferences are applied

4. **SAML**:
   - User authenticates with their identity provider
   - If auto-provisioning is enabled, account is created
   - User attributes are mapped from SAML assertion
   - Default access level is assigned

### Existing Users

For users with existing TestPlanIt accounts:

- Email address is used to match SSO identity with existing account
- An account that signs in with a password keeps that password next to SSO when its email address was confirmed. When the address was never confirmed, the first sign-in through SSO, SAML, LDAP or Magic Link takes the account over and its password no longer works. This also applies to an account that was linked to an SSO provider earlier while its address was unconfirmed
- A sign-in through a provider whose profile carries no email address is refused
- User profile may be updated with SSO provider information
- Access level remains unchanged (unless governed by [group role mapping](./scim.md#role-mapping) for users in mapped groups)

## Security Considerations

### Security Best Practices

1. **Use HTTPS**: Always use HTTPS in production for secure authentication
2. **Certificate Validation**: Ensure SAML certificates are properly validated
3. **Regular Audits**: Periodically review SSO configurations and user access
4. **Backup Authentication**: Maintain admin accounts with alternative authentication methods

### Access Control

- SSO users inherit the same role-based access control as regular users
- Administrators can manage SSO user permissions through the standard user management interface
- Access tiers can be assigned from identity provider groups and roles through SCIM — see [Role mapping](./scim.md#role-mapping)

### Session Management

- SSO sessions follow the same timeout rules as regular sessions
- Single Logout (SLO) is supported for SAML providers
- Users can manually sign out to terminate their session

## Troubleshooting

### Common Issues

#### Google OAuth Not Working

- Verify Google OAuth credentials are configured in the Admin UI at `/admin/sso`
- Click "Configure" next to Google OAuth to verify Client ID and Client Secret are entered
- Check OAuth consent screen configuration in Google Cloud Console
- Ensure redirect URIs are properly configured in Google Cloud Console
- Verify the authorized redirect URI includes: `https://your-domain.com/api/auth/callback/google`
- Ensure Google OAuth is enabled (toggle switch is on) in the Admin UI

#### Apple Sign In Not Working

- Verify Apple Sign In credentials are configured in the Admin UI at `/admin/sso` or via environment variables
- Click "Configure" next to Apple Sign In to verify all fields are correctly entered:
  - Service ID (e.g., `com.example.testplanit`)
  - Team ID (10-character identifier from Apple Developer Portal)
  - Key ID (10-character identifier for your Sign In with Apple key)
  - Private Key (contents of .p8 file)
- Ensure the Service ID is configured with the correct domain and return URL in Apple Developer Portal
- Verify the return URL is set to: `https://your-domain.com/api/auth/callback/apple`
- Check that Sign In with Apple capability is enabled for your Service ID
- Ensure Apple Sign In is enabled (toggle switch is on) in the Admin UI
- Note: Apple Sign In requires HTTPS in production

#### Microsoft (Azure AD) Not Working

- Verify Microsoft credentials are configured in the Admin UI at `/admin/sso` or via environment variables
- Click "Configure" next to Microsoft to verify Client ID and Client Secret are entered
- If using a specific tenant, verify the Tenant ID is correct
- Ensure the redirect URI is set to: `https://your-domain.com/api/auth/callback/azure-ad` in your Azure AD app registration
- Check that the app registration has the correct API permissions (User.Read at minimum)
- Ensure Microsoft is enabled (toggle switch is on) in the Admin UI

#### SAML Authentication Fails

- Verify certificate is correctly formatted (PEM format)
- Check entry point URL is accessible
- Ensure clock synchronization between servers (SAML is time-sensitive)
- Review SAML assertion attributes match configuration

#### Users Cannot Access After Enabling Force SSO

- Temporarily disable Force SSO through database if needed
- Ensure at least one admin has SSO access before enabling
- Verify SSO provider is properly configured and tested

## Migration Guide

### Transitioning to SSO

1. **Phase 1: Enable SSO alongside traditional login**
   - Configure SSO providers
   - Test with pilot users
   - Allow both authentication methods

2. **Phase 2: Encourage SSO adoption**
   - Communicate changes to users
   - Provide training and documentation
   - Monitor adoption rates

3. **Phase 3: Enable Force SSO (optional)**
   - Ensure all users have SSO access
   - Set grace period for transition
   - Enable Force SSO setting
   - Monitor for issues

### Data Migration

When transitioning existing users to SSO:

- User accounts are matched by email address
- Existing permissions and data are preserved
- Password fields become unused (but not deleted)
- User preferences remain intact

## API Integration

### Programmatic Authentication

For API access with SSO:

- Use API tokens for service accounts
- OAuth tokens for user-context operations
- SAML assertions cannot be used directly for API access

## Compliance

SSO implementation supports various compliance requirements:

- **GDPR**: User data minimization through IdP management
- **SOC 2**: Centralized authentication and audit trails
- **ISO 27001**: Enhanced access control and security
- **HIPAA**: Support for enterprise authentication standards

## Two-Factor Authentication (2FA) Integration

TestPlanIt supports TOTP-based two-factor authentication that can work alongside SSO. Administrators enforce 2FA policies from the **Sign-in Enforcement** section on the Security page (`/admin/security`) — see [Security Settings → Sign-in Enforcement](./security-settings.md#sign-in-enforcement).

### 2FA Enforcement Options

#### Require 2FA for Password Logins

- Requires 2FA for users signing in with email/password
- SSO logins (Google, Apple, Microsoft, SAML, Magic Link) are not affected
- Useful when SSO providers handle their own MFA

#### Require 2FA for All Logins

- Requires 2FA for all users, including SSO users
- SSO users must set up and verify 2FA after identity provider authentication
- Provides consistent security across all authentication methods
- When this toggle is on, **Require 2FA for Password Logins** is implicitly on too

### SSO and Personal 2FA

When **Require 2FA for All Logins** is disabled:

- Users can optionally enable personal 2FA on their accounts
- Personal 2FA only applies to password-based logins
- SSO logins bypass personal 2FA settings
- A notice is displayed on user profiles to inform users of this behavior

When **Require 2FA for All Logins** is enabled:

- All users must complete 2FA regardless of login method
- Personal 2FA settings are enforced for SSO logins

For detailed 2FA configuration, see [Two-Factor Authentication](./two-factor-authentication.md).

## Future Enhancements

Planned SSO improvements include:

- OpenID Connect (OIDC) support
- Additional SAML features (encrypted assertions, metadata import)

User lifecycle management via SCIM 2.0 shipped in v0.37.0 — see [SCIM Provisioning](./scim.md).
