"""Build fresh private audit artifacts from MDX/MDD, with reusable original HTML indexing."""

from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import time
from pathlib import Path

from lumoralingo_dictionary.compilers.build_utils import input_inventory, inventory_hash
from lumoralingo_dictionary.compilers.html_artifact import (
    MDXHtmlArtifactCompiler,
    HtmlDictionaryRecord,
)
from lumoralingo_dictionary.compilers.structured_html import (
    StructuredHtmlArtifactCompiler,
)
from lumoralingo_dictionary.schemas.artifact import DictionaryLicense
from prepare_dictionary_entry_v2_samples import FOCUS, write_scope


def index_original(mdx: Path, index: Path):
    started = time.perf_counter()
    index.parent.mkdir(parents=True, exist_ok=True)
    compiler = MDXHtmlArtifactCompiler(
        mdx_path=mdx, output_root=index.parent, source_id="local_index"
    )
    with sqlite3.connect(index) as conn:
        conn.execute(
            "CREATE TABLE records (id INTEGER PRIMARY KEY, word TEXT NOT NULL, word_lower TEXT NOT NULL, html TEXT NOT NULL, redirect TEXT)"
        )
        conn.execute("CREATE INDEX record_words ON records(word_lower)")
        for record in compiler._iter_mdx_records():
            html = str(record.html)
            redirect = (
                html.strip().removeprefix("@@@LINK=").strip()
                if html.strip().startswith("@@@LINK=")
                else None
            )
            conn.execute(
                "INSERT INTO records(word,word_lower,html,redirect) VALUES(?,?,?,?)",
                (record.word, record.word.lower(), html, redirect),
            )
        conn.commit()
        count = conn.execute("SELECT count(*) FROM records").fetchone()[0]
    return {"records": count, "elapsed_seconds": time.perf_counter() - started}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", choices=["collins", "ldoce"], required=True)
    parser.add_argument("--mdx", type=Path, required=True)
    parser.add_argument("--mdd", type=Path, required=True)
    parser.add_argument("--index", type=Path, required=True)
    parser.add_argument("--samples", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--words-file", type=Path)
    parser.add_argument("--code-identity", required=True)
    parser.add_argument("--workers", type=int, default=1)
    parser.add_argument("--report", type=Path, required=True)
    args = parser.parse_args()
    inventory = input_inventory([args.mdx, args.mdd], root=args.mdx.parent)
    fingerprint = inventory_hash(inventory)
    identity_path = args.index.with_suffix(".identity.json")
    if args.index.exists():
        if (
            not identity_path.exists()
            or json.loads(identity_path.read_text("utf-8"))["source_hash"]
            != fingerprint
        ):
            raise ValueError("private source index does not match original bytes")
    else:
        result = index_original(args.mdx, args.index)
        identity_path.write_text(
            json.dumps({"source_hash": fingerprint, "index": result}, indent=2),
            encoding="utf-8",
        )
    args.samples.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(f"file:{args.index.as_posix()}?mode=ro", uri=True) as conn:
        available = [
            r[0]
            for r in conn.execute(
                "SELECT word FROM records WHERE redirect IS NULL ORDER BY id"
            )
        ]
        write_scope(args.samples, available, 10000)
        words = (
            set(args.words_file.read_text("utf-8").splitlines())
            if args.words_file
            else None
        )
        if words is not None:
            selected = {w.lower() for w in words}
            # Include real redirects and their recursively referenced target records.
            for word in FOCUS:
                if conn.execute(
                    "SELECT 1 FROM records WHERE word_lower=?", (word.lower(),)
                ).fetchone():
                    selected.add(word.lower())
            pending = list(selected)
            while pending:
                key = pending.pop()
                for (target,) in conn.execute(
                    "SELECT redirect FROM records WHERE word_lower=? AND redirect IS NOT NULL",
                    (key,),
                ):
                    if target.lower() not in selected:
                        selected.add(target.lower())
                        pending.append(target.lower())
            words = selected

        def records():
            for word, html in conn.execute("SELECT word,html FROM records ORDER BY id"):
                if words is None or word.lower() in words:
                    yield HtmlDictionaryRecord(
                        word=word, html=html, source_ref=f"mdx:{args.mdx.name}:{word}"
                    )

        resource_source = MDXHtmlArtifactCompiler(
            mdx_path=args.mdx,
            mdd_path=args.mdd,
            output_root=args.output,
            source_id="local_index",
        )
        code_scope = {
            "kind": "words" if words is not None else "full",
            "word_count": len(words) if words else None,
            "words_sha256": hashlib.sha256(
                "\n".join(sorted(words)).encode()
            ).hexdigest()
            if words
            else None,
        }
        source_id = "local_" + args.source
        result = StructuredHtmlArtifactCompiler(
            records=records(),
            resources=resource_source._iter_mdd_resources(),
            output_root=args.output,
            source_id=source_id,
            display_name=args.source.title(),
            parser=args.source,
            kind="local",
            source_format="mdx-structured",
            compiler_version="mdx-structured.v3",
            parser_version=args.source + ".mdx-structured.v2",
            source_hash=fingerprint,
            source_metadata={
                "input_inventory": inventory,
                "code_identity": args.code_identity,
                "processing_scope": code_scope,
                "parser_workers": args.workers,
            },
            license=DictionaryLicense(
                name="Local user dictionary", redistributable=False
            ),
            include_html=True,
            workers=args.workers,
        ).compile(
            words=words,
            progress_every=1000,
            progress_callback=lambda p: print(
                json.dumps(
                    {
                        "entries": p.entry_count,
                        "resources": p.resource_count,
                        "errors": p.import_error_count,
                        "elapsed_seconds": p.elapsed_seconds,
                    }
                ),
                flush=True,
            ),
        )
    payload = {
        "status": "ok" if not result.import_error_count else "failed",
        **result.__dict__,
    }
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(
        json.dumps(payload, default=str, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    (args.output / "registry.json").write_text(
        json.dumps(
            {
                "sources": [
                    {
                        "source_id": source_id,
                        "manifest_path": f"{source_id}/manifest.json",
                    }
                ]
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    print(
        json.dumps(
            {
                "status": payload["status"],
                "entries": result.entry_count,
                "structured": result.structured_entry_count,
                "resources": result.resource_count,
            }
        )
    )
    return 0 if result.import_error_count == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
