---
name: Environment Configuration
description: Use when setting up local environment variables, bootstrapping a new development environment, or checking which root .env values are required for core app features.
---

# Environment Configuration

Create a `.env` file in the project root. Use `.env.example` for the full option set.

## Minimum Local Setup

```env
# Required for LLM features
DEEPSEEK_API_KEY=your_key
MODEL_NAME=deepseek-v4-flash

# Required for Voice feature
GEMINI_API_KEY=your_key

# Database
DATABASE_URL=postgresql+asyncpg://postgres:postgres@localhost:5432/lumoralingo_practice

# Authentication (Generate with: openssl rand -hex 32)
SECRET_KEY=your-32-byte-hex-secret-key
ALLOW_REGISTRATION=true
```

## Notes

- Keep runtime app settings in the project root `.env`.
- Self-host operators start from `deploy/self-host/.env.example`; the installed
  user-owned configuration lives at `/opt/lumoralingo/shared/.env`.
- For dictionary remote mode in local development, also verify the dictionary runtime env described in `docs/playbooks/dictionary-runtime.md`.

## Podcast Discovery (Discovery Only)

Podcast discovery defaults to Apple. Podcast Index credentials are backend-only:
never place them in `VITE_*`, `EXPO_PUBLIC_*`, browser, Mobile, generated API
responses, logs, or diagnostics.

```env
PODCAST_DISCOVERY_ENABLED_PROVIDERS=apple
PODCAST_DISCOVERY_DEFAULT_PROVIDER=apple
PODCAST_DISCOVERY_FALLBACK_PROVIDER=apple
PODCAST_DISCOVERY_TIMEOUT_SECONDS=12
PODCAST_DISCOVERY_MAX_RESULTS=50
PODCAST_DISCOVERY_ALLOW_EXPLICIT=false
PODCAST_INDEX_API_KEY=
PODCAST_INDEX_API_SECRET=
PODCAST_INDEX_USER_AGENT=LumoraLingo/<version> (<contact>)
```

`PODCAST_DISCOVERY_ENABLED_PROVIDERS` accepts a comma-separated list. The
backend uses `PODCAST_DISCOVERY_DEFAULT_PROVIDER` as the primary discovery provider and
may use `PODCAST_DISCOVERY_FALLBACK_PROVIDER` after an eligible technical
failure. There is currently no account-level provider switch in the clients.
Add `podcast_index` only after its commercial-use, quota, caching, and
attribution requirements are approved and credentials are injected securely.
Before doing so, replace the User-Agent placeholders with the deployed product
version and a monitored contact.

Podcast discovery is English-only. Apple uses the US storefront and requests
English response metadata; when Apple includes a feed language tag, the backend
filters it to English. Podcast Index requests use `lang=en` and normalize
results to English language tags. `PODCAST_DISCOVERY_ALLOW_EXPLICIT` defaults
to `false`, which asks providers to omit feeds marked explicit. Setting it to
`true` only changes discovery results; it does not alter subscribed feeds or
episode playback.

`PODCAST_ALLOW_PRIVATE_FEED_URLS=true` is a self-host-only trust decision for
operator-supplied RSS URLs. It permits RFC1918, IPv6 ULA, and loopback RSS
destinations, but still blocks link-local/cloud-metadata, multicast, and
unspecified addresses. Discovery and artwork requests remain public-network-only.
The current integration stores and renders the existing server-generated AI
transcript fields; it does not fetch Publisher transcript or chapter bodies.

Podcast metadata fetchers honor only explicit `PROXY_URL`; ambient `HTTP_PROXY`
and related environment variables are disabled. Treat that proxy as a trusted
egress security boundary. DNS is still resolved locally and the validated IP is
sent as the proxy target. A domain's `198.18.0.0/15` fake-IP answer is accepted
only with an explicit proxy; a literal fake-IP URL and direct fallback are
blocked.

The subscribed-feed scheduler remains independently configurable:

```env
PODCAST_AUTO_REFRESH_ENABLED=true
PODCAST_AUTO_REFRESH_INTERVAL_SECONDS=43200
PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS=300
```

## Related Playbooks

- Database setup and migrations: `docs/playbooks/database-management.md`
- Dictionary runtime env: `docs/playbooks/dictionary-runtime.md`
