"""
Sentence Study Service Layer

Business logic extracted from sentence_study.py router.
Contains LLM streaming, caching, and diagnosis utilities.
"""

import hashlib
import json
import logging
import re
from typing import Dict, List, Optional, Any
from cachetools import TTLCache
from datetime import timedelta

from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, delete

from app.core.datetime_utils import utc_now
from app.models.orm import (
    ArticleOverviewCache,
    ContextExplanationCache,
    SentenceCollocationCache,
)

from app.services.core.llm import llm_service
from app.services.learning.sentence_study_prompts import (
    SUPPORTED_EXPLAIN_STYLES,
    DEPRECATED_EXPLAIN_STYLES,
    EXPLAIN_PROMPT_VERSION,
    SIMPLIFY_PROMPTS,
    EXPLAIN_PROMPTS,
    COLLOCATION_PROMPT,
    COLLOCATION_RETRY_PROMPT,
    OVERVIEW_PROMPT,
    IMAGE_DETECTION_PROMPT,
)
from app.services.learning import sentence_study_diagnosis as diagnosis_ops

logger = logging.getLogger(__name__)

WORD_TOKEN_REGEX = re.compile(r"[^\W_]+(?:['’-][^\W_]+)*", flags=re.UNICODE)
LATIN_LETTER_REGEX = re.compile(r"[A-Za-z]")
CJK_TOKEN_REGEX = re.compile(
    r"[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\U00020000-\U0002CEAF]"
)
LOW_VALUE_PHRASE_STARTERS = {
    "a",
    "an",
    "the",
    "this",
    "that",
    "these",
    "those",
    "all",
    "some",
    "many",
    "much",
    "several",
}
PHRASE_STRUCTURE_MARKERS = {
    "about",
    "after",
    "at",
    "by",
    "for",
    "from",
    "in",
    "into",
    "of",
    "on",
    "out",
    "over",
    "through",
    "to",
    "up",
    "with",
    "without",
}
DANGLING_TO_MODIFIERS = {
    "actually",
    "also",
    "always",
    "completely",
    "even",
    "ever",
    "fully",
    "just",
    "never",
    "not",
    "only",
    "really",
    "simply",
    "still",
}

IMAGE_SUITABILITY_JSON_TOOL: Dict[str, Any] = {
    "name": "return_image_suitability",
    "description": "Return whether a word is suitable for educational image generation.",
    "parameters": {
        "type": "object",
        "properties": {
            "reasoning": {"type": "string"},
            "suitable": {"type": "boolean"},
            "image_prompt": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        },
        "required": ["reasoning", "suitable", "image_prompt"],
        "additionalProperties": False,
    },
}

COLLOCATION_JSON_TOOL: Dict[str, Any] = {
    "name": "return_sentence_collocations",
    "description": "Return reusable English multi-word expressions with display priority for learners.",
    "parameters": {
        "type": "object",
        "properties": {
            "collocations": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "text": {"type": "string"},
                        "key_word": {"type": "string"},
                        "start_word_idx": {"type": "integer"},
                        "end_word_idx": {"type": "integer"},
                        "difficulty": {"type": "integer"},
                    },
                    "required": [
                        "text",
                        "key_word",
                        "start_word_idx",
                        "end_word_idx",
                        "difficulty",
                    ],
                    "additionalProperties": False,
                },
            }
        },
        "required": ["collocations"],
        "additionalProperties": False,
    },
}


# =============================================================================
# In-Memory Caches
# =============================================================================

# Cache for simplified sentence results (key: hash(sentence|type|stage), value: text)
_simplify_cache = TTLCache(maxsize=300, ttl=86400)  # 300 entries, 24h TTL

# Cache for word/phrase explanations (key: hash(word+sentence+style), value: explanation text)
_explain_cache = TTLCache(maxsize=500, ttl=86400)  # 500 entries, 24h TTL

# Cache for article overviews (key: title hash, value: overview dict)
_overview_cache = TTLCache(
    maxsize=100, ttl=3600
)  # 100 entries, 1h TTL (lower: summary is time-sensitive)

# Cache for collocation detection (key: sentence hash, value: collocations list)
_collocation_cache = TTLCache(maxsize=300, ttl=86400)  # 300 entries, 24h TTL

# =============================================================================
# Service Class
# =============================================================================


def sweep_in_memory_caches() -> dict[str, int]:
    """Expire stale entries from all in-memory LLM caches. Returns counts."""
    counts = {
        "simplify": len(_simplify_cache.expire()),
        "explain": len(_explain_cache.expire()),
        "overview": len(_overview_cache.expire()),
        "collocation": len(_collocation_cache.expire()),
    }
    return counts


