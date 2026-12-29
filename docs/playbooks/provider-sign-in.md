# Google and Apple sign-in

Google and Apple are optional. Missing configuration hides the corresponding provider. Email/password sign-in remains available. Hosted Web requires the app and API to share an origin. Android uses an external browser for both providers. iOS uses Apple’s system sheet and an external browser for Google. Development or self-hosted Mobile can use a separately configured backend.

Connected Desktop discovers providers on its selected backend and opens the system browser for existing provider accounts. The HTTPS callback records the provider result, and Desktop completes the attempt using a verifier held in memory.

## 1. Prepare one backend per environment

Use a public HTTPS origin with no path or trailing slash (for example, `https://app.example.com`). For Web, serve the SPA and `/api` there, including direct loads of `/login`. For a separate browser SPA, allow its exact origin in the backend's `CORS_ALLOWED_ORIGINS`. Connected Desktop sends sign-in requests through its native transport; do not add the packaged renderer to the browser allowlist for those requests. The callbacks must accept public requests at their configured paths and preserve Apple’s form POST body. Exclude callback query strings, form bodies, and authorization headers from access logs. The supplied gateway logs `$uri` without the query string.

Place the following on the **backend** (`.env` or your service’s secret store), not in Vite, Expo public variables, or the client build. Leave unused provider fields blank. Put `AUTH_SOCIAL_ALLOW_REGISTRATION=true` **and** `ALLOW_REGISTRATION=true` on a test deployment to provision first-time provider accounts. In production this is an explicit policy choice: provider-verified signup is separate from the password-signup Turnstile flow. Turning either flag off leaves returning provider users able to sign in. Accounts are identified by the provider’s stable subject, not by email; a collision with an existing account requires signing in the original way. There is no automatic linking or merge. In [invite-only signup](user-administration.md#invite-only-signup) mode, leave `ALLOW_REGISTRATION=false` and enable `AUTH_SOCIAL_ALLOW_REGISTRATION` only to let invited testers create provider accounts; returning sign-in needs neither signup flag.

```dotenv
AUTH_SOCIAL_PUBLIC_ORIGIN=https://app.example.com
AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN=
AUTH_SOCIAL_MOBILE_SCHEME=noquitlingo
AUTH_SOCIAL_ALLOW_REGISTRATION=false
AUTH_SOCIAL_GOOGLE_CLIENT_ID=
AUTH_SOCIAL_GOOGLE_CLIENT_SECRET=''
AUTH_SOCIAL_APPLE_IOS_CLIENT_ID=
AUTH_SOCIAL_APPLE_SERVICES_ID=
AUTH_SOCIAL_APPLE_TEAM_ID=
AUTH_SOCIAL_APPLE_KEY_ID=
AUTH_SOCIAL_APPLE_PRIVATE_KEY_B64=''
AUTH_SOCIAL_TOKEN_KEY=''
```

Generate `AUTH_SOCIAL_TOKEN_KEY` once for any enabled provider. It encrypts browser handoff codes and Apple grants. Back it up as a secret and keep it the same across replicas and restarts; replacing it directly makes previously stored Apple grants unreadable.

```sh
uv run python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

The mobile scheme must match the installed build (`noquitlingo` for the normal build; for an isolated variant, check `pnpm --dir apps/mobile exec expo config --type public` with that variant’s environment). Do not point a publicly authorized client at a local or ephemeral callback. Use separate provider credentials and a stable HTTPS hostname for staging when possible.

For invited Web signup, deploy the additive `social_login_attempts.invitation_digest`
migration before the API and update Web with it. The server binds the keyed
digest to the short-lived attempt before the full-page redirect; do not put
invitation codes in URLs, browser storage, or logs. The final account transaction
still checks eligibility, expiration and one-use redemption. An unlinked identity
can instead receive a five-minute, verifier-bound signup continuation on Web or
Mobile. Reauthentication, deletion and Desktop sign-in cannot use that path.

## 2. Google Cloud / Google Auth Platform

1. Set up the app’s branding and audience. For an external app in testing, add your Google account as a test user. The app requests only `openid` and `email`. Publish the consent screen when the environment is ready for real users.
2. Create an OAuth client of type **Web application**. Add this exact **Authorized redirect URI**, substituting your backend origin:
   `https://app.example.com/api/auth/social/google/callback`
3. Set `AUTH_SOCIAL_GOOGLE_CLIENT_ID` and `AUTH_SOCIAL_GOOGLE_CLIENT_SECRET` to that client’s values. The backend is the OAuth client for all supported platforms. This implementation does not use a Google JS widget, Android signing SHA, or a reversed iOS Google client scheme.

Reference: [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect).

## 3. Apple Developer

1. Enable **Sign in with Apple** on your iOS App ID and make it the primary App ID for this group (or use your established primary app group). For the normal app the bundle ID is `com.noquitlingo.practice`; use the actual bundle ID if different. Set `AUTH_SOCIAL_APPLE_IOS_CLIENT_ID` to that ID for native iOS.
2. To enable Web, Android, and Desktop, create a **Services ID**, turn on Sign in with Apple, and associate it with the same primary App ID. In its Web Authentication configuration, register the HTTPS domain without its scheme and the exact return URL `https://app.example.com/api/auth/social/apple/callback`. Set `AUTH_SOCIAL_APPLE_SERVICES_ID` to the Services ID. Apple’s Web callback is a form POST; Apple does not accept localhost or an IP address as this return host. Keep the iOS App ID and Services ID grouped so the same Apple account identifies the same NoQuitLingo account across platforms.
3. Create a **Sign in with Apple key** associated with the primary App ID. Set `AUTH_SOCIAL_APPLE_TEAM_ID` to your Apple Developer Team ID and `AUTH_SOCIAL_APPLE_KEY_ID` to that key’s ID. Download the `.p8` once and keep the original in a secret store. Encode the whole file (including the PEM markers) on a single line and set `AUTH_SOCIAL_APPLE_PRIVATE_KEY_B64`:

   ```sh
   uv run python -c "import base64, pathlib, sys; print(base64.b64encode(pathlib.Path(sys.argv[1]).read_bytes()).decode())" /private/path/AuthKey_KEYID.p8
   ```

4. Regenerate the iOS provisioning profile with the entitlement if you manage signing yourself. Build and install new iOS **and** Android binaries; the entitlement and native Apple/browser modules cannot be delivered by OTA alone. If mail is sent to Apple private relay addresses, also register the sender/domain in Apple Developer and configure the mail provider’s sender authentication.

References: [Configure Sign in with Apple for the Web](https://developer.apple.com/help/account/capabilities/configure-sign-in-with-apple-for-the-web/), [Create a Sign in with Apple private key](https://developer.apple.com/help/account/capabilities/create-a-sign-in-with-apple-private-key/), [Configure private email relay](https://developer.apple.com/help/account/capabilities/configure-private-email-relay-service/).

## Optional: Separate native API origin

Leave `AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN` empty to keep the existing surface. For
an opt-in build, set it to a separate HTTPS origin such as `https://api.example.com`.
Keep `AUTH_SOCIAL_PUBLIC_ORIGIN` on the website. Add the same two provider callback
paths on the new origin alongside the web callbacks. For Apple that includes the
new domain in the Services ID; the native iOS entitlement and audience do not
change. Use the same provider client for a given flow and environment.

- Expose the app only through trusted ingress. Preserve the selected HTTP `Host`
  and verify TLS/SNI to the origin. Do not use a forwarded host to select a surface.
  Admit and authenticate the intended CDN and direct proxy peers separately. Shared
  CDN source ranges alone do not authenticate your deployment; do not trust a
  client-supplied address or retry a write onto another endpoint.
- Bypass CDN caching and browser challenges on the native API. Keep app admission,
  signup challenges, rate limits, and protected byte ranges in place. The native
  host does not serve the SPA or `/mobile-pdf`; new mobile builds bundle that shell.
  Keep the hosted reader and challenge page available on the website.
- Deploy the additive migration before opt-in traffic. Retire old API workers
  before enabling either surface with the new binding; in-flight pre-upgrade
  attempts must be restarted. Stored accounts, provider subjects and grants are
  unchanged. The desktop deep link only focuses the app; approval must still be
  claimed with the verifier. If a mobile browser blocks the return, retry from
  the app rather than treating a closed browser as approval.
- Build a fresh isolated profile with `EXPO_PUBLIC_API_BASE_URL` (Mobile) or
  `VITE_NOQUITLINGO_CLOUD_API_ORIGIN` (Desktop) set to the origin, without `/api`.
  Keep the existing build defaults and website/extension profiles unchanged. To
  stop enrollment, remove the pilot build setting for **new** profiles. Keep both
  live origins until pilot accounts drain; do not relabel or copy their local state.

## 4. Deploy and verify in staging

1. Deploy matching backend/Web versions, run `uv run alembic upgrade head` for PostgreSQL as part of the normal migration step, then restart the API with the configuration. SQLite applies its local schema upgrade at startup. No provider console action is needed for the schema change.
2. Check the advertised providers without authenticating:

   ```sh
   for channel in web android ios desktop; do
     curl -fsS "https://app.example.com/api/auth/social/providers?channel=$channel"
     printf '\n'
   done
   ```

   A provider missing from only one channel usually means its Apple Services ID or App ID is missing. If both providers are absent, check the public origin and the backend environment (never dump secrets). If mobile buttons alone are missing, check that the installed build has the native modules, that the configured scheme matches, and that the phone can reach the API.

   On Mobile, verify a signed-out cold launch as well as logout. Discovery is
   scoped to the focused screen and selected origin. The public provider and
   legacy status reads share at most two transient retries; reconnect or
   foreground can wake a pending retry. Do not replay sign-in, assume permission
   to register, or treat provider visibility as proof of authorization.

3. On Mobile and Web, test a first login and a returning login after logout for each available provider. Cancel once and verify password login still works. Test an existing password account with the same email: provider sign-in must not take it over. For Apple, also test **Hide My Email** and signing into the same account on iOS and on Web or Android. On Android, tap **Return to NoQuitLingo** when the browser shows the return page. For a redirect mismatch, compare the registered and deployed origins and exact callback paths; for Apple’s native sheet, check the app ID, key association, entitlement and installed provisioning profile.
4. On Connected Desktop, sign in to the same account used on Mobile. Verify that a cancelled or expired attempt leaves the existing account selection intact. Expire the Desktop session and confirm that signing in again restores the same account and returns to the original screen.
5. Delete a disposable provider account from Settings. The app asks for a fresh sign-in with the same provider account, not for a nonexistent password. Apple revocation is attempted before the stored data is purged; an unavailable revocation endpoint does not prevent deletion. Check the resulting signed-out state and verify that the old application session no longer works. Treat Apple revocation warnings as operational signals, not a reason to retain the user’s data.

Disabling a provider’s configuration also disables that provider’s sign-in and reauthentication for its existing passwordless users. Restore access to the provider or handle such users through your support/deletion process; never attach them to a password account by matching email.
