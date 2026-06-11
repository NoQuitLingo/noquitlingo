#!/bin/bash
set -e

# Configuration
DEPLOY_DIR=$(dirname "$0")/..
cd "$DEPLOY_DIR"
DEPLOY_CONFIG_FILE=".env.build"
RUNTIME_ENV_FILE=".env"

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

redact_proxy() {
    local proxy_value="${1:-}"
    if [[ -z "$proxy_value" ]]; then
        echo "(empty)"
        return
    fi
    echo "$proxy_value" | sed -E 's#(https?://)[^/@]+@#\1***:***@#'
}

# Parse Arguments
MODE="quick"
SEED_DATA=false
PRUNE_DANGLING=true
WITH_DICTIONARY_TOOLCHAIN=false
WITH_CONTENT_OCR_LOCAL_CPU=false
BUILD_ON_SERVER="false"
APP_IMAGE="deploy-app"
APP_TAG="latest"
APT_MIRROR="tuna"
APT_FORCE_IPV4="true"
BUILD_PROXY_MODE="auto"
UV_HTTP_TIMEOUT="180"
UV_INDEX_URL=""
UV_EXTRA_INDEX_URL=""
UV_SYNC_RETRIES="4"
UV_SYNC_RETRY_DELAY="15"

CLI_APT_MIRROR=""
CLI_BUILD_PROXY_MODE=""
CLI_BUILD_ON_SERVER=""
CLI_DEPLOY_CONFIG_FILE=""
CLI_RUNTIME_ENV_FILE=""
CLI_WITH_CONTENT_OCR_LOCAL_CPU=""

# Keep shell-exported proxy values before loading runtime env.
# This avoids runtime .env values accidentally affecting build networking.
EXTERNAL_HTTP_PROXY="${HTTP_PROXY:-}"
EXTERNAL_HTTPS_PROXY="${HTTPS_PROXY:-}"
EXTERNAL_NO_PROXY="${NO_PROXY:-}"
EXTERNAL_http_proxy="${http_proxy:-}"
EXTERNAL_https_proxy="${https_proxy:-}"
EXTERNAL_no_proxy="${no_proxy:-}"

help() {
    echo "Usage: $0 [OPTIONS]"
    echo "Options:"
    echo "  --quick     (Default) Incremental update using cache. Fast."
    echo "  --full      Clean install. Removes cache, prune resources, reseeds data. Slow."
    echo "  --with-dict Build app image with dictionary toolchain (readmdict/python-lzo)."
    echo "  --with-ocr-cpu Build app image with local CPU OCR dependencies (PaddleOCR/PaddlePaddle)."
    echo "  --build     Build app image on server before up (default: off)."
    echo "  --no-build  Skip server build and use preloaded image (default)."
    echo "  --config <file>     Deploy config file (default: deploy/.env.build)."
    echo "  --env-file <file>   Runtime env file for docker compose (default: deploy/.env)."
    echo "  --apt-mirror <default|tuna|aliyun>  Choose apt mirror for image build (default: tuna)."
    echo "  --cn        Alias for --apt-mirror tuna."
    echo "  --global    Alias for --apt-mirror default."
    echo "  --build-proxy      Force pass HTTP(S)_PROXY to docker build args."
    echo "  --no-build-proxy   Do not pass proxy args to docker build."
    echo ""
    echo "Deploy config file (optional): deploy/.env.build"
    echo "  DEPLOY_RUNTIME_ENV_FILE=.env"
    echo "  DEPLOY_BUILD_ON_SERVER=false"
    echo "  DEPLOY_APP_IMAGE=deploy-app"
    echo "  DEPLOY_APP_TAG=latest"
    echo "  DEPLOY_APT_MIRROR=tuna|default|aliyun"
    echo "  DEPLOY_APT_FORCE_IPV4=true|false"
    echo "  DEPLOY_BUILD_PROXY_MODE=auto|force|off"
    echo "  DEPLOY_UV_HTTP_TIMEOUT=180"
    echo "  DEPLOY_UV_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple"
    echo "  DEPLOY_UV_EXTRA_INDEX_URL=https://pypi.org/simple"
    echo "  DEPLOY_UV_SYNC_RETRIES=4"
    echo "  DEPLOY_UV_SYNC_RETRY_DELAY=15"
    echo "  DEPLOY_INSTALL_CONTENT_OCR_LOCAL_CPU=false"
    echo "  DEPLOY_HTTP_PROXY=http://host:port"
    echo "  DEPLOY_HTTPS_PROXY=http://host:port"
    echo "  DEPLOY_NO_PROXY=localhost,127.0.0.1,.local"
    echo "  --no-prune  Keep dangling images after deploy (default is auto-prune)."
    echo "  --help      Show this help message."
    exit 0
}