class SentenceStudyService:
    """
    Business logic for Sentence Study feature.
    Handles LLM streaming, caching, and gap diagnosis.
    """

    def __init__(self):
        self.llm = llm_service

    # -------------------------------------------------------------------------
    # Cache Management
    # -------------------------------------------------------------------------

    def get_simplify_cache_key(
        self, sentence: str, simplify_type: str, stage: int
    ) -> str:
        return hashlib.md5(f"{sentence}|{simplify_type}|{stage}".encode()).hexdigest()

    def get_explain_cache_key(
        self,
        text: str,
        sentence: str,
        style: str,
        model_signature: str,
        prompt_version: int,
        prev_sentence: Optional[str] = None,
        next_sentence: Optional[str] = None,
        lookup_origin: Optional[Dict[str, str]] = None,
    ) -> str:
        # Include every contextual field that can affect the explanation prompt.
        payload = {
            "text": text,
            "sentence": sentence,
            "prev_sentence": prev_sentence or "",
            "next_sentence": next_sentence or "",
            "style": style,
            "model_signature": model_signature,
            "prompt_version": prompt_version,
            "lookup_origin": self._normalize_lookup_origin(lookup_origin) or {},
        }
        encoded = json.dumps(
            payload,
            sort_keys=True,
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode()
        return hashlib.md5(encoded).hexdigest()

    def get_overview_cache_key(self, title: str) -> str:
        return hashlib.md5(title.encode()).hexdigest()

    def get_collocation_cache_key(self, sentence: str) -> str:
        return hashlib.md5(f"collocation|{sentence}".encode()).hexdigest()

    def get_image_suitability_cache_key(self, word: str, sentence: str) -> str:
        return hashlib.md5(f"{word}|{sentence}|image_check".encode()).hexdigest()

    def _normalize_word_token(self, token: str) -> str:
        token = str(token or "").replace("’", "'").strip().lower()
        if not token:
            return ""
        matches = WORD_TOKEN_REGEX.findall(token)
        if not matches:
            return ""
        return matches[0]

    def _tokenize_sentence_words(self, sentence: str) -> List[str]:
        if not sentence:
            return []
        return WORD_TOKEN_REGEX.findall(sentence)

    def _contains_cjk_token(self, text: str) -> bool:
        return bool(CJK_TOKEN_REGEX.search(str(text or "")))

    def _is_english_candidate_word(self, token: str) -> bool:
        text = str(token or "")
        return bool(LATIN_LETTER_REGEX.search(text)) and not self._contains_cjk_token(
            text
        )

    def _select_collocation_key_word(
        self, span_words: List[str], requested_key_word: str
    ) -> str:
        phrase_words = [
            w.strip(".,!?;:\"'()[]{}").lower() for w in span_words
        ]
        phrase_words = [w for w in phrase_words if w]
        if not phrase_words:
            return ""

        key_word = requested_key_word.strip().lower()
        weak_to_infinitive_heads = {
            "ability",
            "attempt",
            "capacity",
            "chance",
            "choice",
            "decision",
            "effort",
            "failure",
            "freedom",
            "need",
            "opportunity",
            "plan",
            "power",
            "promise",
            "refusal",
            "right",
            "tendency",
        }
        if phrase_words[0] in weak_to_infinitive_heads:
            for idx, word in enumerate(phrase_words[:-1]):
                if word != "to":
                    continue
                next_word = phrase_words[idx + 1]
                if self._is_english_candidate_word(next_word) and (
                    not key_word or key_word == phrase_words[0]
                ):
                    return next_word

        return key_word or phrase_words[0]

    def _get_english_word_entries(self, words: List[str]) -> List[tuple[int, str]]:
        return [
            (idx, word)
            for idx, word in enumerate(words)
            if self._is_english_candidate_word(word)
        ]

    def _find_phrase_span(
        self,
        words: List[str],
        phrase_tokens: List[str],
        preferred_start: Optional[int] = None,
    ) -> Optional[tuple[int, int]]:
        if not words or not phrase_tokens or len(phrase_tokens) > len(words):
            return None

        normalized_words = [self._normalize_word_token(w) for w in words]
        normalized_phrase = [self._normalize_word_token(t) for t in phrase_tokens]
        normalized_phrase = [t for t in normalized_phrase if t]
        if not normalized_phrase:
            return None

        candidates: List[int] = []
        window = len(normalized_phrase)
        for idx in range(len(normalized_words) - window + 1):
            if normalized_words[idx : idx + window] == normalized_phrase:
                candidates.append(idx)

        if not candidates:
            return None

        if preferred_start is None:
            best_start = candidates[0]
        else:
            best_start = min(candidates, key=lambda idx: abs(idx - preferred_start))
        return best_start, best_start + window - 1

    def _estimate_difficulty_from_phrase(self, phrase_text: str) -> int:
        phrase = (phrase_text or "").strip().lower()
        tokens = [t for t in phrase.replace("-", " ").split() if t]
        if not tokens:
            return 2

        advanced_phrases = {
            "at the expense of",
            "on the verge of",
            "in light of",
            "fall short of",
            "be tantamount to",
            "be subject to",
            "in the wake of",
        }
        core_phrases = {
            "look forward to",
            "take advantage of",
            "pay attention to",
            "in terms of",
            "as a result",
            "be likely to",
        }
        basic_particles = {
            "up",
            "down",
            "in",
            "out",
            "on",
            "off",
            "back",
            "over",
            "away",
            "around",
        }
        basic_verbs = {
            "sit",
            "stand",
            "get",
            "go",
            "come",
            "look",
            "turn",
            "wake",
            "pick",
            "move",
        }

        if phrase in advanced_phrases:
            return 3
        if phrase in core_phrases:
            return 2

        if (
            len(tokens) == 2
            and tokens[1] in basic_particles
            and tokens[0] in basic_verbs
        ):
            return 1

        if len(tokens) >= 4:
            return 3
        if len(tokens) == 3:
            return 2
        return 2

    def _resolve_explain_style(self, style: str) -> str:
        normalized = (style or "default").strip()
        if not normalized:
            return "default"

        if normalized in DEPRECATED_EXPLAIN_STYLES:
            logger.warning(
                "[explain_style] style='%s' is deprecated and kept for backward compatibility",
                normalized,
            )
            return normalized

        if normalized in SUPPORTED_EXPLAIN_STYLES:
            return normalized

        logger.info(
            "[explain_style] unknown style='%s', fallback to 'default'",
            normalized,
        )
        return "default"

    def _get_model_signature(self) -> str:
        model_name = getattr(self.llm, "model_name", None)
        normalized = str(model_name or "unknown").strip()
        return normalized or "unknown"

    async def _load_explain_cache_from_db(
        self,
        db: AsyncSession,
        cache_key: str,
    ) -> Optional[str]:
        result = await db.execute(
            select(ContextExplanationCache).where(
                ContextExplanationCache.cache_key == cache_key
            )
        )
        cached = result.scalar_one_or_none()
        if not cached:
            return None
        return cached.explanation

    async def _persist_explain_cache_to_db(
        self,
        db: AsyncSession,
        cache_key: str,
        text: str,
        sentence: str,
        style: str,
        model_signature: str,
        prompt_version: int,
        explanation: str,
    ) -> None:
        try:
            db.add(
                ContextExplanationCache(
                    cache_key=cache_key,
                    text=text,
                    sentence_preview=sentence[:200],
                    style=style,
                    model_signature=model_signature,
                    prompt_version=prompt_version,
                    explanation=explanation,
                )
            )
            await db.commit()
        except Exception:
            await db.rollback()

    async def cleanup_stale_explain_cache(
        self,
        db: AsyncSession,
        retention_days: int,
    ) -> int:
        """Delete stale context explanation cache rows older than retention days."""
        days = max(int(retention_days), 1)
        cutoff = utc_now() - timedelta(days=days)
        try:
            count_result = await db.execute(
                select(func.count(ContextExplanationCache.id)).where(
                    ContextExplanationCache.created_at < cutoff
                )
            )
            to_delete = int(count_result.scalar() or 0)
            await db.execute(
                delete(ContextExplanationCache).where(
                    ContextExplanationCache.created_at < cutoff
                )
            )
            await db.commit()
            return to_delete
        except Exception:
            await db.rollback()
            raise

    async def get_explain_cache_stats(self, db: AsyncSession) -> Dict[str, int]:
        """Return cache entry count and rough payload size for startup diagnostics."""
        result = await db.execute(
            select(
                func.count(ContextExplanationCache.id),
                func.coalesce(
                    func.sum(func.length(ContextExplanationCache.explanation)), 0
                ),
            )
        )
        row = result.first()
        entries = int(row[0] or 0) if row else 0
        approx_bytes = int(row[1] or 0) if row else 0
        return {"entries": entries, "approx_bytes": approx_bytes}

    def _normalize_collocation_item(
        self, item: Dict[str, Any], words: List[str]
    ) -> Optional[Dict[str, Any]]:
        if not isinstance(item, dict):
            return None

        text = str(item.get("text") or "").strip()
        if not text:
            return None
        if self._contains_cjk_token(text):
            return None

        start_raw = item.get("start_word_idx")
        end_raw = item.get("end_word_idx")
        if start_raw is None or end_raw is None:
            return None

        try:
            start_idx = int(start_raw)
            end_idx = int(end_raw)
        except (TypeError, ValueError):
            return None

        if not words:
            return None

        phrase_tokens = self._tokenize_sentence_words(text)
        normalized_phrase_tokens = [
            self._normalize_word_token(w) for w in phrase_tokens
        ]
        normalized_phrase_tokens = [w for w in normalized_phrase_tokens if w]
        if len(normalized_phrase_tokens) < 2:
            return None
        if (
            normalized_phrase_tokens[-2] == "to"
            and normalized_phrase_tokens[-1] in DANGLING_TO_MODIFIERS
        ):
            return None

        def _span_matches_phrase(start: int, end: int) -> bool:
            if start < 0 or end < start or end >= len(words):
                return False
            if not normalized_phrase_tokens:
                return True
            span_tokens = [
                self._normalize_word_token(w) for w in words[start : end + 1]
            ]
            span_tokens = [w for w in span_tokens if w]
            return span_tokens == normalized_phrase_tokens

        if not _span_matches_phrase(start_idx, end_idx):
            found_span = self._find_phrase_span(words, phrase_tokens, start_idx)
            if found_span:
                start_idx, end_idx = found_span
            else:
                return None

        if not _span_matches_phrase(start_idx, end_idx):
            return None

        if start_idx < 0 or end_idx < start_idx or end_idx >= len(words):
            return None

        span_words = words[start_idx : end_idx + 1]
        if not span_words or any(
            not self._is_english_candidate_word(word) for word in span_words
        ):
            return None

        reasoning = " ".join(str(item.get("reasoning") or "").strip().split())
        if not reasoning:
            reasoning = (
                "This expression behaves as a multi-word unit in this sentence and "
                "requires phrase-level understanding."
            )
        if len(reasoning) > 220:
            reasoning = reasoning[:217].rstrip() + "..."

        raw_key_word = item.get("key_word")
        key_word = str(raw_key_word).strip() if raw_key_word is not None else ""
        if key_word and not self._is_english_candidate_word(key_word):
            key_word = ""
        key_word = self._select_collocation_key_word(span_words, key_word)

        difficulty_raw = item.get("difficulty")
        if difficulty_raw is None:
            difficulty = self._estimate_difficulty_from_phrase(text)
        else:
            try:
                difficulty = int(difficulty_raw)
            except (TypeError, ValueError):
                difficulty = 2
            if difficulty < 1 or difficulty > 3:
                difficulty = 2

        confidence = item.get("confidence")
        if confidence is not None:
            try:
                confidence = float(confidence)
            except (TypeError, ValueError):
                confidence = None
            if confidence is not None:
                confidence = max(0.0, min(1.0, confidence))

        normalized: Dict[str, Any] = {
            "reasoning": reasoning,
            "text": text,
            "key_word": key_word or None,
            "start_word_idx": start_idx,
            "end_word_idx": end_idx,
            "difficulty": difficulty,
            "confidence": confidence,
        }
        return normalized

    def _normalize_collocation_list(
        self, items: Any, words: List[str]
    ) -> List[Dict[str, Any]]:
        if not isinstance(items, list):
            return []

        normalized: List[Dict[str, Any]] = []
        for item in items:
            fixed = self._normalize_collocation_item(item, words)
            if fixed and not self._is_low_value_plain_noun_phrase(fixed, words):
                normalized.append(fixed)
        return self._remove_nested_collocation_noise(normalized)

    def _remove_nested_collocation_noise(
        self, items: List[Dict[str, Any]]
    ) -> List[Dict[str, Any]]:
        if len(items) < 2:
            return items

        keep: List[Dict[str, Any]] = []
        seen_spans: set[tuple[int, int, str]] = set()
        for idx, item in enumerate(items):
            try:
                start = int(item.get("start_word_idx"))
                end = int(item.get("end_word_idx"))
                difficulty = int(item.get("difficulty", 2))
            except (TypeError, ValueError):
                continue

            text_key = " ".join(
                token
                for token in (
                    self._normalize_word_token(word)
                    for word in self._tokenize_sentence_words(str(item.get("text") or ""))
                )
                if token
            )
            span_key = (start, end, text_key)
            if span_key in seen_spans:
                continue
            seen_spans.add(span_key)

            span_len = end - start + 1
            drop = False
            for other_idx, other in enumerate(items):
                if other_idx == idx:
                    continue
                try:
                    other_start = int(other.get("start_word_idx"))
                    other_end = int(other.get("end_word_idx"))
                    other_difficulty = int(other.get("difficulty", 2))
                except (TypeError, ValueError):
                    continue
                other_len = other_end - other_start + 1
                if other_len >= span_len:
                    continue
                if start <= other_start and other_end <= end:
                    if other_difficulty > difficulty:
                        drop = True
                        break

            if not drop:
                keep.append(item)
        return keep

    def _is_low_value_plain_noun_phrase(
        self, item: Dict[str, Any], words: List[str]
    ) -> bool:
        try:
            start = int(item.get("start_word_idx"))
            end = int(item.get("end_word_idx"))
        except (TypeError, ValueError):
            return False
        if start < 0 or end < start or end >= len(words):
            return False
        tokens = [self._normalize_word_token(word) for word in words[start : end + 1]]
        tokens = [token for token in tokens if token]
        if len(tokens) < 2:
            return False
        if tokens[0] not in LOW_VALUE_PHRASE_STARTERS:
            return False
        if any(token in PHRASE_STRUCTURE_MARKERS for token in tokens[1:]):
            return False
        try:
            difficulty = int(item.get("difficulty", 2))
        except (TypeError, ValueError):
            difficulty = 2
        return difficulty <= 1

    def _extract_first_json_block(self, text: str) -> Optional[str]:
        """Extract first balanced JSON object/array block from text."""
        if not text:
            return None

        start = -1
        opening = ""
        for i, ch in enumerate(text):
            if ch in "[{":
                start = i
                opening = ch
                break
        if start < 0:
            return None

        closing = "]" if opening == "[" else "}"
        depth = 0
        in_string = False
        escape = False

        for i in range(start, len(text)):
            ch = text[i]

            if in_string:
                if escape:
                    escape = False
                elif ch == "\\":
                    escape = True
                elif ch == '"':
                    in_string = False
                continue

            if ch == '"':
                in_string = True
                continue

            if ch == opening:
                depth += 1
            elif ch == closing:
                depth -= 1
                if depth == 0:
                    return text[start : i + 1]

        return None

    def _parse_collocation_payload(
        self, content: str
    ) -> Optional[List[Dict[str, Any]]]:
        """Parse model payload into list-like collocation items.

        Returns:
            - list (can be empty): payload parsed successfully
            - None: payload invalid/unparseable
        """
        if not content:
            return None

        raw = content.strip()
        raw = re.sub(r"<think>[\s\S]*?</think>", "", raw, flags=re.IGNORECASE).strip()
        if raw.startswith("```"):
            raw = raw.split("\n", 1)[1].rsplit("```", 1)[0].strip()

        candidate: Any = None

        # 1) Direct JSON parse
        try:
            candidate = json.loads(raw)
        except json.JSONDecodeError:
            candidate = None

        # 2) Extract first JSON block and parse
        if candidate is None:
            block = self._extract_first_json_block(raw)
            if block:
                try:
                    candidate = json.loads(block)
                except json.JSONDecodeError:
                    candidate = None

        if candidate is None:
            return None

        if isinstance(candidate, list):
            return candidate

        if isinstance(candidate, dict):
            for key in ("collocations", "items", "results", "data"):
                value = candidate.get(key)
                if isinstance(value, list):
                    return value

        # 3) Salvage partially-truncated JSON (common when provider cuts tail)
        decoder = json.JSONDecoder()
        src = raw
        anchor = src.find('"collocations"')
        if anchor >= 0:
            bracket = src.find("[", anchor)
            if bracket >= 0:
                src = src[bracket:]

        list_start = src.find("[")
        if list_start < 0:
            return None

        items: List[Dict[str, Any]] = []
        i = list_start + 1
        n = len(src)
        while i < n:
            while i < n and src[i] in " \t\r\n,":
                i += 1
            if i >= n or src[i] == "]":
                break
            try:
                obj, end = decoder.raw_decode(src, i)
            except json.JSONDecodeError:
                break
            if isinstance(obj, dict):
                items.append(obj)
            i = end

        if items:
            return items

        return None

    def _build_sentence_context(
        self,
        sentence: str,
        prev_sentence: Optional[str] = None,
        next_sentence: Optional[str] = None,
        lookup_origin: Optional[Dict[str, str]] = None,
    ) -> str:
        parts: List[str] = []
        if prev_sentence:
            parts.append(f'Previous: "{prev_sentence}"')
        parts.append(f'Current: "{sentence}"')
        if next_sentence:
            parts.append(f'Next: "{next_sentence}"')
        origin_context = self._build_lookup_origin_context(lookup_origin)
        if origin_context:
            parts.append(origin_context)
        return "\n".join(parts)

    def _normalize_lookup_origin(
        self, lookup_origin: Optional[Dict[str, str]] = None
    ) -> Optional[Dict[str, str]]:
        if not lookup_origin:
            return None
        source_term = str(lookup_origin.get("source_term") or "").strip()
        if not source_term:
            return None
        relation = str(lookup_origin.get("relation") or "").strip()
        result = {"source_term": source_term}
        if relation:
            result["relation"] = relation
        return result

    def _build_lookup_origin_context(
        self, lookup_origin: Optional[Dict[str, str]] = None
    ) -> Optional[str]:
        origin = self._normalize_lookup_origin(lookup_origin)
        if not origin:
            return None
        relation = origin.get("relation")
        guidance = (
            " The target entry may not appear in the sentence; the sentence explains "
            "the source expression that led to this dictionary entry. Do not force "
            "the target entry into the sentence context."
        )
        if relation:
            return f'Dictionary origin: learner opened this entry from "{origin["source_term"]}" via {relation}.{guidance}'
        return f'Dictionary origin: learner opened this entry from "{origin["source_term"]}".{guidance}'

    def _build_explain_prompt(
        self,
        *,
        text: str,
        context: str,
        style: str,
    ) -> tuple[str, int]:
        is_phrase = " " in text.strip()
        item_type = "短语" if is_phrase else "单词"
        item_type_en = "phrase" if is_phrase else "word"

        if style == "brief":
            return EXPLAIN_PROMPTS["brief"].format(text=text, context=context), 300
        if style == "detailed":
            return (
                EXPLAIN_PROMPTS["detailed"].format(
                    text=text,
                    context=context,
                    item_type=item_type,
                ),
                2000,
            )
        if style == "simple":
            return (
                EXPLAIN_PROMPTS["simple"].format(
                    text=text,
                    context=context,
                    item_type=item_type_en,
                ),
                500,
            )
        if style == "chinese_deep":
            return (
                EXPLAIN_PROMPTS["chinese_deep"].format(
                    text=text,
                    context=context,
                    item_type=item_type,
                ),
                2000,
            )
        if style == "english_structure":
            return (
                EXPLAIN_PROMPTS["english_structure"].format(
                    text=text,
                    context=context,
                ),
                1000,
            )

        template = "default_phrase" if is_phrase else "default_word"
        return EXPLAIN_PROMPTS[template].format(text=text, context=context), 1000

    # -------------------------------------------------------------------------
    # Simplify Streaming
    # -------------------------------------------------------------------------

    async def stream_simplification(
        self,
        sentence: str,
        simplify_type: str,
        stage: int,
        prev_sentence: Optional[str] = None,
        next_sentence: Optional[str] = None,
    ):
        """
        Stream LLM simplification with caching support.
        Yields SSE-formatted chunks.
        """
        stage = max(1, min(4, stage))  # Clamp to 1-4
        cache_key = self.get_simplify_cache_key(sentence, simplify_type, stage)

        # Check cache
        if cache_key in _simplify_cache:
            yield json.dumps({"type": "chunk", "content": _simplify_cache[cache_key]})
            yield json.dumps(
                {
                    "type": "done",
                    "stage": stage,
                    "has_next_stage": stage < 4,
                    "cached": True,
                }
            )
            return

        # Build context
        context_parts = []
        if prev_sentence:
            context_parts.append(f'Previous sentence: "{prev_sentence}"')
        context_parts.append(f'Current sentence: "{sentence}"')
        if next_sentence:
            context_parts.append(f'Next sentence: "{next_sentence}"')
        context = "\n".join(context_parts)

        # Select prompt based on stage
        if stage == 1:
            prompt = SIMPLIFY_PROMPTS["stage1"].format(sentence=sentence)
        elif stage == 2:
            prompt = SIMPLIFY_PROMPTS["stage2"].format(sentence=sentence)
        elif stage == 3:
            prompt = SIMPLIFY_PROMPTS["stage3"].format(
                sentence=sentence, context=context
            )
        else:
            prompt = SIMPLIFY_PROMPTS["stage4"].format(
                sentence=sentence, context=context
            )

        # Stream from LLM
        full_text = ""
        try:
            # Determine max tokens based on stage
            if stage == 4:  # Chinese deep dive needs more tokens
                max_gen_tokens = 4000
            elif stage == 3:  # English analysis
                max_gen_tokens = 2000
            elif stage == 2:  # Grammar simplification
                max_gen_tokens = 500
            else:  # Stage 1: Vocabulary simplification
                max_gen_tokens = 300

            stream = await self.llm.create_primary_chat_completion(
                model=self.llm.model_name,
                messages=[{"role": "user", "content": prompt}],
                max_tokens=max_gen_tokens,
                temperature=0.3,
                stream=True,
            )

            async for chunk in stream:
                if chunk.choices and chunk.choices[0].delta.content:
                    content = chunk.choices[0].delta.content
                    full_text += content
                    yield json.dumps({"type": "chunk", "content": content})

            # Cache result
            _simplify_cache[cache_key] = full_text
            yield json.dumps(
                {"type": "done", "stage": stage, "has_next_stage": stage < 4}
            )

        except Exception as e:
            logger.error(f"Simplify stream error: {e}")
            yield json.dumps({"type": "error", "message": str(e)})

    # -------------------------------------------------------------------------
    # Word Explanation Streaming
    # -------------------------------------------------------------------------

    async def stream_word_explanation(
        self,
        text: str,
        sentence: str,
        style: str = "default",
        prev_sentence: Optional[str] = None,
        next_sentence: Optional[str] = None,
        lookup_origin: Optional[Dict[str, str]] = None,
        db: Optional[AsyncSession] = None,
    ):
        """Stream one cached or generated explanation with one terminal done event."""
        import asyncio
        from contextlib import suppress

        from app.config import settings

        resolved_style = self._resolve_explain_style(style)
        model_signature = self._get_model_signature()
        prompt_version = EXPLAIN_PROMPT_VERSION
        cache_key = self.get_explain_cache_key(
            text,
            sentence,
            resolved_style,
            model_signature,
            prompt_version,
            prev_sentence=prev_sentence,
            next_sentence=next_sentence,
            lookup_origin=lookup_origin,
        )

        detect_task: asyncio.Task[dict] | None = None
        if settings.ENABLE_IMAGE_GENERATION:
            image_context = " ".join(
                part
                for part in (prev_sentence, sentence, next_sentence)
                if part
            )
            detect_task = asyncio.create_task(
                self.detect_image_suitability(text, sentence, image_context)
            )

        try:
            cached = _explain_cache.get(cache_key)
            if cached is None and db is not None and hasattr(db, "execute"):
                cached = await self._load_explain_cache_from_db(db, cache_key)
                if cached is not None:
                    _explain_cache[cache_key] = cached

            if cached is not None:
                chunk_size = 100
                for index in range(0, len(cached), chunk_size):
                    yield json.dumps(
                        {
                            "type": "chunk",
                            "content": cached[index : index + chunk_size],
                        }
                    )
            else:
                context = self._build_sentence_context(
                    sentence=sentence,
                    prev_sentence=prev_sentence,
                    next_sentence=next_sentence,
                    lookup_origin=lookup_origin,
                )
                prompt, max_gen_tokens = self._build_explain_prompt(
                    text=text,
                    context=context,
                    style=resolved_style,
                )

                max_attempts = 2
                for attempt in range(1, max_attempts + 1):
                    full_text = ""
                    yielded_content = False
                    try:
                        stream = await self.llm.create_primary_chat_completion(
                            model=self.llm.model_name,
                            messages=[{"role": "user", "content": prompt}],
                            max_tokens=max_gen_tokens,
                            temperature=0.3,
                            stream=True,
                        )

                        async for chunk in stream:
                            if chunk.choices and chunk.choices[0].delta.content:
                                content = chunk.choices[0].delta.content
                                full_text += content
                                yielded_content = True
                                yield json.dumps(
                                    {"type": "chunk", "content": content}
                                )

                        if not full_text.strip():
                            if attempt < max_attempts and not yielded_content:
                                logger.warning(
                                    "[stream_word_explanation] Empty explanation stream for text=%r; retrying attempt=%s/%s",
                                    text,
                                    attempt + 1,
                                    max_attempts,
                                )
                                continue
                            logger.warning(
                                "[stream_word_explanation] Empty explanation stream for text=%r",
                                text,
                            )
                            yield json.dumps(
                                {
                                    "type": "error",
                                    "message": "AI explanation returned no content. Please try again.",
                                }
                            )
                        else:
                            _explain_cache[cache_key] = full_text
                            if db is not None and hasattr(db, "execute"):
                                await self._persist_explain_cache_to_db(
                                    db,
                                    cache_key,
                                    text,
                                    sentence,
                                    resolved_style,
                                    model_signature,
                                    prompt_version,
                                    full_text,
                                )
                            logger.info(
                                "[stream_word_explanation] Cached new explanation, length=%s",
                                len(full_text),
                            )
                        break
                    except asyncio.CancelledError:
                        raise
                    except Exception as exc:
                        if attempt < max_attempts and not yielded_content:
                            logger.warning(
                                "[stream_word_explanation] Stream error for text=%r; retrying attempt=%s/%s: %s",
                                text,
                                attempt + 1,
                                max_attempts,
                                exc,
                            )
                            continue
                        logger.error("Stream word explanation error: %s", exc)
                        yield json.dumps(
                            {"type": "error", "message": str(exc)}
                        )
                        break

            if detect_task is not None:
                try:
                    result = await detect_task
                    if result and result.get("suitable"):
                        yield json.dumps(
                            {
                                "type": "image_check",
                                "suitable": True,
                                "image_prompt": result.get("image_prompt"),
                            }
                        )
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    logger.error("Image check task error: %s", exc)

            yield json.dumps({"type": "done"})
        finally:
            if detect_task is not None:
                if not detect_task.done():
                    detect_task.cancel()
                with suppress(asyncio.CancelledError, Exception):
                    await detect_task

    async def explain_word_sync(
        self,
        text: str,
        sentence: str,
        style: str = "default",
        prev_sentence: Optional[str] = None,
        next_sentence: Optional[str] = None,
        lookup_origin: Optional[Dict[str, str]] = None,
        db: Optional[AsyncSession] = None,
    ) -> str:
        """
        Non-streaming version of word explanation for mobile/React Native.
        Returns complete explanation text.
        """
        resolved_style = self._resolve_explain_style(style)
        model_signature = self._get_model_signature()
        prompt_version = EXPLAIN_PROMPT_VERSION
        cache_key = self.get_explain_cache_key(
            text,
            sentence,
            resolved_style,
            model_signature,
            prompt_version,
            prev_sentence=prev_sentence,
            next_sentence=next_sentence,
            lookup_origin=lookup_origin,
        )
        logger.info(f"[explain_word_sync] cache_key={cache_key}, text={text}")

        # Check cache first
        if cache_key in _explain_cache:
            logger.info(f"[explain_word_sync] Cache hit for {cache_key}")
            return _explain_cache[cache_key]

        if db is not None and hasattr(db, "execute"):
            db_cached = await self._load_explain_cache_from_db(db, cache_key)
            if db_cached is not None:
                _explain_cache[cache_key] = db_cached
                logger.info(f"[explain_word_sync] DB cache hit for {cache_key}")
                return db_cached

        logger.info("[explain_word_sync] Cache miss, calling LLM...")

        context = self._build_sentence_context(
            sentence=sentence,
            prev_sentence=prev_sentence,
            next_sentence=next_sentence,
            lookup_origin=lookup_origin,
        )
        prompt, max_gen_tokens = self._build_explain_prompt(
            text=text,
            context=context,
            style=resolved_style,
        )

        # Get full response from LLM (non-streaming)
        try:
            logger.info(
                f"[explain_word_sync] Creating LLM request, model={self.llm.model_name}"
            )

            response = await self.llm.create_primary_chat_completion(
                model=self.llm.model_name,
                messages=[{"role": "user", "content": prompt}],
                max_tokens=max_gen_tokens,
                temperature=0.3,
            )

            full_text = response.choices[0].message.content or ""
            logger.info(
                f"[explain_word_sync] LLM response received, length={len(full_text)}"
            )

            # Cache result
            _explain_cache[cache_key] = full_text
            if db is not None and hasattr(db, "execute"):
                await self._persist_explain_cache_to_db(
                    db,
                    cache_key,
                    text,
                    sentence,
                    resolved_style,
                    model_signature,
                    prompt_version,
                    full_text,
                )

            return full_text

        except Exception as e:
            logger.error(f"Explain sync error: {e}")
            raise

    async def detect_image_suitability(
        self, word: str, sentence: str, context: str = ""
    ) -> dict:
        """Check if a word is suitable for image generation."""
        try:
            prompt = IMAGE_DETECTION_PROMPT.format(
                word=word, sentence=sentence, context=context
            )

            content = await self.llm.create_primary_json_completion(
                model=self.llm.model_name,
                messages=[{"role": "user", "content": prompt}],
                max_tokens=200,  # Increased for longer prompts
                temperature=0.1,
                json_tool=IMAGE_SUITABILITY_JSON_TOOL,
                empty_content_retries=1,
            )
            if not content:
                return {"suitable": False, "image_prompt": None}

            try:
                result = json.loads(content)
                # Log the result for debugging
                logger.info(
                    f"[Image Detection] word='{word}', reasoning={result.get('reasoning')}, suitable={result.get('suitable')}, prompt={result.get('image_prompt')[:80] if result.get('image_prompt') else 'N/A'}..."
                )
                return result
            except json.JSONDecodeError:
                logger.warning(
                    f"[Image Detection] Failed to parse JSON: {content[:200]}"
                )
                return {"suitable": False, "image_prompt": None}

        except Exception as e:
            logger.error(f"Image detection error: {e}")
            return {"suitable": False, "image_prompt": None}

    # -------------------------------------------------------------------------
    # SRS Interval Calculation
    # -------------------------------------------------------------------------

    # -------------------------------------------------------------------------
    # Overview Generation
    # -------------------------------------------------------------------------

    async def get_or_generate_overview(
        self, db: AsyncSession, title: str, full_text: str, total_sentences: int
    ) -> Dict[str, Any]:
        """
        Generate article overview with English summary and Chinese translation.
        Cache priority: in-memory -> DB -> LLM generation.
        """
        cache_key = self.get_overview_cache_key(title)

        # 1. Check in-memory cache (hot path)
        if cache_key in _overview_cache:
            return _overview_cache[cache_key]

        # 2. Check DB cache
        db_result = await db.execute(
            select(ArticleOverviewCache).where(
                ArticleOverviewCache.title_hash == cache_key
            )
        )
        db_cache = db_result.scalar_one_or_none()
        if db_cache:
            cached = {
                "summary_en": db_cache.summary_en,
                "summary_zh": db_cache.summary_zh,
                "key_topics": db_cache.key_topics,
                "difficulty_hint": db_cache.difficulty_hint,
            }
            _overview_cache[cache_key] = cached  # Warm in-memory cache
            return cached

        # 3. Generate via LLM (streaming)
        # Truncate to first ~500 words for efficiency
        words = full_text.split()
        text_excerpt = " ".join(words[:500]) + ("..." if len(words) > 500 else "")

        prompt = OVERVIEW_PROMPT.format(
            title=title, total_sentences=total_sentences, excerpt=text_excerpt
        )

        full_content = ""
        try:
            stream = await self.llm.create_primary_chat_completion(
                model=self.llm.model_name,
                messages=[{"role": "user", "content": prompt}],
                max_tokens=500,
                temperature=0.3,
                stream=True,
            )

            async for chunk in stream:
                if chunk.choices and chunk.choices[0].delta.content:
                    text = chunk.choices[0].delta.content
                    full_content += text
                    # We are not streaming back to the router here directly in this method structure,
                    # but the router expects a generator if it wants to stream.
                    # However, to simplify, let's just await the full result for the service method
                    # OR we can change the design.
                    # The original router streamed the overview generation.
                    # For now, let's keep it simple: collect and return.
                    # If streaming is strictly required for UX, we might need a separate stream method.
                    # But typically overview is fast enough or we can live with a short wait.
                    # Wait, the router implementation `generate_overview` returns a StreamingResponse.
                    # If I move this to service, I should probably expose a generator.

            # Parse the accumulated content
            content = full_content.strip()
            if content.startswith("```"):
                content = content.split("\n", 1)[1].rsplit("```", 1)[0]

            try:
                data = json.loads(content)
                result = {
                    "summary_en": data.get("summary_en", "Unable to generate summary."),
                    "summary_zh": data.get("summary_zh", "无法生成摘要。"),
                    "key_topics": data.get("key_topics", []),
                    "difficulty_hint": data.get("difficulty_hint", ""),
                }
            except json.JSONDecodeError:
                result = {
                    "summary_en": "This article covers various topics. Study the sentences to learn more.",
                    "summary_zh": "本文涵盖多个主题。通过逐句学习了解更多。",
                    "key_topics": [],
                    "difficulty_hint": "Unable to analyze difficulty.",
                }

            # Cache in-memory
            _overview_cache[cache_key] = result

            # Persist to DB
            try:
                db.add(
                    ArticleOverviewCache(
                        title_hash=cache_key,
                        title=title,
                        summary_en=result["summary_en"],
                        summary_zh=result["summary_zh"],
                        key_topics=result["key_topics"],
                        difficulty_hint=result["difficulty_hint"],
                    )
                )
                await db.commit()
            except Exception:
                await db.rollback()  # Ignore duplicate key errors

            return result

        except Exception as e:
            logger.error(f"Overview generation error: {e}")
            raise e

    async def stream_overview_generation(
        self, db: AsyncSession, title: str, full_text: str, total_sentences: int
    ):
        """
        Streams overview generation chunks.
        Yields:
            - JSON string for cached result (immediate done)
            - OR JSON chunks for streaming generation
        """
        cache_key = self.get_overview_cache_key(title)

        # 1. Check caches
        result = None
        if cache_key in _overview_cache:
            result = _overview_cache[cache_key]
        else:
            db_result = await db.execute(
                select(ArticleOverviewCache).where(
                    ArticleOverviewCache.title_hash == cache_key
                )
            )
            db_cache = db_result.scalar_one_or_none()
            if db_cache:
                result = {
                    "summary_en": db_cache.summary_en,
                    "summary_zh": db_cache.summary_zh,
                    "key_topics": db_cache.key_topics,
                    "difficulty_hint": db_cache.difficulty_hint,
                }
                _overview_cache[cache_key] = result

        if result:
            yield json.dumps({"type": "done", "overview": result, "cached": True})
            return

        # 2. Generate
        words = full_text.split()
        text_excerpt = " ".join(words[:500]) + ("..." if len(words) > 500 else "")
        prompt = OVERVIEW_PROMPT.format(
            title=title, total_sentences=total_sentences, excerpt=text_excerpt
        )

        full_content = ""
        try:
            stream = await self.llm.create_primary_chat_completion(
                model=self.llm.model_name,
                messages=[{"role": "user", "content": prompt}],
                max_tokens=500,
                temperature=0.3,
                stream=True,
            )

            async for chunk in stream:
                if chunk.choices and chunk.choices[0].delta.content:
                    text = chunk.choices[0].delta.content
                    full_content += text
                    yield json.dumps({"type": "chunk", "content": text})

            # Parse and Save
            content = full_content.strip()
            if content.startswith("```"):
                content = content.split("\n", 1)[1].rsplit("```", 1)[0]

            try:
                data = json.loads(content)
                final_result = {
                    "summary_en": data.get("summary_en", "Unable to generate summary."),
                    "summary_zh": data.get("summary_zh", "无法生成摘要。"),
                    "key_topics": data.get("key_topics", []),
                    "difficulty_hint": data.get("difficulty_hint", ""),
                }
            except json.JSONDecodeError:
                final_result = {
                    "summary_en": "This article covers various topics. Study the sentences to learn more.",
                    "summary_zh": "本文涵盖多个主题。通过逐句学习了解更多。",
                    "key_topics": [],
                    "difficulty_hint": "Unable to analyze difficulty.",
                }

            _overview_cache[cache_key] = final_result

            try:
                db.add(
                    ArticleOverviewCache(
                        title_hash=cache_key,
                        title=title,
                        summary_en=final_result["summary_en"],
                        summary_zh=final_result["summary_zh"],
                        key_topics=final_result["key_topics"],
                        difficulty_hint=final_result["difficulty_hint"],
                    )
                )
                await db.commit()
            except Exception:
                await db.rollback()

            yield json.dumps({"type": "done", "overview": final_result})

        except Exception as e:
            logger.error(f"Overview stream error: {e}")
            yield json.dumps({"type": "error", "message": str(e)})

    # -------------------------------------------------------------------------
    # Collocation Detection
    # -------------------------------------------------------------------------

    async def get_or_detect_collocations(
        self, db: AsyncSession, sentence: str
    ) -> List[Dict[str, Any]]:
        """
        Detect collocations with caching (Memory -> DB -> LLM).
        """
        cache_key = self.get_collocation_cache_key(sentence)
        words = self._tokenize_sentence_words(sentence)

        # 1. Check in-memory
        if cache_key in _collocation_cache:
            normalized = self._normalize_collocation_list(
                _collocation_cache[cache_key], words
            )
            _collocation_cache[cache_key] = normalized
            return normalized

        # 2. Check DB
        db_result = await db.execute(
            select(SentenceCollocationCache).where(
                SentenceCollocationCache.sentence_hash == cache_key
            )
        )
        db_cache = db_result.scalar_one_or_none()
        if db_cache:
            normalized = self._normalize_collocation_list(db_cache.collocations, words)
            _collocation_cache[cache_key] = normalized

            # Lazy backfill old cache payloads so future reads are schema-complete.
            if db_cache.collocations != normalized:
                try:
                    db_cache.collocations = normalized
                    await db.commit()
                except Exception:
                    await db.rollback()

            return normalized

        # 3. Generate from English candidate tokens only, while preserving original
        # word indices so existing renderers can keep using start/end spans.
        english_word_entries = self._get_english_word_entries(words)
        if not english_word_entries:
            _collocation_cache[cache_key] = []
            try:
                db.add(
                    SentenceCollocationCache(
                        sentence_hash=cache_key,
                        sentence_preview=sentence[:100],
                        collocations=[],
                    )
                )
                await db.commit()
            except Exception:
                await db.rollback()
            return []

        word_list_str = "\n".join(
            [f"{idx}: {word}" for idx, word in english_word_entries]
        )
        english_sentence = " ".join([word for _, word in english_word_entries])
        prompt = COLLOCATION_PROMPT.format(
            sentence=english_sentence, word_list=word_list_str
        )
        retry_prompt = COLLOCATION_RETRY_PROMPT.format(
            sentence=english_sentence, word_list=word_list_str
        )

        try:

            async def _request(prompt_text: str, max_tokens: int) -> str:
                return await self.llm.create_primary_json_completion(
                    messages=[{"role": "user", "content": prompt_text}],
                    model=self.llm.model_name,
                    max_tokens=max_tokens,
                    temperature=0.1,
                    json_tool=COLLOCATION_JSON_TOOL,
                    empty_content_retries=1,
                )

            content = await _request(prompt, 1800)

            collocations = self._parse_collocation_payload(content)
            if collocations is None:
                retry_content = await _request(retry_prompt, 900)
                collocations = self._parse_collocation_payload(retry_content)

            if collocations is None:
                logger.warning(
                    "Collocation JSON parse failed (empty/invalid), sentence preview: %s; response preview: %s",
                    sentence[:80],
                    content[:180].replace("\n", " "),
                )
                return []

            if len(collocations) == 0:
                _collocation_cache[cache_key] = []
                try:
                    db.add(
                        SentenceCollocationCache(
                            sentence_hash=cache_key,
                            sentence_preview=sentence[:100],
                            collocations=[],
                        )
                    )
                    await db.commit()
                except Exception:
                    await db.rollback()
                return []

            # Validation and normalization
            valid_collocations = self._normalize_collocation_list(collocations, words)

            # Cache
            _collocation_cache[cache_key] = valid_collocations

            try:
                db.add(
                    SentenceCollocationCache(
                        sentence_hash=cache_key,
                        sentence_preview=sentence[:100],
                        collocations=valid_collocations,
                    )
                )
                await db.commit()
            except Exception:
                await db.rollback()

            return valid_collocations

        except Exception as e:
            logger.error(f"Collocation detection error: {e}")
            return []

    # -------------------------------------------------------------------------
    # Diagnosis & Profiling
    # -------------------------------------------------------------------------

    async def analyze_user_history(
        self, db: AsyncSession, user_id: str
    ) -> Dict[str, Optional[str]]:
        return await diagnosis_ops.analyze_user_history(db=db, user_id=user_id)

    async def perform_deep_diagnosis(
        self,
        db: AsyncSession,
        user_id: str,
        initial: str,
        choice: Optional[str],
        simplified: Optional[str],
        word_clicks: List[str],
        phrase_clicks: List[str],
        interactions: List[Dict],
        dwell_ms: int,
        word_count: int,
        max_simplify_stage: Optional[int] = None,
    ) -> Dict[str, Any]:
        return await diagnosis_ops.perform_deep_diagnosis(
            db=db,
            user_id=user_id,
            initial=initial,
            choice=choice,
            simplified=simplified,
            word_clicks=word_clicks,
            phrase_clicks=phrase_clicks,
            interactions=interactions,
            dwell_ms=dwell_ms,
            word_count=word_count,
            max_simplify_stage=max_simplify_stage,
            history_analyzer=self.analyze_user_history,
        )

    async def update_user_profile_deep(
        self,
        db: AsyncSession,
        user_id: str,
        diagnosis: Dict[str, Any],
        word_clicks: List[str],
    ):
        await diagnosis_ops.update_user_profile_deep(
            db=db,
            user_id=user_id,
            diagnosis=diagnosis,
            word_clicks=word_clicks,
        )

    # -------------------------------------------------------------------------
    # SRS Interval Calculation
    # -------------------------------------------------------------------------

    def calculate_review_interval(
        self, review_count: int, gap_type: Optional[str] = None
    ) -> timedelta:
        return diagnosis_ops.calculate_review_interval(
            review_count=review_count,
            gap_type=gap_type,
        )


# =============================================================================
# Singleton Instance
# =============================================================================

sentence_study_service = SentenceStudyService()
