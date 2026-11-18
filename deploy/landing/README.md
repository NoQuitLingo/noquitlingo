# Public landing placeholder

A static, dependency-free introduction for `https://lumoralingo.com`, styled
like a rendered Markdown document: simple headings, paragraphs, and a short list.
The visitor-facing page has no app link or redirect, JavaScript, API calls,
analytics, or external asset requests. Application hostnames below are deployment
configuration only, not landing-page navigation.

## Self-host integration

- Keep the existing Gateway image and default application virtual host.
- Append `servers.conf.template` to that image's stock
  `/etc/nginx/templates/servers-https.conf.template`. Mount the combined template
  read-only at the same container path using the operator's Compose override.
- Mount this directory read-only at `/usr/share/nginx/landing`.
- Set `HTTPS_SERVER_NAME=app.lumoralingo.com`, retaining `USE_HTTPS=true`.
- Set `CORS_ALLOWED_ORIGINS` and `WS_ALLOWED_ORIGINS` to
  `["https://app.lumoralingo.com","https://staging-origin.lumoralingo.com"]`.
- The TLS certificate must cover both apex and app hostnames. The existing
  apex-plus-wildcard Origin CA certificate does; no new certificate is needed.
- Keep the application virtual host first/default: the runtime probes the
  Gateway by loopback IP. The landing virtual host does not expose API routes.

Back up the operator configuration before applying this customization. Store
custom files under `shared/`, not inside an immutable Runtime or image. Validate
with the exact Gateway image and use the installed runtime to apply changes.
When updating the Gateway image, regenerate the combined template from its new
stock template rather than silently retaining an older application template.

The owner must point the proxied `app` DNS record at the same origin. The apex
record stays unchanged. Changing hostnames does not migrate browser cookies or
local storage: users sign in again, while server-side accounts and data remain.

`sw.js` retires the app's former apex service worker without deleting caches,
local storage, or IndexedDB. Existing visitors may need to reload once more after
that worker update. The landing page itself does not register a service worker;
the app subdomain keeps the normal application's offline behavior.
