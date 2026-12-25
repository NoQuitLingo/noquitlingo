"""Build source-separated entry.v2 audit artifacts; use runtime export after acceptance."""

from __future__ import annotations

# ruff: noqa: E402 -- standalone script bootstraps the local package before imports

import argparse
import hashlib
import json
import sqlite3
import shutil
import sys
import time
from pathlib import Path
from typing import Iterator

REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPOSITORY_ROOT / "packages/python/noquitlingo_dictionary/src"))

from noquitlingo_dictionary.compilers.build_utils import input_inventory, inventory_hash
from noquitlingo_dictionary.compilers.ecdict import (
    ECDICTCompiler,
    ECDICTRecord,
    ecdict_record_to_entry,
    ecdict_record_coverage,
)
from noquitlingo_dictionary.compilers.entry_build import build_entry_artifacts
from noquitlingo_dictionary.compilers.opengloss import (
    OPENGLOSS_COMPILER_VERSION,
    OpenGlossSource,
)
from noquitlingo_dictionary.compilers.wiktextract import (
    wiktextract_records_to_entry,
    wiktextract_records_coverage,
)
from noquitlingo_dictionary.compilers.wordnet import (
    WORDNET_COMPILER_VERSION,
    WordNetSource,
)
from noquitlingo_dictionary.schemas.artifact import (
    DictionaryArtifactManifest,
    DictionaryLicense,
)
from noquitlingo_dictionary.schemas.entry import ENTRY_SCHEMA_VERSION


def iter_wiktextract_groups(
    path: Path, *, words: set[str] | None, limit: int | None
) -> Iterator[list[dict]]:
    current_word, records, emitted = None, [], 0
    with path.open("r", encoding="utf-8") as source:
        for line in source:
            record = json.loads(line)
            if record.get("lang_code") != "en":
                continue
            word = record.get("word")
            if not isinstance(word, str) or not word:
                continue
            if word != current_word:
                if records:
                    yield records
                    emitted += 1
                    if limit is not None and emitted >= limit:
                        return
                current_word, records = word, []
            if words is None or word in words:
                records.append(record)
        if records and (limit is None or emitted < limit):
            yield records


def records_for(args, words):
    if args.source == "wordnet":
        source = WordNetSource(args.input)
        return source.iter_entries(
            source_id="free_wordnet_en", words=words, limit=args.limit
        )
    if args.source == "opengloss":
        source = OpenGlossSource(args.input)
        return source.iter_entries(
            source_id="free_opengloss_en", words=words, limit=args.limit
        )

    def converted():
        if args.source == "ecdict":
            compiler = ECDICTCompiler(
                source_db_path=args.input, output_root=args.output
            )
            with sqlite3.connect(
                f"file:{args.input.as_posix()}?mode=ro", uri=True
            ) as conn:
                conn.row_factory = sqlite3.Row
                for row in compiler._iter_source_rows(
                    conn, words=words, limit=args.limit
                ):
                    record = ECDICTRecord.from_row(row)
                    entry = ecdict_record_to_entry(record, source_id="free_ecdict")
                    coverage = ecdict_record_coverage(record, entry=entry)
                    yield (
                        entry,
                        hashlib.sha256(
                            json.dumps(dict(row), sort_keys=True).encode()
                        ).hexdigest(),
                        coverage,
                    )
        else:
            for group in iter_wiktextract_groups(
                args.input, words=words, limit=args.limit
            ):
                entry = wiktextract_records_to_entry(
                    group,
                    source_id="free_wiktextract_en",
                    translation_lang_codes=("cmn", "zh"),
                )
                coverage = wiktextract_records_coverage(
                    group, entry=entry, translation_lang_codes=("cmn", "zh")
                )
                yield (
                    entry,
                    hashlib.sha256(
                        json.dumps(group, sort_keys=True).encode()
                    ).hexdigest(),
                    coverage,
                )

    return converted()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source",
        choices=["ecdict", "wiktextract", "wordnet", "opengloss"],
        required=True,
    )
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--word", action="append")
    parser.add_argument("--words-file", type=Path)
    parser.add_argument("--limit", type=int)
    parser.add_argument(
        "--code-identity",
        required=True,
        help="SHA-256 of the exact transferred code snapshot",
    )
    parser.add_argument(
        "--inventory",
        type=Path,
        help="Pinned input inventory; verified before every build",
    )
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    if args.limit is not None and args.limit <= 0:
        parser.error("--limit must be positive")
    return args


