from __future__ import annotations

from typing import Any

from lumoralingo_dictionary.schemas.collins import (
    CollinsAudio,
    CollinsEntry,
    CollinsExample,
    CollinsInflection,
    CollinsSense,
    CollinsWord,
)
from lumoralingo_dictionary.schemas.entry import (
    DictionaryAudioRef,
    DictionaryDefinition,
    DictionaryEntry,
    DictionaryExample,
    DictionaryForm,
    DictionaryPhrase,
    DictionaryPronunciation,
    DictionaryRelatedTerm,
    DictionarySense,
)
from lumoralingo_dictionary.schemas.ldoce import (
    LDOCEAudio,
    LDOCECollocation,
    LDOCEEntry,
    LDOCEExample,
    LDOCEPhrasalVerb,
    LDOCESense,
    LDOCEWord,
)


def collins_word_to_entry(parsed: CollinsWord, *, source_id: str) -> DictionaryEntry | None:
    if not parsed.found or parsed.entry is None:
        return None

    entry = parsed.entry
    audio_refs = [
        ref for ref in (_collins_audio_ref(entry.audio_uk), _collins_audio_ref(entry.audio_us)) if ref
    ]
    pronunciations = []
    if entry.pronunciation_uk:
        pronunciations.append(
            DictionaryPronunciation(
                value=entry.pronunciation_uk,
                region="uk",
                system="ipa",
                audio=_collins_audio_ref(entry.audio_uk),
            )
        )
    if entry.pronunciation_us:
        pronunciations.append(
            DictionaryPronunciation(
                value=entry.pronunciation_us,
                region="us",
                system="ipa",
                audio=_collins_audio_ref(entry.audio_us),
            )
        )

    return DictionaryEntry(
        source_id=source_id,
        word=parsed.word,
        headword=entry.headword or parsed.word,
        pronunciations=pronunciations,
        audio=audio_refs,
        forms=[
            DictionaryForm(
                form=item.form,
                label=item.label,
                audio=_collins_audio_ref(item.audio),
            )
            for item in entry.inflections
        ],
        senses=[_collins_sense_to_entry_sense(item) for item in entry.senses],
        phrases=[
            DictionaryPhrase(phrase=phrase, type="phrasal_verb")
            for phrase in entry.phrasal_verbs
        ],
        metadata={
            "source_schema": "collins.v1",
            "collins_frequency": entry.frequency,
        },
    )


def entry_to_collins_word(entry: DictionaryEntry | None, *, word: str) -> CollinsWord:
    if entry is None:
        return CollinsWord(word=word, found=False)

    by_region = {pron.region: pron for pron in entry.pronunciations if pron.region}
    collins_entry = CollinsEntry(
        headword=entry.headword,
        pronunciation_uk=(
            by_region["uk"].value if "uk" in by_region else None
        ),
        pronunciation_us=(
            by_region["us"].value if "us" in by_region else None
        ),
        audio_uk=_entry_audio_to_collins(by_region.get("uk").audio)
        if by_region.get("uk")
        else None,
        audio_us=_entry_audio_to_collins(by_region.get("us").audio)
        if by_region.get("us")
        else None,
        frequency=_optional_int(entry.metadata.get("collins_frequency")),
        inflections=[
            CollinsInflection(
                form=form.form,
                label=form.label or "",
                audio=_entry_audio_to_collins(form.audio),
            )
            for form in entry.forms
        ],
        senses=[_entry_sense_to_collins_sense(item) for item in entry.senses],
        phrasal_verbs=[
            phrase.phrase for phrase in entry.phrases if phrase.type == "phrasal_verb"
        ],
    )
    return CollinsWord(word=word, found=True, entry=collins_entry)


