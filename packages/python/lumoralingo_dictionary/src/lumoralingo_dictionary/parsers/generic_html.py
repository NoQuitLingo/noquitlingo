from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterable

from bs4 import BeautifulSoup, NavigableString, Tag

from lumoralingo_dictionary.schemas.entry import (
    DictionaryDefinition,
    DictionaryEntry,
    DictionaryExample,
    DictionaryForm,
    DictionaryPhrase,
    DictionaryPronunciation,
    DictionarySense,
    translations_for,
)


_CJK_RE = re.compile(r"[\u3400-\u9fff]")
_WHITESPACE_RE = re.compile(r"\s+")
_SLASH_PRON_RE = re.compile(r"/\s*([^/]{2,80}?)\s*/")
_BRACKET_PRON_RE = re.compile(r"\[\s*([^\[\]]{2,80}?)\s*\]")
_PRON_MARKERS_RE = re.compile(
    "[\u02c8\u02cc\u02d0\u0259\u025c\u0251\u0252\u0254\u025b\u026a"
    "\u028a\u028c\u03b8\u00f0\u0283\u0292\u014b\u00e6\u00f8\u0261:]"
)
_MAX_SENSES = 200
_MAX_DEFINITIONS = 120
_MAX_EXAMPLES = 240
_MAX_FORMS = 40
_MAX_PHRASES = 80


@dataclass(frozen=True)
class GenericHtmlParserProfile:
    name: str
    headword_selectors: tuple[str, ...] = ()
    pronunciation_selectors: tuple[str, ...] = ()
    entry_selectors: tuple[str, ...] = ()
    sense_selectors: tuple[str, ...] = ()
    definition_selectors: tuple[str, ...] = ()
    example_selectors: tuple[str, ...] = ()
    form_selectors: tuple[str, ...] = ()
    collocation_selectors: tuple[str, ...] = ()
    phrase_selectors: tuple[str, ...] = ()


GENERIC_PROFILE = GenericHtmlParserProfile(
    name="generic-html",
    headword_selectors=(
        ".word_key",
        ".hwd",
        ".headword",
        ".hw",
        "h1",
        "h2",
    ),
    pronunciation_selectors=(
        ".pron",
        ".phon",
        ".phonetic",
        ".pron-uk",
        ".pron-us",
        ".sound",
    ),
    entry_selectors=(
        ".entry",
        ".word_entry",
        ".cont-list",
        ".sblock_entry",
        ".Sense",
        ".sense",
    ),
    sense_selectors=(
        ".C1_explanation_item",
        ".C2_explanation_item",
        ".C2_explanation_box",
        ".Sense",
        "li.sense",
        "div.sense",
        "dl",
    ),
    definition_selectors=(
        ".C1_explanation_box",
        ".C2_explanation_content",
        ".DEF",
        ".def",
        ".def_text",
        ".sense-dt-def-ex",
    ),
    example_selectors=(
        ".C1_sentence_en",
        ".C2_example_sentence",
        ".EXAMPLE",
        ".exa",
        ".cont-exam",
        ".vi_content",
        ".x",
        ".unx",
        ".example",
    ),
    form_selectors=(
        ".inflection",
        ".inflections",
        ".infl",
        ".verb_form",
        ".variant",
        ".lexvar",
        ".vf",
    ),
    collocation_selectors=(
        ".collocation",
        ".colloc",
        ".collo",
        ".COLLO",
        ".collocs_list li",
        ".thespropform",
    ),
    phrase_selectors=(
        ".phrase",
        ".idiom",
        ".idm",
        ".phrvbentry",
        ".PhrVbEntry",
        ".pv",
        ".phraseheading",
        ".cont-list-pos:not(.sense-pos)",
    ),
)


