# Build off-host, then select this image by ref AND image ID with
# `noquitlingo pgbackrest enable`. Application Releases do not replace PostgreSQL.
ARG POSTGRES_BASE=postgres:17-alpine@sha256:18cfe3ef5e6815560c98237d6216d1e5119702fb0f3894c8785dd58b8bbe5d73
FROM ${POSTGRES_BASE}

ARG PGBACKREST_PACKAGE=2.58.0-r0
RUN apk add --no-cache "pgbackrest=${PGBACKREST_PACKAGE}" python3 \
    && pgbackrest version \
    && postgres --version \
    && mkdir -p /var/lib/lumora-pgbackrest \
    && chown postgres:postgres /var/lib/lumora-pgbackrest

LABEL org.lumoralingo.postgresql-major="17" \
      org.lumoralingo.pgbackrest-version="2.58.0"
