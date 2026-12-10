"""Provider-neutral v2 wire contract. V1 remains a separate socket and parser."""

from typing import Annotated, Literal, get_args

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter

Id = Annotated[str, Field(min_length=1, max_length=256)]
Quote = Annotated[str, Field(min_length=1, max_length=768)]
Rate = Annotated[float, Field(ge=0.5, le=2.0)]
Seconds = Annotated[float, Field(ge=0, le=604800)]
Counter = Annotated[int, Field(ge=0, le=9_007_199_254_740_991)]
Day = Annotated[str, Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")]


class Wire(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False, hide_input_in_errors=True)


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
    name: Literal["lookup_word", "save_word"]
    source_id: Id
    word: Annotated[str, Field(min_length=1, max_length=96)]


Action = SetSpeed | Seek | RepeatSegment | OpenDestination | ReadContext | FindHighlight | StudyTime | DeviceContext | LessonCommand | WordCommand
Name = Literal["set_speed", "seek", "repeat_segment", "open_destination", "read_context", "find_highlight", "recorded_study_time", "device_context", "play", "pause", "next_sentence", "previous_sentence", "lookup_word", "save_word"]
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
    revision: Counter
    observed_ms: Counter
    scene: Id
    sentence: Quote | None
    selection: Quote | None
    player: Player | None
    source_id: Id | None
    timezone: Id
    actions: Annotated[list[Name], Field(max_length=TOOL_COUNT)]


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
    name: Literal["lookup_word"]
    source_id: Id
    word: Id
    dictionary: Id
    definition: Quote


class SavedWord(Wire):
    name: Literal["save_word"]
    source_id: Id
    word: Id
    sentence_index: Counter


class Success(Wire):
    status: Literal["succeeded"]
    data: AppliedSpeed | AppliedSeek | PlayedSegment | Opened | ContextWindow | SearchResult | RecordedTime | DeviceReading | PlaybackState | SentencePosition | WordDefinition | SavedWord


class Failure(Wire):
    status: Literal["failed", "denied", "unsupported", "stale", "cancelled", "timed_out", "outcome_unknown"]
    code: Literal["invalid_arguments", "not_admitted", "not_available", "target_changed", "cancelled", "deadline", "unconfirmed", "capacity", "scope_retired"]


class ToolResult(Envelope):
    type: Literal["tool.result"]
    call_id: Id
    result: Success | Failure


class Start(Envelope):
    type: Literal["session.start"]
    platform: Literal["web", "desktop", "mobile"]
    capabilities: Annotated[list[Capability], Field(max_length=TOOL_COUNT)]
    permission: Literal["allow_google_live_for_session"]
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
    permission: Literal["share_camera_with_google_for_session"]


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


class Ready(Envelope):
    type: Literal["session.ready"]
    reconcile: Annotated[list[Id], Field(max_length=8)]
    camera: CameraLimits | None = None


class Context(Envelope):
    type: Literal["context.update"]
    snapshot: Snapshot


class Input(Envelope):
    type: Literal["input.text"]
    text: Annotated[str, Field(min_length=1, max_length=2048)]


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


class State(Envelope):
    type: Literal["response.done", "response.interrupted", "speech.done", "session.lost"]


MESSAGE = TypeAdapter(ToolCall | ToolResult | Start | Ready | Context | Input | Control | Cancel | Output | State | CameraStart | CameraFrame | FrameReceipt | UserSpeech)
