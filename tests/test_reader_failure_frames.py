"""Optional data release follows hidden contexts as well as explicit causes."""

import weakref

import pytest

from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames


class Payload:
    pass


def failed(refs, *, cause=None):
    payload = Payload()
    refs.append(weakref.ref(payload))
    raise RuntimeError("synthetic") from cause


def chain(refs, mode):
    try:
        failed(refs)
    except RuntimeError as original:
        if mode == "implicit":
            failed(refs)
        elif mode == "suppressed":
            try:
                failed(refs)
            except RuntimeError as replacement:
                raise replacement from None
        else:
            failed(refs, cause=original)


@pytest.mark.parametrize("mode", ["implicit", "suppressed", "explicit"])
def test_discards_only_unwound_frames_without_gc_and_handles_chains(mode):
    refs = []
    try:
        chain(refs, mode)
    except RuntimeError as error:
        assert all(reference() is not None for reference in refs)
        # Real exceptions may reuse/cycle contexts; clearing must still finish.
        first = error.__context__
        if first is not None:
            first.__context__ = error
        discard_reader_failure_frames(error)
        assert all(reference() is None for reference in refs)
        # This executing handler frame remains intact and usable.
        assert len(refs) == 2
        assert str(error) == "synthetic"
        discard_reader_failure_frames(error)