while [[ "$#" -gt 0 ]]; do
    case $1 in
        --full) MODE="full"; SEED_DATA=true ;;
        --quick) MODE="quick" ;;
        --with-dict) WITH_DICTIONARY_TOOLCHAIN=true ;;
        --with-ocr-cpu) CLI_WITH_CONTENT_OCR_LOCAL_CPU=true ;;
        --build) CLI_BUILD_ON_SERVER="true" ;;
        --no-build) CLI_BUILD_ON_SERVER="false" ;;
        --config)
            if [[ -z "${2:-}" ]]; then
                echo "Missing value for --config"
                help
            fi
            CLI_DEPLOY_CONFIG_FILE="$2"
            shift
            ;;
        --env-file)
            if [[ -z "${2:-}" ]]; then
                echo "Missing value for --env-file"
                help
            fi
            CLI_RUNTIME_ENV_FILE="$2"
            shift
            ;;
        --apt-mirror)
            if [[ -z "${2:-}" ]]; then
                echo "Missing value for --apt-mirror"
                help
            fi
            CLI_APT_MIRROR="$2"
            shift
            ;;
        --cn) CLI_APT_MIRROR="tuna" ;;
        --global) CLI_APT_MIRROR="default" ;;
        --build-proxy) CLI_BUILD_PROXY_MODE="force" ;;
        --no-build-proxy) CLI_BUILD_PROXY_MODE="off" ;;
        --no-prune) PRUNE_DANGLING=false ;;
        --help) help ;;
        *) echo "Unknown parameter passed: $1"; help ;;
    esac
    shift
done

echo -e "${YELLOW}Starting Deployment (${MODE} mode)...${NC}"

# 1. Prerequisites Check (Common)
echo -e "\n${YELLOW}1. Checking prerequisites...${NC}"

# Enable BuildKit for better caching
export DOCKER_BUILDKIT=1
export COMPOSE_DOCKER_CLI_BUILD=1

if ! command -v docker &> /dev/null; then
    echo -e "${RED}Error: docker is not installed.${NC}"
    exit 1
fi

# Build config is intentionally isolated from runtime .env.
# Re-apply build defaults here, then load deploy config + CLI overrides.
APT_MIRROR="tuna"
APT_FORCE_IPV4="true"
BUILD_PROXY_MODE="auto"
UV_HTTP_TIMEOUT="180"
UV_INDEX_URL=""
UV_EXTRA_INDEX_URL=""
UV_SYNC_RETRIES="4"
UV_SYNC_RETRY_DELAY="15"

if [[ -n "$CLI_DEPLOY_CONFIG_FILE" ]]; then
    DEPLOY_CONFIG_FILE="$CLI_DEPLOY_CONFIG_FILE"
fi

if [[ -f "$DEPLOY_CONFIG_FILE" ]]; then
    echo -e "${YELLOW}Loading deploy config from ${DEPLOY_CONFIG_FILE}${NC}"
    set -a
    source "$DEPLOY_CONFIG_FILE"
    set +a
else
    echo -e "${YELLOW}Deploy config ${DEPLOY_CONFIG_FILE} not found, using built-in defaults + CLI options.${NC}"
fi

if [[ -n "${DEPLOY_RUNTIME_ENV_FILE:-}" ]]; then
    RUNTIME_ENV_FILE="$DEPLOY_RUNTIME_ENV_FILE"
