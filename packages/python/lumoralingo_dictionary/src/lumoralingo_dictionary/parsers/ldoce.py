"""
LDOCE Dictionary Parser - Extracts structured data from Longman LDOCE6++ HTML.

This parser is specifically designed for LDOCE6++ En-Cn V2-19 V2.mdx format.
"""

import re
import logging
import hashlib
from typing import List, Optional, Tuple
from bs4 import BeautifulSoup, Tag

from lumoralingo_dictionary.runtime.cache import BoundedResultCache
from lumoralingo_dictionary.schemas.ldoce import (
    LDOCEAudio,
    LDOCEExample,
    LDOCECollocation,
    LDOCESense,
    LDOCEPhrasalVerb,
    LDOCEEntry,
    LDOCEWord,
    LDOCEEtymology,
    LDOCEVerbForm,
    LDOCEVerbTable,
    LDOCEExtraExample,
    LDOCEThesaurusEntry,
    LDOCEThesaurus,
)

logger = logging.getLogger(__name__)

# ========== PERFORMANCE LIMITS ==========
# High-frequency words like "on" have 40+ senses and 100+ examples.
# Truncating to reasonable limits reduces response from 2.1MB to ~100KB.
MAX_SENSES_PER_ENTRY = 10
MAX_EXAMPLES_PER_SENSE = 3
MAX_COLLOCATIONS_PER_ENTRY = 10
MAX_PHRASAL_VERBS = 10
MAX_THESAURUS_ENTRIES = 10
MAX_THESAURUS_WORD_SETS = 20
MAX_THESAURUS_EXAMPLES = 3


