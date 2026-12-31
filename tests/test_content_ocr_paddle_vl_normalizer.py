from types import SimpleNamespace

import pytest

from app.services.content.ocr.paddle_vl_normalizer import (
    can_reuse_paddle_vl_result,
    normalize_paddle_vl_payload,
)


def test_normalizes_local_vl_parsing_blocks_to_region_token_chooser_result():
    raw = [
        {
            "parsing_res_list": [
                "label: text\nbbox: [10, 20, 110, 80]\ncontent: HELLO\nWORLD"
            ]
        }
    ]

    result = normalize_paddle_vl_payload(
        raw,
        image_width=200,
        image_height=100,
        provider="paddleocr-vl-1.6-local",
        engine_signature="paddleocr-vl-1.6:local:cpu",
        latency_ms=123,
    )

    assert result.status == "ready"
    assert result.image_width == 200
    assert result.image_height == 100
    assert result.engine_signature == "paddleocr-vl-1.6:local:cpu"
    assert result.regions[0].text == "HELLO\nWORLD"
    assert result.regions[0].bbox.x == 10
    assert result.regions[0].bbox.width == 100
    assert result.regions[0].geometry_quality == "provider"
    assert result.regions[0].geometry_source == "layout_block"
    assert result.regions[0].interaction_granularity == "region_token_chooser"
    assert [line.text for line in result.regions[0].lines] == ["HELLO", "WORLD"]
    assert result.regions[0].words == []


def test_normalizes_string_blocks_without_paddle_hash_delimiters():
    raw = [
        {
            "parsing_res_list": [
                "\n\n#################\nlabel:\ttext\nbbox:\t[10, 20, 110, 80]\ncontent:\tHELLO FROM OCR.\n#################"
            ]
        }
    ]

    result = normalize_paddle_vl_payload(
        raw,
        image_width=200,
        image_height=100,
        provider="paddleocr-vl-1.6-local",
        engine_signature="paddleocr-vl-1.6:local:cpu",
        latency_ms=123,
    )

    assert result.regions[0].text == "HELLO FROM OCR."
    assert result.regions[0].lines[0].text == "HELLO FROM OCR."


def test_normalizes_paddle_result_objects_with_json_payloads():
    class _PaddleResult:
        json = {
            "parsing_res_list": [
                "label: text\nbbox: [10, 20, 110, 80]\ncontent: FROM OBJECT"
            ]
        }

    result = normalize_paddle_vl_payload(
        [_PaddleResult()],
        image_width=200,
        image_height=100,
        provider="paddleocr-vl-1.6-local",
        engine_signature="paddleocr-vl-1.6:local:gpu",
        latency_ms=12,
    )

    assert result.status == "ready"
    assert result.regions[0].text == "FROM OBJECT"


@pytest.mark.parametrize("label", ["image", "header_image", "footer_image", None])
def test_vl18_local_keeps_artwork_and_repeated_dialogue_in_parser_order(label):
    # Same 64 x 72 synthetic layout as the native worker's dialogue test.
    class PagePixels:
        def tolist(self):
            raise AssertionError("Page pixels must stay out of text normalization")

    blocks = (
        [
            SimpleNamespace(label="text", bbox=[5, 40, 17, 48], content="HELLO"),
            SimpleNamespace(label=label, bbox=[22, 10, 55, 20], content="AGAIN"),
            SimpleNamespace(label="text", bbox=[19, 40, 31, 48], content="HELLO"),
        ]
        if label
        else []
    )
    result = normalize_paddle_vl_payload(
        [{"parsing_res_list": blocks, "input_img": PagePixels()}],
        image_width=64,
        image_height=72,
        provider="paddleocr-vl-1.8-local",
        engine_signature="paddleocr-vl-1.8:local:cpu:paddle-vl-parser:v2",
    )
    if label is None:
        assert result.status == "no_text"
        assert result.regions == []
        return
    assert [
        (r.text, r.reading_order, r.bbox.x, r.bbox.y, r.bbox.width, r.bbox.height)
        for r in result.regions
    ] == [
        ("HELLO", 0, 5, 40, 12, 8),
        ("AGAIN", 1, 22, 10, 33, 10),
        ("HELLO", 2, 19, 40, 12, 8),
    ]