fi
if [[ -n "$CLI_RUNTIME_ENV_FILE" ]]; then
    RUNTIME_ENV_FILE="$CLI_RUNTIME_ENV_FILE"
fi

if [ ! -f "$RUNTIME_ENV_FILE" ]; then
    echo -e "${RED}Error: runtime env file not found: ${RUNTIME_ENV_FILE}${NC}"
    echo -e "${YELLOW}Tip: set DEPLOY_RUNTIME_ENV_FILE in ${DEPLOY_CONFIG_FILE} or pass --env-file.${NC}"
    exit 1
fi

# Load runtime env variables required by compose and migration checks.
set -a
source "$RUNTIME_ENV_FILE"
set +a

COMPOSE_ENV_ARGS=(--env-file "$RUNTIME_ENV_FILE")
compose() {
    docker compose "${COMPOSE_ENV_ARGS[@]}" "$@"
}

echo -e "${YELLOW}Using runtime env file: ${RUNTIME_ENV_FILE}${NC}"

if [[ -n "${DEPLOY_APT_MIRROR:-}" ]]; then
    APT_MIRROR="$DEPLOY_APT_MIRROR"
fi
if [[ -n "${DEPLOY_BUILD_ON_SERVER:-}" ]]; then
    BUILD_ON_SERVER="$DEPLOY_BUILD_ON_SERVER"
fi
if [[ -n "${DEPLOY_APP_IMAGE:-}" ]]; then
    APP_IMAGE="$DEPLOY_APP_IMAGE"
fi
if [[ -n "${DEPLOY_APP_TAG:-}" ]]; then
    APP_TAG="$DEPLOY_APP_TAG"
fi
if [[ -n "${DEPLOY_APT_FORCE_IPV4:-}" ]]; then
    APT_FORCE_IPV4="$DEPLOY_APT_FORCE_IPV4"
fi
if [[ -n "${DEPLOY_BUILD_PROXY_MODE:-}" ]]; then
    BUILD_PROXY_MODE="$DEPLOY_BUILD_PROXY_MODE"
fi
if [[ -n "${DEPLOY_UV_HTTP_TIMEOUT:-}" ]]; then
    UV_HTTP_TIMEOUT="$DEPLOY_UV_HTTP_TIMEOUT"
fi
if [[ -n "${DEPLOY_UV_INDEX_URL:-}" ]]; then
    UV_INDEX_URL="$DEPLOY_UV_INDEX_URL"
fi
if [[ -n "${DEPLOY_UV_EXTRA_INDEX_URL:-}" ]]; then
    UV_EXTRA_INDEX_URL="$DEPLOY_UV_EXTRA_INDEX_URL"
fi
if [[ -n "${DEPLOY_UV_SYNC_RETRIES:-}" ]]; then
    UV_SYNC_RETRIES="$DEPLOY_UV_SYNC_RETRIES"
fi
if [[ -n "${DEPLOY_UV_SYNC_RETRY_DELAY:-}" ]]; then
    UV_SYNC_RETRY_DELAY="$DEPLOY_UV_SYNC_RETRY_DELAY"
fi
if [[ -n "${DEPLOY_INSTALL_CONTENT_OCR_LOCAL_CPU:-}" ]]; then
    WITH_CONTENT_OCR_LOCAL_CPU="$DEPLOY_INSTALL_CONTENT_OCR_LOCAL_CPU"
fi
if [[ -n "$CLI_WITH_CONTENT_OCR_LOCAL_CPU" ]]; then
    WITH_CONTENT_OCR_LOCAL_CPU="$CLI_WITH_CONTENT_OCR_LOCAL_CPU"
fi

if [[ -n "$CLI_APT_MIRROR" ]]; then
    APT_MIRROR="$CLI_APT_MIRROR"
fi
if [[ -n "$CLI_BUILD_PROXY_MODE" ]]; then
    BUILD_PROXY_MODE="$CLI_BUILD_PROXY_MODE"
fi
if [[ -n "$CLI_BUILD_ON_SERVER" ]]; then
    BUILD_ON_SERVER="$CLI_BUILD_ON_SERVER"
fi

