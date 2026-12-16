import json
import os
import re
from urllib.parse import urlsplit
from ipaddress import IPv4Network, IPv6Network, ip_network
from pathlib import Path
from typing import Annotated, Literal
from pydantic import (
    AliasChoices,
    Field,
    SecretStr,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

from app.db.local_schema import DEFAULT_LOCAL_SCHEMA_MARKER
from app.realtime_asr_config import RealtimeAsrConfig, parse_realtime_asr


def _default_user_home() -> Path:
    return Path(os.path.expanduser("~/.lumoralingo"))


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
    # Hosted allowance enforcement is an operator choice, never a client flag.
    # Existing personal/self-host and Desktop Local-Only runtimes keep their mode.
    USAGE_ENFORCEMENT: Literal["on", "self_hosted"] = "self_hosted"
    # Feedback is operator-enabled only on our hosted service. Never ship relay
    # credentials in self-host templates, clients, or public capability responses.
    FEEDBACK_ENABLED: bool = False
    FEEDBACK_RELAY_URL: str = ""
    FEEDBACK_RELAY_SECRET: SecretStr = SecretStr("")
    USAGE_POLICY: Literal["free_v1"] = "free_v1"
    USAGE_MONETIZATION_ENABLED: bool = False
    USAGE_PAID_PROVIDER_CALLS_ENABLED: bool = False
    USAGE_TEXT_AI_ENABLED: bool = False
    USAGE_AUDIO_TRANSCRIPTION_ENABLED: bool = False
    USAGE_REALTIME_CONVERSATION_ENABLED: bool = False
    USAGE_OCR_ENABLED: bool = False
    USAGE_PAID_SPEECH_ENABLED: bool = False
    USAGE_REALTIME_CAPTIONS_ENABLED: bool = False
    USAGE_INTERACTIVE_SPEECH_ENABLED: bool = False
    USAGE_PRICE_CATALOG_PATH: Path = Path("config/usage/provider-prices.json")
    USAGE_FX_CONFIG_PATH: Path = Path("config/usage/usage-fx.json")
    USAGE_LIMITS_CONFIG_PATH: Path = Path("config/usage/usage-free-v1.json")
    USAGE_PROVIDER_ACCOUNT_REF: str = "unbound"
    USAGE_LOCAL_SPEECH_WORKER_ID: str = Field(
        default="", pattern=r"^[a-zA-Z0-9_.-]{0,100}$"
    )
    USAGE_USER_MAX_ACTIVE_OPERATIONS: int = Field(default=2, ge=1, le=100)
    USAGE_GLOBAL_MAX_ACTIVE_OPERATIONS: int = Field(default=8, ge=1, le=1000)
    USAGE_USER_MAX_ACTIVE_ATTEMPTS: int = Field(default=2, ge=1, le=100)
    USAGE_GLOBAL_MAX_ACTIVE_ATTEMPTS: int = Field(default=8, ge=1, le=1000)
    USAGE_USER_MAX_ACTIVE_VOICE_SESSIONS: int = Field(default=1, ge=1, le=10)
    USAGE_USER_MAX_QUEUED_JOBS: int = Field(default=1, ge=1, le=100)

    # Deployment-owned client capabilities, not per-user preferences.
    PODCAST_AUDIO_RELAY_ALLOWED: bool = True
    BETA_OPT_IN_AVAILABLE: bool = True

    # Observability. Self-host production selects JSON; local development keeps
    # a readable console adapter unless explicitly overridden.
    LOG_FORMAT: str = "console"
    LOG_LEVEL: str = "INFO"
    DEBUG: bool = False
    # Local, explicitly opted-in development only. Never opens hosted admission.
    LIVE_ASSISTANT_DEV_ENABLED: bool = False
    LIVE_ASSISTANT_CAMERA_DEV_ENABLED: bool = False
    LIVE_ASSISTANT_ENABLED_PROVIDERS: Annotated[
        list[Literal["gemini", "openai", "openai_live"]], NoDecode
    ] = []

    @field_validator("LIVE_ASSISTANT_ENABLED_PROVIDERS", mode="before")
    @classmethod
    def parse_live_assistant_providers(cls, value):
        providers = _parse_string_list(value)
        if not isinstance(providers, list):
            raise ValueError("Expected an assistant provider list")
        return list(dict.fromkeys(str(item).strip().lower() for item in providers))

    # Server error reports are operator opt-in, never client analytics consent.
    # The environment currently named "prd" is staging; label it explicitly.
    SENTRY_ENABLED: bool = False
    SENTRY_DSN: SecretStr = SecretStr("")
    SENTRY_ENVIRONMENT: str = ""
    SENTRY_RELEASE: str = ""
    # The self-host Compose runtime supplies the immutable active Release.
    RELEASE_VERSION: str = ""
    SENTRY_PSEUDONYM_KEY: SecretStr = SecretStr("")
    # Private fleet health: no data export/collection until explicit operator
    # configuration. The producer count must match the deployed web processes.
    OPERATIONS_READ_KEY: SecretStr = SecretStr("")
    OPERATIONS_EXPECTED_PRODUCERS: int = 0
    # Explicit deployment/database boundary, independent of optional Sentry.
    OPERATIONS_ENVIRONMENT: str = ""
    OPERATIONS_SYNTHETIC_USER_ID: int = 0
    OPERATIONS_SYNTHETIC_EMAIL: SecretStr = SecretStr("")
    # Written by the sidecar entrypoint before app/config imports. Local paths,
    # local profiles and frozen executables also force external reporting off.
    LUMORALINGO_EMBEDDED_BACKEND: bool = False
    # Temporary, authenticated ingress for internal Preview builds. The legacy
    # alias keeps already-installed self-host environments enabled during rename.
    PREVIEW_DIAGNOSTICS_ENABLED: bool = Field(
        default=False,
        validation_alias=AliasChoices(
            "PREVIEW_DIAGNOSTICS_ENABLED",
            "READING_PREVIEW_DIAGNOSTICS_ENABLED",
        ),
    )

    @field_validator(
        "OPERATIONS_EXPECTED_PRODUCERS", "OPERATIONS_SYNTHETIC_USER_ID", mode="before"
    )
    @classmethod
    def validate_operations_integer(cls, value, info):
        try:
            parsed = int(str(value).strip())
        except (ValueError, TypeError):
            return 0
        maximum = (
            64 if info.field_name == "OPERATIONS_EXPECTED_PRODUCERS" else 2_147_483_647
        )
        return parsed if 0 <= parsed <= maximum else 0

    @field_validator("SENTRY_ENABLED", mode="before")
    @classmethod
    def validate_sentry_enabled(cls, value):
        # Optional reporting must fail closed, not stop the product on an empty
        # or mistyped environment value (including inherited Local-Only config).
        return str(value).strip().lower() in {"1", "true", "yes", "on"}

    @field_validator("LUMORALINGO_EMBEDDED_BACKEND", mode="before")
    @classmethod
    def validate_embedded_backend(cls, value):
        # An unrecognized hard-off marker must never accidentally enable export.
        return str(value).strip().lower() not in {"", "0", "false", "no", "off"}

    @field_validator("LOG_FORMAT", mode="before")
    @classmethod
    def validate_log_format(cls, value):
        normalized = str(value or "console").strip().lower()
        if normalized not in {"console", "json"}:
            raise ValueError("LOG_FORMAT must be 'console' or 'json'")
        return normalized

    @field_validator("LOG_LEVEL", mode="before")
    @classmethod
    def validate_log_level(cls, value):
        normalized = str(value or "INFO").strip().upper()
        if normalized not in {"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"}:
            raise ValueError(
                "LOG_LEVEL must be DEBUG, INFO, WARNING, ERROR, or CRITICAL"
            )
        return normalized

    # App Paths
    USER_HOME: Path = Field(default_factory=_default_user_home)
    CONTENT_ROOT: str = ""
    # Managed-file publication settings. Product domain cutover is separate;
    # existing references always retain their recorded backend/location.
    CONTENT_STORAGE_BACKEND: Literal["local", "s3"] = "local"
    CONTENT_STORAGE_WORK_BYTES: int = Field(default=4 * 1024**3, ge=1)
    CONTENT_STORAGE_MIN_FREE_BYTES: int = Field(default=2 * 1024**3, ge=0)
    CONTENT_STORAGE_MEMORY_BYTES: int = Field(default=64 * 1024**2, ge=1)
    CONTENT_STORAGE_READ_CACHE_BYTES: int = Field(default=32 * 1024**2, ge=0)
    # Delivery is independent of new-publication storage. Mixed local/S3 receipts
    # remain valid; the resolver, not configuration, selects eligible resources.
    CONTENT_DELIVERY_BACKEND: Literal["server", "edge"] = "server"
    CONTENT_DELIVERY_CLOUDFLARE_URL: str = Field(default="", repr=False)
    CONTENT_DELIVERY_DEPLOYMENT_ID: str = ""
    AWS_ACCESS_KEY_ID: SecretStr = SecretStr("")
    AWS_SECRET_ACCESS_KEY: SecretStr = SecretStr("")
    AWS_BUCKET_NAME: str = ""
    AWS_ENDPOINT_URL: str = ""
    AWS_REGION: str = ""
    CONTENT_UPLOADS_ENABLED: bool = True
    CONTENT_UPLOAD_MAX_BYTES: int = Field(
        default=256 * 1024 * 1024,
        ge=1,
        le=4 * 1024 * 1024 * 1024,
    )
    CONTENT_AUDIOBOOK_UPLOAD_MAX_BYTES: int = Field(
        default=2 * 1024 * 1024 * 1024,
        ge=1,
        le=4 * 1024 * 1024 * 1024,
    )
    CONTENT_UPLOAD_SESSION_TTL_SECONDS: int = Field(
        default=12 * 60 * 60,
        ge=60,
        le=7 * 24 * 60 * 60,
    )
    CONTENT_UPLOAD_MAX_ACTIVE_PER_USER: int = Field(default=1, ge=1, le=64)
    CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL: int = Field(default=2, ge=1, le=256)
    CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR: int = Field(default=10, ge=1, le=100_000)
    CONTENT_UPLOAD_MIN_FREE_BYTES: int = Field(
        default=2 * 1024 * 1024 * 1024,
        ge=0,
        le=16 * 1024 * 1024 * 1024 * 1024,
    )
    CONTENT_UPLOAD_STALE_PART_SECONDS: int = Field(
        default=24 * 60 * 60,
        ge=60,
        le=30 * 24 * 60 * 60,
    )
    EBOOK_CONVERT_BINARY: str = ""
    EBOOK_CONVERT_TIMEOUT_SECONDS: int = 300
    COMIC_ARCHIVE_TOOL: str = ""
    COMIC_ARCHIVE_BUNDLED_TOOL: str = ""
    COMIC_ARCHIVE_TIMEOUT_SECONDS: int = 30
    COMIC_ARCHIVE_MAX_PAGES: int = 3000
    COMIC_ARCHIVE_MAX_BYTES: int = 2 * 1024 * 1024 * 1024
    COMIC_ARCHIVE_MAX_PAGE_BYTES: int = 50 * 1024 * 1024
    COMIC_ARCHIVE_MAX_LIST_OUTPUT_BYTES: int = 2 * 1024 * 1024
    COMIC_PAGE_OPTIMIZATION_ENABLED: bool = True
    COMIC_PAGE_OPTIMIZATION_MAX_WIDTH: int = 1600
    COMIC_PAGE_OPTIMIZATION_FORMAT: str = "webp"
    COMIC_PAGE_OPTIMIZATION_QUALITY: int = 80
    COMIC_PAGE_OPTIMIZATION_CACHE_ENABLED: bool = True
    COMIC_PAGE_CACHE_MAX_BYTES: int = 10 * 1024 * 1024 * 1024
    COMIC_PAGE_CACHE_MAX_AGE_DAYS: int = 30
    COMIC_PAGE_CACHE_CLEANUP_INTERVAL_SECONDS: int = 24 * 60 * 60
    COMIC_PAGE_CACHE_STARTUP_CLEANUP_ENABLED: bool = True
    PODCAST_ARTWORK_CACHE_MAX_BYTES: int = 512 * 1024 * 1024
    PODCAST_ARTWORK_CACHE_MAX_AGE_DAYS: int = 30
    PODCAST_ARTWORK_CACHE_CLEANUP_INTERVAL_SECONDS: int = 24 * 60 * 60
    PODCAST_ARTWORK_CACHE_STARTUP_CLEANUP_ENABLED: bool = True
    CONTENT_OCR_PROVIDER: str = "local"
    CONTENT_OCR_MAX_CONCURRENT_JOBS: int = 1
    CONTENT_OCR_MAX_QUEUED_JOBS: int = 2
    CONTENT_OCR_MAX_CONCURRENT_SCANS: int = Field(default=1, ge=1, le=64)
    CONTENT_OCR_MAX_QUEUED_SCANS: int = Field(default=2, ge=0, le=10_000)
    CONTENT_OCR_SCAN_QUEUE_TIMEOUT_SECONDS: float = Field(
        default=15.0,
        gt=0,
        le=300,
        allow_inf_nan=False,
    )
    CONTENT_OCR_RETRY_AFTER_SECONDS: int = Field(default=2, ge=1, le=3600)
    PDFIUM_MAX_QUEUED_OPERATIONS: int = Field(default=8, ge=0, le=10_000)
    PDFIUM_QUEUE_WAIT_TIMEOUT_SECONDS: float = Field(
        default=10.0,
        gt=0,
        le=300,
        allow_inf_nan=False,
    )
    PDFIUM_RETRY_AFTER_SECONDS: int = Field(default=2, ge=1, le=3600)
    BAIDU_AISTUDIO_ACCESS_TOKEN: str = ""

    @field_validator("USER_HOME", mode="before")
    @classmethod
    def default_user_home_when_blank(cls, value):
        if value is None or (isinstance(value, str) and not value.strip()):
            return _default_user_home()
        return value

    @model_validator(mode="after")
    def validate_content_upload_admission(self):
        if (
            self.CONTENT_UPLOAD_MAX_ACTIVE_PER_USER
            > self.CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL
        ):
            raise ValueError(
                "CONTENT_UPLOAD_MAX_ACTIVE_PER_USER cannot exceed "
                "CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL"
            )
        return self

    @model_validator(mode="after")
    def validate_content_delivery(self):
        if self.CONTENT_DELIVERY_BACKEND == "edge":
            from app.core.content_delivery_config import validate_delivery_configuration

            # A cold Settings import must not load ORM/services that import the
            # not-yet-constructed app.config.settings singleton.
            origin, _, _ = validate_delivery_configuration(
                self.CONTENT_DELIVERY_CLOUDFLARE_URL,
                self.CONTENT_DELIVERY_DEPLOYMENT_ID,
                self.SECRET_KEY,
            )
            self.CONTENT_DELIVERY_CLOUDFLARE_URL = origin
        return self

    # Generic OpenAI-compatible Chat Completions endpoints. Empty primary
    # fields retain the legacy provider settings below; partial endpoints fail
    # startup. Keys must never appear in settings repr/validation diagnostics.
    LLM_PRIMARY_BASE_URL: str = ""
    LLM_PRIMARY_API_KEY: SecretStr = SecretStr("")
    LLM_PRIMARY_MODEL: str = ""
    LLM_PRIMARY_PROVIDER: str = Field(default="openai", pattern=r"^[a-z0-9_.-]{1,32}$")
    LLM_PRIMARY_EXTRA_BODY: dict = Field(default_factory=dict)
    LLM_FALLBACK_BASE_URL: str = ""
    LLM_FALLBACK_API_KEY: SecretStr = SecretStr("")
    LLM_FALLBACK_MODEL: str = ""
    LLM_FALLBACK_PROVIDER: str = Field(default="openai", pattern=r"^[a-z0-9_.-]{1,32}$")
    LLM_FALLBACK_EXTRA_BODY: dict = Field(default_factory=dict)
    LLM_ATTEMPT_TIMEOUT_SECONDS: float = Field(
        default=60, gt=0, le=600, allow_inf_nan=False
    )
    LLM_TOTAL_TIMEOUT_SECONDS: float = Field(
        default=120, gt=0, le=1200, allow_inf_nan=False
    )

    @model_validator(mode="after")
    def validate_llm_endpoints(self):
        for role in ("PRIMARY", "FALLBACK"):
            url = getattr(self, f"LLM_{role}_BASE_URL").strip()
            key = getattr(self, f"LLM_{role}_API_KEY").get_secret_value().strip()
            model = getattr(self, f"LLM_{role}_MODEL").strip()
            extra = getattr(self, f"LLM_{role}_EXTRA_BODY")
            if not (url or key or model or extra):
                continue
            if not (url and key and model):
                raise ValueError(f"LLM_{role} requires BASE_URL, API_KEY and MODEL")
            parsed = urlsplit(url)
            if (
                parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username is not None
                or parsed.password is not None
                or parsed.query
                or parsed.fragment
                or parsed.path.rstrip("/").endswith("/chat/completions")
            ):
                raise ValueError(
                    f"LLM_{role}_BASE_URL must be an HTTP(S) base URL without credentials or query"
                )
            setattr(self, f"LLM_{role}_BASE_URL", url.rstrip("/"))
            setattr(self, f"LLM_{role}_MODEL", model)
        if self.LLM_TOTAL_TIMEOUT_SECONDS < self.LLM_ATTEMPT_TIMEOUT_SECONDS:
            raise ValueError("LLM_TOTAL_TIMEOUT_SECONDS must cover one attempt")
        return self

    # Legacy LLM Settings (backward compatible)
    LLM_PROVIDER: str = "deepseek"
    DEEPSEEK_API_KEY: str = ""
    DEEPSEEK_BASE_URL: str = "https://api.deepseek.com/v1"
    DEEPSEEK_MODEL_NAME: str = Field(
        default="deepseek-v4-flash",
        validation_alias=AliasChoices("DEEPSEEK_MODEL_NAME", "MODEL_NAME"),
    )
    MINIMAX_API_KEY: str = ""
    MINIMAX_BASE_URL: str = "https://api.minimax.chat/v1"
    MINIMAX_MODEL_NAME: str = "MiniMax-M2.7"
    COLLOCATION_MAX_CONCURRENT_DETECTIONS: int = 4
    COLLOCATION_MAX_QUEUED_DETECTIONS: int = 8
    COLLOCATION_QUEUE_WAIT_TIMEOUT_SECONDS: float = 5.0
    COLLOCATION_RETRY_AFTER_SECONDS: int = 5
    COLLOCATION_PREFETCH_MAX_CONCURRENT: int = 1
    # Full prompts may contain user text. Keep body logging off unless an operator
    # enables it for a bounded diagnostic window; metadata logging remains enabled.
    LLM_REQUEST_BODY_LOGGING_ENABLED: bool = False

    # Voice / Gemini Settings
    GEMINI_API_KEY: str = ""  # Can also be set via GOOGLE_API_KEY in env if pydantic picks it up, but explicit is better
    GEMINI_VOICE_MODEL_NAME: str = "gemini-4-live"
    GEMINI_AUDIO_UNDERSTANDING_MODEL_NAME: str = "gemini-3.7-flash"
    GEMINI_CONVERSATION_VOICE_NAME: str = "Puck"
    OPENAI_API_KEY: SecretStr = SecretStr("")
    OPENAI_REALTIME_MODEL: str = "gpt-realtime-2.1-mini"
    OPENAI_LIVE_MODEL: str = "gpt-live-1.1"
    OPENAI_LIVE_BACKEND_MODEL: str = "gpt-6-luna"

    # SenseVoice Settings
    # default: iic/SenseVoice, can also be set to iic/SenseVoiceSmall(faster but without timestamps)
    SENSEVOICE_MODEL: str = "FunAudioLLM/Fun-ASR-Nano-2512"
    # Preload ASR model on startup (increases startup time but faster first request)
    SENSEVOICE_PRELOAD: bool = False

    # Local Transcription Engine Selection
    # Supported: sensevoice, faster_whisper, qwen3_asr, cohere_transcribe,
    # cohere_transcribe_2_nano. Aligned engines require CUDA and choose BF16/FP16.
    TRANSCRIPTION_LOCAL_ENGINE: str = "sensevoice"
    # cohere_transcribe only: processor-expanded audio-window rows generated
    # together. This does not change job concurrency or the engine chunk size.
    TRANSCRIPTION_COHERE_BATCH_SIZE: int = Field(default=1, ge=1, le=8)
    # Opt-in GPU residency for aligned-ASR models between episodes.
    TRANSCRIPTION_ALIGNED_KEEP_MODELS_LOADED: bool = False
    TRANSCRIPTION_ALIGNED_MODEL_IDLE_TIMEOUT_SECONDS: int = Field(default=600, ge=1)
    # Worker-only access token for the gated official Cohere model repository.
    HF_TOKEN: str = ""

    # faster-whisper Settings
    FASTER_WHISPER_MODEL: str = "large-v3"
    FASTER_WHISPER_DEVICE: str = "auto"
    FASTER_WHISPER_COMPUTE_TYPE: str = "default"
    FASTER_WHISPER_BEAM_SIZE: int = 5
    FASTER_WHISPER_VAD_FILTER: bool = True
    # Optional explicit executable. Falls back to ffmpeg on PATH when empty.
    # Aligned ASR requires FFmpeg; faster-whisper uses it for audio recovery.
    TRANSCRIPTION_FFMPEG_PATH: str = ""

    # Transcription Service Settings (For acting as a Remote Server)
    # If set, this instance can accept /api/transcribe requests protected by any of these keys
    TRANSCRIPTION_SERVICE_API_KEYS: Annotated[list[str], NoDecode] = [
        "change-me-to-a-secure-random-key"
    ]

    # Realtime ASR profiles opt in per feature; unselected routes remain legacy.
    REALTIME_ASR: Annotated[RealtimeAsrConfig, NoDecode] = Field(
        default_factory=RealtimeAsrConfig, repr=False
    )

    # AI service client settings (for this app calling remote workers)
    REALTIME_CAPTION_DEFAULT_WS_URL: str = "ws://localhost:8001/v1/realtime"
    REALTIME_CAPTION_API_KEY: str = ""
    REALTIME_CAPTION_PROVIDER: str = "disabled"
    REALTIME_CAPTION_ENABLED_PROVIDERS: Annotated[list[str], NoDecode] = []
    REALTIME_CAPTION_USE_PROXY: bool = True
    REALTIME_CAPTION_VOXTRAL_MODEL: str = "mistralai/Voxtral-Mini-4B-Realtime-2602"
    REALTIME_CAPTION_MAX_SECONDS: int = 60
    REALTIME_CAPTION_CONTINUOUS_MAX_SECONDS: int = 4 * 60 * 60
    # Podcast Clip is a complete, recorded window, not a realtime caption session.
    PODCAST_CLIP_ASR_ENDPOINT: str = ""
    PODCAST_CLIP_ASR_API_KEY: SecretStr = SecretStr("")
    PODCAST_CLIP_ASR_MODEL: str = "fun-asr-flash-2026-06-15"
    # Separate timestamped alignment, not the Clip transcription path.
    PODCAST_ALIGNMENT_ENABLED: bool = True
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
    TRANSCRIPTION_ALIYUN_BASE_URL: str = ""
    # Podcast input and Desktop execution are deployment choices, not usage gates.
    PODCAST_MOBILE_TRANSCRIPTION_INPUT: Literal[
        "disabled", "publisher_url", "mobile_upload"
    ] = "publisher_url"
    PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR: Literal[
        "desktop_local", "server"
    ] = "desktop_local"
    TRANSCRIPTION_STAGING_DIR: str = ""
    TRANSCRIPTION_STAGING_PUBLIC_BASE_URL: str = ""
    TRANSCRIPTION_STAGING_TTL_SECONDS: int = 6 * 60 * 60
    TRANSCRIPTION_MOBILE_UPLOAD_MAX_BYTES: int = 512 * 1024 * 1024
    TRANSCRIPTION_MAX_CONCURRENT_JOBS: int = 1
    TRANSCRIPTION_MAX_QUEUED_JOBS: int = 2
    TRANSCRIPTION_JOB_STALE_AFTER_SECONDS: int = 6 * 60 * 60

    # Native media players may issue fresh Range requests long after playback
    # starts; do not bind proxy playback URLs to the 15-minute access token.
    PODCAST_PLAYBACK_TOKEN_EXPIRE_MINUTES: int = 12 * 60
    AUDIOBOOK_PLAYBACK_TOKEN_EXPIRE_MINUTES: int = Field(
        default=12 * 60,
        ge=1,
        le=7 * 24 * 60,
    )

    @field_validator("TRANSCRIPTION_ALIYUN_BASE_URL")
    @classmethod
    def normalize_aliyun_transcription_base_url(cls, value: str) -> str:
        value = value.strip()
        if not value:
            return "https://dashscope.aliyuncs.com/api/v1"
        url = urlsplit(value.rstrip("/"))
        if (
            url.scheme != "https"
            or not url.hostname
            or url.username is not None
            or url.path != "/api/v1"
            or any(char.isspace() or char in "?#\\" for char in value)
        ):
            raise ValueError(
                "Use the native HTTPS DashScope /api/v1 base URL without credentials, query or fragment"
            )
        # Reading .port rejects invalid port syntax and values.
        port = url.port
        authority = url.netloc.lower()
        if port == 443:
            authority = authority.rsplit(":", 1)[0]
        return f"https://{authority}{url.path}"

    @field_validator("TRANSCRIPTION_SERVICE_API_KEYS", mode="before")
    @classmethod
    def parse_api_keys(cls, v):
        return _parse_string_list(v)

    @field_validator("REALTIME_CAPTION_ENABLED_PROVIDERS", mode="before")
    @classmethod
    def parse_realtime_caption_enabled_providers(cls, v):
        return _parse_string_list(v)

    @field_validator("INTERACTIVE_TTS_ENABLED_PROVIDERS", mode="before")
    @classmethod
    def parse_interactive_tts_enabled_providers(cls, v):
        return _parse_string_list(v)

    @field_validator("INTERACTIVE_TTS_ENABLED_PROVIDERS")
    @classmethod
    def validate_interactive_tts_enabled_providers(cls, v):
        aliases = {
            "qwen": "qwen_tts_realtime",
            "qwen_tts": "qwen_tts_realtime",
            "qwen_tts_realtime": "qwen_tts_realtime",
            "deepgram": "deepgram_flux",
            "deepgram_flux": "deepgram_flux",
        }
        normalized: list[str] = []
        invalid: list[str] = []
        for item in v:
            provider = str(item).strip().lower().replace("-", "_")
            provider_id = aliases.get(provider)
            if provider_id is None:
                invalid.append(provider)
            elif provider_id not in normalized:
                normalized.append(provider_id)
        if invalid:
            raise ValueError(
                "INTERACTIVE_TTS_ENABLED_PROVIDERS contains unsupported providers"
            )
        return normalized

    # Database Settings

    # Default to local postgres if not set. Users should set this in .env

    DATABASE_URL: str = (
        "postgresql+asyncpg://postgres:postgres@localhost:5432/lumoralingo_practice"
    )
    LUMORALINGO_LOCAL_DATABASE_PATH: str = ""
    LUMORALINGO_LOCAL_PROFILE_ID: str = ""
    DESKTOP_LOCAL_SCHEMA_AUTO_CREATE: bool = True
    DESKTOP_LOCAL_SCHEMA_MARKER: str = DEFAULT_LOCAL_SCHEMA_MARKER
    # When true, SQLAlchemy logs executed SQL and bound parameters
    SQL_ECHO: bool = False

    # Voice Lab Settings
    ELEVENLABS_API_KEY: str = ""
    DEEPGRAM_API_KEY: str = ""
    KITTEN_TTS_API_KEY: SecretStr = SecretStr("")
    # Edge preserves the zero-key default. Overrides are explicit.
    SPEECH_SYNTHESIS_PROVIDER: str = "edge"
    SPEECH_SYNTHESIS_ENABLED_PROVIDERS: Annotated[list[str], NoDecode] = []

    @field_validator("SPEECH_SYNTHESIS_ENABLED_PROVIDERS", mode="before")
    @classmethod
    def parse_speech_synthesis_enabled_providers(cls, value):
        return _parse_string_list(value)

    @field_validator("SPEECH_SYNTHESIS_ENABLED_PROVIDERS")
    @classmethod
    def validate_speech_synthesis_enabled_providers(cls, providers):
        providers = list(dict.fromkeys(item.strip().lower() for item in providers))
        if any(
            item not in {"edge", "deepgram", "kitten", "worker"} for item in providers
        ):
            raise ValueError(
                "SPEECH_SYNTHESIS_ENABLED_PROVIDERS contains unsupported providers"
            )
        return providers

    SPEECH_SYNTHESIS_MAX_TEXT_CHARS: int = 2000
    SPEECH_SYNTHESIS_REQUEST_TIMEOUT_SECONDS: float = 120
    SPEECH_SYNTHESIS_DEFAULT_VOICE_ID: str = ""
    SPEECH_SYNTHESIS_WORKER_URL: str = "http://127.0.0.1:8020"
    SPEECH_SYNTHESIS_WORKER_API_KEY: str = ""
    SPEECH_SYNTHESIS_EXPECTED_ENGINE_ID: str = ""

    # Interactive speech synthesis is opt-in and provider profiles are
    # allowlisted server-side. Ordinary clients never submit provider settings.
    INTERACTIVE_TTS_ENABLED_PROVIDERS: Annotated[list[str], NoDecode] = []
    INTERACTIVE_TTS_DEFAULT_PROFILE_ID: str = ""
    INTERACTIVE_TTS_PROFILE_SELECTION_ENABLED: bool = False
    INTERACTIVE_TTS_MAX_CONTROL_FRAME_BYTES: int = 32 * 1024
    INTERACTIVE_TTS_MAX_TEXT_CHUNK_BYTES: int = 4 * 1024
    INTERACTIVE_TTS_MAX_UTTERANCE_BYTES: int = 20 * 1024
    INTERACTIVE_TTS_TEXT_QUEUE_MAX_ITEMS: int = 64
    INTERACTIVE_TTS_TEXT_QUEUE_MAX_BYTES: int = 16 * 1024
    INTERACTIVE_TTS_AUDIO_FRAME_TARGET_BYTES: int = 1920
    INTERACTIVE_TTS_AUDIO_FRAME_MAX_BYTES: int = 32 * 1024
    INTERACTIVE_TTS_WRITER_SEND_TIMEOUT_SECONDS: float = 5.0
    INTERACTIVE_TTS_PROVIDER_OPEN_TIMEOUT_SECONDS: float = 10.0
    INTERACTIVE_TTS_PROVIDER_FINALIZATION_TIMEOUT_SECONDS: float = 30.0
    INTERACTIVE_TTS_INTERRUPTION_GRACE_SECONDS: float = 0.75
    INTERACTIVE_TTS_PROVIDER_CLOSE_TIMEOUT_SECONDS: float = 2.0
    INTERACTIVE_TTS_FORCE_CANCEL_WAIT_SECONDS: float = 0.25
    INTERACTIVE_TTS_SESSION_IDLE_TIMEOUT_SECONDS: float = 120.0

    QWEN_TTS_REALTIME_REGION: str = "china"
    QWEN_TTS_REALTIME_WORKSPACE_ID: str = ""
    QWEN_TTS_REALTIME_MODEL: str = "qwen3-tts-flash-realtime"
    QWEN_TTS_REALTIME_VOICE: str = "Cherry"
    QWEN_TTS_REALTIME_INSTRUCTIONS: str = ""
    QWEN_TTS_REALTIME_OPTIMIZE_INSTRUCTIONS: bool = False
    DEEPGRAM_FLUX_TTS_MODEL: str = "flux-haley-en"
    DEEPGRAM_FLUX_TTS_SPEED: float = 1.0
    DEEPGRAM_FLUX_TTS_EXPRESSIVITY: int = 0

    DASHSCOPE_API_KEY: str = ""
    AUI_ENABLED: bool = False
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
    SECRET_KEY: str = Field(
        default="dev-secret-key-change-in-production-use-openssl-rand-hex-32",
        repr=False,
    )
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 15  # Short-lived access token
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7  # Longer-lived refresh token
    POLICY_PLUGIN_PATH: str = Field(default="", repr=False)
    POLICY_REQUIRED_OPERATIONS: str = Field(default="", repr=False)
    ALLOW_REGISTRATION: bool = True  # Legacy public signup switch
    AUTH_INVITE_SIGNUP_ENABLED: bool = False  # Requires an invite; takes precedence
    AUTH_TURNSTILE_REQUIRED: bool = False
    TURNSTILE_SITE_KEY: str = ""
    TURNSTILE_SECRET_KEY: SecretStr = SecretStr("")
    TURNSTILE_ALLOWED_HOSTNAMES: list[str] = Field(default_factory=list)
    AUTH_CHALLENGE_PAGE_URL: str = ""
    AUTH_EMAIL_VERIFICATION_ENABLED: bool = False
    RESEND_API_KEY: SecretStr = SecretStr("")
    AUTH_EMAIL_FROM: str = ""
    AUTH_EMAIL_IP_SENDS_PER_HOUR: int = Field(default=30, ge=1, le=10000)
    AUTH_EMAIL_GLOBAL_SENDS_PER_HOUR: int = Field(default=1000, ge=1, le=1000000)
    USE_HTTPS: bool = False  # Set to True if running over HTTPS
    # Provider sign-in is opt-in. Credentials and the encryption key are server-only.
    AUTH_SOCIAL_PUBLIC_ORIGIN: str = ""
    AUTH_SOCIAL_MOBILE_SCHEME: str = "lumoralingo"
    AUTH_SOCIAL_ALLOW_REGISTRATION: bool = False
    AUTH_SOCIAL_TOKEN_KEY: SecretStr = SecretStr("")
    AUTH_SOCIAL_GOOGLE_CLIENT_ID: str = ""
    AUTH_SOCIAL_GOOGLE_CLIENT_SECRET: SecretStr = SecretStr("")
    AUTH_SOCIAL_APPLE_IOS_CLIENT_ID: str = ""
    AUTH_SOCIAL_APPLE_SERVICES_ID: str = ""
    AUTH_SOCIAL_APPLE_TEAM_ID: str = ""
    AUTH_SOCIAL_APPLE_KEY_ID: str = ""
    AUTH_SOCIAL_APPLE_PRIVATE_KEY_B64: SecretStr = SecretStr("")
    # Public extension client IDs -> exact browser-generated callback URLs.
    # Empty keeps extension authorization unavailable; never auto-register clients.
    AUTH_EXTENSION_CLIENTS: Annotated[dict[str, list[str]], NoDecode] = Field(
        default_factory=dict
    )

    @field_validator("AUTH_EXTENSION_CLIENTS", mode="before")
    @classmethod
    def parse_extension_clients(cls, value):
        if isinstance(value, str):
            value = json.loads(value or "{}")
        if not isinstance(value, dict):
            raise ValueError("Extension clients must be a JSON object")
        for client, redirects in value.items():
            if not re.fullmatch(r"[a-zA-Z0-9._-]{1,80}", client):
                raise ValueError("Invalid extension client ID")
            if not isinstance(redirects, list) or not redirects:
                raise ValueError("Each extension client needs exact callback URLs")
            for redirect in redirects:
                if not isinstance(redirect, str):
                    raise ValueError("Invalid extension callback")
                parsed = urlsplit(redirect)
                if (
                    parsed.scheme != "https"
                    or not re.fullmatch(r"[a-p]{32}\.chromiumapp\.org", parsed.netloc)
                    or not re.fullmatch(r"/[A-Za-z0-9/_-]*", parsed.path)
                    or parsed.query
                    or parsed.fragment
                    or parsed.geturl() != redirect
                ):
                    raise ValueError(
                        "Extension callbacks must be exact HTTPS chromiumapp.org URLs"
                    )
        return value

    # Network Settings
    # Optional proxy for outbound requests (RSS, audio download, realtime captions)
    # Format: http://user:pass@host:port, http://host:port, or socks5h://host:port
    PROXY_URL: str = ""
    # Outbound TLS verification for HTTP clients (set false only for trusted local dev proxies)
    OUTBOUND_SSL_VERIFY: bool = True
    # Unified app cache backend (currently memory, redis reserved for future)
    CACHE_BACKEND: str = "memory"
    CACHE_DEFAULT_TTL_SECONDS: int = 120
    CACHE_KEY_PREFIX: str = "v1"
    CACHE_REDIS_URL: str = ""
    # Context explanation cache housekeeping
    EXPLAIN_CACHE_AUTO_CLEANUP_ENABLED: bool = False
    EXPLAIN_CACHE_RETENTION_DAYS: int = 14
    EXPLAIN_CACHE_CLEANUP_INTERVAL_DAYS: int = 14
    # Persistent content index background scanning
    CONTENT_INDEX_STARTUP_PREWARM_ENABLED: bool = True
    CONTENT_INDEX_SCAN_INTERVAL_SECONDS: int = 60 * 60
    CONTENT_INDEX_STARTUP_DELAY_SECONDS: int = 3
    # One-shot EPUB candidates run in a disposable process. Keep the guard
    # high enough for the validated projection, but below host exhaustion.
    CONTENT_INDEX_EPUB_WORKER_MAX_RSS_BYTES: int = 768 * 1024 * 1024
    # Slow CPUs may take arbitrarily long; zero disables only the time limit.
    CONTENT_INDEX_EPUB_WORKER_TIMEOUT_SECONDS: int = Field(default=0, ge=0)
    # PDF manifest inspection shares the one-shot worker boundary so malformed
    # files cannot retain PDFium state or monopolize the API process.
    CONTENT_INDEX_PDF_WORKER_MAX_RSS_BYTES: int = 512 * 1024 * 1024
    CONTENT_INDEX_PDF_WORKER_TIMEOUT_SECONDS: int = 60
    # Additive read optimization. Missing or invalid sidecars always use the
    # canonical whole-artifact loader; deployments can set false for rollback.
    ENABLE_EPUB_INDEXED_GZIP_READS: bool = True
    # Podcast discovery. Credentials remain server-side only.
    # Every listed provider participates in podcast search. For example,
    # `apple,podcast_index` enables aggregate discovery across both sources.
    PODCAST_DISCOVERY_ENABLED_PROVIDERS: Annotated[list[str], NoDecode] = ["apple"]
    PODCAST_DISCOVERY_ALLOW_EXPLICIT: bool = False
    PODCAST_INDEX_API_KEY: str = ""
    PODCAST_INDEX_API_SECRET: str = ""
    PODCAST_INDEX_USER_AGENT: str = "LumoraLingo/1.0 (podcast-discovery)"
    # Private RSS endpoints are an explicit self-host opt-in because they widen SSRF exposure.
    PODCAST_ALLOW_PRIVATE_FEED_URLS: bool = False
    # Explicit operator trust in DNS destinations routed by the host (e.g. TUN).
    # Audio fetching only; this never changes literal-IP validation.
    PODCAST_TRUSTED_DNS_CIDRS: Annotated[list[IPv4Network | IPv6Network], NoDecode] = (
        Field(default_factory=list)
    )

    @field_validator("PODCAST_TRUSTED_DNS_CIDRS", mode="before")
    @classmethod
    def parse_podcast_trusted_dns_cidrs(cls, value):
        if isinstance(value, str):
            value = json.loads(value)
        if not isinstance(value, list):
            raise ValueError("PODCAST_TRUSTED_DNS_CIDRS must be a JSON array")
        networks = []
        for entry in value:
            if not isinstance(entry, str) or "/" not in entry:
                raise ValueError(
                    "PODCAST_TRUSTED_DNS_CIDRS entries must be CIDR strings"
                )
            # strict=True rejects host bits instead of silently widening a range.
            network = ip_network(entry.strip(), strict=True)
            if network not in networks:
                networks.append(network)
        return networks

    # Periodic backend refresh for subscribed podcast RSS feeds.
    PODCAST_AUTO_REFRESH_ENABLED: bool = True
    PODCAST_AUTO_REFRESH_INTERVAL_SECONDS: int = 12 * 60 * 60
    PODCAST_AUTO_REFRESH_STARTUP_DELAY_SECONDS: int = 300

    # Periodic reconciliation for user-subscribed RSS audiobooks.
    AUDIOBOOK_RSS_AUTO_REFRESH_ENABLED: bool = True
    AUDIOBOOK_RSS_AUTO_REFRESH_INTERVAL_SECONDS: int = 15 * 60
    AUDIOBOOK_RSS_AUTO_REFRESH_STARTUP_DELAY_SECONDS: int = 300
    AUDIOBOOK_RSS_FEED_REFRESH_SECONDS: int = Field(
        default=7 * 24 * 60 * 60, ge=3600, le=30 * 24 * 60 * 60
    )
    AUDIOBOOK_RSS_RELAY_ENABLED: bool = False
    AUDIOBOOK_RSS_AUDIO_MAX_BYTES: int = Field(
        default=2 * 1024 * 1024 * 1024,
        ge=1,
        le=4 * 1024 * 1024 * 1024,
    )

    @field_validator("PODCAST_DISCOVERY_ENABLED_PROVIDERS", mode="before")
    @classmethod
    def parse_podcast_discovery_enabled_providers(cls, v):
        return _parse_string_list(v)

    @field_validator("PODCAST_DISCOVERY_ENABLED_PROVIDERS")
    @classmethod
    def validate_podcast_discovery_enabled_providers(cls, v):
        allowed = {"apple", "podcast_index"}
        normalized = list(dict.fromkeys(str(item).strip().lower() for item in v))
        invalid = [item for item in normalized if item not in allowed]
        if invalid:
            raise ValueError(
                "PODCAST_DISCOVERY_ENABLED_PROVIDERS contains unsupported providers"
            )
        if not normalized:
            raise ValueError("PODCAST_DISCOVERY_ENABLED_PROVIDERS cannot be empty")
        return normalized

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
    DICTIONARY_ARTIFACTS_DIR: Path = Path("dictionary-artifacts")
    DICTIONARY_CACHE_MAX_SIZE: int = 500
    DICTIONARY_SOURCE_CONCURRENCY_LIMIT: int = 0
    DICTIONARY_SOURCE_CONCURRENCY_LIMITS: str = ""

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
    WORD_BOOK_MAX_ENTRIES_PER_BOOK: int = 30000
    WORD_BOOK_MAX_ENTRIES_PER_USER: int = 50000
    WORD_BOOK_MAX_UPLOAD_BYTES: int = 10 * 1024 * 1024
    WORD_BOOK_MAX_ENTRY_LENGTH: int = 200

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls,
        init_settings,
        env_settings,
        dotenv_settings,
        file_secret_settings,
    ):
        def realtime_asr_source():
            # Use the Settings sources' already-loaded snapshots, including an
            # explicit _env_file, without populating the process environment.
            name = "REALTIME_ASR"
            field = settings_cls.model_fields[name]
            raw = init_settings.init_kwargs.get(name)
            if name not in init_settings.init_kwargs:
                raw = env_settings.get_field_value(field, name)[0]
                if raw is None:
                    raw = dotenv_settings.get_field_value(field, name)[0]
            if raw is None:
                return {}
            config = parse_realtime_asr(raw)
            keys = {}
            for name in config.key_names():
                env_name = name if env_settings.case_sensitive else name.lower()
                value = env_settings.env_vars.get(env_name)
                if value is None:
                    value = dotenv_settings.env_vars.get(env_name)
                if value is not None:
                    keys[name] = SecretStr(value)
            return {"REALTIME_ASR": config.with_keys(keys)}

        return (
            realtime_asr_source,
            init_settings,
            env_settings,
            dotenv_settings,
            file_secret_settings,
        )

    @property
    def llm_provider(self) -> str:
        if self.LLM_PRIMARY_BASE_URL:
            return self.LLM_PRIMARY_PROVIDER
        return (self.LLM_PROVIDER or "deepseek").strip().lower()

    @property
    def llm_api_key(self) -> str:
        if self.LLM_PRIMARY_BASE_URL:
            return self.LLM_PRIMARY_API_KEY.get_secret_value().strip()
        if self.llm_provider == "minimax":
            return self.MINIMAX_API_KEY
        return self.DEEPSEEK_API_KEY

    @property
    def llm_base_url(self) -> str:
        if self.LLM_PRIMARY_BASE_URL:
            return self.LLM_PRIMARY_BASE_URL
        if self.llm_provider == "minimax":
            return self.MINIMAX_BASE_URL
        return self.DEEPSEEK_BASE_URL

    @property
    def llm_model_name(self) -> str:
        if self.LLM_PRIMARY_BASE_URL:
            return self.LLM_PRIMARY_MODEL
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
    def content_root(self) -> Path:
        raw = self.CONTENT_ROOT.strip()
        if raw:
            path = Path(raw).expanduser()
        else:
            path = self.home_dir / "content"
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
