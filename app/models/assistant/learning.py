"""Bounded learning reads shared by the Lab, session and generated client contract."""

from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from app.models.core.language_schemas import LearningLanguage
from .wire import Counter, Id, Quote, Seconds, Wire

Cursor = Annotated[str, StringConstraints(min_length=1, max_length=512)]
PageSize = Annotated[int, Field(ge=1, le=20)]
WordActivityOrder = Literal["recent", "most_clicked"]
LongText = Annotated[str, StringConstraints(min_length=1, max_length=3000)]


class ListHighlights(Wire):
    learning_language: LearningLanguage
    name: Literal["list_highlights"]
    query: Annotated[str, StringConstraints(max_length=96)] = ""
    source_id: Id | None = None
    cursor: Cursor | None = None
    limit: PageSize = 8


class ReadChapter(Wire):
    name: Literal["read_chapter"]
    source_id: Id
    revision: Id | None = None
    around_sentence: Counter | None = None
    expected_sentence: Quote | None = None
    view: Literal["sentences", "full_text"] = "sentences"
    cursor: Cursor | None = None
    limit: PageSize = 8


class WordActivity(Wire):
    learning_language: LearningLanguage
    name: Literal["word_activity"]
    order: WordActivityOrder = "recent"
    source_id: Id | None = None
    cursor: Cursor | None = None
    limit: PageSize = 10


class DueReviewWords(Wire):
    learning_language: LearningLanguage
    name: Literal["due_review_words"]
    source_id: Id | None = None
    cursor: Cursor | None = None
    limit: PageSize = 10


class PodcastHistory(Wire):
    name: Literal["podcast_history"]
    cursor: Cursor | None = None
    limit: PageSize = 10


class PodcastTranscript(Wire):
    name: Literal["podcast_transcript"]
    episode_id: Annotated[int, Field(ge=1, le=2_147_483_647)]
    revision: Id | None = None
    position_sec: Seconds | None = None
    cursor: Cursor | None = None
    limit: PageSize = 8


LearningAction = (
    ListHighlights
    | ReadChapter
    | WordActivity
    | DueReviewWords
    | PodcastHistory
    | PodcastTranscript
)


class ChapterLocation(Wire):
    source_id: Id
    revision: Id | None = None
    book_id: Id | None = None
    book_title: Quote | None = None
    chapter_index: Counter | None = None
    chapter_title: Quote


class Highlight(Wire):
    id: Id
    kind: Literal["word", "phrase", "sentence", "note_quote", "pdf_highlight"]
    text: Quote
    location: ChapterLocation
    marked_at: Id
    sentence_index: Counter | None = None
    sentence: Quote | None = None
    start_offset: Counter | None = None
    end_offset: Counter | None = None
    page_index: Counter | None = None


class Highlights(Wire):
    learning_language: LearningLanguage
    name: Literal["list_highlights"]
    entries: Annotated[list[Highlight], Field(max_length=20)]
    next_cursor: Cursor | None


class ChapterFragment(Wire):
    sentence_index: Counter | None = None
    block_id: Id | None = None
    anchor_id: Id | None = None
    offset: Counter
    text: LongText
    complete: bool


class ChapterRead(Wire):
    name: Literal["read_chapter"]
    location: ChapterLocation
    sentence_count: Counter
    view: Literal["sentences", "full_text"]
    around_sentence: Counter | None = None
    entries: Annotated[list[ChapterFragment], Field(max_length=20)]
    next_cursor: Cursor | None


class VocabularyLookup(Wire):
    learning_language: LearningLanguage
    item_type: Literal["word", "phrase"]
    word: Quote
    last_looked_up_at: Id
    lookup_count: Counter
    source_id: Id | None = None
    source_type: Id | None = None
    source_title: Quote | None = None
    chapter_title: Quote | None = None
    context_sentence: Quote | None = None


class WordsObserved(Wire):
    learning_language: LearningLanguage
    name: Literal["word_activity"]
    order: WordActivityOrder
    entries: Annotated[list[VocabularyLookup], Field(max_length=20)]
    next_cursor: Cursor | None
    coverage: Literal["vocabulary_lookup_logs"] = "vocabulary_lookup_logs"


class DueWord(Wire):
    target_id: Id
    word: Id
    due_at: Id
    location: ChapterLocation
    sentence_index: Counter
    sentence: Quote


class DueWords(Wire):
    learning_language: LearningLanguage
    name: Literal["due_review_words"]
    entries: Annotated[list[DueWord], Field(max_length=20)]
    next_cursor: Cursor | None


class ListeningHistoryEntry(Wire):
    episode_id: Counter
    episode_title: Quote
    feed_id: Counter
    feed_title: Quote
    last_listened_at: Id
    position_sec: Seconds
    is_finished: bool
    has_transcript: bool


class ListeningHistory(Wire):
    name: Literal["podcast_history"]
    entries: Annotated[list[ListeningHistoryEntry], Field(max_length=20)]
    next_cursor: Cursor | None


class TranscriptFragment(Wire):
    index: Counter
    start_sec: Seconds
    end_sec: Seconds
    offset: Counter
    text: LongText


class TranscriptRead(Wire):
    name: Literal["podcast_transcript"]
    episode_id: Counter
    episode_title: Quote
    feed_title: Quote | None = None
    revision: Id | None = None
    available: bool
    position_sec: Seconds | None = None
    entries: Annotated[list[TranscriptFragment], Field(max_length=20)]
    next_cursor: Cursor | None


LearningResult = (
    Highlights
    | ChapterRead
    | WordsObserved
    | DueWords
    | ListeningHistory
    | TranscriptRead
)


class ActivityCompanion(Wire):
    domain: Id
    activity: Id
    title: Quote | None = None
    resource_id: Id | None = None
    position_sec: Seconds | None = None
    playing: bool | None = None


class ActivityEvent(Wire):
    kind: Id
    resource_id: Id | None = None
    term: Id | None = None
    occurred_at: Id


class VisibleSentence(Wire):
    index: Counter
    text: Quote


class ActivePage(Wire):
    route: Id
    domain: Id
    activity: Id
    title: Quote | None = None
    resource_id: Id | None = None
    source_title: Quote | None = None
    source_revision: Id | None = None
    sentence_index: Counter | None = None
    visible_sentences: Annotated[list[VisibleSentence], Field(max_length=5)] = Field(
        default_factory=list
    )
    page_index: Counter | None = None
    item_index: Counter | None = None
    position_sec: Seconds | None = None
    playing: bool | None = None
    transcript_visible: bool | None = None
    looping: bool | None = None
    study_basket_count: Counter | None = None
    companions: Annotated[list[ActivityCompanion], Field(max_length=3)] = Field(
        default_factory=list
    )
    recent: Annotated[list[ActivityEvent], Field(max_length=4)] = Field(
        default_factory=list
    )
