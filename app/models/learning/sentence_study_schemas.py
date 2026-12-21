"""
Pydantic schemas for Sentence Study API (ASL - Adaptive Sentence Learning).

Extracted from sentence_study.py router for better separation of concerns.
"""

from datetime import datetime
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field, model_validator

from app.models.core.language_schemas import ExplanationLocale, LearningLanguage
from app.models.learning.reading_target_review_schemas import TargetUUID
from app.models.learning.teaching_schemas import AutomaticHintRequest, TeachingRequest


# ============================================================
# Study Progress Models
# ============================================================


class StudyProgressResponse(BaseModel):
    learning_language: LearningLanguage
    source_id: str
    studied_count: int
    clear_count: int
    unclear_count: int
    current_index: int  # Next sentence to study (0-indexed)


class LastSessionResponse(BaseModel):
    learning_language: LearningLanguage
    source_id: str
    source_type: str
    last_studied_at: str  # ISO format string


class UnclearSentenceInfo(BaseModel):
    """Info about an unclear sentence for highlighting."""

    sentence_index: int
    unclear_choice: Optional[str] = (
        None  # vocabulary (words), grammar (structure), meaning (context), both (everything)
    )
    max_simplify_stage: int = 0  # Highest stage reached (Reading 1-3; Study 1-4)


class StudyHighlightsResponse(BaseModel):
    """All words/phrases looked up during study of an article."""

    learning_language: LearningLanguage
    source_id: str
    word_clicks: List[str]  # All unique words clicked across all sentences
    phrase_clicks: List[str]  # All unique phrases clicked across all sentences
    unclear_sentences: List[UnclearSentenceInfo] = []  # Sentences marked unclear
    studied_count: int  # Number of sentences studied
    clear_count: int  # Number of sentences marked clear
    is_complete: bool  # True if all sentences have been studied


# ============================================================
# Record Learning Models
# ============================================================


class RecordRequest(TeachingRequest):
    source_type: str
    source_id: str
    sentence_index: int
    sentence_text: Optional[str] = None  # Store for review display
    initial_response: str  # clear, unclear
    unclear_choice: Optional[str] = (
        None  # vocabulary (words), grammar (structure), meaning (context), both (everything)
    )
    simplified_response: Optional[str] = None  # got_it, still_unclear
    word_clicks: List[str] = []
    phrase_clicks: List[str] = []  # Collocation/phrase clicks
    dwell_time_ms: int = 0
    word_count: int = 0  # Number of words in the sentence
    max_simplify_stage: Optional[int] = None  # Sentence Study assistance stage (1-4)
    user_id: str = "default_user"  # Added field

    # Detailed interaction log (e.g. sequence of "lookup_word", "req_simple_english")
    # Format: [{"action": "lookup", "target": "foo", "timestamp": 123}, ...]
    interaction_events: List[Dict] = []


class SentenceReviewEvidenceRequest(TeachingRequest):
    """A qualifying Sentence Study event that enrolls Review immediately."""

    source_id: str = Field(min_length=1)
    sentence_index: int = Field(ge=0)
    sentence_text: str = Field(min_length=1)
    reason: Literal["lookup", "sentence_unclear"]
    highlighted_items: List[str] = Field(default_factory=list)
    difficulty_type: str = "vocabulary"


class SentenceReviewEvidenceResponse(BaseModel):
    learning_language: LearningLanguage
    id: TargetUUID
    due_at: datetime


# ============================================================
# Simplification Models
# ============================================================


class SimplifyRequest(TeachingRequest):
    sentence: str
    simplify_type: str  # vocabulary (words), grammar (structure), meaning (context), both (everything)
    cache_only: bool = False
    workflow: Literal["sentence_study", "reading", "review"]
    stage: int = Field(default=1, ge=1, le=4)
    explanation_locale: ExplanationLocale
    # Optional context for deeper explanation stages.
    prev_sentence: Optional[str] = None
    next_sentence: Optional[str] = None

    @model_validator(mode="after")
    def validate_workflow_stage(self):
        if self.workflow == "reading" and self.stage > 3:
            raise ValueError("reading sentence assistance supports stages 1-3")
        if self.workflow == "review":
            if not self.sentence.strip() or any(
                len(text or "") > 1200
                for text in (self.sentence, self.prev_sentence, self.next_sentence)
            ):
                raise ValueError(
                    "review assistance requires a sentence and bounded context"
                )
        return self


class SimplifyResponse(BaseModel):
    original: str
    simplified: str
    simplify_type: str
    stage: int
    has_next_stage: bool  # Workflow-specific stage availability


# ============================================================
# Word Explanation Models
# ============================================================


class ExplainWordRequest(TeachingRequest):
    """Request to explain a word or phrase in its sentence context via streaming LLM."""

    word: Optional[str] = None  # Deprecated, use 'text' instead
    text: Optional[str] = None  # The word or phrase to explain
    sentence: str
    prev_sentence: Optional[str] = None
    next_sentence: Optional[str] = None
    lookup_origin: Optional[Dict[str, str]] = None
    style: Literal["default", "simple", "deep"] = "default"
    explanation_locale: ExplanationLocale


# ============================================================
# Collocation Detection Models
# ============================================================


class DetectCollocationsRequest(AutomaticHintRequest):
    """Request to detect collocations/phrases in a sentence."""

    sentence: str
    cache_only: bool = False


class CollocationItem(BaseModel):
    """A detected collocation/phrase."""

    reasoning: str  # Brief English rationale for difficulty assignment
    text: str  # The collocation text, e.g. "sit down"
    key_word: Optional[str] = (
        None  # The key word of the phrase for dictionary lookup, e.g. "sit"
    )
    start_word_idx: int  # Start word index (0-based)
    end_word_idx: int  # End word index (inclusive)
    difficulty: int = 2  # 1=basic, 2=core, 3=advanced
    confidence: Optional[float] = None  # Model confidence, 0.0-1.0


class DetectCollocationsResponse(BaseModel):
    """Response with detected collocations."""

    collocations: List[CollocationItem]


class PrefetchCollocationsRequest(AutomaticHintRequest):
    """Request to prefetch collocations for upcoming sentences."""

    sentences: List[str]  # Up to 5 sentences to prefetch


class DetectCollocationsBatchRequest(AutomaticHintRequest):
    """Request to detect collocations for multiple sentences at once."""

    sentences: List[str]  # Up to 10 sentences
    cache_only: bool = False
    # Capability flag: legacy clients expect any sentence failure to return 503.
    allow_partial_results: bool = False


class CollocationBatchFailure(BaseModel):
    """Failure for one sentence in a batch response."""

    code: str
    retryable: bool = True
    retry_after_seconds: int = Field(default=5, ge=0)


class DetectCollocationsBatchResponse(BaseModel):
    """Partial-success response with collocations and per-sentence failures."""

    results: Dict[str, List[CollocationItem]]  # sentence -> collocations
    failures: Dict[str, CollocationBatchFailure] = Field(default_factory=dict)


# ============================================================
# User Profile Models
# ============================================================


class ProfileResponse(BaseModel):
    """User comprehension profile stats."""

    learning_language: LearningLanguage

    user_id: str
    # Study Stats
    total_sentences_studied: int
    clear_count: int
    unclear_count: int
    clear_rate: float  # 0-1
    # Gap Breakdown
    vocab_gap_count: int
    grammar_gap_count: int
    meaning_gap_count: int
    collocation_gap_count: int
    # Learning Insights (translated patterns)
    insights: List[str]
    # Next action recommendation
    recommendation: Optional[str] = None
