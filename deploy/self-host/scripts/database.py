"""Render isolated service credentials and provision the managed PostgreSQL roles.

Executed from the selected App image; the host needs no Python installation.
Configuration input is resolved by Compose, never sourced as shell code.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from pathlib import Path
import secrets
import sys
from urllib.parse import quote, unquote, urlsplit

ROLES = {
    "runtime": "lumora_runtime",
    "migrator": "lumora_migrator",
    "backup": "lumora_backup",
}
BUDGETS = {
    "runtime": ("30s", "2s", "30s"),
    "migrator": ("15min", "5s", "60s"),
    "backup": ("30min", "5s", "60s"),
}


def identifier(value: str) -> str:
    return '"' + value.replace('"', '""') + '"'


def literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def atomic_private_file(path: Path, content: str) -> None:
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        with temporary.open("x", encoding="utf-8", newline="\n") as stream:
            os.chmod(temporary, 0o600)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def env_text(values: dict[str, str]) -> str:
    # Compose format: raw preserves literal $, #, quotes and spaces.
    if any(
        "\n" in value or "\r" in value or "\0" in value for value in values.values()
    ):
        raise ValueError("Service environment values must occupy a single line")
    return "".join(f"{key}={value}\n" for key, value in sorted(values.items()))


def settings_environment_names(settings_type) -> set[str]:
    names = set(settings_type.model_fields)
    for field in settings_type.model_fields.values():
        alias = field.validation_alias
        if isinstance(alias, str):
            names.add(alias)
        elif alias is not None:
            for choice in getattr(alias, "choices", ()):
                if isinstance(choice, str):
                    names.add(choice)
    return names


def render_environment(
    document: dict,
    root: Path,
    settings_names: set[str],
    *,
    local_recovery: bool = False,
) -> dict:
    values = document["services"]["configuration"]["environment"]
    # `compose config` escapes each literal dollar for a subsequent Compose
    # parse. Undo that serialization exactly once before writing raw env files.
    values = {
        key: str(value).replace("$$", "$")
        for key, value in values.items()
        if value is not None
    }
    for key in ("DB_USER", "DB_PASSWORD", "DB_NAME"):
        if not values.get(key):
            raise ValueError(f"{key} is required")
    database = values["DB_NAME"]
    if len(database.encode()) > 63 or values["DB_USER"] in ROLES.values():
        raise ValueError("Invalid bootstrap database identity")
    if values.get("DATABASE_URL"):
        url = urlsplit(values["DATABASE_URL"])
        if (
            url.scheme not in {"postgresql", "postgresql+asyncpg"}
            or url.hostname != "postgres"
            or url.port not in {None, 5432}
            or unquote(url.path.removeprefix("/")) != database
            or unquote(url.username or "") != values["DB_USER"]
            or url.query
            or url.fragment
        ):
            raise ValueError(
                "DATABASE_URL must address the managed PostgreSQL database"
            )
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(root, 0o700)
    role_path = root / "roles.json"
    if role_path.exists():
        credentials = json.loads(role_path.read_text(encoding="utf-8"))
        if (
            credentials.get("version") != 1
            or credentials.get("database") != database
            or set(credentials.get("passwords", {})) != set(ROLES)
            or any(
                not isinstance(value, str) or not value
                for value in credentials["passwords"].values()
            )
        ):
            raise ValueError(
                "Generated database credentials do not match this installation"
            )
    else:
        credentials = {
            "version": 1,
            "database": database,
            "passwords": {key: secrets.token_urlsafe(36) for key in ROLES},
        }
    passwords = credentials["passwords"]

    def database_url(kind: str) -> str:
        return (
            f"postgresql+asyncpg://{ROLES[kind]}:{quote(passwords[kind], safe='')}"
            f"@postgres:5432/{quote(database, safe='')}"
        )

    app = {
        key: value
        for key, value in values.items()
        if key in settings_names and not key.startswith(("PGBACKREST_", "ASR_"))
    }
    # The Runtime mounts this helper into the selected App, including on rollback.
    if "ASR_PROFILES" in settings_names:
        from app.asr_config import asr_environment

        app.update(asr_environment(values))
        app["NOQUITLINGO_ASR_PROCESS_ONLY"] = "1"
    elif any(key.startswith("ASR_") for key in values):
        raise ValueError("The selected App does not support ASR profiles")
    app["DATABASE_URL"] = database_url("runtime")
    # Even if a future Settings model adds operator fields, keep these separate.
    for key in ("DB_USER", "DB_PASSWORD", "DB_NAME", "PGUSER", "PGPASSWORD"):
        app.pop(key, None)
    s3_names = {
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_BUCKET_NAME",
        "AWS_ENDPOINT_URL",
        "AWS_REGION",
    }
    if local_recovery:
        for key in tuple(app):
            if key.startswith("AWS_"):
                app[key] = ""
        app.update({key: "" for key in s3_names})
        app["CONTENT_STORAGE_BACKEND"] = "local"
    environments = {
        "app.env": app,
        "migrator.env": {"DATABASE_URL": database_url("migrator")},
        "backup.env": {
            "PGHOST": "postgres",
            "PGPORT": "5432",
            "PGDATABASE": database,
            "PGUSER": ROLES["backup"],
            "PGPASSWORD": passwords["backup"],
        },
        "admin.env": {
            "PGHOST": "postgres",
            "PGPORT": "5432",
            "PGDATABASE": database,
            "PGUSER": values["DB_USER"],
            "PGPASSWORD": values["DB_PASSWORD"],
        },
    }
    environments["recovery.env"] = {
        **environments["backup.env"],
        **{key: "" if local_recovery else values.get(key, "") for key in s3_names},
    }
    rendered = {
        name: env_text(environment) for name, environment in environments.items()
    }
    atomic_private_file(role_path, json.dumps(credentials, indent=2) + "\n")
    for name, content in rendered.items():
        atomic_private_file(root / name, content)
    return {
        "status": "rendered",
        "service_files": len(rendered),
        "managed_roles": len(ROLES),
    }


async def provision_database(connection, credentials: dict) -> dict:
    database = credentials["database"]
    current = await connection.fetchrow(
        "SELECT current_database() AS database, r.rolsuper "
        "FROM pg_roles r WHERE r.rolname = current_user"
    )
    if current["database"] != database or not current["rolsuper"]:
        raise ValueError("Provisioning requires the matching bootstrap administrator")
    changed = {"relations": 0, "routines": 0, "types": 0}
    async with connection.transaction():
        await connection.execute("SET LOCAL statement_timeout = '15min'")
        await connection.execute("SET LOCAL lock_timeout = '5s'")
        await connection.execute(
            "SET LOCAL idle_in_transaction_session_timeout = '60s'"
        )
        # Password SQL must not become query/slow/error-log evidence.
        await connection.execute("SET LOCAL log_statement = 'none'")
        await connection.execute("SET LOCAL log_min_duration_statement = -1")
        await connection.execute("SET LOCAL log_min_error_statement = 'panic'")
        if (
            await connection.fetchval(
                "SELECT current_setting('pg_stat_statements.track', true)"
            )
            is not None
        ):
            await connection.execute("SET LOCAL pg_stat_statements.track = 'none'")
        for kind, name in ROLES.items():
            marker = f"LumoraLingo:{database}:{kind}:v1"
            existing = await connection.fetchrow(
                "SELECT oid, shobj_description(oid, 'pg_authid') AS marker "
                "FROM pg_roles WHERE rolname = $1",
                name,
            )
            if existing and existing["marker"] != marker:
                raise ValueError(
                    "A reserved managed role belongs to another installation"
                )
            role = identifier(name)
            if not existing:
                await connection.execute(f"CREATE ROLE {role}")
            await connection.execute(
                f"ALTER ROLE {role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "
                "NOINHERIT NOREPLICATION NOBYPASSRLS "
                f"PASSWORD {literal(credentials['passwords'][kind])}"
            )
            await connection.execute(f"COMMENT ON ROLE {role} IS {literal(marker)}")
            memberships = await connection.fetch(
                "SELECT parent.rolname FROM pg_auth_members m "
                "JOIN pg_roles parent ON parent.oid = m.roleid "
                "JOIN pg_roles member ON member.oid = m.member WHERE member.rolname = $1",
                name,
            )
            for membership in memberships:
                await connection.execute(
                    f"REVOKE {identifier(membership['rolname'])} FROM {role}"
                )
            await connection.execute(f"ALTER ROLE {role} RESET ALL")
            scope = f"{role} IN DATABASE {identifier(database)}"
            await connection.execute(f"ALTER ROLE {scope} RESET ALL")
            for setting, value in zip(
                (
                    "statement_timeout",
                    "lock_timeout",
                    "idle_in_transaction_session_timeout",
                ),
                BUDGETS[kind],
                strict=True,
            ):
                await connection.execute(
                    f"ALTER ROLE {scope} SET {setting} = {literal(value)}"
                )
            await connection.execute(
                f"ALTER ROLE {scope} SET default_transaction_read_only = "
                + ("on" if kind == "backup" else "off")
            )
        runtime, migrator, backup = (
            identifier(ROLES[kind]) for kind in ("runtime", "migrator", "backup")
        )
        all_roles = f"{runtime}, {migrator}, {backup}"
        await connection.execute(
            f"REVOKE ALL ON DATABASE {identifier(database)} FROM PUBLIC, {all_roles}"
        )
        await connection.execute(
            f"GRANT CONNECT ON DATABASE {identifier(database)} TO {all_roles}"
        )
        # Historical migrations use scratch tables; request and backup roles do not.
        await connection.execute(
            f"GRANT TEMPORARY ON DATABASE {identifier(database)} TO {migrator}"
        )
        await connection.execute(
            f"REVOKE ALL ON SCHEMA public FROM PUBLIC, {all_roles}"
        )
        await connection.execute(f"GRANT USAGE ON SCHEMA public TO {all_roles}")
        await connection.execute(f"GRANT CREATE ON SCHEMA public TO {migrator}")

        # Explicit inventory excludes indexes (owned with their relation), system
        # schemas, and every object whose extension owns its lifecycle.
        relations = await connection.fetch(
            "SELECT c.oid, c.relname, c.relkind::text AS relkind FROM pg_class c "
            "JOIN pg_namespace n ON n.oid=c.relnamespace "
            "WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f') "
            "AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass "
            "AND d.objid=c.oid AND d.deptype='e') ORDER BY c.relkind='S', c.oid"
        )
        relation_types = {
            "r": "TABLE",
            "p": "TABLE",
            "v": "VIEW",
            "m": "MATERIALIZED VIEW",
            "S": "SEQUENCE",
            "f": "FOREIGN TABLE",
        }
        for relation in relations:
            await connection.execute(
                f"ALTER {relation_types[relation['relkind']]} public.{identifier(relation['relname'])} OWNER TO {migrator}"
            )
            changed["relations"] += 1
        routines = await connection.fetch(
            "SELECT p.oid, p.proname, p.prokind::text AS prokind, pg_get_function_identity_arguments(p.oid) AS arguments "
            "FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace "
            "WHERE n.nspname='public' AND p.prokind IN ('f','p','w') "
            "AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass "
            "AND d.objid=p.oid AND d.deptype='e')"
        )
        for routine in routines:
            kind = "PROCEDURE" if routine["prokind"] == "p" else "FUNCTION"
            target = f"{kind} public.{identifier(routine['proname'])}({routine['arguments']})"
            await connection.execute(f"ALTER {target} OWNER TO {migrator}")
            await connection.execute(f"REVOKE ALL ON {target} FROM PUBLIC")
            await connection.execute(f"GRANT EXECUTE ON {target} TO {runtime}")
            changed["routines"] += 1
        types = await connection.fetch(
            "SELECT t.typname, t.typtype::text AS typtype FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace "
            "WHERE n.nspname='public' AND t.typtype IN ('e','d') "
            "AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_type'::regclass "
            "AND d.objid=t.oid AND d.deptype='e')"
        )
        for data_type in types:
            kind = "DOMAIN" if data_type["typtype"] == "d" else "TYPE"
            await connection.execute(
                f"ALTER {kind} public.{identifier(data_type['typname'])} OWNER TO {migrator}"
            )
            changed["types"] += 1
        await connection.execute(
            f"REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, {runtime}, {backup}"
        )
        await connection.execute(
            f"REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, {runtime}, {backup}"
        )
        await connection.execute(
            f"GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {runtime}"
        )
        await connection.execute(
            f"GRANT SELECT ON ALL TABLES IN SCHEMA public TO {backup}"
        )
        await connection.execute(
            f"GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO {runtime}"
        )
        await connection.execute(
            f"GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO {backup}"
        )
        if (
            await connection.fetchval("SELECT to_regclass('public.alembic_version')")
            is not None
        ):
            await connection.execute(
                f"REVOKE INSERT, UPDATE, DELETE ON public.alembic_version FROM {runtime}"
            )
        rls = any(
            row["relrowsecurity"]
            for row in await connection.fetch(
                "SELECT relrowsecurity FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')"
            )
        )
        if rls:
            await connection.execute(f"ALTER ROLE {backup} BYPASSRLS")
        defaults = f"ALTER DEFAULT PRIVILEGES FOR ROLE {migrator} IN SCHEMA public"
        await connection.execute(
            f"{defaults} REVOKE ALL ON TABLES FROM PUBLIC, {runtime}, {backup}"
        )
        await connection.execute(
            f"{defaults} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {runtime}"
        )
        await connection.execute(f"{defaults} GRANT SELECT ON TABLES TO {backup}")
        await connection.execute(
            f"{defaults} REVOKE ALL ON SEQUENCES FROM PUBLIC, {runtime}, {backup}"
        )
        await connection.execute(
            f"{defaults} GRANT USAGE, SELECT ON SEQUENCES TO {runtime}"
        )
        await connection.execute(f"{defaults} GRANT SELECT ON SEQUENCES TO {backup}")
        # PostgreSQL's built-in PUBLIC EXECUTE default is global; a per-schema
        # revoke cannot subtract it. Keep the runtime grant scoped to public.
        await connection.execute(
            f"ALTER DEFAULT PRIVILEGES FOR ROLE {migrator} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC"
        )
        await connection.execute(f"{defaults} GRANT EXECUTE ON FUNCTIONS TO {runtime}")
    return {
        "status": "provisioned",
        "managed_roles": len(ROLES),
        "objects_inventoried": changed,
        "rls_read_required": rls,
    }


async def provision(roles_path: Path) -> dict:
    import asyncpg

    credentials = json.loads(roles_path.read_text(encoding="utf-8"))
    connection = await asyncpg.connect(
        host=os.environ["PGHOST"],
        port=int(os.environ.get("PGPORT", "5432")),
        database=os.environ["PGDATABASE"],
        user=os.environ["PGUSER"],
        password=os.environ["PGPASSWORD"],
        command_timeout=900,
        server_settings={"application_name": "noquitlingo-db-provision"},
    )
    try:
        return await provision_database(connection, credentials)
    finally:
        await connection.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    render = commands.add_parser("render")
    render.add_argument("--root", type=Path, required=True)
    render.add_argument("--local-recovery", action="store_true")
    configure = commands.add_parser("provision")
    configure.add_argument("--roles", type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.command == "render":
            # The helper is mounted outside the App image's /app working tree.
            sys.path.insert(0, os.getcwd())
            # Only the Compose input may supply profiles, not the helper image.
            for name in tuple(os.environ):
                if name.upper().startswith("ASR_"):
                    del os.environ[name]
            os.environ["NOQUITLINGO_ASR_PROCESS_ONLY"] = "1"
            from app.config import Settings

            result = render_environment(
                json.load(sys.stdin),
                args.root,
                settings_environment_names(Settings),
                local_recovery=args.local_recovery,
            )
        else:
            result = asyncio.run(provision(args.roles))
    except Exception as error:
        # Driver errors can contain SQL or connection input; only report type.
        print(
            json.dumps({"status": "failed", "error_type": type(error).__name__}),
            file=sys.stderr,
        )
        raise SystemExit(1) from None
    print(json.dumps(result))


if __name__ == "__main__":
    main()
