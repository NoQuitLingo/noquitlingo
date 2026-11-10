"""Conservative pre-import storage choice; not an RSS or host-memory guarantee.

The caller first validates the immutable EPUB through the ordinary package
reader. Existing worker supervision and large-document disk promotion remain
in force regardless of this choice.
"""

from pathlib import Path
from zipfile import BadZipFile, ZipFile

_MARKUP_SUFFIXES = frozenset({".html", ".htm", ".xhtml", ".xml"})
# The calibrated 512 MiB rule reduces exactly to this inclusive range:
# ceil_MiB(1.5 * (128 MiB + markup_bytes * 361582592 / 3680185))
# <= 512 MiB, with the calibration's 25,740-byte lower bound. Unknown and
# out-of-range inputs keep the disk-backed path; this is not a universal bound.
_MIN_MARKUP_BYTES = 25_740
_MAX_MARKUP_BYTES = 2_276_778


def should_spill_import_documents(epub_path: str | Path) -> bool:
    """Use declared sizes, without inflating or parsing any additional member.

    Count all XML/HTML entries, not just spine documents. Package XML is included;
    OPF, NCX, CSS and SVG are not. This matches the feature used for calibration.
    Failure of this optional observation never enables the higher-memory path or
    replaces the normal parser's typed refusal.
    """
    try:
        with ZipFile(epub_path) as archive:
            markup_bytes = sum(
                member.file_size
                for member in archive.infolist()
                if not member.is_dir()
                and Path(member.filename).suffix.lower() in _MARKUP_SUFFIXES
            )
    except (BadZipFile, OSError, ValueError):
        return True
    return not _MIN_MARKUP_BYTES <= markup_bytes <= _MAX_MARKUP_BYTES