def ldoce_word_to_entry(parsed: LDOCEWord, *, source_id: str) -> DictionaryEntry | None:
    if not parsed.found or not parsed.entries:
        return None

    headword = parsed.entries[0].headword or parsed.word
    pronunciations: list[DictionaryPronunciation] = []
    audio_refs: list[DictionaryAudioRef] = []
    forms: list[DictionaryForm] = []
    senses: list[DictionarySense] = []
    phrases: list[DictionaryPhrase] = []
    collocations: list[DictionaryPhrase] = []
    examples: list[DictionaryExample] = []
    related_terms: list[DictionaryRelatedTerm] = []
    entry_metadata: list[dict[str, Any]] = []

    for entry_index, item in enumerate(parsed.entries):
        entry_metadata.append(
            item.model_dump(
                mode="json",
                exclude={
                    "senses",
                    "phrasal_verbs",
                    "collocations",
                },
                exclude_none=True,
            )
        )
        if item.pronunciation:
            pronunciations.append(
                DictionaryPronunciation(
                    value=item.pronunciation,
                    region="uk",
                    system="ipa",
                    audio=_ldoce_audio_ref(item.audio.bre_url if item.audio else None),
                )
            )
        if item.pronunciation_ame:
            pronunciations.append(
                DictionaryPronunciation(
                    value=item.pronunciation_ame,
                    region="us",
                    system="ipa",
                    audio=_ldoce_audio_ref(item.audio.ame_url if item.audio else None),
                )
            )
        if item.audio:
            for audio_url in (item.audio.bre_url, item.audio.ame_url):
                ref = _ldoce_audio_ref(audio_url)
                if ref:
                    audio_refs.append(ref)
        if item.inflections:
            forms.append(
                DictionaryForm(
                    form=item.inflections,
                    label="inflections",
                    metadata={"entry_index": entry_index},
                )
            )
        senses.extend(
            _ldoce_sense_to_entry_sense(
                sense,
                entry_index=entry_index,
                part_of_speech=item.part_of_speech,
            )
            for sense in item.senses
        )
        phrases.extend(
            _ldoce_phrasal_verb_to_phrase(phrase, entry_index=entry_index)
            for phrase in item.phrasal_verbs
        )
        collocations.extend(
            _ldoce_collocation_to_phrase(collocation, entry_index=entry_index)
            for collocation in item.collocations
        )
        examples.extend(
            DictionaryExample(
                text=example.text,
                labels=[example.source],
                metadata={"entry_index": entry_index, "source": example.source},
            )
            for example in item.extra_examples
        )
        if item.thesaurus:
            related_terms.extend(
                DictionaryRelatedTerm(
                    term=related.word,
                    relation="thesaurus",
                    definition=related.definition,
                    labels=[item.thesaurus.topic] if item.thesaurus.topic else [],
                )
                for related in item.thesaurus.entries
            )
            related_terms.extend(
                DictionaryRelatedTerm(term=word_set, relation="word_set")
                for word_set in item.thesaurus.word_sets
            )

    return DictionaryEntry(
        source_id=source_id,
        word=parsed.word,
        headword=headword,
        pronunciations=pronunciations,
        audio=_dedupe_audio_refs(audio_refs),
        forms=forms,
        senses=senses,
        phrases=phrases,
        collocations=collocations,
        examples=examples,
        related_terms=related_terms,
        metadata={
            "source_schema": "ldoce.v1",
            "ldoce_entries": entry_metadata,
        },
    )


def entry_to_ldoce_word(entry: DictionaryEntry | None, *, word: str) -> LDOCEWord:
    if entry is None:
        return LDOCEWord(word=word, found=False)

    metadata_entries = entry.metadata.get("ldoce_entries")
    if not isinstance(metadata_entries, list) or not metadata_entries:
        metadata_entries = [{"headword": entry.headword}]

    entries: list[LDOCEEntry] = []
    for entry_index, raw_metadata in enumerate(metadata_entries):
        metadata = raw_metadata if isinstance(raw_metadata, dict) else {}
        entries.append(
            LDOCEEntry(
                headword=str(metadata.get("headword") or entry.headword),
                hyphenation=_optional_str(metadata.get("hyphenation")),
                homnum=_optional_int(metadata.get("homnum")),
                pronunciation=_optional_str(metadata.get("pronunciation")),
                pronunciation_ame=_optional_str(metadata.get("pronunciation_ame")),
                part_of_speech=_optional_str(metadata.get("part_of_speech")),
                inflections=_ldoce_entry_inflections(entry, entry_index),
                audio=_ldoce_entry_audio(entry, metadata),
                etymology=metadata.get("etymology"),
                verb_table=metadata.get("verb_table"),
                extra_examples=metadata.get("extra_examples") or [],
                thesaurus=metadata.get("thesaurus"),
                senses=[
                    _entry_sense_to_ldoce_sense(sense)
                    for sense in entry.senses
                    if int(sense.metadata.get("entry_index", 0)) == entry_index
                ],
                phrasal_verbs=[
                    _entry_phrase_to_ldoce_phrasal_verb(phrase)
                    for phrase in entry.phrases
                    if phrase.type == "phrasal_verb"
                    and int(phrase.metadata.get("entry_index", 0)) == entry_index
                ],
                collocations=[
                    _entry_phrase_to_ldoce_collocation(phrase)
                    for phrase in entry.collocations
                    if int(phrase.metadata.get("entry_index", 0)) == entry_index
                ],
            )
        )
    return LDOCEWord(word=word, found=True, entries=entries)


