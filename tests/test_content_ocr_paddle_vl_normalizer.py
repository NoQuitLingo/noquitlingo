from app.services.content.ocr.paddle_vl_normalizer import normalize_paddle_vl_payload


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
        {"parsing_res_list": ["label: text\nbbox: [-10, -5, 500, 60]\ncontent: CLIPPED"]},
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
