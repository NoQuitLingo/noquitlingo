from app.services.content.continue_items_service import sort_continue_items


def test_sort_continue_items_handles_mixed_offset_and_naive_iso_values():
    items = [
        {"id": "older-aware", "updated_at": "2026-04-13T08:59:00+00:00"},
        {"id": "newer-naive", "updated_at": "2026-04-13T09:00:00"},
    ]

    sorted_items = sort_continue_items(items)

    assert [item["id"] for item in sorted_items] == ["newer-naive", "older-aware"]
