# Public website

The source, native screenshots and browser tests for `lumoralingo.com` live in
the standalone **`lumoralingo-website`** repository. It also owns the approved
`docs/legal/terms-of-use.md` and `docs/legal/privacy-policy.md`. Build it there
with `python build.py`.

## Set up the target gateway once

### Existing site

Keep its existing mount and vhost. If the mounted
`/opt/lumoralingo/shared/site-https.conf.template` doesn't have
both exact `/terms` and `/privacy` locations, back it up and merge those two
locations from the website repository's `deploy/servers.conf.template` into the
apex HTTPS vhost. Apply the Gateway-only change below before publishing the
first release with legal pages. Later copy-only updates don't need this step.

### New site

Before the first publish, configure HTTPS for both `app.lumoralingo.com` and
`lumoralingo.com` in the same gateway. Keep the app host first/default and TLS
valid for both names. Set `USE_HTTPS=true` and
`HTTPS_SERVER_NAME=app.lumoralingo.com`.

Create `/opt/lumoralingo/shared/landing` if it is missing. Find the deployed
Gateway image with `sudo lumora compose images gateway`. Copy its stock
`/etc/nginx/templates/servers-https.conf.template` from the **image**, not from
an already customized container. Append the current website checkout's
`deploy/servers.conf.template` to the stock template once, preserving any other
operator-owned hosts. Save the combined template as
`/opt/lumoralingo/shared/site-https.conf.template`. The apex
server must have `root /usr/share/nginx/landing/current;`.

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
When `use_sudo` is enabled, the launcher prompts for the sudo password if needed
and installs the website under `/opt/lumoralingo/shared/landing` without changing
app-directory permissions. A target with `website_host` instead uses that login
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

Publish and rollback verify the selected homepage, the Arabic locale page
(if present), and both legal pages when the release contains them, over
loopback HTTPS. Both legal pages must be present and match the selected files.
An older release may predate both pages; rolling back to it won't serve them.
The check also requires `/api` to return 404. A failed check restores the previous
`current` link (or removes it on first publish) and retains the uploaded release
for retry. Use
`--origin-port PORT` if the host publishes HTTPS on a port other than 443.

Origin verification does not check public TLS, Cloudflare, or browser caches.
After publishing to the public origin, separately check
`https://lumoralingo.com/`, signed-out `/terms` and `/privacy` with the approved
text and dates, and `https://app.lumoralingo.com/`.

The application at `app.lumoralingo.com` still uses this repository’s normal
self-host release process. App releases do not build, deploy or roll back the
public website. No website checkout is needed to build the application.