def parse_generic_html_entry(
    *,
    html: str,
    word: str,
    source_id: str,
    profile: GenericHtmlParserProfile | None = None,
) -> DictionaryEntry | None:
    if not html or not html.strip() or html.strip().startswith("@@@LINK="):
        return None

    profile = profile or GENERIC_PROFILE
    soup = BeautifulSoup(html, "lxml")
    headword = _first_selector_text(soup, profile.headword_selectors) or word
    entry = DictionaryEntry(
        source_id=source_id,
        word=word,
        headword=_clean_text(headword) or word,
        metadata={"source_schema": f"{profile.name}.v1"},
    )
    entry.pronunciations = _extract_pronunciations(
        soup,
        full_text=_clean_text(soup.get_text(" ", strip=True)),
        selectors=profile.pronunciation_selectors,
    )
    entry.forms = _extract_forms(soup, profile.form_selectors)
    entry.senses = _extract_senses(soup, profile)
    if _looks_like_olcc(soup):
        olcc_senses = extract_olcc_numbered_senses(soup)
        if olcc_senses:
            entry.senses = olcc_senses
    entry.examples = _extra_examples(
        _extract_examples(soup, profile.example_selectors),
        entry.senses,
    )
    entry.collocations = _extract_phrases(
        soup,
        profile.collocation_selectors,
        phrase_type="collocation",
    )
    phrases = _extract_phrases(soup, profile.phrase_selectors, phrase_type="phrase")
    entry.phrases = [item for item in phrases if item.type != "idiom"]
    entry.idioms = [item for item in phrases if item.type == "idiom"]

    if not entry.senses:
        entry.definitions = _extract_definitions(soup, profile.definition_selectors)

    if not _has_structured_content(entry):
        return None
    return entry


def _extract_senses(
    soup: BeautifulSoup,
    profile: GenericHtmlParserProfile,
) -> list[DictionarySense]:
    senses: list[DictionarySense] = []
    seen: set[tuple[str, str, str]] = set()
    for container in _select_all_unique(soup, profile.sense_selectors):
        definitions = _extract_definitions(container, profile.definition_selectors)
        examples = _extract_examples(container, profile.example_selectors)
        if not definitions and not examples:
            continue
        part_of_speech = _nearest_pos_label(container)
        grammar = _first_selector_text(
            container,
            (
                ".gram",
                ".grammar",
                ".C1_explanation_label",
                ".C2_explanation_label",
                ".sensetop .grammar",
            ),
        )
        key = (
            "|".join(item.text for item in definitions),
            "|".join(item.text for item in examples),
            _clean_text(part_of_speech or ""),
        )
        if key in seen:
            continue
        seen.add(key)
        senses.append(
            DictionarySense(
                index=len(senses) + 1,
                part_of_speech=part_of_speech,
                grammar=_clean_text(grammar) or None,
                definitions=definitions,
                examples=examples,
                collocations=_extract_phrases(
                    container,
                    profile.collocation_selectors,
                    phrase_type="collocation",
                ),
            )
        )
        if len(senses) >= _MAX_SENSES:
            break
    return senses


def extract_olcc_numbered_senses(
    html_or_soup: str | BeautifulSoup,
) -> list[DictionarySense]:
    soup = (
        html_or_soup
        if isinstance(html_or_soup, BeautifulSoup)
        else BeautifulSoup(html_or_soup or "", "lxml")
    )
    senses: list[DictionarySense] = []
    seen: set[tuple[str, str | None, str]] = set()
    for marker in soup.find_all("b"):
        if not _is_numbered_sense_marker(marker):
            continue
        definition_parts: list[str] = []
        translation: str | None = None
        examples: list[DictionaryExample] = []
        pending_example: str | None = None
        grammar: str | None = None
        for node in _iter_olcc_sense_nodes(marker):
            if isinstance(node, NavigableString):
                if translation is None and not pending_example:
                    text = _clean_text(node)
                    if text and text not in {":", ";"}:
                        definition_parts.append(text)
                continue
            if not isinstance(node, Tag):
                continue
            if _is_olcc_translation_tag(node):
                translation = _clean_text(node.get_text(" ", strip=True)) or translation
                continue
            if _is_olcc_example_tag(node):
                if pending_example:
                    examples.append(DictionaryExample(text=pending_example))
                pending_example = _clean_text(node.get_text(" ", strip=True)) or None
                continue
            if _is_olcc_example_translation_tag(node):
                example_translation = _clean_text(node.get_text(" ", strip=True))
                if pending_example:
                    examples.append(
                        DictionaryExample(
                            text=pending_example,
                            translations=translations_for(
                                example_translation, language="zh"
                            ),
                        )
                    )
                    pending_example = None
                continue
            if grammar is None and _looks_like_grammar_label(node):
                grammar = _clean_text(node.get_text(" ", strip=True))
                continue
            if translation is None and not pending_example and node.name != "br":
                text = _clean_text(node.get_text(" ", strip=True))
                if text and not _is_cjk_only(text):
                    definition_parts.append(text)
        if pending_example:
            examples.append(DictionaryExample(text=pending_example))
        definition_text = _strip_definition_prefix(" ".join(definition_parts))
        if not definition_text:
            continue
        key = (
            definition_text.lower(),
            translation,
            "|".join(example.text.lower() for example in examples),
        )
        if key in seen:
            continue
        seen.add(key)
        senses.append(
            DictionarySense(
                index=len(senses) + 1,
                definitions=[
                    DictionaryDefinition(
                        text=definition_text,
                        translations=translations_for(translation, language="zh"),
                        language="en",
                    )
                ],
                examples=examples[:_MAX_EXAMPLES],
                grammar=grammar,
            )
        )
        if len(senses) >= _MAX_SENSES:
            break
    for sense in _extract_olcc_collins_senses(soup):
        if not sense.definitions:
            continue
        key = _sense_dedupe_key(sense)
        if key in seen:
            continue
        seen.add(key)
        sense.index = len(senses) + 1
        senses.append(sense)
        if len(senses) >= _MAX_SENSES:
            break
    return senses


