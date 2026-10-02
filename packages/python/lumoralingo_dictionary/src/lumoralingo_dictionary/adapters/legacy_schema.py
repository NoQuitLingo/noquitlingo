from __future__ import annotations

from typing import Any

from lumoralingo_dictionary.schemas.collins import (
    CollinsAudio,
    CollinsSense,
    CollinsWord,
)
from lumoralingo_dictionary.schemas.entry import (
    DictionaryAudioRef,
    DictionaryDefinition,
    DictionaryEntry,
    DictionaryExample,
    DictionaryForm,
    DictionaryNote,
    DictionaryPhrase,
    DictionaryPronunciation,
    DictionaryRelatedTerm,
    DictionarySense,
    translations_for,
)
from lumoralingo_dictionary.schemas.ldoce import (
    LDOCECollocation,
    LDOCEPhrasalVerb,
    LDOCESense,
    LDOCEWord,
)


def collins_word_to_entry(
    parsed: CollinsWord, *, source_id: str
) -> DictionaryEntry | None:
    if not parsed.found or parsed.entry is None:
        return None

    entry = parsed.entry
    audio_refs = [
        ref
        for ref in (
            _collins_audio_ref(entry.audio_uk),
            _collins_audio_ref(entry.audio_us),
        )
        if ref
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


def _collins_sense_to_entry_sense(sense: CollinsSense) -> DictionarySense:
    definitions = [DictionaryDefinition(text=sense.definition)]
    if sense.definition_cn:
        definitions[0].translations = translations_for(
            sense.definition_cn, language="zh"
        )
    examples = [
        DictionaryExample(
            text=example.text,
            translations=translations_for(example.translation, language="zh"),
            labels=[example.grammar_pattern] if example.grammar_pattern else [],
        )
        for example in sense.examples
    ]
    note_examples = [
        DictionaryExample(
            text=example.text,
            translations=translations_for(example.translation, language="zh"),
            labels=["note"],
        )
        for example in sense.note_examples
    ]
    return DictionarySense(
        index=sense.index,
        part_of_speech=sense.part_of_speech,
        definitions=definitions,
        examples=examples,
        labels=[value for value in (sense.domain,) if value],
        related_terms=[
            DictionaryRelatedTerm(term=synonym, relation="synonym")
            for synonym in sense.synonyms
        ],
        note=(
            DictionaryNote(
                text=sense.note,
                translations=translations_for(sense.note_translation, language="zh"),
                examples=note_examples,
            )
            if sense.note
            else None
        ),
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
                translations=translations_for(sense.definition_cn, language="zh"),
            )
        ],
        examples=[
            DictionaryExample(
                text=example.text,
                translations=translations_for(example.translation, language="zh"),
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
                translations=translations_for(phrase.definition_cn, language="zh"),
            )
        ],
        examples=[
            DictionaryExample(
                text=example.text,
                translations=translations_for(example.translation, language="zh"),
                audio=_ldoce_audio_ref(example.audio_url),
            )
            for example in phrase.examples
        ],
        metadata={"entry_index": entry_index},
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
                translations=translations_for(example.translation, language="zh"),
                audio=_ldoce_audio_ref(example.audio_url),
            )
            for example in collocation.examples
        ],
        labels=[collocation.part_of_speech] if collocation.part_of_speech else [],
        metadata={"entry_index": entry_index},
    )


def _collins_audio_ref(audio: CollinsAudio | None) -> DictionaryAudioRef | None:
    if audio is None:
        return None
    return DictionaryAudioRef(
        original_path=audio.original_path,
        api_url=audio.api_url,
    )


def _ldoce_audio_ref(audio_url: str | None) -> DictionaryAudioRef | None:
    if not audio_url:
        return None
    return DictionaryAudioRef(api_url=audio_url)


def _dedupe_audio_refs(
    audio_refs: list[DictionaryAudioRef],
) -> list[DictionaryAudioRef]:
    seen: set[tuple[str | None, str | None]] = set()
    deduped: list[DictionaryAudioRef] = []
    for audio in audio_refs:
        key = (audio.original_path, audio.api_url)
        if key in seen:
            continue
        seen.add(key)
        deduped.append(audio)
    return deduped
