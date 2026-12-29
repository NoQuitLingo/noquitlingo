"""One-shot setup for standalone Compose, run from the packaged App image."""

import argparse
import asyncio
import json
import os
from pathlib import Path
import secrets
import sys

# Packaged beside this file from deploy/self-host/scripts/database.py.
from database import atomic_private_file, provision_database, render_environment

PASSWORD = Path("/run/postgres-password/password")
SETUP = Path("/var/lib/noquitlingo/setup")
APP_ENV = Path("/run/noquitlingo/app.env")


def persistent_secret(path: Path) -> str:
    if not path.exists():
        atomic_private_file(path, secrets.token_hex(32))
    value = path.read_text(encoding="ascii")
    if len(value) != 64 or not all(c in "0123456789abcdef" for c in value):
        raise ValueError(f"Invalid stored secret: {path.name}")
    return value


async def upgrade_schema(connection, revision: str) -> None:
    roles = json.loads((SETUP / "roles.json").read_text(encoding="utf-8"))
    await connection.execute("CREATE EXTENSION IF NOT EXISTS pg_stat_statements")
    await provision_database(connection, roles)

    # Migrate as the schema owner. Only the administrator sets up extensions
    # and reapplies grants, including the write restrictions on alembic_version.
    migrator = (SETUP / "migrator.env").read_text(encoding="utf-8")
    process = await asyncio.create_subprocess_exec(
        "alembic",
        "upgrade",
        revision,
        env={
            **os.environ,
            "DATABASE_URL": migrator.strip().removeprefix("DATABASE_URL="),
        },
    )
    if await process.wait() != 0:
        raise SystemExit("Database migration failed. Check the Alembic output above.")
    await provision_database(connection, roles)


async def migrate() -> None:
    import asyncpg
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    revision = ScriptDirectory.from_config(Config("alembic.ini")).get_current_head()
    if not revision:
        raise RuntimeError("Missing migration target")
    password = PASSWORD.read_text(encoding="ascii")
    connection = await asyncpg.connect(
        host="postgres", database="noquitlingo", user="noquitlingo", password=password
    )
    try:
        # Compose re-runs one-shot services even when the app is already live.
        # Don't take table ownership locks or reset roles on an unchanged stack.
        ready = SETUP / "provisioned"
        current = None
        if await connection.fetchval("SELECT to_regclass('public.alembic_version')"):
            if not all((SETUP / key).is_file() for key in ("roles.json", "secret-key")):
                raise SystemExit(
                    "Missing setup volume credentials. Restore the matching volumes."
                )
            current = await connection.fetchval(
                "SELECT version_num FROM alembic_version"
            )
        elif ready.exists():
            raise SystemExit(
                "Missing initialized database. Restore the matching volumes."
            )

        values = {
            "DB_NAME": "noquitlingo",
            "DB_USER": "noquitlingo",
            "DB_PASSWORD": password,
            "SECRET_KEY": persistent_secret(SETUP / "secret-key"),
        }
        render_environment(
            {"services": {"configuration": {"environment": values}}},
            SETUP,
            {"SECRET_KEY"},
        )
        if current != revision or not ready.is_file() or ready.read_text() != revision:
            await upgrade_schema(connection, revision)
            atomic_private_file(ready, revision)
        atomic_private_file(APP_ENV, (SETUP / "app.env").read_text(encoding="utf-8"))
    finally:
        await connection.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step", choices=("password", "migrate"))
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.step == "password":
            persistent_secret(PASSWORD)
        else:
            asyncio.run(migrate())
    except Exception as error:
        # PostgreSQL driver errors can include credentials or SQL.
        print(f"Setup failed ({args.step}): {type(error).__name__}", file=sys.stderr)
        raise SystemExit(1) from None