def build_source_artifacts(
    args: argparse.Namespace,
) -> list[DictionaryArtifactManifest]:
    words = set(args.word or [])
    if args.words_file:
        words.update(
            word for word in args.words_file.read_text("utf-8").splitlines() if word
        )
    words = words or None
    paths = (
        sorted(args.input.rglob("*.parquet")) if args.input.is_dir() else [args.input]
    )
    hashing_started = time.perf_counter()
    inventory = input_inventory(
        paths, root=args.input if args.input.is_dir() else args.input.parent
    )
    input_hash_seconds = time.perf_counter() - hashing_started
    if args.inventory and json.loads(args.inventory.read_text("utf-8")) != inventory:
        raise ValueError("input bytes do not match pinned inventory")
    version = {
        "ecdict": "ecdict.v3",
        "wiktextract": "wiktextract.v4",
        "wordnet": WORDNET_COMPILER_VERSION,
        "opengloss": OPENGLOSS_COMPILER_VERSION,
    }[args.source]
    variants = {
        "ecdict": [("free_ecdict", []), ("free_ecdict_zh", ["zh"])],
        "wiktextract": [
            ("free_wiktextract_en", []),
            ("free_wiktextract_en_zh", ["zh"]),
        ],
        "wordnet": [("free_wordnet_en", [])],
        "opengloss": [("free_opengloss_en", [])],
    }[args.source]
    selected_ids = getattr(args, "source_ids", None)
    if selected_ids is not None:
        variants = [
            (identity, languages)
            for identity, languages in variants
            if identity in selected_ids
        ]
        if not variants:
            raise ValueError("no selected language variant for source")
    licenses = {
        "ecdict": ("MIT", "https://github.com/skywind3000/ECDICT/blob/master/LICENSE"),
        "wiktextract": ("CC BY-SA / GFDL (Wiktionary)", "https://www.wiktionary.org/"),
        "wordnet": (
            "CC BY 4.0; Princeton WordNet notices",
            "https://github.com/globalwordnet/english-wordnet",
        ),
        "opengloss": (
            "CC BY 4.0",
            "https://huggingface.co/datasets/mjbommar/opengloss-dictionary",
        ),
    }
    license_name, license_url = licenses[args.source]
    scope = {
        "kind": "words" if words else "limit" if args.limit else "full",
        "word_count": len(words) if words else None,
        "limit": args.limit,
        "words_sha256": hashlib.sha256("\n".join(sorted(words)).encode()).hexdigest()
        if words
        else None,
    }
    manifests = [
        DictionaryArtifactManifest(
            source_id=identity,
            display_name=f"{args.source.title()} ({'EN–ZH' if languages else 'EN'})",
            kind="free",
            format={
                "ecdict": "ecdict-sqlite",
                "wiktextract": "wiktextract-jsonl",
                "wordnet": "wordnet-xml",
                "opengloss": "opengloss-parquet",
            }[args.source],
            source_hash=("sha256:" + inventory[0]["sha256"])
            if len(inventory) == 1
            else inventory_hash(inventory),
            compiler_version=version,
            parser_version=version,
            license=DictionaryLicense(
                name=license_name, url=license_url, redistributable=True
            ),
            headword_language="en",
            entry_languages=["en", "zh"]
            if args.source == "ecdict" and languages
            else ["en"],
            pronunciation_languages=[] if args.source == "opengloss" else ["en"],
            translation_languages=languages,
            is_synthetic=args.source == "opengloss",
            metadata={
                "entry_schema_version": ENTRY_SCHEMA_VERSION,
                "code_identity": args.code_identity,
                "input_inventory": inventory,
                "processing_scope": scope,
                "require_original_definition": args.source == "ecdict"
                and not languages,
                "translation_lang_codes": ["cmn", "zh"]
                if languages and args.source == "wiktextract"
                else [],
            },
        )
        for identity, languages in variants
    ]
    indexing_started = time.perf_counter()
    records = records_for(args, words)
    source_index_seconds = time.perf_counter() - indexing_started
    for manifest in manifests:
        manifest.metadata["input_hash_seconds"] = input_hash_seconds
        manifest.metadata["source_index_seconds"] = source_index_seconds
    completed = build_entry_artifacts(records, root=args.output, manifests=manifests)
    for manifest in completed:
        notice_root = REPOSITORY_ROOT / "docs/licenses/dictionaries" / args.source
        if not notice_root.is_dir():
            raise FileNotFoundError(
                f"source license/notice bundle missing: {notice_root}"
            )
        for notice in notice_root.glob("*.md"):
            shutil.copy2(notice, args.output / manifest.source_id / notice.name)
    registry = {
        "sources": [
            {"source_id": m.source_id, "manifest_path": f"{m.source_id}/manifest.json"}
            for m in completed
        ]
    }
    (args.output / "registry.json").write_text(
        json.dumps(registry, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(
        json.dumps(
            {
                "status": "ok",
                "source": args.source,
                "manifests": [m.model_dump(mode="json") for m in completed],
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return completed


def main() -> int:
    args = parse_args()
    completed = build_source_artifacts(args)
    print(
        json.dumps(
            {
                "status": "ok",
                "source": args.source,
                "counts": {m.source_id: m.entry_count for m in completed},
            },
            ensure_ascii=True,
        ),
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
