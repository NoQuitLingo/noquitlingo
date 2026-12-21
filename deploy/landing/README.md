# Public website

The public site's source, native screenshots and browser tests live in the
standalone **`lumoralingo-website`** repository. It also owns the approved
`docs/legal/terms-of-use.md` and `docs/legal/privacy-policy.md`. Build the product
edition there with `python build.py`, or the personal-study homepage with
`python build.py --domain lumoralingo.cn`.

## Set up the target Gateway

Use a Gateway image with the `sites-enabled` include and the matching HTTPS
Runtime (2.5.12 or later). Set `website_domain` in the target configuration and
enable `USE_HTTPS=true`. Verify that public DNS points to the intended origin
and clients can reach it. Render one `.conf` for the selected target from the
website checkout:

```powershell
uv run scripts/deploy_website.py --config deployment.local.json --target staging --render-gateway landing.conf
```

Place the website's certificate and key under `live/<website_domain>/` in the
Gateway's mounted TLS tree, using the filenames `fullchain.pem` and
`privkey.pem`. Certbot uses this layout when the certificate name is the
website domain. The HTTP virtual host serves the existing ACME webroot for
HTTP-01 renewals.

The HTTPS Runtime provides two read-only directory mounts from
`/opt/lumoralingo/shared`:

| Host directory           | Gateway mount               | Owner                                                    |
| ------------------------ | --------------------------- | -------------------------------------------------------- |
| `gateway/sites-enabled/` | `/etc/nginx/sites-enabled/` | Gateway operator; one generated `.conf` per target       |
| `landing/`               | `/usr/share/nginx/landing/` | Website publisher; `releases/` and the `current` symlink |

With the rendered file on the target, install it as operator-owned configuration:

```bash
sudo install -d -o root -g root -m 0755 /opt/lumoralingo/shared/gateway/sites-enabled
sudo install -o root -g root -m 0644 landing.conf /opt/lumoralingo/shared/gateway/sites-enabled/landing.conf
```

Do not grant a website-only publishing account write access to the Gateway
configuration. The App's default virtual host comes from the image. An empty
`sites-enabled/` directory leaves the App as the only site. The `landing/`
mount must remain the parent, not `current` or a particular release.

### Apply the Gateway configuration

The initial upgrade needs both the new Runtime and the new Gateway image;
reloading an old Gateway does not add the include. If the target used a
combined App-and-website template, back up `shared/compose.override.yml` and
remove the old template mount and redundant landing mount as part of the
upgrade. Preserve other operator settings and the existing landing files.
Validate the configuration with the candidate Gateway and target certificate
mounts before replacing the running Gateway. A Gateway image update can briefly
interrupt ingress; upgrade targets separately.

Once the new Gateway is running, changes to a site's `.conf` or certificates
at the same paths can use `sudo lumora reload-tls`. It validates Nginx config
before reloading and checks App ingress. Also check the website over HTTPS by
its own hostname; restore the previous `.conf` and reload if it fails. The
apex can return 404 until the first site content publish. Website publishing
does not change DNS or reload the Gateway.

### Optional: a dedicated extension origin without the Web App

Use [extension-only.conf.example](extension-only.conf.example) **instead of**
the landing-site option below when native clients and the extension share one
App/database but the extension needs a separate login and consent host. This
file is not installed automatically. It needs no website checkout or homepage.

1. Use a Gateway with the extension sign-in include and `dist/extension-auth/`.
   Set `HTTPS_SERVER_NAME` to the native API host, `AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN`
   to its HTTPS origin and `AUTH_SOCIAL_PUBLIC_ORIGIN` to the separate extension
   HTTPS origin on the same deployment. Never use the extension host as the
   default App server or configure two TLS sites for it.
