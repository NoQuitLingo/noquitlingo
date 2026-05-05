from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def write_comic_zip_fixture(path: Path, entries: dict[str, bytes]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w", compression=ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            info = ZipInfo("entry")
            info.filename = name
            info.compress_type = ZIP_DEFLATED
            zf.writestr(info, data)
    return path