def _extract_definitions(
    container: Tag | BeautifulSoup,
    selectors: Iterable[str],
) -> list[DictionaryDefinition]:
    definitions: list[DictionaryDefinition] = []
    seen: set[tuple[str, str | None]] = set()
    for tag in _select_all_unique(container, selectors):
        text, translation = _definition_text_and_translation(tag)
        if not text:
            continue
        if _is_cjk_only(text):
            continue
        key = (text.lower(), translation)
        if key in seen:
            continue
        seen.add(key)
        definitions.append(
            DictionaryDefinition(
                text=text,
                translations=translations_for(translation, language="zh"),
                language="en",
            )
        )
        if len(definitions) >= _MAX_DEFINITIONS:
            break
    return definitions


def _extract_examples(
    container: Tag | BeautifulSoup,
    selectors: Iterable[str],
) -> list[DictionaryExample]:
    examples: list[DictionaryExample] = []
    seen: set[tuple[str, str | None]] = set()
    for tag in _select_all_unique(container, selectors):
        text, translation = _example_text_and_translation(tag)
        if not text:
            continue
        key = (text.lower(), translation)
        if key in seen:
            continue
        seen.add(key)
        examples.append(
            DictionaryExample(
                text=text, translations=translations_for(translation, language="zh")
            )
        )
        if len(examples) >= _MAX_EXAMPLES:
            break
    return examples


def _extra_examples(
    examples: list[DictionaryExample],
    senses: list[DictionarySense],
) -> list[DictionaryExample]:
    seen = {
        _clean_text(example.text).lower()
        for sense in senses
        for example in sense.examples
        if example.text
    }
    extra: list[DictionaryExample] = []
    for example in examples:
        key = _clean_text(example.text).lower()
        if not key or key in seen:
            continue
        seen.add(key)
        extra.append(example)
    return extra


def _extract_pronunciations(
    soup: BeautifulSoup,
    *,
    full_text: str,
    selectors: Iterable[str],
) -> list[DictionaryPronunciation]:
    candidates: list[str] = []
    for tag in _select_all_unique(soup, selectors):
        text = _clean_text(tag.get_text(" ", strip=True))
        if text:
            candidates.append(text)
    candidates.append(full_text[:500])

    values: list[str] = []
    for text in candidates:
        for match in _SLASH_PRON_RE.finditer(text):
            value = _normalize_pronunciation(match.group(1))
            if _looks_like_pronunciation(value):
                values.append(value)
        for match in _BRACKET_PRON_RE.finditer(text):
            value = _normalize_pronunciation(match.group(1))
            if _looks_like_pronunciation(value):
                values.append(value)

    pronunciations: list[DictionaryPronunciation] = []
    seen: set[str] = set()
    for value in values:
        key = value.lower()
        if key in seen:
            continue
        seen.add(key)
        pronunciations.append(DictionaryPronunciation(value=value, system="ipa"))
        if len(pronunciations) >= 4:
            break
    return pronunciations