def test_normalizes_official_api_jsonl_layout_results():
    records = [
        {
            "result": {
                "layoutParsingResults": [
                    {
                        "prunedResult": {
                            "parsing_res_list": [
                                {
                                    "block_label": "text",
                                    "block_content": "A PAGE LINE",
                                    "block_bbox": [5, 6, 55, 26],
                                    "block_id": 7,
                                    "block_order": 3,
                                }
                            ]
                        }
                    }
                ]
            }
        }
    ]

    result = normalize_paddle_vl_payload(
        records,
        image_width=100,
        image_height=50,
        provider="paddleocr-vl-1.6-api",
        engine_signature="paddleocr-vl-1.6:official-api",
        latency_ms=456,
    )

    assert result.status == "ready"
    assert result.regions[0].id == "r7"
    assert result.regions[0].reading_order == 3
    assert result.regions[0].lines[0].text == "A PAGE LINE"


def test_normalizer_clips_boxes_and_drops_invalid_geometry():
    raw = [
        {
            "parsing_res_list": [
                "label: text\nbbox: [-10, -5, 500, 60]\ncontent: CLIPPED"
            ]
        },
        {"parsing_res_list": ["label: text\nbbox: [10, 10, 10, 10]\ncontent: BAD"]},
    ]

    result = normalize_paddle_vl_payload(
        raw,
        image_width=100,
        image_height=40,
        provider="paddleocr-vl-1.6-local",
        engine_signature="test",
        latency_ms=1,
    )

    assert len(result.regions) == 1
    assert result.regions[0].bbox.x == 0
    assert result.regions[0].bbox.y == 0
    assert result.regions[0].bbox.width == 100
    assert result.regions[0].bbox.height == 40
    assert result.diagnostics.dropped_invalid_region_count == 1


OFFICIAL_TABLE = (
    "<table border=1 style='margin: auto; word-wrap: break-word;'>"
    "<tr><td style='text-align: center; word-wrap: break-word;'>A calm garden.</td></tr>"
    "<tr><td style='text-align: center; word-wrap: break-word;'>The reader opens a book.</td></tr>"
    "<tr><td style='text-align: center; word-wrap: break-word;'>Keep your words close.</td></tr>"
    "<tr><td style='text-align: center; word-wrap: break-word;'>Page 1</td></tr></table>"
)
TABLE_TEXT = "A calm garden.\nThe reader opens a book.\nKeep your words close.\nPage 1"


def _normalize_blocks(blocks):
    return normalize_paddle_vl_payload(
        [
            {
                "result": {
                    "layoutParsingResults": [
                        {"prunedResult": {"parsing_res_list": blocks}}
                    ]
                }
            }
        ],
        image_width=200,
        image_height=100,
        provider="paddleocr-vl-1.6-api",
        engine_signature="test",
    )


def test_official_table_extracts_rows_without_changing_identity_or_layout():
    result = _normalize_blocks(
        [
            {
                "block_label": "text",
                "block_content": "Later prose",
                "block_bbox": [120, 20, 190, 80],
                "block_id": 9,
                "block_order": 4,
            },
            {
                "block_label": "table",
                "block_content": OFFICIAL_TABLE,
                "block_bbox": [10, 20, 110, 80],
                "block_id": 7,
                "block_order": 3,
            },
        ]
    )

    assert result.status == "ready"
    assert [region.id for region in result.regions] == ["r7", "r9"]
    table = result.regions[0]
    assert table.text == TABLE_TEXT
    assert table.reading_order == 3
    assert table.reading_order_path == [3]
    assert table.bbox.model_dump() == {
        "x": 10.0,
        "y": 20.0,
        "width": 100.0,
        "height": 60.0,
    }
    assert table.polygon == [[10, 20], [110, 20], [110, 80], [10, 80]]
    assert [line.text for line in table.lines] == TABLE_TEXT.splitlines()
    assert [line.id for line in table.lines] == ["r7l0", "r7l1", "r7l2", "r7l3"]
    assert [line.reading_order for line in table.lines] == [0, 1, 2, 3]
    assert all(
        line.bbox == table.bbox and line.geometry_source == "layout_block"
        for line in table.lines
    )
    assert table.interaction_granularity == "region_token_chooser"
    assert table.words == []


def test_local_string_table_extracts_cells_and_rows_before_provider_delimiter():
    result = _normalize_blocks(
        [
            "#################\nlabel:\ttable\nbbox:\t[10, 20, 110, 80]\ncontent:\t"
            "<table><tr><th>First</th><th>Second</th></tr>"
            "<tr><td>One<br/>Two</td><td>Three</td></tr></table>\n#################"
        ]
    )
    assert result.regions[0].text == "First Second\nOne\nTwo Three"
    assert result.regions[0].id == "r0"
    assert result.regions[0].reading_order == 0


