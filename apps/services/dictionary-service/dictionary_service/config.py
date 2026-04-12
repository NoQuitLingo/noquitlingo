from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    DICTIONARY_BASE_DIR: Path = Path("resources/dictionaries")
    DICTIONARY_SERVICE_API_KEY: str = ""
    DICTIONARY_QUERY_TIMEOUT_SECONDS: float = 10.0
    DICTIONARY_CACHE_MAX_SIZE: int = 500
    HOST: str = "127.0.0.1"
    PORT: int = 8011

    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore"
    )


settings = Settings()