2. Register only the installed extension's exact callback under its client ID
   in `AUTH_EXTENSION_CLIENTS`. Keep provider return URLs separate from the
   extension callback; see [provider sign-in](../../docs/playbooks/provider-sign-in.md#optional-separate-native-api-origin).
   Keep account admission, signup and the extension's client-side availability
   controls unchanged. The example does not serve registration or a bot-check page.
3. In a private copy replace `app.example.com` with the extension hostname
   throughout. Prepare its own TLS files under `live/<host>/` in the mounted
   TLS tree. Keep the site behind the deployment's admission controls. Validate
   with the candidate Gateway **before** pointing any traffic at it. After
   approval, install the file as `gateway/sites-enabled/extension-only.conf`
   using the operator-owned directory above and reload the Gateway.
4. Verify each hostname with its own TLS/SNI. On the extension host, `/login`
   and `/auth/extension/authorize` must serve the isolated no-store document;
   `/`, `/nav`, `/register`, `/sw.js`, `/api/auth/register` and unrelated APIs
   must return 404. On the native host the two pages must return 404. Check the
   same test account on native and through extension approval, then revoke the
   extension session without signing the native account out. Test each provider
   interactively before making it available.

The method/path allowlist sends only sign-in and extension requests to the
existing `lumora_backend` upstream. Keep it aligned with `extension_request_allowed`
in `app/services/core/extension_auth.py`; it does not grant permissions. Before
rollback, close traffic to the extension hostname, then restore the prior site
and origin configuration together. Removing only this file could let the default
App virtual host serve the website origin.

### Optional: extension sign-in on the landing origin

Use a Web/Gateway release containing `dist/extension-auth/` and the dedicated
Gateway include (a backend-only update keeps the old Gateway). After release
approval, add this line **inside the existing landing TLS server** only:

```nginx
include /etc/nginx/includes/extension-sign-in.conf;
```

Keep the homepage root, catch-all `404`, and existing same-origin `/api/`
proxy unchanged. The include serves only `/login`, `/auth/extension/authorize`,
and `/extension-auth/assets/`; it does not provide Web App routes, registration,
or a service worker. `/login` needs an active extension request or a provider
return from that request. Do not include the App's `server-locations.conf`.

Verify the backend already allows the installed extension's exact redirect
URI. If social sign-in is configured, its public origin and registered provider
callback URLs must use the landing origin. No provider or signup configuration
is changed by this release. If enabling Turnstile for email verification later,
verify the configured challenge document is reachable; this include does not
publish `/auth/bot-check`.

Validate and reload with `sudo lumora reload-tls`. Check over HTTPS that `/`
is unchanged, both sign-in pages and their assets load, `/readyz` stays healthy,
and `/nav`, `/library` and `/register` still return `404`. On the installed
extension, manually sign in and approve; test each advertised provider and
email/password with existing accounts. Remove the include and reload (or
restore the previous site config) before rolling back to an image without it.

## Preview, publish or roll back

Run the [website launcher](../../scripts/deploy_website.py) from **this app
repository**. With the local deployment skill installed, use PowerShell:

```powershell
# Build and open a local preview; no server or clean checkout needed.
uv run .\.agents\skills\deploy-to-prd\scripts\deploy-website.py
# Publish to the named target, or restore a retained website commit.
uv run .\.agents\skills\deploy-to-prd\scripts\deploy-website.py --target staging
uv run .\.agents\skills\deploy-to-prd\scripts\deploy-website.py --target staging --rollback FULL_WEBSITE_COMMIT_SHA
```

`--target` uses the app deployer's names, aliases, SSH `host`, and `use_sudo`.
Each website target requires `website_domain` as a hostname such as
`example.com`. Publishing passes this domain to the website builder and archives
only the selected edition from a fresh output directory, not a local preview.
Both publish and rollback use the domain to verify the selected release.
When `use_sudo` is enabled, the launcher prompts for the sudo password if
needed and writes to the prepared directory under `/opt/lumoralingo/shared/landing`.
A target with `website_host` instead uses that login without sudo; grant it
access to the landing directory before publishing.

There is no default remote target. Without the skill, run
`uv run scripts/deploy_website.py` with `--config FILE --target NAME` for remote
operations. See the [example configuration](../deployment-targets.example.json).

Publishing requires Git, OpenSSH, and a clean, tested `../lumoralingo-website`
checkout (override: `WEBSITE_REPO`). The Python launcher does not need local
Bash, WSL, or tar. The Linux host needs `curl`, `flock` and ordinary GNU tools;
no host Python, Docker access for the publisher, or S3 is needed. The release
ID is the **website commit**, not the app commit. Rollback needs its full SHA
but no website checkout. Publish to production only after explicit approval.

The website build checks the generated pages. After switching `current`,
the publisher compares the homepage served over loopback HTTPS with the
release's `index.html` and requires `/api` to return 404. If the release has
study tools, it also checks the homepage's content policy and verifies that
the script is served with the correct bytes and MIME type. A failed check restores
the previous `current` link (or removes it on first publish) and retains the
uploaded release for retry. Use `--origin-port PORT` if the host publishes HTTPS
on a port other than 443.

Origin verification does not check public TLS, Cloudflare, or browser caches.
After publishing, check the signed-out homepage at `website_domain` and the
separate App origin. For the product edition, also check `/terms` and `/privacy`
against the published legal text and dates. For the personal-study edition,
verify the ICP link, try the tools with local test files, and keep a
personal-study release as the rollback candidate.

The application still uses this repository’s normal
self-host release process. App releases do not build, deploy or roll back the
public website. No website checkout is needed to build the application.
