# Device-Bound Magic Link Sign-In

TestPlanIt's Magic Link sign-in runs in a **device-bound** mode by default,
which is immune to corporate mail-security link scanners (Microsoft Defender
Safe Links, Mimecast, Proofpoint, Barracuda). With the stock email flow, those
scanners prefetch — and thereby consume — the single-use sign-in link before
the human clicks it, producing "link expired" errors. In device-bound mode the
emailed link is inert on its own: nothing is consumed when a link is opened,
and sign-in completes only in the browser that requested it (or via a short
relay code entered there).

To sign in with a device's fingerprint, face or PIN instead of an emailed
link, see [Passkeys](./passkeys.md).

## How it works

1. The user enters their email on the sign-in screen. The server creates a
   pending sign-in and sets an HttpOnly **verifier cookie** in that browser.
   The waiting screen shows a code-entry field.
2. The email contains a **Sign in** link and an 8-character **code**
   (`XXXX-XXXX`).
3. Opening the link **in the same browser** signs the user in with one click.
4. Opening the link **anywhere else** (another device, incognito, an email
   app's in-app browser — or a scanner) shows a page displaying the code.
   Entering that code in the original waiting window completes sign-in there.
5. Sign-in completes exactly once, atomically. A scanner fetching the link any
   number of times changes nothing. Possession of the URL alone can never
   grant access: completing sign-in always requires the verifier cookie held
   only by the requesting browser.

Pending sign-ins last **45 minutes** (mail can be slow), allow **5** code
attempts before locking, and a new request for the same email supersedes any
previous pending link. Only hashes of the secrets are stored: HMAC-SHA256 for
the two 256-bit tokens, and bcrypt over the HMAC for the short relay code.

## Default behavior and opting out

Device-bound sign-in is **the default** whenever Magic Link is available — no
configuration is needed to turn it on. A deployment (or a single tenant) can
opt out and fall back to the stock NextAuth email flow (a plain clickable link)
by setting:

```bash
PASSWORDLESS_DEVICE_BOUND=false
```

Requirements for the default flow to take effect:

- The Magic Link provider is enabled (Admin → Authentication →
  Authentication) and the `EMAIL_SERVER_*` / `EMAIL_FROM` variables are
  configured. When Magic Link isn't available, this flag has no effect.
- The `PendingAuth` table exists. It is created by the standard schema
  migration and is purely additive, so no data migration is involved.

To opt a single tenant out, set `PASSWORDLESS_DEVICE_BOUND=false` on that
tenant's deployment and restart it; opt out fleet-wide by adding it to the
shared environment. While opted out, any in-flight device-bound sign-in stops
completing — users simply request a new link and receive the stock email link
instead. Return to the default by removing the variable (or setting it to
anything other than `false`).

## Self-registration

When **Register through Magic Link** is on (Admin → Authentication →
Authentication → Registration Settings, see
[Single Sign-On](./sso.md#register-through-magic-link)), an address with no
account gets the same email as an existing user, with a
closing line saying that no account has been created yet. Opening the link or
entering the code creates the account and signs the person in. Requests are
answered the same way whether or not an account exists.

### Limits

Emails to addresses with no account are limited per address: one a minute,
three an hour and five a day. Each tenant also has an hourly ceiling on these
emails, 200 by default. A request over a limit is accepted as usual but sends
nothing, and an earlier link and code for that address keep working. When the
ceiling is reached, administrators get a notification, at most once an hour.

While the switch is on, each IP address may also make 5 sign-in requests an
hour, on top of the existing per-minute limits. Requests over it are refused
with "too many requests".

| Variable                             | Default | Description                                               |
| ------------------------------------ | ------- | --------------------------------------------------------- |
| `PASSWORDLESS_IP_LIMIT_PER_HOUR`     | `5`     | Sign-in requests per IP address per hour.                 |
| `PASSWORDLESS_SEND_CEILING_PER_HOUR` | `200`   | Emails to addresses with no account, per tenant per hour. |

The limits are kept in Valkey. Without Valkey each app instance keeps its own
counts in memory.

## Validating against a real Safe Links mailbox

Use a mailbox that actually rewrites/prefetches links — an Outlook.com /
Hotmail address, or a Microsoft 365 tenant with Defender Safe Links enabled
(university addresses are ideal).

1. On a staging tenant (device-bound sign-in is the default), request a magic
   link for a user whose address is on that mailbox.
2. Wait for delivery (Safe Links prefetch happens at delivery time), then wait
   another minute or two for good measure.
3. Click the link in the same browser that requested it. **Expected: signed in
   with one click.** With the stock flow this is the step that failed with
   "link expired".
4. Request a new link, and open it on a phone or an incognito window instead.
   **Expected: a page showing the code, not a session.** Enter the code in the
   original waiting window. **Expected: the original window signs in.**
5. Enter a wrong code 5 times. **Expected: friendly lockout message; the link
   and code stop working; requesting a new link recovers.**
6. Let a link sit past 45 minutes. **Expected: friendly "no longer valid" page
   offering a new link.**

If step 3 fails in a browser that holds the cookie, check that the deployment
serves over HTTPS with a correct `NEXTAUTH_URL` (the verifier cookie is
`__Secure-`-prefixed and `Secure` when `NEXTAUTH_URL` is https).

## Operational notes

- Every step is audited: requests as `MAGIC_LINK_REQUESTED`, completions as
  `LOGIN` (provider `passwordless-complete`), failures as `LOGIN_FAILED` with
  a `passwordless_*` reason.
- The request endpoint is throttled per IP and per email address, and responds
  identically whether or not an account exists. Self-registration adds the
  limits under [Limits](#limits).
- The stock email link is sent only when the deployment has opted out. If a
  device-bound request fails, the sign-in screen reports that the link could
  not be sent, and no email goes out.
- Force-2FA-on-all-logins, inactive-user blocking, and session claims behave
  exactly as with the stock email flow.