case "$APT_MIRROR" in
    default|tuna|aliyun) ;;
    *)
        echo -e "${RED}Error: invalid APT_MIRROR '$APT_MIRROR' (allowed: default, tuna, aliyun).${NC}"
        exit 1
        ;;
esac

case "$BUILD_ON_SERVER" in
    true|false) ;;
    *)
        echo -e "${RED}Error: invalid DEPLOY_BUILD_ON_SERVER '$BUILD_ON_SERVER' (allowed: true, false).${NC}"
        exit 1
        ;;
esac

case "$WITH_CONTENT_OCR_LOCAL_CPU" in
    true|false) ;;
    *)
        echo -e "${RED}Error: invalid DEPLOY_INSTALL_CONTENT_OCR_LOCAL_CPU '$WITH_CONTENT_OCR_LOCAL_CPU' (allowed: true, false).${NC}"
        exit 1
        ;;
esac

CONTENT_OCR_PROVIDER_NORMALIZED=$(printf '%s' "${CONTENT_OCR_PROVIDER:-disabled}" | tr '[:upper:]' '[:lower:]')
if [[ "$CONTENT_OCR_PROVIDER_NORMALIZED" == "local" && "$BUILD_ON_SERVER" == "true" && "$WITH_CONTENT_OCR_LOCAL_CPU" != "true" ]]; then
    echo -e "${RED}Error: CONTENT_OCR_PROVIDER=local requires an OCR-capable image.${NC}"
    echo -e "${YELLOW}Rerun with --with-ocr-cpu or set DEPLOY_INSTALL_CONTENT_OCR_LOCAL_CPU=true.${NC}"
    exit 1
fi
if [[ "$CONTENT_OCR_PROVIDER_NORMALIZED" == "local" && "$BUILD_ON_SERVER" != "true" ]]; then
    echo -e "${YELLOW}Warning: CONTENT_OCR_PROVIDER=local requires the preloaded image to include OCR CPU dependencies.${NC}"
    echo -e "${YELLOW}If scans fail, rebuild/load an image built with --with-ocr-cpu or use docker-compose.ocr-cpu.yml.${NC}"
fi

if [[ -z "$APP_IMAGE" || -z "$APP_TAG" ]]; then
    echo -e "${RED}Error: APP_IMAGE and APP_TAG must be non-empty.${NC}"
    exit 1
fi

echo -e "${YELLOW}Target app image: ${APP_IMAGE}:${APP_TAG}${NC}"
export APP_IMAGE APP_TAG

case "$APT_FORCE_IPV4" in
    true|false) ;;
    *)
        echo -e "${RED}Error: invalid DEPLOY_APT_FORCE_IPV4 '$APT_FORCE_IPV4' (allowed: true, false).${NC}"
        exit 1
        ;;
esac

if ! [[ "$UV_HTTP_TIMEOUT" =~ ^[0-9]+$ ]]; then
    echo -e "${RED}Error: invalid DEPLOY_UV_HTTP_TIMEOUT '$UV_HTTP_TIMEOUT' (must be integer seconds).${NC}"
    exit 1
fi

if ! [[ "$UV_SYNC_RETRIES" =~ ^[0-9]+$ ]] || [ "$UV_SYNC_RETRIES" -lt 1 ]; then
    echo -e "${RED}Error: invalid DEPLOY_UV_SYNC_RETRIES '$UV_SYNC_RETRIES' (must be integer >= 1).${NC}"
    exit 1
fi

if ! [[ "$UV_SYNC_RETRY_DELAY" =~ ^[0-9]+$ ]]; then
    echo -e "${RED}Error: invalid DEPLOY_UV_SYNC_RETRY_DELAY '$UV_SYNC_RETRY_DELAY' (must be integer seconds).${NC}"
    exit 1
fi

case "$BUILD_PROXY_MODE" in
    auto|force|off) ;;
    *)
        echo -e "${RED}Error: invalid BUILD_PROXY_MODE '$BUILD_PROXY_MODE' (allowed: auto, force, off).${NC}"
        exit 1
        ;;
esac

