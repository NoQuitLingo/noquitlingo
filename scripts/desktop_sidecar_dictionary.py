import copy
import multiprocessing
import os
import sys
from pathlib import Path


def _bootstrap_paths() -> None:
    service_root = (
        Path(__file__).resolve().parent.parent
        / "apps"
        / "services"
        / "dictionary-service"
    )
    service_root_str = str(service_root)
    if service_root_str not in sys.path:
        sys.path.insert(0, service_root_str)


def main() -> None:
    multiprocessing.freeze_support()
    import uvicorn
    from uvicorn.config import LOGGING_CONFIG

    _bootstrap_paths()
    from dictionary_service.main import app as _dictionary_app

    _ = _dictionary_app
    host = os.getenv("LUMORALINGO_DESKTOP_DICTIONARY_HOST", "127.0.0.1")
    port = int(os.getenv("LUMORALINGO_DESKTOP_DICTIONARY_PORT", "8011"))

    log_config = copy.deepcopy(LOGGING_CONFIG)
    log_config["formatters"]["default"]["fmt"] = (
        "%(asctime)s - %(name)s - %(levelname)s - %(message)s"
    )
    log_config["formatters"]["access"]["fmt"] = (
        '%(asctime)s - %(name)s - %(levelname)s - %(client_addr)s - "%(request_line)s" %(status_code)s'
    )

    uvicorn.run(
        _dictionary_app,
        host=host,
        port=port,
        reload=False,
        log_config=log_config,
    )


if __name__ == "__main__":
    main()