def _extract_forms(
    soup: BeautifulSoup,
    selectors: Iterable[str],
) -> list[DictionaryForm]:
    forms: list[DictionaryForm] = []
    seen: set[str] = set()
    for tag in _select_all_unique(soup, selectors):
        text = _clean_text(tag.get_text(" ", strip=True))
        if not text:
            continue
        for value in _split_form_candidates(text):
            key = value.lower()
            if key in seen:
                continue
            seen.add(key)
            forms.append(DictionaryForm(form=value))
            if len(forms) >= _MAX_FORMS:
                return forms
    return forms


def _extract_phrases(
    container: Tag | BeautifulSoup,
    selectors: Iterable[str],
    *,
    phrase_type: str,
) -> list[DictionaryPhrase]:
    phrases: list[DictionaryPhrase] = []
    seen: set[str] = set()
    for tag in _select_all_unique(container, selectors):
        text = _clean_text(tag.get_text(" ", strip=True))
        if not text or len(text) > 120:
            continue
        key = text.lower()
        if key in seen:
            continue
        seen.add(key)
        resolved_type = "idiom" if _class_contains(tag, "idiom") else phrase_type
        phrases.append(
            DictionaryPhrase(
                phrase=text,
                type=resolved_type,  # type: ignore[arg-type]
            )
        )
        if len(phrases) >= _MAX_PHRASES:
            break
    return phrases


def _definition_text_and_translation(tag: Tag) -> tuple[str, str | None]:
    direct_translation = _first_selector_text(
        tag,
        (
            ".C1_text_blue",
            ".mw_zh",
            ".cn_txt",
            ".sense-dt-def-trans",
            ".def_cn",
            ".OALECD_tx",
        ),
    )
    if not direct_translation and _class_contains(tag, "sense-dt-def-ex"):
        direct_translation = _next_sibling_text(tag, ".sense-dt-def-trans")
    text = _text_without_selectors(
        tag,
        (
            ".mw_zh",
            ".cn_txt",
            ".sense-dt-def-trans",
            ".def_cn",
            ".C1_text_blue",
            ".C1_item_number",
            ".C2_item_number",
            ".C1_explanation_label",
            ".C2_explanation_label",
        ),
    )
    if not text:
        text = _clean_text(tag.get_text(" ", strip=True))
    if not direct_translation:
        text, direct_translation = _split_cjk_tail(text)
    return _strip_definition_prefix(text), _clean_text(direct_translation) or None


def _example_text_and_translation(tag: Tag) -> tuple[str, str | None]:
    explicit_text = _first_selector_text(
        tag,
        (
            ".cont-exam-ex",
            ".english",
            ".vi_content",
            ".x",
            ".unx",
            ".C1_sentence_en",
            ".C2_example_sentence",
            ".exa",
        ),
    )
    translation = _first_selector_text(
        tag,
        (
            ".C1_sentence_cn",
            ".cont-exam-trans",
            ".cn_txt",
            ".mw_zh",
            ".phrase-exam-trans",
        ),
    )
    text = explicit_text or _text_without_selectors(
        tag,
        (
            ".cont-exam-trans",
            ".C1_sentence_cn",
            ".cn_txt",
            ".mw_zh",
            ".speaker",
            ".fa",
        ),
    )
    if not translation:
        text, translation = _split_cjk_tail(text)
    return _strip_example_prefix(text), _clean_text(translation) or None


def _select_all_unique(
    container: Tag | BeautifulSoup,
    selectors: Iterable[str],
) -> list[Tag]:
    selected: list[Tag] = []
    seen: set[int] = set()
    for selector in selectors:
        try:
            matches = container.select(selector)
        except Exception:
            continue
        for tag in matches:
            marker = id(tag)
            if marker in seen:
                continue
            seen.add(marker)
            selected.append(tag)
    return selected


def _first_selector_text(
    container: Tag | BeautifulSoup,
    selectors: Iterable[str],
) -> str | None:
    for selector in selectors:
        tag = container.select_one(selector)
        if tag is None:
            continue
        text = _clean_text(tag.get_text(" ", strip=True))
        if text:
            return text
    return None