def _collins_sense_to_entry_sense(sense: CollinsSense) -> DictionarySense:
    definitions = [DictionaryDefinition(text=sense.definition)]
    if sense.definition_cn:
        definitions[0].translation = sense.definition_cn
    examples = [
        DictionaryExample(
            text=example.text,
            translation=example.translation,
            labels=[example.grammar_pattern] if example.grammar_pattern else [],
        )
        for example in sense.examples
    ]
    note_examples = [
        DictionaryExample(
            text=example.text,
            translation=example.translation,
            labels=["note"],
        )
        for example in sense.note_examples
    ]
    return DictionarySense(
        index=sense.index,
        part_of_speech=sense.part_of_speech,
        definitions=definitions,
        examples=[*examples, *note_examples],
        labels=[value for value in (sense.domain,) if value],
        related_terms=[
            DictionaryRelatedTerm(term=synonym, relation="synonym")
            for synonym in sense.synonyms
        ],
        metadata={"note": sense.note} if sense.note else {},
    )


def _entry_sense_to_collins_sense(sense: DictionarySense) -> CollinsSense:
    first_definition = sense.definitions[0] if sense.definitions else None
    note_examples = [
        _entry_example_to_collins(example)
        for example in sense.examples
        if "note" in example.labels
    ]
    regular_examples = [
        _entry_example_to_collins(example)
        for example in sense.examples
        if "note" not in example.labels
    ]
    return CollinsSense(
        index=sense.index or 1,
        definition=first_definition.text if first_definition else "",
        definition_cn=first_definition.translation if first_definition else None,
        part_of_speech=sense.part_of_speech,
        domain=sense.labels[0] if sense.labels else None,
        examples=regular_examples,
        synonyms=[
            related.term
            for related in sense.related_terms
            if related.relation == "synonym"
        ],
        note=_optional_str(sense.metadata.get("note")),
        note_examples=note_examples,
    )


def _ldoce_sense_to_entry_sense(
    sense: LDOCESense,
    *,
    entry_index: int,
    part_of_speech: str | None,
) -> DictionarySense:
    return DictionarySense(
        index=sense.index,
        part_of_speech=part_of_speech,
        grammar=sense.grammar,
        definitions=[
            DictionaryDefinition(
                text=sense.definition,
                translation=sense.definition_cn,
            )
        ],
        examples=[
            DictionaryExample(
                text=example.text,
                translation=example.translation,
                audio=_ldoce_audio_ref(example.audio_url),
            )
            for example in sense.examples
        ],
        collocations=[
            _ldoce_collocation_to_phrase(collocation, entry_index=entry_index)
            for collocation in sense.collocations
        ],
        metadata={"entry_index": entry_index},
    )


def _entry_sense_to_ldoce_sense(sense: DictionarySense) -> LDOCESense:
    first_definition = sense.definitions[0] if sense.definitions else None
    return LDOCESense(
        index=sense.index or 1,
        definition=first_definition.text if first_definition else "",
        definition_cn=first_definition.translation if first_definition else None,
        grammar=sense.grammar,
        examples=[_entry_example_to_ldoce(example) for example in sense.examples],
        collocations=[
            _entry_phrase_to_ldoce_collocation(phrase)
            for phrase in sense.collocations
        ],
    )


def _ldoce_phrasal_verb_to_phrase(
    phrase: LDOCEPhrasalVerb,
    *,
    entry_index: int,
) -> DictionaryPhrase:
    return DictionaryPhrase(
        phrase=phrase.phrase,
        type="phrasal_verb",
        definitions=[
            DictionaryDefinition(
                text=phrase.definition,
                translation=phrase.definition_cn,
            )
        ],
        examples=[
            DictionaryExample(
                text=example.text,
                translation=example.translation,
                audio=_ldoce_audio_ref(example.audio_url),
            )
            for example in phrase.examples
        ],
        metadata={"entry_index": entry_index},
    )