required_vars=(DB_USER DB_PASSWORD DB_NAME SECRET_KEY)
for var in "${required_vars[@]}"; do
    if [ -z "${!var}" ]; then
        echo -e "${RED}Error: required env var '$var' is missing or empty in ${RUNTIME_ENV_FILE}.${NC}"
        exit 1
    fi
done

if [ ! -f nginx/ssl/cert.pem ] || [ ! -f nginx/ssl/key.pem ]; then
    echo -e "${RED}Error: SSL certificates not found in nginx/ssl/. Please run generate_cert.py first.${NC}"
    exit 1
fi

# 2. Cleanup (Conditional)
if [ "$MODE" == "full" ]; then
    echo -e "\n${YELLOW}2. Cleaning up old Docker artifacts (Full Mode)...${NC}"
    # Stop everything first
    compose down --remove-orphans 2>/dev/null || true
    # Prune unused images to ensure clean slate
    docker system prune -f --filter "until=24h" 2>/dev/null || true
    echo -e "${GREEN}Cleanup complete.${NC}"
else
    echo -e "\n${YELLOW}2. Skipping exhaustive cleanup (Quick Mode)...${NC}"
fi

# 3. Build and Start
echo -e "\n${YELLOW}3. Starting services...${NC}"

if [ "$BUILD_ON_SERVER" = "true" ]; then
    echo -e "${YELLOW}Build strategy: build on server${NC}"

    # Ensure swap exists for low-memory VPS (Vite build needs ~1.5GB)
    if command -v swapon >/dev/null 2>&1; then
        if [ "$(swapon --show | wc -l)" -le 1 ]; then
            SWAPFILE="/swapfile"
            if [ "$(id -u)" -ne 0 ]; then
                echo -e "${YELLOW}Skipping swap setup (requires root).${NC}"
            else
                if [ ! -f "$SWAPFILE" ]; then
                    echo -e "${YELLOW}Creating 2GB swap file for build safety...${NC}"
                    if dd if=/dev/zero of="$SWAPFILE" bs=1M count=2048 2>/dev/null; then
                        chmod 600 "$SWAPFILE"
                        mkswap "$SWAPFILE" >/dev/null
                    else
                        echo -e "${YELLOW}Warning: failed to create swap file, continuing without swap.${NC}"
                    fi
                fi
                if [ -f "$SWAPFILE" ] && ! swapon --show | grep -q "$SWAPFILE"; then
                    swapon "$SWAPFILE" 2>/dev/null && echo -e "${GREEN}Swap enabled.${NC}" || true
                fi
            fi
        fi
    else
        echo -e "${YELLOW}swapon not available, skipping swap setup.${NC}"
    fi

    BUILD_ARGS=""
    if [ "$MODE" == "full" ]; then
        BUILD_ARGS="--no-cache"
    fi

    DICT_BUILD_ARG_VALUE="false"
    if [ "$WITH_DICTIONARY_TOOLCHAIN" = true ]; then
        DICT_BUILD_ARG_VALUE="true"
        echo -e "${YELLOW}Dictionary toolchain enabled for this build (--with-dict).${NC}"
    else
        echo -e "${YELLOW}Dictionary toolchain disabled (runtime-only image).${NC}"
    fi

    OCR_CPU_BUILD_ARG_VALUE="false"
    if [ "$WITH_CONTENT_OCR_LOCAL_CPU" = true ]; then
        OCR_CPU_BUILD_ARG_VALUE="true"
        echo -e "${YELLOW}Content OCR CPU dependencies enabled for this build (--with-ocr-cpu).${NC}"
    else
        echo -e "${YELLOW}Content OCR CPU dependencies disabled (standard image).${NC}"
    fi

    echo -e "${YELLOW}APT mirror: ${APT_MIRROR}, ForceIPv4: ${APT_FORCE_IPV4}${NC}"

    BUILD_HTTP_PROXY="${DEPLOY_HTTP_PROXY:-${EXTERNAL_HTTP_PROXY:-${EXTERNAL_http_proxy:-}}}"
    BUILD_HTTPS_PROXY="${DEPLOY_HTTPS_PROXY:-${EXTERNAL_HTTPS_PROXY:-${EXTERNAL_https_proxy:-}}}"
    BUILD_NO_PROXY="${DEPLOY_NO_PROXY:-${EXTERNAL_NO_PROXY:-${EXTERNAL_no_proxy:-localhost,127.0.0.1,.local}}}"

    has_local_proxy=false
    for p in "$BUILD_HTTP_PROXY" "$BUILD_HTTPS_PROXY"; do
        if [[ -n "$p" ]] && [[ "$p" =~ (127\.0\.0\.1|localhost) ]]; then
            has_local_proxy=true
        fi
    done

    PASS_PROXY=false
    if [[ "$BUILD_PROXY_MODE" == "force" ]]; then
        PASS_PROXY=true
    elif [[ "$BUILD_PROXY_MODE" == "auto" ]]; then
        if [[ -n "$BUILD_HTTP_PROXY" || -n "$BUILD_HTTPS_PROXY" ]]; then
            if [[ "$has_local_proxy" == true ]]; then
                echo -e "${YELLOW}Detected localhost proxy URL; skipping build proxy args in auto mode.${NC}"
                echo -e "${YELLOW}Use --build-proxy to force pass proxy args if your build network supports it.${NC}"
            else
                PASS_PROXY=true
            fi
        fi
    fi

    echo -e "${YELLOW}Build network profile:${NC}"
    echo "  - BUILD_PROXY_MODE=${BUILD_PROXY_MODE}"
    echo "  - HTTP_PROXY=$(redact_proxy "$BUILD_HTTP_PROXY")"
    echo "  - HTTPS_PROXY=$(redact_proxy "$BUILD_HTTPS_PROXY")"
    echo "  - NO_PROXY=${BUILD_NO_PROXY}"
    echo "  - UV_HTTP_TIMEOUT=${UV_HTTP_TIMEOUT}s"
    echo "  - UV_INDEX_URL=${UV_INDEX_URL:-default}"
    echo "  - UV_EXTRA_INDEX_URL=${UV_EXTRA_INDEX_URL:-none}"
    echo "  - UV_SYNC_RETRIES=${UV_SYNC_RETRIES}"
    echo "  - UV_SYNC_RETRY_DELAY=${UV_SYNC_RETRY_DELAY}s"

    build_cmd=(compose build)
    if [[ -n "$BUILD_ARGS" ]]; then
        build_cmd+=("$BUILD_ARGS")
    fi
    build_cmd+=(--build-arg "INSTALL_DICTIONARY_TOOLCHAIN=$DICT_BUILD_ARG_VALUE")
    build_cmd+=(--build-arg "INSTALL_CONTENT_OCR_LOCAL_CPU=$OCR_CPU_BUILD_ARG_VALUE")
    build_cmd+=(--build-arg "APT_MIRROR=$APT_MIRROR")
    build_cmd+=(--build-arg "APT_FORCE_IPV4=$APT_FORCE_IPV4")
    build_cmd+=(--build-arg "UV_HTTP_TIMEOUT=$UV_HTTP_TIMEOUT")
    build_cmd+=(--build-arg "UV_INDEX_URL=$UV_INDEX_URL")
    build_cmd+=(--build-arg "UV_EXTRA_INDEX_URL=$UV_EXTRA_INDEX_URL")
    build_cmd+=(--build-arg "UV_SYNC_RETRIES=$UV_SYNC_RETRIES")
    build_cmd+=(--build-arg "UV_SYNC_RETRY_DELAY=$UV_SYNC_RETRY_DELAY")

    if [[ "$PASS_PROXY" == true ]]; then
        echo -e "${YELLOW}Passing proxy build args to Docker build.${NC}"
        if [[ -n "$BUILD_HTTP_PROXY" ]]; then
            build_cmd+=(--build-arg "HTTP_PROXY=$BUILD_HTTP_PROXY")
        fi
        if [[ -n "$BUILD_HTTPS_PROXY" ]]; then
            build_cmd+=(--build-arg "HTTPS_PROXY=$BUILD_HTTPS_PROXY")
        fi
        if [[ -n "$BUILD_NO_PROXY" ]]; then
            build_cmd+=(--build-arg "NO_PROXY=$BUILD_NO_PROXY")
        fi
    else
        echo -e "${YELLOW}Docker build proxy args disabled (mode: ${BUILD_PROXY_MODE}).${NC}"
    fi

    echo -e "${YELLOW}Build options summary:${NC}"
    echo "  - INSTALL_DICTIONARY_TOOLCHAIN=$DICT_BUILD_ARG_VALUE"
    echo "  - INSTALL_CONTENT_OCR_LOCAL_CPU=$OCR_CPU_BUILD_ARG_VALUE"
    echo "  - APT_MIRROR=$APT_MIRROR"
    echo "  - APT_FORCE_IPV4=$APT_FORCE_IPV4"
    echo "  - UV_HTTP_TIMEOUT=${UV_HTTP_TIMEOUT}s"
    echo "  - UV_INDEX_URL=${UV_INDEX_URL:-default}"
    echo "  - UV_EXTRA_INDEX_URL=${UV_EXTRA_INDEX_URL:-none}"
    echo "  - UV_SYNC_RETRIES=${UV_SYNC_RETRIES}"
    echo "  - UV_SYNC_RETRY_DELAY=${UV_SYNC_RETRY_DELAY}s"
    echo "  - PROXY_BUILD_ARGS=$PASS_PROXY"

    # Build
    "${build_cmd[@]}"

    # Start (recreate changed containers)
    compose up -d --remove-orphans
