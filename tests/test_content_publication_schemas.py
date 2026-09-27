import pytest
from pydantic import ValidationError

from app.models.content.content_publication_schemas import (
    ContentPublicationSpec,
    ContentResourceSpec,
    ContentUnitSpec,
    GzipMemberDelivery,
    WholeObjectDelivery,
    ZipMemberDelivery,
)


def epub_spec():
    def whole(key, role, obj):
        return ContentResourceSpec(
            key=key,
            role=role,
            object_id=obj * 32,
            media_type="application/json",
            delivery=WholeObjectDelivery(),
        )

    def member(key, role, offset):
        return ContentResourceSpec(
            key=key,
            role=role,
            object_id="b" * 32,
            media_type="application/json",
            delivery=GzipMemberDelivery(
                offset=offset, length=20, decoded_length=80, sha256="c" * 64
            ),
        )

    return ContentPublicationSpec(
        kind="epub",
        revision="a" * 64,
        build_fingerprint="b" * 64,
        resources=(
            whole("source", "source", "a"),
            whole("canonical", "canonical", "b"),
            whole("map", "member_map", "c"),
            whole("resources", "resource_manifest", "d"),
            member("package", "package", 0),
            member("report", "parse_report", 20),
            member("units/0", "chapter", 40),
        ),
        units=(
            ContentUnitSpec(
                source_id="epub:stable@u8:0", unit_index=0, resource_key="units/0"
            ),
        ),
    )


def test_epub_uses_one_packed_canonical_with_exact_independent_members():
    spec = epub_spec()
    assert (
        len(
            {
                r.object_id
                for r in spec.resources
                if isinstance(r.delivery, GzipMemberDelivery)
            }
        )
        == 1
    )
    assert ContentPublicationSpec.model_validate_json(spec.model_dump_json()) == spec


@pytest.mark.parametrize(
    "change",
    [
        "missing-map",
        "duplicate-key",
        "duplicate-unit",
        "wrong-unit-resource",
        "separate-chapter",
        "overlap",
    ],
)
def test_incomplete_or_duplicated_canonical_maps_fail(change):
    data = epub_spec().model_dump(mode="python")
    resources = list(data["resources"])
    if change == "missing-map":
        resources = [r for r in resources if r["role"] != "member_map"]
    elif change == "duplicate-key":
        resources.append(resources[0])
    elif change == "duplicate-unit":
        data["units"] += data["units"]
    elif change == "wrong-unit-resource":
        data["units"][0]["resource_key"] = "source"
    elif change == "separate-chapter":
        resources[-1]["object_id"] = "e" * 32
    else:
        resources[-1]["delivery"]["offset"] = 19
    data["resources"] = tuple(resources)
    with pytest.raises(ValidationError):
        ContentPublicationSpec.model_validate(data)


def test_images_use_either_existing_archive_members_or_prepared_objects():
    common = dict(
        key="pages/0", role="image", object_id="a" * 32, media_type="image/jpeg"
    )
    archived = ContentResourceSpec(
        **common,
        delivery=ZipMemberDelivery(
            method="deflate", offset=230, length=700, decoded_length=1200, crc32=1234
        ),
    )
    prepared = ContentResourceSpec(**common, delivery=WholeObjectDelivery())
    assert (
        archived.object_id == prepared.object_id
    )  # locator never contains a filename/URL
    with pytest.raises(ValidationError):
        ZipMemberDelivery(
            method="stored", offset=0, length=4, decoded_length=5, crc32=1
        )
    with pytest.raises(ValidationError):
        ContentResourceSpec(**{**common, "role": "audio"}, delivery=archived.delivery)
    with pytest.raises(ValidationError):
        ContentResourceSpec(
            **common, delivery={"kind": "object", "url": "https://untrusted.invalid"}
        )
    with pytest.raises(ValidationError):
        ContentResourceSpec(
            **{**common, "media_type": "image/jpeg\r\nx-leak: yes"},
            delivery=WholeObjectDelivery(),
        )