def _next_sibling_text(tag: Tag, selector: str) -> str | None:
    sibling = tag.find_next_sibling()
    while isinstance(sibling, Tag):
        try:
            if sibling in tag.parent.select(selector):  # type: ignore[union-attr]
                text = _clean_text(sibling.get_text(" ", strip=True))
                if text:
                    return text
        except Exception:
            return None
        sibling = sibling.find_next_sibling()
    return None


def _text_without_selectors(tag: Tag, selectors: Iterable[str]) -> str:
    clone = BeautifulSoup(str(tag), "lxml")
    for selector in selectors:
        for nested in clone.select(selector):
            nested.decompose()
    return _clean_text(clone.get_text(" ", strip=True))


def _nearest_pos_label(tag: Tag) -> str | None:
    current: Tag | None = tag
    while current is not None:
        previous = current.find_previous(class_="sense-pos")
        if previous is not None:
            text = _clean_text(previous.get_text(" ", strip=True))
            if text:
                return text
        current = current.parent if isinstance(current.parent, Tag) else None
    return None


def _looks_like_olcc(soup: BeautifulSoup) -> bool:
    if soup.select_one(".olcc"):
        return True
    return any(
        "olcc.css" in str(link.get("href") or "").lower()
        for link in soup.find_all("link")
    )


def _extract_olcc_collins_senses(soup: BeautifulSoup) -> list[DictionarySense]:
    senses: list[DictionarySense] = []
    for block in soup.select(".collins_en_cn"):
        header = block.find("div")
        if header is None:
            continue
        definition, translation, grammar = _olcc_collins_header_parts(header)
        if not definition:
            continue
        examples = _olcc_collins_examples(block)
        senses.append(
            DictionarySense(
                definitions=[
                    DictionaryDefinition(
                        text=definition,
                        translations=translations_for(translation, language="zh"),
                        language="en",
                    )
                ],
                examples=examples,
                grammar=grammar,
            )
        )
    return senses


def _olcc_collins_header_parts(header: Tag) -> tuple[str, str | None, str | None]:
    translation: str | None = None
    grammar_parts: list[str] = []
    clone = BeautifulSoup(str(header), "lxml")
    for tag in clone.find_all(True):
        if tag.parent is None or tag.attrs is None:
            continue
        if str(tag.get("id") or "").startswith("word_gram"):
            grammar_parts.append(_clean_text(tag.get_text(" ", strip=True)))
            tag.decompose()
            continue
        if _tag_color_value(tag) == "#666666":
            tag.decompose()
            continue
        if translation is None and _tag_color_value(tag) == "#0077cf":
            translation = _clean_text(tag.get_text(" ", strip=True))
            tag.decompose()
    definition = _clean_text(clone.get_text(" ", strip=True))
    if not translation:
        definition, translation = _split_cjk_tail(definition)
    return (
        _strip_definition_prefix(definition),
        _clean_text(translation) or None,
        _clean_text(" ".join(grammar_parts)) or None,
    )


def _olcc_collins_examples(block: Tag) -> list[DictionaryExample]:
    examples: list[DictionaryExample] = []
    seen: set[str] = set()
    for tag in block.find_all(True):
        if not _is_olcc_example_tag(tag):
            continue
        text = _clean_text(tag.get_text(" ", strip=True))
        if not text:
            continue
        translation = None
        sibling = tag.find_next_sibling()
        while isinstance(sibling, Tag):
            if _is_olcc_example_translation_tag(sibling):
                translation = _clean_text(sibling.get_text(" ", strip=True)) or None
                break
            if _is_olcc_example_tag(sibling):
                break
            sibling = sibling.find_next_sibling()
        key = text.lower()
        if key in seen:
            continue
        seen.add(key)
        examples.append(
            DictionaryExample(
                text=text, translations=translations_for(translation, language="zh")
            )
        )
        if len(examples) >= _MAX_EXAMPLES:
            break
    return examples


def _sense_dedupe_key(sense: DictionarySense) -> tuple[str, str | None, str]:
    return (
        "|".join(definition.text.lower() for definition in sense.definitions),
        "|".join(
            "|".join(
                item.language + ":" + item.text.lower()
                for item in definition.translations
            )
            for definition in sense.definitions
        )
        or None,
        "|".join(example.text.lower() for example in sense.examples),
    )


