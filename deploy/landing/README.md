# Public website

The public site's source, native screenshots and browser tests live in the
standalone **`lumoralingo-website`** repository. It also owns the approved
`docs/legal/terms-of-use.md` and `docs/legal/privacy-policy.md`. Build it there
with `python build.py`.

## Set up the target gateway once

Set `website_domain` in the target configuration and enable `USE_HTTPS=true`
on the Gateway. Verify that public DNS points to the intended origin and that
clients can reach it. Generate the website virtual hosts locally from the
selected target's configuration and the website checkout.

```powershell
uv run scripts/deploy_website.py --config deployment.local.json --target staging --render-gateway landing.conf
```

Place the website's certificate and key under `live/<website_domain>/` in the
Gateway's mounted TLS tree, using the filenames `fullchain.pem` and
`privkey.pem`. Certbot uses this layout when the certificate name is the
website domain. The HTTP virtual host serves the existing ACME webroot for
HTTP-01 renewals.

On the target, create `/opt/lumoralingo/shared/landing`. Find the running Gateway
image with `sudo lumora compose images gateway` and copy its stock
`/etc/nginx/templates/servers-https.conf.template` from the image. Keep the App
virtual host first with its configured `HTTPS_SERVER_NAME`. Append the
generated `landing.conf` to that template and save the combined file as
`/opt/lumoralingo/shared/site-https.conf.template`.

Merge these volumes into the operator's `shared/compose.override.yml`, keeping
other services and settings intact. Mount the parent, **not** `current` or an
individual release, so switching releases doesn't require a gateway reload.

```yaml
services:
  gateway:
    volumes:
      - /opt/lumoralingo/shared/landing:/usr/share/nginx/landing:ro
      - /opt/lumoralingo/shared/site-https.conf.template:/etc/nginx/templates/servers-https.conf.template:ro
```

### Apply the gateway configuration

Back up operator configuration before applying it. On the target, during an
operator-approved gateway change, validate Compose and recreate only the
Gateway to render the new template. This may briefly interrupt HTTPS traffic.

```bash
sudo lumora compose config --quiet
sudo lumora compose up -d --no-build --no-deps --force-recreate gateway
sudo lumora compose exec -T gateway nginx -t
```

Verify the app hostname still works. The apex can return 404 until the first
website release is published. Website publishing does not change DNS or apply
gateway configuration.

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
`example.com`. Both publish and rollback use it to verify that Gateway serves
the selected website release. When `use_sudo` is enabled, the launcher prompts
for the sudo password if needed and writes to the prepared directory under
`/opt/lumoralingo/shared/landing`. A target with `website_host` instead uses that login
without sudo; grant it access to the landing directory before publishing.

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
release's `index.html` and requires `/api` to return 404. A failed check restores
the previous `current` link (or removes it on first publish) and retains the
uploaded release for retry. Use `--origin-port PORT` if the host publishes HTTPS
on a port other than 443.

Origin verification does not check public TLS, Cloudflare, or browser caches.
After publishing to the public origin, separately check
the homepage and signed-out `/terms` and `/privacy` at `website_domain`, then
check the App origin as well. Match the legal text and dates to the published
release.

The application still uses this repository’s normal
self-host release process. App releases do not build, deploy or roll back the
public website. No website checkout is needed to build the application.