else
    echo -e "${YELLOW}Build strategy: use preloaded image (no server build)${NC}"
    if [ "$WITH_DICTIONARY_TOOLCHAIN" = true ]; then
        echo -e "${YELLOW}Ignoring --with-dict because build is disabled.${NC}"
    fi
    if [ "$WITH_CONTENT_OCR_LOCAL_CPU" = true ]; then
        echo -e "${YELLOW}Ignoring --with-ocr-cpu because build is disabled.${NC}"
    fi
    target_image="${APP_IMAGE}:${APP_TAG}"
    if ! docker image inspect "$target_image" > /dev/null 2>&1; then
        echo -e "${RED}Error: image not found locally: ${target_image}${NC}"
        echo -e "${YELLOW}Load the image first (docker load), or rerun with --build.${NC}"
        exit 1
    fi

    # Recreate app explicitly so loaded image updates are applied.
    compose up -d --no-build --remove-orphans --force-recreate app
    # Ensure dependent services are up.
    compose up -d --no-build --remove-orphans
    # Nginx can hold a stale upstream container IP after app recreation.
    compose restart nginx
fi

# 4. Wait for Database
echo -e "\n${YELLOW}4. Waiting for database...${NC}"
echo "Waiting for postgres to be healthy..."
until compose exec postgres pg_isready -U "$DB_USER"; do
  echo "..."
  sleep 2
