"""Compact, admitted lookup membership without one SQL bind per source.

Only the demand-alias path builds this representation. It changes transport, not
source equivalence or the final global lookup-row window. No persistent staging
schema or decoded all-source container is needed by the consuming SQL statement.
"""

from contextlib import ExitStack
from dataclasses import dataclass
import json

from sqlalchemy import Boolean, LargeBinary, literal
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.sql.functions import FunctionElement

from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.core.managed_storage import StorageError


class _PackedLookupMembership(FunctionElement):
    type = Boolean()
    inherit_cache = True


@compiles(_PackedLookupMembership, "sqlite")
def _sqlite_membership(element, compiler, **kw):
    source, payload = (compiler.process(value, **kw) for value in element.clauses)
    return f"({source} IN (SELECT value FROM json_each(CAST({payload} AS TEXT))))"


@compiles(_PackedLookupMembership, "postgresql")
def _postgres_membership(element, compiler, **kw):
    source, payload = (compiler.process(value, **kw) for value in element.clauses)
    # Keep IN as a Boolean test so PostgreSQL can hash the uncorrelated set
    # once. A top-level semi-join can rescan the underestimated JSON expansion
    # for every row of the newest-first lookup window. NULL is not a member.
    return (
        f"(({source} IN (SELECT value FROM jsonb_array_elements_text("
        f"CAST(convert_from({payload}, 'UTF8') AS JSONB)) AS lookup_membership(value))) IS TRUE)"
    )


@dataclass(frozen=True)
class PackedLookupSources:
    """One opaque JSON byte bind; its owner retains admission through SQL use."""

    payload: bytes

    def contains(self, column):
        return _PackedLookupMembership(column, literal(self.payload, type_=LargeBinary))


def _encode_page(values):
    # ASCII avoids widening the retained representation for a single astral ID.
    # Only a separately admitted page is decoded/encoded at any one time.
    return json.dumps(values, ensure_ascii=True, separators=(",", ":")).encode("ascii")[
        1:-1
    ]


class LookupSourceSelectionBuilder:
    """Append bounded pages, then freeze once; callers still own page selection.

    Duplicate sources are harmless SQL IN membership, so no all-source dedup set
    is retained. The byte charge covers buffer growth, freeze, driver copies and
    bind controls, not the database's native JSON working set. This is finite RAM
    admission, not unlimited history or an aggregate database-memory guarantee.
    """

    def __init__(self, files, owners):
        self._files, self._owners = files, owners
        owners.enter_context(files.read_cache.reserve(64 * 1024))
        self._buffer = bytearray(b"[")

    def _append(self, encoded):
        if len(self._buffer) > 1:
            self._buffer.extend(b",")
        self._buffer.extend(encoded)

    async def append(self, values):
        if len(values) > 128 or any(not isinstance(value, str) for value in values):
            raise StorageError("storage.invalid_request")
        if not values:
            return
        # Reserve before encoding. At worst one astral code point needs twelve
        # ASCII escape bytes; include input containers and simultaneous copies.
        with ExitStack() as page:
            page.enter_context(
                self._files.read_cache.reserve(
                    64 * 1024 + sum(1024 + len(value) * 96 for value in values)
                )
            )
            encoded = None
            try:
                encoded = await self._files.work.run(_encode_page, values)
                self._owners.enter_context(
                    self._files.read_cache.reserve(1024 + (len(encoded) + 1) * 8)
                )
                await self._files.work.run(self._append, encoded)
            except BaseException as exc:
                encoded = None
                discard_reader_failure_frames(exc)
                raise
            finally:
                encoded = None

    def _finish(self):
        self._buffer.extend(b"]")
        result = PackedLookupSources(bytes(self._buffer))
        self._buffer = None
        return result

    async def finish(self):
        return await self._files.work.run(self._finish)

    def discard(self):
        self._buffer = None
