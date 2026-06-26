from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    DICTIONARY_SERVICE_PROFILE: str = "default"
    DICTIONARY_BASE_DIR: Path = Path("resources/dictionaries")
    DICTIONARY_ARTIFACTS_DIR: Path = Path("dictionary-artifacts")
    DICTIONARY_PUBLIC_SOURCE_IDS: str = "free_ecdict,free_wiktextract_en"
    DICTIONARY_SERVICE_API_KEY: str = ""
    DICTIONARY_QUERY_TIMEOUT_SECONDS: float = 10.0
    DICTIONARY_CACHE_MAX_SIZE: int = 500
    DICTIONARY_SOURCE_CONCURRENCY_LIMIT: int = 0
    DICTIONARY_SOURCE_CONCURRENCY_LIMITS: str = ""
    DICTIONARY_COLLINS_SOURCE_ID: str = ""
    DICTIONARY_LDOCE_SOURCE_ID: str = ""
    DICTIONARY_WARMUP_WORDS: str = ""
    DICTIONARY_WARMUP_SOURCE_IDS: str = ""
    DICTIONARY_WARMUP_CONCURRENCY: int = 8
    DICTIONARY_RATE_LIMIT_ENABLED: bool = False
    DICTIONARY_RATE_LIMIT_REQUESTS_PER_MINUTE: int = 0
    DICTIONARY_RATE_LIMIT_WINDOW_SECONDS: float = 60.0
    DICTIONARY_RATE_LIMIT_TRUST_PROXY_HEADERS: bool = False
    DICTIONARY_RATE_LIMIT_EXCLUDED_PATHS: str = "/livez,/readyz,/healthz"
    DICTIONARY_LOCAL_IMPORT_ENABLED: bool = False
    DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS: str = ""
    DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT: Path = Path(
        "tmp/dictionary-local-import-artifacts"
    )
    DICTIONARY_LOCAL_IMPORT_WORK_DIR: Path = Path("tmp/dictionary-local-imports")
    DICTIONARY_LOCAL_IMPORT_MAX_CONCURRENT_JOBS: int = 1
    HOST: str = "127.0.0.1"
    PORT: int = 8011

    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore"
    )


settings = Settings()
