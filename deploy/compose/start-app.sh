#!/bin/sh
set -eu

# The app and `docker compose exec app python scripts/user_admin.py` both read
# /app/.env. Never source it as shell code or fall back to development defaults.
test -s /run/noquitlingo/app.env
ln -sf /run/noquitlingo/app.env /app/.env

if [ -n "$NOQUITLINGO_DOMAIN" ]; then
    export USE_HTTPS=true
    export CORS_ALLOWED_ORIGINS="https://$NOQUITLINGO_DOMAIN"
else
    export CORS_ALLOWED_ORIGINS="http://127.0.0.1:$NOQUITLINGO_PORT,http://localhost:$NOQUITLINGO_PORT"
fi
export WS_ALLOWED_ORIGINS="$CORS_ALLOWED_ORIGINS"

exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --timeout-keep-alive 120 \
    --proxy-headers --forwarded-allow-ips='*' --no-access-log