def _is_numbered_sense_marker(tag: Tag) -> bool:
    if tag.name != "b":
        return False
    return bool(re.fullmatch(r"\d+\.\s*", _clean_text(tag.get_text(" ", strip=True))))


def _iter_olcc_sense_nodes(marker: Tag):
    node = marker.next_sibling
    while node is not None:
        if isinstance(node, Tag):
            if _is_numbered_sense_marker(node):
                break
            if node.name == "a" and node.get("name"):
                break
            if node.name == "cite":
                break
        yield node
        node = node.next_sibling


def _is_olcc_translation_tag(tag: Tag) -> bool:
    color = _tag_color_value(tag)
    return tag.name == "font" and color in {"navy", "#000080"}


def _is_olcc_example_tag(tag: Tag) -> bool:
    color = _tag_color_value(tag)
    return color in {"#008080", "rgb(0,128,128)", "teal"}


def _is_olcc_example_translation_tag(tag: Tag) -> bool:
    color = _tag_color_value(tag)
    return color in {"grey", "gray", "#808080", "rgb(128,128,128)"}


def _looks_like_grammar_label(tag: Tag) -> bool:
    text = _clean_text(tag.get_text(" ", strip=True))
    if not text or len(text) > 30:
        return False
    return bool(re.fullmatch(r"[\[\]\sA-Z;/]+", text))


def _tag_color_value(tag: Tag) -> str:
    color = str(tag.get("color") or "").strip().lower()
    if color:
        return color.replace(" ", "")
    style = str(tag.get("style") or "").strip().lower()
    match = re.search(r"color\s*:\s*([^;]+)", style)
    if not match:
        return ""
    return match.group(1).strip().replace(" ", "")


def _split_cjk_tail(text: str) -> tuple[str, str | None]:
    text = _clean_text(text)
    if not text:
        return "", None
    match = _CJK_RE.search(text)
    if not match:
        return text, None
    prefix = _clean_text(text[: match.start()].rstrip(":;,. "))
    suffix = _clean_text(text[match.start() :].lstrip(":;,. "))
    if prefix and suffix:
        return prefix, suffix
    return text, None


def _strip_definition_prefix(text: str) -> str:
    value = _clean_text(text)
    value = re.sub(r"^\d+[.)]?\s*", "", value)
    value = re.sub(r"^[a-z]\s*:\s*", "", value, flags=re.IGNORECASE)
    value = re.sub(r"^\[[^\]]+\]\s*", "", value)
    return _clean_text(value.lstrip(":; "))


def _strip_example_prefix(text: str) -> str:
    value = _clean_text(text)
    value = value.removeprefix("\u2022").strip()
    return _clean_text(value)


def _normalize_pronunciation(value: str) -> str:
    return _clean_text(value.replace(" / ", "/").replace("  ", " "))


def _looks_like_pronunciation(value: str) -> bool:
    if not value or len(value) > 80:
        return False
    if _CJK_RE.search(value):
        return False
    return bool(_PRON_MARKERS_RE.search(value))


def _is_cjk_only(value: str) -> bool:
    text = _clean_text(value)
    return bool(text and _CJK_RE.search(text) and not re.search(r"[A-Za-z]", text))


def _split_form_candidates(text: str) -> list[str]:
    text = _clean_text(text)
    if not text or len(text) > 200:
        return []
    pieces = re.split(r"\s*[;,]\s*|\s{2,}", text)
    return [
        piece
        for piece in (_clean_text(item) for item in pieces)
        if piece and len(piece) <= 60 and not piece.startswith("[")
    ]


def _class_contains(tag: Tag, needle: str) -> bool:
    classes = tag.get("class")
    if not isinstance(classes, list):
        return False
    return any(needle in str(item).lower() for item in classes)


def _has_structured_content(entry: DictionaryEntry) -> bool:
    return any(
        (
            entry.pronunciations,
            entry.forms,
            entry.senses,
            entry.definitions,
            entry.examples,
            entry.phrases,
            entry.idioms,
            entry.collocations,
        )
    )


def _clean_text(value: object) -> str:
    return _WHITESPACE_RE.sub(" ", str(value or "")).strip()
