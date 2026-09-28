"""Incremental parity with Reading's ASCII/Unicode-boundary wordbook matching.

The caller admits candidate rows and their result memory. No chapter-sized token
set or giant unmatched word is retained; working text is bounded by the longest
eligible wordbook value, not the chapter or its longest sentence/token.
"""

from collections.abc import Iterable, Sequence


def identify_wordbook_words(
    chunks: Iterable[str], candidates: Sequence[str]
) -> list[str]:
    r"""Match set(re.findall(r'\b[a-zA-Z]+\b', text.lower())) against stored words.

    The owner supplies bounded decoded chunks, without splitting semantic text.

    Stored words use exact equality, not another normalization/case-fold pass.
    Unicode letters/digits and underscore are word characters for the boundary;
    a contiguous word run containing any of them outside a-z is not a match.
    Unicode lower can expand a character (notably I-with-dot). Chunk-local lower
    only differs from whole-string lower for Greek final sigma; both variants
    remain non-ASCII word characters, so ASCII tokens/boundaries are identical.
    Preserve candidate order/multiplicity, just like the selected SQL rows.
    """
    eligible = {
        word
        for word in candidates
        if word and all("a" <= character <= "z" for character in word)
    }
    if not eligible:
        return []
    maximum = max(map(len, eligible))
    found: set[str] = set()
    token: list[str] = []
    blocked = False
    for chunk in chunks:
        for character in chunk.lower():
            if "a" <= character <= "z":
                if not blocked:
                    if len(token) == maximum:
                        token.clear()
                        blocked = True
                    else:
                        token.append(character)
            elif character == "_" or character.isalnum():
                token.clear()
                blocked = True
            else:
                if token:
                    value = "".join(token)
                    if value in eligible:
                        found.add(value)
                    token.clear()
                blocked = False
    if token:
        value = "".join(token)
        if value in eligible:
            found.add(value)
    return [word for word in candidates if word in found]
