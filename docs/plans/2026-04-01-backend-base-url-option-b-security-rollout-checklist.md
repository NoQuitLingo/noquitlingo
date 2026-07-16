# Backend Base URL Option B Security Rollout Checklist

## Release Gates

- [ ] Sensitive HTTP endpoints reject unauthenticated calls with `401/403`.
- [ ] Sensitive WebSocket endpoints reject missing/invalid token with policy close (`4401`).
- [ ] Web/Desktop/Mobile all honor backend override origin for API + WebSocket routing.
- [ ] Same-origin auth flow validated (`login -> refresh -> logout`).
- [ ] Cross-origin auth flow validated (`login -> refresh -> logout`) with configured ingress origin.
- [ ] Production CORS allowlist is explicit (`CORS_ALLOWED_ORIGINS`), no wildcard fallback.
- [ ] Production WebSocket origin policy is explicit (`WS_ALLOWED_ORIGINS`) or aligned with CORS policy.
- [ ] Nginx rate limiting active for `/api` and `/ws` in HTTPS server block.
- [ ] Operational endpoints (`/api/verify/health`, `/api/logs`) follow production restrictions.

## Rollout Steps

1. Deploy backend and ingress hardening first (auth, CORS, WS origin/token checks, rate limits).
2. Keep `backendOverrideEnabled=false` as default state for existing users.
3. Enable override for internal users and validate web/mobile/desktop endpoint routing.
4. Monitor auth failures, `429` rates, and voice/LLM request volume for abuse spikes.
5. Gradually expand rollout to broader user groups after stable monitoring window.

## Rollback Plan

1. Disable backend override usage (`backendOverrideEnabled=false`) and revert client target to default local/same-origin behavior.
2. Keep security hardening enabled (do not rollback auth requirements, CORS allowlist, WS checks, ingress limits).
3. Re-run smoke checks:
   - `pnpm --filter @lumoralingo/web test`
   - `uv run pytest tests/test_sensitive_endpoints_auth_required.py -v`
   - `uv run pytest tests/test_websocket_auth_guard.py -v`
4. If deploy health degrades, run `sudo lumora rollback --dry-run`, perform the
   confirmed rollback, and verify with `sudo lumora status --json`.