class LDOCEParser:
    """
    Parser for LDOCE6++ dictionary HTML.

    Extracts structured data including:
    - Headword, pronunciations (BrE/AmE), audio
    - Parts of speech with multiple entries
    - Senses with definitions, examples, translations
    - Collocations and phrasal verbs
    - Word origin (etymology)
    - Verb conjugation tables
    - Extra examples from other dictionaries/corpus
    - Thesaurus entries and word sets
    """

    # ========== LRU CACHE ==========
    # Cache parsed results to avoid re-parsing the same HTML.
    # Key: (hash of HTML, word)
    # Value: LDOCEWord model
    _cache_max_size: int = 500
    _parse_cache = BoundedResultCache(max_size=_cache_max_size)

    def __init__(
        self,
        *,
        max_senses_per_entry: int | None = MAX_SENSES_PER_ENTRY,
        max_examples_per_sense: int | None = MAX_EXAMPLES_PER_SENSE,
        max_collocations_per_entry: int | None = MAX_COLLOCATIONS_PER_ENTRY,
        max_phrasal_verbs: int | None = MAX_PHRASAL_VERBS,
        max_thesaurus_entries: int | None = MAX_THESAURUS_ENTRIES,
        max_thesaurus_word_sets: int | None = MAX_THESAURUS_WORD_SETS,
        max_thesaurus_examples: int | None = MAX_THESAURUS_EXAMPLES,
    ):
        self.max_senses_per_entry = max_senses_per_entry
        self.max_examples_per_sense = max_examples_per_sense
        self.max_collocations_per_entry = max_collocations_per_entry
        self.max_phrasal_verbs = max_phrasal_verbs
        self.max_thesaurus_entries = max_thesaurus_entries
        self.max_thesaurus_word_sets = max_thesaurus_word_sets
        self.max_thesaurus_examples = max_thesaurus_examples
        self._cache_scope = (
            max_senses_per_entry,
            max_examples_per_sense,
            max_collocations_per_entry,
            max_phrasal_verbs,
            max_thesaurus_entries,
            max_thesaurus_word_sets,
            max_thesaurus_examples,
        )

    @staticmethod
    def _find_first_by_class(
        container: Tag | BeautifulSoup, tag_name: str, class_name: str
    ) -> Optional[Tag]:
        return container.find(tag_name, class_=class_name)

    @staticmethod
    def _find_all_by_class(
        container: Tag | BeautifulSoup, tag_name: str, class_name: str
    ) -> List[Tag]:
        return container.find_all(tag_name, class_=class_name)

    @staticmethod
    def _find_first_with_classes(
        container: Tag | BeautifulSoup, tag_name: str, *class_names: str
    ) -> Optional[Tag]:
        for tag in container.find_all(tag_name):
            classes = tag.get("class", [])
            if all(class_name in classes for class_name in class_names):
                return tag
        return None

    @staticmethod
    def _build_popup_index(buttons_container: Tag) -> dict[str, Tag]:
        popup_index: dict[str, Tag] = {}
        pending_button: str | None = None

        for child in buttons_container.children:
            if not isinstance(child, Tag):
                continue

            classes = child.get("class", [])
            if child.name == "span" and "popup-button" in classes:
                pending_button = child.get_text(strip=True).lower()
                continue

            if (
                pending_button
                and child.name == "div"
                and "at-link" in classes
                and pending_button not in popup_index
            ):
                popup_index[pending_button] = child
                pending_button = None

        return popup_index

    @staticmethod
    def _get_popup_content(
        popup_index: dict[str, Tag], button_text: str
    ) -> Optional[Tag]:
        target = button_text.lower()
        for key, value in popup_index.items():
            if target in key:
                return value
        return None

    def parse(self, html: str, word: str) -> LDOCEWord:
        """
        Parse LDOCE HTML and return structured data.

        Args:
            html: Raw HTML from LDOCE MDX
            word: The word being looked up
        Returns:
            LDOCEWord with parsed entries
        """
        if not html or not html.strip():
            return LDOCEWord(word=word, found=False)

        # Handle redirect entries
        if html.strip().startswith("@@@LINK="):
            return LDOCEWord(word=word, found=False)

        # Check cache (use hash of HTML as key to save memory)
        cache_key = (
            hashlib.md5(html.encode()).hexdigest(),
            word.lower(),
            self._cache_scope,
        )
        if cache_key in self._parse_cache:
            return self._parse_cache[cache_key]

        try:
            # Use lxml parser for ~5-10x faster parsing
            soup = BeautifulSoup(html, "lxml")

            # Find all entry containers (there may be multiple: verb, noun, etc.)
            entries = self._parse_all_entries(soup)

            if not entries:
                result = LDOCEWord(word=word, found=False)
            else:
                result = LDOCEWord(
                    word=word,
                    found=True,
                    entries=entries,
                )

            # Add to cache (with simple eviction if too large)
            self._parse_cache.set(cache_key, result)

            return result

        except Exception as e:
            logger.error(f"Error parsing LDOCE HTML for '{word}': {e}")
            return LDOCEWord(word=word, found=False)

    def _parse_all_entries(self, soup: BeautifulSoup) -> List[LDOCEEntry]:
        """Parse all entries (one per part of speech)."""
        entries = []

        # LDOCE uses span.entry for each entry
        entry_elements = self._find_all_by_class(soup, "span", "entry")

        for entry_elem in entry_elements:
            entry = self._parse_entry(entry_elem)
            if entry:
                entries.append(entry)

        return entries

    def _parse_entry(self, entry_elem: Tag) -> Optional[LDOCEEntry]:
        """Parse a single entry container."""
        # Entry head contains headword, pronunciation, POS
        entryhead = self._find_first_by_class(entry_elem, "span", "entryhead")
        if not entryhead:
            return None

        # Headword
        hwd_elem = self._find_first_by_class(entryhead, "span", "hwd")
        headword = hwd_elem.get_text() if hwd_elem else ""
        headword = re.sub(r"\s+", " ", headword).strip()
        if not headword:
            return None

        # Hyphenation
        hyph_elem = self._find_first_by_class(entryhead, "span", "hyphenation")
        hyphenation = None
        if hyph_elem:
            hyphenation = hyph_elem.get_text()
            hyphenation = re.sub(r"\s+", " ", hyphenation).strip()

        # Homograph number (simmer1, simmer2)
        homnum_elem = self._find_first_by_class(entryhead, "span", "homnum")
        homnum = None
        if homnum_elem:
            try:
                homnum = int(homnum_elem.get_text(strip=True))
            except ValueError:
                pass

        # Part of speech
        pos_elem = self._find_first_by_class(entryhead, "span", "pos")
        pos = pos_elem.get_text() if pos_elem else None
        if pos:
            pos = re.sub(r"\s+", " ", pos).strip()

        # Inflections (e.g., plural grogs, past tense went)
        inflections = None
        infl_elem = self._find_first_by_class(entryhead, "span", "inflections")
        if infl_elem:
            inflections = infl_elem.get_text()
            inflections = re.sub(r"\s+", " ", inflections).strip()

        # Entry-level grammar (e.g., [transitive] for verbs)
        # This is used as fallback when senses don't have their own grammar
        entry_gram_elem = self._find_first_by_class(entryhead, "span", "gram")
        entry_grammar = None
        if entry_gram_elem:
            entry_grammar = entry_gram_elem.get_text()
            entry_grammar = re.sub(r"\s+", " ", entry_grammar).strip()

        # Pronunciation
        pron, pron_ame = self._extract_pronunciation(entryhead)

        # Audio URLs
        audio = self._extract_audio(entryhead)

        # Senses (pass entry-level grammar as default)
        senses = self._extract_senses(entry_elem, default_grammar=entry_grammar)

        # Phrasal verbs
        phrasal_verbs = self._extract_phrasal_verbs(entry_elem)

        # ========== EXTENDED DATA ==========
        # These are extracted from the .buttons popup sections
        buttons_container = self._find_first_by_class(entryhead, "span", "buttons")
        popup_index = self._build_popup_index(buttons_container) if buttons_container else {}

        # Etymology (Word Origin)
        etymology = self._extract_etymology(
            self._get_popup_content(popup_index, "Word Origin")
        )

        # Verb Table
        verb_table = self._extract_verb_table(
            self._get_popup_content(popup_index, "Verb Table")
        )

        # Extra Examples
        extra_examples = self._extract_extra_examples(
            self._get_popup_content(popup_index, "Examples")
        )

        # Thesaurus
        thesaurus = self._extract_thesaurus(
            self._get_popup_content(popup_index, "Thesaurus")
        )

        # Collocations (from popup, not from senses)
        collocations = self._extract_popup_collocations(
            self._get_popup_content(popup_index, "Collocations")
        )

        return LDOCEEntry(
            headword=headword,
            hyphenation=hyphenation,
            homnum=homnum,
            pronunciation=pron,
            pronunciation_ame=pron_ame,
            part_of_speech=pos,
            inflections=inflections,
            audio=audio,
            senses=senses,
            phrasal_verbs=phrasal_verbs,
            etymology=etymology,
            verb_table=verb_table,
            extra_examples=extra_examples,
            thesaurus=thesaurus,
            collocations=collocations,
        )

    def _extract_pronunciation(
        self, container: Tag
    ) -> Tuple[Optional[str], Optional[str]]:
        """Extract main and American English pronunciation."""
        pron = None
        pron_ame = None

        # Main pronunciation
        pron_elem = self._find_first_by_class(container, "span", "pron")
        if pron_elem:
            pron = pron_elem.get_text()
            pron = re.sub(r"\s+", " ", pron).strip()

        # American variant
        ame_elem = self._find_first_by_class(container, "span", "amevarpron")
        if ame_elem:
            pron_ame_text = ame_elem.get_text()
            pron_ame_text = re.sub(r"\s+", " ", pron_ame_text).strip()
            # Clean up (remove leading $ symbols)
            pron_ame = re.sub(r"^[\$\s]+", "", pron_ame_text)

        return pron, pron_ame

    def _extract_audio(self, container: Tag) -> Optional[LDOCEAudio]:
        """Extract audio URLs from the entry head."""
        bre_url = None
        ame_url = None

        # Find all audio links
        for a_tag in container.find_all(
            "a", href=lambda href: href and href.startswith("sound://")
        ):
            href = a_tag.get("href", "")
            img = a_tag.find("img")

            if img:
                src = img.get("src", "")
                # British English: spkr_r.png (red)
                # American English: spkr_b.png (blue)
                if "spkr_r" in src and not bre_url:
                    bre_url = self._make_audio_url(href)
                elif "spkr_b" in src and not ame_url:
                    ame_url = self._make_audio_url(href)

        if bre_url or ame_url:
            return LDOCEAudio(bre_url=bre_url, ame_url=ame_url)
        return None

    def _extract_senses(
        self, entry_elem: Tag, default_grammar: Optional[str] = None
    ) -> List[LDOCESense]:
        """Extract all senses from an entry.

        Args:
            entry_elem: The entry element containing senses
            default_grammar: Entry-level grammar to use when sense has no grammar
        """
        senses = []

        # Direct child senses (not inside phrasal verb entries)
        for sense_elem in self._find_all_by_class(entry_elem, "span", "sense"):
            # Skip senses inside phrasal verb entries
            parent = sense_elem.find_parent("span", class_="phrvbentry")
            if parent:
                continue

            sense = self._parse_sense(sense_elem, default_grammar=default_grammar)
            if sense:
                senses.append(sense)

        return self._limit_items(
            senses,
            self.max_senses_per_entry,
        )  # Performance: limit senses

    def _parse_sense(
        self, sense_elem: Tag, default_grammar: Optional[str] = None
    ) -> Optional[LDOCESense]:
        """Parse a single sense element.

        Args:
            sense_elem: The sense element to parse
            default_grammar: Entry-level grammar to use as fallback
        """
        # Sense number
        sensenum_elem = self._find_first_by_class(sense_elem, "span", "sensenum")
        index = 1
        if sensenum_elem:
            try:
                index = int(sensenum_elem.get_text(strip=True))
            except ValueError:
                pass

        # Grammar: prefer sense-level, fallback to entry-level
        gram_elem = self._find_first_by_class(sense_elem, "span", "gram")
        grammar = gram_elem.get_text() if gram_elem else default_grammar
        if grammar and gram_elem:
            grammar = re.sub(r"\s+", " ", grammar).strip()

        # Definition (English and Chinese)
        definition, definition_cn = self._extract_definition(sense_elem)

        if not definition:
            return None

        # Examples
        examples = self._extract_examples(sense_elem)

        # Collocations from this sense
        collocations = self._extract_collocations(sense_elem)

        return LDOCESense(
            index=index,
            definition=definition,
            definition_cn=definition_cn,
            grammar=grammar,
            examples=examples,
            collocations=collocations,
        )

    def _extract_definition(self, container: Tag) -> Tuple[str, Optional[str]]:
        """Extract English and Chinese definition from a sense."""
        definition = ""
        definition_cn = None

        def_elem = self._find_first_by_class(container, "span", "def")
        if def_elem:
            # Chinese translation is in <tran> tag
            tran_elem = def_elem.find("tran")
            if tran_elem:
                definition_cn = tran_elem.get_text(strip=True)

            # English definition
            en_elem = def_elem.find("en")
            if en_elem:
                definition = en_elem.get_text()
                # Clean up spaces: collapse multiple, and ensure standard spacing
                definition = re.sub(r"\s+", " ", definition).strip()
            else:
                # Fallback: if no <en> tag, get text directly from .def
                # We must exclude <tran> tag content if it exists
                text_parts = []
                for child in def_elem.children:
                    if child.name == "tran":
                        continue
                    if hasattr(child, "get_text"):
                        text_parts.append(child.get_text(strip=True))
                    else:
                        text_parts.append(str(child).strip())

                definition = " ".join(part for part in text_parts if part)

        return definition, definition_cn

    def _extract_examples(self, container: Tag) -> List[LDOCEExample]:
        """Extract example sentences from a container."""
        examples = []

        # Direct examples in .example spans
        for example_elem in self._find_all_by_class(container, "span", "example"):
            example = self._parse_example(example_elem)
            if example:
                examples.append(example)

        # Also check gramexa spans (grammar examples with patterns)
        for gramexa in self._find_all_by_class(container, "span", "gramexa"):
            for example_elem in self._find_all_by_class(gramexa, "span", "example"):
                example = self._parse_example(example_elem)
                if example:
                    examples.append(example)

        return self._limit_items(
            examples,
            self.max_examples_per_sense,
        )  # Performance: limit examples

    def _parse_example(self, example_elem: Tag) -> Optional[LDOCEExample]:
        """Parse a single example element."""
        # English text is in <exaen> tag
        exaen = example_elem.find("exaen")
        text = ""
        audio_url = None

        if exaen:
            # Get audio if present
            audio_link = exaen.find(
                "a", href=lambda href: href and href.startswith("sound://")
            )
            if audio_link:
                audio_url = self._make_audio_url(audio_link.get("href", ""))

            # Get text (excluding the audio icon)
            text = exaen.get_text()
            # Remove any speaker icon artifacts
            text = re.sub(r"^[\s\ue000-\uf8ff]+", "", text)
            text = re.sub(r"\s+", " ", text).strip()
        else:
            # Fallback: get direct text
            text = example_elem.get_text()
            text = re.sub(r"\s+", " ", text).strip()

        if not text or len(text) < 5:
            return None

        # Chinese translation is in <example> tag (inside the span.example)
        translation = None
        trans_elem = example_elem.find("example")
        if trans_elem:
            translation = trans_elem.get_text(strip=True)

        return LDOCEExample(text=text, translation=translation, audio_url=audio_url)

    def _extract_collocations(self, sense_elem: Tag) -> List[LDOCECollocation]:
        """Extract collocations from a sense."""
        collocations = []

        # Look for collocation patterns
        for colloc_elem in self._find_all_by_class(sense_elem, "span", "collocate"):
            pattern_elem = self._find_first_by_class(colloc_elem, "span", "colloc")
            if not pattern_elem:
                continue

            pattern = pattern_elem.get_text(strip=True)
            if not pattern:
                continue

            # Get examples for this collocation
            examples = []
            content_div = self._find_first_by_class(colloc_elem, "div", "content")
            if content_div:
                for example_elem in self._find_all_by_class(
                    content_div, "span", "example"
                ):
                    example = self._parse_collocation_example(example_elem)
                    if example:
                        examples.append(example)

            collocations.append(LDOCECollocation(pattern=pattern, examples=examples))

        return collocations

    def _parse_collocation_example(self, example_elem: Tag) -> Optional[LDOCEExample]:
        """Parse a collocation example (simpler structure)."""
        # Use separator=' ' to preserve spaces between HTML tags
        text = example_elem.get_text()
        # Normalize: remove leading bullet, collapse multiple spaces, strip edges
        text = re.sub(r"^[·•\s]+", "", text)
        text = re.sub(r"\s+", " ", text).strip()

        if not text or len(text) < 5:
            return None

        return LDOCEExample(text=text, translation=None)

    def _extract_phrasal_verbs(self, entry_elem: Tag) -> List[LDOCEPhrasalVerb]:
        """Extract phrasal verbs from an entry."""
        phrasal_verbs = []

        for pv_elem in self._find_all_by_class(entry_elem, "span", "phrvbentry"):
            pv = self._parse_phrasal_verb(pv_elem)
            if pv:
                phrasal_verbs.append(pv)

        return self._limit_items(
            phrasal_verbs,
            self.max_phrasal_verbs,
        )  # Performance: limit phrasal verbs

    def _parse_phrasal_verb(self, pv_elem: Tag) -> Optional[LDOCEPhrasalVerb]:
        """Parse a phrasal verb entry."""
        # Phrasal verb headword
        hwd_elem = self._find_first_by_class(pv_elem, "span", "phrvbhwd")
        if not hwd_elem:
            return None

        phrase = hwd_elem.get_text(strip=True)
        if not phrase:
            return None

        # Find the sense inside the phrasal verb
        sense_elem = self._find_first_by_class(pv_elem, "span", "sense")
        if not sense_elem:
            return None

        definition, definition_cn = self._extract_definition(sense_elem)

        if not definition:
            return None

        # Examples
        examples = self._extract_examples(sense_elem)

        return LDOCEPhrasalVerb(
            phrase=phrase,
            definition=definition,
            definition_cn=definition_cn,
            examples=examples,
        )

    def _make_audio_url(self, sound_url: str) -> str:
        """Convert sound:// URL to API URL."""
        # sound://hwd/bre/6/simmer_n0205.mp3 -> /dict/resource?path=hwd/bre/6/simmer_n0205.mp3
        path = sound_url.replace("sound://", "")
        return f"/dict/resource?path={path}"

    # ========== EXTENDED DATA EXTRACTION ==========

    def _extract_etymology(self, at_link: Optional[Tag]) -> Optional[LDOCEEtymology]:
        """Extract word origin/etymology from Word Origin popup."""
        if not at_link:
            return None

        century = None
        origin = None
        meaning = None
        note = None

        # Find etymsense which contains the main content
        etymsense = self._find_first_by_class(at_link, "span", "etymsense")
        if etymsense:
            # Century
            century_elem = self._find_first_by_class(etymsense, "span", "etymcentury")
            if century_elem:
                century = century_elem.get_text(strip=True)

            # Origin word
            origin_elem = self._find_first_by_class(etymsense, "span", "etymorigin")
            if origin_elem:
                origin = origin_elem.get_text(strip=True)

            # Original meaning
            meaning_elem = self._find_first_by_class(etymsense, "span", "etymtran")
            if meaning_elem:
                meaning = meaning_elem.get_text(strip=True)

            # Additional note (text after the known elements)
            full_text = etymsense.get_text(strip=True)
            # Extract note by removing known parts
            for elem in [century_elem, origin_elem, meaning_elem]:
                if elem:
                    full_text = full_text.replace(elem.get_text(strip=True), "")
            note_text = full_text.strip(" ,")
            if note_text and len(note_text) > 3:
                note = note_text

        if century or origin or meaning:
            return LDOCEEtymology(
                century=century, origin=origin, meaning=meaning, note=note
            )
        return None

    def _extract_verb_table(self, at_link: Optional[Tag]) -> Optional[LDOCEVerbTable]:
        """Extract verb conjugation table from Verb Table popup."""
        if not at_link:
            return None

        verbtable = at_link.find(class_="verbtable")
        if not verbtable:
            return None

        # Get lemma
        lemma_elem = verbtable.find(class_="lemma")
        lemma = lemma_elem.get_text(strip=True) if lemma_elem else ""
        if not lemma:
            return None

        simple_forms = []
        continuous_forms = []

        # Process each table (Simple Form, Continuous Form)
        tables = verbtable.find_all("table")
        for table in tables:
            header = table.find("td", class_="header")
            is_continuous = header and "Continuous" in header.get_text()

            current_tense = ""
            for row in table.find_all("tr"):
                cells = row.find_all("td")
                if len(cells) < 2:
                    continue

                # Check if this row has a tense name
                col1 = cells[0] if len(cells) > 0 else None
                if (
                    col1
                    and col1.get("class", []) == ["col1"]
                    and col1.get_text(strip=True)
                ):
                    current_tense = col1.get_text(strip=True)

                # Skip header rows
                if cells[0].get("class", []) == ["header"]:
                    continue

                # Get person and form
                person = cells[1].get_text(strip=True) if len(cells) > 1 else ""

                # Get verb form (last cell)
                form_elem = row.find(class_="verb_form")
                aux_elem = row.find(class_="aux")

                if form_elem:
                    form = form_elem.get_text(strip=True)
                    auxiliary = aux_elem.get_text(strip=True) if aux_elem else None

                    verb_form = LDOCEVerbForm(
                        tense=current_tense,
                        person=person,
                        form=form,
                        auxiliary=auxiliary,
                    )

                    if is_continuous:
                        continuous_forms.append(verb_form)
                    else:
                        simple_forms.append(verb_form)

        if simple_forms or continuous_forms:
            return LDOCEVerbTable(
                lemma=lemma,
                simple_forms=simple_forms,
                continuous_forms=continuous_forms,
            )
        return None

    def _extract_extra_examples(self, at_link: Optional[Tag]) -> List[LDOCEExtraExample]:
        """Extract examples from other dictionaries and corpus."""
        if not at_link:
            return []

        extra_examples = []
        current_source = "OTHER_DICTIONARIES"

        # Look for headers that indicate source
        for elem in at_link.children:
            if hasattr(elem, "get_text"):
                text = elem.get_text(strip=True)
                if "FROM THE CORPUS" in text:
                    current_source = "CORPUS"
                elif "FROM OTHER DICTIONARIES" in text:
                    current_source = "OTHER_DICTIONARIES"

        # Get examples from ul.exas
        for ul in self._find_all_by_class(at_link, "ul", "exas"):
            # Check header before this ul
            header = ul.find_previous_sibling("span", class_="entry")
            if header:
                header_text = header.get_text(strip=True)
                if "CORPUS" in header_text:
                    current_source = "CORPUS"
                else:
                    current_source = "OTHER_DICTIONARIES"

            for li in ul.find_all("li"):
                # Use separator=' ' to preserve spaces between HTML tags
                text = li.get_text()
                # Normalize: collapse multiple spaces, strip edges
                text = re.sub(r"\s+", " ", text).strip()
                if text and len(text) > 5:
                    extra_examples.append(
                        LDOCEExtraExample(text=text, source=current_source)
                    )

        return extra_examples

    def _extract_thesaurus(self, at_link: Optional[Tag]) -> Optional[LDOCEThesaurus]:
        """Extract thesaurus entries and word sets."""
        if not at_link:
            return None

        topic = None
        entries = []
        word_sets = []

        # Get topic from secheading
        secheading = self._find_first_by_class(at_link, "span", "secheading")
        if secheading:
            topic = secheading.get_text(strip=True)

        # Get thesaurus entries
        for exponent in self._find_all_by_class(at_link, "span", "exponent"):
            word_elem = self._find_first_with_classes(exponent, "span", "exp", "display")
            if not word_elem:
                continue

            word = word_elem.get_text(strip=True)

            # Get definition
            content = self._find_first_by_class(exponent, "div", "content")
            definition = None
            examples = []

            if content:
                def_elem = self._find_first_by_class(content, "span", "def")
                if def_elem:
                    definition = def_elem.get_text(strip=True)

                # Get examples
                for ex_elem in self._find_all_by_class(content, "span", "example"):
                    ex_text = ex_elem.get_text(strip=True)
                    # Remove bullet
                    ex_text = re.sub(r"^[·•\s]+", "", ex_text)
                    if ex_text:
                        examples.append(ex_text)

            entries.append(
                LDOCEThesaurusEntry(
                    word=word,
                    definition=definition,
                    examples=self._limit_items(
                        examples,
                        self.max_thesaurus_examples,
                    ),  # Limit examples
                )
            )

        # Get word sets
        for category in self._find_all_by_class(at_link, "span", "category"):
            ws_head = self._find_first_by_class(category, "span", "ws-head")
            if ws_head:
                # Get all words in this category
                content = self._find_first_by_class(category, "div", "content")
                if content:
                    for wswd in self._find_all_by_class(content, "span", "wswd"):
                        ws_word = wswd.get_text(strip=True)
                        # Remove POS info
                        ws_word = re.sub(
                            r",\s*(noun|verb|adjective|adverb)$", "", ws_word
                        )
                        if ws_word:
                            word_sets.append(ws_word)

        if topic or entries or word_sets:
            return LDOCEThesaurus(
                topic=topic,
                entries=self._limit_items(
                    entries,
                    self.max_thesaurus_entries,
                ),  # Limit entries
                word_sets=self._limit_items(
                    word_sets,
                    self.max_thesaurus_word_sets,
                ),  # Limit word sets
            )
        return None

    def _extract_popup_collocations(self, at_link: Optional[Tag]) -> List[LDOCECollocation]:
        """Extract collocations from Collocations popup."""
        if not at_link:
            return []

        collocations = []
        current_pos = None

        # Process sections (organized by part of speech)
        for section in self._find_all_by_class(at_link, "span", "section"):
            secheading = self._find_first_by_class(section, "span", "secheading")
            if secheading:
                current_pos = secheading.get_text(strip=True)

            for colloc_elem in self._find_all_by_class(section, "span", "collocate"):
                pattern_elem = self._find_first_with_classes(
                    colloc_elem, "span", "colloc", "collo"
                )
                if not pattern_elem:
                    continue

                pattern = pattern_elem.get_text(strip=True)
                if not pattern:
                    continue

                # Get examples
                examples = []
                content = self._find_first_by_class(colloc_elem, "div", "content")
                if content:
                    for ex_elem in self._find_all_by_class(content, "span", "example"):
                        # Use separator=' ' to preserve spaces between HTML tags (e.g., <span class="colloinexa">)
                        ex_text = ex_elem.get_text()
                        # Normalize: remove leading bullets, collapse multiple spaces, strip edges
                        ex_text = re.sub(r"^[·•\s]+", "", ex_text)
                        ex_text = re.sub(r"\s+", " ", ex_text).strip()
                        if ex_text and len(ex_text) > 5:
                            examples.append(
                                LDOCEExample(text=ex_text, translation=None)
                            )

                collocations.append(
                    LDOCECollocation(
                        pattern=pattern,
                        part_of_speech=current_pos,
                        examples=examples,  # All examples
                    )
                )

        # Also process .tail collocations (entry-based)
        for tail in self._find_all_by_class(at_link, "span", "tail"):
            for colloc_elem in self._find_all_by_class(tail, "span", "collocate"):
                pattern_elem = self._find_first_with_classes(
                    colloc_elem, "span", "colloc", "collo"
                )
                if not pattern_elem:
                    continue

                pattern = pattern_elem.get_text(strip=True)
                if not pattern:
                    continue

                # Get examples
                examples = []
                content = self._find_first_by_class(colloc_elem, "div", "content")
                if content:
                    for ex_elem in self._find_all_by_class(content, "span", "example"):
                        # Try to get exaen for better text
                        exaen = ex_elem.find("exaen")
                        if exaen:
                            # Use separator=' ' to preserve spaces between HTML tags
                            ex_text = exaen.get_text()
                        else:
                            ex_text = ex_elem.get_text()
                        # Normalize: remove leading bullets, collapse multiple spaces, strip edges
                        ex_text = re.sub(r"^[·•\s]+", "", ex_text)
                        ex_text = re.sub(r"\s+", " ", ex_text).strip()
                        if ex_text and len(ex_text) > 5:
                            trans_elem = ex_elem.find("example")
                            translation = (
                                trans_elem.get_text(strip=True) if trans_elem else None
                            )
                            examples.append(
                                LDOCEExample(text=ex_text, translation=translation)
                            )

                collocations.append(
                    LDOCECollocation(
                        pattern=pattern,
                        part_of_speech=None,
                        examples=examples,  # All examples
                    )
                )

        return self._limit_items(
            collocations,
            self.max_collocations_per_entry,
        )  # Performance: limit collocations

    @staticmethod
    def _limit_items(items: List, limit: int | None) -> List:
        return items if limit is None else items[:limit]


# Singleton instance
ldoce_parser = LDOCEParser()
