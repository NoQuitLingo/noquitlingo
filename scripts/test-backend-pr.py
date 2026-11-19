"""Lean backend PR suite. The existing default gate retains the full selection."""

import os
import sys
from pathlib import Path

import pytest

# Keep real API, access, persistence and migration coverage in the fast gate.
SMOKE = (
    "tests/integration/test_auth_api_flow.py",
    "tests/integration/test_extension_authorization.py",
    "tests/integration/test_account_deletion.py",
    "tests/integration/test_connection_lifecycle_api.py",
    "tests/integration/test_content_upload_api.py",
    "tests/integration/test_content_delivery.py",
    "tests/integration/test_content_delivery_retention_headers.py",
    "tests/integration/test_review_api_flow.py",
    "tests/integration/test_usage_provider_boundaries.py",
    "tests/integration/test_book_migration.py::"
    "test_dry_run_apply_reopen_and_exact_rollback[local-sqlite-False]",
    "tests/integration/test_book_migration.py::"
    "test_rollback_refuses_new_metadata_or_membership[local-sqlite]",
    "tests/integration/test_managed_audiobook_routes.py::"
    "test_upload_to_audio_cover_and_media_capabilities_without_any_original[local-sqlite]",
    "tests/integration/test_managed_audiobook_routes.py::"
    "test_warm_capabilities_readmission_denies_without_provider_work[local-sqlite-entry]",
)

# These files repeat expensive setup across variants. Keep representative cases.
REPRESENTATIVE = {
    "test_content_upload_service_unit.py": (
        "test_concurrent_duplicate_claims_converge_on_one_asset",
        "test_validation_failure_is_safe_and_removes_staged_bytes",
        "test_admission_rejects_busy_and_rate_limited_users",
        "test_module_depends_on_content_upload_store_interface",
    ),
    "test_content_upload_recovery_unit.py": (
        "test_recovery_reschedules_verified_staged_upload[queued]",
        "test_recovery_fails_missing_bytes_closed[queued]",
    ),
    "test_content_upload_removal_unit.py": (
        "test_removal_tombstones_hash_and_retains_claims_and_learning_rows",
        "test_removal_waits_for_cancelled_publication_and_prevents_resurrection",
    ),
    "test_audiobook_managed_access_unit.py": (
        "test_http_audio_cover_and_later_ranges_recheck_withdrawal_without_deleting_history",
        "test_catalog_details_and_tracks_are_private_index_reads_without_files",
    ),
    "test_audiobook_upload_session_unit.py": (
        "test_resumable_audiobook_session_commits_offsets_and_becomes_ready",
        "test_cancel_is_owner_scoped_and_removes_staging",
        "test_audiobook_refresh_releases_single_connection_pool",
    ),
    "test_audiobook_router_threadpool_unit.py": (
        "test_audio_preflight_uses_threadpool",
        "test_transcribe_preflight_uses_threadpool",
    ),
}

# Leave scale checks and slow variants in the full suite.
FULL_ONLY = (
    "tests/test_epub_article_projection.py::"
    "test_giant_text_title_and_arbitrary_metadata_are_composed_without_hydration",
    "tests/test_epub_relocation.py::"
    "test_large_retained_text_is_streamed_without_chapter_hydration",
    "tests/test_epub_sentence_window.py::"
    "test_single_giant_sentence_and_whitespace_are_disk_owned_not_retained",
    "tests/test_epub_block_projection.py::"
    "test_large_collections_do_not_accumulate_models_or_array_elements",
    "tests/test_epub_study_projection.py::"
    "test_repetitive_histories_have_small_reduced_output_and_bounded_python_working_memory",
    "tests/test_audiobook_bundle_streaming.py::"
    "test_transcript_working_memory_is_not_proportional_to_wire_size",
    "tests/test_content_upload_indexing_unit.py::"
    "test_converted_mobi_requires_and_activates_epub_artifact",
    "tests/test_audiobook_router_unit.py::test_get_audiobook_provider_and_list_tracks_audio",
    "tests/test_audiobook_router_unit.py::test_book_details_expose_local_chapter_playback_range[None]",
    "tests/test_audiobook_router_unit.py::test_audiobook_provider_error_paths",
    "tests/test_audiobook_router_unit.py::test_transcribe_audiobook_rejects_unavailable_runtime",
    "tests/test_audiobook_router_unit.py::test_transcribe_audiobook_paths",
)


def main() -> int:
    os.chdir(Path(__file__).resolve().parents[1])
    paths = []
    # Discover new unit tests by default; integration coverage is curated above.
    for path in sorted(Path("tests").iterdir()):
        if path.is_dir():
            if not path.name.startswith((".", "__")) and path.name not in {
                "e2e",
                "fixtures",
                "helpers",
                "integration",
            }:
                paths.append(path.as_posix())
        elif path.match("test_*.py"):
            cases = REPRESENTATIVE.get(path.name)
            if cases:
                paths.extend(f"{path.as_posix()}::{case}" for case in cases)
            else:
                paths.append(path.as_posix())

    return pytest.main(
        [
            *paths,
            *SMOKE,
            *[f"--deselect={case}" for case in FULL_ONLY],
            "-m",
            "not external and not manual",
            "-n",
            "auto",
            "--maxprocesses=4",
            "--dist=loadfile",
            *sys.argv[1:],
        ]
    )


if __name__ == "__main__":
    raise SystemExit(main())
