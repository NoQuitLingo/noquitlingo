"""Provider-neutral v2 wire contract. V1 remains a separate socket and parser."""

from typing import Annotated, Literal, get_args

from pydantic import Field, TypeAdapter

from app.assistant_config import AssistantModelId, ProviderId
from app.models.core.language_schemas import LearningLanguage

from .learning import ActivePage, LearningAction, LearningResult
from .wire import Counter, Day, Id, Quote, Rate, Seconds, Wire


class Envelope(Wire):
    protocol_version: Literal[2]
    session_id: Id
    generation: Counter
    event_id: Id


class Passage(Wire):
    kind: Literal["passage"]
    source_id: Id
    revision: Id
    sentence_index: Counter
    quote: Quote


class Statistics(Wire):
    kind: Literal["statistics"]
    start_date: Day
    end_date: Day
    timezone: Id


class Segment(Wire):
    source_id: Id
    revision: Id
    index: Counter
    start_sec: Seconds
    end_sec: Seconds
    text: Quote


class SetSpeed(Wire):
    name: Literal["set_speed"]
    source_id: Id
    speed: Rate


class Seek(Wire):
    name: Literal["seek"]
    source_id: Id
    position_sec: Seconds


class RepeatSegment(Wire):
    name: Literal["repeat_segment"]
    segment: Segment


class OpenDestination(Wire):
    name: Literal["open_destination"]
    target: Passage | Statistics


class ReadContext(Wire):
    name: Literal["read_context"]


class FindHighlight(Wire):
    learning_language: LearningLanguage
    name: Literal["find_highlight"]
    query: Annotated[str, Field(max_length=96)]


class StudyTime(Wire):
    name: Literal["recorded_study_time"]
    start_date: Day
    end_date: Day
    timezone: Id


class DeviceContext(Wire):
    name: Literal["device_context"]


class LessonCommand(Wire):
    name: Literal["play", "pause", "next_sentence", "previous_sentence"]
    source_id: Id


class WordCommand(Wire):
    learning_language: LearningLanguage
    name: Literal["lookup_word", "save_word"]
    source_id: Id
    word: Annotated[str, Field(min_length=1, max_length=96)]


Action = (
    SetSpeed
    | Seek
    | RepeatSegment
    | OpenDestination
    | ReadContext
    | FindHighlight
    | StudyTime
    | DeviceContext
    | LessonCommand
    | WordCommand
    | LearningAction
)
Name = Literal[
    "set_speed",
    "seek",
    "repeat_segment",
    "open_destination",
    "read_context",
    "find_highlight",
    "recorded_study_time",
    "device_context",
    "play",
    "pause",
    "next_sentence",
    "previous_sentence",
    "lookup_word",
    "save_word",
    "list_highlights",
    "read_chapter",
    "word_activity",
    "due_review_words",
    "podcast_history",
    "podcast_transcript",
]
ServerAction = FindHighlight | StudyTime | LearningAction
TOOL_COUNT = len(get_args(Name))
ACTION = TypeAdapter(Action)


class Capability(Wire):
    name: Name
    version: Literal[1]


class Player(Wire):
    source_id: Id
    playing: bool
    position_sec: Seconds
    speed: Rate
    segment: Segment | None


class Snapshot(Wire):
    learning_language: LearningLanguage | None = None
    revision: Counter
    observed_ms: Counter
    scene: Id
    sentence: Quote | None
    selection: Quote | None
    player: Player | None
    source_id: Id | None
    timezone: Id
    actions: Annotated[list[Name], Field(max_length=TOOL_COUNT)]
    page: ActivePage | None = None


class ToolCall(Envelope):
    type: Literal["tool.call"]
    call_id: Id
    turn_id: Id
    tool_version: Literal[1]
    deadline_ms: Counter
    action: Action


class AppliedSpeed(Wire):
    name: Literal["set_speed"]
    source_id: Id
    applied_speed: Rate


class AppliedSeek(Wire):
    name: Literal["seek"]
    source_id: Id
    position_sec: Seconds


class PlayedSegment(Wire):
    name: Literal["repeat_segment"]
    segment: Segment
    applied_speed: Rate
    stopped_at_sec: Seconds


class Opened(Wire):
    name: Literal["open_destination"]
    target: Passage | Statistics


class ContextWindow(Wire):
    name: Literal["read_context"]
    snapshot: Snapshot
    segments: Annotated[list[Segment], Field(max_length=5)]


class Evidence(Wire):
    term: Quote
    target: Passage
    provenance: Literal["saved_review"]


class SearchResult(Wire):
    learning_language: LearningLanguage
    name: Literal["find_highlight"]
    coverage: Literal["complete", "partial"]
    entries: Annotated[list[Evidence], Field(max_length=8)]


class RecordedTime(Wire):
    name: Literal["recorded_study_time"]
    target: Statistics
    recorded_seconds: Counter
    coverage: Literal["recorded_activity_only"]


class DeviceReading(Wire):
    name: Literal["device_context"]
    platform: Literal["web", "desktop", "ios", "android"]
    local_time: Id
    timezone: Id
    language: Id


class PlaybackState(Wire):
    name: Literal["play", "pause"]
    source_id: Id
    playing: bool
    position_sec: Seconds


class SentencePosition(Wire):
    name: Literal["next_sentence", "previous_sentence"]
    target: Passage


class WordDefinition(Wire):
    learning_language: LearningLanguage
    name: Literal["lookup_word"]
    source_id: Id
    word: Id
    dictionary: Id
    definition: Quote


