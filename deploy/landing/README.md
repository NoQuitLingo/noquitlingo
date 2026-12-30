# Public website

The public site's source, native screenshots and browser tests live in the
standalone **`noquitlingo-website`** repository. It also owns the approved
`docs/legal/terms-of-use.md` and `docs/legal/privacy-policy.md`. Build the product
edition there with `python build.py`, or the personal-study homepage with
`python build.py --domain lumoralingo.cn`.

## Set up the target Gateway

Use a Gateway image with the `sites-enabled` include and a compatible HTTPS
Runtime that mounts both `gateway/sites-enabled/` and `landing/` as shown below.
Check that `noquitlingo version` meets the Release manifest's minimum.
Set `website_domain` in the target configuration and enable `USE_HTTPS=true`.
Verify that public DNS points to the intended origin and clients can reach it.
Render one `.conf` for the selected target from the website checkout:

```powershell
uv run scripts/deploy_website.py --config deployment.local.json --target staging --render-gateway landing.conf
```

Place the website's certificate and key under `live/<website_domain>/` in the
Gateway's mounted TLS tree, using the filenames `fullchain.pem` and
`privkey.pem`. Certbot uses this layout when the certificate name is the
website domain. The HTTP virtual host serves the existing ACME webroot for
HTTP-01 renewals.

The HTTPS Runtime provides two read-only directory mounts from
`/opt/noquitlingo/shared`:

| Host directory           | Gateway mount               | Owner                                                    |
| ------------------------ | --------------------------- | -------------------------------------------------------- |
| `gateway/sites-enabled/` | `/etc/nginx/sites-enabled/` | Gateway operator; one generated `.conf` per target       |
| `landing/`               | `/usr/share/nginx/landing/` | Website publisher; `releases/` and the `current` symlink |

With the rendered file on the target, install it as operator-owned configuration:

```bash
sudo install -d -o root -g root -m 0755 /opt/noquitlingo/shared/gateway/sites-enabled
sudo install -o root -g root -m 0644 landing.conf /opt/noquitlingo/shared/gateway/sites-enabled/landing.conf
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
at the same paths can use `sudo noquitlingo reload-tls`. It validates Nginx config
before reloading and checks App ingress. Also check the website over HTTPS by
its own hostname; restore the previous `.conf` and reload if it fails. The
apex can return 404 until the first site content publish. Website publishing
does not change DNS or reload the Gateway.

To [connect the Chrome extension](../../docs/playbooks/environment-configuration.md#chrome-extension-pairing), use the mobile app.

## Preview, publish or roll back

Run the [website launcher](../../scripts/deploy_website.py) from **this app
repository**:

```powershell
# Build and open a local preview; no server or clean checkout needed.
uv run scripts/deploy_website.py
# Publish to the named target, or restore a retained website commit.
uv run scripts/deploy_website.py --config deployment.local.json --target staging
uv run scripts/deploy_website.py --config deployment.local.json --target staging --rollback FULL_WEBSITE_COMMIT_SHA
```

`--target` uses the app deployer's names, aliases, SSH `host`, and `use_sudo`.
Each website target requires `website_domain` as a hostname such as
`example.com`. Publishing passes this domain to the website builder and archives
only the selected edition from a fresh output directory, not a local preview.
Both publish and rollback use the domain to verify the selected release.
When `use_sudo` is enabled, the launcher prompts for the sudo password if
needed and writes to the prepared directory under `/opt/noquitlingo/shared/landing`.
A target with `website_host` instead uses that login without sudo; grant it
access to the landing directory before publishing.

There is no default remote target. Use an external or Git-ignored copy of the
[example configuration](../deployment-targets.example.json). The same
[target safeguards](../../docs/playbooks/self-host-release.md#deployment-targets)
apply after alias resolution: production requires explicit authorization and
`--target NAME --confirm-production`, including for rollback.

Publishing requires Git, OpenSSH, and a clean, tested `../noquitlingo-website`
checkout. For a different location, set `WEBSITE_REPO` to the checkout path
before previewing or publishing. The Python launcher does not need local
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
