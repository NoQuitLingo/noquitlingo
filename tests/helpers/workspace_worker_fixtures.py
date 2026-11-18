"""Importable spawn targets; synthetic bytes only."""

from pathlib import Path
import os
import subprocess
import tempfile
import time


def scratch_locations():
    from app.services.content_providers.epub.scratch import (
        EpubScratch,
        open_scratch_database,
    )

    scratch = EpubScratch()
    sequence = scratch.sequence(["x" * 8192 for _ in range(32)])
    scratch.connection.commit()
    main_path = Path(scratch.connection.execute("PRAGMA database_list").fetchone()[2])
    second = open_scratch_database()
    second_path = Path(second.execute("PRAGMA database_list").fetchone()[2])
    result = {
        "cwd": str(Path.cwd()),
        "temporary": tempfile.gettempdir(),
        "main": str(main_path),
        "second": str(second_path),
        "size": main_path.stat().st_size,
        "values": len(sequence),
        "environment": {
            key: os.environ[key] for key in ("TEMP", "TMP", "TMPDIR", "SQLITE_TMPDIR")
        },
    }
    second.close()
    scratch.connection.close()
    result["closed"] = not main_path.exists() and not second_path.exists()
    return result


def write_fast(size):
    Path("candidate.bin").write_bytes(b"x" * size)
    return "candidate"


def native_writer():
    import psutil

    code = "import os,tempfile,time,json; from pathlib import Path; p=Path(tempfile.gettempdir())/'native.bin'; Path('native-location.json').write_text(json.dumps({'path':str(p),'pid':os.getpid(),'temp':os.environ.get('TEMP')})); f=p.open('wb');\nwhile True:\n f.write(b'x'*65536); f.flush(); time.sleep(.01)"
    child = subprocess.Popen([psutil.Process().exe(), "-c", code])
    Path("child.pid").write_text(str(child.pid))
    time.sleep(20)


def prepare_epub(source: str, output: str):
    from app.services.content.reading.epub_import_builder import (
        build_epub_import_candidate,
    )

    return build_epub_import_candidate(Path(source), Path(output), filename="book.epub")