done

echo -e "${YELLOW}Ensuring pg_stat_statements extension exists...${NC}"
compose exec -T postgres psql \
    -U "$DB_USER" \
    -d "$DB_NAME" \
    -v ON_ERROR_STOP=1 \
    -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements;"

# 5. Run Migrations
echo -e "\n${YELLOW}5. Running database migrations...${NC}"
compose exec app alembic upgrade head

# 6. Seed Initial Data (Conditional)
if [ "$SEED_DATA" = true ]; then
    echo -e "\n${YELLOW}6. Seeding initial data...${NC}"
    compose exec app uv run python scripts/seed_word_lists.py
else
    echo -e "\n${YELLOW}6. Skipping data seeding (use --full to seed)...${NC}"
fi

# 7. Cleanup dangling images from repeated rebuilds
if [ "$PRUNE_DANGLING" = true ]; then
    echo -e "\n${YELLOW}7. Pruning dangling images...${NC}"
    docker image prune -f --filter "dangling=true" 2>/dev/null || true
else
    echo -e "\n${YELLOW}7. Skipping dangling image prune (--no-prune).${NC}"
fi

# 8. Status
echo -e "\n${GREEN}✅ Deployment complete!${NC}"
echo -e "Access the application at: ${GREEN}https://localhost${NC} (or your server IP)"
compose ps
