from dataclasses import replace
from pathlib import Path

import pytest
from pydantic import SecretStr

from app.services.core.s3_storage import S3ObjectStore

from app.services.core.managed_storage import (
    FileIdentity,
    FilesystemObjectStore,
    ManagedStorage,
    ObjectReceipt,
    StorageError,
    fingerprint,
)
from tests.helpers.managed_storage import MemoryS3, RestrictedB2, fake_s3


@pytest.fixture(params=["local", "s3"])
def adapter(request, tmp_path):
    s3, provider = fake_s3()
    store = ManagedStorage(
        FilesystemObjectStore(tmp_path / "managed"), s3=s3, default=request.param
    )
    try:
        yield store, provider
    finally:
        store.close()


def publish(store, path, data=b"private synthetic object"):
    path.write_bytes(data)
    intent = store.prepare(fingerprint(path), "text/plain")
    receipt = store.publish(path, intent)
    return intent, receipt


def test_adapter_contract_round_trip_range_download_and_delete(adapter, tmp_path):
    store, _ = adapter
    data = b"private synthetic object"
    intent, receipt = publish(store, tmp_path / "source", data)
    store.verify(receipt)
    assert ObjectReceipt.from_dict(receipt.to_dict()) == receipt
    assert receipt.key not in repr(receipt)
    assert store.read_range(receipt, start=2, end=7) == data[2:8]
    with store.open_read(receipt) as stream:
        assert stream.read() == data
        assert stream.read() == b""
    target = tmp_path / "cache" / "object"
    store.download(receipt, target)
    assert target.read_bytes() == data
    assert store.recover(intent) == receipt
    store.delete(receipt)
    store.delete(receipt)
    with pytest.raises(StorageError, match="storage.not_found"):
        store.open_read(receipt)


@pytest.mark.parametrize("backend", ["local", "cos", "b2"])
def test_cleanup_uses_receipt_policy_not_write_default(tmp_path, backend):
    b2 = backend == "b2"
    s3, _ = fake_s3(
        RestrictedB2() if b2 else None,
        endpoint_url=(
            "https://s3.us-west-004.backblazeb2.com"
            if b2
            else "https://cos.ap-chengdu.myqcloud.com"
        ),
    )
    store = ManagedStorage(
        FilesystemObjectStore(tmp_path / "managed"),
        s3=s3,
        default="local" if backend == "local" else "s3",
    )
    try:
        _, receipt = publish(store, tmp_path / "source", b"retained bytes")
        store.default = "s3" if receipt.backend == "local" else "local"
        store.cleanup(receipt)
        if b2:
            assert store.read_range(receipt, start=0, end=13) == b"retained bytes"
            with pytest.raises(StorageError, match="storage.not_found"):
                store.verify(replace(receipt, version_id=None))
        else:
            with pytest.raises(StorageError, match="storage.not_found"):
                store.verify(receipt)
    finally:
        store.close()


def test_existing_receipt_does_not_follow_new_default(adapter, tmp_path):
    store, _ = adapter
    _, receipt = publish(store, tmp_path / "source")
    store.default = "s3" if store.default == "local" else "local"
    assert store.read_range(receipt, start=0, end=6) == b"private"


def test_binding_rejects_different_root_or_endpoint_before_io(adapter, tmp_path):
    store, provider = adapter
    _, receipt = publish(store, tmp_path / "source")
    before = len(provider.calls)
    with pytest.raises(StorageError, match="storage.location_mismatch"):
        store.open_read(replace(receipt, location="different"))
    with pytest.raises(StorageError, match="storage.location_mismatch"):
        store.publish(tmp_path / "source", replace(receipt, location="different"))
    assert len(provider.calls) == before


def test_atomic_download_retains_old_destination_if_checksum_fails(adapter, tmp_path):
    store, _ = adapter
    _, receipt = publish(store, tmp_path / "source")
    target = tmp_path / "cache" / "target"
    target.parent.mkdir()
    target.write_bytes(b"retain")
    with pytest.raises(StorageError, match="storage.integrity_failed"):
        store.download(replace(receipt, sha256="0" * 64), target)
    assert target.read_bytes() == b"retain"
    assert list(target.parent.iterdir()) == [target]


@pytest.mark.parametrize(
    "key",
    [
        "../escape",
        "lumoralingo/objects/../escape",
        "C:/escape",
        "lumoralingo/objects/invalid",
    ],
)
def test_serialized_reference_cannot_become_an_arbitrary_local_path(tmp_path, key):
    store = FilesystemObjectStore(tmp_path / "managed")
    value = store.prepare(FileIdentity(1, "1" * 64), "text/plain").to_dict()
    value["key"] = key
    with pytest.raises(StorageError, match="storage.invalid_reference"):
        ObjectReceipt.from_dict(value)


def test_local_paths_reject_links_even_inside_approved_root(tmp_path, monkeypatch):
    store = FilesystemObjectStore(tmp_path / "managed")
    receipt = store.prepare(FileIdentity(1, "1" * 64), "text/plain")
    linked_parent = store.root / "lumoralingo"
    original = Path.is_symlink
    monkeypatch.setattr(Path, "is_symlink", lambda p: p == linked_parent or original(p))
    with pytest.raises(StorageError, match="storage.invalid_reference"):
        store.open_read(receipt)


