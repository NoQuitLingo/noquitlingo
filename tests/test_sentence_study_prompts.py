from app.services.learning.sentence_study_prompts import (
    EXPLAIN_PROMPT_VERSION,
    EXPLAIN_PROMPTS,
)


def test_chinese_deep_prompt_forbids_preamble_and_bumps_cache_version():
    prompt = EXPLAIN_PROMPTS["chinese_deep"]

    assert EXPLAIN_PROMPT_VERSION >= 2
    assert "不要以" in prompt
    assert "好的" in prompt
    assert "以下是" in prompt
    assert "第一行必须直接开始讲解" in prompt


def test_default_phrase_prompt_forbids_preamble_and_starts_with_explanation():
    prompt = EXPLAIN_PROMPTS["default_phrase"]

    assert EXPLAIN_PROMPT_VERSION >= 3
    assert "Do not start with" in prompt
    assert "Sure" in prompt
    assert "here is a breakdown" in prompt
    assert "The first line must start directly with the explanation" in prompt
