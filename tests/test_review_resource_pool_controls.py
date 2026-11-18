"""Small control-envelope contracts separate from resource payload behavior."""

import hashlib
import json

import pytest

from scripts.benchmarks import review_publication as publication
from scripts.benchmarks.review_resource_pool import ResourcePoolError


@pytest.mark.parametrize("failure", ["changed", "duplicate", "oversized"])
def test_exact_bounded_control_bytes_are_the_parsed_admission(tmp_path, failure):
    control, bundle, pool = (tmp_path / name for name in ("control", "bundle", "pool"))
    folder = control / "batches/part-001"
    folder.mkdir(parents=True)
    spec = folder / "spec.json"
    raw = json.dumps(
        {
            "schema": publication.SCHEMA,
            "batch": "part-001",
            "remote_bundle": str(bundle),
            "local_successes_are_staging_replicas_only": True,
            "files": [
                {
                    "relative": "asset.bin",
                    "sha256": hashlib.sha256(b"x").hexdigest(),
                    "bytes": 1,
                    "resource": True,
                }
            ],
        }
    ).encode()
    expected = hashlib.sha256(raw).hexdigest()
    if failure == "changed":
        raw += b" "
        message = "digest"
    elif failure == "duplicate":
        raw = b'{"batch":"part-001","batch":"part-002"}'
        expected = hashlib.sha256(raw).hexdigest()
        message = "Duplicate"
    else:
        raw = b" " * (2 * 1024**2 + 1)
        expected = hashlib.sha256(raw).hexdigest()
        message = "2 MiB"
    spec.write_bytes(raw)
    with pytest.raises(ResourcePoolError, match=message):
        publication.publish(
            spec,
            expected,
            "prepare",
            control=control,
            bundle=bundle,
            pool_root=pool,
            free_floor_bytes=0,
        )
    assert (
        not bundle.exists()
        and not pool.exists()
        and not (control / "incoming").exists()
    )
