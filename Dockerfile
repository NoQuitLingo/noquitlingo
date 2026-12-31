# syntax=docker/dockerfile:1
# Stage 1: Prune the install inputs without copying workspace source.
FROM node:22-slim AS web-pruner
WORKDIR /app
COPY package.json ./
RUN turbo_version="$(node -p 'require("./package.json").devDependencies.turbo')" \
    && npm install --global --no-audit --no-fund "turbo@$turbo_version"

COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --parents apps/*/package.json packages/*/package.json ./
COPY patches ./patches
RUN TURBO_TELEMETRY_DISABLED=1 turbo prune @noquitlingo/web --docker

FROM node:22-slim AS web-builder
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

WORKDIR /app

# Only Web's lockfile, manifests, config, and patches can invalidate this install.
COPY --from=web-pruner /app/out/json/ ./
RUN --mount=type=cache,target=/pnpm/store pnpm install --frozen-lockfile

COPY turbo.json tsconfig.json ./
COPY --parents apps/web packages/api packages/i18n packages/language-core packages/shared packages/ui-tokens assets/brand/noquitlingo-app-icon-dark.svg ./

# The frozen install already checked these manifests. Copying the source can
# refresh manifest metadata, so don't let pnpm reinstall during the build.
# Vite's chunk rendering exceeds 1 GiB. Bound the builder heap only; neither
# the application container nor the gateway runs this Node process.
RUN --mount=type=cache,target=/pnpm/store NODE_OPTIONS="--max-old-space-size=2048" pnpm --config.verify-deps-before-run=false turbo build --filter=@noquitlingo/web --concurrency=2

# Self-host Gateway target. It shares the exact Web artifact used by the App
# target while keeping the final Nginx image independent from the Python runtime.
FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS gateway

# Use Alpine's security-maintained Nginx without the optional image/XSLT modules.
RUN apk upgrade --no-cache && apk add --no-cache nginx

COPY --from=web-builder /app/apps/web/dist /usr/share/nginx/html
COPY deploy/self-host/gateway/nginx.conf /etc/nginx/nginx.conf
COPY deploy/self-host/gateway/podcast-download.conf /etc/nginx/conf.d/podcast-download.conf
COPY deploy/self-host/gateway/acme-challenge.conf /etc/nginx/includes/acme-challenge.conf
COPY deploy/self-host/gateway/server-locations.conf /etc/nginx/includes/server-locations.conf
COPY deploy/self-host/gateway/servers-http.conf /etc/nginx/templates/servers-http.conf
COPY deploy/self-host/gateway/servers-https.conf.template /etc/nginx/templates/servers-https.conf.template
COPY --chmod=755 deploy/self-host/gateway/entrypoint.sh /usr/local/bin/noquitlingo-gateway
COPY deploy/self-host/scripts/guided-gateway.sh /usr/local/bin/noquitlingo-guided-gateway

RUN mkdir -p /var/cache/nginx/podcast \
    /etc/nginx/includes \
    /etc/nginx/runtime \
    /etc/nginx/templates \
    && chown -R nginx:nginx /var/cache/nginx

EXPOSE 80 443
STOPSIGNAL SIGQUIT

ENTRYPOINT ["/usr/local/bin/noquitlingo-gateway"]

# Stage 2: Python Dependencies (same base as the runtime)
FROM python:3.13.18-slim-trixie@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS python-deps

WORKDIR /app

# Optional OCR CPU runtime toggle. Keep disabled for the standard image because
# PaddleOCR/PaddlePaddle are large and only needed for CONTENT_OCR_PROVIDER=local.
ARG INSTALL_CONTENT_OCR_LOCAL_CPU=false
ARG APT_MIRROR=default
ARG APT_FORCE_IPV4=true
ARG HTTP_PROXY=
ARG HTTPS_PROXY=
ARG NO_PROXY=
ARG UV_HTTP_TIMEOUT=180
ARG UV_INDEX_URL=
ARG UV_EXTRA_INDEX_URL=
ARG UV_SYNC_RETRIES=4
ARG UV_SYNC_RETRY_DELAY=15

