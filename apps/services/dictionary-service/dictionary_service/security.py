from fastapi import Header, HTTPException

from .config import settings


async def require_dictionary_service_key(
    x_dictionary_service_key: str | None = Header(default=None),
) -> None:
    expected_key = settings.DICTIONARY_SERVICE_API_KEY.strip()
    if not expected_key:
        return
    if x_dictionary_service_key == expected_key:
        return
    raise HTTPException(status_code=401, detail="Invalid dictionary service key")
