import json
import os
from pathlib import Path
from typing import Annotated
from pydantic import field_validator, Field, AliasChoices
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


def _parse_string_list(v):
    if not isinstance(v, str):
        return v

    value = v.strip()
    if not value:
        return []

    if value.startswith("["):
        parsed = json.loads(value)
        if not isinstance(parsed, list):
            raise ValueError("Expected a JSON array or comma-separated string")
        return [str(item).strip() for item in parsed if str(item).strip()]

    return [item.strip() for item in value.split(",") if item.strip()]


class Settings(BaseSettings):
    # App Paths
    USER_HOME: Path = Path(os.path.expanduser("~/.lumoralingo"))
    # Unified content download root (used by source-subscription downloads)
    CONTENT_DOWNLOAD_DIR: str = ""
    EPUB_LIBRARY_DIR: str = ""
    COMIC_LIBRARY_DIR: str = ""
    LOCAL_RESOURCES_DIR: str = ""
    LOCAL_EPUB_LIBRARY_DIR: str = ""
    LOCAL_COMIC_LIBRARY_DIR: str = ""
    LOCAL_AUDIOBOOK_LIBRARY_DIR: str = ""
    LOCAL_CONVERTED_EPUB_DIR: str = ""
    EBOOK_CONVERT_BINARY: str = ""
    EBOOK_CONVERT_TIMEOUT_SECONDS: int = 300

    # LLM Settings
    LLM_PROVIDER: str = "deepseek"
    DEEPSEEK_API_KEY: str = ""
    DEEPSEEK_BASE_URL: str = "https://api.deepseek.com/v1"
    DEEPSEEK_MODEL_NAME: str = Field(
        default="deepseek-chat",
        validation_alias=AliasChoices("DEEPSEEK_MODEL_NAME", "MODEL_NAME"),
    )
    MINIMAX_API_KEY: str = ""
    MINIMAX_BASE_URL: str = "https://api.minimax.chat/v1"
    MINIMAX_MODEL_NAME: str = "MiniMax-M2.7"

    # Voice / Gemini Settings
    GEMINI_API_KEY: str = ""  # Can also be set via GOOGLE_API_KEY in env if pydantic picks it up, but explicit is better
    GEMINI_VOICE_MODEL_NAME: str = "gemini-2.5-flash-native-audio-latest"

    # SenseVoice Settings
    # default: iic/SenseVoice, can also be set to iic/SenseVoiceSmall(faster but without timestamps)
    SENSEVOICE_MODEL: str = "FunAudioLLM/Fun-ASR-Nano-2512"
    # Preload ASR model on startup (increases startup time but faster first request)
    SENSEVOICE_PRELOAD: bool = False

    # Local Transcription Engine Selection
    # Supported: "sensevoice", "faster_whisper"
    TRANSCRIPTION_LOCAL_ENGINE: str = "sensevoice"

    # faster-whisper Settings
    FASTER_WHISPER_MODEL: str = "large-v3"
    FASTER_WHISPER_DEVICE: str = "auto"
    FASTER_WHISPER_COMPUTE_TYPE: str = "default"
    FASTER_WHISPER_BEAM_SIZE: int = 5
    FASTER_WHISPER_VAD_FILTER: bool = True

    # Transcription Service Settings (For acting as a Remote Server)
    # If set, this instance can accept /api/transcribe requests protected by any of these keys
    TRANSCRIPTION_SERVICE_API_KEYS: Annotated[list[str], NoDecode] = [
        "change-me-to-a-secure-random-key"
    ]

    # AI service client settings (for this app calling remote workers)
    REALTIME_CAPTION_DEFAULT_WS_URL: str = "ws://localhost:8001/v1/realtime"
    REALTIME_CAPTION_API_KEY: str = ""
    REALTIME_CAPTION_PROVIDER: str = "voxtral"
    REALTIME_CAPTION_ENABLED_PROVIDERS: Annotated[list[str], NoDecode] = ["voxtral"]
    FUN_ASR_REALTIME_MODEL: str = "fun-asr-realtime"
    FUN_ASR_REALTIME_SAMPLE_RATE: int = 16000
    FUN_ASR_REALTIME_FORMAT: str = "pcm"
    XFYUN_RTASR_WS_URL: str = "wss://office-api-ast-dx.iflyaisol.com/ast/communicate/v1"
    XFYUN_RTASR_APP_ID: str = ""
    XFYUN_RTASR_ACCESS_KEY_ID: str = ""
    XFYUN_RTASR_ACCESS_KEY_SECRET: str = ""
    XFYUN_RTASR_AUDIO_ENCODE: str = "pcm_s16le"
    XFYUN_RTASR_LANG: str = "autodialect"
    XFYUN_RTASR_SAMPLE_RATE: int = 16000
    TRANSCRIPTION_REMOTE_URL: str = ""
    TRANSCRIPTION_REMOTE_PROVIDER: str = ""
    TRANSCRIPTION_REMOTE_API_KEY: str = ""
    TRANSCRIPTION_REMOTE_MODEL: str = ""
    TRANSCRIPTION_STAGING_DIR: str = ""
    TRANSCRIPTION_STAGING_PUBLIC_BASE_URL: str = ""
    TRANSCRIPTION_STAGING_TTL_SECONDS: int = 6 * 60 * 60
    TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES: int = 512 * 1024 * 1024

    @field_validator("TRANSCRIPTION_SERVICE_API_KEYS", mode="before")
    @classmethod
    def parse_api_keys(cls, v):
        return _parse_string_list(v)

    @field_validator("REALTIME_CAPTION_ENABLED_PROVIDERS", mode="before")
    @classmethod
    def parse_realtime_caption_enabled_providers(cls, v):
        return _parse_string_list(v)

    # Database Settings

    # Default to local postgres if not set. Users should set this in .env

    DATABASE_URL: str = (
        "postgresql+asyncpg://postgres:postgres@localhost:5432/lumoralingo_practice"
    )
    # When true, SQLAlchemy logs executed SQL and bound parameters
    SQL_ECHO: bool = False

    # Voice Lab Settings
    ELEVENLABS_API_KEY: str = ""
    DEEPGRAM_API_KEY: str = ""
    DASHSCOPE_API_KEY: str = ""
    ZHIPU_API_KEY: str = ""
    ENABLE_IMAGE_GENERATION: bool = (
        False  # Feature flag: set to True to enable AI image generation
    )
    # For Google Cloud Speech/TTS (Unified with Gemini usually, but separate if using standard Google Cloud APIs)
    GOOGLE_APPLICATION_CREDENTIALS: str = ""

    # Dashscope LLM Settings (OpenAI Compatible)
    DASHSCOPE_COMPATIBLE_BASE_URL: str = (
        "https://dashscope.aliyuncs.com/compatible-mode/v1"
    )
    DASHSCOPE_MODEL_NAME: str = "qwen3-30b-a3b"

    # Test Configuration - Control which providers to test
    # Set to False to skip provider tests (useful when credits are low)
    TEST_ELEVENLABS_ENABLED: bool = False  # Default: skip ElevenLabs tests
    TEST_DEEPGRAM_ENABLED: bool = True  # Default: run Deepgram tests
    TEST_DASHSCOPE_ENABLED: bool = True  # Default: run Dashscope tests
    TEST_GOOGLE_ENABLED: bool = True  # Default: run Google tests

    # Authentication Settings
    # IMPORTANT: Change SECRET_KEY in production! Generate with: openssl rand -hex 32
    SECRET_KEY: str = "dev-secret-key-change-in-production-use-openssl-rand-hex-32"
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15  # Short-lived access token
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7  # Longer-lived refresh token
    ALLOW_REGISTRATION: bool = True  # Set to False to disable public registration
    USE_HTTPS: bool = False  # Set to True if running over HTTPS

    # Network Settings
    # Optional proxy for outbound requests (RSS, audio download, realtime captions)
    # Format: http://user:pass@host:port, http://host:port, or socks5h://host:port
    PROXY_URL: str = ""
    # Outbound TLS verification for HTTP clients (set false only for trusted local dev proxies)
    OUTBOUND_SSL_VERIFY: bool = True
    # Optional token for GitHub raw/API requests used by discover/shelf fetchers
    GITHUB_TOKEN: str = ""
    # In-memory cache TTL(seconds) for remote discover/items JSON fetches
    DISCOVER_REMOTE_CACHE_TTL_SECONDS: int = 300
    # Unified app cache backend (currently memory, redis reserved for future)
    CACHE_BACKEND: str = "memory"
    CACHE_DEFAULT_TTL_SECONDS: int = 120
    CACHE_KEY_PREFIX: str = "v1"
    CACHE_REDIS_URL: str = ""
    # Context explanation cache housekeeping
    EXPLAIN_CACHE_AUTO_CLEANUP_ENABLED: bool = False
    EXPLAIN_CACHE_RETENTION_DAYS: int = 14
    EXPLAIN_CACHE_CLEANUP_INTERVAL_DAYS: int = 14
    # Builtin discover index for content-source subscriptions (v1)
    DISCOVER_SOURCES_INDEX_URL: str = "https://raw.githubusercontent.com/AHGGG/e-economist-github-source/refs/heads/master/github-discover-sources.json"

    # CORS Settings
    # WARNING: Setting to true is insecure for production!
    CORS_ALLOW_ALL: bool = False
    # Explicit browser origins allowed for cross-origin requests (CSV or list).
    # Example: CORS_ALLOWED_ORIGINS=https://app.example.com,https://admin.example.com
    CORS_ALLOWED_ORIGINS: Annotated[list[str], NoDecode] = []
    # Explicit origin allowlist for WebSocket browser clients.
    # Falls back to CORS_ALLOWED_ORIGINS when empty.
    WS_ALLOWED_ORIGINS: Annotated[list[str], NoDecode] = []
    # Native clients may not send Origin header; keep allowed unless hardened.
    WS_ALLOW_MISSING_ORIGIN: bool = True
    # Expose /api/verify/health without auth only in debug sessions.
    DEBUG_PUBLIC_HEALTH: bool = False
    # Expose /api/logs without auth only in debug sessions.
    DEBUG_PUBLIC_LOG_INGEST: bool = False
    # Explicit origin allowlist for unauthenticated /api/logs ingest.
    LOG_INGEST_ALLOWED_ORIGINS: Annotated[list[str], NoDecode] = []

    # Dictionary query service settings
    DICTIONARY_QUERY_MODE: str = "remote"
    DICTIONARY_SERVICE_BASE_URL: str = "http://127.0.0.1:8011"
    DICTIONARY_SERVICE_TIMEOUT_SECONDS: float = 10.0
    DICTIONARY_SERVICE_API_KEY: str = ""
    DICTIONARY_SERVICE_MANAGED: bool = True

    @field_validator("CORS_ALLOWED_ORIGINS", mode="before")
    @classmethod
    def parse_cors_allowed_origins(cls, v):
        return _parse_string_list(v)

    @field_validator("WS_ALLOWED_ORIGINS", mode="before")
    @classmethod
    def parse_ws_allowed_origins(cls, v):
        return _parse_string_list(v)

    @field_validator("LOG_INGEST_ALLOWED_ORIGINS", mode="before")
    @classmethod
    def parse_log_ingest_allowed_origins(cls, v):
        return _parse_string_list(v)

    # User Wordbook Limits
    WORD_BOOK_MAX_BOOKS_PER_USER: int = 10
    WORD_BOOK_MAX_WORDS_PER_BOOK: int = 30000

    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore"
    )

    @property
    def llm_provider(self) -> str:
        return (self.LLM_PROVIDER or "deepseek").strip().lower()

    @property
    def llm_api_key(self) -> str:
        if self.llm_provider == "minimax":
            return self.MINIMAX_API_KEY
        return self.DEEPSEEK_API_KEY

    @property
    def llm_base_url(self) -> str:
        if self.llm_provider == "minimax":
            return self.MINIMAX_BASE_URL
        return self.DEEPSEEK_BASE_URL

    @property
    def llm_model_name(self) -> str:
        if self.llm_provider == "minimax":
            return self.MINIMAX_MODEL_NAME
        return self.DEEPSEEK_MODEL_NAME

    @property
    def home_dir(self) -> Path:
        """Ensure home directory exists and return it."""
        try:
            target = self.USER_HOME.expanduser()
            target.mkdir(parents=True, exist_ok=True)
            return target
        except PermissionError:
            # Fallback to local dir
            fallback = Path(__file__).resolve().parent.parent / ".lumoralingo"
            fallback.mkdir(parents=True, exist_ok=True)
            return fallback

    @property
    def content_download_dir(self) -> Path:
        raw = self.CONTENT_DOWNLOAD_DIR.strip()
        if raw:
            path = Path(raw).expanduser()
        else:
            path = self.home_dir / "downloads"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def epub_library_dir(self) -> Path:
        override = self.EPUB_LIBRARY_DIR.strip()
        if override:
            path = Path(override).expanduser()
            path.mkdir(parents=True, exist_ok=True)
            return path

        path = self.content_download_dir / "epub"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def comic_library_dir(self) -> Path:
        override = self.COMIC_LIBRARY_DIR.strip()
        if override:
            path = Path(override).expanduser()
        else:
            path = self.content_download_dir / "comics"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def local_resources_dir(self) -> Path:
        raw = self.LOCAL_RESOURCES_DIR.strip()
        if raw:
            path = Path(raw).expanduser()
        else:
            path = self.home_dir / "local-resources"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def local_epub_library_dir(self) -> Path:
        override = self.LOCAL_EPUB_LIBRARY_DIR.strip()
        if override:
            path = Path(override).expanduser()
        else:
            path = self.local_resources_dir / "epub"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def local_comic_library_dir(self) -> Path:
        override = self.LOCAL_COMIC_LIBRARY_DIR.strip()
        if override:
            path = Path(override).expanduser()
        else:
            path = self.local_resources_dir / "comics"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def local_audiobook_library_dir(self) -> Path:
        override = self.LOCAL_AUDIOBOOK_LIBRARY_DIR.strip()
        if override:
            path = Path(override).expanduser()
        else:
            path = self.local_resources_dir / "audiobooks"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def local_converted_epub_dir(self) -> Path:
        override = self.LOCAL_CONVERTED_EPUB_DIR.strip()
        if override:
            path = Path(override).expanduser()
        else:
            path = self.content_download_dir / ".lumoralingo" / "converted-epub"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def themes_dir(self) -> Path:
        path = self.home_dir / "themes"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def progress_file(self) -> Path:
        return self.home_dir / "progress.json"

    @property
    def podcast_cache_dir(self) -> Path:
        """Directory for caching podcast assets (images, audio)."""
        path = self.content_download_dir / "podcasts"
        path.mkdir(parents=True, exist_ok=True)
        return path

    @property
    def export_file(self) -> Path:
        return self.home_dir / "exported_practice.csv"


settings = Settings()


def check_model_availability(client):
    """Probe the LLM API to confirm connectivity and return (ok, message)."""
    if client is None:
        return False, "Primary LLM API key missing"
    try:
        data = client.models.list()
        count = len(getattr(data, "data", []))
        return True, f"{count} models reachable"
    except Exception as exc:
        return False, str(exc)
