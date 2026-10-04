"""Private storage diagnostics expose finite facts, never payloads or messages."""

import json
from types import SimpleNamespace

from app.services.core.managed_storage import StorageError
from app.services.core.storage_diagnostics import storage_failure_fields


class UnprintableFailure(RuntimeError):
    def __str__(self):
        raise AssertionError("diagnostics must not format an exception")


def test_safe_chain_preserves_codes_but_never_formats_private_data():
    driver = OSError(5, "private provider message", "/private/account/file")
    driver.sqlstate = "23505"
    driver.diag = SimpleNamespace(constraint_name="ux_generated_images_word_context")
    wrapped = UnprintableFailure()
    wrapped.orig = driver
    error = StorageError("storage.local_io_failed")
    error.__cause__ = wrapped
    driver.__context__ = error  # A cycle cannot make diagnostics unbounded.
    value = storage_failure_fields(error)
    assert value == {
        "failure_chain": [
            {"type": "S3StorageError", "storage_code": "storage.local_io_failed"},
            {"type": "UnprintableFailure"},
            {
                "type": "OSError",
                "errno": 5,
                "sqlstate": "23505",
                "constraint": "ux_generated_images_word_context",
            },
        ]
    }
    assert "private" not in json.dumps(value)


def test_unknown_codes_and_identifiers_are_not_logged():
    error = StorageError("storage.private_user_content")
    error.sqlstate = "invalid_private_state"
    error.diag = SimpleNamespace(constraint_name="private_table_name")
    error.errno = "private/path"
    assert storage_failure_fields(error) == {
        "failure_chain": [{"type": "S3StorageError"}]
    }


def test_long_context_chains_have_a_fixed_bound():
    error = cursor = UnprintableFailure()
    for _ in range(20):
        cursor.__context__ = UnprintableFailure()
        cursor = cursor.__context__
    assert len(storage_failure_fields(error)["failure_chain"]) == 8