@pytest.mark.parametrize("label", ["table", "html", "formatted_text"])
def test_formatted_blocks_decode_entities_and_discard_hostile_nontext(label):
    result = _normalize_blocks(
        [
            {
                "block_label": label,
                "block_content": (
                    "<style>.secret { color: red; }</style><script>steal()</script>"
                    "<table onclick='steal()' data-id='identifier'><tr>"
                    "<td>A <b>calm &amp; <em>quiet</em></b>&nbsp;garden &#46;</td>"
                    "<td><a href='javascript:steal()'>Read &#x3c; compare &#62;</a>"
                    "<!-- hidden comment --><img src='http://private.test' onerror='steal()'></td>"
                    "</tr><tr><td><template>hidden template</template><iframe>hidden frame</iframe>"
                    "<object><div>hidden object</div></object><svg><text>hidden svg</text></svg>"
                    "<script>bad <style>nested</style></script><style>bad css</style>Keep learning.</td></tr></table>"
                ),
                "block_bbox": [10, 20, 110, 80],
            }
        ]
    )
    assert (
        result.regions[0].text
        == "A calm & quiet garden . Read < compare >\nKeep learning."
    )


@pytest.mark.parametrize(
    "content",
    [
        "<table></table>",
        "<table><tr><td> &nbsp; </td></tr></table>",
        "<table><tr><td><script>steal()</script><style>body{}</style><!--hidden--></td></tr></table>",
    ],
)
def test_empty_formatted_table_is_no_text(content):
    result = _normalize_blocks(
        [
            {
                "block_label": "table",
                "block_content": content,
                "block_bbox": [10, 20, 110, 80],
            }
        ]
    )
    assert result.status == "no_text"
    assert result.regions == []
    assert result.diagnostics.dropped_invalid_region_count == 0


@pytest.mark.parametrize(
    "plain",
    [
        "If x < y and y > z, compare them.",
        "Keep <word> close; write <b> literally &amp; verbatim.",
        "Read <table> as a literal English example.",
    ],
)
@pytest.mark.parametrize("string_format", [False, True])
def test_plain_text_keeps_literal_angle_brackets_and_entities(plain, string_format):
    block = (
        f"label: text\nbbox: [10, 20, 110, 80]\ncontent: {plain}"
        if string_format
        else {
            "block_label": "text",
            "block_content": plain,
            "block_bbox": [10, 20, 110, 80],
        }
    )
    result = _normalize_blocks([block])
    assert result.regions[0].text == plain


def test_decoded_entities_are_not_reparsed_as_executable_markup():
    result = _normalize_blocks(
        [
            {
                "block_label": "table",
                "block_content": "<table><tr><td>&lt;script&gt; is literal prose &amp;amp; stays singly decoded.</td></tr></table>",
                "block_bbox": [10, 20, 110, 80],
            }
        ]
    )
    assert (
        result.regions[0].text
        == "<script> is literal prose &amp; stays singly decoded."
    )


@pytest.mark.parametrize(
    "signature,provider,reusable",
    [
        ("paddleocr-vl-1.6:official-api", "official_api", False),
        ("paddleocr-vl-1.6:local:cpu", "local", False),
        ("paddleocr-vl-1.6:official-api:paddle-vl-parser:v2", "official_api", False),
        ("paddleocr-vl-1.6:local:gpu:paddle-vl-parser:v2", "local", False),
        ("paddleocr-vl-1.8:local:gpu:paddle-vl-parser:v1", "local", False),
        ("paddleocr-vl-1.8:local:cpu:paddle-vl-parser:v2:unknown", "local", False),
        ("paddleocr-vl-1.8:official-api:paddle-vl-parser:v2", "local", False),
        ("paddleocr-vl-1.8:local:cpu:paddle-vl-parser:v2", "official_api", False),
        ("paddleocr-vl-1.8:official-api:paddle-vl-parser:v2", "official_api", True),
        ("paddleocr-vl-1.8:local:gpu:paddle-vl-parser:v2", "local", True),
        ("paddleocr-vl-1.8:local:cpu:paddle-vl-parser:v2", "local", True),
        ("fake-content-ocr:v1", None, True),
    ],
)
def test_paddle_scan_cache_checks_provider_model_and_parser(
    signature, provider, reusable
):
    assert can_reuse_paddle_vl_result(signature, provider=provider) is reusable