def test_local_publication_never_overwrites_existing_object(tmp_path):
    store = ManagedStorage(FilesystemObjectStore(tmp_path / "managed"))
    path = tmp_path / "source"
    intent, receipt = publish(store, path, b"original")
    assert store.publish(path, intent) == receipt
    path.write_bytes(b"tampered")
    with pytest.raises(StorageError, match="storage.source_changed"):
        store.publish(path, intent)
    assert store.read_range(receipt, start=0, end=7) == b"original"
    assert not list(store.local.root.rglob(".publishing-*"))
    store.close()


def test_local_normal_read_does_not_hash_source_again(tmp_path, monkeypatch):
    store = ManagedStorage(FilesystemObjectStore(tmp_path / "managed"))
    _, receipt = publish(store, tmp_path / "source")
    monkeypatch.setattr(
        "app.services.core.managed_storage.fingerprint",
        lambda *_: pytest.fail("cold read hashed source"),
    )
    assert store.read_range(receipt, start=0, end=6) == b"private"
    store.close()


@pytest.mark.parametrize("complete", [True, False])
def test_local_crash_staging_is_bound_to_the_recorded_intent(tmp_path, complete):
    store = ManagedStorage(FilesystemObjectStore(tmp_path / "managed"))
    source = tmp_path / "source"
    source.write_bytes(b"original")
    intent = store.prepare(fingerprint(source), "text/plain")
    target = store.local.root.joinpath(*intent.key.split("/"))
    target.parent.mkdir(parents=True)
    staged = target.with_name(f".publishing-{target.name}")
    staged.write_bytes(b"original" if complete else b"part")
    unrelated = staged.with_name(".publishing-unrelated")
    unrelated.write_bytes(b"must remain")
    if complete:
        assert store.recover(intent) == intent
        assert store.read_range(intent, start=0, end=7) == b"original"
    else:
        with pytest.raises(StorageError, match="storage.integrity_failed"):
            store.recover(intent)
        assert not target.exists()
    assert not staged.exists()
    assert unrelated.read_bytes() == b"must remain"
    store.close()


def test_pending_s3_put_is_recovered_without_another_put(tmp_path):
    s3, provider = fake_s3()
    store = ManagedStorage(
        FilesystemObjectStore(tmp_path / "managed"), s3=s3, default="s3"
    )
    path = tmp_path / "source"
    path.write_bytes(b"original")
    intent = store.prepare(fingerprint(path), "text/plain")
    provider.ambiguous_put = True
    with pytest.raises(StorageError, match="storage.unavailable"):
        store.publish(path, intent)
    recovered = store.recover(intent)
    assert recovered.key == intent.key
    assert recovered.version_id == "1"
    assert [name for name, _ in provider.calls].count("put") == 1
    store.delete(recovered)
    assert not provider.objects
    store.close()


def test_recovery_checks_bytes_not_just_provider_metadata(tmp_path):
    s3, provider = fake_s3()
    store = ManagedStorage(
        FilesystemObjectStore(tmp_path / "managed"), s3=s3, default="s3"
    )
    intent, receipt = publish(store, tmp_path / "source", b"original")
    provider.objects[(receipt.key, receipt.version_id)]["payload"] = b"tampered"
    with pytest.raises(StorageError, match="storage.integrity_failed"):
        store.recover(intent)
    store.close()


def test_versioned_delete_preserves_a_different_version(tmp_path):
    s3, provider = fake_s3()
    store = ManagedStorage(
        FilesystemObjectStore(tmp_path / "managed"), s3=s3, default="s3"
    )
    path = tmp_path / "source"
    intent, receipt = publish(store, path)
    # Simulate an out-of-band version, not a permitted product overwrite.
    alternate = store.publish(path, intent)
    assert alternate.version_id != receipt.version_id
    store.delete(receipt)
    assert (alternate.key, alternate.version_id) in provider.objects
    store.close()


def test_credentials_rotation_does_not_change_receipt_identity(tmp_path):
    original, provider = fake_s3()
    store = ManagedStorage(
        FilesystemObjectStore(tmp_path / "managed"), s3=original, default="s3"
    )
    _, receipt = publish(store, tmp_path / "source")
    config = replace(
        original.config,
        access_key_id=SecretStr("rotated-key"),
        secret_access_key=SecretStr("rotated-secret"),
    )
    store.close()
    new_client = MemoryS3()
    new_client.objects = provider.objects
    new_client.latest = provider.latest
    rotated = ManagedStorage(
        FilesystemObjectStore(tmp_path / "managed"),
        s3=S3ObjectStore(config, client=new_client),
    )
    assert rotated.read_range(receipt, start=0, end=6) == b"private"
    assert "rotated" not in str(receipt.to_dict())
    rotated.close()


def test_missing_s3_configuration_never_falls_back_to_local(tmp_path):
    with pytest.raises(StorageError, match="storage.invalid_configuration"):
        ManagedStorage(FilesystemObjectStore(tmp_path / "managed"), default="s3")
