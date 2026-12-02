import copy
import multiprocessing
import os
import sys


def main() -> None:
    # Frozen spawn workers/resource trackers re-enter this executable on every
    # platform. Dispatch them before importing or starting the HTTP application.
    multiprocessing.freeze_support()

    # An embedded backend never inherits app-managed external telemetry from
    # the launching shell or a user .env, including unfrozen sidecar runs.
    os.environ["LUMORALINGO_EMBEDDED_BACKEND"] = "true"

    if sys.argv[1:] == ["--local-recovery"]:
        import json
        from contextlib import redirect_stdout
        from app.db.local_recovery_archive import RecoveryArchiveError
        from app.db.local_recovery_coordinator import run_recovery_operation

        try:
            payload = sys.stdin.buffer.read(1024 * 1024 + 1)
            if len(payload) > 1024 * 1024:
                raise RecoveryArchiveError("recovery.invalid_request")
            request = json.loads(payload)
            if not isinstance(request, dict):
                raise RecoveryArchiveError("recovery.invalid_request")
            with redirect_stdout(sys.stderr):
                result = run_recovery_operation(request)
            report = {"ok": True, "result": result}
        except RecoveryArchiveError as exc:
            report = {"ok": False, "code": exc.code}
        except FileExistsError:
            report = {"ok": False, "code": "recovery.destination_exists"}
        except FileNotFoundError:
            report = {"ok": False, "code": "recovery.missing_content"}
        except (TypeError, ValueError, KeyError):
            report = {"ok": False, "code": "recovery.invalid_request"}
        except Exception:
            # Never put local paths, provider config, SQL or backend exceptions
            # on the product-facing IPC response. No server has been imported.
            report = {"ok": False, "code": "recovery.failed"}
        print(json.dumps(report, ensure_ascii=True, sort_keys=True))
        raise SystemExit(0 if report["ok"] else 1)

    if sys.argv[1:2] == ["--migrate-local-podcast-review-assets"]:
        from scripts.migrate_podcast_review_assets import main as migrate_review_assets

        raise SystemExit(migrate_review_assets(sys.argv[2:], local_profile_only=True))

    if sys.argv[1:2] == ["--migrate-local-generated-images"]:
        from scripts.migrate_generated_images import main as migrate_generated_images

        raise SystemExit(migrate_generated_images(sys.argv[2:], local_profile_only=True))

    if sys.argv[1:] == ["--sqlite-runtime-probe"]:
        import json
        from app.db.sqlite_runtime_probe import probe_sqlite_runtime

        report = probe_sqlite_runtime()
        print(json.dumps(report, sort_keys=True))
        raise SystemExit(0 if report["release_eligible"] else 1)

    # Import the ASGI application explicitly so PyInstaller can discover the
    # backend package. Passing "app.main:app" to Uvicorn would defer the import
    # until runtime and can produce a binary that builds successfully but is
    # missing the entire app package.
    import uvicorn
    from uvicorn.config import LOGGING_CONFIG

    from app.main import app as backend_app

    host = os.getenv("LUMORALINGO_DESKTOP_BACKEND_HOST", "127.0.0.1")
    port = int(os.getenv("LUMORALINGO_DESKTOP_BACKEND_PORT", "8000"))

    log_config = copy.deepcopy(LOGGING_CONFIG)
    log_config["formatters"]["default"]["fmt"] = (
        "%(asctime)s - %(name)s - %(levelname)s - %(message)s"
    )
    log_config["formatters"]["access"]["fmt"] = (
        '%(asctime)s - %(name)s - %(levelname)s - %(client_addr)s - "%(request_line)s" %(status_code)s'
    )

    options = {"host": host, "port": port, "log_config": log_config}
    if sys.platform != "win32" or sys.argv[1:] != ["--shutdown-on-stdin-close"]:
        uvicorn.run(backend_app, reload=False, **options)
        return

    import _winapi
    import msvcrt

    from uvicorn.main import STARTUP_FAILURE

    try:
        parent_pipe = msvcrt.get_osfhandle(sys.stdin.fileno()) if sys.stdin else None
    except (OSError, ValueError):
        parent_pipe = None

    class OwnedServer(uvicorn.Server):
        async def on_tick(self, counter: int) -> bool:
            # Poll the private pipe without a blocking CRT read on stdin, which
            # can stall frozen multiprocessing workers. on_tick runs after
            # startup, so a closed pipe still lets lifespan shutdown run.
            if parent_pipe is not None:
                try:
                    _winapi.PeekNamedPipe(parent_pipe)
                except OSError as error:
                    if error.winerror == _winapi.ERROR_BROKEN_PIPE:
                        return True
            return await super().on_tick(counter)
    config = uvicorn.Config(backend_app, timeout_graceful_shutdown=4, **options)
    server = OwnedServer(config)
    server.run()
    if not server.started:
        raise SystemExit(STARTUP_FAILURE)


if __name__ == "__main__":
    main()
