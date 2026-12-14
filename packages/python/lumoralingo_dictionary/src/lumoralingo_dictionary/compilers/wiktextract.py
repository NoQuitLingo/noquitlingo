from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
from typing import Any, Callable, Iterable

from lumoralingo_dictionary.artifacts.serialization import dump_entry_payload_json
from lumoralingo_dictionary.artifacts.schema import initialize_artifact_schema
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryArtifactManifest,
    DictionaryLicense,
)
from lumoralingo_dictionary.compilers.build_utils import (
    dedupe_translations,
    sha256_file,
)
from lumoralingo_dictionary.schemas.entry import (
    ENTRY_SCHEMA_VERSION,
    DictionaryTranslation,
    DictionaryAudioRef,
    DictionaryDefinition,
    DictionaryEntry,
    DictionaryExample,
    DictionaryForm,
    DictionaryLink,
    DictionaryPronunciation,
    DictionaryRelatedTerm,
    DictionarySense,
)


RELATED_FIELD_RELATIONS = {
    "synonyms": "synonym",
    "antonyms": "antonym",
    "hypernyms": "hypernym",
    "hyponyms": "hyponym",
    "holonyms": "holonym",
    "meronyms": "meronym",
    "troponyms": "troponym",
    "derived": "derived",
    "related": "related",
    "coordinate_terms": "coordinate",
}

WIKTEXTRACT_PAYLOAD_POLICY = {
    "sense_first_payload": True,
    "top_level_definitions": "omitted_when_covered_by_senses",
    "top_level_examples": "omitted_when_covered_by_senses",
    "sense_related_terms": "kept_on_sense_not_duplicated_top_level",
    "record_related_terms": "omitted_from_top_level_when_already_present_on_a_sense",
    "categories": "counted_in_coverage_not_materialized_as_public_tags",
    "tags_topics": "materialized_as_public_labels_or_tags",
    "sense_links": "form_of_and_alt_of_materialized_as_entry_links",
    "example_offsets": "wiktextract_example_offsets_kept_in_example_metadata",
}


@dataclass(frozen=True)
class WiktextractCompileResult:
    source_id: str
    output_dir: Path
    db_path: Path
    manifest_path: Path
    entry_count: int
    source_record_count: int
    skipped_record_count: int
    import_error_count: int
    elapsed_seconds: float
    records_per_second: float


@dataclass(frozen=True)
class WiktextractCompileProgress:
    source_id: str
    entry_count: int
    source_record_count: int
    skipped_record_count: int
    import_error_count: int
    elapsed_seconds: float
    records_per_second: float


