"""Bounded candidate projection of the existing Sentence Study word tokens.

Never retain an unfinished raw token: a valid single token can span an entire
sentence. Match only normalized words from already admitted cached phrases.
Raw Latin/CJK facts still observe the complete original token, even when dotted-I
lowercase expansion has ended its normalized first word. This is a pure scanning
primitive, not cached-collocation policy or response admission.
"""

from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from functools import lru_cache
import re

# The normal and incremental paths share these exact domain token definitions.
WORD_TOKEN_REGEX = re.compile(r"[^\W_]+(?:['’-][^\W_]+)*", flags=re.UNICODE)
LATIN_LETTER_REGEX = re.compile(r"[A-Za-z]")
CJK_TOKEN_REGEX = re.compile(
    r"[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\U00020000-\U0002CEAF]"
)
_CONNECTORS = "'’-"


@dataclass(frozen=True)
class SentenceTokenMatch:
    index: int
    normalized: str | None
    english: bool


@lru_cache(maxsize=1024)
def _case_context(character: str) -> tuple[bool, bool]:
    """Python-version-matched (case-ignorable, cased) sigma context facts.

    Default lowercase is contextual only for capital sigma. Category guesses
    miss characters that are both cased and case-ignorable. These fixed-size
    probes ask the running interpreter which characters it skips first, without
    retaining an unbounded ignorable run or relying on another Unicode version.
    """
    if character.isascii():
        return character == "'", character.isalpha()
    if ("AΣ" + character + ".").lower()[1] == "σ":
        return False, True
    return ("AΣ" + character + "A").lower()[1] == "σ", False


class _FirstWord:
    """Streaming first WORD_TOKEN_REGEX match, bounded by candidate length."""

    def __init__(self, maximum):
        self.maximum = maximum
        self.value = []
        self.started = self.ended = False
        self.connector = None

    def copy(self):
        other = _FirstWord(self.maximum)
        other.value = None if self.value is None else self.value.copy()
        other.started, other.ended = self.started, self.ended
        other.connector = self.connector
        return other

    def _append(self, character):
        if self.value is not None:
            if len(self.value) == self.maximum:
                self.value = None
            else:
                self.value.append(character)

    def feed(self, character):
        if self.ended:
            return
        if character.isalnum():
            if self.connector is not None:
                self._append(self.connector)
                self.connector = None
            self.started = True
            self._append(character)
        elif character in _CONNECTORS:
            if self.started:
                if self.connector is None:
                    self.connector = character
                else:
                    self.ended = True
        elif self.started:
            self.ended = True

    def match(self, candidates):
        return candidates.get("".join(self.value)) if self.value is not None else None


class _WordMatch:
    def __init__(self, maximum):
        self.primary = _FirstWord(maximum)
        self.final_sigma = None
        self.preceding_cased = False
        self.latin = self.cjk = False

    def feed(self, character):
        self.latin |= "A" <= character <= "Z" or "a" <= character <= "z"
        self.cjk |= CJK_TOKEN_REGEX.fullmatch(character) is not None
        character = "'" if character == "’" else character
        ignorable, cased = _case_context(character)
        if self.final_sigma is not None and not ignorable:
            if not cased:
                self.primary = self.final_sigma
            self.final_sigma = None
        if character == "Σ" and self.preceding_cased:
            self.final_sigma = self.primary.copy()
            self.primary.feed("σ")
            self.final_sigma.feed("ς")
        else:
            for lowered in character.lower():
                self.primary.feed(lowered)
                if self.final_sigma is not None:
                    self.final_sigma.feed(lowered)
        if not ignorable:
            self.preceding_cased = cased

    def finish(self, index, candidates):
        value = self.final_sigma if self.final_sigma is not None else self.primary
        return SentenceTokenMatch(
            index, value.match(candidates), self.latin and not self.cjk
        )


def matching_sentence_tokens(
    chunks: Iterable[str], candidates: Sequence[str]
) -> Iterator[SentenceTokenMatch]:
    """Project every original token ordinal without materializing sentence words.

    Callers supply bounded decoded chunks and own candidate/scanner memory. A
    result's normalized value is the exact supplied candidate, or None; it does
    not invent a placeholder word for a giant nonmatch. Candidate values must be
    normalized by the existing domain owner, not by a new casefold/NFKC policy.
    Two bounded comparison branches defer sigma over arbitrarily long ignorable
    runs. Buffer size depends on the longest candidate, never raw token length.
    """
    lookup = {word: word for word in candidates if word}
    maximum = max(map(len, lookup), default=0)
    token, connector, index = None, None, 0
    for chunk in chunks:
        for character in chunk:
            if character.isalnum():
                if token is None:
                    token = _WordMatch(maximum)
                if connector is not None:
                    token.feed(connector)
                    connector = None
                token.feed(character)
            elif character in _CONNECTORS and token is not None and connector is None:
                connector = character
            else:
                if token is not None:
                    yield token.finish(index, lookup)
                    index += 1
                    token = None
                connector = None
    if token is not None:
        yield token.finish(index, lookup)
