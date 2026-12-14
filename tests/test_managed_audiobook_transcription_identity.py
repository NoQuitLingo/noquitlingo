"""Managed ASR identity consumes exact admitted input, not URL/title/clip guesses."""

from types import SimpleNamespace

import pytest

from app.services.content.audiobook.managed_transcription import (
    managed_generation_identity,
    managed_transcription_resource_key,
)


def read(*, digest="a" * 64, size=8192, book="book", start=0.0):
    return SimpleNamespace(
        media=SimpleNamespace(
            media=SimpleNamespace(object_sha256=digest, object_size=size),
            book_id=book,
        ),
        start_time=start,
    )


@pytest.mark.parametrize("fingerprint", [None, True, "", "remote-url", "A" * 64])
def test_only_declared_opaque_engine_evidence_can_qualify_reuse(fingerprint):
    assert (
        managed_generation_identity(
            read(), SimpleNamespace(reuse_fingerprint=fingerprint)
        )
        is None
    )


def test_unknown_or_request_overridden_engines_opt_out():
    assert managed_generation_identity(read(), object()) is None
    assert (
        managed_generation_identity(
            read(), SimpleNamespace(reuse_fingerprint="c" * 64), allow_reuse=False
        )
        is None
    )


def test_recognition_policy_is_not_unknown_content_or_an_interchangeable_profile():
    engine = SimpleNamespace(
        reuse_fingerprint="b" * 64, default_recognition_language="auto"
    )
    automatic = managed_generation_identity(read(), engine)
    engine.default_recognition_language = "en"
    targeted = managed_generation_identity(read(), engine)
    assert automatic.language == "auto" and targeted.language == "en"
    assert automatic != targeted


def test_whole_recording_coverage_shares_text_not_edition_or_clipping_identity():
    engine = SimpleNamespace(reuse_fingerprint="b" * 64)
    first = managed_generation_identity(read(), engine)
    assert first == managed_generation_identity(read(book="other", start=300.0), engine)
    assert first.coverage_kind == "whole_recording" and first.language == "und"
    assert first != managed_generation_identity(read(digest="d" * 64), engine)
    assert first != managed_generation_identity(read(size=8193), engine)
    assert first != managed_generation_identity(
        read(), SimpleNamespace(reuse_fingerprint="e" * 64)
    )
    assert managed_transcription_resource_key(
        read()
    ) == managed_transcription_resource_key(read(book="other", start=300.0))
    assert managed_transcription_resource_key(
        read()
    ) != managed_transcription_resource_key(read(digest="d" * 64))