class SavedWord(Wire):
    learning_language: LearningLanguage
    name: Literal["save_word"]
    source_id: Id
    word: Id
    sentence_index: Counter


class Success(Wire):
    status: Literal["succeeded"]
    data: (
        AppliedSpeed
        | AppliedSeek
        | PlayedSegment
        | Opened
        | ContextWindow
        | SearchResult
        | RecordedTime
        | DeviceReading
        | PlaybackState
        | SentencePosition
        | WordDefinition
        | SavedWord
        | LearningResult
    )


class Failure(Wire):
    status: Literal[
        "failed",
        "denied",
        "unsupported",
        "stale",
        "cancelled",
        "timed_out",
        "outcome_unknown",
    ]
    code: Literal[
        "invalid_arguments",
        "not_admitted",
        "not_available",
        "target_changed",
        "cancelled",
        "deadline",
        "unconfirmed",
        "capacity",
        "scope_retired",
    ]


class ToolResult(Envelope):
    type: Literal["tool.result"]
    call_id: Id
    result: Success | Failure


class LiveAssistantModel(Wire):
    id: AssistantModelId
    provider: ProviderId
    name: str
    # Older servers omit this capability; their models all support typed input.
    supports_text: bool = Field(default_factory=lambda: True)


class LiveAssistantCapability(Wire):
    state: Literal["available", "locked"]
    surface: Literal["api", "fixture"]
    models: list[LiveAssistantModel]


class Start(Envelope):
    type: Literal["session.start"]
    model_id: AssistantModelId
    provider: ProviderId
    platform: Literal["web", "desktop", "mobile"]
    capabilities: Annotated[list[Capability], Field(max_length=TOOL_COUNT)]
    available: Annotated[list[Name], Field(max_length=TOOL_COUNT)] | None = None
    permission: Literal[
        "allow_google_live_for_session",
        "allow_openai_realtime_for_session",
        "allow_openai_live_for_session",
    ]
    resume: bool
    camera_version: Literal[1, 2] | None = None


class CameraLimits(Wire):
    max_edge: Literal[640]
    max_bytes: Literal[98304]
    min_interval_ms: Literal[1000, 2000]


CAMERA_LIMITS = CameraLimits(max_edge=640, max_bytes=98304, min_interval_ms=2000)
SPEECH_CAMERA_LIMITS = CameraLimits(max_edge=640, max_bytes=98304, min_interval_ms=1000)
MAX_CAMERA_BASE64 = 4 * ((CAMERA_LIMITS.max_bytes + 2) // 3)


class CameraStart(Envelope):
    type: Literal["camera.start"]
    permission: Literal[
        "share_camera_with_google_for_session",
        "share_camera_with_openai_realtime_for_session",
        "share_camera_with_openai_live_for_session",
    ]


class CameraFrame(Envelope):
    type: Literal["input.image"]
    mime_type: Literal["image/jpeg"]
    data: Annotated[str, Field(min_length=4, max_length=MAX_CAMERA_BASE64, repr=False)]


class FrameReceipt(Envelope):
    type: Literal["camera.receipt"]
    frame_id: Id
    status: Literal["accepted", "rate_limited"]


class UserSpeech(Envelope):
    """Server observation of microphone activity; never a grant or an instruction to open a sensor."""

    type: Literal["user.speech"]
    active: bool
    audio_offset_ms: Counter | None = None
    utterance_id: Id | None = None


class SessionProfile(Wire):
    """Server-selected behavior, not client authorization or model configuration."""

    conversation_mode: Literal["turn_based", "full_duplex"]
    tool_mode: Literal["native", "delegated"]
    playback_mode: Literal["stream", "tracked_items", "continuous"]
    supports_camera: bool
    supports_recovery: bool
    supports_text: bool = True
    camera_mode: Literal["speech", "continuous"] = "speech"


class Ready(Envelope):
    type: Literal["session.ready"]
    profile: SessionProfile
    reconcile: Annotated[list[Id], Field(max_length=8)]
    camera: CameraLimits | None = None


class Context(Envelope):
    type: Literal["context.update"]
    snapshot: Snapshot


class Input(Envelope):
    type: Literal["input.text"]
    text: Annotated[str, Field(min_length=1, max_length=2048)]


class InputRoute(Envelope):
    """Observed speaker route for microphone input, not a request to switch devices."""

    type: Literal["input.route"]
    speakerphone: bool


class PlaybackItem(Envelope):
    type: Literal["playback.item"]
    playback_id: Id


class PlaybackReport(Envelope):
    type: Literal["playback.report"]
    playback_id: Id
    played_ms: Counter
    interrupted: bool


class Control(Envelope):
    type: Literal["response.interrupt", "session.stop", "input.end", "camera.stop"]


class Cancel(Envelope):
    type: Literal["tool.cancel"]
    call_id: Id
    reason: Literal["interrupted", "provider_cancelled", "deadline", "scope_retired"]


class Output(Envelope):
    type: Literal["transcript.delta"]
    role: Literal["user", "assistant"]
    text: Annotated[str, Field(min_length=1, max_length=4096)]
    utterance_id: Id | None = None


class State(Envelope):
    type: Literal[
        "response.done",
        "response.interrupted",
        "speech.done",
        "session.lost",
        "session.recovering",
        "session.recovered",
    ]


MESSAGE = TypeAdapter(
    ToolCall
    | ToolResult
    | Start
    | Ready
    | Context
    | Input
    | InputRoute
    | Control
    | Cancel
    | Output
    | State
    | CameraStart
    | CameraFrame
    | FrameReceipt
    | UserSpeech
    | PlaybackItem
    | PlaybackReport
)