class WiktextractCompiler:
    def __init__(
        self,
        *,
        jsonl_path: str | Path,
        output_root: str | Path,
        source_id: str = "free_wiktextract_en",
        display_name: str = "Wiktextract",
        lang_code: str = "en",
        translation_lang_codes: Iterable[str] = ("cmn", "zh", "yue"),
        compiler_version: str = "wiktextract.v4",
        batch_size: int = 1000,
    ):
        self.jsonl_path = Path(jsonl_path)
        self.output_root = Path(output_root)
        self.source_id = source_id
        self.display_name = display_name
        self.lang_code = lang_code
        self.translation_lang_codes = tuple(
            dict.fromkeys(
                code.strip() for code in translation_lang_codes if code.strip()
            )
        )
        self.compiler_version = compiler_version
        self.batch_size = batch_size

    def compile(
        self,
        *,
        limit_records: int | None = None,
        limit_entries: int | None = None,
        words: Iterable[str] | None = None,
        progress_every: int | None = None,
        progress_callback: Callable[[WiktextractCompileProgress], None] | None = None,
    ) -> WiktextractCompileResult:
        if not self.jsonl_path.exists():
            raise FileNotFoundError(self.jsonl_path)

        wanted_words = _normalize_word_filter(words)
        output_dir = self.output_root / self.source_id
        self.output_root.mkdir(parents=True, exist_ok=True)
        staging_dir = Path(
            tempfile.mkdtemp(prefix=f".{self.source_id}.", dir=self.output_root)
        )
        staging_db_path = staging_dir / "dictionary.db"

        entry_count = 0
        source_record_count = 0
        skipped_record_count = 0
        import_errors = 0
        current_word: str | None = None
        current_records: list[dict[str, Any]] = []
        seen_wanted_words: set[str] = set()
        started_at = perf_counter()

        try:
            target_conn = sqlite3.connect(staging_db_path)
            initialize_artifact_schema(target_conn)
            target_conn.execute("PRAGMA journal_mode = DELETE")
            target_conn.execute("PRAGMA synchronous = OFF")

            try:
                with self.jsonl_path.open("r", encoding="utf-8") as source_file:
                    for line_number, line in enumerate(source_file, start=1):
                        if (
                            limit_records is not None
                            and source_record_count >= limit_records
                        ):
                            break
                        try:
                            record = json.loads(line)
                        except Exception as exc:
                            import_errors += 1
                            self._write_import_error(
                                target_conn,
                                word=None,
                                source_ref=f"line:{line_number}",
                                stage="json_decode",
                                exc=exc,
                            )
                            continue

                        source_record_count += 1
                        should_emit_progress = (
                            progress_every and source_record_count % progress_every == 0
                        )
                        if record.get("lang_code") != self.lang_code:
                            skipped_record_count += 1
                            if should_emit_progress:
                                self._emit_progress(
                                    entry_count=entry_count,
                                    source_record_count=source_record_count,
                                    skipped_record_count=skipped_record_count,
                                    import_errors=import_errors,
                                    started_at=started_at,
                                    progress_callback=progress_callback,
                                )
                            continue

                        word = _normalize_word(record.get("word"))
                        if not word:
                            skipped_record_count += 1
                            if should_emit_progress:
                                self._emit_progress(
                                    entry_count=entry_count,
                                    source_record_count=source_record_count,
                                    skipped_record_count=skipped_record_count,
                                    import_errors=import_errors,
                                    started_at=started_at,
                                    progress_callback=progress_callback,
                                )
                            continue

                        if current_word is not None and word != current_word:
                            entry_count += self._flush_word_group(
                                target_conn,
                                entry_id=entry_count + 1,
                                word=current_word,
                                records=current_records,
                            )
                            if entry_count % self.batch_size == 0:
                                target_conn.commit()
                            if (
                                limit_entries is not None
                                and entry_count >= limit_entries
                            ):
                                current_word = None
                                current_records = []
                                break
                            if wanted_words is not None:
                                seen_wanted_words.add(current_word)
                                if seen_wanted_words >= wanted_words:
                                    current_word = None
                                    current_records = []
                                    break
                            current_records = []

                        if wanted_words is not None and word not in wanted_words:
                            skipped_record_count += 1
                            if should_emit_progress:
                                self._emit_progress(
                                    entry_count=entry_count,
                                    source_record_count=source_record_count,
                                    skipped_record_count=skipped_record_count,
                                    import_errors=import_errors,
                                    started_at=started_at,
                                    progress_callback=progress_callback,
                                )
                            continue

                        current_word = word
                        current_records.append(record)

                        if should_emit_progress:
                            self._emit_progress(
                                entry_count=entry_count,
                                source_record_count=source_record_count,
                                skipped_record_count=skipped_record_count,
                                import_errors=import_errors,
                                started_at=started_at,
                                progress_callback=progress_callback,
                            )

                if (
                    current_word
                    and current_records
                    and (limit_entries is None or entry_count < limit_entries)
                ):
                    entry_count += self._flush_word_group(
                        target_conn,
                        entry_id=entry_count + 1,
                        word=current_word,
                        records=current_records,
                    )
                target_conn.commit()
            finally:
                target_conn.close()

            manifest = self._build_manifest(
                entry_count=entry_count,
                source_record_count=source_record_count,
            )
            manifest_path = staging_dir / "manifest.json"
            manifest_path.write_text(
                manifest.model_dump_json(indent=2), encoding="utf-8"
            )
            self._publish(staging_dir, output_dir)
            elapsed_seconds = perf_counter() - started_at
            return WiktextractCompileResult(
                source_id=self.source_id,
                output_dir=output_dir,
                db_path=output_dir / "dictionary.db",
                manifest_path=output_dir / "manifest.json",
                entry_count=entry_count,
                source_record_count=source_record_count,
                skipped_record_count=skipped_record_count,
                import_error_count=import_errors,
                elapsed_seconds=elapsed_seconds,
                records_per_second=(
                    source_record_count / elapsed_seconds
                    if elapsed_seconds > 0
                    else 0.0
                ),
            )
        except Exception:
            shutil.rmtree(staging_dir, ignore_errors=True)
            raise

    def _flush_word_group(
        self,
        conn: sqlite3.Connection,
        *,
        entry_id: int,
        word: str,
        records: list[dict[str, Any]],
    ) -> int:
        if not records:
            return 0
        entry = wiktextract_records_to_entry(
            records,
            source_id=self.source_id,
            translation_lang_codes=self.translation_lang_codes,
        )
        payload = dump_entry_payload_json(entry)
        source_record_hash = _record_group_hash(records)
        coverage = wiktextract_records_coverage(
            records,
            entry,
            translation_lang_codes=self.translation_lang_codes,
        )
        created_at = datetime.now(timezone.utc).isoformat()

        conn.execute(
            """
            INSERT INTO entries
            (id, word, word_lower, entry_key, redirect_to, source_record_hash, source_ref)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry_id,
                entry.word,
                entry.word.lower(),
                entry.headword,
                None,
                source_record_hash,
                f"wiktextract:{entry.word}",
            ),
        )
        lookup_keys = {(entry.word, "exact")}
        for form in entry.forms:
            if form.form and form.form.lower() != entry.word.lower():
                lookup_keys.add((form.form, "form"))
        for key, relation in lookup_keys:
            conn.execute(
                """
                INSERT INTO lookup_keys (key, key_lower, entry_id, relation)
                VALUES (?, ?, ?, ?)
                """,
                (key, key.lower(), entry_id, relation),
            )
        conn.execute(
            """
            INSERT INTO materialized_entries
            (entry_id, payload_json, payload_size_bytes, schema_version,
             compiler_version, source_record_hash, coverage_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry_id,
                payload,
                len(payload),
                ENTRY_SCHEMA_VERSION,
                self.compiler_version,
                source_record_hash,
                json.dumps(coverage, ensure_ascii=False, separators=(",", ":")),
                created_at,
            ),
        )
        return 1

    def _write_import_error(
        self,
        conn: sqlite3.Connection,
        *,
        word: str | None,
        source_ref: str | None,
        stage: str,
        exc: Exception,
    ) -> None:
        conn.execute(
            """
            INSERT INTO import_errors
            (word, source_ref, stage, message, detail_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                word,
                source_ref,
                stage,
                str(exc),
                None,
                datetime.now(timezone.utc).isoformat(),
            ),
        )

    def _build_manifest(
        self,
        *,
        entry_count: int,
        source_record_count: int,
    ) -> DictionaryArtifactManifest:
        return DictionaryArtifactManifest(
            source_id=self.source_id,
            display_name=self.display_name,
            kind="free",
            format="wiktextract-jsonl",
            artifact_version=1,
            artifact_file="dictionary.db",
            source_hash=_file_fingerprint(self.jsonl_path),
            compiler_version=self.compiler_version,
            parser_version="wiktextract.v4",
            headword_language=self.lang_code,
            entry_languages=["en"],  # Glosses come from the English edition.
            pronunciation_languages=[self.lang_code],
            translation_languages=sorted(
                {translation_language(code) for code in self.translation_lang_codes}
                | (
                    {"nan", "dng", "hak", "wuu", "cdo", "gan", "hsn", "cjy"}
                    if "zh" in self.translation_lang_codes
                    else set()
                )
            ),
            entry_count=entry_count,
            capabilities=["entry"],
            license=DictionaryLicense(
                name="Wiktionary / Wiktextract",
                url="https://github.com/tatuylonen/wiktextract",
                redistributable=True,
            ),
            metadata={
                "entry_schema_version": ENTRY_SCHEMA_VERSION,
                "lang_code": self.lang_code,
                "translation_lang_codes": list(self.translation_lang_codes),
                "source_file_size_bytes": self.jsonl_path.stat().st_size,
                "source_records_seen": source_record_count,
                "payload_policy": WIKTEXTRACT_PAYLOAD_POLICY,
            },
        )

    def _emit_progress(
        self,
        *,
        entry_count: int,
        source_record_count: int,
        skipped_record_count: int,
        import_errors: int,
        started_at: float,
        progress_callback: Callable[[WiktextractCompileProgress], None] | None,
    ) -> None:
        if progress_callback is None:
            return
        elapsed_seconds = perf_counter() - started_at
        progress_callback(
            WiktextractCompileProgress(
                source_id=self.source_id,
                entry_count=entry_count,
                source_record_count=source_record_count,
                skipped_record_count=skipped_record_count,
                import_error_count=import_errors,
                elapsed_seconds=elapsed_seconds,
                records_per_second=(
                    source_record_count / elapsed_seconds
                    if elapsed_seconds > 0
                    else 0.0
                ),
            )
        )

    @staticmethod
    def _publish(staging_dir: Path, output_dir: Path) -> None:
        backup_dir = output_dir.with_name(f".{output_dir.name}.old")
        if backup_dir.exists():
            shutil.rmtree(backup_dir)
        if output_dir.exists():
            os.replace(output_dir, backup_dir)
        os.replace(staging_dir, output_dir)
        if backup_dir.exists():
            shutil.rmtree(backup_dir)


def wiktextract_records_to_entry(
    records: list[dict[str, Any]],
    *,
    source_id: str,
    translation_lang_codes: Iterable[str] = ("cmn", "zh", "yue"),
) -> DictionaryEntry:
    if not records:
        raise ValueError("wiktextract record group must not be empty")
    word = _normalize_word(records[0].get("word"))
    selected_translation_lang_codes = set(translation_lang_codes)
    senses: list[DictionarySense] = []
    forms: list[DictionaryForm] = []
    pronunciations: list[DictionaryPronunciation] = []
    audio_refs: list[DictionaryAudioRef] = []
    links: list[DictionaryLink] = []
    translations: list[DictionaryTranslation] = []
    tags: list[str] = []
    related_terms: list[DictionaryRelatedTerm] = []
    metadata_records: list[dict[str, Any]] = []

    for record in records:
        pos = record.get("pos")
        metadata_records.append(
            {
                "pos": pos,
                "etymology_number": record.get("etymology_number"),
                "category_count": len(_as_list(record.get("categories"))),
                "translation_count": len(_as_list(record.get("translations"))),
            }
        )
        tags.extend(str(item) for item in _as_list(record.get("topics")))
        forms.extend(_forms_from_record(record))
        pronunciations.extend(_pronunciations_from_record(record))
        audio_refs.extend(_audio_refs_from_record(record))
        related_terms.extend(_related_terms_from_record(record))
        record_senses = []
        for sense in _as_list(record.get("senses")):
            if not isinstance(sense, dict):
                continue
            links.extend(_links_from_sense(sense))
            converted = _sense_from_wiktextract_sense(
                sense, pos=pos, translation_lang_codes=selected_translation_lang_codes
            )
            record_senses.append(converted)
            senses.append(converted)
        for item in _as_list(record.get("translations")):
            selected = _translations_from_record(
                {"translations": [item]},
                translation_lang_codes=selected_translation_lang_codes,
            )
            if not selected:
                continue
            hint = item.get("sense")
            matching = [
                s
                for s in record_senses
                if hint and any(d.text == hint for d in s.definitions)
            ]
            if len(matching) == 1:
                matching[0].translations = dedupe_translations(
                    [*matching[0].translations, *selected]
                )
            else:
                translations.extend(selected)

    top_level_related_terms, omitted_related_term_count = (
        _compact_top_level_related_terms(related_terms, senses)
    )
    metadata: dict[str, Any] = {
        "source": "wiktextract",
        "lang_code": records[0].get("lang_code"),
        "record_count": len(records),
        "records": metadata_records,
        "translation_lang_codes": sorted(selected_translation_lang_codes),
        "payload_policy": WIKTEXTRACT_PAYLOAD_POLICY,
    }
    if omitted_related_term_count:
        metadata["omitted_duplicate_top_level_related_term_count"] = (
            omitted_related_term_count
        )

    return DictionaryEntry(
        source_id=source_id,
        word=word,
        headword=word,
        pronunciations=_dedupe_model_list(pronunciations),
        audio=_dedupe_model_list(audio_refs),
        forms=_dedupe_model_list(forms),
        senses=senses,
        translations=dedupe_translations(translations),
        tags=list(dict.fromkeys(tags)),
        links=_dedupe_model_list(links),
        related_terms=top_level_related_terms,
        metadata=metadata,
    )


def _sense_from_wiktextract_sense(
    sense: dict[str, Any],
    *,
    pos: str | None,
    translation_lang_codes: Iterable[str] = ("cmn", "zh", "yue"),
) -> DictionarySense:
    definitions = [
        DictionaryDefinition(text=str(gloss))
        for gloss in _as_list(sense.get("glosses"))
        if str(gloss).strip()
    ]
    examples = [
        DictionaryExample(
            text=str(example.get("text", "")).strip(),
            labels=_string_list([example.get("type")]),
            metadata={
                key: example[key]
                for key in (
                    "ref",
                    "source",
                    "bold_text_offsets",
                    "bold_translation_offsets",
                )
                if key in example and example[key]
            },
        )
        for example in _as_list(sense.get("examples"))
        if isinstance(example, dict) and str(example.get("text", "")).strip()
    ]
    labels = _string_list(
        [
            *_as_list(sense.get("tags")),
            *_as_list(sense.get("topics")),
            sense.get("qualifier"),
        ]
    )
    metadata: dict[str, Any] = {}
    raw_glosses = _as_list(sense.get("raw_glosses"))
    sense_ids = _as_list(sense.get("senseid"))
    category_count = len(_as_list(sense.get("categories")))
    if raw_glosses:
        metadata["raw_glosses"] = raw_glosses
    if sense_ids:
        metadata["upstream"] = {"sense_ids": sense_ids}
    if category_count:
        metadata["wiktextract_category_count"] = category_count

    return DictionarySense(
        part_of_speech=pos,
        translations=dedupe_translations(
            _translations_from_record(
                sense, translation_lang_codes=set(translation_lang_codes)
            )
        ),
        definitions=definitions,
        examples=examples,
        labels=labels,
        related_terms=_related_terms_from_record(sense),
        metadata=metadata,
    )


def _forms_from_record(record: dict[str, Any]) -> list[DictionaryForm]:
    result = []
    for form in _as_list(record.get("forms")):
        if not isinstance(form, dict):
            continue
        value = _normalize_word(form.get("form"))
        if not value or value == "no-table-tags":
            continue
        result.append(
            DictionaryForm(
                form=value,
                label=", ".join(_string_list(_as_list(form.get("tags")))) or None,
                tags=_string_list(_as_list(form.get("tags"))),
            )
        )
    return result


def _pronunciations_from_record(
    record: dict[str, Any],
) -> list[DictionaryPronunciation]:
    result = []
    for sound in _as_list(record.get("sounds")):
        if not isinstance(sound, dict):
            continue
        tags = _string_list(_as_list(sound.get("tags")))
        region = ", ".join(tags) or None
        if sound.get("ipa"):
            result.append(
                DictionaryPronunciation(
                    value=str(sound["ipa"]),
                    system="ipa",
                    region=region,
                    audio=_audio_ref_from_sound(sound),
                )
            )
        if sound.get("enpr"):
            result.append(
                DictionaryPronunciation(
                    value=str(sound["enpr"]),
                    system="enpr",
                    region=region,
                    audio=_audio_ref_from_sound(sound),
                )
            )
    return result


def _audio_refs_from_record(record: dict[str, Any]) -> list[DictionaryAudioRef]:
    return [
        audio
        for sound in _as_list(record.get("sounds"))
        if isinstance(sound, dict)
        for audio in [_audio_ref_from_sound(sound)]
        if audio is not None
    ]


def _audio_ref_from_sound(sound: dict[str, Any]) -> DictionaryAudioRef | None:
    url = sound.get("mp3_url") or sound.get("ogg_url")
    if not url:
        return None
    media_type = "audio/mpeg" if sound.get("mp3_url") else "audio/ogg"
    return DictionaryAudioRef(
        original_path=str(sound["audio"]) if sound.get("audio") else None,
        api_url=str(url),
        media_type=media_type,
    )


def translation_language(code: str, item: dict[str, Any] | None = None) -> str:
    # Explicit dialect tags override the broad Chinese umbrella, never its script.
    item = item or {}
    dialects = {
        "Hokkien": "nan",
        "Dungan": "dng",
        "Hakka": "hak",
        "Wu": "wuu",
        "Cantonese": "yue",
        "Min-Nan": "nan",
        "Min-Dong": "cdo",
        "Gan": "gan",
        "Xiang": "hsn",
        "Jin": "cjy",
    }
    if code in {"zh", "cmn"}:
        for tag in _as_list(item.get("tags")):
            if tag in dialects:
                return dialects[tag]
    return {"cmn": "zh", "zh": "zh", "yue": "yue"}.get(code, code)


def _translations_from_record(
    record: dict[str, Any],
    *,
    translation_lang_codes: set[str],
) -> list[DictionaryTranslation]:
    result = []
    for item in _as_list(record.get("translations")):
        if not isinstance(item, dict):
            continue
        lang_code = str(item.get("lang_code") or item.get("code") or "")
        if lang_code not in translation_lang_codes:
            continue
        word = str(item.get("word") or "").strip()
        if word:
            result.append(
                DictionaryTranslation(
                    text=word, language=translation_language(lang_code, item)
                )
            )
    return result


def _links_from_sense(sense: dict[str, Any]) -> list[DictionaryLink]:
    result: list[DictionaryLink] = []
    for field, relation in (("form_of", "form_of"), ("alt_of", "alt_of")):
        for item in _as_list(sense.get(field)):
            target = _link_target(item)
            if not target:
                continue
            result.append(
                DictionaryLink(
                    type="entry",
                    label=target,
                    target=target,
                    relation=relation,
                    source_text=target,
                    metadata={"wiktextract_field": field},
                )
            )
    return result


def _link_target(item: Any) -> str:
    if isinstance(item, dict):
        return _normalize_word(item.get("word") or item.get("target"))
    return _normalize_word(item)


def _related_terms_from_record(record: dict[str, Any]) -> list[DictionaryRelatedTerm]:
    result = []
    for field, relation in RELATED_FIELD_RELATIONS.items():
        for item in _as_list(record.get(field)):
            if isinstance(item, dict):
                term = str(item.get("word") or "").strip()
                labels = _string_list(_as_list(item.get("tags")))
            else:
                term = str(item).strip()
                labels = []
            if term:
                result.append(
                    DictionaryRelatedTerm(
                        term=term,
                        relation=relation,
                        labels=labels,
                    )
                )
    return result


def wiktextract_records_coverage(
    records: list[dict[str, Any]],
    entry: DictionaryEntry,
    *,
    translation_lang_codes: Iterable[str],
) -> dict[str, Any]:
    translation_lang_codes = set(translation_lang_codes)
    source_senses: list[DictionarySense] = []
    source_forms: list[DictionaryForm] = []
    source_pronunciations: list[DictionaryPronunciation] = []
    source_audio_refs: list[DictionaryAudioRef] = []
    source_translations: list[DictionaryTranslation] = []
    source_tags: list[str] = []
    source_record_related_terms: list[DictionaryRelatedTerm] = []
    source_sense_related_terms: list[DictionaryRelatedTerm] = []
    source_links: list[DictionaryLink] = []
    source_examples_with_offsets = 0
    source_category_count = 0

    for record in records:
        source_forms.extend(_forms_from_record(record))
        source_pronunciations.extend(_pronunciations_from_record(record))
        source_audio_refs.extend(_audio_refs_from_record(record))
        source_translations.extend(
            _translations_from_record(
                record, translation_lang_codes=translation_lang_codes
            )
        )
        source_tags.extend(_record_tag_values(record))
        source_category_count += len(_as_list(record.get("categories")))
        source_record_related_terms.extend(_related_terms_from_record(record))

        for raw_sense in _as_list(record.get("senses")):
            if not isinstance(raw_sense, dict):
                continue
            sense = _sense_from_wiktextract_sense(raw_sense, pos=record.get("pos"))
            source_senses.append(sense)
            source_translations.extend(
                _translations_from_record(
                    raw_sense, translation_lang_codes=translation_lang_codes
                )
            )
            source_links.extend(_links_from_sense(raw_sense))
            source_examples_with_offsets += sum(
                1
                for example in _as_list(raw_sense.get("examples"))
                if isinstance(example, dict) and example.get("bold_text_offsets")
            )
            source_tags.extend(_sense_public_tag_values(raw_sense))
            source_category_count += len(_as_list(raw_sense.get("categories")))
            source_sense_related_terms.extend(_related_terms_from_record(raw_sense))

    source_related_terms = _compact_related_terms(
        source_record_related_terms,
        source_sense_related_terms,
    )

    entry_tag_values = _entry_tag_values(entry)
    source_counts = {
        "senses": len(source_senses),
        "glosses": sum(len(sense.definitions) for sense in source_senses),
        "examples": sum(len(sense.examples) for sense in source_senses),
        "forms": len(_dedupe_model_list(source_forms)),
        "sounds": len(_dedupe_model_list(source_pronunciations)),
        "audio": len(_dedupe_model_list(source_audio_refs)),
        "translations": len(dedupe_translations(source_translations)),
        "tags_topics": len(list(dict.fromkeys(source_tags))),
        "related_derived_terms": len(_dedupe_model_list(source_related_terms)),
        "form_of_links": _link_count(source_links, "form_of"),
        "alt_of_links": _link_count(source_links, "alt_of"),
        "examples_with_offsets": source_examples_with_offsets,
    }
    entry_counts = {
        "senses": len(entry.senses),
        "glosses": _entry_definition_count(entry),
        "examples": _entry_example_count(entry),
        "forms": len(entry.forms),
        "sounds": len(entry.pronunciations),
        "audio": len(entry.audio),
        "translations": len(
            dedupe_translations(
                [
                    *entry.translations,
                    *(t for s in entry.senses for t in s.translations),
                ]
            )
        ),
        "tags_topics": len(entry_tag_values),
        "related_derived_terms": len(_entry_related_terms(entry)),
        "form_of_links": _link_count(entry.links, "form_of"),
        "alt_of_links": _link_count(entry.links, "alt_of"),
        "examples_with_offsets": _entry_examples_with_offsets(entry),
    }
    metrics = []
    for name, source_count in source_counts.items():
        entry_count = entry_counts.get(name, 0)
        metrics.append(
            {
                "name": name,
                "source_count": source_count,
                "entry_count": entry_count,
                "threshold": 1.0,
                "passed": entry_count >= source_count,
            }
        )
    translation_containers = [
        *records,
        *(
            s
            for record in records
            for s in _as_list(record.get("senses"))
            if isinstance(s, dict)
        ),
    ]
    total_translations = sum(
        len(_as_list(record.get("translations"))) for record in translation_containers
    )
    selected_translation_raw_count = sum(
        1
        for record in translation_containers
        for item in _as_list(record.get("translations"))
        if isinstance(item, dict)
        and str(item.get("lang_code") or item.get("code") or "")
        in translation_lang_codes
    )
    selected_translation_count = len(dedupe_translations(source_translations))
    unselected_translation_count = max(
        total_translations - selected_translation_raw_count, 0
    )
    return {
        "source_id": entry.source_id,
        "word": entry.word,
        "source_kind": "jsonl",
        "metrics": metrics,
        "normalization": {
            "counting": (
                "Coverage compares values that the compiler is expected to "
                "materialize after schema normalization and deduplication."
            ),
            "translation_lang_codes": sorted(translation_lang_codes),
            "payload_policy": WIKTEXTRACT_PAYLOAD_POLICY,
        },
        "exclusions": {
            "translations_total": (
                "Runtime artifact stores configured translation languages only; "
                f"source_total={total_translations}; "
                f"selected_raw={selected_translation_raw_count}; "
                f"selected_deduped={selected_translation_count}; "
                f"unselected_raw={unselected_translation_count}"
            ),
            "categories_total": (
                "Wiktextract categories are maintenance taxonomy and can dominate "
                "large public payloads. The compiler records category counts in "
                "coverage/metadata but does not materialize raw category strings "
                f"as public tags; source_total={source_category_count}"
            ),
        },
    }


def _record_tag_values(record: dict[str, Any]) -> list[str]:
    return _string_list(
        [
            *_as_list(record.get("tags")),
            *_as_list(record.get("topics")),
        ]
    )


def _sense_public_tag_values(sense: dict[str, Any]) -> list[str]:
    return _string_list(
        [
            *_as_list(sense.get("tags")),
            *_as_list(sense.get("topics")),
            sense.get("qualifier"),
        ]
    )


def _entry_tag_values(entry: DictionaryEntry) -> list[str]:
    return list(
        dict.fromkeys(
            _string_list(
                [
                    *entry.tags,
                    *[
                        item
                        for sense in entry.senses
                        for item in [*sense.tags, *sense.labels]
                    ],
                ]
            )
        )
    )


def _entry_definition_count(entry: DictionaryEntry) -> int:
    return len(entry.definitions) + sum(
        len(sense.definitions) for sense in entry.senses
    )


def _entry_example_count(entry: DictionaryEntry) -> int:
    return len(entry.examples) + sum(len(sense.examples) for sense in entry.senses)


def _entry_related_terms(entry: DictionaryEntry) -> list[DictionaryRelatedTerm]:
    return _dedupe_model_list(
        [
            *entry.related_terms,
            *[
                related_term
                for sense in entry.senses
                for related_term in sense.related_terms
            ],
        ]
    )


def _link_count(links: list[DictionaryLink], relation: str) -> int:
    return len(
        {
            "|".join(
                [
                    _normalize_word(
                        link.target or link.source_text or link.label
                    ).lower(),
                    str(link.relation or "").lower(),
                ]
            )
            for link in links
            if link.relation == relation
            and _normalize_word(link.target or link.source_text or link.label)
        }
    )


def _entry_examples_with_offsets(entry: DictionaryEntry) -> int:
    return sum(
        1
        for example in [
            *entry.examples,
            *[example for sense in entry.senses for example in sense.examples],
        ]
        if example.metadata.get("bold_text_offsets")
    )


def _compact_top_level_related_terms(
    related_terms: list[DictionaryRelatedTerm],
    senses: list[DictionarySense],
) -> tuple[list[DictionaryRelatedTerm], int]:
    nested_related_terms = [
        related_term for sense in senses for related_term in sense.related_terms
    ]
    nested_keys = {
        _related_term_identity(related_term) for related_term in nested_related_terms
    }
    result: list[DictionaryRelatedTerm] = []
    omitted_count = 0
    for related_term in _dedupe_model_list(related_terms):
        if _related_term_identity(related_term) in nested_keys:
            omitted_count += 1
            continue
        result.append(related_term)
    return result, omitted_count


def _compact_related_terms(
    top_level_terms: list[DictionaryRelatedTerm],
    nested_terms: list[DictionaryRelatedTerm],
) -> list[DictionaryRelatedTerm]:
    nested_keys = {
        _related_term_identity(related_term) for related_term in nested_terms
    }
    compact_top_level = [
        related_term
        for related_term in _dedupe_model_list(top_level_terms)
        if _related_term_identity(related_term) not in nested_keys
    ]
    return _dedupe_model_list([*compact_top_level, *nested_terms])


def _related_term_identity(related_term: DictionaryRelatedTerm) -> str:
    return "|".join(
        [
            " ".join(related_term.term.lower().split()),
            " ".join(str(related_term.relation or "").lower().split()),
        ]
    )


def _record_group_hash(records: list[dict[str, Any]]) -> str:
    payload = json.dumps(
        [
            {
                "word": record.get("word"),
                "lang_code": record.get("lang_code"),
                "pos": record.get("pos"),
                "senses": record.get("senses"),
                "forms": record.get("forms"),
                "sounds": record.get("sounds"),
                "translations": record.get("translations"),
            }
            for record in records
        ],
        ensure_ascii=False,
        sort_keys=True,
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _file_fingerprint(path: Path) -> str:
    return "sha256:" + sha256_file(path)


def _normalize_word(value: Any) -> str:
    return " ".join(str(value or "").strip().split())


def _normalize_word_filter(words: Iterable[str] | None) -> set[str] | None:
    if words is None:
        return None
    values = {_normalize_word(word) for word in words if _normalize_word(word)}
    return values or None


def _as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


def _string_list(value: Iterable[Any]) -> list[str]:
    return [str(item).strip() for item in value if str(item or "").strip()]


def _dedupe_model_list(items):
    seen = set()
    result = []
    for item in items:
        key = item.model_dump_json(exclude_none=True)
        if key in seen:
            continue
        seen.add(key)
        result.append(item)
    return result