def _entry_phrase_to_ldoce_phrasal_verb(phrase: DictionaryPhrase) -> LDOCEPhrasalVerb:
    first_definition = phrase.definitions[0] if phrase.definitions else None
    return LDOCEPhrasalVerb(
        phrase=phrase.phrase,
        definition=first_definition.text if first_definition else "",
        definition_cn=first_definition.translation if first_definition else None,
        examples=[_entry_example_to_ldoce(example) for example in phrase.examples],
    )


def _ldoce_collocation_to_phrase(
    collocation: LDOCECollocation,
    *,
    entry_index: int,
) -> DictionaryPhrase:
    return DictionaryPhrase(
        phrase=collocation.pattern,
        type="collocation",
        examples=[
            DictionaryExample(
                text=example.text,
                translation=example.translation,
                audio=_ldoce_audio_ref(example.audio_url),
            )
            for example in collocation.examples
        ],
        labels=[collocation.part_of_speech] if collocation.part_of_speech else [],
        metadata={"entry_index": entry_index},
    )


def _entry_phrase_to_ldoce_collocation(phrase: DictionaryPhrase) -> LDOCECollocation:
    return LDOCECollocation(
        pattern=phrase.phrase,
        part_of_speech=phrase.labels[0] if phrase.labels else None,
        examples=[_entry_example_to_ldoce(example) for example in phrase.examples],
    )


def _entry_example_to_collins(example: DictionaryExample) -> CollinsExample:
    grammar = next((label for label in example.labels if label != "note"), None)
    return CollinsExample(
        text=example.text,
        translation=example.translation,
        grammar_pattern=grammar,
    )


def _entry_example_to_ldoce(example: DictionaryExample) -> LDOCEExample:
    return LDOCEExample(
        text=example.text,
        translation=example.translation,
        audio_url=example.audio.api_url if example.audio else None,
    )


def _collins_audio_ref(audio: CollinsAudio | None) -> DictionaryAudioRef | None:
    if audio is None:
        return None
    return DictionaryAudioRef(
        original_path=audio.original_path,
        api_url=audio.api_url,
    )


def _entry_audio_to_collins(audio: DictionaryAudioRef | None) -> CollinsAudio | None:
    if audio is None or not audio.original_path or not audio.api_url:
        return None
    return CollinsAudio(original_path=audio.original_path, api_url=audio.api_url)


def _ldoce_audio_ref(audio_url: str | None) -> DictionaryAudioRef | None:
    if not audio_url:
        return None
    return DictionaryAudioRef(api_url=audio_url)


def _ldoce_entry_audio(
    entry: DictionaryEntry,
    metadata: dict[str, Any],
) -> LDOCEAudio | None:
    raw = metadata.get("audio")
    if isinstance(raw, dict):
        return LDOCEAudio.model_validate(raw)
    bre = next(
        (
            pron.audio.api_url
            for pron in entry.pronunciations
            if pron.region == "uk" and pron.audio
        ),
        None,
    )
    ame = next(
        (
            pron.audio.api_url
            for pron in entry.pronunciations
            if pron.region == "us" and pron.audio
        ),
        None,
    )
    return LDOCEAudio(bre_url=bre, ame_url=ame) if bre or ame else None


def _ldoce_entry_inflections(
    entry: DictionaryEntry,
    entry_index: int,
) -> str | None:
    for form in entry.forms:
        if int(form.metadata.get("entry_index", 0)) == entry_index:
            return form.form
    return None


def _dedupe_audio_refs(audio_refs: list[DictionaryAudioRef]) -> list[DictionaryAudioRef]:
    seen: set[tuple[str | None, str | None]] = set()
    deduped: list[DictionaryAudioRef] = []
    for audio in audio_refs:
        key = (audio.original_path, audio.api_url)
        if key in seen:
            continue
        seen.add(key)
        deduped.append(audio)
    return deduped


def _optional_int(value: Any) -> int | None:
    if value is None:
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _optional_str(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value)
    return text if text else None
