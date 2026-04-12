from fastapi import FastAPI

from .api.router import api_router
from .services.query_service import dictionary_query_service


def create_app() -> FastAPI:
    app = FastAPI(title="LumoraLingo Dictionary Service")
    app.include_router(api_router)

    @app.get("/livez")
    async def livez():
        return {"status": "ok"}

    @app.get("/readyz")
    async def readyz():
        status = "ready" if await dictionary_query_service.is_ready() else "not_ready"
        return {"status": status}

    @app.get("/healthz")
    async def healthz():
        return await readyz()

    return app
