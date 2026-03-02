import base64
import hashlib
import json
from typing import Any, Dict

from cryptography.fernet import Fernet, InvalidToken

from app.config import settings


def _get_fernet() -> Fernet:
    raw = settings.SOURCE_CONFIG_ENCRYPTION_KEY.strip()
    if not raw:
        digest = hashlib.sha256(settings.SECRET_KEY.encode("utf-8")).digest()
        key = base64.urlsafe_b64encode(digest)
    else:
        key = raw.encode("utf-8")
    return Fernet(key)


def encrypt_config(config: Dict[str, Any]) -> str:
    payload = json.dumps(config, separators=(",", ":"), ensure_ascii=True)
    return _get_fernet().encrypt(payload.encode("utf-8")).decode("utf-8")


def decrypt_config(config_encrypted: str) -> Dict[str, Any]:
    try:
        payload = _get_fernet().decrypt(config_encrypted.encode("utf-8"))
    except InvalidToken as exc:
        raise ValueError("Invalid encrypted source config") from exc
    value = json.loads(payload.decode("utf-8"))
    if not isinstance(value, dict):
        raise ValueError("Decrypted source config is not an object")
    return value
