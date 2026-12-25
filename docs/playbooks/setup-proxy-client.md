---
name: Standalone Egress Proxy
description: Deploy and operate the standalone mihomo egress proxy and MetaCubeXD dashboard used by Self-host.
---

# Standalone Egress Proxy (mihomo + MetaCubeXD)

## Contract

Deploy the proxy outside the NoQuitLingo installation and connect the App to it
through the explicit `PROXY_URL` setting. The proxy is operator-owned state: a
normal `noquitlingo install`, update, rollback, restore, or cleanup must not create,
upgrade, or remove it.

The default deployment uses:

- the official stable `mihomo` image as the proxy core;
- MetaCubeXD static assets served by mihomo itself at `/ui/`;
- one authenticated `mixed-port` for both HTTP and SOCKS5 clients;
- a controller secret and an SSH tunnel for dashboard access;
- either a Mihomo-compatible subscription or a manually configured VLESS
  Reality node.

MetaCubeXD adds traffic, connection, proxy-group, latency, rule, and live-log
visibility. This standard dashboard can update providers and switch nodes, but
it does not add browser-based profile import or full YAML editing; those are
control-agent features of the larger MetaCubeXD all-in-one server described under
[Dashboard Scope](#dashboard-scope).

This is an explicit-proxy deployment. Do not enable TUN, host networking,
`/dev/net/tun`, `NET_ADMIN`, `pid: host`, or `cap_add: ALL`: NoQuitLingo sends
selected outbound requests to `PROXY_URL` and does not need transparent host
traffic capture.

| Consumer         | Host binding               | Container service      | Exposure rule                     |
| ---------------- | -------------------------- | ---------------------- | --------------------------------- |
| NoQuitLingo app  | `${DOCKER_BRIDGE_IP}:7890` | mihomo mixed port      | Docker bridge only, authenticated |
| Operator browser | `127.0.0.1:9090`           | controller plus `/ui/` | SSH tunnel only, secret required  |

Never publish 7890 or 9090 on `0.0.0.0` or a public interface. Keep host and
cloud firewalls closed for both ports. The controller is a high-privilege API,
not a read-only metrics endpoint.

## 1. Prepare The Host Directory

The examples use `/opt/proxy-client`, deliberately outside
`/opt/noquitlingo`:

```bash
sudo install -d -m 700 -o "$USER" -g "$USER" \
  /opt/proxy-client/data/providers
cd /opt/proxy-client
umask 077
```

Generate two different secrets and keep their output out of tickets, chat, and
shared shell history:

```bash
# Paste into data/config.yaml as the NoQuitLingo proxy password.
openssl rand -hex 24

# Paste into .env as MIHOMO_API_SECRET.
openssl rand -hex 32
```

The mixed-port password and controller secret protect different interfaces. Do
not reuse them.

## 2. Pin The Core And Docker Bridge

Create `/opt/proxy-client/.env`:

```env
# Reviewed stable example as of 2026-08-11. Upgrade deliberately; do not use
# latest or Alpha in an unattended production deployment.
MIHOMO_IMAGE=docker.io/metacubex/mihomo:v1.19.29

DOCKER_BRIDGE_IP=172.17.0.1
PROXY_HOST_PORT=7890
MIHOMO_API_SECRET='REPLACE_WITH_CONTROLLER_SECRET'
```

Confirm the actual host bridge address before continuing:

```bash
ip -4 addr show docker0
```

Set `DOCKER_BRIDGE_IP` to the address on `docker0` if it is not `172.17.0.1`.
It must be reachable from the NoQuitLingo App container. Keep `PROXY_HOST_PORT` and
the port in the App's `PROXY_URL` identical.

The core image tag is intentionally pinned. Review the upstream release notes
and change it during an explicit upgrade instead of allowing a restart to pull
unrelated code. For a stricter production record, also save the pulled image's
multi-platform digest; tags are human-readable but mutable.

## 3. Create The Compose Project

Create `/opt/proxy-client/compose.yaml`:

```yaml
services:
  mihomo:
    image: "${MIHOMO_IMAGE:?MIHOMO_IMAGE is required}"
    restart: unless-stopped
    security_opt:
      - no-new-privileges:true
    environment:
      # Force the management boundary even if config.yaml is later replaced.
      CLASH_OVERRIDE_EXTERNAL_CONTROLLER: "0.0.0.0:9090"
      CLASH_OVERRIDE_SECRET: "${MIHOMO_API_SECRET:?MIHOMO_API_SECRET is required}"
    volumes:
      - ./data:/root/.config/mihomo
    ports:
      - "${DOCKER_BRIDGE_IP:?DOCKER_BRIDGE_IP is required}:${PROXY_HOST_PORT:-7890}:7890/tcp"
      - "127.0.0.1:9090:9090/tcp"
    healthcheck:
      test:
        - CMD-SHELL
        - >-
          wget -qO- --header="Authorization: Bearer $${CLASH_OVERRIDE_SECRET}"
          http://127.0.0.1:9090/version >/dev/null
      interval: 30s
      timeout: 5s
      start_period: 30s
      retries: 3
```

The controller listens on all interfaces _inside_ the container so Docker can
publish it, while the host binding keeps it on loopback. MetaCubeXD is served by
that same controller, so there is no second container, management port, or CORS
configuration.

Only TCP is published. NoQuitLingo's HTTP(S) and WebSocket requests do not require a
SOCKS UDP association. Add a UDP mapping only for a separately reviewed
consumer that proves it needs one.

## 4. Configure mihomo

### Subscription mode

Use this when the provider returns a Mihomo/Clash proxy-provider document or a
supported base64 URI subscription. Create
`/opt/proxy-client/data/config.yaml` and replace both
`REPLACE_WITH_...` values:

```yaml
mixed-port: 7890
allow-lan: true
bind-address: "*"
authentication:
  - "noquitlingo:REPLACE_WITH_PROXY_PASSWORD"

mode: rule
log-level: info
ipv6: false
find-process-mode: off
unified-delay: true
tcp-concurrent: true

# Compose overrides this address and supplies the secret.
external-controller: "0.0.0.0:9090"

# Serve the official MetaCubeXD static build from this controller's /ui/ path.
external-ui: ui
external-ui-name: metacubexd
external-ui-url: "https://github.com/MetaCubeX/metacubexd/archive/refs/heads/gh-pages.zip"

profile:
  store-selected: true
  store-fake-ip: false

proxy-providers:
  upstream:
    type: http
    url: "REPLACE_WITH_MIHOMO_COMPATIBLE_SUBSCRIPTION_URL"
    path: ./providers/upstream.yaml
    interval: 21600
    size-limit: 10485760
    health-check:
      enable: true
      url: "https://www.gstatic.com/generate_204"
      interval: 600
      timeout: 5000
      lazy: true
      expected-status: 204

proxy-groups:
  - name: EGRESS
    type: select
    use:
      - upstream

rules:
  # Defense in depth: NoQuitLingo fetchers also validate destinations, but this
  # egress boundary must not become a route to local or special-use services.
  - "IP-CIDR,0.0.0.0/8,REJECT"
  - "IP-CIDR,10.0.0.0/8,REJECT"
  - "IP-CIDR,100.64.0.0/10,REJECT"
  - "IP-CIDR,127.0.0.0/8,REJECT"
  - "IP-CIDR,169.254.0.0/16,REJECT"
  - "IP-CIDR,172.16.0.0/12,REJECT"
  - "IP-CIDR,192.168.0.0/16,REJECT"
  - "IP-CIDR,224.0.0.0/4,REJECT"
  - "IP-CIDR,240.0.0.0/4,REJECT"
  - "IP-CIDR6,::1/128,REJECT"
  - "IP-CIDR6,fc00::/7,REJECT"
  - "IP-CIDR6,fe80::/10,REJECT"
  - "MATCH,EGRESS"
```

The subscription URL is a secret because it commonly embeds an access token.
An Xray `config.json` is not a compatible provider document. The provider
cache, selected proxy, and UI files persist under `./data`.

The private-address rules intentionally fail closed. If the operator has
explicitly enabled `PODCAST_ALLOW_PRIVATE_FEED_URLS=true`, design and document a
narrower private route instead of deleting every guard. This differs from the
old Xray template, which routed all private destinations directly.

### Single VLESS Reality node

If there is no compatible subscription, remove `proxy-providers` from the
configuration above and replace `proxy-groups` with the following `proxies` and
`proxy-groups` blocks. Keep the inbound, controller, UI, profile, and rules
blocks.

```yaml
proxies:
  - name: vless-reality
    type: vless
    server: REPLACE_WITH_SERVER_HOST
    port: 443
    uuid: REPLACE_WITH_UUID
    udp: true
    flow: xtls-rprx-vision
    packet-encoding: xudp
    encryption: ""
    network: tcp
    tls: true
    servername: REPLACE_WITH_REALITY_SERVER_NAME
    client-fingerprint: chrome
    reality-opts:
      public-key: REPLACE_WITH_REALITY_PUBLIC_KEY
      short-id: REPLACE_WITH_REALITY_SHORT_ID

proxy-groups:
  - name: EGRESS
    type: select
    proxies:
      - vless-reality
```

Map the old Xray fields rather than copying its JSON:

| Xray VLESS/Reality field | mihomo field                    |
| ------------------------ | ------------------------------- |
| `address`                | `server`                        |
| `port`                   | `port`                          |
| user `id`                | `uuid`                          |
| user `flow`              | `flow`                          |
| `security: reality`      | `tls: true` plus `reality-opts` |
| `serverName`             | `servername`                    |
| `fingerprint`            | `client-fingerprint`            |
| `publicKey`              | `reality-opts.public-key`       |
| `shortId`                | `reality-opts.short-id`         |

This mapping applies only to VLESS + Reality + TCP + Vision. For WebSocket,
gRPC, XHTTP, or different TLS parameters, use the matching official mihomo
transport fields and validate the real node configuration. Do not mechanically
rename Xray fields or enable `skip-cert-verify` to hide a mismatch.

## 5. Validate And Start

Protect the local state, render Compose, pull the pinned image, and ask mihomo
to validate its configuration before starting it:

```bash
cd /opt/proxy-client
chmod 600 .env data/config.yaml
chmod 700 data data/providers
docker compose config --quiet
docker compose pull
docker compose run --rm --no-deps mihomo -t -d /root/.config/mihomo
docker compose up -d
docker compose ps
docker compose logs --tail=100 mihomo
```

Do not continue if the config test reports an unknown field, invalid node, or
unusable provider. A provider can be syntactically valid while all its nodes
are offline, so complete the functional checks below as well.

On first start, mihomo downloads the official MetaCubeXD `gh-pages` build into
the persistent UI directory. This rolling branch makes first-install UI content
convenient but not perfectly reproducible. It is not re-downloaded on every
container restart; update it only as an explicit operation.

## 6. Open MetaCubeXD Safely

From the operator workstation, create the SSH forward and leave the session
running:

```bash
ssh -N -L 9090:127.0.0.1:9090 operator@your-server
```

Open `http://127.0.0.1:9090/ui/` and enter `MIHOMO_API_SECRET`. If the connection
form asks for a backend address, use `http://127.0.0.1:9090`. The UI and API
share one origin, so no `external-controller-cors` block is needed.

Do not expose this endpoint through the public NoQuitLingo Gateway. A controller
client can inspect traffic metadata, switch proxies, close connections, change
runtime settings, and invoke update operations.

### Dashboard Scope

The default same-origin dashboard is the best fit when the goal is a less
primitive operational view. If browser-based profile import, subscription
creation, or full YAML editing is a requirement, use the official
`ghcr.io/metacubex/metacubexd-server` architecture only as a separately
reviewed advanced deployment. It adds a control agent, writable `/data`, a
second control token, and a larger attack and backup surface. As of 2026-08-11,
the current stable server tag was `v1.271.0`; recheck the latest release before
designing that mode.

If strict UI version pinning matters more than same-origin simplicity, the
official standalone `ghcr.io/metacubex/metacubexd:<version>` image is another
option. It adds a second container and requires an exact CORS origin. Do not
silently substitute either architecture into this default Compose file.

## 7. Configure NoQuitLingo

Edit the installed Self-host environment:

```bash
sudoedit /opt/noquitlingo/shared/.env
```

Set an explicit authenticated proxy URL. The generated hexadecimal password is
already URL-safe, and mihomo's mixed port accepts both HTTP CONNECT and SOCKS5
on the same port:

```env
PROXY_URL='http://noquitlingo:REPLACE_WITH_PROXY_PASSWORD@<DOCKER_BRIDGE_IP>:<PROXY_HOST_PORT>'
# Also supported:
# PROXY_URL='socks5h://noquitlingo:REPLACE_WITH_PROXY_PASSWORD@<DOCKER_BRIDGE_IP>:<PROXY_HOST_PORT>'
```

Current NoQuitLingo builds preserve the logical TLS SNI and certificate hostname when
an HTTP CONNECT tunnel targets a DNS-pinned IP. Builds without that compatibility
fix can fail backend Podcast audio proxy/download requests with an IP certificate
mismatch; keep those deployments on `socks5h://` until the App is upgraded. RSS,
publisher-chapter, and artwork requests use normal hostname transport. Do not
disable `OUTBOUND_SSL_VERIFY`. A normal domain-based proxy probe does not exercise
the pinned-IP/SNI boundary used by backend audio.

Use the actual `DOCKER_BRIDGE_IP` and `PROXY_HOST_PORT` from the proxy project's
`.env`. NoQuitLingo podcast fetchers intentionally ignore ambient `HTTP_PROXY`,
`HTTPS_PROXY`, and `ALL_PROXY`; `PROXY_URL` is the supported contract.

Recreate only the App so Compose reloads the edited environment:

```bash
sudo noquitlingo compose config --quiet
sudo noquitlingo compose up -d --no-build --no-deps --force-recreate app
sudo noquitlingo status
```

`docker restart` and `docker compose restart` do not reload an env file.

## 8. Verify The Complete Path

### Controller and UI

Run these on the proxy host. Reading the controller secret interactively avoids
putting it in shell history:

```bash
read -rsp 'Controller secret: ' MIHOMO_CONTROLLER_SECRET; echo
curl --fail --show-error --silent \
  -H "Authorization: Bearer ${MIHOMO_CONTROLLER_SECRET}" \
  http://127.0.0.1:9090/version
curl --fail --show-error --silent \
  http://127.0.0.1:9090/ui/ >/dev/null
unset MIHOMO_CONTROLLER_SECRET
```

### Proxy egress from the host

```bash
read -rsp 'Proxy password: ' MIHOMO_PROXY_PASSWORD; echo
curl --fail --show-error --silent \
  --proxy "http://noquitlingo:${MIHOMO_PROXY_PASSWORD}@<DOCKER_BRIDGE_IP>:<PROXY_HOST_PORT>" \
  --output /dev/null --write-out 'HTTP %{http_code}\n' \
  https://www.gstatic.com/generate_204
unset MIHOMO_PROXY_PASSWORD
```

Use the actual bridge address and port. Keep the configured username on existing installations; `noquitlingo` is an example for a new installation. Expect `HTTP 204`.

### Proxy egress from the NoQuitLingo App container

```bash
sudo noquitlingo compose exec -T app sh -lc \
  'curl --fail --show-error --silent --proxy "$PROXY_URL" \
    --output /dev/null --write-out "HTTP %{http_code}\n" \
    https://www.gstatic.com/generate_204'
```

Expect `HTTP 204`. This proves basic egress but does not exercise podcast URL
pinning. Run the production RSS transport through the same fixed-IP/SNI path:

```bash
sudo noquitlingo compose exec -T app python - <<'PY'
import asyncio

from app.services.content.podcast.podcast_feed_fetch import BoundedPodcastFeedFetcher


async def main() -> None:
    fetcher = BoundedPodcastFeedFetcher(timeout_seconds=30, retry_count=0)
    async with fetcher.client() as client:
        document = await fetcher.fetch(
            client,
            "https://feeds.npr.org/510289/podcast.xml",
            max_body_bytes=32 * 1024 * 1024,
        )
    assert document.response_bytes > 0
    print("RSS pinned TLS: OK")


asyncio.run(main())
PY
```

Expect `RSS pinned TLS: OK`. Then run a real podcast refresh or other affected
NoQuitLingo workflow and confirm in MetaCubeXD that:

- the connection appears under the expected `EGRESS` node;
- the node latency check succeeds;
- logs contain no repeated authentication, provider, DNS, or handshake errors.

Check which [speech recognition profiles](environment-configuration.md#speech-recognition-profiles)
own Live CC, dictation and alignment. `REALTIME_CAPTION_USE_PROXY=true`
(the default) allows their cloud WebSockets to use `PROXY_URL`; `false`
bypasses it. Loopback Voxtral never uses a proxy. Clip HTTPS requests use
`PROXY_URL` independently. Worker jobs and Alibaba file submission and polling
connect directly, without ambient HTTP proxies. Operator-funded Alibaba result
downloads can use `PROXY_URL` but do not carry the Alibaba API key.

For authorized tests, verify each affected WebSocket through session readiness
and audio delivery before accepting a proxy migration. A TCP connection to
port 7890 alone is not proof. Do not log signed URLs, keys or audio.

## 9. Migrate From The Old Xray Playbook

Do not overwrite a working Xray directory in place. Stage this stack in
`/opt/proxy-client-mihomo` with `PROXY_HOST_PORT=17890`, validate it, temporarily
point NoQuitLingo's `PROXY_URL` at port 17890, and run the complete verification
above. After it succeeds:

1. Keep a protected copy of the old Xray Compose file and `config.json` until
   the new path has survived a normal operating period.
2. Stop the old Xray Compose project.
3. Either keep the reviewed port 17890 or switch mihomo to 7890 and recreate
   the NoQuitLingo App with the matching `PROXY_URL`.
4. Remove the old 7891 mapping from firewall rules only after confirming no
   other consumer uses it. Mihomo's 7890 mixed port handles both HTTP and
   SOCKS5 clients.

This migration also changes private-address handling from direct access to
explicit rejection and adds mixed-port authentication. Verify any intentionally
private feed and every proxy-consuming workflow before stopping Xray.

## 10. Operations And Troubleshooting

### Deliberate upgrade and rollback

Review the stable mihomo release notes, edit only `MIHOMO_IMAGE`, then:

```bash
cd /opt/proxy-client
docker compose pull
docker compose run --rm --no-deps mihomo -t -d /root/.config/mihomo
docker compose up -d
docker compose ps
```

Re-run the controller, UI, host egress, App-container egress, and real workflow
checks. To roll back, restore the previous image tag and matching configuration
together; newer fields may not be understood by an older core. Never delete the
`data` directory or use it as disposable container state.

MetaCubeXD's `external-ui-url` follows the official rolling `gh-pages` branch.
Treat the dashboard's UI update action as a separate change: back up the
persistent UI directory, update it deliberately, and recheck `/ui/` plus the
controller connection. If the exact UI artifact must be reproducible, switch to
the separately pinned panel-container architecture described above.

### Common failures

- **App cannot connect:** confirm `DOCKER_BRIDGE_IP`, `PROXY_HOST_PORT`, the host
  binding shown by `docker compose ps`, mixed-port credentials, and host
  firewall rules.
- **MetaCubeXD returns 404:** inspect mihomo logs for the first-start UI download
  and confirm `data/ui/metacubexd` exists. The core can proxy traffic even when
  optional UI download failed.
- **Panel loads but API returns 401:** enter `MIHOMO_API_SECRET`, not the
  mixed-port password. Recreate mihomo after editing `.env`; a restart does not
  reload container environment.
- **Provider is empty:** confirm the URL returns a Mihomo-compatible provider,
  inspect `docker compose logs mihomo`, and check `data/providers/upstream.yaml`.
  Do not publish the file; it can contain node credentials.
- **VLESS Reality handshake fails:** recheck `servername`, public key, short ID,
  UUID, flow, and client fingerprint against the server. A reachable TCP port
  does not validate these values.
- **Private feed now fails:** this is the default egress policy. Revisit the
  explicit `PODCAST_ALLOW_PRIVATE_FEED_URLS` trust decision and add only the
  minimum route required.
- **Selection reverts after restart:** keep the entire mihomo home directory
  mounted; `profile.store-selected` writes state there.

## Upstream References

- [mihomo general configuration](https://wiki.metacubex.one/en/config/general/)
- [mihomo proxy ports](https://wiki.metacubex.one/en/config/inbound/port/)
- [mihomo proxy providers](https://wiki.metacubex.one/en/config/proxy-providers/)
- [mihomo proxy groups](https://wiki.metacubex.one/en/config/proxy-groups/)
- [mihomo VLESS fields](https://wiki.metacubex.one/en/config/proxies/vless/)
- [mihomo transport fields](https://wiki.metacubex.one/en/config/proxies/transport/)
- [MetaCubeXD deployment and security guidance](https://github.com/MetaCubeX/metacubexd#deployment)
- [mihomo stable releases](https://github.com/MetaCubeX/mihomo/releases)
- [MetaCubeXD stable releases](https://github.com/MetaCubeX/metacubexd/releases)
- [HTTPX proxy authentication](https://www.python-httpx.org/advanced/proxies/#authentication)
- [websockets 15.0.1 proxy authentication](https://websockets.readthedocs.io/en/15.0.1/topics/proxies.html)
- [Primary-source research for this revision](../research/2026-08-11-mihomo-metacubexd-proxy-playbook.md)

Related NoQuitLingo contracts are documented in
[Environment Configuration](environment-configuration.md) and
[Single-host Deployment](self-host-release.md).
