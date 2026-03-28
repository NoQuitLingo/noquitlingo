import copy
import os

import uvicorn
from uvicorn.config import LOGGING_CONFIG


def main() -> None:
    host = os.getenv("LUMORALINGO_DESKTOP_BACKEND_HOST", "127.0.0.1")
    port = int(os.getenv("LUMORALINGO_DESKTOP_BACKEND_PORT", "8000"))

    log_config = copy.deepcopy(LOGGING_CONFIG)
    log_config["formatters"]["default"]["fmt"] = (
        "%(asctime)s - %(name)s - %(levelname)s - %(message)s"
    )
    log_config["formatters"]["access"]["fmt"] = (
        '%(asctime)s - %(name)s - %(levelname)s - %(client_addr)s - "%(request_line)s" %(status_code)s'
    )

    uvicorn.run(
        "app.main:app",
        host=host,
        port=port,
        reload=False,
        log_config=log_config,
    )


if __name__ == "__main__":
    main()