# Install build dependencies for Python wheels. These stay out of the runtime image.
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    if [ -n "$HTTP_PROXY" ]; then export http_proxy="$HTTP_PROXY" HTTP_PROXY="$HTTP_PROXY"; fi; \
    if [ -n "$HTTPS_PROXY" ]; then export https_proxy="$HTTPS_PROXY" HTTPS_PROXY="$HTTPS_PROXY"; fi; \
    if [ -n "$NO_PROXY" ]; then export no_proxy="$NO_PROXY" NO_PROXY="$NO_PROXY"; fi; \
    case "$APT_MIRROR" in \
      tuna) mirror_base="https://mirrors.tuna.tsinghua.edu.cn/debian"; mirror_security="https://mirrors.tuna.tsinghua.edu.cn/debian-security" ;; \
      aliyun) mirror_base="https://mirrors.aliyun.com/debian"; mirror_security="https://mirrors.aliyun.com/debian-security" ;; \
      default) mirror_base=""; mirror_security="" ;; \
      *) echo "Unknown APT_MIRROR: $APT_MIRROR"; exit 1 ;; \
    esac; \
    if [ -n "$mirror_base" ]; then \
      if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
        sed -i "s|http://deb.debian.org/debian|$mirror_base|g; s|https://deb.debian.org/debian|$mirror_base|g; s|http://deb.debian.org/debian-security|$mirror_security|g; s|https://deb.debian.org/debian-security|$mirror_security|g" /etc/apt/sources.list.d/debian.sources; \
      fi; \
      if [ -f /etc/apt/sources.list ]; then \
        sed -i "s|http://deb.debian.org/debian|$mirror_base|g; s|https://deb.debian.org/debian|$mirror_base|g; s|http://deb.debian.org/debian-security|$mirror_security|g; s|https://deb.debian.org/debian-security|$mirror_security|g" /etc/apt/sources.list; \
      fi; \
    fi; \
    apt_args="-o Acquire::Retries=5 -o Acquire::http::Timeout=30"; \
    if [ "$APT_FORCE_IPV4" = "true" ]; then apt_args="$apt_args -o Acquire::ForceIPv4=true"; fi; \
    apt-get $apt_args update; \
    pkgs="build-essential libpq-dev curl"; \
    apt-get $apt_args install -y --no-install-recommends $pkgs; \
    rm -rf /var/lib/apt/lists/* /usr/share/doc /usr/share/man

# Copy backend dependency files
COPY pyproject.toml uv.lock .
COPY packages/python/noquitlingo_dictionary ./packages/python/noquitlingo_dictionary

# Install uv (Python package manager)
RUN set -eux; \
    pip_args="--no-cache-dir --retries 3 --timeout 120"; \
    if [ -n "$UV_INDEX_URL" ]; then \
        echo "[docker-build] Installing uv from configured mirror: $UV_INDEX_URL"; \
        pip install $pip_args -i "$UV_INDEX_URL" uv; \
    else \
        pip install $pip_args uv \
        || (echo "[docker-build] pip install uv failed on default index, retrying with tuna mirror..." \
            && pip install $pip_args -i https://pypi.tuna.tsinghua.edu.cn/simple uv); \
    fi

# Install Python dependencies with caching.
# Raw MDX/MDD import is an offline build step and is never installed here.
RUN --mount=type=cache,target=/root/.cache/uv \
    set -eux; \
    export UV_HTTP_TIMEOUT="$UV_HTTP_TIMEOUT"; \
    export UV_LINK_MODE=copy; \
    if [ -n "$UV_INDEX_URL" ]; then export UV_INDEX_URL="$UV_INDEX_URL"; fi; \
    if [ -n "$UV_EXTRA_INDEX_URL" ]; then export UV_EXTRA_INDEX_URL="$UV_EXTRA_INDEX_URL"; fi; \
    sync_args="--frozen --no-dev --no-install-project --group hosted-feedback"; \
    if [ "$INSTALL_CONTENT_OCR_LOCAL_CPU" = "true" ]; then sync_args="$sync_args --extra content-ocr-local-cpu"; fi; \
    attempt=1; \
    while [ "$attempt" -le "$UV_SYNC_RETRIES" ]; do \
        echo "[docker-build] uv sync attempt ${attempt}/${UV_SYNC_RETRIES}"; \
        if uv sync $sync_args; then \
            exit 0; \
        fi; \
        if [ "$attempt" -ge "$UV_SYNC_RETRIES" ]; then \
            echo "[docker-build] uv sync failed after ${UV_SYNC_RETRIES} attempts"; \
            exit 1; \
        fi; \
        attempt=$((attempt + 1)); \
        echo "[docker-build] retrying in ${UV_SYNC_RETRY_DELAY}s..."; \
        sleep "$UV_SYNC_RETRY_DELAY"; \
    done

# Pin Docker's public signing key without granting it system-wide APT trust.
FROM scratch AS dhi-key
ADD --checksum=sha256:9ccb62e93205ff8905120d8c8053f10372907b4b9a71ed3191f3bc1812c04290 --chmod=0644 https://dhi.io/keyring/dhi-deb-gpg.D46852F6925E9F71.key /dhi.asc

# Stage 3: Python Backend (the default final target)
FROM python:3.13.18-slim-trixie@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f AS app

WORKDIR /app

# Calibre provides ebook-convert for local MOBI/AZW/AZW3 materialization.
# Enabled by default, but avoid the full GUI/WebEngine dependency chain.
ARG INSTALL_EBOOK_CONVERT=true
# Install official 7-Zip because Debian p7zip can report Rar/Rar5 support while
# still failing on newer RAR5 compression methods used by some CBR files.
ARG INSTALL_COMIC_ARCHIVE_TOOL=true
ARG TARGETARCH
ARG CALIBRE_VERSION=9.21.0
ARG CALIBRE_URL=
ARG CALIBRE_SHA256=
ARG PRUNE_CALIBRE_BUNDLE=true
ARG SEVEN_ZIP_VERSION=2606
ARG SEVEN_ZIP_URL=
ARG SEVEN_ZIP_SHA256=
ARG APT_MIRROR=default
ARG APT_FORCE_IPV4=true
ARG HTTP_PROXY=
ARG HTTPS_PROXY=
ARG NO_PROXY=

# Install runtime system dependencies only. Build tools and uv stay in python-deps.
RUN --mount=from=dhi-key,source=/dhi.asc,target=/etc/apt/keyrings/dhi.asc \
    set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    if [ -n "$HTTP_PROXY" ]; then export http_proxy="$HTTP_PROXY" HTTP_PROXY="$HTTP_PROXY"; fi; \
    if [ -n "$HTTPS_PROXY" ]; then export https_proxy="$HTTPS_PROXY" HTTPS_PROXY="$HTTPS_PROXY"; fi; \
    if [ -n "$NO_PROXY" ]; then export no_proxy="$NO_PROXY" NO_PROXY="$NO_PROXY"; fi; \
    case "$APT_MIRROR" in \
      tuna) mirror_base="https://mirrors.tuna.tsinghua.edu.cn/debian"; mirror_security="https://mirrors.tuna.tsinghua.edu.cn/debian-security" ;; \
      aliyun) mirror_base="https://mirrors.aliyun.com/debian"; mirror_security="https://mirrors.aliyun.com/debian-security" ;; \
      default) mirror_base=""; mirror_security="" ;; \
      *) echo "Unknown APT_MIRROR: $APT_MIRROR"; exit 1 ;; \
    esac; \
    if [ -n "$mirror_base" ]; then \
      if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
        sed -i "s|http://deb.debian.org/debian|$mirror_base|g; s|https://deb.debian.org/debian|$mirror_base|g; s|http://deb.debian.org/debian-security|$mirror_security|g; s|https://deb.debian.org/debian-security|$mirror_security|g" /etc/apt/sources.list.d/debian.sources; \
      fi; \
      if [ -f /etc/apt/sources.list ]; then \
        sed -i "s|http://deb.debian.org/debian|$mirror_base|g; s|https://deb.debian.org/debian|$mirror_base|g; s|http://deb.debian.org/debian-security|$mirror_security|g; s|https://deb.debian.org/debian-security|$mirror_security|g" /etc/apt/sources.list; \
      fi; \
    fi; \
    apt_args="-o Acquire::Retries=5 -o Acquire::http::Timeout=30"; \
    if [ "$APT_FORCE_IPV4" = "true" ]; then apt_args="$apt_args -o Acquire::ForceIPv4=true"; fi; \
    # Allow Docker Hardened Images' signed Trixie backports only for affected \
    # packages. Equal priority lets a newer Debian update take precedence. \
    backports="perl-base libexpat1 libspeex1 libkrb5-3 libkrb5support0 libk5crypto3 libgssapi-krb5-2"; \
    backports="$backports libxml2 libopenjp2-7 libtiff6 libsndfile1 libsqlite3-0 libgnutls30t64 libgme0 tar"; \
    echo 'deb [signed-by=/etc/apt/keyrings/dhi.asc] https://dhi.io/deb/debian/main trixie main' > /etc/apt/sources.list.d/dhi.list; \
    printf 'Package: %s\nPin: origin dhi.io\nPin-Priority: 500\n\nPackage: *\nPin: origin dhi.io\nPin-Priority: -1\n' "$backports" > /etc/apt/preferences.d/dhi; \
    apt-get $apt_args -o APT::Update::Error-Mode=any update; \
    apt-get $apt_args upgrade -y --no-install-recommends; \
    pkgs="curl ca-certificates ffmpeg"; \
    if [ "$INSTALL_COMIC_ARCHIVE_TOOL" = "true" ]; then pkgs="$pkgs xz-utils"; fi; \
    if [ "$INSTALL_EBOOK_CONVERT" = "true" ]; then \
      # Kindle-to-EPUB conversion needs neither desktop launchers nor PDF/JPEG XR tools. \
      pkgs="$pkgs fonts-liberation2 libegl1 libgl1 libjpeg-turbo-progs libopengl0 libxkbcommon0 optipng xz-utils"; \
    fi; \
    apt-get $apt_args install -y --no-install-recommends $pkgs; \
    rm -f /etc/apt/sources.list.d/dhi.list /etc/apt/preferences.d/dhi; \
    # Fail closed on missing backports, including the FFmpeg DSA-6684-1 fix. \
    require_version() { \
      dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$1")" ge "$2" \
        || { echo "Missing security update: $1 >= $2" >&2; exit 1; }; \
    }; \
    require_version ffmpeg 7:7.1.6-0+deb13u1; \
    require_version perl-base 5.40.1-6+deb13u1+dhi6; \
    require_version libexpat1 2.9.0-1~deb13u1+dhi6; \
    require_version libkrb5-3 1.21.3-5+deb13u2+dhi3; \
    require_version libspeex1 1.2.1-3+deb13u0+dhi1; \
    if [ "$INSTALL_EBOOK_CONVERT" = "true" ]; then \
      case "${TARGETARCH:-amd64}" in \
        amd64) calibre_arch=x86_64; calibre_default_sha256=170e9d92f522a9fa0f9d4f66598d0431ebf5fed81c4874131117d132f2d470de ;; \
        arm64) calibre_arch=arm64; calibre_default_sha256=903d7b97ae6eadb3a052139f12aac5747a2f20a28a0cf5a4c1eb106a1a46c4ba ;; \
        *) echo "Unsupported Calibre architecture: ${TARGETARCH:-unknown}"; exit 1 ;; \
      esac; \
      calibre_url="${CALIBRE_URL:-https://download.calibre-ebook.com/${CALIBRE_VERSION}/calibre-${CALIBRE_VERSION}-${calibre_arch}.txz}"; \
      curl -fsSL "$calibre_url" -o /tmp/calibre.txz; \
      printf '%s  %s\n' "${CALIBRE_SHA256:-$calibre_default_sha256}" /tmp/calibre.txz | sha256sum -c -; \
      mkdir -p /opt/calibre; \
      tar -xJf /tmp/calibre.txz -C /opt/calibre; \
      ln -sf /opt/calibre/ebook-convert /usr/local/bin/ebook-convert; \
      rm -f /tmp/calibre.txz; \
      ebook-convert --version; \
      if [ "$PRUNE_CALIBRE_BUNDLE" = "true" ]; then \
        # Calibre also bundles PDF and JPEG XR tools independently of Debian. \
        rm -f \
          /opt/calibre/bin/JxrDecApp \
          /opt/calibre/bin/pdfinfo \
          /opt/calibre/bin/pdftohtml \
          /opt/calibre/bin/pdftoppm \
          /opt/calibre/bin/pdftotext \
          /opt/calibre/lib/libpoppler.so* \
          /opt/calibre/lib/libQt6WebEngineCore.so.6 \
          /opt/calibre/lib/libonnxruntime.so.1 \
          /opt/calibre/resources/qtwebengine_devtools_resources.pak \
          /opt/calibre/resources/qtwebengine_resources.pak \
          /opt/calibre/resources/qtwebengine_resources_100p.pak \
          /opt/calibre/resources/qtwebengine_resources_200p.pak \
          /opt/calibre/resources/icudtl.dat \
          /opt/calibre/resources/v8_context_snapshot.bin \
          /opt/calibre/resources/viewer.js \
          /opt/calibre/resources/viewer.html \
          /opt/calibre/resources/builtin_recipes.zip \
          /opt/calibre/resources/builtin_recipes.xml \
          /opt/calibre/resources/ebook-convert-complete.calibre_msgpack \
          /opt/calibre/resources/localization/locales.zip; \
        rm -rf \
          /opt/calibre/translations \
          /opt/calibre/resources/content-server \
          /opt/calibre/resources/langtool \
          /opt/calibre/share/espeak-ng-data; \
      fi; \
      /opt/calibre/calibre-debug -c "from calibre.ebooks.mobi.reader.mobi6 import MobiReader"; \
    fi; \
    if [ "$INSTALL_COMIC_ARCHIVE_TOOL" = "true" ]; then \
      case "${TARGETARCH:-amd64}" in \
        amd64) seven_zip_arch=x64; seven_zip_default_sha256=2b539cf067b2ad48e1baa5093dbaa8818b73542d1222a0ffde9dc5f2922ea62e ;; \
        arm64) seven_zip_arch=arm64; seven_zip_default_sha256=edcc408aacce77da5223728f2eceb5e9f6dc713b8a9df934ad21e2a7f7560627 ;; \
        *) echo "Unsupported 7-Zip architecture: ${TARGETARCH:-unknown}"; exit 1 ;; \
      esac; \
      seven_zip_release="${SEVEN_ZIP_VERSION%??}.${SEVEN_ZIP_VERSION#??}"; \
      official_7z_url="${SEVEN_ZIP_URL:-https://github.com/ip7z/7zip/releases/download/${seven_zip_release}/7z${SEVEN_ZIP_VERSION}-linux-${seven_zip_arch}.tar.xz}"; \
      curl -fsSL "$official_7z_url" -o /tmp/7z.tar.xz; \
      printf '%s  %s\n' "${SEVEN_ZIP_SHA256:-$seven_zip_default_sha256}" /tmp/7z.tar.xz | sha256sum -c -; \
      mkdir -p /tmp/7z-install; \
      tar -xJf /tmp/7z.tar.xz -C /tmp/7z-install 7zz; \
      archive_tool="/usr/local/bin/7zz"; \
      install -m 0755 /tmp/7z-install/7zz "$archive_tool"; \
      rm -rf /tmp/7z-install /tmp/7z.tar.xz; \
      # Preserve configured distro paths without installing the older distro implementation. \
      for alias in 7z 7za 7zr; do ln -s "$archive_tool" "/usr/bin/$alias"; done; \
      "$archive_tool" i > /tmp/comic-archive-tool-info.txt; \
      grep -qiE '(^|[[:space:]])Rar([[:space:]]|$)' /tmp/comic-archive-tool-info.txt; \
      grep -qiE '(^|[[:space:]])Rar5([[:space:]]|$)' /tmp/comic-archive-tool-info.txt; \
      rm -f /tmp/comic-archive-tool-info.txt; \
    fi; \
    rm -rf /var/lib/apt/lists/* /usr/share/doc /usr/share/man

# The runtime uses the locked virtualenv below, not system pip or its vendored packages.
RUN python -m pip uninstall --yes pip \
    && rm -rf "$(python -c 'import sysconfig; print(sysconfig.get_path("stdlib"))')/ensurepip"

# Copy backend dependency files and resolved virtualenv.
COPY pyproject.toml uv.lock .
COPY packages/python/noquitlingo_dictionary ./packages/python/noquitlingo_dictionary
COPY --from=python-deps /app/.venv /app/.venv

# Copy application code (backend logic in root and app folder)
COPY app ./app
COPY apps/services/dictionary-service ./apps/services/dictionary-service
COPY scripts ./scripts
COPY deploy/self-host/scripts/database.py deploy/compose/bootstrap.py deploy/compose/start-app.sh /opt/noquitlingo/
COPY alembic ./alembic
COPY alembic.ini .

# Copy built frontend assets from Stage 1
COPY --from=web-builder /app/apps/web/dist /app/apps/web/dist

# Environment variables
ENV PYTHONUNBUFFERED=1 \
    PYTHONMALLOC=mimalloc \
    MIMALLOC_PURGE_DELAY=0 \
    MIMALLOC_PURGE_DECOMMITS=1
ENV PATH="/app/.venv/bin:$PATH"

# Expose port
EXPOSE 8000

# Run the application
# We use app.main:app (FastAPI) which serves static files from the copied dist
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--timeout-keep-alive", "120"]
